/* ============================================================================
   Academy Integration Test Suite

   Covers:
   1. Academy schema & idempotent seeding (63 courses, 377 modules, 9 paths,
      2 collections, 4 bookmarks, 1 default note, 2 recently viewed, user edits).
   2. Academy service CRUD: filtering, sorting, custom course create/delete,
      bookmark toggle, recordView, saveNote, toggleLessonComplete,
      updateVideoPosition, StudyAnalytics (4W/8W/12W, streak, weekly goal 1..30).
   3. RepoSync markdown parsers (parseRepoMarkdown, parseZeroToAiMarkdown) & dedup.
   4. Transfer: JSON export/import (collections-v1.json, merge & replace,
      validation) + importLegacyLocalStorage migration.
   5. Links: CRUD & bidirectional queries for book, journal, paper, concept,
      annotation.
   6. AI Bridge: all 10 workflows + offline/unconfigured fallback + linked
      PDF/journal context.
   7. Cross-app integrations: Home academyHub, Discovery matchAcademyCourses,
      Knowledge Graph course/lecture/journal nodes & edges, Global Search
      course:<id>/lesson:<id> indexing & querying, Journal course/lecture link types
      & backlinks, Backup/Restore roundtrip (merge & replace).
   ========================================================================== */

'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');

const {
  ensureAcademySchema,
  seedAcademyCatalog,
  COURSES_DATA,
  LEARNING_PATHS_DATA,
} = require(path.join(ROOT, 'main/academy/index.js'));
const { createAcademyService, getStartOfWeek } = require(path.join(ROOT, 'main/academy/service.js'));
const {
  createRepoSync,
  parseRepoMarkdown,
  parseZeroToAiMarkdown,
} = require(path.join(ROOT, 'main/academy/repo-sync.js'));
const {
  createAcademyTransfer,
  validateAndParseCollectionsJSON,
  COLLECTIONS_SCHEMA_URL,
} = require(path.join(ROOT, 'main/academy/transfer.js'));
const { createAcademyLinks, VALID_TARGET_TYPES } = require(path.join(ROOT, 'main/academy/links.js'));
const { createAcademyAiBridge, WORKFLOW_DEFINITIONS } = require(path.join(ROOT, 'main/academy/ai-bridge.js'));

const { createStore } = require(path.join(ROOT, 'main/store.js'));
const { buildAcademyHubPayload } = require(path.join(ROOT, 'main/home-recommender.js'));
const { matchAcademyCourses } = require(path.join(ROOT, 'main/discovery-unified/recommendations.js'));
const { buildGraph } = require(path.join(ROOT, 'main/graph/build.js'));
const { createGraphStore } = require(path.join(ROOT, 'main/graph/db.js'));
const { collectAcademySources } = require(path.join(ROOT, 'main/search/indexer.js'));
const { createSearchService } = require(path.join(ROOT, 'main/search/service.js'));
const { createJournalKnowledgeGraph } = require(path.join(ROOT, 'main/journal/knowledge-graph.js'));
const { LINK_TARGET_TYPES, REFERENCE_TYPES } = require(path.join(ROOT, 'main/journal/schema.js'));
const { exportAcademyTables, importAcademyTables } = require(path.join(ROOT, 'main/backup-service.js'));

function createMemoryDb(t) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  t.after(() => db.close());
  return db;
}

function createTmpStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-academy-int-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  t.after(() => {
    try { store.close(); } catch (_) { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, db: store.getDb(), dir };
}

// ============================================================================
// 1. Academy Schema & Idempotent Seeding
// ============================================================================

describe('1. Academy Schema & Idempotent Seeding', () => {
  test('seeds 63 courses, 377 modules, 9 paths, 2 collections, 4 bookmarks, 1 note, 2 recently viewed', (t) => {
    const db = createMemoryDb(t);
    const schemaRes = ensureAcademySchema(db);
    assert.equal(schemaRes.version, 1);

    const seedRes = seedAcademyCatalog(db);
    assert.equal(seedRes.seeded, true);
    assert.equal(seedRes.courses, 63);
    assert.equal(seedRes.paths, 9);
    assert.equal(seedRes.collections, 2);

    const courses = db.prepare('SELECT * FROM academy_courses').all();
    assert.equal(courses.length, 63);

    const totalModules = courses.reduce((sum, c) => sum + JSON.parse(c.modules_json).length, 0);
    assert.equal(totalModules, 377);

    const pathsCount = db.prepare('SELECT COUNT(*) AS n FROM academy_learning_paths').get().n;
    assert.equal(pathsCount, 9);

    const collectionsCount = db.prepare('SELECT COUNT(*) AS n FROM academy_collections').get().n;
    assert.equal(collectionsCount, 2);

    const bookmarksCount = db.prepare('SELECT COUNT(*) AS n FROM academy_courses WHERE is_bookmarked = 1').get().n;
    assert.equal(bookmarksCount, 4);

    const notesCount = db.prepare("SELECT COUNT(*) AS n FROM academy_courses WHERE note != ''").get().n;
    assert.equal(notesCount, 1);

    const recentCount = db.prepare('SELECT COUNT(*) AS n FROM academy_courses WHERE last_viewed_at IS NOT NULL').get().n;
    assert.equal(recentCount, 2);

    assert.equal(COURSES_DATA.length, 63);
    assert.equal(LEARNING_PATHS_DATA.length, 9);
  });

  test('re-running ensureAcademySchema & seedAcademyCatalog is idempotent and preserves user edits', (t) => {
    const db = createMemoryDb(t);
    const svc = createAcademyService({ db });

    // Perform user edits
    svc.saveNote('harvard-cs50-intro', 'My custom CS50 study note');
    svc.toggleBookmark('harvard-cs50-intro'); // unbookmark (was bookmarked)
    svc.toggleBookmark('stanford-cs231n-vision'); // bookmark (was not)
    svc.toggleLessonComplete('harvard-cs50-intro', 1, true);
    const custom = svc.createCustomCourse({ id: 'custom-user-course', title: 'User Custom Course' });
    const col = svc.createCollection({ id: 'user-col', name: 'User Collection', courseIds: [custom.id] });

    // Re-run schema + seed
    ensureAcademySchema(db);
    const secondSeed = seedAcademyCatalog(db);
    assert.deepEqual(secondSeed, { seeded: false, courses: 0, paths: 0, collections: 0 });

    // Verify all user edits preserved
    const cs50 = svc.getCourse('harvard-cs50-intro');
    assert.equal(cs50.note, 'My custom CS50 study note');
    assert.equal(cs50.isBookmarked, false);
    assert.deepEqual(cs50.completedLessons, [1]);

    const cs231n = svc.getCourse('stanford-cs231n-vision');
    assert.equal(cs231n.isBookmarked, true);

    assert.ok(svc.getCourse('custom-user-course'));
    assert.equal(svc.listCourses().length, 64);
    assert.ok(svc.listCollections().some((c) => c.id === col.id));
  });
});

// ============================================================================
// 2. Academy Service CRUD & StudyAnalytics
// ============================================================================

describe('2. Academy Service CRUD & StudyAnalytics', () => {
  test('filtering and sorting options work across catalog', (t) => {
    const db = createMemoryDb(t);
    const svc = createAcademyService({ db });

    const aiCourses = svc.listCourses({ category: 'ai' });
    assert.ok(aiCourses.length > 0);
    assert.ok(aiCourses.every((c) => c.category === 'ai'));

    const mitCourses = svc.listCourses({ institutions: ['MIT'] });
    assert.ok(mitCourses.length > 0);
    assert.ok(mitCourses.every((c) => c.institution === 'MIT'));

    const bookmarked = svc.listCourses({ showOnlyBookmarked: true });
    assert.equal(bookmarked.length, 4);

    const searchRes = svc.listCourses({ search: 'linear algebra' });
    assert.ok(searchRes.some((c) => c.id === 'mit-18-06-linear-algebra'));

    const inPath = svc.listCourses({ learningPathId: LEARNING_PATHS_DATA[0].id });
    assert.equal(inPath.length, LEARNING_PATHS_DATA[0].courseIds.length);

    const inCol = svc.listCourses({ collectionId: 'core-ml-foundations' });
    assert.equal(inCol.length, 3);

    const byDurAsc = svc.listCourses({ sort: 'duration-asc' });
    for (let i = 1; i < byDurAsc.length; i++) {
      assert.ok(byDurAsc[i].durationHours >= byDurAsc[i - 1].durationHours);
    }

    const byDurDesc = svc.listCourses({ sort: 'duration-desc' });
    for (let i = 1; i < byDurDesc.length; i++) {
      assert.ok(byDurDesc[i].durationHours <= byDurDesc[i - 1].durationHours);
    }

    const byRating = svc.listCourses({ sort: 'rating' });
    for (let i = 1; i < byRating.length; i++) {
      assert.ok(byRating[i].rating <= byRating[i - 1].rating);
    }

    const byTitle = svc.listCourses({ sort: 'title' });
    for (let i = 1; i < byTitle.length; i++) {
      assert.ok(byTitle[i].title.localeCompare(byTitle[i - 1].title) >= 0);
    }

    const recent = svc.listCourses({ recentlyViewed: true });
    assert.equal(recent.length, 2);
  });

  test('custom course create/update/delete & non-custom delete protection', (t) => {
    const db = createMemoryDb(t);
    const events = [];
    const svc = createAcademyService({ db, emit: (ch, p) => events.push({ ch, p }) });

    const created = svc.createCustomCourse({
      title: 'Distributed Consensus',
      code: 'DIST-401',
      category: 'cs',
      difficulty: 'Advanced',
      modules: [
        { id: 1, title: 'Paxos Basics', duration: '50m', topic: 'Consensus' },
        { id: 2, title: 'Raft Protocol', duration: '55m', topic: 'Consensus' },
      ],
    });
    assert.ok(created.isCustom);
    assert.equal(created.modules.length, 2);

    const updated = svc.updateCourse(created.id, { title: 'Distributed Consensus v2', rating: 4.95 });
    assert.equal(updated.title, 'Distributed Consensus v2');
    assert.equal(updated.rating, 4.95);

    // Add to collection & record view so deleteCustomCourse cleans up references
    const col = svc.createCollection({ name: 'Dist', courseIds: [created.id, 'harvard-cs50-intro'] });
    svc.recordView(created.id, 2);

    assert.throws(() => svc.deleteCustomCourse('harvard-cs50-intro'), /Only custom courses/);

    const del = svc.deleteCustomCourse(created.id);
    assert.equal(del.deleted, true);
    assert.equal(svc.getCourse(created.id), null);

    const colAfter = svc.listCollections().find((c) => c.id === col.id);
    assert.deepEqual(colAfter.courseIds, ['harvard-cs50-intro']);
    assert.ok(events.some((e) => e.p.reason === 'course-created'));
    assert.ok(events.some((e) => e.p.reason === 'course-deleted'));
  });

  test('bookmark, recordView, saveNote, toggleLessonComplete, updateVideoPosition', (t) => {
    const db = createMemoryDb(t);
    const svc = createAcademyService({ db });

    const bm1 = svc.toggleBookmark('stanford-cs231n-vision');
    assert.equal(bm1.bookmarked, true);
    assert.ok(bm1.bookmarkedIds.includes('stanford-cs231n-vision'));
    const bm2 = svc.toggleBookmark('stanford-cs231n-vision');
    assert.equal(bm2.bookmarked, false);

    const view = svc.recordView('stanford-cs231n-vision', 3);
    assert.equal(view.courseId, 'stanford-cs231n-vision');
    assert.equal(view.lessonId, 3);
    assert.equal(view.recentlyViewedIds[0], 'stanford-cs231n-vision');

    const noteRes = svc.saveNote('stanford-cs231n-vision', 'Backprop through conv layers');
    assert.equal(noteRes.note, 'Backprop through conv layers');
    assert.equal(svc.getCourse('stanford-cs231n-vision').note, 'Backprop through conv layers');

    const tog1 = svc.toggleLessonComplete('stanford-cs231n-vision', 1);
    assert.equal(tog1.completed, true);
    assert.deepEqual(tog1.completedLessons, [1]);
    const tog2 = svc.toggleLessonComplete('stanford-cs231n-vision', 1);
    assert.equal(tog2.completed, false);
    assert.deepEqual(tog2.completedLessons, []);

    const pos1 = svc.updateVideoPosition('stanford-cs231n-vision', 2, 125.5, 1800);
    assert.equal(pos1.positionSeconds, 125.5);
    assert.equal(pos1.durationSeconds, 1800);
    // Subsequent update without duration preserves existing duration_sec
    svc.updateVideoPosition('stanford-cs231n-vision', 2, 300);
    const course = svc.getCourse('stanford-cs231n-vision');
    assert.equal(course.videoPositions[2].positionSec, 300);
    assert.equal(course.videoPositions[2].durationSec, 1800);
  });

  test('StudyAnalytics (4W/8W/12W, streak, weekly goal 1..30)', (t) => {
    const db = createMemoryDb(t);
    const svc = createAcademyService({ db });

    // Clamp weekly goal 1..30
    assert.equal(svc.setWeeklyGoal(0).weeklyGoal, 1);
    assert.equal(svc.setWeeklyGoal(99).weeklyGoal, 30);
    assert.equal(svc.setWeeklyGoal(3).weeklyGoal, 3);
    assert.throws(() => svc.setWeeklyGoal('abc'), /Weekly goal must be a number/);

    // Complete 3 lessons this week (meets goal of 3)
    svc.toggleLessonComplete('harvard-cs50-intro', 1, true);
    svc.toggleLessonComplete('harvard-cs50-intro', 2, true);
    svc.toggleLessonComplete('harvard-cs50-intro', 3, true);

    // Backdate 2 completions to last week & 2 weeks ago for a 3-week streak
    const thisMonday = getStartOfWeek(new Date());
    const lastWeek = new Date(thisMonday.getTime() - 3 * 24 * 3600 * 1000).toISOString();
    const twoWeeksAgo = new Date(thisMonday.getTime() - 10 * 24 * 3600 * 1000).toISOString();
    db.prepare(
      `INSERT INTO academy_lesson_progress (course_id, lesson_id, completed, completed_at)
       VALUES (?, ?, 1, ?), (?, ?, 1, ?)`
    ).run('mit-6-006-algorithms', 1, lastWeek, 'mit-6-006-algorithms', 2, twoWeeksAgo);

    const a4 = svc.getAnalytics(4);
    const a8 = svc.getAnalytics(8);
    const a12 = svc.getAnalytics(12);
    assert.equal(a4.weeksWindow, 4);
    assert.equal(a4.weeklyData.length, 4);
    assert.equal(a8.weeksWindow, 8);
    assert.equal(a8.weeklyData.length, 8);
    assert.equal(a12.weeksWindow, 12);
    assert.equal(a12.weeklyData.length, 12);

    assert.equal(a8.weeklyGoal, 3);
    assert.equal(a8.thisWeekCount, 3);
    assert.equal(a8.weeklyData[a8.weeklyData.length - 1].metGoal, true);
    assert.equal(a8.activeStreakWeeks, 3);
    assert.equal(a8.totalCompleted, 5);
    assert.equal(a8.activeCoursesCount, 2);

    const snap = svc.getStateSnapshot();
    assert.equal(snap.courses.length, 63);
    assert.equal(snap.weeklyGoal, 3);
  });
});

// ============================================================================
// 3. RepoSync Markdown Parsers & Deduplication
// ============================================================================

describe('3. RepoSync Markdown Parsers & Deduplication', () => {
  test('parseRepoMarkdown extracts courses, categories, institutions, and deduplicates', () => {
    const md = [
      '## Machine Learning',
      '- [Table of Contents](https://example.com/toc)',
      '- [MIT 6.S191 Introduction to Deep Learning](https://introtodeeplearning.com/) - Alexander Amini',
      '- [MIT 6.S191 Introduction to Deep Learning](https://introtodeeplearning.com/) - Duplicate URL',
      '- [Duplicate Title Different URL](https://other.example.com/dup)',
      '## Quantum Physics',
      '- [Caltech Ph12 Quantum Mechanics](https://caltech.example.com/ph12) - John Preskill',
    ].join('\n');

    const existing = [
      { title: 'Duplicate Title Different URL', sourceUrl: 'https://original.example.com' },
    ];

    const parsed = parseRepoMarkdown(md, 'cs-video-courses', 100, existing);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].category, 'ai');
    assert.equal(parsed[0].institution, 'MIT');
    assert.equal(parsed[0].platform, 'MIT OCW');
    assert.equal(parsed[0].code, 'MIT 6.S191');
    assert.equal(parsed[1].category, 'physics');
    assert.equal(parsed[1].institution, 'Caltech');
  });

  test('parseZeroToAiMarkdown parses phases and deduplicates against existing', () => {
    const md = [
      '- [01-python-data-prep](https://zero-to-ai.dev/01-python-data-prep)',
      '- [02-linear-algebra-math](https://zero-to-ai.dev/02-linear-algebra-math)',
      '- [03-neural-networks](https://zero-to-ai.dev/03-neural-networks)',
    ].join('\n');

    const existing = [
      { id: 'zero-to-ai-01-python-data-prep', sourceUrl: 'https://zero-to-ai.dev/01-python-data-prep' },
    ];

    const parsed = parseZeroToAiMarkdown(md, 10, existing);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].code, 'ZTAI-02');
    assert.equal(parsed[0].category, 'math');
    assert.equal(parsed[1].code, 'ZTAI-03');
    assert.equal(parsed[1].category, 'ai');
  });

  test('createRepoSync.syncRepositories inserts new courses and deduplicates on re-sync', async (t) => {
    const db = createMemoryDb(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);

    const mockFetch = async (url) => {
      if (url.includes('cs-video-courses')) {
        return {
          ok: true,
          text: async () => '## Systems\n- [CMU 15-445 Database Systems](https://15445.courses.cs.cmu.edu/fall2024/) - Andy Pavlo',
        };
      }
      return { ok: true, text: async () => '' };
    };

    const sync = createRepoSync({ db, fetchImpl: mockFetch });
    const first = await sync.syncRepositories();
    assert.equal(first.success, true);
    assert.equal(first.newCoursesAdded, 1);
    assert.equal(Array.isArray(first.repos), true);
    assert.equal(first.repos.length, 5);

    const second = await sync.syncRepositories();
    assert.equal(second.success, true);
    assert.equal(second.newCoursesAdded, 0);

    const total = db.prepare('SELECT COUNT(*) AS n FROM academy_courses').get().n;
    assert.equal(total, 64);

    // Partial/network errors are reported honestly instead of swallowed
    const failSync = createRepoSync({
      db,
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' }),
    });
    const failed = await failSync.syncRepositories();
    assert.equal(failed.success, false);
    assert.equal(failed.errors.length, 5);
  });
});

// ============================================================================
// 4. Transfer: JSON Export/Import & Legacy LocalStorage Migration
// ============================================================================

describe('4. Transfer: Export/Import & Legacy LocalStorage Migration', () => {
  test('exportCollections uses collections-v1.json schema and importCollections supports merge & replace', (t) => {
    const db = createMemoryDb(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);
    const transfer = createAcademyTransfer({ db });

    const exported = transfer.exportCollections();
    assert.equal(exported.$schema, COLLECTIONS_SCHEMA_URL);
    assert.equal(exported.version, 1);
    assert.equal(exported.collectionCount, 2);
    assert.equal(exported.collections.length, 2);

    // Validation checks
    assert.equal(validateAndParseCollectionsJSON('').valid, false);
    assert.equal(validateAndParseCollectionsJSON('{bad json').valid, false);
    assert.equal(validateAndParseCollectionsJSON({ foo: 'bar' }).valid, false);
    assert.equal(validateAndParseCollectionsJSON({ collections: [] }).valid, false);

    // Merge mode: updates existing by name/id and adds new collection
    const mergePayload = JSON.stringify({
      version: 1,
      collections: [
        {
          id: 'core-ml-foundations',
          name: 'Machine Learning Core',
          courseIds: ['harvard-cs50-intro'],
        },
        {
          id: 'systems-track',
          name: 'Systems Track',
          courseIds: ['mit-6-824-distributed'],
        },
      ],
    });
    const mergeRes = transfer.importCollections(mergePayload, 'merge');
    assert.equal(mergeRes.ok, true);
    assert.equal(mergeRes.mode, 'merge');
    assert.equal(mergeRes.totalCollections, 3);
    const mlCol = mergeRes.collections.find((c) => c.id === 'core-ml-foundations');
    assert.ok(mlCol.courseIds.includes('stanford-cs229-ml'));
    assert.ok(mlCol.courseIds.includes('harvard-cs50-intro'));

    // Replace mode: replaces all collections
    const replaceRes = transfer.importCollections(
      [{ name: 'Only Collection', courseIds: ['harvard-cs50-intro'] }],
      'replace'
    );
    assert.equal(replaceRes.ok, true);
    assert.equal(replaceRes.mode, 'replace');
    assert.equal(replaceRes.totalCollections, 1);
    assert.equal(replaceRes.collections[0].name, 'Only Collection');
  });

  test('importLegacyLocalStorage migrates all athenaeum_* keys idempotently', (t) => {
    const db = createMemoryDb(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);
    const transfer = createAcademyTransfer({ db });
    const svc = createAcademyService({ db });

    const legacyPayload = {
      athenaeum_custom_courses: JSON.stringify([
        { id: 'legacy-custom-1', code: 'LEG-1', title: 'Legacy Course', modules: [{ id: 1, title: 'Intro', duration: '30m' }] },
      ]),
      athenaeum_bookmarks: JSON.stringify(['legacy-custom-1']),
      athenaeum_recently_viewed: JSON.stringify(['legacy-custom-1']),
      athenaeum_notes: JSON.stringify({ 'legacy-custom-1': 'Migrated note' }),
      athenaeum_collections: JSON.stringify([{ id: 'leg-col', name: 'Legacy Col', courseIds: ['legacy-custom-1'] }]),
      athenaeum_completed_lessons: JSON.stringify({ 'legacy-custom-1': [1] }),
      athenaeum_lesson_completion_log: JSON.stringify([
        { courseId: 'legacy-custom-1', lessonId: 1, completedAt: '2026-01-15T10:00:00.000Z' },
      ]),
      athenaeum_weekly_goal: '12',
      athenaeum_last_interacted_course: 'legacy-custom-1',
      athenaeum_last_interacted_lesson: '1',
      athenaeum_view_mode: 'list',
      athenaeum_last_sync: '10:30 AM',
    };

    const res = transfer.importLegacyLocalStorage(legacyPayload);
    assert.equal(res.ok, true);
    assert.equal(res.counts.customCourses, 1);
    assert.equal(res.counts.bookmarks, 1);
    assert.equal(res.counts.notes, 1);
    assert.equal(res.counts.completedLessons, 1);

    const c = svc.getCourse('legacy-custom-1');
    assert.ok(c);
    assert.equal(c.isBookmarked, true);
    assert.equal(c.note, 'Migrated note');
    assert.deepEqual(c.completedLessons, [1]);

    const snap = svc.getStateSnapshot();
    assert.equal(snap.weeklyGoal, 12);
    assert.equal(snap.viewMode, 'list');
    assert.equal(snap.lastInteractedCourseId, 'legacy-custom-1');
    assert.equal(snap.lastSync, '10:30 AM');
  });
});

// ============================================================================
// 5. Links: CRUD & Bidirectional Queries
// ============================================================================

describe('5. Links: CRUD & Bidirectional Queries', () => {
  test('supports CRUD and bidirectional queries for book, journal, paper, concept, annotation', (t) => {
    const db = createMemoryDb(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);
    const links = createAcademyLinks({ db });

    assert.deepEqual(
      new Set(VALID_TARGET_TYPES),
      new Set(['book', 'journal', 'paper', 'concept', 'annotation'])
    );

    assert.throws(() => links.createLink({ courseId: 'harvard-cs50-intro', targetType: 'invalid', targetId: '1' }), /Invalid targetType/);
    assert.throws(() => links.createLink({ courseId: 'nonexistent-course', targetType: 'book', targetId: '1' }), /Course not found/);

    const created = {};
    for (const targetType of ['book', 'journal', 'paper', 'concept', 'annotation']) {
      created[targetType] = links.createLink({
        courseId: 'harvard-cs50-intro',
        lessonId: 2,
        targetType,
        targetId: `${targetType}-42`,
        page: targetType === 'book' ? 14 : null,
        quote: `Quote for ${targetType}`,
        relation: 'supplement',
        label: `Label ${targetType}`,
      });
      assert.equal(created[targetType].targetType, targetType);
    }

    // Forward query by course + lesson
    const byCourse = links.getLinksForCourse('harvard-cs50-intro', 2);
    assert.equal(byCourse.length, 5);

    // Reverse query by target (includes joined course metadata)
    for (const targetType of ['book', 'journal', 'paper', 'concept', 'annotation']) {
      const reverse = links.getCoursesForTarget(targetType, `${targetType}-42`);
      assert.equal(reverse.length, 1);
      assert.equal(reverse[0].courseId, 'harvard-cs50-intro');
      assert.equal(reverse[0].course.code, 'Harvard CS50');
    }

    // Update & Delete
    const updated = links.updateLink(created.book.id, { page: 99, label: 'Updated Book Label' });
    assert.equal(updated.page, 99);
    assert.equal(updated.label, 'Updated Book Label');

    const del = links.deleteLink(created.annotation.id);
    assert.equal(del.deleted, true);
    assert.equal(links.getLink(created.annotation.id), null);
    assert.equal(links.getLinksForCourse('harvard-cs50-intro').length, 4);
  });
});

// ============================================================================
// 6. AI Bridge: All 10 Workflows, Offline Fallback, Linked PDF/Journal Context
// ============================================================================

describe('6. AI Bridge: Workflows, Offline Fallback & Linked Context', () => {
  test('exposes all 10 workflows and executes each with linked PDF & journal context', async (t) => {
    const db = createMemoryDb(t);
    const academyService = createAcademyService({ db });
    const links = createAcademyLinks({ db });

    // Link a PDF book and a Journal entry
    links.createLink({
      courseId: 'mit-6-006-algorithms',
      lessonId: 1,
      targetType: 'book',
      targetId: '101',
      page: 12,
      quote: 'Asymptotic notation bounds worst-case growth.',
      label: 'CLRS Introduction to Algorithms',
    });
    links.createLink({
      courseId: 'mit-6-006-algorithms',
      lessonId: 1,
      targetType: 'journal',
      targetId: 'j-algo-notes',
      label: 'My Algorithm Study Journal',
    });

    const mockStore = {
      getBook: (id) => (id === 101 ? { id: 101, title: 'CLRS 4th Edition', author: 'Cormen et al.' } : null),
      getBookPageTexts: (id) => (id === 101 ? [{ page: 12, text: 'Big-O notation formalizes upper bounds on runtime.' }] : []),
    };
    const mockJournalService = {
      get: (id) => (id === 'j-algo-notes' ? {
        id: 'j-algo-notes',
        title: 'Algorithm Reflections',
        pages: [{ text: [{ text: 'Need to practice master theorem recurrences.' }], stickyNotes: [] }],
      } : null),
    };

    const capturedPrompts = [];
    const mockAiService = {
      resolve: async () => ({
        id: 'mock-llm',
        model: 'mock-model-1',
        chat: async ({ messages }) => {
          const userContent = messages.map((m) => m.content).join('\n');
          capturedPrompts.push(userContent);
          if (userContent.includes('practice questions')) {
            return {
              model: 'mock-model-1',
              text: JSON.stringify({
                questions: [{ question: 'What is Big-O?', difficulty: 'Easy', answer: 'Upper bound.' }],
              }),
            };
          }
          if (userContent.includes('flashcards')) {
            return {
              model: 'mock-model-1',
              text: JSON.stringify({
                flashcards: [{ front: 'AVL balance factor', back: '-1, 0, or +1', topic: 'Trees' }],
              }),
            };
          }
          return { model: 'mock-model-1', text: 'Mock AI response.' };
        },
      }),
    };

    const bridge = createAcademyAiBridge({
      aiService: mockAiService,
      academyService,
      links,
      store: mockStore,
      journalService: mockJournalService,
    });

    assert.equal(WORKFLOW_DEFINITIONS.length, 10);
    const status = await bridge.getStatus();
    assert.equal(status.ready, true);

    const results = [
      await bridge.explainCourse('mit-6-006-algorithms', 'Why use AVL trees?'),
      await bridge.summarizeLecture('mit-6-006-algorithms', 1),
      await bridge.simplifyConcept('mit-6-006-algorithms', 'Amortized analysis'),
      await bridge.generateQuestions('mit-6-006-algorithms', 1, 3),
      await bridge.generateFlashcards('mit-6-006-algorithms', 1, 3),
      await bridge.generateRevisionNotes('mit-6-006-algorithms', 1),
      await bridge.recommendPrerequisites('mit-6-006-algorithms'),
      await bridge.crossReferencePdfs('mit-6-006-algorithms', 1),
      await bridge.generateStudyPlan('mit-6-006-algorithms', 6),
      await bridge.identifyLearningGaps('mit-6-006-algorithms'),
    ];

    assert.equal(results.length, 10);
    for (const r of results) {
      assert.equal(r.ok, true, `Workflow ${r.workflow} failed: ${r.text}`);
      assert.equal(r.offline, false);
      assert.equal(r.contextUsed.linkedPdfs, 1);
      assert.equal(r.contextUsed.linkedJournals, 1);
    }

    // Verify structured JSON parsing on questions & flashcards
    assert.equal(results[3].data.questions.length, 1);
    assert.equal(results[4].data.flashcards.length, 1);

    // Verify linked PDF & journal context appeared in prompt
    const crossRefPrompt = capturedPrompts[7];
    assert.ok(crossRefPrompt.includes('CLRS 4th Edition'));
    assert.ok(crossRefPrompt.includes('Big-O notation formalizes upper bounds'));
    assert.ok(crossRefPrompt.includes('Algorithm Reflections'));
    assert.ok(crossRefPrompt.includes('Need to practice master theorem recurrences'));
  });

  test('returns graceful offline/unconfigured fallback when AI is missing or unreachable', async (t) => {
    const db = createMemoryDb(t);
    const academyService = createAcademyService({ db });

    const noAiBridge = createAcademyAiBridge({ aiService: null, academyService });
    const status = await noAiBridge.getStatus();
    assert.equal(status.ready, false);

    const res1 = await noAiBridge.explainCourse('harvard-cs50-intro', 'Hello?');
    assert.equal(res1.ok, false);
    assert.equal(res1.offline, true);
    assert.match(res1.text, /Settings → Flipbook AI/);

    const unreachableBridge = createAcademyAiBridge({
      aiService: {
        resolve: async () => ({
          id: 'ollama',
          model: 'llama3',
          chat: async () => {
            const err = new Error('ECONNREFUSED');
            err.code = 'PROVIDER_UNREACHABLE';
            throw err;
          },
        }),
      },
      academyService,
    });
    const res2 = await unreachableBridge.summarizeLecture('harvard-cs50-intro', 1);
    assert.equal(res2.ok, false);
    assert.equal(res2.offline, true);
    assert.match(res2.text, /offline or unreachable/i);
  });
});

// ============================================================================
// 7. Cross-App Integrations
// ============================================================================

describe('7. Cross-App Integrations', () => {
  test('Home academyHub builds weeklyProgress, continueWatching, bookmarks, notes & suggestedNext', (t) => {
    const { store, db } = createTmpStore(t);
    const svc = createAcademyService({ db });
    svc.toggleLessonComplete('harvard-cs50-intro', 1, true);
    svc.updateVideoPosition('harvard-cs50-intro', 2, 240, 1200);

    const hub = buildAcademyHubPayload(store);
    assert.equal(hub.available, true);
    assert.equal(hub.weeklyProgress.completedThisWeek, 1);
    assert.equal(hub.weeklyProgress.weeklyGoal, 5);
    assert.ok(hub.continueWatching.length >= 1);
    assert.ok(hub.recentlyOpenedCourses.length >= 1);
    assert.ok(hub.recentStudyNotes.length >= 1);
    assert.ok(hub.recommendedCourses.length >= 1);
    assert.ok(hub.pendingLessons.length >= 1);
  });

  test('Discovery matchAcademyCourses scores matching courses and resolves prerequisites', (t) => {
    const { db } = createTmpStore(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);

    const match = matchAcademyCourses({
      db,
      query: 'machine learning',
      keywords: ['linear algebra', 'neural'],
      limit: 5,
    });
    assert.equal(match.available, true);
    assert.ok(match.courses.length > 0);
    assert.ok(match.courses.some((c) => c.category === 'ai' || c.category === 'math'));
  });

  test('Knowledge Graph projects course, lecture, and journal nodes & edges', (t) => {
    const { store, db } = createTmpStore(t);
    const bookId = store.addBook({ title: 'Introduction to Algorithms', path: '/tmp/clrs.pdf' });
    ensureAcademySchema(db);
    seedAcademyCatalog(db);
    const links = createAcademyLinks({ db });
    links.createLink({
      courseId: 'mit-6-006-algorithms',
      lessonId: 1,
      targetType: 'book',
      targetId: String(bookId),
      label: 'CLRS Textbook',
    });
    links.createLink({
      courseId: 'mit-6-006-algorithms',
      targetType: 'journal',
      targetId: 'j-graph-1',
      label: 'Graph Study Journal',
    });

    const graphStore = createGraphStore({ db });
    const input = graphStore.loadInput();
    const graph = buildGraph(input);

    assert.ok(graph.nodes.some((n) => n.id === 'course:mit-6-006-algorithms' && n.kind === 'course'));
    assert.ok(graph.nodes.some((n) => n.id === 'lecture:mit-6-006-algorithms:1' && n.kind === 'lecture'));
    assert.ok(graph.nodes.some((n) => n.id === 'journal:j-graph-1' && n.kind === 'journal'));
    const hasEdge = (a, b, kind) =>
      graph.edges.some((e) => e.kind === kind && ((e.from === a && e.to === b) || (e.from === b && e.to === a)));
    assert.ok(hasEdge('lecture:mit-6-006-algorithms:1', 'course:mit-6-006-algorithms', 'in-collection'));
    assert.ok(hasEdge('lecture:mit-6-006-algorithms:1', `book:${bookId}`, 'user-link'));
    assert.ok(hasEdge('course:mit-6-006-algorithms', 'journal:j-graph-1', 'user-link'));
  });

  test('Global Search indexes course:* and lesson:* documents and returns query matches', async (t) => {
    const { store, db } = createTmpStore(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);

    const sources = collectAcademySources(db);
    assert.ok(sources.some((s) => s.doc_id === 'course:harvard-cs50-intro' && s.kind === 'course'));
    assert.ok(sources.some((s) => s.doc_id.startsWith('lesson:harvard-cs50-intro:') && s.kind === 'lesson'));
    assert.equal(sources.filter((s) => s.kind === 'course').length, 63);
    assert.equal(sources.filter((s) => s.kind === 'lesson').length, 377);

    const searchSvc = createSearchService({ store });
    const cs50Sources = sources.filter(
      (s) => s.doc_id === 'course:harvard-cs50-intro' || s.doc_id === 'lesson:harvard-cs50-intro:1'
    );
    for (const src of cs50Sources) {
      await searchSvc.indexSource(src);
    }

    const res = searchSvc.search('CS50');
    assert.ok(res.results.length >= 1);
    assert.ok(res.results.some((h) => (h.docId || h.doc_id) === 'course:harvard-cs50-intro' || (h.docId || h.doc_id) === 'lesson:harvard-cs50-intro:1'));
  });

  test('Journal supports course/lecture link types and bidirectional backlinks', (t) => {
    assert.ok(LINK_TARGET_TYPES.includes('course'));
    assert.ok(LINK_TARGET_TYPES.includes('lecture'));
    assert.ok(REFERENCE_TYPES.includes('course'));

    const db = createMemoryDb(t);
    ensureAcademySchema(db);
    seedAcademyCatalog(db);
    const links = createAcademyLinks({ db });

    links.createLink({
      courseId: 'stanford-cs229-ml',
      lessonId: 2,
      targetType: 'journal',
      targetId: 'j-ml-1',
      quote: 'Gradient descent convergence',
      label: 'ML Journal',
    });

    const journalDoc = {
      id: 'j-ml-1',
      title: 'ML Journal',
      pages: [
        {
          id: 'p1',
          pageNumber: 1,
          text: [{ text: 'Studying Stanford CS229' }],
          links: [{ targetType: 'course', targetId: 'stanford-cs229-ml', label: 'CS229' }],
        },
      ],
    };

    const mockJournalStore = {
      list: () => [{ id: 'j-ml-1', title: 'ML Journal' }],
      get: (id) => (id === 'j-ml-1' ? journalDoc : null),
    };

    const jkg = createJournalKnowledgeGraph({ journalStore: mockJournalStore, db });
    const built = jkg.buildGraph();
    assert.ok(built.stats.courses >= 1);
    assert.ok(built.stats.lectures >= 1);

    const journalBacklinks = jkg.getBacklinks({ targetType: 'journal', targetId: 'j-ml-1' });
    assert.equal(journalBacklinks.ok, true);
    assert.ok(journalBacklinks.incoming.some((i) => i.sourceType === 'lecture' && i.courseId === 'stanford-cs229-ml'));

    const courseBacklinks = jkg.getBacklinks({ targetType: 'course', targetId: 'stanford-cs229-ml' });
    assert.ok(courseBacklinks.outgoing.some((o) => o.journalId === 'j-ml-1'));
    assert.ok(courseBacklinks.incoming.some((i) => i.journalId === 'j-ml-1'));
  });

  test('Backup/Restore roundtrip (merge & replace) preserves all 6 academy tables', (t) => {
    const srcDb = createMemoryDb(t);
    const srcSvc = createAcademyService({ db: srcDb });
    const srcLinks = createAcademyLinks({ db: srcDb });

    srcSvc.createCustomCourse({ id: 'backup-custom-1', title: 'Backup Custom Course' });
    srcSvc.saveNote('harvard-cs50-intro', 'Backup Note');
    srcSvc.toggleLessonComplete('harvard-cs50-intro', 1, true);
    srcLinks.createLink({ courseId: 'harvard-cs50-intro', targetType: 'concept', targetId: 'recursion' });

    const payload = exportAcademyTables(srcDb);
    assert.equal(payload.academy_courses.length, 64);
    assert.equal(payload.academy_lesson_progress.length, 1);
    assert.equal(payload.academy_course_links.length, 1);

    // Merge into a target DB that has its own custom course
    const mergeDb = createMemoryDb(t);
    const mergeSvc = createAcademyService({ db: mergeDb });
    mergeSvc.createCustomCourse({ id: 'target-only-course', title: 'Target Only' });

    const mergeStats = importAcademyTables(mergeDb, payload, { strategy: 'merge' });
    assert.ok(mergeStats.total > 0);
    assert.ok(mergeSvc.getCourse('backup-custom-1'));
    assert.ok(mergeSvc.getCourse('target-only-course'));
    assert.equal(mergeSvc.getCourse('harvard-cs50-intro').note, 'Backup Note');

    // Replace into target DB removes target-only-course
    const replaceDb = createMemoryDb(t);
    const replaceSvc = createAcademyService({ db: replaceDb });
    replaceSvc.createCustomCourse({ id: 'ephemeral-course', title: 'Should Be Replaced' });

    importAcademyTables(replaceDb, payload, { strategy: 'replace' });
    assert.equal(replaceSvc.getCourse('ephemeral-course'), null);
    assert.ok(replaceSvc.getCourse('backup-custom-1'));
    assert.equal(replaceSvc.getCourse('harvard-cs50-intro').note, 'Backup Note');
  });
});


// ============================================================================
// 8. Corsoe Preferences, Study Time, Lesson Notes, 5-Repo Sync & Full Backup
// ============================================================================

describe('8. Corsoe Preferences, Study Time, Lesson Notes & Full Backup', () => {
  test('preferences, study time, and per-lesson notes persist cleanly', (t) => {
    const db = createMemoryDb(t);
    const svc = createAcademyService({ db });

    const prefs0 = svc.getPreferences();
    assert.equal(prefs0.viewMode, 'grid');
    assert.equal(prefs0.weeklyGoal, 5);

    const prefs1 = svc.setPreferences({ viewMode: 'list', weeklyGoal: 12, pageSize: 48 });
    assert.equal(prefs1.viewMode, 'list');
    assert.equal(prefs1.weeklyGoal, 12);
    assert.equal(prefs1.pageSize, 48);

    const st = svc.recordStudyTime('harvard-cs50-intro', 1, 90);
    assert.equal(st.lessonStudySeconds, 90);
    const ln = svc.saveLessonNote('harvard-cs50-intro', 1, 'Fundamental theorem intuition');
    assert.equal(ln.note, 'Fundamental theorem intuition');

    const notesRes = svc.getLessonNotes('harvard-cs50-intro');
    assert.equal(notesRes.notes[1], 'Fundamental theorem intuition');

    const analytics = svc.getAnalytics(8);
    assert.ok(analytics.totalStudySeconds >= 90);
  });

  test('full corsoe-backup-v1 exportFullBackup and importFullBackup merge & replace work', (t) => {
    const srcDb = createMemoryDb(t);
    const srcSvc = createAcademyService({ db: srcDb });
    const srcTransfer = createAcademyTransfer({ db: srcDb });

    srcSvc.createCustomCourse({ id: 'corsoe-custom-99', title: 'Category Theory Seminar' });
    srcSvc.setPreferences({ viewMode: 'list', weeklyGoal: 9 });
    srcSvc.saveLessonNote('harvard-cs50-intro', 1, 'Epsilon-delta proof');
    srcSvc.recordStudyTime('harvard-cs50-intro', 1, 120);

    const backup = srcTransfer.exportFullBackup();
    assert.equal(backup.format, 'corsoe-backup-v1');
    assert.equal(backup.version, 1);
    assert.ok(backup.courses.some((c) => c.id === 'corsoe-custom-99'));
    assert.ok(backup.lessonProgress.some((lp) => lp.courseId === 'harvard-cs50-intro' && lp.note === 'Epsilon-delta proof'));

    const dstDb = createMemoryDb(t);
    const dstSvc = createAcademyService({ db: dstDb });
    const dstTransfer = createAcademyTransfer({ db: dstDb });
    dstSvc.createCustomCourse({ id: 'dst-only-1', title: 'Local Only Course' });

    const mergeRes = dstTransfer.importFullBackup(JSON.stringify(backup), 'merge');
    assert.equal(mergeRes.ok, true);
    assert.ok(dstSvc.getCourse('corsoe-custom-99'));
    assert.ok(dstSvc.getCourse('dst-only-1'));
    assert.equal(dstSvc.getLessonNotes('harvard-cs50-intro').notes[1], 'Epsilon-delta proof');

    const repRes = dstTransfer.importFullBackup(backup, 'replace');
    assert.equal(repRes.ok, true);
    assert.equal(dstSvc.getCourse('dst-only-1'), null);
    assert.ok(dstSvc.getCourse('corsoe-custom-99'));
  });
});
