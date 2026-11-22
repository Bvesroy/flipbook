/* ============================================================================
   Cloud Explorer: the renderer bridge, as a factory.

   This file is the canonical implementation. The preload script embeds the same
   behaviour inline because Electron sandboxes preloads and a sandboxed preload
   cannot `require()` a local module. Keeping the factory here means the bridge
   is unit-tested against a fake `ipcRenderer`; the inline copy in preload.js is
   checked against `CHANNELS` by `test/cloud-contracts.test.js`, so the two
   cannot drift silently.

   The bridge exposes operations, never capabilities:
     - no `invoke(channel, ...)` escape hatch
     - no token, path or URL argument that the main process trusts
     - an error carries `code` and `details` so the UI can act on it
   ========================================================================== */

const { CHANNELS } = require('./ipc');

/** method name on `window.flipbookCloud` for a channel. */
const METHODS = Object.freeze({
  status: 'status',
  providers: 'providers',
  configuration: 'configuration',
  configure: 'configure',
  connect: 'connect',
  disconnect: 'disconnect',
  reauthorize: 'reauthorize',
  setWrite: 'setWrite',
  sync: 'sync',
  syncAll: 'syncAll',
  cancelSync: 'cancelSync',
  syncStatus: 'syncStatus',
  listCloud: 'listCloud',
  listAll: 'listAll',
  tree: 'tree',
  facets: 'facets',
  duplicates: 'duplicates',
  duplicateMap: 'duplicateMap',
  scanDuplicates: 'scanDuplicates',
  dismissDuplicate: 'dismissDuplicate',
  open: 'open',
  prepareOpen: 'prepareOpen',
  ensureLocal: 'ensureLocal',
  pin: 'pin',
  unpin: 'unpin',
  cancelDownload: 'cancelDownload',
  upload: 'upload',
  conflicts: 'conflicts',
  resolveConflict: 'resolveConflict',
  graph: 'graph',
  graphExtraEdges: 'graphExtraEdges',
  graphLegend: 'graphLegend'
});

const EVENT_CHANNEL = 'cloud:event';

/** Turn an envelope into a value or a rich Error. */
function unwrap(envelope) {
  if (envelope && envelope.ok === true) return envelope.data;
  const error = new Error((envelope && envelope.error && envelope.error.message) || 'Cloud operation failed');
  error.name = 'CloudError';
  if (envelope && envelope.error) {
    error.code = envelope.error.code;
    error.status = envelope.error.status;
    error.provider = envelope.error.provider;
    error.retryable = Boolean(envelope.error.retryable);
    error.details = envelope.error.details;
  }
  throw error;
}

/**
 * @param {object} ipcRenderer  Electron's ipcRenderer (or a fake in tests)
 */
function createCloudBridge(ipcRenderer) {
  if (!ipcRenderer || typeof ipcRenderer.invoke !== 'function') {
    throw new Error('The cloud bridge needs an ipcRenderer.');
  }

  const api = {};

  for (const [channel, method] of Object.entries(METHODS)) {
    // Channel exists in the IPC map: catch a rename at construction time
    // rather than as a rejected promise in the UI.
    if (!CHANNELS[channel]) throw new Error(`Cloud bridge channel not registered: ${channel}`);
    api[method] = (payload) => ipcRenderer.invoke(`cloud:${channel}`, payload && typeof payload === 'object' ? payload : {}).then(unwrap);
  }

  /**
   * Subscribe to sync/download/conflict events. Returns an unsubscribe that is
   * safe to call twice and removes exactly this listener.
   */
  api.onEvent = (handler) => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, message) => {
      if (!message || typeof message !== 'object') return;
      handler(message);
    };
    ipcRenderer.on(EVENT_CHANNEL, listener);
    return () => {
      try {
        ipcRenderer.removeListener(EVENT_CHANNEL, listener);
      } catch (_) {}
    };
  };

  return api;
}

/** The inline source preload.js must embed (checked by the contract test). */
const PRELOAD_SNIPPET = `(() => {
  const call = (channel, payload) => ipcRenderer.invoke('cloud:' + channel, payload && typeof payload === 'object' ? payload : {}).then((envelope) => {
    if (envelope && envelope.ok === true) return envelope.data;
    const error = new Error((envelope && envelope.error && envelope.error.message) || 'Cloud operation failed');
    error.code = envelope && envelope.error && envelope.error.code;
    error.details = envelope && envelope.error && envelope.error.details;
    throw error;
  });
  const methods = ${JSON.stringify(METHODS, null, 2)};
  const api = {};
  for (const [channel, method] of Object.entries(methods)) api[method] = (payload) => call(channel, payload);
  api.onEvent = (handler) => {
    const listener = (_event, message) => handler(message);
    ipcRenderer.on('cloud:event', listener);
    return () => ipcRenderer.removeListener('cloud:event', listener);
  };
  contextBridge.exposeInMainWorld('flipbookCloud', api);
})();`;

module.exports = { createCloudBridge, METHODS, EVENT_CHANNEL, PRELOAD_SNIPPET, unwrap };
