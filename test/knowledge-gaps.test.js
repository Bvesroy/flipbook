// test/knowledge-gaps.test.js
// The gap engine of the Knowledge Evolution feature, run against graphs built by
// hand in the shape main/knowledge/build.js emits. No database and no network:
// analyzeGaps() is a pure function of the graph, and that is what most of these
// assertions are about.
//
// The property under test is not "find gaps". It is the one this module must not
// violate:
//
//   1. a library with three books on one topic reports the prerequisites of that
//      topic, not the state of the field, and names the subject it derived the
//      claim from;
//   2. a subject the collection already covers is never called thin or missing,
//      which is the failure that makes a gap report untrustworthy;
//   3. "thin" means exactly one document — not zero (absent, a different claim)
//      and not two (covered);
//   4. an adjacent subject is one curated step away from what is present, and a
//      subject that is already present is never suggested back to the reader;
//   5. an empty library says so instead of returning "no gaps", and carries the
//      shared caveat verbatim so the UI cannot render a gap without it;
//   6. every `why` string names its evidence and carries a number, and the three
//      phrases the module may never use appear nowhere;
//   7. two runs over one graph are byte-identical.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { analyzeGaps, GAP_KINDS, coverageByDiscipline } = requireMain('knowledge/gaps.js');
const { GAP_CAVEAT } = requireMain('knowledge/contracts.js');
const { subjectById } = requireMain('knowledge/taxonomy.js');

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

/**
 * A library from a list of documents and their subjects.
 *
 * Subject nodes are emitted once, on first mention, with the curated label, which
 * is what build.js does — the label in the payload is a rendering copy of the
 * taxonomy, and the analysis must reach the same subject either way.
 *
 * A document is read unless it says otherwise: `distinctPages` is the field this
 * module uses to separate "opened once" from "read", so a fixture that leaves it
 * unset would silently test the wrong thing.
 */
function libraryOf(documents) {
  const nodes = [];
  const edges = [];
  const seen = new Set();

  for (const entry of documents) {
    const id = `book:${entry.id}`;
    const read = entry.read !== false;
    nodes.push({
      id,
      kind: 'book',
      refId: entry.id,
      label: entry.title || entry.id,
      weight: entry.weight == null ? 0.6 : entry.weight,
      firstSeenAt: entry.firstSeenAt || '2024-03-01T00:00:00.000Z',
      metrics: {
        opens: read ? 4 : 1,
        pageVisits: read ? 40 : 0,
        distinctPages: read ? 18 : 0,
        minutes: read ? 300 : 0,
        annotations: 0,
        notes: 0,
        highlights: 0,
        bookmarks: 0,
        completed: false
      },
      payload: { title: entry.title || entry.id }
    });

    for (const slug of entry.subjects || []) {
      if (!seen.has(slug)) {
        const curated = subjectById(slug);
        nodes.push({
          id: `subject:${slug}`,
          kind: 'subject',
          refId: slug,
          label: curated ? curated.label : slug,
          sublabel: curated ? curated.discipline : null,
          weight: 0.6,
          firstSeenAt: '2024-03-01T00:00:00.000Z',
          metrics: {},
          payload: { slug }
        });
        seen.add(slug);
      }
      edges.push(edge('mentions', id, `subject:${slug}`, entry.mentionWeight == null ? 0.6 : entry.mentionWeight));
    }
  }

  return { id: 'graph-gaps-fixture', asOf: '2024-12-31T00:00:00.000Z', nodes, edges };
}

/**
 * Three documents on autonomous robotics, two of which also name robotics.
 *
 * Autonomous Robotics has seven curated prerequisites, so this is the case the
 * module exists for: a reader who owns the advanced books on a subject and almost
 * none of the foundations. State Estimation and Sensor Fusion are named by no
 * document here, which is what makes them reportable — while Robotics has two
 * documents and therefore cannot be.
 */
function roboticsLibrary() {
  return libraryOf([
    { id: 'probabilistic-robotics', title: 'Probabilistic Robotics', subjects: ['autonomous-robotics', 'robotics'] },
    { id: 'principles-of-autonomy', title: 'Principles of Robot Autonomy', subjects: ['autonomous-robotics', 'robotics'] },
    { id: 'field-robotics', title: 'Field Robotics', subjects: ['autonomous-robotics'] }
  ]);
}

/**
 * A library that produces one entry in every list at once.
 *
 * Probability and Linear Algebra carry two documents each (so they are covered and
 * can never be gaps), State Estimation carries one (so it is thin coverage on top
 * of covered foundations), and Robotics / Autonomous Robotics carry two (so the
 * prerequisites underneath them are missing). Sensor Fusion is absent but shares
 * two curated prerequisites with State Estimation, so it is adjacent.
 */
function mixedLibrary() {
  return libraryOf([
    { id: 'field-robotics', title: 'Field Robotics', subjects: ['autonomous-robotics', 'robotics'] },
    { id: 'principles-of-autonomy', title: 'Principles of Robot Autonomy', subjects: ['autonomous-robotics', 'robotics'] },
    { id: 'probability-1', title: 'Probability and Random Processes', subjects: ['probability'] },
    { id: 'probability-2', title: 'Introduction to Probability', subjects: ['probability'] },
    { id: 'linear-algebra-1', title: 'Linear Algebra Done Right', subjects: ['linear-algebra'] },
    { id: 'linear-algebra-2', title: 'Matrix Analysis', subjects: ['linear-algebra'] },
    { id: 'estimation-1', title: 'Estimation with Applications to Tracking', subjects: ['state-estimation'] }
  ]);
}

// ------------------------------------------------------------------- helpers --

const gapEntries = (result) => [
  ...result.foundations,
  ...result.thinCoverage,
  ...result.adjacent
];

const slugsOf = (list) => list.map((entry) => entry.slug || entry.subjectSlug);

const foundationBy = (result, slug) => result.foundations.find((entry) => entry.subjectSlug === slug) || null;

const coveredSlugs = (result) => new Set(
  result.subjects.filter((entry) => entry.documents >= 2).map((entry) => entry.slug)
);

// --------------------------------------------------------------------- tests --

test('a robotics library reports state estimation and sensor fusion as missing foundations', () => {
  const result = analyzeGaps(roboticsLibrary());

  assert.equal(result.ok, true);
  assert.equal(result.caveat, GAP_CAVEAT);
  assert.equal(result.basis.documents, 3);
  assert.equal(result.basis.subjects, 2);
  assert.equal(result.basis.edges, 5);
  assert.equal(result.basis.asOf, '2024-12-31T00:00:00.000Z');

  // The subject with the most documents leads the list, because that is the
  // reader's centre of gravity and the claim is derived from it.
  assert.equal(result.subjects[0].slug, 'autonomous-robotics');
  assert.equal(result.subjects[0].documents, 3);
  assert.equal(result.subjects[0].label, 'Autonomous Robotics');
  assert.equal(result.subjects[0].discipline, 'engineering');
  assert.equal(result.subjects[0].share, 1);

  const estimation = foundationBy(result, 'state-estimation');
  assert.ok(estimation, 'state estimation is reported');
  assert.equal(estimation.state, 'missing');
  assert.equal(estimation.documents, 0);
  assert.equal(estimation.label, 'State Estimation');
  // The covered subject the claim was derived from, with its document count.
  assert.deepEqual(estimation.prerequisitesOf, [
    { slug: 'autonomous-robotics', label: 'Autonomous Robotics', documents: 3 }
  ]);
  assert.match(estimation.why, /Autonomous Robotics/);
  assert.match(estimation.why, /3 documents/);
  assert.match(estimation.why, /no document here mentions State Estimation/);
  assert.ok(estimation.evidence.length >= 1);
  assert.ok(estimation.evidence.every((row) => row.documentId.startsWith('book:') && row.title && row.note));
  assert.deepEqual(
    estimation.evidence.map((row) => row.documentId).sort(),
    ['book:field-robotics', 'book:principles-of-autonomy', 'book:probabilistic-robotics']
  );

  const fusion = foundationBy(result, 'sensor-fusion');
  assert.ok(fusion, 'sensor fusion is reported');
  assert.equal(fusion.state, 'missing');
  assert.equal(fusion.documents, 0);

  // One prerequisite can block two covered subjects; it is merged rather than
  // repeated, and both covered subjects stay visible.
  const control = foundationBy(result, 'control-theory');
  assert.ok(control);
  assert.equal(control.state, 'missing');
  assert.deepEqual(control.prerequisitesOf.map((entry) => entry.slug), ['autonomous-robotics', 'robotics']);
  assert.deepEqual(control.prerequisitesOf.map((entry) => entry.documents), [3, 2]);
  assert.match(control.why, /Autonomous Robotics/);
  assert.match(control.why, /Robotics/);
  assert.equal(result.foundations.filter((entry) => entry.subjectSlug === 'control-theory').length, 1);

  // Robotics has two documents, so it is present and never itself a gap.
  assert.ok(!foundationBy(result, 'robotics'));
  assert.ok(!slugsOf(result.thinCoverage).includes('robotics'));
  assert.ok(!slugsOf(result.adjacent).includes('robotics'));

  // Three documents is a small shelf, and the payload says so.
  assert.equal(result.confidence, 'low');
  assert.equal(result.coverage.documents, 3);
  assert.equal(result.coverage.read, 3);
});

test('a subject with two or more documents is never reported as a gap', () => {
  const graph = libraryOf([
    { id: 'estimation-a', title: 'Estimation A', subjects: ['state-estimation', 'probability'] },
    { id: 'estimation-b', title: 'Estimation B', subjects: ['state-estimation'] }
  ]);
  const result = analyzeGaps(graph);

  const covered = coveredSlugs(result);
  assert.deepEqual([...covered], ['state-estimation']);

  // The prerequisite that is present but thin is reported, with its count.
  const probability = foundationBy(result, 'probability');
  assert.ok(probability);
  assert.equal(probability.state, 'thin');
  assert.equal(probability.documents, 1);
  assert.deepEqual(probability.prerequisitesOf, [
    { slug: 'state-estimation', label: 'State Estimation', documents: 2 }
  ]);
  assert.match(probability.why, /2 documents/);
  assert.match(probability.why, /only 1 document/);
  // The one document that mentions the prerequisite is the evidence for "thin".
  assert.equal(probability.evidence[0].documentId, 'book:estimation-a');
  assert.match(probability.evidence[0].note, /only document/);

  const missing = foundationBy(result, 'linear-algebra');
  assert.ok(missing);
  assert.equal(missing.state, 'missing');

  // And the structural guarantee: nothing that the collection already covers is
  // in any of the three lists, at any count of two or more.
  for (const entry of gapEntries(result)) {
    const slug = entry.slug || entry.subjectSlug;
    assert.ok(!covered.has(slug), `${slug} is covered and must not be a gap`);
    assert.ok(entry.documents < 2, `${slug} must carry fewer than 2 documents`);
  }
});

test('thinCoverage fires at exactly one document, not at zero and not at two', () => {
  // Probability and Linear Algebra at two documents each put two of State
  // Estimation's three curated prerequisites in place, which is the threshold.
  const foundations = [
    { id: 'probability-1', title: 'Probability 1', subjects: ['probability'] },
    { id: 'probability-2', title: 'Probability 2', subjects: ['probability'] },
    { id: 'linear-algebra-1', title: 'Linear Algebra 1', subjects: ['linear-algebra'] },
    { id: 'linear-algebra-2', title: 'Linear Algebra 2', subjects: ['linear-algebra'] }
  ];

  const one = analyzeGaps(libraryOf([
    ...foundations,
    { id: 'estimation-1', title: 'Estimation with Applications to Tracking', subjects: ['state-estimation'] }
  ]));
  const thin = one.thinCoverage.find((entry) => entry.slug === 'state-estimation');
  assert.ok(thin, 'one document on a subject with its foundations in place is thin coverage');
  assert.equal(thin.documents, 1);
  assert.equal(thin.label, 'State Estimation');
  assert.match(thin.why, /2 of the 3 curated prerequisites/);
  assert.match(thin.why, /only 1/);
  assert.deepEqual(thin.exampleDocument, {
    documentId: 'book:estimation-1',
    title: 'Estimation with Applications to Tracking'
  });
  // Probability and Linear Algebra each have two documents, and Control Theory
  // has none. Neither side of "exactly one" may appear.
  assert.equal(one.thinCoverage.filter((entry) => entry.slug === 'state-estimation').length, 1);
  assert.ok(!slugsOf(one.thinCoverage).includes('control-theory'));
  assert.ok(!slugsOf(one.thinCoverage).includes('probability'));
  assert.ok(!slugsOf(one.thinCoverage).includes('linear-algebra'));

  const zero = analyzeGaps(libraryOf(foundations));
  assert.ok(!slugsOf(zero.thinCoverage).includes('state-estimation'));
  assert.ok(!slugsOf(zero.foundations).includes('state-estimation'));
  assert.ok(!zero.subjects.some((entry) => entry.slug === 'state-estimation'));

  const two = analyzeGaps(libraryOf([
    ...foundations,
    { id: 'estimation-1', title: 'Estimation 1', subjects: ['state-estimation'] },
    { id: 'estimation-2', title: 'Estimation 2', subjects: ['state-estimation'] }
  ]));
  assert.ok(!slugsOf(two.thinCoverage).includes('state-estimation'));
  assert.ok(!slugsOf(two.foundations).includes('state-estimation'));
  assert.equal(two.subjects.find((entry) => entry.slug === 'state-estimation').documents, 2);
});

test('adjacent suggests control theory for an autonomous robotics library, never robotics itself', () => {
  const graph = libraryOf([
    { id: 'autonomy-1', title: 'Autonomous Navigation: Planning and Control', subjects: ['autonomous-robotics', 'robotics'] },
    { id: 'autonomy-2', title: 'Field Robots in Unstructured Terrain', subjects: ['autonomous-robotics', 'robotics'] },
    { id: 'dsp-1', title: 'Digital Signal Processing for Sensor Data', subjects: ['signal-processing'] }
  ]);
  const result = analyzeGaps(graph);

  const adjacent = slugsOf(result.adjacent);
  assert.ok(adjacent.includes('control-theory'), 'control theory is one curated step from this library');
  // Robotics, Autonomous Robotics and Signal Processing are present, so the
  // module must not suggest them back to the reader.
  assert.ok(!adjacent.includes('robotics'));
  assert.ok(!adjacent.includes('autonomous-robotics'));
  assert.ok(!adjacent.includes('signal-processing'));
  assert.ok(result.subjects.some((entry) => entry.slug === 'signal-processing'));

  const control = result.adjacent.find((entry) => entry.slug === 'control-theory');
  assert.equal(control.documents, 0);
  assert.equal(control.label, 'Control Theory');
  assert.equal(control.discipline, 'engineering');
  // The bridge is named, and the shared prerequisites are curated ids resolved
  // back to labels rather than invented keywords.
  assert.ok(control.coveredBy.some((entry) => entry.slug === 'signal-processing'));
  assert.deepEqual(control.sharedPrerequisites.map((entry) => entry.slug), ['differential-equations', 'linear-algebra']);
  assert.match(control.why, /Control Theory/);
  // Subject labels are proper nouns in every payload this module emits, so the
  // bridge is named the way the UI prints it rather than folded to lower case.
  assert.match(control.why, /Signal Processing \(1 document\)/);
  assert.match(control.why, /no document here mentions Control Theory/);

  // Two shared prerequisites is the floor; one would drag in half the curriculum.
  for (const entry of result.adjacent) {
    assert.ok(entry.sharedPrerequisites.length >= 2, `${entry.slug} shares at least two prerequisites`);
    assert.equal(entry.documents, 0);
    assert.ok(entry.coveredBy.length >= 1);
    assert.ok(entry.why.length > 0);
  }
  // One shared prerequisite is not enough, so the neighbours that only touch this
  // library through a single prerequisite stay out of the list.
  assert.ok(!adjacent.includes('calculus'));
  assert.ok(!adjacent.includes('differential-equations'));
});

test('an empty library returns the empty shape, the shared caveat and an explanation', () => {
  const result = analyzeGaps({ id: 'graph-empty', asOf: null, nodes: [], edges: [] });

  assert.equal(result.ok, true);
  assert.deepEqual(result.subjects, []);
  assert.deepEqual(result.foundations, []);
  assert.deepEqual(result.thinCoverage, []);
  assert.deepEqual(result.adjacent, []);
  assert.deepEqual(result.coverage, { documents: 0, read: 0, subjects: [], disciplines: [] });
  assert.equal(result.basis.documents, 0);
  assert.equal(result.basis.subjects, 0);
  assert.equal(result.confidence, 'low');
  assert.match(result.explanation, /no documents yet/);
  // Byte-identical, because the UI displays this string verbatim and a drifted
  // copy would be a different claim.
  assert.equal(result.caveat, GAP_CAVEAT);

  // A malformed or absent graph is the same case, not an exception: an analysis
  // endpoint that throws on a half-built graph takes the panel down with it.
  for (const value of [null, undefined, {}, { nodes: null, edges: null }]) {
    const empty = analyzeGaps(value);
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.foundations, []);
    assert.equal(empty.caveat, GAP_CAVEAT);
  }

  // A graph with vocabulary but no documents is also an empty library: a concept
  // node is not something the reader owns.
  const conceptsOnly = analyzeGaps({
    id: 'graph-concepts',
    nodes: [{ id: 'concept:kalman-filtering', kind: 'concept', refId: 'kalman-filtering', label: 'kalman filtering' }],
    edges: []
  });
  assert.equal(conceptsOnly.ok, true);
  assert.deepEqual(conceptsOnly.foundations, []);
  assert.equal(conceptsOnly.basis.documents, 0);
  assert.equal(conceptsOnly.basis.concepts, 1);
});

test('every why names evidence with a number, and the forbidden phrases are absent', () => {
  const result = analyzeGaps(mixedLibrary());
  assert.ok(result.foundations.length > 0);
  assert.ok(result.thinCoverage.length > 0);
  assert.ok(result.adjacent.length > 0);

  // The three sentences this module may never produce, in any register.
  const forbidden = [/unexplored/i, /unknown field/i, /no research exists/i];

  for (const entry of gapEntries(result)) {
    assert.match(entry.why, /\d/, `${entry.slug || entry.subjectSlug} names a count`);
    for (const pattern of forbidden) {
      assert.doesNotMatch(entry.why, pattern);
    }
  }

  // A foundation also names the covered subject it was derived from, so the claim
  // can be checked against the list rather than taken on trust.
  for (const entry of result.foundations) {
    assert.match(entry.why, new RegExp(entry.prerequisitesOf[0].label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.ok(entry.prerequisitesOf.every((covered) => covered.documents >= 2));
  }

  // The caveat travels with the analysis, not with the caller.
  assert.equal(result.caveat, GAP_CAVEAT);
  // Every claimed kind is one the payload can actually produce.
  assert.deepEqual([...GAP_KINDS], [
    'foundation-missing',
    'foundation-thin',
    'thin-coverage',
    'adjacent-subject'
  ]);
});

test('two runs over one graph produce identical output', () => {
  for (const graph of [mixedLibrary(), roboticsLibrary()]) {
    const first = analyzeGaps(graph);
    const second = analyzeGaps(graph);
    assert.deepEqual(first, second);
    assert.equal(JSON.stringify(first), JSON.stringify(second));
  }

  // The caps are part of the contract and are applied per list, not globally.
  const capped = analyzeGaps(mixedLibrary(), { limit: 1 });
  assert.ok(capped.subjects.length <= 1);
  assert.ok(capped.foundations.length <= 1);
  assert.ok(capped.thinCoverage.length <= 1);
  assert.ok(capped.adjacent.length <= 1);
  assert.equal(capped.basis.documents, analyzeGaps(mixedLibrary()).basis.documents);

  // Adjacent has its own ceiling: a suggestion list longer than a dozen entries
  // is the whole map, not a suggestion.
  const wide = analyzeGaps(mixedLibrary(), { limit: 40 });
  assert.ok(wide.adjacent.length <= 12);
});

test('discipline coverage counts a document once per discipline', () => {
  const result = analyzeGaps(mixedLibrary());

  const engineering = result.coverage.disciplines.find((entry) => entry.id === 'engineering');
  const mathematics = result.coverage.disciplines.find((entry) => entry.id === 'mathematics');
  assert.ok(engineering);
  assert.ok(mathematics);
  assert.equal(engineering.label, 'Engineering');
  // Autonomous Robotics and Robotics share both of their documents, so summing
  // per-subject counts would say 5; the distinct set is 2 + 1 for State Estimation.
  assert.equal(engineering.documents, 3);
  assert.equal(engineering.subjects, 3);
  assert.equal(mathematics.documents, 4);
  assert.equal(mathematics.subjects, 2);
  // Most documents first, then most subjects, then id.
  assert.equal(result.coverage.disciplines[0].documents, 4);

  // The per-subject shares are of the whole library, so they never exceed one and
  // never need to add up to one either (a document may name no subject).
  for (const subject of result.coverage.subjects) {
    assert.ok(subject.share >= 0 && subject.share <= 1);
    assert.equal(subject.share, Math.round(subject.share * 1e6) / 1e6);
  }
  assert.equal(result.coverage.documents, 7);
  assert.equal(result.coverage.read, 7);

  // The helper is usable on its own, and deduplicates the ids it is given.
  const grouped = coverageByDiscipline([
    { slug: 'robotics', discipline: 'engineering', documentIds: ['book:a', 'book:b'] },
    { slug: 'autonomous-robotics', discipline: 'engineering', documentIds: ['book:a', 'book:b'] },
    { slug: 'probability', discipline: 'mathematics', documentIds: ['book:c'] }
  ]);
  assert.deepEqual(grouped, [
    { id: 'engineering', label: 'Engineering', documents: 2, subjects: 2 },
    { id: 'mathematics', label: 'Mathematics', documents: 1, subjects: 1 }
  ]);
  // Without ids the counts cannot be deduplicated, and the fallback is a sum
  // rather than a silent guess.
  const fallback = coverageByDiscipline([{ slug: 'robotics', discipline: 'engineering', documents: 2 }]);
  assert.equal(fallback[0].documents, 2);
});
