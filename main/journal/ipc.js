/* ============================================================================
   Journal IPC.

   One namespace, `journal:*`. Handlers are thin: the service owns the rules, so
   the reader, a future export and a test all get identical answers.

   `journal:open` is deliberately the same shape as `books:open` — a document
   handle plus its contents — because that is what lets a journal tab reuse the
   document registry and the document pane instead of growing a parallel path.
   ========================================================================== */

'use strict';

function requireId(value) {
  const id = String(value || '').trim();
  if (!id) throw new Error('a journal id is required');
  return id;
}

function requirePage(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) throw new Error('a page number is required');
  return Math.trunc(n);
}

function registerJournalIpc({ ipcMain, journal, broadcast = null } = {}) {
  if (!ipcMain) throw new Error('registerJournalIpc needs an ipcMain');
  if (!journal) throw new Error('registerJournalIpc needs a journal service');

  const notify = (event, payload) => {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast(event, payload);
    } catch (_) {
      /* a closing window must not fail a write */
    }
  };

  ipcMain.handle('journal:list', (_e, options) => journal.list(options || {}));
  ipcMain.handle('journal:stats', () => journal.stats());
  ipcMain.handle('journal:get', (_e, id) => journal.get(requireId(id)));
  ipcMain.handle('journal:open', (_e, id) => {
    const payload = journal.openByBookId(requireId(id));
    if (!payload) throw new Error('that journal no longer exists');
    return payload;
  });
  ipcMain.handle('journal:create', (_e, patch) => {
    const payload = journal.create(patch || {});
    notify('journal:changed', { id: payload.journal.id, reason: 'create' });
    return payload;
  });
  ipcMain.handle('journal:welcome', () => journal.ensureWelcomeJournal());
  ipcMain.handle('journal:update', (_e, id, patch) => {
    const doc = journal.update(requireId(id), patch || {});
    notify('journal:changed', { id: doc.id, reason: 'update' });
    return doc;
  });
  ipcMain.handle('journal:updatePage', (_e, id, page, patch) => {
    const result = journal.updatePage(requireId(id), requirePage(page), patch || {});
    notify('journal:changed', { id: String(id), reason: 'page' });
    return result;
  });
  ipcMain.handle('journal:rename', (_e, id, title) => {
    const doc = journal.rename(requireId(id), String(title || '').slice(0, 200));
    notify('journal:changed', { id: doc.id, reason: 'rename' });
    return doc;
  });
  ipcMain.handle('journal:duplicate', (_e, id, patch) => {
    const payload = journal.duplicate(requireId(id), patch || {});
    notify('journal:changed', { id: payload.journal.id, reason: 'duplicate' });
    return payload;
  });
  ipcMain.handle('journal:remove', (_e, id) => {
    const ok = journal.remove(requireId(id));
    if (ok) notify('journal:changed', { id: String(id), reason: 'remove' });
    return ok;
  });
  ipcMain.handle('journal:markOpened', (_e, id, page) => journal.markOpened(requireId(id), page == null ? null : requirePage(page)));
  ipcMain.handle('journal:recentPage', (_e, id, page) => journal.addRecentPage(requireId(id), requirePage(page)));
  ipcMain.handle('journal:bookmark:set', (_e, id, page, label) => journal.setBookmark(requireId(id), requirePage(page), label || ''));
  ipcMain.handle('journal:bookmark:remove', (_e, id, page) => journal.removeBookmark(requireId(id), requirePage(page)));
  ipcMain.handle('journal:bookmark:toggle', (_e, id, page, label) => journal.toggleBookmark(requireId(id), requirePage(page), label || ''));
  ipcMain.handle('journal:search', (_e, id, query, options) => journal.search(requireId(id), query, options || {}));
  ipcMain.handle('journal:toc', (_e, id) => journal.toc(requireId(id)));

  return {
    channels: [
      'journal:list',
      'journal:stats',
      'journal:get',
      'journal:open',
      'journal:create',
      'journal:welcome',
      'journal:update',
      'journal:updatePage',
      'journal:rename',
      'journal:duplicate',
      'journal:remove',
      'journal:markOpened',
      'journal:recentPage',
      'journal:bookmark:set',
      'journal:bookmark:remove',
      'journal:bookmark:toggle',
      'journal:search',
      'journal:toc'
    ]
  };
}

module.exports = { registerJournalIpc };
