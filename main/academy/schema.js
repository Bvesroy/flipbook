/* ============================================================================
   Academy schema & idempotent catalog seeder.

   Additive and idempotent, following the same pattern as `learn/schema.js`.
   Version marker lives in `academy_meta` so it never collides with
   `PRAGMA user_version` managed by `main/store.js`.
   ========================================================================== */

'use strict';

const { COURSES_DATA, LEARNING_PATHS_DATA } = require('./catalog-data');

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'academy.schema';
const SEEDED_KEY = 'seeded';

const DEFAULT_BOOKMARK_IDS = new Set([
  'harvard-cs50-intro',
  'mit-6-006-algorithms',
  'stanford-cs229-ml',
  'mit-18-06-linear-algebra',
]);

const DEFAULT_RECENTLY_VIEWED_IDS = [
  'harvard-cs50-intro',
  'mit-18-06-linear-algebra',
];

const DEFAULT_NOTES = {
  'mit-6-006-algorithms':
    'Review peak finding recurrence and balanced AVL rotation invariants before exam.',
};

const DEFAULT_COLLECTIONS = [
  {
    id: 'calculus-master-sequence',
    name: 'Calculus (Full Series)',
    description:
      'Dr. Trefor Bazett complete college calculus sequence (Calculus I, II, III & IV) with in-app playable video lectures.',
    courseIds: [
      'bazett-calculus-1-limits-derivatives-integrals',
      'bazett-calculus-2-integrals-series-vectors',
      'bazett-calculus-3-multivariable-calculus',
      'bazett-calculus-4-vector-calculus',
      'mit-18-01-calculus',
      'mit-18-02-multivariable',
    ],
    color: '#8b5cf6',
  },
  {
    id: 'core-ml-foundations',
    name: 'Machine Learning Core',
    description:
      'Foundations of mathematical optimization, linear algebra, and deep learning architectures.',
    courseIds: [
      'stanford-cs229-ml',
      'mit-18-06-linear-algebra',
      'stanford-cs231n-vision',
    ],
    color: '#6366f1',
  },
];

const DEFAULT_PREFERENCES = {
  viewMode: 'grid',
  weeklyGoal: 5,
  themeOverride: 'system',
  autoplayNext: true,
  rememberVideoPosition: true,
  showReferenceSheet: false,
  defaultSort: 'repo',
  pageSize: 24,
  autoSyncRepos: false,
};

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS academy_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS academy_courses (
     id TEXT PRIMARY KEY,
     code TEXT NOT NULL,
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     category TEXT NOT NULL DEFAULT 'cs',
     subtopic TEXT NOT NULL DEFAULT '',
     instructor TEXT NOT NULL DEFAULT '',
     institution TEXT NOT NULL DEFAULT '',
     platform TEXT NOT NULL DEFAULT 'YouTube',
     difficulty TEXT NOT NULL DEFAULT 'Introductory',
     duration_hours REAL NOT NULL DEFAULT 0,
     lecture_count INTEGER NOT NULL DEFAULT 0,
     source_url TEXT NOT NULL DEFAULT '',
     playlist_id TEXT,
     default_video_id TEXT,
     thumbnail_pattern TEXT NOT NULL DEFAULT 'algorithms-graph',
     prerequisites_json TEXT NOT NULL DEFAULT '[]',
     learning_outcomes_json TEXT NOT NULL DEFAULT '[]',
     modules_json TEXT NOT NULL DEFAULT '[]',
     year INTEGER NOT NULL DEFAULT 2024,
     language TEXT NOT NULL DEFAULT 'English',
     rating REAL NOT NULL DEFAULT 4.8,
     views_estimate TEXT NOT NULL DEFAULT '',
     format TEXT NOT NULL DEFAULT 'Full Lecture Series',
     repo_order INTEGER NOT NULL DEFAULT 0,
     repo_source TEXT NOT NULL DEFAULT 'custom',
     is_custom INTEGER NOT NULL DEFAULT 0,
     is_synced INTEGER NOT NULL DEFAULT 0,
     is_bookmarked INTEGER NOT NULL DEFAULT 0,
     bookmarked_at TEXT,
     last_viewed_at TEXT,
     note TEXT NOT NULL DEFAULT '',
     note_updated_at TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_academy_courses_category ON academy_courses(category)`,
  `CREATE INDEX IF NOT EXISTS idx_academy_courses_repo_source ON academy_courses(repo_source, repo_order)`,
  `CREATE INDEX IF NOT EXISTS idx_academy_courses_bookmarked ON academy_courses(is_bookmarked)`,
  `CREATE INDEX IF NOT EXISTS idx_academy_courses_last_viewed ON academy_courses(last_viewed_at)`,

  `CREATE TABLE IF NOT EXISTS academy_collections (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     course_ids_json TEXT NOT NULL DEFAULT '[]',
     color TEXT,
     sort_order INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_academy_collections_order ON academy_collections(sort_order, created_at)`,

  `CREATE TABLE IF NOT EXISTS academy_learning_paths (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     level TEXT NOT NULL DEFAULT 'Intermediate',
     category TEXT NOT NULL DEFAULT 'cs',
     total_hours REAL NOT NULL DEFAULT 0,
     course_ids_json TEXT NOT NULL DEFAULT '[]',
     highlights_json TEXT NOT NULL DEFAULT '[]',
     sort_order INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE INDEX IF NOT EXISTS idx_academy_learning_paths_order ON academy_learning_paths(sort_order)`,

  `CREATE TABLE IF NOT EXISTS academy_lesson_progress (
     course_id TEXT NOT NULL REFERENCES academy_courses(id) ON DELETE CASCADE,
     lesson_id INTEGER NOT NULL,
     completed INTEGER NOT NULL DEFAULT 0,
     completed_at TEXT,
     video_position_sec REAL NOT NULL DEFAULT 0,
     video_duration_sec REAL NOT NULL DEFAULT 0,
     study_seconds REAL NOT NULL DEFAULT 0,
     note TEXT NOT NULL DEFAULT '',
     note_updated_at TEXT,
     last_watched_at TEXT,
     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (course_id, lesson_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_academy_lesson_progress_course ON academy_lesson_progress(course_id)`,
  `CREATE INDEX IF NOT EXISTS idx_academy_lesson_progress_completed ON academy_lesson_progress(completed, completed_at)`,

  `CREATE TABLE IF NOT EXISTS academy_course_links (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     course_id TEXT NOT NULL REFERENCES academy_courses(id) ON DELETE CASCADE,
     lesson_id INTEGER,
     target_type TEXT NOT NULL,
     target_id TEXT NOT NULL,
     page INTEGER,
     highlight_id TEXT,
     quote TEXT,
     relation TEXT NOT NULL DEFAULT 'related',
     label TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_academy_course_links_course ON academy_course_links(course_id, lesson_id)`,
  `CREATE INDEX IF NOT EXISTS idx_academy_course_links_target ON academy_course_links(target_type, target_id)`,
];

/**
 * Run the Academy schema on a database. Idempotent.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{ version: number, applied: number }}
 */
function ensureAcademySchema(db) {
  if (!db) throw new Error('ensureAcademySchema needs a database');
  for (const sql of STATEMENTS) db.exec(sql);

  // Additive column migrations for existing databases
  const progressCols = new Set(
    db.prepare('PRAGMA table_info(academy_lesson_progress)').all().map((c) => c.name)
  );
  if (!progressCols.has('study_seconds')) {
    db.exec('ALTER TABLE academy_lesson_progress ADD COLUMN study_seconds REAL NOT NULL DEFAULT 0');
  }
  if (!progressCols.has('note')) {
    db.exec("ALTER TABLE academy_lesson_progress ADD COLUMN note TEXT NOT NULL DEFAULT ''");
  }
  if (!progressCols.has('note_updated_at')) {
    db.exec('ALTER TABLE academy_lesson_progress ADD COLUMN note_updated_at TEXT');
  }

  const row = db.prepare('SELECT value FROM academy_meta WHERE key = ?').get(VERSION_KEY);
  if (!row) {
    db.prepare('INSERT INTO academy_meta (key, value) VALUES (?, ?)').run(
      VERSION_KEY,
      String(SCHEMA_VERSION)
    );
  }
  return { version: SCHEMA_VERSION, applied: STATEMENTS.length };
}

/**
 * Seed the Academy catalog, learning paths, default collections, bookmarks,
 * note, and recently viewed entries ONLY when academy_meta 'seeded' is not set.
 * Preserves any user edits on subsequent runs.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{ seeded: boolean, courses: number, paths: number, collections: number }}
 */
function seedAcademyCatalog(db) {
  if (!db) throw new Error('seedAcademyCatalog needs a database');
  ensureAcademySchema(db);

  const alreadySeeded = db
    .prepare('SELECT value FROM academy_meta WHERE key = ?')
    .get(SEEDED_KEY);
  if (alreadySeeded) {
    return { seeded: false, courses: 0, paths: 0, collections: 0 };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const insertCourse = db.prepare(`
    INSERT OR IGNORE INTO academy_courses (
      id, code, title, description, category, subtopic,
      instructor, institution, platform, difficulty,
      duration_hours, lecture_count, source_url, playlist_id, default_video_id,
      thumbnail_pattern, prerequisites_json, learning_outcomes_json, modules_json,
      year, language, rating, views_estimate, format,
      repo_order, repo_source, is_custom, is_synced,
      is_bookmarked, bookmarked_at, last_viewed_at, note, note_updated_at,
      created_at, updated_at
    ) VALUES (
      @id, @code, @title, @description, @category, @subtopic,
      @instructor, @institution, @platform, @difficulty,
      @duration_hours, @lecture_count, @source_url, @playlist_id, @default_video_id,
      @thumbnail_pattern, @prerequisites_json, @learning_outcomes_json, @modules_json,
      @year, @language, @rating, @views_estimate, @format,
      @repo_order, @repo_source, 0, 0,
      @is_bookmarked, @bookmarked_at, @last_viewed_at, @note, @note_updated_at,
      @created_at, @updated_at
    )
  `);

  const insertPath = db.prepare(`
    INSERT OR IGNORE INTO academy_learning_paths (
      id, title, description, level, category, total_hours,
      course_ids_json, highlights_json, sort_order
    ) VALUES (
      @id, @title, @description, @level, @category, @total_hours,
      @course_ids_json, @highlights_json, @sort_order
    )
  `);

  const insertCollection = db.prepare(`
    INSERT OR IGNORE INTO academy_collections (
      id, name, description, course_ids_json, color, sort_order, created_at, updated_at
    ) VALUES (
      @id, @name, @description, @course_ids_json, @color, @sort_order, @created_at, @updated_at
    )
  `);

  const insertMeta = db.prepare(`
    INSERT OR IGNORE INTO academy_meta (key, value) VALUES (?, ?)
  `);

  const runSeed = db.transaction(() => {
    for (const c of COURSES_DATA) {
      const isBookmarked = DEFAULT_BOOKMARK_IDS.has(c.id) ? 1 : 0;
      const recentIdx = DEFAULT_RECENTLY_VIEWED_IDS.indexOf(c.id);
      const lastViewedAt =
        recentIdx >= 0 ? new Date(nowMs - recentIdx * 1000).toISOString() : null;
      const note = DEFAULT_NOTES[c.id] || '';
      const noteUpdatedAt = note ? nowIso : null;

      insertCourse.run({
        id: c.id,
        code: c.code,
        title: c.title,
        description: c.description || '',
        category: c.category || 'cs',
        subtopic: c.subtopic || '',
        instructor: c.instructor || '',
        institution: c.institution || '',
        platform: c.platform || 'YouTube',
        difficulty: c.difficulty || 'Introductory',
        duration_hours: Number(c.durationHours) || 0,
        lecture_count: Number(c.lectureCount) || 0,
        source_url: c.sourceUrl || '',
        playlist_id: c.playlistId || null,
        default_video_id: c.defaultVideoId || null,
        thumbnail_pattern: c.thumbnailPattern || 'algorithms-graph',
        prerequisites_json: JSON.stringify(c.prerequisites || []),
        learning_outcomes_json: JSON.stringify(c.learningOutcomes || []),
        modules_json: JSON.stringify(c.modules || []),
        year: Number(c.year) || 2024,
        language: c.language || 'English',
        rating: Number(c.rating) || 4.8,
        views_estimate: c.viewsEstimate || '',
        format: c.format || 'Full Lecture Series',
        repo_order: Number(c.repoOrder) || 0,
        repo_source: c.repoSource || 'custom',
        is_bookmarked: isBookmarked,
        bookmarked_at: isBookmarked ? nowIso : null,
        last_viewed_at: lastViewedAt,
        note,
        note_updated_at: noteUpdatedAt,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }

    LEARNING_PATHS_DATA.forEach((p, idx) => {
      insertPath.run({
        id: p.id,
        title: p.title,
        description: p.description || '',
        level: p.level || 'Intermediate',
        category: p.category || 'cs',
        total_hours: Number(p.totalHours) || 0,
        course_ids_json: JSON.stringify(p.courseIds || []),
        highlights_json: JSON.stringify(p.highlights || []),
        sort_order: idx,
      });
    });

    DEFAULT_COLLECTIONS.forEach((col, idx) => {
      insertCollection.run({
        id: col.id,
        name: col.name,
        description: col.description || '',
        course_ids_json: JSON.stringify(col.courseIds || []),
        color: col.color || null,
        sort_order: idx,
        created_at: nowIso,
        updated_at: nowIso,
      });
    });

    insertMeta.run('weekly_goal', String(DEFAULT_PREFERENCES.weeklyGoal));
    insertMeta.run('view_mode', DEFAULT_PREFERENCES.viewMode);
    insertMeta.run('preferences', JSON.stringify(DEFAULT_PREFERENCES));
    insertMeta.run(SEEDED_KEY, '1');
  });

  runSeed();

  return {
    seeded: true,
    courses: COURSES_DATA.length,
    paths: LEARNING_PATHS_DATA.length,
    collections: DEFAULT_COLLECTIONS.length,
  };
}

module.exports = {
  SCHEMA_VERSION,
  VERSION_KEY,
  SEEDED_KEY,
  DEFAULT_COLLECTIONS,
  DEFAULT_BOOKMARK_IDS,
  DEFAULT_RECENTLY_VIEWED_IDS,
  DEFAULT_NOTES,
  DEFAULT_PREFERENCES,
  STATEMENTS,
  ensureAcademySchema,
  seedAcademyCatalog,
};
