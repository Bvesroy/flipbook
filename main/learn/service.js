/* ============================================================================
   Learn service.

   The single object `main/ipc.js` constructs. It owns the database handle, the
   cover directory and the transfer layer, and exposes the small surface the IPC
   module needs. Keeping it here (rather than in ipc.js) means the Learn tests
   can build the exact same service against a temporary database without booting
   Electron's IPC registry.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { createLearnStore } = require('./store');
const { createLearnTransfer } = require('./transfer');

function createLearnService({ db, userData, appVersion = '0.1.0', now = () => new Date() } = {}) {
  if (!db) throw new Error('createLearnService needs a database');
  const root = path.join(userData || process.cwd(), 'learn');
  const coversDir = path.join(root, 'covers');
  const store = createLearnStore({ db, coversDir, now });
  const transfer = createLearnTransfer({ learn: store, coversDir, appVersion, now });

  /** Copy a user-chosen image into Learn's own cover store. */
  function saveCover(sourcePath) {
    if (!sourcePath) throw new Error('a cover image path is required');
    const stat = fs.statSync(sourcePath);
    if (!stat.isFile()) throw new Error('the selected cover is not a file');
    if (stat.size > 12 * 1024 * 1024) throw new Error('the cover image is larger than 12 MB');
    const ext = path.extname(sourcePath).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
      throw new Error('cover images must be PNG, JPEG, WebP or GIF');
    }
    fs.mkdirSync(coversDir, { recursive: true });
    const target = path.join(coversDir, `${crypto.randomUUID()}${ext}`);
    fs.copyFileSync(sourcePath, target);
    return { path: target, bytes: stat.size };
  }

  function dashboard() {
    const snapshot = store.dashboardSummary();
    return { ...snapshot, coversDir };
  }

  function exportBundle({ scope = 'all', id = null } = {}) {
    switch (scope) {
      case 'all':
        return transfer.exportAll();
      case 'folders':
        return transfer.exportFolders();
      case 'courses':
        return transfer.exportCourses();
      case 'folder':
        if (id == null) throw new Error('a folder id is required');
        return transfer.exportFolder(id);
      case 'course':
        if (id == null) throw new Error('a course id is required');
        return transfer.exportCourse(id);
      default:
        throw new Error(`unknown export scope: ${scope}`);
    }
  }

  function importBundle(bundle, options = {}) {
    return transfer.importBundle(bundle, options);
  }

  /** Called from the reader's progress write; never throws into that path. */
  function noteBookProgress(bookId, page) {
    try {
      return store.noteBookProgress(bookId, page);
    } catch (err) {
      return { updated: 0, error: err.message };
    }
  }

  // Backup integration. The archive stores the same bundle the standalone export
  // produces, with book references keyed by the backup's own stable ids so the
  // restore can map them onto the ids it just created.
  function exportForBackup(bookStableIdMap, scope = 'all') {
    if (!bookStableIdMap || typeof bookStableIdMap.get !== 'function') return exportBundle({ scope });
    return transfer.exportForBackup(bookStableIdMap, scope);
  }

  function importFromBackup(bundle, { resolveBookKey = null, mode = 'merge' } = {}) {
    if (!bundle) return { ok: true, skipped: true, reason: 'no learn data in archive' };
    return importBundle(bundle, { resolveBookKey, mode });
  }

  return {
    db,
    store,
    transfer,
    coversDir,
    saveCover,
    dashboard,
    exportBundle,
    importBundle,
    noteBookProgress,
    exportForBackup,
    importFromBackup
  };
}

module.exports = { createLearnService };
