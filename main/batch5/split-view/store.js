/* ============================================================================
   Batch 5 / split-view — persistence.

   Two implementations of one method surface:

     createSqliteStore({ db })  - better-sqlite3 (or any compatible handle)
     createMemoryStore()        - deterministic in-memory mirror for tests and
                                  for a degraded app whose DB is unavailable

   The SQL layer never requires better-sqlite3 itself; the handle is injected,
   so this file loads under plain `node --test` without a native ABI match.
   Both stores pass layout/pane values through the same encode/decode functions,
   so a round-trip through either backend has identical semantics.
   ========================================================================== */
'use strict';

const contract = require('../contract.js');
const model = require('./model.js');

const CURRENT_ID = 'current';

const SCHEMA = Object.freeze({
  layout: `CREATE TABLE IF NOT EXISTS b5_split_layout (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  layout_id TEXT NOT NULL UNIQUE,
  name TEXT,
  is_preset INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  orientation TEXT NOT NULL DEFAULT 'vertical',
  sizes_json TEXT NOT NULL DEFAULT '[]',
  panes_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 0,
  maximized INTEGER,
  saved_sizes_json TEXT,
  sync TEXT NOT NULL DEFAULT 'independent',
  manual_progress REAL NOT NULL DEFAULT 0.5,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
)`,
  pane: `CREATE TABLE IF NOT EXISTS b5_split_pane (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  layout_fk INTEGER NOT NULL REFERENCES b5_split_layout(id) ON DELETE CASCADE,
  pane_index INTEGER NOT NULL,
  tab_id TEXT,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  zoom REAL NOT NULL DEFAULT 100,
  page INTEGER NOT NULL DEFAULT 1,
  total INTEGER NOT NULL DEFAULT 1,
  scroll REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE(layout_fk, pane_index)
)`,
  indexes: Object.freeze([
    'CREATE INDEX IF NOT EXISTS b5_split_layout_kind ON b5_split_layout(is_preset, layout_id)',
    'CREATE INDEX IF NOT EXISTS b5_split_pane_fk ON b5_split_pane(layout_fk, pane_index)'
  ])
});

/** Idempotent: CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS only. */
function migrate(db) {
  if (!db || typeof db.exec !== 'function') {
    throw contract.fail('split-view migration requires a database handle', 'ENODB');
  }
  db.exec([
    SCHEMA.layout,
    SCHEMA.pane,
    ...SCHEMA.indexes
  ].join(';\n') + ';');
  return true;
}

/* ------------------------------------------------------------ encode ---- */

function stamp(now) {
  try {
    const value = typeof now === 'function' ? now() : null;
    return value ? String(value) : new Date().toISOString();
  } catch (_) {
    return new Date().toISOString();
  }
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function layoutToRow(layout) {
  return {
    version: model.VERSION,
    orientation: layout.orientation,
    sizes_json: JSON.stringify(layout.sizes),
    panes_json: JSON.stringify(layout.panes),
    active: layout.active,
    maximized: layout.maximized,
    saved_sizes_json: layout.savedSizes ? JSON.stringify(layout.savedSizes) : null,
    sync: layout.sync,
    manual_progress: layout.manualProgress
  };
}

function rowToLayout(row, paneRows) {
  if (!row) return null;
  const panes = (paneRows || []).slice().sort((a, b) => Number(a.pane_index) - Number(b.pane_index));
  const byIndex = new Map(panes.map((p) => [Number(p.pane_index), p]));
  const declared = contract.asJson(row.panes_json, []);
  const count = Math.max(
    Array.isArray(declared) ? declared.length : 0,
    panes.reduce((m, p) => Math.max(m, Number(p.pane_index) + 1), 0)
  );
  const layoutPanes = Array.from({ length: count }, (_, i) => {
    const p = byIndex.get(i);
    if (p) return { tabId: p.tab_id || null, bookId: p.book_id == null ? null : Number(p.book_id) };
    const d = Array.isArray(declared) ? declared[i] : null;
    return d && typeof d === 'object'
      ? { tabId: d.tabId || null, bookId: d.bookId == null ? null : Number(d.bookId) }
      : { tabId: null, bookId: null };
  });
  const layout = model.validateLayout({
    version: row.version,
    orientation: row.orientation,
    sizes: contract.asJson(row.sizes_json, []),
    panes: layoutPanes,
    active: row.active,
    maximized: row.maximized,
    savedSizes: row.saved_sizes_json ? contract.asJson(row.saved_sizes_json, null) : null,
    sync: row.sync,
    manualProgress: row.manual_progress
  });
  if (!layout) return null;
  // Pane rows are the authoritative source for per-pane state; the JSON copy
  // is kept only so a row written before a pane existed still round-trips.
  return layout;
}

function paneRowsFor(layout, paneStates) {
  return layout.panes.map((pane, index) => {
    const state = model.normalizePaneState(paneStates && paneStates[String(index)]);
    return {
      pane_index: index,
      tab_id: pane.tabId || null,
      book_id: pane.bookId == null ? null : pane.bookId,
      zoom: state.zoom,
      page: state.page,
      total: state.total,
      scroll: state.scroll
    };
  });
}

function rowsToPaneStates(paneRows) {
  const out = {};
  for (const row of paneRows || []) {
    const i = Number(row.pane_index);
    if (!Number.isInteger(i) || i < 0) continue;
    out[String(i)] = model.normalizePaneState({
      page: row.page,
      total: row.total == null ? row.page_count : row.total,
      zoom: row.zoom,
      scroll: row.scroll
    });
  }
  return out;
}

function normalizeRecord(record) {
  const state = model.serialize(record) || model.serialize({ layout: model.createLayout(), paneStates: {} });
  return state;
}

/* --------------------------------------------------------------- SQL ---- */

function dbAll(db, sql, ...params) {
  const rows = db.prepare(sql).all(...params);
  return Array.isArray(rows) ? rows : [];
}

function dbGet(db, sql, ...params) {
  return db.prepare(sql).get(...params) || null;
}

function dbRun(db, sql, ...params) {
  return db.prepare(sql).run(...params);
}

function writeTx(db, fn) {
  if (db && typeof db.transaction === 'function') return db.transaction(fn)();
  return fn();
}

function createSqliteStore(ctx) {
  const o = ctx && typeof ctx === 'object' ? ctx : {};
  const db = o.db;
  if (!db || typeof db.prepare !== 'function') {
    throw contract.fail('split-view SQL store requires an injected database handle', 'ENODB');
  }
  const now = o.now;

  function paneRows(layoutId) {
    return dbAll(db,
      'SELECT * FROM b5_split_pane WHERE layout_fk = ? ORDER BY pane_index ASC',
      layoutId
    );
  }

  function recordFrom(row) {
    if (!row) return null;
    const panes = paneRows(row.id);
    const layout = rowToLayout(row, panes);
    if (!layout) return null;
    return { layout, paneStates: rowsToPaneStates(panes) };
  }

  function writeRow(tableId, name, isPreset, record) {
    const norm = normalizeRecord(record);
    const row = layoutToRow(norm.layout);
    const panes = paneRowsFor(norm.layout, norm.paneStates);
    const existing = dbGet(db, 'SELECT id FROM b5_split_layout WHERE layout_id = ?', tableId);
    const id = existing ? existing.id : null;
    const fields = [
      name || null, isPreset ? 1 : 0, isPreset ? 0 : 1,
      row.version, row.orientation, row.sizes_json, row.panes_json,
      row.active, row.maximized, row.saved_sizes_json, row.sync, row.manual_progress,
      stamp(now)
    ];
    writeTx(db, () => {
      if (id != null) {
        dbRun(db, `UPDATE b5_split_layout SET name=?, is_preset=?, is_current=?, version=?,
          orientation=?, sizes_json=?, panes_json=?, active=?, maximized=?,
          saved_sizes_json=?, sync=?, manual_progress=?, updated_at=? WHERE id=?`, ...fields, id);
        dbRun(db, 'DELETE FROM b5_split_pane WHERE layout_fk = ?', id);
      } else {
        const res = dbRun(db, `INSERT INTO b5_split_layout
          (layout_id, name, is_preset, is_current, version, orientation, sizes_json, panes_json,
           active, maximized, saved_sizes_json, sync, manual_progress, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          tableId, ...fields.slice(0, 12), stamp(now));
          // created_at is supplied by the DEFAULT clause when omitted; the
          // explicit value above keeps non-SQLite drivers happy.
      }
      const target = id != null ? id : Number(dbGet(db, 'SELECT id FROM b5_split_layout WHERE layout_id = ?', tableId).id);
      for (const p of panes) {
        dbRun(db, `INSERT INTO b5_split_pane
          (layout_fk, pane_index, tab_id, book_id, zoom, page, scroll, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          target, p.pane_index, p.tab_id, p.book_id, p.zoom, p.page, p.scroll, stamp(now));
      }
    });
    return id != null ? id : Number(dbGet(db, 'SELECT id FROM b5_split_layout WHERE layout_id = ?', tableId).id);
  }

  return {
    kind: 'sqlite',
    migrate() {
      return migrate(db);
    },
    getCurrent() {
      return recordFrom(dbGet(db, 'SELECT * FROM b5_split_layout WHERE layout_id = ?', CURRENT_ID));
    },
    putCurrent(record) {
      writeRow(CURRENT_ID, null, false, record);
      return true;
    },
    listPresets() {
      return dbAll(db, 'SELECT * FROM b5_split_layout WHERE is_preset = 1 ORDER BY id ASC')
        .map((row) => {
          const rec = recordFrom(row);
          return rec ? { id: Number(row.id), name: row.name || '', ...rec } : null;
        })
        .filter(Boolean);
    },
    getPreset(id) {
      const numeric = contract.asId(id, 'presetId');
      if (numeric == null) return null;
      const row = dbGet(db, 'SELECT * FROM b5_split_layout WHERE id = ? AND is_preset = 1', numeric);
      const rec = recordFrom(row);
      return rec ? { id: numeric, name: row.name || '', ...rec } : null;
    },
    savePreset(input) {
      const name = contract.asString(input && input.name, 'name', 100);
      if (!name) throw contract.fail('A preset name is required', 'EINVAL');
      const tableId = `preset:${contract.uid('b5split')}`;
      return writeRow(tableId, name, true, input);
    },
    deletePreset(id) {
      const numeric = contract.asId(id, 'presetId');
      if (numeric == null) return false;
      const res = dbRun(db, 'DELETE FROM b5_split_layout WHERE id = ? AND is_preset = 1', numeric);
      return Number(res.changes || 0) > 0;
    }
  };
}

/* ------------------------------------------------------------ memory ---- */

function createMemoryStore(ctx) {
  const o = ctx && typeof ctx === 'object' ? ctx : {};
  const now = o.now;
  const rows = new Map();
  const panes = new Map();
  let seq = 0;

  function byId(id) {
    return rows.has(id) ? {
      row: clone(rows.get(id)),
      paneRows: clone(panes.get(id) || [])
    } : null;
  }

  function recordFrom(found) {
    if (!found) return null;
    const layout = rowToLayout(found.row, found.paneRows);
    if (!layout) return null;
    return { layout, paneStates: rowsToPaneStates(found.paneRows) };
  }

  function writeRow(key, name, isPreset, record) {
    const norm = normalizeRecord(record);
    const stored = layoutToRow(norm.layout);
    const found = byId(key === CURRENT_ID ? 1 : key);
    const id = found ? 1 : (key === CURRENT_ID ? 1 : key);
    if (found && key !== CURRENT_ID) throw contract.fail('Duplicate preset id', 'EINVAL');
    const row = Object.assign({}, found ? found.row : {}, stored, {
      id,
      layout_id: key,
      name: name || null,
      is_preset: isPreset ? 1 : 0,
      is_current: isPreset ? 0 : 1,
      updated_at: stamp(now)
    });
    if (!row.created_at) row.created_at = stamp(now);
    // Single synchronous critical section: no await between read and write, so
    // concurrent IPC calls cannot tear a layout and its panes apart.
    rows.set(id, clone(row));
    panes.set(id, clone(paneRowsFor(norm.layout, norm.paneStates).map((p, i) =>
      Object.assign({ id: i + 1, layout_fk: id, created_at: row.created_at, updated_at: null }, p)
    )));
    return id;
  }

  return {
    kind: 'memory',
    migrate() {
      return true;
    },
    getCurrent() {
      return recordFrom(byId(1));
    },
    putCurrent(record) {
      writeRow(CURRENT_ID, null, false, record);
      return true;
    },
    listPresets() {
      return [...rows.entries()]
        .filter(([, row]) => row.is_preset === 1)
        .sort((a, b) => a[0] - b[0])
        .map(([id, row]) => {
          const rec = recordFrom(byId(id));
          return rec ? { id, name: row.name || '', ...rec } : null;
        })
        .filter(Boolean);
    },
    getPreset(id) {
      const numeric = contract.asId(id, 'presetId');
      if (numeric == null || !rows.has(numeric) || rows.get(numeric).is_preset !== 1) return null;
      const rec = recordFrom(byId(numeric));
      return rec ? { id: numeric, name: rows.get(numeric).name || '', ...rec } : null;
    },
    savePreset(input) {
      const name = contract.asString(input && input.name, 'name', 100);
      if (!name) throw contract.fail('A preset name is required', 'EINVAL');
      const id = ++seq + 1;
      writeRow(id, name, true, input);
      return id;
    },
    deletePreset(id) {
      const numeric = contract.asId(id, 'presetId');
      if (numeric == null || !rows.has(numeric) || rows.get(numeric).is_preset !== 1) return false;
      rows.delete(numeric);
      panes.delete(numeric);
      return true;
    }
  };
}

function createStore(ctx) {
  const o = ctx && typeof ctx === 'object' ? ctx : {};
  if (o.store && typeof o.store.getCurrent === 'function') return o.store;
  if (o.db) return createSqliteStore(o);
  return createMemoryStore(o);
}

module.exports = {
  CURRENT_ID,
  SCHEMA,
  migrate,
  layoutToRow,
  rowToLayout,
  paneRowsFor,
  rowsToPaneStates,
  normalizeRecord,
  createSqliteStore,
  createMemoryStore,
  createStore
};
