/* ============================================================================
   Batch 5 / Feature 45 — IPC channels. Namespace is strictly
   `batch5:selection-toolbar:*` (see CONTRACT §2/§4).
   ========================================================================== */
'use strict';

const { channel } = require('../contract');

const OPS = Object.freeze(['capture', 'list', 'get', 'search', 'related', 'similar', 'actions', 'apply', 'remove']);

function registerIpc({ ipcMain, service, broadcast = () => {} } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function' || !service) {
    throw new Error('registerIpc: ipcMain and service are required');
  }
  const ch = (op) => channel('selection-toolbar', op);

  ipcMain.handle(ch('capture'), (e, input, options) => {
    const record = service.capture(input, options || {});
    broadcast(ch('captured'), { id: record.id });
    return record;
  });
  ipcMain.handle(ch('list'), (e, filters) => service.list(filters || {}));
  ipcMain.handle(ch('get'), (e, id) => service.get(id));
  ipcMain.handle(ch('search'), (e, quote, options) => service.searchLibrary(quote, options || {}));
  ipcMain.handle(ch('related'), (e, id, options) => service.relatedConcepts(id, options || {}));
  ipcMain.handle(ch('similar'), (e, id, options) => service.similarExplanations(id, options || {}));
  ipcMain.handle(ch('actions'), () => service.actionRegistry());
  ipcMain.handle(ch('apply'), (e, id, action, payload, options) => service.applyAction(id, action, payload || {}, options || {}));
  ipcMain.handle(ch('remove'), (e, id) => {
    const removed = service.remove(id);
    if (removed) broadcast(ch('removed'), { id: String(id) });
    return { removed };
  });

  return { channels: OPS.map(ch) };
}

module.exports = { registerIpc, OPS };
