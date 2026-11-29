const CHANNELS = {
  status: 'libgen:status',
  settings: 'libgen:settings',
  mirrors: 'libgen:mirrors',
  search: 'libgen:search',
  detail: 'libgen:detail',
  download: 'libgen:download',
  cancel: 'libgen:cancel',
  downloadStatus: 'libgen:downloadStatus',
  openExternal: 'libgen:openExternal',
  revealLibrary: 'libgen:revealLibrary'
};

function failure(err) {
  return {
    ok: false,
    error: err && err.message ? err.message : 'The LibGen request failed.',
    code: (err && err.code) || 'error'
  };
}

function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object') {
        return value.ok === false
          ? { ...value, error: value.message || value.error || 'The LibGen request failed.' }
          : { ok: true, ...value };
      }
      return { ok: true, value };
    } catch (err) {
      return failure(err);
    }
  };
}

function publicHttpUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return (url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname)
      ? url.toString()
      : null;
  } catch (_) {
    return null;
  }
}

function registerLibgenIpc({ ipcMain, service, shell = null, log = () => {} } = {}) {
  if (!ipcMain || !service) {
    throw new Error('registerLibgenIpc requires ipcMain and service');
  }

  const channels = [];

  function handle(channel, fn) {
    ipcMain.handle(channel, guard(fn));
    channels.push(channel);
  }

  handle(CHANNELS.status, () => service.status());

  handle(CHANNELS.settings, (patch) => {
    if (patch && typeof patch === 'object' && Object.keys(patch).length > 0) {
      return { ok: true, settings: service.updateSettings(patch) };
    }
    return { ok: true, settings: service.settings() };
  });

  handle(CHANNELS.mirrors, () => service.probeMirrors());

  handle(CHANNELS.search, (params) => {
    const value = params && typeof params === 'object' ? params : {};
    return service.search({
      query: value.query,
      page: value.page,
      topic: value.topic,
      searchColumn: value.searchColumn,
      mirror: value.mirror
    });
  });

  handle(CHANNELS.detail, (params) => {
    const value = params && typeof params === 'object' ? params : {};
    return service.detail({
      md5: value.md5,
      mirrors: value.mirrors,
      mirror: value.mirror
    });
  });

  handle(CHANNELS.download, (params) => {
    const book = params && typeof params === 'object' ? params : {};
    return service.downloadBook({
      id: book.id,
      md5: book.md5,
      title: book.title,
      author: book.author,
      publisher: book.publisher,
      year: book.year,
      pages: book.pages,
      extension: book.extension,
      mirrors: Array.isArray(book.mirrors) ? book.mirrors : [],
      mirror: book.mirror
    });
  });

  handle(CHANNELS.cancel, (md5) => service.cancelDownload(md5));

  handle(CHANNELS.downloadStatus, () => service.downloadStatus());

  handle(CHANNELS.openExternal, async (url) => {
    const clean = publicHttpUrl(url);
    if (!clean) {
      return { ok: false, error: 'Only http/https links can be opened.', code: 'invalid' };
    }
    if (!shell || typeof shell.openExternal !== 'function') {
      return { ok: false, error: 'No browser is available.', code: 'unsupported' };
    }
    await shell.openExternal(clean);
    return { ok: true };
  });

  handle(CHANNELS.revealLibrary, async () => {
    if (!shell || typeof shell.showItemInFolder !== 'function') {
      return { ok: false, error: 'This build cannot reveal folders.', code: 'unsupported' };
    }
    const dir = service.libraryDir();
    if (!dir) {
      return { ok: false, error: 'No library folder is configured.', code: 'invalid' };
    }
    shell.showItemInFolder(dir);
    return { ok: true, dir };
  });

  log(`registered ${channels.length} LibGen channels`);
  return { channels, CHANNELS };
}

module.exports = {
  CHANNELS,
  registerLibgenIpc
};
