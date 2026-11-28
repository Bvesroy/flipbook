/* ============================================================================
   Batch 6 — Personal Knowledge dashboard engine (Feature 10 of the batch).

   This engine is an AGGREGATOR, not an eleventh knowledge engine. It builds ten
   live tiles by reading the existing Batches 1–5 services and the pk_* tables
   through the one shared store. It never builds a graph, never scores a gap,
   never decides what is "recalled", and never reaches into a sibling engine
   (ctx._engines is deliberately not consulted).

   Failure discipline: a tile whose source is missing, throws or answers
   `{ok:false}` is returned as `{unavailable:true}` with empty items; the other
   nine tiles still render. No method throws across IPC and nothing touches the
   network. Every list is clamped by contracts.LIMITS.
   ========================================================================== */

'use strict';

/* contracts.js is authored in this batch; load it defensively so a parallel
   build cannot make this module unloadable. ctx.contracts wins at runtime. */
function optionalRequire(id) {
  try {
    return require(id);
  } catch (_) {
    return null;
  }
}
const FILE_CONTRACTS = optionalRequire('../contracts') || {};

const FALLBACK_CAVEATS = {
  graph: 'This graph shows relationships recorded in your library, and links marked inferred are suggestions rather than verified facts.',
  profile: 'This profile describes reading activity on this machine, not your expertise or any personal attribute, and you can correct or clear any entry.',
  gap: 'A gap here means no matching document is in this library; it is not evidence that you lack the knowledge or that the field lacks literature.',
  connection: 'Connections appear only when a shared principle and a source reference can be named; unverified links are labelled inferred, never presented as facts.',
  recall: 'These reminders are ranked from library activity as suggestions, not as a measure of what you should already know, and you can dismiss or snooze any item.'
};

const FALLBACK_LIMITS = {
  nodes: 40000,
  edges: 120000,
  profileEntries: 2000,
  projects: 5000,
  ideas: 20000,
  timelineEvents: 20000,
  timelinePoints: 240,
  historyRows: 20000,
  recallItems: 5000,
  gaps: 5000,
  connections: 5000,
  conversations: 1000,
  listItems: 200
};

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function createDashboardEngine(ctx) {
  const context = isObject(ctx) ? ctx : {};
  const sourceContracts = isObject(context.contracts) ? context.contracts : FILE_CONTRACTS;
  const CAVEATS = isObject(sourceContracts.CAVEATS) ? { ...sourceContracts.CAVEATS } : { ...FALLBACK_CAVEATS };
  const LIMITS = isObject(sourceContracts.LIMITS) ? sourceContracts.LIMITS : FALLBACK_LIMITS;
  const log = typeof context.log === 'function' ? context.log : () => {};
  const store = isObject(context.store) ? context.store : {};
  const services = isObject(context.services) ? context.services : {};

  /** Contract ceilings are safety bounds; the dashboard asks for much less. */
  function cap(requested, limitName) {
    const hard = finiteOr(LIMITS[limitName], Infinity);
    const want = finiteOr(requested, 0);
    const floor = Math.max(0, Math.floor(want));
    return Math.min(floor, Math.max(0, Math.floor(hard)));
  }

  const TILE_LIMITS = {
    graphSnapshot: cap(60, 'nodes'),
    graphNodes: cap(4, 'nodes'),
    graphEdges: cap(4, 'edges'),
    mapNodes: cap(40, 'nodes'),
    mapEdges: cap(1, 'edges'),
    interests: cap(6, 'profileEntries'),
    concepts: cap(6, 'nodes'),
    projects: cap(6, 'projects'),
    ideas: cap(6, 'ideas'),
    timelineSeries: cap(12, 'timelinePoints'),
    timelineSnapshots: cap(12, 'historyRows'),
    timelineEvents: cap(12, 'timelineEvents'),
    recall: cap(5, 'recallItems'),
    gaps: cap(5, 'gaps'),
    connections: cap(5, 'connections'),
    assistant: cap(5, 'conversations')
  };

  function text(value, maxLength) {
    const capLength = Math.max(1, Math.floor(finiteOr(maxLength, 300)));
    if (typeof sourceContracts.sanitizeText === 'function') {
      try {
        const cleaned = sourceContracts.sanitizeText(value, capLength);
        if (typeof cleaned === 'string') return cleaned;
      } catch (_) { /* local fallback below */ }
    }
    return String(value === null || value === undefined ? '' : value)
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, capLength);
  }

  function bounded(value, limit) {
    if (typeof sourceContracts.boundedList === 'function') {
      try {
        return sourceContracts.boundedList(value, limit);
      } catch (_) { /* local fallback below */ }
    }
    if (!Array.isArray(value)) return [];
    return value.slice(0, Math.max(0, Math.floor(finiteOr(limit, 0))));
  }

  function labelOf(row, fallback) {
    if (!isObject(row)) return fallback === undefined ? '' : String(fallback);
    const raw = row.label !== undefined && row.label !== null ? row.label
      : row.title !== undefined && row.title !== null ? row.title
        : row.subject !== undefined && row.subject !== null ? row.subject
          : row.reason !== undefined && row.reason !== null ? row.reason
            : row.id !== undefined && row.id !== null ? row.id : fallback;
    return text(raw, 160) || (fallback === undefined ? '' : String(fallback));
  }

  function failure(message, code) {
    const error = new Error(text(message, 300) || 'The source is unavailable.');
    if (code) error.code = String(code);
    return error;
  }

  /* `empty` is an honest service state, not a failed service call: knowledge.map
     reports `{ok:false, reason:'empty'}` before anything has been indexed. */
  const EMPTY_REASONS = new Set(['empty', 'no-history', 'not-enough-history', 'no-evidence']);

  function unwrap(result, label) {
    if (result === null || result === undefined) throw failure(`${label} returned nothing`, 'unavailable');
    if (isObject(result) && result.ok === false) {
      if (EMPTY_REASONS.has(String(result.reason || ''))) return { ...result, ok: true, empty: true };
      throw failure(result.message || result.error || `${label} failed`, result.code || result.reason || 'service-error');
    }
    return result;
  }

  function serviceMethod(serviceName, method, params) {
    const service = services[serviceName];
    if (!isObject(service) || typeof service[method] !== 'function') {
      throw failure(`${serviceName}.${method} is unavailable`, 'unavailable');
    }
    let result;
    try {
      result = params === undefined ? service[method]() : service[method](params);
    } catch (error) {
      throw failure(`${serviceName}.${method}: ${error && error.message ? error.message : String(error)}`, 'service-error');
    }
    return unwrap(result, `${serviceName}.${method}`);
  }

  function storeList(read, label) {
    let result;
    try {
      result = read();
    } catch (error) {
      throw failure(`${label}: ${error && error.message ? error.message : String(error)}`, 'store-error');
    }
    if (Array.isArray(result)) return result;
    if (isObject(result) && result.ok === false) {
      throw failure(result.message || `${label} failed`, result.code || 'store-error');
    }
    return [];
  }

  function storeState(key) {
    if (typeof store.getState !== 'function') return null;
    try {
      const value = store.getState(key, null);
      if (isObject(value) && value.ok === false) return null;
      return value === undefined ? null : value;
    } catch (_) {
      return null;
    }
  }

  /** Navigate descriptors point either at a pk view or at the underlying
      book/page/note/research/concept object named by a stored reference. */
  const REF_VIEWS = {
    book: 'book',
    paper: 'research',
    research: 'research',
    note: 'note',
    highlight: 'note',
    page: 'page',
    concept: 'concept',
    subject: 'concept',
    topic: 'concept',
    subtopic: 'concept',
    author: 'concept',
    collection: 'concept',
    venue: 'research'
  };

  function refValue(ref) {
    if (ref === null || ref === undefined) return '';
    if (isObject(ref)) return String(ref.id || ref.ref || ref.refId || ref.nodeRef || '');
    return String(ref);
  }

  function navigateForRef(ref, refKind, fallbackView) {
    const id = refValue(ref);
    if (!id) return { view: String(fallbackView || 'dashboard'), id: null };
    const prefix = id.indexOf(':') > 0 ? id.slice(0, id.indexOf(':')) : '';
    const raw = String(refKind === null || refKind === undefined ? '' : refKind).toLowerCase() || prefix;
    const view = REF_VIEWS[raw] || REF_VIEWS[prefix] || 'concept';
    return { view, id };
  }

  function firstRef(value) {
    if (Array.isArray(value) && value.length) return value[0];
    return null;
  }

  /* ------------------------------------------------------------ tile builders
     Each builder reads ONE tile's existing source and returns only presentation
     data ({summary, items, caveat}). No derived knowledge is recomputed here. */

  function buildGraph() {
    const snap = serviceMethod('graph', 'snapshot', { limit: TILE_LIMITS.graphSnapshot });
    const stats = isObject(snap.stats) ? snap.stats : {};
    const nodes = Array.isArray(snap.nodes) ? snap.nodes : [];
    const edges = Array.isArray(snap.edges) ? snap.edges : [];
    const nodeSample = bounded(nodes, TILE_LIMITS.graphNodes).map((node) => ({
      id: String(node && node.id !== undefined ? node.id : ''),
      label: labelOf(node, String(node && node.id || '')),
      kind: String((node && node.kind) || 'node'),
      type: 'node',
      navigate: { view: 'graph', id: String(node && node.id !== undefined ? node.id : null) }
    }));
    const edgeSample = bounded(edges, TILE_LIMITS.graphEdges).map((edge) => ({
      id: String(edge && edge.id !== undefined ? edge.id : ''),
      label: text(`${refValue(edge && edge.from) || 'unknown'} -> ${refValue(edge && edge.to) || 'unknown'}`, 160),
      kind: String((edge && edge.kind) || 'edge'),
      type: 'edge',
      origin: (edge && edge.origin) || null,
      navigate: { view: 'graph', id: String(edge && edge.id !== undefined ? edge.id : null) }
    }));
    const visibleNodes = finiteOr(stats.visibleNodes, nodes.length);
    const visibleEdges = finiteOr(stats.visibleEdges, edges.length);
    const storedNodes = finiteOr(stats.storedNodes, visibleNodes);
    const storedEdges = finiteOr(stats.storedEdges, visibleEdges);
    return {
      summary: `Graph tile: ${visibleNodes} visible nodes and ${visibleEdges} visible edges `
        + `(library holds ${storedNodes} nodes / ${storedEdges} edges). Showing a small sample only.`
        + (snap.truncated ? ' The underlying snapshot was truncated at its limit.' : ''),
      items: [...nodeSample, ...edgeSample],
      caveat: CAVEATS.graph || null
    };
  }

  function buildInterests() {
    const identity = serviceMethod('knowledge', 'identity');
    const subjects = Array.isArray(identity.subjects) ? identity.subjects : [];
    const diversity = isObject(identity.diversity) ? identity.diversity : {};
    const emerging = Array.isArray(identity.emerging) ? identity.emerging : [];
    const items = bounded(subjects, TILE_LIMITS.interests).map((subject) => {
      const id = String((subject && (subject.slug || subject.id)) || '');
      return {
        id,
        label: labelOf(subject, id),
        kind: 'subject',
        weight: finiteOr(subject && subject.weight, 0),
        documents: finiteOr(subject && subject.documents, 0),
        navigate: { view: 'profile', id: id || null }
      };
    });
    return {
      summary: identity.empty
        ? 'No reading activity has been recorded yet.'
        : `${finiteOr(diversity.subjects, subjects.length)} subjects, ${finiteOr(diversity.disciplines, 0)} disciplines; ${emerging.length} emerging.`,
      items,
      caveat: identity.caveat || CAVEATS.profile || null
    };
  }

  function buildRecentConcepts() {
    const mapResult = serviceMethod('knowledge', 'map', {
      nodeLimit: TILE_LIMITS.mapNodes,
      edgeLimit: TILE_LIMITS.mapEdges
    });
    const graph = isObject(mapResult.graph) ? mapResult.graph : {};
    const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    const concepts = nodes.filter((node) => isObject(node) && (node.kind === 'concept' || node.kind === 'subject'));
    const byId = new Map(concepts.map((node) => [String(node.id), node]));

    /* Timeline is a recency hint only. A missing hint never fails this tile. */
    const recentSlugs = [];
    try {
      const timeline = serviceMethod('knowledge', 'timeline', { limit: TILE_LIMITS.timelineSeries });
      const series = Array.isArray(timeline.series) ? timeline.series : [];
      for (let index = series.length - 1; index >= 0 && recentSlugs.length < TILE_LIMITS.concepts; index -= 1) {
        const point = series[index];
        for (const subject of bounded(isObject(point) && Array.isArray(point.subjects) ? point.subjects : [], TILE_LIMITS.concepts)) {
          const slug = String((subject && (subject.slug || subject.id || subject.label)) || '');
          if (slug && !recentSlugs.includes(slug)) recentSlugs.push(slug);
        }
      }
    } catch (_) { /* recency ordering is best-effort, not a source failure */ }

    const picked = [];
    for (const slug of recentSlugs) {
      const found = byId.get(slug) || byId.get(`concept:${slug}`) || byId.get(`subject:${slug}`);
      if (found && !picked.includes(found)) picked.push(found);
      if (picked.length >= TILE_LIMITS.concepts) break;
    }
    for (const node of concepts) {
      if (picked.length >= TILE_LIMITS.concepts) break;
      if (!picked.includes(node)) picked.push(node);
    }
    const items = picked.map((node) => {
      const id = String(node.id);
      return {
        id,
        label: labelOf(node, id),
        kind: String(node.kind || 'concept'),
        navigate: { view: 'graph', id }
      };
    });
    return {
      summary: concepts.length
        ? `${concepts.length} concepts/subjects in the knowledge map; showing ${items.length} recent.`
        : 'No concepts have been recorded in the knowledge map yet.',
      items,
      caveat: CAVEATS.graph || null
    };
  }

  function buildProjects() {
    const rows = storeList(() => store.projects.list({ limit: TILE_LIMITS.projects }), 'store.projects.list');
    const items = bounded(rows, TILE_LIMITS.projects).map((project) => {
      const id = String((project && project.id) || '');
      return {
        id,
        label: labelOf(project, id),
        status: (project && project.status) || null,
        progress: finiteOr(project && project.progress, 0),
        navigate: { view: 'projects', id: id || null }
      };
    });
    const active = rows.filter((project) => project && project.status === 'active').length;
    return {
      summary: rows.length
        ? `${rows.length} research projects recorded; ${active} active.`
        : 'No research projects recorded yet.',
      items,
      caveat: null
    };
  }

  function buildIdeas() {
    const rows = storeList(() => store.ideas.list({ limit: TILE_LIMITS.ideas }), 'store.ideas.list');
    const items = bounded(rows, TILE_LIMITS.ideas).map((idea) => {
      const id = String((idea && idea.id) || '');
      return {
        id,
        label: labelOf(idea, id),
        status: (idea && idea.status) || null,
        priority: (idea && idea.priority) || null,
        navigate: { view: 'ideas', id: id || null }
      };
    });
    const exploring = rows.filter((idea) => idea && idea.status === 'exploring').length;
    return {
      summary: rows.length
        ? `${rows.length} ideas captured; ${exploring} exploring.`
        : 'No ideas captured yet.',
      items,
      caveat: null
    };
  }

  function buildTimeline() {
    const timeline = serviceMethod('knowledge', 'timeline', { limit: TILE_LIMITS.timelineSeries });
    const events = storeList(() => store.timeline.list({ limit: TILE_LIMITS.timelineEvents }), 'store.timeline.list');
    const series = Array.isArray(timeline.series) ? timeline.series : [];
    const snapshots = Array.isArray(timeline.snapshots) ? timeline.snapshots : [];
    const items = bounded(events, TILE_LIMITS.timelineEvents).map((event) => {
      const id = String((event && event.id) || '');
      return {
        id,
        label: labelOf(event, id),
        kind: (event && event.kind) || null,
        actor: (event && event.actor) || null,
        ts: (event && event.ts) || null,
        navigate: { view: 'timeline', id: id || null }
      };
    });
    return {
      summary: `${items.length} recorded timeline events; ${bounded(series, TILE_LIMITS.timelineSeries).length} monthly points `
        + `and ${bounded(snapshots, TILE_LIMITS.timelineSnapshots).length} snapshots.`,
      items,
      caveat: timeline.caveat || null
    };
  }

  function buildRecall() {
    const rows = storeList(() => store.recall.list({ limit: TILE_LIMITS.recall }), 'store.recall.list');
    const settings = storeState('pk.recall.settings');
    const items = bounded(rows, TILE_LIMITS.recall).map((item) => {
      const id = String((item && item.id) || '');
      const ref = item && (item.ref !== undefined ? item.ref : item.refId);
      const refKind = item && (item.ref_kind !== undefined ? item.ref_kind : item.refKind);
      return {
        id,
        label: labelOf(item, refValue(ref) || id),
        ref: refValue(ref) || null,
        refKind: refKind || null,
        state: (item && item.state) || null,
        score: finiteOr(item && item.score, 0),
        navigate: navigateForRef(ref, refKind, 'recall')
      };
    });
    const frequency = isObject(settings) && settings.frequency ? String(settings.frequency) : null;
    return {
      summary: `${items.length} recall suggestion${items.length === 1 ? '' : 's'} recorded${frequency ? `; reminder frequency ${frequency}` : ''}.`,
      items,
      caveat: CAVEATS.recall || null
    };
  }

  function buildGaps() {
    const rows = storeList(() => store.gaps.list({ limit: TILE_LIMITS.gaps }), 'store.gaps.list');
    const items = bounded(rows, TILE_LIMITS.gaps).map((gap) => {
      const id = String((gap && gap.id) || '');
      const ref = firstRef(gap && gap.refs);
      return {
        id,
        label: labelOf(gap, id),
        kind: (gap && gap.kind) || null,
        priority: finiteOr(gap && gap.priority, 0),
        caveat: (gap && gap.caveat) || CAVEATS.gap || null,
        navigate: navigateForRef(ref, null, 'gaps')
      };
    });
    const library = rows.filter((gap) => gap && gap.kind === 'library-gap').length;
    const knowledge = rows.filter((gap) => gap && gap.kind === 'knowledge-gap').length;
    return {
      summary: rows.length
        ? `${rows.length} recorded gaps: ${library} library, ${knowledge} knowledge.`
        : 'No gaps recorded yet.',
      items,
      caveat: CAVEATS.gap || null
    };
  }

  function buildConnections() {
    const rows = storeList(() => store.connections.list({ limit: TILE_LIMITS.connections }), 'store.connections.list');
    const items = bounded(rows, TILE_LIMITS.connections).map((connection) => {
      const id = String((connection && connection.id) || '');
      const from = String((connection && (connection.from_subject || connection.fromSubject)) || '');
      const to = String((connection && (connection.to_subject || connection.toSubject)) || '');
      const ref = firstRef(connection && (connection.references || connection.evidence));
      return {
        id,
        label: text(`${from || 'Unknown'} <-> ${to || 'Unknown'}`, 160),
        verdict: (connection && connection.verdict) || 'inferred',
        score: finiteOr(connection && connection.score, 0),
        navigate: navigateForRef(ref, null, 'connections')
      };
    });
    const inferred = rows.filter((connection) => connection && connection.verdict === 'inferred').length;
    return {
      summary: rows.length
        ? `${rows.length} cross-disciplinary connections recorded; ${inferred} inferred.`
        : 'No cross-disciplinary connections recorded yet.',
      items,
      caveat: CAVEATS.connection || null
    };
  }

  function buildAssistant() {
    const rows = storeList(
      () => store.assistant.conversations({ limit: TILE_LIMITS.assistant }),
      'store.assistant.conversations'
    );
    const items = bounded(rows, TILE_LIMITS.assistant).map((conversation) => {
      const id = String((conversation && conversation.id) || '');
      return {
        id,
        label: labelOf(conversation, id) || 'Conversation',
        navigate: { view: 'assistant', id: id || null }
      };
    });
    return {
      summary: rows.length
        ? `${rows.length} assistant conversation${rows.length === 1 ? '' : 's'} recorded.`
        : 'No assistant conversations recorded yet.',
      items,
      caveat: null
    };
  }

  /* ------------------------------------------------------------------- tiles */

  const TILE_DEFS = [
    { id: 'graph', title: 'Knowledge graph', kind: 'graph', source: 'services.graph.snapshot', view: 'graph', caveatKey: 'graph', max: TILE_LIMITS.graphNodes + TILE_LIMITS.graphEdges, build: buildGraph },
    { id: 'interests', title: 'Interests & disciplines', kind: 'profile', source: 'services.knowledge.identity', view: 'profile', caveatKey: 'profile', max: TILE_LIMITS.interests, build: buildInterests },
    { id: 'recentConcepts', title: 'Recent concepts', kind: 'concepts', source: 'services.knowledge.map + services.knowledge.timeline', view: 'graph', caveatKey: 'graph', max: TILE_LIMITS.concepts, build: buildRecentConcepts },
    { id: 'projects', title: 'Research projects', kind: 'projects', source: 'store.projects.list', view: 'projects', caveatKey: null, max: TILE_LIMITS.projects, build: buildProjects },
    { id: 'ideas', title: 'Idea incubator', kind: 'ideas', source: 'store.ideas.list', view: 'ideas', caveatKey: null, max: TILE_LIMITS.ideas, build: buildIdeas },
    { id: 'timeline', title: 'Knowledge timeline', kind: 'timeline', source: 'services.knowledge.timeline + store.timeline.list', view: 'timeline', caveatKey: null, max: TILE_LIMITS.timelineEvents, build: buildTimeline },
    { id: 'recall', title: 'Recall reminders', kind: 'recall', source: 'store.recall.list + store state', view: 'recall', caveatKey: 'recall', max: TILE_LIMITS.recall, build: buildRecall },
    { id: 'gaps', title: 'Gaps & opportunities', kind: 'gaps', source: 'store.gaps.list', view: 'gaps', caveatKey: 'gap', max: TILE_LIMITS.gaps, build: buildGaps },
    { id: 'connections', title: 'Cross-disciplinary connections', kind: 'connections', source: 'store.connections.list', view: 'connections', caveatKey: 'connection', max: TILE_LIMITS.connections, build: buildConnections },
    { id: 'assistant', title: 'Assistant conversations', kind: 'assistant', source: 'store.assistant.conversations', view: 'assistant', caveatKey: null, max: TILE_LIMITS.assistant, build: buildAssistant }
  ];

  function get(params) {
    const input = isObject(params) ? params : {};
    let generatedAt = null;
    if ((input.now || input.generatedAt) && typeof sourceContracts.timestamp === 'function') {
      try {
        generatedAt = sourceContracts.timestamp(input.now || input.generatedAt);
      } catch (_) { /* fall through to the runtime clock */ }
    }
    if (!generatedAt) generatedAt = new Date().toISOString();

    const tiles = [];
    const errors = [];
    for (const def of TILE_DEFS) {
      const base = {
        id: def.id,
        title: def.title,
        kind: def.kind,
        summary: '',
        items: [],
        source: def.source,
        navigate: { view: def.view, id: null },
        caveat: def.caveatKey && CAVEATS[def.caveatKey] ? CAVEATS[def.caveatKey] : null
      };
      try {
        const built = def.build() || {};
        tiles.push({
          ...base,
          summary: text(built.summary, 400),
          items: bounded(built.items, cap(def.max, 'listItems')),
          caveat: built.caveat !== undefined ? built.caveat : base.caveat
        });
      } catch (error) {
        const code = (error && error.code) || 'unavailable';
        const message = text(error && error.message ? error.message : error, 300) || 'The tile source is unavailable.';
        log(`[pk] dashboard tile ${def.id} unavailable: ${message}`);
        errors.push({ tile: def.id, code, message });
        tiles.push({ ...base, summary: 'This tile is unavailable in this build.', unavailable: true });
      }
    }

    return {
      ok: true,
      generatedAt,
      tiles,
      caveats: { ...CAVEATS },
      errors
    };
  }

  return { get };
}

module.exports = { createDashboardEngine };
