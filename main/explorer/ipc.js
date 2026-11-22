/* ============================================================================
   Library Explorer — the IPC surface.

   Every handler is an adapter over `service.js` and follows the same discipline
   the other sections use:

     - nothing is thrown across the bridge. A failure is
       `{ ok: false, error, code }`, so the renderer never has to tell a rejected
       promise from a programming mistake;
     - the renderer never hands back a document. It passes ids and filters; the
       service re-reads the row, so a payload the renderer invented can never
       become library state;
     - a destructive action names itself. `explorer:organize:trash` moves to the
       macOS Trash and keeps the row; there is no permanent-delete channel in
       this namespace, because the Explorer's promise is that a mistake is
       recoverable.

   The namespace is `explorer:*`. `research:*`, `discovery:*`, `graph:*`,
   `cloud:*`, `reading:*`, `librarian:*` and `knowledge:*` all belong to other
   features that ship alongside this one, and none of them are touched here.
   ========================================================================== */

const { CHANNELS } = require('./contracts');

/**
 * Wrap a handler so a thrown error becomes a value.
 *
 * `code` is part of the contract, not a convenience: the renderer shows a
 * different affordance for `missing` (Locate…) than for `permission` (Reveal in
 * Finder), and it can only do that if the main process says which it was.
 */
function guard(fn) {
  return async (...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object' && 'ok' in value) return value;
      return { ok: true, ...(value && typeof value === 'object' ? value : { value }) };
    } catch (err) {
      const code = err && err.code
        ? String(err.code)
        : /not found|no longer exists|does not exist/i.test(err.message || '')
          ? 'not-found'
          : /permission|EACCES|EPERM/i.test(err.message || '')
            ? 'permission'
            : 'failed';
      return { ok: false, error: (err && err.message) || String(err), code };
    }
  };
}

function registerExplorerIpc({
  ipcMain,
  service,
  shell = null,
  store = null,
  notify = null
} = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new Error('registerExplorerIpc needs ipcMain');
  if (!service) throw new Error('registerExplorerIpc needs an explorer service');

  // A scan is a single long operation; two of them writing the same rows would
  // double the work and interleave their progress. One at a time, cancellable.
  let activeScan = null;

  const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));

  const announce = () => {
    if (typeof notify === 'function') {
      try { notify(); } catch (_) {}
    }
  };

  handle(CHANNELS.status, async () => ({
    ...service.status(),
    chrome: service.describe()
  }));

  ipcMain.handle(CHANNELS.indexRun, async (event, options = {}) => {
    if (activeScan) {
      return { ok: false, error: 'An index run is already in progress.', code: 'busy' };
    }
    const controller = new AbortController();
    activeScan = controller;
    const sender = event && event.sender;
    const progress = (payload) => {
      if (sender && !sender.isDestroyed()) {
        try { sender.send('explorer:index:progress', payload); } catch (_) {}
      }
    };
    try {
      const report = await service.index.scan({
        full: Boolean(options && options.full),
        onProgress: progress,
        signal: controller.signal
      });
      announce();
      return { ok: true, ...report };
    } catch (err) {
      return { ok: false, error: err.message, code: err.code ? String(err.code) : 'failed' };
    } finally {
      if (activeScan === controller) activeScan = null;
    }
  });

  ipcMain.handle(CHANNELS.indexCancel, async () => {
    if (!activeScan) return { ok: true, cancelled: false, reason: 'No scan is running.' };
    activeScan.abort();
    return { ok: true, cancelled: true };
  });

  handle(CHANNELS.snapshot, async (_event, params = {}) => {
    const result = service.query.snapshot(params || {});
    return { ...result, ok: true };
  });

  handle(CHANNELS.facets, async (_event, params = {}) => service.query.facets(params || {}));

  handle(CHANNELS.timeline, async (_event, params = {}) => service.query.timeline(params || {}));
  handle(CHANNELS.stats, async (_event, params = {}) => service.query.stats(params || {}));

  handle(CHANNELS.folders, async (_event, params = {}) => service.query.folders(params || {}));

  handle(CHANNELS.categories, async (_event, params = {}) => service.query.categories(params || {}));

  handle(CHANNELS.graph, async (_event, params = {}) => service.query.graphFallback(params || {}));

  handle(CHANNELS.duplicates, async (_event, params = {}) =>
    ({ duplicates: await service.organize.detectDuplicates(params || {}) }));

  handle(CHANNELS.organizeMove, async (_event, params = {}) => {
    const result = await service.organize.move(params || {});
    if (result.moved && result.moved.length) announce();
    return result;
  });

  handle(CHANNELS.organizeMoveToDirectory, async (_event, params = {}) => {
    const result = await service.organize.moveToDirectory(params || {});
    if (result.moved && result.moved.length) announce();
    return result;
  });

  handle(CHANNELS.organizeRenameFile, async (_event, params = {}) => {
    const result = await service.organize.renameFile(params || {});
    announce();
    return result;
  });

  handle(CHANNELS.organizeRename, async (_event, params = {}) => {
    const result = await service.organize.rename(params || {});
    announce();
    return result;
  });

  handle(CHANNELS.organizeBatch, async (_event, params = {}) => {
    const result = await service.organize.batch(params || {});
    if (result.changed && result.changed.length) announce();
    return result;
  });

  handle(CHANNELS.organizeTrash, async (_event, params = {}) => {
    const result = await service.organize.trash(params || {});
    if (result.trashed && result.trashed.length) announce();
    return result;
  });

  handle(CHANNELS.organizeRestore, async (_event, params = {}) => {
    const result = await service.organize.restore(params || {});
    announce();
    return result;
  });

  handle(CHANNELS.trashList, async () => ({ items: service.organize.trashList() }));

  handle(CHANNELS.collectionsList, async () => ({ collections: service.organize.smartCollections() }));

  handle(CHANNELS.collectionsCreate, async (_event, params = {}) => {
    const result = service.organize.createSmartCollection(params || {});
    announce();
    return result;
  });

  handle(CHANNELS.collectionsUpdate, async (_event, id, patch = {}) => {
    const result = service.organize.updateSmartCollection(id, patch || {});
    announce();
    return result;
  });

  handle(CHANNELS.collectionsDelete, async (_event, id) => {
    const result = service.organize.deleteSmartCollection(id);
    announce();
    return result;
  });

  handle(CHANNELS.collectionsResolve, async (_event, id) => {
    const resolved = service.query.resolveSmartCollection(id);
    if (!resolved) return { found: false };
    const snapshot = service.query.snapshot({ filters: { smartCollectionId: id }, limit: 1 });
    return { found: true, ...resolved, total: snapshot.total };
  });

  // Opening is a read: the renderer gets the row back and hands it to the same
  // reader every other surface uses, so there is one open path in the app.
  handle(CHANNELS.open, async (_event, id) => {
    if (!store) return { found: false };
    const row = store.getBook(Number(id));
    if (!row) return { found: false };
    return { found: true, book: row };
  });

  handle(CHANNELS.reveal, async (_event, id) => {
    if (!store || !shell || typeof shell.showItemInFolder !== 'function') {
      return { revealed: false, reason: 'Finder cannot be reached in this session.' };
    }
    const row = store.getBook(Number(id));
    if (!row || !row.path) return { revealed: false, reason: 'This document has no file on this Mac.' };
    shell.showItemInFolder(row.path);
    return { revealed: true, path: row.path };
  });

  return { channels: CHANNELS };
}

module.exports = { registerExplorerIpc, guard, CHANNELS };
