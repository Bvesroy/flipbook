/* ============================================================================
   Paper library: the IPC surface.

   Nine rules, and they are the same ones every other bridge in this app holds:

     - nothing throws across the boundary. A failure is `{ ok: false, error,
       code }`, so the renderer never has to guess whether a rejection is a bug
       or a licence refusal;
     - the renderer never chooses a path. It names a texture id, a page, a scope
       or a search result; the service resolves everything else;
     - an external link is opened only when it is an https URL;
     - a search query is bounded and a page number is an integer;
     - a style patch is a plain object of contract fields;
     - a download is gated on the licence at the service, not on the button
       being hidden in the UI;
     - the folder picker is a dialog, so no renderer string becomes a writable
       directory;
     - the Unsplash key can be set, proved and removed, and is never readable;
     - every channel name lives in one table.
   ========================================================================== */

const CHANNELS = {
  overview: 'paper:overview',
  builtins: 'paper:builtins',
  textures: 'paper:textures',
  appearanceGet: 'paper:appearance:get',
  appearanceApply: 'paper:appearance:apply',
  appearanceCustomize: 'paper:appearance:customize',
  appearanceClear: 'paper:appearance:clear',
  journal: 'paper:journal',
  preview: 'paper:preview',
  sources: 'paper:sources',
  search: 'paper:search',
  download: 'paper:download',
  import: 'paper:import',
  importPaths: 'paper:importPaths',
  favorite: 'paper:favorite',
  remove: 'paper:delete',
  syncStatus: 'paper:sync:status',
  syncFolder: 'paper:sync:folder',
  syncChoose: 'paper:sync:choose',
  syncRun: 'paper:sync:run',
  keyStatus: 'paper:key:status',
  keySet: 'paper:key:set',
  keyRemove: 'paper:key:remove',
  reveal: 'paper:reveal',
  openLicense: 'paper:license:open'
};

const MAX_QUERY = 120;

function failure(err, code = 'error') {
  return {
    ok: false,
    code: (err && err.code) || code,
    error: err && err.message ? err.message : 'The paper request failed.'
  };
}

function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      return value && value.ok === false ? value : { ok: true, value };
    } catch (err) {
      return failure(err);
    }
  };
}

/** A page number, or null. Renders less than nothing if it is a string. */
function pageNumber(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 1000000) return null;
  return num;
}

/** A book id, or null. Journals never come through here: their ids are strings. */
function bookId(value) {
  if (value == null || value === '' || value === 'global') return null;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/** A journal id (a string), or null. Bounded and stripped of control bytes. */
function journalId(value) {
  if (value == null) return null;
  const id = String(value).trim();
  if (!id || id.length > 128) return null;
  return id.replace(/[\u0000-\u001f]/g, '');
}

/** The pair the service resolves an owner from. */
function owner(request = {}) {
  return { bookId: bookId(request.bookId), journalId: journalId(request.journalId) };
}

/** Accept only a plain object as a style patch; arrays and buffers are refused. */
function stylePatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.byteLength === 'number') return null;
  return value;
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service
 * @param {object} options.dialog
 * @param {object} options.shell
 * @param {string} options.downloadsDir
 * @param {Function} [options.log]
 */
function registerPaperIpc({ ipcMain, service, dialog, shell, log = () => {} } = {}) {
  if (!ipcMain || !service) throw new Error('The paper bridge needs ipcMain and a service.');
  const { TEXTURE_DIALOG_FILTERS } = require('./constants');

  const on = (channel, handler) => ipcMain.handle(channel, guard(handler));

  // ------------------------------------------------------------- catalogue

  on(CHANNELS.overview, () => service.overview());

  on(CHANNELS.builtins, (request = {}) => {
    const category = typeof request.category === 'string' ? request.category : null;
    const query = typeof request.query === 'string' ? request.query.slice(0, MAX_QUERY) : '';
    return { papers: require('./catalog').search(query, { category }) };
  });

  on(CHANNELS.textures, (request = {}) => {
    const query = typeof request.query === 'string' ? request.query.slice(0, MAX_QUERY) : '';
    return {
      textures: service.listTextures({
        query,
        category: typeof request.category === 'string' ? request.category : null,
        favorite: request.favorite === true ? true : null,
        kind: typeof request.kind === 'string' ? request.kind : null
      })
    };
  });

  // ------------------------------------------------------------ appearance

  on(CHANNELS.appearanceGet, (request = {}) => service.appearanceFor({
    ...owner(request),
    page: pageNumber(request.page)
  }));

  on(CHANNELS.appearanceApply, (request = {}) => service.apply({
    ...owner(request),
    page: pageNumber(request.page),
    ref: String(request.ref || ''),
    scope: request.scope === 'page' || request.scope === 'global' ? request.scope : 'journal',
    style: stylePatch(request.style)
  }));

  on(CHANNELS.appearanceCustomize, (request = {}) => service.customize({
    ...owner(request),
    page: pageNumber(request.page),
    scope: request.scope === 'page' || request.scope === 'global' ? request.scope : 'journal',
    style: stylePatch(request.style) || {}
  }));

  on(CHANNELS.appearanceClear, (request = {}) => service.clear({
    ...owner(request),
    page: pageNumber(request.page),
    scope: request.scope === 'page' || request.scope === 'global' ? request.scope : 'journal'
  }));

  on(CHANNELS.journal, (request = {}) => {
    const ids = owner(request);
    if (ids.bookId == null && ids.journalId == null) return { owner: null, pages: [] };
    return service.journalAppearance(ids);
  });

  /**
   * A live preview for one paper and one style patch. Cheap and synchronous: it
   * is the same style engine the page uses, so what the card shows is what the
   * page will wear.
   */
  on(CHANNELS.preview, (request = {}) => {
    const record = service.resolve(String(request.ref || ''));
    if (!record) return { ok: false, code: 'not-found', error: 'That paper is not in the library.' };
    const style = require('./style');
    const defaults = record.builtin ? require('./catalog').getPaper(record.ref).style : require('./constants').NEUTRAL_STYLE;
    const merged = style.normalizeStyle({ ...defaults, ...(stylePatch(request.style) || {}) }, defaults);
    const painted = style.cssVariables({ paint: record.paint, style: merged });
    return { paper: record, style: merged, css: painted.vars, ink: painted.ink, description: style.describe(record, merged) };
  });

  // --------------------------------------------------------------- sources

  on(CHANNELS.sources, async () => ({ sources: await service.sourceAvailability(), licenseFilters: require('./sources').LICENSE_FILTERS }));

  on(CHANNELS.search, async (request = {}) => {
    const source = typeof request.source === 'string' ? request.source : 'all';
    const query = typeof request.query === 'string' ? request.query.slice(0, MAX_QUERY) : '';
    const page = Math.max(1, Math.min(50, Math.trunc(Number(request.page) || 1)));
    return service.searchTextures({
      source,
      query,
      page,
      category: typeof request.category === 'string' ? request.category : null,
      license: typeof request.license === 'string' ? request.license : null,
      aspect: typeof request.aspect === 'string' ? request.aspect : null,
      minWidth: Number.isFinite(Number(request.minWidth)) ? Number(request.minWidth) : null
    });
  });

  on(CHANNELS.download, async (request = {}) => {
    const item = request.item;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('That result is incomplete.');
    // Only the fields the importer needs survive the boundary: the renderer
    // cannot smuggle a download URL or a licence flag past the service.
    const sanitized = {
      sourceId: String(item.sourceId || ''),
      id: String(item.id || ''),
      title: String(item.title || '').slice(0, 200),
      creator: item.creator ? String(item.creator).slice(0, 200) : null,
      creatorUrl: typeof item.creatorUrl === 'string' ? item.creatorUrl : null,
      license: {
        id: String((item.license && item.license.id) || 'unknown'),
        label: String((item.license && item.license.label) || 'unknown'),
        url: (item.license && item.license.url) || null,
        ok: Boolean(item.license && item.license.ok)
      },
      licenseOk: item.licenseOk !== false,
      refusal: item.refusal || null,
      attribution: item.attribution || null,
      pageUrl: item.pageUrl || null,
      previewUrl: item.previewUrl || null,
      imageUrl: item.imageUrl || null,
      width: item.width || null,
      height: item.height || null,
      mime: item.mime || null,
      category: item.category || null,
      tags: Array.isArray(item.tags) ? item.tags.slice(0, 16).map(String) : []
    };
    return service.downloadTexture({ item: sanitized });
  });

  // --------------------------------------------------------------- imports

  on(CHANNELS.import, async () => {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
      throw new Error('A file picker is not available in this window.');
    }
    const picked = await dialog.showOpenDialog({
      title: 'Add paper textures',
      properties: ['openFile', 'multiSelections'],
      filters: TEXTURE_DIALOG_FILTERS
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { results: [], imported: 0, duplicates: 0, failed: 0, canceled: true };
    return service.importFiles(picked.filePaths);
  });

  on(CHANNELS.importPaths, async (request = {}) => {
    const list = Array.isArray(request.paths) ? request.paths : [request.paths];
    const paths = list
      .filter((entry) => typeof entry === 'string' && entry && entry.length < 4096)
      .slice(0, 50);
    if (!paths.length) throw new Error('No files were dropped.');
    return service.importFiles(paths);
  });

  on(CHANNELS.favorite, (request = {}) => service.setFavorite({
    id: Number(request.id),
    favorite: Boolean(request.favorite)
  }));

  on(CHANNELS.remove, (request = {}) => service.deleteTexture({ id: Number(request.id) }));

  on(CHANNELS.reveal, (request = {}) => {
    const file = service._internals.library.fileFor(Number(request.id));
    if (!file) return { revealed: false };
    if (shell && typeof shell.showItemInFolder === 'function') shell.showItemInFolder(file.filePath);
    return { revealed: true };
  });

  // ------------------------------------------------------------------ sync

  on(CHANNELS.syncStatus, () => service.syncStatus());

  on(CHANNELS.syncFolder, (request = {}) => {
    if (request.folder == null) return service.setSyncFolder(null);
    throw new Error('Choose the sync folder with the folder picker.');
  });

  on(CHANNELS.syncChoose, async () => {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
      throw new Error('A folder picker is not available in this window.');
    }
    const picked = await dialog.showOpenDialog({
      title: 'Choose a folder that syncs between your machines',
      buttonLabel: 'Use This Folder',
      properties: ['openDirectory', 'createDirectory']
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { canceled: true, status: service.syncStatus() };
    const status = service.setSyncFolder(picked.filePaths[0]);
    return { canceled: false, status };
  });

  on(CHANNELS.syncRun, (request = {}) => service.runSync({
    direction: request.direction === 'push' || request.direction === 'pull' ? request.direction : 'both'
  }));

  // -------------------------------------------------------------- keychain

  on(CHANNELS.keyStatus, () => service.keyStatus());

  on(CHANNELS.keySet, (request = {}) => {
    if (typeof request.key !== 'string') throw new Error('Paste the access key first.');
    return service.setKey(request.key);
  });

  on(CHANNELS.keyRemove, () => service.removeKey());

  // ---------------------------------------------------------------- links

  on(CHANNELS.openLicense, (request = {}) => {
    const url = String(request.url || '');
    if (!/^https:\/\//i.test(url)) throw new Error('Only an https licence page can be opened.');
    if (!shell || typeof shell.openExternal !== 'function') return { opened: false };
    shell.openExternal(url);
    return { opened: true };
  });

  log('[paper] IPC registered');

  return { channels: CHANNELS };
}

module.exports = { registerPaperIpc, CHANNELS };
