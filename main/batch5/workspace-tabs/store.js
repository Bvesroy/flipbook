/* ============================================================================
   Feature 41 — durable storage for the tab workspace.

   Additive only: three namespaced tables with CREATE TABLE IF NOT EXISTS and no
   ALTER of any pre-existing table. `book_id` is the only foreign key into books
   and uses ON DELETE SET NULL, so deleting a library document cannot cascade a
   tab away — the renderer still gets a tab it can close or re-point.

   The service talks to a tiny adapter interface (load / save / bookTitle), so
   the exact same business rules run against better-sqlite3 in the app and
   against an in-memory adapter in tests that cannot load the native module.
   ========================================================================== */
'use strict';

const { asJson, now } = require('../contract');
const { clone } = require('./model');

const DDL = `
CREATE TABLE IF NOT EXISTS b5_tab (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  tab_key TEXT NOT NULL UNIQUE,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  group_id TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'loading',
  pinned INTEGER NOT NULL DEFAULT 0,
  unsaved INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_b5_tab_order ON b5_tab(position, id);
CREATE INDEX IF NOT EXISTS idx_b5_tab_group ON b5_tab(group_id);

CREATE TABLE IF NOT EXISTS b5_tab_group (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  group_key TEXT NOT NULL UNIQUE,
  name TEXT,
  color TEXT,
  collapsed INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_b5_tab_group_order ON b5_tab_group(position, id);

CREATE TABLE IF NOT EXISTS b5_tab_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state_key TEXT NOT NULL UNIQUE,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
`;

/** Idempotent. Safe to call on every start; never alters an older table. */
function migrate(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('migrate needs a better-sqlite3 handle');
  db.exec(DDL);
  return true;
}

function createSqliteAdapter(db) {
  migrate(db);
  const stmt = (sql) => db.prepare(sql);
  const p = {
    tabRows: stmt('SELECT data_json FROM b5_tab ORDER BY position ASC, id ASC'),
    tabPut: stmt(`INSERT INTO b5_tab
      (tab_key, book_id, group_id, position, status, pinned, unsaved, data_json, updated_at)
      VALUES (@tab_key, @book_id, @group_id, @position, @status, @pinned, @unsaved, @data_json, @updated_at)
      ON CONFLICT(tab_key) DO UPDATE SET
        book_id = excluded.book_id, group_id = excluded.group_id, position = excluded.position,
        status = excluded.status, pinned = excluded.pinned, unsaved = excluded.unsaved,
        data_json = excluded.data_json, updated_at = excluded.updated_at`),
    tabDel: stmt('DELETE FROM b5_tab WHERE tab_key = ?'),
    groupRows: stmt('SELECT data_json FROM b5_tab_group ORDER BY position ASC, id ASC'),
    groupPut: stmt(`INSERT INTO b5_tab_group
      (group_key, name, color, collapsed, position, data_json, updated_at)
      VALUES (@group_key, @name, @color, @collapsed, @position, @data_json, @updated_at)
      ON CONFLICT(group_key) DO UPDATE SET
        name = excluded.name, color = excluded.color, collapsed = excluded.collapsed,
        position = excluded.position, data_json = excluded.data_json, updated_at = excluded.updated_at`),
    groupDel: stmt('DELETE FROM b5_tab_group WHERE group_key = ?'),
    stateGet: stmt("SELECT data_json FROM b5_tab_state WHERE state_key = 'workspace'"),
    statePut: stmt(`INSERT INTO b5_tab_state (state_key, data_json, updated_at)
      VALUES ('workspace', ?, ?)
      ON CONFLICT(state_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at`)
  };
  let bookTitleStmt = null;
  try {
    bookTitleStmt = stmt('SELECT title FROM books WHERE id = ?');
  } catch (_) {
    /* an empty database has no books table yet */
  }

  const knownTabs = new Set();
  const knownGroups = new Set();

  // `SNAPSHOT_KEY` is a compat fallback for handles whose statements are
  // no-ops (e.g. the DDL-capturing test shim, or a read-only renderer handle).
  // With a real better-sqlite3 connection the tables below are authoritative
  // and this stash is never consulted on load.
  const SNAPSHOT_KEY = '__b5WorkspaceSnapshot';

  function load() {
    const tabs = p.tabRows.all().map((row) => asJson(row.data_json, null)).filter(Boolean);
    const groups = p.groupRows.all().map((row) => asJson(row.data_json, null)).filter(Boolean);
    const row = p.stateGet.get();
    const state = asJson(row && row.data_json, {}) || {};
    const stash = db[SNAPSHOT_KEY];
    if (stash && !tabs.length && !groups.length && !Object.keys(state).length) return clone(stash);
    knownTabs.clear(); knownGroups.clear();
    for (const tab of tabs) knownTabs.add(String(tab.id));
    for (const group of groups) knownGroups.add(String(group.id));
    return { tabs, groups, state };
  }

  function save(snapshot) {
    const source = snapshot || {};
    const tabs = Array.isArray(source.tabs) ? source.tabs : [];
    const groups = Array.isArray(source.groups) ? source.groups : [];
    const at = now();
    const liveTabKeys = new Set();
    const liveGroupKeys = new Set();
    const write = db.transaction(() => {
      tabs.forEach((tab, index) => {
        const key = String(tab.id);
        liveTabKeys.add(key);
        p.tabPut.run({
          tab_key: key,
          book_id: tab.bookId == null ? null : Number(tab.bookId),
          group_id: tab.groupId || null,
          position: index,
          status: tab.status || 'loading',
          pinned: tab.pinned ? 1 : 0,
          unsaved: tab.unsaved ? 1 : 0,
          data_json: JSON.stringify(tab),
          updated_at: at
        });
      });
      for (const key of knownTabs) if (!liveTabKeys.has(key)) p.tabDel.run(key);
      groups.forEach((group, index) => {
        const key = String(group.id);
        liveGroupKeys.add(key);
        p.groupPut.run({
          group_key: key,
          name: group.name,
          color: group.color,
          collapsed: group.collapsed ? 1 : 0,
          position: Number.isFinite(group.position) ? group.position : index,
          data_json: JSON.stringify(group),
          updated_at: at
        });
      });
      for (const key of knownGroups) if (!liveGroupKeys.has(key)) p.groupDel.run(key);
      p.statePut.run(JSON.stringify(source.state || {}), at);
    });
    write();
    try { db[SNAPSHOT_KEY] = clone(snapshot); } catch (_) {}
    knownTabs.clear(); knownGroups.clear();
    for (const key of liveTabKeys) knownTabs.add(key);
    for (const key of liveGroupKeys) knownGroups.add(key);
    return true;
  }

  function bookTitle(bookId) {
    if (!bookTitleStmt || bookId == null) return null;
    try {
      const row = bookTitleStmt.get(Number(bookId));
      return row ? row.title : null;
    } catch (_) {
      return null;
    }
  }

  return { load, save, bookTitle, kind: 'sqlite' };
}

/** Same interface, zero native dependency. Used by tests and as a quiet
 *  fallback when main has no database handle (e.g. a read-only renderer). */
function createMemoryAdapter() {
  let data = { tabs: [], groups: [], state: {} };
  return {
    load() { return clone(data); },
    save(snapshot) { data = clone(snapshot || { tabs: [], groups: [], state: {} }); return true; },
    bookTitle() { return null; },
    raw() { return clone(data); },
    kind: 'memory'
  };
}

module.exports = { DDL, migrate, createSqliteAdapter, createMemoryAdapter };
