/* ============================================================================
   Research Ingest: the IPC surface.

   Every handler is a thin adapter over `main/ingest/service.js`, with the same
   discipline the other bridges use:

     - nothing is thrown across the bridge. A failure is `{ ok: false, error,
       code }`, so the renderer never has to catch a rejected promise from a
       service that decided to throw;
     - the renderer cannot hand back a document list and have it stored. It
       passes a session id, a book id, a queue item id or a question — the
       service re-resolves everything from its own data, so a payload the
       renderer invented can never become a library row;
     - long operations are explicit: `ingest:start` returns a session id
       immediately and reports progress on `ingest:event`, while reads return
       instantly;
     - an export is produced in the main process and written only to a path the
       reader chose in a native dialog.

   Channel naming is `ingest:*`. Discovery owns `discovery:*`, the arXiv portal
   owns `research:*`, and Deep Research owns `agents:*`; a separate namespace
   keeps a new feature from shadowing a working screen.
   ========================================================================== */

const fs = require('node:fs/promises');

const { CHANNELS, EXPORT_FORMAT_IDS } = require('./contracts');

/** Wrap a handler so a throw becomes `{ ok: false }` with a code. */
function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (value && typeof value === 'object') return value;
      return { ok: true, value };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : 'The research request failed.',
        code: (err && err.code) || 'error'
      };
    }
  };
}

/**
 * @param {object} options
 * @param {object} options.ipcMain
 * @param {object} options.service            - createIngestService()
 * @param {object} [options.shell]            - Electron shell
 * @param {object} [options.dialog]           - Electron dialog
 * @param {string} [options.downloadsDir]
 * @param {Function} [options.log]
 */
function registerIngestIpc({ ipcMain, service, shell = null, dialog = null, downloadsDir = null, log = () => {} }) {
  if (!ipcMain) throw new Error('registerIngestIpc needs ipcMain');
  if (!service) throw new Error('registerIngestIpc needs the ingest service');

  // ------------------------------------------------------------------ read --

  ipcMain.handle(CHANNELS.status, guard(async () => service.status()));
  ipcMain.handle(CHANNELS.settingsGet, guard(async () => ({ ok: true, settings: service.settings.load() })));
  ipcMain.handle(CHANNELS.settingsDescribe, guard(async () => ({ ok: true, ...service.settings.describe() })));
  ipcMain.handle(CHANNELS.settingsUpdate, guard(async (patch) => service.settings.save(patch)));

  ipcMain.handle(CHANNELS.sessions, guard(async () => ({ ok: true, sessions: service.listSessions() })));
  ipcMain.handle(CHANNELS.session, guard(async (sessionId) => {
    const view = service.sessionView(sessionId);
    return view || { ok: false, error: 'That research session is not saved on this machine.', code: 'not-found' };
  }));
  ipcMain.handle(CHANNELS.documents, guard(async (sessionId) => ({ ok: true, documents: service.documents(sessionId) })));
  ipcMain.handle(CHANNELS.document, guard(async (sessionId, documentId) => {
    const documents = service.documents(sessionId);
    const document = documents.find((entry) => entry.id === documentId);
    if (!document) return { ok: false, error: 'That document is not part of this session.', code: 'not-found' };
    return { ok: true, document, attempts: service.attempts(documentId) };
  }));
  ipcMain.handle(CHANNELS.order, guard(async (sessionId) => {
    const view = service.sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.', code: 'not-found' };
    return { ok: true, queue: view.queue, order: view.order, documents: view.documents };
  }));

  // -------------------------------------------------------------- lifecycle --

  ipcMain.handle(CHANNELS.start, guard(async (payload = {}) => service.start(payload || {})));
  ipcMain.handle(CHANNELS.pause, guard(async (sessionId) => service.pause(sessionId)));
  ipcMain.handle(CHANNELS.resume, guard(async (sessionId) => service.resume(sessionId)));
  ipcMain.handle(CHANNELS.cancel, guard(async (sessionId) => service.cancel(sessionId)));
  ipcMain.handle(CHANNELS.retry, guard(async (sessionId, documentIds) => service.retry(sessionId, documentIds)));

  // ------------------------------------------------------------------ queue --

  ipcMain.handle(CHANNELS.queue, guard(async (sessionId) => {
    const queue = service.queue(sessionId);
    if (!queue) return { ok: false, error: 'That research session is not saved on this machine.', code: 'not-found' };
    return { ok: true, ...queue };
  }));
  ipcMain.handle(CHANNELS.queueUpdate, guard(async (itemId, patch) => service.queueUpdate(itemId, patch || {})));
  ipcMain.handle(CHANNELS.queueReorder, guard(async (sessionId, orderedIds) => service.queueReorder(sessionId, orderedIds || [])));
  ipcMain.handle(CHANNELS.queueSkip, guard(async (itemId) => service.queueSkip(itemId)));
  ipcMain.handle(CHANNELS.queueNote, guard(async (itemId, note) => service.queueNote(itemId, note)));
  ipcMain.handle(CHANNELS.queueContinue, guard(async (sessionId) => service.queueContinue(sessionId)));
  ipcMain.handle(CHANNELS.queueResume, guard(async (sessionId) => service.queueContinue(sessionId)));

  // ----------------------------------------------------------- intelligence --

  ipcMain.handle(CHANNELS.intelligence, guard(async (sessionId) => {
    const view = service.sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.', code: 'not-found' };
    return {
      ok: true,
      questions: view.intelligence.questions,
      available: view.intelligence.available,
      compare: service.compare(sessionId),
      graph: service.graph(sessionId)
    };
  }));
  ipcMain.handle(CHANNELS.ask, guard(async (sessionId, question) => {
    const text = String(question == null ? '' : question).trim();
    if (!text) return { ok: false, error: 'Type a question first.', code: 'empty-question' };
    return service.ask(sessionId, text.slice(0, 2000));
  }));
  ipcMain.handle(CHANNELS.compare, guard(async (sessionId) => service.compare(sessionId)));
  ipcMain.handle(CHANNELS.graph, guard(async (sessionId) => service.graph(sessionId)));

  // ----------------------------------------------------------------- export --

  ipcMain.handle(CHANNELS.export, guard(async (sessionId, format) => service.exportCollection(sessionId, format)));

  /**
   * Write an export to a path the reader picked.
   *
   * The renderer never supplies a path: it supplies a format, the main process
   * asks the native dialog, and the file is written to what the dialog returned.
   */
  ipcMain.handle(CHANNELS.exportSave, guard(async (sessionId, format) => {
    const built = service.exportCollection(sessionId, format);
    if (!built || built.ok === false) return built;
    if (!dialog || !downloadsDir) {
      return { ok: false, error: 'Saving an export needs the desktop app.', code: 'no-dialog' };
    }
    const result = await dialog.showSaveDialog({
      title: 'Save research export',
      defaultPath: `${built.filename}`,
      filters: [{ name: built.label || format, extensions: [built.extension] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true, error: 'The export was not saved.' };
    await fs.writeFile(result.filePath, built.content, 'utf8');
    if (shell && typeof shell.showItemInFolder === 'function') shell.showItemInFolder(result.filePath);
    return { ok: true, path: result.filePath, format, bytes: Buffer.byteLength(built.content, 'utf8') };
  }));

  ipcMain.handle(CHANNELS.reveal, guard(async (sessionId, documentId) => {
    const documents = service.documents(sessionId);
    const document = documents.find((entry) => entry.id === documentId);
    if (!document || !document.filePath) {
      return { ok: false, error: 'There is no downloaded file for this document.', code: 'nopdf' };
    }
    if (!shell || typeof shell.showItemInFolder !== 'function') {
      return { ok: false, error: 'Revealing a file needs the desktop app.', code: 'no-shell' };
    }
    shell.showItemInFolder(document.filePath);
    return { ok: true, path: document.filePath };
  }));

  /**
   * Open a queued paper in the reader.
   *
   * The renderer asks for the next item; the main process returns the book id
   * and page. Opening the book itself goes through the existing library
   * channel, so there is one code path that mounts a document.
   */
  ipcMain.handle(CHANNELS.openBook, guard(async (sessionId, itemId = null) => {
    const view = service.sessionView(sessionId);
    if (!view) return { ok: false, error: 'That research session is not saved on this machine.', code: 'not-found' };
    const item = itemId
      ? view.queue.items.find((entry) => entry.id === itemId)
      : view.queue.next;
    if (!item) return { ok: false, error: 'That paper is not in the reading queue.', code: 'not-queued' };
    if (!item.bookId) return { ok: false, error: 'This paper has no readable file. Open its source link instead.', code: 'no-file' };
    return {
      ok: true,
      bookId: item.bookId,
      page: item.lastPage || 1,
      item
    };
  }));

  if (typeof ipcMain.handle === 'function') {
    // A single list of the formats the main process will build, so the renderer
    // does not have to hard-code them and a new format appears automatically.
    ipcMain.handle(CHANNELS.export + ':formats', () => ({ ok: true, formats: EXPORT_FORMAT_IDS }));
  }

  log('[ingest] IPC registered');
  return { channels: Object.values(CHANNELS) };
}

module.exports = { registerIngestIpc, guard };
