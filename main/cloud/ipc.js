/* ============================================================================
   Cloud Explorer: IPC surface.

   Every handler returns an envelope, never a thrown Error:

     { ok: true,  data: ... }
     { ok: false, error: { code, message, status, provider, retryable, details } }

   Errors do not survive `structuredClone`, so an IPC handler that throws turns
   into "Error invoking remote method" with the code lost. The envelope keeps
   the code, which is what lets the renderer decide between "reconnect the
   account", "retry", and "this provider cannot do that".

   Only these channels exist, and the preload bridge maps one method to each.
   No handler accepts a URL, a path, or a token from the renderer: the renderer
   names a book, an account, or a provider, and the main process decides what
   that means using rows and the vault. That is the whole reason the renderer
   cannot be talked into fetching an arbitrary URL with the user's token.
   ========================================================================== */

const { toWireError, CloudError } = require('./errors');
const { ERROR_CODES } = require('./constants');

/** channel -> method on the service. Kept in one place for the preload bridge. */
const CHANNELS = Object.freeze({
  status: 'status',
  providers: 'providers',
  configuration: 'configuration',
  configure: 'setClient',
  connect: 'connect',
  disconnect: 'disconnect',
  reauthorize: 'reauthorize',
  setWrite: 'setWriteEnabled',
  sync: 'syncAccount',
  syncAll: 'syncAll',
  cancelSync: 'cancelSync',
  syncStatus: 'syncStatus',
  listCloud: 'listCloud',
  listAll: 'listAllFiles',
  tree: 'tree',
  facets: 'facets',
  duplicates: 'duplicates',
  duplicateMap: 'duplicateMap',
  scanDuplicates: 'scanDuplicates',
  dismissDuplicate: 'dismissDuplicate',
  open: 'openDocument',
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

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service createCloudService()
 * @param {Function} [options.broadcast] (channel, payload) to every window
 * @param {Function} [options.log]
 */
function registerCloudIpc(options = {}) {
  const { ipcMain, service } = options;
  if (!ipcMain || !service) throw new CloudError(ERROR_CODES.INTERNAL, 'registerCloudIpc needs ipcMain and the service.');
  const broadcast = typeof options.broadcast === 'function' ? options.broadcast : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const registered = [];

  for (const [channel, method] of Object.entries(CHANNELS)) {
    const invoke = `cloud:${channel}`;
    ipcMain.handle(invoke, async (_event, payload) => {
      const fn = service[method];
      if (typeof fn !== 'function') {
        return { ok: false, error: { code: ERROR_CODES.INTERNAL, message: `Cloud method ${method} is missing.` } };
      }
      try {
        const data = await fn(payload && typeof payload === 'object' ? payload : {});
        return { ok: true, data: data === undefined ? null : data };
      } catch (err) {
        const wire = toWireError(err);
        if (wire.code === ERROR_CODES.INTERNAL) {
          log(`cloud: ${invoke} failed: ${wire.message}`);
        }
        return { ok: false, error: wire };
      }
    });
    registered.push(invoke);
  }

  return {
    channels: registered,
    /** Forward a service event to every window. Never includes a token. */
    emit(type, payload) {
      broadcast('cloud:event', { type, payload });
    }
  };
}

module.exports = { registerCloudIpc, CHANNELS };
