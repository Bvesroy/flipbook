'use strict';

// Batch 4 Book Intelligence backup/restore.
//
// Additive and merge-only by construction: the only SQL this module emits is
// SELECT against bi_* tables, INSERT OR IGNORE into id-bearing bi_* tables and
// upsert into the three keyed bi_* tables. The `books` table (and every other
// pre-existing Flipbook table) is never referenced, read or written.
//
// The export is a plain JSON object so it can cross IPC unchanged:
//   { format, version, exportedAt, counts, rows }
// Rows are pulled one table at a time with better-sqlite3's cursor API
// (Statement.iterate) rather than concatenating one giant string.

const { ensureBookIntelSchema, VERSION } = require('./schema');

const FORMAT = 'FLIPBOOK_BOOKINTEL';
const BLOB_MARKER = '$blob';

// Full list of data tables. bi_passages_fts is deliberately excluded: it is a
// derived FTS5 virtual table over bi_passages, is absent on sqlite builds
// without FTS5, and is rebuilt from the restored rows by ensureBookIntelSchema.
const TABLES = Object.freeze([
  'bi_documents',
  'bi_metadata_sources',
  'bi_relations',
  'bi_book_dna',
  'bi_structure_nodes',
  'bi_passages',
  'bi_figures',
  'bi_equations',
  'bi_citations',
  'bi_citation_edges',
  'bi_reading_events',
  'bi_comparisons',
  'bi_jobs',
  'bi_cache',
  'bi_settings',
  'bi_meta',
  'bi_evidence'
]);

// Keyed tables use ON CONFLICT(key) DO UPDATE. Everything else is id-bearing
// (INTEGER PRIMARY KEY AUTOINCREMENT) and uses INSERT OR IGNORE.
const KEYED_TABLES = Object.freeze(['bi_settings', 'bi_cache', 'bi_meta']);

function quote(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function isBiTable(name) {
  return TABLES.indexOf(name) !== -1;
}

/**
 * Non-throwing payload validation. Import calls this before any write.
 * @param {*} payload
 * @param {number} [expectedVersion]
 * @returns {{valid: boolean, error?: string}}
 */
function validateBackupPayload(payload, expectedVersion = VERSION) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, error: 'BookIntel backup payload must be a JSON object' };
  }
  if (payload.version == null || !Number.isFinite(Number(payload.version))) {
    return { valid: false, error: 'BookIntel backup payload is missing a numeric version' };
  }
  if (Number(payload.version) !== Number(expectedVersion)) {
    return {
      valid: false,
      error: `BookIntel backup version ${payload.version} does not match supported version ${expectedVersion}`
    };
  }
  if (payload.format && payload.format !== FORMAT) {
    return { valid: false, error: `Unknown BookIntel backup format "${payload.format}"` };
  }
  if (!payload.rows || typeof payload.rows !== 'object' || Array.isArray(payload.rows)) {
    return { valid: false, error: 'BookIntel backup payload is missing a rows object' };
  }
  return { valid: true };
}

/**
 * BookIntel backup service.
 * @param {object} [params]
 * @param {object} [params.store] BookIntel store (its `db` is used when db is omitted)
 * @param {object} [params.db] better-sqlite3 connection
 * @param {function} [params.now] clock injection for exportedAt
 */
function createBookIntelBackup({ store, db, now } = {}) {
  const database = db || (store && store.db);
  if (!database) throw new Error('createBookIntelBackup needs a database (or a store with a db)');
  const clock = typeof now === 'function' ? now : () => new Date();
  const columnCache = new Map();
  let schemaEnsured = false;

  function ensureSchema() {
    if (schemaEnsured) return;
    schemaEnsured = true;
    try { ensureBookIntelSchema(database); } catch (_) { /* a shared store already did this */ }
  }

  function columns(table) {
    if (!isBiTable(table)) throw new Error(`refusing to access non-BookIntel table: ${table}`);
    let cols = columnCache.get(table);
    if (!cols) {
      ensureSchema();
      cols = database.prepare(`PRAGMA table_info(${quote(table)})`).all()
        .map((info) => info.name)
        .filter(Boolean);
      columnCache.set(table, cols);
    }
    return cols;
  }

  function encodeValue(value) {
    return Buffer.isBuffer(value) ? { [BLOB_MARKER]: value.toString('base64') } : value;
  }

  function decodeValue(value) {
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        typeof value[BLOB_MARKER] === 'string') {
      return Buffer.from(value[BLOB_MARKER], 'base64');
    }
    return value;
  }

  function encodeRow(row) {
    const out = {};
    for (const key of Object.keys(row)) out[key] = encodeValue(row[key]);
    return out;
  }

  function decodeRow(row) {
    const out = {};
    for (const key of Object.keys(row)) out[key] = decodeValue(row[key]);
    return out;
  }

  function readTable(table, onRow) {
    const stmt = database.prepare(`SELECT * FROM ${quote(table)}`);
    const iterator = typeof stmt.iterate === 'function' ? stmt.iterate() : stmt.all();
    const rows = [];
    for (const raw of iterator) {
      const row = encodeRow(raw);
      rows.push(row);
      if (typeof onRow === 'function') onRow(table, row);
    }
    return rows;
  }

  /**
   * Export every bi_* data table. Callers that cannot hold the whole object in
   * memory can pass onTable/onRow hooks (and optionally a `tables` subset) to
   * drain one table at a time; the returned object still contains all rows by
   * default so IPC callers get a single cloneable value.
   * @param {object} [options]
   * @param {string[]} [options.tables] subset of TABLES to export
   * @param {function} [options.onRow] called as (table, row)
   * @param {function} [options.onTable] called as (table, rows, count)
   * @returns {object} { format, version, exportedAt, counts, rows }
   */
  function exportData(options = {}) {
    const wanted = Array.isArray(options.tables)
      ? TABLES.filter((name) => options.tables.indexOf(name) !== -1)
      : TABLES;
    const onRow = typeof options.onRow === 'function' ? options.onRow : null;
    const onTable = typeof options.onTable === 'function' ? options.onTable : null;
    const rows = {};
    const counts = {};

    for (const table of wanted) {
      const tableRows = readTable(table, onRow);
      rows[table] = tableRows;
      counts[table] = tableRows.length;
      if (onTable) onTable(table, tableRows, counts[table]);
    }

    return { format: FORMAT, version: VERSION, exportedAt: clock().toISOString(), counts, rows };
  }

  /**
   * Additive import. Existing rows are never deleted or overwritten in the
   * id-bearing tables (INSERT OR IGNORE); keyed config tables are upserted.
   * @param {object} payload result of exportData()
   * @returns {object} { ok, error, version, expectedVersion, tables, totals, unknownTables }
   */
  function importData(payload) {
    const check = validateBackupPayload(payload, VERSION);
    if (!check.valid) {
      return {
        ok: false,
        error: check.error,
        version: payload && payload.version != null ? Number(payload.version) : null,
        expectedVersion: VERSION,
        exportedAt: null,
        tables: {},
        totals: { rows: 0, inserted: 0, ignored: 0, errors: 0 },
        unknownTables: []
      };
    }

    const tables = {};
    const totals = { rows: 0, inserted: 0, ignored: 0, errors: 0 };
    const unknownTables = [];

    const run = () => {
      for (const name of Object.keys(payload.rows)) {
        if (!isBiTable(name)) {
          unknownTables.push(name);
          continue;
        }
        const incoming = Array.isArray(payload.rows[name]) ? payload.rows[name] : [];
        const allowed = new Set(columns(name));
        const keyed = KEYED_TABLES.indexOf(name) !== -1;
        const stat = { rows: incoming.length, inserted: 0, ignored: 0, errors: 0 };

        for (const raw of incoming) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            stat.errors++;
            continue;
          }
          try {
            const row = decodeRow(raw);
            const present = Object.keys(row).filter((key) => allowed.has(key));
            if (!present.length) {
              stat.errors++;
              continue;
            }
            const params = present.map((key) => row[key]);
            const colsSql = present.map(quote).join(', ');
            const valuesSql = present.map(() => '?').join(', ');
            let sql;
            if (keyed) {
              if (row.key == null) {
                stat.ignored++;
                continue;
              }
              const rest = present.filter((key) => key !== 'key');
              const conflict = rest.length
                ? `ON CONFLICT(${quote('key')}) DO UPDATE SET ` +
                  rest.map((key) => `${quote(key)} = excluded.${quote(key)}`).join(', ')
                : `ON CONFLICT(${quote('key')}) DO NOTHING`;
              sql = `INSERT INTO ${quote(name)} (${colsSql}) VALUES (${valuesSql}) ${conflict}`;
            } else {
              sql = `INSERT OR IGNORE INTO ${quote(name)} (${colsSql}) VALUES (${valuesSql})`;
            }
            const info = database.prepare(sql).run(...params);
            if (info && info.changes > 0) stat.inserted++;
            else stat.ignored++;
          } catch (_) {
            stat.errors++;
          }
        }

        tables[name] = stat;
        totals.rows += stat.rows;
        totals.inserted += stat.inserted;
        totals.ignored += stat.ignored;
        totals.errors += stat.errors;
      }
    };

    try {
      if (store && typeof store.tx === 'function') store.tx(run);
      else database.transaction(run)();
    } catch (err) {
      return {
        ok: false,
        error: (err && err.message) ? err.message : String(err),
        version: Number(payload.version),
        expectedVersion: VERSION,
        exportedAt: payload.exportedAt || null,
        tables,
        totals,
        unknownTables
      };
    }

    return {
      ok: true,
      error: null,
      version: Number(payload.version),
      expectedVersion: VERSION,
      exportedAt: payload.exportedAt || null,
      tables,
      totals,
      unknownTables
    };
  }

  return { exportData, importData, validatePayload: (payload) => validateBackupPayload(payload, VERSION) };
}

module.exports = {
  createBookIntelBackup,
  validateBackupPayload,
  TABLES,
  KEYED_TABLES,
  FORMAT,
  VERSION
};
