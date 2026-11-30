/* ============================================================================
   Academy Service.

   Owns all SQLite persistence and business rules for the Academy subsystem:
   courses, custom courses, bookmarks, recently viewed, notes, lesson progress,
   video playback positions, study analytics (Monday-start weeks), weekly goal,
   user collections, and learning paths.
   ========================================================================== */

'use strict';

const { ensureAcademySchema, seedAcademyCatalog, DEFAULT_PREFERENCES } = require('./schema');
const { buildCategoriesTaxonomy } = require('./catalog-data');
const { estimateReadingTime } = require('./reading-time');

const DEFAULT_WEEKLY_GOAL = 5;
const MIN_WEEKLY_GOAL = 1;
const MAX_WEEKLY_GOAL = 30;

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function clampWeeklyGoal(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return DEFAULT_WEEKLY_GOAL;
  return Math.max(MIN_WEEKLY_GOAL, Math.min(MAX_WEEKLY_GOAL, num));
}

/** Returns local Monday 00:00:00.000 for any given Date. */
function getStartOfWeek(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay(); // 0 = Sun, 1 = Mon ...
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function toWeekKey(monday) {
  const y = monday.getFullYear();
  const m = String(monday.getMonth() + 1).padStart(2, '0');
  const d = String(monday.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatShortDate(date) {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function parseViewsEstimate(str) {
  if (!str) return 0;
  const match = String(str).replace(/,/g, '').match(/([\d.]+)\s*([kKmM]?)/);
  if (!match) return 0;
  const num = parseFloat(match[1]);
  if (!Number.isFinite(num)) return 0;
  const suffix = (match[2] || '').toLowerCase();
  if (suffix === 'm') return num * 1_000_000;
  if (suffix === 'k') return num * 1_000;
  return num;
}

function rowToCourse(row) {
  if (!row) return null;
  const course = {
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
    playlistId: row.playlist_id || undefined,
    defaultVideoId: row.default_video_id || undefined,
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
    isBookmarked: Boolean(row.is_bookmarked),
    bookmarkedAt: row.bookmarked_at || null,
    lastViewedAt: row.last_viewed_at || null,
    note: row.note || '',
    noteUpdatedAt: row.note_updated_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
  course.readingTime = estimateReadingTime(course);
  return course;
}

function rowToCollection(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    courseIds: safeJsonParse(row.course_ids_json, []),
    color: row.color || undefined,
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || null,
  };
}

function rowToLearningPath(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    level: row.level || 'Intermediate',
    category: row.category || 'cs',
    totalHours: Number(row.total_hours || 0),
    courseIds: safeJsonParse(row.course_ids_json, []),
    highlights: safeJsonParse(row.highlights_json, []),
    sortOrder: Number(row.sort_order || 0),
  };
}

function createAcademyService({ db, emit = null, log = console } = {}) {
  if (!db) throw new Error('createAcademyService requires a SQLite db instance');

  ensureAcademySchema(db);
  seedAcademyCatalog(db);

  function notify(reason, payload = {}) {
    if (typeof emit !== 'function') return;
    try {
      emit('academy:changed', { reason, ...payload });
    } catch (err) {
      if (log && typeof log.warn === 'function') {
        log.warn('[academy] emit error:', err.message);
      }
    }
  }

  function getMeta(key, fallback = null) {
    const row = db.prepare('SELECT value FROM academy_meta WHERE key = ?').get(String(key));
    return row ? row.value : fallback;
  }

  function setMeta(key, value) {
    db.prepare(
      'INSERT INTO academy_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(String(key), String(value));
  }

  function requireCourseRow(courseId) {
    const id = String(courseId || '').trim();
    if (!id) throw new Error('courseId is required');
    const row = db.prepare('SELECT * FROM academy_courses WHERE id = ?').get(id);
    if (!row) throw new Error(`Course not found: ${id}`);
    return row;
  }

  function listCollections() {
    const rows = db
      .prepare('SELECT * FROM academy_collections ORDER BY sort_order ASC, created_at ASC')
      .all();
    return rows.map(rowToCollection);
  }

  function listLearningPaths() {
    const rows = db
      .prepare('SELECT * FROM academy_learning_paths ORDER BY sort_order ASC')
      .all();
    return rows.map(rowToLearningPath);
  }

  function sortCoursesList(courses, sort = 'repo') {
    const list = [...courses];
    switch (sort) {
      case 'popular':
        return list.sort((a, b) => {
          const diff = parseViewsEstimate(b.viewsEstimate) - parseViewsEstimate(a.viewsEstimate);
          return diff !== 0 ? diff : b.rating - a.rating;
        });
      case 'rating':
        return list.sort((a, b) => b.rating - a.rating || a.repoOrder - b.repoOrder);
      case 'duration-asc':
        return list.sort((a, b) => a.durationHours - b.durationHours);
      case 'duration-desc':
        return list.sort((a, b) => b.durationHours - a.durationHours);
      case 'lectures':
        return list.sort((a, b) => b.lectureCount - a.lectureCount);
      case 'code':
        return list.sort((a, b) => String(a.code).localeCompare(String(b.code)));
      case 'title':
        return list.sort((a, b) => String(a.title).localeCompare(String(b.title)));
      case 'repo':
      default:
        return list.sort((a, b) => a.repoOrder - b.repoOrder);
    }
  }

  function listCourses(filters = {}) {
    const rows = db
      .prepare('SELECT * FROM academy_courses ORDER BY repo_order ASC, created_at ASC')
      .all();
    let courses = rows.map(rowToCourse);

    if (filters.category && filters.category !== 'all') {
      courses = courses.filter((c) => c.category === filters.category);
    }

    if (filters.repoSource && filters.repoSource !== 'all') {
      courses = courses.filter((c) => c.repoSource === filters.repoSource);
    }

    const subtopics = Array.isArray(filters.subtopics)
      ? filters.subtopics
      : filters.subtopic
        ? [filters.subtopic]
        : [];
    if (subtopics.length > 0) {
      const subSet = new Set(subtopics);
      courses = courses.filter((c) => subSet.has(c.subtopic));
    }

    const difficulties = Array.isArray(filters.difficulties)
      ? filters.difficulties
      : filters.difficulty
        ? [filters.difficulty]
        : [];
    if (difficulties.length > 0) {
      const diffSet = new Set(difficulties);
      courses = courses.filter((c) => diffSet.has(c.difficulty));
    }

    const platforms = Array.isArray(filters.platforms)
      ? filters.platforms
      : filters.platform
        ? [filters.platform]
        : [];
    if (platforms.length > 0) {
      const platSet = new Set(platforms);
      courses = courses.filter((c) => platSet.has(c.platform) || platSet.has(c.institution));
    }

    if (Array.isArray(filters.institutions) && filters.institutions.length > 0) {
      const instSet = new Set(filters.institutions);
      courses = courses.filter((c) => instSet.has(c.institution));
    }

    if (filters.showOnlyBookmarked || filters.bookmarked) {
      courses = courses.filter((c) => c.isBookmarked);
    }

    if (filters.collectionId) {
      const col = db
        .prepare('SELECT course_ids_json FROM academy_collections WHERE id = ?')
        .get(String(filters.collectionId));
      const ids = new Set(col ? safeJsonParse(col.course_ids_json, []) : []);
      courses = courses.filter((c) => ids.has(c.id));
    }

    if (filters.learningPathId) {
      const lp = db
        .prepare('SELECT course_ids_json FROM academy_learning_paths WHERE id = ?')
        .get(String(filters.learningPathId));
      const ids = new Set(lp ? safeJsonParse(lp.course_ids_json, []) : []);
      courses = courses.filter((c) => ids.has(c.id));
    }

    if (filters.search && String(filters.search).trim()) {
      const q = String(filters.search).trim().toLowerCase();
      courses = courses.filter((c) => {
        const prereqMatch =
          Array.isArray(c.prerequisites) &&
          c.prerequisites.some((p) => String(p || '').toLowerCase().includes(q));
        const moduleMatch =
          Array.isArray(c.modules) &&
          c.modules.some(
            (m) =>
              String((m && m.title) || '').toLowerCase().includes(q) ||
              String((m && m.topic) || '').toLowerCase().includes(q)
          );
        return (
          c.title.toLowerCase().includes(q) ||
          c.code.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.instructor.toLowerCase().includes(q) ||
          c.institution.toLowerCase().includes(q) ||
          c.subtopic.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q) ||
          prereqMatch ||
          moduleMatch
        );
      });
    }

    if (filters.recentlyViewed) {
      courses = courses
        .filter((c) => Boolean(c.lastViewedAt))
        .sort((a, b) => String(b.lastViewedAt).localeCompare(String(a.lastViewedAt)));
      return courses;
    }

    return sortCoursesList(courses, filters.sort || 'repo');
  }

  function getCourse(courseId) {
    const id = String(courseId || '').trim();
    if (!id) return null;
    const row = db.prepare('SELECT * FROM academy_courses WHERE id = ?').get(id);
    if (!row) return null;

    const course = rowToCourse(row);
    const progressRows = db
      .prepare('SELECT * FROM academy_lesson_progress WHERE course_id = ? ORDER BY lesson_id ASC')
      .all(id);

    const completedLessons = [];
    const videoPositions = {};
    const lessonNotes = {};
    const studySeconds = {};
    for (const p of progressRows) {
      if (p.completed) completedLessons.push(Number(p.lesson_id));
      if (p.video_position_sec > 0 || p.last_watched_at) {
        videoPositions[p.lesson_id] = {
          positionSec: Number(p.video_position_sec || 0),
          durationSec: Number(p.video_duration_sec || 0),
          lastWatchedAt: p.last_watched_at || null,
        };
      }
      if (p.note && String(p.note).trim()) {
        lessonNotes[p.lesson_id] = {
          note: p.note,
          noteUpdatedAt: p.note_updated_at || null,
        };
      }
      if (Number(p.study_seconds || 0) > 0) {
        studySeconds[p.lesson_id] = Number(p.study_seconds);
      }
    }

    return {
      ...course,
      completedLessons,
      videoPositions,
      lessonNotes,
      studySeconds,
    };
  }

  function createCustomCourse(input = {}) {
    const title = String(input.title || '').trim();
    if (!title) throw new Error('Course title is required');

    const id =
      input.id && String(input.id).trim()
        ? String(input.id).trim()
        : `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const maxOrderRow = db.prepare('SELECT MAX(repo_order) AS maxOrder FROM academy_courses').get();
    const nextOrder = Number((maxOrderRow && maxOrderRow.maxOrder) || 0) + 1;

    const modules = Array.isArray(input.modules) && input.modules.length > 0
      ? input.modules.map((m, idx) => ({
          id: Number(m.id || idx + 1),
          title: String(m.title || `Lesson ${idx + 1}`),
          duration: String(m.duration || '45m'),
          ...(m.topic ? { topic: String(m.topic) } : {}),
          ...(m.youtubeId ? { youtubeId: String(m.youtubeId) } : {}),
        }))
      : [{ id: 1, title: `${title}: Overview`, duration: '45m' }];

    const prerequisites = Array.isArray(input.prerequisites)
      ? input.prerequisites.map((p) => String(p).trim()).filter(Boolean)
      : [];
    const learningOutcomes = Array.isArray(input.learningOutcomes)
      ? input.learningOutcomes.map((o) => String(o).trim()).filter(Boolean)
      : [];

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO academy_courses (
        id, code, title, description, category, subtopic, instructor, institution,
        platform, difficulty, duration_hours, lecture_count, source_url,
        playlist_id, default_video_id, thumbnail_pattern,
        prerequisites_json, learning_outcomes_json, modules_json,
        year, language, rating, views_estimate, format,
        repo_order, repo_source, is_custom, is_synced,
        is_bookmarked, note, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, 'custom', 1, 0,
        0, '', ?, ?
      )`
    ).run(
      id,
      String(input.code || `CUSTOM-${nextOrder}`).trim(),
      title,
      String(input.description || '').trim(),
      String(input.category || 'cs').trim(),
      String(input.subtopic || 'Custom Curriculum').trim(),
      String(input.instructor || 'Self-Directed').trim(),
      String(input.institution || 'Personal Library').trim(),
      String(input.platform || 'YouTube').trim(),
      String(input.difficulty || 'Intermediate').trim(),
      Number(input.durationHours || 10),
      Number(input.lectureCount || modules.length),
      String(input.sourceUrl || '').trim(),
      input.playlistId ? String(input.playlistId).trim() : null,
      input.defaultVideoId ? String(input.defaultVideoId).trim() : null,
      String(input.thumbnailPattern || 'algorithms-graph').trim(),
      JSON.stringify(prerequisites),
      JSON.stringify(learningOutcomes),
      JSON.stringify(modules),
      Number(input.year || new Date().getFullYear()),
      String(input.language || 'English').trim(),
      Number(input.rating || 5.0),
      String(input.viewsEstimate || 'Personal Course').trim(),
      String(input.format || 'Curated Video Lectures').trim(),
      Number(input.repoOrder || nextOrder),
      nowIso,
      nowIso
    );

    notify('course-created', { id });
    return getCourse(id);
  }

  function updateCourse(courseId, patch = {}) {
    const existing = requireCourseRow(courseId);
    const nowIso = new Date().toISOString();

    const next = {
      code: patch.code !== undefined ? String(patch.code) : existing.code,
      title: patch.title !== undefined ? String(patch.title) : existing.title,
      description: patch.description !== undefined ? String(patch.description) : existing.description,
      category: patch.category !== undefined ? String(patch.category) : existing.category,
      subtopic: patch.subtopic !== undefined ? String(patch.subtopic) : existing.subtopic,
      instructor: patch.instructor !== undefined ? String(patch.instructor) : existing.instructor,
      institution: patch.institution !== undefined ? String(patch.institution) : existing.institution,
      platform: patch.platform !== undefined ? String(patch.platform) : existing.platform,
      difficulty: patch.difficulty !== undefined ? String(patch.difficulty) : existing.difficulty,
      duration_hours:
        patch.durationHours !== undefined ? Number(patch.durationHours) : existing.duration_hours,
      lecture_count:
        patch.lectureCount !== undefined ? Number(patch.lectureCount) : existing.lecture_count,
      source_url: patch.sourceUrl !== undefined ? String(patch.sourceUrl) : existing.source_url,
      playlist_id:
        patch.playlistId !== undefined ? (patch.playlistId || null) : existing.playlist_id,
      default_video_id:
        patch.defaultVideoId !== undefined
          ? (patch.defaultVideoId || null)
          : existing.default_video_id,
      thumbnail_pattern:
        patch.thumbnailPattern !== undefined
          ? String(patch.thumbnailPattern)
          : existing.thumbnail_pattern,
      prerequisites_json:
        patch.prerequisites !== undefined
          ? JSON.stringify(patch.prerequisites)
          : existing.prerequisites_json,
      learning_outcomes_json:
        patch.learningOutcomes !== undefined
          ? JSON.stringify(patch.learningOutcomes)
          : existing.learning_outcomes_json,
      modules_json:
        patch.modules !== undefined ? JSON.stringify(patch.modules) : existing.modules_json,
      year: patch.year !== undefined ? Number(patch.year) : existing.year,
      language: patch.language !== undefined ? String(patch.language) : existing.language,
      rating: patch.rating !== undefined ? Number(patch.rating) : existing.rating,
      views_estimate:
        patch.viewsEstimate !== undefined ? String(patch.viewsEstimate) : existing.views_estimate,
      format: patch.format !== undefined ? String(patch.format) : existing.format,
      note: patch.note !== undefined ? String(patch.note) : existing.note,
      note_updated_at: patch.note !== undefined ? nowIso : existing.note_updated_at,
      is_bookmarked:
        patch.isBookmarked !== undefined ? (patch.isBookmarked ? 1 : 0) : existing.is_bookmarked,
      bookmarked_at:
        patch.isBookmarked !== undefined
          ? patch.isBookmarked
            ? nowIso
            : null
          : existing.bookmarked_at,
    };

    db.prepare(
      `UPDATE academy_courses SET
        code = ?, title = ?, description = ?, category = ?, subtopic = ?,
        instructor = ?, institution = ?, platform = ?, difficulty = ?,
        duration_hours = ?, lecture_count = ?, source_url = ?,
        playlist_id = ?, default_video_id = ?, thumbnail_pattern = ?,
        prerequisites_json = ?, learning_outcomes_json = ?, modules_json = ?,
        year = ?, language = ?, rating = ?, views_estimate = ?, format = ?,
        note = ?, note_updated_at = ?, is_bookmarked = ?, bookmarked_at = ?,
        updated_at = ?
      WHERE id = ?`
    ).run(
      next.code,
      next.title,
      next.description,
      next.category,
      next.subtopic,
      next.instructor,
      next.institution,
      next.platform,
      next.difficulty,
      next.duration_hours,
      next.lecture_count,
      next.source_url,
      next.playlist_id,
      next.default_video_id,
      next.thumbnail_pattern,
      next.prerequisites_json,
      next.learning_outcomes_json,
      next.modules_json,
      next.year,
      next.language,
      next.rating,
      next.views_estimate,
      next.format,
      next.note,
      next.note_updated_at,
      next.is_bookmarked,
      next.bookmarked_at,
      nowIso,
      existing.id
    );

    notify('course-updated', { id: existing.id });
    return getCourse(existing.id);
  }

  function deleteCustomCourse(courseId) {
    const id = String(courseId || '').trim();
    if (!id) return { deleted: false, reason: 'courseId is required' };
    const row = db.prepare('SELECT id, is_custom, repo_source FROM academy_courses WHERE id = ?').get(id);
    if (!row) return { deleted: false, reason: 'Course not found' };
    if (!row.is_custom && row.repo_source !== 'custom') {
      throw new Error('Only custom courses can be deleted');
    }

    const tx = db.transaction(() => {
      const cols = db.prepare('SELECT id, course_ids_json FROM academy_collections').all();
      const updateCol = db.prepare(
        'UPDATE academy_collections SET course_ids_json = ?, updated_at = ? WHERE id = ?'
      );
      const nowIso = new Date().toISOString();
      for (const col of cols) {
        const ids = safeJsonParse(col.course_ids_json, []);
        if (ids.includes(id)) {
          updateCol.run(JSON.stringify(ids.filter((cid) => cid !== id)), nowIso, col.id);
        }
      }
      db.prepare('DELETE FROM academy_courses WHERE id = ?').run(id);
      if (getMeta('last_interacted_course') === id) {
        db.prepare("DELETE FROM academy_meta WHERE key = 'last_interacted_course'").run();
      }
    });
    tx();

    notify('course-deleted', { id });
    return { deleted: true, id };
  }

  function toggleBookmark(courseId) {
    const row = requireCourseRow(courseId);
    const next = row.is_bookmarked ? 0 : 1;
    const nowIso = new Date().toISOString();
    db.prepare(
      'UPDATE academy_courses SET is_bookmarked = ?, bookmarked_at = ?, updated_at = ? WHERE id = ?'
    ).run(next, next ? nowIso : null, nowIso, row.id);

    const bookmarkedIds = db
      .prepare('SELECT id FROM academy_courses WHERE is_bookmarked = 1 ORDER BY bookmarked_at DESC')
      .all()
      .map((r) => r.id);

    notify('bookmark-toggled', { courseId: row.id, bookmarked: Boolean(next) });
    return { courseId: row.id, bookmarked: Boolean(next), bookmarkedIds };
  }

  function recordView(courseId, lessonId = null) {
    const row = requireCourseRow(courseId);
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE academy_courses SET last_viewed_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      row.id
    );
    setMeta('last_interacted_course', row.id);
    if (lessonId != null) {
      setMeta('last_interacted_lesson', String(Number(lessonId) || 1));
    }

    const recentlyViewedIds = db
      .prepare(
        'SELECT id FROM academy_courses WHERE last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC LIMIT 20'
      )
      .all()
      .map((r) => r.id);

    notify('course-viewed', { courseId: row.id, lessonId: lessonId != null ? Number(lessonId) : null });
    return {
      courseId: row.id,
      lessonId: lessonId != null ? Number(lessonId) : null,
      lastViewedAt: nowIso,
      recentlyViewedIds,
    };
  }

  function saveNote(courseId, noteText = '') {
    const row = requireCourseRow(courseId);
    const text = String(noteText ?? '');
    const nowIso = new Date().toISOString();
    db.prepare(
      'UPDATE academy_courses SET note = ?, note_updated_at = ?, updated_at = ? WHERE id = ?'
    ).run(text, nowIso, nowIso, row.id);

    notify('note-saved', { courseId: row.id });
    return { courseId: row.id, note: text, noteUpdatedAt: nowIso };
  }

  function saveLessonNote(courseId, lessonId, note = '') {
    const row = requireCourseRow(courseId);
    const lid = Number(lessonId);
    if (!Number.isFinite(lid) || lid <= 0) throw new Error('Valid lessonId is required');
    const text = String(note ?? '');
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO academy_lesson_progress (course_id, lesson_id, note, note_updated_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(course_id, lesson_id) DO UPDATE SET
         note = excluded.note,
         note_updated_at = excluded.note_updated_at,
         updated_at = excluded.updated_at`
    ).run(row.id, lid, text, nowIso, nowIso);

    notify('lesson-note-saved', { courseId: row.id, lessonId: lid });
    return { courseId: row.id, lessonId: lid, note: text, noteUpdatedAt: nowIso };
  }

  function getLessonNotes(courseId) {
    const row = requireCourseRow(courseId);
    const rows = db
      .prepare(
        "SELECT lesson_id, note, note_updated_at FROM academy_lesson_progress WHERE course_id = ? AND note != '' ORDER BY lesson_id ASC"
      )
      .all(row.id);

    const notes = {};
    const details = {};
    for (const r of rows) {
      notes[r.lesson_id] = r.note;
      details[r.lesson_id] = {
        lessonId: Number(r.lesson_id),
        note: r.note,
        noteUpdatedAt: r.note_updated_at || null,
      };
    }
    return { courseId: row.id, notes, details };
  }

  function recordStudyTime(courseId, lessonId, deltaSeconds) {
    const row = requireCourseRow(courseId);
    const lid = lessonId == null ? 1 : Number(lessonId);
    if (!Number.isFinite(lid) || lid <= 0) throw new Error('Valid lessonId is required');
    const delta = Math.max(0, Number(deltaSeconds) || 0);
    const nowIso = new Date().toISOString();

    if (delta > 0) {
      db.prepare(
        `INSERT INTO academy_lesson_progress (
          course_id, lesson_id, study_seconds, last_watched_at, updated_at
        ) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(course_id, lesson_id) DO UPDATE SET
          study_seconds = academy_lesson_progress.study_seconds + excluded.study_seconds,
          last_watched_at = COALESCE(academy_lesson_progress.last_watched_at, excluded.last_watched_at),
          updated_at = excluded.updated_at`
      ).run(row.id, lid, delta, nowIso, nowIso);
    }

    const lessonRow = db
      .prepare('SELECT study_seconds FROM academy_lesson_progress WHERE course_id = ? AND lesson_id = ?')
      .get(row.id, lid);
    const courseTotalRow = db
      .prepare('SELECT COALESCE(SUM(study_seconds), 0) AS total FROM academy_lesson_progress WHERE course_id = ?')
      .get(row.id);

    return {
      courseId: row.id,
      lessonId: lid,
      deltaSeconds: delta,
      lessonStudySeconds: Number((lessonRow && lessonRow.study_seconds) || 0),
      totalCourseStudySeconds: Number((courseTotalRow && courseTotalRow.total) || 0),
    };
  }

  function normalizePreferences(raw = {}) {
    const base = DEFAULT_PREFERENCES || {
      viewMode: 'grid',
      weeklyGoal: DEFAULT_WEEKLY_GOAL,
      themeOverride: 'system',
      autoplayNext: true,
      rememberVideoPosition: true,
      showReferenceSheet: false,
      defaultSort: 'repo',
      pageSize: 24,
      autoSyncRepos: false,
    };
    const merged = { ...base, ...(raw && typeof raw === 'object' ? raw : {}) };
    const allowedThemes = new Set(['system', 'light', 'dark']);
    const allowedSorts = new Set(['repo', 'popular', 'rating', 'duration-asc', 'duration-desc', 'lectures', 'code', 'title']);
    const rawPageSize = Math.round(Number(merged.pageSize));
    return {
      viewMode: merged.viewMode === 'list' ? 'list' : 'grid',
      weeklyGoal: clampWeeklyGoal(merged.weeklyGoal),
      themeOverride: allowedThemes.has(merged.themeOverride) ? merged.themeOverride : 'system',
      autoplayNext: Boolean(merged.autoplayNext),
      rememberVideoPosition: Boolean(merged.rememberVideoPosition),
      showReferenceSheet: Boolean(merged.showReferenceSheet),
      defaultSort: allowedSorts.has(merged.defaultSort) ? merged.defaultSort : 'repo',
      pageSize: Number.isFinite(rawPageSize) ? Math.max(6, Math.min(200, rawPageSize)) : 24,
      autoSyncRepos: Boolean(merged.autoSyncRepos),
    };
  }

  function getPreferences() {
    const stored = safeJsonParse(getMeta('preferences', ''), {});
    const viewModeMeta = getMeta('view_mode', null);
    const weeklyGoalMeta = getMeta('weekly_goal', null);
    return normalizePreferences({
      ...stored,
      ...(viewModeMeta !== null ? { viewMode: viewModeMeta } : {}),
      ...(weeklyGoalMeta !== null ? { weeklyGoal: Number(weeklyGoalMeta) } : {}),
    });
  }

  function setPreferences(patch = {}) {
    const current = getPreferences();
    const next = normalizePreferences({
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
    });
    setMeta('preferences', JSON.stringify(next));
    setMeta('view_mode', next.viewMode);
    setMeta('weekly_goal', String(next.weeklyGoal));
    notify('preferences-updated', next);
    return next;
  }

  function getCompletedLessonsMap() {
    const rows = db
      .prepare(
        'SELECT course_id, lesson_id, completed_at FROM academy_lesson_progress WHERE completed = 1 ORDER BY completed_at DESC'
      )
      .all();
    const completedLessons = {};
    const completionLog = [];
    for (const r of rows) {
      if (!completedLessons[r.course_id]) completedLessons[r.course_id] = [];
      completedLessons[r.course_id].push(Number(r.lesson_id));
      completionLog.push({
        courseId: r.course_id,
        lessonId: Number(r.lesson_id),
        completedAt: r.completed_at || new Date().toISOString(),
      });
    }
    return { completedLessons, completionLog };
  }

  function toggleLessonComplete(courseId, lessonId, completed = undefined) {
    const row = requireCourseRow(courseId);
    const lid = Number(lessonId);
    if (!Number.isFinite(lid) || lid <= 0) throw new Error('Valid lessonId is required');

    const existing = db
      .prepare('SELECT completed FROM academy_lesson_progress WHERE course_id = ? AND lesson_id = ?')
      .get(row.id, lid);

    const next =
      typeof completed === 'boolean' ? (completed ? 1 : 0) : existing && existing.completed ? 0 : 1;
    const nowIso = new Date().toISOString();
    const completedAt = next ? nowIso : null;

    db.prepare(
      `INSERT INTO academy_lesson_progress (course_id, lesson_id, completed, completed_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(course_id, lesson_id) DO UPDATE SET
         completed = excluded.completed,
         completed_at = excluded.completed_at,
         updated_at = excluded.updated_at`
    ).run(row.id, lid, next, completedAt, nowIso);

    setMeta('last_interacted_course', row.id);
    setMeta('last_interacted_lesson', String(lid));

    const { completedLessons, completionLog } = getCompletedLessonsMap();
    notify('lesson-toggled', { courseId: row.id, lessonId: lid, completed: Boolean(next) });
    return {
      courseId: row.id,
      lessonId: lid,
      completed: Boolean(next),
      completedAt,
      completedLessons: completedLessons[row.id] || [],
      completionLog,
    };
  }

  function updateVideoPosition(courseId, lessonId, positionSeconds, durationSeconds = null) {
    const row = requireCourseRow(courseId);
    const lid = Number(lessonId);
    if (!Number.isFinite(lid) || lid <= 0) throw new Error('Valid lessonId is required');
    const pos = Math.max(0, Number(positionSeconds) || 0);
    const dur = durationSeconds != null ? Math.max(0, Number(durationSeconds) || 0) : null;
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO academy_lesson_progress (
        course_id, lesson_id, video_position_sec, video_duration_sec, last_watched_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(course_id, lesson_id) DO UPDATE SET
        video_position_sec = excluded.video_position_sec,
        video_duration_sec = CASE WHEN excluded.video_duration_sec > 0 THEN excluded.video_duration_sec ELSE academy_lesson_progress.video_duration_sec END,
        last_watched_at = excluded.last_watched_at,
        updated_at = excluded.updated_at`
    ).run(row.id, lid, pos, dur || 0, nowIso, nowIso);

    setMeta('last_interacted_course', row.id);
    setMeta('last_interacted_lesson', String(lid));

    return {
      courseId: row.id,
      lessonId: lid,
      positionSeconds: pos,
      durationSeconds: dur,
      lastWatchedAt: nowIso,
    };
  }

  function setWeeklyGoal(goal) {
    const num = Math.round(Number(goal));
    if (!Number.isFinite(num)) throw new Error('Weekly goal must be a number between 1 and 30');
    const clamped = clampWeeklyGoal(num);
    setMeta('weekly_goal', String(clamped));
    notify('goal-updated', { weeklyGoal: clamped });
    return { weeklyGoal: clamped };
  }

  function getAnalytics(weeks = 8) {
    const weeksWindow = [4, 8, 12].includes(Number(weeks)) ? Number(weeks) : 8;
    const weeklyGoal = clampWeeklyGoal(getMeta('weekly_goal', String(DEFAULT_WEEKLY_GOAL)));

    const { completedLessons, completionLog } = getCompletedLessonsMap();

    const countsByWeek = new Map();
    for (const entry of completionLog) {
      const dt = new Date(entry.completedAt);
      if (Number.isNaN(dt.getTime())) continue;
      const monday = getStartOfWeek(dt);
      const key = toWeekKey(monday);
      countsByWeek.set(key, (countsByWeek.get(key) || 0) + 1);
    }

    const currentMonday = getStartOfWeek(new Date());
    const weeklyData = [];
    for (let i = weeksWindow - 1; i >= 0; i--) {
      const start = new Date(currentMonday);
      start.setDate(currentMonday.getDate() - i * 7);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      const key = toWeekKey(start);
      const count = countsByWeek.get(key) || 0;
      const isCurrentWeek = i === 0;

      weeklyData.push({
        weekKey: key,
        shortLabel: isCurrentWeek ? 'This Wk' : formatShortDate(start),
        rangeLabel: `${formatShortDate(start)} – ${formatShortDate(end)}`,
        completed: count,
        isCurrentWeek,
        metGoal: count >= weeklyGoal && count > 0,
      });
    }

    const totalInWindow = weeklyData.reduce((acc, b) => acc + b.completed, 0);
    const weeklyAverage = Math.round((totalInWindow / weeksWindow) * 10) / 10;

    // Consecutive active weeks streak ending this week (or last week if current week is still 0)
    let activeStreakWeeks = 0;
    const currentWeekKey = toWeekKey(currentMonday);
    const startOffset = (countsByWeek.get(currentWeekKey) || 0) > 0 ? 0 : 1;
    for (let w = startOffset; w < 52; w++) {
      const monday = new Date(currentMonday);
      monday.setDate(currentMonday.getDate() - w * 7);
      if ((countsByWeek.get(toWeekKey(monday)) || 0) > 0) {
        activeStreakWeeks++;
      } else {
        break;
      }
    }

    const courses = db.prepare('SELECT id, code, title, institution, lecture_count, modules_json FROM academy_courses').all();
    const courseById = new Map();
    const courseProgressList = [];
    for (const c of courses) {
      const modules = safeJsonParse(c.modules_json, []);
      courseById.set(c.id, { id: c.id, code: c.code, title: c.title, institution: c.institution, modules });
      const doneIds = completedLessons[c.id] || [];
      if (doneIds.length > 0) {
        const total = modules.length || Number(c.lecture_count) || 1;
        const doneCount = doneIds.length;
        const pct = Math.min(100, Math.round((doneCount / Math.max(1, total)) * 100));
        const nextLesson = modules.find((m) => !doneIds.includes(m.id)) || modules[0] || { id: 1 };
        courseProgressList.push({
          courseId: c.id,
          code: c.code,
          title: c.title,
          institution: c.institution,
          doneCount,
          total,
          pct,
          nextLessonId: nextLesson ? nextLesson.id : 1,
        });
      }
    }
    courseProgressList.sort((a, b) => b.doneCount - a.doneCount);

    const recentCompletions = completionLog.slice(0, 8).map((entry) => {
      const c = courseById.get(entry.courseId);
      const lesson = c && c.modules ? c.modules.find((m) => m.id === entry.lessonId) : null;
      return {
        courseId: entry.courseId,
        lessonId: entry.lessonId,
        completedAt: entry.completedAt,
        courseCode: c ? c.code : entry.courseId,
        courseTitle: c ? c.title : 'Course',
        lessonTitle: lesson ? lesson.title : `Lesson #${entry.lessonId}`,
      };
    });

    const studyRow = db
      .prepare('SELECT COALESCE(SUM(study_seconds), 0) AS total FROM academy_lesson_progress')
      .get();

    return {
      weeksWindow,
      weeklyGoal,
      weeklyData,
      thisWeekCount: countsByWeek.get(currentWeekKey) || 0,
      weeklyAverage,
      activeStreakWeeks,
      totalCompleted: completionLog.length,
      totalStudySeconds: Number((studyRow && studyRow.total) || 0),
      activeCoursesCount: courseProgressList.length,
      courseProgressList,
      recentCompletions,
    };
  }

  function createCollection(input = {}) {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Collection name is required');

    const id =
      input.id && String(input.id).trim()
        ? String(input.id).trim()
        : `col-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const courseIds = Array.isArray(input.courseIds)
      ? Array.from(new Set(input.courseIds.map((c) => String(c).trim()).filter(Boolean)))
      : [];
    const maxOrderRow = db.prepare('SELECT MAX(sort_order) AS maxOrder FROM academy_collections').get();
    const sortOrder = Number((maxOrderRow && maxOrderRow.maxOrder) || 0) + 1;
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO academy_collections (id, name, description, course_ids_json, color, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      name,
      String(input.description || '').trim(),
      JSON.stringify(courseIds),
      input.color ? String(input.color).trim() : null,
      sortOrder,
      nowIso,
      nowIso
    );

    const created = rowToCollection(
      db.prepare('SELECT * FROM academy_collections WHERE id = ?').get(id)
    );
    notify('collection-created', { id });
    return created;
  }

  function updateCollection(id, patch = {}) {
    const colId = String(id || '').trim();
    const existing = db.prepare('SELECT * FROM academy_collections WHERE id = ?').get(colId);
    if (!existing) throw new Error(`Collection not found: ${colId}`);

    const nowIso = new Date().toISOString();
    const nextName = patch.name !== undefined ? String(patch.name).trim() : existing.name;
    if (!nextName) throw new Error('Collection name cannot be empty');

    const nextDesc =
      patch.description !== undefined ? String(patch.description).trim() : existing.description;
    const nextCourseIds =
      patch.courseIds !== undefined
        ? JSON.stringify(
            Array.from(
              new Set(
                (Array.isArray(patch.courseIds) ? patch.courseIds : [])
                  .map((c) => String(c).trim())
                  .filter(Boolean)
              )
            )
          )
        : existing.course_ids_json;
    const nextColor =
      patch.color !== undefined ? (patch.color ? String(patch.color).trim() : null) : existing.color;

    db.prepare(
      `UPDATE academy_collections SET name = ?, description = ?, course_ids_json = ?, color = ?, updated_at = ? WHERE id = ?`
    ).run(nextName, nextDesc, nextCourseIds, nextColor, nowIso, colId);

    const updated = rowToCollection(
      db.prepare('SELECT * FROM academy_collections WHERE id = ?').get(colId)
    );
    notify('collection-updated', { id: colId });
    return updated;
  }

  function deleteCollection(id) {
    const colId = String(id || '').trim();
    const info = db.prepare('DELETE FROM academy_collections WHERE id = ?').run(colId);
    if (info.changes > 0) {
      notify('collection-deleted', { id: colId });
    }
    return { deleted: info.changes > 0, id: colId };
  }

  function toggleCourseInCollection(collectionId, courseId) {
    const colId = String(collectionId || '').trim();
    const cid = String(courseId || '').trim();
    if (!cid) throw new Error('courseId is required');
    const existing = db.prepare('SELECT * FROM academy_collections WHERE id = ?').get(colId);
    if (!existing) throw new Error(`Collection not found: ${colId}`);

    const currentIds = safeJsonParse(existing.course_ids_json, []);
    const exists = currentIds.includes(cid);
    const nextIds = exists ? currentIds.filter((id) => id !== cid) : [...currentIds, cid];
    const nowIso = new Date().toISOString();

    db.prepare('UPDATE academy_collections SET course_ids_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(nextIds),
      nowIso,
      colId
    );

    const collection = rowToCollection(
      db.prepare('SELECT * FROM academy_collections WHERE id = ?').get(colId)
    );
    notify('collection-updated', { id: colId, courseId: cid, added: !exists });
    return { collection, added: !exists };
  }

  function getStateSnapshot() {
    const courses = listCourses();
    const categories = buildCategoriesTaxonomy(courses);
    const collections = listCollections();
    const learningPaths = listLearningPaths();

    const bookmarkedIds = courses.filter((c) => c.isBookmarked).map((c) => c.id);
    const recentlyViewedIds = courses
      .filter((c) => Boolean(c.lastViewedAt))
      .sort((a, b) => String(b.lastViewedAt).localeCompare(String(a.lastViewedAt)))
      .slice(0, 20)
      .map((c) => c.id);

    const notes = {};
    for (const c of courses) {
      if (c.note && c.note.trim()) notes[c.id] = c.note;
    }

    const { completedLessons, completionLog } = getCompletedLessonsMap();

    const posRows = db
      .prepare(
        'SELECT course_id, lesson_id, video_position_sec, video_duration_sec, last_watched_at FROM academy_lesson_progress WHERE video_position_sec > 0 OR last_watched_at IS NOT NULL'
      )
      .all();
    const videoPositions = {};
    for (const p of posRows) {
      if (!videoPositions[p.course_id]) videoPositions[p.course_id] = {};
      videoPositions[p.course_id][p.lesson_id] = {
        positionSec: Number(p.video_position_sec || 0),
        durationSec: Number(p.video_duration_sec || 0),
        lastWatchedAt: p.last_watched_at || null,
      };
    }

    const preferences = getPreferences();
    const weeklyGoal = preferences.weeklyGoal;
    const viewMode = preferences.viewMode;
    const lastInteractedCourseId = getMeta('last_interacted_course', null);
    const lastInteractedLessonId = Number(getMeta('last_interacted_lesson', '1')) || 1;
    const lastSync = getMeta('last_sync', null);
    const analytics = getAnalytics(8);

    return {
      courses,
      categories,
      collections,
      learningPaths,
      bookmarkedIds,
      recentlyViewedIds,
      notes,
      completedLessons,
      completionLog,
      videoPositions,
      preferences,
      weeklyGoal,
      viewMode,
      lastInteractedCourseId,
      lastInteractedLessonId,
      lastSync,
      analytics,
    };
  }

  return {
    db,
    listCourses,
    getCourse,
    createCustomCourse,
    updateCourse,
    deleteCustomCourse,
    toggleBookmark,
    recordView,
    saveNote,
    saveLessonNote,
    getLessonNotes,
    recordStudyTime,
    getPreferences,
    setPreferences,
    toggleLessonComplete,
    updateVideoPosition,
    getAnalytics,
    setWeeklyGoal,
    listCollections,
    createCollection,
    updateCollection,
    deleteCollection,
    toggleCourseInCollection,
    listLearningPaths,
    getStateSnapshot,
  };
}

module.exports = {
  createAcademyService,
  getStartOfWeek,
  toWeekKey,
  clampWeeklyGoal,
};
