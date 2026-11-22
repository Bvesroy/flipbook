// test/knowledge-timeline.test.js
// The history of a library, tested against a real SQLite file.
//
// What these tests are actually checking, beyond the plumbing:
//
//   - a snapshot records the date the evidence describes, not the date the app
//     wrote the row, because a 2024 collection rebuilt in 2026 did not change;
//   - an unchanged rebuild writes nothing, while an explicit checkpoint always
//     writes, because the second is a request and the first is housekeeping;
//   - a reconstructed month is asked for its exact month end, and a missing
//     reconstruction falls back to the last checkpoint instead of pretending;
//   - "new" is a comparison against the previous month, never an absolute date,
//     and a month with no evidence is zeros rather than a fabricated state;
//   - identical graph payloads share one row, which is what makes the history
//     cheap and tamper-evident at the same time.
//
// Every timestamp below is a fixed string. Nothing asserts against the clock.
//
// Run with: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store.js');
const { createKnowledgeStore } = require('../main/knowledge/store.js');
const { hashOf } = require('../main/knowledge/contracts.js');
const { createTimeline, diffGraphs, monthOf, earliestEvidence } = require('../main/knowledge/timeline.js');

const BUILT_AT = '2024-04-01T00:00:00.000Z';

// ---------------------------------------------------------------- fixtures --

/**
 * One store per test, on a real file.
 *
 * `better-sqlite3` is synchronous and the knowledge tables are additive, so a
 * temporary file is the honest fixture: it exercises the actual DDL, the actual
 * content-addressed insert and the actual retention trim rather than a stub.
 */
function openTimeline(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-timeline-'));
  const sqlite = createStore(path.join(dir, 'library.db'));
  const store = createKnowledgeStore({ db: sqlite.getDb() });
  const timeline = createTimeline({ store, ...options });
  t.after(() => {
    try {
      sqlite.close();
    } catch (_) {
      // A closed handle is not a test failure.
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, sqlite, store, timeline };
}

/**
 * A graph payload shaped like `build.js` output, with the id derived from its
 * content exactly the way the builder derives it.
 *
 * The fixture is hand-written rather than built from library rows because the
 * timeline's job is ordering and comparison: it must behave the same for a graph
 * the reader is looking at now and a graph hydrated from a row written a year
 * ago, so the fixture is the payload, not the evidence behind it.
 */
function makeGraph({ asOf = null, documents = [], subjects = [] } = {}) {
  const nodes = [];
  const edges = [];

  for (const doc of documents) {
    nodes.push({
      id: `book:${doc.id}`,
      kind: 'book',
      refId: String(doc.id),
      label: doc.title,
      sublabel: null,
      weight: doc.weight == null ? 0.4 : doc.weight,
      firstSeenAt: doc.firstSeenAt || null,
      lastActivityAt: doc.lastActivityAt || null,
      metrics: { opens: 1, minutes: doc.minutes || 0 },
      payload: { title: doc.title }
    });
  }

  for (const subject of subjects) {
    nodes.push({
      id: `subject:${subject.slug}`,
      kind: 'subject',
      refId: subject.slug,
      label: subject.label,
      sublabel: 'discipline',
      weight: subject.weight == null ? 0.5 : subject.weight,
      firstSeenAt: subject.firstSeenAt || null,
      lastActivityAt: null,
      metrics: {
        mentions: (subject.documents || []).length,
        documents: (subject.documents || []).length
      },
      payload: { slug: subject.slug, curated: true }
    });
    for (const docId of subject.documents || []) {
      edges.push({
        id: hashOf({ from: `book:${docId}`, to: `subject:${subject.slug}`, kind: 'mentions', origin: 'metadata' }).slice(0, 24),
        from: `book:${docId}`,
        to: `subject:${subject.slug}`,
        kind: 'mentions',
        origin: 'metadata',
        directed: true,
        confidence: 0.8,
        weight: 0.5,
        explanation: `Matched "${subject.label}" in the document's subjects.`,
        evidence: [],
        at: null,
        firstSeenAt: null
      });
    }
  }

  nodes.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  edges.sort((a, b) => a.id.localeCompare(b.id));
  const graph = { asOf, builtAt: BUILT_AT, nodes, edges, stats: { nodes: nodes.length, edges: edges.length } };
  graph.id = hashOf({ asOf, nodes, edges });
  return graph;
}

const JANUARY = makeGraph({
  asOf: '2024-01-20T10:00:00.000Z',
  documents: [
    { id: 1, title: 'Attention Is All You Need', firstSeenAt: '2024-01-05T09:00:00.000Z', lastActivityAt: '2024-01-18T21:00:00.000Z', minutes: 40 }
  ],
  subjects: [
    { slug: 'transformers', label: 'Transformers', weight: 0.62, firstSeenAt: '2024-01-05T09:00:00.000Z', documents: [1] }
  ]
});

const FEBRUARY = makeGraph({
  asOf: '2024-02-20T10:00:00.000Z',
  documents: [
    { id: 1, title: 'Attention Is All You Need', firstSeenAt: '2024-01-05T09:00:00.000Z', lastActivityAt: '2024-02-14T20:00:00.000Z', minutes: 55 }
  ],
  subjects: [
    { slug: 'transformers', label: 'Transformers', weight: 0.66, firstSeenAt: '2024-01-05T09:00:00.000Z', documents: [1] }
  ]
});

const MARCH = makeGraph({
  asOf: '2024-03-20T10:00:00.000Z',
  documents: [
    { id: 1, title: 'Attention Is All You Need', firstSeenAt: '2024-01-05T09:00:00.000Z', lastActivityAt: '2024-02-14T20:00:00.000Z', minutes: 55 },
    { id: 2, title: 'Denoising Diffusion Probabilistic Models', firstSeenAt: '2024-03-08T08:00:00.000Z', lastActivityAt: '2024-03-19T22:00:00.000Z', minutes: 20 }
  ],
  subjects: [
    { slug: 'transformers', label: 'Transformers', weight: 0.64, firstSeenAt: '2024-01-05T09:00:00.000Z', documents: [1] },
    { slug: 'diffusion-models', label: 'Diffusion Models', weight: 0.58, firstSeenAt: '2024-03-08T08:00:00.000Z', documents: [2] }
  ]
});

// ------------------------------------------------------------------ record --

test('an automatic rebuild of an unchanged graph writes one snapshot, an explicit one always writes', (t) => {
  const { timeline } = openTimeline(t);
  // A graph built without a cut-off has no declared instant, so the snapshot has
  // to take the newest dated fact it contains: January, not the moment the test
  // ran. A live rebuild looks exactly like this.
  const undated = { ...JANUARY, asOf: null, id: hashOf({ asOf: null, nodes: JANUARY.nodes, edges: JANUARY.edges }) };

  const first = timeline.record({ graph: undated, reason: 'auto' });
  assert.strictEqual(first.created, true);
  assert.strictEqual(first.asOf, '2024-01-18T21:00:00.000Z');
  assert.strictEqual(first.snapshot.reason, 'auto');
  assert.deepStrictEqual(first.trimmed, { removed: 0, graphsRemoved: 0 });

  // A rebuild that produced byte-identical content is the same state, so it is
  // not a second point in history.
  const second = timeline.record({ graph: undated, reason: 'auto' });
  assert.strictEqual(second.created, false);
  assert.strictEqual(second.snapshot.id, first.snapshot.id);
  assert.strictEqual(timeline.list().length, 1);

  // The reader asking for a checkpoint is a different statement: "I want this
  // state recorded now", which is worth a row even when nothing changed.
  const explicit = timeline.record({ graph: undated, reason: 'explicit', label: 'Before reorganising' });
  assert.strictEqual(explicit.created, true);
  assert.notStrictEqual(explicit.snapshot.id, first.snapshot.id);
  assert.strictEqual(explicit.snapshot.label, 'Before reorganising');

  // A graph that declares the instant it describes is trusted over its contents:
  // a reconstruction knows its own cut-off, and that is the more precise claim.
  const declared = timeline.record({ graph: JANUARY, reason: 'manual' });
  assert.strictEqual(declared.asOf, '2024-01-20T10:00:00.000Z');

  const listed = timeline.list();
  assert.strictEqual(listed.length, 3);
  assert.deepStrictEqual(listed.map((row) => row.id), [first.snapshot.id, explicit.snapshot.id, declared.snapshot.id]);
  assert.deepStrictEqual(listed[0].stats, { nodes: JANUARY.nodes.length, edges: JANUARY.edges.length });
});

test('list() reports ascending asOf and reads counts from the stored graph row', (t) => {
  const { timeline, store } = openTimeline(t);
  timeline.record({ graph: MARCH, reason: 'manual' });
  timeline.record({ graph: JANUARY, reason: 'manual' });

  const listed = timeline.list();
  assert.deepStrictEqual(listed.map((row) => row.asOf), [
    '2024-01-20T10:00:00.000Z',
    '2024-03-20T10:00:00.000Z'
  ]);
  assert.deepStrictEqual(listed[0].stats, { nodes: JANUARY.nodes.length, edges: JANUARY.edges.length });
  assert.strictEqual(listed[0].graphId, JANUARY.id);
  assert.strictEqual(store.stats().snapshots, 2);
});

// ------------------------------------------------------------------- point --

test('point() reconstructs at the exact month end and falls back to the last checkpoint without graphFor', (t) => {
  const calls = [];
  const rebuilt = openTimeline(t, {
    graphFor: (iso) => {
      calls.push(iso);
      return makeGraph({
        asOf: iso,
        documents: [
          { id: 1, title: 'Attention Is All You Need', firstSeenAt: '2024-01-05T09:00:00.000Z', minutes: 40 },
          { id: 2, title: 'Denoising Diffusion Probabilistic Models', firstSeenAt: '2024-03-08T08:00:00.000Z', minutes: 20 }
        ],
        subjects: [
          { slug: 'transformers', label: 'Transformers', weight: 0.64, firstSeenAt: '2024-01-05T09:00:00.000Z', documents: [1] },
          { slug: 'diffusion-models', label: 'Diffusion Models', weight: 0.58, firstSeenAt: '2024-03-08T08:00:00.000Z', documents: [2] }
        ]
      });
    }
  });
  const january = rebuilt.timeline.record({ graph: JANUARY, reason: 'manual' });

  const point = rebuilt.timeline.point({ month: '2024-03' });
  assert.ok(point);
  assert.strictEqual(point.basis, 'reconstructed');
  // The builder must be asked for the last instant of March, not for "March" and
  // not for the month's first day.
  assert.deepStrictEqual(calls, ['2024-03-31T23:59:59.999Z']);
  assert.strictEqual(point.asOf, '2024-03-31T23:59:59.999Z');
  assert.notStrictEqual(point.graph.id, january.snapshot.graphId);
  // The checkpoint is the anchor, not the answer: callers key the view by
  // graph.id when the basis is a reconstruction.
  assert.strictEqual(point.snapshot.id, january.snapshot.id);

  // The same rule applies to an arbitrary instant.
  calls.length = 0;
  const instant = rebuilt.timeline.point({ asOf: '2024-03-15T12:00:00.000Z' });
  assert.strictEqual(instant.basis, 'reconstructed');
  assert.deepStrictEqual(calls, ['2024-03-15T12:00:00.000Z']);

  // Without a reconstruction function the last checkpoint at or before the
  // instant is the honest answer, and the payload says which one it gave.
  const checkpoints = openTimeline(t);
  const record = checkpoints.timeline.record({ graph: JANUARY, reason: 'manual' });
  const fallback = checkpoints.timeline.point({ month: '2024-03' });
  assert.strictEqual(fallback.basis, 'snapshot');
  assert.strictEqual(fallback.graph.id, JANUARY.id);
  assert.strictEqual(fallback.snapshot.id, record.snapshot.id);

  // Before the first dated fact there is no state to show, and an empty graph
  // passed off as history is exactly what this refuses to do.
  assert.strictEqual(checkpoints.timeline.point({ month: '2023-11' }), null);
  // The month bucket and the evidence floor are exported because the UI labels
  // both of them.
  assert.strictEqual(monthOf('2024-03-15T12:00:00.000Z'), '2024-03');
  assert.strictEqual(monthOf('not a date'), null);
  assert.strictEqual(earliestEvidence(JANUARY), '2024-01-05T09:00:00.000Z');
});

// ------------------------------------------------------------------- delta --

test('delta() reports an emerged subject and an added document between January and March', (t) => {
  const { timeline } = openTimeline(t);
  const from = timeline.record({ graph: JANUARY, reason: 'manual' });
  const to = timeline.record({ graph: MARCH, reason: 'manual' });

  const delta = timeline.delta({ fromId: from.snapshot.id, toId: to.snapshot.id });
  assert.ok(delta);

  assert.strictEqual(delta.window.from, '2024-01-20T10:00:00.000Z');
  assert.strictEqual(delta.window.to, '2024-03-20T10:00:00.000Z');
  assert.strictEqual(delta.from.snapshot.id, from.snapshot.id);
  assert.strictEqual(delta.to.snapshot.id, to.snapshot.id);

  // The subject that arrived, with the label a reader recognises and the number
  // of documents behind it.
  assert.deepStrictEqual(delta.subjects.emerged, [
    { slug: 'diffusion-models', label: 'Diffusion Models', documents: 1 }
  ]);
  assert.deepStrictEqual(delta.subjects.faded, []);
  assert.deepStrictEqual(delta.subjects.grew.map((row) => row.slug), ['transformers']);
  assert.deepStrictEqual(delta.subjects.shrank, []);

  assert.deepStrictEqual(delta.documents.added, [
    { id: 'book:2', label: 'Denoising Diffusion Probabilistic Models', firstSeenAt: '2024-03-08T08:00:00.000Z' }
  ]);
  assert.deepStrictEqual(delta.documents.removed, []);
  assert.deepStrictEqual(delta.addedNodes.map((node) => node.id).sort(), ['book:2', 'subject:diffusion-models']);
  assert.deepStrictEqual(delta.counts.nodes, {
    from: JANUARY.nodes.length,
    to: MARCH.nodes.length,
    delta: MARCH.nodes.length - JANUARY.nodes.length
  });
  assert.strictEqual(delta.counts.edges.delta, MARCH.edges.length - JANUARY.edges.length);

  // A first snapshot has nothing behind it. Everything is "added", `from` is
  // null, and the call does not throw.
  const first = timeline.delta({ fromId: null, toId: to.snapshot.id });
  assert.strictEqual(first.from, null);
  assert.deepStrictEqual(first.counts.nodes, { from: 0, to: MARCH.nodes.length, delta: MARCH.nodes.length });
  assert.strictEqual(first.addedNodes.length, MARCH.nodes.length);
  assert.deepStrictEqual(first.subjects.emerged.map((row) => row.slug).sort(), ['diffusion-models', 'transformers']);

  // A snapshot id that no longer exists is reported, not guessed at.
  assert.strictEqual(timeline.delta({ fromId: 99999, toId: to.snapshot.id }), null);
});

test('diffGraphs() caps its arrays and says so', () => {
  const nodes = [];
  for (let i = 0; i < 210; i += 1) {
    nodes.push({ id: `book:${i}`, kind: 'book', label: `Document ${i}`, weight: 0.5, firstSeenAt: '2024-01-05T09:00:00.000Z' });
  }
  const delta = diffGraphs(null, { id: 'graph-many', asOf: '2024-01-31T23:59:59.999Z', nodes, edges: [] });
  assert.strictEqual(delta.addedNodes.length, 200);
  assert.strictEqual(delta.truncated, true);
  assert.strictEqual(delta.counts.nodes.to, 210);
  // `from` is null rather than a fabricated empty graph.
  assert.strictEqual(delta.from, null);
});

// ------------------------------------------------------------------ series --

test('series() returns continuous months, marks isNew against a non-empty previous month, and handles an empty library', (t) => {
  const { timeline } = openTimeline(t);
  timeline.record({ graph: JANUARY, reason: 'manual' });
  timeline.record({ graph: FEBRUARY, reason: 'manual' });
  timeline.record({ graph: MARCH, reason: 'manual' });

  const series = timeline.series({ months: 3, to: '2024-03-31' });
  assert.deepStrictEqual(series.map((row) => row.month), ['2024-01', '2024-02', '2024-03']);
  assert.deepStrictEqual(series.map((row) => row.asOf), [
    '2024-01-31T23:59:59.999Z',
    '2024-02-29T23:59:59.999Z',
    '2024-03-31T23:59:59.999Z'
  ]);
  assert.deepStrictEqual(series.map((row) => row.graphId), [JANUARY.id, FEBRUARY.id, MARCH.id]);
  assert.deepStrictEqual(series.map((row) => row.basis), ['snapshot', 'snapshot', 'snapshot']);

  // January is the collection's first month. There is no December to compare
  // against, so nothing is claimed as new - a first month is not a month of
  // discoveries.
  assert.deepStrictEqual(series[0].subjects.map((row) => [row.slug, row.isNew]), [['transformers', false]]);
  assert.deepStrictEqual(series[0].newSubjects, []);

  // February carries the same subject, so it is not new.
  assert.deepStrictEqual(series[1].newSubjects, []);

  // March has evidence in both directions: the new subject and the new document
  // are marked, the carried-over subject is not.
  assert.deepStrictEqual(
    series[2].subjects.map((row) => [row.slug, row.isNew]),
    [['transformers', false], ['diffusion-models', true]]
  );
  assert.deepStrictEqual(series[2].newSubjects.map((row) => row.slug), ['diffusion-models']);
  assert.deepStrictEqual(series[2].newDocuments.map((row) => row.id), ['book:2']);
  assert.strictEqual(series[2].documents, 2);
  assert.strictEqual(series[2].readingMinutes, 75);
  assert.deepStrictEqual(series[1].newDocuments, []);

  // The range is capped by maxPoints and keeps the newest months.
  const capped = timeline.series({ months: 24, maxPoints: 3, to: '2024-03-31' });
  assert.deepStrictEqual(capped.map((row) => row.month), ['2024-01', '2024-02', '2024-03']);

  // An empty library still produces a continuous axis of explicit zeros: the
  // absence of evidence is stated, not hidden behind missing buckets.
  const empty = openTimeline(t);
  assert.deepStrictEqual(empty.timeline.list(), []);
  assert.strictEqual(empty.timeline.point({ month: '2024-03' }), null);
  assert.strictEqual(empty.timeline.snapshotForMonth('2024-03'), null);
  const blank = empty.timeline.series({ months: 3, to: '2024-03-31' });
  assert.deepStrictEqual(blank.map((row) => row.month), ['2024-01', '2024-02', '2024-03']);
  for (const row of blank) {
    assert.strictEqual(row.basis, 'empty');
    assert.strictEqual(row.graphId, null);
    assert.strictEqual(row.nodes, 0);
    assert.strictEqual(row.edges, 0);
    assert.strictEqual(row.documents, 0);
    assert.deepStrictEqual(row.subjects, []);
    assert.deepStrictEqual(row.newSubjects, []);
    assert.deepStrictEqual(row.newDocuments, []);
    assert.strictEqual(row.readingMinutes, 0);
  }
});

// ------------------------------------------------------------- graph storage --

test('identical graph payloads are stored once, however many snapshots point at them', (t) => {
  const { timeline, sqlite, store } = openTimeline(t);

  const automatic = timeline.record({ graph: JANUARY, reason: 'auto' });
  const rebuilt = timeline.record({ graph: JANUARY, reason: 'auto' });
  const explicit = timeline.record({ graph: JANUARY, reason: 'explicit' });

  assert.strictEqual(automatic.created, true);
  assert.strictEqual(rebuilt.created, false);
  assert.strictEqual(explicit.created, true);
  assert.strictEqual(explicit.snapshot.graphId, automatic.snapshot.graphId);

  // Two pointers, one payload: content addressing is what makes a repeated
  // rebuild cost nothing and what lets a stored graph be trusted not to change.
  assert.strictEqual(store.stats().snapshots, 2);
  const graphs = sqlite.getDb().prepare('SELECT COUNT(*) AS n FROM knowledge_graphs').get().n;
  assert.strictEqual(Number(graphs), 1);

  // The counts on the row are the ones list() reports, so history can be
  // summarised without parsing every payload.
  const listed = timeline.list();
  assert.deepStrictEqual(listed.map((row) => row.graphId), [JANUARY.id, JANUARY.id]);
  assert.strictEqual(listed[1].stats.nodes, JANUARY.nodes.length);
});
