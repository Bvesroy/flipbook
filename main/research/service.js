/* ============================================================================
   Research Discovery: the service.

   This is the only file that knows about all the others. It owns:

     - **the anchor.** Turning an open book into a normalised paper, from the
       metadata the app already resolved (arXiv, Quelle/Crossref, Finder) plus
       the book row. No network call happens while a PDF is being opened.

     - **the schedule.** Opening a PDF starts a background discovery run, cached
       and debounced. The reader gets a cached payload immediately or nothing at
       all; they never wait on a request.

     - **settings.** One JSON blob in `library_state`, defaulted here so a partial
       or corrupt value still boots.

     - **the write-back.** Discovered papers, graph edges, queue additions and
       notifications all pass through this file, which is why there is exactly one
       place where a discovery run mutates the database.

   Ordering rule enforced here: discovery payloads reach the database only after
   the run completes. A half-written run would make the Explore tab disagree with
   the panel the reader is looking at.
   ========================================================================== */

const path = require('path');

const { createHttpClient } = require('../finder/http');
const { createDomainLimiter } = require('../finder/ratelimit');

const { SETTINGS_KEY, LAST_RUN_KEY, KEYCHAIN_SERVICE, DEFAULTS, CATEGORIES } = require('./constants');
const { createSourceRegistry } = require('./sources');
const { createCache } = require('./cache');
const { createEmbedder } = require('./embed');
const { createRankingEngine } = require('./ranking');
const { createDuplicateEngine, canonicalKeyFor } = require('./dedupe');
const { createCitationEngine } = require('./citations');
const { createRecommendationEngine } = require('./recommendations');
const { createGraphManager } = require('./graph');
const { createReadingQueue } = require('./queue');
const { createProfileManager } = require('./profile');
const { createGapAnalyzer } = require('./gaps');
const { createNotificationManager } = require('./notifications');
const { createResearchAnalyst } = require('./analyst');
const { normalize, merge: mergePapers } = require('./normalizer');
const {
  classifyDomains, classifyMethodology, keywords: extractKeywords, keyphrases: extractKeyphrases, limitationPassages
} = require('./text');

/** How long an open document's discovery results stay fresh. */
const OPEN_DOC_TTL_MS = 6 * 60 * 60 * 1000;

/** Minimum gap between background runs for the same document. */
const REOPEN_DEBOUNCE_MS = 90 * 1000;

/** Upper bound on a discovery run; past this the UI is told it timed out. */
const RUN_DEADLINE_MS = 40 * 1000;

const SOURCE_TIMEOUT_MS = 30 * 1000;

/**
 * @param {object} options
 * @param {object} options.store
 * @param {string} options.userData       - app data directory
 * @param {Function} [options.broadcast]  - (channel, payload) => void
 * @param {object} [options.ai]           - the existing AI service (for the analyst)
 * @param {object} [options.annasClient]  - the existing Anna's Archive client, if any
 * @param {Function} [options.log]
 */
function createResearchService(options = {}) {
  const store = options.store;
  const userData = options.userData || process.cwd();
  const broadcast = typeof options.broadcast === 'function' ? options.broadcast : () => {};
  const ai = options.ai || null;
  const log = typeof options.log === 'function' ? options.log : (message) => {
    if (process.env.FLIPBOOK_RESEARCH_DEBUG) console.log(`[research] ${message}`);
  };

  // ---------------------------------------------------------------- settings --

  /** Read settings, repairing anything unreadable rather than throwing. */
  function getSettings() {
    let stored = null;
    try {
      const raw = store.getState(SETTINGS_KEY);
      stored = raw ? JSON.parse(raw) : null;
    } catch (err) {
      log(`settings unreadable, using defaults: ${err && err.message}`);
      stored = null;
    }
    if (!stored || typeof stored !== 'object') return { ...DEFAULTS };
    // Field-merge so a settings blob written by an older version still boots.
    return {
      ...DEFAULTS,
      ...stored,
      notifications: { ...DEFAULTS.notifications, ...(stored.notifications || {}) },
      analyst: { ...DEFAULTS.analyst, ...(stored.analyst || {}) },
      sources: { ...DEFAULTS.sources, ...(stored.sources || {}) }
    };
  }

  /**
   * Apply a settings patch.
   *
   * `null` means "no preference", so the stored override is dropped and the
   * default applies again. Without that distinction, clearing a number field in
   * the settings pane would silently pin the value to the clamp floor — a floor
   * of 0 for relevance, which turns the relevance gate off entirely.
   */
  function updateSettings(changes = {}) {
    const current = getSettings();
    const next = {
      ...current,
      ...changes,
      notifications: { ...current.notifications, ...(changes.notifications || {}) },
      analyst: { ...current.analyst, ...(changes.analyst || {}) },
      sources: { ...current.sources, ...(changes.sources || {}) }
    };
    for (const key of ['minRelevance', 'resultLimit', 'cacheExpiryHours', 'yearFrom', 'yearTo', 'openAccessPreference', 'discoveryFrequency']) {
      if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
      if (changes[key] === null || changes[key] === undefined || changes[key] === '') next[key] = DEFAULTS[key];
    }
    // Values that would break a run are clamped rather than rejected, because a
    // settings dialog that refuses to save is worse than one that saves sanely.
    next.minRelevance = clamp(Number(next.minRelevance), 0, 1, DEFAULTS.minRelevance);
    next.resultLimit = clamp(Number(next.resultLimit), 5, 200, DEFAULTS.resultLimit);
    next.cacheExpiryHours = clamp(Number(next.cacheExpiryHours), 1, 720, DEFAULTS.cacheExpiryHours);
    delete next.refreshHours;
    if (next.yearFrom != null) next.yearFrom = clamp(Number(next.yearFrom), 1800, 2200, DEFAULTS.yearFrom);
    if (next.yearTo != null) next.yearTo = clamp(Number(next.yearTo), 1800, 2200, DEFAULTS.yearTo);
    store.setState(SETTINGS_KEY, JSON.stringify(next));
    broadcast('research:settings', next);
    return next;
  }

  function clamp(value, min, max, fallback) {
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  }

  // ------------------------------------------------------------ collaborators --

  const limiter = createDomainLimiter({ defaultGapMs: 350 });
  const http = createHttpClient({ limiter });
  const registry = createSourceRegistry({
    annasClient: options.annasClient || null,
    // The Z-Library service's narrow discovery surface: `configured()` and
    // `search()`, nothing that can download or read a credential.
    zlibClient: options.zlibClient || null
  });
  const cache = createCache({ store });
  const embedder = createEmbedder();
  const ranking = createRankingEngine({ embedder });
  const duplicates = createDuplicateEngine();
  const citations = createCitationEngine({ registry, normalize });
  const recommendations = createRecommendationEngine({
    registry, ranking, duplicates, citations, cache, normalize, now: Date.now, log
  });
  const graph = createGraphManager({ store, log });
  const queue = createReadingQueue({ store, log });
  const profile = createProfileManager({ store });
  const gaps = createGapAnalyzer({ log });
  const notifications = createNotificationManager({
    store,
    isEnabled: () => getSettings().notifications.enabled === true,
    log
  });
  const analyst = createResearchAnalyst({
    providers: ai && ai.providers ? ai.providers : null,
    log
  });

  /** The run context handed to every connector. */
  async function context(signal = null) {
    const settings = getSettings();
    return {
      http,
      settings: {
        unpaywallEmail: settings.unpaywallEmail || null,
        requestTimeoutMs: SOURCE_TIMEOUT_MS,
        // How long a finished result set may be reused. Carried on the context so
        // the engines honour the setting rather than a constant.
        cacheExpiryHours: settings.cacheExpiryHours,
        // A connector checks its own opt-in as well as the registry, so a
        // configuration that enables a downloadable source has to be explicit
        // in two places rather than one.
        enableZlib: settings.enableZlib === true
      },
      secrets: await loadSecrets(),
      signal
    };
  }

  /**
   * API keys for the sources that accept one.
   *
   * Read from the macOS Keychain through the same secret store the Anna's Archive
   * and AI keys already use — one item per source, so deleting one cannot delete
   * another, and the value never reaches the renderer. A headless or Linux
   * session has no Keychain, in which case keyed sources stay off and the
   * keyless ones carry the run; that degradation is silent by design and is
   * reported in `sources.list()` through `enabled`.
   */
  const KEYED_SOURCES = ['openalex', 'semanticscholar', 'core', 'nasaads', 'ieee', 'openaire'];
  const secretStores = new Map();
  let secretsCache = null;
  let secretsPending = null;

  function storeFor(sourceId) {
    if (secretStores.has(sourceId)) return secretStores.get(sourceId);
    let created = null;
    try {
      const { createSecretStore } = require('../annas/keychain');
      created = createSecretStore({
        service: `${KEYCHAIN_SERVICE}.${sourceId}`,
        account: 'api-key',
        log
      });
    } catch (err) {
      log(`secret store unavailable for ${sourceId}: ${err && err.message}`);
      created = null;
    }
    secretStores.set(sourceId, created);
    return created;
  }

  async function loadSecrets() {
    if (secretsCache) return secretsCache;
    if (secretsPending) return secretsPending;
    secretsPending = (async () => {
      const out = {};
      await Promise.all(KEYED_SOURCES.map(async (id) => {
        const store_ = storeFor(id);
        if (!store_ || typeof store_.get !== 'function') return;
        try {
          const value = await store_.get();
          if (value) out[id] = value;
        } catch (err) {
          log(`could not read ${id} key: ${err && err.message}`);
        }
      }));
      secretsCache = out;
      secretsPending = null;
      return out;
    })();
    return secretsPending;
  }

  /** Invalidate the key cache after the operator edits a key. */
  function refreshSecrets() {
    secretsCache = null;
    secretsPending = null;
    return KEYED_SOURCES.slice();
  }

  /** Write or clear one source key. Never returns the value. */
  async function setSourceKey(sourceId, value) {
    if (!KEYED_SOURCES.includes(sourceId)) return { ok: false, reason: 'unknown-source' };
    const store_ = storeFor(sourceId);
    if (!store_) return { ok: false, reason: 'no-keychain' };
    if (value === null || value === undefined || value === '') {
      await store_.clear();
      refreshSecrets();
      return { ok: true, cleared: true };
    }
    await store_.set(String(value));
    refreshSecrets();
    return { ok: true };
  }

  // ----------------------------------------------------------------- anchors --

  /**
   * Build a normalised anchor paper for a book.
   *
   * Reads only stored metadata: `publication_meta` (Quelle/Crossref), `paper_meta`
   * (arXiv) and the book row. Nothing here touches the network, which is what
   * makes opening a PDF free.
   *
   * @param {number} bookId
   * @returns {object|null} a normalised paper, or null when the book has no title
   */
  function anchorFor(bookId) {
    const id = Number(bookId);
    if (!Number.isFinite(id) || id <= 0) return null;
    const book = typeof store.getBook === 'function' ? store.getBook(id) : null;
    if (!book) return null;

    let publication = null;
    let arxiv = null;
    try {
      publication = typeof store.getPublicationMeta === 'function' ? store.getPublicationMeta(id) : null;
    } catch (err) { publication = null; }
    try {
      arxiv = typeof store.getPaperMeta === 'function' ? store.getPaperMeta(id) : null;
    } catch (err) { arxiv = null; }

    const title = (publication && publication.title) || (arxiv && arxiv.title) || book.title || '';
    if (!title) return null;

    const raw = {
      title,
      abstract: (publication && publication.abstract) || (arxiv && arxiv.abstract) || '',
      authors: normalizeAuthors((publication && publication.authors) || (arxiv && arxiv.authors) || book.author),
      year: (publication && publication.year) || (arxiv && arxiv.year) || null,
      doi: (publication && publication.doi) || (arxiv && arxiv.doi) || null,
      arxivId: (publication && publication.arxivId) || (arxiv && arxiv.arxivId) || null,
      venue: (publication && publication.venue) || (arxiv && arxiv.journalRef) || null,
      publisher: publication && publication.publisher ? publication.publisher : null,
      citationCount: publication && Number.isFinite(Number(publication.citationCount)) ? Number(publication.citationCount) : null,
      isOpenAccess: publication && publication.isOpenAccess === true,
      pdfUrl: (publication && publication.pdfUrl) || (arxiv && arxiv.pdfUrl) || null,
      landingUrl: (publication && publication.sourceUrl) || (arxiv && arxiv.absUrl) || null,
      keywords: [
        ...((publication && (publication.topics || publication.subjects)) || []),
        ...((arxiv && arxiv.categories) || []),
        ...((publication && publication.keywords) || [])
      ].filter(Boolean)
    };

    const paper = normalize(raw, { source: 'library' });
    paper.canonicalKey = canonicalKeyFor(paper);

    // Local classification. Deterministic, zero-dependency, and every domain
    // carries its evidence so the UI can explain it.
    const text = `${paper.title} ${paper.abstract || ''} ${(paper.keywords || []).join(' ')}`;
    paper.domains = classifyDomains(text).slice(0, 4).map((entry) => ({
      id: entry.id, label: entry.label, score: entry.score
    }));
    const methodology = classifyMethodology(text);
    paper.methodology = methodology && methodology.id ? { id: methodology.id, label: methodology.label } : null;
    if (!paper.keywords || !paper.keywords.length) paper.keywords = extractKeywords(text, 10);
    paper.phrases = extractKeyphrases(text, 8);
    paper.limitations = paper.abstract ? limitationPassages(paper.abstract).map((entry) => entry.sentence) : [];
    paper.bookId = id;
    paper.stored = true;
    return paper;
  }

  /** The anchor's leading domain id, or null. */
  function domainIdOf(anchor) {
    const first = (anchor && anchor.domains ? anchor.domains[0] : null);
    if (!first) return null;
    return typeof first === 'string' ? first : (first.id || null);
  }

  function normalizeAuthors(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value.map((author) => (typeof author === 'string' ? author : author && (author.name || author.fullName))).filter(Boolean);
    return String(value).split(/[;,]/).map((name) => name.trim()).filter(Boolean);
  }

  /** Persist an anchor in the catalogue so its graph has a node. */
  function store_anchor(anchor) {
    if (!anchor || !anchor.canonicalKey) return null;
    try {
      store.upsertResearchPaper(anchor);
      profilesTouch(anchor);
    } catch (err) {
      log(`anchor persist failed: ${err && err.message}`);
    }
    return anchor;
  }

  /** Nudge the profile with what the reader is actually reading. */
  function profilesTouch(anchor) {
    for (const domain of (anchor.domains || []).slice(0, 2)) {
      const id = typeof domain === 'string' ? domain : domain.id;
      if (id) store.upsertResearchInterest(id, 1, 'read');
    }
  }

  // --------------------------------------------------------------- discovery --

  /** Runs in flight, so two panels asking at once share one run. */
  const inFlight = new Map();
  /** Last run time per anchor, for the reopen debounce. */
  const lastRun = new Map();

  /**
   * Discover related research for a book.
   *
   * @param {object} params
   * @param {number} params.bookId
   * @param {boolean} [params.force]      - ignore cache and debounce
   * @param {boolean} [params.background] - do not broadcast progress
   * @param {string} [params.sortId]
   * @param {number} [params.limit]
   * @returns {Promise<object>}
   */
  async function discover(params = {}) {
    const anchor = params.anchor || anchorFor(params.bookId);
    if (!anchor) {
      return {
        ok: false,
        reason: 'no-metadata',
        message: 'This document has no title or identifier to search with yet. Resolve its metadata first.',
        categories: [],
        items: []
      };
    }
    store_anchor(anchor);
    const anchorKey = anchor.canonicalKey;
    const settings = getSettings();

    if (!params.force) {
      const previous = lastRun.get(anchorKey);
      const isReopen = previous && (Date.now() - previous.at) < REOPEN_DEBOUNCE_MS;
      if (isReopen && previous.payload) {
        return { ...previous.payload, cached: true, debounced: true };
      }
    }

    if (inFlight.has(anchorKey)) return inFlight.get(anchorKey);

    const run = (async () => {
      const started = Date.now();
      if (!params.background) broadcast('research:discovery-start', { bookId: params.bookId, anchorKey });
      const ctx = await context();

      let payload;
      try {
        payload = await Promise.race([
          recommendations.discover(ctx, anchor, {
            force: Boolean(params.force),
            sortId: params.sortId || settings.sort,
            limit: params.limit || settings.resultLimit,
            minRelevance: params.minRelevance !== undefined ? params.minRelevance : settings.minRelevance,
            openAccessOnly: settings.openAccessPreference === 'only',
            yearFrom: settings.yearFrom,
            yearTo: settings.yearTo,
            dismissedKeys: dismissedKeys(),
            includeCitations: settings.includeCitations !== false
          }),
          deadline(RUN_DEADLINE_MS)
        ]);
      } catch (err) {
        log(`discovery failed: ${err && err.message}`);
        payload = { ok: false, reason: err && err.code === 'DEADLINE' ? 'timeout' : 'error', message: err && err.message, categories: [], items: [] };
      }

      if (payload && payload.ok) {
        persistRun(anchor, payload, params.bookId);
        payload.bookId = params.bookId;
      }

      payload = { ...payload, elapsedMs: Date.now() - started, anchorKey };
      lastRun.set(anchorKey, { at: Date.now(), payload });
      try {
        store.setState(LAST_RUN_KEY, JSON.stringify({ anchorKey, at: new Date().toISOString(), bookId: params.bookId || null }));
      } catch (err) { /* a missing audit row is not a failure */ }

      if (!params.background) broadcast('research:discovery-done', { bookId: params.bookId, anchorKey, stats: payload.stats, ok: Boolean(payload.ok) });
      return payload;
    })().finally(() => inFlight.delete(anchorKey));

    inFlight.set(anchorKey, run);
    return run;
  }

  /**
   * A rejection that fires when a run runs long.
   *
   * The in-flight sources are not cancelled — the HTTP layer has its own timeouts
   * — but the caller stops waiting, which is what keeps the UI responsive.
   */
  function deadline(ms) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error(`discovery exceeded ${ms}ms`);
        error.code = 'DEADLINE';
        reject(error);
      }, ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
  }

  /** Dismissed keys are stored as a bounded list so a dismiss sticks. */
  function dismissedKeys() {
    try {
      const raw = store.getState('research.dismissed');
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.slice(-400) : [];
    } catch (err) {
      return [];
    }
  }

  function dismiss(canonicalKey) {
    if (!canonicalKey) return { ok: false };
    const list = dismissedKeys();
    if (!list.includes(canonicalKey)) list.push(canonicalKey);
    store.setState('research.dismissed', JSON.stringify(list.slice(-400)));
    return { ok: true, dismissed: canonicalKey };
  }

  function undismiss(canonicalKey) {
    const list = dismissedKeys().filter((key) => key !== canonicalKey);
    store.setState('research.dismissed', JSON.stringify(list));
    return { ok: true };
  }

  /**
   * Write a completed run into the database.
   *
   * Everything is written after the fact, in one pass, and each write is
   * individually guarded: one bad record must not abort the whole run.
   */
  function persistRun(anchor, payload, bookId) {
    let papers = 0;
    const all = [];
    for (const category of payload.categories || []) {
      for (const item of category.items || []) all.push(item);
    }
    for (const item of payload.items || []) all.push(item);

    const seen = new Set();
    for (const paper of all) {
      if (!paper || !paper.canonicalKey || seen.has(paper.canonicalKey)) continue;
      seen.add(paper.canonicalKey);
      try {
        store.upsertResearchPaper(paper);
        papers += 1;
      } catch (err) {
        log(`paper persist failed (${paper.canonicalKey}): ${err && err.message}`);
      }
    }

    // Graph: citation edges are facts and are stored as such; similarity edges
    // are only stored above a floor so the graph does not become a mesh.
    let edges = 0;
    if (payload.citationGraph) {
      const result = graph.persist(payload.citationGraph);
      edges += result.edges;
    }
    for (const category of payload.categories || []) {
      if (category.id !== 'similar') continue;
      for (const paper of (category.items || []).slice(0, 6)) {
        const strength = paper.relevance ? paper.relevance.signals.semantic.value : null;
        if (graph.linkSemantic(anchor, paper, Number(strength))) edges += 1;
      }
    }

    store.researchLogEvent('discover', {
      canonicalKey: anchor.canonicalKey,
      payload: { papers, edges, categories: (payload.categories || []).map((entry) => entry.id), stats: payload.stats }
    });

    announce(payload, anchor, bookId);
    return { papers, edges };
  }

  /**
   * Tell the operator about genuinely new material.
   *
   * Only two things are announced: work newer than the open paper, and gap
   * candidates that name a limitation. Everything else is visible in the panel
   * and does not need to interrupt.
   */
  function announce(payload, anchor, bookId) {
    const settings = getSettings();
    if (!settings.notifications.enabled) return;
    const newer = (payload.categories || []).find((category) => category.id === 'newer');
    if (newer && settings.notifications.newerWork !== false) {
      for (const paper of (newer.items || []).slice(0, 3)) {
        const result = notifications.announce({
          canonicalKey: paper.canonicalKey,
          kind: 'news',
          title: paper.title,
          reason: (paper.relevance && paper.relevance.reasons[0] && paper.relevance.reasons[0].text) || 'Newer work on this topic',
          domain: domainIdOf(anchor)
        });
        if (result.ok && result.new) {
          broadcast('research:notification', { canonicalKey: paper.canonicalKey, kind: 'news', title: paper.title, bookId });
        }
      }
    }
  }

  /** Related-research payload for the compact panel inside the reader. */
  async function related(params = {}) {
    const full = await discover({ ...params, limit: params.limit || 8 });
    if (!full || !full.ok) return full;
    const flat = [];
    for (const category of full.categories || []) {
      for (const item of category.items || []) {
        if (flat.length >= (params.limit || 8)) break;
        flat.push({ ...item, category: category.id, categoryLabel: category.label });
      }
    }
    // The panel shows one ranked list, so it is sorted by score across categories.
    flat.sort((a, b) => b.relevance.score - a.relevance.score);
    return {
      ok: true,
      anchor: full.anchor,
      items: flat.slice(0, params.limit || 8),
      counts: (full.categories || []).map((category) => ({ id: category.id, label: category.label, count: category.count })),
      stats: full.stats,
      cached: full.cached,
      stale: full.stale,
      disclosure: 'Flipbook\'s estimated relevance scores, not scientific measurements.'
    };
  }

  // --------------------------------------------------------------- searching --

  /**
   * Ad-hoc multi-source search for the Discover tab.
   *
   * @param {object} params
   * @param {string} params.query
   */
  async function search(params = {}) {
    const query = String(params.query || '').trim();
    if (!query) return { ok: false, reason: 'empty-query', items: [], sources: [] };
    const settings = getSettings();
    const ctx = await context();
    const started = Date.now();

    const run = await registry.run('search', ctx, {
      query,
      limit: params.limit || Math.min(30, settings.resultLimit),
      yearFrom: params.yearFrom || settings.yearFrom || null,
      yearTo: params.yearTo || settings.yearTo || null,
      openAccess: params.openAccessOnly || settings.openAccessPreference === 'only'
    }, { only: params.sources || undefined });

    const papers = [];
    for (const record of run.records) {
      const paper = normalize(record, { source: record.source });
      if (!paper || !paper.title) continue;
      const text = `${paper.title} ${paper.abstract || ''}`;
      paper.domains = classifyDomains(text).slice(0, 3).map((entry) => ({ id: entry.id, label: entry.label, score: entry.score }));
      paper.canonicalKey = canonicalKeyFor(paper);
      papers.push(paper);
    }

    const groups = duplicates.group(papers);
    const merged = groups.map((group) => {
      let paper = group.members[0];
      for (const member of group.members.slice(1)) paper = mergePapers(paper, member);
      return { ...paper, canonicalKey: group.canonicalKey, sourceCount: group.members.length };
    });

    for (const paper of merged.slice(0, 60)) {
      try { store.upsertResearchPaper(paper); } catch (err) { /* catalogue write is best-effort */ }
    }

    store.researchLogEvent('search', { query, payload: { results: merged.length } });
    return {
      ok: true,
      query,
      items: merged,
      sources: run.results,
      failed: run.failed,
      stats: { results: merged.length, raw: papers.length, ms: Date.now() - started }
    };
  }

  /** Recent discoveries across all runs, for the Recent tab. */
  function recent(limit = 40) {
    return {
      items: store.recentResearchPapers(limit),
      stats: graph.stats()
    };
  }

  // ------------------------------------------------------------------- gaps --

  /**
   * Gap analysis for a book's discovered corpus.
   *
   * Uses the cached discovery payload when present; a gap report is only as good
   * as the corpus behind it, so it is built from the same papers the panel showed.
   */
  async function analyseGaps(params = {}) {
    const full = await discover({ ...params, force: Boolean(params.force) });
    if (!full || !full.ok) return full;
    const anchor = anchorFor(params.bookId) || full.anchor;
    const papers = [];
    const seen = new Set();
    for (const category of full.categories || []) {
      for (const item of category.items || []) {
        if (seen.has(item.canonicalKey)) continue;
        seen.add(item.canonicalKey);
        papers.push(item);
      }
    }
    const report = gaps.analyze({ anchor, papers, label: `papers discovered around “${full.anchor.title}”` });
    if (report.ok && getSettings().notifications.gaps === true) {
      for (const candidate of report.candidates.slice(0, 2)) {
        notifications.announce({
          canonicalKey: `gap:${full.anchor.canonicalKey}:${candidate.id}`,
          kind: 'gap',
          title: candidate.title,
          reason: candidate.observation
        });
      }
    }
    return { ...report, anchor: full.anchor };
  }

  // ------------------------------------------------------------------ queue --

  function queueAdd(params = {}) {
    let paper = params.paper || null;
    if (!paper && params.canonicalKey) paper = store.getResearchPaper(params.canonicalKey);
    if (!paper) return { ok: false, reason: 'unknown-paper' };
    return queue.add(paper, params);
  }

  function queueAddCategory(params = {}) {
    const papers = Array.isArray(params.papers) ? params.papers : [];
    return queue.addMany(papers, { reason: params.category || null });
  }

  // ---------------------------------------------------------------- analyst --

  async function askAnalyst(params = {}) {
    const settings = getSettings();
    if (settings.analyst && settings.analyst.enabled === false) {
      return { ok: false, reason: 'disabled', message: 'The research analyst is turned off in Research settings.' };
    }
    const full = await discover({ bookId: params.bookId, limit: 60 });
    const papers = [];
    const seen = new Set();
    for (const category of (full && full.categories) || []) {
      for (const item of category.items || []) {
        if (seen.has(item.canonicalKey)) continue;
        seen.add(item.canonicalKey);
        papers.push(item);
      }
    }
    return analyst.ask({
      question: params.question,
      anchor: anchorFor(params.bookId),
      papers,
      providerId: params.providerId,
      signal: params.signal
    });
  }

  function compare(params = {}) {
    const papers = (params.canonicalKeys || [])
      .map((key) => store.getResearchPaper(key))
      .filter(Boolean);
    return analyst.compare(papers);
  }

  // -------------------------------------------------------------- lifecycle --

  /**
   * Called when a document opens.
   *
   * Returns whatever is cached immediately and refreshes in the background. This
   * is the function the reader panel uses on mount, so it must never throw and
   * never block.
   */
  async function onDocumentOpen(params = {}) {
    const anchor = anchorFor(params.bookId);
    if (!anchor) return { ok: false, reason: 'no-metadata' };
    const cached = cache.get('recommendations', { key: anchor.canonicalKey }, { allowStale: true });
    // Kick the run off regardless: if there is a cache hit the reader is served
    // at once and the refresh lands silently.
    void discover({ ...params, anchor, background: true }).catch((err) => log(`background discovery failed: ${err && err.message}`));
    if (cached && cached.value) {
      return { ...cached.value, cached: true, stale: cached.stale };
    }
    return { ok: true, pending: true, anchor: { canonicalKey: anchor.canonicalKey, title: anchor.title }, categories: [], items: [] };
  }

  /** Everything the research UI needs on first paint. */
  async function status() {
    const settings = getSettings();
    const secretsNow = await loadSecrets();
    return {
      ok: true,
      settings,
      sources: registry.list(settings, secretsNow),
      queue: queue.stats(),
      notifications: notifications.badge(),
      catalogue: graph.stats(),
      categories: CATEGORIES,
      analystAvailable: Boolean(ai && ai.providers),
      disclosure: 'Flipbook\'s estimated relevance scores, not scientific measurements.'
    };
  }

  return {
    settings: { get: getSettings, update: updateSettings },
    sources: {
      list: async () => registry.list(getSettings(), await loadSecrets()),
      refreshSecrets,
      setKey: setSourceKey,
      keyed: () => KEYED_SOURCES.slice(),
      // Declared capability report, so the UI can show what each source can do
      // rather than implying every source answers every question.
      capabilities: async () => registry.list(getSettings(), await loadSecrets()).map((source) => ({
        id: source.id, label: source.label, tier: source.tier, capabilities: source.capabilities,
        ready: source.ready, configured: source.configured, enabled: source.enabled, note: source.note,
        // `needs` travels with the capability report so the settings pane can
        // offer a key field exactly where a key is what is missing.
        needs: source.needs || []
      }))
    },
    discover,
    related,
    onDocumentOpen,
    search,
    recent,
    gaps: analyseGaps,
    graph: {
      around: (key, opts) => graph.around(key, opts),
      paths: (from, to, opts) => graph.paths(from, to, opts),
      bridges: (opts) => graph.bridges(opts),
      clusters: (opts) => graph.clusters(opts),
      stats: () => graph.stats()
    },
    queue: {
      add: queueAdd,
      addMany: (papers, context) => queue.addMany(papers, context),
      addCategory: queueAddCategory,
      list: (status, limit) => queue.list(status, limit),
      update: (key, changes) => queue.update(key, changes),
      remove: (key) => queue.remove(key),
      nextUp: (limit) => queue.nextUp(limit),
      stats: () => queue.stats()
    },
    profile: {
      recompute: () => profile.recompute(),
      interests: () => profile.interests(),
      suggestion: () => profile.suggestion(),
      prime: (domain, weight) => profile.prime(domain, weight)
    },
    notifications: {
      list: (status, limit) => notifications.list(status, limit),
      badge: () => notifications.badge(),
      mark: (id, status) => notifications.mark(id, status),
      markAll: (status) => notifications.markAll(status),
      clear: () => notifications.clear()
    },
    analyst: { ask: askAnalyst, compare },
    paper: {
      get: (key) => store.getResearchPaper(key),
      sources: (key) => store.researchPaperSources(key),
      query: (term, limit) => store.queryResearchPapers(term, limit)
    },
    dismiss,
    undismiss,
    anchorFor,
    status,
    // Exposed for tests.
    _internals: { registry, ranking, duplicates, citations, recommendations, graph, cache, gaps, queue }
  };
}

module.exports = { createResearchService, OPEN_DOC_TTL_MS, RUN_DEADLINE_MS };