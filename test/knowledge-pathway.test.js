// test/knowledge-pathway.test.js
// The research-path engine, run against graphs built by hand in the shape
// main/knowledge/build.js emits, plus one real SQLite file for persistence.
//
// The property under test is not "produce a list of subjects". It is the one this
// module must not violate:
//
//   1. the order is the curated prerequisite map's order — foundations first,
//      target last — and never a re-sort by what the library happens to own;
//   2. a step's state is a count of documents that *mention* the subject, so a
//      step is missing / partial / covered at 0 / 1 / 2 documents, and every
//      document id in the payload is a real node in the graph;
//   3. a topic that does not resolve returns suggestions and no path at all,
//      because a path for the wrong subject looks correct and is worse than none;
//   4. truncation keeps the first foundations and always the target, so a capped
//      path still ends on what the reader asked for;
//   5. recommendations are asked for missing steps only and a provider that
//      throws never takes the path down with it;
//   6. the id is content-addressed from the path, so persisting the same result
//      twice updates one row instead of accumulating duplicates.
//
// Run with: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createPathwayGenerator, PATHWAY_STATES, matchTopic } = requireMain('knowledge/pathway.js');
const { PATHWAY_CAVEAT } = requireMain('knowledge/contracts.js');
const { prerequisiteOrder, subjectById, subjectFor } = requireMain('knowledge/taxonomy.js');
const { createKnowledgeStore } = requireMain('knowledge/store.js');
const { createStore } = requireMain('store.js');

// ------------------------------------------------------------------ fixture --

/** An edge in the shape build.js emits. */
function edge(kind, from, to, weight = 0.6, confidence = 0.9) {
  return {
    id: `${kind}:${from}->${to}`,
    from,
    to,
    kind,
    origin: kind === 'co-mentioned' ? 'derived' : 'metadata',
    directed: kind !== 'co-mentioned',
    confidence,
    weight,
    explanation: null,
    evidence: null,
    at: null
  };
}

/** A curated subject node, labelled the way build.js labels it. */
function subjectNode(slug) {
  const curated = subjectById(slug);
  return {
    id: `subject:${slug}`,
    kind: 'subject',
    refId: slug,
    label: curated ? curated.label : slug,
    sublabel: curated ? curated.discipline : null,
    weight: 0.6,
    firstSeenAt: '2024-03-01T00:00:00.000Z',
    metrics: {},
    payload: { slug }
  };
}

/**
 * A graph from a list of documents, their subjects, and any vocabulary the
 * documents co-mention.
 *
 * `mentionWeights` is per subject because the mention edge carries the document's
 * own weight folded in (build.js scales it), and the pathway ranks documents by
 * that number — a fixture with uniform weights could not test the ranking.
 */
function makeGraph({ id = 'graph-pathway-fixture', documents = [], concepts = [] } = {}) {
  const nodes = [];
  const edges = [];
  const seenSubjects = new Set();

  const ensureSubject = (slug) => {
    if (seenSubjects.has(slug)) return;
    seenSubjects.add(slug);
    nodes.push(subjectNode(slug));
  };

  for (const doc of documents) {
    const documentId = `book:${doc.id}`;
    nodes.push({
      id: documentId,
      kind: doc.kind || 'book',
      refId: doc.id,
      label: doc.title,
      weight: doc.weight == null ? 0.6 : doc.weight,
      firstSeenAt: doc.firstSeenAt || '2024-03-01T00:00:00.000Z',
      metrics: { opens: 2, pageVisits: 12, distinctPages: 5, minutes: 90 },
      payload: { title: doc.title, year: doc.year == null ? null : doc.year }
    });

    for (const slug of doc.subjects || []) {
      ensureSubject(slug);
      const weight = doc.mentionWeights && doc.mentionWeights[slug] != null
        ? doc.mentionWeights[slug]
        : 0.6;
      edges.push(edge('mentions', documentId, `subject:${slug}`, weight));
    }
  }

  for (const concept of concepts) {
    const conceptId = `concept:${concept.slug}`;
    nodes.push({
      id: conceptId,
      kind: 'concept',
      refId: concept.slug,
      label: concept.label,
      weight: 0.4,
      firstSeenAt: null,
      metrics: { mentions: concept.mentions || 0, documents: concept.documents || 0 },
      payload: { slug: concept.slug }
    });
    for (const slug of concept.subjects || []) {
      ensureSubject(slug);
      edges.push(edge('co-mentioned', `subject:${slug}`, conceptId, 0.3, 0.4));
    }
  }

  return { id, asOf: '2024-12-31T00:00:00.000Z', nodes, edges };
}

/**
 * Three documents on autonomous robotics, two of which also name robotics.
 *
 * Autonomous Robotics has a twenty-subject curated closure, so the default
 * twelve-step cap bites and the truncation path is exercised by the ordinary
 * case rather than by a contrived one. Both robotics subjects are covered, and
 * every foundation underneath them is empty.
 */
function roboticsLibrary() {
  return makeGraph({
    documents: [
      {
        id: 'probabilistic-robotics',
        title: 'Probabilistic Robotics',
        subjects: ['autonomous-robotics', 'robotics'],
        year: 2005
      },
      {
        id: 'principles-of-autonomy',
        title: 'Principles of Robot Autonomy',
        subjects: ['autonomous-robotics', 'robotics'],
        year: 2021
      },
      {
        id: 'field-robotics',
        title: 'Field Robotics',
        subjects: ['autonomous-robotics'],
        // The strongest mention sorts first, and it is the one that has to lead.
        mentionWeights: { 'autonomous-robotics': 0.9 },
        year: 2012
      }
    ],
    concepts: [
      { slug: 'trajectory', label: 'trajectory', mentions: 6, documents: 3, subjects: ['autonomous-robotics'] },
      { slug: 'lidar', label: 'lidar', mentions: 3, documents: 2, subjects: ['autonomous-robotics'] },
      { slug: 'unrelated', label: 'unrelated', mentions: 1, documents: 1, subjects: ['robotics'] }
    ]
  });
}

/** The robotics shelf plus one book that mentions a single foundation. */
function thinFoundationLibrary() {
  const graph = roboticsLibrary();
  graph.nodes.push({
    id: 'book:kinematics-handbook',
    kind: 'book',
    refId: 'kinematics-handbook',
    label: 'A Handbook of Robot Kinematics',
    weight: 0.5,
    firstSeenAt: '2024-04-01T00:00:00.000Z',
    metrics: { opens: 1, pageVisits: 3, distinctPages: 2 },
    payload: { title: 'A Handbook of Robot Kinematics', year: 2019 }
  });
  if (!graph.nodes.some((node) => node.id === 'subject:robot-kinematics')) {
    graph.nodes.push(subjectNode('robot-kinematics'));
  }
  graph.edges.push(edge('mentions', 'book:kinematics-handbook', 'subject:robot-kinematics', 0.5));
  return graph;
}

// ------------------------------------------------------------------- helpers --

const curatedOrder = (slug) => prerequisiteOrder(slug).order.map((entry) => entry.id);

const stepBy = (result, slug) => result.steps.find((step) => step.subjectId === slug) || null;

function nodeIds(graph) {
  const ids = new Set();
  for (const node of graph.nodes) ids.add(node.id);
  return ids;
}

/** One store per test, on a real temporary file, as the timeline tests do. */
function openStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-pathway-'));
  const sqlite = createStore(path.join(dir, 'library.db'));
  const store = createKnowledgeStore({ db: sqlite.getDb() });
  t.after(() => {
    try {
      sqlite.close();
    } catch (_) {
      // A closed handle is not a test failure.
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, sqlite, store };
}

// --------------------------------------------------------------------- tests --

test('autonomous robotics produces foundations before the target, and the target is last', () => {
  const graph = roboticsLibrary();
  const result = createPathwayGenerator({ graph }).generate({ topic: 'autonomous robotics' });

  assert.equal(result.ok, true);
  assert.equal(result.topic, 'autonomous robotics');
  assert.equal(result.subjectId, 'autonomous-robotics');
  assert.equal(result.subject.id, 'autonomous-robotics');
  assert.equal(result.subject.label, 'Autonomous Robotics');
  assert.equal(result.subject.discipline, 'engineering');
  assert.equal(result.graphId, graph.id);
  assert.equal(result.caveat, PATHWAY_CAVEAT);

  // The order is the curated map's order, not the library's subject weights: the
  // first step is a foundation this library owns nothing on, and it belongs
  // first because the map says so.
  const order = curatedOrder('autonomous-robotics');
  assert.equal(order.length, 20);
  assert.equal(result.steps[0].subjectId, 'mathematical-notation');
  assert.equal(result.steps[result.steps.length - 1].subjectId, 'autonomous-robotics');
  assert.equal(result.steps.length, 12);
  assert.equal(result.truncated, true);

  // Every step respects the curated order, and the ordinals are 1..n with no gaps.
  let previousAt = -1;
  for (const [index, step] of result.steps.entries()) {
    const at = order.indexOf(step.subjectId);
    assert.ok(at > previousAt, `${step.subjectId} keeps the curated order`);
    previousAt = at;
    assert.equal(step.ordinal, index + 1);
    assert.ok(PATHWAY_STATES.includes(step.state));
  }

  // The mechanics of the state: documents that mention the subject, nothing else.
  const target = result.steps[result.steps.length - 1];
  assert.equal(target.state, 'covered');
  assert.equal(target.documents.length, 3);
  assert.equal(target.rationale, 'Target subject; 3 documents in this library mention it.');
  // Strongest mention first, then id; the year travels on the document row.
  assert.deepEqual(target.documents.map((entry) => entry.id), [
    'book:field-robotics',
    'book:principles-of-autonomy',
    'book:probabilistic-robotics'
  ]);
  assert.equal(target.documents[0].year, 2012);
  assert.equal(target.documents[0].kind, 'book');
  assert.ok(target.documents[0].weight > target.documents[2].weight);

  const robotics = stepBy(result, 'robotics');
  assert.equal(robotics.state, 'covered');
  assert.equal(robotics.documents.length, 2);

  const linearAlgebra = stepBy(result, 'linear-algebra');
  assert.equal(linearAlgebra.state, 'missing');
  assert.deepEqual(linearAlgebra.documents, []);
  assert.equal(
    linearAlgebra.rationale,
    'Prerequisite of Autonomous Robotics in the curated subject map; 0 documents in this library mention it.'
  );
  assert.equal(linearAlgebra.label, 'Linear Algebra');

  assert.deepEqual(result.coverage, { covered: 2, partial: 0, missing: 10, total: 12 });
  // Two documented steps is a small shelf, and the payload says so.
  assert.equal(result.confidence, 'low');

  // Vocabulary: co-mentioned concepts of the target, strongest first, with the
  // builder's own mention counts rather than a recount.
  assert.deepEqual(target.concepts.map((entry) => entry.slug || entry.label), ['trajectory', 'lidar']);
  assert.equal(target.concepts[0].mentions, 6);
  assert.equal(target.concepts[0].documents, 3);
  // Robotics' one neighbour is a different concept node, and a step with no
  // concept neighbours reports an empty list rather than omitting the field.
  assert.deepEqual(stepBy(result, 'robotics').concepts.map((entry) => entry.label), ['unrelated']);
  assert.deepEqual(linearAlgebra.concepts, []);

  // The rationale may never claim a document teaches, covers or establishes a
  // subject: the metadata matched, and that is the whole of the evidence.
  for (const step of result.steps) {
    assert.match(step.rationale, /mention/);
    assert.doesNotMatch(step.rationale, /teach|establish|cover|expert/i);
  }
});

test('zero documents is missing and reports a missing paper, one document is partial', () => {
  const thin = createPathwayGenerator({ graph: thinFoundationLibrary() })
    .generate({ topic: 'autonomous robotics' });

  const kinematics = stepBy(thin, 'robot-kinematics');
  assert.equal(kinematics.state, 'partial');
  assert.equal(kinematics.documents.length, 1);
  assert.equal(kinematics.documents[0].id, 'book:kinematics-handbook');
  assert.equal(kinematics.documents[0].title, 'A Handbook of Robot Kinematics');
  assert.equal(
    kinematics.rationale,
    'Prerequisite of Autonomous Robotics in the curated subject map; 1 document in this library mentions it.'
  );

  const geometry = stepBy(thin, 'geometry');
  assert.equal(geometry.state, 'missing');
  assert.deepEqual(geometry.documents, []);

  // The missing-paper list is exactly the missing steps, each with the count that
  // made it a finding and a why that names the curated edge.
  const missingSteps = thin.steps.filter((step) => step.state === 'missing');
  assert.equal(thin.missingPapers.length, missingSteps.length);
  assert.deepEqual(
    thin.missingPapers.map((entry) => entry.subjectId).sort(),
    missingSteps.map((step) => step.subjectId).sort()
  );
  const geometryGap = thin.missingPapers.find((entry) => entry.subjectId === 'geometry');
  assert.equal(geometryGap.label, 'Geometry');
  assert.equal(geometryGap.documents, 0);
  assert.match(geometryGap.why, /Geometry/);
  assert.match(geometryGap.why, /Autonomous Robotics/);
  for (const entry of thin.missingPapers) {
    assert.equal(entry.documents, 0);
    assert.ok(entry.why.length > 0);
  }
  // A partial step is a finding about the library, not a missing paper.
  assert.ok(!thin.missingPapers.some((entry) => entry.subjectId === 'robot-kinematics'));
  assert.equal(thin.coverage.partial, 1);

  // `missingConcepts` is disjoint from `missingPapers`: a curated prerequisite
  // that is already a returned step is reported once, through its step.
  const missingPaperIds = new Set(thin.missingPapers.map((entry) => entry.subjectId));
  for (const entry of thin.missingConcepts) {
    assert.ok(!missingPaperIds.has(entry.subjectId), `${entry.subjectId} is reported once`);
    assert.ok(entry.why.includes(entry.label));
  }
  // Sensor Fusion has no document and no node, and it was dropped by the cap, so
  // it is the case this list exists for.
  assert.ok(thin.missingConcepts.some((entry) => entry.subjectId === 'sensor-fusion'));
  assert.ok(!thin.missingConcepts.some((entry) => entry.subjectId === 'robot-kinematics'));
});

test('every returned document id exists in the fixture graph', () => {
  for (const graph of [roboticsLibrary(), thinFoundationLibrary()]) {
    const ids = nodeIds(graph);
    const result = createPathwayGenerator({ graph }).generate({ topic: 'autonomous robotics' });
    assert.equal(result.ok, true);
    for (const step of result.steps) {
      for (const document of step.documents) {
        assert.ok(ids.has(document.id), `${document.id} is a node in the graph`);
        assert.ok(String(document.id).startsWith('book:'));
        assert.equal(document.kind, 'book');
        assert.ok(document.title.length > 0);
        assert.ok(document.weight > 0 && document.weight <= 1);
      }
      for (const concept of step.concepts) {
        assert.ok(ids.has(concept.id), `${concept.id} is a node in the graph`);
        assert.equal(concept.kind, 'concept');
      }
      // No id is reported twice inside one step.
      const documentIds = step.documents.map((entry) => entry.id);
      assert.equal(new Set(documentIds).size, documentIds.length);
      const conceptIds = step.concepts.map((entry) => entry.id);
      assert.equal(new Set(conceptIds).size, conceptIds.length);
    }
  }
});

test('an unknown topic returns suggestions instead of a fabricated path', () => {
  const graph = roboticsLibrary();
  const result = createPathwayGenerator({ graph }).generate({ topic: 'underwater basket weaving' });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unknown-topic');
  assert.equal(result.steps, undefined);
  assert.equal(result.id, undefined);
  assert.match(result.message, /underwater basket weaving/);

  // Suggestions are the labels of this library's own subject nodes, strongest
  // first, and each one resolves back to the map so it is typeable.
  const graphLabels = graph.nodes
    .filter((node) => node.kind === 'subject')
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
    .map((node) => node.label);
  assert.ok(result.suggestions.length >= 1);
  assert.ok(result.suggestions.length <= 6);
  assert.deepEqual(result.suggestions, [...graphLabels]);
  for (const suggestion of result.suggestions) {
    assert.ok(subjectFor(suggestion), `${suggestion} resolves to a curated subject`);
  }

  // An empty library suggests nothing rather than inventing a map-wide list.
  const empty = createPathwayGenerator({ graph: { id: 'graph-empty', nodes: [], edges: [] } })
    .generate({ topic: 'underwater basket weaving' });
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.suggestions, []);

  // An empty topic is the same refusal, with a different sentence.
  const blank = createPathwayGenerator({ graph }).generate({ topic: '   ' });
  assert.equal(blank.ok, false);
  assert.equal(blank.reason, 'unknown-topic');

  // Resolution order, checked directly on the exported helper: exact name, then a
  // curated phrase inside a sentence, then a fragment of a label.
  assert.equal(matchTopic('Autonomous Robotics', { graph }).source, 'taxonomy');
  assert.equal(matchTopic('autonomous robotics for drones', { graph }).subjectId, 'autonomous-robotics');
  assert.equal(matchTopic('linear alg', { graph }).subjectId, 'linear-algebra');
  assert.equal(matchTopic('robotics', { graph }).subjectId, 'robotics');
  assert.equal(matchTopic('underwater basket weaving', { graph }).ok, false);
});

test('maxSteps keeps the target last and reports that the path was truncated', () => {
  const graph = roboticsLibrary();
  const generator = createPathwayGenerator({ graph });

  const short = generator.generate({ topic: 'autonomous robotics', maxSteps: 5 });
  assert.equal(short.steps.length, 5);
  assert.equal(short.truncated, true);
  assert.equal(short.steps[4].subjectId, 'autonomous-robotics');
  assert.equal(short.steps[4].ordinal, 5);
  // The first foundations survive the cap, because the map puts them first.
  assert.deepEqual(short.steps.slice(0, 4).map((step) => step.subjectId), curatedOrder('autonomous-robotics').slice(0, 4));

  // One step is the target alone: a path never ends on a foundation.
  const single = generator.generate({ topic: 'autonomous robotics', maxSteps: 1 });
  assert.deepEqual(single.steps.map((step) => step.subjectId), ['autonomous-robotics']);
  assert.equal(single.truncated, true);

  // Enough steps for the whole closure: nothing is dropped, and no padding is
  // invented to fill the request.
  const full = generator.generate({ topic: 'autonomous robotics', maxSteps: 24 });
  assert.equal(full.truncated, false);
  assert.equal(full.steps.length, 20);
  assert.deepEqual(full.steps.map((step) => step.subjectId), curatedOrder('autonomous-robotics'));
  assert.equal(full.steps[full.steps.length - 1].subjectId, 'autonomous-robotics');

  // The cap is bounded by the shared limit, so one request cannot become a scan.
  const capped = generator.generate({ topic: 'autonomous robotics', maxSteps: 500 });
  assert.ok(capped.steps.length <= 24);
  // ... and a nonsense count falls back to the default rather than to NaN steps.
  const fallback = generator.generate({ topic: 'autonomous robotics', maxSteps: 'many' });
  assert.equal(fallback.steps.length, 12);
});

test('recommendations are asked for missing steps only and survive a throwing provider', async () => {
  const graph = roboticsLibrary();
  const calls = [];
  const generator = createPathwayGenerator({
    graph,
    recommend: async (request) => {
      calls.push(request);
      return { ok: true, items: [{ title: `${request.topic} survey`, source: 'fixture' }] };
    }
  });

  const result = generator.generate({ topic: 'autonomous robotics' });
  const enriched = await generator.withRecommendations(result);

  assert.equal(enriched.ok, true);
  assert.equal(enriched.recommendationsAvailable, true);
  // The default limit bounds provider round trips, not the path.
  assert.equal(calls.length, 3);
  assert.equal(enriched.steps.length, result.steps.length);
  assert.deepEqual(enriched.steps.map((step) => step.subjectId), result.steps.map((step) => step.subjectId));

  // Only the steps that were asked about carry recommendations, and every one of
  // them is missing: a step the library already fills is not a gap.
  const asked = enriched.steps.filter((step) => step.recommendations);
  assert.equal(asked.length, 3);
  for (const step of asked) {
    assert.equal(step.state, 'missing');
    assert.equal(step.recommendations.ok, true);
    assert.equal(step.recommendations.items[0].source, 'fixture');
  }
  for (const call of calls) {
    const step = stepBy(enriched, call.subjectId);
    assert.equal(call.topic, step.label);
    assert.equal(step.state, 'missing');
  }
  assert.ok(!stepBy(enriched, 'autonomous-robotics').recommendations);
  assert.ok(!stepBy(enriched, 'robotics').recommendations);
  // The input payload is untouched: a provider run is not a mutation.
  assert.ok(result.steps.every((step) => step.recommendations === undefined));

  // A provider that throws for one subject fails that step and nothing else.
  const failing = createPathwayGenerator({
    graph,
    recommend: async ({ subjectId }) => {
      if (subjectId === 'geometry') throw new Error('provider offline');
      return { ok: true, items: [] };
    }
  });
  const survived = await failing.withRecommendations(failing.generate({ topic: 'autonomous robotics' }), { limit: 5 });
  assert.equal(survived.ok, true);
  const broken = survived.steps.find((step) => step.recommendations && step.recommendations.ok === false);
  assert.ok(broken);
  assert.equal(broken.subjectId, 'geometry');
  assert.equal(broken.recommendations.error, 'provider offline');
  assert.equal(survived.steps.filter((step) => step.recommendations).length, 5);

  // Without a provider the payload is returned unchanged but says so, so the UI
  // never renders an empty suggestion box as "nothing to read exists".
  const bare = createPathwayGenerator({ graph });
  const plain = bare.generate({ topic: 'autonomous robotics' });
  const untouched = await bare.withRecommendations(plain);
  assert.equal(untouched.recommendationsAvailable, false);
  assert.deepEqual(untouched.steps, plain.steps);
  assert.equal(untouched.id, plain.id);
});

test('persist writes ordered steps once and does not duplicate on a second save', (t) => {
  const { store } = openStore(t);
  const generator = createPathwayGenerator({ graph: roboticsLibrary() });
  const result = generator.generate({ topic: 'autonomous robotics' });

  const id = generator.persist(store, result);
  assert.equal(id, result.id);
  // Regenerating the same subject against the same graph lands on the same id,
  // which is what makes the row an update instead of a new history entry.
  assert.equal(generator.generate({ topic: 'Autonomous Robotics' }).id, result.id);

  const saved = store.pathwayById(result.id);
  assert.equal(saved.topic, 'autonomous robotics');
  assert.equal(saved.subjectId, 'autonomous-robotics');
  assert.equal(saved.graphId, 'graph-pathway-fixture');
  // The confidence column is REAL, so the label is mapped rather than written as
  // the string 'low'.
  assert.equal(saved.confidence, 0.3);
  assert.match(saved.rationale, /curated prerequisite map/);
  assert.match(saved.rationale, /Autonomous Robotics/);

  assert.equal(saved.steps.length, result.steps.length);
  assert.deepEqual(saved.steps.map((step) => step.ordinal), result.steps.map((step) => step.ordinal));
  assert.deepEqual(saved.steps.map((step) => step.subjectId), result.steps.map((step) => step.subjectId));
  assert.deepEqual(saved.steps.map((step) => step.state), result.steps.map((step) => step.state));
  assert.equal(saved.steps[saved.steps.length - 1].subjectId, 'autonomous-robotics');
  // The documents round-trip, so a reopened path can still link to the library.
  assert.deepEqual(
    saved.steps[saved.steps.length - 1].documents.map((entry) => entry.id),
    ['book:field-robotics', 'book:principles-of-autonomy', 'book:probabilistic-robotics']
  );
  assert.equal(saved.steps[0].rationale, result.steps[0].rationale);

  // A second persist of the same result rewrites the same row: one pathway, one
  // set of steps, no duplicate ordinals fighting the primary key.
  generator.persist(store, result);
  const again = store.pathwayById(result.id);
  assert.equal(store.stats().pathways, 1);
  assert.equal(store.listPathways().length, 1);
  assert.deepEqual(again.steps.map((step) => step.subjectId), saved.steps.map((step) => step.subjectId));
  assert.equal(again.steps.length, saved.steps.length);

  // A different subject is a different path, and a caller without a store or a
  // payload gets a plain error instead of a half-written row.
  const other = generator.generate({ topic: 'robotics' });
  assert.notEqual(other.id, result.id);
  generator.persist(store, other);
  assert.equal(store.stats().pathways, 2);
  assert.throws(() => generator.persist(null, result), /knowledge store/);
  assert.throws(() => generator.persist(store, { ok: false }), /generated pathway/);
  // A payload without ordinals would collide every step on row 0, so it is
  // refused where the message can say so.
  assert.throws(
    () => generator.persist(store, { ok: true, id: 'pathway_manual', steps: [{ subjectId: 'robotics' }] }),
    /ordinal/
  );
});
