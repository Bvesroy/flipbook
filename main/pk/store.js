/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: local-first persistence.

   WHY THIS FILE EXISTS, AND WHY THERE IS NO SECOND DATABASE
   ---------------------------------------------------------
   FlipBook already has exactly one SQLite handle: `db = store.getDb()` from
   main/store.js. Every Batch 1–5 service (graph, knowledge, kintel,
   intelligence, research-lab, ai, reading, search) writes through that handle.
   Batch 6 is an ORCHESTRATION LAYER over those services, not a new stack. This
   module therefore:

     1. receives the same `db` handle — it never opens a second file, never
        creates a second connection, and never starts a second WAL;
     2. adds only `pk_*` tables through the single idempotent `ensurePkSchema`
        call below (CONTRACT.md §0 rule 1): no DROP TABLE, no DROP COLUMN, no
        PRAGMA user_version, no destructive DELETE FROM books/research_papers;
     3. stamps its version marker in the EXISTING `library_state` table under
        `pk.schema` (schema.js owns that stamp; this file calls it exactly once).

   A second database would break the product's core promise: a reader's notes,
   ideas, profile corrections and claim provenance must live in the SAME file as
   the books they refer to, so a single backup/export contains the whole
   knowledge workspace and deleting a book cascades to its pk rows instead of
   leaving orphaned annotations. Two handles would also mean two transaction
   domains — a book deletion could commit while a pending pk write never did.

   SQL SAFETY
   ----------
   Renderer-supplied objects never reach SQL as identifiers. Every table and
   column name is checked against `require('./validation').TABLE_COLUMNS`
   (with a contract-identical local fallback while siblings are still being
   written in the parallel swarm). Values are always bound with `?`/`@name`
   parameters. JSON-valued columns are serialised with `contracts.toJson` and
   parsed with `contracts.safeJson` on read, so a corrupt cell cannot throw
   across Electron IPC.

   IPC SAFETY
   ----------
   Every public method is wrapped so that NO exception escapes: bad input and
   SQLite faults come back as `{ ok:false, code, message }`, while successful
   reads/writes return their natural value. Every returned value is run through
   `plain()` — no `undefined`, no functions, no Date objects (ISO strings only),
   no live handles — so `structuredClone` / Electron's serialiser can carry it.

   CONTRACT.md §0 rule 2 also forbids a second DB handle; §0 rule 3 reserves
   `pk:` for PK-internal ids (never a graph node key); §0 rules 4/5 require
   `kind`/`strength`/`evidence` on link tables and `provider`/`model` on model
   output; §0 rule 8 requires the `{ok}` envelope on failure.
   ========================================================================== */

const crypto = require('node:crypto');

/* Sibling modules are authored by other agents in the same Stage 1 burst.
   Load them defensively: a missing sibling must not make this module unloadable
   during the parallel build, and the local fallbacks below mirror CONTRACT.md
   exactly so behaviour is identical once the real files land. */
function optionalRequire(id) {
  try {
    return require(id);
  } catch (_) {
    return null;
  }
}

const schemaModule = optionalRequire('./schema');
const contracts = optionalRequire('./contracts') || {};
const validation = optionalRequire('./validation') || {};

function fn(module, name) {
  return module && typeof module[name] === 'function' ? module[name] : null;
}

const ensurePkSchema = fn(schemaModule, 'ensurePkSchema');
const toJsonFn = fn(contracts, 'toJson');
const safeJsonFn = fn(contracts, 'safeJson');
const pkIdFn = fn(contracts, 'pkId');
const timestampFn = fn(contracts, 'timestamp');
const clamp01Fn = fn(contracts, 'clamp01');

const IDEA_STATUSES = Array.isArray(contracts.IDEA_STATUSES) ? contracts.IDEA_STATUSES : [
  'captured', 'exploring', 'researching', 'validating', 'developing', 'on-hold', 'completed', 'archived'
];
const IDEA_PRIORITIES = Array.isArray(contracts.IDEA_PRIORITIES) ? contracts.IDEA_PRIORITIES : ['low', 'medium', 'high'];
const RECALL_STATES = Array.isArray(contracts.RECALL_STATES) ? contracts.RECALL_STATES : ['suggested', 'saved', 'dismissed', 'snoozed'];
const CAVEATS = contracts.CAVEATS && typeof contracts.CAVEATS === 'object' ? contracts.CAVEATS : {};
const LIMITS = contracts.LIMITS && typeof contracts.CAVEATS === 'object' && typeof contracts.LIMITS === 'object' ? contracts.LIMITS : {};

/**
 * Authoritative column whitelist. `validation.TABLE_COLUMNS` wins whenever the
 * sibling module has landed; the fallback is transcribed from CONTRACT.md §2
 * and is used only while that file is still being written.
 *
 * Shapes accepted: array of names, Set of names, or object whose keys are
 * names — all normalised to a Set below so a renderer object can never inject
 * an identifier into a prepared statement.
 */
const FALLBACK_TABLE_COLUMNS = {
  pk_state: ['key', 'value', 'updated_at'],
  pk_ideas: ['id', 'title', 'description', 'tags', 'status', 'priority', 'evidence', 'source_links',
    'applications', 'next_steps', 'origin', 'book_id', 'node_ref', 'created_at', 'updated_at'],
  pk_idea_links: ['id', 'from_id', 'to_id', 'kind', 'strength', 'evidence', 'origin', 'created_at'],
  pk_profile: ['key', 'value', 'rationale', 'origin', 'evidence', 'explicitly_edited', 'updated_at'],
  pk_signals: ['id', 'kind', 'subject', 'weight', 'source', 'observed_at', 'excluded'],
  pk_timeline_events: ['id', 'ts', 'kind', 'subject', 'ref', 'book_id', 'actor', 'label', 'detail', 'created_at'],
  pk_projects: ['id', 'title', 'description', 'status', 'questions', 'refs', 'tasks', 'milestones',
    'progress', 'created_at', 'updated_at'],
  pk_project_refs: ['id', 'project_id', 'ref_id', 'ref_kind', 'created_at'],
  pk_claims: ['id', 'text', 'verdict', 'classification', 'status', 'source_ids', 'quote', 'page',
    'published_at', 'author', 'evidence_kind', 'rationale', 'provider', 'model', 'created_at', 'updated_at'],
  pk_evidence: ['id', 'claim_id', 'source_ref', 'source_type', 'quote', 'page', 'published_at',
    'author', 'kind', 'url', 'created_at'],
  pk_recall: ['id', 'ref', 'ref_kind', 'reason', 'score', 'state', 'snoozed_until', 'shown_count',
    'created_at', 'updated_at'],
  pk_gaps: ['id', 'subject', 'kind', 'reason', 'priority', 'refs', 'caveat', 'created_at'],
  pk_connections: ['id', 'from_subject', 'to_subject', 'principle', 'evidence', 'references',
    'applications', 'score', 'verdict', 'provider', 'model', 'created_at'],
  pk_assistant_conversations: ['id', 'title', 'created_at', 'updated_at'],
  pk_assistant_messages: ['id', 'conversation_id', 'role', 'content', 'sources', 'provider', 'model', 'created_at'],
  pk_graph_history: ['id', 'ts', 'action', 'node_id', 'edge_id', 'detail', 'origin', 'actor'],
  pk_graph_layouts: ['id', 'name', 'positions', 'created_at'],
  pk_jobs: ['id', 'kind', 'state', 'payload', 'result', 'created_at', 'updated_at'],
  pk_audit: ['id', 'ts', 'actor', 'action', 'ref', 'detail']
};

/** Columns whose value is an object/array on the wire and TEXT in SQLite. */
const FALLBACK_JSON_COLUMNS = new Set([
  'value', 'tags', 'evidence', 'source_links', 'applications', 'next_steps', 'rationale',
  'detail', 'questions', 'refs', 'tasks', 'milestones', 'source_ids', 'references',
  'positions', 'payload', 'result', 'sources'
]);

const TABLE_COLUMNS_SOURCE = validation.TABLE_COLUMNS && typeof validation.TABLE_COLUMNS === 'object'
  ? validation.TABLE_COLUMNS
  : FALLBACK_TABLE_COLUMNS;

const EXTRA_JSON_SOURCE = validation.JSON_COLUMNS || validation.JSON_FIELDS || null;

const MAX_ROWS = Number.isFinite(LIMITS.maxRows) && LIMITS.maxRows > 0 ? Math.min(LIMITS.maxRows, 10000) : 10000;
const DEFAULT_LIMIT = Number.isFinite(LIMITS.defaultLimit) && LIMITS.defaultLimit > 0
  ? Math.min(LIMITS.defaultLimit, 200)
  : 200;

/* ------------------------------------------------------------------ helpers */

function fail(code, message) {
  return { ok: false, code: String(code || 'store-error'), message: String(message || code || 'store error') };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

/** Table identifiers are accepted ONLY from the whitelist AND the pk_ prefix. */
function isPkTable(table) {
  if (typeof table !== 'string' || !/^pk_[a-z0-9_]+$/.test(table)) return false;
  return Object.prototype.hasOwnProperty.call(TABLE_COLUMNS_SOURCE, table);
}

function columnsFor(table) {
  if (!isPkTable(table)) return null;
  const raw = TABLE_COLUMNS_SOURCE[table];
  const names = Array.isArray(raw) ? raw : raw instanceof Set ? [...raw] : isObject(raw) ? Object.keys(raw) : [];
  return new Set(names.filter((name) => typeof name === 'string' && /^[a-z][a-z0-9_]*$/.test(name)));
}

function jsonColumns() {
  const set = new Set(FALLBACK_JSON_COLUMNS);
  const extra = Array.isArray(EXTRA_JSON_SOURCE) ? EXTRA_JSON_SOURCE
    : EXTRA_JSON_SOURCE instanceof Set ? [...EXTRA_JSON_SOURCE]
      : isObject(EXTRA_JSON_SOURCE) ? Object.keys(EXTRA_JSON_SOURCE) : [];
  for (const name of extra) if (typeof name === 'string') set.add(name);
  return set;
}

const JSON_COLUMNS = jsonColumns();

/** camelCase in → snake_case out, so engines may use either spelling. */
function columnKey(key) {
  return String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function nowIso() {
  if (timestampFn) {
    try {
      const value = timestampFn();
      if (typeof value === 'string' && value) return value;
    } catch (_) { /* fall through to the runtime clock */ }
  }
  return new Date().toISOString();
}

function newId(kind, seed) {
  const material = `${seed || ''}|${crypto.randomUUID()}`;
  if (pkIdFn) {
    try {
      const value = pkIdFn(kind, material);
      if (typeof value === 'string' && value) return value;
    } catch (_) { /* fall back to the contract-identical hash below */ }
  }
  return `pk:${kind}:${crypto.createHash('sha256').update(material).digest('hex').slice(0, 12)}`;
}

function toJson(value) {
  if (toJsonFn) {
    try {
      const raw = toJsonFn(value);
      if (typeof raw === 'string') return raw;
    } catch (_) { /* fall through */ }
  }
  return JSON.stringify(value === undefined ? null : value);
}

function fromJson(raw, fallback) {
  const base = fallback === undefined ? null : fallback;
  if (safeJsonFn) {
    try {
      const parsed = safeJsonFn(raw, base);
      return parsed === undefined ? base : parsed;
    } catch (_) { /* fall through */ }
  }
  if (raw === null || raw === undefined || raw === '') return base;
  if (typeof raw !== 'string') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed === undefined ? base : parsed;
  } catch (_) {
    return base;
  }
}

/**
 * Structured-clone guard. Dates become ISO strings, functions/undefined
 * become null, and cycles are broken. This is the last hop before a value
 * leaves the store for Electron IPC.
 */
function plain(value, seen = new WeakSet(), depth = 0) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return null;
  if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    return value;
  }
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (depth > 24) return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, MAX_ROWS).map((item) => plain(item, seen, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    Object.defineProperty(out, key, {
      value: plain(item, seen, depth + 1), enumerable: true, writable: true, configurable: true
    });
  }
  seen.delete(value);
  return out;
}

function clamp01(value, fallback = 0) {
  if (clamp01Fn) {
    try {
      const result = clamp01Fn(value);
      if (Number.isFinite(result)) return result;
    } catch (_) { /* fall through */ }
  }
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : fallback;
}

/** Convert a bound value into something better-sqlite3 accepts. */
function bindValue(column, value) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value === null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value;
  if (JSON_COLUMNS.has(column) || isObject(value) || Array.isArray(value)) return toJson(value);
  return String(value);
}

/** Parse JSON cells and add camelCase aliases; keep snake_case for house-style parity. */
function normaliseRow(row) {
  if (!row || typeof row !== 'object') return null;
  const out = {};
  for (const [column, value] of Object.entries(row)) {
    let parsed = value;
    if (JSON_COLUMNS.has(column) && typeof value === 'string') {
      // Fall back to the ORIGINAL string, not null: several pk columns are
      // declared TEXT (§0 rule 4 evidence) and may legitimately hold prose.
      // Losing that prose to a failed JSON.parse would be silent data loss.
      parsed = fromJson(value, value);
    }
    out[column] = plain(parsed);
    const camel = column.replace(/_([a-z0-9])/g, (_, letter) => letter.toUpperCase());
    if (camel !== column && !Object.prototype.hasOwnProperty.call(out, camel)) {
      Object.defineProperty(out, camel, { value: plain(parsed), enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}

function normaliseInput(input, columns) {
  const out = {};
  if (!isObject(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    const column = columnKey(key);
    if (!columns.has(column)) continue; // silent, safe drop: never a SQL identifier
    const bound = bindValue(column, value);
    if (bound !== undefined) out[column] = bound;
  }
  return out;
}

function primaryKeyFor(table, columns) {
  if (columns.has('id')) return 'id';
  if (columns.has('key')) return 'key';
  return null;
}

function pick(list, value, fallback) {
  return list.indexOf(value) >= 0 ? value : fallback;
}

/**
 * Split an options object into SQL concerns. A caller may pass either the
 * explicit `{where, order, limit}` shape or a flat filter object; both are
 * accepted so engines can stay thin.
 */
function splitOptions(options) {
  if (!isObject(options)) return { where: {}, order: undefined, limit: DEFAULT_LIMIT, offset: 0 };
  const where = isObject(options.where) ? options.where : null;
  const rest = {};
  for (const [key, value] of Object.entries(options)) {
    if (key === 'where' || key === 'order' || key === 'limit' || key === 'offset') continue;
    rest[key] = value;
  }
  return {
    where: where ? { ...rest, ...where } : rest,
    order: options.order,
    limit: options.limit,
    offset: options.offset
  };
}

/* ---------------------------------------------------------------- factory -- */

/**
 * @param {{ db: object }} options - the ONE shared better-sqlite3 handle.
 * @returns {object} store facade; `db` is returned for engine composition only
 *          (never serialised over IPC).
 */
function createPkStore(options = {}) {
  const db = options.db;
  let initError = null;

  /* CONTRACT.md §3: ensurePkSchema is called exactly once per store. The
     schema agent owns the DDL and the library_state['pk.schema'] marker. */
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    initError = new Error('createPkStore needs the shared better-sqlite3 handle');
  } else if (typeof ensurePkSchema !== 'function') {
    initError = new Error('main/pk/schema.js (ensurePkSchema) is not available yet');
  } else {
    try {
      ensurePkSchema(db);
    } catch (error) {
      initError = error;
    }
  }

  const statements = new Map();
  function stmt(sql) {
    let prepared = statements.get(sql);
    if (!prepared) {
      prepared = db.prepare(sql);
      statements.set(sql, prepared);
    }
    return prepared;
  }

  /** No exception may leave this module (CONTRACT.md §0 rule 8). */
  function guard(fn) {
    return function guarded(...args) {
      if (initError) return fail('pk-store-unavailable', initError && initError.message ? String(initError.message) : 'store not initialised');
      try {
        return plain(fn(...args));
      } catch (error) {
        return fail(error && error.code ? String(error.code) : 'store-error',
          error && error.message ? String(error.message) : String(error));
      }
    };
  }

  /* ------------------------------------------------------------- low level */

  function buildWhere(where, columns) {
    const clauses = [];
    const params = {};
    let index = 0;
    for (const [key, raw] of Object.entries(where || {})) {
      const column = columnKey(key);
      if (!columns.has(column)) return fail('invalid-column', `unknown column: ${key}`);
      if (raw === undefined || typeof raw === 'function') continue;
      const name = `w${index++}`;
      if (raw === null) {
        clauses.push(`"${column}" IS NULL`);
        continue;
      }
      if (Array.isArray(raw)) {
        if (!raw.length) {
          clauses.push('0 = 1');
          continue;
        }
        const names = raw.map((item, position) => {
          const param = `${name}_${position}`;
          params[param] = bindValue(column, item);
          return `@${param}`;
        });
        clauses.push(`"${column}" IN (${names.join(', ')})`);
        continue;
      }
      params[name] = bindValue(column, raw);
      clauses.push(`"${column}" = @${name}`);
    }
    return { clause: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  function buildOrder(order, columns) {
    if (order === undefined || order === null || order === '') return 'ORDER BY rowid DESC';
    const parts = [];
    const add = (column, direction) => {
      if (!columns.has(column)) throw Object.assign(new Error(`unknown order column: ${column}`), { code: 'invalid-column' });
      parts.push(`"${column}" ${direction === 'DESC' ? 'DESC' : 'ASC'}`);
    };
    if (typeof order === 'string') {
      for (const segment of order.split(',')) {
        const match = /^\s*([a-z][a-z0-9_]*)\s*(asc|desc)?\s*$/i.exec(segment);
        if (!match) throw Object.assign(new Error(`invalid order: ${segment}`), { code: 'invalid-order' });
        add(columnKey(match[1]), match[2] ? match[2].toUpperCase() : 'ASC');
      }
    } else if (Array.isArray(order)) {
      for (const segment of order) {
        if (typeof segment === 'string') add(columnKey(segment), 'ASC');
        else if (Array.isArray(segment) && segment.length === 2) add(columnKey(segment[0]), String(segment[1]).toUpperCase());
        else throw Object.assign(new Error('invalid order array'), { code: 'invalid-order' });
      }
    } else if (isObject(order)) {
      for (const [key, direction] of Object.entries(order)) {
        const dir = direction === -1 || String(direction).toLowerCase() === 'desc' ? 'DESC'
          : direction === 1 || String(direction).toLowerCase() === 'asc' ? 'ASC'
            : null;
        if (!dir) throw Object.assign(new Error(`invalid direction: ${direction}`), { code: 'invalid-order' });
        add(columnKey(key), dir);
      }
    } else {
      throw Object.assign(new Error('invalid order'), { code: 'invalid-order' });
    }
    return parts.length ? `ORDER BY ${parts.join(', ')}` : 'ORDER BY rowid DESC';
  }

  function boundedLimit(requested) {
    const number = Number(requested);
    if (!Number.isFinite(number) || number <= 0) return DEFAULT_LIMIT;
    return Math.min(MAX_ROWS, Math.max(1, Math.floor(number)));
  }

  function rawGet(table, id) {
    const columns = columnsFor(table);
    if (!columns) return fail('invalid-table', `not a pk table: ${String(table)}`);
    const pk = primaryKeyFor(table, columns);
    if (!pk) return fail('invalid-table', `no primary key: ${String(table)}`);
    if (id === undefined || id === null || id === '') return null;
    return normaliseRow(stmt(`SELECT * FROM ${table} WHERE ${pk} = ?`).get(bindValue(pk, id)));
  }

  function rawInsert(table, input) {
    const columns = columnsFor(table);
    if (!columns) return fail('invalid-table', `not a pk table: ${String(table)}`);
    const values = normaliseInput(input, columns);
    const pk = primaryKeyFor(table, columns);
    if (pk && !values[pk]) values[pk] = newId(table.slice(3).replace(/s$/, ''), toJson(values));
    if (columns.has('created_at') && !values.created_at) values.created_at = nowIso();
    if (columns.has('updated_at') && !values.updated_at) values.updated_at = nowIso();
    const names = Object.keys(values);
    if (!names.length) return fail('empty-row', 'insert needs at least one column');
    // Column names come from a hard whitelist, but some valid columns are SQL
    // keywords (`references`), so always quote identifiers.
    const sql = `INSERT INTO ${table} (${names.map((name) => `"${name}"`).join(', ')}) VALUES (${names.map((name) => `@${name}`).join(', ')})`;
    const info = stmt(sql).run(values);
    return { ok: true, id: values[pk] || Number(info.lastInsertRowid), changes: Number(info.changes) };
  }

  function rawUpdate(table, id, patch) {
    const columns = columnsFor(table);
    if (!columns) return fail('invalid-table', `not a pk table: ${String(table)}`);
    const pk = primaryKeyFor(table, columns);
    if (!pk) return fail('invalid-table', `no primary key: ${String(table)}`);
    const values = normaliseInput(patch, columns);
    delete values[pk]; // identity is immutable
    if (columns.has('updated_at')) values.updated_at = nowIso();
    const names = Object.keys(values);
    if (!names.length) return fail('empty-patch', 'update needs at least one column');
    const sql = `UPDATE ${table} SET ${names.map((name) => `"${name}" = @${name}`).join(', ')} WHERE "${pk}" = @__pk`;
    const info = stmt(sql).run({ ...values, __pk: bindValue(pk, id) });
    return { ok: true, id, changes: Number(info.changes) };
  }

  /** Hard delete, restricted to pk_* tables (CONTRACT.md §0 rule 1). */
  function rawRemove(table, id) {
    const columns = columnsFor(table);
    if (!columns) return fail('forbidden-table', `refusing to delete from ${String(table)}`);
    const pk = primaryKeyFor(table, columns);
    if (!pk) return fail('invalid-table', `no primary key: ${String(table)}`);
    const info = stmt(`DELETE FROM ${table} WHERE "${pk}" = ?`).run(bindValue(pk, id));
    return { ok: true, id, removed: Number(info.changes) };
  }

  /** Insert-or-update without INSERT OR REPLACE (which would cascade children). */
  function upsert(table, record, conflictKeys = []) {
    const columns = columnsFor(table);
    if (!columns) return fail('invalid-table', `not a pk table: ${String(table)}`);
    const values = normaliseInput(record, columns);
    const pk = primaryKeyFor(table, columns);
    let existing = null;
    if (pk && values[pk] !== undefined && values[pk] !== null) existing = rawGet(table, values[pk]);
    if (!existing && conflictKeys.length && conflictKeys.every((key) => values[key] !== undefined)) {
      const clauses = conflictKeys.map((key, index) => `"${key}" = @c${index}`).join(' AND ');
      const params = {};
      conflictKeys.forEach((key, index) => { params[`c${index}`] = values[key]; });
      existing = normaliseRow(stmt(`SELECT * FROM ${table} WHERE ${clauses} LIMIT 1`).get(params));
      if (existing && pk) values[pk] = existing[pk];
    }
    if (existing) {
      const result = rawUpdate(table, existing[pk], values);
      if (!result || result.ok === false) return result;
      const saved = rawGet(table, existing[pk]);
      return { ok: true, id: existing[pk], [table.slice(3).replace(/s$/, '')]: saved, changes: 1 };
    }
    const result = rawInsert(table, values);
    if (!result || result.ok === false) return result;
    const saved = rawGet(table, result.id);
    return { ok: true, id: result.id, [table.slice(3).replace(/s$/, '')]: saved, changes: 1 };
  }

  function rawList(table, options) {
    const columns = columnsFor(table);
    if (!columns) return fail('invalid-table', `not a pk table: ${String(table)}`);
    const opt = splitOptions(options);
    const where = buildWhere(opt.where, columns);
    if (where && where.ok === false) return where;
    const order = buildOrder(opt.order, columns);
    const limit = boundedLimit(opt.limit);
    const offset = Math.max(0, Math.floor(Number(opt.offset) || 0));
    const sql = `SELECT * FROM ${table} ${where.clause} ${order} LIMIT @limit OFFSET @offset`;
    return stmt(sql).all({ ...where.params, limit, offset }).map(normaliseRow);
  }

  function rawCount(table) {
    const columns = columnsFor(table);
    if (!columns) return fail('invalid-table', `not a pk table: ${String(table)}`);
    return Number(stmt(`SELECT COUNT(*) AS n FROM ${table}`).get().n) || 0;
  }

  /* ------------------------------------------------------------ public CRUD */

  const getState = guard((key, fallback) => {
    if (key === undefined || key === null || key === '') return plain(fallback === undefined ? null : fallback);
    const row = stmt('SELECT value FROM pk_state WHERE key = ?').get(String(key));
    if (!row) return plain(fallback === undefined ? null : fallback);
    return plain(fromJson(row.value, fallback === undefined ? null : fallback));
  });

  const setState = guard((key, value) => {
    if (key === undefined || key === null || String(key) === '') return fail('missing-key', 'state needs a key');
    const at = nowIso();
    stmt(`INSERT INTO pk_state (key, value, updated_at) VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(String(key), toJson(value), at);
    return { ok: true, key: String(key), value: plain(value) };
  });

  const statePrefix = guard((prefix) => {
    const text = String(prefix || '');
    const escaped = text.replace(/[\\%_]/g, '\\$&');
    const rows = stmt("SELECT key, value FROM pk_state WHERE key LIKE @pattern ESCAPE '\\' ORDER BY key ASC")
      .all({ pattern: `${escaped}%` });
    const out = {};
    for (const row of rows) {
      Object.defineProperty(out, row.key, {
        value: plain(fromJson(row.value, null)), enumerable: true, writable: true, configurable: true
      });
    }
    return out;
  });

  const list = guard((table, options) => rawList(table, options));
  const get = guard((table, id) => rawGet(table, id));
  const insert = guard((table, row) => rawInsert(table, row || {}));
  const update = guard((table, id, patch) => rawUpdate(table, id, patch || {}));
  const remove = guard((table, id) => rawRemove(table, id));
  const count = guard((table) => rawCount(table));
  const all = guard((table) => rawList(table, { limit: MAX_ROWS }));

  /* --------------------------------------------------------------- domain: ideas */

  function ideaId(record) {
    if (record.id) return String(record.id);
    return newId('idea', `${record.title || ''}|${record.description || ''}|${record.node_ref || record.nodeRef || ''}`);
  }

  const ideaSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'idea must be an object');
    const input = { ...record };
    input.id = ideaId(input);
    input.status = pick(IDEA_STATUSES, input.status, IDEA_STATUSES[0]);
    if (input.priority !== undefined) input.priority = pick(IDEA_PRIORITIES, input.priority, IDEA_PRIORITIES[1] || 'medium');
    if (input.origin === undefined) input.origin = 'user';
    if (input.book_id === undefined && input.bookId === undefined) input.book_id = null;
    return upsert('pk_ideas', input, ['id']);
  });

  const ideaRemove = guard((id) => {
    // Ideas own only link rows; both tables are pk_* so cascade is explicit and
    // a deleted idea can never leave a dangling from_id/to_id behind.
    const removeLinks = db.transaction(() => {
      stmt('DELETE FROM pk_idea_links WHERE from_id = ? OR to_id = ?').run(String(id), String(id));
      return stmt('DELETE FROM pk_ideas WHERE id = ?').run(String(id)).changes;
    });
    return { ok: true, id, removed: Number(removeLinks()) };
  });

  const ideaConnect = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'connection must be an object');
    const fromId = record.fromId || record.from_id;
    const toId = record.toId || record.to_id;
    if (!fromId || !toId) return fail('missing-ids', 'idea links need fromId and toId');
    const input = {
      ...record,
      from_id: String(fromId),
      to_id: String(toId),
      // §0 rule 4: links always carry kind, strength and evidence.
      kind: String(record.kind || 'related-to'),
      strength: clamp01(record.strength, 0.5),
      evidence: record.evidence === undefined ? [] : record.evidence,
      origin: String(record.origin || 'user')
    };
    return upsert('pk_idea_links', input, ['from_id', 'to_id', 'kind']);
  });

  const ideaConnectionsFor = guard((id) => {
    const rows = stmt('SELECT * FROM pk_idea_links WHERE from_id = ? OR to_id = ? ORDER BY created_at DESC')
      .all(String(id), String(id));
    return rows.map(normaliseRow);
  });

  /* -------------------------------------------------------------- domain: profile */

  const profileGet = guard((key, fallback) => {
    if (key === undefined || key === null || String(key) === '') return null;
    return rawGet('pk_profile', String(key));
  });

  const profileSet = guard((key, value, meta) => {
    if (key === undefined || key === null || String(key) === '') return fail('missing-key', 'profile needs a key');
    const extra = isObject(meta) ? meta : {};
    return upsert('pk_profile', {
      key: String(key),
      value,
      rationale: extra.rationale === undefined ? null : extra.rationale,
      origin: String(extra.origin || 'user'),
      evidence: extra.evidence === undefined ? [] : extra.evidence,
      explicitly_edited: extra.explicitlyEdited === undefined && extra.explicitly_edited === undefined
        ? 1
        : (extra.explicitlyEdited === undefined ? extra.explicitly_edited : extra.explicitlyEdited)
    }, ['key']);
  });

  const profileSignals = guard((options) => {
    const opt = splitOptions(options);
    const where = { ...opt.where };
    if (where.excluded === undefined) where.excluded = 0;
    return rawList('pk_signals', { ...opt, where });
  });

  const profileAddSignal = guard((signal) => {
    if (!isObject(signal)) return fail('invalid-input', 'signal must be an object');
    const input = {
      ...signal,
      id: signal.id ? String(signal.id) : newId('signal', `${signal.kind || ''}|${signal.subject || ''}|${signal.source || ''}`),
      kind: String(signal.kind || 'reading'),
      weight: clamp01(signal.weight, 0),
      source: String(signal.source || 'library'),
      excluded: signal.excluded === undefined ? 0 : (signal.excluded ? 1 : 0),
      observed_at: signal.observed_at || signal.observedAt || nowIso()
    };
    return upsert('pk_signals', input, ['id']);
  });

  const profileSetExcluded = guard((id, excluded) => {
    const value = excluded ? 1 : 0;
    const result = rawUpdate('pk_signals', String(id), { excluded: value });
    if (!result || result.ok === false) return result;
    return { ok: true, id: String(id), excluded: value };
  });

  /* ------------------------------------------------------------- domain: timeline */

  const timelineAdd = guard((event) => {
    if (!isObject(event)) return fail('invalid-input', 'timeline event must be an object');
    const input = {
      ...event,
      id: event.id ? String(event.id) : newId('event', `${event.kind || ''}|${event.subject || ''}|${event.ts || nowIso()}`),
      ts: event.ts || event.occurredAt || nowIso(),
      actor: String(event.actor || 'user'),
      detail: event.detail === undefined ? {} : event.detail
    };
    return upsert('pk_timeline_events', input, ['id']);
  });

  const timelinePoint = guard((params) => {
    const opt = splitOptions(params);
    const where = { ...opt.where };
    const input = isObject(params) ? params : {};
    const subject = input.subject !== undefined ? input.subject : where.subject;
    const ref = input.ref !== undefined ? input.ref : where.ref;
    if (subject !== undefined) where.subject = subject;
    if (ref !== undefined) where.ref = ref;
    if (input.from !== undefined || input.to !== undefined) {
      const order = buildOrder(opt.order, columnsFor('pk_timeline_events'));
      const clauses = [];
      const values = {};
      if (input.from !== undefined) { clauses.push('ts >= @fromTs'); values.fromTs = String(input.from); }
      if (input.to !== undefined) { clauses.push('ts <= @toTs'); values.toTs = String(input.to); }
      for (const [key, raw] of Object.entries(where)) {
        const column = columnKey(key);
        if (!columnsFor('pk_timeline_events').has(column)) return fail('invalid-column', `unknown column: ${key}`);
        if (raw === undefined) continue;
        const name = `p_${column}`;
        clauses.push(`"${column}" = @${name}`);
        values[name] = bindValue(column, raw);
      }
      const sql = `SELECT * FROM pk_timeline_events WHERE ${clauses.join(' AND ')} ${order} LIMIT @limit`;
      const rows = stmt(sql).all({ ...values, limit: boundedLimit(opt.limit) }).map(normaliseRow);
      if (input.at !== undefined) return { ok: true, at: String(input.at), granularity: String(input.granularity || 'day'), events: rows };
      return rows;
    }
    const rows = rawList('pk_timeline_events', { ...opt, where });
    if (input.at !== undefined) return { ok: true, at: String(input.at), granularity: String(input.granularity || 'day'), events: rows };
    return rows;
  });

  /* ------------------------------------------------------------- domain: projects */

  const projectSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'project must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('project', String(input.title || ''));
    if (input.status === undefined) input.status = 'active';
    if (input.progress === undefined) input.progress = 0;
    return upsert('pk_projects', input, ['id']);
  });

  const projectRemove = guard((id) => {
    const removeRefs = db.transaction(() => {
      stmt('DELETE FROM pk_project_refs WHERE project_id = ?').run(String(id));
      return stmt('DELETE FROM pk_projects WHERE id = ?').run(String(id)).changes;
    });
    return { ok: true, id, removed: Number(removeRefs()) };
  });

  const projectLink = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'project link must be an object');
    const input = {
      ...record,
      id: record.id ? String(record.id) : newId('pref', `${record.projectId || record.project_id}|${record.refId || record.ref_id}|${record.refKind || record.ref_kind}`),
      project_id: String(record.projectId || record.project_id || ''),
      ref_id: String(record.refId || record.ref_id || ''),
      ref_kind: String(record.refKind || record.ref_kind || 'concept')
    };
    if (!input.project_id || !input.ref_id) return fail('missing-ids', 'project link needs projectId and refId');
    // A document can belong to many projects, but one (project, ref, kind) is unique.
    return upsert('pk_project_refs', input, ['project_id', 'ref_id', 'ref_kind']);
  });

  const projectRefsFor = guard((projectId) => {
    return stmt('SELECT * FROM pk_project_refs WHERE project_id = ? ORDER BY created_at ASC')
      .all(String(projectId)).map(normaliseRow);
  });

  /* --------------------------------------------------------------- domain: claims */

  const claimSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'claim must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('claim', `${input.text || ''}|${input.source_ids || input.sourceIds || ''}`);
    // §0 rule 5: every model-output row names its provider and model.
    if (input.provider === undefined) input.provider = 'unknown';
    if (input.model === undefined) input.model = 'unknown';
    if (input.source_ids === undefined && input.sourceIds !== undefined) input.source_ids = input.sourceIds;
    if (input.source_ids === undefined) input.source_ids = [];
    return upsert('pk_claims', input, ['id']);
  });

  const claimEvidenceFor = guard((claimId) => {
    return stmt('SELECT * FROM pk_evidence WHERE claim_id = ? ORDER BY created_at ASC')
      .all(String(claimId)).map(normaliseRow);
  });

  const claimTrace = guard((claimId) => {
    const claim = rawGet('pk_claims', String(claimId));
    if (!claim) return fail('not-found', `claim not found: ${String(claimId)}`);
    const evidence = stmt('SELECT * FROM pk_evidence WHERE claim_id = ? ORDER BY created_at ASC')
      .all(String(claimId)).map(normaliseRow);
    // Trace reports only stored refs; it never invents a source for a claim.
    const sources = evidence.map((item) => ({
      ref: item.source_ref === undefined ? null : item.source_ref,
      label: item.source_type === undefined ? null : item.source_type,
      type: item.source_type === undefined ? null : item.source_type,
      quote: item.quote === undefined ? null : item.quote,
      page: item.page === undefined ? null : item.page,
      publishedAt: item.published_at === undefined ? null : item.published_at,
      author: item.author === undefined ? null : item.author,
      url: item.url === undefined ? null : item.url
    }));
    return { ok: true, claim, evidence, sources };
  });

  /* --------------------------------------------------------------- domain: recall */

  const recallSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'recall item must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('recall', `${input.ref || ''}|${input.ref_kind || input.refKind || ''}`);
    input.state = pick(RECALL_STATES, input.state, RECALL_STATES[0]);
    if (input.score === undefined) input.score = 0;
    if (input.shown_count === undefined && input.shownCount === undefined) input.shown_count = 0;
    return upsert('pk_recall', input, ['id']);
  });

  const recallDecide = guard((id, state, extra) => {
    const input = isObject(id) ? id : {};
    const target = input.id !== undefined ? input.id : id;
    const decision = input.state !== undefined ? input.state : state;
    const chosen = pick(RECALL_STATES, decision, null);
    if (!chosen) return fail('invalid-state', `unknown recall state: ${String(decision)}`);
    const meta = isObject(extra) ? extra : input;
    const patch = {
      state: chosen,
      snoozed_until: meta.snoozedUntil === undefined ? meta.snoozed_until : meta.snoozedUntil,
      shown_count: meta.shownCount === undefined ? meta.shown_count : meta.shownCount
    };
    const result = rawUpdate('pk_recall', String(target), patch);
    if (!result || result.ok === false) return result;
    return { ok: true, id: String(target), item: rawGet('pk_recall', String(target)) };
  });

  const recallSettings = guard((patch) => {
    const KEY = 'pk.recall.settings';
    if (isObject(patch)) {
      const current = fromJson((stmt('SELECT value FROM pk_state WHERE key = ?').get(KEY) || {}).value, {});
      const merged = { ...(isObject(current) ? current : {}), ...patch };
      setState(KEY, merged);
      return { ok: true, settings: plain(merged), caveat: CAVEATS.recall === undefined ? null : CAVEATS.recall };
    }
    const current = fromJson((stmt('SELECT value FROM pk_state WHERE key = ?').get(KEY) || {}).value, {});
    return { ok: true, settings: plain(isObject(current) ? current : {}), caveat: CAVEATS.recall === undefined ? null : CAVEATS.recall };
  });

  /* ----------------------------------------------------- domain: gaps / connections */

  const gapSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'gap must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('gap', `${input.subject || ''}|${input.kind || ''}`);
    // §0 rule 10: a gap payload must carry a verbatim caveat.
    if (input.caveat === undefined || input.caveat === null || input.caveat === '') {
      input.caveat = CAVEATS.gap === undefined ? 'Absence in the library is not evidence of ignorance.' : CAVEATS.gap;
    }
    if (input.priority === undefined) input.priority = 0;
    if (input.refs === undefined) input.refs = [];
    return upsert('pk_gaps', input, ['id']);
  });

  const gapClear = guard((options) => {
    const opt = isObject(options) ? options : {};
    const clauses = [];
    const params = {};
    if (opt.subject !== undefined) { clauses.push('subject = @subject'); params.subject = String(opt.subject); }
    if (opt.kind !== undefined) { clauses.push('kind = @kind'); params.kind = String(opt.kind); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const info = stmt(`DELETE FROM pk_gaps ${where}`).run(params);
    return { ok: true, removed: Number(info.changes) };
  });

  const connectionSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'connection must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('connection', `${input.from_subject || input.fromSubject || ''}|${input.to_subject || input.toSubject || ''}|${input.principle || ''}`);
    // §0 rule 9: inferred is the safe default; never a verified fact by accident.
    if (input.origin === undefined) input.origin = 'ai';
    if (input.verdict === undefined) input.verdict = 'inferred';
    if (input.evidence === undefined) input.evidence = [];
    if (input.references === undefined) input.references = [];
    if (input.provider === undefined) input.provider = 'unknown';
    if (input.model === undefined) input.model = 'unknown';
    if (input.score === undefined) input.score = 0;
    return upsert('pk_connections', input, ['id']);
  });

  const connectionClear = guard((options) => {
    const opt = isObject(options) ? options : {};
    const clauses = [];
    const params = {};
    if (opt.fromSubject !== undefined || opt.from_subject !== undefined) {
      clauses.push('from_subject = @fromSubject');
      params.fromSubject = String(opt.fromSubject === undefined ? opt.from_subject : opt.fromSubject);
    }
    if (opt.toSubject !== undefined || opt.to_subject !== undefined) {
      clauses.push('to_subject = @toSubject');
      params.toSubject = String(opt.toSubject === undefined ? opt.to_subject : opt.toSubject);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const info = stmt(`DELETE FROM pk_connections ${where}`).run(params);
    return { ok: true, removed: Number(info.changes) };
  });

  /* ----------------------------------------------------------- domain: assistant */

  const assistantConversations = guard((options) => rawList('pk_assistant_conversations', options));

  const assistantMessages = guard((conversationId, options) => {
    const opt = splitOptions(options);
    const where = { ...opt.where, conversation_id: String(conversationId) };
    return rawList('pk_assistant_messages', { ...opt, where });
  });

  const assistantSaveConversation = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'conversation must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('conv', String(input.title || nowIso()));
    input.title = String(input.title || 'New conversation');
    return upsert('pk_assistant_conversations', input, ['id']);
  });

  const assistantAppendMessage = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'message must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('msg', `${input.conversation_id || input.conversationId || ''}|${nowIso()}`);
    input.role = String(input.role || 'user');
    input.content = String(input.content === undefined || input.content === null ? '' : input.content);
    input.sources = input.sources === undefined ? [] : input.sources;
    // §0 rule 5: model output records provider + model.
    input.provider = String(input.provider || 'unknown');
    input.model = String(input.model || 'unknown');
    return upsert('pk_assistant_messages', input, ['id']);
  });

  const assistantClearConversation = guard((id) => {
    const clear = db.transaction(() => {
      const messages = stmt('DELETE FROM pk_assistant_messages WHERE conversation_id = ?').run(String(id)).changes;
      const conversation = stmt('DELETE FROM pk_assistant_conversations WHERE id = ?').run(String(id)).changes;
      return Number(messages) + Number(conversation);
    });
    return { ok: true, id: String(id), removed: clear() };
  });

  /* ----------------------------------------------- domain: graph history / layouts */

  const graphHistoryAdd = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'history entry must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('history', `${input.action || ''}|${input.node_id || input.nodeId || ''}|${nowIso()}`);
    input.ts = input.ts || nowIso();
    input.origin = String(input.origin || 'user');
    input.actor = String(input.actor || 'user');
    input.detail = input.detail === undefined ? {} : input.detail;
    return upsert('pk_graph_history', input, ['id']);
  });

  const layoutSave = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'layout must be an object');
    const name = String(record.name || '');
    if (!name) return fail('missing-name', 'layout needs a name');
    let existing = normaliseRow(stmt('SELECT * FROM pk_graph_layouts WHERE name = ? LIMIT 1').get(name));
    if (existing) {
      const result = rawUpdate('pk_graph_layouts', existing.id, { positions: record.positions === undefined ? {} : record.positions });
      if (!result || result.ok === false) return result;
      return { ok: true, id: existing.id, layout: rawGet('pk_graph_layouts', existing.id) };
    }
    const result = rawInsert('pk_graph_layouts', {
      id: record.id ? String(record.id) : newId('layout', name),
      name,
      positions: record.positions === undefined ? {} : record.positions
    });
    if (!result || result.ok === false) return result;
    return { ok: true, id: result.id, layout: rawGet('pk_graph_layouts', result.id) };
  });

  /* -------------------------------------------------------------- domain: jobs */

  const jobsEnqueue = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'job must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('job', String(input.kind || 'generic'));
    input.kind = String(input.kind || 'generic');
    input.state = String(input.state || 'queued');
    input.payload = input.payload === undefined ? {} : input.payload;
    const result = rawInsert('pk_jobs', input);
    if (!result || result.ok === false) return result;
    return { ok: true, id: result.id, job: rawGet('pk_jobs', result.id) };
  });

  const jobsNext = guard((kind) => {
    // Claim inside one transaction: two drainers can never receive the same job.
    const claim = db.transaction(() => {
      const row = kind
        ? stmt("SELECT * FROM pk_jobs WHERE state IN ('queued','pending') AND kind = ? ORDER BY created_at ASC, rowid ASC LIMIT 1").get(String(kind))
        : stmt("SELECT * FROM pk_jobs WHERE state IN ('queued','pending') ORDER BY created_at ASC, rowid ASC LIMIT 1").get();
      if (!row) return null;
      stmt("UPDATE pk_jobs SET state = 'running', updated_at = ? WHERE id = ?").run(nowIso(), row.id);
      return normaliseRow(stmt('SELECT * FROM pk_jobs WHERE id = ?').get(row.id));
    });
    return claim();
  });

  const jobsComplete = guard((id, result) => {
    const info = stmt("UPDATE pk_jobs SET state = 'completed', result = ?, updated_at = ? WHERE id = ?")
      .run(toJson(result === undefined ? null : result), nowIso(), String(id));
    if (!Number(info.changes)) return fail('not-found', `job not found: ${String(id)}`);
    return { ok: true, id: String(id), job: rawGet('pk_jobs', String(id)) };
  });

  const jobsFail = guard((id, error) => {
    const payload = { error: error && error.message ? String(error.message) : String(error === undefined ? 'failed' : error) };
    const info = stmt("UPDATE pk_jobs SET state = 'failed', result = ?, updated_at = ? WHERE id = ?")
      .run(toJson(payload), nowIso(), String(id));
    if (!Number(info.changes)) return fail('not-found', `job not found: ${String(id)}`);
    return { ok: true, id: String(id), job: rawGet('pk_jobs', String(id)) };
  });

  const jobsStatus = guard((id) => {
    if (id !== undefined && id !== null && id !== '') {
      const job = rawGet('pk_jobs', String(id));
      return job ? { ok: true, job } : fail('not-found', `job not found: ${String(id)}`);
    }
    const rows = stmt('SELECT state, COUNT(*) AS n FROM pk_jobs GROUP BY state').all();
    const counts = {};
    let total = 0;
    for (const row of rows) {
      counts[String(row.state)] = Number(row.n) || 0;
      total += Number(row.n) || 0;
    }
    return { ok: true, counts, total };
  });

  /* --------------------------------------------------------------- domain: audit */

  const auditAdd = guard((record) => {
    if (!isObject(record)) return fail('invalid-input', 'audit entry must be an object');
    const input = { ...record };
    input.id = input.id ? String(input.id) : newId('audit', `${input.action || ''}|${input.ref || ''}|${nowIso()}`);
    input.ts = input.ts || nowIso();
    input.actor = String(input.actor || 'user');
    input.detail = input.detail === undefined ? {} : input.detail;
    return upsert('pk_audit', input, ['id']);
  });

  /* ------------------------------------------------------------------- result */

  // NOTE: do NOT pass the facade through plain() — every member here is a
  // function and plain() would replace it with null. Each method's *return
  // value* is already sanitised by guard(); `db` is intentionally exposed for
  // engine composition inside the main process only, never sent over IPC.
  return {
    db,
    getState,
    setState,
    statePrefix,
    list,
    get,
    insert,
    update,
    remove,
    count,
    all,

    ideas: {
      list: (options) => list('pk_ideas', options),
      get: (id) => get('pk_ideas', id),
      save: ideaSave,
      remove: ideaRemove,
      connect: ideaConnect,
      connectionsFor: ideaConnectionsFor
    },
    profile: {
      get: profileGet,
      set: profileSet,
      list: (options) => list('pk_profile', options),
      signals: profileSignals,
      addSignal: profileAddSignal,
      setExcluded: profileSetExcluded
    },
    timeline: {
      list: (options) => list('pk_timeline_events', options),
      add: timelineAdd,
      point: timelinePoint
    },
    projects: {
      list: (options) => list('pk_projects', options),
      get: (id) => get('pk_projects', id),
      save: projectSave,
      remove: projectRemove,
      link: projectLink,
      refsFor: projectRefsFor
    },
    claims: {
      list: (options) => list('pk_claims', options),
      get: (id) => get('pk_claims', id),
      save: claimSave,
      evidenceFor: claimEvidenceFor,
      trace: claimTrace
    },
    recall: {
      list: (options) => list('pk_recall', options),
      save: recallSave,
      decide: recallDecide,
      settings: recallSettings
    },
    gaps: {
      list: (options) => list('pk_gaps', options),
      save: gapSave,
      clear: gapClear
    },
    connections: {
      list: (options) => list('pk_connections', options),
      save: connectionSave,
      clear: connectionClear
    },
    assistant: {
      conversations: assistantConversations,
      messages: assistantMessages,
      saveConversation: assistantSaveConversation,
      appendMessage: assistantAppendMessage,
      clearConversation: assistantClearConversation
    },
    graphHistory: {
      list: (options) => list('pk_graph_history', options),
      add: graphHistoryAdd
    },
    layouts: {
      list: (options) => list('pk_graph_layouts', options),
      save: layoutSave
    },
    jobs: {
      enqueue: jobsEnqueue,
      next: jobsNext,
      complete: jobsComplete,
      fail: jobsFail,
      status: jobsStatus
    },
    audit: {
      add: auditAdd,
      list: (options) => list('pk_audit', options)
    }
  };
}

module.exports = { createPkStore };
