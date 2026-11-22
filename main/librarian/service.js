/* ============================================================================
   Research Librarian: the service.

   This is the object the IPC layer talks to and the only file that knows about
   all the others. It composes:

     - the provider manager and the gateway (configuration, consent, fallback,
       ledger),
     - the six agents and the background pipeline,
     - the review workflow (accept, reject, edit, reclassify, merge categories),
     - the optional knowledge-graph projection.

   Two rules shape the whole surface:

     1. **Nothing is applied without an action.** The pipeline writes proposals;
        accepting one is what writes a tag, a category or a book field. The only
        exception is the pair of auto-apply switches, which are off by default and
        only ever touch tags and categories.
     2. **The original bytes are never touched.** No code here opens a document
        for writing. The library's own rule — import copies, editing backs up —
        is not weakened by a background feature.
   ========================================================================== */

const { loadSettings: loadAiSettings } = require('../ai/config');
const { createCredentialStore } = require('../ai/credentials');
const { createProviderManager } = require('../ai/providers');

const { DOC_STATUS, DECISION_STATUS, EDGE_STATUS, DISCLOSURE, ERROR, LibrarianError, PROMPT_VERSION, isEdgeKind } = require('./contracts');
const { ensureSchema } = require('./schema');
const { readSettings, writeSettings, publicSettings, AGENT_IDS } = require('./settings');
const { createRepository } = require('./repository');
const { createCache } = require('./cache');
const { createGateway } = require('./gateway');
const { extractDocument } = require('./extract');
const { usageSummary } = require('./usage');
const { createGraphBridge } = require('./graph-bridge');

const { createClassificationAgent } = require('./agents/classification');
const { createMetadataAgent } = require('./agents/metadata');
const { createRelationshipAgent } = require('./agents/relationship');
const { createRecommendationAgent } = require('./agents/recommendation');
const { createQualityAgent } = require('./agents/quality');
const { createInterestAgent } = require('./agents/interest');
const { createPipeline } = require('./pipeline');

const POLL_MS = 45 * 1000;

function createLibrarianService({
  store,
  userData = null,
  broadcast = () => {},
  logger = () => {},
  platform = process.platform,
  fetchImpl = globalThis.fetch,
  autoStart = true,
  now = () => Date.now(),
  // Injectable seams for tests and for a host that already owns a gateway.
  gateway: gatewayOverride = null,
  agents: agentsOverride = null,
  extractor: extractorOverride = null
} = {}) {
  if (!store || typeof store.getDb !== 'function') throw new Error('createLibrarianService requires a store');
  const db = store.getDb();
  ensureSchema(db);

  const repo = createRepository(db);
  const cache = createCache(db, { now });
  const settingsRef = { current: readSettings(store) };

  const credentials = createCredentialStore({
    platform,
    log: (message) => logger(`librarian credentials: ${message}`)
  });
  const providerManager = createProviderManager({
    getSettings: () => loadAiSettings(store),
    credentials,
    fetchImpl,
    logger
  });

  const gateway = gatewayOverride || createGateway({
    db,
    providerManager,
    getSettings: () => settingsRef.current,
    getAiSettings: () => loadAiSettings(store),
    cache,
    logger,
    now
  });

  const agents = agentsOverride || {
    classification: createClassificationAgent({ gateway, getSettings: () => settingsRef.current, logger }),
    metadata: createMetadataAgent({ gateway, getSettings: () => settingsRef.current, logger }),
    relationship: createRelationshipAgent({ gateway, getSettings: () => settingsRef.current, logger }),
    recommendation: createRecommendationAgent({ gateway, getSettings: () => settingsRef.current, logger }),
    quality: createQualityAgent({ gateway, getSettings: () => settingsRef.current, logger }),
    interest: createInterestAgent({ gateway, getSettings: () => settingsRef.current, logger })
  };

  const graph = createGraphBridge({ logger });

  const pipeline = createPipeline({
    db,
    repo,
    getSettings: () => settingsRef.current,
    gateway,
    agents,
    extractor: extractorOverride || ((args) => extractDocument({ ...args, store })),
    emit: (channel, payload) => {
      try {
        broadcast(channel, payload);
      } catch (err) {
        logger(`broadcast failed: ${err && err.message}`);
      }
    },
    logger,
    now,
    apply: {
      tags: (bookId, tags) => applyTags(bookId, tags),
      category: (bookId, name) => {
        const category = ensureCategory(name);
        if (!category) return [];
        store.addBookToCategory(bookId, category.id);
        return [`category:${category.name}`];
      }
    }
  });

  let pollTimer = null;
  let startTimer = null;

  // ---------------------------------------------------------------- settings --

  function getSettings() {
    settingsRef.current = readSettings(store);
    return settingsRef.current;
  }

  function updateSettings(patch = {}) {
    settingsRef.current = writeSettings(store, settingsRef.current, patch || {});
    if (!settingsRef.current.enabled) pipeline.cancelAll();
    broadcast('librarian:settings', publicSettings(settingsRef.current));
    return publicSettings(settingsRef.current);
  }

  async function settingsWithProviders() {
    const providerInfo = typeof gateway.describe === 'function'
      ? await gateway.describe().catch(() => null)
      : null;
    return {
      settings: publicSettings(getSettings()),
      providers: providerInfo,
      aiSettings: (() => {
        const ai = loadAiSettings(store);
        return {
          activeProviderId: ai.activeProviderId,
          providers: Object.fromEntries(Object.entries(ai.providers).map(([id, p]) => [id, {
            id,
            label: p.label,
            kind: p.kind,
            model: p.model,
            embedModel: p.embedModel,
            enabled: p.enabled,
            needsKey: p.needsKey,
            consent: ai.consent[id] || { approved: false }
          }]))
        };
      })(),
      disclosure: DISCLOSURE
    };
  }

  // ---------------------------------------------------------------- overview --

  function status() {
    const counts = repo.statusCounts();
    const queue = pipeline.status();
    return {
      counts,
      queue,
      edgeCounts: repo.edgeCounts(),
      settings: publicSettings(getSettings()),
      usage: usageSummary(db, { days: 7, now: now() }),
      runs: repo.lastRuns(6),
      graphAvailable: graph.available(),
      disclosure: DISCLOSURE,
      promptVersion: PROMPT_VERSION
    };
  }

  async function overview() {
    const counts = repo.statusCounts();
    const interests = repo.listInterests();
    const decisions = repo.listDecisions({ status: 'pending', limit: 8 });
    const edges = repo.listEdges({ status: 'suggested', limit: 8 });
    const observationRow = (() => {
      try {
        const raw = store.getState('librarian.interestObservation');
        return raw ? JSON.parse(raw) : null;
      } catch (err) {
        return null;
      }
    })();
    return {
      counts,
      queue: pipeline.queueState(),
      interests,
      observation: observationRow,
      decisions,
      edges: decorateEdges(edges),
      usage: usageSummary(db, { days: 7, now: now() }),
      settings: publicSettings(getSettings()),
      graphAvailable: graph.available(),
      disclosure: DISCLOSURE
    };
  }

  // ------------------------------------------------------------------- books --

  function listBooks(options = {}) {
    const rows = repo.listDocuments({
      status: options.status || null,
      needsReview: options.needsReview === true ? true : options.needsReview === false ? false : null,
      subject: options.subject || null,
      limit: options.limit || 200,
      offset: options.offset || 0
    });
    return {
      books: rows,
      counts: repo.statusCounts(),
      queue: pipeline.queueState()
    };
  }

  function getBook(bookId) {
    const id = Number(bookId);
    const document = repo.documentRow(id);
    const book = repo.getBook(id);
    if (!book) throw new LibrarianError('That book is not in the library.', { code: ERROR.NOT_FOUND });
    return {
      bookId: id,
      book: {
        id: book.id,
        title: book.title,
        author: book.author,
        format: book.format,
        pageCount: book.page_count,
        origin: book.origin || book.source,
        createdAt: book.created_at
      },
      document,
      decisions: repo.listDecisions({ bookId: id, limit: 200 }),
      edges: decorateEdges(repo.listEdges({ fromKey: `book:${id}`, limit: 100 })),
      recommendations: repo.listRecommendations({ bookId: id, limit: 100 }),
      events: repo.listEvents({ bookId: id, limit: 30 }),
      disclosure: DISCLOSURE
    };
  }

  async function analyze(bookId, { force = false } = {}) {
    return pipeline.processBook(Number(bookId), { reason: 'manual', force, queued: true });
  }

  async function analyzeAll({ limit = null, reason = 'manual-all' } = {}) {
    const cfg = getSettings();
    const result = await pipeline.scan({ reason, limit: limit || cfg.batchSize, manual: true });
    return { ...result, queue: pipeline.queueState() };
  }

  function cancel(bookId) {
    return pipeline.cancel(bookId);
  }

  /** Called by an import surface. Honours the reader's process-on-import switch;
   *  the periodic scan is the safety net for paths that do not call this. */
  function notifyImport(bookId) {
    const cfg = getSettings();
    if (!cfg.enabled || !cfg.autoProcess || !cfg.processOnImport) return { queued: false, reason: 'disabled' };
    return pipeline.enqueue(Number(bookId), { reason: 'import', priority: true });
  }

  function cancelAll() {
    return pipeline.cancelAll();
  }

  // -------------------------------------------------------------- decisions --

  function listDecisions(options = {}) {
    return {
      decisions: repo.listDecisions({
        bookId: options.bookId || null,
        kind: options.kind || null,
        status: options.status || null,
        limit: options.limit || 100,
        offset: options.offset || 0
      }),
      disclosure: DISCLOSURE
    };
  }

  function applyTags(bookId, tagNames) {
    const clean = [...new Set((tagNames || []).map((name) => String(name || '').trim()).filter(Boolean))];
    if (!clean.length) return [];
    const existing = typeof store.listBookTags === 'function' ? store.listBookTags(bookId) : [];
    const merged = [...new Set([...existing, ...clean])];
    if (typeof store.setBookTags === 'function') return store.setBookTags(bookId, merged);
    return merged;
  }

  function ensureCategory(name) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    if (typeof store.getCategoryByNameAndParent === 'function') {
      const found = store.getCategoryByNameAndParent(clean, null);
      if (found) return found;
    }
    return store.addCategory({ name: clean, isUserCreated: 0, source: 'ai', agent: 'librarian' });
  }

  function applyMetadata(bookId, payload = {}) {
    const changes = payload.changes || {};
    const patch = {};
    if (changes.title) patch.title = changes.title.to;
    if (changes.authors) {
      const names = Array.isArray(changes.authors.to) ? changes.authors.to : [changes.authors.to];
      patch.author = names.filter(Boolean).join(', ');
    } else if (changes.author) {
      patch.author = changes.author.to;
    }
    if (changes.publisher) patch.publisher = changes.publisher.to;
    if (changes.year) {
      const year = Number(changes.year.to);
      if (Number.isFinite(year) && year > 1400) patch.publishedAt = `${Math.round(year)}-01-01`;
    }
    if (changes.abstract) patch.description = changes.abstract.to;
    if (!Object.keys(patch).length) return { applied: [], patch: {} };
    const updated = store.updateBook(Number(bookId), patch);
    return { applied: Object.keys(patch), patch, book: updated };
  }

  function resolveDecision({ id, action, patch = null, note = null } = {}) {
    const decision = repo.getDecision(id);
    if (!decision) throw new LibrarianError('That proposal no longer exists.', { code: ERROR.NOT_FOUND });
    if (!['pending', 'edited'].includes(decision.status)) {
      throw new LibrarianError('That proposal has already been reviewed.', { code: ERROR.INVALID });
    }
    if (!['accept', 'reject', 'edit'].includes(action)) {
      throw new LibrarianError('Unknown review action.', { code: ERROR.INVALID });
    }

    const applied = [];
    let payload = decision.payload;
    if (action === 'edit') {
      payload = { ...decision.payload, ...(patch && typeof patch === 'object' ? patch : {}) };
    }

    if (action === 'accept' || action === 'edit') {
      try {
        if (decision.kind === 'tag') {
          const tags = (payload.tags || []).map((tag) => (typeof tag === 'string' ? tag : tag.name)).filter(Boolean);
          if (tags.length) applied.push(...applyTags(decision.bookId, tags));
        } else if (decision.kind === 'category') {
          const category = ensureCategory(payload.recommended);
          if (category) {
            store.addBookToCategory(decision.bookId, category.id);
            applied.push(`category:${category.name}`);
          }
        } else if (decision.kind === 'metadata') {
          const result = applyMetadata(decision.bookId, payload);
          applied.push(...result.applied);
        } else if (decision.kind === 'classification' || decision.kind === 'concept') {
          // The document row already holds the classification. An edit updates
          // the row so libraries, searches and the graph agree immediately.
          const update = {};
          if (payload.primarySubject !== undefined) update.primarySubject = payload.primarySubject;
          if (payload.secondarySubjects !== undefined) update.secondarySubjects = JSON.stringify(payload.secondarySubjects || []);
          if (payload.summary !== undefined) update.summary = payload.summary;
          if (payload.methodology !== undefined) update.methodology = payload.methodology;
          if (payload.docType !== undefined) update.docType = payload.docType;
          if (payload.language !== undefined) update.language = payload.language;
          if (payload.keywords !== undefined) update.keywords = JSON.stringify(payload.keywords || []);
          if (payload.concepts !== undefined) update.concepts = JSON.stringify(payload.concepts || []);
          if (payload.tags !== undefined) update.tags = JSON.stringify(payload.tags || []);
          if (Object.keys(update).length) repo.updateDocument(decision.bookId, update);
        }
      } catch (err) {
        logger(`applying decision ${decision.id} failed: ${err && err.message}`);
        throw new LibrarianError(`The proposal was reviewed but could not be applied: ${err.message}`, { code: ERROR.INVALID });
      }
    }

    const status = action === 'reject'
      ? DECISION_STATUS.rejected
      : action === 'edit'
        ? DECISION_STATUS.edited
        : DECISION_STATUS.accepted;
    const resolved = repo.resolveDecision(decision.id, {
      status,
      note: note || (action === 'edit' ? 'Edited and accepted by you.' : null),
      payload: action === 'edit' ? payload : null,
      // An edited proposal is authoritative: a person corrected it, so its
      // confidence is no longer a model estimate.
      ...(action === 'edit' ? { confidence: 1, provider: 'user', model: 'manual' } : {})
    });

    if (decision.bookId) {
      const pending = repo.pendingDecisionCount(decision.bookId);
      const document = repo.documentRow(decision.bookId);
      if (document && pending === 0 && Number(document.confidence || 0) >= getSettings().reviewThreshold) {
        repo.updateDocument(decision.bookId, { needsReview: 0, status: DOC_STATUS.ready });
      }
      repo.recordEvent({
        bookId: decision.bookId,
        kind: `decision-${status}`,
        payload: { decisionId: decision.id, kind: decision.kind, applied }
      });
      broadcast('librarian:book', { bookId: decision.bookId, status: 'reviewed', decisionId: decision.id });
    }

    return { decision: repo.getDecision(decision.id), applied, disclosure: DISCLOSURE };
  }

  /** A direct correction that does not require accepting a model's proposal
   *  first. It supersedes any pending classification and becomes the record. */
  function reclassify(bookId, patch = {}) {
    const id = Number(bookId);
    const book = repo.getBook(id);
    if (!book) throw new LibrarianError('That book is not in the library.', { code: ERROR.NOT_FOUND });
    const clean = {};
    if (patch.primarySubject !== undefined) clean.primarySubject = String(patch.primarySubject || '').trim().slice(0, 120) || null;
    if (Array.isArray(patch.secondarySubjects)) clean.secondarySubjects = patch.secondarySubjects.slice(0, 8);
    if (patch.summary !== undefined) clean.summary = String(patch.summary || '').slice(0, 1200);
    if (patch.methodology !== undefined) clean.methodology = String(patch.methodology || '').slice(0, 120) || null;
    if (Array.isArray(patch.tags)) clean.tags = patch.tags.slice(0, 20).map((tag) => (typeof tag === 'string' ? { name: tag, confidence: 1 } : tag));
    if (!Object.keys(clean).length) throw new LibrarianError('There was nothing to reclassify.', { code: ERROR.INVALID });

    repo.ensureDocument(id);
    repo.supersedePending(id, ['classification', 'category']);
    repo.updateDocument(id, {
      ...clean,
      ...(clean.secondarySubjects ? { secondarySubjects: JSON.stringify(clean.secondarySubjects) } : {}),
      ...(clean.tags ? { tags: JSON.stringify(clean.tags) } : {}),
      provider: 'user',
      model: 'manual',
      promptVersion: PROMPT_VERSION,
      confidence: 1,
      needsReview: 0,
      status: DOC_STATUS.ready,
      processedAt: new Date(now()).toISOString()
    });
    const decision = repo.createDecision({
      bookId: id,
      kind: 'classification',
      payload: clean,
      confidence: 1,
      explanation: 'Reclassified by you. This replaces the model proposal.',
      evidence: [{ kind: 'user' }],
      provider: 'user',
      model: 'manual',
      promptVersion: PROMPT_VERSION
    });
    repo.resolveDecision(decision.id, { status: DECISION_STATUS.accepted, note: 'Reclassified by you.' });
    repo.recordEvent({ bookId: id, kind: 'reclassified', payload: clean });
    broadcast('librarian:book', { bookId: id, status: 'reclassified' });
    return { document: repo.documentRow(id), decision: repo.getDecision(decision.id) };
  }

  /** Merge one category into another, preserving assignments and children. */
  function mergeCategories({ fromId, toId } = {}) {
    const from = Number(fromId);
    const to = Number(toId);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) {
      throw new LibrarianError('Choose two different categories to merge.', { code: ERROR.INVALID });
    }
    const source = store.getCategory(from);
    const target = store.getCategory(to);
    if (!source || !target) throw new LibrarianError('That category does not exist.', { code: ERROR.NOT_FOUND });
    const run = db.transaction(() => {
      db.prepare('INSERT OR IGNORE INTO book_categories (book_id, category_id) SELECT book_id, ? FROM book_categories WHERE category_id = ?').run(to, from);
      db.prepare('DELETE FROM book_categories WHERE category_id = ?').run(from);
      db.prepare('UPDATE categories SET parent_id = ? WHERE parent_id = ?').run(to, from);
      db.prepare('DELETE FROM categories WHERE id = ?').run(from);
    });
    run();
    repo.recordEvent({ kind: 'category-merged', payload: { from: source.name, to: target.name } });
    return { merged: { from: source, to: target } };
  }

  // ------------------------------------------------------------------- edges --

  function decorateEdges(edges) {
    const titles = repo.bookTitles(edges.flatMap((edge) => [edge.fromKey, edge.toKey]));
    return edges.map((edge) => ({
      ...edge,
      fromTitle: titles[edge.fromKey] || edge.fromKey,
      toTitle: titles[edge.toKey] || edge.toKey
    }));
  }

  function listEdges(options = {}) {
    const edges = repo.listEdges({
      fromKey: options.bookId ? `book:${Number(options.bookId)}` : options.fromKey || null,
      kind: options.kind || null,
      status: options.status || null,
      limit: options.limit || 200
    });
    return { edges: decorateEdges(edges), counts: repo.edgeCounts(), disclosure: DISCLOSURE };
  }

  function graphAround({ bookId, status = null, limit = 200 } = {}) {
    const key = `book:${Number(bookId)}`;
    const edges = repo.listEdges({ fromKey: key, status, limit });
    const neighbours = new Set();
    for (const edge of edges) {
      if (edge.fromKey === key) neighbours.add(edge.toKey);
      if (edge.toKey === key) neighbours.add(edge.fromKey);
    }
    const titles = repo.bookTitles([key, ...neighbours]);
    return {
      center: key,
      edges: decorateEdges(edges),
      nodes: [...neighbours].map((nodeKey) => ({
        key: nodeKey,
        label: titles[nodeKey] || nodeKey,
        type: nodeKey.split(':')[0]
      })),
      disclosure: DISCLOSURE
    };
  }

  async function decideEdge({ id, action } = {}) {
    const edge = repo.getEdge(id);
    if (!edge) throw new LibrarianError('That connection no longer exists.', { code: ERROR.NOT_FOUND });
    if (!['accept', 'reject'].includes(action)) throw new LibrarianError('Unknown review action.', { code: ERROR.INVALID });
    const status = action === 'accept' ? EDGE_STATUS.accepted : EDGE_STATUS.rejected;
    const updated = repo.setEdgeStatus(edge.id, status);
    let projection = null;
    if (action === 'accept') projection = await graph.applyDecision(updated, status);
    if (updated.fromKey.startsWith('book:')) {
      repo.recordEvent({
        bookId: Number(updated.fromKey.slice(5)),
        kind: `edge-${status}`,
        payload: { edgeId: updated.id, to: updated.toKey, kind: updated.kind }
      });
    }
    broadcast('librarian:edge', { edge: updated, projection });
    return { edge: updated, projection, disclosure: DISCLOSURE };
  }

  async function createEdge({ fromBookId, toKey = null, toBookId = null, kind = 'user-link', note = null } = {}) {
    const from = Number(fromBookId);
    if (!repo.getBook(from)) throw new LibrarianError('That book is not in the library.', { code: ERROR.NOT_FOUND });
    let target = toKey;
    if (!target && toBookId !== null) target = `book:${Number(toBookId)}`;
    if (!target || String(target) === `book:${from}`) {
      throw new LibrarianError('Choose a second document or concept for the connection.', { code: ERROR.INVALID });
    }
    if (String(target).startsWith('book:')) {
      const targetId = Number(String(target).slice(5));
      if (!repo.getBook(targetId)) throw new LibrarianError('That document is not in the library.', { code: ERROR.NOT_FOUND });
    }
    if (!isEdgeKind(kind)) throw new LibrarianError('Unknown relationship type.', { code: ERROR.INVALID });
    let edge = repo.upsertEdge({
      fromKey: `book:${from}`,
      toKey: String(target),
      kind,
      weight: 1,
      confidence: 1,
      explanation: note || 'Connected by you.',
      evidence: [{ kind: 'user', note: note || null }],
      source: 'user',
      status: EDGE_STATUS.accepted,
      provider: 'user',
      model: 'manual',
      promptVersion: PROMPT_VERSION
    });
    // A user-created link is accepted by definition. upsertEdge refuses to
    // overwrite a previous review decision, so set the status explicitly.
    if (edge.status !== EDGE_STATUS.accepted) edge = repo.setEdgeStatus(edge.id, EDGE_STATUS.accepted);
    const projection = await graph.link(edge);
    repo.recordEvent({ bookId: from, kind: 'edge-created', payload: { edgeId: edge.id, to: edge.toKey, kind: edge.kind } });
    broadcast('librarian:edge', { edge, projection });
    return { edge, projection, disclosure: DISCLOSURE };
  }

  // --------------------------------------------------------- recommendations --

  /** Read-only view for the graph surface: what the librarian proposes, with
   *  resolved titles, and nothing it has already decided. */
  function graphPending(options = {}) {
    const edges = repo.listEdges({ status: 'suggested', limit: Number(options.limit) || 200 });
    return { edges: decorateEdges(edges), disclosure: DISCLOSURE };
  }

  function listRecommendations(options = {}) {
    return {
      recommendations: repo.listRecommendations({
        bookId: options.bookId || null,
        kind: options.kind || null,
        status: options.status || null,
        limit: options.limit || 100
      }),
      disclosure: DISCLOSURE
    };
  }

  function setRecommendationStatus({ id, status } = {}) {
    const entry = repo.setRecommendationStatus(id, status);
    broadcast('librarian:recommendations', { bookId: entry ? entry.bookId : null });
    return { recommendation: entry };
  }

  // --------------------------------------------------------------- interests --

  function listInterests() {
    return {
      interests: repo.listInterests(),
      observation: (() => {
        try {
          const raw = store.getState('librarian.interestObservation');
          return raw ? JSON.parse(raw) : null;
        } catch (err) {
          return null;
        }
      })(),
      disclosure: DISCLOSURE
    };
  }

  async function recomputeInterests({ allowModel = true } = {}) {
    return pipeline.refreshInterests({ allowModel });
  }

  // ------------------------------------------------------------------ usage --

  function usage({ days = 30 } = {}) {
    return usageSummary(db, { days, now: now() });
  }

  function events({ bookId = null, limit = 50 } = {}) {
    return { events: repo.listEvents({ bookId, limit }) };
  }

  async function projectToGraph({ status = 'suggested' } = {}) {
    const edges = repo.listEdges({ status, limit: 500 });
    const result = await graph.suggest(edges);
    return { ...result, edges: edges.length };
  }

  // -------------------------------------------------------------- lifecycle --

  function start() {
    if (startTimer || pollTimer) return { started: false, reason: 'already-started' };
    startTimer = setTimeout(() => {
      startTimer = null;
      try {
        pipeline.start();
      } catch (err) {
        logger(`librarian startup scan failed: ${err && err.message}`);
      }
    }, 2500);
    if (startTimer.unref) startTimer.unref();
    pollTimer = setInterval(() => {
      if (!getSettings().enabled || !getSettings().autoProcess) return;
      void pipeline.scan({ reason: 'poll' }).catch((err) => logger(`librarian poll failed: ${err && err.message}`));
    }, POLL_MS);
    if (pollTimer.unref) pollTimer.unref();
    return { started: true };
  }

  function stop() {
    if (startTimer) clearTimeout(startTimer);
    if (pollTimer) clearInterval(pollTimer);
    startTimer = null;
    pollTimer = null;
    pipeline.cancelAll();
    return { stopped: true };
  }

  if (autoStart) start();

  return {
    // configuration
    getSettings,
    updateSettings,
    settingsWithProviders,
    agents: AGENT_IDS,
    // read
    status,
    overview,
    listBooks,
    getBook,
    listDecisions,
    listEdges,
    graphAround,
    graphPending,
    listRecommendations,
    listInterests,
    usage,
    events,
    // background control
    analyze,
    analyzeAll,
    cancel,
    cancelAll,
    notifyImport,
    start,
    stop,
    // review
    resolveDecision,
    reclassify,
    mergeCategories,
    decideEdge,
    createEdge,
    setRecommendationStatus,
    recomputeInterests,
    projectToGraph,
    // expose for tests
    _internals: { db, repo, gateway, pipeline, agents, cache, graph }
  };
}

module.exports = { createLibrarianService };
