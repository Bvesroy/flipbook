/* ============================================================================
   Research Ingest: the pipeline.

   This is the seam the rest of the app talks to. It composes the pieces and it
   is the only place that decides the *order* of the stages:

     plan     ask the locator where each verified paper can be read
     review   stop here when the reader wants to approve the list
     retrieve run the bounded download pool through the finder
     import   put each readable document in the library and the collection
     order    write the five-stage reading order and the queue
     ready    hand the reader a collection they can start reading

   Two rules shape everything below.

   **A stage is not a promise.** Every state written here is written after the
   fact: a document is `imported` only when a verified file exists and a book
   row points at it, and an order exists only when every paper in it has a
   rationale. There are no placeholders and no optimistic progress.

   **A failure is a document, not a session.** A paper with no open copy, a
   corrupt download and a paywall are all recorded outcomes with a reason. The
   session still delivers its collection, its order and its explanation.
   ========================================================================== */

const fs = require('node:fs');

const {
  SESSION_STATUS,
  DOC_STATUS,
  IMPORT_MODE,
  QUEUE_STATUS,
  READING_STAGES,
  stageById,
  describeRejection,
  resolveLimits,
  EXPORT_FORMAT_IDS,
  INTELLIGENCE_QUESTIONS
} = require('./contracts');
const { createIngestSettings } = require('./settings');
const { createIngestStore } = require('./queue-store');
const { createLocator } = require('./locator');
const { createDownloadManager } = require('./download-manager');
const { createIngestLibrary, collectionNameFor } = require('./library');
const { createIngestSessionStore } = require('./session-store');
const { canonicalKeyFor } = require('../research/dedupe');
const { keywords } = require('../research/text');

/** Finder reasons that mean the work exists but nothing open could be read. */
const NO_FILE_REASONS = new Set([
  'no-open-copy', 'no-identifier', 'paywalled', 'auth', 'unsupported', 'nopdf', 'challenge', 'not-open-access'
]);

/**
 * @param {object} options
 * @param {object} options.store             - the library store
 * @param {object} options.workspaceStore    - collections
 * @param {object} options.finder            - the finder service (importDiscovered)
 * @param {string} options.userData
 * @param {object} [options.settings]        - a settings service override
 * @param {object} [options.locator]
 * @param {object} [options.verify]
 * @param {object} [options.intelligence]    - cross-paper layer (optional)
 * @param {object} [options.exporter]
 * @param {object} [options.ordering]        - { refine } optional model refinement
 * @param {Function} [options.broadcast]
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 */
function createIngestService(options = {}) {
  const store = options.store;
  const workspaceStore = options.workspaceStore || null;
  const finder = options.finder || null;
  const broadcast = typeof options.broadcast === 'function' ? options.broadcast : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  if (!store) throw new Error('createIngestService needs a store');
  if (!finder) throw new Error('createIngestService needs the finder service');

  const db = typeof store.getDb === 'function' ? store.getDb() : null;
  if (!db) throw new Error('createIngestService needs a database handle');

  const ingestStore = createIngestStore({ db, log });
  ingestStore.ensure();

  const sessions = options.sessionStore || createIngestSessionStore({ userData: options.userData || process.cwd(), log });

  /** Total bytes of imported documents across every session. */
  function usedBytes() {
    try {
      const row = db.prepare('SELECT IFNULL(SUM(bytes), 0) AS total FROM ingest_documents WHERE file_path IS NOT NULL').get();
      return Number(row && row.total) || 0;
    } catch (_) {
      return 0;
    }
  }

  const settingsService = options.settings || createIngestSettings({ store, usage: usedBytes, log });
  const locator = options.locator || createLocator({ log });
  const verify = options.verify || require('./verify');
  const library = options.library || createIngestLibrary({ store, workspaceStore, log });
  const exporter = options.exporter || require('./export').createExporter();

  const runs = new Map();   // sessionId -> { controller, state: 'running'|'paused'|'cancelled' }

  const manager = createDownloadManager({
    importPaper: (paper, request) => finder.importDiscovered(toFinderPaper(paper), {
      signal: request && request.signal ? request.signal : null
    }),
    verify,
    findExisting: (paper) => library.findExisting(paper),
    findBySha: (sha) => {
      const active = currentRun();
      return active ? ingestStore.findDocumentBySha(active.sessionId, sha) : null;
    },
    logAttempt: (documentId, entry) => ingestStore.logAttempt(documentId, entry),
    onDocument: ({ documentId, patch, event }) => {
      try {
        ingestStore.updateDocument(documentId, { status: patch.status });
      } catch (err) {
        log(`[ingest] document state could not be written: ${err && err.message}`);
      }
      emit(event, { sessionId: (ingestStore.getDocument(documentId) || {}).sessionId || null });
    },
    settings: () => settingsService.load(),
    log,
    now
  });

  function currentRun() {
    for (const [sessionId, run] of runs) {
      if (run.state === 'running' || run.state === 'paused') return { sessionId, ...run };
    }
    return null;
  }

  function emit(event, extra = {}) {
    try {
      broadcast('ingest:event', { ...event, ...extra, at: new Date(now()).toISOString() });
    } catch (err) {
      log(`[ingest] event could not be broadcast: ${err && err.message}`);
    }
  }

  function setStage(sessionId, stage, detail = null) {
    ingestStore.updateSession(sessionId, { stage, stageDetail: detail });
    sessions.patch(sessionId, { stage, stageDetail: detail });
    emit({ kind: 'stage', sessionId, stage, detail });
  }

  function setStatus(sessionId, status, extra = {}) {
    const patch = { status, ...extra };
    if (status === SESSION_STATUS.READY || status === SESSION_STATUS.ERROR || status === SESSION_STATUS.CANCELLED) {
      patch.completedAt = new Date(now()).toISOString();
    }
    ingestStore.updateSession(sessionId, patch);
    sessions.patch(sessionId, patch);
    emit({ kind: 'status', sessionId, status });
  }

  // ------------------------------------------------------------- planning --

  /** The anchor record: what the reader has open, from the library's own data. */
  function anchorFor(bookId) {
    const book = store.getBook(Number(bookId));
    if (!book) return null;
    let meta = null;
    try {
      meta = typeof store.getPublicationMeta === 'function' ? store.getPublicationMeta(book.id) : null;
    } catch (_) { /* metadata is optional */ }
    const title = (meta && meta.title) || book.title || null;
    return {
      bookId: book.id,
      title,
      year: meta && meta.year ? Number(meta.year) : null,
      abstract: (meta && meta.abstract) || book.description || null,
      doi: (meta && meta.doi) || null,
      arxivId: (meta && meta.arxivId) || null,
      authors: book.author ? String(book.author).split(',').map((entry) => entry.trim()).filter(Boolean) : [],
      keywords: keywords([title, (meta && meta.abstract) || book.description || ''].filter(Boolean).join(' ')).slice(0, 12)
    };
  }

  /** Everything the finder needs, and nothing it should not trust. */
  function toFinderPaper(paper) {
    return {
      title: paper.title,
      authors: paper.authors || [],
      year: paper.year || null,
      doi: paper.doi || null,
      arxivId: paper.arxivId || null,
      abstract: paper.abstract || null,
      venue: paper.venue || null,
      publisher: paper.publisher || null,
      citationCount: paper.citationCount == null ? null : Number(paper.citationCount),
      isOpenAccess: paper.isOpenAccess === true,
      pdfUrl: paper.pdfUrl || null,
      landingUrl: paper.landingUrl || null,
      sources: paper.sources || []
    };
  }

  /** Normalise one discovered record into the document row we persist. */
  function documentDraft(paper, index, located) {
    return {
      key: canonicalKeyFor(paper) || `title:${String(paper.title || '').slice(0, 80)}:${index}`,
      title: String(paper.title || 'Untitled record').slice(0, 500),
      authors: Array.isArray(paper.authors) ? paper.authors.slice(0, 24) : [],
      year: paper.year ? Number(paper.year) : null,
      venue: paper.venue || null,
      doi: paper.doi || null,
      arxivId: paper.arxivId || null,
      abstract: paper.abstract ? String(paper.abstract).slice(0, 4000) : null,
      categories: Array.isArray(paper.categories) ? paper.categories.slice(0, 8) : [],
      relevance: paper.score == null ? null : Number(paper.score),
      candidateCount: located ? located.candidates.length : 0,
      accessible: located ? located.accessible : false,
      locateReason: located ? located.reason : 'no-identifier',
      candidates: located ? located.candidates : [],
      versions: located ? located.versions : [],
      evidence: located ? located.evidence : []
    };
  }

  /**
   * Turn a discovery/deep-research collection into a plan.
   *
   * Only records the research layer delivered are accepted — this function has
   * no path that invents a paper. A record without a title is dropped, because a
   * paper with no title cannot be imported, ordered or cited.
   */
  function buildPlan(papers, anchor, settings) {
    const limits = resolveLimits(settings);
    const seen = new Set();
    const plan = [];
    for (const paper of Array.isArray(papers) ? papers : []) {
      if (!paper || !paper.title) continue;
      const key = canonicalKeyFor(paper) || `title:${String(paper.title).slice(0, 80)}`;
      if (anchor && anchor.title && key === canonicalKeyFor(anchor)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      plan.push(paper);
      if (plan.length >= limits.maxImport) break;
    }
    return plan;
  }

  // ------------------------------------------------------------- execution --

  /**
   * Start or resume a session.
   *
   * `papers` is the verified collection from the research layer. When it is
   * absent and the session already exists, this is a resume: the plan is read
   * from SQLite and only the documents that are not terminal are retried.
   */
  async function start(input = {}) {
    const settings = settingsService.load();
    const limits = resolveLimits(settings);
    const existingId = input.sessionId || (input.bookId ? sessions.list().find((entry) => Number(entry.bookId) === Number(input.bookId) && entry.status !== SESSION_STATUS.READY) : null);
    const existing = existingId && typeof existingId === 'object' ? existingId : (existingId ? sessions.get(existingId) : null);

    const bookId = input.bookId || (existing && existing.bookId) || null;
    const anchor = bookId ? anchorFor(bookId) : null;
    if (!anchor) {
      return { ok: false, error: 'There is no open document to research.', code: 'no-document' };
    }
    if (currentRun()) {
      return { ok: false, error: 'A research run is already in progress. Pause or cancel it first.', code: 'busy' };
    }
    if (settings.importMode === IMPORT_MODE.AUTO && input.approve !== true) {
      // autoImport means the reader has already approved autonomy in settings.
    } else if (!settings.autoImport && input.approve !== true && input.papers && input.papers.length) {
      // Locate first, then ask. This is the manual path and it is the default.
      return planOnly({ bookId, anchor, papers: input.papers, settings, limits, session: existing });
    }

    const session = existing && existing.status !== SESSION_STATUS.READY
      ? existing
      : createSession({ bookId, anchor, settings, title: input.title });

    const plan = (Array.isArray(input.papers) && input.papers.length)
      ? buildPlan(input.papers, anchor, settings)
      : readPlanFromStore(session.id);

    if (!plan.length) {
      return { ok: false, error: 'This research session has no papers to import.', code: 'empty-plan', sessionId: session.id };
    }

    return runPipeline({ session, anchor, plan, settings, limits, approve: input.approve === true });
  }

  function createSession({ bookId, anchor, settings, title }) {
    const id = sessions.newId();
    const label = String(title || anchor.title || 'Untitled research').slice(0, 160);
    const record = ingestStore.createSession({
      id,
      bookId,
      anchorKey: canonicalKeyFor(anchor) || null,
      title: label,
      settings
    });
    sessions.put({
      id,
      bookId,
      anchorKey: canonicalKeyFor(anchor) || null,
      title: label,
      status: SESSION_STATUS.QUEUED,
      stage: 'plan',
      settings,
      plan: [],
      counters: {},
      createdAt: record.createdAt || new Date(now()).toISOString()
    });
    return sessions.get(id);
  }

  /** The plan a previous run persisted, so a resume does not depend on the UI. */
  function readPlanFromStore(sessionId) {
    return ingestStore.listDocuments(sessionId).map((document) => ({
      title: document.title,
      authors: document.authors || [],
      year: document.year,
      venue: document.venue,
      doi: document.doi,
      arxivId: document.arxivId,
      abstract: document.abstract,
      categories: document.categories || [],
      key: document.canonicalKey
    }));
  }

  /** Locate, record, and stop for the reader's approval. */
  async function planOnly({ bookId, anchor, papers, settings, limits, session: existing }) {
    const session = existing || createSession({ bookId, anchor, settings });
    setStatus(session.id, SESSION_STATUS.LOCATING);
    setStage(session.id, 'plan', 'Locating readable copies');

    const plan = buildPlan(papers, anchor, settings);
    const drafts = [];
    for (let index = 0; index < plan.length; index += 1) {
      const paper = plan[index];
      let located = null;
      try {
        located = await locator.locate(paper, { settings, anchor });
      } catch (err) {
        log(`[ingest] locator failed for “${paper.title}”: ${err && err.message}`);
        located = null;
      }
      drafts.push({ paper, located, draft: documentDraft(paper, index, located) });
    }

    const rows = [];
    for (let index = 0; index < drafts.length; index += 1) {
      const entry = drafts[index];
      const row = ingestStore.upsertDocument(session.id, {
        canonicalKey: entry.draft.key,
        evidence: entry.draft.evidence,
        versions: entry.draft.versions,
        title: entry.draft.title,
        authors: entry.draft.authors,
        year: entry.draft.year,
        venue: entry.draft.venue,
        doi: entry.draft.doi,
        arxivId: entry.draft.arxivId,
        abstract: entry.draft.abstract,
        categories: entry.draft.categories,
        relevance: entry.draft.relevance,
        candidates: entry.draft.candidates,
        position: index,
        status: DOC_STATUS.PENDING,
        acquisition: entry.located && entry.located.accessible ? 'none' : 'metadata',
        landingUrl: entry.paper.landingUrl || null,
        pdfUrl: entry.paper.pdfUrl || null,
        sourceUrl: entry.paper.landingUrl || entry.paper.pdfUrl || null,
        rejectReason: entry.located && entry.located.reason !== 'ok' ? entry.located.reason : null
      });
      rows.push({ ...row, evidence: entry.draft.evidence, versions: entry.draft.versions });
    }

    sessions.patch(session.id, {
      plan: rows.map((row) => ({ documentId: row.id, key: row.canonicalKey, title: row.title })),
      counters: {
        planned: rows.length,
        accessible: rows.filter((row) => (row.candidates || []).some((candidate) => (candidate.kind === 'pdf' || candidate.kind === 'html') && candidate.tier >= 40)).length
      }
    });
    setStatus(session.id, SESSION_STATUS.REVIEW);
    setStage(session.id, 'review', 'Waiting for the reader to approve the list');

    return { ok: true, sessionId: session.id, session: sessionView(session.id), awaitingApproval: true };
  }

  /** The full run: retrieve, import, order. */
  async function runPipeline({ session, anchor, plan, settings, limits, approve }) {
    const controller = new AbortController();
    runs.set(session.id, { controller, state: 'running', startedAt: now() });

    try {
      setStatus(session.id, SESSION_STATUS.LOCATING);
      setStage(session.id, 'plan', 'Locating readable copies');

      // ---- ensure every planned paper has a row -------------------------
      const rows = [];
      for (let index = 0; index < plan.length; index += 1) {
        const paper = plan[index];
        const key = canonicalKeyFor(paper) || `title:${String(paper.title || '').slice(0, 80)}:${index}`;
        const existingRow = ingestStore.findDocumentByKey(session.id, key);
        if (existingRow && [DOC_STATUS.IMPORTED, DOC_STATUS.DUPLICATE, DOC_STATUS.METADATA_ONLY].includes(existingRow.status)) {
          rows.push({ row: existingRow, paper });
          continue;
        }
        let located = null;
        try {
          located = await locator.locate(paper, { settings, anchor });
        } catch (err) {
          log(`[ingest] locator failed for “${paper.title}”: ${err && err.message}`);
        }
        const draft = documentDraft(paper, index, located);
        const row = ingestStore.upsertDocument(session.id, {
          canonicalKey: draft.key,
          evidence: draft.evidence,
          versions: draft.versions,
          title: draft.title,
          authors: draft.authors,
          year: draft.year,
          venue: draft.venue,
          doi: draft.doi,
          arxivId: draft.arxivId,
          abstract: draft.abstract,
          categories: draft.categories,
          relevance: draft.relevance,
          candidates: draft.candidates,
          position: index,
          status: DOC_STATUS.PENDING,
          landingUrl: paper.landingUrl || null,
          pdfUrl: paper.pdfUrl || null,
          sourceUrl: paper.landingUrl || paper.pdfUrl || null
        });
        rows.push({ row, paper });
      }

      sessions.patch(session.id, {
        plan: rows.map((entry) => ({ documentId: entry.row.id, key: entry.row.canonicalKey, title: entry.row.title }))
      });

      // ---- retrieve ------------------------------------------------------
      if (controller.signal.aborted) throw abortError();
      setStatus(session.id, SESSION_STATUS.RETRIEVING);
      setStage(session.id, 'retrieve', `${rows.length} paper${rows.length === 1 ? '' : 's'} to retrieve`);

      const toRetrieve = rows.filter((entry) => !entry.row.file_path && !entry.row.sha256);
      const items = toRetrieve.map((entry) => ({
        documentId: entry.row.id,
        paper: {
          ...toFinderPaper(entry.paper),
          sha256: entry.row.sha256 || null
        }
      }));

      const outcome = await manager.run(items, {
        concurrency: limits.concurrency,
        limits,
        usedBytes: usedBytes(),
        signal: controller.signal,
        onResult: (item, result) => {
          const patch = {
            status: result.status,
            acquisition: result.acquisition || 'none',
            bookId: result.bookId || null,
            filePath: result.filePath || null,
            sha256: result.sha256 || null,
            bytes: result.bytes == null ? null : Number(result.bytes),
            mime: result.mime || null,
            pageCount: result.pageCount == null ? null : Number(result.pageCount),
            verification: result.verification || null,
            source: result.source || null,
            sourceLabel: result.sourceLabel || null,
            sourceUrl: result.sourceUrl || null,
            rejectReason: result.ok ? null : (result.reason || 'unknown'),
            rejectDetail: result.detail || null,
            attempts: result.attempts == null ? 1 : Number(result.attempts),
            verified: result.verification && result.verification.ok ? 1 : 0
          };
          try {
            ingestStore.updateDocument(item.documentId, patch);
          } catch (err) {
            log(`[ingest] could not persist retrieval result: ${err && err.message}`);
          }
        }
      });

      runs.get(session.id).outcome = outcome;
      if (outcome.cancelled) {
        setStatus(session.id, SESSION_STATUS.CANCELLED);
        return { ok: true, sessionId: session.id, cancelled: true, session: sessionView(session.id) };
      }

      // ---- import --------------------------------------------------------
      setStatus(session.id, SESSION_STATUS.IMPORTING);
      setStage(session.id, 'import', 'Adding documents to the library');
      const collectionChoice = library.ensureCollection(
        { ...session, summary: { collectionName: collectionNameFor(session) } },
        settings
      );
      if (collectionChoice.collection) {
        sessions.patch(session.id, {
          collection: {
            id: collectionChoice.collection.id,
            name: collectionChoice.collection.name,
            created: collectionChoice.created
          }
        });
      }

      const documents = ingestStore.listDocuments(session.id);
      for (const document of documents) {
        if (![DOC_STATUS.IMPORTED, DOC_STATUS.DUPLICATE, DOC_STATUS.METADATA_ONLY].includes(document.status)) continue;

        let bookId = document.bookId;
        if (!bookId && document.status === DOC_STATUS.METADATA_ONLY) {
          const registered = library.registerMetadata({
            title: document.title,
            authors: document.authors || [],
            year: document.year,
            venue: document.venue,
            doi: document.doi,
            arxivId: document.arxivId,
            abstract: document.abstract,
            landingUrl: document.landingUrl,
            pdfUrl: document.pdfUrl,
            sources: []
          }, { sessionId: session.id });
          if (registered.ok && registered.book) {
            bookId = registered.book.id;
            ingestStore.updateDocument(document.id, { bookId });
          }
        }
        if (!bookId) continue;
        if (collectionChoice.collection) {
          library.attach(collectionChoice.collection.id, bookId, {
            sessionId: session.id,
            canonicalKey: document.canonicalKey,
            title: document.title,
            stage: document.stage,
            acquisition: document.acquisition,
            verification: document.verification,
            doi: document.doi,
            arxivId: document.arxivId,
            sourceUrl: document.sourceUrl,
            pdfUrl: document.pdfUrl,
            sha256: document.sha256,
            bytes: document.bytes,
            pageCount: document.pageCount,
            year: document.year,
            venue: document.venue,
            authors: document.authors
          });
        }
      }

      // ---- order ---------------------------------------------------------
      const ordered = await writeReadingOrder(session.id, anchor, settings, controller.signal);

      setStatus(session.id, SESSION_STATUS.READY);
      setStage(session.id, 'ready', ordered
        ? `${ordered.papers.length} paper${ordered.papers.length === 1 ? '' : 's'} in ${ordered.stages.filter((stage) => stage.count).length} stages`
        : 'Collection ready');

      const counters = ingestStore.stats(session.id);
      sessions.patch(session.id, { counters });
      emit({ kind: 'ready', sessionId: session.id, counters });
      return { ok: true, sessionId: session.id, session: sessionView(session.id) };
    } catch (err) {
      const cancelled = err && (err.name === 'AbortError' || err.reason === 'cancelled');
      setStatus(session.id, cancelled ? SESSION_STATUS.CANCELLED : SESSION_STATUS.ERROR, {
        error: cancelled ? null : ((err && err.message) || 'The research pipeline failed.')
      });
      if (!cancelled) {
        sessions.patch(session.id, { errors: [(err && err.message) || 'The research pipeline failed.'] });
        emit({ kind: 'error', sessionId: session.id, error: (err && err.message) || 'The research pipeline failed.' });
      }
      return { ok: false, sessionId: session.id, error: (err && err.message) || 'The research pipeline failed.', cancelled };
    } finally {
      const run = runs.get(session.id);
      if (run) run.state = 'done';
      runs.delete(session.id);
    }
  }

  /**
   * Write the reading order and the queue.
   *
   * The order is computed from what is in the database, not from the request:
   * a document that was not imported is still ordered (the reader may come back
   * to it), but only a document with a readable file or a real record can enter
   * the queue.
   */
  async function writeReadingOrder(sessionId, anchor, settings, signal) {
    const documents = ingestStore.listDocuments(sessionId);
    const usable = documents.filter((document) => document.title);
    if (!usable.length) return null;

    setStatus(sessionId, SESSION_STATUS.ORDERING);
    setStage(sessionId, 'order', 'Writing the reading sequence');

    const ordering = require('./reading-order');
    const documentInputs = usable.map((document) => ({
      id: document.id,
      key: document.canonicalKey,
      title: document.title,
      year: document.year,
      abstract: document.abstract,
      authors: document.authors || [],
      venue: document.venue,
      citationCount: null,
      categories: document.categories || [],
      relations: relationsFor(document),
      acquisition: document.acquisition,
      verified: Boolean(document.verified),
      pageCount: document.pageCount,
      methods: keywords(`${document.title || ''} ${document.abstract || ''}`).slice(0, 8),
      datasets: []
    }));

    let refined = null;
    const orderingOptions = options.ordering && typeof options.ordering.refine === 'function' ? options.ordering : null;
    if (settings.autoReadingOrder && orderingOptions) {
      try {
        refined = await orderingOptions.refine({
          anchor: {
            title: anchor.title,
            year: anchor.year,
            abstract: anchor.abstract,
            keywords: anchor.keywords,
            methods: [],
            key: canonicalKeyFor(anchor) || null
          },
          documents: documentInputs
        });
      } catch (err) {
        log(`[ingest] reading-order refinement failed, using the deterministic order: ${err && err.message}`);
        refined = null;
      }
    }

    const ordered = await ordering.orderCollection({
      anchor: {
        title: anchor.title,
        year: anchor.year,
        abstract: anchor.abstract,
        keywords: anchor.keywords,
        key: canonicalKeyFor(anchor) || null
      },
      documents: documentInputs,
      settings,
      refine: refined ? async () => refined : null
    });

    if (signal && signal.aborted) throw abortError();

    for (const paper of ordered.papers) {
      ingestStore.updateDocument(paper.documentId, {
        stage: paper.stage,
        position: paper.position
      });
      const document = ingestStore.getDocument(paper.documentId);
      if (!document || !document.bookId) continue;
      const queueItem = ingestStore.addQueueItem({
        sessionId,
        documentId: paper.documentId,
        bookId: document.bookId,
        stage: paper.stage,
        position: paper.position,
        rationale: paper.rationale,
        pageCount: document.pageCount
      });
      if (queueItem) {
        ingestStore.updateQueueItem(queueItem.id, { rationale: paper.rationale });
      }
    }

    sessions.patch(sessionId, {
      order: {
        method: ordered.method,
        model: ordered.model,
        disclosure: ordered.disclosure,
        stages: ordered.stages.map((stage) => ({ id: stage.id, label: stage.label, count: stage.count })),
        generatedAt: new Date(now()).toISOString()
      }
    });

    emit({ kind: 'order', sessionId, method: ordered.method, stages: ordered.stages.length });
    return ordered;
  }

  /** Citation relations a document carries, from the discovery categories. */
  function relationsFor(document) {
    const categories = new Set(document.categories || []);
    const relations = [];
    if (categories.has('citing')) relations.push({ kind: 'cited-by', source: 'discovery' });
    if (categories.has('cited')) relations.push({ kind: 'cites', source: 'discovery' });
    if (categories.has('similar')) relations.push({ kind: 'similar', source: 'discovery' });
    return relations;
  }

  // ------------------------------------------------------------ lifecycle --

  function abortError() {
    const error = new Error('The research run was cancelled.');
    error.name = 'AbortError';
    return error;
  }

  function pause(sessionId) {
    const run = runs.get(sessionId);
    if (!run) return { ok: false, error: 'That run is not active.' };
    run.state = 'paused';
    manager.pause();
    setStatus(sessionId, SESSION_STATUS.PAUSED);
    return { ok: true };
  }

  function resume(sessionId) {
    const run = runs.get(sessionId);
    if (!run) {
      // Not in memory: a fresh worker resumes from the persisted plan.
      return start({ sessionId });
    }
    run.state = 'running';
    manager.resume();
    setStatus(sessionId, SESSION_STATUS.RETRIEVING);
    return { ok: true };
  }

  function cancel(sessionId) {
    const run = runs.get(sessionId);
    if (!run) return { ok: false, error: 'That run is not active.' };
    run.state = 'cancelled';
    manager.cancel();
    try { run.controller.abort(); } catch (_) { /* already aborted */ }
    setStatus(sessionId, SESSION_STATUS.CANCELLED);
    return { ok: true };
  }

  /** Retry the documents that failed in a finished session. */
  async function retry(sessionId, documentIds = null) {
    const session = sessions.get(sessionId);
    if (!session) return { ok: false, error: 'That research session is not saved on this machine.' };
    const wanted = Array.isArray(documentIds) && documentIds.length
      ? new Set(documentIds.map(String))
      : null;
    const documents = ingestStore.listDocuments(sessionId).filter((document) => (
      (wanted ? wanted.has(document.id) : true)
      && [DOC_STATUS.FAILED, DOC_STATUS.PENDING, DOC_STATUS.SKIPPED].includes(document.status)
      && !document.file_path
    ));
    if (!documents.length) return { ok: false, error: 'There is nothing to retry.', code: 'nothing-to-retry' };
    const plan = documents.map((document) => ({
      title: document.title,
      authors: document.authors || [],
      year: document.year,
      venue: document.venue,
      doi: document.doi,
      arxivId: document.arxivId,
      abstract: document.abstract,
      categories: document.categories || [],
      landingUrl: document.landingUrl,
      pdfUrl: document.pdfUrl
    }));
    ingestStore.listDocuments(sessionId).forEach((document, index) => {
      if (wanted ? wanted.has(document.id) : true) {
        ingestStore.updateDocument(document.id, { status: DOC_STATUS.PENDING, attempts: 0 });
      }
    });
    return start({ sessionId, bookId: session.bookId, papers: plan, approve: true });
  }

  // ---------------------------------------------------------------- views --

  function documentView(document) {
    const book = document.bookId ? store.getBook(Number(document.bookId)) : null;
    return {
      id: document.id,
      sessionId: document.sessionId,
      canonicalKey: document.canonicalKey,
      bookId: document.bookId,
      title: document.title,
      authors: document.authors || [],
      year: document.year,
      venue: document.venue,
      doi: document.doi,
      arxivId: document.arxivId,
      abstract: document.abstract,
      status: document.status,
      acquisition: document.acquisition,
      source: document.source,
      sourceLabel: document.sourceLabel,
      sourceUrl: document.sourceUrl,
      pdfUrl: document.pdfUrl,
      landingUrl: document.landingUrl,
      filePath: document.filePath,
      sha256: document.sha256,
      bytes: document.bytes,
      mime: document.mime,
      pageCount: document.pageCount,
      verification: document.verification,
      candidates: document.candidates || [],
      versions: document.versions || [],
      evidence: document.evidence || [],
      rejectReason: document.rejectReason,
      rejectText: document.rejectReason ? describeRejection(document.rejectReason) : null,
      rejectDetail: document.rejectDetail,
      attempts: document.attempts,
      stage: document.stage,
      position: document.position,
      rationale: document.rationale || null,
      verified: Boolean(document.verified),
      categories: document.categories || [],
      relevance: document.relevance,
      book: book ? { id: book.id, title: book.title, lastPage: book.last_page, pageCount: book.page_count } : null
    };
  }

  function queueView(sessionId) {
    const items = ingestStore.listQueue(sessionId).map((item) => {
      const document = ingestStore.getDocument(item.documentId);
      return {
        id: item.id,
        documentId: item.documentId,
        bookId: item.bookId,
        stage: item.stage,
        stageLabel: stageById(item.stage).label,
        position: item.position,
        status: item.status,
        lastPage: item.lastPage,
        pageCount: item.pageCount,
        note: item.note,
        rationale: item.rationale || null,
        title: document ? document.title : '',
        authors: document ? document.authors || [] : [],
        year: document ? document.year : null,
        doi: document ? document.doi : null,
        acquisition: document ? document.acquisition : null,
        pageCountOfDocument: document ? document.pageCount : null
      };
    });
    const current = items.find((item) => item.status === QUEUE_STATUS.READING)
      || items.find((item) => item.status === QUEUE_STATUS.UNREAD)
      || null;
    return {
      items,
      stages: READING_STAGES.map((stage) => {
        const stageItems = items.filter((item) => item.stage === stage.id);
        return { ...stage, count: stageItems.length, items: stageItems };
      }).filter((stage) => stage.count > 0),
      next: current,
      progress: {
        total: items.length,
        completed: items.filter((item) => item.status === QUEUE_STATUS.COMPLETED).length,
        reading: items.filter((item) => item.status === QUEUE_STATUS.READING).length,
        skipped: items.filter((item) => item.status === QUEUE_STATUS.SKIPPED).length,
        unread: items.filter((item) => item.status === QUEUE_STATUS.UNREAD).length
      }
    };
  }

  /** The payload the panel renders. Computed from stored state, never guessed. */
  function sessionView(sessionId) {
    const session = ingestStore.getSession(sessionId);
    if (!session) return null;
    const stored = sessions.get(sessionId) || {};
    const queueItems = ingestStore.listQueue(sessionId);
    const queueByDocument = new Map(queueItems.map((item) => [item.documentId, item]));
    const documents = ingestStore.listDocuments(sessionId).map((document) => {
      const view = documentView(document);
      const item = queueByDocument.get(document.id);
      // The stage and the rationale live on the queue row (the reader's order),
      // so the document view reads them from there rather than keeping a second
      // copy that could disagree with the queue.
      if (item) {
        view.stage = item.stage;
        view.position = item.position;
        view.rationale = item.rationale || null;
        view.queueStatus = item.status;
        view.eligible = Boolean(item.bookId);
      }
      return view;
    });
    const stats = ingestStore.stats(sessionId);
    const anchorBook = session.bookId ? store.getBook(Number(session.bookId)) : null;
    return {
      ok: true,
      id: session.id,
      bookId: session.bookId,
      anchor: anchorBook ? { id: anchorBook.id, title: anchorBook.title, lastPage: anchorBook.last_page, pageCount: anchorBook.page_count } : null,
      title: session.title,
      status: session.status,
      stage: session.stage ? { id: session.stage, label: stageLabel(session.stage) } : null,
      stageDetail: session.stageDetail || null,
      settings: session.settings || stored.settings || null,
      collection: stored.collection || null,
      order: stored.order || null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      completedAt: session.completedAt,
      counters: { ...stats, ...(stored.counters || {}) },
      documents,
      queue: queueView(sessionId),
      errors: stored.errors || [],
      intelligence: {
        questions: INTELLIGENCE_QUESTIONS,
        available: Boolean(options.intelligence)
      }
    };
  }

  function stageLabel(id) {
    const labels = {
      plan: 'Locating readable copies',
      review: 'Waiting for your approval',
      retrieve: 'Retrieving documents',
      import: 'Importing into the library',
      order: 'Writing the reading order',
      ready: 'Ready to read'
    };
    return labels[id] || id;
  }

  function listSessions() {
    return sessions.list().map((entry) => {
      const stats = ingestStore.stats(entry.id);
      return {
        id: entry.id,
        bookId: entry.bookId,
        title: entry.title,
        status: entry.status,
        stage: entry.stage,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        completedAt: entry.completedAt,
        collection: entry.collection,
        counters: stats
      };
    });
  }

  // ------------------------------------------------------------- queue ops --

  function queueUpdate(itemId, patch = {}) {
    const updated = ingestStore.updateQueueItem(itemId, patch);
    if (updated) emit({ kind: 'queue', sessionId: updated.sessionId, itemId, status: updated.status });
    return updated ? { ok: true, item: updated } : { ok: false, error: 'That queue item does not exist.' };
  }

  function queueReorder(sessionId, orderedIds) {
    const items = ingestStore.reorderQueue(sessionId, orderedIds);
    emit({ kind: 'queue', sessionId, reordered: items.length });
    return { ok: true, items };
  }

  function queueNote(itemId, note) {
    const text = String(note == null ? '' : note).slice(0, 8000);
    return queueUpdate(itemId, { note: text });
  }

  function queueSkip(itemId) {
    return queueUpdate(itemId, { status: QUEUE_STATUS.SKIPPED });
  }

  /** Where "Continue Reading" goes: the current item, else the next unread. */
  function queueContinue(sessionId) {
    const queue = queueView(sessionId);
    const item = queue.next;
    if (!item) return { ok: false, error: 'Every paper in this collection has been read or skipped.', code: 'queue-finished' };
    const book = item.bookId ? store.getBook(Number(item.bookId)) : null;
    return {
      ok: true,
      item,
      book: book || null,
      page: item.lastPage || (book && book.last_page) || 1,
      total: queue.progress
    };
  }

  // ------------------------------------------------------- intelligence -----

  async function ask(sessionId, question) {
    const view = sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.' };
    if (!options.intelligence) return { ok: false, error: 'Cross-paper analysis needs Flipbook AI to be configured.', code: 'no-intelligence' };
    const cached = ingestStore.getInsight(sessionId, 'answer', question);
    if (cached) return { ok: true, cached: true, ...cached.answer };
    const result = await options.intelligence.ask({ session: view, question });
    if (result && result.ok) {
      ingestStore.saveInsight({ sessionId, kind: 'answer', question, answer: result, model: result.model || null });
    }
    return result;
  }

  function compare(sessionId) {
    const view = sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.' };
    if (!options.intelligence) return { ok: false, error: 'Cross-paper comparison needs the analysis layer.', code: 'no-intelligence' };
    return options.intelligence.compare({ session: view });
  }

  function graph(sessionId) {
    const view = sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.' };
    if (!options.intelligence) return { ok: true, nodes: [], edges: [], disclosure: 'The analysis layer is unavailable.' };
    return options.intelligence.graph({ session: view });
  }

  // ------------------------------------------------------------ export ------

  function exportCollection(sessionId, format = 'manifest') {
    const view = sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.' };
    if (!EXPORT_FORMAT_IDS.includes(format)) return { ok: false, error: `Unknown export format “${format}”.`, code: 'unknown-format' };
    const payload = exporter.build(format, {
      session: view,
      generatedAt: new Date(now()).toISOString()
    });
    return payload;
  }

  function status() {
    const run = currentRun();
    return {
      ok: true,
      settings: settingsService.load(),
      running: run
        ? { sessionId: run.sessionId, state: run.state, startedAt: run.startedAt }
        : null,
      manager: manager.status(),
      sessions: listSessions().slice(0, 12),
      limits: resolveLimits(settingsService.load())
    };
  }

  /** Resume the newest unfinished session after a restart. */
  function recover() {
    const candidates = sessions.list().filter((entry) => (
      !['ready', 'cancelled', 'error'].includes(entry.status)
    ));
    return {
      resumable: candidates.map((entry) => ({
        id: entry.id,
        title: entry.title,
        status: entry.status,
        stage: entry.stage,
        updatedAt: entry.updatedAt,
        documents: ingestStore.stats(entry.id)
      }))
    };
  }

  return {
    // lifecycle
    start,
    pause,
    resume,
    cancel,
    retry,
    recover,
    // views
    status,
    sessionView,
    listSessions,
    documents: (sessionId) => ingestStore.listDocuments(sessionId).map(documentView),
    attempts: (documentId) => ingestStore.listAttempts(documentId),
    // queue
    queue: queueView,
    queueUpdate,
    queueReorder,
    queueNote,
    queueSkip,
    queueContinue,
    // settings
    settings: settingsService,
    // intelligence
    ask,
    compare,
    graph,
    // export
    exportCollection,
    // internals exposed for tests
    ingestStore,
    usedBytes,
    dispose() {
      for (const [, run] of runs) {
        try { run.controller.abort(); } catch (_) { /* already gone */ }
      }
      runs.clear();
    }
  };
}

module.exports = { createIngestService, NO_FILE_REASONS };
