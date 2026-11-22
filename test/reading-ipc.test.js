// test/reading-ipc.test.js
// The public reading surface: channel names, argument handling, broadcast and
// the shape other features (analytics, knowledge graph, librarian) consume.
// The handlers are exercised through a fake ipcMain, so this runs without an
// Electron window and still goes through the real store.
const { test } = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');

const { createReadingStore } = require('../main/reading/store.js');
const { registerReadingIpc } = require('../main/reading/ipc.js');

function harness() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, author TEXT, path TEXT, page_count INTEGER, subject TEXT, category TEXT, genre TEXT, format TEXT DEFAULT 'pdf', source TEXT DEFAULT 'local', origin TEXT DEFAULT 'local', last_page INTEGER);
    CREATE TABLE reading_history (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, page INTEGER, session_started_at TEXT, recorded_at TEXT DEFAULT (datetime('now')));
  `);
  db.prepare("INSERT INTO books (id, title, author, page_count, subject) VALUES (1, 'Robotics Research', 'Ada', 100, 'Robotics')").run();
  const events = [];
  const reading = createReadingStore({ db });
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  registerReadingIpc({ ipcMain, reading, broadcast: (channel, payload) => events.push({ channel, payload }) });
  return { db, reading, handlers, events };
}

function call(handlers, channel, ...args) {
  const handler = handlers.get(channel);
  assert.ok(handler, `${channel} should be registered`);
  return handler({}, ...args);
}

test('every documented reading channel is registered', () => {
  const { handlers } = harness();
  const expected = [
    'reading:startSession', 'reading:beat', 'reading:page', 'reading:endSession', 'reading:closeAll', 'reading:recover',
    'reading:annotation', 'reading:syncAnnotations',
    'reading:summary', 'reading:document:state', 'reading:documents', 'reading:setProgress',
    'reading:sessions', 'reading:daily', 'reading:timeline', 'reading:stats', 'reading:pages', 'reading:highlights',
    'reading:goals', 'reading:goals:list', 'reading:goals:save', 'reading:goals:delete',
    'reading:milestones', 'reading:milestones:check',
    'reading:settings:get', 'reading:settings:update', 'reading:prune', 'reading:diagnostics'
  ];
  for (const channel of expected) assert.ok(handlers.has(channel), `${channel} missing`);
});

test('a session can be started, beaten and summarised through IPC', () => {
  const { handlers, events } = harness();
  const started = call(handlers, 'reading:startSession', { bookId: 1, tabId: 'tab-1', pane: 0, page: 1 });
  assert.ok(started.session.id.startsWith('rs_'));
  assert.equal(started.session.bookId, 1);
  assert.equal(started.document.status, 'started');
  assert.ok(events.some((event) => event.channel === 'reading:changed' && event.payload.reason === 'session-start'));

  const beat = call(handlers, 'reading:beat', { sessionId: started.session.id, page: 2, active: true });
  assert.equal(beat.session.endPage, 2);
  assert.equal(typeof beat.session.activeMs, 'number');

  const page = call(handlers, 'reading:page', { sessionId: started.session.id, page: 3 });
  assert.equal(page.page, 3);

  const ended = call(handlers, 'reading:endSession', { sessionId: started.session.id, reason: 'tab-closed', page: 3 });
  assert.equal(ended.state, 'closed');
  assert.equal(ended.closeReason, 'tab-closed');
  assert.ok(events.some((event) => event.payload.reason === 'session-end'));

  const summary = call(handlers, 'reading:summary', 1);
  assert.equal(summary.bookId, 1);
  assert.equal(summary.title, 'Robotics Research');
  assert.equal(summary.progressPage, 3);
  assert.equal(summary.progressPercent, 0.03);
});

test('reads return the shapes the dashboards depend on', () => {
  const { handlers } = harness();
  const started = call(handlers, 'reading:startSession', { bookId: 1, tabId: 't', page: 1 });
  call(handlers, 'reading:endSession', { sessionId: started.session.id, page: 1 });

  const daily = call(handlers, 'reading:daily', { days: 7 });
  assert.equal(daily.length, 7);
  for (const key of ['day', 'activeMs', 'idleMs', 'sessions', 'pagesRead', 'documents']) {
    assert.ok(key in daily[0], `daily.${key}`);
  }
  const stats = call(handlers, 'reading:stats', { period: 'week' });
  for (const key of ['range', 'totals', 'averages', 'today', 'daily', 'weekly', 'mostRead', 'mostRevisited', 'bySubject', 'abandoned', 'completed', 'streak', 'milestones', 'goals', 'lifetime', 'settings']) {
    assert.ok(key in stats, `stats.${key}`);
  }
  assert.equal(stats.range.period, 'week');
  const timeline = call(handlers, 'reading:timeline', { limit: 10 });
  assert.ok(Array.isArray(timeline));
  if (timeline.length) {
    assert.ok('entries' in timeline[0]);
    assert.ok('activeMs' in timeline[0].entries[0]);
  }
  const sessions = call(handlers, 'reading:sessions', { limit: 10 });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].title, 'Robotics Research');
  const documents = call(handlers, 'reading:documents', { limit: 10 });
  assert.equal(documents.length, 1);
  assert.equal(documents[0].bookId, 1);
  const pages = call(handlers, 'reading:pages', 1);
  assert.equal(pages.pages.length, 1);
  assert.ok(Array.isArray(pages.sequence));
  const highlights = call(handlers, 'reading:highlights', { limit: 10 });
  assert.ok(Array.isArray(highlights.items));
  const diagnostics = call(handlers, 'reading:diagnostics');
  assert.ok(diagnostics.lifetime);
  assert.ok(Array.isArray(diagnostics.sessions));
});

test('settings changes are validated, persisted and broadcast', () => {
  const { handlers, events, reading } = harness();
  const defaults = call(handlers, 'reading:settings:get');
  assert.equal(defaults.idleThresholdMs, 120000);
  const updated = call(handlers, 'reading:settings:update', { idleThresholdMs: 500, heartbeatMs: 999999, streakMode: 'daily-goal', dailyGoalMinutes: 20 });
  assert.equal(updated.idleThresholdMs, 15000);
  assert.equal(updated.heartbeatMs, 60000);
  assert.equal(updated.streakMode, 'daily-goal');
  assert.equal(updated.dailyGoalMinutes, 20);
  assert.equal(reading.getSettings().dailyGoalMinutes, 20);
  assert.ok(events.some((event) => event.channel === 'reading:settings'));
});

test('manual progress, goals and milestones are reachable without touching tables', () => {
  const { handlers, events } = harness();
  const doc = call(handlers, 'reading:setProgress', { bookId: 1, page: 40 });
  assert.equal(doc.progressPage, 40);
  assert.equal(doc.status, 'in_progress');
  assert.ok(events.some((event) => event.payload.reason === 'progress'));

  const goal = call(handlers, 'reading:goals:save', { scope: 'global', metric: 'pages', period: 'month', target: 500 });
  assert.ok(goal.id);
  const goals = call(handlers, 'reading:goals:list');
  assert.equal(goals.length, 1);
  assert.ok('percent' in goals[0]);
  assert.equal(call(handlers, 'reading:goals:delete', goal.id), true);
  assert.equal(call(handlers, 'reading:goals:list').length, 0);

  const milestones = call(handlers, 'reading:milestones', { limit: 10 });
  assert.ok(Array.isArray(milestones));
});

test('invalid identifiers are rejected rather than answered with zeros', async () => {
  const { handlers } = harness();
  assert.throws(() => call(handlers, 'reading:summary', 999), /Book not found/);
  assert.throws(() => call(handlers, 'reading:summary', 'nope'), /valid book id/);
  await assert.rejects(async () => call(handlers, 'reading:startSession', { bookId: -1 }), /valid book id|Book not found/);
});

test('annotation sync and engagement are exposed to the reader', () => {
  const { handlers, reading } = harness();
  const observed = call(handlers, 'reading:syncAnnotations', {
    bookId: 1,
    kind: 'highlight',
    items: [{ id: 'h1', page: 9, text: 'not copied' }]
  });
  assert.equal(observed.observed, 1);
  const started = call(handlers, 'reading:startSession', { bookId: 1, tabId: 't', page: 9 });
  const enter = call(handlers, 'reading:annotation', {
    sessionId: started.session.id,
    bookId: 1,
    page: 9,
    kind: 'highlight',
    sourceId: 'h1',
    phase: 'enter'
  });
  assert.equal(enter.phase, 'enter');
  const leave = call(handlers, 'reading:annotation', {
    sessionId: started.session.id,
    bookId: 1,
    page: 9,
    kind: 'highlight',
    sourceId: 'h1',
    phase: 'leave',
    ms: 1234
  });
  assert.equal(leave.annotationMs, 1234);
  const report = reading.pageReport(1);
  assert.equal(report.pages.find((page) => page.page === 9).annotationMs, 1234);
});
