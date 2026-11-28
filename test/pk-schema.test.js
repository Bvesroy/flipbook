const {test} = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.join(__dirname, '..');
const Database = require('better-sqlite3');
const {ensurePkSchema} = require(path.join(ROOT, 'main', 'pk', 'schema.js'));

function freshDb(t) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE library_state(key TEXT PRIMARY KEY, value TEXT)');
  db.exec('CREATE TABLE books(id TEXT PRIMARY KEY, title TEXT)');
  t.after(() => db.close());
  return db;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('ensurePkSchema is idempotent and versioned', () => {
  const db = freshDb(test);
  const first = ensurePkSchema(db);
  assert.ok(first && typeof first === 'object', 'first result must be an object');
  assert.equal(first.version, 1, 'version must be 1');
  assert.equal(first.fresh, true, 'first call must be fresh');
  const second = ensurePkSchema(db);
  assert.equal(second.version, 1, 'version must stay 1');
  assert.equal(second.fresh, false, 'second call must not be fresh');
});

test('schema creates 19 pk_ tables and records version in library_state', () => {
  const db = freshDb(test);
  ensurePkSchema(db);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'pk_%'").all().map(r => r.name);
  assert.equal(tables.length, 19, `expected 19 pk_ tables, got ${tables.length}: ${tables.join(', ')}`);
  const row = db.prepare("SELECT value FROM library_state WHERE key='pk.schema'").get();
  assert.ok(row, 'pk.schema row missing');
  assert.equal(row.value, '1', 'pk.schema must be "1"');
});

test('all pk_ tables use CREATE TABLE IF NOT EXISTS', () => {
  // SQLite rewrites stored sqlite_master.sql and drops "IF NOT EXISTS", so the
  // guarded form must be asserted against the exported DDL string instead.
  const { DDL } = require(path.join(ROOT, 'main', 'pk', 'schema.js'));
  const declarations = [...DDL.matchAll(/CREATE\s+TABLE\s+(.*?)\s*\(/gi)];
  assert.ok(declarations.length >= 19, `expected >=19 table declarations, got ${declarations.length}`);
  for (const match of declarations) {
    assert.match(match[0], /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i, `${match[1]} DDL lacks IF NOT EXISTS`);
  }
});

test('link/edge tables declare kind TEXT, strength REAL, evidence TEXT', () => {
  const db = freshDb(test);
  ensurePkSchema(db);
  const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'pk_%'").all();
  const targets = rows.filter(r => /(_links|_edges)$/.test(r.name));
  assert.ok(targets.length > 0, 'no link/edge tables found');
  for (const r of targets) {
    assert.match(r.sql, /kind\s+TEXT/i, `${r.name} missing kind TEXT`);
    assert.match(r.sql, /strength\s+REAL/i, `${r.name} missing strength REAL`);
    assert.match(r.sql, /evidence\s+TEXT/i, `${r.name} missing evidence TEXT`);
  }
});

test('schema source has no destructive DDL or user_version writes', () => {
  const src = stripComments(fs.readFileSync(path.join(ROOT, 'main', 'pk', 'schema.js'), 'utf8'));
  assert.doesNotMatch(src, /DROP\s+TABLE/i, 'DROP TABLE found in schema.js');
  assert.doesNotMatch(src, /DROP\s+COLUMN/i, 'DROP COLUMN found in schema.js');
  assert.doesNotMatch(src, /PRAGMA\s+user_version/i, 'PRAGMA user_version found in schema.js');
});
