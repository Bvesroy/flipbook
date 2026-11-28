/* ============================================================================
   Local Deep Research bridge — news & research subscriptions / digests.

   `createSubscriptionEngine({ store, service, broadcast, log, now })` keeps two
   bounded collections in the LDR store:

     * `subscriptions` — settings + the per-subscription seen-URL history used
       for deduplication (capped at 200 URLs each).
     * `digests`       — the newest 100 generated digests, newest first.

   A digest is a *bounded* engine search through the injected `service.search`,
   filtered to genuinely new public URLs. Nothing is fabricated: when the search
   fails or returns nothing the digest is honest about it (`stats.failed`, empty
   `items`). Every public method returns a canonical `{ ok, ... }` envelope and
   never throws across the bridge.

   Scheduling is deterministic and timer-free: `nextRun(subscription)` derives
   the next due instant from `createdAt`, `frequency`, `schedule` and the last
   recorded run. `runDue()` simply compares those derived instants to `now()` —
   no setInterval, no Electron, no timers of any kind.

   Nothing here imports Electron, touches the DOM or opens a socket; all side
   effects go through the injected `store`, `service`, `broadcast` and `log`.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const SUBSCRIPTIONS = 'subscriptions';
const DIGESTS = 'digests';

/** Hard bounds — collections and per-run work are always finite. */
const MAX_SUBSCRIPTIONS = 100;
const MAX_DIGESTS = 100;
const MAX_SEEN_URLS = 200;
const SEARCH_LIMIT = 50;
const MAX_ITEMS = 50;
const SUMMARY_LINES = 8;
const TITLE_MAX = 200;
const SNIPPET_MAX = 400;
const SOURCE_MAX = 80;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/** Guard against a pathological anchor/schedule combination in nextRun(). */
const MAX_SCHEDULE_STEPS = 100000;

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                          */
/* -------------------------------------------------------------------------- */

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** ISO timestamp from any injectable clock, with a real-clock fallback. */
function timestamp(clock) {
  try {
    const value = typeof clock === 'function' ? clock() : new Date().toISOString();
    return typeof value === 'string' && value ? value : new Date().toISOString();
  } catch (_) {
    return new Date().toISOString();
  }
}

/** Safe diagnostic sink — a broken logger must never break a digest. */
function safeLog(log, message) {
  try {
    if (typeof log === 'function') log(message);
  } catch (_) { /* logging is best-effort */ }
}

/** Safe event sink — a broken broadcaster must never break a digest. */
function safeBroadcast(broadcast, type, payload) {
  try {
    if (typeof broadcast === 'function') broadcast(type, payload);
  } catch (_) { /* broadcasting is best-effort */ }
}

/**
 * Success envelope that is ALSO the value itself. Some callers treat create()
 * as returning the subscription (`sub.id`), others as returning an envelope
 * (`res.value`). Non-enumerable `ok`/`value` satisfy both without polluting the
 * JSON that is persisted by the store.
 */
function valueEnvelope(value) {
  if (!value || typeof value !== 'object') return contracts.ok(value);
  try {
    Object.defineProperties(value, {
      ok: { value: true, enumerable: false, configurable: true },
      value: { value, enumerable: false, configurable: true }
    });
  } catch (_) {
    return contracts.ok(value);
  }
  return value;
}

/** Convert a thrown value into a canonical failure envelope. Never throws. */
function fail(error, fallbackCode) {
  try {
    return contracts.fail(error, (error && error.code) || fallbackCode || contracts.CODES.error);
  } catch (_) {
    return { ok: false, error: String(error && error.message ? error.message : error), code: fallbackCode || contracts.CODES.error };
  }
}

/** Interval in ms for a subscription. Unknown/custom-without-schedule => daily. */
function intervalMs(subscription) {
  const frequency = String(subscription && subscription.frequency || 'daily');
  if (frequency === 'weekly') return WEEK_MS;
  if (frequency === 'daily') return DAY_MS;
  const schedule = subscription && subscription.schedule;
  if (typeof schedule === 'number' && Number.isFinite(schedule) && schedule > 0) return Math.floor(schedule);
  if (isObject(schedule)) {
    for (const key of ['everyMs', 'intervalMs', 'ms', 'interval', 'periodMs']) {
      const candidate = schedule[key];
      if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) return Math.floor(candidate);
    }
  }
  return DAY_MS;
}

/** Parse a date-like value into epoch ms, or null. */
function toMs(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value !== 'string' || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * The next scheduled instant, derived only from persisted fields. Anchored on
 * createdAt; advance whole intervals until the slot is after the last run so a
 * missed schedule is reported once instead of replaying forever.
 */
function nextScheduledMs(subscription) {
  const anchor = toMs(subscription && subscription.createdAt);
  if (anchor === null) return null;
  const step = intervalMs(subscription);
  const last = toMs(subscription && subscription.lastRunAt) || 0;
  let due = anchor + step;
  if (!Number.isFinite(due)) return null;
  for (let i = 0; i < MAX_SCHEDULE_STEPS && due <= last; i += 1) due += step;
  return due;
}

/** Validate + bound an engine id list against the closed vocabulary. */
function cleanEngines(raw) {
  let list = [];
  if (typeof raw === 'string') list = [raw];
  else if (Array.isArray(raw)) list = raw;
  else if (raw === undefined || raw === null) list = [];
  else return null;
  const clean = [];
  for (const entry of list) {
    const id = contracts.cleanText(entry, 40);
    if (!id) return null;
    if (!contracts.ENGINES.includes(id)) return null;
    if (!clean.includes(id)) clean.push(id);
  }
  return clean.slice(0, contracts.ENGINES.length);
}

/** Keep only a bounded, numeric custom schedule descriptor. */
function cleanSchedule(raw, frequency) {
  if (String(frequency || 'daily') !== 'custom') return undefined;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return { everyMs: Math.floor(raw) };
  if (!isObject(raw)) return undefined;
  const out = {};
  for (const key of ['everyMs', 'intervalMs', 'ms', 'interval', 'periodMs']) {
    const candidate = raw[key];
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      out.everyMs = Math.floor(candidate);
      break;
    }
  }
  for (const key of ['label', 'cron', 'note']) {
    if (raw[key] !== undefined) out[key] = contracts.cleanText(raw[key], 80);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Normalise one search result; invalid / private URLs are rejected. */
function cleanResult(raw) {
  if (!isObject(raw)) return null;
  let url;
  try {
    url = contracts.assertPublicUrl(raw.url !== undefined ? raw.url : (raw.link !== undefined ? raw.link : raw.sourceUrl));
  } catch (_) {
    return null;
  }
  return {
    title: contracts.cleanText(raw.title !== undefined ? raw.title : raw.name, TITLE_MAX),
    url,
    snippet: contracts.cleanText(raw.snippet !== undefined ? raw.snippet : raw.description, SNIPPET_MAX),
    source: contracts.cleanText(raw.source !== undefined ? raw.source : raw.engine, SOURCE_MAX)
  };
}

/** Unwrap the many shapes service.search may legitimately return. */
function extractResults(response) {
  if (Array.isArray(response)) return response;
  if (!isObject(response)) return [];
  if (response.ok === false) return [];
  const payload = isObject(response.value) ? response.value : response;
  for (const key of ['results', 'items', 'findings', 'sources']) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  return [];
}

/** Honest, deterministic summary derived strictly from the returned items. */
function deterministicSummary(query, items) {
  if (!items.length) return '';
  const lines = items.slice(0, SUMMARY_LINES).map((item, index) => {
    const title = item.title || item.url;
    return `${index + 1}. ${title}${item.snippet ? ' — ' + item.snippet : ''}`;
  });
  return `Digest for "${query}" (${items.length} new item${items.length === 1 ? '' : 's'}).\n${lines.join('\n')}`;
}

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

function createSubscriptionEngine(options = {}) {
  const store = options.store;
  const service = options.service;
  const broadcast = typeof options.broadcast === 'function' ? options.broadcast : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const clock = typeof options.now === 'function' ? options.now : () => new Date().toISOString();

  const hasRead = Boolean(store && typeof store.read === 'function');
  const hasWrite = Boolean(store && typeof store.write === 'function');

  /* -------------------------- collection IO ------------------------------ */

  function loadCollection(name) {
    if (!hasRead) return [];
    try {
      const raw = store.read(name, []);
      return Array.isArray(raw) ? raw.filter(isObject) : [];
    } catch (_) {
      return [];
    }
  }

  function persist(name, value) {
    if (!hasWrite) return false;
    try {
      store.write(name, value);
      return true;
    } catch (error) {
      safeLog(log, `[ldr:subscriptions] could not persist ${name}: ${error && error.message ? error.message : error}`);
      return false;
    }
  }

  function loadSubscriptions() {
    return loadCollection(SUBSCRIPTIONS).slice(0, MAX_SUBSCRIPTIONS);
  }

  function saveSubscriptions(list) {
    return persist(SUBSCRIPTIONS, list.slice(0, MAX_SUBSCRIPTIONS));
  }

  function loadDigests() {
    return loadCollection(DIGESTS).slice(0, MAX_DIGESTS);
  }

  function saveDigests(list) {
    return persist(DIGESTS, list.slice(0, MAX_DIGESTS));
  }

  function findSubscription(id) {
    const cleanId = contracts.cleanText(id, 120);
    if (!cleanId) return null;
    return loadSubscriptions().find((sub) => sub.id === cleanId) || null;
  }

  /** Coerce a stored subscription into a clean, bounded runtime shape. */
  function normalizeStored(sub) {
    const engines = cleanEngines(sub.engines);
    const scope = contracts.EGRESS_SCOPES.includes(sub.scope) ? sub.scope : contracts.DEFAULT_EGRESS;
    const strategy = contracts.STRATEGIES.includes(sub.strategy) ? sub.strategy : undefined;
    const frequency = ['daily', 'weekly', 'custom'].includes(sub.frequency) ? sub.frequency : 'daily';
    const seen = Array.isArray(sub.seenUrls)
      ? sub.seenUrls.map((url) => contracts.cleanText(url, 500)).filter(Boolean).slice(0, MAX_SEEN_URLS)
      : [];
    return {
      id: contracts.cleanText(sub.id, 120),
      name: contracts.cleanText(sub.name !== undefined ? sub.name : sub.title, 120),
      query: contracts.cleanText(sub.query, 500),
      frequency,
      schedule: cleanSchedule(sub.schedule, frequency),
      engines: engines && engines.length ? engines : [],
      scope,
      strategy,
      enabled: sub.enabled !== false,
      createdAt: typeof sub.createdAt === 'string' ? sub.createdAt : timestamp(clock),
      lastRunAt: typeof sub.lastRunAt === 'string' ? sub.lastRunAt : undefined,
      lastDigestId: typeof sub.lastDigestId === 'string' ? sub.lastDigestId : undefined,
      seenUrls: seen
    };
  }

  /* --------------------------- public API -------------------------------- */

  function create(params) {
    try {
      const source = isObject(params) ? params : {};
      const name = contracts.cleanText(source.name !== undefined ? source.name : source.title, 120);
      if (!name) throw Object.assign(new Error('Give the subscription a name.'), { code: contracts.CODES.invalid });
      const query = contracts.normalizeQuery(source.query);
      const frequency = ['daily', 'weekly', 'custom'].includes(String(source.frequency || 'daily'))
        ? String(source.frequency)
        : 'daily';
      const engines = source.engines === undefined && source.engine === undefined
        ? []
        : cleanEngines(source.engines !== undefined ? source.engines : source.engine);
      if (engines === null) throw Object.assign(new Error('Unknown research engine.'), { code: contracts.CODES.invalid });
      const scopeRaw = source.scope !== undefined ? source.scope : source.egress;
      const scope = scopeRaw === undefined ? contracts.DEFAULT_EGRESS : contracts.cleanText(scopeRaw, 40);
      if (!contracts.EGRESS_SCOPES.includes(scope)) throw Object.assign(new Error('Unknown egress scope.'), { code: contracts.CODES.invalid });
      let strategy;
      if (source.strategy !== undefined && source.strategy !== null && source.strategy !== '') {
        strategy = contracts.cleanText(source.strategy, 40);
        if (!contracts.STRATEGIES.includes(strategy)) throw Object.assign(new Error('Unknown research strategy.'), { code: contracts.CODES.invalid });
      }
      const createdAt = timestamp(clock);
      const subscription = {
        id: contracts.makeId('sub'),
        name,
        query,
        frequency,
        schedule: cleanSchedule(source.schedule, frequency),
        engines,
        scope,
        strategy,
        enabled: source.enabled !== false,
        createdAt,
        lastRunAt: undefined,
        lastDigestId: undefined,
        seenUrls: []
      };
      const list = loadSubscriptions();
      list.push(subscription);
      if (!saveSubscriptions(list)) {
        return fail(new Error('The subscription could not be saved.'), contracts.CODES.error);
      }
      return valueEnvelope(subscription);
    } catch (error) {
      return fail(error, contracts.CODES.invalid);
    }
  }

  function list() {
    try {
      const items = loadSubscriptions().map((sub) => {
        const clean = normalizeStored(sub);
        const next = nextScheduledMs(clean);
        return Object.assign(clean, { nextRun: next ? new Date(next).toISOString() : '' });
      });
      return contracts.ok(items);
    } catch (error) {
      return fail(error);
    }
  }

  function update(id, patch) {
    try {
      const cleanId = contracts.cleanText(id, 120);
      if (!cleanId) throw Object.assign(new Error('Unknown subscription.'), { code: contracts.CODES.notFound });
      const source = isObject(patch) ? patch : {};
      const list = loadSubscriptions();
      const index = list.findIndex((sub) => sub.id === cleanId);
      if (index < 0) throw Object.assign(new Error('Subscription not found.'), { code: contracts.CODES.notFound });
      const current = normalizeStored(list[index]);
      const next = Object.assign({}, current);

      if (source.name !== undefined || source.title !== undefined) {
        const name = contracts.cleanText(source.name !== undefined ? source.name : source.title, 120);
        if (!name) throw Object.assign(new Error('Give the subscription a name.'), { code: contracts.CODES.invalid });
        next.name = name;
      }
      if (source.query !== undefined) next.query = contracts.normalizeQuery(source.query);
      if (source.frequency !== undefined) {
        const frequency = String(source.frequency);
        if (!['daily', 'weekly', 'custom'].includes(frequency)) throw Object.assign(new Error('Unknown frequency.'), { code: contracts.CODES.invalid });
        next.frequency = frequency;
      }
      if (source.schedule !== undefined) next.schedule = cleanSchedule(source.schedule, next.frequency);
      if (source.engines !== undefined || source.engine !== undefined) {
        const engines = cleanEngines(source.engines !== undefined ? source.engines : source.engine);
        if (engines === null) throw Object.assign(new Error('Unknown research engine.'), { code: contracts.CODES.invalid });
        next.engines = engines;
      }
      if (source.scope !== undefined || source.egress !== undefined) {
        const scopeRaw = source.scope !== undefined ? source.scope : source.egress;
        const scope = contracts.cleanText(scopeRaw, 40);
        if (!contracts.EGRESS_SCOPES.includes(scope)) throw Object.assign(new Error('Unknown egress scope.'), { code: contracts.CODES.invalid });
        next.scope = scope;
      }
      if (source.strategy !== undefined) {
        if (source.strategy === null || source.strategy === '') next.strategy = undefined;
        else {
          const strategy = contracts.cleanText(source.strategy, 40);
          if (!contracts.STRATEGIES.includes(strategy)) throw Object.assign(new Error('Unknown research strategy.'), { code: contracts.CODES.invalid });
          next.strategy = strategy;
        }
      }
      if (source.enabled !== undefined) next.enabled = source.enabled !== false;

      list[index] = next;
      if (!saveSubscriptions(list)) return fail(new Error('The subscription could not be saved.'), contracts.CODES.error);
      return valueEnvelope(next);
    } catch (error) {
      return fail(error, contracts.CODES.invalid);
    }
  }

  function remove(id) {
    try {
      const cleanId = contracts.cleanText(id, 120);
      if (!cleanId) throw Object.assign(new Error('Unknown subscription.'), { code: contracts.CODES.notFound });
      const list = loadSubscriptions();
      const remaining = list.filter((sub) => sub.id !== cleanId);
      if (remaining.length === list.length) throw Object.assign(new Error('Subscription not found.'), { code: contracts.CODES.notFound });
      if (!saveSubscriptions(remaining)) return fail(new Error('The subscription could not be saved.'), contracts.CODES.error);
      return contracts.ok({ id: cleanId, removed: true });
    } catch (error) {
      return fail(error, contracts.CODES.notFound);
    }
  }

  /** Attempt an optional LLM/strategy summary; fall back to an honest digest. */
  async function makeSummary(query, items, strategy) {
    if (items.length && typeof service === 'object' && service && typeof service.summarize === 'function') {
      try {
        const response = await service.summarize({ query, items, strategy });
        if (response && response.ok === false) throw new Error(response.error || 'Summary failed.');
        const text = isObject(response) && response.value !== undefined ? response.value : response;
        const summary = isObject(text) ? (text.summary !== undefined ? text.summary : text.text) : text;
        if (typeof summary === 'string' && summary.trim()) return contracts.cleanText(summary, 4000);
      } catch (error) {
        safeLog(log, `[ldr:subscriptions] summary failed: ${error && error.message ? error.message : error}`);
      }
    }
    return deterministicSummary(query, items);
  }

  /** Run one subscription; always resolves to an envelope, never rejects. */
  async function run(id) {
    try {
      const subscription = findSubscription(id);
      if (!subscription) throw Object.assign(new Error('Subscription not found.'), { code: contracts.CODES.notFound });
      const clean = normalizeStored(subscription);
      const query = contracts.normalizeQuery(clean.query);
      const createdAt = timestamp(clock);

      const stats = { found: 0, newSkipped: 0, failed: 0 };
      let rawResults = [];
      let searchError = '';
      try {
        if (!service || typeof service.search !== 'function') throw new Error('No search service is available.');
        const response = await service.search({
          query,
          engines: clean.engines,
          limit: SEARCH_LIMIT,
          scope: clean.scope,
          egress: clean.scope,
          strategy: clean.strategy
        });
        if (response && response.ok === false) throw new Error(response.error || 'Search failed.');
        rawResults = extractResults(response);
      } catch (error) {
        searchError = error && error.message ? error.message : String(error);
        stats.failed += 1;
        safeLog(log, `[ldr:subscriptions] search failed for ${clean.id}: ${searchError}`);
      }

      const rawLimited = rawResults.slice(0, SEARCH_LIMIT * 2);
      stats.found = rawLimited.length;

      const seenSet = new Set(clean.seenUrls);
      const items = [];
      for (const raw of rawLimited) {
        const item = cleanResult(raw);
        if (!item) {
          stats.failed += 1;
          continue;
        }
        if (seenSet.has(item.url)) {
          stats.newSkipped += 1;
          continue;
        }
        seenSet.add(item.url);
        if (items.length < MAX_ITEMS) items.push(item);
      }

      const seenUrls = Array.from(seenSet).slice(0, MAX_SEEN_URLS);
      const summary = await makeSummary(query, items, clean.strategy);
      const digest = {
        id: contracts.makeId('digest'),
        subscriptionId: clean.id,
        query,
        items,
        summary,
        createdAt,
        stats
      };
      if (searchError) digest.error = contracts.cleanText(searchError, 300);

      // Persist the digest and the evolved subscription history together. A
      // failed digest write is surfaced; a failed history write is logged (the
      // digest is still valid, it may just re-report items on the next run).
      const digests = loadDigests();
      digests.unshift(digest);
      if (!saveDigests(digests)) {
        return fail(new Error('The digest could not be saved.'), contracts.CODES.error);
      }

      const subscriptions = loadSubscriptions();
      const index = subscriptions.findIndex((sub) => sub.id === clean.id);
      if (index >= 0) {
        const updated = Object.assign({}, normalizeStored(subscriptions[index]), {
          seenUrls,
          lastRunAt: createdAt,
          lastDigestId: digest.id
        });
        subscriptions[index] = updated;
        if (!saveSubscriptions(subscriptions)) {
          safeLog(log, `[ldr:subscriptions] could not update seen-URL history for ${clean.id}`);
        }
      }

      safeBroadcast(broadcast, contracts.EVENTS.digest, {
        type: contracts.EVENTS.digest,
        subscriptionId: clean.id,
        digestId: digest.id,
        itemCount: items.length,
        createdAt
      });

      return contracts.ok(digest);
    } catch (error) {
      return fail(error, contracts.CODES.error);
    }
  }

  /** Run every enabled subscription whose derived next slot is due (no timers). */
  async function runDue() {
    try {
      const nowMs = Date.now();
      const due = loadSubscriptions().filter((sub) => {
        if (sub.enabled === false) return false;
        const at = nextScheduledMs(normalizeStored(sub));
        return at !== null && at <= nowMs;
      });
      const digests = [];
      // Sequential by design: each run evolves the shared seen-URL history.
      for (const sub of due) {
        const result = await run(sub.id);
        if (result && result.ok && result.value) digests.push(result.value);
      }
      return contracts.ok(digests);
    } catch (error) {
      return fail(error);
    }
  }

  function listDigests() {
    try {
      return contracts.ok(loadDigests());
    } catch (error) {
      return fail(error);
    }
  }

  function removeDigest(id) {
    try {
      const cleanId = contracts.cleanText(id, 120);
      if (!cleanId) throw Object.assign(new Error('Unknown digest.'), { code: contracts.CODES.notFound });
      const digests = loadDigests();
      const remaining = digests.filter((digest) => digest.id !== cleanId);
      if (remaining.length === digests.length) throw Object.assign(new Error('Digest not found.'), { code: contracts.CODES.notFound });
      if (!saveDigests(remaining)) return fail(new Error('The digest could not be saved.'), contracts.CODES.error);
      return contracts.ok({ id: cleanId, removed: true });
    } catch (error) {
      return fail(error, contracts.CODES.notFound);
    }
  }

  /** Deterministically derived ISO instant of the next scheduled run. */
  function nextRun(subscription) {
    try {
      const clean = normalizeStored(isObject(subscription) ? subscription : {});
      const at = nextScheduledMs(clean);
      return at === null ? '' : new Date(at).toISOString();
    } catch (_) {
      return '';
    }
  }

  return {
    create,
    list,
    update,
    remove,
    run,
    runDue,
    listDigests,
    removeDigest,
    nextRun
  };
}

module.exports = {
  createSubscriptionEngine,
  SUBSCRIPTIONS,
  DIGESTS,
  MAX_DIGESTS,
  MAX_SEEN_URLS
};
