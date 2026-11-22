// test/intelligence-analytics.test.js
//
// The analytics contract, exercised against a real SQLite library:
//   - totals come from rows, not from the renderer's idea of the library
//   - an unread open cannot outrank a document that was actually read
//   - every insight's evidence points at a book that exists
//   - quiz questions carry a page and a verbatim source sentence
//   - the reading tracker is preferred over the page-save estimate
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const { createIntelligenceService } = require('../main/intelligence/service.js');
const { resolveRange } = require('../main/intelligence/metrics.js');
const { dayKey, addDays } = require('../main/intelligence/util.js');

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-intel-'));
  const booksDir = path.join(dir, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const store = createStore(path.join(dir, 'flipbook.db'));
  return { dir, booksDir, store, service: null };
}

function todayAt(hours, minutes = 0) {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

function daysAgoAt(days, hours, minutes = 0) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hours, minutes, 0, 0);
  return date;
}

function seedBook(store, over = {}) {
  const id = store.addBook({
    title: over.title || 'Untitled Document',
    author: over.author || 'A. Author',
    path: `/tmp/${Math.random().toString(36).slice(2)}.pdf`,
    pageCount: over.pageCount == null ? 20 : over.pageCount,
    category: over.category || null,
    subcategory: over.subcategory || null,
    subject: over.subject || null
  });
  if (over.lastPage != null || over.lastOpenedAt) {
    store.updateBook(id, {
      last_page: over.lastPage == null ? null : over.lastPage,
      last_opened_at: over.lastOpenedAt || null
    });
  }
  if (over.paper) {
    store.upsertPaperMeta(id, {
      arxivId: over.paper.arxivId || `2401.${String(id).padStart(5, '0')}`,
      primaryCategory: over.paper.primaryCategory || 'cs.RO',
      categories: over.paper.categories || ['cs.RO', 'cs.LG'],
      abstract: over.paper.abstract || '',
      journalRef: over.paper.journalRef || '',
      published: over.paper.published || '2025-01-01'
    });
  }
  if (over.publication) store.upsertPublicationMeta(id, over.publication);
  return id;
}

function readSession(store, bookId, { days = 0, times = [[9, 0], [9, 3], [9, 8]], page = 1 } = {}) {
  const started = daysAgoAt(days, times[0][0], times[0][1]).toISOString();
  times.forEach(([hour, minute], index) => {
    store.insertHistoryExplicit(bookId, page + index, started, daysAgoAt(days, hour, minute).toISOString());
  });
}

test('empty library produces zeroed totals and no invented insight', () => {
  const { store, booksDir } = workspace();
  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '90d', refresh: true });
  assert.equal(snap.overview.documents, 0);
  assert.equal(snap.overview.readingHours, 0);
  assert.deepEqual(snap.insights, []);
  assert.deepEqual(snap.recommendations, []);
  assert.equal(snap.sources.hasReadingTracker, false);
});

test('totals are derived from the books and reading rows that exist', () => {
  const { store, booksDir } = workspace();
  const completed = seedBook(store, {
    title: 'Completed Robotics Survey',
    category: 'Robotics',
    pageCount: 10,
    lastPage: 10,
    lastOpenedAt: todayAt(9)
  });
  const inProgress = seedBook(store, {
    title: 'Control Theory Notes',
    category: 'Control Theory',
    pageCount: 40,
    lastPage: 12,
    lastOpenedAt: todayAt(10)
  });
  seedBook(store, { title: 'Never Opened', category: 'Poetry', pageCount: 30 });

  readSession(store, completed, { times: [[9, 0], [9, 3], [9, 8]], page: 1 });
  readSession(store, inProgress, { times: [[10, 0], [10, 2]], page: 4 });

  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '90d', refresh: true });

  assert.equal(snap.overview.documents, 3);
  assert.equal(snap.overview.completed, 1);
  assert.equal(snap.overview.inProgress, 1);
  assert.equal(snap.overview.sessions, 2);
  assert.ok(snap.overview.readingMinutes > 0);
  // Two sessions: 60s + 180s + 300s, and 60s + 120s = 720s = 12 minutes.
  assert.equal(snap.overview.readingHours, 0.2);
  assert.equal(snap.totals.readingSource.source, 'reading_history');
  assert.equal(snap.totals.readingSource.measured, false);
});

test('an opened-but-unread document cannot outrank a document that was read', () => {
  const { store, booksDir } = workspace();
  const read = seedBook(store, {
    title: 'Deep Learning for Legged Robots',
    category: 'Robotics',
    pageCount: 60,
    lastPage: 40,
    lastOpenedAt: todayAt(11)
  });
  const opened = seedBook(store, {
    title: 'A Poetry Anthology',
    category: 'Poetry',
    pageCount: 120,
    lastPage: 1,
    lastOpenedAt: todayAt(12)
  });
  readSession(store, read, { times: [[9, 0], [9, 10], [9, 25], [9, 40]], page: 1 });
  store.addNote(read, 8, 'Key result: the controller generalises across terrains.');

  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '30d', refresh: true });
  const robotics = snap.interests.disciplines.find((d) => d.label === 'Robotics');
  const poetry = snap.interests.disciplines.find((d) => d.label === 'Poetry');
  assert.ok(robotics, 'Robotics should be present');
  assert.ok(poetry, 'Poetry should be present');
  assert.ok(robotics.score > poetry.score, 'read subject should outweigh an unread open');
  assert.ok(robotics.minutes > 0);
  assert.equal(poetry.minutes, 0);
  assert.equal(snap.interests.primary[0].label, 'Robotics');
  void opened;
});

test('insight evidence bookIds all exist in the library', () => {
  const { store, booksDir } = workspace();
  const ids = new Set();
  const a = seedBook(store, {
    title: 'Neural Networks for Perception',
    category: 'Computer Vision',
    pageCount: 50,
    lastPage: 50,
    lastOpenedAt: todayAt(8)
  });
  const b = seedBook(store, {
    title: 'Autonomous Drone Control',
    category: 'Robotics',
    pageCount: 80,
    lastPage: 45,
    lastOpenedAt: todayAt(9)
  });
  const c = seedBook(store, {
    title: 'Sensor Fusion in Practice',
    category: 'Robotics',
    subcategory: 'Sensor Fusion',
    pageCount: 30,
    lastPage: 10,
    lastOpenedAt: todayAt(10)
  });
  ids.add(a); ids.add(b); ids.add(c);
  readSession(store, a, { days: 1, times: [[9, 0], [9, 12], [9, 25]], page: 1 });
  readSession(store, b, { times: [[9, 0], [9, 20], [9, 45]], page: 1 });
  readSession(store, c, { times: [[10, 0], [10, 8]], page: 1 });

  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '30d', refresh: true });
  assert.ok(snap.insights.length > 0, 'expected at least one evidence-backed insight');
  for (const insight of snap.insights) {
    assert.ok(['observation', 'hypothesis'].includes(insight.kind));
    assert.ok(Array.isArray(insight.evidence));
    assert.ok(insight.evidence.length > 0);
    for (const item of insight.evidence) {
      for (const bookId of item.bookIds || []) {
        assert.ok(ids.has(bookId), `evidence points at an existing book: ${bookId}`);
      }
    }
  }
  // A hypothesis must state its basis; an observation must not pretend to be one.
  for (const hypothesis of snap.insights.filter((i) => i.kind === 'hypothesis')) {
    assert.ok(hypothesis.basis && hypothesis.basis.length > 10, 'hypothesis carries a basis');
  }
});

test('the reading tracker is preferred over the page-save estimate', () => {
  const { store, booksDir } = workspace();
  const id = seedBook(store, { title: 'Tracked Reading', category: 'Machine Learning', pageCount: 40, lastPage: 12, lastOpenedAt: todayAt(11) });
  const db = store.getDb();
  const day = dayKey(new Date());
  db.exec(`
    CREATE TABLE reading_sessions (
      id TEXT PRIMARY KEY, book_id INTEGER, started_at TEXT, ended_at TEXT, last_active_at TEXT,
      active_ms INTEGER, idle_ms INTEGER, day TEXT, state TEXT
    );
    CREATE TABLE reading_day_stats (
      day TEXT, book_id INTEGER, active_ms INTEGER, idle_ms INTEGER, sessions INTEGER,
      pages_visited INTEGER, page_turns INTEGER, first_at TEXT, last_at TEXT,
      PRIMARY KEY (day, book_id)
    );
    CREATE TABLE reading_page_stats (
      book_id INTEGER, page INTEGER, active_ms INTEGER, visits INTEGER, last_visited_at TEXT,
      PRIMARY KEY (book_id, page)
    );
  `);
  db.prepare('INSERT INTO reading_sessions (id, book_id, active_ms, idle_ms, day, state) VALUES (?, ?, ?, ?, ?, ?)')
    .run('s1', id, 600000, 120000, day, 'completed');
  db.prepare('INSERT INTO reading_day_stats (day, book_id, active_ms, idle_ms, sessions, pages_visited, page_turns, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(day, id, 600000, 120000, 1, 8, 7, new Date().toISOString(), new Date().toISOString());
  db.prepare('INSERT INTO reading_page_stats (book_id, page, active_ms, visits, last_visited_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, 3, 90000, 2, new Date().toISOString());

  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '7d', refresh: true });
  assert.equal(snap.totals.readingSource.source, 'reading_sessions');
  assert.equal(snap.totals.readingSource.measured, true);
  assert.equal(snap.overview.readingMinutes, 10);
  assert.equal(snap.overview.pagesRead, 1);
  assert.equal(snap.overview.currentStreak, 1);
});

test('subject filter restricts every total it touches', () => {
  const { store, booksDir } = workspace();
  const robotics = seedBook(store, { title: 'Robot Kinematics', category: 'Robotics', pageCount: 20, lastPage: 20, lastOpenedAt: todayAt(9) });
  seedBook(store, { title: 'Modern Poetry', category: 'Poetry', pageCount: 40, lastOpenedAt: todayAt(10) });
  readSession(store, robotics, { times: [[9, 0], [9, 5]] });
  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '30d', subject: 'Robotics', refresh: true });
  assert.equal(snap.overview.documents, 1);
  assert.equal(snap.overview.completed, 1);
  assert.equal(snap.subject, 'Robotics');
  assert.equal(snap.interests.disciplines.length, 1);
  assert.equal(snap.interests.disciplines[0].label, 'Robotics');
});

test('quiz questions are extractive, page-referenced and gradeable', () => {
  const { store, booksDir } = workspace();
  const id = seedBook(store, {
    title: 'Foundations of State Estimation',
    category: 'Robotics',
    pageCount: 30,
    lastPage: 12,
    lastOpenedAt: todayAt(9)
  });
  store.indexBookPages(id, [
    {
      page: 7,
      text: 'A Kalman filter is a recursive estimator that fuses noisy measurements with a dynamic model. ' +
        'The covariance matrix represents uncertainty in the estimated state vector. ' +
        'Prediction propagates the covariance forward through the linear dynamics model. ' +
        'Correction updates the estimate using the innovation and the Kalman gain matrix. ' +
        'Nonlinear systems require an extended filter because the transition function is not linear.'
    }
  ]);
  readSession(store, id, { times: [[9, 0], [9, 10]] });

  const service = createIntelligenceService({ store, booksDir });
  const run = service.createQuiz({
    mode: 'single',
    bookIds: [id],
    count: 3,
    difficulty: 'medium',
    kinds: ['mcq', 'short', 'explain']
  });
  assert.ok(run.question, 'a first question was generated');
  assert.equal(run.question.bookId, id);
  assert.equal(run.question.page, 7);
  assert.ok(run.question.prompt.length > 20);

  const wrong = run.question.kind === 'mcq' ? '__definitely_not_a_choice__' : 'nothing relevant here';
  const graded = service.quizAnswer({
    sessionId: run.session.id,
    questionId: run.question.id,
    response: wrong
  });
  assert.equal(graded.correct, false);
  assert.ok(graded.correctAnswer && graded.correctAnswer.length > 0);
  assert.ok(graded.evidence.quote && graded.evidence.quote.length > 0);
  assert.equal(graded.evidence.bookId, id);
  assert.equal(graded.evidence.page, 7);
  assert.equal(graded.finished, false);

  // The revealed sentence is a verbatim substring of the indexed page.
  const pageText = store.getBookPageTexts(id, { limit: 10 }).map((row) => row.text).join(' ');
  assert.ok(pageText.includes(graded.evidence.quote), 'evidence quote is verbatim page text');

  let session = graded.session;
  let fingerprint = null;
  while (session.answeredCount < session.questionCount) {
    const next = service.quizNext(run.session.id);
    assert.ok(next.question, 'next question generated');
    fingerprint = service.quizAnswer({
      sessionId: run.session.id,
      questionId: next.question.id,
      response: next.question.kind === 'mcq' ? next.question.choices[0] : 'the covariance matrix represents uncertainty',
      selfAssessed: next.question.kind === 'explain' ? true : null
    });
    session = fingerprint.session;
  }
  assert.equal(session.answeredCount, 3);
  assert.ok(session.score != null);

  const stored = service.quizSession(run.session.id);
  assert.equal(stored.questions.length, 3);
  assert.ok(stored.questions.every((q) => q.revealed));
  assert.ok(stored.questions.every((q) => q.evidence && typeof q.evidence.quote === 'string'));
});

test('quiz rejects a scope it cannot generate from instead of inventing questions', () => {
  const { store, booksDir } = workspace();
  const id = seedBook(store, { title: 'Unindexed Book', category: 'General', pageCount: 10, lastOpenedAt: todayAt(9) });
  const service = createIntelligenceService({ store, booksDir });
  assert.throws(
    () => service.createQuiz({ mode: 'single', bookIds: [id], count: 2 }),
    /No readable page text/,
    'no page text means an explicit failure, not an invented question'
  );

  const empty = workspace();
  const emptyService = createIntelligenceService({ store: empty.store, booksDir: empty.booksDir });
  assert.throws(() => emptyService.createQuiz({ mode: 'mixed', count: 3 }), /no documents/i);
});

test('timeline, heatmap and milestones agree with recorded activity', () => {
  const { store, booksDir } = workspace();
  const id = seedBook(store, { title: 'Long Reader', category: 'Physics', pageCount: 100, lastPage: 100, lastOpenedAt: todayAt(9) });
  readSession(store, id, { days: 0, times: [[9, 0], [9, 30], [10, 0]], page: 10 });
  readSession(store, id, { days: 1, times: [[9, 0], [9, 20]], page: 20 });
  readSession(store, id, { days: 2, times: [[9, 0], [9, 15]], page: 30 });

  const service = createIntelligenceService({ store, booksDir });
  const snap = service.snapshot({ range: '30d', refresh: true });
  const active = snap.timeline.daily.filter((day) => day.minutes > 0);
  assert.equal(active.length, 3);
  const heatActive = snap.timeline.heatmap.days.filter((day) => day.minutes > 0).length;
  assert.ok(heatActive >= 3);
  assert.equal(snap.overview.currentStreak, 3);
  assert.ok(snap.timeline.milestones.some((m) => m.kind === 'completed'));
  const total = snap.timeline.daily.reduce((n, day) => n + day.minutes, 0);
  assert.ok(Math.abs(total - snap.overview.readingHours * 60) < 1.5);
});

test('graph summary exposes stable node ids for other surfaces', () => {
  const { store, booksDir } = workspace();
  seedBook(store, {
    title: 'Topic Graph',
    category: 'Control Theory',
    subcategory: 'Model Predictive Control',
    pageCount: 20,
    lastOpenedAt: todayAt(9),
    publication: { kind: 'paper', subjects: ['Control Theory'], topics: ['Model Predictive Control', 'Trajectory Optimization'], year: 2024 }
  });
  const service = createIntelligenceService({ store, booksDir });
  const summary = service.graphSummary({ range: '1y', refresh: true });
  assert.equal(summary.nodeIds.discipline, 'discipline:<slug>');
  assert.ok(summary.disciplines.every((d) => d.id.startsWith('discipline:')));
  assert.ok(summary.concepts.every((c) => c.id.startsWith('concept:')));
  assert.ok(summary.bookWeights.every((b) => Number.isInteger(b.bookId)));
});

test('exports carry the evidence, not just the numbers', () => {
  const { store, booksDir } = workspace();
  const id = seedBook(store, { title: 'Evidence Book', category: 'Robotics', pageCount: 20, lastPage: 20, lastOpenedAt: todayAt(9) });
  readSession(store, id, { times: [[9, 0], [9, 10], [9, 20]] });
  const service = createIntelligenceService({ store, booksDir });
  const markdown = service.exportReport({ format: 'markdown', range: '30d' });
  assert.ok(markdown.filename.endsWith('.md'));
  assert.match(markdown.content, /## Insights/);
  assert.match(markdown.content, /Evidence:/);
  assert.match(markdown.content, /Reading time source:/);

  const csv = service.exportReport({ format: 'csv', range: '30d' });
  assert.match(csv.content, /^date,minutes,pages,sessions,documents/);
  const json = service.exportReport({ format: 'json', range: '30d' });
  const parsed = JSON.parse(json.content);
  assert.ok(parsed.overview.documents >= 1);
});

test('range resolution returns a comparable preceding window', () => {
  const range = resolveRange('30d', { today: new Date('2026-03-30T12:00:00') });
  assert.equal(range.from, '2026-03-01');
  assert.equal(range.to, '2026-03-30');
  assert.equal(range.prevTo, '2026-02-28');
  assert.equal(range.prevFrom, '2026-01-30');
  const all = resolveRange('all', { today: new Date('2026-03-30T12:00:00'), earliest: '2026-03-01' });
  assert.equal(all.from, '2026-03-01');
  assert.equal(all.hasComparison, false);
  assert.equal(all.prevFrom, dayKey(addDays(new Date('2026-03-01T12:00:00'), -1)));
});
