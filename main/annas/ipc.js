/* ============================================================================
   Anna's Archive: the IPC surface.

   Every handler here is a thin, defensive adapter. The rules it enforces:

     - the renderer never receives the account secret key, not even masked —
       `annas:authStatus` reports whether one exists and a two-character hint,
       which is enough for the UI to say "saved" without being able to replay it;
     - every argument is treated as hostile: ids are coerced, URLs are validated
       against the mirror list before `shell.openExternal` sees them;
     - a failure is returned as `{ ok: false, error, code }`, never thrown across
       the bridge, so a network problem cannot produce an unhandled rejection in
       the renderer;
     - opening a source page and revealing a file are the only two places the
       main process touches the OS on the renderer's behalf, and both are
       constrained.
   ========================================================================== */

const path = require('node:path');

const { AnnasError, asAnnasError } = require('./client');
const { MIRRORS } = require('./client');
const { safeUrl, safeMd5, safeTld } = require('./sanitize');

/** Wrap a handler so a throw becomes a typed result instead of a rejection. */
function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      return { ok: true, ...(value && typeof value === 'object' ? value : { value }) };
    } catch (err) {
      const error = asAnnasError(err, 'error');
      return { ok: false, error: error.message, code: error.code || 'error', status: error.status || null };
    }
  };
}

function registerAnnasIpc({
  ipcMain,
  service,
  broadcast = () => {},
  dialog = null,
  shell = null,
  BrowserWindow = null
} = {}) {
  if (!ipcMain) throw new Error('registerAnnasIpc needs ipcMain');
  if (!service) throw new Error('registerAnnasIpc needs an Anna service');

  const windows = () => (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []);

  // --------------------------------- reading --------------------------------

  ipcMain.handle('annas:overview', guard(() => service.overview()));
  ipcMain.handle('annas:status', guard(() => service.status()));

  ipcMain.handle(
    'annas:search',
    guard((params = {}) =>
      service.search({
        query: params.query,
        page: params.page,
        limit: params.limit,
        mirror: params.mirror,
        filters: params.filters || {},
        includeDownloads: params.includeDownloads,
        cache: params.cache,
        cacheTtlMs: params.cacheTtlMs
      })
    )
  );

  ipcMain.handle(
    'annas:detail',
    guard((record) => service.detail(typeof record === 'string' ? safeMd5(record) : record))
  );

  ipcMain.handle('annas:history', guard(() => ({ items: service.history(50) })));

  ipcMain.handle('annas:removeHistory', guard((id) => ({ removed: service.removeHistory(Number(id)) })));
  ipcMain.handle('annas:clearHistory', guard(() => ({ removed: service.clearHistory() })));

  // --------------------------------- saving ---------------------------------

  ipcMain.handle('annas:save', guard((record) => service.saveReference(record)));

  ipcMain.handle(
    'annas:unsave',
    guard((id, options = {}) =>
      service.unsave(id, {
        deleteFile: !!options.deleteFile,
        removeFromLibrary: !!options.removeFromLibrary
      })
    )
  );

  ipcMain.handle(
    'annas:saved',
    guard((params = {}) =>
      service.savedList({
        kind: params.kind || null,
        query: params.query || '',
        sort: params.sort || 'recent',
        order: params.order || 'desc',
        limit: params.limit || 200,
        offset: params.offset || 0
      })
    )
  );

  // -------------------------------- downloads -------------------------------

  ipcMain.handle(
    'annas:download',
    guard(async (params = {}) => {
      // `pathIndex` / `domainIndex` are the fast-download contract's own
      // selection fields; they are forwarded only when the record page offered
      // a choice and the reader made one.
      const result = await service.download({
        md5: params.md5 || (params.record && params.record.md5),
        record: params.record || null,
        pathIndex: params.pathIndex == null ? null : params.pathIndex,
        domainIndex: params.domainIndex == null ? null : params.domainIndex
      });
      if (result && result.book) broadcast('library:changed');
      return result;
    })
  );

  ipcMain.handle('annas:cancelDownload', guard((md5) => ({ cancelled: service.cancelDownload(md5) })));
  ipcMain.handle('annas:downloadStatus', guard(() => service.downloadStatus()));
  ipcMain.handle(
    'annas:downloads',
    guard((params = {}) => ({
      items: service.downloadStatus().recent.slice(0, params.limit || 100),
      active: service.activeDownloads()
    }))
  );

  ipcMain.handle(
    'annas:removeDownload',
    guard(async (id) => {
      const result = await service.removeDownload(id);
      if (result.removed) broadcast('library:changed');
      return result;
    })
  );

  // -------------------------------- settings --------------------------------

  ipcMain.handle('annas:settings', guard((patch) => (patch ? service.updateSettings(patch) : service.settings())));

  ipcMain.handle(
    'annas:chooseLibraryDir',
    guard(async () => {
      if (!dialog || typeof dialog.showOpenDialog !== 'function') {
        throw new AnnasError('A folder picker is not available in this context.', { code: 'unavailable' });
      }
      const win = windows()[0] || null;
      const result = win
        ? await dialog.showOpenDialog(win, {
            title: 'Choose where acquired books are stored',
            properties: ['openDirectory', 'createDirectory'],
            buttonLabel: 'Use This Folder'
          })
        : await dialog.showOpenDialog({
            title: 'Choose where acquired books are stored',
            properties: ['openDirectory', 'createDirectory'],
            buttonLabel: 'Use This Folder'
          });
      if (result.canceled || !result.filePaths || !result.filePaths.length) {
        return { cancelled: true, settings: service.settings() };
      }
      return { cancelled: false, settings: service.updateSettings({ libraryDir: path.resolve(result.filePaths[0]) }) };
    })
  );

  // ------------------------------ credentials ------------------------------

  ipcMain.handle('annas:setKey', guard((key) => service.setKey(key)));
  ipcMain.handle('annas:removeKey', guard(() => service.removeKey()));
  ipcMain.handle('annas:verifyKey', guard(() => service.verifyStoredKey()));
  ipcMain.handle('annas:authStatus', guard(() => service.authStatus()));

  // ------------------------------- OS bridges ------------------------------

  /**
   * Open the record's Anna's Archive page in the system browser.
   * Only a mirror page is allowed, so a tampered record cannot make the app open
   * an arbitrary address.
   */
  ipcMain.handle(
    'annas:openSource',
    guard(async (target) => {
      let url = null;
      if (typeof target === 'string') {
        const md5 = safeMd5(target);
        url = md5 ? `${service.client.resolveBaseUrl(service.settings().mirror)}/md5/${md5}` : null;
      } else if (target && typeof target === 'object') {
        url = safeUrl(target.sourceUrl || target.url);
        if (url) {
          const host = new URL(url).hostname;
          if (!MIRRORS.some((m) => m.host === host)) url = null;
        }
      }
      if (!url) throw new AnnasError('That record has no Anna’s Archive page to open.', { code: 'invalid' });
      if (shell && typeof shell.openExternal === 'function') await shell.openExternal(url);
      return { opened: true, url };
    })
  );

  /**
   * Reveal a downloaded file in Finder.
   * The path is read back from the store, never taken from the renderer, so the
   * renderer cannot ask the main process to reveal an arbitrary file.
   */
  ipcMain.handle(
    'annas:reveal',
    guard(async (id) => {
      const detail = await service.detail(typeof id === 'string' ? id : Number(id));
      const target = detail && detail.book && detail.book.path ? detail.book.path : null;
      if (!target) throw new AnnasError('There is no downloaded file for that record.', { code: 'invalid' });
      if (shell && typeof shell.showItemInFolder === 'function') shell.showItemInFolder(target);
      return { revealed: true, path: target };
    })
  );

  /** Drop the cached search responses; the next search is a real request. */
  ipcMain.handle(
    'annas:clearCache',
    guard(() => {
      const count = service.clearCache();
      service.client.forgetSessions();
      return { cleared: true, count };
    })
  );

  return { dispose: () => {} };
}

module.exports = { registerAnnasIpc, guard, safeTld };
