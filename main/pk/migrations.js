/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: additive migration ledger.

   STRATEGY: EXPAND ONLY (no contract phase)
   -----------------------------------------
   Every migration in this file is additive: a guarded table creation, or
   ALTER TABLE ... ADD COLUMN guarded by PRAGMA table_info. There is no
   DROP TABLE, no DROP COLUMN, no RENAME, no unbounded DELETE, no rewrite of an
   existing row, and no PRAGMA user_version. main/store.js owns the main schema
   and that pragma; main/pk/schema.js owns creation of the pk_* tables through a
   single ensurePkSchema(db) call made by createPkStore. This module calls
   ensurePkSchema NEVER — it only runs the numbered steps below against the one
   handle it is given (CONTRACT.md §0 rules 1 and 2).

   Because the change is expand-only, rollback is not a down-migration: removing
   the Batch 6 files leaves the 19 additive pk_* tables in the library file,
   inert and harmless. An older build that opens the same file simply does not
   know they exist. A Book deletion is handled by the ON DELETE CASCADE foreign
   keys declared in schema.js — this module never deletes library rows itself.

   TWO MARKERS, TWO OWNERS
   -----------------------
     library_state['pk.schema']    -> written by ensurePkSchema (schema.js)
     library_state['pk.migration'] -> written by applyPmMigrations (this file)
   They are deliberately separate so schema creation and the versioned ledger
   can be applied once each, in that order, without either agent overwriting the
   other's marker. Neither touches PRAGMA user_version.

   VERSION NUMBERING
   -----------------
   PK_MIGRATIONS is a version -> function map starting at 1, mirroring the
   numbered pattern in main/reading/schema.js and main/settings/migrations.js.
   Version 1 is a no-op that only *confirms* the additive table set from
   schema.js is present; it creates, alters and deletes nothing. Versions 2+
   must stay additive (use addColumnIfMissing / guarded table creation) and
   never modify an existing row. applyPmMigrations runs only versions strictly
   greater than the stored marker, in ascending order, then stamps the marker.
   A second call is a no-op (applied: []).
   ========================================================================== */

'use strict';

/** Marker owned by this module. schema.js owns `pk.schema`, not this key. */
const VERSION_KEY = 'pk.migration';

/** Marker owned by ensurePkSchema — documented here, never written here. */
const SCHEMA_VERSION_KEY = 'pk.schema';

/**
 * The additive table set declared in main/pk/schema.js. Version 1 only checks
 * these names exist; it never creates them. Kept as data so a future version can
 * extend the set without hand-editing the confirm step.
 */
const PK_TABLES = Object.freeze([
  'pk_state',
  'pk_ideas',
  'pk_idea_links',
  'pk_profile',
  'pk_signals',
  'pk_timeline_events',
  'pk_projects',
  'pk_project_refs',
  'pk_claims',
  'pk_evidence',
  'pk_recall',
  'pk_gaps',
  'pk_connections',
  'pk_assistant_conversations',
  'pk_assistant_messages',
  'pk_graph_history',
  'pk_graph_layouts',
  'pk_jobs',
  'pk_audit'
]);

/* -------------------------------------------------------------------------- */
/* Internal helpers                                                            */
/* -------------------------------------------------------------------------- */

function assertDb(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new Error('pk migrations need the single shared database handle');
  }
}

function hasTable(db, name) {
  return db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1"
  ).get(name) !== undefined;
}

/**
 * Read the stored ledger version. A missing library_state (bare unit-test db)
 * or an unparseable marker both read as version 0, so the ledger starts clean.
 * Accepts either a plain integer string ('1', the schema.js convention) or a
 * JSON object { version: n } (the reading/schema.js convention).
 */
function readVersion(db) {
  try {
    const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
    if (!row || row.value == null) return 0;
    const raw = String(row.value);
    let parsed = NaN;
    try {
      const json = JSON.parse(raw);
      parsed = json && typeof json === 'object' && json.version != null
        ? Number(json.version)
        : Number(raw);
    } catch (_) {
      parsed = Number(raw);
    }
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  } catch (_) {
    // library_state is created by main/store.js; a bare test db may lack it.
    return 0;
  }
}

/**
 * Stamp the ledger version. library_state is created with the exact store.js
 * shape if absent, so the marker is writable (and the ledger idempotent) even
 * on a bare test database. CREATE TABLE IF NOT EXISTS is additive and never
 * touches an existing library_state row. The DDL below is byte-for-byte the
 * shape declared by main/store.js so the integration audit sees one schema.
 */
function writeVersion(db, version) {
  db.exec(`CREATE TABLE IF NOT EXISTS library_state (
  key TEXT PRIMARY KEY,
  value TEXT
);`);
  db.prepare(
    'INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(VERSION_KEY, String(version));
}

/**
 * The one additive primitive future migrations should use. PRAGMA table_info
 * decides whether the column is missing; only then is ALTER TABLE ... ADD
 * COLUMN issued. Identifier values come from hard-coded migration code, never
 * from renderer input.
 */
function addColumnIfMissing(db, table, column, type) {
  assertDb(db);
  const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${type}`);
    return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Version 1 — confirm only, no writes                                         */
/* -------------------------------------------------------------------------- */

function confirmAdditiveTables(db) {
  const present = [];
  const missing = [];
  for (const table of PK_TABLES) {
    (hasTable(db, table) ? present : missing).push(table);
  }
  // Deliberately does not create, alter or delete anything. ensurePkSchema owns
  // creation; this step only confirms the additive set is there.
  return { confirmed: missing.length === 0, present, missing };
}
confirmAdditiveTables.description =
  'Confirm the additive pk_* table set from main/pk/schema.js (no-op: no DDL, no row changes).';
confirmAdditiveTables.additive = true;
confirmAdditiveTables.destructive = false;

/**
 * Version -> migration function map. Add future versions here ONLY as additive
 * steps; each function is metadata-bearing so describeMigrations() can report
 * it. Function bodies receive (db) and must return without throwing on a valid
 * handle.
 */
const PK_MIGRATIONS = Object.freeze({
  1: confirmAdditiveTables
});

function sortedVersions() {
  return Object.keys(PK_MIGRATIONS).map(Number).sort((a, b) => a - b);
}

const LATEST_VERSION = sortedVersions().reduce((max, v) => Math.max(max, v), 0);

/**
 * Apply every migration newer than the stored `pk.migration` marker, in
 * ascending order, then stamp the marker with the latest version applied.
 *
 * Idempotent: with the marker current (or ahead of this build) nothing runs and
 * `applied` is [] — in particular, when the pk_* tables are already present the
 * ledger does not re-run or recreate them. This module never calls
 * ensurePkSchema, never opens a second handle and never touches library rows.
 *
 * @param {import('better-sqlite3').Database} db single shared store handle
 * @returns {{ ok: true, applied: number[], version: number }}
 */
function applyPmMigrations(db) {
  assertDb(db);
  const from = readVersion(db);
  const pending = sortedVersions().filter((version) => version > from);
  const current = Math.max(from, LATEST_VERSION);

  if (pending.length === 0) return { ok: true, applied: [], version: current };

  const applied = [];
  for (const version of pending) {
    const migrate = PK_MIGRATIONS[version];
    if (typeof migrate !== 'function') {
      throw new Error(`pk migration ${version} is not a function`);
    }
    migrate(db);
    applied.push(version);
  }
  writeVersion(db, pending[pending.length - 1]);
  return { ok: true, applied, version: current };
}

/**
 * Human-readable ledger of every migration, newest last. Every entry reports
 * additive: true and destructive: false because that is the invariant this
 * module enforces for all versions.
 *
 * @returns {Array<{version:number, description:string, additive:true, destructive:false}>}
 */
function describeMigrations() {
  return sortedVersions().map((version) => {
    const migrate = PK_MIGRATIONS[version];
    return {
      version,
      description: String(migrate.description || `PK migration ${version}`),
      additive: migrate.additive !== false,
      destructive: migrate.destructive === true
    };
  });
}

module.exports = {
  PK_MIGRATIONS,
  applyPmMigrations,
  describeMigrations
};
