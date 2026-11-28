'use strict';

/**
 * Migration runner for the additive unified discovery schema.
 *
 * Invariants:
 *  - SQL lives in the sibling .sql files (single source of truth).
 *  - Up migrations are purely additive and ud_-scoped; the down migration
 *    drops ud_* objects only. A statement naming a legacy graph_* object is
 *    refused before any SQL is executed.
 *  - `applyMigrations(db)` is idempotent: applied versions are recorded in
 *    ud_migrations and skipped on subsequent calls. Each application runs in
 *    one transaction (better-sqlite3 transaction or manual BEGIN/COMMIT).
 *  - `db` is injected; this module opens no file and requires no native
 *    driver (works with better-sqlite3, node:sqlite DatabaseSync or a mock
 *    exposing exec()/prepare()).
 */

const fs = require('node:fs');
const path = require('node:path');

const UP_FILES = Object.freeze([
  { version: 1, name: 'create_unified_discovery', file: '001_create_unified_discovery.sql' }
]);
const DOWN_FILE = '002_create_unified_discovery.down.sql';

function readSql(file) {
  return fs.readFileSync(path.join(__dirname, file), 'utf8');
}

const MIGRATIONS = Object.freeze(
  UP_FILES.map((m) => Object.freeze({ version: m.version, name: m.name, sql: readSql(m.file) }))
);

const DOWN_SQL = readSql(DOWN_FILE);

/** Strip comments and single-quoted literals; keep double-quoted identifiers
 *  so a quoted legacy name is still caught. */
function scrub(sql) {
  return String(sql)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

/** Refuse any statement that names a legacy graph_* object. */
function assertNoGraphTargeting(sql) {
  const clean = scrub(sql);
  for (const statement of clean.split(';')) {
    const match = statement.match(/\bgraph_[A-Za-z0-9_]*\b/i);
    if (match) throw new Error('migration statement targets a legacy graph_* object: ' + match[0]);
  }
  return true;
}

const NON_ADDITIVE = ['DROP', 'DELETE', 'ALTER', 'TRUNCATE', 'UPDATE', 'INSERT', 'REPLACE', 'VACUUM'];

/** Up migrations may only create new ud_-prefixed objects. */
function assertAdditiveOnly(sql) {
  const clean = scrub(sql);
  for (const token of NON_ADDITIVE) {
    if (new RegExp('\\b' + token + '\\b', 'i').test(clean)) {
      throw new Error('up migration is not additive: ' + token);
    }
  }
  const created = clean.match(/CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|VIEW|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi) || [];
  for (const entry of created) {
    const name = entry.trim().split(/\s+/).pop();
    if (!/^ud_/i.test(name)) throw new Error('migration object is not ud_-prefixed: ' + name);
  }
  return true;
}

/** Down migrations may only drop ud_-prefixed objects. */
function assertUdOnlyDrops(sql) {
  const clean = scrub(sql);
  assertNoGraphTargeting(clean);
  for (const statement of clean.split(';')) {
    const trimmed = statement.trim();
    if (trimmed === '') continue;
    const match = trimmed.match(/^DROP\s+(?:TABLE|INDEX|VIEW|TRIGGER)\s+(?:IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/i);
    if (!match) throw new Error('down migration contains a non-DROP statement: ' + trimmed.slice(0, 60));
    if (!/^ud_/i.test(match[1])) throw new Error('down migration targets a non-ud_ object: ' + match[1]);
  }
  return true;
}

function inTransaction(db, fn) {
  if (typeof db.transaction === 'function') return db.transaction(fn)();
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (ignored) { /* preserve original error */ }
    throw err;
  }
}

function ensureLedger(db) {
  db.exec('CREATE TABLE IF NOT EXISTS ud_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
}

function getAppliedVersions(db) {
  const rows = db.prepare('SELECT version FROM ud_migrations ORDER BY version').all() || [];
  return rows.map((row) => Number(row.version));
}

/**
 * Apply every not-yet-recorded up migration, transactionally and idempotently.
 * @returns {{applied: number, skipped: number, versions: number[], ledger: number[]}}
 */
function applyMigrations(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new TypeError('applyMigrations: db must expose exec() and prepare()');
  }
  ensureLedger(db);
  const recorded = new Set(getAppliedVersions(db));
  let applied = 0;
  let skipped = 0;
  for (const migration of MIGRATIONS) {
    if (recorded.has(migration.version)) {
      skipped += 1;
      continue;
    }
    assertNoGraphTargeting(migration.sql);
    assertAdditiveOnly(migration.sql);
    inTransaction(db, () => {
      db.exec(migration.sql);
      db.prepare('INSERT INTO ud_migrations (version, name) VALUES (?, ?)')
        .run(migration.version, migration.name);
    });
    applied += 1;
  }
  return {
    applied,
    skipped,
    versions: MIGRATIONS.map((m) => m.version),
    ledger: getAppliedVersions(db)
  };
}

/** Roll back the unified layer; drops ud_* objects only. */
function runDownMigration(db) {
  if (!db || typeof db.exec !== 'function') {
    throw new TypeError('runDownMigration: db must expose exec()');
  }
  assertUdOnlyDrops(DOWN_SQL);
  inTransaction(db, () => { db.exec(DOWN_SQL); });
  return { dropped: true };
}

module.exports = {
  MIGRATIONS,
  DOWN_SQL,
  applyMigrations,
  runDownMigration,
  getAppliedVersions,
  assertNoGraphTargeting,
  assertAdditiveOnly,
  assertUdOnlyDrops
};
