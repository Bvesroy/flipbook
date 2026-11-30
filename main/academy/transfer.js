/* ============================================================================
   Academy Transfer (Collection Export/Import & Legacy LocalStorage Migration).

   Ports Corsoe's collectionExportImport.ts (collections-v1.json schema,
   merge/replace modes, strict validation) and adds safe, idempotent
   `importLegacyLocalStorage(payload)` migration for `athenaeum_*` keys.
   ========================================================================== */

'use strict';

const COLLECTIONS_SCHEMA_URL = 'https://athenaeum.library/schemas/collections-v1.json';
const COLLECTIONS_APP_NAME = 'Athenaeum Course Library';
const COLLECTIONS_VERSION = 1;

const BACKUP_SCHEMA_URL = 'https://athenaeum.library/schemas/corsoe-backup-v1.json';
const BACKUP_FORMAT = 'corsoe-backup-v1';
const BACKUP_VERSION = 1;
const INTERNAL_META_KEYS = new Set(['academy.schema', 'seeded']);

function normalizeCourseTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeCourseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
}

function safeJsonParse(raw, fallback) {
  if (typeof raw === 'string') {
    if (!raw.trim()) return fallback;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }
  return raw !== undefined && raw !== null ? raw : fallback;
}

/**
 * Validates and normalizes raw JSON string (or already-parsed object) into collections.
 * Supports:
 * 1. Standard export envelope: { version: 1, collections: [...] }
 * 2. Raw array of collections: [ { name, courseIds, ... }, ... ]
 * 3. Single collection object: { name, courseIds, ... }
 */
function validateAndParseCollectionsJSON(rawInput) {
  let parsed;
  if (typeof rawInput === 'string') {
    if (!rawInput || !rawInput.trim()) {
      return {
        valid: false,
        collections: [],
        error: 'The uploaded file or input is empty.',
        totalCoursesCount: 0,
      };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      return {
        valid: false,
        collections: [],
        error: `Invalid JSON syntax: ${err.message}`,
        totalCoursesCount: 0,
      };
    }
  } else if (rawInput && typeof rawInput === 'object') {
    parsed = rawInput;
  } else {
    return {
      valid: false,
      collections: [],
      error: 'The uploaded file or input is empty.',
      totalCoursesCount: 0,
    };
  }

  let rawList = [];
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (typeof parsed === 'object' && parsed !== null) {
    if (Array.isArray(parsed.collections)) {
      rawList = parsed.collections;
    } else if (typeof parsed.name === 'string') {
      rawList = [parsed];
    } else {
      return {
        valid: false,
        collections: [],
        error:
          'Unrecognized format: Expected a "collections" array or an array of collection objects.',
        totalCoursesCount: 0,
      };
    }
  } else {
    return {
      valid: false,
      collections: [],
      error: 'JSON root must be an object or an array.',
      totalCoursesCount: 0,
    };
  }

  if (rawList.length === 0) {
    return {
      valid: false,
      collections: [],
      error: 'No collections found in the file.',
      totalCoursesCount: 0,
    };
  }

  const warnings = [];
  const validCollections = [];
  const uniqueCourseIds = new Set();

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (typeof item !== 'object' || item === null) {
      warnings.push(`Item #${i + 1} was skipped because it is not an object.`);
      continue;
    }

    if (!item.name || typeof item.name !== 'string' || !item.name.trim()) {
      warnings.push(`Item #${i + 1} was skipped because it does not have a valid name.`);
      continue;
    }

    let courseIds = [];
    if (Array.isArray(item.courseIds)) {
      courseIds = item.courseIds
        .filter((id) => typeof id === 'string' && id.trim())
        .map((id) => String(id).trim());
    }

    const dedupedCourses = Array.from(new Set(courseIds));
    dedupedCourses.forEach((id) => uniqueCourseIds.add(id));

    validCollections.push({
      id:
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `col-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      name: item.name.trim(),
      description: typeof item.description === 'string' ? item.description.trim() : '',
      courseIds: dedupedCourses,
      createdAt:
        typeof item.createdAt === 'string' && !Number.isNaN(Date.parse(item.createdAt))
          ? item.createdAt
          : new Date().toISOString(),
      color: typeof item.color === 'string' ? item.color : undefined,
    });
  }

  if (validCollections.length === 0) {
    return {
      valid: false,
      collections: [],
      error: 'None of the items in the file met the requirements for a collection.',
      warnings,
      totalCoursesCount: 0,
    };
  }

  return {
    valid: true,
    collections: validCollections,
    warnings: warnings.length > 0 ? warnings : undefined,
    totalCoursesCount: uniqueCourseIds.size,
  };
}

/**
 * Merges imported collections into existing user collections.
 */
function mergeCollections(existing, imported, mode = 'merge') {
  if (mode === 'replace') {
    return imported;
  }

  const result = [...existing];
  for (const imp of imported) {
    const existingIndex = result.findIndex(
      (ex) =>
        ex.id === imp.id ||
        ex.name.trim().toLowerCase() === imp.name.trim().toLowerCase()
    );

    if (existingIndex >= 0) {
      const match = result[existingIndex];
      const mergedCourses = Array.from(new Set([...match.courseIds, ...imp.courseIds]));
      result[existingIndex] = {
        ...match,
        name: imp.name || match.name,
        description: imp.description || match.description,
        courseIds: mergedCourses,
        color: imp.color || match.color,
      };
    } else {
      const hasIdClash = result.some((r) => r.id === imp.id);
      result.push({
        ...imp,
        id: hasIdClash
          ? `col-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`
          : imp.id,
      });
    }
  }

  return result;
}

function buildExportEnvelope(collections) {
  const allCourseIds = new Set();
  for (const col of collections) {
    for (const id of col.courseIds || []) {
      allCourseIds.add(id);
    }
  }
  return {
    $schema: COLLECTIONS_SCHEMA_URL,
    version: COLLECTIONS_VERSION,
    appName: COLLECTIONS_APP_NAME,
    exportedAt: new Date().toISOString(),
    collectionCount: collections.length,
    totalCoursesReferenced: allCourseIds.size,
    collections,
  };
}

function createAcademyTransfer({ db, emit = null } = {}) {
  if (!db) throw new Error('createAcademyTransfer requires a SQLite db instance');

  function readAllCollections() {
    return db
      .prepare('SELECT * FROM academy_collections ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description || '',
        courseIds: safeJsonParse(row.course_ids_json, []),
        createdAt: row.created_at || new Date().toISOString(),
        color: row.color || undefined,
      }));
  }

  function exportCollections({ collectionId = null } = {}) {
    let collections = readAllCollections();
    if (collectionId) {
      collections = collections.filter((c) => c.id === String(collectionId));
    }
    return buildExportEnvelope(collections);
  }

  function importCollections(rawInput, mode) {
    const validation = validateAndParseCollectionsJSON(rawInput);
    if (!validation.valid) {
      throw new Error(validation.error || 'Invalid collections payload');
    }

    let requestedMode = mode;
    if (requestedMode === undefined || requestedMode === null) {
      const parsedObj = safeJsonParse(rawInput, null);
      if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
        requestedMode = parsedObj.mode;
      }
    }
    const effectiveMode = requestedMode === 'replace' ? 'replace' : 'merge';
    const existing = readAllCollections();
    const merged = mergeCollections(existing, validation.collections, effectiveMode);

    const nowIso = new Date().toISOString();
    const tx = db.transaction((cols) => {
      db.prepare('DELETE FROM academy_collections').run();
      const insert = db.prepare(
        `INSERT INTO academy_collections (id, name, description, course_ids_json, color, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      cols.forEach((col, idx) => {
        insert.run(
          col.id,
          col.name,
          col.description || '',
          JSON.stringify(col.courseIds || []),
          col.color || null,
          idx,
          col.createdAt || nowIso,
          nowIso
        );
      });
    });
    tx(merged);

    if (typeof emit === 'function') {
      try {
        emit('academy:changed', {
          reason: 'collections-imported',
          mode: effectiveMode,
          importedCount: validation.collections.length,
        });
      } catch (_) {
        /* ignore emit errors */
      }
    }

    return {
      ok: true,
      mode: effectiveMode,
      importedCount: validation.collections.length,
      totalCollections: merged.length,
      warnings: validation.warnings || [],
      collections: readAllCollections(),
    };
  }

  function importLegacyLocalStorage(payload = {}) {
    if (!payload || typeof payload !== 'object') {
      return { ok: true, migratedKeys: [], counts: {} };
    }

    const migratedKeys = [];
    const counts = {
      customCourses: 0,
      syncedCourses: 0,
      collections: 0,
      bookmarks: 0,
      recentlyViewed: 0,
      notes: 0,
      completedLessons: 0,
    };

    const nowIso = new Date().toISOString();

    const tx = db.transaction(() => {
      // 1. Custom & synced courses first (so bookmarks/notes/progress can reference them)
      const customCourses = safeJsonParse(
        payload.athenaeum_custom_courses ?? payload.customCourses,
        []
      );
      const syncedCourses = safeJsonParse(
        payload.athenaeum_synced_courses ?? payload.syncedCourses,
        []
      );

      const insertCourse = db.prepare(
        `INSERT OR IGNORE INTO academy_courses (
          id, code, title, description, category, subtopic, instructor, institution,
          platform, difficulty, duration_hours, lecture_count, source_url,
          playlist_id, default_video_id, thumbnail_pattern,
          prerequisites_json, learning_outcomes_json, modules_json,
          year, language, rating, views_estimate, format,
          repo_order, repo_source, is_custom, is_synced, created_at, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?
        )`
      );

      for (const [list, isCustom, isSynced, counterKey] of [
        [customCourses, 1, 0, 'customCourses'],
        [syncedCourses, 0, 1, 'syncedCourses'],
      ]) {
        if (Array.isArray(list) && list.length > 0) {
          migratedKeys.push(isCustom ? 'athenaeum_custom_courses' : 'athenaeum_synced_courses');
          for (const c of list) {
            if (!c || !c.id || !c.title) continue;
            const info = insertCourse.run(
              String(c.id),
              String(c.code || 'CUSTOM'),
              String(c.title),
              String(c.description || ''),
              String(c.category || 'cs'),
              String(c.subtopic || ''),
              String(c.instructor || ''),
              String(c.institution || ''),
              String(c.platform || 'YouTube'),
              String(c.difficulty || 'Intermediate'),
              Number(c.durationHours || 0),
              Number(c.lectureCount || 0),
              String(c.sourceUrl || ''),
              c.playlistId || null,
              c.defaultVideoId || null,
              String(c.thumbnailPattern || 'algorithms-graph'),
              JSON.stringify(Array.isArray(c.prerequisites) ? c.prerequisites : []),
              JSON.stringify(Array.isArray(c.learningOutcomes) ? c.learningOutcomes : []),
              JSON.stringify(Array.isArray(c.modules) ? c.modules : []),
              Number(c.year || 2024),
              String(c.language || 'English'),
              Number(c.rating || 4.8),
              String(c.viewsEstimate || ''),
              String(c.format || 'Curated Video Lectures'),
              Number(c.repoOrder || 999),
              String(c.repoSource || (isCustom ? 'custom' : 'cs-video-courses')),
              isCustom,
              isSynced,
              nowIso,
              nowIso
            );
            if (info.changes > 0) counts[counterKey]++;
          }
        }
      }

      // 2. Bookmarks
      const bookmarks = safeJsonParse(payload.athenaeum_bookmarks ?? payload.bookmarks, null);
      if (Array.isArray(bookmarks)) {
        migratedKeys.push('athenaeum_bookmarks');
        const stmt = db.prepare(
          'UPDATE academy_courses SET is_bookmarked = 1, bookmarked_at = COALESCE(bookmarked_at, ?) WHERE id = ?'
        );
        for (const id of bookmarks) {
          if (typeof id !== 'string') continue;
          const info = stmt.run(nowIso, id);
          if (info.changes > 0) counts.bookmarks++;
        }
      }

      // 3. Recently viewed
      const recentlyViewed = safeJsonParse(
        payload.athenaeum_recently_viewed ?? payload.recentlyViewed,
        null
      );
      if (Array.isArray(recentlyViewed)) {
        migratedKeys.push('athenaeum_recently_viewed');
        const stmt = db.prepare(
          'UPDATE academy_courses SET last_viewed_at = COALESCE(last_viewed_at, ?) WHERE id = ?'
        );
        recentlyViewed.forEach((id, idx) => {
          if (typeof id !== 'string') return;
          const ts = new Date(Date.now() - idx * 1000).toISOString();
          const info = stmt.run(ts, id);
          if (info.changes > 0) counts.recentlyViewed++;
        });
      }

      // 4. Notes
      const notes = safeJsonParse(payload.athenaeum_notes ?? payload.notes, null);
      if (notes && typeof notes === 'object' && !Array.isArray(notes)) {
        migratedKeys.push('athenaeum_notes');
        const stmt = db.prepare(
          "UPDATE academy_courses SET note = ?, note_updated_at = ? WHERE id = ? AND (note IS NULL OR note = '')"
        );
        for (const [courseId, noteText] of Object.entries(notes)) {
          if (typeof noteText !== 'string' || !noteText.trim()) continue;
          const info = stmt.run(noteText, nowIso, courseId);
          if (info.changes > 0) counts.notes++;
        }
      }

      // 5. Collections (merge)
      const rawCols = payload.athenaeum_collections ?? payload.collections;
      if (rawCols) {
        const parsedCols = validateAndParseCollectionsJSON(rawCols);
        if (parsedCols.valid) {
          migratedKeys.push('athenaeum_collections');
          const merged = mergeCollections(readAllCollections(), parsedCols.collections, 'merge');
          db.prepare('DELETE FROM academy_collections').run();
          const insertCol = db.prepare(
            `INSERT INTO academy_collections (id, name, description, course_ids_json, color, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          );
          merged.forEach((col, idx) => {
            insertCol.run(
              col.id,
              col.name,
              col.description || '',
              JSON.stringify(col.courseIds || []),
              col.color || null,
              idx,
              col.createdAt || nowIso,
              nowIso
            );
          });
          counts.collections = parsedCols.collections.length;
        }
      }

      // 6. Completed lessons & completion log
      const logEntries = safeJsonParse(
        payload.athenaeum_lesson_completion_log ?? payload.lessonCompletionLog,
        []
      );
      const logMap = new Map();
      if (Array.isArray(logEntries)) {
        if (logEntries.length > 0) migratedKeys.push('athenaeum_lesson_completion_log');
        for (const entry of logEntries) {
          if (entry && entry.courseId && entry.lessonId != null) {
            logMap.set(`${entry.courseId}::${Number(entry.lessonId)}`, entry.completedAt || nowIso);
          }
        }
      }

      const completedMap = safeJsonParse(
        payload.athenaeum_completed_lessons ?? payload.completedLessons,
        null
      );
      if (completedMap && typeof completedMap === 'object' && !Array.isArray(completedMap)) {
        migratedKeys.push('athenaeum_completed_lessons');
        const courseExists = db.prepare('SELECT 1 FROM academy_courses WHERE id = ?');
        const upsertProgress = db.prepare(
          `INSERT INTO academy_lesson_progress (course_id, lesson_id, completed, completed_at, updated_at)
           VALUES (?, ?, 1, ?, ?)
           ON CONFLICT(course_id, lesson_id) DO UPDATE SET
             completed = 1,
             completed_at = COALESCE(academy_lesson_progress.completed_at, excluded.completed_at),
             updated_at = excluded.updated_at`
        );

        for (const [courseId, lessonIds] of Object.entries(completedMap)) {
          if (!Array.isArray(lessonIds) || !courseExists.get(courseId)) continue;
          for (const lid of lessonIds) {
            const numId = Number(lid);
            if (!Number.isFinite(numId) || numId <= 0) continue;
            const completedAt = logMap.get(`${courseId}::${numId}`) || nowIso;
            upsertProgress.run(courseId, numId, completedAt, nowIso);
            counts.completedLessons++;
          }
        }
      }

      // 7. Meta settings
      const setMeta = db.prepare(
        'INSERT INTO academy_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );

      const rawGoal = payload.athenaeum_weekly_goal ?? payload.weeklyGoal;
      if (rawGoal != null) {
        const g = Math.round(Number(rawGoal));
        if (Number.isFinite(g) && g >= 1 && g <= 30) {
          setMeta.run('weekly_goal', String(g));
          migratedKeys.push('athenaeum_weekly_goal');
        }
      }

      const lastCourse = payload.athenaeum_last_interacted_course ?? payload.lastInteractedCourseId;
      if (typeof lastCourse === 'string' && lastCourse.trim()) {
        setMeta.run('last_interacted_course', lastCourse.trim());
        migratedKeys.push('athenaeum_last_interacted_course');
      }

      const lastLesson = payload.athenaeum_last_interacted_lesson ?? payload.lastInteractedLessonId;
      if (lastLesson != null && Number.isFinite(Number(lastLesson))) {
        setMeta.run('last_interacted_lesson', String(Number(lastLesson)));
        migratedKeys.push('athenaeum_last_interacted_lesson');
      }

      const viewMode = payload.athenaeum_view_mode ?? payload.viewMode;
      if (viewMode === 'grid' || viewMode === 'list') {
        setMeta.run('view_mode', viewMode);
        migratedKeys.push('athenaeum_view_mode');
      }

      const lastSync = payload.athenaeum_last_sync ?? payload.lastSync;
      if (typeof lastSync === 'string' && lastSync.trim()) {
        setMeta.run('last_sync', lastSync.trim());
        migratedKeys.push('athenaeum_last_sync');
      }

      setMeta.run('legacy_localstorage_migrated', '1');
    });

    tx();

    if (typeof emit === 'function' && migratedKeys.length > 0) {
      try {
        emit('academy:changed', { reason: 'legacy-migrated', migratedKeys });
      } catch (_) {
        /* ignore */
      }
    }

    return { ok: true, migratedKeys, counts };
  }

  return {
    exportCollections,
    importCollections,
    validateAndParseCollectionsJSON,
    mergeCollections,
    importLegacyLocalStorage,
    exportFullBackup: (maybeDb) =>
      exportFullBackup(maybeDb && typeof maybeDb.prepare === 'function' ? maybeDb : db),
    importFullBackup: (arg1, arg2, arg3) => {
      if (arg1 && typeof arg1.prepare === 'function') {
        return importFullBackup(arg1, arg2, arg3, { emit });
      }
      return importFullBackup(db, arg1, arg2, { emit });
    },
    validateAndParseBackupJSON,
  };
}

function validateAndParseBackupJSON(rawInput) {
  let parsed;
  if (typeof rawInput === 'string') {
    if (!rawInput.trim()) {
      return { valid: false, error: 'Backup input is empty.' };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      return { valid: false, error: `Invalid JSON syntax: ${err.message}` };
    }
  } else if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    parsed = rawInput;
  } else {
    return { valid: false, error: 'Backup payload must be a JSON object.' };
  }

  if (parsed.version !== undefined && parsed.version !== BACKUP_VERSION) {
    return { valid: false, error: `Unsupported backup version: ${parsed.version}` };
  }

  const hasBackupMarker =
    parsed.format === BACKUP_FORMAT ||
    parsed.$schema === BACKUP_SCHEMA_URL ||
    'courses' in parsed ||
    'learningPaths' in parsed ||
    'lessonProgress' in parsed ||
    'bookmarks' in parsed ||
    'notes' in parsed ||
    'preferences' in parsed ||
    'courseLinks' in parsed;

  if (!hasBackupMarker) {
    return {
      valid: false,
      error: 'Unrecognized backup format: expected a corsoe-backup-v1 payload.',
    };
  }

  const warnings = [];
  const arrayOrEmpty = (val, label) => {
    if (val === undefined || val === null) return [];
    if (!Array.isArray(val)) {
      warnings.push(`"${label}" was not an array and was ignored.`);
      return [];
    }
    return val;
  };

  const courses = arrayOrEmpty(parsed.courses, 'courses').filter((c, i) => {
    if (!c || typeof c !== 'object' || !c.id || !c.title) {
      warnings.push(`Course #${i + 1} skipped (missing id or title).`);
      return false;
    }
    return true;
  });

  const rawCollections = arrayOrEmpty(parsed.collections, 'collections');
  const collections = [];
  for (let i = 0; i < rawCollections.length; i++) {
    const col = rawCollections[i];
    if (!col || typeof col !== 'object' || typeof col.name !== 'string' || !col.name.trim()) {
      warnings.push(`Collection #${i + 1} skipped (missing valid name).`);
      continue;
    }
    collections.push({
      id:
        typeof col.id === 'string' && col.id.trim()
          ? col.id.trim()
          : `col-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      name: col.name.trim(),
      description: typeof col.description === 'string' ? col.description.trim() : '',
      courseIds: Array.isArray(col.courseIds)
        ? Array.from(new Set(col.courseIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())))
        : [],
      createdAt:
        typeof col.createdAt === 'string' && !Number.isNaN(Date.parse(col.createdAt))
          ? col.createdAt
          : new Date().toISOString(),
      color: typeof col.color === 'string' ? col.color : undefined,
      sortOrder: Number.isFinite(Number(col.sortOrder)) ? Number(col.sortOrder) : i,
    });
  }

  const learningPaths = arrayOrEmpty(parsed.learningPaths, 'learningPaths').filter((p, i) => {
    if (!p || typeof p !== 'object' || !p.id || !p.title) {
      warnings.push(`Learning path #${i + 1} skipped (missing id or title).`);
      return false;
    }
    return true;
  });

  const bookmarks = arrayOrEmpty(parsed.bookmarks, 'bookmarks')
    .map((b) =>
      typeof b === 'string'
        ? { courseId: b, bookmarkedAt: null }
        : b && typeof b === 'object' && typeof b.courseId === 'string'
          ? { courseId: b.courseId, bookmarkedAt: b.bookmarkedAt || null }
          : null
    )
    .filter(Boolean);

  const recentlyViewed = arrayOrEmpty(parsed.recentlyViewed, 'recentlyViewed')
    .map((r) =>
      typeof r === 'string'
        ? { courseId: r, lastViewedAt: null }
        : r && typeof r === 'object' && typeof r.courseId === 'string'
          ? { courseId: r.courseId, lastViewedAt: r.lastViewedAt || null }
          : null
    )
    .filter(Boolean);

  const lessonProgress = arrayOrEmpty(parsed.lessonProgress, 'lessonProgress').filter((lp, i) => {
    if (!lp || typeof lp !== 'object' || !lp.courseId || !Number.isFinite(Number(lp.lessonId))) {
      warnings.push(`Lesson progress #${i + 1} skipped (invalid courseId or lessonId).`);
      return false;
    }
    return true;
  });

  let notes = [];
  if (Array.isArray(parsed.notes)) {
    notes = parsed.notes.filter((n) => n && typeof n === 'object' && typeof n.courseId === 'string' && typeof n.note === 'string');
  } else if (parsed.notes && typeof parsed.notes === 'object') {
    notes = Object.entries(parsed.notes)
      .filter(([, text]) => typeof text === 'string')
      .map(([courseId, note]) => ({ courseId, note, noteUpdatedAt: null }));
  }

  const preferences =
    parsed.preferences && typeof parsed.preferences === 'object' && !Array.isArray(parsed.preferences)
      ? parsed.preferences
      : {};

  const courseLinks = arrayOrEmpty(parsed.courseLinks, 'courseLinks').filter((l, i) => {
    if (!l || typeof l !== 'object' || !l.courseId || !l.targetType || !l.targetId) {
      warnings.push(`Course link #${i + 1} skipped (missing courseId, targetType, or targetId).`);
      return false;
    }
    return true;
  });

  return {
    valid: true,
    mode: parsed.mode === 'replace' || parsed.mode === 'merge' ? parsed.mode : undefined,
    data: {
      courses,
      collections,
      learningPaths,
      bookmarks,
      recentlyViewed,
      lessonProgress,
      notes,
      preferences,
      courseLinks,
    },
    warnings,
  };
}

function exportFullBackup(db) {
  if (!db) throw new Error('exportFullBackup requires a SQLite db instance');

  const courseRows = db.prepare('SELECT * FROM academy_courses ORDER BY repo_order ASC, created_at ASC').all();
  const courses = courseRows.map((row) => ({
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description || '',
    category: row.category || 'cs',
    subtopic: row.subtopic || '',
    instructor: row.instructor || '',
    institution: row.institution || '',
    platform: row.platform || 'YouTube',
    difficulty: row.difficulty || 'Introductory',
    durationHours: Number(row.duration_hours || 0),
    lectureCount: Number(row.lecture_count || 0),
    sourceUrl: row.source_url || '',
    playlistId: row.playlist_id || null,
    defaultVideoId: row.default_video_id || null,
    thumbnailPattern: row.thumbnail_pattern || 'algorithms-graph',
    prerequisites: safeJsonParse(row.prerequisites_json, []),
    learningOutcomes: safeJsonParse(row.learning_outcomes_json, []),
    modules: safeJsonParse(row.modules_json, []),
    year: Number(row.year || 2024),
    language: row.language || 'English',
    rating: Number(row.rating || 4.8),
    viewsEstimate: row.views_estimate || '',
    format: row.format || 'Full Lecture Series',
    repoOrder: Number(row.repo_order || 0),
    repoSource: row.repo_source || 'custom',
    isCustom: Boolean(row.is_custom),
    isSynced: Boolean(row.is_synced),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  }));

  const collections = db
    .prepare('SELECT * FROM academy_collections ORDER BY sort_order ASC, created_at ASC')
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description || '',
      courseIds: safeJsonParse(row.course_ids_json, []),
      color: row.color || undefined,
      sortOrder: Number(row.sort_order || 0),
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null,
    }));

  const bookmarks = courseRows
    .filter((r) => Boolean(r.is_bookmarked))
    .map((r) => ({ courseId: r.id, bookmarkedAt: r.bookmarked_at || null }));

  const recentlyViewed = courseRows
    .filter((r) => Boolean(r.last_viewed_at))
    .map((r) => ({ courseId: r.id, lastViewedAt: r.last_viewed_at }));

  const notes = courseRows
    .filter((r) => typeof r.note === 'string' && r.note.trim().length > 0)
    .map((r) => ({ courseId: r.id, note: r.note, noteUpdatedAt: r.note_updated_at || null }));

  const learningPaths = db
    .prepare('SELECT * FROM academy_learning_paths ORDER BY sort_order ASC')
    .all()
    .map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description || '',
      level: row.level || 'Intermediate',
      category: row.category || 'cs',
      totalHours: Number(row.total_hours || 0),
      courseIds: safeJsonParse(row.course_ids_json, []),
      highlights: safeJsonParse(row.highlights_json, []),
      sortOrder: Number(row.sort_order || 0),
    }));

  const lessonProgress = db
    .prepare('SELECT * FROM academy_lesson_progress ORDER BY course_id ASC, lesson_id ASC')
    .all()
    .map((row) => ({
      courseId: row.course_id,
      lessonId: Number(row.lesson_id),
      completed: Boolean(row.completed),
      completedAt: row.completed_at || null,
      videoPositionSec: Number(row.video_position_sec || 0),
      videoDurationSec: Number(row.video_duration_sec || 0),
      studySeconds: Number(row.study_seconds || 0),
      note: row.note || '',
      noteUpdatedAt: row.note_updated_at || null,
      lastWatchedAt: row.last_watched_at || null,
      updatedAt: row.updated_at || null,
    }));

  const preferences = {};
  for (const row of db.prepare('SELECT key, value FROM academy_meta').all()) {
    if (!INTERNAL_META_KEYS.has(row.key)) {
      preferences[row.key] = row.value;
    }
  }

  const courseLinks = db
    .prepare('SELECT * FROM academy_course_links ORDER BY id ASC')
    .all()
    .map((row) => ({
      id: row.id,
      courseId: row.course_id,
      lessonId: row.lesson_id != null ? Number(row.lesson_id) : null,
      targetType: row.target_type,
      targetId: row.target_id,
      page: row.page != null ? Number(row.page) : null,
      highlightId: row.highlight_id || null,
      quote: row.quote || null,
      relation: row.relation || 'related',
      label: row.label || null,
      createdAt: row.created_at || null,
    }));

  return {
    $schema: BACKUP_SCHEMA_URL,
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appName: COLLECTIONS_APP_NAME,
    exportedAt: new Date().toISOString(),
    counts: {
      courses: courses.length,
      collections: collections.length,
      bookmarks: bookmarks.length,
      recentlyViewed: recentlyViewed.length,
      learningPaths: learningPaths.length,
      lessonProgress: lessonProgress.length,
      notes: notes.length,
      preferences: Object.keys(preferences).length,
      courseLinks: courseLinks.length,
    },
    courses,
    collections,
    bookmarks,
    recentlyViewed,
    learningPaths,
    lessonProgress,
    notes,
    preferences,
    courseLinks,
  };
}

function importFullBackup(db, rawInput, mode, { emit = null } = {}) {
  if (!db) throw new Error('importFullBackup requires a SQLite db instance');

  const validation = validateAndParseBackupJSON(rawInput);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid backup payload');
  }

  const requestedMode = mode !== undefined && mode !== null ? mode : validation.mode;
  const effectiveMode = requestedMode === 'replace' ? 'replace' : 'merge';
  const { data, warnings } = validation;
  const nowIso = new Date().toISOString();

  const counts = {
    courses: 0,
    collections: 0,
    learningPaths: 0,
    bookmarks: 0,
    recentlyViewed: 0,
    notes: 0,
    lessonProgress: 0,
    courseLinks: 0,
    preferences: 0,
  };
  let duplicatesSkipped = 0;

  const tx = db.transaction(() => {
    if (effectiveMode === 'replace') {
      db.prepare('DELETE FROM academy_course_links').run();
      db.prepare('DELETE FROM academy_lesson_progress').run();
      db.prepare('DELETE FROM academy_collections').run();
      db.prepare('DELETE FROM academy_learning_paths').run();
      db.prepare('DELETE FROM academy_courses').run();
      db.prepare("DELETE FROM academy_meta WHERE key NOT IN ('academy.schema', 'seeded')").run();
    }

    // 1. Courses (deduplicated by id, normalized sourceUrl, normalized title)
    const existingCourseRows = db.prepare('SELECT id, title, source_url FROM academy_courses').all();
    const seenIds = new Set(existingCourseRows.map((r) => r.id));
    const seenUrls = new Set(existingCourseRows.map((r) => normalizeCourseUrl(r.source_url)).filter(Boolean));
    const seenTitles = new Set(existingCourseRows.map((r) => normalizeCourseTitle(r.title)).filter(Boolean));

    const insertCourse = db.prepare(
      `INSERT OR IGNORE INTO academy_courses (
        id, code, title, description, category, subtopic, instructor, institution,
        platform, difficulty, duration_hours, lecture_count, source_url,
        playlist_id, default_video_id, thumbnail_pattern,
        prerequisites_json, learning_outcomes_json, modules_json,
        year, language, rating, views_estimate, format,
        repo_order, repo_source, is_custom, is_synced, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?
      )`
    );

    for (const c of data.courses) {
      const id = String(c.id).trim();
      const normUrl = normalizeCourseUrl(c.sourceUrl);
      const normTitle = normalizeCourseTitle(c.title);

      if (
        seenIds.has(id) ||
        (effectiveMode === 'merge' && ((normUrl && seenUrls.has(normUrl)) || (normTitle && seenTitles.has(normTitle))))
      ) {
        duplicatesSkipped++;
        continue;
      }

      const info = insertCourse.run(
        id,
        String(c.code || 'CUSTOM'),
        String(c.title),
        String(c.description || ''),
        String(c.category || 'cs'),
        String(c.subtopic || ''),
        String(c.instructor || ''),
        String(c.institution || ''),
        String(c.platform || 'YouTube'),
        String(c.difficulty || 'Intermediate'),
        Number(c.durationHours || 0),
        Number(c.lectureCount || 0),
        String(c.sourceUrl || ''),
        c.playlistId || null,
        c.defaultVideoId || null,
        String(c.thumbnailPattern || 'algorithms-graph'),
        JSON.stringify(Array.isArray(c.prerequisites) ? c.prerequisites : []),
        JSON.stringify(Array.isArray(c.learningOutcomes) ? c.learningOutcomes : []),
        JSON.stringify(Array.isArray(c.modules) ? c.modules : []),
        Number(c.year || 2024),
        String(c.language || 'English'),
        Number(c.rating || 4.8),
        String(c.viewsEstimate || ''),
        String(c.format || 'Full Lecture Series'),
        Number(c.repoOrder || 0),
        String(c.repoSource || (c.isCustom ? 'custom' : 'cs-video-courses')),
        c.isCustom ? 1 : 0,
        c.isSynced ? 1 : 0,
        c.createdAt || nowIso,
        c.updatedAt || nowIso
      );
      if (info.changes > 0) {
        counts.courses++;
        seenIds.add(id);
        if (normUrl) seenUrls.add(normUrl);
        if (normTitle) seenTitles.add(normTitle);
      }
    }

    // 2. Collections
    if (data.collections.length > 0 || effectiveMode === 'replace') {
      const existingCols = db
        .prepare('SELECT * FROM academy_collections ORDER BY sort_order ASC, created_at ASC')
        .all()
        .map((row) => ({
          id: row.id,
          name: row.name,
          description: row.description || '',
          courseIds: safeJsonParse(row.course_ids_json, []),
          createdAt: row.created_at || nowIso,
          color: row.color || undefined,
        }));
      const mergedCols = mergeCollections(existingCols, data.collections, effectiveMode);
      db.prepare('DELETE FROM academy_collections').run();
      const insertCol = db.prepare(
        `INSERT INTO academy_collections (id, name, description, course_ids_json, color, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      mergedCols.forEach((col, idx) => {
        insertCol.run(
          col.id,
          col.name,
          col.description || '',
          JSON.stringify(col.courseIds || []),
          col.color || null,
          idx,
          col.createdAt || nowIso,
          nowIso
        );
      });
      counts.collections = data.collections.length;
    }

    // 3. Learning paths
    const insertPath = db.prepare(
      `INSERT OR IGNORE INTO academy_learning_paths (
        id, title, description, level, category, total_hours, course_ids_json, highlights_json, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    data.learningPaths.forEach((p, idx) => {
      const info = insertPath.run(
        String(p.id),
        String(p.title),
        String(p.description || ''),
        String(p.level || 'Intermediate'),
        String(p.category || 'cs'),
        Number(p.totalHours || 0),
        JSON.stringify(Array.isArray(p.courseIds) ? p.courseIds : []),
        JSON.stringify(Array.isArray(p.highlights) ? p.highlights : []),
        Number.isFinite(Number(p.sortOrder)) ? Number(p.sortOrder) : idx
      );
      if (info.changes > 0) counts.learningPaths++;
      else duplicatesSkipped++;
    });

    // 4. Bookmarks
    const bookmarkStmt = db.prepare(
      'UPDATE academy_courses SET is_bookmarked = 1, bookmarked_at = COALESCE(bookmarked_at, ?) WHERE id = ?'
    );
    for (const b of data.bookmarks) {
      const info = bookmarkStmt.run(b.bookmarkedAt || nowIso, b.courseId);
      if (info.changes > 0) counts.bookmarks++;
    }

    // 5. Recently viewed
    const recentStmt = db.prepare(
      'UPDATE academy_courses SET last_viewed_at = COALESCE(last_viewed_at, ?) WHERE id = ?'
    );
    for (const r of data.recentlyViewed) {
      const info = recentStmt.run(r.lastViewedAt || nowIso, r.courseId);
      if (info.changes > 0) counts.recentlyViewed++;
    }

    // 6. Notes
    const noteStmt =
      effectiveMode === 'replace'
        ? db.prepare('UPDATE academy_courses SET note = ?, note_updated_at = ? WHERE id = ?')
        : db.prepare(
            "UPDATE academy_courses SET note = ?, note_updated_at = ? WHERE id = ? AND (note IS NULL OR note = '')"
          );
    for (const n of data.notes) {
      if (!n.note || !n.note.trim()) continue;
      const info = noteStmt.run(n.note, n.noteUpdatedAt || nowIso, n.courseId);
      if (info.changes > 0) counts.notes++;
    }

    // 7. Lesson progress (completion + video positions + study seconds + lesson notes)
    const courseExists = db.prepare('SELECT 1 FROM academy_courses WHERE id = ?');
    const upsertProgress = db.prepare(
      `INSERT INTO academy_lesson_progress (
        course_id, lesson_id, completed, completed_at, video_position_sec, video_duration_sec,
        study_seconds, note, note_updated_at, last_watched_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(course_id, lesson_id) DO UPDATE SET
        completed = MAX(academy_lesson_progress.completed, excluded.completed),
        completed_at = COALESCE(academy_lesson_progress.completed_at, excluded.completed_at),
        video_position_sec = CASE
          WHEN excluded.video_position_sec > academy_lesson_progress.video_position_sec THEN excluded.video_position_sec
          ELSE academy_lesson_progress.video_position_sec
        END,
        video_duration_sec = CASE
          WHEN excluded.video_duration_sec > 0 THEN excluded.video_duration_sec
          ELSE academy_lesson_progress.video_duration_sec
        END,
        study_seconds = MAX(academy_lesson_progress.study_seconds, excluded.study_seconds),
        note = COALESCE(NULLIF(academy_lesson_progress.note, ''), excluded.note),
        note_updated_at = COALESCE(academy_lesson_progress.note_updated_at, excluded.note_updated_at),
        last_watched_at = COALESCE(excluded.last_watched_at, academy_lesson_progress.last_watched_at),
        updated_at = excluded.updated_at`
    );
    for (const lp of data.lessonProgress) {
      const cid = String(lp.courseId);
      const lid = Number(lp.lessonId);
      if (!Number.isFinite(lid) || lid <= 0 || !courseExists.get(cid)) continue;
      const completed = lp.completed ? 1 : 0;
      const completedAt = completed ? lp.completedAt || nowIso : null;
      upsertProgress.run(
        cid,
        lid,
        completed,
        completedAt,
        Number(lp.videoPositionSec || 0),
        Number(lp.videoDurationSec || 0),
        Number(lp.studySeconds || 0),
        lp.note || '',
        lp.noteUpdatedAt || null,
        lp.lastWatchedAt || null,
        lp.updatedAt || nowIso
      );
      counts.lessonProgress++;
    }

    // 8. Course links (deduplicated by natural key)
    const linkExists = db.prepare(
      `SELECT 1 FROM academy_course_links
       WHERE course_id = ?
         AND COALESCE(lesson_id, -1) = COALESCE(?, -1)
         AND target_type = ?
         AND target_id = ?
         AND COALESCE(page, -1) = COALESCE(?, -1)
         AND COALESCE(highlight_id, '') = COALESCE(?, '')`
    );
    const insertLink = db.prepare(
      `INSERT INTO academy_course_links (
        course_id, lesson_id, target_type, target_id, page, highlight_id, quote, relation, label, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const l of data.courseLinks) {
      const cid = String(l.courseId);
      if (!courseExists.get(cid)) continue;
      const lid = l.lessonId != null ? Number(l.lessonId) : null;
      const page = l.page != null ? Number(l.page) : null;
      const hid = l.highlightId || null;
      if (linkExists.get(cid, lid, String(l.targetType), String(l.targetId), page, hid)) {
        duplicatesSkipped++;
        continue;
      }
      insertLink.run(
        cid,
        lid,
        String(l.targetType),
        String(l.targetId),
        page,
        hid,
        l.quote || null,
        String(l.relation || 'related'),
        l.label || null,
        l.createdAt || nowIso
      );
      counts.courseLinks++;
    }

    // 9. Preferences (academy_meta)
    const setPref =
      effectiveMode === 'replace'
        ? db.prepare('INSERT INTO academy_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        : db.prepare('INSERT OR IGNORE INTO academy_meta (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(data.preferences)) {
      if (!k || INTERNAL_META_KEYS.has(k) || v === undefined || v === null) continue;
      const info = setPref.run(String(k), String(v));
      if (info.changes > 0) counts.preferences++;
    }
  });

  tx();

  if (typeof emit === 'function') {
    try {
      emit('academy:changed', { reason: 'full-backup-imported', mode: effectiveMode, counts });
    } catch (_) {
      /* ignore emit errors */
    }
  }

  return {
    ok: true,
    mode: effectiveMode,
    counts,
    duplicatesSkipped,
    warnings,
  };
}

module.exports = {
  createAcademyTransfer,
  validateAndParseCollectionsJSON,
  mergeCollections,
  validateAndParseBackupJSON,
  exportFullBackup,
  importFullBackup,
  COLLECTIONS_SCHEMA_URL,
  COLLECTIONS_APP_NAME,
  COLLECTIONS_VERSION,
  BACKUP_SCHEMA_URL,
  BACKUP_FORMAT,
  BACKUP_VERSION,
};
