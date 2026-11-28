/* ============================================================================
   Research Lab: IPC bridge.

   One literal handler per channel so the repository's integration-seam audit
   can resolve the surface statically. Every handler returns the same envelope
   the rest of Flipbook uses: { ok: true, data } or
   { ok: false, code, message }. The renderer never receives a store, a model,
   a provider, a key or a source client.
   ========================================================================== */

const CHANNELS = Object.freeze({
  STATUS: 'lab:status',
  START: 'lab:start',
  GET: 'lab:get',
  LIST: 'lab:list',
  PAUSE: 'lab:pause',
  RESUME: 'lab:resume',
  CANCEL: 'lab:cancel',
  RETRY_AGENT: 'lab:retry-agent',
  REMOVE: 'lab:remove',

  REVIEW_GENERATE: 'lab:review:generate',
  REVIEW_LIST: 'lab:review:list',
  REVIEW_GET: 'lab:review:get',
  REVIEW_EXPORT: 'lab:review:export',

  GAPS_ANALYZE: 'lab:gaps:analyze',
  GAPS_LIST: 'lab:gaps:list',
  GAPS_GET: 'lab:gaps:get',

  COMPARE: 'lab:compare',
  COMPARE_GET: 'lab:compare:get',
  COMPARE_LIST: 'lab:compare:list',

  VERIFY: 'lab:verify',
  VERIFY_GET: 'lab:verify:get',
  VERIFY_LIST: 'lab:verify:list',

  CITATIONS_BUILD: 'lab:citations:build',
  CITATIONS_NEIGHBORHOOD: 'lab:citations:neighborhood',
  CITATIONS_TIMELINE: 'lab:citations:timeline',
  CITATIONS_GET: 'lab:citations:get',

  QUESTIONS_GENERATE: 'lab:questions:generate',
  QUESTIONS_SAVE: 'lab:questions:save',
  QUESTIONS_LIST: 'lab:questions:list',
  QUESTIONS_GET: 'lab:questions:get',

  CHAT_NEW: 'lab:chat:new',
  CHAT_ASK: 'lab:chat:ask',
  CHAT_HISTORY: 'lab:chat:history',
  CHAT_CANCEL: 'lab:chat:cancel',
  CHAT_LIST: 'lab:chat:list',

  NOTE_CREATE: 'lab:note:create',
  NOTE_UPDATE: 'lab:note:update',
  NOTE_LIST: 'lab:note:list',
  PROJECT_CREATE: 'lab:project:create',
  PROJECT_LIST: 'lab:project:list',
  REPORT_CREATE: 'lab:report:create',
  REPORT_UPDATE: 'lab:report:update',
  REPORT_LIST: 'lab:report:list',
  REPORT_EXPORT: 'lab:report:export',

  OPEN_DOCUMENT: 'lab:openDocument'
});

const EVENT_CHANNEL = 'lab:event';

function registerLabIpc({ ipcMain, service } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw new TypeError('Research Lab IPC needs ipcMain');
  }
  if (!service) throw new TypeError('Research Lab IPC needs its service');

  const handle = (channel, fn) => ipcMain.handle(channel, async (_event, ...args) => {
    try {
      const result = await fn(...args);
      if (result && typeof result === 'object' && 'ok' in result) return result;
      return { ok: true, data: result === undefined ? null : result };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'lab_error',
        message: (err && err.message) || 'The Research Lab could not complete that.'
      };
    }
  });

  handle(CHANNELS.STATUS, () => service.status());

  // Feature 11/12 — autonomous agent and swarm
  handle(CHANNELS.START, (params) => service.start(params || {}));
  handle(CHANNELS.GET, (sessionId) => service.get(sessionId));
  handle(CHANNELS.LIST, (params) => service.list(params || {}));
  handle(CHANNELS.PAUSE, (sessionId) => service.pause(sessionId));
  handle(CHANNELS.RESUME, (sessionId) => service.resume(sessionId));
  handle(CHANNELS.CANCEL, (sessionId) => service.cancel(sessionId));
  handle(CHANNELS.RETRY_AGENT, (sessionId, agentId) => service.retryAgent(sessionId, agentId));
  handle(CHANNELS.REMOVE, (sessionId) => service.remove(sessionId));

  // Feature 13
  handle(CHANNELS.REVIEW_GENERATE, (params) => service.reviewGenerate(params || {}));
  handle(CHANNELS.REVIEW_LIST, (params) => service.reviewList(params || {}));
  handle(CHANNELS.REVIEW_GET, (id) => service.reviewGet(id));
  handle(CHANNELS.REVIEW_EXPORT, (id, format) => service.reviewExport(id, format || 'markdown'));

  // Feature 14
  handle(CHANNELS.GAPS_ANALYZE, (params) => service.gapsAnalyze(params || {}));
  handle(CHANNELS.GAPS_LIST, (params) => service.gapsList(params || {}));
  handle(CHANNELS.GAPS_GET, (id) => service.gapsGet(id));

  // Feature 15
  handle(CHANNELS.COMPARE, (params) => service.compare(params || {}));
  handle(CHANNELS.COMPARE_GET, (id) => service.compareGet(id));
  handle(CHANNELS.COMPARE_LIST, (params) => service.compareList(params || {}));

  // Feature 16
  handle(CHANNELS.VERIFY, (params) => service.verify(params || {}));
  handle(CHANNELS.VERIFY_GET, (id) => service.verifyGet(id));
  handle(CHANNELS.VERIFY_LIST, (params) => service.verifyList(params || {}));

  // Feature 17
  handle(CHANNELS.CITATIONS_BUILD, (params) => service.citationsBuild(params || {}));
  handle(CHANNELS.CITATIONS_NEIGHBORHOOD, (params) => service.citationsNeighborhood(params || {}));
  handle(CHANNELS.CITATIONS_TIMELINE, (params) => service.citationsTimeline(params || {}));
  handle(CHANNELS.CITATIONS_GET, (id) => service.citationsGet(id));

  // Feature 18
  handle(CHANNELS.QUESTIONS_GENERATE, (params) => service.questionsGenerate(params || {}));
  handle(CHANNELS.QUESTIONS_SAVE, (params) => service.questionsSave(params || {}));
  handle(CHANNELS.QUESTIONS_LIST, (params) => service.questionsList(params || {}));
  handle(CHANNELS.QUESTIONS_GET, (id) => service.questionsGet(id));

  // Feature 19
  handle(CHANNELS.CHAT_NEW, (params) => service.chatNew(params || {}));
  handle(CHANNELS.CHAT_ASK, (params) => service.chatAsk(params || {}));
  handle(CHANNELS.CHAT_HISTORY, (id) => service.chatHistory(id));
  handle(CHANNELS.CHAT_CANCEL, (id) => service.chatCancel(id));
  handle(CHANNELS.CHAT_LIST, () => service.chatList());

  // Feature 20
  handle(CHANNELS.NOTE_CREATE, (params) => service.noteCreate(params || {}));
  handle(CHANNELS.NOTE_UPDATE, (id, patch) => service.noteUpdate(id, patch || {}));
  handle(CHANNELS.NOTE_LIST, (params) => service.noteList(params || {}));
  handle(CHANNELS.PROJECT_CREATE, (params) => service.projectCreate(params || {}));
  handle(CHANNELS.PROJECT_LIST, () => service.projectList());
  handle(CHANNELS.REPORT_CREATE, (params) => service.reportCreate(params || {}));
  handle(CHANNELS.REPORT_UPDATE, (id, patch) => service.reportUpdate(id, patch || {}));
  handle(CHANNELS.REPORT_LIST, (params) => service.reportList(params || {}));
  handle(CHANNELS.REPORT_EXPORT, (id, format) => service.reportExport(id, format || 'markdown'));

  handle(CHANNELS.OPEN_DOCUMENT, (documentId, location) => service.openDocument(documentId, location || {}));

  return { channels: Object.values(CHANNELS), eventChannel: EVENT_CHANNEL };
}

module.exports = { registerLabIpc, CHANNELS, EVENT_CHANNEL };
