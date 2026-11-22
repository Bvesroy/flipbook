// test/knowledge-clusters.test.js
// The cluster engine of the Knowledge Evolution feature, computed against graphs
// built by hand in the shape main/knowledge/build.js emits. No database and no
// network: compute() is a pure function of the graph, and that is exactly the
// property most of these assertions are about.
//
// What is checked, and why each one matters:
//
//   1. two runs on one graph produce identical bytes, because a cluster id is
//      content-addressed and a recompute must not churn the stored rows;
//   2. two obvious topic groups do not merge, and the paper that straddles them
//      says so instead of quietly picking a side;
//   3. nothing is lost: every eligible node is either in a cluster or named in
//      the unclustered bucket, which is the only way "no node was dropped" can
//      be verified rather than promised;
//   4. a label is quoted from the curated vocabulary, not invented from a
//      keyword that happened to score;
//   5. cohesion is a bounded ratio, and a closed group scores 1;
//   6. authors, notes, highlights and collections hang off a document's cluster
//      as satellites and never become clusters of their own, and an ambiguous
//      one is skipped rather than guessed.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createClusterEngine, clusterIdFor, nameFor, CLUSTER_NODE_KINDS } = requireMain('knowledge/clusters.js');

// ------------------------------------------------------------------ fixture --

/** A node in the shape build.js emits, reduced to the fields clusters.js reads. */
function node(kind, ref, label, weight = 0.5) {
  return { id: `${kind}:${ref}`, kind, refId: ref, label, weight, metrics: {}, payload: {} };
}

/** An edge in the shape build.js emits. */
function edge(kind, from, to, confidence = 0.9, weight = 0.6) {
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

const doc = (ref, title) => node('book', ref, title, 0.6);

/**
 * Two research groups with one paper across them, plus the satellite kinds.
 *
 * The robotics side is held together by three shared subjects, the poetry side
 * by a subject and two concepts, and `book:bridge-paper` mentions vocabulary
 * from both. That single shared paper is what makes the whole thing one
 * connected component, which is the hard case for label propagation.
 */
function topicGraph() {
  const nodes = [
    doc('probabilistic-robotics', 'Probabilistic Robotics'),
    doc('state-estimation-robotics', 'State Estimation for Robotics'),
    doc('principles-of-robot-autonomy', 'Principles of Robot Autonomy'),
    doc('waste-land', 'The Waste Land'),
    doc('ariel', 'Ariel'),
    doc('bridge-paper', 'Sensor Fusion and Metaphor: A Reading'),
    // A document nothing points at: its own component of one.
    doc('unread-paper', 'An Unread Paper'),

    node('subject', 'robotics', 'Robotics', 0.7),
    node('subject', 'state-estimation', 'State Estimation', 0.7),
    node('subject', 'sensor-fusion', 'Sensor Fusion', 0.6),
    node('subject', 'poetry', 'Poetry', 0.6),
    node('subject', 'literary-modernism', 'Literary Modernism', 0.5),
    node('concept', 'kalman-filtering', 'kalman filtering', 0.4),
    node('concept', 'metaphor', 'metaphor', 0.4),
    node('concept', 'enjambment', 'enjambment', 0.3),

    node('author', 'thrun', 'Sebastian Thrun', 0.2),
    node('author', 'dibble', 'Jordan Dibble', 0.2),
    node('author', 'eliot', 'T. S. Eliot', 0.2),
    // Papers in both groups: their documents disagree, so this author has no
    // single correct cluster and must be skipped.
    node('author', 'cross', 'Sam Cross', 0.2),
    node('note', 'n1', 'a note on the burial of the dead', 0.3),
    node('highlight', 'h1', 'a highlighted passage', 0.2),
    node('collection', 'shelf-robotics', 'Robotics Shelf', 0.1),
    node('collection', 'shelf-mixed', 'Mixed Shelf', 0.1)
  ];

  const edges = [
    edge('mentions', 'book:probabilistic-robotics', 'subject:robotics', 0.9, 0.8),
    edge('mentions', 'book:probabilistic-robotics', 'subject:state-estimation', 0.85, 0.7),
    edge('mentions', 'book:probabilistic-robotics', 'concept:kalman-filtering', 0.7, 0.6),
    edge('mentions', 'book:state-estimation-robotics', 'subject:robotics', 0.9, 0.8),
    edge('mentions', 'book:state-estimation-robotics', 'subject:state-estimation', 1, 0.9),
    edge('mentions', 'book:principles-of-robot-autonomy', 'subject:robotics', 0.9, 0.8),
    edge('mentions', 'book:principles-of-robot-autonomy', 'subject:sensor-fusion', 0.85, 0.7),
    edge('mentions', 'book:principles-of-robot-autonomy', 'concept:kalman-filtering', 0.7, 0.6),
    edge('mentions', 'book:waste-land', 'subject:poetry', 1, 0.9),
    edge('mentions', 'book:waste-land', 'subject:literary-modernism', 0.8, 0.7),
    edge('mentions', 'book:waste-land', 'concept:metaphor', 0.7, 0.6),
    edge('mentions', 'book:ariel', 'subject:poetry', 1, 0.9),
    edge('mentions', 'book:ariel', 'concept:metaphor', 0.7, 0.6),
    edge('mentions', 'book:ariel', 'concept:enjambment', 0.7, 0.6),
    edge('mentions', 'book:bridge-paper', 'subject:sensor-fusion', 0.8, 0.6),
    edge('mentions', 'book:bridge-paper', 'subject:state-estimation', 0.8, 0.6),
    edge('mentions', 'book:bridge-paper', 'subject:poetry', 0.8, 0.6),
    edge('mentions', 'book:bridge-paper', 'concept:metaphor', 0.8, 0.6),
    // An inference edge between two subjects on the same side: included, at half
    // strength, because co-occurrence is a reason to look and not a fact.
    edge('co-mentioned', 'subject:robotics', 'subject:state-estimation', 0.5, 0.5),
    edge('co-mentioned', 'subject:poetry', 'concept:metaphor', 0.5, 0.5),
    edge('about-subject', 'book:bridge-paper', 'subject:robotics', 0.4, 0.5),

    edge('authored-by', 'book:probabilistic-robotics', 'author:thrun', 0.95, 0.6),
    edge('authored-by', 'book:probabilistic-robotics', 'author:dibble', 0.95, 0.6),
    edge('authored-by', 'book:state-estimation-robotics', 'author:dibble', 0.95, 0.5),
    edge('authored-by', 'book:waste-land', 'author:eliot', 0.95, 0.7),
    edge('authored-by', 'book:waste-land', 'author:cross', 0.95, 0.6),
    edge('authored-by', 'book:principles-of-robot-autonomy', 'author:cross', 0.95, 0.6),

    edge('annotated-with', 'note:n1', 'book:waste-land', 1, 0.6),
    edge('annotated-with', 'highlight:h1', 'book:ariel', 1, 0.4),

    edge('member-of', 'book:probabilistic-robotics', 'collection:shelf-robotics', 0.95, 0.4),
    edge('member-of', 'book:principles-of-robot-autonomy', 'collection:shelf-robotics', 0.95, 0.4),
    edge('member-of', 'book:probabilistic-robotics', 'collection:shelf-mixed', 0.95, 0.4),
    edge('member-of', 'book:waste-land', 'collection:shelf-mixed', 0.95, 0.4)
  ];

  return { id: 'graph-clusters-fixture', nodes, edges };
}

/** Three documents citing each other and nothing else: one closed group. */
function triangleGraph() {
  return {
    id: 'graph-clusters-triangle',
    nodes: [doc('a', 'Alpha'), doc('b', 'Beta'), doc('c', 'Gamma')],
    edges: [
      edge('cites', 'book:a', 'book:b', 0.95, 0.7),
      edge('cites', 'book:b', 'book:c', 0.95, 0.7),
      edge('cites', 'book:c', 'book:a', 0.95, 0.7)
    ]
  };
}

/** A vocabulary-only pair, and a document with a single concept. */
function looseGraph() {
  return {
    id: 'graph-clusters-loose',
    nodes: [
      node('concept', 'x', 'x', 0.3),
      node('concept', 'y', 'y', 0.3),
      node('concept', 'z', 'z', 0.3),
      doc('d1', 'D1')
    ],
    edges: [
      edge('co-mentioned', 'concept:x', 'concept:y', 0.5, 0.4),
      edge('mentions', 'book:d1', 'concept:z', 0.7, 0.5)
    ]
  };
}

// ------------------------------------------------------------------- helpers --

const eligibleIds = (graph) => graph.nodes
  .filter((entry) => CLUSTER_NODE_KINDS.includes(entry.kind))
  .map((entry) => entry.id)
  .sort();

const researchMembers = (clusters) => clusters.flatMap(
  (cluster) => cluster.members.filter((member) => member.role !== 'satellite').map((member) => member.nodeId)
);

const clusterOf = (clusters, nodeId) => clusters.find(
  (cluster) => cluster.members.some((member) => member.nodeId === nodeId)
) || null;

const roleOf = (cluster, nodeId) => {
  const member = cluster && cluster.members.find((entry) => entry.nodeId === nodeId);
  return member ? member.role : null;
};

// --------------------------------------------------------------------- tests --

test('the same graph always produces the same clusters', () => {
  const graph = topicGraph();
  const first = createClusterEngine({ graph }).compute({ minSize: 3 });
  const second = createClusterEngine({ graph }).compute({ minSize: 3 });

  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.clusters.length, second.clusters.length);
  assert.ok(first.clusters.length > 0);

  for (let index = 0; index < first.clusters.length; index += 1) {
    const left = first.clusters[index];
    const right = second.clusters[index];
    assert.equal(left.id, right.id);
    assert.equal(left.label, right.label);
    assert.equal(left.color, right.color);
    assert.equal(left.cohesion, right.cohesion);
    assert.deepEqual(left.members.map((member) => member.nodeId), right.members.map((member) => member.nodeId));
    // Clustered members come first, strongest first; satellites follow, heaviest
    // attachment first. A stable payload is also a stable order.
    const roles = left.members.map((member) => member.role);
    const firstSatellite = roles.indexOf('satellite');
    const clustered = firstSatellite === -1 ? left.members : left.members.slice(0, firstSatellite);
    const satellites = firstSatellite === -1 ? [] : left.members.slice(firstSatellite);
    assert.ok(satellites.every((member) => member.role === 'satellite'));
    for (const segment of [clustered, satellites]) {
      const scores = segment.map((member) => member.score);
      assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
    }
  }

  // A cluster id is content-addressed: graph id plus the sorted member set, so
  // the same members in another order are the same cluster.
  assert.match(first.clusters[0].id, /^kc_[0-9a-f]{16}$/);
  assert.equal(
    clusterIdFor(graph.id, ['book:waste-land', 'subject:poetry']),
    clusterIdFor(graph.id, ['subject:poetry', 'book:waste-land'])
  );
  assert.notEqual(
    clusterIdFor(graph.id, ['book:waste-land']),
    clusterIdFor('another-graph', ['book:waste-land'])
  );

  // A seed rotates the update order without making the result irreproducible.
  const seeded = createClusterEngine({ graph }).compute({ minSize: 3, seed: 7 });
  const seededAgain = createClusterEngine({ graph }).compute({ minSize: 3, seed: 7 });
  assert.equal(JSON.stringify(seeded), JSON.stringify(seededAgain));

  // The result does not depend on the order the payload happened to serialise
  // its nodes and edges in, so a re-hydrated graph clusters the same way.
  const reversed = { id: graph.id, nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() };
  assert.equal(JSON.stringify(createClusterEngine({ graph: reversed }).compute({ minSize: 3 })), JSON.stringify(first));
});

test('two topic groups stay apart and the paper between them is marked a bridge', () => {
  const graph = topicGraph();
  const { clusters } = createClusterEngine({ graph }).compute({ minSize: 3 });

  const robotics = clusterOf(clusters, 'subject:robotics');
  const poetry = clusterOf(clusters, 'subject:poetry');
  assert.ok(robotics, 'the robotics vocabulary is clustered');
  assert.ok(poetry, 'the poetry vocabulary is clustered');
  assert.notEqual(robotics.id, poetry.id);

  // The documents follow their own vocabulary, and nothing crosses over.
  assert.equal(clusterOf(clusters, 'book:probabilistic-robotics').id, robotics.id);
  assert.equal(clusterOf(clusters, 'book:principles-of-robot-autonomy').id, robotics.id);
  assert.equal(clusterOf(clusters, 'book:waste-land').id, poetry.id);
  assert.equal(clusterOf(clusters, 'book:ariel').id, poetry.id);

  const roboticsIds = robotics.members.map((member) => member.nodeId);
  const poetryIds = poetry.members.map((member) => member.nodeId);
  assert.ok(!roboticsIds.includes('subject:poetry'));
  assert.ok(!roboticsIds.includes('book:waste-land'));
  assert.ok(!poetryIds.includes('subject:robotics'));
  assert.ok(!poetryIds.includes('subject:sensor-fusion'));

  // The straddling paper is in exactly one cluster and says it straddles.
  const bridge = clusterOf(clusters, 'book:bridge-paper');
  assert.ok(bridge, 'the bridge paper belongs somewhere');
  assert.equal(roleOf(bridge, 'book:bridge-paper'), 'bridge');
  assert.equal(
    clusters.filter((cluster) => cluster.members.some((member) => member.nodeId === 'book:bridge-paper')).length,
    1
  );
});

test('minSize and the unclustered bucket account for every node', () => {
  const graph = topicGraph();
  const eligible = eligibleIds(graph);

  for (const minSize of [1, 2, 3, 4, 5]) {
    const { clusters, stats } = createClusterEngine({ graph }).compute({ minSize });

    const members = researchMembers(clusters);
    assert.equal(new Set(members).size, members.length, 'a node is in one cluster at most');
    assert.equal(members.length + stats.unclustered, eligible.length, `conservation at minSize ${minSize}`);
    assert.equal(stats.clustered + stats.unclustered, eligible.length);
    assert.equal(stats.unclustered, stats.unclusteredNodes.length);

    for (const cluster of clusters) {
      assert.equal(cluster.size, cluster.members.length);
      for (const member of cluster.members) {
        if (member.role === 'satellite') continue;
        assert.ok(eligible.includes(member.nodeId));
      }
    }

    // The document nothing points at is never a cluster of its own and never
    // silently gone: it is named in the bucket.
    if (minSize > 1) {
      assert.ok(!clusterOf(clusters, 'book:unread-paper'), 'a lone document is not a cluster');
      assert.ok(stats.unclusteredNodes.includes('book:unread-paper'));
    }
  }

  // A small group holding a document survives minSize, because the document is
  // something the reader owns; a small group of vocabulary alone does not.
  const loose = createClusterEngine({ graph: looseGraph() }).compute({ minSize: 3 });
  assert.ok(clusterOf(loose.clusters, 'book:d1'), 'a document anchors its small group');
  assert.ok(clusterOf(loose.clusters, 'concept:z'));
  assert.ok(loose.stats.unclusteredNodes.includes('concept:x'));
  assert.ok(loose.stats.unclusteredNodes.includes('concept:y'));

  // A bare pair of concepts is not a cluster at a larger minSize either.
  const pair = createClusterEngine({ graph: looseGraph() }).compute({ minSize: 2 });
  assert.ok(pair.clusters.length >= 1);
  assert.equal(pair.stats.unclustered, 0);

  // The cluster cap never loses a node either.
  for (const maxClusters of [1, 2, 3]) {
    const capped = createClusterEngine({ graph }).compute({ minSize: 3, maxClusters });
    assert.ok(capped.clusters.length <= maxClusters);
    assert.equal(researchMembers(capped.clusters).length + capped.stats.unclustered, eligible.length);
  }
});

test('labels are quoted from the curated vocabulary, not from a scoring keyword', () => {
  const graph = topicGraph();
  const { clusters } = createClusterEngine({ graph }).compute({ minSize: 3 });

  const subjectLabels = new Set(graph.nodes.filter((entry) => entry.kind === 'subject').map((entry) => entry.label));
  const robotics = clusterOf(clusters, 'subject:robotics');
  assert.match(robotics.label, /Robotics/);
  assert.match(robotics.label, /Sensor Fusion|State Estimation/);
  // Every part of the label is a subject label that is actually in the cluster.
  for (const part of robotics.label.split(' · ')) {
    assert.ok(subjectLabels.has(part), `${part} is a curated subject label`);
  }
  assert.ok(
    !/kalman|probabilistic/i.test(robotics.label),
    'a concept or title word does not name a subject-bearing cluster'
  );

  // The summary is scoped to the library and names what is in it.
  const poetry = clusterOf(clusters, 'subject:poetry');
  assert.match(poetry.summary, /documents in this library/);
  assert.match(poetry.summary, /poetry/);
  assert.equal(poetry.origin, 'auto');

  // No curated vocabulary at all: the fallback is positional, not invented.
  const triangle = createClusterEngine({ graph: triangleGraph() }).compute();
  assert.equal(triangle.clusters.length, 1);
  assert.equal(triangle.clusters[0].label, 'Cluster 1');
  assert.match(triangle.clusters[0].summary, /^3 documents in this library/);

  // Naming prefers a subject over a concept that scores higher.
  const label = nameFor([
    {
      nodeId: 'concept:kalman-filtering',
      score: 0.9,
      role: 'core',
      node: node('concept', 'kalman-filtering', 'kalman filtering')
    },
    { nodeId: 'subject:robotics', score: 0.4, role: 'member', node: node('subject', 'robotics', 'Robotics') }
  ]);
  assert.equal(label, 'Robotics');
  assert.equal(nameFor([{ nodeId: 'book:a', score: 1, role: 'core', node: doc('a', 'Alpha') }], 4), 'Cluster 4');

  // With no subject at all, the strongest concept names the cluster; with no
  // vocabulary at all, the positional fallback does.
  const loose = createClusterEngine({ graph: looseGraph() }).compute({ minSize: 2 });
  const conceptNamed = clusterOf(loose.clusters, 'book:d1');
  assert.equal(conceptNamed.label, 'z');
  assert.ok(conceptNamed.members.some((member) => member.nodeId === 'concept:z'));
});

test('cohesion is a bounded ratio and a closed group scores one', () => {
  const triangle = createClusterEngine({ graph: triangleGraph() }).compute();
  const [closed] = triangle.clusters;
  assert.equal(closed.size, 3);
  assert.equal(closed.cohesion, 1);
  // Nothing leaves this group, so every edge in it is internal.
  assert.equal(triangle.stats.modularity, 0);

  const { clusters, stats } = createClusterEngine({ graph: topicGraph() }).compute({ minSize: 3 });
  for (const cluster of clusters) {
    assert.ok(cluster.cohesion >= 0 && cluster.cohesion <= 1, `${cluster.label} cohesion in range`);
    assert.equal(cluster.cohesion, Math.round(cluster.cohesion * 1e4) / 1e4);
  }
  // The group holding the straddling paper is not closed, so it scores below one.
  const bridge = clusterOf(clusters, 'book:bridge-paper');
  assert.ok(bridge.cohesion < 1);
  assert.ok(bridge.cohesion > 0);

  assert.ok(Number.isFinite(stats.modularity));
  assert.ok(stats.modularity > 0, 'two separate groups score above a single one');
  assert.ok(stats.modularity <= 1);
  assert.ok(stats.iterations >= 1 && stats.iterations <= 50);
});

test('authors, notes, highlights and collections are satellites, never clusters', () => {
  const graph = topicGraph();
  const { clusters, stats } = createClusterEngine({ graph }).compute({ minSize: 3 });

  const satelliteKinds = new Set(['author', 'note', 'highlight', 'collection']);
  const satelliteIds = graph.nodes.filter((entry) => satelliteKinds.has(entry.kind)).map((entry) => entry.id);

  // No cluster is built out of satellites, and no satellite holds a member role.
  for (const cluster of clusters) {
    const own = cluster.members.filter((member) => !satelliteKinds.has(member.nodeId.split(':')[0]));
    assert.ok(own.length > 0, `${cluster.label} has at least one clustered node`);
    for (const member of cluster.members) {
      if (!satelliteIds.includes(member.nodeId)) continue;
      assert.equal(member.role, 'satellite');
    }
  }
  for (const id of satelliteIds) {
    const cluster = clusterOf(clusters, id);
    if (cluster) assert.equal(roleOf(cluster, id), 'satellite');
  }

  // Each satellite lands on the cluster of the document it belongs to.
  assert.equal(roleOf(clusterOf(clusters, 'author:eliot'), 'author:eliot'), 'satellite');
  assert.equal(clusterOf(clusters, 'author:eliot').id, clusterOf(clusters, 'book:waste-land').id);
  assert.equal(clusterOf(clusters, 'note:n1').id, clusterOf(clusters, 'book:waste-land').id);
  assert.equal(clusterOf(clusters, 'highlight:h1').id, clusterOf(clusters, 'book:ariel').id);
  assert.equal(
    clusterOf(clusters, 'collection:shelf-robotics').id,
    clusterOf(clusters, 'book:probabilistic-robotics').id
  );

  // An author whose documents sit in two clusters is skipped, not guessed, and
  // so is a shelf holding material from both.
  assert.equal(clusterOf(clusters, 'author:cross'), null);
  assert.equal(clusterOf(clusters, 'collection:shelf-mixed'), null);
  assert.ok(stats.satellitesSkipped.includes('author:cross'));
  assert.ok(stats.satellitesSkipped.includes('collection:shelf-mixed'));
  assert.equal(
    stats.satellites,
    clusters.reduce((sum, cluster) => sum + cluster.members.filter((member) => member.role === 'satellite').length, 0)
  );
});

test('persist writes the automatic clusters and inspect resolves their members', () => {
  const graph = topicGraph();
  const engine = createClusterEngine({ graph });
  const { clusters } = engine.compute({ minSize: 3 });

  const writes = [];
  const store = {
    replaceClusters(graphId, list, options) {
      writes.push({ graphId, list, options });
      return { written: list.length };
    },
    clusterById(id) {
      const found = clusters.find((cluster) => cluster.id === id);
      return found ? { id: found.id, label: found.label, origin: found.origin } : null;
    },
    clusterMembers(id) {
      const found = clusters.find((cluster) => cluster.id === id);
      return found ? found.members.map((member) => ({ ...member })) : [];
    }
  };

  const result = engine.persist(store);
  assert.equal(result.written, clusters.length);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].graphId, graph.id);
  assert.deepEqual(writes[0].options, { origin: 'auto' });
  assert.equal(writes[0].list.length, clusters.length);

  const inspected = engine.inspect(store, clusters[0].id);
  assert.ok(inspected);
  assert.equal(inspected.cluster.id, clusters[0].id);
  assert.equal(inspected.members.length, clusters[0].members.length);
  for (const member of inspected.members) {
    assert.ok(member.node, `${member.nodeId} payload resolved from the graph`);
    assert.equal(member.node.id, member.nodeId);
    assert.ok(CLUSTER_NODE_KINDS.includes(member.node.kind) || member.role === 'satellite');
  }
  assert.equal(engine.inspect(store, 'kc_0000000000000000'), null);
});
