/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: the IPC surface.

   Thin adapters over `main/pk/service.js`, following the same discipline as
   the other bridges in this app:

     - nothing is thrown across the bridge. A failure is `{ ok:false, code,
       message }`, so the renderer never has to catch a rejected promise;
     - the renderer passes identifiers, never whole graphs or documents;
     - every channel is a literal in CHANNELS, so the integration audit can
       assert main/preload symmetry and one owner per channel;
     - `pk:` is a fresh namespace. `graph:*`, `knowledge:*`, `kintel:*`,
       `intelligence:*`, `lab:*`, `research:*`, `discovery:*`, `cloud:*` and
       `reading:*` all belong to earlier features.

   `pk:event` is a broadcast sent with webContents.send, not a handled channel.
   ========================================================================== */

const CHANNELS = Object.freeze({
  status: 'pk:status',
  dashboard: 'pk:dashboard',

  graphSnapshot: 'pk:graph:snapshot',
  graphExpand: 'pk:graph:expand',
  graphInspect: 'pk:graph:inspect',
  graphSearch: 'pk:graph:search',
  graphLink: 'pk:graph:link',
  graphSuggest: 'pk:graph:suggest',
  graphConfirm: 'pk:graph:confirm',
  graphUnlink: 'pk:graph:unlink',
  graphHistory: 'pk:graph:history',
  graphClusters: 'pk:graph:clusters',
  graphLayout: 'pk:graph:layout',
  graphLayoutSave: 'pk:graph:layout:save',

  profileGet: 'pk:profile:get',
  profileRefresh: 'pk:profile:refresh',
  profileEdit: 'pk:profile:edit',
  profileExclude: 'pk:profile:exclude',
  profileSignals: 'pk:profile:signals',

  ideasList: 'pk:ideas:list',
  ideasGet: 'pk:ideas:get',
  ideasSave: 'pk:ideas:save',
  ideasRemove: 'pk:ideas:remove',
  ideasConnect: 'pk:ideas:connect',
  ideasSuggest: 'pk:ideas:suggest',

  timelineGet: 'pk:timeline:get',
  timelinePoint: 'pk:timeline:point',

  assistantAsk: 'pk:assistant:ask',
  assistantHistory: 'pk:assistant:history',
  assistantConversations: 'pk:assistant:conversations',
  assistantClear: 'pk:assistant:clear',

  recallList: 'pk:recall:list',
  recallDismiss: 'pk:recall:dismiss',
  recallSnooze: 'pk:recall:snooze',
  recallSave: 'pk:recall:save',
  recallSettings: 'pk:recall:settings',

  projectsList: 'pk:projects:list',
  projectsGet: 'pk:projects:get',
  projectsSave: 'pk:projects:save',
  projectsRemove: 'pk:projects:remove',
  projectsLink: 'pk:projects:link',
  projectsReport: 'pk:projects:report',

  evidenceRecord: 'pk:evidence:record',
  evidenceClaims: 'pk:evidence:claims',
  evidenceTrace: 'pk:evidence:trace',
  evidenceVerify: 'pk:evidence:verify',

  gapsList: 'pk:gaps:list',
  gapsRefresh: 'pk:gaps:refresh',

  connectionsList: 'pk:connections:list',
  connectionsRefresh: 'pk:connections:refresh',
  connectionsExplain: 'pk:connections:explain',

  privacySettings: 'pk:privacy:settings',
  privacyUpdate: 'pk:privacy:update',
  privacyExport: 'pk:privacy:export',
  privacyClear: 'pk:privacy:clear',
  privacyAudit: 'pk:privacy:audit',

  jobsStatus: 'pk:jobs:status'
});

const EVENT_CHANNEL = 'pk:event';

/** Wrap a handler so a throw becomes a labelled error, never an IPC rejection. */
function guard(fn) {
  // Must return the handler itself, not a Promise of it: `async function guard`
  // would make every ipcMain.handle call receive a Promise and Electron throws
  // "Expected handler to be a function, but found type 'object'".
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object' && typeof value.ok === 'boolean') return value;
      return { ok: true, data: value === undefined ? null : value };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'internal',
        message: err && err.message ? err.message : 'The personal knowledge request failed.'
      };
    }
  };
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service - createPkService()
 * @param {Function} [options.log]
 */
function registerPkIpc(options = {}) {
  const { ipcMain, service } = options;
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw new Error('registerPkIpc needs ipcMain');
  }
  if (!service) throw new Error('registerPkIpc needs a service');

  const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));

  handle(CHANNELS.status, (params) => service.status(params || {}));
  handle(CHANNELS.dashboard, (params) => service.dashboard(params || {}));

  handle(CHANNELS.graphSnapshot, (params) => service.graphSnapshot(params || {}));
  handle(CHANNELS.graphExpand, (params) => service.graphExpand(params || {}));
  handle(CHANNELS.graphInspect, (params) => service.graphInspect(params || {}));
  handle(CHANNELS.graphSearch, (params) => service.graphSearch(params || {}));
  handle(CHANNELS.graphLink, (params) => service.graphLink(params || {}));
  handle(CHANNELS.graphSuggest, (params) => service.graphSuggest(params || {}));
  handle(CHANNELS.graphConfirm, (params) => service.graphConfirm(params || {}));
  handle(CHANNELS.graphUnlink, (params) => service.graphUnlink(params || {}));
  handle(CHANNELS.graphHistory, (params) => service.graphHistory(params || {}));
  handle(CHANNELS.graphClusters, (params) => service.graphClusters(params || {}));
  handle(CHANNELS.graphLayout, (params) => service.graphLayout(params || {}));
  handle(CHANNELS.graphLayoutSave, (params) => service.graphLayoutSave(params || {}));

  handle(CHANNELS.profileGet, (params) => service.profileGet(params || {}));
  handle(CHANNELS.profileRefresh, (params) => service.profileRefresh(params || {}));
  handle(CHANNELS.profileEdit, (params) => service.profileEdit(params || {}));
  handle(CHANNELS.profileExclude, (params) => service.profileExclude(params || {}));
  handle(CHANNELS.profileSignals, (params) => service.profileSignals(params || {}));

  handle(CHANNELS.ideasList, (params) => service.ideasList(params || {}));
  handle(CHANNELS.ideasGet, (params) => service.ideasGet(params || {}));
  handle(CHANNELS.ideasSave, (params) => service.ideasSave(params || {}));
  handle(CHANNELS.ideasRemove, (params) => service.ideasRemove(params || {}));
  handle(CHANNELS.ideasConnect, (params) => service.ideasConnect(params || {}));
  handle(CHANNELS.ideasSuggest, (params) => service.ideasSuggest(params || {}));

  handle(CHANNELS.timelineGet, (params) => service.timelineGet(params || {}));
  handle(CHANNELS.timelinePoint, (params) => service.timelinePoint(params || {}));

  handle(CHANNELS.assistantAsk, (params) => service.assistantAsk(params || {}));
  handle(CHANNELS.assistantHistory, (params) => service.assistantHistory(params || {}));
  handle(CHANNELS.assistantConversations, (params) => service.assistantConversations(params || {}));
  handle(CHANNELS.assistantClear, (params) => service.assistantClear(params || {}));

  handle(CHANNELS.recallList, (params) => service.recallList(params || {}));
  handle(CHANNELS.recallDismiss, (params) => service.recallDismiss(params || {}));
  handle(CHANNELS.recallSnooze, (params) => service.recallSnooze(params || {}));
  handle(CHANNELS.recallSave, (params) => service.recallSave(params || {}));
  handle(CHANNELS.recallSettings, (params) => service.recallSettings(params || {}));

  handle(CHANNELS.projectsList, (params) => service.projectsList(params || {}));
  handle(CHANNELS.projectsGet, (params) => service.projectsGet(params || {}));
  handle(CHANNELS.projectsSave, (params) => service.projectsSave(params || {}));
  handle(CHANNELS.projectsRemove, (params) => service.projectsRemove(params || {}));
  handle(CHANNELS.projectsLink, (params) => service.projectsLink(params || {}));
  handle(CHANNELS.projectsReport, (params) => service.projectsReport(params || {}));

  handle(CHANNELS.evidenceRecord, (params) => service.evidenceRecord(params || {}));
  handle(CHANNELS.evidenceClaims, (params) => service.evidenceClaims(params || {}));
  handle(CHANNELS.evidenceTrace, (params) => service.evidenceTrace(params || {}));
  handle(CHANNELS.evidenceVerify, (params) => service.evidenceVerify(params || {}));

  handle(CHANNELS.gapsList, (params) => service.gapsList(params || {}));
  handle(CHANNELS.gapsRefresh, (params) => service.gapsRefresh(params || {}));

  handle(CHANNELS.connectionsList, (params) => service.connectionsList(params || {}));
  handle(CHANNELS.connectionsRefresh, (params) => service.connectionsRefresh(params || {}));
  handle(CHANNELS.connectionsExplain, (params) => service.connectionsExplain(params || {}));

  handle(CHANNELS.privacySettings, (params) => service.privacySettings(params || {}));
  handle(CHANNELS.privacyUpdate, (params) => service.privacyUpdate(params || {}));
  handle(CHANNELS.privacyExport, (params) => service.privacyExport(params || {}));
  handle(CHANNELS.privacyClear, (params) => service.privacyClear(params || {}));
  handle(CHANNELS.privacyAudit, (params) => service.privacyAudit(params || {}));

  handle(CHANNELS.jobsStatus, (params) => service.jobsStatus(params || {}));

  return { channels: Object.values(CHANNELS), eventChannel: EVENT_CHANNEL };
}

module.exports = { registerPkIpc, CHANNELS, EVENT_CHANNEL, guard };
