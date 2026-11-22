/* ============================================================================
   Research Librarian: the IPC surface.

   Channels are `librarian:*`. Every handler is a thin adapter over the service
   and answers with an envelope — `{ ok: true, data }` or `{ ok: false, code,
   message }` — so a rejected promise never loses the error code on the way to
   the renderer. The interface has to tell "no provider configured" apart from
   "this book has no local copy" to say anything useful, and a raw rejection does
   not carry that distinction across Electron's bridge.

   The renderer cannot hand back a classification and have it stored. It passes
   an id, an action, and at most a text correction; the service re-reads the
   proposal, applies the action against its own row, and records who decided.
   Nothing here accepts a file path, a URL to fetch, or a provider credential.
   ========================================================================== */

const CHANNELS = {
  status: 'librarian:status',
  overview: 'librarian:overview',
  settingsGet: 'librarian:settings:get',
  settingsUpdate: 'librarian:settings:update',
  providers: 'librarian:providers',
  booksList: 'librarian:books:list',
  bookGet: 'librarian:books:get',
  bookAnalyze: 'librarian:books:analyze',
  bookAnalyzeAll: 'librarian:books:analyze-all',
  bookCancel: 'librarian:books:cancel',
  bookCancelAll: 'librarian:books:cancel-all',
  decisionsList: 'librarian:decisions:list',
  decisionDecide: 'librarian:decisions:decide',
  bookReclassify: 'librarian:books:reclassify',
  categoriesMerge: 'librarian:categories:merge',
  edgesList: 'librarian:edges:list',
  edgeDecide: 'librarian:edges:decide',
  edgeCreate: 'librarian:edges:create',
  graphAround: 'librarian:graph:around',
  graphPending: 'librarian:graph:pending',
  graphProject: 'librarian:graph:project',
  recommendationsList: 'librarian:recommendations:list',
  recommendationStatus: 'librarian:recommendations:status',
  interestsList: 'librarian:interests:list',
  interestsRecompute: 'librarian:interests:recompute',
  usage: 'librarian:usage',
  events: 'librarian:events',
  disclosure: 'librarian:disclosure'
};

function guard(fn) {
  return async (_event, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'librarian_error',
        message: (err && err.message) || 'The librarian could not complete that.',
        detail: err && err.detail ? err.detail : null
      };
    }
  };
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service createLibrarianService()
 */
function registerLibrarianIpc({ ipcMain, service } = {}) {
  if (!ipcMain) throw new Error('registerLibrarianIpc requires ipcMain');
  if (!service) throw new Error('registerLibrarianIpc requires a service');

  ipcMain.handle(CHANNELS.status, guard(() => service.status()));
  ipcMain.handle(CHANNELS.overview, guard(() => service.overview()));
  ipcMain.handle(CHANNELS.settingsGet, guard(() => service.settingsWithProviders()));
  ipcMain.handle(CHANNELS.settingsUpdate, guard((patch) => service.updateSettings(patch || {})));
  ipcMain.handle(CHANNELS.providers, guard(() => service.settingsWithProviders()));

  ipcMain.handle(CHANNELS.booksList, guard((options) => service.listBooks(options || {})));
  ipcMain.handle(CHANNELS.bookGet, guard((bookId) => service.getBook(bookId)));
  ipcMain.handle(CHANNELS.bookAnalyze, guard((bookId, options) => service.analyze(bookId, options || {})));
  ipcMain.handle(CHANNELS.bookAnalyzeAll, guard((options) => service.analyzeAll(options || {})));
  ipcMain.handle(CHANNELS.bookCancel, guard((bookId) => service.cancel(bookId)));
  ipcMain.handle(CHANNELS.bookCancelAll, guard(() => service.cancelAll()));

  ipcMain.handle(CHANNELS.decisionsList, guard((options) => service.listDecisions(options || {})));
  ipcMain.handle(CHANNELS.decisionDecide, guard((payload) => service.resolveDecision(payload || {})));
  ipcMain.handle(CHANNELS.bookReclassify, guard((bookId, patch) => service.reclassify(bookId, patch || {})));
  ipcMain.handle(CHANNELS.categoriesMerge, guard((payload) => service.mergeCategories(payload || {})));

  ipcMain.handle(CHANNELS.edgesList, guard((options) => service.listEdges(options || {})));
  ipcMain.handle(CHANNELS.edgeDecide, guard((payload) => service.decideEdge(payload || {})));
  ipcMain.handle(CHANNELS.edgeCreate, guard((payload) => service.createEdge(payload || {})));
  ipcMain.handle(CHANNELS.graphAround, guard((options) => service.graphAround(options || {})));
  ipcMain.handle(CHANNELS.graphPending, guard((options) => service.graphPending(options || {})));
  ipcMain.handle(CHANNELS.graphProject, guard((options) => service.projectToGraph(options || {})));

  ipcMain.handle(CHANNELS.recommendationsList, guard((options) => service.listRecommendations(options || {})));
  ipcMain.handle(CHANNELS.recommendationStatus, guard((payload) => service.setRecommendationStatus(payload || {})));
  ipcMain.handle(CHANNELS.interestsList, guard(() => service.listInterests()));
  ipcMain.handle(CHANNELS.interestsRecompute, guard((options) => service.recomputeInterests(options || {})));
  ipcMain.handle(CHANNELS.usage, guard((options) => service.usage(options || {})));
  ipcMain.handle(CHANNELS.events, guard((options) => service.events(options || {})));
  ipcMain.handle(CHANNELS.disclosure, guard(() => ({
    disclosure: require('./contracts').DISCLOSURE,
    promptVersion: require('./contracts').PROMPT_VERSION
  })));

  return { channels: CHANNELS };
}

module.exports = { registerLibrarianIpc, CHANNELS };
