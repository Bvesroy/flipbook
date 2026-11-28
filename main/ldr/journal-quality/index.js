/* ============================================================================
   Local Deep Research bridge — journal quality scoring.

   Deterministic, dependency-free reputation scoring for journals. The score is
   a pure function of *real* signals only:

     - allowlist signals obtained live from OpenAlex / DOAJ through the injected
       `http.getJson` client (never a direct fetch), and
     - a short, hand-curated bundle of documented predatory warning-sign text
       patterns plus the two allowlist signal definitions.

   Honesty rules enforced here:
     - No injected http (or no valid ISSN) => no live query. With no signals at
       all, `score` is null and `band` is 'unknown' — a number is never invented.
     - The bundled catalog is explicitly labelled as a small curated heuristic
       set, NOT an exhaustive blacklist. No "we checked N hundred thousand
       journals" style claim is made anywhere; the only counts reported are the
       real array lengths of the bundled lists.
     - A cached average is not presented as complete: unknown results are
       excluded, not counted as zero.

   Return shape: the module contract specifies plain values directly
   (`{issn,title,score,band,signals,source}` and an array from `sources()` used
   with `.map()`), so this module opts out of the generic `{ok,value}` envelope;
   wrapping for IPC is the service layer's job (see contracts.ok/fail). Every
   public method is nevertheless throw-free.

   Nothing here imports Electron, touches the DOM, or opens a socket.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const COLLECTION = 'journal-quality';
const CACHE_VERSION = 1;
const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_BATCH = 100;
const ISSN_RE = /^\d{7}[\dxX]$/;

const OPENALEX_URL = 'https://api.openalex.org/sources/issn/';
const DOAJ_URL = 'https://doaj.org/api/v2/search/journals/issn:';
const SCORE_MODEL = 'v1-neutral50-doaj22-openalex16-predatory-weights';

/**
 * Small curated bundle of documented predatory warning signs. Each entry is a
 * heuristic text pattern, NOT a claim that any specific journal is predatory
 * and NOT part of an exhaustive blacklist. Weights are the penalty subtracted
 * when the pattern is observed in a title/name from real input.
 */
const PREDATORY_INDICATORS = Object.freeze([
  { id: 'predatory',              label: 'Explicit "predatory" wording',          pattern: /predatory/i,                                              weight: 30 },
  { id: 'fake-impact-factor',     label: 'Claimed fake impact factor',           pattern: /fake impact factor|fabricated impact factor/i,            weight: 30 },
  { id: 'paper-mill',             label: 'Paper-mill / fabricated peer review',  pattern: /paper mill|fake peer\s*review|bogus peer\s*review/i,      weight: 28 },
  { id: 'hijacked-journal',       label: 'Hijacked journal warning',             pattern: /hijacked journal|hijacked/i,                                weight: 28 },
  { id: 'fake-editorial-board',   label: 'Bogus / fake editorial board',         pattern: /bogus editorial board|fake editorial board/i,              weight: 24 },
  { id: 'misleading-indexing',    label: 'Misleading indexing claim',            pattern: /misleading indexing|fake indexing|false indexing/i,        weight: 24 },
  { id: 'spam-solicitation',      label: 'Unsolicited spam solicitation',        pattern: /spam solicitation|mass email solicitation/i,               weight: 20 },
  { id: 'hidden-apc',             label: 'Undisclosed processing charges',       pattern: /hidden apc|undisclosed (?:article )?processing (?:charge|fee)/i, weight: 18 }
]);

/** Positive allowlist signal definitions. */
const ALLOWLIST_SIGNALS = Object.freeze([
  { id: 'doaj-indexed',     label: 'Indexed in DOAJ',     source: 'doaj' },
  { id: 'openalex-indexed', label: 'Indexed in OpenAlex', source: 'openalex' }
]);

/** Deterministic score weights. Higher score = better reputation. */
const WEIGHTS = Object.freeze({
  neutral: 50,
  doajIndexed: 22,
  openalexIndexed: 16,
  openalexOa: 4,
  openalexCore: 4,
  maxPenalty: 90
});

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                                */
/* -------------------------------------------------------------------------- */

function safeLog(log, message) {
  try { log(message); } catch (_) { /* logging is best-effort */ }
}

function cleanText(raw, max) {
  return contracts.cleanText(raw, max);
}

/** Normalise an ISSN to `NNNN-NNNX`, or '' when it is not a valid ISSN. */
function normalizeIssn(raw) {
  const compact = cleanText(raw, 32).replace(/[\s-]/g, '');
  if (!ISSN_RE.test(compact)) return '';
  return `${compact.slice(0, 4)}-${compact.slice(4).toUpperCase()}`;
}

function cacheKey(issn, title) {
  if (issn) return `issn:${issn.toUpperCase()}`;
  const t = cleanText(title, 200).toLowerCase();
  return t ? `title:${t}` : '';
}

function parseInput(input) {
  if (typeof input === 'string') {
    const text = cleanText(input, 200);
    const issn = normalizeIssn(text);
    return issn ? { issn, title: '' } : { issn: '', title: text };
  }
  const obj = input && typeof input === 'object' ? input : {};
  return {
    issn: normalizeIssn(obj.issn || obj.ISSN || obj.issnl),
    title: cleanText(obj.title || obj.name || obj.display_name, 200)
  };
}

function bandFor(score) {
  if (score >= 75) return 'high';
  if (score >= 45) return 'medium';
  return 'low';
}

function summarizeBands(results) {
  const counts = { high: 0, medium: 0, low: 0, unknown: 0 };
  for (const result of results) {
    const band = result && result.band;
    if (band && Object.prototype.hasOwnProperty.call(counts, band)) counts[band] += 1;
    else counts.unknown += 1;
  }
  return counts;
}

/** Honest description of the bundled catalog — real lengths, no coverage claim. */
function catalogDescriptor() {
  return {
    predatoryIndicators: PREDATORY_INDICATORS.length,
    allowlistSignals: ALLOWLIST_SIGNALS.length,
    note: 'The bundled catalog is a short, hand-curated set of documented warning-sign ' +
          'patterns and allowlist signals. It is a heuristic, not an exhaustive blacklist, ' +
          'and makes no claim of verified journal counts or comprehensive coverage.'
  };
}

function signal(name, source, weight, detail, positive) {
  return { name, source, weight, detail, positive: !!positive };
}

/** Derive a journal title from the first DOAJ result, if present. */
function doajTitle(doaj) {
  try {
    const first = doaj && Array.isArray(doaj.results) ? doaj.results[0] : null;
    const title = first && first.bibjson ? first.bibjson.title : '';
    return typeof title === 'string' ? title : '';
  } catch (_) {
    return '';
  }
}

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * @param {object}  options
 * @param {object}  [options.store]   collection store with read/write/remove
 * @param {object}  [options.http]    HTTP client exposing async getJson(url, opts)
 * @param {object}  [options.config]  tunables (cacheTtlMs, timeoutMs, now)
 * @param {function}[options.log]     diagnostic logger
 */
function createJournalQuality({ store, http, config, log } = {}) {
  const logger = typeof log === 'function' ? log : () => {};
  const cfg = config && typeof config === 'object' ? config : {};
  const hasRead = Boolean(store && typeof store.read === 'function');
  const hasWrite = Boolean(store && typeof store.write === 'function');

  function now() {
    return typeof cfg.now === 'function' ? cfg.now() : new Date().toISOString();
  }

  function cacheTtlMs() {
    const value = Number(cfg.cacheTtlMs);
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_CACHE_TTL_MS;
  }

  function liveAvailable() {
    return Boolean(http && typeof http.getJson === 'function');
  }

  /* ------------------------------- cache ---------------------------------- */

  function readCache() {
    if (!hasRead) return null;
    try {
      const raw = store.read(COLLECTION, null);
      if (!raw || typeof raw !== 'object' || raw.version !== CACHE_VERSION) return null;
      if (!raw.entries || typeof raw.entries !== 'object') return null;
      return raw;
    } catch (_) {
      return null;
    }
  }

  function writeCache(cache) {
    if (!hasWrite) return false;
    try {
      store.write(COLLECTION, cache);
      return true;
    } catch (_) {
      return false;
    }
  }

  function getCached(key) {
    if (!key) return null;
    const cache = readCache();
    if (!cache) return null;
    const entry = cache.entries[key];
    if (!entry || !entry.result) return null;
    const cachedAt = Date.parse(entry.cachedAt);
    const ttl = cacheTtlMs();
    if (Number.isFinite(cachedAt) && Number.isFinite(ttl) && Date.now() - cachedAt > ttl) return null;
    return entry.result;
  }

  function putCached(key, result) {
    // Unknown results are deliberately not cached: there is nothing real to
    // reuse, and a later-injected http client should be able to try again.
    if (!key || !result || result.band === 'unknown') return false;
    const cache = readCache() || { version: CACHE_VERSION, entries: {} };
    cache.version = CACHE_VERSION;
    if (!cache.entries || typeof cache.entries !== 'object') cache.entries = {};
    cache.entries[key] = { result, cachedAt: now() };
    cache.updatedAt = now();
    return writeCache(cache);
  }

  /* --------------------------- live source queries ------------------------ */

  /** Query one public JSON endpoint through the INJECTED client only. */
  async function getJson(base, issn) {
    let url;
    try {
      // Validate before interpolating a caller-supplied ISSN into a URL.
      url = contracts.assertPublicUrl(base + encodeURIComponent(issn), { httpsOnly: true });
    } catch (_) {
      return null;
    }
    try {
      const response = await http.getJson(url, Number.isFinite(Number(cfg.timeoutMs)) ? { timeoutMs: Number(cfg.timeoutMs) } : undefined);
      if (!response || response.ok === false || !response.json || typeof response.json !== 'object') return null;
      return response.json;
    } catch (err) {
      safeLog(logger, `[journal-quality] live query failed (${base}): ${err && err.message ? err.message : err}`);
      return null;
    }
  }

  /** Curated predatory warning-sign patterns (heuristic) over real text. */
  function bundledPredatory(title, openalex, doaj) {
    const signals = [];
    const haystack = cleanText([title, openalex && openalex.display_name, doajTitle(doaj)].filter(Boolean).join(' '), 500);
    if (haystack) {
      for (const indicator of PREDATORY_INDICATORS) {
        try {
          if (indicator.pattern.test(haystack)) {
            signals.push({
              name: `predatory:${indicator.id}`,
              source: 'bundled-predatory-indicators',
              weight: -indicator.weight,
              positive: false,
              match: indicator.label,
              detail: 'Heuristic text match from a small curated warning-sign list (not a verified blacklist): ' + indicator.label
            });
          }
        } catch (_) { /* a bad pattern never breaks scoring */ }
      }
    }
    return signals;
  }

  /** Allowlist signals derived from real OpenAlex / DOAJ responses. */
  function allowlistSignals(openalex, doaj) {
    const signals = [];
    let doajIndexed = false;
    let doajDetail = '';
    let openalexIndexed = false;
    let isOa = false;
    let isCore = false;

    if (doaj) {
      const results = Array.isArray(doaj.results) ? doaj.results : [];
      const total = Number(doaj.total);
      const confirmed = results.some((entry) => entry && entry.admin && entry.admin.in_doaj === true) ||
                        (Number.isFinite(total) && total > 0);
      if (confirmed) {
        doajIndexed = true;
        doajDetail = `DOAJ search returned ${results.length} matching record(s)`;
      }
    }
    if (openalex) {
      openalexIndexed = true; // a source record exists in the OpenAlex index
      isOa = openalex.is_oa === true;
      isCore = openalex.is_core === true;
      if (openalex.is_in_doaj === true) {
        doajIndexed = true;
        if (!doajDetail) doajDetail = 'DOAJ indexing corroborated by OpenAlex (is_in_doaj = true)';
      }
    }

    if (doajIndexed) signals.push(signal('doaj-indexed', 'doaj', WEIGHTS.doajIndexed, doajDetail || 'Indexed in DOAJ', true));
    if (openalexIndexed) signals.push(signal('openalex-indexed', 'openalex', WEIGHTS.openalexIndexed, 'Source record present in OpenAlex', true));
    if (isOa) signals.push(signal('openalex-is-oa', 'openalex', WEIGHTS.openalexOa, 'OpenAlex reports is_oa = true', true));
    if (isCore) signals.push(signal('openalex-is-core', 'openalex', WEIGHTS.openalexCore, 'OpenAlex reports is_core = true', true));
    return signals;
  }

  /** Synchronous bundled-only signal set (no http, no live query). */
  function buildBundled(title) {
    return { signals: bundledPredatory(title, null, null), checked: [], live: false };
  }

  /** Async live signal set: both APIs are queried through the injected client. */
  async function buildLive(issn, title) {
    const checked = [];
    const openalex = await getJson(OPENALEX_URL, issn);
    if (openalex) checked.push('openalex');
    const doaj = await getJson(DOAJ_URL, issn);
    if (doaj) checked.push('doaj');
    const signals = allowlistSignals(openalex, doaj).concat(bundledPredatory(title, openalex, doaj));
    return { signals, checked, live: checked.length > 0 };
  }

  /** Pure, deterministic score from a signal list. */
  function computeScore(signals) {
    if (!signals.length) return { score: null, band: 'unknown' };
    let total = WEIGHTS.neutral;
    let penalty = 0;
    for (const item of signals) {
      if (item.positive) total += item.weight;
      else penalty += Math.abs(item.weight);
    }
    penalty = Math.min(penalty, WEIGHTS.maxPenalty);
    total = Math.round(Math.max(0, Math.min(100, total - penalty)));
    return { score: total, band: bandFor(total) };
  }

  function unknownResult(input, err) {
    const parsed = (() => { try { return parseInput(input); } catch (_) { return { issn: '', title: '' }; } })();
    const result = {
      issn: parsed.issn,
      title: parsed.title,
      score: null,
      band: 'unknown',
      signals: [],
      source: 'none',
      checkedSources: [],
      live: false,
      model: SCORE_MODEL,
      catalog: catalogDescriptor(),
      evaluatedAt: now(),
      cached: false
    };
    if (err) result.error = contracts.fail(err, 'error').error;
    return result;
  }

  /* ----------------------------- public methods --------------------------- */

  /** Build the public result from a signal set and persist it to cache. */
  function finalize(issn, title, built, key) {
    const computed = computeScore(built.signals);
    const source = built.checked.length
      ? `live:${built.checked.join('+')}`
      : (built.signals.length ? 'bundled' : 'none');
    const result = {
      issn: issn || '',
      title: title || '',
      score: computed.score,
      band: computed.band,
      signals: built.signals,
      source,
      checkedSources: built.checked,
      live: built.live,
      model: SCORE_MODEL,
      catalog: catalogDescriptor(),
      evaluatedAt: now(),
      cached: false
    };
    putCached(key, result);
    return result;
  }

  /**
   * Score one journal by ISSN and/or title. Never throws.
   *
   * Return shape follows the availability of live data: with no injected http
   * (or no valid ISSN) the whole computation is synchronous and a plain result
   * object is returned; when both APIs can be queried an `await`-able Promise
   * of the same result shape is returned. `await score(...)` works in both
   * cases, so IPC callers need no special-casing.
   */
  function score(input) {
    try {
      const { issn, title } = parseInput(input);
      const key = cacheKey(issn, title);

      const cached = getCached(key);
      if (cached) return Object.assign({}, cached, { cached: true });

      if (liveAvailable() && issn) {
        return buildLive(issn, title)
          .then((built) => finalize(issn, title, built, key))
          .catch((err) => {
            safeLog(logger, `[journal-quality] live score failed: ${err && err.message ? err.message : err}`);
            return unknownResult(input, err);
          });
      }

      return finalize(issn, title, buildBundled(title), key);
    } catch (err) {
      safeLog(logger, `[journal-quality] score failed: ${err && err.message ? err.message : err}`);
      return unknownResult(input, err);
    }
  }

  /** Build the public batch envelope from a list of per-record results. */
  function batchResult(list, results) {
    return { total: list.length, scored: results.length, results, bands: summarizeBands(results) };
  }

  /**
   * Score a bounded batch of records. Never throws. Like `score`, it resolves
   * synchronously for bundled-only work and returns an `await`-able Promise
   * when any record needs a live query.
   */
  function batch(records) {
    try {
      const list = Array.isArray(records) ? records : [];
      const slice = list.slice(0, MAX_BATCH);
      const needsLive = liveAvailable() && slice.some((record) => {
        try { return Boolean(parseInput(record).issn); } catch (_) { return false; }
      });

      if (needsLive) {
        return (async () => {
          const results = [];
          for (const record of slice) {
            try {
              results.push(await score(record));
            } catch (err) {
              safeLog(logger, `[journal-quality] batch item failed: ${err && err.message ? err.message : err}`);
              results.push(unknownResult(record, err));
            }
          }
          return batchResult(list, results);
        })().catch((err) => {
          safeLog(logger, `[journal-quality] batch failed: ${err && err.message ? err.message : err}`);
          return { total: 0, scored: 0, results: [], bands: summarizeBands([]), error: contracts.fail(err, 'error').error };
        });
      }

      const results = slice.map((record) => {
        try {
          return score(record);
        } catch (err) {
          safeLog(logger, `[journal-quality] batch item failed: ${err && err.message ? err.message : err}`);
          return unknownResult(record, err);
        }
      });
      return batchResult(list, results);
    } catch (err) {
      safeLog(logger, `[journal-quality] batch failed: ${err && err.message ? err.message : err}`);
      return { total: 0, scored: 0, results: [], bands: summarizeBands([]), error: contracts.fail(err, 'error').error };
    }
  }

  /** Descriptors for every signal source, with honest bundled catalog sizes. */
  function sources() {
    const live = liveAvailable();
    return [
      {
        id: 'openalex',
        name: 'OpenAlex source index',
        kind: 'api',
        live,
        url: OPENALEX_URL + '<issn>',
        note: 'Queried through the injected http.getJson only when a client and a valid ISSN are available.'
      },
      {
        id: 'doaj',
        name: 'DOAJ journal directory',
        kind: 'api',
        live,
        url: DOAJ_URL + '<issn>',
        note: 'Queried through the injected http.getJson only when a client and a valid ISSN are available.'
      },
      {
        id: 'bundled-predatory-indicators',
        name: 'Curated predatory warning-sign patterns',
        kind: 'bundled',
        count: PREDATORY_INDICATORS.length,
        note: 'Short hand-curated warning-sign patterns. Heuristic text matches, not a verified blacklist; no coverage claim.'
      },
      {
        id: 'bundled-allowlist',
        name: 'Allowlist signal definitions',
        kind: 'bundled',
        count: ALLOWLIST_SIGNALS.length,
        note: 'The DOAJ-indexed and OpenAlex-indexed positive signals.'
      }
    ];
  }

  /** Aggregate the cached scores for a UI dashboard. Never throws. */
  function dashboard() {
    try {
      const cache = readCache();
      const entries = cache && cache.entries ? cache.entries : {};
      const results = Object.keys(entries)
        .map((key) => entries[key] && entries[key].result)
        .filter(Boolean);
      const bySource = {};
      for (const result of results) {
        const name = result.source || 'none';
        bySource[name] = (bySource[name] || 0) + 1;
      }
      const scored = results.filter((result) => Number.isFinite(result.score));
      const averageScore = scored.length
        ? Math.round(scored.reduce((sum, result) => sum + result.score, 0) / scored.length)
        : null;
      return {
        cached: results.length,
        bands: summarizeBands(results),
        bySource,
        averageScore,
        model: SCORE_MODEL,
        sources: sources(),
        note: 'averageScore uses only cached results with a numeric score; unknown results are excluded, never counted as zero.'
      };
    } catch (err) {
      safeLog(logger, `[journal-quality] dashboard failed: ${err && err.message ? err.message : err}`);
      return {
        cached: 0,
        bands: summarizeBands([]),
        bySource: {},
        averageScore: null,
        model: SCORE_MODEL,
        sources: sources()
      };
    }
  }

  /** Invalidate the cache so subsequent score() calls re-query live sources. */
  function refresh() {
    try {
      const cache = readCache();
      const cleared = cache && cache.entries ? Object.keys(cache.entries).length : 0;
      if (hasWrite) writeCache({ version: CACHE_VERSION, entries: {}, updatedAt: now() });
      return {
        cleared,
        refreshedAt: now(),
        note: 'Cached journal scores invalidated; subsequent score() calls re-evaluate from live and bundled sources.'
      };
    } catch (err) {
      safeLog(logger, `[journal-quality] refresh failed: ${err && err.message ? err.message : err}`);
      return { cleared: 0, refreshedAt: now(), error: contracts.fail(err, 'error').error };
    }
  }

  return { score, batch, dashboard, sources, refresh };
}

module.exports = {
  createJournalQuality,
  COLLECTION,
  PREDATORY_INDICATORS,
  ALLOWLIST_SIGNALS,
  WEIGHTS,
  SCORE_MODEL
};
