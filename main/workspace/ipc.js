/* ============================================================================
   Research workspace IPC.

   One registration function for every channel the Phase-3 workspace adds:
   snapshots, collections, relationships, notes, page history, cross-document
   search and the multi-document assistant.

   Kept out of main/ipc.js so that file stays a library/documents IPC module,
   and so this surface can be registered against an in-memory store in tests.
   Every handler returns plain data and throws only for programmer errors; a
   user-facing failure is a rejected promise the renderer can toast.
   ========================================================================== */

function registerWorkspaceIpc({
  ipcMain,
  workspaceStore,
  relationshipEngine = null,
  aiService = null,
  withThumbUrls = (rows) => rows,
  dialog = null,
  fs = require('node:fs'),
  broadcast = () => {}
}) {
  if (!ipcMain) throw new Error('registerWorkspaceIpc needs ipcMain');
  if (!workspaceStore) throw new Error('registerWorkspaceIpc needs a workspace store');

  // ------------------------------------------------------------- snapshots --

  ipcMain.handle('workspace:snapshots', (_e, workspaceId) => workspaceStore.listSnapshots(workspaceId || null));
  ipcMain.handle('workspace:snapshotSave', (_e, payload) => workspaceStore.saveSnapshot(payload || {}));
  ipcMain.handle('workspace:snapshotGet', (_e, id) => workspaceStore.getSnapshot(id));
  ipcMain.handle('workspace:snapshotDelete', (_e, id) => workspaceStore.deleteSnapshot(id));

  // ----------------------------------------------------------- collections --

  ipcMain.handle('collections:list', (_e, opts) => workspaceStore.listCollections(opts || {}));
  ipcMain.handle('collections:create', (_e, payload) => workspaceStore.createCollection(payload || {}));
  ipcMain.handle('collections:update', (_e, id, patch) => workspaceStore.updateCollection(id, patch || {}));
  ipcMain.handle('collections:link', (_e, id, parentId) => {
    const result = workspaceStore.linkCollection(id, parentId);
    if (typeof broadcast === 'function') {
      broadcast('workspace:changed', { reason: 'collections:link', id, parentId: parentId || null });
    }
    return result;
  });
  ipcMain.handle('collections:delete', (_e, id) => workspaceStore.deleteCollection(id));
  ipcMain.handle('collections:items', (_e, id) => workspaceStore.listCollectionItems(id));
  ipcMain.handle('collections:books', (_e, id, opts) => withThumbUrls(workspaceStore.collectionBooks(id, opts || {}), 'grid'));
  ipcMain.handle('collections:addItem', (_e, id, item) => workspaceStore.addCollectionItem(id, item || {}));
  ipcMain.handle('collections:removeItem', (_e, itemId) => workspaceStore.removeCollectionItem(itemId));
  ipcMain.handle('collections:forBook', (_e, bookId) => workspaceStore.collectionsForBook(bookId));
  ipcMain.handle('collections:moveItem', (_e, itemId, targetCollectionId) => workspaceStore.moveCollectionItem(itemId, targetCollectionId));
  ipcMain.handle('collections:search', (_e, id, query) => workspaceStore.searchCollection(id, query));
  ipcMain.handle('collections:export', (_e, id, format) => workspaceStore.exportCollectionMetadata(id, format));
  ipcMain.handle('collections:folders', (_e) => workspaceStore.listCollectionFolders());
  ipcMain.handle('collections:createFolder', (_e, name) => workspaceStore.createCollectionFolder(name));
  ipcMain.handle('collections:setFolder', (_e, collectionId, folderId) => workspaceStore.setCollectionFolder(collectionId, folderId));

  // --------------------------------------------------------- relationships --

  ipcMain.handle('links:list', (_e, bookId) => workspaceStore.listLinks(bookId == null ? null : Number(bookId)));
  ipcMain.handle('links:add', (_e, payload) => workspaceStore.addLink(payload || {}));
  ipcMain.handle('links:remove', (_e, id) => workspaceStore.removeLink(id));

  /**
   * Suggest relationships for a document.
   *
   * The engine derives them from the library's own metadata and indexed text;
   * a caller may pass `persist: true` to store them as `auto` edges. Nothing is
   * ever stored without an explanation and evidence, because the store refuses
   * such a row.
   */
  ipcMain.handle('links:suggest', (_e, bookId, opts) => {
    if (!relationshipEngine) return { suggestions: [], reason: 'engine-unavailable' };
    const id = Number(bookId);
    const suggestions = relationshipEngine.suggest(id, { limit: (opts && opts.limit) || 6 });
    if (opts && opts.persist) workspaceStore.replaceAutoLinks(id, suggestions);
    return { suggestions, persisted: Boolean(opts && opts.persist) };
  });

  // ------------------------------------------------------------------ notes --

  ipcMain.handle('researchNotes:list', (_e, opts) => workspaceStore.listNotes(opts || {}));
  ipcMain.handle('researchNotes:get', (_e, id) => workspaceStore.getNote(id));
  ipcMain.handle('researchNotes:create', (_e, payload) => workspaceStore.createNote(payload || {}));
  ipcMain.handle('researchNotes:update', (_e, id, patch) => workspaceStore.updateNote(id, patch || {}));
  ipcMain.handle('researchNotes:delete', (_e, id) => workspaceStore.deleteNote(id));
  ipcMain.handle('researchNotes:search', (_e, query, limit) => workspaceStore.searchNotes(query, limit));
  ipcMain.handle('researchNotes:export', (_e, opts) => workspaceStore.exportNotesMarkdown(opts || {}));

  // Writing the export to disk is a separate promise: the caller has to say
  // "save this", so a preview of the markdown never silently touches a file.
  ipcMain.handle('researchNotes:saveMarkdown', async (_e, opts = {}) => {
    const result = workspaceStore.exportNotesMarkdown(opts || {});
    if (!result.count) return { ok: false, reason: 'no-notes' };
    const suggested = (opts.fileName || 'flipbook-notes').replace(/[^\w.-]+/g, '-');
    let target = opts.path || null;
    if (!target) {
      if (!dialog) return { ok: false, reason: 'no-dialog', markdown: result.markdown };
      const picked = await dialog.showSaveDialog({
        title: 'Export notes as Markdown',
        defaultPath: `${suggested}.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      });
      if (picked.canceled || !picked.filePath) return { ok: false, reason: 'cancelled' };
      target = picked.filePath;
    }
    await fs.promises.writeFile(target, result.markdown, 'utf8');
    return { ok: true, path: target, count: result.count };
  });

  // ---------------------------------------------------------------- history --

  ipcMain.handle('history:recordVisit', (_e, payload) => workspaceStore.recordVisit(payload || {}));
  ipcMain.handle('history:visits', (_e, opts) => workspaceStore.listVisits(opts || {}));
  ipcMain.handle('history:recent', (_e, limit) => withThumbUrls(workspaceStore.recentlyOpened(limit || 20), 'list'));
  ipcMain.handle('history:events', (_e, kind, limit) => workspaceStore.listEvents(kind || null, limit || 20));
  ipcMain.handle('history:recordEvent', (_e, kind, payload) => workspaceStore.recordEvent(kind, payload));

  // ----------------------------------------------------------------- search --

  ipcMain.handle('search:crossDocument', (_e, query, opts = {}) => {
    const result = workspaceStore.search(query, opts || {});
    // Covers here are cached previews, so attaching them costs a stat per result
    // rather than a render; results without one keep thumb_url null.
    withThumbUrls(result.results.map((r) => ({ ...r, id: r.bookId })), 'list');
    return result;
  });
  ipcMain.handle('search:indexStatus', (_e, bookIds) => workspaceStore.indexStatus(bookIds || null));

  // ------------------------------------------------------- multi-doc AI ------

  if (aiService) {
    ipcMain.handle('ai:multi:status', (_e, bookIds) => aiService.multi.status(bookIds || []));
    ipcMain.handle('ai:multi:prepare', (_e, bookIds, opts) => aiService.multi.prepare(bookIds || [], opts || {}));
    ipcMain.handle('ai:multi:new', (_e, payload) => aiService.multi.newConversation(payload || {}));
    ipcMain.handle('ai:multi:ask', (_e, payload) => aiService.multi.ask(payload || {}));
    ipcMain.handle('ai:multi:cancel', (_e, conversationId) => aiService.multi.cancel(conversationId));
    ipcMain.handle('ai:multi:history', (_e, conversationId) => aiService.multi.history(conversationId));
    ipcMain.handle('ai:multi:clear', (_e, conversationId) => aiService.multi.clear(conversationId));
    ipcMain.handle('ai:multi:list', () => aiService.multi.list());
  }

  return { ok: true };
}

module.exports = { registerWorkspaceIpc };
