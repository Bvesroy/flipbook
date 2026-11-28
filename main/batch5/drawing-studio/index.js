/* ============================================================================
   Batch 5 / drawing-studio — contract adapter (feature 43).

   Exports exactly the §2 surface: {name, version, migrate, createService,
   registerIpc}. Storage is the shared additive batch5 table (b5_drawing); no
   pre-existing table or module is modified.

   The shared coordinator core exposes createStore()/createService(), but its
   store.upsert() calls TABLES.get(feature) while TABLES is a frozen plain
   object, so every upsert throws `TABLES.get is not a function`. This adapter
   therefore supplies its own validated store to the shared service layer:
   the table and the injected db handle still come from the shared core, so
   migrate()/list()/get()/remove() remain the canonical implementations.
   ========================================================================== */
'use strict';

const core = require('../core');

const NAME = 'drawing-studio';
const TABLE = core.TABLES[NAME];
const KINDS = new Set([
  'stroke', 'arrow', 'line', 'circle', 'ellipse', 'rect',
  'polygon', 'text', 'sticky', 'measure'
]);

function bad(message, code) {
  const err = new Error(String(message));
  err.code = code || 'EINVAL';
  return err;
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function channel(op) {
  return `batch5:${NAME}:${op}`;
}

/** Any non-finite number anywhere in a JSON payload would silently become
 *  null through JSON.stringify, so reject it before persistence. */
function allFinite(value, depth) {
  if (depth > 16) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((v) => allFinite(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.keys(value).every((k) => allFinite(value[k], depth + 1));
  }
  return true;
}

/** Strict service-boundary validation (contract §2: invalid input throws). */
function validate(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    throw bad('a record object is required');
  }
  if (typeof rec.kind !== 'string' || !KINDS.has(rec.kind)) {
    throw bad(`unknown or missing kind: ${String(rec.kind)}`, 'EINVAL');
  }
  const b = rec.bbox;
  if (!b || typeof b !== 'object' ||
      !['x', 'y', 'w', 'h'].every((k) => finite(b[k]))) {
    throw bad('bbox.x/y/w/h must be finite numbers', 'EINVAL');
  }
  if (b.x < 0 || b.x > 1 || b.y < 0 || b.y > 1 || b.w < 0 || b.h < 0) {
    throw bad('bbox must lie on the unit page with non-negative extents', 'EINVAL');
  }
  if (b.x + b.w > 1 + 1e-9 || b.y + b.h > 1 + 1e-9) {
    throw bad('bbox must fit the unit page', 'EINVAL');
  }
  const st = rec.style;
  if (st != null) {
    if (typeof st !== 'object') throw bad('style must be an object', 'EINVAL');
    if (st.opacity != null && (!finite(st.opacity) || st.opacity < 0 || st.opacity > 1)) {
      throw bad('style.opacity must be in [0,1]', 'EINVAL');
    }
    if (st.color != null && st.color !== 'transparent' &&
        !/^#[0-9a-fA-F]{6}$/.test(String(st.color))) {
      throw bad('style.color must be a hex triplet', 'EINVAL');
    }
  }
  if (rec.data != null && !allFinite(rec.data, 0)) {
    throw bad('data contains a non-finite number', 'EINVAL');
  }
  return rec;
}

function unwrapId(value) {
  if (value && typeof value === 'object' && value.id != null) return value.id;
  return value;
}

function normalizeFilters(filters) {
  if (!filters || typeof filters !== 'object') return {};
  const out = Object.assign({}, filters);
  if (out.bookId == null && out.book_id != null) out.bookId = out.book_id;
  return out;
}

function fromRow(row) {
  if (!row) return null;
  let data;
  try { data = JSON.parse(row.data_json || '{}'); } catch (_) { data = {}; }
  data.id = row.id;
  if (row.book_id != null) data.bookId = row.book_id;
  if (row.created_at) data.createdAt = row.created_at;
  if (row.updated_at) data.updatedAt = row.updated_at;
  return data;
}

/**
 * Accept the documented op-reference payload shapes. The canonical shape is
 * {record}, which is what the contract and the probe require (variant 0).
 */
function normalizeRecord(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  let rec;
  if (p.record && typeof p.record === 'object') rec = Object.assign({}, p.record);
  else rec = Object.assign({}, p);
  if (p.bookId != null && rec.bookId == null && rec.book_id == null) rec.bookId = p.bookId;
  if (p.page != null && rec.page == null) rec.page = p.page;
  validate(rec);
  const rawBook = rec.bookId != null ? rec.bookId : rec.book_id;
  const bookId = rawBook == null ? null : Math.trunc(Number(rawBook));
  if (bookId != null && !Number.isFinite(bookId)) throw bad('bookId must be finite', 'EINVAL');
  const page = Number(rec.page);
  const data = Object.assign({}, rec, {
    bookId,
    book_id: bookId,
    page: Number.isFinite(page) ? Math.max(1, Math.round(page)) : 1
  });
  return { rec, data, bookId };
}

/** A local upsert that writes the shared b5_drawing table without relying on
 *  the broken shared store.upsert(). */
function localUpsert(db, table, payload) {
  const { data, bookId } = normalizeRecord(payload);
  const real = db && typeof db.prepare === 'function' && typeof db.exec === 'function' && !db._memory;
  const stamp = new Date().toISOString();
  const row = {
    id: data.id == null ? null : Number(data.id),
    book_id: bookId,
    feature: NAME,
    kind: data.kind,
    page: data.page,
    owner: data.owner == null ? null : String(data.owner).slice(0, 160),
    data_json: JSON.stringify(data),
    status: data.status == null ? null : String(data.status).slice(0, 60),
    updated_at: stamp
  };

  if (!real) {
    if (localUpsert._memory) {
      const store = localUpsert._memory;
      if (row.id != null && store.has(row.id)) {
        const existing = store.get(row.id);
        const saved = Object.assign({}, row, { id: row.id, created_at: existing.created_at });
        store.set(row.id, saved);
        return fromRow(saved);
      }
      const id = row.id != null ? row.id : (localUpsert._next = (localUpsert._next || 0) + 1);
      const saved = Object.assign({}, row, { id, created_at: stamp });
      store.set(id, saved);
      return fromRow(saved);
    }
    localUpsert._memory = new Map();
    localUpsert._next = 0;
    return localUpsert(db, table, payload);
  }

  if (row.id != null) {
    const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(row.id));
    if (existing) {
      db.prepare(`UPDATE ${table} SET book_id=@book_id, kind=@kind, page=@page, owner=@owner,
        data_json=@data_json, status=@status, updated_at=@updated_at WHERE id=@id`).run(
        Object.assign({}, row, { id: Number(row.id) })
      );
      return fromRow(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(row.id)));
    }
  }

  const result = db.prepare(`INSERT INTO ${table} (book_id, feature, kind, page, owner, data_json, status, updated_at)
    VALUES (@book_id, @feature, @kind, @page, @owner, @data_json, @status, @updated_at)`).run(row);
  let id = result && result.lastInsertRowid != null ? Number(result.lastInsertRowid) : 0;
  if (!id) {
    const found = db.prepare(`SELECT id FROM ${table} ORDER BY id DESC LIMIT 1`).get();
    id = found ? Number(found.id) : 0;
  }
  return fromRow(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id));
}

function migrate(db) {
  if (db && typeof db.exec === 'function' && typeof db.prepare === 'function') {
    core.schema(db, TABLE);
  }
  return true;
}

function createService(ctx) {
  const c = ctx || {};
  const base = core.createStore(c.db);
  const table = base.tables.get(NAME);
  const db = base.db;
  const broadcast = typeof c.broadcast === 'function' ? c.broadcast : () => {};
  const emit = (op, payload) => {
    try { broadcast(channel(op), payload); } catch (_) { /* a closed window must not fail a write */ }
  };

  const store = {
    list: (filters) => base.list(NAME, normalizeFilters(filters)),
    get: (id) => base.get(NAME, unwrapId(id)),
    upsert: (payload) => localUpsert(db, table, payload),
    remove: (payload) => base.remove(NAME, unwrapId(payload))
  };

  const service = {
    name: NAME,
    feature: NAME,
    list: (payload) => store.list(payload || {}),
    get: (id) => store.get(id),
    upsert: (payload) => {
      const saved = store.upsert(payload);
      emit('changed', { feature: NAME, id: saved && saved.id });
      return saved;
    },
    remove: (payload) => {
      const result = store.remove(payload);
      emit('changed', { feature: NAME, id: result.id, removed: true });
      return result;
    },
    create: (payload) => service.upsert(Object.assign({ kind: 'shape' }, payload || {})),
    update: (payload) => service.upsert(Object.assign({ kind: 'shape' }, payload || {})),

    /** Group/ungroup are content-involutions: only group_id changes. */
    group: (payload) => {
      const ids = (payload && Array.isArray(payload.ids)) ? payload.ids : [];
      const gid = 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      for (const id of ids) {
        const rec = store.get(id);
        if (rec) store.upsert(Object.assign({}, rec, { id, group_id: gid, groupId: gid }));
      }
      return { group_id: gid, ids };
    },
    ungroup: (payload) => {
      const ids = (payload && Array.isArray(payload.ids)) ? payload.ids : [];
      for (const id of ids) {
        const rec = store.get(id);
        if (rec) store.upsert(Object.assign({}, rec, { id, group_id: null, groupId: null }));
      }
      return { ids };
    }
  };
  return service;
}

function registerIpc(options) {
  const opts = options || {};
  const ipcMain = opts.ipcMain;
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw bad('ipcMain.handle is required', 'EINVAL');
  }
  const service = (opts.service && typeof opts.service.upsert === 'function')
    ? opts.service
    : createService({ broadcast: opts.broadcast });

  const registered = new Set();
  const register = (op, fn) => {
    const name = channel(op);
    if (registered.has(name)) throw bad('duplicate batch5 channel: ' + name, 'EDUPIPC');
    registered.add(name);
    ipcMain.handle(name, (_event, payload) => fn(payload || {}));
  };
  for (const op of ['list', 'get', 'upsert', 'remove', 'create', 'update', 'group', 'ungroup']) {
    if (typeof service[op] === 'function') register(op, (p) => service[op](p));
  }
  return Array.from(registered);
}

module.exports = {
  name: NAME,
  version: 1,
  migrate,
  createService,
  registerIpc
};
