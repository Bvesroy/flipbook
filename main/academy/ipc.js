/* ============================================================================
   Academy IPC.

   One namespace, `academy:*`. Handlers stay thin and delegate to
   academyService, repoSync, transfer, links, and aiBridge.
   ========================================================================== */

'use strict';

const fs = require('node:fs');

function registerAcademyIpc({
  ipcMain,
  dialog = null,
  academyService,
  repoSync = null,
  transfer = null,
  links = null,
  aiBridge = null,
  broadcast = null,
} = {}) {
  if (!ipcMain) throw new Error('registerAcademyIpc needs an ipcMain');
  if (!academyService) throw new Error('registerAcademyIpc needs an academyService');

  const notify = (reason, payload = {}) => {
    if (typeof broadcast !== 'function') return;
    try {
      broadcast('academy:changed', { reason, ...payload });
    } catch (_) {
      /* closed window must never fail a write */
    }
  };

  // ---------------------------------------------------------------- snapshot --
  ipcMain.handle('academy:snapshot', () => academyService.getStateSnapshot());

  // ----------------------------------------------------------------- courses --
  ipcMain.handle('academy:courses:list', (_e, filters) =>
    academyService.listCourses(filters || {})
  );
  ipcMain.handle('academy:course:get', (_e, courseId) => academyService.getCourse(courseId));
  ipcMain.handle('academy:course:create', (_e, input) => {
    const created = academyService.createCustomCourse(input || {});
    notify('course-created', { id: created.id });
    return created;
  });
  ipcMain.handle('academy:course:update', (_e, courseId, patch) => {
    const updated = academyService.updateCourse(courseId, patch || {});
    notify('course-updated', { id: courseId });
    return updated;
  });
  ipcMain.handle('academy:course:delete', (_e, courseId) => {
    const result = academyService.deleteCustomCourse(courseId);
    notify('course-deleted', { id: courseId });
    return result;
  });
  ipcMain.handle('academy:course:bookmark', (_e, courseId) => {
    const result = academyService.toggleBookmark(courseId);
    notify('bookmark-toggled', { courseId, bookmarked: result.bookmarked });
    return result;
  });
  ipcMain.handle('academy:course:view', (_e, courseId, lessonId) =>
    academyService.recordView(courseId, lessonId)
  );
  ipcMain.handle('academy:course:note', (_e, courseId, noteText) => {
    const result = academyService.saveNote(courseId, noteText);
    notify('note-saved', { courseId });
    return result;
  });

  // ------------------------------------------------------------- preferences --
  ipcMain.handle('academy:getPreferences', () => academyService.getPreferences());
  ipcMain.handle('academy:setPreferences', (_e, patch) => {
    const result = academyService.setPreferences(patch || {});
    notify('preferences-updated', result);
    return result;
  });

  // ----------------------------------------------------------------- lessons --
  ipcMain.handle('academy:lesson:toggle', (_e, courseId, lessonId, completed) => {
    const result = academyService.toggleLessonComplete(courseId, lessonId, completed);
    notify('lesson-toggled', { courseId, lessonId, completed: result.completed });
    return result;
  });
  ipcMain.handle(
    'academy:lesson:position',
    (_e, courseId, lessonId, positionSeconds, durationSeconds) =>
      academyService.updateVideoPosition(courseId, lessonId, positionSeconds, durationSeconds)
  );
  ipcMain.handle('academy:recordStudyTime', (_e, courseId, lessonId, deltaSeconds) =>
    academyService.recordStudyTime(courseId, lessonId, deltaSeconds)
  );
  ipcMain.handle('academy:saveLessonNote', (_e, courseId, lessonId, note) => {
    const result = academyService.saveLessonNote(courseId, lessonId, note);
    notify('lesson-note-saved', { courseId, lessonId });
    return result;
  });
  ipcMain.handle('academy:getLessonNotes', (_e, courseId) =>
    academyService.getLessonNotes(courseId)
  );

  // --------------------------------------------------------------- analytics --
  ipcMain.handle('academy:analytics', (_e, weeks) => academyService.getAnalytics(weeks));
  ipcMain.handle('academy:goal:set', (_e, goal) => {
    const result = academyService.setWeeklyGoal(goal);
    notify('goal-updated', result);
    return result;
  });

  // ------------------------------------------------------------- collections --
  ipcMain.handle('academy:collections:list', () => academyService.listCollections());
  ipcMain.handle('academy:collections:create', (_e, input) => {
    const created = academyService.createCollection(input || {});
    notify('collection-created', { id: created.id });
    return created;
  });
  ipcMain.handle('academy:collections:update', (_e, id, patch) => {
    const updated = academyService.updateCollection(id, patch || {});
    notify('collection-updated', { id });
    return updated;
  });
  ipcMain.handle('academy:collections:delete', (_e, id) => {
    const result = academyService.deleteCollection(id);
    notify('collection-deleted', { id });
    return result;
  });
  ipcMain.handle('academy:collections:toggleCourse', (_e, collectionId, courseId) => {
    const result = academyService.toggleCourseInCollection(collectionId, courseId);
    notify('collection-updated', { id: collectionId, courseId, added: result.added });
    return result;
  });

  // ---------------------------------------------------------- learning paths --
  ipcMain.handle('academy:paths:list', () => academyService.listLearningPaths());

  // -------------------------------------------------------------------- sync --
  ipcMain.handle('academy:sync', async () => {
    if (!repoSync) throw new Error('Academy repoSync is not configured');
    const result = await repoSync.syncRepositories();
    notify('repo-synced', { newCoursesAdded: result.newCoursesAdded });
    return result;
  });

  // --------------------------------------------------------- export / import --
  ipcMain.handle('academy:export', (_e, options) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    return transfer.exportCollections(options || {});
  });

  ipcMain.handle('academy:exportFile', async (event, options = {}) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    if (!dialog) throw new Error('File dialog is not available');
    const payload = transfer.exportCollections(options || {});
    const win =
      event && event.sender
        ? require('electron').BrowserWindow.fromWebContents(event.sender)
        : null;
    const defaultName = options.collectionId
      ? `academy_collection_${new Date().toISOString().slice(0, 10)}.json`
      : `athenaeum_collections_${new Date().toISOString().slice(0, 10)}.json`;
    const res = await dialog.showSaveDialog(win || undefined, {
      title: 'Export Academy Collections',
      defaultPath: defaultName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.writeFileSync(res.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { canceled: false, path: res.filePath, collectionCount: payload.collectionCount };
  });

  ipcMain.handle('academy:import', (_e, rawInput, mode) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    const result = transfer.importCollections(rawInput, mode);
    notify('collections-imported', { mode: result.mode, importedCount: result.importedCount });
    return result;
  });

  ipcMain.handle('academy:validateImport', (_e, rawInput) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    return transfer.validateAndParseCollectionsJSON(rawInput);
  });

  ipcMain.handle('academy:migrateLocalStorage', (_e, payload) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    const result = transfer.importLegacyLocalStorage(payload || {});
    if (result.migratedKeys && result.migratedKeys.length > 0) {
      notify('legacy-migrated', { migratedKeys: result.migratedKeys });
    }
    return result;
  });

  ipcMain.handle('academy:exportFullBackup', (_e, options) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    if (typeof transfer.exportFullBackup !== 'function') {
      throw new Error('Academy full backup export is not available');
    }
    return transfer.exportFullBackup(options || {});
  });

  ipcMain.handle('academy:importFullBackup', (_e, rawInput, mode) => {
    if (!transfer) throw new Error('Academy transfer is not configured');
    if (typeof transfer.importFullBackup !== 'function') {
      throw new Error('Academy full backup import is not available');
    }
    const result = transfer.importFullBackup(rawInput, mode);
    notify('full-backup-imported', { mode: result && result.mode });
    return result;
  });

  // ------------------------------------------------------------------- links --
  const requireLinks = () => {
    if (!links) throw new Error('Academy links service is not configured');
    return links;
  };
  ipcMain.handle('academy:links:list', (_e, filter) => requireLinks().listLinks(filter || {}));
  ipcMain.handle('academy:links:create', (_e, input) => {
    const created = requireLinks().createLink(input || {});
    notify('link-created', { id: created.id, courseId: created.courseId });
    return created;
  });
  ipcMain.handle('academy:links:update', (_e, id, patch) => {
    const updated = requireLinks().updateLink(id, patch || {});
    notify('link-updated', { id: updated.id, courseId: updated.courseId });
    return updated;
  });
  ipcMain.handle('academy:links:delete', (_e, id) => {
    const result = requireLinks().deleteLink(id);
    notify('link-deleted', { id });
    return result;
  });
  ipcMain.handle('academy:links:forCourse', (_e, courseId, lessonId) =>
    requireLinks().getLinksForCourse(courseId, lessonId)
  );
  ipcMain.handle('academy:links:forTarget', (_e, targetType, targetId) =>
    requireLinks().getCoursesForTarget(targetType, targetId)
  );

  // ---------------------------------------------------------------------- ai --
  const requireAi = () => {
    if (!aiBridge) throw new Error('Academy AI bridge is not configured');
    return aiBridge;
  };
  ipcMain.handle('academy:ai:status', () =>
    aiBridge ? aiBridge.getStatus() : { ready: false, message: 'AI Bridge not initialized' }
  );
  ipcMain.handle('academy:ai:explainCourse', (_e, courseId, question) =>
    requireAi().explainCourse(courseId, question)
  );
  ipcMain.handle('academy:ai:summarizeLecture', (_e, courseId, lessonId) =>
    requireAi().summarizeLecture(courseId, lessonId)
  );
  ipcMain.handle('academy:ai:simplifyConcept', (_e, courseId, concept) =>
    requireAi().simplifyConcept(courseId, concept)
  );
  ipcMain.handle('academy:ai:generateQuestions', (_e, courseId, lessonId, count) =>
    requireAi().generateQuestions(courseId, lessonId, count)
  );
  ipcMain.handle('academy:ai:generateFlashcards', (_e, courseId, lessonId, count) =>
    requireAi().generateFlashcards(courseId, lessonId, count)
  );
  ipcMain.handle('academy:ai:generateRevisionNotes', (_e, courseId, lessonId) =>
    requireAi().generateRevisionNotes(courseId, lessonId)
  );
  ipcMain.handle('academy:ai:recommendPrerequisites', (_e, courseId) =>
    requireAi().recommendPrerequisites(courseId)
  );
  ipcMain.handle('academy:ai:crossReferencePdfs', (_e, courseId, lessonId) =>
    requireAi().crossReferencePdfs(courseId, lessonId)
  );
  ipcMain.handle('academy:ai:generateStudyPlan', (_e, courseId, hoursPerWeek) =>
    requireAi().generateStudyPlan(courseId, hoursPerWeek)
  );
  ipcMain.handle('academy:ai:identifyLearningGaps', (_e, courseId) =>
    requireAi().identifyLearningGaps(courseId)
  );
}

module.exports = { registerAcademyIpc };
