// test/reading-service.test.js
// Process-level reading behaviour: recover sessions a previous run left open,
// prune the raw log to its retention window, and close open sessions when the
// machine suspends, locks or the app quits. Event sources are injected so the
// behaviour is asserted without an Electron window.
const { test } = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const { EventEmitter } = require('node:events');

const { createReadingStore } = require('../main/reading/store.js');
const { createReadingService } = require('../main/reading/service.js');

function db() {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, author TEXT, path TEXT, page_count INTEGER, subject TEXT, category TEXT, genre TEXT, format TEXT DEFAULT 'pdf', source TEXT DEFAULT 'local', origin TEXT DEFAULT 'local', last_page INTEGER);
    CREATE TABLE reading_history (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, page INTEGER, session_started_at TEXT, recorded_at TEXT DEFAULT (datetime('now')));
  `);
  database.prepare("INSERT INTO books (id, title, page_count) VALUES (1, 'Robotics', 100)").run();
  return database;
}

test('startup recovers open sessions and prunes expired events', () => {
  const database = db();
  let clock = Date.parse('2026-05-04T09:00:00.000Z');
  const now = () => new Date(clock);
  const first = createReadingStore({ db: database, now });
  const started = first.startSession({ bookId: 1, tabId: 'tab', page: 1 }).session;
  clock += 10 * 1000;
  first.beat({ sessionId: started.id, page: 1, active: true });
  const active = first._session(started.id).active_ms;
  database.prepare("INSERT INTO reading_events (book_id, kind, at) VALUES (1, 'page-enter', '2020-01-01T00:00:00.000Z')").run();
  clock += 3 * 60 * 60 * 1000;

  const service = createReadingService({ db: database, now });
  assert.equal(service.recovery.closed, 1);
  const row = database.prepare('SELECT * FROM reading_sessions WHERE id = ?').get(started.id);
  assert.equal(row.state, 'closed');
  assert.equal(row.close_reason, 'recovered');
  assert.equal(row.active_ms, active, 'the three hours the app was gone are idle history, not reading');
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM reading_events WHERE at = '2020-01-01T00:00:00.000Z'").get().n, 0, 'the old raw event was pruned');
});

test('suspend, lock and quit close every open session and announce it', () => {
  const database = db();
  const clock = Date.parse('2026-05-04T09:00:00.000Z');
  const now = () => new Date(clock);
  const store = createReadingStore({ db: database, now });
  const app = new EventEmitter();
  const powerMonitor = new EventEmitter();
  const broadcasts = [];
  const service = createReadingService({
    db: database,
    now,
    app,
    powerMonitor,
    broadcast: (channel, payload) => broadcasts.push({ channel, payload })
  });

  const a = store.startSession({ bookId: 1, tabId: 'a', pane: 0, page: 1 }).session;
  const b = store.startSession({ bookId: 1, tabId: 'b', pane: 1, page: 40 }).session;
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM reading_sessions WHERE state = 'active'").get().n, 2);

  powerMonitor.emit('suspend');
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM reading_sessions WHERE state = 'active'").get().n, 0);
  assert.equal(database.prepare('SELECT close_reason FROM reading_sessions WHERE id = ?').get(a.id).close_reason, 'suspend');
  assert.ok(broadcasts.some((event) => event.channel === 'reading:changed' && event.payload.reason === 'suspend'));

  const c = store.startSession({ bookId: 1, tabId: 'c', pane: 0, page: 5 }).session;
  powerMonitor.emit('lock-screen');
  assert.equal(database.prepare('SELECT close_reason FROM reading_sessions WHERE id = ?').get(c.id).close_reason, 'lock-screen');

  const d = store.startSession({ bookId: 1, tabId: 'd', pane: 0, page: 6 }).session;
  app.emit('before-quit');
  assert.equal(database.prepare('SELECT close_reason FROM reading_sessions WHERE id = ?').get(d.id).close_reason, 'quit');
  assert.equal(service.closeOpenSessions('manual').closed, 0);
});
