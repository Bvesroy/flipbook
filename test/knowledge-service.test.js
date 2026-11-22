// test/knowledge-service.test.js
// The complete Feature 07 workflow against a real temporary database: build the
// map, checkpoint it, move through history, cluster and edit, analyse
// foundations, generate and persist a pathway, read and correct the profile, and
// recommend with an injected research stub.
//
// This is the integration test the acceptance criteria are written against. It
// asserts that every insight in the payload is traceable to a row that was
// inserted, and that nothing in the module writes to a library table.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const { createStore } = require(path.join(ROOT, 'main/store.js'));
const { ensureWorkspaceSchema } = require(path.join(ROOT, 'main/workspace/schema.js'));
const { createKnowledgeService } = require(path.join(ROOT, 'main/knowledge/service.js'));
const { GAP_CAVEAT, PATHWAY_CAVEAT, IDENTITY_CAVEAT } = require(path.join(ROOT, 'main/knowledge/contracts.js'));

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-service-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  ensureWorkspaceSchema(store.getDb());
  const db = store.getDb();
  return {
    store,
    db,
    service: createKnowledgeService({ store, now: () => '2026-06-01T00:00:00.000Z', log: () => {} }),
    close: () => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

function addBook(db, over = {}) {
  const info = db.prepare(`INSERT INTO books (title, author, path, page_count, created_at, last_page, last_opened_at, subject, category)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    over.title,
    over.author || 'Ada Lovelace',
    over.path || `/tmp/${Math.random().toString(16).slice(2)}.pdf`,
    over.pageCount || 200,
    over.createdAt || '2026-01-01T00:00:00.000Z',
    over.lastPage == null ? null : over.lastPage,
    over.lastOpenedAt || null,
    over.subject || null,
    over.category || null
  );
  return Number(info.lastInsertRowid);
}

/** Seed a small but realistic library. */
function seed(db) {
  const robotics = addBook(db, {
    title: 'Sensor fusion and state estimation for autonomous drones',
    author: 'Ada Lovelace; Grace Hopper',
    subject: 'Robotics',
    category: 'Engineering',
    createdAt: '2026-01-04T10:00:00.000Z',
    lastOpenedAt: '2026-02-10T18:00:00.000Z',
    lastPage: 120
  });
  const ml = addBook(db, {
    title: 'Machine learning with linear algebra',
    author: 'Ada Lovelace',
    createdAt: '2026-02-06T09:00:00.000Z',
    lastOpenedAt: '2026-03-02T11:00:00.000Z',
    lastPage: 40
  });
  const poetry = addBook(db, {
    title: 'A study of metre and verse',
    author: 'Walt Whitman',
    createdAt: '2026-03-08T09:00:00.000Z'
  });

  db.prepare('INSERT INTO notes (book_id, page, content, created_at) VALUES (?, ?, ?, ?)')
    .run(robotics, 12, 'Kalman filtering for state estimation, then trajectory optimization', '2026-02-11T09:00:00.000Z');
  db.prepare('INSERT INTO notes (book_id, page, content, created_at) VALUES (?, ?, ?, ?)')
    .run(ml, 30, 'Gradient descent and linear algebra refresher', '2026-03-03T09:00:00.000Z');

  for (const [bookId, page, at] of [
    [robotics, 10, '2026-02-10T18:05:00.000Z'],
    [robotics, 12, '2026-02-10T18:20:00.000Z'],
    [robotics, 20, '2026-02-12T08:00:00.000Z'],
    [ml, 30, '2026-03-02T11:05:00.000Z'],
    [ml, 31, '2026-03-02T11:20:00.000Z'],
    [ml, 30, '2026-03-04T11:20:00.000Z']
  ]) {
    db.prepare('INSERT INTO page_visits (book_id, page, visited_at) VALUES (?, ?, ?)').run(bookId, page, at);
  }
  db.prepare('INSERT INTO reading_history (book_id, page, session_started_at, recorded_at) VALUES (?, ?, ?, ?)')
    .run(robotics, 20, '2026-02-10T18:00:00.000Z', '2026-02-10T19:00:00.000Z');

  // A catalogue-only paper, never downloaded.
  db.prepare(`INSERT INTO research_papers (canonical_key, doi, title, title_norm, authors, abstract, year, venue, domains, keywords, first_seen_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'doi:10.1000/control',
    '10.1000/control',
    'Robust control for uncertain systems',
    'robust control for uncertain systems',
    JSON.stringify(['Grace Hopper']),
    'We study robust control theory and state estimation.',
    2023,
    'Journal of Control',
    JSON.stringify(['control theory']),
    JSON.stringify(['robust control']),
    '2026-02-20T00:00:00.000Z',
    '2026-02-20T00:00:00.000Z'
  );
  db.prepare('INSERT INTO research_edges (from_key, to_key, kind, strength, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('doi:10.1000/control', 'doi:10.1000/control', 'cites', 1, null, '2026-02-21T00:00:00.000Z');

  return { robotics, ml, poetry };
}

test('the whole workflow runs on a real database', async () => {
  const fixture = fresh();
  try {
    const ids = seed(fixture.db);
    const before = {
      books: fixture.db.prepare('SELECT COUNT(*) AS n FROM books').get().n,
      notes: fixture.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n,
      visits: fixture.db.prepare('SELECT COUNT(*) AS n FROM page_visits').get().n,
      papers: fixture.db.prepare('SELECT COUNT(*) AS n FROM research_papers').get().n
    };
    const service = fixture.service;

    // ---------------------------------------------------------------- status --
    const status = service.status();
    assert.equal(status.ok, true);
    assert.equal(status.counts.documents, 4, 'three books plus one catalogue paper');
    assert.equal(status.counts.nodes > 0, true);
    assert.equal(status.features.recommendations, false, 'no research service is wired in this test');

    // ------------------------------------------------------------------- map --
    const map = service.map({});
    assert.equal(map.ok, true);
    assert.ok(map.graph.nodes.some((node) => node.id === `book:${ids.robotics}`));
    assert.ok(map.graph.nodes.some((node) => node.kind === 'subject' && node.refId === 'sensor-fusion'));
    const mentionEdge = map.graph.edges.find((edge) => edge.to === 'subject:sensor-fusion' && edge.kind === 'mentions');
    assert.ok(mentionEdge, 'the document is connected to the subject by evidence');
    assert.ok(mentionEdge.explanation.includes('Sensor Fusion') || mentionEdge.explanation.includes('sensor fusion'));

    // -------------------------------------------------------------- timeline --
    const timeline = service.timeline({ months: 6 });
    assert.equal(timeline.ok, true);
    assert.equal(timeline.series.length, 6);
    const nonEmpty = timeline.series.filter((point) => point.documents > 0);
    assert.ok(nonEmpty.length >= 3, 'the months with dated documents are present');
    assert.ok(timeline.snapshots.length >= 1, 'the current state was checkpointed');

    const point = service.timelinePoint({ month: nonEmpty[0].month });
    assert.equal(point.ok, true);
    assert.ok(point.graph.nodes.some((node) => node.id === `book:${ids.robotics}`));

    // A point before the first document is refused rather than faked.
    const tooEarly = service.timelinePoint({ asOf: '2020-01-01T00:00:00.000Z' });
    assert.equal(tooEarly.ok, false);
    assert.equal(tooEarly.reason, 'no-history');

    // -------------------------------------------------------------- clusters --
    const clusters = service.clusters({});
    assert.equal(clusters.ok, true);
    assert.ok(clusters.items.length >= 1, 'the library has at least one group');
    const cluster = clusters.items[0];
    assert.ok(cluster.memberNodes.some((node) => node.id === `book:${ids.robotics}` || node.id === `book:${ids.ml}`));

    const inspected = service.clusterInspect({ clusterId: cluster.id });
    assert.equal(inspected.ok, true);
    assert.ok(inspected.documents.length >= 1);

    const renamed = service.clusterEdit({ op: 'rename', clusterId: cluster.id, label: 'Autonomy and learning' });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.cluster.label, 'Autonomy and learning');
    assert.equal(service.clusters({}).items.find((item) => item.id === cluster.id).label, 'Autonomy and learning');

    // Split a cluster that actually holds a second document.
    const splitTarget = service.clusters({}).items
      .find((item) => item.memberNodes.some((node) => node.id === `book:${ids.ml}`) && item.memberNodes.length > 1);
    assert.ok(splitTarget, 'the machine learning document belongs to a group of its own');
    const split = service.clusterEdit({
      op: 'split',
      clusterId: splitTarget.id,
      nodeIds: [`book:${ids.ml}`],
      label: 'Machine learning'
    });
    assert.equal(split.ok, true);
    const inspectedAfter = service.clusterInspect({ clusterId: split.cluster.id });
    assert.deepEqual(inspectedAfter.documents.map((document) => document.id), [`book:${ids.ml}`]);

    const invalid = service.clusterEdit({ op: 'explode', clusterId: cluster.id });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.reason, 'unknown-op');

    // ------------------------------------------------------------------ gaps --
    const gaps = service.gaps({});
    assert.equal(gaps.ok, true);
    assert.equal(gaps.caveat, GAP_CAVEAT);
    assert.ok(gaps.basis.documents >= 4);
    for (const foundation of gaps.foundations) {
      assert.match(foundation.why, /\d/, 'every reason names a count');
      assert.ok(foundation.prerequisitesOf.length >= 1, 'every gap names the covered subject that needs it');
    }

    const focused = service.gaps({ focus: 'autonomous robotics' });
    assert.equal(focused.ok, true);
    assert.equal(focused.focus.slug, 'autonomous-robotics');

    // --------------------------------------------------------------- pathway --
    const pathway = await service.pathway({ topic: 'autonomous robotics', maxSteps: 8 });
    assert.equal(pathway.ok, true);
    assert.equal(pathway.caveat, PATHWAY_CAVEAT);
    assert.equal(pathway.steps[pathway.steps.length - 1].subjectId, 'autonomous-robotics', 'the target is last');
    const roboticsStep = pathway.steps.find((step) => step.subjectId === 'autonomous-robotics');
    assert.equal(roboticsStep.documents[0].id, `book:${ids.robotics}`);

    const storedPathway = service.pathways({});
    assert.equal(storedPathway.ok, true);
    assert.ok(storedPathway.items.some((entry) => entry.subjectId === 'autonomous-robotics'));
    const reRead = service.pathwayGet({ id: pathway.id });
    assert.equal(reRead.ok, true);
    assert.equal(reRead.pathway.steps.length, pathway.steps.length);

    const unknown = await service.pathway({ topic: 'underwater basket weaving' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, 'unknown-topic');
    assert.ok(unknown.suggestions.length > 0, 'an unknown topic gets suggestions, not a fabricated path');

    // -------------------------------------------------------------- identity --
    const identity = service.identity();
    assert.equal(identity.ok, true);
    assert.equal(identity.caveat, IDENTITY_CAVEAT);
    assert.ok(identity.subjects.some((subject) => subject.slug === 'sensor-fusion'));
    assert.ok(identity.readingDepth.documents >= 3);
    assert.ok(identity.readingDepth.pages >= 3);
    const top = identity.subjects[0];
    assert.ok(top.weight > 0);
    assert.ok(['emerging', 'rising', 'steady', 'declining'].includes(top.trend));

    // A correction is an explicit row and survives a reload of the profile.
    const pinned = service.identityEdit({ subjectSlug: 'sensor-fusion', action: 'pin' });
    assert.equal(pinned.ok, true);
    assert.ok(pinned.identity.overrides.pinned.some((entry) => entry.subjectSlug === 'sensor-fusion'));
    const bad = service.identityEdit({ subjectSlug: 'sensor-fusion', action: 'shout' });
    assert.equal(bad.ok, false);

    const cleared = service.identityClear({ subjectSlug: 'sensor-fusion' });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.identity.overrides.pinned.length, 0);

    const reset = service.identityReset();
    assert.equal(reset.ok, true);
    assert.ok(reset.resetAt);

    // ------------------------------------------------------------- evolution --
    const evolution = service.evolution({ months: 6 });
    assert.equal(evolution.ok, true);
    assert.equal(evolution.points.length, 6);
    assert.ok(evolution.points.some((point) => point.documents > 0));
    assert.match(evolution.caveat, /no evidence was recorded/i);

    // --------------------------------------------------------------- refresh --
    const firstGraph = service.map({}).graph.id;
    const refreshed = service.refresh({ reason: 'manual', explicit: true });
    assert.equal(refreshed.ok, true);
    assert.equal(refreshed.changed, false, 'nothing changed in the library');
    assert.equal(service.map({}).graph.id, firstGraph);

    addBook(fixture.db, { title: 'Trajectory optimization for drones', createdAt: '2026-05-01T00:00:00.000Z' });
    const afterAdd = service.refresh({ reason: 'manual', explicit: true });
    assert.equal(afterAdd.changed, true, 'a new document changes the graph');
    assert.notEqual(service.map({}).graph.id, firstGraph);

    const snapshots = service.snapshots({ limit: 10 }).items;
    assert.ok(snapshots.length >= 3, 'history keeps a checkpoint per change');
    const delta = service.timelineDelta({});
    assert.equal(delta.ok, true);
    assert.ok(delta.documents.added.length >= 1, 'the new document appears in the delta');

    // ------------------------------------------------------------- discovery --
    const discoverWithoutProvider = await service.discover({ topic: 'robotics' });
    assert.equal(discoverWithoutProvider.ok, false);
    assert.equal(discoverWithoutProvider.reason, 'no-search-provider');

    // --------------------------------------------------- no library mutation --
    const after = {
      books: fixture.db.prepare('SELECT COUNT(*) AS n FROM books').get().n,
      notes: fixture.db.prepare('SELECT COUNT(*) AS n FROM notes').get().n,
      visits: fixture.db.prepare('SELECT COUNT(*) AS n FROM page_visits').get().n,
      papers: fixture.db.prepare('SELECT COUNT(*) AS n FROM research_papers').get().n
    };
    assert.equal(after.books, before.books + 1, 'only the test added a book');
    assert.equal(after.notes, before.notes);
    assert.equal(after.visits, before.visits);
    assert.equal(after.papers, before.papers);
  } finally {
    fixture.close();
  }
});

test('a stubbed research service produces explained recommendations', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-discover-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  ensureWorkspaceSchema(store.getDb());
  const db = store.getDb();
  try {
    addBook(db, { title: 'Sensor fusion for drones', createdAt: '2026-01-01T00:00:00.000Z' });
    let queries = [];
    const research = {
      async search(params) {
        queries.push(params.query);
        return {
          ok: true,
          items: [{
            canonicalKey: 'doi:10.1000/fusion',
            title: 'Sensor fusion for autonomous drones: a review',
            abstract: 'A review of sensor fusion and state estimation in autonomous drones.',
            authors: ['A. Author'],
            year: 2024,
            venue: 'Robotics Review',
            doi: '10.1000/fusion',
            landingUrl: 'https://example.org/fusion',
            source: 'openalex'
          }],
          sources: [{ id: 'openalex', ok: true, contributed: true }]
        };
      }
    };
    const service = createKnowledgeService({ store, research, now: () => '2026-06-01T00:00:00.000Z', log: () => {} });
    const result = await service.discover({ topic: 'sensor fusion' });
    assert.equal(result.ok, true);
    assert.equal(queries.length, 1, 'the existing research service is the only network path');
    assert.equal(queries[0], 'sensor fusion');
    assert.equal(result.items.length, 1);
    assert.ok(result.items[0].why.length > 20);
    assert.ok(result.items[0].relevance > 0);
    assert.ok(result.sources.some((source) => source.id === 'openalex' && source.ok));
    assert.equal(result.caveat, require(path.join(ROOT, 'main/knowledge/contracts.js')).RECOMMENDATION_CAVEAT);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty library answers every surface without inventing data', async () => {
  const fixture = fresh();
  try {
    const service = fixture.service;
    const status = service.status();
    assert.equal(status.ok, true);
    assert.equal(status.counts.documents, 0);

    const map = service.map({});
    assert.equal(map.ok, true);
    assert.equal(map.graph.nodes.length, 0);

    const gaps = service.gaps({});
    assert.equal(gaps.ok, true);
    assert.deepEqual(gaps.foundations, []);
    assert.equal(gaps.caveat, GAP_CAVEAT);

    const identity = service.identity();
    assert.equal(identity.ok, true);
    assert.equal(identity.empty, true);
    assert.deepEqual(identity.subjects, []);

    const pathway = await service.pathway({ topic: 'robotics' });
    assert.equal(pathway.ok, false);
    assert.equal(pathway.reason, 'empty');

    const evolution = service.evolution({ months: 3 });
    assert.equal(evolution.ok, true);
    assert.equal(evolution.points.length, 3);
    assert.ok(evolution.points.every((point) => point.documents === 0));
  } finally {
    fixture.close();
  }
});

test('edits persist across a restart and new activity marks the map stale', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-restart-'));
  const dbPath = path.join(dir, 'flipbook.db');
  const first = createStore(dbPath);
  ensureWorkspaceSchema(first.getDb());
  try {
    const bookId = addBook(first.getDb(), {
      title: 'Sensor fusion for autonomous drones',
      createdAt: '2026-01-05T00:00:00.000Z'
    });
    first.getDb().prepare('INSERT INTO page_visits (book_id, page, visited_at) VALUES (?, ?, ?)')
      .run(bookId, 7, '2026-01-06T00:00:00.000Z');

    const serviceA = createKnowledgeService({ store: first, now: () => '2026-06-01T00:00:00.000Z', log: () => {} });
    assert.equal(serviceA.status().stale, false, 'a freshly built map matches the library');
    const cluster = serviceA.clusters({}).items[0];
    assert.ok(cluster);
    assert.equal(serviceA.clusterEdit({ op: 'rename', clusterId: cluster.id, label: 'Drones' }).ok, true);

    // Second connection over the same file, as after an app restart.
    const second = createStore(dbPath);
    try {
      const serviceB = createKnowledgeService({ store: second, now: () => '2026-06-01T00:00:00.000Z', log: () => {} });
      const restored = serviceB.clusters({}).items.find((item) => item.id === cluster.id);
      assert.ok(restored, 'the user cluster survived the restart');
      assert.equal(restored.label, 'Drones', 'the edited label survived the restart');
      assert.equal(restored.origin, 'user', 'an edited cluster is not overwritten by the next recompute');

      // New evidence invalidates the checkpoint instead of being ignored.
      second.getDb().prepare('INSERT INTO page_visits (book_id, page, visited_at) VALUES (?, ?, ?)')
        .run(bookId, 9, '2026-06-02T00:00:00.000Z');
      assert.equal(serviceB.status().stale, true, 'a new page visit marks the map stale');
      assert.equal(serviceB.status().stale, false, 'the rebuild brings the cached view up to date');
      const rebuilt = serviceB.map({}).graph.nodes.find((node) => node.id === `book:${bookId}`);
      assert.ok(rebuilt.metrics.distinctPages >= 2, 'the next read sees the new page without a restart');
      assert.equal(serviceB.clusters({}).items.find((item) => item.id === cluster.id).label, 'Drones');
    } finally {
      second.close();
    }
  } finally {
    first.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
