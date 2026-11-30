/* ============================================================================
   Knowledge Graph: the view model.

   Pure data and presentation constants — no DOM, no canvas, no IPC. It answers
   the questions the canvas and the surface both need answered the same way, so
   there is one definition of "what is visible", "how big is this node" and "what
   shape means what" instead of two that drift.

   The shape vocabulary is the one thing a reader learns once:

     circle    book          diamond   paper
     square    concept       hexagon   author
     ring      subject / topic / subtopic
     stack     collection    pill      note        bar   highlight

   Size is `importance`, which the projection derives from degree, citations,
   reading activity and engagement. It is deliberately not a second score
   invented in the view: if a node looks important, the inspector can say why.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GraphModel = api;
})(typeof window !== 'undefined' ? window : null, () => {
  'use strict';

  const KINDS = Object.freeze({
    book: {
      label: 'Book',
      shape: 'circle',
      base: 9,
      light: '#2f6f4e',
      dark: '#6ecf9b',
      hint: 'A document in your library'
    },
    paper: {
      label: 'Paper',
      shape: 'diamond',
      base: 8,
      light: '#2563b8',
      dark: '#7fb2ff',
      hint: 'A paper in the research catalogue'
    },
    concept: {
      label: 'Concept',
      shape: 'square',
      base: 5.5,
      light: '#b3541e',
      dark: '#ffa06b',
      hint: 'A tag, keyword or scientific concept'
    },
    author: {
      label: 'Author',
      shape: 'hex',
      base: 7,
      light: '#6b3fb0',
      dark: '#b79bff',
      hint: 'Someone who wrote at least one document here'
    },
    subject: {
      label: 'Subject',
      shape: 'ring',
      base: 10,
      light: '#8a6d1f',
      dark: '#e2c169',
      hint: 'A broad subject or category'
    },
    topic: {
      label: 'Topic',
      shape: 'ring',
      base: 8,
      light: '#2a7a7a',
      dark: '#6fd3d3',
      hint: 'A topic inside a subject'
    },
    subtopic: {
      label: 'Subtopic',
      shape: 'ring',
      base: 6.5,
      light: '#4a7a2a',
      dark: '#a7d98a',
      hint: 'A narrower topic'
    },
    collection: {
      label: 'Collection',
      shape: 'stack',
      base: 11,
      light: '#8a3f5e',
      dark: '#f090b5',
      hint: 'A collection you created'
    },
    note: {
      label: 'Note',
      shape: 'pill',
      base: 4.5,
      light: '#6b6b6b',
      dark: '#c4c4c4',
      hint: 'A note you wrote on a page'
    },
    highlight: {
      label: 'Highlight',
      shape: 'bar',
      base: 4,
      light: '#c08a00',
      dark: '#ffd166',
      hint: 'A passage you highlighted'
    },
    course: {
      label: 'Course',
      shape: 'hex',
      base: 9,
      light: '#0d9488',
      dark: '#2dd4bf',
      hint: 'A course in Corsoe'
    },
    lecture: {
      label: 'Lecture',
      shape: 'diamond',
      base: 6.5,
      light: '#0284c7',
      dark: '#38bdf8',
      hint: 'A lecture in a course'
    },
    journal: {
      label: 'Journal',
      shape: 'stack',
      base: 9,
      light: '#4f46e5',
      dark: '#818cf8',
      hint: 'A journal notebook'
    },
    journal_page: {
      label: 'Journal page',
      shape: 'pill',
      base: 5,
      light: '#0369a1',
      dark: '#7dd3fc',
      hint: 'A page inside a journal'
    }
  });

  const EDGE_STYLE = Object.freeze({
    citation: { label: 'Citation', light: '#4a4a4a', dark: '#d0d0d0', width: 1.3, dash: [], arrow: true, strength: 'fact' },
    prerequisite: { label: 'Prerequisite', light: '#8a6d1f', dark: '#e2c169', width: 1.1, dash: [7, 4], arrow: true, strength: 'inference' },
    'shared-concept': { label: 'Shared concept', light: '#b3541e', dark: '#ffa06b', width: 0.9, dash: [], arrow: false, strength: 'fact' },
    'shared-keyword': { label: 'Shared keyword', light: '#8a8a8a', dark: '#a8a8a8', width: 0.7, dash: [2, 3], arrow: false, strength: 'inference' },
    'similar-methodology': { label: 'Similar method', light: '#2a7a7a', dark: '#6fd3d3', width: 0.9, dash: [8, 3, 2, 3], arrow: false, strength: 'inference' },
    'related-research': { label: 'Related research', light: '#6b3fb0', dark: '#b79bff', width: 0.9, dash: [5, 4], arrow: false, strength: 'inference' },
    'same-author': { label: 'Same author', light: '#8a8a8a', dark: '#a8a8a8', width: 0.6, dash: [], arrow: false, strength: 'fact' },
    'authored-by': { label: 'Authored by', light: '#8a8a8a', dark: '#a8a8a8', width: 1, dash: [], arrow: true, strength: 'fact' },
    'same-subject': { label: 'Same subject', light: '#b9a25a', dark: '#d8c68a', width: 0.7, dash: [], arrow: false, strength: 'fact' },
    'user-link': { label: 'Your connection', light: '#1f6feb', dark: '#5b9bff', width: 2, dash: [], arrow: false, strength: 'user' },
    'ai-link': { label: 'AI suggestion', light: '#8f6bd6', dark: '#b79bff', width: 1.2, dash: [4, 4], arrow: false, strength: 'suggestion' },
    'in-collection': { label: 'In collection', light: '#8a3f5e', dark: '#f090b5', width: 0.8, dash: [1, 2], arrow: false, strength: 'fact' },
    'notes-on': { label: 'Note on', light: '#6b6b6b', dark: '#c4c4c4', width: 0.8, dash: [3, 2], arrow: true, strength: 'fact' },
    annotates: { label: 'Highlight in', light: '#c08a00', dark: '#ffd166', width: 0.8, dash: [3, 2], arrow: true, strength: 'fact' }
  });

  const DETAIL = Object.freeze({ far: 0.32, mid: 0.75 });

  function isDark() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch (_) {
      return false;
    }
  }

  function colorOf(kind, dark = isDark()) {
    const entry = KINDS[kind] || KINDS.concept;
    return dark ? entry.dark : entry.light;
  }

  function labelOfKind(kind) {
    return (KINDS[kind] && KINDS[kind].label) || kind;
  }

  /** Radius in world units. Importance is 0..1; the floor keeps tiny nodes visible. */
  function radiusOf(node) {
    const entry = KINDS[node.kind] || KINDS.concept;
    const importance = Number.isFinite(Number(node.importance)) ? Number(node.importance) : 0.4;
    return entry.base * (0.7 + 0.85 * Math.sqrt(Math.max(0, importance)));
  }

  function detailLevel(scale) {
    if (scale < DETAIL.far) return 'far';
    if (scale < DETAIL.mid) return 'mid';
    return 'near';
  }

  /**
   * Build the runtime model from one snapshot.
   *
   * Positions are attached from `positions` (persisted layout or a fresh
   * simulation) so the canvas and the layout engine share one node object and
   * cannot disagree about where something is.
   */
  function create(snapshot, options = {}) {
    const sourceNodes = Array.isArray(snapshot && snapshot.nodes) ? snapshot.nodes : [];
    const sourceEdges = Array.isArray(snapshot && snapshot.edges) ? snapshot.edges : [];
    const positions = options.positions instanceof Map
      ? options.positions
      : new Map(Object.entries(options.positions || {}));

    const nodes = sourceNodes.map((node) => {
      const position = positions.get(node.id);
      return {
        ...node,
        x: position && Number.isFinite(position.x) ? position.x : 0,
        y: position && Number.isFinite(position.y) ? position.y : 0,
        z: position && Number.isFinite(position.z) ? position.z : 0,
        vx: 0,
        vy: 0,
        vz: 0,
        pinned: Boolean(position && position.pinned),
        placed: Boolean(position && Number.isFinite(position.x)),
        radius: radiusOf(node),
        cluster: (node.meta && node.meta.cluster) || null
      };
    });

    const byId = new Map(nodes.map((node) => [node.id, node]));
    const adjacency = new Map();
    for (const node of nodes) adjacency.set(node.id, []);
    const edges = [];
    for (const edge of sourceEdges) {
      if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
      const record = {
        ...edge,
        confidence: Number(edge.confidence) || 0,
        style: EDGE_STYLE[edge.kind] || EDGE_STYLE['same-subject']
      };
      edges.push(record);
      adjacency.get(edge.from).push({ edge: record, peer: edge.to });
      adjacency.get(edge.to).push({ edge: record, peer: edge.from });
    }

    return {
      scope: snapshot.scope,
      mode: snapshot.mode,
      nodes,
      edges,
      byId,
      adjacency,
      clusters: snapshot.clusters || [],
      stats: snapshot.stats || {},
      truncated: Boolean(snapshot.truncated),
      limit: snapshot.limit || nodes.length,
      build: snapshot.build || null
    };
  }

  /** Neighbours of a node in the current model. */
  function neighbours(model, id) {
    return model.adjacency.get(id) || [];
  }

  /** The set of node ids within `depth` hops of `id`, including itself. */
  function neighbourhood(model, id, depth = 1) {
    const seen = new Set([id]);
    let frontier = [id];
    for (let level = 0; level < Math.max(1, Math.min(4, depth)); level += 1) {
      const next = [];
      for (const cursor of frontier) {
        for (const { peer } of model.adjacency.get(cursor) || []) {
          if (seen.has(peer)) continue;
          seen.add(peer);
          next.push(peer);
        }
      }
      frontier = next;
      if (!frontier.length) break;
    }
    return seen;
  }

  /**
   * Apply the surface's visibility state.
   *
   * `hiddenNodeKinds` removes nodes; an edge survives only when both endpoints
   * survive and its own kind is not hidden. Search does not filter — it marks,
   * because a search that hides the neighbourhood of a hit is not a search.
   */
  function applyVisibility(model, state = {}) {
    const hiddenNodes = new Set(state.hiddenNodeKinds || []);
    const hiddenEdges = new Set(state.hiddenEdgeKinds || []);
    const showAi = Boolean(state.showAi);
    const query = String(state.query || '').trim().toLowerCase();

    const nodes = model.nodes.filter((node) => !hiddenNodes.has(node.kind));
    const present = new Set(nodes.map((node) => node.id));
    const edges = model.edges.filter((edge) => present.has(edge.from)
      && present.has(edge.to)
      && !hiddenEdges.has(edge.kind)
      && (showAi || edge.origin !== 'ai'));

    const matches = new Set();
    if (query) {
      for (const node of nodes) {
        if (node.label.toLowerCase().includes(query)
          || (node.sublabel && node.sublabel.toLowerCase().includes(query))) matches.add(node.id);
      }
    }

    return { nodes, edges, matches, present };
  }

  function describeNode(node) {
    const kind = labelOfKind(node.kind);
    const meta = node.meta || {};
    const facts = [];
    if (meta.author) facts.push(meta.author);
    if (meta.year) facts.push(String(meta.year));
    if (meta.venue) facts.push(meta.venue);
    if (meta.format && node.kind === 'book') facts.push(String(meta.format).toUpperCase());
    if (meta.degree || node.degree) facts.push(`${node.degree || 0} connections`);
    return { kind, subtitle: facts.join(' · '), meta };
  }

  return {
    KINDS,
    EDGE_STYLE,
    DETAIL,
    create,
    neighbours,
    neighbourhood,
    applyVisibility,
    radiusOf,
    colorOf,
    labelOfKind,
    detailLevel,
    describeNode,
    isDark
  };
});
