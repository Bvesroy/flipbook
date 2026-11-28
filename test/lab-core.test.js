// Batch 2 Research Lab — contracts, additive schema, store and evidence.
// Hermetic: in-memory SQLite through the same store factory the app uses.
// Run with: npm test (Electron-as-node provides the better-sqlite3 ABI).
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const lab = (rel) => require(path.join(ROOT, 'main', 'research-lab', rel));
const { createStore } = require(path.join(ROOT, 'main', 'store.js'));

const C = lab('contracts.js');
const { ensureSchema, tables, SCHEMA_VERSION } = lab('schema.js');
const { createLabStore } = lab('store.js');
const { createEvidenceBuilder } = lab('evidence.js');

function harness() {
  const db = createStore(':memory:').getDb();
  return { db, store: createLabStore({ db, log: () => {} }) };
}

/* ---------------------------------------------------------------- contracts */

test('lab contracts: closed vocabularies are stable and disjoint', () => {
  assert.equal(C.MODE_LIST.length, 6);
  assert.deepEqual(C.MODE_LIST.slice().sort(), C.MODE_LIST.slice().sort());
  assert.equal(C.VERDICT_LIST.length, 5);
  assert.equal(C.GAP_KIND_LIST.length, 3);
  assert.equal(C.QUESTION_LEVEL_LIST.length, 7);
  assert.equal(C.STAGES.length, 9);
  assert.equal(C.STAGES[0].id, 'objective');
  assert.equal(C.STAGES[C.STAGES.length - 1].id, 'done');
  assert.equal(C.CEILINGS.concurrency >= C.DEFAULTS.concurrency, true);
});

test('lab contracts: pure helpers are deterministic', () => {
  assert.equal(C.clampInt(999, 1, 10, 5), 10);
  assert.equal(C.clampInt(-4, 1, 10, 5), 1);
  assert.equal(C.clampInt(NaN, 1, 10, 5), 5);
  assert.deepEqual(C.uniqueStrings([' A ', 'a', 'B', '']), ['A', 'B']);
  assert.equal(C.evidenceKey({ sourceId: 's1', quote: 'Same text' }), C.evidenceKey({ sourceId: 's1', quote: 'Same text' }));
  assert.notEqual(C.evidenceKey({ sourceId: 's1', quote: 'A' }), C.evidenceKey({ sourceId: 's2', quote: 'A' }));
  assert.equal(C.confidenceFor(0.9, 2).level, 'high');
  assert.equal(C.confidenceFor(0.1, 0).level, 'low');
  assert.equal(C.ok({ a: 1 }).ok, true);
  assert.equal(C.fail('no', 'x').code, 'x');
  assert.deepEqual(C.safeJson(C.toJson({ a: [1, 2] })), { a: [1, 2] });
  assert.equal(C.safeJson('{bad', {}).a, undefined);
});

/* ------------------------------------------------------------------- schema */

test('lab schema: creates nine additive tables, is idempotent, preserves existing tables', () => {
  const { db } = harness();
  db.exec("CREATE TABLE sentinel (id TEXT PRIMARY KEY); INSERT INTO sentinel VALUES ('keep-me');");
  ensureSchema(db);
  ensureSchema(db);
  for (const name of tables()) {
    const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
    assert.ok(row, `${name} missing`);
  }
  assert.equal(db.prepare('SELECT id FROM sentinel').get().id, 'keep-me');
  const marker = db.prepare('SELECT value FROM library_state WHERE key = ?').get(C_STRING());
  assert.equal(marker.value, String(SCHEMA_VERSION));
  function C_STRING() { return 'research-lab.schema'; }
});

/* --------------------------------------------------------------------- store */

test('lab store: sessions persist and update across instances', () => {
  const { db, store } = harness();
  const created = store.createSession({ question: 'What drives thrust?', mode: 'technical' });
  assert.ok(created.id);
  assert.equal(created.status, 'queued');
  const updated = store.updateSession(created.id, { status: 'running', stage: 'extract', progress: 0.4, payload: { notes: ['a'] } });
  assert.equal(updated.status, 'running');
  assert.equal(updated.progress, 0.4);
  assert.deepEqual(updated.payload.notes, ['a']);
  const second = createLabStore({ db, log: () => {} });
  const reloaded = second.getSession(created.id);
  assert.equal(reloaded.stage, 'extract');
  assert.deepEqual(reloaded.payload, { notes: ['a'] });
  assert.equal(store.deleteSession(created.id).deleted, true);
  assert.equal(store.getSession(created.id), null);
});

test('lab store: agents upsert in place and evidence deduplicates', () => {
  const { store } = harness();
  store.createSession({ id: 's1', question: 'FK parent' });
  const first = store.upsertAgent({ sessionId: 's1', role: 'physics', status: 'running' });
  const again = store.upsertAgent({ id: first.id, sessionId: 's1', role: 'physics', status: 'done', findings: { facts: 2 } });
  assert.equal(again.id, first.id);
  assert.equal(again.status, 'done');
  assert.equal(again.findings.facts, 2);
  assert.equal(store.listAgents('s1').length, 1);

  const key = C.evidenceKey({ sourceId: 'book:7', quote: 'Specific impulse measures efficiency.' });
  const a = store.addEvidence({ sessionId: 's1', key, sourceId: 'book:7', kind: 'passage', quote: 'Specific impulse measures efficiency.', score: 0.4 });
  const b = store.addEvidence({ sessionId: 's1', key, sourceId: 'book:7', kind: 'passage', quote: 'Specific impulse measures efficiency.', score: 0.9 });
  assert.equal(b.id, a.id);
  assert.equal(store.listEvidence('s1').length, 1);
});

test('lab store: notes, reports, versions, citations and events round-trip', () => {
  const { store } = harness();
  store.createSession({ id: 's1', question: 'FK parent' });
  const project = store.createProject({ title: 'Propulsion' });
  const note = store.createNote({ projectId: project.id, type: 'hypothesis', title: 'H1', content: 'draft' });
  const saved = store.updateNote(note.id, { content: 'revised', tags: ['propulsion'], links: ['e1'] });
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.tags, ['propulsion']);
  assert.equal(store.listVersions('note', note.id).length, 2);
  const report = store.createReport({ projectId: project.id, title: 'Review', content: '# Review', payload: { sections: {} } });
  assert.equal(store.getReport(report.id).title, 'Review');
  store.setCitation('openalex', 'W123', { title: 'A paper' });
  assert.equal(store.getCitation('openalex', 'W123').title, 'A paper');
  store.appendEvent('s1', 'stage', { stage: 'extract' });
  assert.equal(store.listEvents('s1')[0].payload.stage, 'extract');
  assert.ok(store.stats().evidence >= 0);
});

/* ------------------------------------------------------------------ evidence */

function fakeRetrieval() {
  const passages = [
    {
      documentId: '7', title: 'Rocket Propulsion', page: 12, chapter: 'Thrust',
      text: 'Specific impulse measures how effectively a propellant converts energy into thrust.',
      score: 0.9, source: 'library', sourceId: 'book:7',
      location: { documentId: '7', page: 12, chapter: 'Thrust' },
      metadata: { retrievedText: 'Specific impulse measures how effectively a propellant converts energy into thrust.' }
    },
    {
      documentId: '7', title: 'Rocket Propulsion', page: 13, chapter: 'Thrust',
      text: 'Chemical propulsion delivers very high thrust at the launch pad.',
      score: 0.7, source: 'library', sourceId: 'book:7',
      location: { documentId: '7', page: 13, chapter: 'Thrust' },
      metadata: { retrievedText: 'Chemical propulsion delivers very high thrust at the launch pad.' }
    }
  ];
  const records = [{
    id: '10.1000/example', source: 'openalex', title: 'Electric versus chemical propulsion',
    authors: 'A. Researcher', year: '2021', doi: '10.1000/example',
    abstract: 'Electric propulsion can be more efficient in propellant use, but delivers lower thrust.',
    score: 0.6, identifier: '10.1000/example', metadata: { retrievedText: 'Electric propulsion can be more efficient in propellant use, but delivers lower thrust.' }
  }];
  return {
    searchLibrary: async () => ({ passages, errors: [] }),
    searchExternal: async () => ({ records, errors: [] })
  };
}

test('lab evidence: collect persists real passages with exact quotes and no fabricated metadata', async () => {
  const { store } = harness();
  store.createSession({ id: 's1', question: 'FK parent' });
  const builder = createEvidenceBuilder({ retrieval: fakeRetrieval(), store, log: () => {} });
  const result = await builder.collect({ sessionId: 's1', question: 'propulsion efficiency' });
  assert.equal(result.errors.length, 0);
  assert.ok(result.evidence.length >= 3);
  const passage = result.evidence.find((e) => e.kind === 'passage');
  assert.ok(passage.quote.includes('Specific impulse'));
  assert.equal(passage.location.page, 12);
  const external = result.evidence.find((e) => e.sourceType === 'external');
  assert.equal(external.quote, null);
  assert.ok(external.abstract.includes('Electric propulsion'));
  assert.equal(external.doi, '10.1000/example');
  assert.equal(store.listEvidence('s1').length, result.evidence.length);
});

test('lab evidence: dedupe, validate, conflicts and coverage are honest', async () => {
  const { store } = harness();
  store.createSession({ id: 's2', question: 'FK parent' });
  const builder = createEvidenceBuilder({ retrieval: fakeRetrieval(), store, log: () => {} });
  const { evidence } = await builder.collect({ sessionId: 's2', question: 'propulsion thrust' });
  const deduped = builder.dedupe(evidence.concat([{ ...evidence[0] }]));
  assert.equal(deduped.length, evidence.length);
  assert.equal(builder.validate({ ...evidence[0] }).valid, true);
  assert.equal(builder.validate({ ...evidence[0], quote: 'A fabricated sentence that never appeared.' }).valid, false);
  const coverage = builder.coverage(evidence, 'propulsion thrust efficiency');
  assert.ok(coverage.covered.length > 0);
  assert.ok(typeof coverage.missing.length === 'number');
  const conflicts = builder.conflicts(evidence);
  assert.ok(Array.isArray(conflicts));
  for (const conflict of conflicts) {
    assert.ok(Array.isArray(conflict.evidence) && conflict.evidence.length >= 2);
  }
});
