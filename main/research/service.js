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

const { SETTINGS_KEY, LAST_RUN_KEY, KEYCHAIN_SERVICE, DEFAULTS, CATEGORIES, DEPTHS, DEPTH_IDS } = require('./constants');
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
const { buildProfile, profileInsights } = require('./paper-profile');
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
    for (const key of ['minRelevance', 'resultLimit', 'cacheExpiryHours', 'yearFrom', 'yearTo', 'openAccessPreference', 'discoveryFrequency', 'personalized', 'preferredTopics', 'excludedTopics']) {
      if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
      if (changes[key] === null || changes[key] === undefined || changes[key] === '') next[key] = DEFAULTS[key];
    }
    if (Array.isArray(changes.preferredTopics)) next.preferredTopics = changes.preferredTopics;
    if (Array.isArray(changes.excludedTopics)) next.excludedTopics = changes.excludedTopics;
    if (changes.personalized !== undefined) next.personalized = Boolean(changes.personalized);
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
  const KEYED_SOURCES = ['openalex', 'semanticscholar', 'core', 'nasaads', 'ieee', 'openaire', 'base', 'annas'];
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

  /** Enable or disable a specific source. */
  function setSourceEnabled(sourceId, enabled) {
    const settings = getSettings();
    const disabled = new Set(Array.isArray(settings.disabledSources) ? settings.disabledSources : []);
    const enabledList = new Set(Array.isArray(settings.enabledSources) ? settings.enabledSources : []);
    if (enabled) {
      disabled.delete(sourceId);
      enabledList.add(sourceId);
    } else {
      disabled.add(sourceId);
      enabledList.delete(sourceId);
    }
    const updated = updateSettings({
      disabledSources: Array.from(disabled),
      enabledSources: enabledList.size ? Array.from(enabledList) : null
    });
    return { ok: true, sourceId, enabled: Boolean(enabled), settings: updated };
  }

  /** Test connection for an individual source. */
  async function testSourceConnection(sourceId) {
    const ctx = await context();
    const res = await registry.testConnection(sourceId, ctx);
    return res;
  }

  /** Reset a source's configuration and rate limits to defaults. */
  async function resetSource(sourceId) {
    if (KEYED_SOURCES.includes(sourceId)) {
      const store_ = storeFor(sourceId);
      if (store_) await store_.clear();
      refreshSecrets();
    }
    const settings = getSettings();
    const disabled = (settings.disabledSources || []).filter((id) => id !== sourceId);
    const enabled = (settings.enabledSources || []).filter((id) => id !== sourceId);
    updateSettings({
      disabledSources: disabled,
      enabledSources: enabled.length ? enabled : null
    });
    if (limiter && typeof limiter.reset === 'function') {
      limiter.reset();
    }
    return { ok: true, sourceId, reset: true };
  }

  /** Live rate-limit status for sources. */
  function rateLimits() {
    return {
      ok: true,
      hosts: limiter && typeof limiter.snapshot === 'function' ? limiter.snapshot() : {}
    };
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
  /** Abort controllers for runs a panel can cancel. */
  const runControllers = new Map();
  /** Last run time per anchor, for the reopen debounce. */
  const lastRun = new Map();
  /** Built profiles, keyed by book id. Invalidated on an explicit rebuild. */
  const profileCache = new Map();
  const PROFILE_TTL_MS = 10 * 60 * 1000;
  // Profiles hold references and passages; a whole library's worth would be a
  // leak. Keep the recently used ones and let the rest fall back to the stored
  // session or a re-read.
  const PROFILE_CACHE_LIMIT = 32;

  /**
   * Discover related research for a book.
   *
   * @param {object} params
   * @param {number} params.bookId
   * @param {boolean} [params.force]      - ignore cache and debounce
   * @param {boolean} [params.background] - do not broadcast progress
   * @param {string} [params.sortId]
   * @param {number} [params.limit]
   * @param {string} [params.depth]       - 'quick' | 'standard' | 'deep'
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
    const depth = DEPTHS.find((entry) => entry.id === params.depth) || null;

    if (!params.force) {
      const previous = lastRun.get(anchorKey);
      const isReopen = previous && (Date.now() - previous.at) < REOPEN_DEBOUNCE_MS;
      if (isReopen && previous.payload) {
        return { ...previous.payload, cached: true, debounced: true };
      }
    }

    if (inFlight.has(anchorKey)) return inFlight.get(anchorKey);
    if (params.signal && params.signal.aborted) {
      return { ok: false, reason: 'cancelled', message: 'Discovery was cancelled.', categories: [], items: [] };
    }

    // A panel run supplies its own controller so Cancel can stop work that has
    // not reached the network yet, including profile extraction. Other callers
    // get a controller owned by this function.
    const controller = params.signal ? null : new AbortController();
    const signal = params.signal || controller.signal;
    if (controller) runControllers.set(anchorKey, controller);

    const run = (async () => {
      const started = Date.now();
      if (!params.background) broadcast('research:discovery-start', { bookId: params.bookId, anchorKey, depth: depth ? depth.id : null });
      const ctx = await context(signal);

      let payload;
      try {
        payload = await Promise.race([
          recommendations.discover(ctx, anchor, {
            force: Boolean(params.force),
            sortId: params.sortId || settings.sort,
            limit: params.limit || (depth && depth.limit) || settings.resultLimit,
            perSourceLimit: params.perSourceLimit || (depth && depth.perSourceLimit),
            extraPass: params.extraPass !== undefined ? params.extraPass : (depth ? depth.extraPass : true),
            minRelevance: params.minRelevance !== undefined
              ? params.minRelevance
              : (depth ? depth.minRelevance : settings.minRelevance),
            openAccessOnly: settings.openAccessPreference === 'only',
            yearFrom: settings.yearFrom,
            yearTo: settings.yearTo,
            dismissedKeys: dismissedKeys(),
            includeCitations: params.includeCitations !== undefined
              ? params.includeCitations !== false
              : (depth ? depth.includeCitations : settings.includeCitations !== false)
          }),
          deadline(RUN_DEADLINE_MS)
        ]);
      } catch (err) {
        log(`discovery failed: ${err && err.message}`);
        payload = { ok: false, reason: err && err.code === 'DEADLINE' ? 'timeout' : 'error', message: err && err.message, categories: [], items: [] };
      }

      if (signal.aborted) {
        payload = { ok: false, reason: 'cancelled', message: 'Discovery was cancelled.', categories: [], items: [], stats: { sources: 0, requested: 0, candidates: 0, ms: Date.now() - started } };
      }

      if (payload && payload.ok) {
        persistRun(anchor, payload, params.bookId);
        payload.bookId = params.bookId;
      }

      payload = { ...payload, elapsedMs: Date.now() - started, anchorKey, depth: depth ? depth.id : null };
      // Only a completed run is eligible for the reopen debounce. Remembering a
      // cancelled or failed payload would make the next open replay the failure
      // instead of retrying.
      if (payload && payload.ok) lastRun.set(anchorKey, { at: Date.now(), payload });
      try {
        store.setState(LAST_RUN_KEY, JSON.stringify({ anchorKey, at: new Date().toISOString(), bookId: params.bookId || null }));
      } catch (err) { /* a missing audit row is not a failure */ }

      if (!params.background) broadcast('research:discovery-done', { bookId: params.bookId, anchorKey, depth: depth ? depth.id : null, stats: payload.stats, ok: Boolean(payload.ok), reason: payload.reason || null });
      return payload;
    })().finally(() => {
      inFlight.delete(anchorKey);
      if (controller && runControllers.get(anchorKey) === controller) runControllers.delete(anchorKey);
    });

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
        const signals = (paper.relevance && paper.relevance.signals) || {};
        const strength = signals.semantic ? signals.semantic.value : null;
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

  // ------------------------------------------------------------- profile --

  /** A compact anchor for the panel; the full normalised paper stays internal. */
  function anchorSummary(anchor) {
    if (!anchor) return null;
    return {
      canonicalKey: anchor.canonicalKey,
      bookId: anchor.bookId || null,
      title: anchor.title,
      authors: anchor.authors || [],
      year: anchor.year || null,
      doi: anchor.doi || null,
      arxivId: anchor.arxivId || null,
      venue: anchor.venue || null,
      domains: anchor.domains || [],
      methodology: anchor.methodology || null,
      keywords: (anchor.keywords || []).slice(0, 12),
      datasets: anchor.datasets || [],
      institutions: anchor.institutions || []
    };
  }

  /**
   * Page text for the profile.
   *
   * The library's own index is preferred because it is already extracted and
   * free. A document that has never been indexed is read directly from disk —
   * the first pages for the abstract and method, the last pages for conclusions
   * and references — and a remote-only document is reported as unavailable
   * rather than fetched: opening a PDF must not trigger a download.
   */
  async function pagesForProfile(book) {
    if (!book) return { pages: [], source: 'unavailable' };
    const indexed = typeof store.getBookPageTexts === 'function'
      ? store.getBookPageTexts(book.id, { limit: 600 })
      : [];
    if (indexed && indexed.length) return { pages: indexed, source: 'index' };
    const file = book.offline_copy_path
      || (/^https?:/i.test(String(book.path || '')) ? null : book.path);
    if (!file) return { pages: [], source: 'unavailable' };
    try {
      const { extractTextPdf } = require('../editor');
      const total = Number(book.page_count) || 0;
      let pages;
      if (total > 90) {
        const head = await extractTextPdf(file, 60, 1);
        const tail = await extractTextPdf(file, 14, Math.max(1, total - 13));
        pages = [...head, ...tail];
      } else {
        pages = await extractTextPdf(file, 90, 1);
      }
      return { pages, source: 'pdf' };
    } catch (err) {
      log(`profile text extraction failed: ${err && err.message}`);
      return { pages: [], source: 'error', error: err && err.message ? err.message : 'extraction failed' };
    }
  }

  /** Put what the profile learned onto the anchor so the ranker can use it. */
  function applyProfileToAnchor(profile, anchor) {
    if (!profile || !anchor) return anchor;
    anchor.datasets = (profile.datasets || []).map((entry) => entry.name);
    anchor.institutions = (profile.institutions || []).map((entry) => entry.name);
    if (!anchor.abstract && profile.abstract) anchor.abstract = profile.abstract;
    if (!anchor.year && profile.year) anchor.year = profile.year;
    if (!anchor.doi && profile.doi) anchor.doi = profile.doi;
    return anchor;
  }

  /**
   * Build (or reuse) the structured research profile for a book.
   *
   * @param {number} bookId
   * @param {{ force?: boolean, anchor?: object }} [options]
   * @returns {Promise<object|null>}
   */
  async function profileFor(bookId, options = {}) {
    const id = Number(bookId);
    const anchor = options.anchor || anchorFor(id);
    if (!anchor) return null;
    const cached = profileCache.get(id);
    if (cached && !options.force && (Date.now() - cached.at) < PROFILE_TTL_MS) {
      profileCache.delete(id);
      profileCache.set(id, { at: cached.at, profile: cached.profile });
      applyProfileToAnchor(cached.profile, anchor);
      return cached.profile;
    }
    const book = store.getBook(id);
    const extracted = await pagesForProfile(book);
    const profile = buildProfile({ anchor, pages: extracted.pages, book });
    profile.bookId = id;
    profile.anchorKey = anchor.canonicalKey;
    profile.textSource = extracted.source;
    profile.textError = extracted.error || null;
    applyProfileToAnchor(profile, anchor);
    profileCache.delete(id);
    profileCache.set(id, { at: Date.now(), profile });
    while (profileCache.size > PROFILE_CACHE_LIMIT) {
      const oldest = profileCache.keys().next().value;
      if (oldest === undefined) break;
      profileCache.delete(oldest);
    }
    return profile;
  }

  // ------------------------------------------------------------ sessions --

  function sessionSummary(session) {
    if (!session) return null;
    const payload = session.payload || {};
    return {
      id: session.id,
      bookId: session.bookId,
      anchorKey: session.anchorKey,
      depth: session.depth,
      status: session.status,
      papersCount: session.papersCount,
      sourcesCount: session.sourcesCount,
      error: session.error || null,
      startedAt: session.startedAt || null,
      completedAt: session.completedAt || null,
      hasResults: Array.isArray(payload.categories) && payload.categories.length > 0,
      cached: Boolean(payload && payload.cached),
      generatedAt: payload && payload.generatedAt ? payload.generatedAt : null
    };
  }

  /** Deduplicate cards across category buckets, preserving the first appearance. */
  function dedupeCategories(categories, seenBefore) {
    const seen = new Set();
    const before = new Set(seenBefore || []);
    const out = [];
    for (const category of categories || []) {
      const items = [];
      for (const item of category.items || []) {
        const key = item && item.canonicalKey;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        items.push({ ...item, seenBefore: before.has(key) });
      }
      if (!items.length) continue;
      // Keep the group's found-count; `items` is the drawn slice. The panel
      // reports "N of M" when the cap hid some of M.
      out.push({ ...category, items, count: Math.max(Number(category.count) || 0, items.length), shown: items.length });
    }
    return { categories: out, keys: [...seen] };
  }

  /** The payload the panel renders, from a completed session. */
  function panelPayload({ bookId, anchor, profile, session, payload, depth }) {
    const disclosure = "Flipbook's estimated relevance scores, not scientific measurements.";
    const stats = (payload && payload.stats) || null;
    return {
      ok: true,
      bookId,
      anchor: anchorSummary(anchor),
      profile,
      session,
      depth: depth || (session && session.depth) || 'standard',
      depths: DEPTHS,
      // `count` is how many unique papers the group found; `items` is what is
      // drawn. The UI labels the difference ("20 of 38") rather than pretending
      // the cap is the whole group.
      categories: (payload && payload.categories) || [],
      items: (payload && payload.items) || [],
      stats,
      citationGraph: (payload && payload.citationGraph) || null,
      generatedAt: session && session.generatedAt ? session.generatedAt : (payload && payload.generatedAt) || null,
      cached: Boolean(session && session.status === 'done' && !payload),
      counts: {
        papers: (payload && payload.items ? payload.items.length : 0),
        sourcesSearched: stats ? (stats.requested || stats.sources || 0) : 0,
        sourcesAnswered: stats ? (stats.answered || 0) : 0
      },
      queue: queue.stats(),
      disclosure
    };
  }

  /**
   * Everything the panel needs on mount, without touching the network beyond the
   * profile's own text extraction. A previous session is restored as-is.
   */
  async function panelState(params = {}) {
    const bookId = Number(params.bookId);
    const anchor = anchorFor(bookId);
    if (!anchor) {
      return {
        ok: false,
        reason: 'no-metadata',
        message: 'This document has no title or identifier yet, so there is nothing to search with.',
        depths: DEPTHS,
        disclosure: "Flipbook's estimated relevance scores, not scientific measurements."
      };
    }
    const latest = store.latestResearchSession({ bookId });
    // A stored session already carries the profile it searched with. Reuse it
    // after a restart instead of re-extracting a long PDF just to paint the
    // panel; a forced refresh still re-reads the document.
    const stored = latest && latest.profile && latest.profile.ok && latest.profile.textSource !== 'error' ? latest.profile : null;
    let profile;
    if (stored && !params.profileForce) {
      applyProfileToAnchor(stored, anchor);
      profile = stored;
    } else {
      profile = await profileFor(bookId, { anchor, force: Boolean(params.profileForce) });
    }
    const completed = latest && latest.status === 'done' ? latest : null;
    const payload = completed ? completed.payload : null;
    return panelPayload({
      bookId,
      anchor,
      profile,
      session: sessionSummary(latest),
      payload,
      depth: completed ? completed.depth : (params.depth || 'standard')
    });
  }

  /**
   * Run a discovery session for the Discover panel.
   *
   * The session is written before the network is touched, so a cancelled or
   * failed run is visible as a row instead of disappearing. Results are deduped
   * across category buckets and against the previous session's keys, which is
   * what stops the same paper being read twice in one panel.
   */
  async function runPanel(params = {}) {
    const bookId = Number(params.bookId);
    const anchor = anchorFor(bookId);
    if (!anchor) {
      return { ok: false, reason: 'no-metadata', message: 'This document has no title or identifier yet, so there is nothing to search with.' };
    }
    const depth = DEPTH_IDS.includes(params.depth) ? params.depth : 'standard';
    // Register the controller before the profile is read: a reader who cancels
    // while a long PDF is being scanned should not wait for the network pass to
    // discover that the run was abandoned.
    const controller = new AbortController();
    runControllers.set(anchor.canonicalKey, controller);
    try {
    const profile = await profileFor(bookId, { anchor, force: Boolean(params.profileForce) });
    if (controller.signal.aborted) {
      return { ok: false, reason: 'cancelled', message: 'Discovery was cancelled.', categories: [], items: [], profile };
    }
    const previous = store.latestResearchSession({ bookId, completedOnly: true });
    const seenBefore = params.force ? [] : ((previous && previous.dedupeKeys) || []);
    const sessionId = store.createResearchSession({
      bookId,
      anchorKey: anchor.canonicalKey,
      depth,
      status: 'running',
      profile
    });
    broadcast('research:panel-start', {
      bookId,
      sessionId,
      depth,
      title: anchor.title,
      profileReady: Boolean(profile && profile.ok)
    });

    let payload;
    try {
      payload = await discover({ bookId, anchor, depth, force: Boolean(params.force), background: true, signal: controller.signal });
    } catch (err) {
      payload = { ok: false, reason: 'error', message: err && err.message ? err.message : 'Discovery failed.', categories: [], items: [] };
    }

    if (!payload || !payload.ok) {
      const cancelled = payload && payload.reason === 'cancelled';
      store.updateResearchSession(sessionId, {
        status: cancelled ? 'cancelled' : 'error',
        error: (payload && payload.message) || 'Discovery failed.',
        payload: payload || {},
        completedAt: new Date().toISOString()
      });
      const session = sessionSummary(store.getResearchSession(sessionId));
      broadcast('research:panel-done', { bookId, sessionId, ok: false, reason: payload && payload.reason, cancelled });
      return {
        ...panelPayload({ bookId, anchor, profile, session, payload: null, depth }),
        ok: false,
        reason: (payload && payload.reason) || 'error',
        message: (payload && payload.message) || 'Discovery failed.',
        session
      };
    }

    const deduped = dedupeCategories(payload.categories, seenBefore);
    const items = [];
    for (const category of deduped.categories) for (const item of category.items) items.push({ ...item, category: category.id });
    const counts = payload.stats || {};
    const finalPayload = {
      ...payload,
      categories: deduped.categories,
      items,
      dedupeKeys: deduped.keys,
      seenBeforeCount: items.filter((item) => item.seenBefore).length
    };
    store.updateResearchSession(sessionId, {
      status: 'done',
      payload: finalPayload,
      dedupeKeys: deduped.keys,
      papersCount: items.length,
      sourcesCount: counts.requested || counts.sources || 0,
      completedAt: new Date().toISOString()
    });
    const session = sessionSummary(store.getResearchSession(sessionId));
    broadcast('research:panel-done', {
      bookId,
      sessionId,
      ok: true,
      papers: items.length,
      sources: session.sourcesCount,
      depth
    });
    return panelPayload({ bookId, anchor, profile, session, payload: finalPayload, depth });
    } finally {
      if (runControllers.get(anchor.canonicalKey) === controller) runControllers.delete(anchor.canonicalKey);
    }
  }

  /** Abort the run in flight for a book, and mark its session cancelled. */
  function cancelRun(params = {}) {
    const bookId = Number(params.bookId);
    const anchor = anchorFor(bookId);
    const anchorKey = params.anchorKey || (anchor && anchor.canonicalKey);
    if (!anchorKey) return { ok: false, reason: 'no-metadata' };
    const controller = runControllers.get(anchorKey);
    if (controller) controller.abort();
    const running = store.latestResearchSession({ bookId });
    if (running && running.status === 'running') {
      store.updateResearchSession(running.id, {
        status: 'cancelled',
        error: 'Cancelled',
        completedAt: new Date().toISOString()
      });
    }
    broadcast('research:panel-cancelled', { bookId, anchorKey });
    return { ok: true, cancelled: Boolean(controller), anchorKey };
  }

  // ------------------------------------------------------------- insights --

  /**
   * Deterministic insight cards for the open paper, plus corpus evidence from the
   * latest discovery session when one exists. Every card is a quote, a count or
   * an explicit gap; no model is asked to have an opinion here.
   */
  async function insightsFor(params = {}) {
    const bookId = Number(params.bookId);
    const anchor = anchorFor(bookId);
    if (!anchor) return { ok: false, reason: 'no-metadata', message: 'This document has not been identified yet.' };
    const profile = await profileFor(bookId, { anchor, force: Boolean(params.force) });
    const insights = profileInsights(profile);
    const session = store.latestResearchSession({ bookId, completedOnly: true });
    const payload = session ? session.payload : null;
    const counts = [];
    if (payload && Array.isArray(payload.categories)) {
      for (const category of payload.categories) {
        if (!category.items || !category.items.length) continue;
        counts.push({ id: category.id, label: category.label, count: category.items.length });
      }
      if (counts.length) {
        insights.push({
          id: 'corpus',
          kind: 'fact',
          title: 'What the discovery corpus contains',
          body: null,
          items: counts.map((entry) => `${entry.count} in ${entry.label}`),
          cues: [`${payload.items ? payload.items.length : 0} unique papers kept`]
        });
      }
    }
    let gaps = null;
    if (payload && Array.isArray(payload.categories) && payload.items && payload.items.length) {
      try {
        gaps = gapsAnalyzerFor(payload, anchor, profile);
      } catch (err) {
        log(`gap analysis failed: ${err && err.message}`);
      }
    }
    return {
      ok: true,
      bookId,
      anchor: anchorSummary(anchor),
      profile,
      insights,
      gaps,
      corpus: counts,
      disclosure: "Flipbook's estimated relevance scores, not scientific measurements."
    };
  }

  /** Build a gap report from the session's own corpus, with a scoped label. */
  function gapsAnalyzerFor(payload, anchor, profile) {
    const papers = [];
    const seen = new Set();
    for (const category of payload.categories || []) {
      for (const item of category.items || []) {
        if (!item || !item.canonicalKey || seen.has(item.canonicalKey)) continue;
        seen.add(item.canonicalKey);
        papers.push(item);
      }
    }
    const label = `papers discovered around “${(profile && profile.title) || anchor.title}”`;
    return gaps.analyze({ anchor, papers, label });
  }

  // --------------------------------------------------------------- import --

  /**
   * Import a discovered paper through the finder's real download path.
   *
   * The renderer supplies only a canonical key; the record is re-resolved here,
   * so a payload the panel invented cannot become a library row.
   */
  async function importPaper(params = {}) {
    if (!options.library || typeof options.library.importDiscovered !== 'function') {
      return { ok: false, reason: 'unavailable', message: 'Library import is not available in this session.' };
    }
    const paper = params.canonicalKey ? store.getResearchPaper(params.canonicalKey) : null;
    if (!paper) {
      return { ok: false, reason: 'unknown-paper', message: 'That paper is not in the discovery catalogue yet.' };
    }
    const result = await options.library.importDiscovered(paper, { folderId: params.folderId });
    if (result && result.ok && result.book) {
      try {
        store.researchLogEvent('import', { canonicalKey: paper.canonicalKey, payload: { bookId: result.book.id } });
      } catch (_) { /* the audit row is best-effort */ }
      broadcast('research:imported', {
        canonicalKey: paper.canonicalKey,
        bookId: result.book.id,
        title: result.book.title,
        alreadyInLibrary: Boolean(result.alreadyInLibrary)
      });
    }
    return result;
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

  async function runAnalystAction(params = {}) {
    const actionId = params.action || 'explain-paper';
    const bookId = params.bookId;
    let anchor = params.anchor || null;
    if (!anchor && bookId != null) {
      anchor = anchorFor(bookId);
    }
    let papers = params.papers || [];
    if (!papers.length && bookId != null) {
      const full = await discover({ bookId, limit: 30 });
      const seen = new Set();
      for (const category of (full && full.categories) || []) {
        for (const item of category.items || []) {
          if (seen.has(item.canonicalKey)) continue;
          seen.add(item.canonicalKey);
          papers.push(item);
        }
      }
    }
    return analyst.runAction(actionId, {
      ...params,
      anchor,
      papers
    });
  }

  function clearActivity() {
    let count = 0;
    if (typeof store.clearResearchEvents === 'function') {
      count = store.clearResearchEvents();
    }
    return { ok: true, cleared: true, count };
  }

  function listActivity(limit = 100) {
    if (typeof store.researchEvents === 'function') {
      return store.researchEvents(null, limit);
    }
    return [];
  }

  function deleteActivity(id) {
    if (typeof store.deleteResearchEvent === 'function') {
      return { ok: store.deleteResearchEvent(id) };
    }
    return { ok: false };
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
    getSettings,
    updateSettings,
    sources: {
      list: async () => registry.list(getSettings(), await loadSecrets()),
      refreshSecrets,
      setKey: setSourceKey,
      setEnabled: setSourceEnabled,
      testConnection: testSourceConnection,
      reset: resetSource,
      rateLimits,
      keyed: () => KEYED_SOURCES.slice(),
      // Declared capability report, so the UI can show what each source can do
      // rather than implying every source answers every question.
      capabilities: async () => registry.list(getSettings(), await loadSecrets()).map((source) => ({
        id: source.id, label: source.label, tier: source.tier, capabilities: source.capabilities,
        ready: source.ready, configured: source.configured, enabled: source.enabled, note: source.note,
        lastSuccess: source.lastSuccess || null,
        // `needs` travels with the capability report so the settings pane can
        // offer a key field exactly where a key is what is missing.
        needs: source.needs || []
      }))
    },
    testSourceConnection,
    resetSource,
    setSourceEnabled,
    sourceRateLimits: rateLimits,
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
      prime: (domain, weight) => profile.prime(domain, weight),
      // The panel's paper profile, distinct from the reader's standing interests.
      forBook: (bookId, opts) => profileFor(bookId, opts || {})
    },
    // AI Research Discovery panel: state, a run, cancellation, insights and the
    // import path. `related` above remains the reader's compact list.
    panel: panelState,
    runPanel,
    cancel: cancelRun,
    insights: insightsFor,
    importPaper,
    depths: () => DEPTHS.slice(),
    notifications: {
      list: (status, limit) => notifications.list(status, limit),
      badge: () => notifications.badge(),
      mark: (id, status) => notifications.mark(id, status),
      markAll: (status) => notifications.markAll(status),
      clear: () => notifications.clear()
    },
    analyst: { ask: askAnalyst, compare, action: runAnalystAction, ACTIONS: analyst.ACTIONS },
    activity: { clear: clearActivity, list: listActivity, delete: deleteActivity },
    listActivity,
    deleteActivity,
    clearActivity,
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