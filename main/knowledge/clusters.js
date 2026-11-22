/* ============================================================================
   Knowledge Evolution: clusters.

   A cluster here is a reading of the collected graph, not a claim about a
   field. It says "these documents and these words are connected in this
   library"; it never says "this is a topic" and it never says "these documents
   are about the same thing". That distinction decides every rule below.

   What may form a cluster: documents (book, paper) and vocabulary (subject,
   concept). Nothing else. An author is a name attached to documents, a
   collection is a shelf, a note is the reader's own sentence — none of them is
   a topic, and letting any of them be a hub would let one prolific author or
   one large shelf draw a boundary around unrelated material. They are therefore
   attached *after* the partition, as satellites of the cluster their document
   landed in, and nothing is attached when their documents disagree.

   The partition comes from weighted label propagation on the undirected
   projection of the research subgraph, because:

     - it needs no parameter for the number of groups, which this module cannot
       know and must not invent;
     - it is one bounded pass over the edges per iteration, so a 120,000-edge
       graph stays a request rather than a batch job (LIMITS.edges);
     - it is trivially made deterministic, and determinism is a requirement
       here: the cluster id is content-addressed, so a recompute of an unchanged
       library has to land on the same rows instead of churning the reader's
       edits out of existence.

   Determinism is produced by three rules, none of which is Math.random: the
   update order is fixed (per connected component, anchored at that component's
   highest-degree node), ties between equally heavy labels go to the smaller
   node id, and the `seed` option only rotates the update order inside a
   component instead of perturbing any score. Two runs on the same graph produce
   byte-identical payloads.

   Edge weight is damped on the way in. Every edge is scaled by
   `confidence * (0.5 + 0.5 * weight)`, because a relation stated at confidence
   0.4 must not pull as hard as one stated at 0.95. `co-mentioned` edges are
   halved again: two phrases appearing in the same documents is a reason to
   look, not a relationship, and an inference must not outweigh the metadata
   that states something outright.

   What this module refuses to claim:

     - It does not claim the partition is the right one. Label propagation finds
       *a* partition; `modularity` is reported because it is computable from the
       result, not because a larger number means a truer grouping. It is null
       when the graph carries no edge weight, where the quantity is undefined.
     - It does not claim a small group is meaningless. A group below `minSize`
       is dissolved, with one exception: when it holds a document it is kept,
       because a paper and its one subject is a real thing while two loose
       concepts are not. A dissolved node is never deleted either — it is
       reported in `stats.unclusteredNodes`, which is where a lone unread paper
       stays visible instead of silently disappearing.
     - It does not claim an author belongs to a cluster. When their documents
       span two clusters the author is skipped, not guessed at.
     - It does not claim a label is a topic name. It quotes up to three curated
       subject labels present in the cluster, then one concept, and otherwise
       says "Cluster N".
   ========================================================================== */

const crypto = require('node:crypto');

const { hashOf, slugify, parseNodeId } = require('./contracts');

/**
 * The only node kinds that may form a cluster.
 *
 * Exported because the renderer needs the same list to explain why some nodes
 * are drawn as satellites and others are drawn as members.
 */
const CLUSTER_NODE_KINDS = Object.freeze(['book', 'paper', 'subject', 'concept']);

const CLUSTER_KIND_SET = new Set(CLUSTER_NODE_KINDS);
const DOCUMENT_KINDS = new Set(['book', 'paper']);

/**
 * The palette. Twelve muted, print-adjacent hues rather than a generated ramp:
 * a cluster colour is an identity, and an identity that changes when the label
 * changes is worse than no colour at all. The index comes from a hash of the
 * label, so the same label is the same colour on every screen and across
 * restarts.
 */
const CLUSTER_COLORS = Object.freeze([
  '#3b6ea5', '#a3543b', '#4a7f52', '#7b5aa6',
  '#a8863b', '#3f7f80', '#8f4663', '#54708f',
  '#6b8f3f', '#8a5f3b', '#5a7a9e', '#7d6b3f'
]);

/** An inference edge propagates at half the strength of a stated one. */
const CO_MENTION_DISCOUNT = 0.5;

/** A node is a bridge when this share of its incident weight crosses the line. */
const BRIDGE_SHARE = 0.2;

/** The share of a cluster treated as its core. */
const CORE_SHARE = 0.1;

/** Below this difference two label scores count as a tie and the id decides. */
const SCORE_EPSILON = 1e-9;

const DEFAULT_MIN_SIZE = 3;
const DEFAULT_MAX_CLUSTERS = 60;
const DEFAULT_MAX_ITERATIONS = 50;

const MAX_MEMBER_LABELS = 3;
const MAX_SUMMARY_CONCEPTS = 2;

/**
 * How a satellite finds its cluster. `field` names the map built in
 * `buildSatelliteLinks`, `kinds` lists the node kinds that map serves.
 *
 * The direction of each link is the one build.js emits, stated here once so a
 * reader of this file does not have to re-derive it:
 *   authored-by     document -> author
 *   annotated-with  note/highlight -> document
 *   member-of       document -> collection
 */
const SATELLITE_SOURCES = [
  { kinds: ['author'], field: 'authoredBy' },
  { kinds: ['note', 'highlight'], field: 'annotatedWith' },
  { kinds: ['collection'], field: 'memberOf' }
];

const SATELLITE_KINDS = new Set(SATELLITE_SOURCES.flatMap((source) => source.kinds));

function round4(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 1e4) / 1e4;
}

function intOption(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

/**
 * The cluster id.
 *
 * `graphId + sorted member ids`, hashed. Including the graph id is what makes
 * two graphs with identical membership separate rows: a cluster describes one
 * state of the library, and reusing its id for a later state would silently
 * rewrite history. Sorted, because membership is a set and a set has no order.
 *
 * @param {string} graphId
 * @param {string[]} memberIds
 * @returns {string} `kc_` plus 16 hex characters
 */
function clusterIdFor(graphId, memberIds) {
  const ids = [...new Set((memberIds || []).map(String))].sort();
  const digest = crypto.createHash('sha256')
    .update(`${String(graphId || '')}\u0000${ids.join('\u0000')}`)
    .digest('hex');
  return `kc_${digest.slice(0, 16)}`;
}

/** Palette entry for a label. Stable across runs and restarts. */
function colorForLabel(label) {
  const index = parseInt(hashOf(String(label || '')).slice(0, 8), 16) % CLUSTER_COLORS.length;
  return CLUSTER_COLORS[index];
}

/**
 * How hard one edge pulls during propagation.
 *
 * Confidence and weight are separate facts in the payload — how sure the source
 * is, and how strongly this particular pair is connected — so both are used.
 * The 0.5 floor keeps a low-weight edge present instead of rounding it away;
 * dropping weak edges entirely would let a sparse graph fall apart into
 * singletons the reader cannot inspect.
 */
function propagationWeight(edge) {
  const confidence = Number.isFinite(edge.confidence) ? edge.confidence : 0.5;
  const weight = Number.isFinite(edge.weight) ? edge.weight : 0.5;
  const base = Math.max(0, confidence) * (0.5 + 0.5 * Math.max(0, weight));
  return edge.kind === 'co-mentioned' ? base * CO_MENTION_DISCOUNT : base;
}

/**
 * Project the graph onto its research subgraph, undirected.
 *
 * Both directions of every edge are stored explicitly. Parallel edges between
 * the same pair (a mention plus a co-occurrence, say) are summed rather than
 * deduplicated: each is a separate piece of evidence for the same adjacency,
 * and summing is the only choice that does not throw one of them away.
 *
 * @returns {{ eligible: Map<string, object>, adjacency: Map<string, Map<string, number>>,
 *   degree: Map<string, number> }}
 */
function buildProjection(nodes, edges) {
  const eligible = new Map();
  for (const node of nodes || []) {
    if (!node || !node.id) continue;
    if (!CLUSTER_KIND_SET.has(node.kind)) continue;
    eligible.set(node.id, node);
  }

  const adjacency = new Map();
  for (const id of eligible.keys()) adjacency.set(id, new Map());

  for (const edge of edges || []) {
    if (!edge || !edge.from || !edge.to || edge.from === edge.to) continue;
    if (!eligible.has(edge.from) || !eligible.has(edge.to)) continue;
    const weight = propagationWeight(edge);
    if (!(weight > 0)) continue;
    const forward = adjacency.get(edge.from);
    const reverse = adjacency.get(edge.to);
    forward.set(edge.to, (forward.get(edge.to) || 0) + weight);
    reverse.set(edge.from, (reverse.get(edge.from) || 0) + weight);
  }

  const degree = new Map();
  for (const [id, neighbours] of adjacency) {
    let total = 0;
    for (const weight of neighbours.values()) total += weight;
    degree.set(id, total);
  }

  return { eligible, adjacency, degree };
}

/** The hub of a set of nodes: highest weighted degree, smallest id on a tie. */
function pickHub(ids, degree) {
  let hub = ids[0] || null;
  let best = -1;
  for (const id of ids) {
    const value = degree.get(id) || 0;
    if (value > best + SCORE_EPSILON) {
      hub = id;
      best = value;
    }
  }
  return hub;
}

/**
 * Connected components of the projection, each with its hub.
 *
 * Components are sorted by hub id so the processing order never depends on Map
 * insertion order, which in turn depends on the order the graph happened to
 * serialise its nodes in.
 */
function componentsOf(projection) {
  const seen = new Set();
  const components = [];
  for (const id of [...projection.adjacency.keys()].sort()) {
    if (seen.has(id)) continue;
    const ids = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const current = stack.pop();
      ids.push(current);
      const neighbours = [...projection.adjacency.get(current).keys()].sort();
      for (const neighbour of neighbours) {
        if (seen.has(neighbour)) continue;
        seen.add(neighbour);
        stack.push(neighbour);
      }
    }
    ids.sort();
    components.push({ hub: pickHub(ids, projection.degree), ids });
  }
  components.sort((a, b) => String(a.hub).localeCompare(String(b.hub)) || a.ids.length - b.ids.length);
  return components;
}

/**
 * The fixed update order.
 *
 * Each component starts at its hub, then descends by weighted degree, then by
 * id. A hub-first order is what replaces a random order: the densest node in a
 * component is the least ambiguous place to start, and anchoring there means
 * the first pass already moves nodes toward the strongest structure instead of
 * toward whichever node a shuffle happened to put first.
 *
 * When `seed` is supplied it rotates the tail of each component by an offset
 * derived from the seed and the component's hub. It changes no score and no
 * tie-break; it exists so a caller can ask for a differently ordered run
 * without the result becoming irreproducible.
 */
function propagationOrder(components, degree, seed) {
  const order = [];
  for (const component of components) {
    const ranked = component.ids.slice().sort((a, b) => {
      const left = degree.get(a) || 0;
      const right = degree.get(b) || 0;
      return right - left || a.localeCompare(b);
    });
    const hub = component.hub || ranked[0];
    const rest = ranked.filter((id) => id !== hub);
    let offset = 0;
    if (Number.isFinite(seed) && rest.length > 1) {
      offset = parseInt(hashOf([seed, String(hub)]).slice(0, 8), 16) % rest.length;
    }
    order.push(hub);
    if (!rest.length) continue;
    if (offset) {
      order.push(...rest.slice(offset), ...rest.slice(0, offset));
    } else {
      order.push(...rest);
    }
  }
  return order;
}

function labelingSignature(labels, order) {
  return hashOf(order.map((id) => `${id}=${labels.get(id)}`).join('\u0000')).slice(0, 16);
}

/**
 * Weighted label propagation.
 *
 * Each node starts as its own label. One pass walks the order and each node
 * adopts the label carrying the most incident weight; a label must be strictly
 * heavier than the one the node already holds, so a tie never moves anybody and
 * the two-cluster oscillation that plain label propagation is famous for
 * becomes rare.
 *
 * It is not rare enough to rely on, so the pass loop is bounded twice: by
 * `maxIterations`, and by a signature set that stops the walk the first time a
 * labeling repeats. Stopping on a repeat is honest — the algorithm is cycling,
 * and the labeling on the table is as good as this method produces. `iterations`
 * reports the passes actually run, not the budget.
 *
 * @returns {{ labels: Map<string, string>, iterations: number }}
 */
function propagate(projection, order, options) {
  const labels = new Map();
  for (const id of order) labels.set(id, id);

  const seen = new Set([labelingSignature(labels, order)]);
  let iterations = 0;

  for (let pass = 0; pass < options.maxIterations; pass += 1) {
    iterations += 1;
    let changed = 0;
    for (const id of order) {
      const neighbours = projection.adjacency.get(id);
      if (!neighbours || !neighbours.size) continue;
      const totals = new Map();
      for (const [neighbour, weight] of neighbours) {
        const label = labels.get(neighbour);
        totals.set(label, (totals.get(label) || 0) + weight);
      }
      // Sorted so the winner of an exact tie is the smaller label id, always.
      let bestLabel = null;
      let bestScore = -1;
      for (const label of [...totals.keys()].sort()) {
        const score = totals.get(label);
        if (score > bestScore + SCORE_EPSILON) {
          bestLabel = label;
          bestScore = score;
        }
      }
      const current = labels.get(id);
      const currentScore = totals.get(current) || 0;
      if (bestLabel && bestLabel !== current && bestScore > currentScore + SCORE_EPSILON) {
        labels.set(id, bestLabel);
        changed += 1;
      }
    }
    if (!changed) break;
    const signature = labelingSignature(labels, order);
    if (seen.has(signature)) break;
    seen.add(signature);
  }

  return { labels, iterations };
}

function groupSizes(partition) {
  const sizes = new Map();
  for (const group of partition.values()) sizes.set(group, (sizes.get(group) || 0) + 1);
  return sizes;
}

/**
 * Fold the smallest groups into a neighbour until at most `maxClusters` remain.
 *
 * The cap exists so one interactive request cannot return three hundred
 * clusters no screen can draw. The fold target is the group sharing the most
 * edge weight with the group being folded, which is the least destructive
 * merge available; a group with no neighbour at all is folded into the largest
 * remaining group, an arbitrary choice recorded here rather than hidden.
 *
 * @returns {Map<string, string>} nodeId -> group id
 */
function limitGroups(partition, projection, maxClusters) {
  // Group membership is indexed once and kept current, so folding a group costs
  // its own size rather than a scan of the whole partition.
  const groups = new Map();
  for (const [id, group] of partition) {
    const set = groups.get(group);
    if (set) set.add(id);
    else groups.set(group, new Set([id]));
  }

  while (groups.size > maxClusters) {
    let smallest = null;
    for (const [group, ids] of groups) {
      if (smallest === null) {
        smallest = group;
        continue;
      }
      const best = groups.get(smallest).size;
      if (ids.size < best || (ids.size === best && group < smallest)) smallest = group;
    }
    const members = groups.get(smallest);

    const shared = new Map();
    for (const id of members) {
      for (const [neighbour, weight] of projection.adjacency.get(id) || new Map()) {
        const other = partition.get(neighbour);
        if (!other || other === smallest) continue;
        shared.set(other, (shared.get(other) || 0) + weight);
      }
    }

    let target = null;
    if (shared.size) {
      let bestWeight = -1;
      for (const group of [...shared.keys()].sort()) {
        const value = shared.get(group);
        if (value > bestWeight + SCORE_EPSILON) {
          target = group;
          bestWeight = value;
        }
      }
    } else {
      let largest = null;
      for (const [group, ids] of groups) {
        if (group === smallest) continue;
        if (largest === null || ids.size > groups.get(largest).size
          || (ids.size === groups.get(largest).size && group < largest)) {
          largest = group;
        }
      }
      target = largest;
    }

    if (!target) break; // one group left; the cap cannot be exceeded
    const destination = groups.get(target);
    for (const id of members) {
      partition.set(id, target);
      destination.add(id);
    }
    groups.delete(smallest);
  }
  return partition;
}

/** Index the satellite attachments once, from the edge list. */
function buildSatelliteLinks(edges) {
  const authoredBy = new Map();
  const annotatedWith = new Map();
  const memberOf = new Map();
  const push = (map, key, documentId, weight) => {
    const list = map.get(key);
    if (list) list.push({ documentId, weight });
    else map.set(key, [{ documentId, weight }]);
  };
  for (const edge of edges || []) {
    if (!edge || !edge.from || !edge.to) continue;
    const weight = propagationWeight(edge);
    if (edge.kind === 'authored-by') push(authoredBy, edge.to, edge.from, weight);
    else if (edge.kind === 'annotated-with') push(annotatedWith, edge.from, edge.to, weight);
    else if (edge.kind === 'member-of') push(memberOf, edge.to, edge.from, weight);
  }
  return { authoredBy, annotatedWith, memberOf };
}

/**
 * Attach one satellite node to the cluster of its document.
 *
 * The refusal is the point of this function. An author of papers in two
 * clusters, a collection holding material from three, a note on a document
 * that was dissolved — each of those has no single answer, and picking the
 * largest or the first would produce a claim the evidence does not support. The
 * node is skipped and counted in `stats.satellitesSkipped` so the caller can
 * see it was considered rather than missed.
 *
 * @returns {{ group: string, weight: number } | null}
 */
function resolveSatellite(links, partition) {
  const totals = new Map();
  for (const link of links) {
    const group = partition.get(link.documentId);
    if (!group) continue;
    totals.set(group, (totals.get(group) || 0) + link.weight);
  }
  if (totals.size !== 1) return null;
  const [group] = totals.keys();
  return { group, weight: totals.get(group) };
}

/**
 * Internal weight over incident weight, 0..1.
 *
 * Numerator and denominator are both accumulated over the same directed
 * adjacency, so the ratio is the share of this group's total connection that
 * stays inside: 1 means nothing in the group reaches outward, and a group that
 * is fully connected to itself and to nothing else scores 1.
 */
function cohesionOf(memberIds, adjacency) {
  const inside = new Set(memberIds);
  let internal = 0;
  let total = 0;
  for (const id of memberIds) {
    const neighbours = adjacency.get(id);
    if (!neighbours) continue;
    for (const [neighbour, weight] of neighbours) {
      total += weight;
      if (inside.has(neighbour)) internal += weight;
    }
  }
  if (!(total > 0)) return 0;
  return round4(Math.min(1, internal / total));
}

/**
 * Newman modularity of the final assignment.
 *
 * Reported because the number can be computed from the result, not because a
 * larger number means a truer grouping. Dissolved nodes are counted as
 * singleton communities, and satellites are absent because they are not part
 * of the propagation graph — the quantity describes the partition of the
 * research subgraph and nothing else. `null` when the graph has no weight at
 * all, where the ratio is undefined and any number would be invented.
 */
function modularityOf(partition, projection) {
  let denominator = 0;
  for (const weight of projection.degree.values()) denominator += weight;
  if (!(denominator > 0)) return null;

  const internal = new Map();
  const totals = new Map();
  for (const [id, neighbours] of projection.adjacency) {
    const group = partition.get(id) || id;
    const degree = projection.degree.get(id) || 0;
    totals.set(group, (totals.get(group) || 0) + degree);
    let within = 0;
    for (const [neighbour, weight] of neighbours) {
      if ((partition.get(neighbour) || neighbour) === group) within += weight;
    }
    internal.set(group, (internal.get(group) || 0) + within);
  }

  let sum = 0;
  for (const [group, total] of totals) {
    const share = total / denominator;
    sum += (internal.get(group) || 0) / denominator - share * share;
  }
  return round4(sum);
}

/** A node's display label, falling back to the ref inside its id. */
function labelOfNode(node) {
  if (!node) return '';
  if (node.label) return String(node.label);
  const parsed = parseNodeId(node.id);
  return parsed ? parsed.ref : String(node.id || '');
}

/**
 * The cluster's display name.
 *
 * Subjects first because a subject is a claim the document's own metadata
 * already made; a concept is a phrase the extractor found, and it is used only
 * when no curated subject is present. Nothing else — a keyword picked because
 * it scored well would be a topic name this module invented.
 *
 * `ordinal` is the cluster's position in the size-ordered list, used only by
 * the "Cluster N" fallback so an unnamed cluster still has a stable handle.
 *
 * @param {Array<{ node?: object, nodeId?: string, score?: number, role?: string }>} members
 * @param {number} [ordinal=1]
 * @returns {string}
 */
function nameFor(members, ordinal = 1) {
  const ranked = (members || [])
    .map((member) => {
      if (!member) return null;
      const node = member.node || member;
      if (!node || !node.id) return null;
      const numeric = Number(member.score);
      return {
        node,
        score: Number.isFinite(numeric) ? numeric : Number(node.weight) || 0,
        role: member.role || 'member'
      };
    })
    .filter((entry) => entry && entry.role !== 'satellite')
    .sort((a, b) => b.score - a.score || String(a.node.id).localeCompare(String(b.node.id)));

  const subjects = ranked
    .filter((entry) => entry.node.kind === 'subject')
    .slice(0, MAX_MEMBER_LABELS)
    .map((entry) => labelOfNode(entry.node));
  if (subjects.length) return subjects.join(' · ');

  const concept = ranked.find((entry) => entry.node.kind === 'concept');
  if (concept) return labelOfNode(concept.node);

  return `Cluster ${Number(ordinal) || 1}`;
}

/**
 * One sentence, scoped to the library.
 *
 * The phrase "in this library" is not decoration: a cluster of six documents
 * says nothing about the six thousand the reader does not own, and the summary
 * is the text a screenshot will carry away from the app.
 */
function summaryFor({ documentCount, concepts }) {
  const documents = `${documentCount} document${documentCount === 1 ? '' : 's'} in this library`;
  if (!concepts.length) return `${documents}; no shared concept is strong enough to name it.`;
  return `${documents}; strongest concepts: ${concepts.join(', ')}.`;
}

/**
 * A key unique inside one graph, derived from the label it was given.
 *
 * `knowledge_clusters` has `UNIQUE (graph_id, key)`, so a label that repeats
 * needs a suffix. The suffix is assigned in the same size-then-id order the
 * cluster list is returned in, which keeps it stable for a stable partition.
 */
function uniqueKey(label, taken) {
  const base = slugify(label) || 'cluster';
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  const key = `${base}-${index}`;
  taken.add(key);
  return key;
}

/**
 * @param {object} options
 * @param {{ id: string, nodes: object[], edges: object[] }} options.graph - a
 *   payload produced by build.js (or hydrated from storage); it is read, never
 *   mutated
 * @param {Function} [options.log]
 */
function createClusterEngine(options = {}) {
  const graph = options.graph;
  if (!graph || typeof graph !== 'object' || !graph.id) {
    throw new Error('createClusterEngine needs a graph with an id');
  }
  const log = typeof options.log === 'function' ? options.log : () => {};
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];

  /** Node payloads, so `inspect` can answer "what is this id?" without a query. */
  const nodeIndex = new Map();
  for (const node of nodes) {
    if (node && node.id) nodeIndex.set(node.id, node);
  }

  /** The last compute result, so persist() does not need the caller to hold it. */
  let last = null;

  /**
   * Compute the clusters of this graph.
   *
   * @param {object} [computeOptions]
   * @param {number} [computeOptions.minSize=3]
   * @param {number} [computeOptions.maxClusters=60]
   * @param {number} [computeOptions.maxIterations=50]
   * @param {number|null} [computeOptions.seed=null]
   * @returns {{ clusters: object[], stats: object }}
   */
  function compute(computeOptions = {}) {
    const minSize = intOption(computeOptions.minSize, DEFAULT_MIN_SIZE, 1, 1000);
    const maxClusters = intOption(computeOptions.maxClusters, DEFAULT_MAX_CLUSTERS, 1, 500);
    const maxIterations = intOption(computeOptions.maxIterations, DEFAULT_MAX_ITERATIONS, 1, 1000);
    const seed = Number.isFinite(computeOptions.seed) ? Math.trunc(computeOptions.seed) : null;

    const projection = buildProjection(nodes, edges);
    const components = componentsOf(projection);
    const order = propagationOrder(components, projection.degree, seed);
    const { labels, iterations } = propagate(projection, order, { maxIterations });

    // nodeId -> group id. The label of a node is the id it converged on, which
    // is why grouping by label and keeping the label as the group key is the
    // same operation: no second naming scheme is introduced.
    const partition = new Map();
    for (const [id, label] of labels) partition.set(id, label);

    limitGroups(partition, projection, maxClusters);

    // Dissolve every group smaller than minSize, with the one exception the
    // feature states: a document is substance, so a group holding a document is
    // kept even when it is small. A group of two concepts is vocabulary that
    // happened to land together and is not worth a row; a paper plus its one
    // subject is a thing the reader owns and can open.
    //
    // A group of one is never a cluster, and a dissolved node is never deleted:
    // it moves to the unclustered bucket below, which is what makes "no node was
    // lost" checkable rather than asserted.
    const sizes = groupSizes(partition);
    const kinds = new Map();
    for (const [id, group] of partition) {
      if (!kinds.has(group)) kinds.set(group, []);
      const node = nodeIndex.get(id);
      if (node) kinds.get(group).push(node.kind);
    }
    const keep = new Set();
    for (const [group, size] of sizes) {
      if (size >= minSize) keep.add(group);
      else if (size >= 2 && (kinds.get(group) || []).some((kind) => DOCUMENT_KINDS.has(kind))) keep.add(group);
    }
    for (const [id, group] of [...partition]) {
      if (!keep.has(group)) partition.delete(id);
    }

    const unclusteredIds = [];
    for (const id of projection.eligible.keys()) {
      if (!partition.has(id)) unclusteredIds.push(id);
    }
    unclusteredIds.sort();

    // Satellites are attached after the partition exists, never during it.
    const links = buildSatelliteLinks(edges);
    const satellitesByGroup = new Map();
    const satellitesSkipped = [];
    for (const node of nodes) {
      if (!node || !node.id || !SATELLITE_KINDS.has(node.kind)) continue;
      const source = SATELLITE_SOURCES.find((entry) => entry.kinds.includes(node.kind));
      const nodeLinks = links[source.field].get(node.id) || [];
      const resolved = resolveSatellite(nodeLinks, partition);
      if (!resolved) {
        satellitesSkipped.push(node.id);
        continue;
      }
      const list = satellitesByGroup.get(resolved.group);
      const entry = { nodeId: node.id, kind: node.kind, weight: resolved.weight };
      if (list) list.push(entry);
      else satellitesByGroup.set(resolved.group, [entry]);
    }
    satellitesSkipped.sort();

    // Group the partition back into member lists.
    const grouped = new Map();
    for (const [id, group] of partition) {
      const list = grouped.get(group);
      if (list) list.push(id);
      else grouped.set(group, [id]);
    }

    // Scores are normalized inside each cluster, so a score is "how central is
    // this node to its own group", never "how important is this node in the
    // library" — the second claim belongs to build.js and is not repeated here.
    const drafts = [];
    for (const [group, memberIds] of grouped) {
      const sorted = memberIds.slice().sort();
      let maxDegree = 0;
      for (const id of sorted) {
        const degree = projection.degree.get(id) || 0;
        if (degree > maxDegree) maxDegree = degree;
      }
      const score = (id) => {
        if (!(maxDegree > 0)) return 0;
        return round4(Math.min(1, (projection.degree.get(id) || 0) / maxDegree));
      };

      // A bridge is a node whose incident weight is spread over two or more
      // clusters, each holding at least BRIDGE_SHARE of it. Clusters are named
      // "own" and "other" only by the partition, so the test is symmetric and
      // does not depend on which group happened to be processed first.
      const bridge = new Set();
      for (const id of sorted) {
        const neighbours = projection.adjacency.get(id);
        if (!neighbours) continue;
        let total = 0;
        const perGroup = new Map();
        for (const [neighbour, weight] of neighbours) {
          total += weight;
          const other = partition.get(neighbour);
          if (!other) continue;
          perGroup.set(other, (perGroup.get(other) || 0) + weight);
        }
        if (!(total > 0)) continue;
        let strong = 0;
        for (const value of perGroup.values()) {
          if (value >= BRIDGE_SHARE * total - SCORE_EPSILON) strong += 1;
        }
        if (strong >= 2) bridge.add(id);
      }

      const ranked = sorted
        .map((id) => ({ id, score: score(id), node: nodeIndex.get(id) }))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

      // Roles are exclusive, so bridge outranks core: "this node is shared with
      // another cluster" is the more useful fact when both are true. The core is
      // then drawn from the remaining nodes, because a cluster whose only
      // central node is a bridge would otherwise have no core at all and the
      // renderer would have nothing to anchor the label to.
      const coreCount = Math.min(ranked.length, Math.max(1, Math.ceil(ranked.length * CORE_SHARE)));
      const core = new Set();
      for (const entry of ranked) {
        if (core.size >= coreCount) break;
        if (bridge.has(entry.id)) continue;
        core.add(entry.id);
      }
      const members = ranked.map((entry) => ({
        nodeId: entry.id,
        score: entry.score,
        role: bridge.has(entry.id) ? 'bridge' : (core.has(entry.id) ? 'core' : 'member'),
        node: entry.node
      }));

      const satellites = (satellitesByGroup.get(group) || [])
        .slice()
        .sort((a, b) => b.weight - a.weight || a.nodeId.localeCompare(b.nodeId))
        .map((entry) => ({
          nodeId: entry.nodeId,
          score: maxDegree > 0 ? round4(Math.min(1, entry.weight / maxDegree)) : 0,
          role: 'satellite',
          node: nodeIndex.get(entry.nodeId)
        }));

      const documentCount = ranked.filter((entry) => DOCUMENT_KINDS.has(entry.node && entry.node.kind)).length;
      const concepts = ranked
        .filter((entry) => entry.node && (entry.node.kind === 'subject' || entry.node.kind === 'concept'))
        .slice(0, MAX_SUMMARY_CONCEPTS)
        .map((entry) => labelOfNode(entry.node).toLowerCase());

      const allMembers = [...members, ...satellites];
      const allIds = allMembers.map((member) => member.nodeId).sort();

      drafts.push({
        id: clusterIdFor(graph.id, allIds),
        members: allMembers,
        cohesion: cohesionOf(sorted, projection.adjacency),
        documentCount,
        concepts,
        origin: 'auto'
      });
    }

    // Size desc then id: the order the caller renders, the order "Cluster N"
    // numbers, and the order keys are disambiguated in.
    drafts.sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id));

    const takenKeys = new Set();
    const clusters = drafts.map((draft, index) => {
      const label = nameFor(draft.members, index + 1);
      return {
        id: draft.id,
        key: uniqueKey(label, takenKeys),
        label,
        origin: 'auto',
        color: colorForLabel(label),
        size: draft.members.length,
        cohesion: draft.cohesion,
        summary: summaryFor({ documentCount: draft.documentCount, concepts: draft.concepts }),
        members: draft.members.map((member) => ({
          nodeId: member.nodeId,
          score: member.score,
          role: member.role
        }))
      };
    });

    // Emitted in sorted key order: a payload a caller stores must not depend on
    // the order the graph serialised its nodes in.
    const kindCounts = {};
    for (const node of projection.eligible.values()) {
      kindCounts[node.kind] = (kindCounts[node.kind] || 0) + 1;
    }
    const nodeKinds = {};
    for (const kind of Object.keys(kindCounts).sort()) nodeKinds[kind] = kindCounts[kind];

    const stats = {
      clusters: clusters.length,
      clustered: projection.eligible.size - unclusteredIds.length,
      unclustered: unclusteredIds.length,
      // The bucket itself. `unclustered` is the count, this is the list, and
      // the union of every cluster's non-satellite members with this list is
      // exactly the set of eligible nodes.
      unclusteredNodes: unclusteredIds,
      satellites: clusters.reduce(
        (sum, cluster) => sum + cluster.members.filter((member) => member.role === 'satellite').length,
        0
      ),
      satellitesSkipped,
      // Counts of the nodes the partition covers, not of the whole graph: a
      // satellite is not part of the population a cluster is drawn from, and
      // adding it here would make the conservation check above arithmetically
      // impossible to state.
      nodeKinds,
      iterations,
      // `null` when the graph carries no edge weight at all, where modularity is
      // undefined and any number would be an invention.
      modularity: modularityOf(partition, projection)
    };

    last = { clusters, stats };
    log(`knowledge clusters: ${stats.clusters} cluster(s), ${stats.clustered} clustered, `
      + `${stats.unclustered} unclustered, ${iterations} iteration(s) on graph ${String(graph.id).slice(0, 12)}`);

    return { clusters, stats };
  }

  /**
   * Write the clusters of one graph to storage.
   *
   * The store keeps the reader's own clusters (origin 'user') and replaces the
   * automatic ones, which is why this call can be repeated on every rebuild
   * without erasing a rename. The clusters argument is optional only because
   * callers usually persist immediately after compute(); passing an explicit
   * list is the supported way to persist something else.
   *
   * @param {object} store - createKnowledgeStore() handle
   * @param {object[]} [clustersThisGraph]
   * @returns {{ graphId: string, written: number }}
   */
  function persist(store, clustersThisGraph = null) {
    if (!store || typeof store.replaceClusters !== 'function') {
      throw new Error('persist needs a knowledge store');
    }
    const list = Array.isArray(clustersThisGraph) ? clustersThisGraph : (last ? last.clusters : null);
    if (!Array.isArray(list)) throw new Error('persist needs the clusters of one compute() call');
    const result = store.replaceClusters(graph.id, list, { origin: 'auto' });
    return { graphId: graph.id, written: Number(result && result.written) || 0 };
  }

  /**
   * Read one stored cluster back with node payloads attached.
   *
   * Node payloads come from *this* engine's graph. A member id that is not in
   * it resolves to `node: null` instead of being dropped: a cluster row can
   * outlive the graph it was computed on, and a missing payload is a fact the
   * caller should see rather than an omission it cannot detect.
   *
   * @param {object} store
   * @param {string} clusterId
   * @returns {{ cluster: object,
   *   members: Array<{ node: object|null, score: number, role: string, nodeId: string }> } | null}
   */
  function inspect(store, clusterId) {
    if (!store || typeof store.clusterById !== 'function') {
      throw new Error('inspect needs a knowledge store');
    }
    const cluster = store.clusterById(clusterId);
    if (!cluster) return null;
    const members = (store.clusterMembers(clusterId) || []).map((member) => ({
      nodeId: member.nodeId,
      node: nodeIndex.get(member.nodeId) || null,
      score: Number(member.score) || 0,
      role: member.role || 'member'
    }));
    return { cluster, members };
  }

  return { compute, persist, inspect };
}

module.exports = {
  createClusterEngine,
  clusterIdFor,
  CLUSTER_NODE_KINDS,
  // Exported for tests and for the renderer's legend: naming a cluster must not
  // require running the whole partition.
  nameFor
};
