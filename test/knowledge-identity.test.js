// test/knowledge-identity.test.js
// The research profile, tested against a hand-built graph: engagement weighting,
// trends from dated evidence, corrections, diversity and the reading summary.
//
// The point these tests protect is the one the feature must not get wrong:
// opening a document is not interest. A subject whose only engagement is a
// single open must not outrank a subject that was actually read.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { buildIdentity, applyOverrides, documentEngagement, trendOf } = require(path.join(ROOT, 'main/knowledge/identity.js'));

function doc(id, over = {}) {
  return {
    id,
    kind: 'book',
    refId: id.replace('book:', ''),
    label: over.label || id,
    weight: over.weight == null ? 0.5 : over.weight,
    firstSeenAt: over.firstSeenAt || '2026-01-01T00:00:00.000Z',
    lastActivityAt: over.lastActivityAt || null,
    metrics: {
      opens: 0, pageVisits: 0, distinctPages: 0, revisits: 0, minutes: 0,
      annotations: 0, notes: 0, highlights: 0, bookmarks: 0, completed: false,
      documents: 0,
      ...(over.metrics || {})
    },
    payload: { pageCount: over.pageCount || 100, lastPage: over.lastPage || null, discipline: over.discipline || null }
  };
}

function subject(slug, label, over = {}) {
  return {
    id: `subject:${slug}`,
    kind: 'subject',
    refId: slug,
    label,
    weight: 0.5,
    metrics: { documents: over.documents || 1 },
    payload: { discipline: over.discipline || 'engineering', curated: true }
  };
}

function mention(documentId, subjectId) {
  return { id: `e-${documentId}-${subjectId}`, from: documentId, to: subjectId, kind: 'mentions', origin: 'metadata', confidence: 0.9, weight: 0.5, directed: true };
}

function graphOf(nodes, edges) {
  return { id: 'graph-test', nodes, edges, edgesById: new Map(), stats: {} };
}

test('opening a document is not interest; reading and writing are', () => {
  const openedOnly = doc('book:1', { metrics: { opens: 3, distinctPages: 0, minutes: 0 } });
  const read = doc('book:2', { metrics: { opens: 1, distinctPages: 40, minutes: 120, notes: 2, annotations: 5 } });
  assert.equal(documentEngagement(openedOnly), 0, 'opens alone contribute nothing');
  assert.ok(documentEngagement(read) > 150);

  const graph = graphOf(
    [openedOnly, read, subject('control-theory', 'Control Theory'), subject('state-estimation', 'State Estimation')],
    [mention('book:1', 'subject:control-theory'), mention('book:2', 'subject:state-estimation')]
  );
  const identity = buildIdentity(graph, { now: '2026-06-01T00:00:00.000Z' });
  const labels = identity.subjects.map((entry) => entry.label);
  assert.ok(labels.includes('State Estimation'), 'the read subject is profiled');
  assert.ok(!labels.includes('Control Theory'), 'a subject backed only by an open is not an interest');
});

test('trends are computed from dated evidence, never invented', () => {
  const empty = trendOf([{ month: '2026-01', weight: 0 }, { month: '2026-02', weight: 0 }, { month: '2026-03', weight: 0 }]);
  assert.equal(empty.trend, 'steady');
  assert.match(empty.reason, /No dated activity/);

  const emerging = trendOf([
    { month: '2026-01', weight: 0 },
    { month: '2026-02', weight: 0 },
    { month: '2026-03', weight: 0 },
    { month: '2026-04', weight: 0 },
    { month: '2026-05', weight: 8 },
    { month: '2026-06', weight: 12 }
  ]);
  assert.equal(emerging.trend, 'emerging');
  assert.match(emerging.reason, /most recent/);

  const declining = trendOf([
    { month: '2026-01', weight: 30 },
    { month: '2026-02', weight: 25 },
    { month: '2026-03', weight: 20 },
    { month: '2026-04', weight: 1 },
    { month: '2026-05', weight: 0 },
    { month: '2026-06', weight: 0 }
  ]);
  assert.equal(declining.trend, 'declining');
  assert.match(declining.reason, /% of the previous period/);
});

test('an emerging subject is only emerging when the previous period was empty', () => {
  const graph = graphOf(
    [
      doc('book:1', { lastActivityAt: '2026-06-02T00:00:00.000Z', metrics: { distinctPages: 20, minutes: 60 } }),
      doc('book:2', { lastActivityAt: '2026-01-02T00:00:00.000Z', metrics: { distinctPages: 20, minutes: 60 } }),
      subject('robotics', 'Robotics'),
      subject('statistics', 'Statistics')
    ],
    [mention('book:1', 'subject:robotics'), mention('book:2', 'subject:statistics')]
  );
  const identity = buildIdentity(graph, { now: '2026-06-30T00:00:00.000Z' });
  const emerging = identity.emerging.map((entry) => entry.slug);
  assert.ok(emerging.includes('robotics'), 'activity in the recent window is emerging');
  assert.ok(!emerging.includes('statistics'), 'old activity is not emerging');
});

test('corrections hide, pin and rename without touching the evidence', () => {
  const graph = graphOf(
    [
      doc('book:1', { metrics: { distinctPages: 40, minutes: 90 } }),
      doc('book:2', { metrics: { distinctPages: 30, minutes: 70 } }),
      subject('robotics', 'Robotics'),
      subject('statistics', 'Statistics')
    ],
    [mention('book:1', 'subject:robotics'), mention('book:2', 'subject:statistics')]
  );
  const base = buildIdentity(graph, { now: '2026-06-01T00:00:00.000Z' });
  assert.equal(base.subjects.length, 2);

  const hidden = buildIdentity(graph, {
    now: '2026-06-01T00:00:00.000Z',
    overrides: [{ action: 'hide', subjectSlug: 'statistics' }]
  });
  assert.deepEqual(hidden.subjects.map((entry) => entry.slug), ['robotics']);

  const renamed = buildIdentity(graph, {
    now: '2026-06-01T00:00:00.000Z',
    overrides: [{ action: 'rename', subjectSlug: 'robotics', label: 'Robotics and autonomy' }]
  });
  assert.equal(renamed.subjects.find((entry) => entry.slug === 'robotics').label, 'Robotics and autonomy');

  // A pin survives a hide, because an explicit correction beats an inferred one.
  const both = buildIdentity(graph, {
    now: '2026-06-01T00:00:00.000Z',
    overrides: [{ action: 'pin', subjectSlug: 'robotics' }, { action: 'hide', subjectSlug: 'robotics' }]
  });
  assert.ok(both.subjects.some((entry) => entry.slug === 'robotics'));
  assert.equal(both.subjects.find((entry) => entry.slug === 'robotics').pinned, true);
});

test('applyOverrides filters and renames a stored profile', () => {
  const identity = {
    subjects: [
      { slug: 'robotics', label: 'Robotics' },
      { slug: 'statistics', label: 'Statistics' }
    ]
  };
  const applied = applyOverrides(identity, [
    { action: 'hide', subjectSlug: 'statistics' },
    { action: 'rename', subjectSlug: 'robotics', label: 'Autonomy' }
  ]);
  assert.deepEqual(applied.subjects, [{ slug: 'robotics', label: 'Autonomy' }]);
});

test('diversity, reading depth and interdisciplinary pairs are derived, not guessed', () => {
  const graph = graphOf(
    [
      doc('book:1', { metrics: { distinctPages: 50, minutes: 120, notes: 3, completed: true }, pageCount: 100, lastPage: 100, discipline: 'engineering' }),
      doc('book:2', { metrics: { distinctPages: 10, minutes: 20 }, pageCount: 100, lastPage: 40 }),
      doc('book:3', { metrics: {} }),
      subject('robotics', 'Robotics'),
      subject('control-theory', 'Control Theory', { discipline: 'engineering' })
    ],
    [
      mention('book:1', 'subject:robotics'),
      mention('book:1', 'subject:control-theory'),
      mention('book:2', 'subject:robotics'),
      mention('book:2', 'subject:control-theory')
    ]
  );
  const identity = buildIdentity(graph, { now: '2026-06-01T00:00:00.000Z' });

  assert.equal(identity.readingDepth.documents, 3);
  assert.equal(identity.readingDepth.read, 2);
  assert.equal(identity.readingDepth.unread, 1, 'an unopened document is unread, not zero activity');
  assert.equal(identity.readingDepth.minutes, 140);
  assert.equal(identity.readingDepth.averageCompletion, 70, 'completion averages only the documents with a page record');
  assert.ok(identity.diversity.entropy >= 0 && identity.diversity.entropy <= 100);
  assert.ok(['focused', 'broad', 'interdisciplinary', 'empty'].includes(identity.diversity.label));

  assert.equal(identity.interdisciplinary.length, 1);
  assert.equal(identity.interdisciplinary[0].documents, 2, 'a pair needs two documents to count');
  assert.ok(identity.connectedConcepts.length >= 0);
  assert.equal(identity.confidence, 'medium');
  assert.match(identity.observedWindow.to, /^\d{4}-\d{2}$/);
});

test('the profile is deterministic and an empty graph is explicit', () => {
  const graph = graphOf([doc('book:1', { metrics: { minutes: 10 } }), subject('robotics', 'Robotics')], [mention('book:1', 'subject:robotics')]);
  const a = buildIdentity(graph, { now: '2026-06-01T00:00:00.000Z' });
  const b = buildIdentity(graph, { now: '2026-06-01T00:00:00.000Z' });
  assert.deepEqual(a, b);

  const empty = buildIdentity(graphOf([], []), { now: '2026-06-01T00:00:00.000Z' });
  assert.equal(empty.subjects.length, 0);
  assert.equal(empty.confidence, 'low');
  assert.equal(empty.diversity.label, 'empty');
  assert.equal(empty.readingDepth.documents, 0);
});
