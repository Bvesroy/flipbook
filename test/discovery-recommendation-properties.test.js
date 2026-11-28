'use strict';

// Property-style invariants for the recommendation fixes in this swarm run:
//   - group() buckets into declared categories only, without duplication
//   - explicit citesTarget/citedByTarget survive normalize() and drive the
//     citation categories, while title wording alone never invents an edge
//   - a matched excludedTopics entry carries a signed penalty and never
//     raises the score relative to the same candidate scored without exclusions
//
// Run with:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test test/discovery-recommendation-properties.test.js

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createRecommendationEngine } = requireMain('research/recommendations.js');
const { createRankingEngine } = requireMain('research/ranking.js');
const { CATEGORIES } = requireMain('research/constants.js');
const { normalize } = requireMain('research/normalizer.js');

const DECLARED_IDS = new Set(CATEGORIES.map((entry) => entry.id));
const NOW = () => Date.parse('2024-06-01T00:00:00Z');

test('group() emits only declared category ids, unique groups, and the exact input objects', () => {
  const engine = createRecommendationEngine({ now: NOW });
  const anchor = normalize({
    source: 'arxiv',
    title: 'Transformer attention mechanisms for sequence transduction',
    authors: ['Ada Lovelace'],
    year: 2020
  });

  // Several synthetic papers spanning several primary categories.
  const inputs = [
    normalize({ source: 'arxiv', title: 'Scaling laws for attention', authors: ['Grace Hopper'], year: 2022, citesTarget: true }),
    normalize({ source: 'arxiv', title: 'Early sequence models', authors: ['Alan Turing'], year: 2015, citedByTarget: true }),
    normalize({ source: 'arxiv', title: 'A survey of neural attention', authors: ['Katherine Johnson'], year: 2019, citationCount: 20 }),
    normalize({ source: 'arxiv', title: 'Attention with sparse matrices', authors: ['Ada Lovelace'], year: 2021, citationCount: 900 }),
    normalize({ source: 'arxiv', title: 'Quantum error correction codes', authors: ['Bob Ross'], year: 2023, citationCount: 5 })
  ];

  const groups = engine.group(inputs, anchor);
  assert.ok(Array.isArray(groups), 'group() returns an array of categories');

  const ids = groups.map((group) => group.id);
  for (const id of ids) {
    assert.ok(DECLARED_IDS.has(id), `group id ${JSON.stringify(id)} is declared in CATEGORIES`);
  }
  assert.equal(new Set(ids).size, ids.length, 'group ids are unique');

  const seen = new Set();
  let placed = 0;
  for (const group of groups) {
    assert.ok(Array.isArray(group.items), `items of ${group.id} is an array`);
    for (const item of group.items) {
      assert.ok(inputs.includes(item), `${group.id} contains the exact object that was passed in`);
      assert.ok(!seen.has(item), 'a paper is drawn in at most one primary group');
      seen.add(item);
      placed += 1;
    }
  }
  assert.ok(placed > 0, 'the synthetic fixtures produced at least one grouped item');
  assert.equal(placed, seen.size, 'no item is duplicated across groups');

  assert.deepEqual(engine.group([], anchor), [], 'empty input yields no groups');
  assert.deepEqual(engine.group(), [], 'omitted input yields no groups');
  assert.deepEqual(engine.group(null, anchor), [], 'null input yields no groups');
});

test('categoriesFor() preserves declared citation flags through normalize() and ignores citation words in titles', () => {
  const engine = createRecommendationEngine({ now: NOW });
  const anchor = normalize({
    source: 'arxiv',
    title: 'Transformer attention mechanisms for sequence transduction',
    authors: ['Ada Lovelace'],
    year: 2020
  });

  const declaredCases = [
    { flag: 'citesTarget', expected: 'citing', opposite: 'cited', title: 'Scaling laws for attention' },
    { flag: 'citedByTarget', expected: 'cited', opposite: 'citing', title: 'Early sequence models' }
  ];
  for (const spec of declaredCases) {
    const raw = {
      source: 'arxiv',
      title: spec.title,
      authors: ['Jane Roe'],
      year: 2021,
      [spec.flag]: true
    };
    const paper = normalize(raw);
    assert.equal(paper[spec.flag], true, `${spec.flag} survives normalize()`);
    const categories = engine.categoriesFor(paper, anchor);
    assert.ok(categories.includes(spec.expected), `declared ${spec.flag} yields the ${spec.expected} category`);
    assert.ok(!categories.includes(spec.opposite), `declared ${spec.flag} does not imply ${spec.opposite}`);
  }

  const negative = normalize({
    source: 'arxiv',
    title: 'An unrelated study of sparse matrices',
    authors: ['Jane Roe'],
    year: 2021,
    citesTarget: false,
    citedByTarget: false
  });
  assert.equal(negative.citesTarget, false, 'an explicit false citesTarget survives normalize()');
  assert.equal(negative.citedByTarget, false, 'an explicit false citedByTarget survives normalize()');
  const negativeCats = engine.categoriesFor(negative, anchor);
  assert.ok(!negativeCats.includes('citing'), 'false citesTarget does not produce citing');
  assert.ok(!negativeCats.includes('cited'), 'false citedByTarget does not produce cited');

  // Titles that merely talk about citing / references are not bibliographic facts.
  const titleOnly = [
    'Cites and Is Cited By: A Survey of Reference Networks',
    'How papers cite references and get cited by other work',
    'Citation analysis of bibliographic references in modern science'
  ];
  for (const title of titleOnly) {
    const paper = normalize({ source: 'arxiv', title, authors: ['Jane Roe'], year: 2021 });
    assert.equal(paper.citesTarget, null, 'normalize() does not infer citesTarget from title words');
    assert.equal(paper.citedByTarget, null, 'normalize() does not infer citedByTarget from title words');
    const categories = engine.categoriesFor(paper, anchor);
    assert.ok(!categories.includes('citing'), `title words alone do not create a citing category: ${title}`);
    assert.ok(!categories.includes('cited'), `title words alone do not create a cited category: ${title}`);
  }
});

test('ranking.score() penalizes every matched excludedTopic without raising the score', () => {
  const ranking = createRankingEngine();
  const anchor = {
    title: 'Graph neural networks for molecular property prediction',
    abstract: 'Message passing over molecular graphs to predict properties.',
    domains: [{ id: 'cs.LG' }],
    keywords: ['graph neural networks', 'molecular'],
    year: 2020
  };

  // Each fixture matches the excluded topic through a different field.
  const fixtures = [
    {
      title: 'Secure aggregation protocols for distributed training',
      domains: [{ id: 'cryptography-security' }],
      keywords: ['secure aggregation'],
      excluded: 'cryptography'
    },
    {
      title: 'Fault tolerant logical qubits',
      domains: [{ id: 'physics' }],
      keywords: ['quantum error correction'],
      excluded: 'quantum'
    },
    {
      title: 'Blockchain consensus without trusted parties',
      domains: [{ id: 'distributed-systems' }],
      keywords: ['consensus'],
      excluded: 'blockchain'
    },
    {
      title: 'Differential privacy for medical records',
      domains: [{ id: 'cs.DB' }],
      keywords: ['private data analysis'],
      excluded: 'privacy'
    }
  ];

  for (const fixture of fixtures) {
    const candidate = {
      title: fixture.title,
      abstract: 'A synthetic study with no overlap with the open paper.',
      authors: ['Researcher One'],
      domains: fixture.domains,
      keywords: fixture.keywords,
      year: 2021
    };
    const base = ranking.score(candidate, anchor, { personalized: false });
    const penalized = ranking.score(candidate, anchor, { personalized: false, excludedTopics: [fixture.excluded] });

    assert.equal(base.signals.userTopics.value, null, 'no excluded topic means no userTopics evidence');
    assert.ok(
      penalized.signals.userTopics.excluded.includes(fixture.excluded),
      `matched exclusion ${fixture.excluded} is reported in signals`
    );
    assert.ok(penalized.signals.userTopics.value < 0, `matched exclusion ${fixture.excluded} carries a negative signal`);
    assert.ok(
      penalized.score <= base.score,
      `score with exclusion (${penalized.score}) <= score without (${base.score})`
    );
  }
});
