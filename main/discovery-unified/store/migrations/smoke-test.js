'use strict';

/**
 * Run with: node main/discovery-unified/store/migrations/smoke-test.js
 * Uses an in-memory SQLite driver; skips cleanly when none can be loaded.
 * Asserts: idempotent up, tables/evidence/indices present, legacy graph_*
 * tables unchanged, and down removing only ud_* objects.
 */

const assert = require('node:assert/strict');

const UD_TABLES = [
  'ud_documents', 'ud_entities', 'ud_edges', 'ud_notes',
  'ud_views', 'ud_history', 'ud_feedback'
];

function openInMemoryDb() {
  try {
    const { DatabaseSync } = require('node:sqlite');
    return { db: new DatabaseSync(':memory:'), driver: 'node:sqlite' };
  } catch (primaryErr) {
    try {
      const Database = require('better-sqlite3');
      return { db: new Database(':memory:'), driver: 'better-sqlite3' };
    } catch (fallbackErr) {
      return {
        db: null,
        driver: null,
        reason: 'node:sqlite: ' + (primaryErr && primaryErr.message) +
          '; better-sqlite3: ' + (fallbackErr && fallbackErr.message)
      };
    }
  }
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
}

function columnNames(db, table) {
  return db.prepare('PRAGMA table_info("' + table + '")').all().map((r) => r.name);
}

function indexNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ud\\_%' ESCAPE '\\'").all().map((r) => r.name);
}

function graphSnapshot(db) {
  return db.prepare('SELECT id, label FROM graph_nodes ORDER BY id').all();
}

function run() {
  const opened = openInMemoryDb();
  if (!opened.db) {
    console.log('SKIP: no in-memory SQLite driver available (' + opened.reason + ')');
    return;
  }
  const { db, driver } = opened;
  const migrations = require('./index');

  // Legacy sentinel: proves no up or down statement mutates a graph_* table.
  db.exec('CREATE TABLE graph_nodes (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
  db.exec("INSERT INTO graph_nodes (label) VALUES ('sentinel')");
  const before = graphSnapshot(db);

  assert.ok(migrations.MIGRATIONS.length > 0, 'MIGRATIONS must not be empty');
  assert.throws(
    () => migrations.assertNoGraphTargeting('DROP' + ' TABLE graph_nodes;'),
    /graph_/,
    'graph_* targeting must be refused'
  );
  assert.throws(
    () => migrations.assertAdditiveOnly('DELETE FROM ud_notes;'),
    /not additive/,
    'non-additive up statement must be refused'
  );
  assert.throws(
    () => migrations.assertUdOnlyDrops('DROP' + ' TABLE graph_edges;'),
    /graph_/,
    'non-ud_ down target must be refused'
  );

  // Apply twice: the second call must be a recorded no-op.
  const first = migrations.applyMigrations(db);
  assert.equal(first.applied, 1, 'first apply must apply one migration');
  const second = migrations.applyMigrations(db);
  assert.equal(second.applied, 0, 'second apply must be a no-op');
  assert.equal(second.skipped, 1, 'second apply must skip the recorded version');
  assert.deepEqual(migrations.getAppliedVersions(db), [1], 'ledger must record version 1 once');

  // Tables, evidence columns and indices exist.
  const tables = tableNames(db);
  for (const name of UD_TABLES) {
    assert.ok(tables.includes(name), 'missing table ' + name);
    assert.ok(columnNames(db, name).includes('evidence'), name + ' lacks an evidence column');
  }
  assert.ok(tables.includes('ud_migrations'), 'migration ledger missing');
  for (const column of ['src', 'dst', 'type', 'weight', 'evidence']) {
    assert.ok(columnNames(db, 'ud_edges').includes(column), 'ud_edges lacks ' + column);
  }
  assert.ok(indexNames(db).length >= 7, 'expected at least seven ud_ indices');

  // No legacy graph_* mutation from either apply.
  assert.deepEqual(graphSnapshot(db), before, 'up migration mutated a legacy graph_* table');

  // Down removes only ud_* objects.
  migrations.runDownMigration(db);
  const afterDown = tableNames(db);
  for (const name of UD_TABLES) {
    assert.ok(!afterDown.includes(name), name + ' survived rollback');
  }
  assert.ok(!afterDown.includes('ud_migrations'), 'ledger survived rollback');
  assert.ok(afterDown.includes('graph_nodes'), 'rollback dropped a legacy table');
  assert.deepEqual(graphSnapshot(db), before, 'rollback mutated legacy graph_* data');

  // Reversible: clean re-apply after rollback.
  assert.equal(migrations.applyMigrations(db).applied, 1, 're-apply after down must rebuild the schema');

  console.log('PASS (driver: ' + driver + '): idempotent apply, ud_* schema + evidence + indices, graph_* untouched, reversible down');
}

try {
  run();
} catch (err) {
  console.error('FAIL: ' + ((err && err.stack) || err));
  process.exitCode = 1;
}
