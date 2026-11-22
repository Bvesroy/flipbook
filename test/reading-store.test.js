// test/reading-store.test.js
// Reading intelligence against a real SQLite database: session lifecycle,
// idle accounting, page dwell, revisits, durable progress, annotations, daily
// rollups, analytics, goals, milestones, retention and recovery.
//
// The clock is injected, so "five minutes later" is an exact number rather than
// a sleep, and every assertion is about recorded activity instead of an
// estimate derived from page loads.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const { createReadingStore } = require('../main/reading/store.js');
const { ensureReadingSchema, readVersion, SCHEMA_VERSION } = require('../main/reading/schema.js');
const M = require('../main/reading/model.js');
const { saveHighlights } = require('../main/highlights.js');
const { saveAnnotations } = require('../main/annotations.js');

const MIN = 60 * 1000;

function setup({ booksDir = null, start = '2026-04-06T09:00:00.000Z' } = {}) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      author TEXT,
      path TEXT,
      page_count INTEGER,
      subject TEXT,
      category TEXT,
      genre TEXT,
      format TEXT NOT NULL DEFAULT 'pdf',
      source TEXT NOT NULL DEFAULT 'local',
      origin TEXT NOT NULL DEFAULT 'local',
      last_page INTEGER
    );
    CREATE TABLE reading_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER,
      page INTEGER,
      session_started_at TEXT,
      recorded_at TEXT DEFAULT (datetime('now'))
    );
  `);
  db.prepare("INSERT INTO books (id, title, author, page_count, subject) VALUES (1, 'Robotics Research', 'Ada', 100, 'Robotics')").run();
  db.prepare("INSERT INTO books (id, title, author, page_count, subject) VALUES (2, 'Linear Algebra', 'Emmy', 200, 'Mathematics')").run();
  db.prepare("INSERT INTO books (id, title, author, page_count, subject) VALUES (3, 'Neural Networks', 'Grace', 50, 'Machine Learning')").run();
  let clock = Date.parse(start);
  const now = () => new Date(clock);
  const store = createReadingStore({
    db,
    booksDir,
    loadHighlights: booksDir ? require('../main/highlights.js').loadHighlights : null,
    loadAnnotations: booksDir ? require('../main/annotations.js').loadAnnotations : null,
    now
  });
  return {
    db,
    store,
    now,
    at: () => new Date(clock).toISOString(),
    advance(ms) {
      clock += ms;
      return new Date(clock).toISOString();
    },
    setClock(iso) {
      clock = Date.parse(iso);
    }
  };
}

function readFor(env, session, { page, ms, step = 10 * 1000 }) {
  let elapsed = 0;
  while (elapsed < ms) {
    const delta = Math.min(step, ms - elapsed);
    env.advance(delta);
    env.store.beat({ sessionId: session.id, page, active: true, at: env.at() });
    elapsed += delta;
  }
  return elapsed;
}

function session(env, payload = {}) {
  return env.store.startSession({
    bookId: 1,
    tabId: 'tab-1',
    pane: 0,
    page: 1,
    pageCount: 100,
    at: env.at(),
    ...payload
  }).session;
}

test('schema is additive, idempotent and versions itself in library_state', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE books (id INTEGER PRIMARY KEY); CREATE TABLE library_state (key TEXT PRIMARY KEY, value TEXT)');
  const first = ensureReadingSchema(db);
  assert.equal(first.version, SCHEMA_VERSION);
  assert.equal(readVersion(db), SCHEMA_VERSION);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'reading_%' ORDER BY name").all().map((row) => row.name);
  for (const name of ['reading_sessions', 'reading_events', 'reading_session_pages', 'reading_page_stats', 'reading_document_stats', 'reading_day_stats', 'reading_annotations', 'reading_goals', 'reading_milestones', 'reading_settings']) {
    assert.ok(tables.includes(name), `${name} should exist`);
  }
  const second = ensureReadingSchema(db);
  assert.equal(second.previous, SCHEMA_VERSION, 'a second start is a no-op');
  assert.equal(readVersion(db), SCHEMA_VERSION);
});

test('a session records active time, page dwell and durable progress', () => {
  const env = setup();
  let s = session(env);
  assert.equal(s.startPage, 1);
  env.advance(10 * 1000);
  let result = env.store.beat({ sessionId: s.id, page: 1, active: true, at: env.at() });
  assert.equal(result.session.activeMs, 10 * 1000);
  assert.equal(result.session.idleMs, 0);
  env.advance(10 * 1000);
  result = env.store.beat({ sessionId: s.id, page: 2, active: true, at: env.at() });
  assert.equal(result.session.activeMs, 20 * 1000);
  assert.equal(result.session.endPage, 2);
  assert.equal(result.session.pageTurns, 1);
  assert.equal(result.session.pagesVisited, 2);

  env.advance(5000);
  const ended = env.store.endSession({ sessionId: s.id, reason: 'closed', page: 2, at: env.at() });
  assert.equal(ended.activeMs, 25 * 1000);
  assert.equal(ended.state, 'closed');
  assert.equal(ended.document.progressPage, 2);
  assert.equal(ended.document.progressPercent, 0.02);
  assert.equal(ended.document.status, 'in_progress');
  assert.equal(ended.document.sessionCount, 1);

  const pageOne = env.db.prepare('SELECT * FROM reading_page_stats WHERE book_id = 1 AND page = 1').get();
  assert.equal(pageOne.active_ms, 20 * 1000, 'the gap before the flip belongs to the page that was on screen');
  assert.equal(pageOne.visits, 1);
  const pageTwo = env.db.prepare('SELECT * FROM reading_page_stats WHERE book_id = 1 AND page = 2').get();
  assert.equal(pageTwo.active_ms, 5000);
  assert.equal(pageTwo.max_dwell_ms, 5000);
});

test('idle gaps are not credited as reading', () => {
  const env = setup();
  const s = session(env);
  env.advance(10 * 1000);
  env.store.beat({ sessionId: s.id, page: 1, active: true, at: env.at() });
  env.advance(5 * MIN);
  let result = env.store.beat({ sessionId: s.id, page: 1, active: true, at: env.at() });
  assert.equal(result.session.activeMs, 10 * 1000 + 2 * MIN, 'only the idle threshold is credited');
  assert.equal(result.session.idleMs, 3 * MIN);
  env.advance(4 * MIN);
  result = env.store.beat({ sessionId: s.id, page: 1, active: false, at: env.at() });
  assert.equal(result.session.activeMs, 10 * 1000 + 2 * MIN);
  assert.equal(result.session.idleMs, 7 * MIN, 'an explicitly inactive gap is all idle');
  const doc = env.store.documentState(1);
  assert.equal(doc.totalActiveMs, result.session.activeMs);
  assert.equal(doc.idleMs, result.session.idleMs);
});

test('tabs and split panes hold independent sessions and do not double count a reopen', () => {
  const env = setup();
  const a = session(env, { tabId: 'tab-a', pane: 0 });
  const b = session(env, { tabId: 'tab-b', pane: 1 });
  assert.notEqual(a.id, b.id);
  assert.equal(b.bookId, 1);

  env.advance(10 * 1000);
  env.store.beat({ sessionId: a.id, page: 1, active: true, at: env.at() });
  env.store.beat({ sessionId: b.id, page: 4, active: true, at: env.at() });
  env.advance(10 * 1000);
  env.store.beat({ sessionId: a.id, page: 2, active: true, at: env.at() });
  env.store.beat({ sessionId: b.id, page: 5, active: true, at: env.at() });

  const reopened = env.store.startSession({ bookId: 1, tabId: 'tab-a', pane: 0, page: 2 });
  assert.equal(reopened.resumed, true);
  assert.equal(reopened.session.id, a.id, 'the same pane keeps its session');

  const active = env.db.prepare("SELECT id FROM reading_sessions WHERE book_id = 1 AND state = 'active'").all();
  assert.equal(active.length, 2);
  const doc = env.store.documentState(1);
  assert.equal(doc.totalActiveMs, 40 * 1000, 'two panes each contributed their own ten seconds twice');
  assert.equal(doc.pagesVisited, 4);
});

test('progress survives a store restart and recovery closes stale sessions honestly', () => {
  const env = setup();
  let s = session(env);
  env.advance(10 * 1000);
  env.store.beat({ sessionId: s.id, page: 30, active: true, at: env.at() });
  env.store.endSession({ sessionId: s.id, reason: 'closed', page: 30, at: env.at() });

  const restarted = createReadingStore({ db: env.db, now: env.now });
  const state = restarted.documentState(1);
  assert.equal(state.progressPage, 30);
  assert.equal(state.progressPercent, 0.3);
  assert.equal(state.status, 'in_progress');

  // A crash leaves the session active; recovery must end it at the last beat
  // and must not credit the time between that beat and the next launch.
  env.advance(1000);
  s = session(env, { tabId: 'tab-crash', pane: 0, page: 31 });
  env.advance(7000);
  restarted.beat({ sessionId: s.id, page: 31, active: true, at: env.at() });
  const activeMs = restarted._session(s.id).active_ms;
  env.advance(6 * 60 * MIN);
  const recovered = createReadingStore({ db: env.db, now: env.now }).recoverStaleSessions();
  assert.equal(recovered.closed, 1);
  const row = env.db.prepare('SELECT * FROM reading_sessions WHERE id = ?').get(s.id);
  assert.equal(row.state, 'closed');
  assert.equal(row.close_reason, 'recovered');
  assert.equal(row.active_ms, activeMs, 'the six hours the app was gone are not reading');
  assert.ok(env.db.prepare("SELECT COUNT(*) AS n FROM reading_sessions WHERE state = 'active'").get().n === 0);
});

test('page revisits, reading order and skipped pages are recorded', () => {
  const env = setup();
  const s = session(env);
  const sequence = [1, 2, 4, 5, 4, 6];
  for (const page of sequence) {
    env.advance(10 * 1000);
    env.store.beat({ sessionId: s.id, page, active: true, at: env.at() });
  }
  const report = env.store.pageReport(1);
  assert.deepEqual(report.sequence.map((row) => row.page), [1, 2, 4, 5, 6]);
  const pageFour = report.sequence.find((row) => row.page === 4);
  assert.equal(pageFour.visits, 2);
  assert.deepEqual(report.skipped, [3]);
  const stats = report.pages.find((row) => row.page === 4);
  assert.equal(stats.revisited, true);
  assert.equal(stats.visits, 2);
});

test('manual progress and status are durable and activity can resume a paused document', () => {
  const env = setup();
  // Continue Reading belongs to the library's own column; this module tracks
  // progress beside it and must never write it.
  env.db.prepare('UPDATE books SET last_page = 7 WHERE id = 2').run();
  let doc = env.store.setProgress({ bookId: 2, page: 50, at: env.at() });
  assert.equal(doc.progressPage, 50);
  assert.equal(doc.progressPercent, 0.25);
  assert.equal(doc.status, 'in_progress');
  assert.equal(doc.manuallySet, true);
  assert.equal(doc.source, 'manual');

  doc = env.store.setProgress({ bookId: 2, status: 'paused', at: env.at() });
  assert.equal(doc.status, 'paused');
  doc = env.store.setProgress({ bookId: 2, page: 200, at: env.at() });
  assert.equal(doc.status, 'completed');
  assert.equal(doc.progressPercent, 1);
  doc = env.store.setProgress({ bookId: 2, status: 'archived', at: env.at() });
  assert.equal(doc.status, 'archived');
  assert.ok(doc.archivedAt);
  doc = env.store.setProgress({ bookId: 2, status: 'paused', at: env.at() });
  assert.equal(doc.status, 'paused');
  assert.equal(doc.archivedAt, null, 'leaving the archive clears the archive timestamp');

  const s = env.store.startSession({ bookId: 2, tabId: 't-resume', pane: 0, page: 200 }).session;
  env.advance(10 * 1000);
  env.store.beat({ sessionId: s.id, page: 200, active: true, at: env.at() });
  env.advance(1000);
  const ended = env.store.endSession({ sessionId: s.id, page: 200, at: env.at() });
  assert.equal(ended.document.status, 'completed', 'reading a completed document does not demote it');

  doc = env.store.setProgress({ bookId: 2, status: 'paused', at: env.at() });
  const other = env.store.startSession({ bookId: 2, tabId: 't-resume-2', pane: 0, page: 60 }).session;
  env.advance(10 * 1000);
  env.store.beat({ sessionId: other.id, page: 60, active: true, at: env.at() });
  env.advance(1000);
  const resumed = env.store.endSession({ sessionId: other.id, page: 60, at: env.at() });
  assert.equal(resumed.document.status, 'in_progress', 'a manual pause yields to real reading');
  assert.equal(env.db.prepare('SELECT last_page FROM books WHERE id = 2').get().last_page, 7, 'the library resume column is untouched');
});

test('annotation observation stores identity and page but never the text', () => {
  const env = setup();
  const observed = env.store.observeAnnotations(1, 'highlight', [
    { id: 'hl-a', page: 4, text: 'the harbour was empty at dawn', color: '#f6e58d', style: 'highlighter', createdAt: '2026-04-01T10:00:00.000Z' },
    { id: 'hl-b', page: 9, text: 'second passage', color: '#c5dcf0' }
  ]);
  assert.equal(observed, 2);
  const rows = env.db.prepare('SELECT * FROM reading_annotations WHERE book_id = 1 ORDER BY page').all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, 'highlight');
  assert.equal(rows[0].page, 4);
  assert.ok(!rows[0].meta_json.includes('harbour'), 'highlight text is not copied into the reading log');

  const s = session(env, { page: 4 });
  env.advance(10 * 1000);
  env.store.beat({ sessionId: s.id, page: 4, active: true, at: env.at() });
  env.store.recordAnnotation({ sessionId: s.id, bookId: 1, page: 4, kind: 'highlight', sourceId: 'hl-a', phase: 'enter', at: env.at() });
  env.store.recordAnnotation({ sessionId: s.id, bookId: 1, page: 4, kind: 'highlight', sourceId: 'hl-a', phase: 'leave', ms: 4500, at: env.at() });
  const meta = env.db.prepare("SELECT * FROM reading_annotations WHERE book_id = 1 AND source_id = 'hl-a'").get();
  assert.equal(meta.revisit_count, 1);
  const page = env.db.prepare('SELECT * FROM reading_page_stats WHERE book_id = 1 AND page = 4').get();
  assert.equal(page.annotation_ms, 4500);
  assert.equal(page.annotation_views, 1);
});

test('all highlights and notes can be explored across documents', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-reading-highlights-'));
  try {
    saveHighlights(1, [
      { id: 'h1', page: 4, text: 'gradient descent converges', color: '#f6e58d', style: 'highlighter', createdAt: '2026-04-01T10:00:00.000Z' },
      { id: 'h2', page: 11, text: 'eigenvectors span the space', color: '#c5dcf0', style: 'underline', createdAt: '2026-04-02T10:00:00.000Z' }
    ], dir);
    saveAnnotations(3, [
      { id: 'n1', type: 'sticky', page: 7, text: 'revisit this proof', createdAt: '2026-04-03T10:00:00.000Z' }
    ], dir);
    const env = setup({ booksDir: dir });
    const all = env.store.listHighlights({ limit: 20 });
    assert.equal(all.total, 3);
    assert.equal(all.sources.highlights, 2);
    assert.equal(all.sources.notes, 1);
    const filtered = env.store.listHighlights({ query: 'eigenvectors', limit: 20 });
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].bookId, 1);
    assert.equal(filtered.items[0].page, 11);
    const oneBook = env.store.listHighlights({ bookId: 3, limit: 20 });
    assert.equal(oneBook.items.length, 1);
    assert.equal(oneBook.items[0].kind, 'note');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('daily rollups and the timeline are built from sessions, not estimates', () => {
  const env = setup({ start: '2026-04-06T09:00:00.000Z' });
  let s = session(env, { page: 1 });
  readFor(env, s, { page: 10, ms: 30 * MIN });
  env.store.endSession({ sessionId: s.id, page: 10, at: env.at(), creditTail: false });

  env.setClock('2026-04-07T09:00:00.000Z');
  s = env.store.startSession({ bookId: 2, tabId: 'tab-b', pane: 0, page: 1 }).session;
  readFor(env, s, { page: 6, ms: 20 * MIN });
  env.store.endSession({ sessionId: s.id, page: 6, at: env.at(), creditTail: false });

  const daily = env.store.dailyActivity({ days: 3 });
  assert.equal(daily.length, 3);
  const byDay = new Map(daily.map((row) => [row.day, row]));
  assert.equal(byDay.get('2026-04-06').activeMs, 30 * MIN);
  assert.equal(byDay.get('2026-04-06').pagesRead, 2);
  assert.equal(byDay.get('2026-04-07').activeMs, 20 * MIN);
  assert.equal(byDay.get('2026-04-05').activeMs, 0, 'an empty day is present, not missing');

  const timeline = env.store.timeline({ limit: 20 });
  assert.equal(timeline[0].day, '2026-04-07');
  assert.equal(timeline[0].entries[0].title, 'Linear Algebra');
  assert.equal(timeline[0].entries[0].activeMs, 20 * MIN);
  assert.equal(timeline[1].entries[0].title, 'Robotics Research');
  assert.equal(timeline[1].entries[0].page, 10);
});

test('analytics use active durations, subjects and revisit counts', () => {
  const env = setup({ start: '2026-04-06T09:00:00.000Z' });
  let s = session(env, { page: 1 });
  readFor(env, s, { page: 15, ms: 30 * MIN });
  env.store.endSession({ sessionId: s.id, page: 15, at: env.at(), creditTail: false });

  s = env.store.startSession({ bookId: 2, tabId: 'tab-b', pane: 0, page: 1 }).session;
  readFor(env, s, { page: 5, ms: 12 * MIN });
  env.store.endSession({ sessionId: s.id, page: 5, at: env.at(), creditTail: false });

  const stats = env.store.stats({ period: 'all' });
  assert.equal(stats.totals.activeMs, 42 * MIN);
  assert.equal(stats.totals.sessions, 2);
  assert.equal(stats.averages.sessionMs, 21 * MIN);
  assert.equal(stats.averages.pagesPerSession, 2);
  assert.ok(stats.averages.pagesPerHour > 0);
  assert.equal(stats.mostRead[0].bookId, 1);
  assert.equal(stats.mostRead[0].activeMs, 30 * MIN);
  assert.deepEqual(stats.bySubject.map((row) => row.subject), ['Robotics', 'Mathematics']);
  assert.equal(stats.bySubject[0].documents, 1);
  assert.equal(stats.streak.current, 1);
  assert.equal(stats.lifetime.totalHours, 0.7);
  assert.equal(stats.today.activeMs, 42 * MIN);
});

test('abandoned and completed documents are labelled without changing the document', () => {
  const env = setup({ start: '2026-04-06T09:00:00.000Z' });
  const s = session(env, { page: 1 });
  env.advance(10 * MIN);
  env.store.beat({ sessionId: s.id, page: 3, active: true, at: env.at() });
  env.advance(1000);
  env.store.endSession({ sessionId: s.id, page: 3, at: env.at() });

  env.store.setProgress({ bookId: 2, page: 200, at: env.at() });
  env.setClock('2026-06-30T09:00:00.000Z');
  const stats = env.store.stats({ period: 'all' });
  assert.equal(stats.abandoned.length, 1);
  assert.equal(stats.abandoned[0].bookId, 1);
  assert.equal(stats.completed.length, 1);
  assert.equal(stats.completed[0].bookId, 2);
  const doc = env.store.documentState(1);
  assert.equal(doc.status, 'in_progress', 'abandoned is a label on a dashboard, not a state change');
});

test('goals measure their own period and milestones fire once', () => {
  const env = setup({ start: '2026-04-06T09:00:00.000Z' });
  const s = session(env, { page: 1 });
  readFor(env, s, { page: 4, ms: 10 * MIN });
  env.store.endSession({ sessionId: s.id, page: 4, at: env.at(), creditTail: false });

  const goal = env.store.saveGoal({ scope: 'global', metric: 'minutes', period: 'month', target: 30 });
  const progress = env.store.goalWithProgress(goal);
  assert.equal(progress.value, 10);
  assert.equal(progress.met, false);
  assert.equal(progress.percent, Math.round((10 / 30) * 10000) / 10000);
  assert.equal(progress.periodFrom, '2026-04-01');

  // A synthetic hour of real reading, inserted as an already-closed session so
  // the milestone check sees a lifetime total the API cannot otherwise produce
  // in a fast test.
  const day = env.now().toISOString().slice(0, 10);
  env.db.prepare(`INSERT INTO reading_sessions
      (id, book_id, started_at, ended_at, last_active_at, active_ms, page_count, day, state)
      VALUES ('rs_synthetic', 3, '2026-04-06T10:00:00.000Z', '2026-04-06T11:00:00.000Z', '2026-04-06T11:00:00.000Z', 3600000, 50, ?, 'closed')`).run(day);
  env.db.prepare(`INSERT INTO reading_session_pages (session_id, book_id, page, dwell_ms, visits, first_at, last_at)
      VALUES ('rs_synthetic', 3, 1, 3600000, 1, '2026-04-06T10:00:00.000Z', '2026-04-06T11:00:00.000Z')`).run();
  const achieved = env.store.checkMilestones();
  const keys = achieved.map((item) => item.key);
  assert.ok(keys.includes('hours:1'));
  assert.ok(keys.includes('sessions:10') === false, 'ten sessions were not recorded');
  assert.deepEqual(env.store.checkMilestones(), [], 'an achieved milestone is not announced twice');
});

test('retention prunes only the raw event log', () => {
  const env = setup();
  const s = session(env);
  env.advance(10 * 1000);
  env.store.beat({ sessionId: s.id, page: 2, active: true, at: env.at() });
  env.advance(1000);
  env.store.endSession({ sessionId: s.id, page: 2, at: env.at() });
  env.db.prepare("INSERT INTO reading_events (session_id, book_id, kind, page, at) VALUES ('old', 1, 'page-enter', 1, '2020-01-01T00:00:00.000Z')").run();
  const removed = env.store.pruneEvents({ days: 30 });
  assert.equal(removed, 1);
  assert.equal(env.db.prepare("SELECT COUNT(*) AS n FROM reading_events WHERE kind = 'session-end'").get().n, 1);
  assert.equal(env.store.documentState(1).sessionCount, 1);
});

test('unknown documents are rejected instead of producing empty analytics', () => {
  const env = setup();
  assert.throws(() => env.store.documentState(999), /Book not found/);
  assert.throws(() => env.store.startSession({ bookId: 999 }), /Book not found/);
  assert.throws(() => env.store.observeAnnotations(999, 'highlight', [{ id: 'x', page: 1 }]), /Book not found/);
});

test('listDocuments exposes the persistent state for the progress controls', () => {
  const env = setup();
  const s = session(env);
  env.advance(10 * MIN);
  env.store.beat({ sessionId: s.id, page: 12, active: true, at: env.at() });
  env.advance(1000);
  env.store.endSession({ sessionId: s.id, page: 12, at: env.at() });
  env.store.setProgress({ bookId: 2, status: 'paused' });
  const documents = env.store.listDocuments({ limit: 10 });
  assert.equal(documents.length, 2);
  const robotics = documents.find((doc) => doc.bookId === 1);
  assert.equal(robotics.status, 'in_progress');
  assert.equal(robotics.progressPage, 12);
  assert.equal(robotics.title, 'Robotics Research');
  const paused = env.store.listDocuments({ status: 'paused' });
  assert.equal(paused.length, 1);
  assert.equal(paused[0].bookId, 2);
});

test('a page flip is a beat: it banks the gap on the page just left', () => {
  const env = setup();
  const s = session(env);
  env.advance(4 * 1000);
  const result = env.store.visitPage({ sessionId: s.id, page: 3, at: env.at() });
  assert.equal(result.ignored, false);
  assert.equal(result.page, 3);
  const row = env.store._session(s.id);
  assert.equal(row.active_ms, 4000, 'the four seconds before the flip are reading time');
  assert.equal(row.end_page, 3);
  assert.equal(env.store.documentState(1).progressPage, 3);
  const pages = env.store.pageReport(1);
  assert.equal(pages.pages.find((page) => page.page === 1).activeMs, 4000);
});

test('the schema is idempotent and cascades from the document', () => {
  const env = setup();
  const { ANALYTICS_AUTHORITY } = require('../main/reading/schema.js');
  assert.equal(ANALYTICS_AUTHORITY.never.includes('reading_history'), true);
  assert.equal(readVersion(env.db), SCHEMA_VERSION);
  // Running the whole DDL again must not throw, change the version, or lose rows.
  const s = session(env);
  env.advance(10 * 1000);
  env.store.beat({ sessionId: s.id, page: 2, active: true, at: env.at() });
  env.advance(1000);
  env.store.endSession({ sessionId: s.id, page: 2, at: env.at() });
  env.store.setProgress({ bookId: 1, page: 40 });
  env.store.saveGoal({ scope: 'document', bookId: 1, metric: 'minutes', period: 'week', target: 60 });
  ensureReadingSchema(env.db);
  assert.equal(readVersion(env.db), SCHEMA_VERSION);
  assert.equal(env.db.prepare('SELECT COUNT(*) AS n FROM reading_sessions').get().n, 1);

  env.db.prepare('DELETE FROM books WHERE id = 1').run();
  for (const table of ['reading_sessions', 'reading_session_pages', 'reading_page_stats', 'reading_day_stats', 'reading_document_stats', 'reading_annotations', 'reading_events']) {
    assert.equal(env.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE book_id = 1`).get().n, 0, `${table} cascades`);
  }
  assert.equal(env.db.prepare('SELECT COUNT(*) AS n FROM reading_goals WHERE book_id = 1').get().n, 0, 'document goals cascade');
});
