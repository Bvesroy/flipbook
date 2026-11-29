/* ============================================================================
   Z-Library: the IPC surface.

   Thin adapters over `main/zlib/service.js`, held to the same rules as every
   other bridge in this app:

     - nothing is thrown across the boundary. A failure is
       `{ok: false, error, code}`, so the renderer never has to catch a rejected
       promise from a service that decided to throw;
     - the renderer cannot make this service write a file it did not choose: it
       sends a book id and a file hash, both validated, and the service resolves
       the address and the destination itself;
     - a credential can be set, proved and removed, and can never be read back.
       `credentials:status` answers with `mode`, a masked account hint and the
       storage backend, nothing more;
     - a link is opened only when it is an https URL — a mirror's record page.
       The renderer cannot ask the main process to launch anything else.
   ========================================================================== */

const CHANNELS = {
  status: 'zlib:status',
  settings: 'zlib:settings',
  credentialsStatus: 'zlib:credentials:status',
  credentialsSet: 'zlib:credentials:set',
  credentialsRemove: 'zlib:credentials:remove',
  verify: 'zlib:verify',
  search: 'zlib:search',
  detail: 'zlib:detail',
  download: 'zlib:download',
  cancel: 'zlib:cancel',
  downloadStatus: 'zlib:downloadStatus',
  cover: 'zlib:cover',
  probeMirrors: 'zlib:probe-mirrors',
  openExternal: 'zlib:open-external',
  revealLibrary: 'zlib:reveal-library'
};

function failure(err) {
  return {
    ok: false,
    error: err && err.message ? err.message : 'The Z-Library request failed.',
    code: (err && err.code) || 'error'
  };
}

function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object') {
        return value.ok === false ? { ...value, error: value.message || value.error || null } : value;
      }
      return { ok: true, value };
    } catch (err) {
      return failure(err);
    }
  };
}

/** The only URLs the renderer may hand to the OS: an https record page. */
function publicHttps(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && Boolean(url.hostname) ? url.toString() : null;
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service - createZlibService()
 * @param {object} [options.shell]
 * @param {Function} [options.log]
 */
function registerZlibIpc({ ipcMain, service, shell = null, log = () => {} } = {}) {
  if (!ipcMain || !service) throw new Error('registerZlibIpc needs ipcMain and a service');
  const channels = [];

  function handle(channel, fn) {
    ipcMain.handle(channel, guard(fn));
    channels.push(channel);
  }

  handle(CHANNELS.status, () => service.status());

  handle(CHANNELS.settings, (patch) => {
    if (patch && typeof patch === 'object' && Object.keys(patch).length) {
      return { ok: true, settings: service.updateSettings(patch) };
    }
    return { ok: true, settings: service.settings() };
  });

  handle(CHANNELS.credentialsStatus, () => service.credentials.status());

  handle(CHANNELS.credentialsSet, (input) => {
    // Accepts `{mode: 'password', email, password}` or
    // `{mode: 'token', userId, userKey}`. Nothing else is forwarded.
    const value = input && typeof input === 'object' ? input : {};
    return service.credentials.set({
      mode: value.mode,
      email: value.email,
      password: value.password,
      userId: value.userId,
      userKey: value.userKey
    }, { verify: value.verify !== false });
  });

  handle(CHANNELS.credentialsRemove, () => service.credentials.remove());

  handle(CHANNELS.verify, () => service.credentials.verify());

  handle(CHANNELS.search, (params) => {
    const value = params && typeof params === 'object' ? params : {};
    return service.search({
      query: value.query,
      page: value.page,
      limit: value.limit,
      extensions: Array.isArray(value.extensions) ? value.extensions : undefined,
      languages: value.languages,
      yearFrom: value.yearFrom,
      yearTo: value.yearTo,
      order: value.order,
      contentType: typeof value.contentType === 'string' ? value.contentType : undefined,
      formatsOnly: value.formatsOnly === true
    });
  });

  handle(CHANNELS.detail, (params) => {
    const value = params && typeof params === 'object' ? params : {};
    return service.detail({ id: value.id, hash: value.hash });
  });

  handle(CHANNELS.download, (params) => {
    const value = params && typeof params === 'object' ? params : {};
    // Only the fields the service understands; a renderer payload cannot inject
    // a path, a session or a URL.
    return service.download({
      id: value.id,
      hash: value.hash,
      title: typeof value.title === 'string' ? value.title : null,
      record: value.record && typeof value.record === 'object' ? value.record : null,
      folderId: value.folderId != null ? value.folderId : null,
      collectionId: value.collectionId != null ? value.collectionId : null
    });
  });

  handle(CHANNELS.cancel, (id) => service.cancelDownload(id));

  handle(CHANNELS.downloadStatus, () => service.downloadStatus());

  handle(CHANNELS.cover, (params) => {
    const url = typeof params === 'string' ? params : (params && typeof params === 'object' ? params.url : null);
    return service.getCover(url);
  });

  handle(CHANNELS.probeMirrors, (opts) => service.probeMirrors(opts && typeof opts === 'object' ? opts : {}));

  handle(CHANNELS.openExternal, async (url) => {
    const clean = publicHttps(url);
    if (!clean) return { ok: false, error: 'Only https links can be opened.', code: 'invalid' };
    if (!shell || typeof shell.openExternal !== 'function') return { ok: false, error: 'No browser is available.', code: 'unsupported' };
    await shell.openExternal(clean);
    return { ok: true };
  });

  handle(CHANNELS.revealLibrary, async () => {
    if (!shell || typeof shell.showItemInFolder !== 'function') {
      return { ok: false, error: 'This build cannot reveal folders.', code: 'unsupported' };
    }
    const dir = service.libraryDir();
    if (!dir) return { ok: false, error: 'No library folder is configured.', code: 'invalid' };
    shell.showItemInFolder(dir);
    return { ok: true, dir };
  });

  log(`registered ${channels.length} Z-Library channels`);
  return { channels, CHANNELS };
}

module.exports = { registerZlibIpc, CHANNELS };