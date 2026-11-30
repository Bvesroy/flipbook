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
  ipcMain.handle('journal:collections', () => journal.listCollections());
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
  ipcMain.handle('journal:reorderPages', (_e, id, fromIndex, toIndex) => {
    const doc = journal.reorderPages(requireId(id), fromIndex, toIndex);
    notify('journal:changed', { id: doc.id, reason: 'reorderPages' });
    return doc;
  });
  ipcMain.handle('journal:duplicatePage', (_e, id, pageNumber) => {
    const doc = journal.duplicatePage(requireId(id), requirePage(pageNumber));
    notify('journal:changed', { id: doc.id, reason: 'duplicatePage' });
    return doc;
  });
  ipcMain.handle('journal:insertPage', (_e, id, afterPage, pageData) => {
    const after = afterPage == null ? null : Math.trunc(Number(afterPage));
    const doc = journal.insertPage(requireId(id), after, pageData || {});
    notify('journal:changed', { id: doc.id, reason: 'insertPage' });
    return doc;
  });
  ipcMain.handle('journal:deletePage', (_e, id, pageNumber) => {
    const doc = journal.deletePage(requireId(id), requirePage(pageNumber));
    notify('journal:changed', { id: doc.id, reason: 'deletePage' });
    return doc;
  });
  ipcMain.handle('journal:setCollection', (_e, id, collection) => {
    const doc = journal.setCollection(requireId(id), collection);
    notify('journal:changed', { id: doc.id, reason: 'collection' });
    return doc;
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
  ipcMain.handle('journal:assets:save', (_e, journalId, payload) => journal.saveAsset(requireId(journalId), payload || {}));
  ipcMain.handle('journal:assets:resolve', (_e, journalId, assetId) => journal.resolveAssetPath(requireId(journalId), assetId));
  ipcMain.handle('journal:history:list', (_e, journalId) => journal.listSnapshots(requireId(journalId)));
  ipcMain.handle('journal:history:save', (_e, journalId, docOrLabel, label) => journal.saveSnapshot(requireId(journalId), docOrLabel, label));
  ipcMain.handle('journal:history:restore', (_e, journalId, snapshotId) => {
    const doc = journal.restoreSnapshot(requireId(journalId), snapshotId);
    notify('journal:changed', { id: doc.id, reason: 'restore' });
    return doc;
  });

  // Phase 2 — AI assistant
  ipcMain.handle('journal:ai:transform', (_e, options) => journal.aiTransform(options || {}));
  ipcMain.handle('journal:ai:summarizeChapter', (_e, options) => journal.aiSummarizeChapter(options || {}));
  ipcMain.handle('journal:ai:extract', (_e, options) => journal.aiExtract(options || {}));
  ipcMain.handle('journal:ai:ask', (_e, options) => journal.aiAsk(options || {}));
  ipcMain.handle('journal:ai:semanticSearch', (_e, options) => journal.semanticSearch(options || {}));
  ipcMain.handle('journal:ai:autoTag', async (_e, options) => {
    const result = await journal.autoTag(options || {});
    if (result && result.applied && result.journalId) {
      notify('journal:changed', { id: result.journalId, reason: 'autoTag' });
    }
    return result;
  });
  ipcMain.handle('journal:ai:detectDuplicates', (_e, options) => journal.detectDuplicates(options || {}));
  ipcMain.handle('journal:ai:generateMindMap', (_e, options) => journal.generateMindMap(options || {}));

  // Phase 2 — Knowledge graph
  ipcMain.handle('journal:graph:build', (_e, options) => journal.buildGraph(options || {}));
  ipcMain.handle('journal:graph:backlinks', (_e, options) => journal.getBacklinks(options || {}));
  ipcMain.handle('journal:graph:related', (_e, options) => journal.getRelated(options || {}));
  ipcMain.handle('journal:graph:timeline', (_e, options) => journal.getTimeline(options || {}));
  ipcMain.handle('journal:graph:smartCollections', () => journal.getSmartCollections());
  ipcMain.handle('journal:graph:linkSource', (_e, options) => {
    const result = journal.linkSource(options || {});
    if (result && result.journalId) {
      notify('journal:changed', { id: result.journalId, reason: 'linkSource' });
    }
    return result;
  });

  // Phase 2 — Research & citations
  ipcMain.handle('journal:research:addReference', (_e, options) => {
    const opts = options || {};
    const result = journal.addReference(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'addReference' });
    return result;
  });
  ipcMain.handle('journal:research:removeReference', (_e, options) => {
    const opts = options || {};
    const result = journal.removeReference(opts);
    if (result && result.removed && opts.journalId) {
      notify('journal:changed', { id: String(opts.journalId), reason: 'removeReference' });
    }
    return result;
  });
  ipcMain.handle('journal:research:formatCitation', (_e, options) => journal.formatCitation(options || {}));
  ipcMain.handle('journal:research:bibliography', (_e, options) => journal.generateBibliography(options || {}));
  ipcMain.handle('journal:research:linkPdfPassage', (_e, options) => {
    const opts = options || {};
    const result = journal.linkPdfPassage(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'linkPdfPassage' });
    return result;
  });
  ipcMain.handle('journal:research:listLibrarySources', (_e, options) => journal.listLibrarySources(options || {}));

  // Phase 2 — Daily journal, tasks, goals, habits
  ipcMain.handle('journal:daily:getEntry', (_e, options) => {
    const opts = options || {};
    const beforeCount = opts.journalId
      ? ((journal.get(opts.journalId) || {}).pages || []).length
      : (journal.list() || []).reduce((acc, s) => acc + (s.pageCount || 0), 0);
    const payload = journal.getDailyEntry(opts);
    const afterCount = opts.journalId
      ? ((journal.get(opts.journalId) || {}).pages || []).length
      : (journal.list() || []).reduce((acc, s) => acc + (s.pageCount || 0), 0);
    if (payload && payload.journal && afterCount > beforeCount) {
      notify('journal:changed', { id: payload.journal.id, reason: 'dailyEntry' });
    }
    return payload;
  });
  ipcMain.handle('journal:daily:calendar', (_e, options) => journal.getCalendar(options || {}));
  ipcMain.handle('journal:daily:addTask', (_e, options) => {
    const opts = options || {};
    const result = journal.addTask(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'addTask' });
    return result;
  });
  ipcMain.handle('journal:daily:toggleTask', (_e, options) => {
    const opts = options || {};
    const result = journal.toggleTask(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'toggleTask' });
    return result;
  });
  ipcMain.handle('journal:daily:addGoal', (_e, options) => {
    const opts = options || {};
    const result = journal.addGoal(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'addGoal' });
    return result;
  });
  ipcMain.handle('journal:daily:updateGoal', (_e, options) => {
    const opts = options || {};
    const result = journal.updateGoal(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'updateGoal' });
    return result;
  });
  ipcMain.handle('journal:daily:trackHabit', (_e, options) => {
    const opts = options || {};
    const result = journal.trackHabit(opts);
    if (opts.journalId) notify('journal:changed', { id: String(opts.journalId), reason: 'trackHabit' });
    return result;
  });
  ipcMain.handle('journal:daily:searchHistory', (_e, options) => journal.searchHistory(options || {}));

  return {
    channels: [
      'journal:list',
      'journal:collections',
      'journal:stats',
      'journal:get',
      'journal:open',
      'journal:create',
      'journal:welcome',
      'journal:update',
      'journal:updatePage',
      'journal:reorderPages',
      'journal:duplicatePage',
      'journal:insertPage',
      'journal:deletePage',
      'journal:setCollection',
      'journal:rename',
      'journal:duplicate',
      'journal:remove',
      'journal:markOpened',
      'journal:recentPage',
      'journal:bookmark:set',
      'journal:bookmark:remove',
      'journal:bookmark:toggle',
      'journal:search',
      'journal:toc',
      'journal:assets:save',
      'journal:assets:resolve',
      'journal:history:list',
      'journal:history:save',
      'journal:history:restore',
      'journal:ai:transform',
      'journal:ai:summarizeChapter',
      'journal:ai:extract',
      'journal:ai:ask',
      'journal:ai:semanticSearch',
      'journal:ai:autoTag',
      'journal:ai:detectDuplicates',
      'journal:ai:generateMindMap',
      'journal:graph:build',
      'journal:graph:backlinks',
      'journal:graph:related',
      'journal:graph:timeline',
      'journal:graph:smartCollections',
      'journal:graph:linkSource',
      'journal:research:addReference',
      'journal:research:removeReference',
      'journal:research:formatCitation',
      'journal:research:bibliography',
      'journal:research:linkPdfPassage',
      'journal:research:listLibrarySources',
      'journal:daily:getEntry',
      'journal:daily:calendar',
      'journal:daily:addTask',
      'journal:daily:toggleTask',
      'journal:daily:addGoal',
      'journal:daily:updateGoal',
      'journal:daily:trackHabit',
      'journal:daily:searchHistory'
    ]
  };
}

module.exports = { registerJournalIpc };
