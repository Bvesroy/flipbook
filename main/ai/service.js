/* ============================================================================
   Flipbook AI service: the one object main/ipc.js talks to.

   It owns no presentation and no policy of its own. Its job is to compose the
   parts and to hold the state that must survive a single IPC call:

     - the provider manager (adapters + Keychain),
     - the indexer (extraction, chunking, embedding, on-disk cache),
     - the conversation manager (retrieval, prompting, streaming, citations),
     - the set of indexes currently being built, so closing a book can cancel the
       work instead of letting it run to completion for nobody.

   Document identity: a book is addressed by its library id everywhere in the
   renderer, but an *index* is addressed by a fingerprint of the file's contents.
   `resolveDocument` is the single bridge between the two, and it is also where a
   cloud book with no local bytes is refused with an actionable message instead of
   a stack trace.
   ========================================================================== */

const path = require('node:path');

const { AI_ERROR, LIMITS } = require('./contracts');
const { loadSettings, saveSettings, embeddingProviderId } = require('./config');
const { createCredentialStore } = require('./credentials');
const { createProviderManager } = require('./providers');
const { createIndexer, fileFingerprint } = require('./indexer');
const { createConversationManager } = require('./conversation');
const { createMultiAssistant } = require('./multi');
const { createSearchEngine } = require('./search');
const { createOcr } = require('./ocr');
const { AIProviderError } = require('./providers/base');

function createAiService({
  userDataPath,
  store,
  broadcast = () => {},
  logger = () => {},
  fetchImpl = globalThis.fetch,
  resolveDocument,          // (bookId) => { filePath, title, pageCount, via }
  renderPageToPng = null,   // (pdfjsPage, scale) => Promise<Buffer>
  extract = undefined,
  platform = process.platform
} = {}) {
  if (!userDataPath) throw new Error('createAiService needs userDataPath');
  const cacheDir = path.join(userDataPath, 'ai-index');
  const settingsRef = { current: loadSettings(store) };

  const credentials = createCredentialStore({
    platform,
    log: (message) => logger(`ai credentials: ${message}`)
  });

  const providers = createProviderManager({
    getSettings: () => settingsRef.current,
    credentials,
    fetchImpl,
    logger
  });

  const ocr = createOcr({
    renderPage: renderPageToPng,
    tmpDir: path.join(userDataPath, 'ai-ocr'),
    languages: 'eng'
  });

  const search = createSearchEngine();

  const indexer = createIndexer({
    cacheDir,
    ocr,
    getEmbedder: () => providers.embedder(),
    logger,
    // The indexer's own `done` lacks the book id the renderer keys on, and the
    // build promise below emits the enriched one, so only mid-flight progress is
    // forwarded here to avoid two completions for one build.
    onProgress: (progress) => {
      if (progress && progress.phase === 'done') return;
      broadcast('ai:index', progress);
    }
  });

  const conversations = createConversationManager({
    providers,
    indexer,
    search,
    logger,
    getSettings: () => settingsRef.current,
    emit: (event) => broadcast('ai:stream', event)
  });

  // The multi-document assistant shares the provider manager, the indexer and
  // the retrieval engine with the single-document one, so a question across
  // documents uses the reader's existing model configuration and the indexes
  // that were already built.
  const multiConversations = createMultiAssistant({
    providers,
    indexer,
    search,
    logger,
    getSettings: () => settingsRef.current,
    emit: (event) => broadcast('ai:multi', event)
  });

  const building = new Map();     // bookId -> AbortController
  const docCache = new Map();     // bookId -> { docId, filePath, title, pageCount }

  // ---------------------------------------------------------------- settings --

  function getSettings() {
    settingsRef.current = loadSettings(store);
    return settingsRef.current;
  }

  function updateSettings(patch = {}) {
    settingsRef.current = saveSettings(store, patch);
    providers.clearCache();
    broadcast('ai:settings', publicSettings());
    return publicSettings();
  }

  /** The settings payload the renderer sees: every provider, no secrets, and
   *  the effective embedding decision spelled out. */
  function publicSettings() {
    const settings = settingsRef.current;
    const embedId = embeddingProviderId(settings);
    return {
      activeProviderId: settings.activeProviderId,
      embedProviderId: embedId,
      streaming: settings.streaming,
      topK: settings.topK,
      maxContextChars: settings.maxContextChars,
      allowExternalKnowledge: settings.allowExternalKnowledge,
      followSources: settings.followSources,
      shortcut: settings.shortcut,
      consent: settings.consent,
      providers: settings.providers
    };
  }

  // --------------------------------------------------------------- documents --

  function resolveDoc(bookId) {
    if (!resolveDocument) {
      throw new AIProviderError('This build has no document resolver configured.', { code: AI_ERROR.DOCUMENT_UNAVAILABLE });
    }
    const doc = resolveDocument(bookId);
    if (!doc || !doc.filePath) {
      throw new AIProviderError(
        'This book is streamed and has no local copy yet. Use “Make Available Offline” first, then ask about it.',
        { code: AI_ERROR.DOCUMENT_UNAVAILABLE }
      );
    }
    return doc;
  }

  async function descriptorFor(bookId) {
    const doc = resolveDoc(bookId);
    const fingerprint = await fileFingerprint(doc.filePath);
    const cached = docCache.get(bookId);
    if (!cached || cached.docId !== fingerprint.docId) {
      docCache.set(bookId, { ...doc, docId: fingerprint.docId });
    }
    const status = await indexer.status(fingerprint.docId);
    return {
      bookId,
      docId: fingerprint.docId,
      title: doc.title,
      pageCount: doc.pageCount,
      via: doc.via || 'local',
      ...status,
      building: building.has(bookId),
      ocrAvailable: !!((await ocr.probe()) || {}).available
    };
  }

  /** Index a book, reporting progress, cancellable by book id. */
  async function indexBook(bookId, { force = false } = {}) {
    const doc = resolveDoc(bookId);
    if (building.has(bookId)) return { started: false, reason: 'already-building' };
    const controller = new AbortController();
    building.set(bookId, controller);
    broadcast('ai:index', { bookId, phase: 'start', percent: 0 });
    indexer.build({ filePath: doc.filePath, title: doc.title, signal: controller.signal, force })
      .then((index) => {
        broadcast('ai:index', {
          bookId,
          docId: index.docId,
          phase: 'done',
          percent: 1,
          pages: index.pageCount,
          chunks: index.chunks.length,
          embedding: index.embedding,
          embeddingError: index.embeddingError,
          ocrPages: index.ocrPages
        });
      })
      .catch((err) => {
        broadcast('ai:index', {
          bookId,
          phase: err && err.code === 'aborted' ? 'cancelled' : 'failed',
          message: err && err.message ? err.message : String(err)
        });
      })
      .finally(() => {
        building.delete(bookId);
      });
    return { started: true };
  }

  async function indexStatus(bookId) {
    return descriptorFor(bookId);
  }

  function cancelIndex(bookId) {
    const controller = building.get(bookId);
    if (!controller) return { cancelled: false };
    controller.abort(new Error('cancelled'));
    building.delete(bookId);
    return { cancelled: true };
  }

  async function clearIndex(bookId) {
    const doc = resolveDoc(bookId);
    const fingerprint = await fileFingerprint(doc.filePath);
    await indexer.clear(fingerprint.docId);
    return { cleared: true, docId: fingerprint.docId };
  }

  async function ensureIndex(bookId, { forQuery = false } = {}) {
    const doc = resolveDoc(bookId);
    const controller = forQuery ? new AbortController() : null;
    if (forQuery && building.has(bookId)) {
      // A blocked first question is a worse experience than waiting for the same
      // build to finish: join the in-flight one instead of starting a second.
      const fingerprint = await fileFingerprint(doc.filePath);
      for (let i = 0; i < 600; i++) {
        const cached = await indexer.readIndex(fingerprint.docId);
        if (cached) return cached;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    return indexer.ensure({ filePath: doc.filePath, title: doc.title, signal: controller ? controller.signal : null });
  }

  // -------------------------------------------------------------------- chat --

  async function newConversation(bookId) {
    const doc = resolveDoc(bookId);
    const fingerprint = await fileFingerprint(doc.filePath);
    const created = conversations.create(fingerprint.docId, doc.title);
    const index = await indexer.readIndex(fingerprint.docId);
    return {
      ...created,
      bookId,
      section: index ? index.sections.slice(0, 8) : [],
      suggestions: conversations.suggestQuestions(index ? index.sections : [])
    };
  }

  async function ask({ bookId, conversationId, question, context = {}, mode = 'document', allowIndexing = true } = {}) {
    const doc = resolveDoc(bookId);
    const fingerprint = await fileFingerprint(doc.filePath);
    let index = await indexer.readIndex(fingerprint.docId);
    if (!index) {
      if (!allowIndexing) {
        throw new AIProviderError(
          'This document is still being indexed. The assistant will be ready in a moment.',
          { code: AI_ERROR.NOT_INDEXED }
        );
      }
      if (!building.has(bookId)) void indexBook(bookId);
      // A question asked during the first index waits for it rather than failing:
      // the reader asked about the book they just opened, which is the normal case.
      for (let i = 0; i < 2400; i++) {
        index = await indexer.readIndex(fingerprint.docId);
        if (index) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      if (!index) throw new AIProviderError('This document could not be indexed in time.', { code: AI_ERROR.INDEX_FAILED });
    }

    const result = await conversations.ask({
      conversationId,
      docId: fingerprint.docId,
      index,
      question,
      context,
      mode
    });
    return { ...result, docId: fingerprint.docId, bookId };
  }

  function cancelAsk(conversationId) {
    return conversations.cancel(conversationId);
  }

  function conversationHistory(conversationId) {
    return conversations.history(conversationId);
  }

  function clearConversation(conversationId) {
    return conversations.clear(conversationId);
  }

  function clearAllConversations() {
    const res = conversations.clearAll();
    broadcast('ai:cleared');
    return res;
  }

  // ------------------------------------------------------- multi-document chat --

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Resolve a set of book ids to their indexes, starting any missing builds and
   * waiting for them together rather than one after another.
   *
   * A document that cannot be indexed (streamed with no local copy, password
   * protected, scanned without OCR) is returned as unavailable with the reason;
   * it is never silently dropped from the answer set.
   */
  async function prepareMulti(bookIds = [], { waitMs = 20000 } = {}) {
    const ids = [...new Set((Array.isArray(bookIds) ? bookIds : []).map(Number).filter((n) => Number.isFinite(n)))];
    const entries = [];
    const unavailable = [];

    for (const bookId of ids) {
      try {
        const doc = resolveDoc(bookId);
        const fingerprint = await fileFingerprint(doc.filePath);
        const index = await indexer.readIndex(fingerprint.docId);
        entries.push({ bookId, docId: fingerprint.docId, title: doc.title, filePath: doc.filePath, index });
        if (!index && !building.has(bookId)) void indexBook(bookId);
      } catch (err) {
        unavailable.push({
          bookId,
          title: null,
          reason: err && err.code === AI_ERROR.DOCUMENT_UNAVAILABLE ? 'no-local-copy' : 'unresolvable',
          message: err && err.message ? err.message : String(err)
        });
      }
    }

    const deadline = Date.now() + Math.max(0, waitMs);
    while (entries.some((e) => !e.index) && Date.now() < deadline) {
      await sleep(250);
      for (const entry of entries) {
        if (entry.index) continue;
        entry.index = await indexer.readIndex(entry.docId);
      }
    }

    const docs = [];
    for (const entry of entries) {
      if (entry.index) docs.push(entry);
      else unavailable.push({ bookId: entry.bookId, title: entry.title, reason: 'indexing', message: 'Still being indexed' });
    }
    return { docs, unavailable };
  }

  async function multiStatus(bookIds = []) {
    const ids = (Array.isArray(bookIds) ? bookIds : []).map(Number).filter((n) => Number.isFinite(n));
    const documents = [];
    for (const bookId of ids) {
      try {
        const doc = resolveDoc(bookId);
        const fingerprint = await fileFingerprint(doc.filePath);
        const index = await indexer.readIndex(fingerprint.docId);
        documents.push({
          bookId,
          docId: fingerprint.docId,
          title: doc.title,
          pageCount: doc.pageCount,
          indexed: !!index,
          chunks: index ? index.chunks.length : 0,
          embedding: index ? index.embedding : null,
          building: building.has(bookId)
        });
      } catch (err) {
        documents.push({
          bookId,
          docId: null,
          title: null,
          indexed: false,
          available: false,
          message: err && err.message ? err.message : String(err)
        });
      }
    }
    return { documents, ready: documents.filter((d) => d.indexed).length };
  }

  async function newMultiConversation({ bookIds = [], workspaceId = null } = {}) {
    const { docs, unavailable } = await prepareMulti(bookIds, { waitMs: 1200 });
    const created = multiConversations.create({
      documents: docs.map((d) => ({ bookId: d.bookId, docId: d.docId, title: d.title })),
      workspaceId
    });
    return { ...created, unavailable };
  }

  async function askMulti({ conversationId = null, bookIds = [], question, waitMs = 20000 } = {}) {
    const { docs, unavailable } = await prepareMulti(bookIds, { waitMs });
    if (!docs.length) {
      throw new AIProviderError(
        unavailable.length
          ? `None of the selected documents could be indexed. ${unavailable[0].message || unavailable[0].reason}`
          : 'Select at least one document to ask about.',
        { code: AI_ERROR.NOT_INDEXED }
      );
    }
    const result = await multiConversations.ask({ conversationId, docs, question });
    return { ...result, unavailable };
  }

  // --------------------------------------------------------------- providers --

  async function setKey(providerId, value) {
    const settings = getSettings();
    if (!settings.providers[providerId]) {
      throw new AIProviderError(`Unknown provider “${providerId}”.`, { code: AI_ERROR.NOT_CONFIGURED });
    }
    const res = await credentials.set(providerId, value);
    providers.clearCache();
    return { ...res, providerId };
  }

  async function clearKey(providerId) {
    const res = await credentials.remove(providerId);
    providers.clearCache();
    return { ...res, providerId };
  }

  async function providerList() {
    const settings = getSettings();
    const list = await providers.list();
    const embedId = embeddingProviderId(settings);
    return list.map((p) => ({
      ...p,
      active: p.id === settings.activeProviderId,
      embeddingSource: p.id === embedId
    }));
  }

  /** Explicit consent before excerpts leave this machine. Stored per provider so
   *  the reader is asked once per endpoint, not once per conversation. */
  function approveProvider(providerId) {
    const settings = getSettings();
    const consent = { ...settings.consent, [providerId]: { approved: true, approvedAt: new Date().toISOString() } };
    return updateSettings({ consent });
  }

  function revokeConsent(providerId) {
    const settings = getSettings();
    const consent = { ...settings.consent, [providerId]: { approved: false, approvedAt: null } };
    return updateSettings({ consent });
  }

  async function needsConsent(providerId = null) {
    const settings = getSettings();
    const id = providerId || settings.activeProviderId;
    const p = settings.providers[id];
    if (!p) return false;
    const descriptor = await providers.describe(id);
    if (!descriptor || descriptor.local) return false;
    const consent = settings.consent[id];
    return !(consent && consent.approved);
  }

  // -------------------------------------------------------------------- misc --

  async function suggestions(bookId) {
    try {
      const doc = resolveDoc(bookId);
      const fingerprint = await fileFingerprint(doc.filePath);
      const index = await indexer.readIndex(fingerprint.docId);
      return conversations.suggestQuestions(index ? index.sections : []);
    } catch (err) {
      return conversations.suggestQuestions([]);
    }
  }

  async function ocrStatus() {
    const probe = await ocr.probe();
    return {
      available: !!probe.available,
      engine: probe.available ? 'tesseract' : null,
      version: probe.version || null,
      message: probe.available
        ? 'Scanned pages are read with OCR, so their text can be highlighted too.'
        : 'No OCR engine was found. Scanned pages cannot be searched or highlighted; install tesseract to enable it.'
    };
  }

  return {
    getSettings,
    updateSettings,
    publicSettings,
    providers: {
      list: providerList,
      test: (id) => providers.test(id),
      models: (id) => providers.models(id),
      setKey,
      clearKey,
      approve: approveProvider,
      revoke: revokeConsent,
      needsConsent
    },
    index: {
      status: indexStatus,
      build: indexBook,
      cancel: cancelIndex,
      clear: clearIndex,
      clearAll: () => indexer.clearAll(),
      descriptor: descriptorFor,
      ensure: ensureIndex,
      isBuilding: (bookId) => building.has(bookId)
    },
    chat: {
      newConversation,
      ask,
      cancel: cancelAsk,
      history: conversationHistory,
      clear: clearConversation,
      clearAll: clearAllConversations,
      list: () => conversations.list(),
      suggest: suggestions
    },
    multi: {
      status: multiStatus,
      prepare: (bookIds, opts) => prepareMulti(bookIds, opts || {}),
      newConversation: newMultiConversation,
      ask: askMulti,
      cancel: (conversationId) => multiConversations.cancel(conversationId),
      history: (conversationId) => multiConversations.history(conversationId),
      clear: (conversationId) => multiConversations.clear(conversationId),
      remove: (conversationId) => multiConversations.remove(conversationId),
      list: () => multiConversations.list()
    },
    ocr: { status: ocrStatus },
    limits: LIMITS,
    cacheDir
  };
}

module.exports = { createAiService };
