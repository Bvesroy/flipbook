/* ============================================================================
   Home Page Recommendation & Curation Engine.

   Provides:
   1. computeLocalRecommendations(snapshot, options) — deterministic, multi-signal
      local scoring for "Recently Read" and "Interested In / Recommended".
   2. getHomeRecommendations({ store, aiManager, forceRefresh, limit }) — runs
      the local engine first, optionally reranks with Gemini (or an active
      keyed AI provider) when configured, and caches AI results for 10 minutes.
   ========================================================================== */

const CACHE_TTL_MS = 10 * 60 * 1000;
const AI_TIMEOUT_MS = 15000;

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function tableExists(db, tableName) {
  if (!db || typeof db.prepare !== 'function') return false;
  try {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName);
    return Boolean(row);
  } catch (_) {
    return false;
  }
}

function resolveStoreDb(store) {
  if (!store) return null;
  if (typeof store.getDb === 'function') return store.getDb();
  if (store._db && typeof store._db.prepare === 'function') return store._db;
  return null;
}

function buildEmptyAcademyHub() {
  return {
    available: false,
    continueWatching: [],
    currentLearningPaths: [],
    recentlyOpenedCourses: [],
    weeklyProgress: {
      completedThisWeek: 0,
      weeklyGoal: 5,
      streakWeeks: 0
    },
    recommendedCourses: [],
    pendingLessons: [],
    recentStudyNotes: [],
    connectedResearch: []
  };
}

function getMondayWeekKey(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dayNum = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dayNum}`;
}

function buildAcademyHubPayload(store, local, options = {}) {
  const db = resolveStoreDb(store);
  if (!tableExists(db, 'academy_courses')) {
    return buildEmptyAcademyHub();
  }

  try {
    const courseRows = db.prepare(`
      SELECT id, code, title, description, category, subtopic, instructor, institution,
             platform, difficulty, duration_hours, lecture_count, thumbnail_pattern,
             prerequisites_json, learning_outcomes_json, modules_json, rating,
             is_bookmarked, last_viewed_at, note, note_updated_at, updated_at
      FROM academy_courses
    `).all();

    const courseById = new Map();
    const parsedCourses = [];
    for (const row of courseRows) {
      const modules = safeJsonParse(row.modules_json, []);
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
        lectureCount: Number(row.lecture_count || modules.length || 0),
        thumbnailPattern: row.thumbnail_pattern || 'algorithms-graph',
        prerequisites: safeJsonParse(row.prerequisites_json, []),
        learningOutcomes: safeJsonParse(row.learning_outcomes_json, []),
        modules,
        rating: Number(row.rating || 4.8),
        isBookmarked: Boolean(row.is_bookmarked),
        lastViewedAt: row.last_viewed_at || null,
        note: row.note || '',
        noteUpdatedAt: row.note_updated_at || row.updated_at || null
      };
      courseById.set(course.id, course);
      parsedCourses.push(course);
    }

    const completedMap = new Map();
    const progressRows = tableExists(db, 'academy_lesson_progress')
      ? db.prepare(`
          SELECT course_id, lesson_id, completed, completed_at,
                 video_position_sec, video_duration_sec, last_watched_at, updated_at
          FROM academy_lesson_progress
        `).all()
      : [];

    const countsByWeek = new Map();
    for (const p of progressRows) {
      if (p.completed) {
        if (!completedMap.has(p.course_id)) completedMap.set(p.course_id, new Set());
        completedMap.get(p.course_id).add(Number(p.lesson_id));
        const ts = parseTimestampMs(p.completed_at);
        if (ts != null) {
          const wk = getMondayWeekKey(new Date(ts));
          countsByWeek.set(wk, (countsByWeek.get(wk) || 0) + 1);
        }
      }
    }

    // 1. weeklyProgress
    let weeklyGoal = 5;
    if (tableExists(db, 'academy_meta')) {
      const goalRow = db.prepare('SELECT value FROM academy_meta WHERE key = ?').get('weekly_goal');
      const parsedGoal = goalRow ? Math.round(Number(goalRow.value)) : NaN;
      if (Number.isFinite(parsedGoal)) {
        weeklyGoal = clamp(parsedGoal, 1, 30);
      }
    }
    const now = new Date();
    const currentWeekKey = getMondayWeekKey(now);
    const completedThisWeek = countsByWeek.get(currentWeekKey) || 0;
    let streakWeeks = 0;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dow = monday.getDay();
    monday.setDate(monday.getDate() + (dow === 0 ? -6 : 1 - dow));
    monday.setHours(0, 0, 0, 0);
    const startOffset = completedThisWeek > 0 ? 0 : 1;
    for (let w = startOffset; w < 52; w++) {
      const checkDate = new Date(monday);
      checkDate.setDate(monday.getDate() - w * 7);
      if ((countsByWeek.get(getMondayWeekKey(checkDate)) || 0) > 0) {
        streakWeeks += 1;
      } else {
        break;
      }
    }

    // 2. continueWatching
    const watchedRows = progressRows
      .filter((p) => Number(p.video_position_sec || 0) > 0 || p.last_watched_at)
      .sort((a, b) => {
        const ta = parseTimestampMs(a.last_watched_at || a.updated_at) || 0;
        const tb = parseTimestampMs(b.last_watched_at || b.updated_at) || 0;
        return tb - ta;
      });
    const continueWatching = [];
    const seenCW = new Set();
    for (const w of watchedRows) {
      if (seenCW.has(w.course_id)) continue;
      const c = courseById.get(w.course_id);
      if (!c) continue;
      seenCW.add(w.course_id);
      const lesson = c.modules.find((m) => Number(m.id) === Number(w.lesson_id)) || c.modules[0] || { id: w.lesson_id, title: `Lesson ${w.lesson_id}` };
      const doneSet = completedMap.get(c.id) || new Set();
      const totalLessons = Math.max(1, c.modules.length || c.lectureCount || 1);
      const videoPct = Number(w.video_duration_sec || 0) > 0
        ? Math.min(100, Math.round((Number(w.video_position_sec) / Number(w.video_duration_sec)) * 100))
        : Math.min(100, Math.round((doneSet.size / totalLessons) * 100));
      continueWatching.push({
        courseId: c.id,
        code: c.code,
        title: c.title,
        institution: c.institution,
        category: c.category,
        lessonId: Number(lesson.id || w.lesson_id || 1),
        lessonTitle: lesson.title || `Lesson ${w.lesson_id}`,
        positionSec: Number(w.video_position_sec || 0),
        durationSec: Number(w.video_duration_sec || 0),
        lastWatchedAt: w.last_watched_at || w.updated_at || null,
        completedCount: doneSet.size,
        totalLessons,
        pct: videoPct
      });
      if (continueWatching.length >= 4) break;
    }

    // 3. recentlyOpenedCourses
    const recentlyOpenedCourses = parsedCourses
      .filter((c) => Boolean(c.lastViewedAt))
      .sort((a, b) => (parseTimestampMs(b.lastViewedAt) || 0) - (parseTimestampMs(a.lastViewedAt) || 0))
      .slice(0, 6)
      .map((c) => {
        const doneSet = completedMap.get(c.id) || new Set();
        const totalLessons = Math.max(1, c.modules.length || c.lectureCount || 1);
        const nextLesson = c.modules.find((m) => !doneSet.has(Number(m.id))) || c.modules[0] || { id: 1 };
        return {
          id: c.id,
          code: c.code,
          title: c.title,
          institution: c.institution,
          category: c.category,
          difficulty: c.difficulty,
          durationHours: c.durationHours,
          lectureCount: c.lectureCount,
          lastViewedAt: c.lastViewedAt,
          isBookmarked: c.isBookmarked,
          completedCount: doneSet.size,
          totalLessons,
          pct: Math.min(100, Math.round((doneSet.size / totalLessons) * 100)),
          nextLessonId: Number(nextLesson.id || 1)
        };
      });

    // 4. currentLearningPaths
    const pathRows = tableExists(db, 'academy_learning_paths')
      ? db.prepare(`
          SELECT id, title, description, level, category, total_hours, course_ids_json
          FROM academy_learning_paths
          ORDER BY sort_order ASC
        `).all()
      : [];
    const currentLearningPaths = pathRows.map((p) => {
      const courseIds = safeJsonParse(p.course_ids_json, []);
      let completedCourses = 0;
      let totalLessons = 0;
      let completedLessons = 0;
      let activeCourses = 0;
      let nextCourseId = courseIds[0] || null;
      let nextLessonId = 1;
      let foundNext = false;
      for (const cid of courseIds) {
        const c = courseById.get(cid);
        if (!c) continue;
        const doneSet = completedMap.get(cid) || new Set();
        const cTotal = Math.max(1, c.modules.length || c.lectureCount || 1);
        totalLessons += cTotal;
        completedLessons += doneSet.size;
        if (doneSet.size > 0 || c.lastViewedAt || c.isBookmarked) activeCourses += 1;
        if (doneSet.size >= cTotal && cTotal > 0) {
          completedCourses += 1;
        } else if (!foundNext) {
          nextCourseId = cid;
          const nextM = c.modules.find((m) => !doneSet.has(Number(m.id))) || c.modules[0];
          nextLessonId = nextM ? Number(nextM.id || 1) : 1;
          foundNext = true;
        }
      }
      const pct = totalLessons > 0 ? Math.min(100, Math.round((completedLessons / totalLessons) * 100)) : 0;
      return {
        id: p.id,
        title: p.title,
        description: p.description || '',
        level: p.level || 'Intermediate',
        category: p.category || 'cs',
        totalHours: Number(p.total_hours || 0),
        courseIds,
        completedCourses,
        totalCourses: courseIds.length,
        activeCourses,
        pct,
        nextCourseId,
        nextLessonId
      };
    })
      .sort((a, b) => (b.pct - a.pct) || (b.activeCourses - a.activeCourses))
      .slice(0, 4);

    // 5. pendingLessons (next uncompleted lessons from active/viewed/bookmarked courses)
    const pendingLessons = [];
    const activeCourses = parsedCourses
      .filter((c) => (completedMap.get(c.id)?.size || 0) > 0 || c.lastViewedAt || c.isBookmarked)
      .sort((a, b) => {
        const aDone = completedMap.get(a.id)?.size || 0;
        const bDone = completedMap.get(b.id)?.size || 0;
        if (aDone !== bDone) return bDone - aDone;
        return (parseTimestampMs(b.lastViewedAt) || 0) - (parseTimestampMs(a.lastViewedAt) || 0);
      });
    for (const c of activeCourses) {
      const doneSet = completedMap.get(c.id) || new Set();
      const nextLesson = c.modules.find((m) => !doneSet.has(Number(m.id)));
      if (!nextLesson) continue;
      pendingLessons.push({
        courseId: c.id,
        courseCode: c.code,
        courseTitle: c.title,
        institution: c.institution,
        lessonId: Number(nextLesson.id || 1),
        lessonTitle: nextLesson.title || 'Next Lesson',
        duration: nextLesson.duration || '',
        topic: nextLesson.topic || c.subtopic || ''
      });
      if (pendingLessons.length >= 6) break;
    }

    // 6. recentStudyNotes
    const recentStudyNotes = parsedCourses
      .filter((c) => c.note && c.note.trim().length > 0)
      .sort((a, b) => (parseTimestampMs(b.noteUpdatedAt) || 0) - (parseTimestampMs(a.noteUpdatedAt) || 0))
      .slice(0, 5)
      .map((c) => ({
        courseId: c.id,
        code: c.code,
        title: c.title,
        institution: c.institution,
        note: c.note.trim().slice(0, 220),
        noteUpdatedAt: c.noteUpdatedAt
      }));

    // 7. connectedResearch (from academy_course_links if table exists)
    let connectedResearch = [];
    if (tableExists(db, 'academy_course_links')) {
      const linkRows = db.prepare(`
        SELECT l.id, l.course_id, l.lesson_id, l.target_type, l.target_id, l.page,
               l.relation, l.label, l.quote, l.created_at,
               c.code AS course_code, c.title AS course_title
        FROM academy_course_links l
        LEFT JOIN academy_courses c ON c.id = l.course_id
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 6
      `).all();
      connectedResearch = linkRows.map((r) => ({
        id: r.id,
        courseId: r.course_id,
        courseCode: r.course_code || r.course_id,
        courseTitle: r.course_title || 'Course',
        lessonId: r.lesson_id == null ? null : Number(r.lesson_id),
        targetType: r.target_type,
        targetId: r.target_id,
        page: r.page == null ? null : Number(r.page),
        relation: r.relation || 'related',
        label: r.label || r.target_id,
        quote: r.quote || null,
        createdAt: r.created_at
      }));
    }

    // 8. recommendedCourses (matched against recent reading/research signals)
    const signalTokens = new Map();
    const addSignalTokens = (text, weight, label) => {
      for (const tok of tokenizeTitle(text)) {
        const prev = signalTokens.get(tok) || { weight: 0, label: label || tok };
        prev.weight += weight;
        if (!prev.label && label) prev.label = label;
        signalTokens.set(tok, prev);
      }
    };
    const profile = local && local.interestProfile ? local.interestProfile : {};
    for (const kw of (profile.topKeywords || []).slice(0, 12)) {
      addSignalTokens(kw.keyword, 3, kw.keyword);
    }
    for (const t of (profile.topTags || []).slice(0, 8)) {
      addSignalTokens(t.name, 4, t.name);
    }
    for (const col of (profile.topCollections || []).slice(0, 5)) {
      addSignalTokens(col.name, 3, col.name);
    }
    for (const book of (local && Array.isArray(local.recentlyRead) ? local.recentlyRead : []).slice(0, 6)) {
      addSignalTokens(book.title, 3.5, book.title);
      for (const t of (book.tags || [])) addSignalTokens(t.name, 3, t.name);
    }
    if (tableExists(db, 'research_papers')) {
      try {
        const paperRows = db.prepare(`
          SELECT title, keywords, domains FROM research_papers
          ORDER BY updated_at DESC LIMIT 12
        `).all();
        for (const pr of paperRows) {
          addSignalTokens(pr.title, 3, pr.title);
          const kws = safeJsonParse(pr.keywords, []);
          for (const k of kws) addSignalTokens(String(k), 3.5, String(k));
          const doms = safeJsonParse(pr.domains, []);
          for (const d of doms) addSignalTokens(String(d), 2.5, String(d));
        }
      } catch (_) {}
    }

    const maxRecs = clamp(Number(options.limit) || 6, 1, 12);
    const scoredCourses = parsedCourses.map((c) => {
      const doneSet = completedMap.get(c.id) || new Set();
      const totalLessons = Math.max(1, c.modules.length || c.lectureCount || 1);
      const isCompleted = doneSet.size >= totalLessons && c.modules.length > 0;
      const haystack = `${c.title} ${c.subtopic} ${c.category} ${c.description} ${(c.learningOutcomes || []).join(' ')}`;
      const cTokens = tokenizeTitle(haystack);
      let overlapScore = 0;
      let bestMatch = null;
      for (const tok of cTokens) {
        const sig = signalTokens.get(tok);
        if (sig) {
          overlapScore += sig.weight;
          if (!bestMatch || sig.weight > bestMatch.weight) {
            bestMatch = { token: tok, weight: sig.weight, label: sig.label };
          }
        }
      }
      const ratingBoost = Number(c.rating || 4.5) * 1.5;
      const activePenalty = isCompleted ? -20 : 0;
      const score = Math.round((overlapScore * 6 + ratingBoost + activePenalty) * 10) / 10;
      const reason = bestMatch
        ? `Matches your reading & research in ${capitalizeWord(bestMatch.token)}`
        : `${c.institution || c.category.toUpperCase()} · ${c.difficulty}`;
      return {
        id: c.id,
        code: c.code,
        title: c.title,
        institution: c.institution,
        category: c.category,
        subtopic: c.subtopic,
        difficulty: c.difficulty,
        durationHours: c.durationHours,
        lectureCount: c.lectureCount,
        rating: c.rating,
        score,
        reason
      };
    });
    scoredCourses.sort((a, b) => b.score - a.score || b.rating - a.rating);
    const recommendedCourses = scoredCourses.slice(0, maxRecs);

    return {
      available: true,
      continueWatching,
      currentLearningPaths,
      recentlyOpenedCourses,
      weeklyProgress: {
        completedThisWeek,
        weeklyGoal,
        streakWeeks
      },
      recommendedCourses,
      pendingLessons,
      recentStudyNotes,
      connectedResearch
    };
  } catch (err) {
    return buildEmptyAcademyHub();
  }
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'he',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'were',
  'will', 'with', 'you', 'your', 'about', 'after', 'all', 'also', 'any', 'but',
  'can', 'how', 'into', 'more', 'new', 'not', 'our', 'out', 'over', 'such',
  'than', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'under', 'up', 'use', 'using', 'what', 'when', 'where', 'which',
  'who', 'why', 'book', 'books', 'guide', 'handbook', 'manual', 'introduction',
  'intro', 'edition', 'ed', 'vol', 'volume', 'part', 'chapter', 'pdf', 'epub',
  'mobi', 'txt', 'doc', 'docx', 'second', 'third', 'fourth', 'revised'
]);

const recommendationCache = {
  signature: null,
  computedAtMs: 0,
  result: null
};

function clearRecommendationCache() {
  recommendationCache.signature = null;
  recommendationCache.computedAtMs = 0;
  recommendationCache.result = null;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function parseTimestampMs(ts) {
  if (ts == null || ts === '') return null;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : null;
  const raw = String(ts).trim();
  if (!raw) return null;
  // SQLite datetime('now') produces 'YYYY-MM-DD HH:MM:SS' in UTC without a Z suffix.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function ageInDays(ts, nowMs) {
  const ms = parseTimestampMs(ts);
  if (ms == null) return Infinity;
  return Math.max(0, (nowMs - ms) / 86400000);
}

function tokenizeTitle(title) {
  const raw = String(title || '').toLowerCase();
  if (!raw) return [];
  const parts = raw.split(/[^a-z0-9]+/g);
  const tokens = [];
  const seen = new Set();
  for (const part of parts) {
    if (!part || part.length < 2) continue;
    if (/^\d+$/.test(part) && part.length < 4) continue;
    if (STOPWORDS.has(part)) continue;
    if (!seen.has(part)) {
      seen.add(part);
      tokens.push(part);
    }
  }
  return tokens;
}

function capitalizeWord(word) {
  if (!word) return '';
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function mapOrObjGet(container, key) {
  if (!container || key == null) return undefined;
  if (container instanceof Map) {
    return container.get(key) ?? container.get(String(key)) ?? container.get(Number(key));
  }
  if (typeof container === 'object') {
    return container[key] ?? container[String(key)];
  }
  return undefined;
}

function normalizeTagEntry(tag) {
  if (!tag) return null;
  if (typeof tag === 'string') {
    const name = tag.trim();
    return name ? { id: name.toLowerCase(), name, color: 'slate', icon: 'tag' } : null;
  }
  const name = String(tag.name || tag.label || '').trim();
  if (!name) return null;
  return {
    id: tag.id ?? name.toLowerCase(),
    name,
    color: tag.color || 'slate',
    icon: tag.icon || 'tag'
  };
}

function normalizeCollectionEntry(col) {
  if (col == null) return null;
  if (typeof col === 'string' || typeof col === 'number') {
    return { id: String(col), name: String(col) };
  }
  const id = col.id ?? col.folder_id ?? col.category_id ?? col.name;
  const name = String(col.name || col.title || id || '').trim();
  if (!name) return null;
  return { id: String(id), name };
}

function normalizeSnapshot(snapshot) {
  const src = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const books = Array.isArray(src.books) ? src.books : [];

  const tagsByBookId = new Map();
  const addTagForBook = (bookId, rawTag) => {
    const tag = normalizeTagEntry(rawTag);
    if (!tag) return;
    const key = String(bookId);
    if (!tagsByBookId.has(key)) tagsByBookId.set(key, []);
    const list = tagsByBookId.get(key);
    if (!list.some((t) => String(t.id) === String(tag.id) || t.name.toLowerCase() === tag.name.toLowerCase())) {
      list.push(tag);
    }
  };

  if (src.tagsByBookId) {
    const entries = src.tagsByBookId instanceof Map
      ? src.tagsByBookId.entries()
      : Object.entries(src.tagsByBookId);
    for (const [bookId, list] of entries) {
      if (Array.isArray(list)) {
        for (const t of list) addTagForBook(bookId, t);
      }
    }
  }
  if (Array.isArray(src.bookTags)) {
    for (const row of src.bookTags) {
      if (row && row.book_id != null) {
        addTagForBook(row.book_id, row);
      }
    }
  }

  const collectionsByBookId = new Map();
  const addCollectionForBook = (bookId, rawCol) => {
    const col = normalizeCollectionEntry(rawCol);
    if (!col) return;
    const key = String(bookId);
    if (!collectionsByBookId.has(key)) collectionsByBookId.set(key, []);
    const list = collectionsByBookId.get(key);
    if (!list.some((c) => c.id === col.id)) {
      list.push(col);
    }
  };

  const collectionLookup = new Map();
  if (Array.isArray(src.collections)) {
    for (const col of src.collections) {
      const norm = normalizeCollectionEntry(col);
      if (norm) collectionLookup.set(norm.id, norm);
    }
  }

  if (src.collectionsByBookId) {
    const entries = src.collectionsByBookId instanceof Map
      ? src.collectionsByBookId.entries()
      : Object.entries(src.collectionsByBookId);
    for (const [bookId, list] of entries) {
      if (Array.isArray(list)) {
        for (const c of list) {
          const idStr = typeof c === 'object' && c != null ? String(c.id ?? c.name ?? '') : String(c);
          addCollectionForBook(bookId, collectionLookup.get(idStr) || c);
        }
      }
    }
  }
  if (Array.isArray(src.bookCollections)) {
    for (const row of src.bookCollections) {
      if (row && row.book_id != null) {
        const colId = String(row.collection_id ?? row.category_id ?? row.folder_id ?? '');
        addCollectionForBook(row.book_id, collectionLookup.get(colId) || row.name || colId);
      }
    }
  }

  const activityByBookId = new Map();
  const rawSignals = src.activitySignals;
  if (rawSignals) {
    const signalSource = rawSignals.byBookId || rawSignals;
    if (signalSource instanceof Map) {
      for (const [k, v] of signalSource.entries()) activityByBookId.set(String(k), v);
    } else if (typeof signalSource === 'object') {
      for (const [k, v] of Object.entries(signalSource)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          activityByBookId.set(String(k), v);
        }
      }
    }
  }

  for (const book of books) {
    if (!book || book.id == null) continue;
    const key = String(book.id);
    if (Array.isArray(book.tags)) {
      for (const t of book.tags) addTagForBook(key, t);
    }
    const colIds = book.collectionIds || book.categoryIds;
    if (Array.isArray(colIds)) {
      for (const cid of colIds) {
        addCollectionForBook(key, collectionLookup.get(String(cid)) || cid);
      }
    }
    if (book.folder_id != null) {
      addCollectionForBook(key, collectionLookup.get(String(book.folder_id)) || {
        id: String(book.folder_id),
        name: book.folder_name || `Collection ${book.folder_id}`
      });
    }
  }

  return { books, tagsByBookId, collectionsByBookId, activityByBookId };
}

function getBookSignals(book, activityByBookId) {
  const sig = activityByBookId.get(String(book.id)) || {};
  const pageCount = Math.max(0, Number(book.page_count ?? book.pageCount ?? 0) || 0);
  const lastPage = Math.max(0, Number(book.last_page ?? book.lastPage ?? sig.last_page ?? 0) || 0);
  const lastOpenedAt = book.last_opened_at ?? book.lastOpenedAt ?? sig.last_opened_at ?? null;
  const addedAt = book.added_at ?? book.addedAt ?? book.created_at ?? book.createdAt ?? null;
  const readingTimeMs = Math.max(0, Number(book.reading_time_ms ?? book.readingTimeMs ?? sig.reading_time_ms ?? 0) || 0);
  const openCount = Math.max(0, Number(book.open_count ?? book.openCount ?? sig.open_count ?? 0) || 0);
  const isFavorite = Boolean(book.is_favorite || book.favorite);
  const bookmarksCount = Math.max(0, Number(sig.bookmarks_count ?? book.bookmarks_count ?? 0) || 0);
  const highlightsCount = Math.max(0, Number(sig.highlights_count ?? book.highlights_count ?? 0) || 0);
  const notesCount = Math.max(0, Number(sig.notes_count ?? book.notes_count ?? 0) || 0);

  let progress = 0;
  if (pageCount > 0 && lastPage > 0) {
    progress = clamp(lastPage / pageCount, 0, 1);
  } else if (lastPage > 0) {
    progress = 0.15;
  }

  const format = String(book.format || inferFormatFromPath(book.path) || 'pdf').toLowerCase();
  const author = String(book.author || '').trim();

  return {
    pageCount,
    lastPage,
    lastOpenedAt,
    addedAt,
    readingTimeMs,
    openCount,
    isFavorite,
    bookmarksCount,
    highlightsCount,
    notesCount,
    progress,
    format,
    author
  };
}

function inferFormatFromPath(filePath) {
  if (!filePath) return '';
  const str = String(filePath);
  const dot = str.lastIndexOf('.');
  if (dot < 0 || dot === str.length - 1) return '';
  return str.slice(dot + 1).toLowerCase();
}

function buildRecentlyRead(books, normalized, nowMs, limit) {
  const scored = [];
  for (const book of books) {
    if (!book || book.id == null) continue;
    const sig = getBookSignals(book, normalized.activityByBookId);
    const hasOpened = Boolean(sig.lastOpenedAt);
    const hasActivePage = sig.lastPage > 0;
    if (!hasOpened && !hasActivePage) continue;

    const openedAge = hasOpened ? ageInDays(sig.lastOpenedAt, nowMs) : ageInDays(book.modified_at, nowMs);
    const recencyWeight = Number.isFinite(openedAge) ? Math.exp(-openedAge / 7) : 0.15;

    const isInProgress = sig.progress > 0 && sig.progress < 1;
    const momentumBoost = isInProgress ? 0.35 : (sig.progress >= 1 ? 0.05 : 0.1);

    const readingMinutes = sig.readingTimeMs / 60000;
    const timeDepth = Math.min(1, Math.log1p(readingMinutes) / Math.log1p(60));
    const openDepth = Math.min(1, Math.log1p(sig.openCount) / Math.log1p(10));
    const engagementDepth = 0.7 * timeDepth + 0.3 * openDepth;

    // Dampen accidental 1-second opens so they don't outrank real reading sessions.
    const isAccidentalOpen = sig.readingTimeMs > 0 && sig.readingTimeMs < 15000 && sig.lastPage <= 1 && sig.openCount <= 1;
    const accidentalFactor = isAccidentalOpen ? 0.25 : 1;

    const rawScore = (recencyWeight * 0.52 + momentumBoost * 0.25 + engagementDepth * 0.23) * accidentalFactor;
    const score = clamp(Math.round(rawScore * 100), 1, 100);

    const reasons = [];
    if (isInProgress) {
      reasons.push(`In progress · ${Math.round(sig.progress * 100)}%`);
    } else if (sig.progress >= 1) {
      reasons.push('Finished reading');
    }
    if (Number.isFinite(openedAge)) {
      if (openedAge < 1) reasons.push('Opened today');
      else if (openedAge < 3) reasons.push('Opened recently');
    }
    if (readingMinutes >= 15) {
      reasons.push(`${Math.round(readingMinutes)}m reading time`);
    }

    scored.push({
      ...book,
      is_favorite: sig.isFavorite ? 1 : 0,
      favorite: sig.isFavorite,
      tags: normalized.tagsByBookId.get(String(book.id)) || [],
      collections: normalized.collectionsByBookId.get(String(book.id)) || [],
      progress: Number(sig.progress.toFixed(3)),
      score,
      reasons
    });
  }

  scored.sort((a, b) => b.score - a.score || (parseTimestampMs(b.last_opened_at) || 0) - (parseTimestampMs(a.last_opened_at) || 0));
  return scored.slice(0, limit);
}

function buildInterestProfile(books, normalized, nowMs) {
  const tagMap = new Map();
  const collectionMap = new Map();
  const authorMap = new Map();
  const formatMap = new Map();
  const keywordMap = new Map();
  const engagedBooks = [];

  for (const book of books) {
    if (!book || book.id == null) continue;
    const sig = getBookSignals(book, normalized.activityByBookId);
    const tags = normalized.tagsByBookId.get(String(book.id)) || [];
    const collections = normalized.collectionsByBookId.get(String(book.id)) || [];

    let engagement = 0;
    if (sig.isFavorite) engagement += 3.0;
    if (sig.readingTimeMs > 0) engagement += Math.min(4.0, Math.log1p(sig.readingTimeMs / 60000) * 1.1);
    if (sig.openCount > 0) engagement += Math.min(2.0, Math.log1p(sig.openCount) * 0.6);
    if (sig.lastOpenedAt) {
      const days = ageInDays(sig.lastOpenedAt, nowMs);
      if (Number.isFinite(days)) engagement += 2.5 * Math.exp(-days / 14);
    }
    if (sig.progress >= 0.9) engagement += 1.5;
    else if (sig.progress > 0) engagement += 1.2;
    if (tags.length > 0) engagement += 0.8;
    const annotationSignals = sig.bookmarksCount + sig.highlightsCount + sig.notesCount;
    if (annotationSignals > 0) engagement += Math.min(1.5, annotationSignals * 0.4);

    if (engagement <= 0.2) continue;

    engagedBooks.push({ id: book.id, title: book.title, engagement });

    for (const tag of tags) {
      const key = tag.name.toLowerCase();
      const prev = tagMap.get(key) || { ...tag, weight: 0 };
      prev.weight += engagement;
      tagMap.set(key, prev);
    }

    for (const col of collections) {
      const key = col.id;
      const prev = collectionMap.get(key) || { ...col, weight: 0 };
      prev.weight += engagement;
      collectionMap.set(key, prev);
    }

    if (sig.author) {
      const key = sig.author.toLowerCase();
      const prev = authorMap.get(key) || { name: sig.author, weight: 0 };
      prev.weight += engagement;
      authorMap.set(key, prev);
    }

    if (sig.format) {
      const prev = formatMap.get(sig.format) || { format: sig.format, weight: 0 };
      prev.weight += engagement * 0.5;
      formatMap.set(sig.format, prev);
    }

    for (const token of tokenizeTitle(book.title)) {
      const prev = keywordMap.get(token) || { keyword: token, weight: 0 };
      prev.weight += engagement;
      keywordMap.set(token, prev);
    }
  }

  const sortDesc = (map) => Array.from(map.values()).sort((a, b) => b.weight - a.weight);

  return {
    tagMap,
    collectionMap,
    authorMap,
    formatMap,
    keywordMap,
    engagedBookCount: engagedBooks.length,
    summary: {
      engagedBookCount: engagedBooks.length,
      topTags: sortDesc(tagMap).slice(0, 8),
      topCollections: sortDesc(collectionMap).slice(0, 6),
      topAuthors: sortDesc(authorMap).slice(0, 6),
      topFormats: sortDesc(formatMap).slice(0, 4),
      topKeywords: sortDesc(keywordMap).slice(0, 12)
    }
  };
}

function maxWeight(map) {
  let m = 0;
  for (const entry of map.values()) {
    if (entry.weight > m) m = entry.weight;
  }
  return m || 1;
}

function applyDiversityRerank(candidates, limit) {
  const remaining = candidates.slice();
  const selected = [];
  const authorCounts = new Map();
  const folderCounts = new Map();

  while (remaining.length > 0 && selected.length < limit) {
    let bestIdx = 0;
    let bestAdjusted = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const item = remaining[i];
      const authorKey = String(item.author || '').trim().toLowerCase();
      const folderKey = item.folder_id != null
        ? `folder:${item.folder_id}`
        : (item.collections && item.collections[0] ? `col:${item.collections[0].id}` : '');

      let penalty = 0;
      if (authorKey) {
        const aCount = authorCounts.get(authorKey) || 0;
        if (aCount >= 1) penalty += aCount * 8;
      }
      if (folderKey) {
        const fCount = folderCounts.get(folderKey) || 0;
        if (fCount >= 2) penalty += (fCount - 1) * 7;
      }

      const adjusted = item.score - penalty;
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    const authorKey = String(chosen.author || '').trim().toLowerCase();
    const folderKey = chosen.folder_id != null
      ? `folder:${chosen.folder_id}`
      : (chosen.collections && chosen.collections[0] ? `col:${chosen.collections[0].id}` : '');
    if (authorKey) authorCounts.set(authorKey, (authorCounts.get(authorKey) || 0) + 1);
    if (folderKey) folderCounts.set(folderKey, (folderCounts.get(folderKey) || 0) + 1);

    selected.push({
      ...chosen,
      score: clamp(Math.round(bestAdjusted), 1, 100)
    });
  }

  return selected;
}

function buildRecommended(books, normalized, profile, nowMs, limit) {
  const maxTagW = maxWeight(profile.tagMap);
  const maxColW = maxWeight(profile.collectionMap);
  const maxAuthorW = maxWeight(profile.authorMap);
  const maxFormatW = maxWeight(profile.formatMap);
  const maxKwW = maxWeight(profile.keywordMap);
  const hasProfile = profile.engagedBookCount > 0;

  const candidates = [];

  for (const book of books) {
    if (!book || book.id == null) continue;
    const sig = getBookSignals(book, normalized.activityByBookId);
    const tags = normalized.tagsByBookId.get(String(book.id)) || [];
    const collections = normalized.collectionsByBookId.get(String(book.id)) || [];
    const reasons = [];

    let affinityScore = 0;

    // 1. Tag overlap (up to 24 pts)
    let tagScore = 0;
    let bestMatchedTag = null;
    for (const tag of tags) {
      const entry = profile.tagMap.get(tag.name.toLowerCase());
      if (entry) {
        const contrib = entry.weight / maxTagW;
        tagScore += contrib;
        if (!bestMatchedTag || entry.weight > bestMatchedTag.weight) {
          bestMatchedTag = { name: tag.name, weight: entry.weight };
        }
      }
    }
    if (tagScore > 0) {
      affinityScore += Math.min(24, tagScore * 14);
      if (bestMatchedTag) reasons.push(`Tagged #${bestMatchedTag.name}`);
    }

    // 2. Collection overlap (up to 14 pts)
    let colScore = 0;
    let bestMatchedCol = null;
    for (const col of collections) {
      const entry = profile.collectionMap.get(col.id);
      if (entry) {
        colScore += entry.weight / maxColW;
        if (!bestMatchedCol || entry.weight > bestMatchedCol.weight) {
          bestMatchedCol = { name: col.name, weight: entry.weight };
        }
      }
    }
    if (colScore > 0) {
      affinityScore += Math.min(14, colScore * 11);
      if (bestMatchedCol) reasons.push(`In ${bestMatchedCol.name}`);
    }

    // 3. Author match (up to 14 pts)
    if (sig.author) {
      const authorEntry = profile.authorMap.get(sig.author.toLowerCase());
      if (authorEntry) {
        affinityScore += Math.min(14, (authorEntry.weight / maxAuthorW) * 14);
        reasons.push(`By ${sig.author}, an author you read`);
      }
    }

    // 4. Title keyword similarity (up to 16 pts)
    const tokens = tokenizeTitle(book.title);
    let kwScore = 0;
    let bestKw = null;
    for (const token of tokens) {
      const entry = profile.keywordMap.get(token);
      if (entry) {
        kwScore += entry.weight / maxKwW;
        if (!bestKw || entry.weight > bestKw.weight) {
          bestKw = entry;
        }
      }
    }
    if (kwScore > 0) {
      affinityScore += Math.min(16, kwScore * 9);
      if (bestKw) reasons.push(`Matches your interest in ${capitalizeWord(bestKw.keyword)}`);
    }

    // 5. Format affinity (up to 4 pts)
    const fmtEntry = profile.formatMap.get(sig.format);
    if (fmtEntry) {
      affinityScore += Math.min(4, (fmtEntry.weight / maxFormatW) * 4);
    }

    // 6. Momentum / Unfinished curiosity & Favorite priority (up to 20 pts + favorite boost)
    const openedAge = sig.lastOpenedAt ? ageInDays(sig.lastOpenedAt, nowMs) : Infinity;
    let momentumScore = 0;
    if (sig.progress > 0 && sig.progress < 0.95) {
      // Books with unfinished progress get a curiosity boost, but if opened
      // today they already sit at the top of Recently Read, so dampen slightly
      // to let fresh discovery matches surface in Recommended.
      momentumScore += openedAge < 1 ? 4 : 14;
      reasons.push(`Continue where you left off (${Math.round(sig.progress * 100)}%)`);
    } else if (sig.progress >= 0.95) {
      // Completed books get a slight dampener so unfinished/unread discoveries surface
      momentumScore -= 12;
    }

    let favoriteBoost = 0;
    if (sig.isFavorite) {
      favoriteBoost = sig.progress < 0.95 ? 24 : 10;
      reasons.push(sig.progress > 0 && sig.progress < 0.95 ? 'Favorited · In progress' : 'Favorited and ready to read');
    }

    // 7. Freshness / Discovery boost (up to 15 pts)
    const addedAge = ageInDays(sig.addedAt, nowMs);
    let freshnessScore = 0;
    if (Number.isFinite(addedAge) && addedAge <= 30) {
      const decay = Math.exp(-addedAge / 14);
      const relevanceMultiplier = hasProfile ? (affinityScore > 8 ? 1.0 : 0.45) : 1.0;
      freshnessScore = 15 * decay * relevanceMultiplier;
      if (freshnessScore >= 6) {
        reasons.push('Newly added to your library');
      }
    }
    const discoveryBonus = hasProfile && !sig.lastOpenedAt && affinityScore >= 10 ? 10 : 0;

    // Cold-start baseline when user has no engagement history
    let baseline = 0;
    if (!hasProfile) {
      if (sig.isFavorite) baseline += 25;
      if (tags.length > 0) baseline += 10;
      if (collections.length > 0) baseline += 8;
      baseline += 15;
      if (reasons.length === 0) reasons.push('Ready to explore in your library');
    } else if (reasons.length === 0) {
      if (affinityScore > 0) reasons.push('Similar to books you read recently');
      else reasons.push('Discover from your library');
    }

    const rawTotal = affinityScore + momentumScore + freshnessScore + discoveryBonus + favoriteBoost + baseline;
    const recentEchoFactor = openedAge < 1 && !sig.isFavorite ? 0.45 : 1;
    const score = clamp(Math.round(rawTotal * recentEchoFactor), 1, 100);

    candidates.push({
      ...book,
      is_favorite: sig.isFavorite ? 1 : 0,
      favorite: sig.isFavorite,
      tags,
      collections,
      progress: Number(sig.progress.toFixed(3)),
      score,
      reasons: Array.from(new Set(reasons)).slice(0, 3)
    });
  }

  candidates.sort((a, b) => b.score - a.score || (parseTimestampMs(b.created_at) || 0) - (parseTimestampMs(a.created_at) || 0));
  return applyDiversityRerank(candidates, limit);
}

/**
 * Deterministic, multi-signal local recommendation engine.
 * @param {object} snapshot `{ books, tagsByBookId, collectionsByBookId, activitySignals }`
 * @param {object} [options]
 */
function computeLocalRecommendations(snapshot, options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const limit = clamp(Number(options.limit) || 12, 1, 50);
  const recentLimit = clamp(Number(options.recentLimit) || limit, 1, 50);

  const normalized = normalizeSnapshot(snapshot);
  const recentlyRead = buildRecentlyRead(normalized.books, normalized, nowMs, recentLimit);
  const profile = buildInterestProfile(normalized.books, normalized, nowMs);
  const recommended = buildRecommended(normalized.books, normalized, profile, nowMs, limit);

  return {
    recentlyRead,
    recommended,
    interestProfile: profile.summary
  };
}

function buildSnapshotFromStore(store) {
  if (!store) return { books: [] };
  if (typeof store.getHomeSignalSnapshot === 'function') {
    return store.getHomeSignalSnapshot();
  }
  const books = typeof store.listBooks === 'function' ? store.listBooks({ limit: 500 }) : [];
  const collections = [];
  if (typeof store.listFolders === 'function') {
    for (const f of store.listFolders() || []) collections.push(f);
  }
  if (typeof store.listCategories === 'function') {
    for (const c of store.listCategories() || []) collections.push(c);
  }
  const tagsByBookId = {};
  if (typeof store.getBookTags === 'function') {
    for (const b of books) {
      if (b && b.id != null) {
        const t = store.getBookTags(b.id);
        if (Array.isArray(t) && t.length > 0) tagsByBookId[b.id] = t;
      }
    }
  }
  return { books, collections, tagsByBookId };
}

async function detectAiTarget(aiManager) {
  if (!aiManager || typeof aiManager.list !== 'function' || typeof aiManager.resolve !== 'function') {
    return { geminiConfigured: false, targetId: null, model: null };
  }
  try {
    const providers = await aiManager.list();
    if (!Array.isArray(providers)) {
      return { geminiConfigured: false, targetId: null, model: null };
    }
    const gemini = providers.find((p) => p && (p.id === 'gemini' || p.kind === 'gemini'));
    const geminiConfigured = Boolean(gemini && gemini.enabled && gemini.configured);
    if (geminiConfigured) {
      return { geminiConfigured: true, targetId: gemini.id, model: gemini.model || null };
    }
    const active = providers.find((p) => p && p.active && p.enabled && p.configured && p.needsKey);
    if (active) {
      return { geminiConfigured: false, targetId: active.id, model: active.model || null };
    }
    return { geminiConfigured: false, targetId: null, model: null };
  } catch (err) {
    return { geminiConfigured: false, targetId: null, model: null };
  }
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(candidate);
  } catch (err) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch (err2) {
        return null;
      }
    }
    return null;
  }
}

function buildAiPrompt(interestProfile, candidates) {
  const signals = [];
  for (const t of (interestProfile.topTags || []).slice(0, 3)) signals.push(`tag:${t.name}`);
  for (const c of (interestProfile.topCollections || []).slice(0, 2)) signals.push(`collection:${c.name}`);
  for (const a of (interestProfile.topAuthors || []).slice(0, 2)) signals.push(`author:${a.name}`);
  for (const k of (interestProfile.topKeywords || []).slice(0, 3)) signals.push(`topic:${k.keyword}`);

  const compactCandidates = candidates.slice(0, 20).map((b) => ({
    id: b.id,
    title: String(b.title || '').slice(0, 90),
    author: b.author ? String(b.author).slice(0, 50) : '',
    tags: (b.tags || []).slice(0, 4).map((t) => t.name),
    progress: b.progress
  }));

  return [
    {
      role: 'system',
      content: 'You are a concise library curator. Return strict JSON only: {"picks":[{"id":number,"boost":number,"reason":string}]}. Keep boost between -15 and 25, and reason under 10 words.'
    },
    {
      role: 'user',
      content: JSON.stringify({
        interests: signals.slice(0, 8),
        candidates: compactCandidates
      })
    }
  ];
}

function snapshotSignature(snapshot, targetId, model, limit) {
  const books = Array.isArray(snapshot?.books) ? snapshot.books : [];
  let maxOpened = '';
  const favIds = [];
  for (const b of books) {
    const opened = b?.last_opened_at || b?.lastOpenedAt || '';
    if (opened > maxOpened) maxOpened = opened;
    if (b?.is_favorite || b?.favorite) favIds.push(b.id);
  }
  return `${books.length}|${maxOpened}|fav:${favIds.join(',')}|${targetId || ''}|${model || ''}|${limit}`;
}

/**
 * Computes home recommendations using the local multi-signal engine first,
 * then optionally refines & reranks with Gemini (or an active keyed provider).
 */
async function getHomeRecommendations({ store, aiManager = null, forceRefresh = false, limit = 12 } = {}) {
  const snapshot = buildSnapshotFromStore(store);
  const local = computeLocalRecommendations(snapshot, { limit, recentLimit: limit });
  const target = await detectAiTarget(aiManager);
  const sig = snapshotSignature(snapshot, target.targetId, target.model, limit);
  const nowMs = Date.now();

  if (
    !forceRefresh &&
    target.targetId &&
    recommendationCache.result &&
    recommendationCache.signature === sig &&
    nowMs - recommendationCache.computedAtMs < CACHE_TTL_MS
  ) {
    return {
      ...recommendationCache.result,
      academyHub: buildAcademyHubPayload(store, local, { limit: Math.min(6, limit) })
    };
  }

  let recommended = local.recommended;
  let usedAi = false;
  let usedModel = null;

  if (target.targetId && local.recommended.length > 0) {
    try {
      const provider = await aiManager.resolve(target.targetId);
      const messages = buildAiPrompt(local.interestProfile, local.recommended);
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(AI_TIMEOUT_MS)
        : null;
      const response = await provider.chat({
        messages,
        signal,
        temperatureOverride: 0.2,
        maxTokensOverride: 700
      });

      const parsed = extractJsonObject(response && response.text);
      if (parsed && Array.isArray(parsed.picks)) {
        const pickMap = new Map();
        for (const pick of parsed.picks) {
          if (pick && pick.id != null) {
            pickMap.set(String(pick.id), pick);
          }
        }

        recommended = local.recommended
          .map((book) => {
            const pick = pickMap.get(String(book.id));
            if (!pick) return book;
            const boost = clamp(Number(pick.boost) || 0, -20, 25);
            const reason = typeof pick.reason === 'string' && pick.reason.trim()
              ? pick.reason.trim().slice(0, 120)
              : null;
            const reasons = reason
              ? Array.from(new Set([reason, ...(book.reasons || [])])).slice(0, 3)
              : book.reasons;
            return {
              ...book,
              score: clamp(Math.round(book.score + boost), 1, 100),
              reasons
            };
          })
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);

        usedAi = true;
        usedModel = (response && response.model) || target.model || null;
      }
    } catch (err) {
      // Fall back silently to local deterministic recommendations.
    }
  }

  const academyHub = buildAcademyHubPayload(store, local, { limit: Math.min(6, limit) });

  const result = {
    ok: true,
    recentlyRead: local.recentlyRead,
    recommended,
    interestProfile: local.interestProfile,
    academyHub,
    engine: {
      mode: usedAi ? 'gemini' : 'local-algorithm',
      geminiConfigured: target.geminiConfigured,
      model: usedAi ? usedModel : null,
      computedAt: new Date(nowMs).toISOString()
    }
  };

  if (usedAi) {
    recommendationCache.signature = sig;
    recommendationCache.computedAtMs = nowMs;
    recommendationCache.result = result;
  }

  return result;
}

module.exports = {
  computeLocalRecommendations,
  getHomeRecommendations,
  buildAcademyHubPayload,
  clearRecommendationCache,
  tokenizeTitle
};
