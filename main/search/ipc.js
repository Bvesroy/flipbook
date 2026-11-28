/* ============================================================================
   main/search/ipc.js — The `search:*` channel namespace.

   Every channel returns a plain object and never throws across the IPC boundary
   for a state the UI can render (no index yet, cloud document unavailable). Real
   faults are thrown so they surface as errors rather than as silent empty lists.
   ========================================================================== */

'use strict';

function registerSearchIpc({ ipcMain, service, broadcast = () => {}, log = () => {} } = {}) {
  if (!ipcMain || !service) throw new Error('registerSearchIpc: ipcMain and service are required');

  const guard = (name, fn, fallback = null) => async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log(`[search] ${name} failed: ${err.message}`);
      if (fallback && typeof fallback === 'function') return fallback(err);
      throw err;
    }
  };

  ipcMain.handle('search:query', (e, query, filters, options) =>
    guard('query', () => service.search(query, filters || {}, options || {}), (err) => ({
      query, filters: filters || {}, total: 0, tookMs: 0, results: [], pass: 'error', error: err.message
    }))());

  ipcMain.handle('search:suggest', (e, prefix, options) => service.suggest(prefix, options || {}));
  ipcMain.handle('search:related', (e, docIds, options) => service.related(docIds || [], options || {}));

  ipcMain.handle('search:history', (e, limit) => service.history(limit || 12));
  ipcMain.handle('search:history:clear', () => { service.clearHistory(); return { ok: true }; });

  ipcMain.handle('search:coverage', () => service.coverage());
  ipcMain.handle('search:diagnostics', () => service.diagnostics());
  ipcMain.handle('search:integrity', (e, options) => service.integrity(options || {}));

  ipcMain.handle('search:indexDoc', (e, docId) => service.indexDoc(docId));
  ipcMain.handle('search:removeDoc', (e, docId) => service.removeDoc(docId));
  ipcMain.handle('search:reindexBook', (e, bookId) => service.reindexForBook(bookId));

  ipcMain.handle('search:indexAll', async (e, options = {}) => {
    const report = await service.indexAll({
      force: Boolean(options.force),
      maxPages: options.maxPages || undefined,
      progress: () => {}
    });
    broadcast('search:indexed', report);
    return report;
  });

  ipcMain.handle('search:cancel', () => { service.cancelIndexing(); return { ok: true }; });
  ipcMain.handle('search:rebuild', async () => {
    const report = await service.rebuild();
    broadcast('search:indexed', report);
    return report;
  });
  ipcMain.handle('search:scanChanges', () => service.scanForChanges());
  ipcMain.handle('search:watch', () => service.startWatching());
  ipcMain.handle('search:unwatch', () => service.stopWatching());

  ipcMain.handle('search:setWeights', (e, patch) => service.setWeights(patch || {}));
  ipcMain.handle('search:setOcr', (e, patch) => service.setOcr(patch || {}));
  ipcMain.handle('search:weights', () => service.getWeights());

  /** Resolve a result to what the reader needs to open it. */
  ipcMain.handle('search:target', (e, docId) => {
    const doc = service.manager.get(String(docId));
    if (!doc) return null;
    const extra = doc.extra || {};
    return {
      docId: doc.doc_id,
      kind: doc.kind,
      bookId: doc.book_id == null ? null : Number(doc.book_id),
      page: extra.page || null,
      title: doc.title,
      availability: doc.availability,
      path: doc.path
    };
  });

  return { channels: 23 };
}

module.exports = { registerSearchIpc };
