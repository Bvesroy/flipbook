/* ============================================================================
   Quelle integration: the IPC surface.

   Every handler is a thin adapter over main/quelle/service.js. The rules it
   enforces, in the same spirit as the other sections' bridges:

     - nothing is thrown across the bridge: a failed lookup is
       `{ ok: false, error, code }`, so the renderer never sees an unhandled
       rejection;
     - the renderer cannot hand a metadata object back to be stored. It passes a
       token for a record the service already resolved, or an identifier to
       resolve again — external data never becomes trusted data;
     - opening a link is constrained to https on a public host, because a PDF or
       source URL is data from a third-party API, not an instruction.
   ========================================================================== */

const { QuelleError } = require('./runtime');

/** Wrap a handler so a throw becomes `{ ok: false }` with a code. */
function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      return { ok: true, ...(value && typeof value === 'object' ? value : { value }) };
    } catch (err) {
      if (err instanceof QuelleError) {
        return { ok: false, error: err.message, code: err.code || 'error', exitCode: err.exitCode == null ? null : err.exitCode };
      }
      return { ok: false, error: err && err.message ? err.message : 'The publication lookup failed.', code: 'error' };
    }
  };
}

/** Reject anything that is not a public https URL. */
function assertExternalUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || ''));
  } catch (_) {
    throw new QuelleError('That is not a link.', { code: 'invalid' });
  }
  if (parsed.protocol !== 'https:') {
    throw new QuelleError('Only https links can be opened.', { code: 'invalid' });
  }
  const host = parsed.hostname.toLowerCase();
  const privateHost = host === 'localhost'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || /^127\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^169\.254\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || host === '[::1]'
    || host === '0.0.0.0';
  if (privateHost || !host.includes('.')) {
    throw new QuelleError('Refusing to open a link that is not on the public web.', { code: 'invalid' });
  }
  return parsed.toString();
}

function hintFrom(params, meta) {
  const kind = params && params.kind ? params.kind : null;
  if (kind === 'book') return { book: true };
  if (kind === 'article') return { article: true };
  if (meta && (meta.kind === 'book' || meta.kind === 'book-chapter')) return { book: true };
  if (meta && (meta.kind === 'article' || meta.kind === 'preprint')) return { article: true };
  return {};
}

function registerQuelleIpc({ ipcMain, service, shell = null, dialog = null, BrowserWindow = null, broadcast = () => {} } = {}) {
  if (!ipcMain) throw new Error('registerQuelleIpc needs ipcMain');
  if (!service) throw new Error('registerQuelleIpc needs a Quelle service');

  const windowFor = (event) => (BrowserWindow && typeof BrowserWindow.fromWebContents === 'function'
    ? BrowserWindow.fromWebContents(event.sender)
    : undefined);

  // --------------------------------- runtime --------------------------------

  ipcMain.handle('quelle:status', guard((params = {}) => service.status({ force: Boolean(params && params.force) })));

  ipcMain.handle('quelle:setup', guard(async () => {
    const result = await service.setup();
    broadcast('quelle:status', { status: result.status });
    return result;
  }));

  ipcMain.handle('quelle:settings', guard(async (patch = {}) => {
    const result = await service.updateSettings(patch || {});
    broadcast('quelle:status', { status: result.status });
    return result;
  }));

  ipcMain.handle('quelle:chooseDownloadDir', guard(async (event) => {
    const current = service.settings().downloadDir;
    const res = await dialog.showOpenDialog(windowFor(event) || undefined, {
      title: 'Choose where downloaded publications are stored',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { canceled: true, settings: service.settings() };
    const result = await service.updateSettings({ downloadDir: res.filePaths[0] });
    return { canceled: false, ...result };
  }));

  ipcMain.handle('quelle:schema', guard(() => service.schema()));

  ipcMain.handle('quelle:cache', guard(() => service.quelleCache()));

  // -------------------------------- resolution ------------------------------

  ipcMain.handle('quelle:resolve', guard(async (params = {}) => {
    const query = typeof params.query === 'string' ? params.query : '';
    const result = await service.resolveQuery(query, {
      force: Boolean(params.force),
      downloadPdf: Boolean(params.downloadPdf),
      csl: Boolean(params.csl),
      hint: hintFrom(params)
    });
    return result;
  }));

  ipcMain.handle('quelle:search', guard((params = {}) => service.searchTitles(
    typeof params.query === 'string' ? params.query : '',
    {
      limit: params.limit,
      hint: hintFrom(params),
      sources: Array.isArray(params.sources) ? params.sources : []
    }
  )));

  ipcMain.handle('quelle:findPdf', guard(async (params = {}) => {
    const query = typeof params.query === 'string' ? params.query : '';
    const result = await service.findPdf(query, { force: Boolean(params.force), hint: hintFrom(params) });
    // The token names the record the discovery produced, so the next action
    // (add, attach) refers to those exact bytes instead of resolving again.
    return { ...result, token: result.record ? service.remember(result.record) : null };
  }));

  ipcMain.handle('quelle:cancelAll', guard(() => ({ cancelled: service.cancelAll() })));

  // ------------------------------ library binding ---------------------------

  ipcMain.handle('quelle:bookState', guard((bookId) => {
    const state = service.bookState(Number(bookId));
    if (!state) throw new QuelleError('That book is no longer in the library.', { code: 'not-found' });
    return state;
  }));

  /** Resolve a record for a book and attach it (fill-only unless asked). */
  ipcMain.handle('quelle:enrich', guard(async (params = {}) => {
    const bookId = Number(params.bookId);
    if (!Number.isFinite(bookId) || bookId <= 0) throw new QuelleError('A book is required.', { code: 'invalid' });
    const state = service.bookState(bookId);
    const hint = hintFrom(params, state && state.meta);
    if (typeof params.query === 'string' && params.query.trim()) {
      const resolved = await service.resolveQuery(params.query, { force: Boolean(params.force), hint });
      const enriched = service.enrichBook(bookId, {
        record: resolved.record,
        apply: params.apply !== false,
        mode: params.mode === 'overwrite' ? 'overwrite' : 'fill'
      });
      return { ...enriched, token: resolved.token, cached: resolved.cached, stale: resolved.stale };
    }
    const enriched = await service.resolveForBook(bookId, {
      force: Boolean(params.force),
      apply: params.apply !== false,
      mode: params.mode === 'overwrite' ? 'overwrite' : 'fill'
    });
    return { ...enriched, token: service.remember(enriched.record) };
  }));

  /** Add a resolved record to the library (token, or a fresh query). */
  ipcMain.handle('quelle:save', guard(async (params = {}) => {
    const record = service.recall(params.token)
      || (typeof params.query === 'string' && params.query.trim()
        ? (await service.resolveQuery(params.query, { force: Boolean(params.force), hint: hintFrom(params) })).record
        : null);
    if (!record) throw new QuelleError('Nothing to add. Resolve the publication first.', { code: 'invalid' });
    const folderId = params.folderId == null ? null : Number(params.folderId);
    const saved = service.saveRecord(record, { folderId: Number.isFinite(folderId) ? folderId : null });
    broadcast('library:changed');
    if (saved.book) broadcast('quelle:changed', { bookId: saved.book.id });
    if (params.downloadPdf) {
      // The record may already carry a downloaded OA PDF from the discovery
      // step; adopting it is a local copy, not a second network request.
      if (record.localPdfPath) {
        await service.attachPdf(saved.book.id, record.localPdfPath).catch(() => null);
      } else {
        await service.downloadForBook(saved.book.id).catch(() => null);
      }
    }
    return saved;
  }));

  /** Find-and-keep a PDF for a book that is already in the library. */
  ipcMain.handle('quelle:download', guard((params = {}) => {
    const bookId = Number(params.bookId);
    if (!Number.isFinite(bookId) || bookId <= 0) throw new QuelleError('A book is required.', { code: 'invalid' });
    return service.downloadForBook(bookId, { force: Boolean(params.force) });
  }));

  ipcMain.handle('quelle:cancelDownload', guard((bookId) => ({
    cancelled: service.cancelDownload(Number(bookId))
  })));

  /** Adopt a PDF this session already downloaded (from a findPdf result). */
  ipcMain.handle('quelle:attachPdf', guard(async (params = {}) => {
    const bookId = Number(params.bookId);
    const record = service.recall(params.token);
    if (!Number.isFinite(bookId) || bookId <= 0) throw new QuelleError('A book is required.', { code: 'invalid' });
    const sourcePath = record && record.localPdfPath ? record.localPdfPath : null;
    if (!sourcePath) throw new QuelleError('There is no downloaded PDF to add.', { code: 'no-pdf' });
    return service.attachPdf(bookId, sourcePath);
  }));

  // --------------------------------- citation -------------------------------

  ipcMain.handle('quelle:citation', guard(async (params = {}) => {
    const format = typeof params.format === 'string' ? params.format : 'bibtex';
    const bookId = params.bookId == null ? null : Number(params.bookId);
    const record = service.recall(params.token) || null;
    return service.citation({
      bookId: Number.isFinite(bookId) ? bookId : null,
      record,
      format,
      force: Boolean(params.force)
    });
  }));

  // ---------------------------------- links ---------------------------------

  ipcMain.handle('quelle:openExternal', guard(async (url) => {
    const safe = assertExternalUrl(url);
    await shell.openExternal(safe);
    return { url: safe };
  }));

  return { handlers: [
    'quelle:status', 'quelle:setup', 'quelle:settings', 'quelle:chooseDownloadDir', 'quelle:schema',
    'quelle:cache', 'quelle:resolve', 'quelle:search', 'quelle:findPdf', 'quelle:cancelAll',
    'quelle:bookState', 'quelle:enrich', 'quelle:save', 'quelle:download', 'quelle:cancelDownload',
    'quelle:attachPdf', 'quelle:citation', 'quelle:openExternal'
  ] };
}

module.exports = { registerQuelleIpc, assertExternalUrl, guard, hintFrom };
