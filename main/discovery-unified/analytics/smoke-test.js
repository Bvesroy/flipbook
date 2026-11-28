'use strict';

/**
 * Plain-Node smoke test for analytics/metrics.js. Run:
 *   node main/discovery-unified/analytics/smoke-test.js
 *
 * The fixture is a tiny evidence-backed graph: every edge names a real field
 * path in its `evidence` string, mirroring graph/builder.js output. Nothing in
 * this test depends on Electron, sqlite or a network.
 */

const assert = require('assert');
const {
  createMetrics,
  aggregateSourceStats,
  rankStability,
  explainConnection,
  summarizeSearch
} = require('./metrics');

/** @returns {{nodes:Array, edges:Array}} */
function fixtureGraph() {
  return {
    nodes: [
      { id: 'paper:a', kind: 'paper', label: 'Paper A', evidence: 'id="a"', props: {} },
      { id: 'paper:b', kind: 'paper', label: 'Paper B', evidence: 'id="b"', props: {} },
      { id: 'topic:g', kind: 'topic', label: 'Graph Theory', evidence: 'raw.concepts[0]="Graph Theory"', props: {} }
    ],
    edges: [
      { id: 'e:related-a', source: 'paper:a', target: 'topic:g', type: 'related', weight: 1,
        evidence: 'raw.concepts[0]="Graph Theory"', props: {} },
      { id: 'e:related-b', source: 'topic:g', target: 'paper:b', type: 'related', weight: 0.8,
        evidence: 'raw.topics[1]="Graph Theory"', props: {} },
      { id: 'e:cites', source: 'paper:a', target: 'paper:b', type: 'cites', weight: 1,
        evidence: 'references[0]="doi:10.1/b"', props: {} }
    ]
  };
}

/** @returns {Array<object>} */
function fixtureEvents() {
  return [
    { type: 'status', source: 'openalex', status: 'searching', ms: 100 },
    { type: 'status', source: 'openalex', status: 'complete', ms: 200 },
    { type: 'status', source: 'crossref', status: 'searching' },
    { type: 'status', source: 'crossref', status: 'failed', error: { code: 'rate_limited' } },
    { type: 'results', source: 'openalex', documents: [{ id: 1 }, { id: 2 }, { id: 3 }] },
    { type: 'results', source: 'crossref', count: 0 },
    { type: 'dedupe', removed: 2 },
    { type: 'ranked', ms: 12 },
    { type: 'done', partial: true }
  ];
}

function testStableIds() {
  const stable = rankStability(['paper:a', 'paper:b'], ['paper:a', 'paper:b']);
  assert.equal(stable.commonCount, 2);
  assert.deepStrictEqual(stable.added, []);
  assert.deepStrictEqual(stable.removed, []);
  assert.equal(stable.overlap, 1);
  assert.equal(stable.orderPreserved, 1);

  const reordered = rankStability(['paper:a', 'paper:b'], ['paper:b', 'paper:a']);
  assert.equal(reordered.commonCount, 2);
  assert.equal(reordered.concordantPairs, 0);
  assert.equal(reordered.discordantPairs, 1);
  assert.equal(reordered.orderPreserved, 0);

  const empty = rankStability([], []);
  assert.equal(empty.overlap, null);
  assert.equal(empty.orderPreserved, null);
  console.log('ok rankStability: stable ids, reorder, honest empty nulls');
}

function testSourceAggregation() {
  const events = fixtureEvents();
  const stats = aggregateSourceStats(events);
  assert.equal(stats.searches, 2);
  assert.equal(stats.completed, 1);
  assert.equal(stats.failed, 2); // one failed leg + done.partial
  assert.equal(stats.results, 3);
  assert.equal(stats.deduped, 2);
  assert.equal(stats.rankings, 1);
  assert.equal(stats.avgRankMs, 12);

  const openalex = stats.sources.find((row) => row.source === 'openalex');
  assert.equal(openalex.attempts, 1);
  assert.equal(openalex.successRate, 1);
  assert.equal(openalex.avgMs, 300);
  const crossref = stats.sources.find((row) => row.source === 'crossref');
  assert.equal(crossref.successRate, 0);
  assert.equal(crossref.reasons.rate_limited, 1);
  // Events without a source create a bucket with no attempts: rate stays null.
  assert.equal(stats.sources.find((row) => row.source === 'unknown').successRate, null);

  // Preserved export: the stateful collector produces the identical snapshot.
  const collector = createMetrics();
  for (const event of events) collector.ingest(event);
  assert.deepStrictEqual(collector.snapshot(), stats);
  console.log('ok aggregateSourceStats: per-source stats + createMetrics parity');
}

function testExplanation() {
  const graph = fixtureGraph();
  const before = JSON.stringify(graph);

  const direct = explainConnection(graph.nodes[0], graph.nodes[1], graph);
  assert.equal(direct.reason, 'Paper A cites Paper B');
  assert.deepStrictEqual(direct.evidence, ['references[0]="doi:10.1/b"']);
  assert.equal(direct.confidence, 1);

  // Remove the direct citation: the explanation must follow the two real
  // related edges and quote BOTH of their evidence strings verbatim.
  const indirectGraph = { nodes: graph.nodes, edges: graph.edges.filter((edge) => edge.type !== 'cites') };
  const indirect = explainConnection('paper:a', 'paper:b', indirectGraph);
  assert.equal(indirect.reason, 'Paper A is related to Graph Theory → Graph Theory is related to Paper B');
  assert.deepStrictEqual(indirect.evidence, [
    'raw.concepts[0]="Graph Theory"',
    'raw.topics[1]="Graph Theory"'
  ]);
  assert.equal(indirect.confidence, 0.4); // weakest hop weight 0.8 / 2 hops

  // An edge with no evidence is not a connection: no invented reason or proof.
  const unevidenced = { nodes: graph.nodes, edges: graph.edges.map((edge, i) => i === 2
    ? Object.assign({}, edge, { evidence: '' }) : edge) };
  const none = explainConnection('paper:a', 'paper:b', unevidenced);
  assert.deepStrictEqual(none.evidence, []);
  assert.equal(none.confidence, 0);
  assert.match(none.reason, /No evidence-backed connection/);

  assert.equal(JSON.stringify(graph), before); // read-only
  console.log('ok explainConnection: direct + indirect real evidence, no invention, read-only');
}

function testSummary() {
  const stats = aggregateSourceStats(fixtureEvents());
  const summary = summarizeSearch(Object.assign({}, stats, {
    query: 'graph theory', total: 3, elapsedMs: 450, partial: true
  }));
  assert.equal(summary.query, 'graph theory');
  assert.equal(summary.state, 'partial');
  assert.equal(summary.headline, '3 results from 3 sources in 450 ms (partial)');
  assert.equal(summary.deduped, 2);
  assert.equal(summary.warnings.length, 2);
  assert.equal(summary.sources.length, 3);

  const fromEvents = summarizeSearch(fixtureEvents());
  assert.equal(fromEvents.resultCount, null);
  assert.equal(fromEvents.failed, 2);
  assert.equal(fromEvents.headline, 'Search summary unavailable');
  console.log('ok summarizeSearch: UI copy from observed facts only');
}

function main() {
  testStableIds();
  testSourceAggregation();
  testExplanation();
  testSummary();
  console.log('analytics smoke test: 4/4 groups passed');
}

try {
  main();
} catch (err) {
  console.error('analytics smoke test FAILED:', err && err.stack || err);
  process.exitCode = 1;
}
