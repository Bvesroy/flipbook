/* ============================================================================
   arXiv API client.

   One queue, one connection, at least three seconds between request starts, a
   persistent response cache, and request de-duplication. That is the shape
   arXiv's API terms ask for:

     https://info.arxiv.org/help/api/tou.html
     "We ask that you make no more than one request every three seconds, and
      that you make a single connection at a time."

   The same rules apply whatever the user does in the UI: a search, a category
   browse and a paper lookup all arrive here and are serialised. The client is
   the only place in the app that talks to export.arxiv.org, and it never
   parallelises itself.

   The endpoint is public and unauthenticated (verified against the live API:
   HTTP 200, no key, no Authorization header). No credential handling is
   implemented because arXiv does not offer authenticated legacy access; the
   Api-Key is not used as a token, and there is nothing to store in the Keychain.
   ========================================================================== */

const { parseFeed, parseSingle, isArxivId, oneLine } = require('./atom');

const API_ENDPOINT = 'https://export.arxiv.org/api/query';
const USER_AGENT = 'Flipbook/1.0 (arXiv research portal; +https://arxiv.org/help/api/tou)';
const MIN_INTERVAL_MS = 3000;      // arXiv's documented limit
const MAX_ATTEMPTS = 3;
const MAX_RESULTS_CAP = 2000;      // arXiv's documented per-request maximum
const SEARCH_TTL_MS = 10 * 60 * 1000;
const PAPER_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 300;

class ArxivError extends Error {
  constructor(message, { code = 'error', status = null, retryAfterMs = null, cause = null } = {}) {
    super(message);
    this.name = 'ArxivError';
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    if (cause) this.cause = cause;
  }
}

// ------------------------------ query building ------------------------------

/** Search fields the legacy API understands, with their query prefixes. */
const FIELDS = {
  all: 'all',
  title: 'ti',
  author: 'au',
  abstract: 'abs',
  category: 'cat',
  comment: 'co',
  journal: 'jr',
  id: 'id'
};

// Sample the API's own sort keys as well as friendlier aliases: a caller reading
// arXiv's docs writes `submittedDate`, and an unknown key must not silently
// degrade to relevance ordering while appearing to be honoured.
const SORTS = {
  relevance: 'relevance',
  newest: 'submittedDate',
  submittedDate: 'submittedDate',
  updated: 'lastUpdatedDate',
  lastUpdatedDate: 'lastUpdatedDate',
  oldest: 'submittedDate'
};

/**
 * Quote a term so the API treats it as one phrase.
 *
 * This matters more than it looks: `search_query=all:quantum computing` is
 * parsed by arXiv as `all:quantum OR all:computing`, which is how a search for a
 * phrase quietly becomes a search for either word. Everything the UI supplies is
 * quoted unless the caller opted into raw syntax.
 */
function quoteTerm(term) {
  const text = oneLine(term);
  if (!text) return '';
  if (/^".*"$/.test(text)) return text;
  // Explicit boolean syntax from an advanced query is passed through untouched.
  if (/\b(AND|OR|ANDNOT)\b/.test(text) || /[a-z]+:/.test(text)) return text;
  return `"${text.replace(/"/g, '')}"`;
}

/**
 * Build a `search_query` value from the structured search the UI collects.
 *
 * `{ field: 'title', term: 'neural networks' }` -> `ti:"neural networks"`.
 * Multiple terms are combined with AND, which is what a reader means by typing
 * more words, and `raw` bypasses all of it for advanced users.
 */
function buildSearchQuery({ field = 'all', term = '', terms = [], raw = '', categories = [], author = '', dateFrom = '', dateTo = '' } = {}) {
  if (raw && raw.trim()) return raw.trim();

  const clauses = [];
  const prefix = FIELDS[field] || FIELDS.all;
  const list = Array.isArray(terms) && terms.length ? terms : term ? [term] : [];
  for (const value of list) {
    const quoted = quoteTerm(value);
    if (quoted) clauses.push(`${prefix}:${quoted}`);
  }
  if (author && author.trim()) clauses.push(`au:${quoteTerm(author)}`);
  for (const category of categories) {
    const id = oneLine(category);
    if (id) clauses.push(`cat:${id}`);
  }
  if (dateFrom || dateTo) {
    const from = dateFrom ? `${dateFrom.replace(/-/g, '')}0000` : '000101010000';
    const to = dateTo ? `${dateTo.replace(/-/g, '')}2359` : '299912312359';
    clauses.push(`submittedDate:[${from} TO ${to}]`);
  }
  return clauses.join(' AND ');
}

/** The exact query string sent to the API, for caching and for tests. */
function buildQueryString(params, { sortBy = 'relevance', sortOrder = 'descending' } = {}) {
  const query = new URLSearchParams();
  const search = params.search_query || '';
  if (search) query.set('search_query', search);
  if (params.id_list) query.set('id_list', String(params.id_list));
  query.set('start', String(Math.max(0, Number(params.start) || 0)));
  const max = Math.min(MAX_RESULTS_CAP, Math.max(1, Number(params.max_results) || 25));
  query.set('max_results', String(max));
  if (search && !params.id_list) {
    query.set('sortBy', SORTS[sortBy] || SORTS.relevance);
    query.set('sortOrder', sortOrder === 'ascending' || sortOrder === 'oldest' || sortOrder === 'asc' ? 'ascending' : 'descending');
  }
  return { url: `${API_ENDPOINT}?${query.toString()}`, max, sortBy, sortOrder, start: Number(params.start) || 0 };
}

/**
 * A stable cache key: the same request always produces the same string.
 *
 * The shape is part of the key because one URL can be read two ways - a single
 * identifier answers as `{ paper }` and a list answers as `{ entries }`. Sharing
 * one entry between them meant a paper lookup could read a feed-shaped payload
 * and conclude the paper did not exist.
 */
function cacheKey(url, shape = 'feed') {
  return `arxiv:${shape}:${url}`;
}

function parseRetryAfter(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Create the API client.
 *
 * `store` may provide `getResearchCache(key)` / `setResearchCache(key, payload, expiresAt)`
 * so cached responses survive a restart; without it the cache is per-session.
 */
function createArxivClient({
  store = null,
  fetchImpl = null,
  now = () => Date.now(),
  wait = sleep,
  minIntervalMs = MIN_INTERVAL_MS,
  maxAttempts = MAX_ATTEMPTS,
  log = () => {}
} = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('no fetch implementation available');

  const memory = new Map();          // key -> { at, expiresAt, value }
  const inflight = new Map();        // key -> Promise
  const stats = {
    requests: 0,
    cacheHits: 0,
    deduped: 0,
    retries: 0,
    errors: 0,
    throttledMs: 0,
    lastRequestAt: 0
  };

  // The queue: one chain, so a second call waits for the first to finish and
  // then waits out the remaining part of the three-second window.
  let chain = Promise.resolve();
  let lastStartedAt = 0;

  function readCache(key, ttlMs) {
    const hit = memory.get(key);
    if (hit && hit.expiresAt > now()) {
      memory.delete(key);
      memory.set(key, hit);           // refresh LRU order
      return hit.value;
    }
    if (hit) memory.delete(key);
    if (store && typeof store.getResearchCache === 'function') {
      try {
        const row = store.getResearchCache(key);
        if (row && row.expiresAt > now()) {
          const value = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
          memory.set(key, { expiresAt: row.expiresAt, value });
          return value;
        }
      } catch (_) {
        /* a corrupt cache row is a cache miss */
      }
    }
    return null;
  }

  function writeCache(key, value, ttlMs) {
    const expiresAt = now() + ttlMs;
    memory.set(key, { expiresAt, value });
    while (memory.size > CACHE_MAX) memory.delete(memory.keys().next().value);
    if (store && typeof store.setResearchCache === 'function') {
      try {
        store.setResearchCache(key, JSON.stringify(value), expiresAt);
      } catch (_) {
        /* caching is best effort */
      }
    }
  }

  /** Wait until the API may be contacted again, then mark the request start. */
  async function respectWindow() {
    const startedAt = Date.now();
    const waitFor = Math.max(0, lastStartedAt + minIntervalMs - startedAt);
    if (waitFor > 0) {
      stats.throttledMs += waitFor;
      await wait(waitFor);
    }
    lastStartedAt = Date.now();
  }

  async function attempt(url, attemptIndex) {
    await respectWindow();
    stats.requests += 1;
    let response;
    try {
      response = await doFetch(url, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/atom+xml' },
        redirect: 'follow'
      });
    } catch (err) {
      throw new ArxivError('arXiv could not be reached. Check your connection and try again.', {
        code: 'network',
        cause: err
      });
    }

    if (response.status === 429 || response.status === 503 || response.status === 502 || response.status === 504) {
      const retryAfterMs = parseRetryAfter(response.headers && response.headers.get && response.headers.get('retry-after'));
      throw new ArxivError(
        response.status === 429 ? 'arXiv is rate limiting this app. Try again shortly.' : 'arXiv is temporarily unavailable.',
        { code: 'rate-limit', status: response.status, retryAfterMs }
      );
    }
    if (!response.ok) {
      throw new ArxivError(`arXiv returned HTTP ${response.status}.`, {
        code: 'http',
        status: response.status,
        retryAfterMs: parseRetryAfter(response.headers && response.headers.get && response.headers.get('retry-after'))
      });
    }

    const body = await response.text();
    // A captive portal or an error page is not an Atom feed; say so plainly
    // instead of reporting "no results".
    if (!/<feed[\s>]/.test(body)) {
      throw new ArxivError('arXiv returned something that is not an Atom feed.', { code: 'parse', status: response.status });
    }
    return body;
  }

  async function withRetry(url) {
    let lastError = null;
    for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex += 1) {
      try {
        return await attempt(url, attemptIndex);
      } catch (err) {
        lastError = err;
        const retryable = err.code === 'network' || err.code === 'rate-limit' || (err.code === 'http' && err.status >= 500);
        if (!retryable || attemptIndex === maxAttempts - 1) break;
        stats.retries += 1;
        const backoff = err.retryAfterMs != null
          ? err.retryAfterMs
          : Math.min(30000, 1000 * 2 ** attemptIndex) + Math.floor(Math.random() * 400);
        log(`arxiv: retrying after ${backoff}ms (${err.code}${err.status ? ` ${err.status}` : ''})`);
        await wait(backoff);
      }
    }
    stats.errors += 1;
    throw lastError;
  }

  /** Run `job` on the single queue. */
  function enqueue(job) {
    const run = chain.then(job, job);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /**
   * Fetch a query, from cache when possible and through the queue otherwise.
   *
   * `ttlMs` controls how long a response is reused. Identical calls made while
   * one is in flight share that request instead of adding to the queue.
   */
  async function fetchQuery(url, { ttlMs = SEARCH_TTL_MS, parse = parseFeed, key = null } = {}) {
    const cacheKeyValue = key || cacheKey(url, parse === parseSingle ? 'single' : 'feed');
    const cached = readCache(cacheKeyValue, ttlMs);
    if (cached) {
      stats.cacheHits += 1;
      return { ...cached, cached: true };
    }
    const running = inflight.get(cacheKeyValue);
    if (running) {
      stats.deduped += 1;
      return running;
    }
    const promise = enqueue(async () => {
      const body = await withRetry(url);
      const parsed = parse(body);
      writeCache(cacheKeyValue, parsed, ttlMs);
      return { ...parsed, cached: false };
    }).finally(() => inflight.delete(cacheKeyValue));
    inflight.set(cacheKeyValue, promise);
    return promise;
  }

  // --------------------------------- public ---------------------------------

  /**
   * Search papers.
   *
   * `query` is either the structured shape `buildSearchQuery` understands or a
   * ready-made `search_query` string in `search_query`.
   */
  async function search(params = {}) {
    const searchQuery = params.search_query || buildSearchQuery(params);
    if (!searchQuery && !params.id_list) {
      throw new ArxivError('A search needs a term, a category or an identifier.', { code: 'invalid' });
    }
    const built = buildQueryString({ ...params, search_query: searchQuery }, params);
    const result = await fetchQuery(built.url, { ttlMs: params.ttlMs ?? SEARCH_TTL_MS });
    return {
      query: searchQuery,
      url: built.url,
      start: built.start,
      max: built.max,
      total: Number.isFinite(result.total) ? result.total : result.entries.length,
      entries: result.entries,
      cached: !!result.cached,
      error: result.error || null
    };
  }

  /** Every metadata field of one paper, or null when arXiv does not know it. */
  async function getPaper(arxivId) {
    const { id } = require('./atom').splitArxivId(arxivId);
    if (!isArxivId(id)) throw new ArxivError('That is not a valid arXiv identifier.', { code: 'invalid' });
    const built = buildQueryString({ id_list: id, max_results: 1 });
    const result = await fetchQuery(built.url, { ttlMs: PAPER_TTL_MS, parse: parseSingle });
    if (result.error) return { paper: null, error: result.error.message || result.error.title, cached: !!result.cached };
    return { paper: result.paper, error: null, cached: !!result.cached };
  }

  /**
   * Several papers by identifier in one request.
   *
   * The API accepts a comma-separated list, which is one request for up to fifty
   * papers instead of fifty requests through the three-second queue.
   */
  async function getPapers(ids = []) {
    const clean = ids.map((value) => require('./atom').splitArxivId(value).id).filter(isArxivId);
    if (!clean.length) return { papers: [], missing: [], cached: false };
    const built = buildQueryString({ id_list: clean.join(','), max_results: Math.min(clean.length, MAX_RESULTS_CAP) });
    const result = await fetchQuery(built.url, { ttlMs: PAPER_TTL_MS });
    const found = new Map(result.entries.map((paper) => [paper.arxivId, paper]));
    return {
      papers: clean.map((id) => found.get(id)).filter(Boolean),
      missing: clean.filter((id) => !found.has(id)),
      cached: !!result.cached
    };
  }

  /** Papers in one or more categories, newest first. */
  function latest({ categories = [], maxResults = 25, start = 0, sortBy = 'newest' } = {}) {
    return search({
      search_query: categories.length ? categories.map((c) => `cat:${oneLine(c)}`).join(' OR ') : '',
      start,
      max_results: maxResults,
      sortBy: sortBy === 'updated' ? 'updated' : 'newest',
      sortOrder: 'descending'
    });
  }

  function inspect() {
    return {
      ...stats,
      cached: memory.size,
      inflight: inflight.size,
      endpoint: API_ENDPOINT,
      minIntervalMs,
      authenticated: false
    };
  }

  function clearCache() {
    memory.clear();
    if (store && typeof store.clearResearchCache === 'function') {
      try {
        store.clearResearchCache();
      } catch (_) {
        /* best effort */
      }
    }
  }

  return {
    search,
    getPaper,
    getPapers,
    latest,
    inspect,
    clearCache,
    // exposed for tests and for the advanced-search box
    buildSearchQuery,
    buildQueryString,
    quoteTerm,
    FIELDS,
    SORTS,
    API_ENDPOINT,
    MIN_INTERVAL_MS
  };
}

module.exports = {
  createArxivClient,
  buildSearchQuery,
  buildQueryString,
  quoteTerm,
  cacheKey,
  parseRetryAfter,
  ArxivError,
  API_ENDPOINT,
  USER_AGENT,
  MIN_INTERVAL_MS,
  MAX_RESULTS_CAP,
  FIELDS,
  SORTS
};