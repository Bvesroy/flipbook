const AdmZip = require('adm-zip');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {
  BACKUP_FORMAT_IDENTIFIER,
  BACKUP_FORMAT_VERSION,
  BACKUP_FILE_EXTENSION,
  computeBufferSha256,
  computeFileSha256,
  computeChecksumsDigest,
  generateStableId,
  validateManifest
} = require('./backup-format');

function resolveStoreDb(store) {
  if (!store) return null;
  if (typeof store.getDb === 'function') return store.getDb();
  if (store._db) return store._db;
  if (store.db) return store.db;
  return null;
}

const ACADEMY_TABLES = [
  'academy_meta',
  'academy_courses',
  'academy_collections',
  'academy_learning_paths',
  'academy_lesson_progress',
  'academy_course_links'
];

function academyTableExists(db, name) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  );
}

function academyTableColumns(db, name) {
  if (!academyTableExists(db, name)) return new Set();
  return new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
}

function pickLaterIso(a, b) {
  if (!a) return b || null;
  if (!b) return a || null;
  return String(a) >= String(b) ? a : b;
}

function safeParseJsonArray(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

/**
 * Export all 6 Academy tables from `db`. Gracefully returns empty arrays
 * for any table that does not exist yet.
 */
function exportAcademyTables(db, { bookIds = null, filterLinksByBookIds = false } = {}) {
  const out = {
    academy_meta: [],
    academy_courses: [],
    academy_collections: [],
    academy_learning_paths: [],
    academy_lesson_progress: [],
    academy_course_links: []
  };
  if (!db) return out;

  const readOrdered = (table, orderSql) => {
    if (!academyTableExists(db, table)) return [];
    return db.prepare(`SELECT * FROM ${table} ${orderSql}`).all();
  };

  out.academy_meta = readOrdered('academy_meta', 'ORDER BY key ASC');
  out.academy_courses = readOrdered('academy_courses', 'ORDER BY repo_order ASC, id ASC');
  out.academy_collections = readOrdered('academy_collections', 'ORDER BY sort_order ASC, id ASC');
  out.academy_learning_paths = readOrdered('academy_learning_paths', 'ORDER BY sort_order ASC, id ASC');
  out.academy_lesson_progress = readOrdered('academy_lesson_progress', 'ORDER BY course_id ASC, lesson_id ASC');

  let links = readOrdered('academy_course_links', 'ORDER BY id ASC');
  if (filterLinksByBookIds && Array.isArray(bookIds)) {
    const bookIdSet = new Set(bookIds.map(Number));
    links = links.filter((row) => {
      if (row && row.target_type === 'book' && row.target_id != null) {
        return bookIdSet.has(Number(row.target_id));
      }
      return true;
    });
  }
  out.academy_course_links = links;

  return out;
}

function validateAcademyPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  for (const table of ACADEMY_TABLES) {
    if (payload[table] === undefined) continue;
    if (!Array.isArray(payload[table])) {
      throw new Error(`Invalid ${table} payload: expected array`);
    }
    for (let i = 0; i < payload[table].length; i++) {
      const row = payload[table][i];
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`Invalid row at ${table}[${i}]: expected object`);
      }
      if (table === 'academy_meta') {
        if (typeof row.key !== 'string' || !row.key.length || row.value === undefined || row.value === null) {
          throw new Error(`Invalid row at academy_meta[${i}]: missing key or value`);
        }
      } else if (table === 'academy_courses') {
        if (typeof row.id !== 'string' || !row.id.length || typeof row.code !== 'string' || typeof row.title !== 'string') {
          throw new Error(`Invalid row at academy_courses[${i}]: missing id, code, or title`);
        }
      } else if (table === 'academy_collections') {
        if (typeof row.id !== 'string' || !row.id.length || typeof row.name !== 'string') {
          throw new Error(`Invalid row at academy_collections[${i}]: missing id or name`);
        }
      } else if (table === 'academy_learning_paths') {
        if (typeof row.id !== 'string' || !row.id.length || typeof row.title !== 'string') {
          throw new Error(`Invalid row at academy_learning_paths[${i}]: missing id or title`);
        }
      } else if (table === 'academy_lesson_progress') {
        if (typeof row.course_id !== 'string' || !row.course_id.length || !Number.isFinite(Number(row.lesson_id))) {
          throw new Error(`Invalid row at academy_lesson_progress[${i}]: missing course_id or lesson_id`);
        }
      } else if (table === 'academy_course_links') {
        if (
          typeof row.course_id !== 'string' || !row.course_id.length ||
          typeof row.target_type !== 'string' || !row.target_type.length ||
          row.target_id === undefined || row.target_id === null || !String(row.target_id).length
        ) {
          throw new Error(`Invalid row at academy_course_links[${i}]: missing course_id, target_type, or target_id`);
        }
      }
    }
  }
}

/**
 * Validate and atomically import all 6 Academy tables inside a transaction.
 * - 'replace' mode clears existing academy_* rows before inserting restored rows.
 * - 'merge' mode upserts safely without destroying existing user data.
 */
function importAcademyTables(db, payload, { bookIdMap = null, strategy = 'merge' } = {}) {
  const stats = { tables: {}, total: 0 };
  if (!db || !payload || typeof payload !== 'object') return stats;

  validateAcademyPayload(payload);

  const hasAnyRows = ACADEMY_TABLES.some((t) => Array.isArray(payload[t]) && payload[t].length > 0);
  const allExist = ACADEMY_TABLES.every((t) => academyTableExists(db, t));
  if (hasAnyRows && !allExist) {
    const { ensureAcademySchema } = require('./academy/schema');
    ensureAcademySchema(db);
  }

  const isReplace = strategy === 'replace';
  const conflictMode = isReplace ? 'REPLACE' : 'IGNORE';

  const insertRow = (table, cols, row, mode = conflictMode) => {
    const usable = cols.filter((c) => Object.prototype.hasOwnProperty.call(row, c) && row[c] !== undefined);
    if (!usable.length) return { changes: 0, lastInsertRowid: 0 };
    const sql = `INSERT OR ${mode} INTO ${table} (${usable.join(', ')}) VALUES (${usable.map((c) => `@${c}`).join(', ')})`;
    const params = {};
    for (const c of usable) params[c] = row[c];
    const info = db.prepare(sql).run(params);
    return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
  };

  const resolveBookTargetId = (rawTargetId) => {
    if (rawTargetId == null || !(bookIdMap instanceof Map)) return String(rawTargetId);
    if (bookIdMap.has(String(rawTargetId))) return String(bookIdMap.get(String(rawTargetId)));
    if (!Number.isNaN(Number(rawTargetId)) && bookIdMap.has(Number(rawTargetId))) {
      return String(bookIdMap.get(Number(rawTargetId)));
    }
    return String(rawTargetId);
  };

  const run = db.transaction(() => {
    if (isReplace) {
      for (const t of [
        'academy_course_links',
        'academy_lesson_progress',
        'academy_learning_paths',
        'academy_collections',
        'academy_courses',
        'academy_meta'
      ]) {
        if (academyTableExists(db, t)) db.prepare(`DELETE FROM ${t}`).run();
      }
    }

    // 1. academy_meta
    if (Array.isArray(payload.academy_meta) && academyTableExists(db, 'academy_meta')) {
      const cols = [...academyTableColumns(db, 'academy_meta')];
      let n = 0;
      for (const row of payload.academy_meta) {
        n += insertRow('academy_meta', cols, row, conflictMode).changes;
      }
      stats.tables.academy_meta = n;
      stats.total += n;
    }

    // 2. academy_courses
    if (Array.isArray(payload.academy_courses) && academyTableExists(db, 'academy_courses')) {
      const cols = [...academyTableColumns(db, 'academy_courses')];
      let n = 0;
      for (const row of payload.academy_courses) {
        if (isReplace) {
          n += insertRow('academy_courses', cols, row, 'REPLACE').changes;
        } else {
          const existing = db.prepare('SELECT * FROM academy_courses WHERE id = ?').get(row.id);
          if (!existing) {
            n += insertRow('academy_courses', cols, row, 'IGNORE').changes;
          } else {
            const isBookmarked = (existing.is_bookmarked || row.is_bookmarked) ? 1 : 0;
            const bookmarkedAt = existing.is_bookmarked
              ? (existing.bookmarked_at || row.bookmarked_at || null)
              : (row.bookmarked_at || null);
            const lastViewedAt = pickLaterIso(existing.last_viewed_at, row.last_viewed_at);

            let note = existing.note || '';
            let noteUpdatedAt = existing.note_updated_at || null;
            const incomingNote = row.note || '';
            if (!note && incomingNote) {
              note = incomingNote;
              noteUpdatedAt = row.note_updated_at || null;
            } else if (note && incomingNote && row.note_updated_at && (!noteUpdatedAt || String(row.note_updated_at) > String(noteUpdatedAt))) {
              note = incomingNote;
              noteUpdatedAt = row.note_updated_at;
            }

            const isCustom = (existing.is_custom || row.is_custom) ? 1 : 0;
            const isSynced = (existing.is_synced || row.is_synced) ? 1 : 0;
            const updatedAt = pickLaterIso(existing.updated_at, row.updated_at) || existing.updated_at;

            const shouldUpdateCatalog = !existing.is_custom && row.updated_at &&
              (!existing.updated_at || String(row.updated_at) > String(existing.updated_at));

            const merged = shouldUpdateCatalog
              ? {
                  ...existing,
                  ...row,
                  is_custom: isCustom,
                  is_synced: isSynced,
                  is_bookmarked: isBookmarked,
                  bookmarked_at: bookmarkedAt,
                  last_viewed_at: lastViewedAt,
                  note,
                  note_updated_at: noteUpdatedAt,
                  updated_at: updatedAt
                }
              : {
                  ...existing,
                  is_custom: isCustom,
                  is_synced: isSynced,
                  is_bookmarked: isBookmarked,
                  bookmarked_at: bookmarkedAt,
                  last_viewed_at: lastViewedAt,
                  note,
                  note_updated_at: noteUpdatedAt,
                  updated_at: updatedAt
                };

            const updateCols = cols.filter((c) => c !== 'id');
            const setSql = updateCols.map((c) => `${c} = @${c}`).join(', ');
            const params = { id: existing.id };
            for (const c of updateCols) params[c] = merged[c];
            n += db.prepare(`UPDATE academy_courses SET ${setSql} WHERE id = @id`).run(params).changes;
          }
        }
      }
      stats.tables.academy_courses = n;
      stats.total += n;
    }

    // 3. academy_collections
    if (Array.isArray(payload.academy_collections) && academyTableExists(db, 'academy_collections')) {
      const cols = [...academyTableColumns(db, 'academy_collections')];
      let n = 0;
      for (const row of payload.academy_collections) {
        if (isReplace) {
          n += insertRow('academy_collections', cols, row, 'REPLACE').changes;
        } else {
          const existing = db.prepare('SELECT * FROM academy_collections WHERE id = ?').get(row.id);
          if (!existing) {
            n += insertRow('academy_collections', cols, row, 'IGNORE').changes;
          } else {
            const existingIds = safeParseJsonArray(existing.course_ids_json);
            const incomingIds = safeParseJsonArray(row.course_ids_json);
            const mergedSet = new Set(existingIds);
            for (const cid of incomingIds) mergedSet.add(cid);
            const mergedJson = JSON.stringify([...mergedSet]);
            const updatedAt = pickLaterIso(existing.updated_at, row.updated_at) || existing.updated_at;
            if (mergedJson !== existing.course_ids_json) {
              n += db.prepare(
                'UPDATE academy_collections SET course_ids_json = ?, updated_at = ? WHERE id = ?'
              ).run(mergedJson, updatedAt, existing.id).changes;
            }
          }
        }
      }
      stats.tables.academy_collections = n;
      stats.total += n;
    }

    // 4. academy_learning_paths
    if (Array.isArray(payload.academy_learning_paths) && academyTableExists(db, 'academy_learning_paths')) {
      const cols = [...academyTableColumns(db, 'academy_learning_paths')];
      let n = 0;
      for (const row of payload.academy_learning_paths) {
        n += insertRow('academy_learning_paths', cols, row, conflictMode).changes;
      }
      stats.tables.academy_learning_paths = n;
      stats.total += n;
    }

    // Helper to verify foreign key course_id exists
    const courseExistsStmt = academyTableExists(db, 'academy_courses')
      ? db.prepare('SELECT 1 FROM academy_courses WHERE id = ?')
      : null;
    const hasCourse = (courseId) => Boolean(courseExistsStmt && courseExistsStmt.get(courseId));

    // 5. academy_lesson_progress
    if (Array.isArray(payload.academy_lesson_progress) && academyTableExists(db, 'academy_lesson_progress')) {
      const cols = [...academyTableColumns(db, 'academy_lesson_progress')];
      let n = 0;
      for (const row of payload.academy_lesson_progress) {
        if (!hasCourse(row.course_id)) continue;
        const lessonId = Number(row.lesson_id);
        if (isReplace) {
          n += insertRow('academy_lesson_progress', cols, { ...row, lesson_id: lessonId }, 'REPLACE').changes;
        } else {
          const existing = db.prepare(
            'SELECT * FROM academy_lesson_progress WHERE course_id = ? AND lesson_id = ?'
          ).get(row.course_id, lessonId);
          if (!existing) {
            n += insertRow('academy_lesson_progress', cols, { ...row, lesson_id: lessonId }, 'IGNORE').changes;
          } else {
            const completed = (existing.completed || row.completed) ? 1 : 0;
            const completedAt = existing.completed_at || row.completed_at || null;
            const incomingIsNewer = row.last_watched_at &&
              (!existing.last_watched_at || String(row.last_watched_at) > String(existing.last_watched_at));
            const videoPositionSec = incomingIsNewer
              ? (Number(row.video_position_sec) || 0)
              : Math.max(Number(existing.video_position_sec) || 0, Number(row.video_position_sec) || 0);
            const videoDurationSec = Math.max(
              Number(existing.video_duration_sec) || 0,
              Number(row.video_duration_sec) || 0
            );
            const lastWatchedAt = pickLaterIso(existing.last_watched_at, row.last_watched_at);
            const updatedAt = pickLaterIso(existing.updated_at, row.updated_at) || existing.updated_at;
            n += db.prepare(`
              UPDATE academy_lesson_progress
              SET completed = ?, completed_at = ?, video_position_sec = ?,
                  video_duration_sec = ?, last_watched_at = ?, updated_at = ?
              WHERE course_id = ? AND lesson_id = ?
            `).run(
              completed,
              completedAt,
              videoPositionSec,
              videoDurationSec,
              lastWatchedAt,
              updatedAt,
              row.course_id,
              lessonId
            ).changes;
          }
        }
      }
      stats.tables.academy_lesson_progress = n;
      stats.total += n;
    }

    // 6. academy_course_links
    if (Array.isArray(payload.academy_course_links) && academyTableExists(db, 'academy_course_links')) {
      const cols = [...academyTableColumns(db, 'academy_course_links')].filter((c) => isReplace || c !== 'id');
      let n = 0;
      const findExistingLink = db.prepare(`
        SELECT id FROM academy_course_links
        WHERE course_id = ?
          AND COALESCE(lesson_id, -1) = COALESCE(?, -1)
          AND target_type = ?
          AND target_id = ?
          AND COALESCE(highlight_id, '') = COALESCE(?, '')
          AND relation = ?
      `);
      for (const row of payload.academy_course_links) {
        if (!hasCourse(row.course_id)) continue;
        const next = { ...row };
        if (next.target_type === 'book' && next.target_id != null) {
          next.target_id = resolveBookTargetId(next.target_id);
        }
        if (isReplace) {
          n += insertRow('academy_course_links', cols, next, 'REPLACE').changes;
        } else {
          const dup = findExistingLink.get(
            next.course_id,
            next.lesson_id ?? null,
            next.target_type,
            String(next.target_id),
            next.highlight_id ?? '',
            next.relation || 'related'
          );
          if (!dup) {
            n += insertRow('academy_course_links', cols, next, 'IGNORE').changes;
          }
        }
      }
      stats.tables.academy_course_links = n;
      stats.total += n;
    }
  });

  run();
  return stats;
}

function resolveBookIntelBackup(bookintel) {
  if (!bookintel) return null;
  if (typeof bookintel.exportData === 'function' && typeof bookintel.importData === 'function') {
    return bookintel;
  }
  if (typeof bookintel.service === 'function') {
    const svc = bookintel.service('backup');
    if (svc && typeof svc.exportData === 'function') return svc;
  }
  if (bookintel.services && bookintel.services.backup && typeof bookintel.services.backup.exportData === 'function') {
    return bookintel.services.backup;
  }
  if (bookintel.db || (bookintel.store && bookintel.store.db)) {
    const { createBookIntelBackup } = require('./bookintel/backup');
    return createBookIntelBackup({ store: bookintel.store, db: bookintel.db });
  }
  return null;
}

function writeFileAtomicSync(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
    throw err;
  }
}

function visitSessionTabLists(sessionObj, fn) {
  if (!sessionObj || typeof sessionObj !== 'object') return;
  const handleTabContainer = (container) => {
    if (!container || typeof container !== 'object') return;
    if (Array.isArray(container.tabs)) {
      for (const tab of container.tabs) {
        if (tab && typeof tab === 'object') fn(tab);
      }
    }
    if (Array.isArray(container.recent)) {
      for (const entry of container.recent) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.tab && typeof entry.tab === 'object') fn(entry.tab);
        else fn(entry);
      }
    }
  };
  handleTabContainer(sessionObj);
  if (Array.isArray(sessionObj.workspaces)) {
    for (const ws of sessionObj.workspaces) {
      if (!ws || typeof ws !== 'object') continue;
      handleTabContainer(ws);
      handleTabContainer(ws.tabState);
    }
  }
}

function remapBookIdValue(rawId, idMap, expectedType = null) {
  if (rawId == null) return null;
  let mapped = idMap.get(rawId);
  if (mapped === undefined) mapped = idMap.get(String(rawId));
  if (mapped === undefined && !Number.isNaN(Number(rawId))) mapped = idMap.get(Number(rawId));
  if (mapped === undefined) return undefined;
  if (expectedType === 'number') return Number(mapped);
  if (expectedType === 'string') return String(mapped);
  return typeof rawId === 'number' ? Number(mapped) : String(mapped);
}

function remapSessionForExport(sessionObj, { bookStableIdMap, pathToBookInfo, stableIdToBookInfo }) {
  const cloned = JSON.parse(JSON.stringify(sessionObj));

  const mapLastActive = (container) => {
    if (!container || container.lastActiveBookId == null) return;
    const mapped = remapBookIdValue(container.lastActiveBookId, bookStableIdMap, 'string');
    if (mapped !== undefined) {
      container._lastActiveBookIdType = typeof container.lastActiveBookId;
      container.lastActiveBookId = mapped;
    }
  };

  mapLastActive(cloned);
  if (Array.isArray(cloned.workspaces)) {
    for (const ws of cloned.workspaces) mapLastActive(ws);
  }

  visitSessionTabLists(cloned, (tab) => {
    let resolvedStableId = null;
    if (tab.bookId != null) {
      const mapped = remapBookIdValue(tab.bookId, bookStableIdMap, 'string');
      if (mapped !== undefined) {
        tab._bookIdType = typeof tab.bookId;
        tab.bookId = mapped;
        resolvedStableId = mapped;
      }
    }
    if (typeof tab.filePath === 'string' && tab.filePath.length > 0) {
      const pathInfo = pathToBookInfo.get(tab.filePath);
      if (pathInfo) {
        tab._filePathBookStableId = pathInfo.stableId;
        tab._filePathRole = pathInfo.role;
        tab.filePath = pathInfo.archivePath || pathInfo.stableId;
      } else if (resolvedStableId && stableIdToBookInfo.has(resolvedStableId)) {
        const info = stableIdToBookInfo.get(resolvedStableId);
        tab._filePathBookStableId = resolvedStableId;
        tab._filePathRole = 'book';
        tab.filePath = info.archiveFilePath || resolvedStableId;
      }
    }
  });

  return cloned;
}

function remapSessionForRestore(sessionObj, { restoredBookByStableId, archivePathToDestPath }) {
  const cloned = JSON.parse(JSON.stringify(sessionObj));

  const restoreLastActive = (container) => {
    if (!container || container.lastActiveBookId == null) return;
    const stableId = String(container.lastActiveBookId);
    if (restoredBookByStableId.has(stableId)) {
      const info = restoredBookByStableId.get(stableId);
      container.lastActiveBookId = container._lastActiveBookIdType === 'number'
        ? Number(info.id)
        : String(info.id);
    } else if (stableId.startsWith('book_')) {
      container.lastActiveBookId = null;
    }
    delete container._lastActiveBookIdType;
  };

  restoreLastActive(cloned);
  if (Array.isArray(cloned.workspaces)) {
    for (const ws of cloned.workspaces) restoreLastActive(ws);
  }

  visitSessionTabLists(cloned, (tab) => {
    const stableIdFromBook = typeof tab.bookId === 'string' && restoredBookByStableId.has(tab.bookId)
      ? tab.bookId
      : null;
    const stableIdFromPath = typeof tab._filePathBookStableId === 'string' && restoredBookByStableId.has(tab._filePathBookStableId)
      ? tab._filePathBookStableId
      : null;

    if (stableIdFromBook) {
      const info = restoredBookByStableId.get(stableIdFromBook);
      tab.bookId = tab._bookIdType === 'number' ? Number(info.id) : String(info.id);
    } else if (typeof tab.bookId === 'string' && tab.bookId.startsWith('book_')) {
      tab.bookId = null;
    }
    delete tab._bookIdType;

    if (tab.filePath != null) {
      let nextPath = null;
      const targetStable = stableIdFromPath || stableIdFromBook;
      if (targetStable && restoredBookByStableId.has(targetStable)) {
        const info = restoredBookByStableId.get(targetStable);
        if (tab._filePathRole === 'paginated') nextPath = info.paginatedPath;
        else if (tab._filePathRole === 'offline-copy') nextPath = info.offlineCopyPath || info.path;
        else nextPath = info.path;
      } else if (typeof tab.filePath === 'string' && archivePathToDestPath.has(tab.filePath)) {
        nextPath = archivePathToDestPath.get(tab.filePath);
      }
      if (nextPath) {
        tab.filePath = nextPath;
      } else if (tab._filePathBookStableId || (typeof tab.filePath === 'string' && (tab.filePath.startsWith('files/') || tab.filePath.startsWith('paginated/') || tab.filePath.startsWith('offline/')))) {
        tab.filePath = null;
      }
    }
    delete tab._filePathBookStableId;
    delete tab._filePathRole;
  });

  return cloned;
}

function remapWorkspaceSnapshotsBookIds(payload, bookIdMap, restoredBookById = null) {
  if (!payload || typeof payload !== 'object') return payload;
  if (!Array.isArray(payload.workspace_snapshots) || payload.workspace_snapshots.length === 0) {
    return payload;
  }
  const cloned = {
    ...payload,
    workspace_snapshots: payload.workspace_snapshots.map((snap) => {
      if (!snap || typeof snap.state_json !== 'string') return snap;
      try {
        const parsed = JSON.parse(snap.state_json);
        if (parsed.lastActiveBookId != null) {
          const mappedActive = remapBookIdValue(parsed.lastActiveBookId, bookIdMap);
          if (mappedActive !== undefined) parsed.lastActiveBookId = mappedActive;
        }
        if (Array.isArray(parsed.workspaces)) {
          for (const ws of parsed.workspaces) {
            if (ws && ws.lastActiveBookId != null) {
              const mappedWs = remapBookIdValue(ws.lastActiveBookId, bookIdMap);
              if (mappedWs !== undefined) ws.lastActiveBookId = mappedWs;
            }
          }
        }
        visitSessionTabLists(parsed, (tab) => {
          if (tab.bookId != null) {
            const mapped = remapBookIdValue(tab.bookId, bookIdMap);
            if (mapped !== undefined) {
              tab.bookId = mapped;
              if (restoredBookById && restoredBookById.has(Number(mapped)) && typeof tab.filePath === 'string') {
                const info = restoredBookById.get(Number(mapped));
                if (info && info.path) tab.filePath = info.path;
              }
            }
          }
        });
        return { ...snap, state_json: JSON.stringify(parsed) };
      } catch (_) {
        return snap;
      }
    })
  };
  return cloned;
}

function remapBookIntelBookIds(payload, bookIdMap) {
  if (!payload || typeof payload !== 'object' || !payload.rows || typeof payload.rows !== 'object') {
    return payload;
  }
  const rows = { ...payload.rows };
  if (Array.isArray(rows.bi_documents)) {
    rows.bi_documents = rows.bi_documents.map((doc) => {
      if (!doc || doc.book_id == null) return doc;
      const mapped = remapBookIdValue(doc.book_id, bookIdMap, 'number');
      return mapped !== undefined ? { ...doc, book_id: mapped } : doc;
    });
  }
  if (Array.isArray(rows.bi_reading_events)) {
    rows.bi_reading_events = rows.bi_reading_events.map((evt) => {
      if (!evt || evt.book_id == null) return evt;
      const mapped = remapBookIdValue(evt.book_id, bookIdMap, 'number');
      return mapped !== undefined ? { ...evt, book_id: mapped } : evt;
    });
  }
  return { ...payload, rows };
}

/**
 * Summarize current library state for display in backup UI.
 * @param {object} params
 * @param {object} params.store
 * @param {string} params.booksDir
 * @param {string} params.offlineDir
 * @returns {object}
 */
function getLibrarySummary({ store, booksDir, offlineDir }) {
  const books = store.listAll({ sort: 'created_at' });
  const folders = store.listFolders();
  const rootFolders = store.listRootFolders();
  const totals = store.totals();

  let localBooksCount = 0;
  let cloudBooksCount = 0;
  let offlineCopiesCount = 0;
  let estimatedBytes = 0;

  for (const b of books) {
    const isCloud = b.origin === 'remote' || b.source === 'remote';
    if (isCloud) {
      cloudBooksCount++;
      if (b.offline_state === 'complete' && b.offline_copy_path) {
        offlineCopiesCount++;
        if (b.offline_copy_bytes) estimatedBytes += b.offline_copy_bytes;
      }
    } else {
      localBooksCount++;
      if (b.size_bytes) estimatedBytes += b.size_bytes;
    }
  }

  // Count tags, bookmarks, history
  let totalBookmarks = 0;
  let totalNotes = 0;
  let totalHistory = 0;
  for (const b of books) {
    try {
      totalBookmarks += store.listBookmarks(b.id).length;
      totalNotes += store.listNotes(b.id).length;
      totalHistory += store.listReadingHistory(b.id, 1000).length;
    } catch (_) {}
  }

  return {
    totalBooks: books.length,
    localBooksCount,
    cloudBooksCount,
    offlineCopiesCount,
    categoriesCount: folders.filter((f) => f.kind === 'collection').length,
    folderLinksCount: rootFolders.length,
    bookmarksCount: totalBookmarks,
    notesCount: totalNotes,
    historyCount: totalHistory,
    totalBytes: totals.bytes || 0,
    estimatedBackupBytes: estimatedBytes
  };
}

/**
 * Create a portable .flipbookbackup archive.
 * @param {object} params
 * @param {object} params.store
 * @param {string} params.booksDir
 * @param {string} params.offlineDir
 * @param {string} params.outputPath
 * @param {object} [params.options]
 * @param {function} [params.onProgress]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<object>}
 */
async function createBackup({
  store,
  booksDir,
  offlineDir,
  paginatedDir = null,
  sessionDir = null,
  journalsDir = null,
  paper = null,
  learn = null,
  bookintel = null,
  settings = null,
  outputPath,
  options = {},
  onProgress = () => {},
  signal = null
}) {
  const checkAbort = () => {
    if (signal && signal.aborted) {
      const err = new Error('Backup operation cancelled');
      err.name = 'AbortError';
      throw err;
    }
  };

  checkAbort();
  onProgress({ phase: 'scanning', percent: 5, currentItem: 'Scanning library data…' });

  // Default all inclusions to true unless explicitly turned off
  const opts = {
    includeAll: options.includeAll !== false,
    includeBooks: options.includeBooks !== false,
    includeLocalFiles: options.includeLocalFiles !== false,
    includeCloudLinks: options.includeCloudLinks !== false,
    includeCloudFolders: options.includeCloudFolders !== false,
    includeOfflineCopies: options.includeOfflineCopies !== false,
    includeCategories: options.includeCategories !== false,
    includeFolderLinks: options.includeFolderLinks !== false,
    includeTags: options.includeTags !== false,
    includeBookmarks: options.includeBookmarks !== false,
    includeReadingProgress: options.includeReadingProgress !== false,
    includeReadingHistory: options.includeReadingHistory !== false,
    includePreferences: options.includePreferences !== false,
    includeCovers: options.includeCovers !== false,
    includeMetadata: options.includeMetadata !== false,
    includeNotes: options.includeNotes !== false,
    includeAnnotations: options.includeAnnotations !== false,
    includePapers: options.includePapers !== false,
    includeLearn: options.includeLearn !== false,
    includeAcademy: options.includeAcademy !== false,
    includePaginated: options.includePaginated !== false,
    includeWorkspace: options.includeWorkspace !== false,
    includeBookIntel: options.includeBookIntel !== false,
    includeJournals: options.includeJournals !== false,
    includeSubsystems: options.includeSubsystems !== false,
    bookIds: Array.isArray(options.bookIds) ? options.bookIds.map(Number) : null,
    folderIds: Array.isArray(options.folderIds) ? options.folderIds.map(Number) : null,
    collectionIds: Array.isArray(options.collectionIds) ? options.collectionIds.map(String) : null,
    preferences: options.preferences || null
  };

  const rawData = store.exportAllData();
  const rawBooks = rawData.books || [];
  const rawFolders = rawData.folders || [];
  const rawTags = rawData.tags || [];
  const rawBookTags = rawData.bookTags || [];
  const rawBookmarks = rawData.bookmarks || [];
  const rawNotes = rawData.notes || [];
  const rawAnnotations = rawData.annotations || [];
  const rawHistory = rawData.readingHistory || [];
  const rawState = rawData.libraryState || [];

  const zip = new AdmZip();
  const checksums = {};
  const manifestFiles = [];
  const warnings = [];

  // Stable ID mapping
  const bookStableIdMap = new Map(); // book.id -> stableId
  const folderStableIdMap = new Map(); // folder.id -> stableId
  const pathToBookInfo = new Map(); // original path -> { stableId, archivePath, role }
  const stableIdToBookInfo = new Map(); // stableId -> { archiveFilePath, archivePaginatedPath, archiveOfflinePath }

  for (const f of rawFolders) {
    folderStableIdMap.set(f.id, generateStableId('folder'));
  }
  for (const b of rawBooks) {
    bookStableIdMap.set(b.id, generateStableId('book'));
  }

  // Filter books according to options (selective bookIds / folderIds / cloud links)
  const bookIdFilter = opts.bookIds ? new Set(opts.bookIds) : null;
  const folderIdFilter = opts.folderIds ? new Set(opts.folderIds) : null;
  const selectedBooks = !opts.includeBooks
    ? []
    : rawBooks.filter((b) => {
        const isCloud = b.origin === 'remote' || b.source === 'remote';
        if (isCloud && !opts.includeCloudLinks) return false;
        if (bookIdFilter && !bookIdFilter.has(Number(b.id))) return false;
        if (folderIdFilter && (!b.folder_id || !folderIdFilter.has(Number(b.folder_id)))) return false;
        return true;
      });

  // Track content hashes for file deduplication within the backup archive
  const contentHashToArchivePath = new Map();

  const totalSteps = selectedBooks.length + 3;
  let currentStep = 0;

  // Package files for each selected book
  const exportedBooks = [];
  for (const b of selectedBooks) {
    checkAbort();
    currentStep++;
    const progressPercent = Math.min(85, Math.round((currentStep / totalSteps) * 80) + 5);
    onProgress({
      phase: 'packaging_files',
      percent: progressPercent,
      currentItem: b.title || 'Book',
      totalItems: selectedBooks.length,
      processedItems: currentStep
    });

    const isCloud = b.origin === 'remote' || b.source === 'remote';
    const stableId = bookStableIdMap.get(b.id);
    let archiveFilePath = null;
    let archiveCoverPath = null;
    let archiveOfflinePath = null;
    let archivePaginatedPath = null;
    let contentSha256 = null;
    let fileStatus = 'ok';

    // 1. Local PDF / Book file
    if (!isCloud) {
      if (opts.includeLocalFiles) {
        if (b.path && fs.existsSync(b.path)) {
          try {
            const fileBuf = fs.readFileSync(b.path);
            const sha256 = computeBufferSha256(fileBuf);
            contentSha256 = sha256;
            const base = path.basename(b.path);

            if (contentHashToArchivePath.has(sha256)) {
              archiveFilePath = contentHashToArchivePath.get(sha256);
            } else {
              archiveFilePath = `files/${stableId}/${base}`;
              zip.addFile(archiveFilePath, fileBuf);
              checksums[archiveFilePath] = sha256;
              contentHashToArchivePath.set(sha256, archiveFilePath);

              manifestFiles.push({
                archivePath: archiveFilePath,
                originalFileName: base,
                sizeBytes: fileBuf.length,
                sha256,
                role: 'book',
                bookStableId: stableId
              });
            }
          } catch (err) {
            fileStatus = 'inaccessible';
            warnings.push(`File inaccessible at ${b.path}: ${err.message}`);
          }
        } else {
          fileStatus = 'missing';
          warnings.push(`File missing on disk at ${b.path}`);
        }
      } else {
        fileStatus = 'omitted_by_user';
      }
    }

    // 2. Cover image
    if (opts.includeCovers && b.cover_path && fs.existsSync(b.cover_path)) {
      try {
        const coverBuf = fs.readFileSync(b.cover_path);
        const coverSha256 = computeBufferSha256(coverBuf);
        archiveCoverPath = `covers/${stableId}.png`;
        zip.addFile(archiveCoverPath, coverBuf);
        checksums[archiveCoverPath] = coverSha256;

        manifestFiles.push({
          archivePath: archiveCoverPath,
          originalFileName: `${stableId}.png`,
          sizeBytes: coverBuf.length,
          sha256: coverSha256,
          role: 'cover',
          bookStableId: stableId
        });
      } catch (err) {
        warnings.push(`Cover inaccessible at ${b.cover_path}: ${err.message}`);
      }
    }

    // 3. Offline copy of cloud book
    if (isCloud && opts.includeOfflineCopies && b.offline_copy_path && fs.existsSync(b.offline_copy_path)) {
      try {
        const offBuf = fs.readFileSync(b.offline_copy_path);
        const offSha256 = computeBufferSha256(offBuf);
        const ext = path.extname(b.offline_copy_path).toLowerCase() || '.pdf';
        archiveOfflinePath = `offline/${stableId}${ext}`;
        zip.addFile(archiveOfflinePath, offBuf);
        checksums[archiveOfflinePath] = offSha256;

        manifestFiles.push({
          archivePath: archiveOfflinePath,
          originalFileName: path.basename(b.offline_copy_path),
          sizeBytes: offBuf.length,
          sha256: offSha256,
          role: 'offline-copy',
          bookStableId: stableId
        });
      } catch (err) {
        warnings.push(`Offline copy inaccessible at ${b.offline_copy_path}: ${err.message}`);
      }
    }

    // 4. Paginated PDF file
    const allowPaginated = opts.includePaginated && (isCloud ? opts.includeOfflineCopies : opts.includeLocalFiles);
    if (allowPaginated && b.paginated_path) {
      if (fs.existsSync(b.paginated_path)) {
        try {
          const pagBuf = fs.readFileSync(b.paginated_path);
          const pagSha256 = computeBufferSha256(pagBuf);
          const pagBase = path.basename(b.paginated_path);
          archivePaginatedPath = `paginated/${stableId}/${pagBase}`;
          zip.addFile(archivePaginatedPath, pagBuf);
          checksums[archivePaginatedPath] = pagSha256;

          manifestFiles.push({
            archivePath: archivePaginatedPath,
            originalFileName: pagBase,
            sizeBytes: pagBuf.length,
            sha256: pagSha256,
            role: 'paginated',
            bookStableId: stableId
          });
        } catch (err) {
          warnings.push(`Paginated file inaccessible at ${b.paginated_path}: ${err.message}`);
        }
      } else {
        warnings.push(`Paginated file missing on disk at ${b.paginated_path}`);
      }
    }

    if (b.path) {
      pathToBookInfo.set(b.path, { stableId, archivePath: archiveFilePath, role: 'book' });
    }
    if (b.paginated_path) {
      pathToBookInfo.set(b.paginated_path, { stableId, archivePath: archivePaginatedPath, role: 'paginated' });
    }
    if (b.offline_copy_path) {
      pathToBookInfo.set(b.offline_copy_path, { stableId, archivePath: archiveOfflinePath, role: 'offline-copy' });
    }
    stableIdToBookInfo.set(stableId, {
      archiveFilePath,
      archivePaginatedPath,
      archiveOfflinePath
    });

    // Prepare exported book record with relative archive paths and portable identifiers
    exportedBooks.push({
      stableId,
      originalId: b.id,
      title: b.title,
      author: b.author,
      originalPath: b.path,
      archiveFilePath,
      archiveCoverPath,
      archiveOfflinePath,
      archivePaginatedPath,
      fileStatus,
      pageCount: b.page_count,
      sizeBytes: b.size_bytes,
      contentSha256,
      createdAt: b.created_at,
      modifiedAt: b.modified_at || null,
      lastOpenedAt: opts.includeReadingProgress ? b.last_opened_at : null,
      lastPage: opts.includeReadingProgress ? b.last_page : null,
      folderStableId: b.folder_id ? folderStableIdMap.get(b.folder_id) || null : null,
      format: b.format || 'pdf',
      paginatedPath: b.paginated_path || null,
      paginatedAt: b.paginated_at || null,
      paginatedFormat: b.paginated_format || null,
      seriesIndex: b.series_index,
      publisher: opts.includeMetadata ? b.publisher : null,
      publishedAt: opts.includeMetadata ? b.published_at : null,
      description: opts.includeMetadata ? b.description : null,
      isFavorite: b.is_favorite || 0,
      shelf: b.shelf ?? null,
      genre: opts.includeMetadata ? b.genre : null,
      subject: opts.includeMetadata ? (b.subject ?? null) : null,
      category: opts.includeMetadata ? (b.category ?? null) : null,
      subcategory: opts.includeMetadata ? (b.subcategory ?? null) : null,
      subSubcategory: opts.includeMetadata ? (b.sub_subcategory ?? null) : null,
      source: b.source,
      origin: b.origin,
      // Cloud parameters: stripped of any authentication/secrets
      remoteUrl: isCloud ? b.remote_url : null,
      remoteId: isCloud ? b.remote_id : null,
      remoteProvider: isCloud ? b.remote_provider : null,
      remoteEtag: isCloud ? b.remote_etag : null,
      storageStatus: isCloud ? (archiveOfflinePath ? 'offline' : 'online-only') : (archiveFilePath ? 'offline' : fileStatus),
      offlineCopyBytes: archiveOfflinePath ? b.offline_copy_bytes : null,
      offlineValidator: archiveOfflinePath ? b.offline_validator : null,
      offlineState: archiveOfflinePath ? 'complete' : 'none',
      offlineError: b.offline_error
    });
  }

  checkAbort();
  onProgress({ phase: 'packaging_database', percent: 85, currentItem: 'Packaging database and preferences…' });

  // Export folders
  const includedFolderIds = folderIdFilter
    ? (() => {
        const ids = new Set(folderIdFilter);
        const folderById = new Map(rawFolders.map((f) => [f.id, f]));
        for (const id of [...ids]) {
          let cur = folderById.get(id);
          while (cur && cur.parent_id != null && !ids.has(cur.parent_id)) {
            ids.add(cur.parent_id);
            cur = folderById.get(cur.parent_id);
          }
        }
        return ids;
      })()
    : null;

  const exportedFolders = (opts.includeCategories ? rawFolders : [])
    .filter((f) => {
      if (f.kind === 'cloud' && !opts.includeCloudFolders) return false;
      if (f.kind === 'local' && !opts.includeFolderLinks) return false;
      if (includedFolderIds && !includedFolderIds.has(Number(f.id))) return false;
      return true;
    })
    .map((f) => ({
      stableId: folderStableIdMap.get(f.id),
      originalId: f.id,
      name: f.name,
      parentStableId: f.parent_id ? folderStableIdMap.get(f.parent_id) || null : null,
      kind: f.kind || 'collection',
      originalPath: f.path,
      // Security-scoped bookmarks are machine-specific and not portable across different Macs
      bookmark: null,
      provider: f.provider,
      remoteId: f.remote_id,
      addedAt: f.added_at,
      lastOpenedAt: f.last_opened_at
    }));

  // Export tags and tag associations
  const selectedBookIds = new Set(selectedBooks.map((b) => b.id));
  const exportedTags = opts.includeTags ? rawTags : [];
  const exportedBookTags = opts.includeTags
    ? rawBookTags
        .filter((bt) => selectedBookIds.has(bt.book_id))
        .map((bt) => ({
          bookStableId: bookStableIdMap.get(bt.book_id),
          tagName: rawTags.find((t) => t.id === bt.tag_id)?.name || null
        }))
        .filter((bt) => bt.bookStableId && bt.tagName)
    : [];

  // Export bookmarks
  const exportedBookmarks = opts.includeBookmarks
    ? rawBookmarks
        .filter((bm) => selectedBookIds.has(bm.book_id))
        .map((bm) => ({
          bookStableId: bookStableIdMap.get(bm.book_id),
          page: bm.page,
          label: bm.label,
          createdAt: bm.created_at
        }))
        .filter((bm) => bm.bookStableId)
    : [];

  // Export notes
  const exportedNotes = opts.includeNotes
    ? rawNotes
        .filter((n) => selectedBookIds.has(n.book_id))
        .map((n) => ({
          bookStableId: bookStableIdMap.get(n.book_id),
          page: n.page,
          content: n.content,
          createdAt: n.created_at
        }))
        .filter((n) => n.bookStableId)
    : [];

  // Export annotations
  const exportedAnnotations = opts.includeAnnotations
    ? rawAnnotations
        .filter((a) => selectedBookIds.has(a.book_id))
        .map((a) => ({
          bookStableId: bookStableIdMap.get(a.book_id),
          page: a.page,
          type: a.type,
          dataJson: a.data_json,
          createdAt: a.created_at
        }))
        .filter((a) => a.bookStableId)
    : [];

  // Export reading history
  const exportedHistory = opts.includeReadingHistory
    ? rawHistory
        .filter((h) => selectedBookIds.has(h.book_id))
        .map((h) => ({
          bookStableId: bookStableIdMap.get(h.book_id),
          page: h.page,
          sessionStartedAt: h.session_started_at,
          recordedAt: h.recorded_at
        }))
        .filter((h) => h.bookStableId)
    : [];

  // Journals travel as documents, not as rows: each one is a single JSON file
  // owned by the journal store, so a backup copies the file rather than
  // re-serialising pages through a second writer that could disagree with it.
  const journalEntries = [];
  if (journalsDir && opts.includeJournals) {
    try {
      for (const name of fs.readdirSync(journalsDir)) {
        if (!name.endsWith('.json') || name === 'index.json') continue;
        const from = path.join(journalsDir, name);
        const buf = fs.readFileSync(from);
        const entryName = `journals/${name}`;
        zip.addFile(entryName, buf);
        checksums[entryName] = computeBufferSha256(buf);
        manifestFiles.push(entryName);
        journalEntries.push({ entry: entryName, name });
      }
    } catch (err) {
      // A missing journals directory means no journals, not a failed backup.
      if (err.code !== 'ENOENT') warnings.push('Journals could not be packaged: ' + err.message);
    }
  }

  // Paper textures. The rows carry the licence and the credit line; the files
  // are stored beside them, so a restore on a new machine can paint every page
  // exactly as it was printed. A texture whose file has gone missing is skipped
  // with a warning rather than failing the whole archive.
  const paperCounts = { entries: 0, files: 0, bytes: 0 };
  if (paper && opts.includePapers) {
    let exported = null;
    try {
      exported = paper.exportForBackup();
    } catch (err) {
      warnings.push('Paper textures could not be packaged: ' + err.message);
    }
    if (exported) {
      for (const file of exported.files) {
        if (!file.exists) {
          warnings.push(`Paper texture ${file.texture.name} is missing its file; it will not be in this backup.`);
          continue;
        }
        try {
          const buf = fs.readFileSync(file.path);
          zip.addFile(file.archivePath, buf);
          checksums[file.archivePath] = computeBufferSha256(buf);
          manifestFiles.push({ role: file.kind === 'thumb' ? 'paper-thumb' : 'paper-texture', path: file.archivePath, bytes: buf.length });
          paperCounts.files += 1;
          paperCounts.bytes += buf.length;
        } catch (err) {
          warnings.push(`Paper texture ${file.texture.name} could not be read: ${err.message}`);
        }
      }
      paperCounts.entries = exported.count;
      const paperBuf = Buffer.from(JSON.stringify(exported.data, null, 2), 'utf8');
      zip.addFile('data/paper.json', paperBuf);
      checksums['data/paper.json'] = computeBufferSha256(paperBuf);
    }
  }

  // Library JSON payload
  const libraryPayload = {
    books: exportedBooks,
    folders: exportedFolders,
    tags: exportedTags,
    bookTags: exportedBookTags,
    bookmarks: exportedBookmarks,
    notes: exportedNotes,
    annotations: exportedAnnotations,
    readingHistory: exportedHistory,
    libraryState: rawState
  };

  const libraryBuf = Buffer.from(JSON.stringify(libraryPayload, null, 2), 'utf8');
  zip.addFile('data/library.json', libraryBuf);
  checksums['data/library.json'] = computeBufferSha256(libraryBuf);

  // Learn payload. The bundle is the same versioned shape the standalone
  // export writes; only the book keys change, from content keys to this
  // archive's stable ids, so a restore can remap them to the new rows.
  let learnCounts = { categories: 0, folders: 0, courses: 0, courseBooks: 0 };
  if (learn && opts.includeLearn) {
    try {
      const bundle = learn.exportForBackup(bookStableIdMap, 'all');
      const learnBuf = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
      zip.addFile('data/learn.json', learnBuf);
      checksums['data/learn.json'] = computeBufferSha256(learnBuf);
      learnCounts = {
        categories: (bundle.data.categories || []).length,
        folders: (bundle.data.folders || []).length,
        courses: (bundle.data.courses || []).length,
        courseBooks: (bundle.data.courses || []).reduce((n, c) => n + (c.books || []).length, 0)
      };
    } catch (err) {
      warnings.push('Learn data could not be packaged: ' + err.message);
    }
  }

  // Preferences payload (auto-read from settingsService when not explicitly passed)
  let preferencesPayload = {};
  if (opts.includePreferences) {
    if (opts.preferences && typeof opts.preferences === 'object') {
      preferencesPayload = opts.preferences;
    } else if (settings && typeof settings.exportSettings === 'function') {
      try {
        preferencesPayload = settings.exportSettings();
      } catch (err) {
        warnings.push('Settings could not be exported: ' + err.message);
      }
    }
  }
  const prefBuf = Buffer.from(JSON.stringify(preferencesPayload, null, 2), 'utf8');
  zip.addFile('data/preferences.json', prefBuf);
  checksums['data/preferences.json'] = computeBufferSha256(prefBuf);

  // Workspace & research tables (collections, collection_folders, collection_items,
  // document_links, page_visits, research_notes, research_note_refs, workspace_snapshots, workspace_events)
  let workspaceTablesCounts = {
    collections: 0,
    collectionFolders: 0,
    collectionItems: 0,
    documentLinks: 0,
    pageVisits: 0,
    researchNotes: 0,
    researchNoteRefs: 0,
    workspaceSnapshots: 0,
    workspaceEvents: 0
  };
  if (opts.includeWorkspace && typeof store.exportWorkspaceTables === 'function') {
    try {
      const wtPayload = store.exportWorkspaceTables();
      if (wtPayload && typeof wtPayload === 'object') {
        if (opts.collectionIds && Array.isArray(wtPayload.research_collections)) {
          const colFilter = new Set(opts.collectionIds);
          wtPayload.research_collections = wtPayload.research_collections.filter((c) => colFilter.has(String(c.id)));
          if (Array.isArray(wtPayload.collection_items)) {
            wtPayload.collection_items = wtPayload.collection_items.filter((ci) => colFilter.has(String(ci.collection_id)));
          }
        }
        // Bundle research_collections.cover_path images if present
        if (opts.includeCovers && Array.isArray(wtPayload.research_collections)) {
          wtPayload.research_collections = wtPayload.research_collections.map((col) => {
            if (!col || !col.cover_path || !fs.existsSync(col.cover_path)) return col;
            try {
              const cBuf = fs.readFileSync(col.cover_path);
              const cSha = computeBufferSha256(cBuf);
              const ext = path.extname(col.cover_path) || '.png';
              const entryName = `collection-covers/${col.id}${ext}`;
              zip.addFile(entryName, cBuf);
              checksums[entryName] = cSha;
              manifestFiles.push({
                archivePath: entryName,
                originalFileName: path.basename(col.cover_path),
                sizeBytes: cBuf.length,
                sha256: cSha,
                role: 'collection-cover'
              });
              return { ...col, archiveCoverPath: entryName };
            } catch (_) {
              return col;
            }
          });
        }
        const wtBuf = Buffer.from(JSON.stringify(wtPayload, null, 2), 'utf8');
        zip.addFile('data/workspace-tables.json', wtBuf);
        checksums['data/workspace-tables.json'] = computeBufferSha256(wtBuf);
        workspaceTablesCounts = {
          collections: (wtPayload.research_collections || wtPayload.collections || []).length,
          collectionFolders: (wtPayload.collection_folders || []).length,
          collectionItems: (wtPayload.collection_items || []).length,
          documentLinks: (wtPayload.document_links || []).length,
          pageVisits: (wtPayload.page_visits || []).length,
          researchNotes: (wtPayload.research_notes || []).length,
          researchNoteRefs: (wtPayload.research_note_refs || []).length,
          workspaceSnapshots: (wtPayload.workspace_snapshots || []).length,
          workspaceEvents: (wtPayload.workspace_events || []).length
        };
      }
    } catch (err) {
      warnings.push('Workspace tables could not be packaged: ' + err.message);
    }
  }

  // Extended core & subsystem tables (categories, book_assets, paper_meta,
  // publication_meta, book_page_texts, b5_*, reading_*, cloud_*, ki_*, academy_*)
  let extendedTablesCount = 0;
  let academyCounts = { courses: 0, collections: 0, learningPaths: 0, lessonProgress: 0, courseLinks: 0 };
  try {
    let extPayload = null;
    if (typeof store.exportExtendedTables === 'function') {
      extPayload = store.exportExtendedTables({
        bookIds: selectedBooks.map((b) => b.id),
        includeSubsystems: opts.includeSubsystems,
        includeCloudLinks: opts.includeCloudLinks
      });
    }
    if (opts.includeSubsystems && opts.includeAcademy) {
      const storeDb = resolveStoreDb(store);
      if (storeDb) {
        const academyPayload = exportAcademyTables(storeDb, {
          bookIds: selectedBooks.map((b) => b.id),
          filterLinksByBookIds: Boolean(opts.bookIds || opts.folderIds || opts.collectionIds)
        });
        extPayload = { ...(extPayload || {}), ...academyPayload };
        academyCounts = {
          courses: academyPayload.academy_courses.length,
          collections: academyPayload.academy_collections.length,
          learningPaths: academyPayload.academy_learning_paths.length,
          lessonProgress: academyPayload.academy_lesson_progress.length,
          courseLinks: academyPayload.academy_course_links.length
        };
      }
    }
    if (extPayload && typeof extPayload === 'object') {
      const extBuf = Buffer.from(JSON.stringify(extPayload, null, 2), 'utf8');
      zip.addFile('data/extended-tables.json', extBuf);
      checksums['data/extended-tables.json'] = computeBufferSha256(extBuf);
      extendedTablesCount = Object.values(extPayload).reduce(
        (acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0),
        0
      );
    }
  } catch (err) {
    warnings.push('Extended tables could not be packaged: ' + err.message);
  }

  // Live workspace session (workspace.json and workspace.prev.json)
  let sessionFilesCount = 0;
  if (opts.includeWorkspace && sessionDir) {
    for (const fileName of ['workspace.json', 'workspace.prev.json']) {
      const srcPath = path.join(sessionDir, fileName);
      if (!fs.existsSync(srcPath)) continue;
      try {
        const rawText = fs.readFileSync(srcPath, 'utf8');
        const parsed = JSON.parse(rawText);
        const remapped = remapSessionForExport(parsed, {
          bookStableIdMap,
          pathToBookInfo,
          stableIdToBookInfo
        });
        const buf = Buffer.from(JSON.stringify(remapped, null, 2), 'utf8');
        const entryName = `session/${fileName}`;
        zip.addFile(entryName, buf);
        checksums[entryName] = computeBufferSha256(buf);
        manifestFiles.push({
          archivePath: entryName,
          originalFileName: fileName,
          sizeBytes: buf.length,
          sha256: checksums[entryName],
          role: 'session'
        });
        sessionFilesCount++;
      } catch (err) {
        warnings.push(`Workspace session ${fileName} could not be packaged: ${err.message}`);
      }
    }
  }

  // BookIntel (bi_* tables including bi_citations and bi_metadata_sources)
  let bookIntelCounts = { rows: 0, citations: 0, metadataSources: 0, documents: 0 };
  if (opts.includeBookIntel && bookintel) {
    const biBackup = resolveBookIntelBackup(bookintel);
    if (biBackup) {
      try {
        const biPayload = biBackup.exportData();
        if (biPayload && typeof biPayload === 'object') {
          const biBuf = Buffer.from(JSON.stringify(biPayload, null, 2), 'utf8');
          zip.addFile('data/bookintel.json', biBuf);
          checksums['data/bookintel.json'] = computeBufferSha256(biBuf);
          const countsObj = biPayload.counts || {};
          const totalRows = Object.values(countsObj).reduce((acc, n) => acc + (Number(n) || 0), 0);
          bookIntelCounts = {
            rows: totalRows,
            citations: Number(countsObj.bi_citations || 0),
            metadataSources: Number(countsObj.bi_metadata_sources || 0),
            documents: Number(countsObj.bi_documents || 0)
          };
        }
      } catch (err) {
        warnings.push('BookIntel data could not be packaged: ' + err.message);
      }
    }
  }

  // Checksums JSON
  const checksumsBuf = Buffer.from(JSON.stringify(checksums, null, 2), 'utf8');
  zip.addFile('checksums.json', checksumsBuf);
  const checksumsSha256 = computeChecksumsDigest(checksums);

  // Build manifest
  const manifest = {
    format: BACKUP_FORMAT_IDENTIFIER,
    version: BACKUP_FORMAT_VERSION,
    appVersion: '0.1.0',
    createdAt: new Date().toISOString(),
    platform: process.platform,
    checksumsSha256,
    options: opts,
    counts: {
      books: exportedBooks.length,
      localFiles: manifestFiles.filter((f) => f.role === 'book').length,
      paginatedFiles: manifestFiles.filter((f) => f.role === 'paginated').length,
      cloudLinks: exportedBooks.filter((b) => b.origin === 'remote').length,
      offlineCopies: manifestFiles.filter((f) => f.role === 'offline-copy').length,
      covers: manifestFiles.filter((f) => f.role === 'cover').length,
      folders: exportedFolders.length,
      categories: exportedFolders.filter((f) => f.kind === 'collection').length,
      folderLinks: exportedFolders.filter((f) => f.kind !== 'collection').length,
      tags: exportedTags.length,
      bookTags: exportedBookTags.length,
      bookmarks: exportedBookmarks.length,
      notes: exportedNotes.length,
      annotations: exportedAnnotations.length,
      readingHistory: exportedHistory.length,
      shelves: exportedBooks.filter((b) => b.shelf != null).length,
      collections: workspaceTablesCounts.collections,
      collectionFolders: workspaceTablesCounts.collectionFolders,
      collectionItems: workspaceTablesCounts.collectionItems,
      documentLinks: workspaceTablesCounts.documentLinks,
      pageVisits: workspaceTablesCounts.pageVisits,
      researchNotes: workspaceTablesCounts.researchNotes,
      researchNoteRefs: workspaceTablesCounts.researchNoteRefs,
      workspaceSnapshots: workspaceTablesCounts.workspaceSnapshots,
      workspaceEvents: workspaceTablesCounts.workspaceEvents,
      extendedRows: extendedTablesCount,
      sessionFiles: sessionFilesCount,
      bookIntelRows: bookIntelCounts.rows,
      biCitations: bookIntelCounts.citations,
      biMetadataSources: bookIntelCounts.metadataSources,
      papers: paperCounts.entries,
      paperFiles: paperCounts.files,
      learnCategories: learnCounts.categories,
      learnFolders: learnCounts.folders,
      learnCourses: learnCounts.courses,
      learnCourseBooks: learnCounts.courseBooks,
      academyCourses: academyCounts.courses,
      academyCollections: academyCounts.collections,
      academyLearningPaths: academyCounts.learningPaths,
      academyLessonProgress: academyCounts.lessonProgress,
      academyCourseLinks: academyCounts.courseLinks
    },
    files: manifestFiles,
    journals: journalEntries.length,
    paperBytes: paperCounts.bytes,
    warnings
  };

  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  zip.addFile('manifest.json', manifestBuf);

  checkAbort();
  onProgress({ phase: 'writing_archive', percent: 92, currentItem: 'Writing archive to disk…' });

  // Ensure destination directory exists
  const targetDir = path.dirname(outputPath);
  fs.mkdirSync(targetDir, { recursive: true });

  // Write atomically to temporary file first, then rename
  const tmpPath = `${outputPath}.tmp-${crypto.randomUUID()}`;
  try {
    zip.writeZip(tmpPath);
    fs.renameSync(tmpPath, outputPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
    throw err;
  }

  const stat = fs.statSync(outputPath);
  onProgress({ phase: 'complete', percent: 100, currentItem: 'Backup completed successfully.' });

  return {
    ok: true,
    archivePath: outputPath,
    sizeBytes: stat.size,
    manifest,
    summary: {
      books: manifest.counts.books,
      localFiles: manifest.counts.localFiles,
      cloudLinks: manifest.counts.cloudLinks,
      offlineCopies: manifest.counts.offlineCopies,
      folders: manifest.counts.folders,
      bookmarks: manifest.counts.bookmarks,
      tags: manifest.counts.tags,
      history: manifest.counts.readingHistory,
      papers: manifest.counts.papers,
      warnings
    }
  };
}

/**
 * Inspect a backup archive and verify its manifest and integrity.
 * @param {string} archivePath
 * @param {object} [options]
 * @param {boolean} [options.verifyChecksums=true]
 * @returns {object} Inspection summary
 */
function inspectBackup(archivePath, { verifyChecksums = true } = {}) {
  if (!archivePath || !fs.existsSync(archivePath)) {
    throw new Error(`Backup file not found at ${archivePath}`);
  }

  let zip;
  try {
    zip = new AdmZip(archivePath);
    if (!zip.test()) {
      throw new Error('Corrupted or unreadable archive: zip integrity test failed');
    }
  } catch (err) {
    throw new Error(`Corrupted or unreadable archive: ${err.message}`);
  }

  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) {
    throw new Error('Invalid archive: missing manifest.json');
  }

  let manifest;
  try {
    const text = manifestEntry.getData().toString('utf8');
    manifest = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid manifest.json in archive: ${err.message}`);
  }

  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw new Error(`Manifest validation failed: ${validation.error}`);
  }

  const checksumEntry = zip.getEntry('checksums.json');
  let checksums = null;
  if (checksumEntry) {
    try {
      checksums = JSON.parse(checksumEntry.getData().toString('utf8'));
      if (verifyChecksums && checksums) {
        if (manifest.checksumsSha256 && computeChecksumsDigest(checksums) !== manifest.checksumsSha256) {
          throw new Error('Corrupted or unreadable archive: checksums.json digest mismatch');
        }
        for (const [entryName, expectedHash] of Object.entries(checksums)) {
          const entry = zip.getEntry(entryName);
          if (!entry) {
            throw new Error(`Corrupted or unreadable archive: entry "${entryName}" missing`);
          }
          const actualHash = computeBufferSha256(entry.getData());
          if (actualHash !== expectedHash) {
            throw new Error(`Corrupted or unreadable archive: checksum mismatch for "${entryName}"`);
          }
        }
      }
    } catch (err) {
      if (err.message.startsWith('Corrupted or unreadable archive:')) throw err;
      throw new Error(`Corrupted or unreadable archive: ${err.message}`);
    }
  }

  let preferences = null;
  const prefEntry = zip.getEntry('data/preferences.json');
  if (prefEntry) {
    try {
      preferences = JSON.parse(prefEntry.getData().toString('utf8'));
    } catch (_) {}
  }

  return {
    valid: true,
    format: manifest.format,
    version: manifest.version,
    appVersion: manifest.appVersion,
    createdAt: manifest.createdAt,
    platform: manifest.platform,
    counts: manifest.counts || {},
    filesCount: manifest.files ? manifest.files.length : 0,
    options: manifest.options || {},
    warnings: manifest.warnings || [],
    hasChecksums: !!checksums,
    checksumsVerified: !!(verifyChecksums && checksums),
    preferencesPreview: preferences
  };
}

/**
 * Restore a backup archive into Flipbook.
 * @param {object} params
 * @param {object} params.store
 * @param {string} params.booksDir
 * @param {string} params.offlineDir
 * @param {string} params.archivePath
 * @param {object} [params.options]
 * @param {function} [params.onProgress]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<object>}
 */
async function restoreBackup({
  store,
  booksDir,
  offlineDir,
  paginatedDir = null,
  sessionDir = null,
  journalsDir = null,
  paper = null,
  learn = null,
  bookintel = null,
  settings = null,
  archivePath,
  options = {},
  onProgress = () => {},
  signal = null
}) {
  const checkAbort = () => {
    if (signal && signal.aborted) {
      const err = new Error('Restore operation cancelled');
      err.name = 'AbortError';
      throw err;
    }
  };

  checkAbort();
  onProgress({ phase: 'validating', percent: 5, currentItem: 'Verifying archive integrity…' });

  // 1. Open and validate archive
  let zip;
  try {
    zip = new AdmZip(archivePath);
    if (!zip.test()) {
      throw new Error('Corrupted or unreadable archive: zip integrity test failed');
    }
  } catch (err) {
    throw new Error(`Corrupted or unreadable archive: ${err.message}`);
  }
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) throw new Error('Missing manifest.json in backup archive');

  const manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
  const valid = validateManifest(manifest);
  if (!valid.valid) throw new Error(`Backup validation failed: ${valid.error}`);

  // 2. Verify checksums of files inside archive
  const checksumEntry = zip.getEntry('checksums.json');
  if (checksumEntry) {
    try {
      const recordedChecksums = JSON.parse(checksumEntry.getData().toString('utf8'));
      if (manifest.checksumsSha256 && computeChecksumsDigest(recordedChecksums) !== manifest.checksumsSha256) {
        throw new Error('Archive integrity error: checksums.json digest mismatch');
      }
      for (const [entryName, expectedHash] of Object.entries(recordedChecksums)) {
        checkAbort();
        const entry = zip.getEntry(entryName);
        if (!entry) {
          throw new Error(`Archive integrity error: entry "${entryName}" listed in checksums is missing`);
        }
        const data = entry.getData();
        const actualHash = computeBufferSha256(data);
        if (actualHash !== expectedHash) {
          throw new Error(`Archive integrity error: checksum mismatch for "${entryName}" (expected ${expectedHash}, got ${actualHash})`);
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new Error(`Archive integrity verification failed: ${err.message}`);
    }
  }

  // 3. Read library data
  const libEntry = zip.getEntry('data/library.json');
  if (!libEntry) throw new Error('Missing data/library.json in backup archive');
  const libraryData = JSON.parse(libEntry.getData().toString('utf8'));

  const prefEntry = zip.getEntry('data/preferences.json');
  let preferencesData = {};
  if (prefEntry) {
    try {
      preferencesData = JSON.parse(prefEntry.getData().toString('utf8'));
    } catch (_) {}
  }

  const conflictStrategy = options.conflictStrategy || 'replace'; // 'replace' | 'merge' | 'skip_duplicates'
  const restorePreferences = options.restorePreferences !== false && options.includeSettings !== false;
  const restoreOfflineCopies = options.restoreOfflineCopies !== false;
  const restorePapers = options.restorePapers !== false && options.includeSubsystems !== false;
  const restoreWorkspace = options.restoreWorkspace !== false && options.includeCollections !== false;
  const restoreBookIntel = options.restoreBookIntel !== false && options.includeSubsystems !== false;
  const restoreBooks = options.includeBooks !== false;
  const restoreFolders = options.includeFolders !== false;
  const restoreTags = options.includeTags !== false;
  const restoreBookmarks = options.includeBookmarks !== false;
  const restoreNotes = options.includeNotes !== false;
  const restoreAnnotations = options.includeAnnotations !== false;
  const restoreReadingHistory = options.includeReadingHistory !== false;
  const restoreCloudLinks = options.includeCloudLinks !== false;
  const restoreSubsystems = options.includeSubsystems !== false;
  const restoreAcademy = options.includeAcademy !== false && restoreSubsystems;
  const restoreJournals = options.includeJournals !== false;
  const restoreTabs = options.restoreSession !== false && options.includeTabs !== false;

  const targetPaginatedDir = paginatedDir || path.join(booksDir, 'paginated');

  // 4. Safety Backup before destructive 'replace'
  let safetyBackupPath = null;
  if (conflictStrategy === 'replace') {
    const existingBooks = store.listAll();
    if (existingBooks.length > 0) {
      onProgress({ phase: 'safety_backup', percent: 15, currentItem: 'Creating pre-restore safety snapshot…' });
      const safetyDir = path.join(path.dirname(booksDir), 'backups');
      fs.mkdirSync(safetyDir, { recursive: true });
      safetyBackupPath = path.join(safetyDir, `safety_backup_${Date.now()}${BACKUP_FILE_EXTENSION}`);
      try {
        await createBackup({
          store,
          booksDir,
          offlineDir,
          paginatedDir,
          sessionDir,
          journalsDir,
          paper,
          learn,
          bookintel,
          settings,
          outputPath: safetyBackupPath,
          options: { includeAll: true },
          onProgress: (p) => onProgress({ ...p, phase: 'safety_backup', percent: Math.min(24, 15 + Math.round((p.percent || 0) * 0.09)) }),
          signal
        });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        // If safety backup fails, we proceed with caution or log warning
        console.warn('Safety backup could not be created:', err.message);
      }
    }
  }

  onProgress({ phase: 'extracting_files', percent: 25, currentItem: 'Extracting files and assets…' });
  fs.mkdirSync(booksDir, { recursive: true });
  fs.mkdirSync(offlineDir, { recursive: true });

  const warnings = [];
  // Journals are documents, so they are restored as files. A journal that is
  // already present is never overwritten silently: the archive's copy is the
  // older one, and the reader's own edits are the newer truth.
  let restoredJournals = 0;
  let skippedJournals = 0;
  if (journalsDir && restoreJournals) {
    try {
      fs.mkdirSync(journalsDir, { recursive: true });
      for (const entry of zip.getEntries()) {
        if (!entry.entryName.startsWith('journals/') || entry.isDirectory) continue;
        const name = path.basename(entry.entryName);
        if (!name.endsWith('.json') || name === 'index.json') continue;
        const target = path.join(journalsDir, name);
        if (fs.existsSync(target)) {
          skippedJournals += 1;
          continue;
        }
        fs.writeFileSync(target, entry.getData());
        restoredJournals += 1;
      }
    } catch (err) {
      warnings.push('Journals could not be restored: ' + err.message);
    }
  }

  const restoredCounts = {
    books: 0,
    localFiles: 0,
    paginatedFiles: 0,
    cloudLinks: 0,
    offlineCopies: 0,
    folders: 0,
    categories: 0,
    tags: 0,
    bookmarks: 0,
    notes: 0,
    annotations: 0,
    readingHistory: 0,
    papers: 0,
    paperAppearances: 0,
    sessionFiles: 0,
    workspaceTables: null,
    bookIntel: null,
    academy: null
  };

  // The books table assigns new ids, so papers, workspace rows, and bookintel
  // rows are remapped from the id they had in the archive to the id here.
  const originalIdMap = new Map();
  const oldToNewBookIdMap = new Map();
  const restoredBookByStableId = new Map();
  const archivePathToDestPath = new Map();

  try {
    // 5. If replace strategy, clear existing database records
    if (conflictStrategy === 'replace') {
      store.clearAllData();
    }

    // 6. Restore folders / categories
    const folderIdMap = new Map(); // folderStableId -> newFolderId

    // Reconstruct folder tree: sort by depth so parents are created before children
    const rawFolders = libraryData.folders || [];
    const createdFolders = new Set();

    function insertFolderRecursive(f) {
      if (createdFolders.has(f.stableId)) return;
      if (f.parentStableId && !createdFolders.has(f.parentStableId)) {
        const parent = rawFolders.find((item) => item.stableId === f.parentStableId);
        if (parent) insertFolderRecursive(parent);
      }

      const parentId = f.parentStableId ? folderIdMap.get(f.parentStableId) || null : null;

      // In merge / skip_duplicates mode, check if folder already exists
      if (conflictStrategy === 'merge' || conflictStrategy === 'skip_duplicates') {
        const existing = f.kind === 'collection'
          ? store.listFolders().find((e) => e.name === f.name && (e.parent_id === parentId || (!e.parent_id && !parentId)))
          : null;
        if (existing) {
          folderIdMap.set(f.stableId, existing.id);
          createdFolders.add(f.stableId);
          return;
        }
      }

      const newId = store.insertFolderExplicit({
        name: f.name,
        parent_id: parentId,
        kind: f.kind || 'collection',
        path: f.originalPath || null,
        bookmark: null, // Scoped bookmarks cannot cross machines; reset for clean relocation
        provider: f.provider || null,
        remote_id: f.remoteId || null,
        added_at: f.addedAt || null,
        last_opened_at: f.lastOpenedAt || null
      });

      folderIdMap.set(f.stableId, newId);
      createdFolders.add(f.stableId);
      restoredCounts.folders++;
      if (f.kind === 'collection') restoredCounts.categories++;
    }

    if (restoreFolders) {
      for (const f of rawFolders) {
        insertFolderRecursive(f);
      }
    }

    // 7. Restore tags
    const tagIdMap = new Map(); // tagName -> tagId
    const rawTags = restoreTags ? (libraryData.tags || []) : [];
    for (const t of rawTags) {
      const tagId = store.ensureTag(t.name, t.color || null, t.icon || null);
      tagIdMap.set(t.name, tagId);
      restoredCounts.tags++;
    }

    // 8. Restore books and extract their assets
    const bookIdMap = new Map(); // bookStableId -> newBookId
    const restoredBookById = new Map(); // newBookId -> { id, path, paginatedPath, offlineCopyPath }
    const rawBooks = restoreBooks ? (libraryData.books || []) : [];

    // Pre-index existing books for O(1) duplicate detection in merge / skip_duplicates mode
    const existingByRemoteUrl = new Map();
    const existingByRemoteIdentity = new Map();
    const existingByTitleSize = new Map();
    const existingBySha256 = new Map();
    if (conflictStrategy === 'merge' || conflictStrategy === 'skip_duplicates') {
      const hasShaIncoming = rawBooks.some((item) => item && item.contentSha256);
      for (const item of store.listAll()) {
        if (item.origin === 'remote' || item.source === 'remote') {
          if (item.remote_url && !existingByRemoteUrl.has(item.remote_url)) {
            existingByRemoteUrl.set(item.remote_url, item);
          }
          if (item.remote_provider && item.remote_id) {
            const key = `${item.remote_provider}:${item.remote_id}`;
            if (!existingByRemoteIdentity.has(key)) existingByRemoteIdentity.set(key, item);
          }
        } else {
          if (item.title && item.size_bytes != null) {
            const tsKey = `${item.title}::${item.size_bytes}`;
            if (!existingByTitleSize.has(tsKey)) existingByTitleSize.set(tsKey, item);
          }
          if (hasShaIncoming && item.path && fs.existsSync(item.path)) {
            try {
              const sha = computeFileSha256(item.path);
              if (!existingBySha256.has(sha)) existingBySha256.set(sha, item);
            } catch (_) {}
          }
        }
      }
    }

    const totalBooks = rawBooks.length;
    let processedBooks = 0;

    for (const b of rawBooks) {
      checkAbort();
      processedBooks++;
      const pct = Math.min(80, Math.round((processedBooks / (totalBooks || 1)) * 40) + 30);
      onProgress({
        phase: 'extracting_files',
        percent: pct,
        currentItem: b.title || 'Book',
        totalItems: totalBooks,
        processedItems: processedBooks
      });

      const isCloud = b.origin === 'remote' || b.source === 'remote';
      if (isCloud && !restoreCloudLinks) continue;

      // Check duplicates in merge / skip_duplicates mode
      if (conflictStrategy === 'merge' || conflictStrategy === 'skip_duplicates') {
        let matchedDup = null;
        if (isCloud) {
          if (b.remoteProvider && b.remoteId) {
            matchedDup = existingByRemoteIdentity.get(`${b.remoteProvider}:${b.remoteId}`) || null;
          }
          if (!matchedDup && b.remoteUrl) {
            matchedDup = existingByRemoteUrl.get(b.remoteUrl) || null;
          }
        } else {
          if (b.contentSha256) {
            matchedDup = existingBySha256.get(b.contentSha256) || null;
          }
          if (!matchedDup && b.title && b.sizeBytes != null) {
            matchedDup = existingByTitleSize.get(`${b.title}::${b.sizeBytes}`) || null;
          }
        }

        if (matchedDup) {
          // Map stableId -> existing book id so tags, bookmarks, notes, annotations,
          // reading history, and learn memberships attach to the matched book.
          bookIdMap.set(b.stableId, matchedDup.id);
          const info = {
            id: matchedDup.id,
            path: matchedDup.path,
            paginatedPath: matchedDup.paginated_path || null,
            offlineCopyPath: matchedDup.offline_copy_path || null
          };
          restoredBookByStableId.set(b.stableId, info);
          restoredBookById.set(matchedDup.id, info);
          if (b.originalId != null) {
            originalIdMap.set(String(b.originalId), matchedDup.id);
            oldToNewBookIdMap.set(Number(b.originalId), matchedDup.id);
            oldToNewBookIdMap.set(String(b.originalId), matchedDup.id);
          }
          continue; // Skip already existing item
        }
      }

      let newBookPath = null;
      let newCoverPath = null;
      let newOfflinePath = null;
      let newPaginatedPath = null;
      let storageStatus = b.storageStatus || 'unknown';

      // Extract local book file
      if (!isCloud) {
        if (b.archiveFilePath) {
          const entry = zip.getEntry(b.archiveFilePath);
          if (entry) {
            const ext = path.extname(b.originalPath || b.archiveFilePath) || '.pdf';
            const base = path.basename(b.originalPath || b.archiveFilePath, ext);
            const safeDestName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}${ext}`;
            const destPath = path.join(booksDir, safeDestName);
            fs.writeFileSync(destPath, entry.getData());
            newBookPath = destPath;
            archivePathToDestPath.set(b.archiveFilePath, destPath);
            storageStatus = 'offline';
            restoredCounts.localFiles++;
          } else {
            newBookPath = (b.originalPath && fs.existsSync(b.originalPath)) ? b.originalPath : 'missing';
            storageStatus = newBookPath === 'missing' ? 'missing' : 'offline';
            if (newBookPath === 'missing') {
              warnings.push(`Archived file ${b.archiveFilePath} missing for "${b.title}"`);
            }
          }
        } else {
          // File was excluded from backup
          newBookPath = (b.originalPath && fs.existsSync(b.originalPath)) ? b.originalPath : 'unlinked';
          storageStatus = newBookPath === 'unlinked' ? 'missing' : 'offline';
        }
      } else {
        // Cloud book
        newBookPath = b.remoteUrl || b.originalPath;
        storageStatus = 'online-only';
        restoredCounts.cloudLinks++;

        // Extract offline copy if present
        if (restoreOfflineCopies && b.archiveOfflinePath) {
          const offEntry = zip.getEntry(b.archiveOfflinePath);
          if (offEntry) {
            const ext = path.extname(b.archiveOfflinePath) || '.pdf';
            const offName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.offline-copy${ext}`;
            const destOffPath = path.join(offlineDir, offName);
            fs.writeFileSync(destOffPath, offEntry.getData());
            newOfflinePath = destOffPath;
            archivePathToDestPath.set(b.archiveOfflinePath, destOffPath);
            storageStatus = 'offline';
            restoredCounts.offlineCopies++;
          }
        }
      }

      // Extract paginated PDF file if archived; never leave old-device paths
      if (b.archivePaginatedPath) {
        const pagEntry = zip.getEntry(b.archivePaginatedPath);
        if (pagEntry) {
          fs.mkdirSync(targetPaginatedDir, { recursive: true });
          const ext = path.extname(b.paginatedPath || b.archivePaginatedPath) || '.pdf';
          const base = path.basename(b.paginatedPath || b.archivePaginatedPath, ext);
          const safePagName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}${ext}`;
          const destPagPath = path.join(targetPaginatedDir, safePagName);
          fs.writeFileSync(destPagPath, pagEntry.getData());
          newPaginatedPath = destPagPath;
          archivePathToDestPath.set(b.archivePaginatedPath, destPagPath);
          restoredCounts.paginatedFiles++;
        } else {
          warnings.push(`Archived paginated file ${b.archivePaginatedPath} missing for "${b.title}"`);
        }
      }

      // Extract cover
      if (b.archiveCoverPath) {
        const coverEntry = zip.getEntry(b.archiveCoverPath);
        if (coverEntry) {
          const coverName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-cover.png`;
          const destCoverPath = path.join(booksDir, coverName);
          fs.writeFileSync(destCoverPath, coverEntry.getData());
          newCoverPath = destCoverPath;
        }
      }

      const assignedFolderId = b.folderStableId ? folderIdMap.get(b.folderStableId) || null : null;

      const newId = store.insertFullBook({
        title: b.title || 'Untitled',
        author: b.author || null,
        path: newBookPath,
        cover_path: newCoverPath,
        page_count: b.pageCount,
        size_bytes: b.sizeBytes,
        created_at: b.createdAt,
        modified_at: b.modifiedAt || null,
        last_opened_at: b.lastOpenedAt,
        last_page: b.lastPage,
        folder_id: assignedFolderId,
        format: b.format || 'pdf',
        paginated_path: newPaginatedPath,
        paginated_at: newPaginatedPath ? (b.paginatedAt || new Date().toISOString()) : null,
        paginated_format: b.paginatedFormat || null,
        series_index: b.seriesIndex,
        publisher: b.publisher,
        published_at: b.publishedAt,
        description: b.description,
        is_favorite: b.isFavorite || 0,
        shelf: b.shelf ?? null,
        genre: b.genre,
        subject: b.subject ?? null,
        category: b.category ?? null,
        subcategory: b.subcategory ?? null,
        sub_subcategory: b.subSubcategory ?? null,
        source: b.source || (isCloud ? 'remote' : 'local'),
        remote_url: b.remoteUrl,
        remote_id: b.remoteId,
        remote_provider: b.remoteProvider,
        remote_etag: b.remoteEtag,
        origin: b.origin || (isCloud ? 'remote' : 'local'),
        storage_status: storageStatus,
        storage_checked_at: new Date().toISOString(),
        offline_copy_path: newOfflinePath,
        offline_copy_at: newOfflinePath ? new Date().toISOString() : null,
        offline_copy_bytes: newOfflinePath ? b.offlineCopyBytes : null,
        offline_validator: newOfflinePath ? b.offlineValidator : null,
        offline_state: newOfflinePath ? 'complete' : 'none',
        offline_error: b.offlineError
      });

      if (b.shelf != null && typeof store.setShelf === 'function') {
        store.setShelf(newId, b.shelf);
      }

      bookIdMap.set(b.stableId, newId);
      const bookInfo = {
        id: newId,
        path: newBookPath,
        paginatedPath: newPaginatedPath,
        offlineCopyPath: newOfflinePath
      };
      restoredBookByStableId.set(b.stableId, bookInfo);
      restoredBookById.set(newId, bookInfo);
      if (b.originalId != null) {
        originalIdMap.set(String(b.originalId), newId);
        oldToNewBookIdMap.set(Number(b.originalId), newId);
        oldToNewBookIdMap.set(String(b.originalId), newId);
      }
      restoredCounts.books++;
    }

    // Paper textures. Rows, licences and credit lines go into the library
    // database; the bytes go back under their content-addressed names. Book
    // appearances are remapped to the ids this restore just assigned, and a
    // journal's paper travels as a string id so it needs no remapping at all.
    if (paper && restorePapers) {
      const paperEntry = zip.getEntry('data/paper.json');
      if (paperEntry) {
        try {
          const paperData = JSON.parse(paperEntry.getData().toString('utf8'));
          const result = await paper.restoreForBackup({
            data: paperData,
            readFile: (name) => {
              const entry = zip.getEntry(name);
              return entry ? entry.getData() : null;
            },
            bookIdMap: originalIdMap
          });
          restoredCounts.papers = result.restored || 0;
          restoredCounts.paperAppearances = result.appearances || 0;
          if (Array.isArray(result.missing) && result.missing.length) {
            warnings.push(`${result.missing.length} paper texture(s) were missing from the archive.`);
          }
        } catch (err) {
          warnings.push('Paper textures could not be restored: ' + err.message);
        }
      }
    }

    onProgress({ phase: 'restoring_db', percent: 85, currentItem: 'Restoring bookmarks, history, and relations…' });

    // 9. Restore Book-Tag associations
    const rawBookTags = restoreTags ? (libraryData.bookTags || []) : [];
    for (const bt of rawBookTags) {
      const bookId = bookIdMap.get(bt.bookStableId);
      const tagId = tagIdMap.get(bt.tagName);
      if (bookId && tagId) {
        store.tagBook(bookId, tagId);
      }
    }

    // 10. Restore Bookmarks
    const rawBookmarks = restoreBookmarks ? (libraryData.bookmarks || []) : [];
    for (const bm of rawBookmarks) {
      const bookId = bookIdMap.get(bm.bookStableId);
      if (bookId) {
        store.insertBookmarkExplicit(bookId, bm.page, bm.label, bm.createdAt);
        restoredCounts.bookmarks++;
      }
    }

    // 11. Restore Notes
    const rawNotes = restoreNotes ? (libraryData.notes || []) : [];
    for (const n of rawNotes) {
      const bookId = bookIdMap.get(n.bookStableId);
      if (bookId) {
        store.insertNoteExplicit(bookId, n.page, n.content, n.createdAt);
        restoredCounts.notes++;
      }
    }

    // 12. Restore Annotations
    const rawAnnotations = restoreAnnotations ? (libraryData.annotations || []) : [];
    for (const a of rawAnnotations) {
      const bookId = bookIdMap.get(a.bookStableId);
      if (bookId) {
        store.insertAnnotationExplicit(bookId, a.page, a.type, a.dataJson, a.createdAt);
        restoredCounts.annotations++;
      }
    }

    // 13. Restore Reading History
    const rawHistory = restoreReadingHistory ? (libraryData.readingHistory || []) : [];
    for (const h of rawHistory) {
      const bookId = bookIdMap.get(h.bookStableId);
      if (bookId) {
        store.insertHistoryExplicit(bookId, h.page, h.sessionStartedAt, h.recordedAt);
        restoredCounts.readingHistory++;
      }
    }

    // 14. Restore Library State
    if (restorePreferences) {
      const rawState = libraryData.libraryState || [];
      for (const s of rawState) {
        if (s.key && s.value != null) {
          store.setState(s.key, s.value);
        }
      }
      if (settings && typeof settings.importSettings === 'function' && preferencesData && preferencesData.format === 'flipbook-settings') {
        try {
          settings.importSettings(preferencesData);
        } catch (err) {
          warnings.push('Settings could not be imported: ' + err.message);
        }
      }
    }

    // 15. Restore Learn data. The bundle references books by this archive's
    // stable ids; every one of them is now mapped to the row it became. A book
    // that could not be restored is reported by the Learn importer, which skips
    // the membership row rather than attaching it to the wrong book.
    let learnReport = null;
    const learnEntry = zip.getEntry('data/learn.json');
    if (learn && learnEntry && restoreSubsystems) {
      try {
        const bundle = JSON.parse(learnEntry.getData().toString('utf8'));
        learnReport = learn.importFromBackup(bundle, {
          resolveBookKey: (stableId) => bookIdMap.get(stableId) || null,
          mode: conflictStrategy === 'replace' ? 'replace' : 'merge'
        });
      } catch (err) {
        warnings.push('Learn data could not be restored: ' + err.message);
      }
    }

    // 16. Restore Workspace & Research SQLite tables
    const wtEntry = zip.getEntry('data/workspace-tables.json');
    if (wtEntry && restoreWorkspace && typeof store.importWorkspaceTables === 'function') {
      try {
        const rawWt = JSON.parse(wtEntry.getData().toString('utf8'));
        if (Array.isArray(rawWt.research_collections)) {
          const colCoversDir = path.join(booksDir, 'collection-covers');
          rawWt.research_collections = rawWt.research_collections.map((col) => {
            if (!col || !col.archiveCoverPath) return col;
            const cEntry = zip.getEntry(col.archiveCoverPath);
            if (!cEntry) return col;
            try {
              fs.mkdirSync(colCoversDir, { recursive: true });
              const ext = path.extname(col.archiveCoverPath) || '.png';
              const destCover = path.join(colCoversDir, `${col.id}${ext}`);
              fs.writeFileSync(destCover, cEntry.getData());
              const nextCol = { ...col, cover_path: destCover };
              delete nextCol.archiveCoverPath;
              return nextCol;
            } catch (_) {
              return col;
            }
          });
        }
        const remappedWt = remapWorkspaceSnapshotsBookIds(rawWt, oldToNewBookIdMap, restoredBookById);
        restoredCounts.workspaceTables = store.importWorkspaceTables(remappedWt, {
          bookIdMap: oldToNewBookIdMap,
          strategy: conflictStrategy === 'replace' ? 'replace' : 'merge'
        });
      } catch (err) {
        warnings.push('Workspace tables could not be restored: ' + err.message);
      }
    }

    // 16b. Restore Extended core & subsystem tables (including Academy tables)
    const extEntry = zip.getEntry('data/extended-tables.json');
    if (extEntry) {
      try {
        const rawExt = JSON.parse(extEntry.getData().toString('utf8'));
        if (typeof store.importExtendedTables === 'function') {
          restoredCounts.extendedTables = store.importExtendedTables(rawExt, {
            bookIdMap: oldToNewBookIdMap,
            strategy: conflictStrategy === 'replace' ? 'replace' : 'merge',
            includeCloudLinks: restoreCloudLinks,
            includeSubsystems: restoreSubsystems
          });
        }
        if (restoreAcademy) {
          const storeDb = resolveStoreDb(store);
          if (storeDb) {
            const academyStats = importAcademyTables(storeDb, rawExt, {
              bookIdMap: oldToNewBookIdMap,
              strategy: conflictStrategy === 'replace' ? 'replace' : 'merge'
            });
            restoredCounts.academy = academyStats;
            if (restoredCounts.extendedTables && typeof restoredCounts.extendedTables === 'object') {
              restoredCounts.extendedTables = {
                tables: { ...(restoredCounts.extendedTables.tables || {}), ...academyStats.tables },
                total: (Number(restoredCounts.extendedTables.total) || 0) + academyStats.total
              };
            } else {
              restoredCounts.extendedTables = academyStats;
            }
          }
        }
      } catch (err) {
        warnings.push('Extended tables could not be restored: ' + err.message);
      }
    }

    // 17. Restore live workspace session (workspace.json & workspace.prev.json)
    if (sessionDir && restoreTabs) {
      for (const fileName of ['workspace.json', 'workspace.prev.json']) {
        const sessionEntry = zip.getEntry(`session/${fileName}`);
        if (!sessionEntry) continue;
        const targetPath = path.join(sessionDir, fileName);
        const shouldWrite = conflictStrategy === 'replace'
          || options.restoreSession === true
          || !fs.existsSync(targetPath);
        if (!shouldWrite) continue;
        try {
          const parsed = JSON.parse(sessionEntry.getData().toString('utf8'));
          const remapped = remapSessionForRestore(parsed, {
            restoredBookByStableId,
            archivePathToDestPath
          });
          writeFileAtomicSync(targetPath, Buffer.from(JSON.stringify(remapped, null, 2), 'utf8'));
          restoredCounts.sessionFiles++;
        } catch (err) {
          warnings.push(`Workspace session ${fileName} could not be restored: ${err.message}`);
        }
      }
    }

    // 18. Restore BookIntel (bi_* tables including bi_citations and bi_metadata_sources)
    const biEntry = zip.getEntry('data/bookintel.json');
    if (biEntry && bookintel && restoreBookIntel) {
      const biBackup = resolveBookIntelBackup(bookintel);
      if (biBackup) {
        try {
          const rawBi = JSON.parse(biEntry.getData().toString('utf8'));
          const remappedBi = remapBookIntelBookIds(rawBi, oldToNewBookIdMap);
          restoredCounts.bookIntel = biBackup.importData(remappedBi);
        } catch (err) {
          warnings.push('BookIntel data could not be restored: ' + err.message);
        }
      }
    }

    onProgress({ phase: 'complete', percent: 100, currentItem: 'Restore completed successfully.' });

    return {
      ok: true,
      restored: { ...restoredCounts, journals: restoredJournals, journalsSkipped: skippedJournals },
      learn: learnReport,
      preferences: restorePreferences ? preferencesData : null,
      warnings,
      safetyBackupPath
    };
  } catch (err) {
    // If restoration failed and we have a safety backup, offer information
    if (safetyBackupPath && fs.existsSync(safetyBackupPath)) {
      err.safetyBackupPath = safetyBackupPath;
    }
    throw err;
  }
}

/**
 * List available backup archives in `backupsDir`, sorted newest first.
 * @param {string} backupsDir
 * @returns {Array<object>}
 */
function listBackups(backupsDir) {
  if (!backupsDir || !fs.existsSync(backupsDir)) return [];
  let names = [];
  try {
    names = fs.readdirSync(backupsDir);
  } catch (_) {
    return [];
  }

  const results = [];
  for (const name of names) {
    if (!name || name.startsWith('.')) continue;
    if (!name.endsWith(BACKUP_FILE_EXTENSION) && !name.endsWith('.zip')) continue;
    const archivePath = path.join(backupsDir, name);
    let stat;
    try {
      stat = fs.statSync(archivePath);
      if (!stat.isFile()) continue;
    } catch (_) {
      continue;
    }

    let entry = {
      id: archivePath,
      path: archivePath,
      archivePath,
      name,
      fileName: name,
      filename: name,
      sizeBytes: stat.size,
      createdAt: stat.birthtime ? stat.birthtime.toISOString() : stat.mtime.toISOString(),
      modifiedAt: stat.mtime.toISOString(),
      valid: false
    };

    try {
      const info = inspectBackup(archivePath, { verifyChecksums: false });
      entry = {
        ...entry,
        valid: true,
        format: info.format,
        version: info.version,
        appVersion: info.appVersion,
        createdAt: info.createdAt || entry.createdAt,
        platform: info.platform,
        counts: info.counts,
        warnings: info.warnings || [],
        hasChecksums: info.hasChecksums
      };
    } catch (err) {
      entry.error = err.message;
    }

    results.push(entry);
  }

  results.sort((a, b) => {
    const ta = Date.parse(a.createdAt || a.modifiedAt) || 0;
    const tb = Date.parse(b.createdAt || b.modifiedAt) || 0;
    return tb - ta;
  });

  return results;
}

/**
 * Verify a backup archive's zip structure, manifest, payload, and SHA-256 checksums.
 * Non-throwing: returns `{ ok, valid, archivePath, ... }` or `{ ok: false, valid: false, archivePath, error }`.
 * @param {string} archivePath
 * @returns {object}
 */
function verifyBackup(archivePath) {
  if (!archivePath || typeof archivePath !== 'string') {
    return { ok: false, valid: false, archivePath: archivePath || null, error: 'Archive path is required' };
  }
  try {
    const inspection = inspectBackup(archivePath, { verifyChecksums: true });
    const zip = new AdmZip(archivePath);
    const libEntry = zip.getEntry('data/library.json');
    if (!libEntry) {
      return { ok: false, valid: false, archivePath, error: 'Invalid archive: missing data/library.json' };
    }
    JSON.parse(libEntry.getData().toString('utf8'));
    const stat = fs.statSync(archivePath);
    return {
      ok: true,
      ...inspection,
      valid: true,
      archivePath,
      sizeBytes: stat.size
    };
  } catch (err) {
    return {
      ok: false,
      valid: false,
      archivePath,
      error: err.message
    };
  }
}

/**
 * Delete a backup archive after verifying `archivePath` resides strictly inside `backupsDir`.
 * Throws if `archivePath` attempts to escape `backupsDir`.
 * @param {string} archivePath
 * @param {string} backupsDir
 * @returns {{ ok: boolean, deleted: boolean, archivePath: string, error?: string }}
 */
function deleteBackup(archivePath, backupsDir) {
  if (!archivePath || typeof archivePath !== 'string') {
    throw new Error('Archive path is required');
  }
  if (!backupsDir || typeof backupsDir !== 'string') {
    throw new Error('Backups directory is required');
  }

  const resolvedDir = path.resolve(backupsDir);
  const resolvedTarget = path.resolve(archivePath);
  const rel = path.relative(resolvedDir, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing to delete backup outside backups directory: ${archivePath}`);
  }

  if (!fs.existsSync(resolvedTarget)) {
    return { ok: false, deleted: false, archivePath: resolvedTarget, error: 'Backup file not found' };
  }

  if (fs.existsSync(resolvedDir)) {
    const realDir = fs.realpathSync(resolvedDir);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRel = path.relative(realDir, realTarget);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new Error(`Refusing to delete backup outside backups directory: ${archivePath}`);
    }
  }

  const stat = fs.statSync(resolvedTarget);
  if (!stat.isFile()) {
    throw new Error('Target path is not a backup file');
  }

  fs.unlinkSync(resolvedTarget);
  return { ok: true, deleted: true, archivePath: resolvedTarget };
}

module.exports = {
  getLibrarySummary,
  createBackup,
  inspectBackup,
  restoreBackup,
  listBackups,
  verifyBackup,
  deleteBackup,
  exportAcademyTables,
  importAcademyTables
};
