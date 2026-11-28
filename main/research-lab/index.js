/* ============================================================================
   Research Lab: assembly.

   One factory wires the additive Batch 2 feature modules onto the services
   Flipbook already owns. Everything is injected; nothing here opens a socket,
   reads a credential or creates a second database.

   Construction is deliberately defensive. Each feature module is optional: a
   module that fails to load is recorded in `status().unavailable` and its IPC
   methods return an honest error instead of taking the whole window down. This
   is the same additive-degradation rule main/ipc.js applies to Graph, LDR and
   Knowledge Evolution.
   ========================================================================== */

const path = require('node:path');
const { createLabStore } = require('./store');
const { createLabModel } = require('./llm');
const { createLabRetrieval } = require('./retrieval');
const { createEvidenceBuilder } = require('./evidence');
const { createLabOrchestrator } = require('./orchestrator');
const { createLiteratureReview } = require('./literature-review');
const { createGapDiscovery } = require('./gaps');
const { createPaperComparison } = require('./comparison');
const { createClaimVerification } = require('./claim-verification');
const { createCitationNetwork } = require('./citation-network');
const { createQuestionGenerator } = require('./questions');
const { createResearchChat } = require('./chat');
const { createNotebook } = require('./notebook');
const { registerLabIpc } = require('./ipc');

function createResearchLab(options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {};
  const unavailable = [];
  const db = options.db || (options.store && options.store.getDb && options.store.getDb());
  if (!db) throw new TypeError('Research Lab needs the library database handle');

  const store = options.labStore || createLabStore({ db, log });

  /** Load a feature factory without letting one broken module stop the app. */
  function safe(name, factory, extra = {}) {
    try {
      const created = factory({ ...deps, ...extra });
      if (!created) throw new Error('factory returned nothing');
      return created;
    } catch (err) {
      unavailable.push({ feature: name, message: (err && err.message) || String(err) });
      log(`[research-lab] ${name} unavailable: ${err && err.message}`);
      return null;
    }
  }

  const deps = {
    store,
    db,
    userData: options.userData,
    search: options.search || null,
    research: options.research || null,
    knowledge: options.knowledge || null,
    graph: options.graph || null,
    ai: options.ai || null,
    broadcast: options.broadcast || (() => {}),
    openDocument: options.openDocument || (() => ({ ok: false, message: 'No document opener is available.' })),
    log
  };

  const model = safe('model', () => createLabModel({ providers: deps.ai && deps.ai.providers, log }));
  deps.model = model;

  const retrieval = safe('retrieval', () => createLabRetrieval({
    search: deps.search, research: deps.research, knowledge: deps.knowledge,
    graph: deps.graph, store, log
  }));
  deps.retrieval = retrieval;

  const evidence = safe('evidence', () => createEvidenceBuilder({ retrieval, store, log }));
  deps.evidence = evidence;

  // The orchestrator can still run with the deterministic fallbacks of a
  // missing model/retrieval module; its own guards report the deficiency.
  const orchestrator = safe('orchestrator', () => createLabOrchestrator({
    store, retrieval, evidence, model, broadcast: deps.broadcast, log, now: options.now
  }));
  deps.orchestrator = orchestrator;

  const review = safe('literature-review', () => createLiteratureReview(deps));
  const gaps = safe('gaps', () => createGapDiscovery({ ...deps, knowledge: deps.knowledge }));
  const comparison = safe('comparison', () => createPaperComparison(deps));
  const verification = safe('claim-verification', () => createClaimVerification(deps));
  const citations = safe('citation-network', () => createCitationNetwork(deps));
  const questions = safe('questions', () => createQuestionGenerator(deps));
  const chat = safe('chat', () => createResearchChat(deps));
  const notebook = safe('notebook', () => createNotebook(deps));

  /** Uniform "not available" answer for a feature that could not be built. */
  function missing(featureName) {
    return Promise.resolve({
      ok: false,
      code: 'unavailable',
      message: `${featureName} is unavailable in this session.`
    });
  }

  const call = (module, featureName, method, ...args) => {
    if (!module || typeof module[method] !== 'function') return missing(featureName);
    return Promise.resolve()
      .then(() => module[method](...args))
      .then((data) => ({ ok: true, data }))
      .catch((err) => ({
        ok: false,
        code: (err && err.code) || 'feature_error',
        message: (err && err.message) || `${featureName} could not complete that.`
      }));
  };

  const service = {
    store,
    orchestrator,
    modules: { model, retrieval, evidence, review, gaps, comparison, verification, citations, questions, chat, notebook },

    async status() {
      // Every field must be plain cloneable data: a nested Promise here makes
      // Electron's ipcRenderer.invoke reject with "object could not be cloned".
      let sources = [];
      if (retrieval && typeof retrieval.sourceStatus === 'function') {
        try { sources = (await retrieval.sourceStatus()) || []; }
        catch (_) { sources = []; }
      }
      let providers = { configured: false };
      if (model && typeof model.status === 'function') {
        try { providers = model.status() || providers; } catch (_) { /* keep default */ }
      }
      return {
        available: Boolean(orchestrator),
        version: 1,
        features: {
          agent: Boolean(orchestrator), swarm: Boolean(orchestrator),
          review: Boolean(review), gaps: Boolean(gaps), compare: Boolean(comparison),
          verify: Boolean(verification), citations: Boolean(citations),
          questions: Boolean(questions), chat: Boolean(chat), notebook: Boolean(notebook)
        },
        providers,
        sources,
        stats: store.stats(),
        unavailable
      };
    },

    // Feature 11/12 — autonomous agent and swarm
    start: (params) => call(orchestrator, 'Research agent', 'start', params),
    get: (sessionId) => call(orchestrator, 'Research agent', 'get', sessionId),
    list: (params) => call(orchestrator, 'Research agent', 'list', params),
    pause: (sessionId) => call(orchestrator, 'Research agent', 'pause', sessionId),
    resume: (sessionId) => call(orchestrator, 'Research agent', 'resume', sessionId),
    cancel: (sessionId) => call(orchestrator, 'Research agent', 'cancel', sessionId),
    retryAgent: (sessionId, agentId) => call(orchestrator, 'Research agent', 'retryAgent', sessionId, agentId),
    remove: (sessionId) => call(orchestrator, 'Research agent', 'remove', sessionId),

    // Feature 13 — literature review
    reviewGenerate: (params) => call(review, 'Literature review', 'generate', params),
    reviewList: (params) => call(review, 'Literature review', 'list', params || {}),
    reviewGet: (id) => call(review, 'Literature review', 'get', id),
    reviewExport: (id, format) => call(review, 'Literature review', 'export', id, format),

    // Feature 14 — gap discovery
    gapsAnalyze: (params) => call(gaps, 'Research gap discovery', 'analyze', params),
    gapsList: (params) => call(gaps, 'Research gap discovery', 'list', params || {}),
    gapsGet: (id) => call(gaps, 'Research gap discovery', 'get', id),

    // Feature 15 — paper comparison
    compare: (params) => call(comparison, 'Paper comparison', 'compare', params),
    compareGet: (id) => call(comparison, 'Paper comparison', 'get', id),
    compareList: (params) => call(comparison, 'Paper comparison', 'list', params || {}),

    // Feature 16 — claim verification
    verify: (params) => call(verification, 'Claim verification', 'verify', params),
    verifyGet: (id) => call(verification, 'Claim verification', 'get', id),
    verifyList: (params) => call(verification, 'Claim verification', 'list', params || {}),

    // Feature 17 — citation network
    citationsBuild: (params) => call(citations, 'Citation network', 'build', params),
    citationsNeighborhood: (params) => call(citations, 'Citation network', 'neighborhood', params),
    citationsTimeline: (params) => call(citations, 'Citation network', 'timeline', params),
    citationsGet: (id) => call(citations, 'Citation network', 'get', id),

    // Feature 18 — question generator
    questionsGenerate: (params) => call(questions, 'Question generator', 'generate', params),
    questionsSave: (params) => call(questions, 'Question generator', 'save', params),
    questionsList: (params) => call(questions, 'Question generator', 'list', params || {}),
    questionsGet: (id) => call(questions, 'Question generator', 'get', id),

    // Feature 19 — multi-document chat
    chatNew: (params) => call(chat, 'Research chat', 'newConversation', params),
    chatAsk: (params) => call(chat, 'Research chat', 'ask', params),
    chatHistory: (id) => call(chat, 'Research chat', 'history', id),
    chatCancel: (id) => call(chat, 'Research chat', 'cancel', id),
    chatList: () => call(chat, 'Research chat', 'list'),

    // Feature 20 — notebook and reports
    noteCreate: (params) => call(notebook, 'Notebook', 'createNote', params),
    noteUpdate: (id, patch) => call(notebook, 'Notebook', 'updateNote', id, patch),
    noteList: (params) => call(notebook, 'Notebook', 'listNotes', params || {}),
    projectCreate: (params) => call(notebook, 'Notebook', 'createProject', params),
    projectList: () => call(notebook, 'Notebook', 'listProjects'),
    reportCreate: (params) => call(notebook, 'Notebook', 'createReport', params),
    reportUpdate: (id, patch) => call(notebook, 'Notebook', 'updateReport', id, patch),
    reportList: (params) => call(notebook, 'Notebook', 'listReports', params || {}),
    reportExport: (id, format) => call(notebook, 'Notebook', 'exportReport', id, format),

    openDocument(documentId, location = {}) {
      return Promise.resolve()
        .then(() => deps.openDocument(documentId, location))
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, code: (err && err.code) || 'open_failed', message: (err && err.message) || 'Could not open that document.' }));
    },

    registerIpc({ ipcMain }) {
      return registerLabIpc({ ipcMain, service });
    },

    dispose() {
      if (orchestrator && typeof orchestrator.dispose === 'function') orchestrator.dispose();
      if (chat && typeof chat.dispose === 'function') chat.dispose();
    }
  };

  return service;
}

module.exports = { createResearchLab };
