/* ============================================================================
   Learn IPC.

   One namespace, `learn:*`. Handlers stay thin: the store owns the rules, so a
   dashboard, a folder and a course cannot disagree about a number. Mutations
   return the value they produced (the row, or the new list), which is the same
   envelope the rest of Flipbook's IPC uses.

   File dialogs live here because only the main process may open one. Every
   chosen path is copied into Learn's cover directory before it is stored, so a
   later delete of the original image cannot break a course cover.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

function registerLearnIpc({ ipcMain, dialog, learn, broadcast = null } = {}) {
  if (!ipcMain) throw new Error('registerLearnIpc needs an ipcMain');
  if (!learn) throw new Error('registerLearnIpc needs a learn service');

  const store = learn.store;
  const notify = (reason, payload = {}) => {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast('learn:changed', { reason, ...payload });
    } catch (_) {
      /* a closed window must never fail a write */
    }
  };

  ipcMain.handle('learn:dashboard', () => learn.dashboard());

  // ------------------------------------------------------------ categories --

  ipcMain.handle('learn:categories:list', () => store.listCategories());
  ipcMain.handle('learn:categories:create', (_e, input) => {
    const created = store.createCategory(input || {});
    notify('category-created', { id: created.id });
    return created;
  });
  ipcMain.handle('learn:categories:update', (_e, id, patch) => {
    const updated = store.updateCategory(id, patch || {});
    notify('category-updated', { id: updated.id });
    return updated;
  });
  ipcMain.handle('learn:categories:delete', (_e, id) => {
    const result = store.deleteCategory(id);
    notify('category-deleted', { id });
    return result;
  });
  ipcMain.handle('learn:categories:reorder', (_e, ids) => {
    const list = store.reorderCategories(ids || []);
    notify('category-reordered');
    return list;
  });
  ipcMain.handle('learn:categories:books', (_e, id) => store.categoryBooks(id));
  ipcMain.handle('learn:categories:addBooks', (_e, id, bookIds) => {
    const result = store.addBooksToCategory(id, bookIds || []);
    notify('category-books-added', { id });
    return result;
  });
  ipcMain.handle('learn:categories:removeBook', (_e, id, bookId) => {
    const result = store.removeBookFromCategory(id, bookId);
    notify('category-book-removed', { id, bookId });
    return result;
  });

  // --------------------------------------------------------------- folders --

  ipcMain.handle('learn:folders:list', () => store.listFolders());
  ipcMain.handle('learn:folders:get', (_e, id) => {
    const folder = store.getFolder(id);
    if (!folder) return null;
    return {
      ...folder,
      path: store.folderPath(id),
      books: store.folderBooks(id),
      children: store.listFolders().filter((f) => f.parentId === Number(id)),
      progress: store.progressFor('folder', id)
    };
  });
  ipcMain.handle('learn:folders:create', (_e, input) => {
    const created = store.createFolder(input || {});
    notify('folder-created', { id: created.id });
    return created;
  });
  ipcMain.handle('learn:folders:update', (_e, id, patch) => {
    const updated = store.updateFolder(id, patch || {});
    notify('folder-updated', { id: updated.id });
    return updated;
  });
  ipcMain.handle('learn:folders:delete', (_e, id) => {
    const result = store.deleteFolder(id);
    notify('folder-deleted', { id });
    return result;
  });
  ipcMain.handle('learn:folders:reorder', (_e, ids, parentId) => {
    const list = store.reorderFolders(ids || [], parentId == null ? null : parentId);
    notify('folder-reordered');
    return list;
  });
  ipcMain.handle('learn:folders:books', (_e, id, opts) => store.folderBooks(id, opts || {}));
  ipcMain.handle('learn:folders:addBooks', (_e, id, bookIds) => {
    const result = store.addBooksToFolder(id, bookIds || []);
    notify('folder-books-added', { id });
    return result;
  });
  ipcMain.handle('learn:folders:removeBook', (_e, id, bookId) => {
    const result = store.removeBookFromFolder(id, bookId);
    notify('folder-book-removed', { id, bookId });
    return result;
  });
  ipcMain.handle('learn:folders:moveBook', (_e, bookId, fromId, toId) => {
    const result = store.moveBookBetweenFolders(bookId, fromId, toId);
    notify('folder-book-moved', { bookId });
    return result;
  });
  ipcMain.handle('learn:folders:reorderBooks', (_e, id, orderedIds) => {
    const result = store.reorderFolderBooks(id, orderedIds || []);
    notify('folder-books-reordered', { id });
    return result;
  });

  // --------------------------------------------------------------- courses --

  ipcMain.handle('learn:courses:list', () => store.listCourses());
  ipcMain.handle('learn:courses:get', (_e, id) => store.getCourse(id));
  ipcMain.handle('learn:courses:create', (_e, input) => {
    const created = store.createCourse(input || {});
    notify('course-created', { id: created.id });
    return created;
  });
  ipcMain.handle('learn:courses:update', (_e, id, patch) => {
    const updated = store.updateCourse(id, patch || {});
    notify('course-updated', { id: updated.id });
    return updated;
  });
  ipcMain.handle('learn:courses:delete', (_e, id) => {
    const result = store.deleteCourse(id);
    notify('course-deleted', { id });
    return result;
  });
  ipcMain.handle('learn:courses:reorder', (_e, ids) => {
    const list = store.reorderCourses(ids || []);
    notify('course-reordered');
    return list;
  });
  ipcMain.handle('learn:courses:addBooks', (_e, id, bookIds, options) => {
    const result = store.addBooksToCourse(id, bookIds || [], options || {});
    notify('course-books-added', { id });
    return result;
  });
  ipcMain.handle('learn:courses:removeBook', (_e, id, bookId) => {
    const result = store.removeBookFromCourse(id, bookId);
    notify('course-book-removed', { id, bookId });
    return result;
  });
  ipcMain.handle('learn:courses:setSection', (_e, id, bookId, section) => {
    const course = store.setCourseBookSection(id, bookId, section);
    notify('course-section-changed', { id });
    return course;
  });
  ipcMain.handle('learn:courses:reorderBooks', (_e, id, orderedIds) => {
    const result = store.reorderCourseBooks(id, orderedIds || []);
    notify('course-books-reordered', { id });
    return result;
  });

  // -------------------------------------------------------------- progress --

  ipcMain.handle('learn:progress:get', (_e, scopeType, scopeId, bookId) =>
    store.getBookProgress(scopeType, scopeId, bookId)
  );
  ipcMain.handle('learn:progress:summary', (_e, scopeType, scopeId) => store.progressFor(scopeType, scopeId));
  ipcMain.handle('learn:progress:setBookCompleted', (_e, scopeType, scopeId, bookId, completed) => {
    const result = store.setBookCompleted(scopeType, scopeId, bookId, completed !== false);
    notify('progress-changed', { scopeType, scopeId, bookId });
    return result;
  });
  ipcMain.handle('learn:touch', (_e, scopeType, scopeId) => {
    const result = store.touch(scopeType, scopeId);
    notify('touched', { scopeType, scopeId });
    return result;
  });

  // ---------------------------------------------------------------- covers --

  ipcMain.handle('learn:covers:pick', async (event) => {
    const win = event && event.sender ? require('electron').BrowserWindow.fromWebContents(event.sender) : null;
    const result = await dialog.showOpenDialog(win || undefined, {
      title: 'Choose a cover image',
      buttonLabel: 'Use Cover',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    });
    if (result.canceled || !result.filePaths || !result.filePaths.length) return { canceled: true };
    const saved = learn.saveCover(result.filePaths[0]);
    return { canceled: false, ...saved };
  });

  // --------------------------------------------------------------- import/export --

  ipcMain.handle('learn:exportData', (_e, options) => learn.exportBundle(options || { scope: 'all' }));

  ipcMain.handle('learn:exportFile', async (event, options = {}) => {
    const bundle = learn.exportBundle(options);
    const win = event && event.sender ? require('electron').BrowserWindow.fromWebContents(event.sender) : null;
    const suggested = `${options.scope && options.scope !== 'all' ? `learn-${options.scope}` : 'learn-backup'}-${new Date()
      .toISOString()
      .slice(0, 10)}.flipbooklearn.json`;
    const result = await dialog.showSaveDialog(win || undefined, {
      title: 'Export Learn data',
      defaultPath: suggested,
      filters: [{ name: 'Flipbook Learn', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, JSON.stringify(bundle, null, 2), 'utf8');
    return { canceled: false, path: result.filePath, scope: bundle.scope };
  });

  ipcMain.handle('learn:importFile', async (event, options = {}) => {
    const win = event && event.sender ? require('electron').BrowserWindow.fromWebContents(event.sender) : null;
    const result = await dialog.showOpenDialog(win || undefined, {
      title: 'Import Learn data',
      properties: ['openFile'],
      filters: [{ name: 'Flipbook Learn', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePaths || !result.filePaths.length) return { canceled: true };
    let bundle;
    try {
      bundle = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
    } catch (err) {
      throw new Error(`That file is not a Learn export: ${err.message}`);
    }
    const report = learn.importBundle(bundle, { mode: options.mode === 'replace' ? 'replace' : 'merge' });
    notify('imported', { scope: bundle.scope });
    return { canceled: false, path: result.filePaths[0], report };
  });

  ipcMain.handle('learn:importData', (_e, bundle, options = {}) => {
    const report = learn.importBundle(bundle, options || {});
    notify('imported', { scope: bundle && bundle.scope });
    return report;
  });

  ipcMain.handle('learn:validateData', (_e, bundle) => {
    learn.transfer.validateBundle(bundle);
    return { valid: true, scope: bundle.scope, version: bundle.version };
  });

  ipcMain.handle('learn:coversDir', () => learn.coversDir);
}

module.exports = { registerLearnIpc };
