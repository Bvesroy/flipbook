// test/integration-seams.test.js
// The seams between features, asserted rather than assumed.
//
// Each feature is internally consistent and has its own tests. The failures
// that integration produces are different in kind: two tables for one concern,
// a channel the renderer calls that nothing answers, a second name for a node
// the graph already has. Those are invisible to a feature's own suite and only
// appear when you read the tree as one product.
//
// This suite reads the source, so it fails the moment a seam regresses, in the
// same run as everything else. It asserts only invariants that hold for the
// whole product, never the shape of one feature.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { audit } = require('../tools/integration-audit.js');

const report = audit();

// ------------------------------ document identity --------------------------

test('seam: one document table, and it is books', () => {
  assert.deepEqual(
    report.documentTables,
    ['books'],
    'an owned document is a row in books; a second document table splits identity',
  );
});

test('seam: a required book reference is a foreign key', () => {
  // A nullable book_id is an optional link: orphaning it yields NULL, which
  // every reader already handles. A NOT NULL one that is not a foreign key can
  // leave a row pointing at a document that no longer exists.
  assert.deepEqual(
    report.unkeyedBookIds.map((u) => `${u.table} (${u.file}:${u.line})`),
    [],
    'a required book_id must declare REFERENCES books(id) so deleting a book cannot orphan it',
  );
});

// ------------------------------ reading activity ---------------------------

test('seam: one store is authoritative for a reading duration, and it is declared', () => {
  // Legacy activity tables cannot be deleted — a library that predates the
  // tracker still has to be restorable — so "exactly one activity table" is the
  // wrong invariant. The one that holds is that a duration has exactly one
  // provenance, declared in code where analytics can find it.
  assert.ok(
    report.activityProvenance.authority,
    'no ANALYTICS_AUTHORITY declaration: analytics cannot tell a measured duration from an estimate',
  );
});

test('seam: analytics never derive reading time from navigation', () => {
  // `page_visits` records workspace navigation. Counting it as reading time is
  // how a fast scroll through 200 pages becomes "3 hours of study".
  assert.deepEqual(
    report.activityProvenance.pageVisitsInAnalytics.map((p) => `${p.file}:${p.line}`),
    [],
    'page_visits is navigation, not duration',
  );
});

test('seam: a legacy reading-history read is labelled as an estimate', () => {
  assert.deepEqual(
    report.activityProvenance.unlabelledLegacyReads.map((p) => `${p.file}:${p.line}`),
    [],
    'an unlabelled legacy read can be summed into a measured total',
  );
});

// ------------------------------ IPC surface -------------------------------

test('seam: every channel preload exposes is answered by main', () => {
  assert.deepEqual(
    report.ipc.unhandled,
    [],
    'a channel with no handler rejects at runtime, which surfaces as a dead button',
  );
});

test('seam: no channel is registered by two modules', () => {
  assert.deepEqual(
    report.ipc.duplicates.map((d) => d.channel),
    [],
    'two registrations of one channel is last-require-wins, and Electron rejects the second',
  );
});

test('seam: a module that registers IPC is reachable from the entry point', () => {
  assert.deepEqual(
    report.reachability.dead.map((d) => d.file),
    [],
    'an unwired module is a feature that ships as files and not as behaviour',
  );
});

// ------------------------------ graph ------------------------------------

test('seam: the graph uses one prefix per node type', () => {
  assert.deepEqual(
    report.offContractKeys,
    [],
    'two prefixes for one node type create two nodes for one document',
  );
});

test('seam: every edge table can distinguish a fact from an inference', () => {
  const blind = report.edges.filter((e) => !e.hasKind);
  assert.deepEqual(blind.map((e) => e.table), [], 'an edge without a kind asserts a citation it may not have');
});

// ------------------------------ migrations -------------------------------

test('seam: no migration is destructive or versioned outside library_state', () => {
  assert.deepEqual(
    report.migrations.map((m) => `${m.file}:${m.line} ${m.why}`),
    [],
    'existing libraries must upgrade in place',
  );
});

// ------------------------------ indexing ---------------------------------

test('seam: extracted page text has one writer', () => {
  const split = Object.entries(report.textWriters).filter(([, writers]) => writers.length > 1);
  assert.deepEqual(split.map(([t]) => t), [], 'two writers for one text store produce rows that disagree');
});

// ------------------------------ repository hygiene -----------------------

test('seam: no dead duplicate of a live module sits in the repository root', () => {
  assert.deepEqual(
    report.staleRootFiles.map((f) => f.file),
    [],
    'a stale copy on no code path is read by reviewers and packaged by the builder',
  );
});
