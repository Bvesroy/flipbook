/* ============================================================================
   Knowledge Graph: the IPC surface.

   Thin adapters over main/graph/index.js, following the discipline every other
   section uses: nothing is thrown across the bridge, a failure is
   `{ ok: false, error, code }`, and the renderer passes identifiers rather than
   payloads the main process then trusts.

   The one channel that accepts a caller-built object is `graph:suggest` and
   `graph:link`. Both are validated in the store (known kind, known endpoints,
   confidence and evidence for an inferred claim), so a suggestion that cannot be
   explained is rejected rather than drawn.
   ========================================================================== */

const { EDGE_KINDS, NODE_KINDS, MODES } = require('./constants');
const { setGraphService } = require('./runtime');

const CHANNELS = Object.freeze({
  snapshot: 'graph:snapshot',
  expand: 'graph:expand',
  inspect: 'graph:inspect',
  search: 'graph:search',
  link: 'graph:link',
  suggest: 'graph:suggest',
  confirm: 'graph:confirm',
  unlink: 'graph:unlink',
  pin: 'graph:pin',
  stateGet: 'graph:state:get',
  stateSet: 'graph:state:set',
  layoutGet: 'graph:layout:get',
  layoutSet: 'graph:layout:set',
  clusters: 'graph:clusters',
  stats: 'graph:stats',
  rebuild: 'graph:rebuild',
  vocabulary: 'graph:vocabulary'
});

function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object') return value;
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        error: (err && err.message) || 'The knowledge graph request failed.',
        code: (err && err.code) || 'error'
      };
    }
  };
}

/**
 * @param {object} options
 * @param {import('electron').IpcMain} options.ipcMain
 * @param {ReturnType<typeof import('./index').createGraphService>} options.service
 * @param {Function} [options.log]
 */
function registerGraphIpc({ ipcMain, service, log = () => {} }) {
  if (!service) throw new Error('registerGraphIpc needs a graph service');
  setGraphService(service);

  ipcMain.handle(CHANNELS.snapshot, guard((params) => service.snapshot(params || {})));
  ipcMain.handle(CHANNELS.expand, guard((params) => service.expand(params || {})));
  ipcMain.handle(CHANNELS.inspect, guard((nodeId) => service.inspect(nodeId)));
  ipcMain.handle(CHANNELS.search, guard((params) => service.search(params || {})));
  ipcMain.handle(CHANNELS.link, guard((payload) => service.link(payload || {})));
  ipcMain.handle(CHANNELS.suggest, guard((payload) => service.suggest(payload || {})));
  ipcMain.handle(CHANNELS.confirm, guard((edgeId) => service.confirm(edgeId)));
  ipcMain.handle(CHANNELS.unlink, guard((edgeId) => service.unlink(edgeId)));
  ipcMain.handle(CHANNELS.pin, guard((params) => service.pin(params || {})));
  ipcMain.handle(CHANNELS.stateGet, guard(() => service.state()));
  ipcMain.handle(CHANNELS.stateSet, guard((patch) => service.saveState(patch || {})));
  ipcMain.handle(CHANNELS.layoutGet, guard(() => service.layout()));
  ipcMain.handle(CHANNELS.layoutSet, guard((entries) => service.saveLayout(entries)));
  ipcMain.handle(CHANNELS.clusters, guard((params) => service.clusters(params || {})));
  ipcMain.handle(CHANNELS.stats, guard(() => service.stats()));
  ipcMain.handle(CHANNELS.rebuild, guard((params) => service.rebuild(params || {})));

  // The renderer styles by kind and labels by kind label. Sending the same
  // vocabulary the projection enforces is how the two stay in step instead of
  // drifting into two lists of strings.
  ipcMain.handle(CHANNELS.vocabulary, guard(() => ({
    ok: true,
    nodeKinds: NODE_KINDS,
    edgeKinds: Object.entries(EDGE_KINDS).map(([kind, spec]) => ({ kind, ...spec })),
    modes: Object.entries(MODES).map(([id, mode]) => ({ id, ...mode }))
  })));

  log('knowledge graph IPC registered');
  return CHANNELS;
}

module.exports = { registerGraphIpc, CHANNELS };
