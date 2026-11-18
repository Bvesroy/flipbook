/* ============================================================================
   Research Discovery: the interactive research graph.

   Persists what discovery learned so the graph is explorable after the run that
   produced it, and answers the questions an interactive view actually asks:

     - what is around this paper, in one hop?
     - what is the shortest *citation* path between two papers?
     - which papers bridge two otherwise separate clusters?

   Two honesty rules are enforced structurally:

     `kind` is carried on every edge and never collapsed. A `cites` edge is a
     bibliographic fact; `semantic` and `shared-reference` are inferences with a
     strength in [0,1]. The API never returns a mixed list without the kind, and
     `paths()` walks citation edges only unless the caller explicitly opts into
     the looser kinds — so "connected by two citation hops" is never a claim made
     from a chain of similarity edges.

     Bridge detection uses *neighbourhood* overlap, not a similarity threshold,
     because "these two groups share a paper" is checkable and "these two groups
     feel alike" is not.
   ========================================================================== */

const { EDGE_KINDS } = require('./constants');

/** The kinds that represent a real citation, used by `paths()` by default. */
const CITATION_KINDS = new Set(['cites', 'cited-by']);

/** The kinds produced by inference rather than by a bibliography. */
const INFERENCE_KINDS = new Set(['semantic', 'shared-reference', 'topic', 'author', 'methodology']);

/**
 * @param {object} options
 * @param {object} options.store
 * @param {Function} [options.log]
 */
function createGraphManager(options = {}) {
  const store = options.store;
  const log = typeof options.log === 'function' ? options.log : () => {};

  /**
   * Persist a discovery run's graph.
   *
   * Nodes are upserted into the catalogue so a graph node can be opened, queued
   * or compared later without another network call.
   *
   * @param {object} graph - { anchorKey, nodes, edges } from the citation engine
   * @returns {{ nodes: number, edges: number }}
   */
  function persist(graph) {
    if (!graph || !Array.isArray(graph.nodes)) return { nodes: 0, edges: 0 };
    let nodes = 0;
    let edges = 0;
    for (const node of graph.nodes) {
      if (!node || !node.key || !node.paper) continue;
      try {
        store.upsertResearchPaper({ ...node.paper, canonicalKey: node.key });
        nodes += 1;
      } catch (err) {
        log(`graph node persist failed (${node.key}): ${err && err.message}`);
      }
    }
    for (const edge of graph.edges || []) {
      if (!edge || !edge.from || !edge.to || !EDGE_KINDS.includes(edge.kind)) continue;
      try {
        store.upsertResearchEdge(edge);
        edges += 1;
      } catch (err) {
        log(`graph edge persist failed: ${err && err.message}`);
      }
    }
    return { nodes, edges };
  }

  /**
   * One-hop neighbourhood from the store.
   *
   * Nodes with no stored record are returned as placeholders carrying only their
   * key, because a referenced-but-unknown paper is a real part of the graph and
   * pretending it is absent would silently shrink it.
   *
   * @param {string} canonicalKey
   * @param {{ limit?: number, kinds?: string[] }} [options]
   */
  function around(canonicalKey, options = {}) {
    const limit = Number(options.limit) || 120;
    const allowed = Array.isArray(options.kinds) && options.kinds.length ? new Set(options.kinds) : null;
    const anchor = store.getResearchPaper(canonicalKey);
    const edges = store.researchEdgesAround(canonicalKey, limit * 4)
      .filter((edge) => !allowed || allowed.has(edge.kind))
      .slice(0, limit * 2);

    const byKey = new Map();
    const add = (key, role) => {
      if (!key || byKey.has(key)) return;
      const paper = store.getResearchPaper(key);
      byKey.set(key, {
        key,
        role,
        title: paper ? paper.title : key,
        year: paper ? paper.year : null,
        authors: paper ? paper.authors : [],
        doi: paper ? paper.doi : (key.startsWith('doi:') ? key.slice(4) : null),
        isOpenAccess: paper ? paper.isOpenAccess : false,
        citationCount: paper ? paper.citationCount : null,
        domains: paper ? paper.domains : [],
        known: Boolean(paper)
      });
    };
    add(canonicalKey, 'anchor');
    for (const edge of edges) {
      if (edge.from === canonicalKey) add(edge.to, 'out');
      else add(edge.from, 'in');
    }

    return {
      anchor: anchor || { canonicalKey, title: canonicalKey, known: false },
      nodes: [...byKey.values()],
      edges,
      counts: {
        // Reported separately because a view that shows "12 connections" without
        // saying how many are citations is misleading.
        citations: edges.filter((edge) => CITATION_KINDS.has(edge.kind)).length,
        inferences: edges.filter((edge) => INFERENCE_KINDS.has(edge.kind)).length
      }
    };
  }

  /**
   * Shortest path between two papers.
   *
   * Breadth-first over citation edges by default. When `kinds` is widened the
   * result is labelled with the kinds that were traversed so the caller can say
   * "linked through shared references" rather than "citation path".
   *
   * @param {string} fromKey
   * @param {string} toKey
   * @param {{ maxDepth?: number, kinds?: string[] }} [options]
   */
  function paths(fromKey, toKey, options = {}) {
    const maxDepth = Math.min(Number(options.maxDepth) || 4, 6);
    const kinds = Array.isArray(options.kinds) && options.kinds.length ? new Set(options.kinds) : CITATION_KINDS;
    if (!fromKey || !toKey) return { found: false, depth: 0, path: [], kinds: [] };
    if (fromKey === toKey) return { found: true, depth: 0, path: [fromKey], kinds: [] };

    let frontier = [[fromKey]];
    const seen = new Set([fromKey]);
    for (let depth = 1; depth <= maxDepth; depth += 1) {
      const next = [];
      for (const path of frontier) {
        const tail = path[path.length - 1];
        const neighbours = store.researchEdgesAround(tail, 300).filter((edge) => kinds.has(edge.kind));
        for (const edge of neighbours) {
          const neighbour = edge.from === tail ? edge.to : edge.from;
          if (seen.has(neighbour)) continue;
          const candidate = [...path, neighbour];
          if (neighbour === toKey) {
            return {
              found: true,
              depth,
              path: candidate,
              kinds: pathKinds(candidate),
              // Named so a caller cannot present an inference chain as citation.
              citationOnly: [...new Set(pathKinds(candidate))].every((kind) => CITATION_KINDS.has(kind))
            };
          }
          seen.add(neighbour);
          next.push(candidate);
        }
      }
      frontier = next;
      if (!frontier.length) break;
    }
    return { found: false, depth: 0, path: [], kinds: [] };

    function pathKinds(sequence) {
      const out = [];
      for (let i = 0; i < sequence.length - 1; i += 1) {
        const edges = store.researchEdgesAround(sequence[i], 300);
        const hit = edges.find((edge) => (edge.from === sequence[i] && edge.to === sequence[i + 1])
          || (edge.to === sequence[i] && edge.from === sequence[i + 1]));
        if (hit) out.push(hit.kind);
      }
      return out;
    }
  }

  /**
   * Papers that connect otherwise separate groups.
   *
   * A bridge is a node whose neighbours are not neighbours of each other: it is
   * the only route between them. That is the definition a reader means by
   * "bridging paper", and it is computed from the edge set rather than from a
   * similarity score.
   *
   * @param {object} options
   * @param {number} [options.limit]
   */
  function bridges(options = {}) {
    const limit = Number(options.limit) || 10;
    const candidates = new Set();
    // Seed from the papers the user has actually engaged with: a bridge between
    // two clusters nobody is reading is not a useful suggestion.
    for (const entry of store.researchQueueList(null, 60)) candidates.add(entry.canonicalKey);
    for (const event of store.researchEvents('discover', 40)) if (event.canonicalKey) candidates.add(event.canonicalKey);

    const found = [];
    for (const key of candidates) {
      const edges = store.researchEdgesAround(key, 200);
      const neighbours = [...new Set(edges.map((edge) => (edge.from === key ? edge.to : edge.from)))];
      if (neighbours.length < 2) continue;

      // Count neighbour pairs that share no edge: those are the gaps this node
      // sits across.
      let gaps = 0;
      const neighbourEdges = new Map();
      for (const neighbour of neighbours) {
        const local = store.researchEdgesAround(neighbour, 60)
          .map((edge) => (edge.from === neighbour ? edge.to : edge.from));
        neighbourEdges.set(neighbour, new Set(local));
      }
      for (let i = 0; i < neighbours.length; i += 1) {
        for (let j = i + 1; j < neighbours.length; j += 1) {
          if (!neighbourEdges.get(neighbours[i]).has(neighbours[j])) gaps += 1;
        }
      }
      const pairCount = (neighbours.length * (neighbours.length - 1)) / 2;
      if (pairCount < 3) continue;
      const score = gaps / pairCount;
      if (score < 0.5) continue;
      const paper = store.getResearchPaper(key);
      found.push({
        canonicalKey: key,
        title: paper ? paper.title : key,
        year: paper ? paper.year : null,
        neighbours: neighbours.length,
        score: Number(score.toFixed(3)),
        explanation: `Connects ${neighbours.length} papers that are not otherwise linked (${gaps} of ${pairCount} pairs share no edge).`
      });
    }

    found.sort((a, b) => b.score - a.score || b.neighbours - a.neighbours);
    return found.slice(0, limit);
  }

  /**
   * The clusters the stored graph currently contains.
   *
   * Connected components over all edge kinds. Labelled by the most common domain
   * among member papers, which is descriptive rather than predictive.
   */
  function clusters(options = {}) {
    const minSize = Number(options.minSize) || 3;
    const seeds = options.seeds || [];
    const visited = new Set();
    const components = [];

    const seedsToUse = seeds.length ? seeds : collectKnownKeys();
    for (const start of seedsToUse) {
      if (visited.has(start)) continue;
      const queue = [start];
      const members = [];
      visited.add(start);
      while (queue.length) {
        const key = queue.shift();
        members.push(key);
        for (const edge of store.researchEdgesAround(key, 200)) {
          const neighbour = edge.from === key ? edge.to : edge.from;
          if (visited.has(neighbour)) continue;
          visited.add(neighbour);
          queue.push(neighbour);
          if (queue.length + members.length > 4000) break;
        }
      }
      if (members.length >= minSize) components.push(members);
    }

    return components.map((members) => {
      const papers = members.map((key) => store.getResearchPaper(key)).filter(Boolean);
      const domainCounts = new Map();
      for (const paper of papers) {
        for (const domain of paper.domains || []) {
          const id = typeof domain === 'string' ? domain : domain.id;
          if (!id) continue;
          domainCounts.set(id, (domainCounts.get(id) || 0) + 1);
        }
      }
      const topDomains = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([id, count]) => ({ id, count }));
      return {
        size: members.length,
        keys: members.slice(0, 200),
        domains: topDomains,
        label: topDomains.length ? topDomains[0].id.replace(/-/g, ' ') : 'unclassified',
        known: papers.length
      };
    }).sort((a, b) => b.size - a.size);
  }

  /** Keys the graph already knows about, used to seed a cluster walk. */
  function collectKnownKeys() {
    const keys = new Set();
    for (const entry of store.researchQueueList(null, 100)) keys.add(entry.canonicalKey);
    for (const paper of store.recentResearchPapers(200)) keys.add(paper.canonicalKey);
    return [...keys];
  }

  /**
   * Store a semantic edge between two papers discovered together.
   *
   * Conditional on a floor so the graph does not fill with weak links: a graph
   * where everything is connected to everything carries no information.
   *
   * @param {object} a
   * @param {object} b
   * @param {number} strength
   * @param {number} [floor=0.55]
   */
  function linkSemantic(a, b, strength, floor = 0.55) {
    if (!a || !b || !a.canonicalKey || !b.canonicalKey) return false;
    if (!Number.isFinite(strength) || strength < floor) return false;
    store.upsertResearchEdge({
      from: a.canonicalKey,
      to: b.canonicalKey,
      kind: 'semantic',
      strength: Number(strength.toFixed(3)),
      evidence: `lexical-semantic overlap ${Math.round(strength * 100)}%`
    });
    return true;
  }

  /** Aggregate numbers for the Explore header. */
  function stats() {
    return {
      papers: store.researchPaperCount(),
      edges: store.researchEdgeCount(),
      queue: store.researchQueueList(null, 1000).length,
      notifications: store.researchNotifications('new', 200).length
    };
  }

  return { persist, around, paths, bridges, clusters, stats, linkSemantic, CITATION_KINDS, INFERENCE_KINDS };
}

module.exports = { createGraphManager, CITATION_KINDS, INFERENCE_KINDS };