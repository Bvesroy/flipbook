/* ============================================================================
   Research Discovery: the connector contract.

   Every academic source in this module is a plain object with the same shape,
   and nothing above this layer knows which API it is talking to. That is what
   makes the registry swappable and what lets a single dead source degrade a
   discovery run instead of failing it.

   The contract:

     id           stable identifier, also the `sources` value stored on a paper
     label        what the reader sees as the attribution
     tier         1 | 2 | 3 — used to order and to group in settings
     needs        ['key'] | ['email'] | [] — what must be configured to enable it
     capabilities which verbs the API actually supports

   Capabilities are *declared per source* rather than assumed. arXiv has no
   forward-citation endpoint and Crossref has no full text; a registry that
   pretended otherwise would produce a panel full of absent data presented as
   "none found", which is a lie about the literature.

     search(ctx, params)         -> raw[] records for a topic query
     byIdentifier(ctx, ids)      -> raw|null for one known paper
     references(ctx, ids, limit) -> raw[] the paper cites
     citations(ctx, ids, limit)  -> raw[] that cite the paper

   A connector never normalises, never deduplicates, never ranks and never
   caches: it fetches and parses. Everything else happens once, above.

   Failure vocabulary (`reason`) is shared with the finder so the UI has one set
   of words: 'network' | 'auth' | 'blocked' | 'invalid' | 'timeout' | 'unsupported'.
   ========================================================================== */

const { MAX_RESULTS_PER_SOURCE } = require('../constants');

/** The reason a request failed, in the vocabulary the rest of the app speaks. */
function reasonFor(res) {
  if (!res) return 'network';
  if (res.reason === 'auth') return 'auth';
  if (res.reason === 'blocked') return 'blocked';
  if (res.reason === 'timeout') return 'timeout';
  if (res.reason === 'unsupported') return 'unsupported';
  if (res.reason === 'invalid') return 'invalid';
  if (res.status === 401 || res.status === 403) return 'auth';
  if (res.status === 429) return 'blocked';
  return 'network';
}

/** A failure object a connector returns instead of throwing. */
function failed(source, reason, detail) {
  return { ok: false, reason: reasonFor({ reason }), source, detail: detail || null, records: [] };
}

/** A success envelope. */
function ok(source, records) {
  return { ok: true, reason: 'ok', source, records: Array.isArray(records) ? records : [] };
}

function sleep(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      const err = new Error('Cancelled');
      err.name = 'AbortError';
      reject(err);
    }
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * GET + parse JSON, with timeout, signal, headers, and exponential backoff retry.
 * Returns `{ ok, json, reason }` and never throws.
 *
 * @param {object} ctx
 * @param {string} url
 * @param {{ headers?: object, timeoutMs?: number, maxRetries?: number }} [options]
 */
async function getJson(ctx, url, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || Number(ctx.settings && ctx.settings.requestTimeoutMs) || 15000;
  const headers = { accept: 'application/json', ...(options.headers || {}) };
  const maxRetries = Number.isFinite(options.maxRetries) ? options.maxRetries : 2;

  let attempt = 0;
  while (true) {
    let res;
    try {
      res = await ctx.http.getJson(url, { headers, timeoutMs, signal: ctx.signal });
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) {
        return { ok: false, reason: 'timeout', error: 'cancelled' };
      }
      if (attempt < maxRetries) {
        attempt += 1;
        const delay = Math.min(300 * Math.pow(2, attempt - 1) + Math.random() * 100, 3000);
        await sleep(delay, ctx.signal);
        continue;
      }
      return { ok: false, reason: 'network', error: err && err.message ? err.message : 'request failed' };
    }

    if (!res || !res.ok) {
      const reason = reasonFor(res);
      // Transient failures (5xx or temporary network glitch)
      const isTransient = res && (res.status >= 500 || res.reason === 'network');
      if (isTransient && attempt < maxRetries) {
        attempt += 1;
        const delay = Math.min(300 * Math.pow(2, attempt - 1) + Math.random() * 100, 3000);
        await sleep(delay, ctx.signal);
        continue;
      }
      return { ok: false, reason, status: res && res.status, headers: (res && res.headers) || {} };
    }

    if (!res.json || typeof res.json !== 'object') {
      return { ok: false, reason: 'invalid', status: res && res.status };
    }

    return { ok: true, json: res.json, status: res.status, headers: res.headers || {} };
  }
}

/** GET + parse text (Atom, XML, plain text) with exponential backoff retry. */
async function getText(ctx, url, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || Number(ctx.settings && ctx.settings.requestTimeoutMs) || 15000;
  const headers = { ...(options.headers || {}) };
  const maxRetries = Number.isFinite(options.maxRetries) ? options.maxRetries : 2;

  let attempt = 0;
  while (true) {
    let res;
    try {
      res = await ctx.http.getText(url, { headers, timeoutMs, signal: ctx.signal });
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) {
        return { ok: false, reason: 'timeout', error: 'cancelled' };
      }
      if (attempt < maxRetries) {
        attempt += 1;
        const delay = Math.min(300 * Math.pow(2, attempt - 1) + Math.random() * 100, 3000);
        await sleep(delay, ctx.signal);
        continue;
      }
      return { ok: false, reason: 'network', error: err && err.message ? err.message : 'request failed' };
    }

    if (!res || !res.ok) {
      const isTransient = res && (res.status >= 500 || res.reason === 'network');
      if (isTransient && attempt < maxRetries) {
        attempt += 1;
        const delay = Math.min(300 * Math.pow(2, attempt - 1) + Math.random() * 100, 3000);
        await sleep(delay, ctx.signal);
        continue;
      }
      return { ok: false, reason: reasonFor(res), status: res && res.status };
    }

    return { ok: true, text: res.text || '', status: res.status, headers: res.headers || {} };
  }
}

/** Clamp a per-source limit into the range the APIs accept. */
function clampLimit(limit) {
  const value = Number(limit);
  if (!Number.isFinite(value) || value <= 0) return 10;
  return Math.min(Math.max(Math.trunc(value), 1), MAX_RESULTS_PER_SOURCE);
}

/** `YYYY-MM-DD` for a date an API filter expects. */
function isoDay(year, month = 1, day = 1) {
  const y = Number(year);
  if (!Number.isFinite(y)) return null;
  const m = String(Math.min(Math.max(Number(month) || 1, 1), 12)).padStart(2, '0');
  const d = String(Math.min(Math.max(Number(day) || 1, 1), 28)).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** A date `n` years before today, as YYYY-MM-DD. */
function yearsAgo(years, now = Date.now) {
  const date = new Date(now());
  date.setUTCFullYear(date.getUTCFullYear() - Math.max(0, Number(years) || 0));
  return date.toISOString().slice(0, 10);
}

/**
 * The query text a connector should send.
 *
 * `params` carries three strings, and they are not interchangeable:
 *   query   the whole sentence the reader or the extractor produced
 *   terms   the extracted keyphrases, which is what a strict API wants
 *   title   the anchor paper's title, for a similarity search
 *
 * A connector picks the one its API handles best rather than joining all three,
 * because `"a survey of X" AND "X" AND "methods"` returns nothing on most of
 * these APIs.
 */
function queryText(params = {}, preference = 'terms') {
  const terms = Array.isArray(params.terms) ? params.terms.filter(Boolean) : [];
  const fromTerms = terms.slice(0, 6).join(' ');
  const query = String(params.query || '').trim();
  const title = String(params.title || '').trim();
  if (preference === 'title') return title || fromTerms || query;
  if (preference === 'query') return query || fromTerms || title;
  return fromTerms || title || query;
}

/** True when a year filter should be applied at all. */
function hasYearFilter(params = {}) {
  return Number.isFinite(Number(params.yearFrom)) || Number.isFinite(Number(params.yearTo));
}

/**
 * The extracted keyphrases as a list, falling back to the query sentence.
 *
 * Several APIs treat an unquoted multi-word string as an implicit OR already
 * (OpenAlex, Semantic Scholar, Crossref), and several treat it as a phrase that
 * must appear verbatim (Europe PMC, PubMed, HAL). Those in the second group use
 * this helper to build an explicit OR of short phrases, because a fifteen-word
 * phrase search is a query that either returns nothing or times out.
 */
function termList(params = {}, max = 4) {
  const terms = Array.isArray(params.terms) ? params.terms.filter(Boolean).slice(0, max) : [];
  if (terms.length) return terms;
  const query = String(params.query || '').trim();
  if (query) return [query];
  const title = String(params.title || '').trim();
  return title ? [title] : [];
}

/**
 * `"a" OR "b"` for the strict-phrase APIs. Every term is quoted so an API that
 * tokenises on spaces keeps a keyphrase whole.
 */
function orQuery(params = {}, { max = 4, quote = true } = {}) {
  return termList(params, max)
    .map((term) => String(term).replace(/["'\\]/g, ' ').trim())
    .filter(Boolean)
    .map((term) => (quote ? `"${term}"` : term))
    .join(' OR ');
}

/** Keep a raw record only when its year is inside the requested window. */
function yearInRange(record, params = {}) {
  const year = Number(record && (record.year || record.publicationYear || record.publishedYear));
  if (!Number.isFinite(year)) return true; // undated records are not excluded
  const from = Number(params.yearFrom);
  const to = Number(params.yearTo);
  if (Number.isFinite(from) && year < from) return false;
  if (Number.isFinite(to) && year > to) return false;
  return true;
}

/**
 * Identify the one paper a `byIdentifier` call is about, from whichever
 * identifier the caller has. Every connector picks the identifier it understands
 * best; `null` means "I cannot answer this one" and is a valid, expected reply.
 */
function bestIdentifier(ids = {}) {
  return {
    doi: ids.doi ? String(ids.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '') : null,
    arxivId: ids.arxivId ? String(ids.arxivId).replace(/v\d+$/, '') : null,
    pmid: ids.pmid ? String(ids.pmid) : null,
    pmcid: ids.pmcid ? String(ids.pmcid) : null,
    openalexId: ids.openalexId ? String(ids.openalexId).match(/W\d{5,}/)?.[0] || null : null,
    semanticScholarId: ids.semanticScholarId ? String(ids.semanticScholarId) : null,
    coreId: ids.coreId ? String(ids.coreId) : null,
    isbn: ids.isbn ? String(ids.isbn) : null
  };
}

/** Empty capability set; a connector overrides only what it supports. */
function noCapabilities() {
  return {
    search: false,
    byIdentifier: false,
    references: false,
    citations: false,
    openAccess: false,
    downloadUrl: false,
    fullText: false
  };
}

/**
 * Build a connector, filling in the verbs it did not implement with honest
 * refusals instead of letting an `undefined` surface as a crash at call time.
 */
function makeSource(definition) {
  const capabilities = { ...noCapabilities(), ...(definition.capabilities || {}) };
  const source = {
    id: definition.id,
    label: definition.label,
    tier: definition.tier || 1,
    needs: definition.needs || [],
    capabilities,
    home: definition.home || '',
    note: definition.note || '',
    search: capabilities.search && typeof definition.search === 'function' ? definition.search : null,
    byIdentifier: capabilities.byIdentifier && typeof definition.byIdentifier === 'function' ? definition.byIdentifier : null,
    references: capabilities.references && typeof definition.references === 'function' ? definition.references : null,
    citations: capabilities.citations && typeof definition.citations === 'function' ? definition.citations : null,
    resolveDownloadUrl: typeof definition.resolveDownloadUrl === 'function'
      ? (first, second) => {
          if (second !== undefined) {
            const record = second;
            const ctx = first;
            if (definition.resolveDownloadUrl.length <= 1) {
              return definition.resolveDownloadUrl(record);
            }
            return definition.resolveDownloadUrl(ctx, record);
          }
          return definition.resolveDownloadUrl(first);
        }
      : null,
    testConnection: typeof definition.testConnection === 'function'
      ? definition.testConnection
      : async (ctx) => {
          const started = Date.now();
          try {
            if (capabilities.search && typeof definition.search === 'function') {
              const res = await definition.search(ctx, { query: 'test', limit: 1 });
              return {
                ok: Boolean(res && res.ok),
                source: definition.id,
                reason: res && res.reason ? res.reason : (res && res.ok ? 'ok' : 'network'),
                detail: (res && res.detail) || null,
                latencyMs: Date.now() - started
              };
            }
            return { ok: true, source: definition.id, reason: 'ok', detail: null, latencyMs: Date.now() - started };
          } catch (err) {
            return { ok: false, source: definition.id, reason: 'network', detail: err && err.message, latencyMs: Date.now() - started };
          }
        },
    /** True when the connector has everything it needs to run. */
    ready(settings = {}, secrets = {}) {
      if (typeof definition.ready === 'function') {
        return definition.ready(settings, secrets);
      }
      for (const need of source.needs) {
        if (need === 'key' && !(secrets && (secrets[definition.id] || secrets[`${definition.id}ApiKey`]))) return false;
        if (need === 'email' && !(settings && settings.unpaywallEmail) && !(secrets && secrets.email)) return false;
      }
      return true;
    }
  };
  return source;
}

module.exports = {
  reasonFor,
  failed,
  ok,
  getJson,
  getText,
  clampLimit,
  isoDay,
  yearsAgo,
  queryText,
  termList,
  orQuery,
  hasYearFilter,
  yearInRange,
  bestIdentifier,
  makeSource,
  noCapabilities
};
