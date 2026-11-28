'use strict';

// Evidence-invariant and algorithm regression tests for the unified graph
// (INTERFACE.md §6, §10). Pure CommonJS, no Electron, no database. Skips
// gracefully while the graph module is still being written in parallel.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function optionalRequire(rel) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) return null;
  try { return require(file); } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
}
const builder = optionalRequire('main/discovery-unified/graph/builder.js');
const algorithms = optionalRequire('main/discovery-unified/graph/algorithms.js');
function graphFor(t) {
  if (!builder || typeof builder.buildGraph !== 'function') {
    t.skip('main/discovery-unified/graph/builder.js is not available yet');
    return null;
  }
  return builder;
}

function doc(extra) {
  return Object.assign({
    subtitle: null, publishedAt: '2024-06-01T00:00:00Z', description: '',
    doi: null, isbn: null, identifiers: {}, url: null, license: null, rights: null,
    availability: 'open_access', openAccess: true, fileFormats: ['pdf'],
    previewUrl: null, downloadUrl: null, thumbnailUrl: null, subjects: [], language: 'en',
    citationCount: 0, referencedByCount: 0, relations: [], keywords: [],
    provenance: { connector: 'mock', query: 'retrieval', endpoint: 'mock', fetchedAt: '2026-11-25T00:00:00Z' },
    retrievedAt: '2026-11-25T00:00:00Z', score: null, explanations: [], raw: {}
  }, extra);
}

const DOCUMENTS = [
  doc({
    id: 'arxiv:2401.00001', fingerprint: 'fp:a', kind: 'paper',
    title: 'Graph retrieval study', abstract: 'Retrieval and graph traversal.',
    source: 'arxiv', sourceName: 'arXiv', year: 2024, doi: '10.1000/d1',
    authors: [{ name: 'Ada Lovelace', orcid: '0000-0001-0000-0001', affiliation: 'Analytical University' }],
    entities: [
      { type: 'topic', name: 'retrieval' },
      { type: 'institution', name: 'Analytical University' }
    ],
    references: ['10.1000/shared'],
    relations: [
      { type: 'cites', targetId: 'arxiv:2401.00002', evidence: 'bibliography entry 3' },
      { type: 'related', targetId: 'gutenberg:4', evidence: '' }
    ],
    raw: { journal: 'Journal of Tests', collection: 'Systems', concepts: ['retrieval'] }
  }),
  doc({
    id: 'arxiv:2401.00002', fingerprint: 'fp:b', kind: 'paper',
    title: 'Foundations of traversal', abstract: 'Traversal over citation graphs.',
    source: 'arxiv', sourceName: 'arXiv', year: 2023,
    authors: [{ name: 'Grace Hopper' }],
    entities: [{ type: 'topic', name: 'retrieval' }],
    references: ['10.1000/shared', '10.1000/d1'],
    raw: { journal: 'Journal of Tests' }
  }),
  doc({
    id: 'arxiv:2401.00003', fingerprint: 'fp:c', kind: 'paper',
    title: 'Shared author study', abstract: 'Another retrieval study.',
    source: 'arxiv', sourceName: 'arXiv', year: 2022,
    authors: [{ name: 'Ada Lovelace' }],
    entities: [{ type: 'topic', name: 'retrieval' }]
  }),
  doc({
    id: 'gutenberg:4', fingerprint: 'fp:d', kind: 'book',
    title: 'Metadata-free book', abstract: '', source: 'gutenberg', sourceName: 'Gutenberg', year: 1912
  })
];

test('every emitted edge is backed by a named evidence field', (t) => {
  const graphModule = graphFor(t);
  if (!graphModule) return;
  const graph = graphModule.buildGraph(DOCUMENTS);
  const snapshot = JSON.stringify(graph);
  assert.ok(graph.nodes.length >= 4);
  assert.ok(graph.edges.length >= 5, 'declared metadata produced edges');

  const ids = new Set(graph.nodes.map((n) => n.id));
  const edgeTypes = new Set(['cites', 'related', 'authored', 'published_at', 'part_of', 'same_as', 'derived_from']);
  for (const edge of graph.edges) {
    assert.ok(typeof edge.id === 'string' && edge.id, 'edge has an id');
    assert.ok(ids.has(edge.source) && ids.has(edge.target), `${edge.id} endpoints exist as nodes`);
    assert.notEqual(edge.source, edge.target, 'no self-loop');
    assert.ok(edgeTypes.has(edge.type), `unexpected edge type ${edge.type}`);
    assert.ok(Number.isFinite(edge.weight) && edge.weight >= 0 && edge.weight <= 1);
    assert.ok(typeof edge.evidence === 'string' && edge.evidence.length > 0, `${edge.id} has evidence`);
    assert.match(edge.evidence, /[A-Za-z_][A-Za-z0-9_.[\]]*=/, 'evidence names the source field');
  }
  const authored = graph.edges.filter((e) => e.type === 'authored');
  assert.ok(authored.length >= 3, 'shared author links both papers');
  assert.ok(authored.some((e) => /authors\[0\]\.name=/.test(e.evidence)));
  assert.ok(graph.edges.some((e) => e.type === 'related' && /entities\[0\]\.name=/.test(e.evidence)), 'concept edge cites its field');
  assert.ok(graph.edges.some((e) => e.type === 'cites' && /references\[0\]/.test(e.evidence)), 'citation edge cites its field');
  assert.ok(graph.edges.some((e) => e.type === 'published_at' && /raw\.journal/.test(e.evidence)), 'venue edge cites raw.journal');

  const emptyId = graphModule._ids.documentNodeId(DOCUMENTS[3]);
  assert.ok(!graph.edges.some((e) => e.source === emptyId || e.target === emptyId), 'no edge invented for metadata-free document');
  assert.ok(!graph.edges.some((e) => e.type === 'related' && (e.source === graphModule._ids.documentNodeId(DOCUMENTS[0]) && e.target === emptyId)), 'relation without evidence was dropped');

  assert.deepEqual(graphModule.buildGraph(DOCUMENTS), graph, 'the same input yields the same graph');
  assert.equal(JSON.stringify(graph), snapshot, 'buildGraph did not mutate its input');
  const stats = graphModule.graphStats(graph);
  assert.equal(stats.evidenceCoverage, 1, 'all edges have evidence');
  assert.equal(stats.edgeCount, graph.edges.length);
});

test('filterGraph and expandNode keep only evidence-backed, connected subgraphs', (t) => {
  const graphModule = graphFor(t);
  if (!graphModule) return;
  const graph = graphModule.buildGraph(DOCUMENTS);
  const snapshot = JSON.stringify(graph);

  const papers = graphModule.filterGraph(graph, { nodeKinds: ['paper'] });
  assert.ok(papers.nodes.length > 0 && papers.nodes.every((n) => n.kind === 'paper'));
  const paperIds = new Set(papers.nodes.map((n) => n.id));
  assert.ok(papers.edges.every((e) => paperIds.has(e.source) && paperIds.has(e.target)), 'no dangling filtered edges');

  const cites = graphModule.filterGraph(graph, { edgeTypes: ['cites'], minWeight: 0.5 });
  assert.ok(cites.edges.length > 0);
  assert.ok(cites.edges.every((e) => e.type === 'cites' && e.weight >= 0.5));

  const badEdge = { ...graph.edges[0], id: 'e:bad', evidence: '' };
  const cleaned = graphModule.filterGraph({ nodes: graph.nodes, edges: [...graph.edges, badEdge] }, {});
  assert.ok(!cleaned.edges.some((e) => e.id === 'e:bad'), 'evidence-less edges are filtered out');

  const start = graphModule._ids.documentNodeId(DOCUMENTS[0]);
  const oneHop = graphModule.expandNode(graph, start, { maxDepth: 1 });
  assert.equal(oneHop.found, true);
  assert.ok(oneHop.depth <= 1);
  const selected = new Set(oneHop.nodes.map((n) => n.id));
  assert.ok(selected.has(start));
  assert.ok(oneHop.edges.every((e) => selected.has(e.source) && selected.has(e.target)));
  assert.equal(graphModule.expandNode(graph, 'missing:id', {}).found, false);
  assert.equal(JSON.stringify(graph), snapshot, 'filters/expansion never mutate the input');
});

test('graph algorithms traverse, rank and predict without fabricating edges', (t) => {
  if (!algorithms || typeof algorithms.bfs !== 'function') {
    t.skip('main/discovery-unified/graph/algorithms.js is not available yet');
    return;
  }
  graphFor(t);
  if (!builder) return;
  const graph = builder.buildGraph(DOCUMENTS);
  const snapshot = JSON.stringify(graph);
  const a = builder._ids.documentNodeId(DOCUMENTS[0]);
  const b = builder._ids.documentNodeId(DOCUMENTS[1]);

  const bfs = algorithms.bfs(graph, a, { maxNodes: 50 });
  assert.equal(bfs.found, true);
  assert.equal(bfs.order[0], a);
  assert.equal(bfs.distance[a], 0);
  assert.ok(new Set(bfs.order).size === bfs.order.length, 'BFS visits each node once');
  const dfs = algorithms.dfs(graph, a, { maxNodes: 50 });
  assert.equal(dfs.found, true);
  assert.ok(dfs.order.includes(a));

  const path = algorithms.shortestPath(graph, a, b);
  assert.ok(path && path.path[0] === a && path.path[path.path.length - 1] === b);
  assert.equal(path.length, path.path.length - 1);
  assert.equal(algorithms.shortestPath(graph, a, 'missing:id'), null);

  const ranks = algorithms.pagerank(graph, { iterations: 40 });
  assert.equal(Object.keys(ranks).length, graph.nodes.length);
  assert.ok(Math.abs(Object.values(ranks).reduce((sum, n) => sum + n, 0) - 1) < 1e-3, 'PageRank is normalized');
  assert.ok(Object.values(ranks).every((n) => Number.isFinite(n) && n >= 0));

  const candidates = algorithms.linkPrediction(graph, { topK: 10 });
  assert.ok(Array.isArray(candidates));
  assert.ok(candidates.every((c) => c.candidate === true && c.evidence === null), 'predictions are hypotheses, not claims');
  assert.equal(JSON.stringify(graph), snapshot, 'algorithms never mutate graph.edges');
});
