/* ============================================================================
   Universal Multi-Source Research Search Engine.

   Fans out a single query across all enabled academic repositories concurrently:
     - arXiv, OpenAlex, Semantic Scholar, Crossref, Europe PMC, PubMed,
       DOAJ, OpenAIRE, Zenodo, HAL, OSF, Google Books, Open Library,
       Internet Archive, Project Gutenberg, Anna's Archive, Z-Library,
       CORE, NASA ADS, IEEE.

   Features:
     - Parallel search with progressive streaming updates via broadcast
     - Cancellation of in-flight searches
     - Advanced multi-filter evaluation (Year, Author, Domain, Repository, OA, PDF, Type, Peer-Reviewed, Language, Journal, Conference, License)
     - Accurate truthful sorting (Relevance, Newest, Oldest, Most Cited, Updated, Title, Source)
     - Multi-repository deduplication and version distinction (Preprint vs Published)
     - Search intelligence (DOI/ISBN/arXiv detection, Typo tolerance, Query expansion, Suggestions, Related keywords)
     - LRU caching and pagination
   ========================================================================== */

const { SEARCH_LIMITS, SOURCES, CORE_SOURCES, SORT_OPTIONS } = require('./constants');
const { parseQuery, checkTypos, expandQuery, getRelatedKeywords, getSuggestions } = require('./intelligence');
const { applyFilters } = require('./filters');
const { sortResults } = require('./sorting');
const { mergeSearchResults, detectVersion, versionLabel, extractPdfLocation, extractSourceLink } = require('./merging');
const { createSourceRegistry } = require('../research/sources');
const { normalize: normalizeResearchPaper } = require('../research/normalizer');
const { createHttpClient } = require('../finder/http');
const { createDomainLimiter } = require('../finder/ratelimit');

function clean(text, max = 500) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, max);
}

function yearOf(value) {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const match = /(\d{4})/.exec(String(value));
  return match ? Number(match[1]) : null;
}

function authorList(value) {
  if (Array.isArray(value)) return value.map((a) => clean(typeof a === 'string' ? a : a && a.name, 120)).filter(Boolean).slice(0, 40);
  if (typeof value === 'string' && value.trim()) {
    return value.split(/\s*(?:;|,| and )\s*/i).map((a) => clean(a, 120)).filter(Boolean).slice(0, 40);
  }
  return [];
}

function slugId(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

function normalizePaper(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const title = clean(entry.title, 600);
  if (!title) return null;
  const arxivId = entry.arxivId ? clean(entry.arxivId, 60) : null;
  const doi = entry.doi ? clean(entry.doi, 120) : null;
  const pdfUrl = /^https?:\/\//i.test(String(entry.pdfUrl || '')) ? String(entry.pdfUrl) : null;
  const image = entry.thumbnailUrl || entry.thumbnail;
  const imageUrl = typeof image === 'string' ? image : image && image.url;
  const thumbnailUrl = /^https:\/\//i.test(String(imageUrl || '')) ? clean(imageUrl, 2048) : null;
  const landingUrl = /^https?:\/\//i.test(String(entry.landingUrl || ''))
    ? String(entry.landingUrl)
    : (arxivId ? `https://arxiv.org/abs/${arxivId}` : (doi ? `https://doi.org/${doi}` : null));

  return {
    kind: 'paper',
    source: entry.source || 'arxiv',
    id: arxivId || doi || slugId(title),
    title,
    authors: authorList(entry.authors),
    year: yearOf(entry.year || entry.published || entry.publicationDate),
    published: entry.published || entry.publicationDate || null,
    thumbnailUrl,
    abstract: clean(entry.abstract || entry.description, 3000),
    categories: Array.isArray(entry.categories) ? entry.categories.map((c) => clean(c, 40)).slice(0, 8) : [],
    primaryCategory: entry.primaryCategory ? clean(entry.primaryCategory, 40) : null,
    venue: entry.venue || entry.journal || null,
    publisher: entry.publisher || null,
    citationCount: Number.isFinite(Number(entry.citationCount)) ? Number(entry.citationCount) : null,
    pdfUrl,
    landingUrl,
    arxivId,
    doi,
    openAccess: entry.openAccess === true || entry.isOpenAccess === true || Boolean(pdfUrl),
    isOpenAccess: entry.isOpenAccess === true || entry.openAccess === true || Boolean(pdfUrl),
    raw: entry
  };
}

function normalizeBook(record) {
  if (!record || typeof record !== 'object') return null;
  const title = clean(record.title, 600);
  if (!title) return null;
  const md5 = clean(record.md5 || '', 32).toLowerCase();
  return {
    kind: 'book',
    source: record.source || 'annas',
    id: md5 || slugId(title),
    title,
    authors: authorList(record.authors != null ? record.authors : record.author),
    year: yearOf(record.year),
    publisher: record.publisher ? clean(record.publisher, 200) : null,
    language: record.language ? clean(record.language, 40) : null,
    extension: record.extension ? clean(record.extension, 12) : (record.format ? clean(record.format, 12) : null),
    size: record.size || record.filesize || null,
    abstract: clean(record.description || record.abstract, 3000),
    coverUrl: /^(https?:\/\/|data:image\/)/i.test(String(record.coverUrl || '')) ? String(record.coverUrl) : null,
    md5: md5 || null,
    raw: record
  };
}

function withTimeout(promise, ms, label, signal) {
  let timer = null;
  let abortHandler = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ __timeout: true, label }), ms);
  });

  const wrappedPromise = signal
    ? new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new Error('cancelled'));
        abortHandler = () => reject(new Error('cancelled'));
        signal.addEventListener('abort', abortHandler, { once: true });
        promise.then(resolve, reject);
      })
    : promise;

  return Promise.race([wrappedPromise, timeout]).finally(() => {
    clearTimeout(timer);
    if (signal && abortHandler) {
      signal.removeEventListener('abort', abortHandler);
    }
  });
}

/**
 * Concurrency limiter pool: runs tasks with a maximum number in flight.
 */
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Factory for the Universal Multi-Source Research Search Engine.
 */
function createHubSearch({
  research = null,
  annas = null,
  libgen = null,
  researchService = null,
  sourceRegistry = null,
  store = null,
  broadcast = () => {},
  log = () => {},
  legTimeoutMs = SEARCH_LIMITS.legTimeoutMs,
  maxConcurrency = 6
} = {}) {
  const clampLimit = (n) => Math.max(1, Math.min(SEARCH_LIMITS.maxLimit || 50, Math.trunc(Number(n) || SEARCH_LIMITS.defaultLimit)));

  // Use injected registry or researchService registry if provided
  let registry = sourceRegistry || (researchService && researchService.registry) || null;
  const defaultLimiter = createDomainLimiter({ defaultGapMs: 350 });
  const defaultHttp = createHttpClient({ limiter: defaultLimiter });

  // Active in-flight search controllers for cancellation
  const activeSearches = new Map();

  // LRU Search Cache (max 100 entries, 15 minute TTL)
  const CACHE_TTL_MS = 15 * 60 * 1000;
  const cache = new Map();

  function cacheKey(params) {
    const q = clean(params.query || '').toLowerCase();
    const srcs = Array.isArray(params.sources) ? params.sources.slice().sort().join(',') : 'all';
    const flts = params.filters ? JSON.stringify(params.filters) : '';
    const srt = params.sort || 'relevance';
    const pg = params.page || 1;
    const lmt = params.limit || 24;
    return `${q}|${srcs}|${flts}|${srt}|${pg}|${lmt}`;
  }

  function getCached(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
      cache.delete(key);
      return null;
    }
    return entry.result;
  }

  function setCached(key, result) {
    if (cache.size > 100) {
      const firstKey = cache.keys().next().value;
      cache.delete(firstKey);
    }
    cache.set(key, { timestamp: Date.now(), result });
  }

  /**
   * Cancel an in-flight search by ID.
   */
  function cancelSearch(searchId) {
    if (!searchId) return false;
    const search = activeSearches.get(searchId);
    if (search) {
      search.cancelled = true;
      if (search.abortController) {
        try { search.abortController.abort(); } catch (_) {}
      }
      activeSearches.delete(searchId);
      log(`[discovery:search] cancelled search ${searchId}`);
      return true;
    }
    return false;
  }

  /**
   * Run a single source leg with timeout, error isolation and normalization.
   */
  async function runLeg(source, query, { limit, page, filters = {}, sort = 'relevance', force = false, signal = null, parsedQuery = null }) {
    const started = Date.now();
    if (!query) return { source, ok: false, error: 'No query', count: 0, ms: 0, items: [] };
    if (signal && signal.aborted) {
      return { source, ok: false, error: 'Cancelled', count: 0, ms: 0, items: [], cancelled: true };
    }

    try {
      // 1. Check legacy arXiv collaborator if provided directly (e.g. in unit tests)
      if (source === 'arxiv' && research && typeof research.search === 'function') {
        const result = await withTimeout(
          research.search({
            search_query: query,
            start: (page - 1) * limit,
            max_results: limit,
            sortBy: sort === 'newest' ? 'submittedDate' : (sort === 'updated' ? 'lastUpdatedDate' : 'relevance'),
            sortOrder: 'descending'
          }),
          legTimeoutMs,
          'arxiv',
          signal
        );
        if (result && result.__timeout) return { source, ok: false, slow: true, error: 'arXiv is slow to answer right now.', count: 0, ms: Date.now() - started, items: [] };
        const entries = Array.isArray(result && result.entries) ? result.entries : [];
        const items = entries.map(normalizePaper).filter(Boolean);
        return {
          source,
          ok: true,
          count: items.length,
          total: Number.isFinite(Number(result && result.total)) ? Number(result.total) : items.length,
          ms: Date.now() - started,
          items
        };
      }

      // 2. Check legacy Anna's Archive collaborator if provided directly (e.g. in unit tests)
      if (source === 'annas' && annas && typeof annas.search === 'function') {
        const result = await withTimeout(
          annas.search({ query, page, limit, filters: filters || {}, sort: sort === 'newest' ? 'newest' : null, force: !!force }),
          legTimeoutMs,
          'annas',
          signal
        );
        if (result && result.__timeout) return { source, ok: false, slow: true, error: 'Anna’s Archive is slow to answer right now.', count: 0, ms: Date.now() - started, items: [] };
        const records = Array.isArray(result && result.results) ? result.results : [];
        const items = records.map(normalizeBook).filter(Boolean);
        return {
          source,
          ok: true,
          count: items.length,
          total: Number.isFinite(Number(result && result.total)) ? Number(result.total) : items.length,
          ms: Date.now() - started,
          items
        };
      }

      // 2b. Check LibGen collaborator if provided directly
      if (source === 'libgen' && libgen && typeof libgen.search === 'function') {
        const result = await withTimeout(
          libgen.search({ query, page, limit }),
          legTimeoutMs,
          'libgen',
          signal
        );
        if (result && result.__timeout) return { source, ok: false, slow: true, error: 'LibGen is slow to answer right now.', count: 0, ms: Date.now() - started, items: [] };
        if (result && result.ok === false) {
          return { source, ok: false, error: result.error || result.message || 'LibGen search failed.', count: 0, ms: Date.now() - started, items: [] };
        }
        const records = Array.isArray(result && result.results) ? result.results : [];
        const items = records.map((r) => normalizeBook({ ...r, source: 'libgen' })).filter(Boolean);
        return {
          source,
          label: 'LibGen',
          ok: true,
          count: items.length,
          total: Number.isFinite(Number(result && result.total)) ? Number(result.total) : items.length,
          ms: Date.now() - started,
          items
        };
      }

      // 3. Check source in the universal registry
      if (registry) {
        const srcObj = registry.get(source);
        if (!srcObj) {
          return { source, ok: false, error: `Source “${source}” is not configured.`, count: 0, ms: Date.now() - started, items: [] };
        }

        const ctx = {
          http: (researchService && researchService._internals && researchService._internals.http) || defaultHttp,
          settings: (store && typeof store.getState === 'function') ? (JSON.parse(store.getState('discovery.settings') || '{}') || {}) : {},
          secrets: {},
          signal,
          fetch: globalThis.fetch
        };

        // If query is an exact identifier and source supports byIdentifier
        if (parsedQuery && parsedQuery.isIdentifier && srcObj.capabilities && srcObj.capabilities.byIdentifier) {
          const idParams = {};
          if (parsedQuery.type === 'doi') idParams.doi = parsedQuery.identifier;
          else if (parsedQuery.type === 'arxiv') idParams.arxivId = parsedQuery.identifier;
          else if (parsedQuery.type === 'isbn') idParams.isbn = parsedQuery.identifier;

          const identPromise = srcObj.byIdentifier(ctx, idParams);
          const identResult = await withTimeout(identPromise, legTimeoutMs, source, signal);
          if (identResult && identResult.__timeout) {
            return { source, ok: false, slow: true, error: `${srcObj.label || source} is slow to answer right now.`, count: 0, ms: Date.now() - started, items: [] };
          }
          if (identResult && identResult.record) {
            const raw = identResult.record;
            const norm = normalizeResearchPaper(raw, { source });
            const item = normalizePaper({ ...norm, source });
            return {
              source,
              ok: true,
              count: item ? 1 : 0,
              total: item ? 1 : 0,
              ms: Date.now() - started,
              items: item ? [item] : []
            };
          }
        }

        // Standard search
        const hasSearchCap = srcObj.capabilities ? srcObj.capabilities.search : (typeof srcObj.search === 'function');
        if (!hasSearchCap) {
          return { source, ok: true, count: 0, ms: Date.now() - started, items: [], skipped: true };
        }

        const searchParams = {
          query,
          limit,
          page,
          yearFrom: filters.yearFrom || null,
          yearTo: filters.yearTo || null,
          openAccess: filters.openAccess || filters.openAccessOnly || false,
          arxivCategories: filters.domain ? [filters.domain] : []
        };

        const resPromise = srcObj.search(ctx, searchParams);
        const res = await withTimeout(resPromise, legTimeoutMs, source, signal);

        if (res && res.__timeout) {
          return { source, ok: false, slow: true, error: `${srcObj.label || source} is slow to answer right now.`, count: 0, ms: Date.now() - started, items: [] };
        }

        if (!res || res.ok === false) {
          return { source, ok: false, error: (res && (res.detail || res.reason || res.error)) || 'Source failed to return results', count: 0, ms: Date.now() - started, items: [] };
        }

        const rawRecords = Array.isArray(res.records) ? res.records : (Array.isArray(res) ? res : []);
        const items = [];
        for (const raw of rawRecords) {
          if (!raw) continue;
          if (source === 'annas' || source === 'googlebooks' || source === 'openlibrary' || source === 'archive' || source === 'gutenberg') {
            const book = normalizeBook({ ...raw, source });
            if (book) items.push(book);
          } else {
            const norm = normalizeResearchPaper(raw, { source });
            const paper = normalizePaper({ ...norm, source });
            if (paper) items.push(paper);
          }
        }

        return {
          source,
          label: srcObj.label || source,
          ok: true,
          count: items.length,
          total: Number.isFinite(Number(res.total)) ? Number(res.total) : items.length,
          ms: Date.now() - started,
          items
        };
      }

      return { source, ok: false, error: `Unknown source “${source}”.`, count: 0, ms: Date.now() - started, items: [] };
    } catch (err) {
      if (err.message === 'cancelled') {
        return { source, ok: false, error: 'Cancelled', count: 0, ms: Date.now() - started, items: [], cancelled: true };
      }
      log(`[discovery] ${source} leg failed: ${err && err.message}`);
      return { source, ok: false, error: (err && err.message) || 'That source did not answer.', count: 0, ms: Date.now() - started, items: [] };
    }
  }

  /** Legacy simple dedupe for backwards compatibility when only 2 sources are asked */
  function legacyDedupe(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
      const key = `${item.kind}:${item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}:${item.year || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  /**
   * Universal Search: Fans out query across enabled repositories concurrently.
   *
   * @param {object} params
   * @param {string} params.query
   * @param {string[]} [params.sources]
   * @param {number} [params.limit=24]
   * @param {number} [params.page=1]
   * @param {object} [params.filters={}]
   * @param {string} [params.sort='relevance']
   * @param {boolean} [params.force=false]
   * @param {string} [params.searchId]
   */
  async function search(params = {}) {
    const {
      query = '',
      sources = null,
      limit = SEARCH_LIMITS.defaultLimit,
      page = 1,
      filters = {},
      sort = 'relevance',
      force = false,
      searchId = null
    } = params;

    const text = clean(query, SEARCH_LIMITS.maxQuery);
    const parsed = parseQuery(text);
    const perLeg = clampLimit(limit);
    const pageNum = Math.max(1, Math.trunc(Number(page) || 1));
    const started = Date.now();

    // Check minimum query length unless exact recognized identifier
    if (text.length < SEARCH_LIMITS.minQuery && !parsed.isIdentifier) {
      return {
        query: text,
        items: [],
        legs: [],
        tookMs: 0,
        page: 1,
        limit: perLeg,
        total: 0,
        hasMore: false,
        error: `Type at least ${SEARCH_LIMITS.minQuery} characters.`
      };
    }

    // Check cache (if not forced and first page)
    const cacheK = cacheKey({ query: text, sources, filters, sort, page: pageNum, limit: perLeg });
    if (!force && pageNum === 1) {
      const cached = getCached(cacheK);
      if (cached) return { ...cached, cached: true };
    }

    // Determine target sources:
    // If explicit sources given, filter against SOURCES or custom registry.
    // If omitted, determine available sources from collaborators / registry.
    let targetSources = [];
    if (Array.isArray(sources) && sources.length > 0) {
      targetSources = sources.filter((s) => SOURCES.includes(s) || (registry && typeof registry.get === 'function' && registry.get(s)));
      if (!registry && targetSources.some((s) => !CORE_SOURCES.includes(s))) {
        try { registry = createSourceRegistry({ annasClient: annas }); } catch (_) {}
      }
    } else if (registry) {
      // Broad discovery search across ready repositories
      const list = registry.list ? registry.list() : [];
      const enabledIds = list.filter((s) => s.capabilities && s.capabilities.search && s.enabled).map((s) => s.id);
      targetSources = enabledIds.length > 0 ? enabledIds : CORE_SOURCES.slice();
      if (annas && !targetSources.includes('annas')) targetSources.push('annas');
      if (libgen && !targetSources.includes('libgen')) targetSources.push('libgen');
      if (research && !targetSources.includes('arxiv')) targetSources.unshift('arxiv');
    } else {
      targetSources = CORE_SOURCES.slice();
    }

    // If identifier query (e.g. DOI), ensure Crossref/OpenAlex/SemanticScholar are queried if available
    if (parsed.isIdentifier && parsed.type === 'doi') {
      if (targetSources.length <= 2 && !targetSources.includes('crossref') && SOURCES.includes('crossref')) {
        targetSources.push('crossref');
      }
      if (!targetSources.includes('openalex') && SOURCES.includes('openalex')) {
        targetSources.push('openalex');
      }
    }

    // Setup cancellation and streaming tracking
    const id = searchId || `search-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const abortController = new AbortController();
    const searchRecord = { id, abortController, cancelled: false };
    activeSearches.set(id, searchRecord);

    const legsReport = [];
    const collectedRawItems = [];

    try {
      // Concurrent execution with pool
      await pool(targetSources, maxConcurrency, async (source) => {
        if (searchRecord.cancelled) return;

        const outcome = await runLeg(source, text, {
          limit: perLeg,
          page: pageNum,
          filters,
          sort,
          force,
          signal: abortController.signal,
          parsedQuery: parsed
        });

        legsReport.push({
          source: outcome.source,
          label: outcome.label || outcome.source,
          ok: outcome.ok,
          slow: Boolean(outcome.slow),
          error: outcome.error || null,
          count: outcome.count || 0,
          total: outcome.total == null ? outcome.count || 0 : outcome.total,
          ms: outcome.ms || 0
        });

        if (outcome.ok && Array.isArray(outcome.items) && outcome.items.length > 0) {
          collectedRawItems.push(...outcome.items);

          // Progressive streaming update to renderer!
          broadcast('discovery:search:progress', {
            searchId: id,
            query: text,
            source: outcome.source,
            status: outcome.ok ? 'done' : 'failed',
            count: outcome.count,
            total: outcome.total,
            ms: outcome.ms,
            newItems: outcome.items,
            runningLegs: targetSources.length - legsReport.length,
            legs: legsReport.slice(),
            done: false
          });
        } else {
          broadcast('discovery:search:progress', {
            searchId: id,
            query: text,
            source: outcome.source,
            status: outcome.slow ? 'slow' : 'failed',
            error: outcome.error || null,
            legs: legsReport.slice(),
            done: false
          });
        }
      });
    } finally {
      activeSearches.delete(id);
    }

    // 1. Deduplication and multi-source merging
    // If only legacy arXiv + Anna's or simple unit tests with no full registry:
    const isLegacyTwoSource = targetSources.length <= 2 && targetSources.every((s) => s === 'arxiv' || s === 'annas');
    let mergedItems = isLegacyTwoSource ? legacyDedupe(collectedRawItems) : mergeSearchResults(collectedRawItems);

    // 2. Advanced Filters
    const filteredItems = applyFilters(mergedItems, filters);

    // 3. Sorting
    // If legacy two-source search with default relevance and no filters, preserve leg arrival order
    const hasActiveFilters = Object.keys(filters || {}).some((k) => filters[k] !== null && filters[k] !== undefined && filters[k] !== false && filters[k] !== '');
    const sortedItems = (isLegacyTwoSource && sort === 'relevance' && !hasActiveFilters)
      ? filteredItems
      : sortResults(filteredItems, sort, text);

    // 4. Pagination
    const totalCount = sortedItems.length;
    const startIndex = (pageNum - 1) * perLeg;
    const pageItems = sortedItems.slice(startIndex, startIndex + perLeg);
    const hasMore = startIndex + perLeg < totalCount;

    // 5. Search Intelligence
    const typos = checkTypos(text);
    const expansions = expandQuery(text);
    const relatedKeywords = getRelatedKeywords(text);
    const suggestions = getSuggestions(text);

    const wasCancelled = Boolean(searchRecord && searchRecord.cancelled);

    const result = {
      searchId: id,
      query: text,
      page: pageNum,
      limit: perLeg,
      total: totalCount,
      hasMore,
      cancelled: wasCancelled,
      items: pageItems,
      legs: legsReport,
      tookMs: Date.now() - started,
      intelligence: {
        parsed,
        typos,
        expansions,
        relatedKeywords,
        suggestions
      }
    };

    // Broadcast completion event
    broadcast('discovery:search:progress', {
      searchId: id,
      query: text,
      status: 'complete',
      total: totalCount,
      items: pageItems,
      legs: legsReport,
      done: true
    });

    // A cached page is a promise that asking again will get the same answer.
    // When every source failed there was no answer — only an outage — so caching
    // it would turn one bad minute into fifteen of "no results found".
    const everyLegFailed = legsReport.length > 0 && legsReport.every((leg) => leg.ok === false);
    if (pageNum === 1 && !force && !everyLegFailed) {
      setCached(cacheK, result);
    }

    return result;
  }

  async function papers(params = {}) {
    return search({ ...params, sources: ['arxiv'] });
  }

  async function books(params = {}) {
    return search({ ...params, sources: ['annas'] });
  }

  /**
   * Return suggestions and typo check without full search execution.
   */
  function getQueryIntelligence(query, history = []) {
    const text = clean(query, 200);
    return {
      query: text,
      parsed: parseQuery(text),
      typos: checkTypos(text),
      expansions: expandQuery(text),
      relatedKeywords: getRelatedKeywords(text),
      suggestions: getSuggestions(text, history)
    };
  }

  return {
    search,
    papers,
    books,
    cancelSearch,
    cancel: cancelSearch,
    getQueryIntelligence,
    normalizePaper,
    normalizeBook,
    _internals: {
      runLeg,
      dedupe: legacyDedupe,
      cache,
      activeSearches
    }
  };
}

module.exports = {
  createHubSearch,
  normalizePaper,
  normalizeBook,
  yearOf,
  clean
};
