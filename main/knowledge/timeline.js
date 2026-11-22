/* ============================================================================
   Knowledge Evolution: the timeline.

   A snapshot is a pointer into the content-addressed graph table plus the
   instant that graph describes. The timeline is the ordered list of those
   pointers, which makes it the only place in this feature that can answer "what
   did this look like before, and what changed".

   Three claims this module is deliberately careful about, because they are the
   three ways a history view lies:

   1. **`asOf` is the evidence date, not the write date.** A snapshot taken today
      of a library whose newest dated row is from 2024 describes 2024, and that is
      what it records. Storing the clock instead would drop a 2024 graph on a
      2026 point and turn every later rebuild into a fake change.

   2. **A reconstruction is a re-derivation, not a recording.** `graphFor` rebuilds
      a graph from the evidence timestamps that still exist in the library, using
      the same builder that produced the live graph. That makes it a *lower
      bound* on what was known at that instant: a document added in 2026 cannot
      appear in a 2024 point, and that part is exact. But a document deleted in
      2025 leaves no dated row behind, so it is missing from the 2024 point even
      though it was there. A reconstructed month can therefore under-report the
      past and never over-report it; the UI states this rather than implying the
      reconstruction is a recording.

   3. **Absence of evidence is not an empty graph.** A month before the first
      dated row is returned as zeros with `basis: 'empty'` so a chart keeps a
      continuous axis, and `point()` refuses outright with `null` instead of
      handing back an empty graph dressed up as history.

   Nothing here writes a library table and nothing reaches the network: the store
   owns the SQL, the builder owns the graph, and this file owns the ordering.
   ========================================================================== */

const { LIMITS, monthKey, monthsBetween, timestamp } = require('./contracts');
const { hydrateGraph, indexNodes, round } = require('./build');

/** Kinds that count as a document. Notes and highlights are evidence, not items. */
const DOCUMENT_KINDS = new Set(['book', 'paper']);

/** Reasons that describe an automatic checkpoint rather than a reader request. */
const AUTOMATIC_REASONS = new Set(['rebuild', 'auto']);

/** Per-array cap for a diff payload. A diff is a summary, not a full export. */
const DIFF_ARRAY_CAP = 200;

/** Per-month cap for the subject lists, so one month's payload stays small. */
const MONTH_SUBJECT_CAP = 40;

/** Weight changes smaller than this are float noise between two builds. */
const WEIGHT_EPSILON = 1e-4;

/**
 * The month bucket a value belongs to.
 *
 * Delegates to `contracts.monthKey` so the timeline, the service and the
 * dashboard cannot disagree about which month an instant falls in.
 *
 * @param {string|Date} value
 * @returns {string|null} `YYYY-MM`, or null when the value is not a date
 */
function monthOf(value) {
  return monthKey(value) || null;
}

/**
 * Last instant of a month bucket, in UTC.
 *
 * The bucket definition is `monthKey`, which is an ISO slice; its boundary is
 * therefore the last millisecond that still slices to that bucket. Building the
 * boundary from the same rule is what keeps the label, the instant handed to
 * `graphFor` and the "is this snapshot in that month" check from drifting apart
 * by one month on machines west of UTC.
 *
 * @param {string} month - `YYYY-MM`
 * @returns {string|null} ISO instant
 */
function monthEnd(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]);
  if (!(index >= 1 && index <= 12)) return null;
  // Day 1 of the following month minus one millisecond.
  return new Date(Date.UTC(year, index, 1) - 1).toISOString();
}

/** Step a month bucket by `delta` months, keeping the `YYYY-MM` shape. */
function shiftMonth(month, delta) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!match) return null;
  const total = Number(match[1]) * 12 + (Number(match[2]) - 1) + Number(delta || 0);
  const year = Math.floor(total / 12);
  const index = total - year * 12 + 1;
  return `${String(year).padStart(4, '0')}-${String(index).padStart(2, '0')}`;
}

/** Every dated fact carried by a graph, normalised to ISO strings. */
function evidenceTimes(graph) {
  const out = [];
  for (const node of (graph && graph.nodes) || []) {
    if (node.firstSeenAt) out.push(timestamp(node.firstSeenAt));
    if (node.lastActivityAt) out.push(timestamp(node.lastActivityAt));
  }
  for (const edge of (graph && graph.edges) || []) {
    const at = timestamp(edge.firstSeenAt || edge.at);
    if (at) out.push(at);
  }
  return out.filter(Boolean);
}

/**
 * The newest dated fact in a graph.
 *
 * This is the default `asOf` for a snapshot. It answers "what period does this
 * graph describe?" rather than "when did the app write this row"; a graph of
 * 2024 documents was not different in 2026 just because it was rebuilt then.
 *
 * @returns {string|null} ISO instant, null when the graph carries no dates
 */
function latestEvidence(graph) {
  return evidenceTimes(graph).reduce((latest, at) => (!latest || at > latest ? at : latest), null);
}

/**
 * The oldest dated fact in a graph.
 *
 * Used as the hard floor for history: no point may exist before it, because
 * nothing in the collection can be placed there. A snapshot that predates it is
 * a snapshot of an empty library, which is not the same thing as a state.
 *
 * @returns {string|null} ISO instant
 */
function earliestEvidence(graph) {
  return evidenceTimes(graph).reduce((earliest, at) => (!earliest || at < earliest ? at : earliest), null);
}

// --------------------------------------------------------------- graph reads --

/** Document nodes as display rows, heaviest first for a stable order. */
function documentRows(graph) {
  return ((graph && graph.nodes) || [])
    .filter((node) => DOCUMENT_KINDS.has(node.kind))
    .map((node) => ({
      id: node.id,
      label: node.label || node.id,
      weight: round(Number(node.weight) || 0),
      firstSeenAt: node.firstSeenAt || null,
      minutes: Number(node.metrics && node.metrics.minutes) || 0
    }))
    .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
}

/**
 * Documents per subject, counted from `mentions` edges rather than from a
 * stored metric.
 *
 * `build.js` already records `metrics.documents` on a subject node, and that is
 * used when present. Counting edges as a fallback matters for graphs written by
 * an older build or hydrated from a payload that dropped metrics: the number
 * shown to the reader should come from the edges that are visibly there, not
 * from a field that may be absent.
 *
 * @returns {Map<string, number>} subject node id → distinct document count
 */
function subjectDocumentCounts(graph) {
  const nodes = indexNodes((graph && graph.nodes) || []);
  const documents = new Set();
  for (const node of nodes.values()) if (DOCUMENT_KINDS.has(node.kind)) documents.add(node.id);
  const seen = new Map();
  for (const edge of (graph && graph.edges) || []) {
    if (!edge || !edge.from || !edge.to) continue;
    const target = nodes.get(edge.to);
    if (!target || target.kind !== 'subject') continue;
    if (edge.kind !== 'mentions' && edge.kind !== 'about-subject') continue;
    if (!documents.has(edge.from)) continue;
    let set = seen.get(edge.to);
    if (!set) {
      set = new Set();
      seen.set(edge.to, set);
    }
    set.add(edge.from);
  }
  const counts = new Map();
  for (const [id, set] of seen) counts.set(id, set.size);
  return counts;
}

/**
 * Subject nodes as rows: slug identity, label, weight, document count.
 *
 * The slug, not the node id, is the identity a reader can compare across two
 * graphs: the curated map and the extracted vocabulary both slugify the same
 * way, and a renamed label keeps its slug.
 */
function subjectRows(graph) {
  const counts = subjectDocumentCounts(graph);
  const rows = [];
  for (const node of (graph && graph.nodes) || []) {
    if (node.kind !== 'subject') continue;
    const slug = node.refId
      || (node.payload && node.payload.slug)
      || String(node.id || '').split(':')[1]
      || '';
    if (!slug) continue;
    const stored = node.metrics && Number(node.metrics.documents);
    rows.push({
      slug,
      label: node.label || slug,
      weight: round(Number(node.weight) || 0),
      documents: Number.isFinite(stored) && stored > 0 ? stored : (counts.get(node.id) || 0)
    });
  }
  // Weight first so the month's headline subjects are the ones the reader spent
  // the most on; the slug breaks ties so two runs cannot disagree.
  rows.sort((a, b) => b.weight - a.weight || a.slug.localeCompare(b.slug));
  return rows;
}

/** One-line description of a graph, used as the `from` / `to` side of a delta. */
function summariseGraph(graph) {
  if (!graph) return null;
  return {
    id: graph.id || null,
    asOf: graph.asOf || null,
    nodes: (graph.nodes || []).length,
    edges: (graph.edges || []).length
  };
}

/** Cap a list and report whether anything was dropped. */
function capped(list, limit = DIFF_ARRAY_CAP) {
  return list.length > limit
    ? { items: list.slice(0, limit), truncated: true }
    : { items: list, truncated: false };
}

// ------------------------------------------------------------------- diffs --

/**
 * Structural difference between two graph payloads.
 *
 * `previous` may be null, which is the first-snapshot case: everything is
 * "added" because there was no earlier state, and `from` is null rather than a
 * fabricated empty graph. `next` may be null too (a state that has been trimmed
 * away), which yields the symmetric "everything removed".
 *
 * The result separates three levels of claim, because they are not equally
 * certain:
 *
 *   nodes/edges   what the payload literally contains
 *   subjects      counted from those nodes and their mention edges
 *   documents     membership by node id
 *
 * Nothing here infers an intention. A subject "emerged" because it is present
 * now and was absent then; that is all the data supports, and a reader who
 * imported ten papers yesterday and one who started a new project yesterday
 * produce the same row.
 *
 * @param {object|null} previous
 * @param {object|null} next
 * @returns {object} delta payload
 */
function diffGraphs(previous, next) {
  const previousNodes = indexNodes((previous && previous.nodes) || []);
  const nextNodes = indexNodes((next && next.nodes) || []);
  const previousEdges = new Map(((previous && previous.edges) || []).map((edge) => [edge.id, edge]));
  const nextEdges = new Map(((next && next.edges) || []).map((edge) => [edge.id, edge]));

  const nodeRow = (node) => ({
    id: node.id,
    kind: node.kind,
    label: node.label || node.id,
    weight: round(Number(node.weight) || 0)
  });
  const edgeRow = (edge) => ({
    id: edge.id,
    from: edge.from,
    to: edge.to,
    kind: edge.kind,
    origin: edge.origin,
    confidence: edge.confidence == null ? null : Number(edge.confidence),
    explanation: edge.explanation || null
  });

  // Appearing and disappearing nodes, heaviest first: the thing that changed
  // and matters most should be the first row a reader sees.
  const addedNodes = [];
  for (const node of nextNodes.values()) if (!previousNodes.has(node.id)) addedNodes.push(nodeRow(node));
  addedNodes.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
  const removedNodes = [];
  for (const node of previousNodes.values()) if (!nextNodes.has(node.id)) removedNodes.push(nodeRow(node));
  removedNodes.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));

  const addedEdges = [];
  for (const edge of nextEdges.values()) if (!previousEdges.has(edge.id)) addedEdges.push(edgeRow(edge));
  addedEdges.sort((a, b) => a.id.localeCompare(b.id));
  const removedEdges = [];
  for (const edge of previousEdges.values()) if (!nextEdges.has(edge.id)) removedEdges.push(edgeRow(edge));
  removedEdges.sort((a, b) => a.id.localeCompare(b.id));

  // ------------------------------------------------------------- subjects --
  const previousSubjects = new Map(subjectRows(previous).map((row) => [row.slug, row]));
  const nextSubjects = new Map(subjectRows(next).map((row) => [row.slug, row]));

  const emerged = [];
  const grew = [];
  const shrank = [];
  for (const [slug, row] of nextSubjects) {
    const before = previousSubjects.get(slug);
    if (!before) {
      emerged.push({ slug, label: row.label, documents: row.documents });
      continue;
    }
    const delta = round(row.weight - before.weight);
    if (Math.abs(delta) < WEIGHT_EPSILON) continue;
    const entry = { slug, label: row.label, from: before.weight, to: row.weight, delta };
    if (delta > 0) grew.push(entry);
    else shrank.push(entry);
  }
  const faded = [];
  for (const [slug, row] of previousSubjects) {
    if (!nextSubjects.has(slug)) faded.push({ slug, label: row.label, documents: row.documents });
  }
  emerged.sort((a, b) => b.documents - a.documents || a.slug.localeCompare(b.slug));
  faded.sort((a, b) => b.documents - a.documents || a.slug.localeCompare(b.slug));
  grew.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.slug.localeCompare(b.slug));
  shrank.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.slug.localeCompare(b.slug));

  // ------------------------------------------------------------ documents --
  // Membership only. A document present in both graphs did not "change" in a way
  // the timeline can describe; its weight moved, and that is a metric, not an
  // event. Ordering is by first-seen so the list reads like an acquisition log.
  const documentRow = (node) => ({ id: node.id, label: node.label || node.id, firstSeenAt: node.firstSeenAt || null });
  const byFirstSeen = (a, b) => String(a.firstSeenAt || '').localeCompare(String(b.firstSeenAt || ''))
    || a.id.localeCompare(b.id);
  const addedDocuments = [];
  for (const node of nextNodes.values()) {
    if (DOCUMENT_KINDS.has(node.kind) && !previousNodes.has(node.id)) addedDocuments.push(documentRow(node));
  }
  addedDocuments.sort(byFirstSeen);
  const removedDocuments = [];
  for (const node of previousNodes.values()) {
    if (DOCUMENT_KINDS.has(node.kind) && !nextNodes.has(node.id)) removedDocuments.push(documentRow(node));
  }
  removedDocuments.sort(byFirstSeen);

  const subjectsCapped = {
    emerged: capped(emerged),
    faded: capped(faded),
    grew: capped(grew),
    shrank: capped(shrank)
  };
  const documentsCapped = { added: capped(addedDocuments), removed: capped(removedDocuments) };
  const addedNodeList = capped(addedNodes);
  const removedNodeList = capped(removedNodes);
  const addedEdgeList = capped(addedEdges);
  const removedEdgeList = capped(removedEdges);

  const truncated = [
    addedNodeList, removedNodeList, addedEdgeList, removedEdgeList,
    subjectsCapped.emerged, subjectsCapped.faded, subjectsCapped.grew, subjectsCapped.shrank,
    documentsCapped.added, documentsCapped.removed
  ].some((entry) => entry.truncated);

  const fromCounts = summariseGraph(previous);
  const toCounts = summariseGraph(next);

  return {
    from: fromCounts,
    to: toCounts,
    addedNodes: addedNodeList.items,
    removedNodes: removedNodeList.items,
    addedEdges: addedEdgeList.items,
    removedEdges: removedEdgeList.items,
    subjects: {
      emerged: subjectsCapped.emerged.items,
      faded: subjectsCapped.faded.items,
      grew: subjectsCapped.grew.items,
      shrank: subjectsCapped.shrank.items
    },
    documents: {
      added: documentsCapped.added.items,
      removed: documentsCapped.removed.items
    },
    counts: {
      nodes: {
        from: fromCounts ? fromCounts.nodes : 0,
        to: toCounts ? toCounts.nodes : 0,
        delta: (toCounts ? toCounts.nodes : 0) - (fromCounts ? fromCounts.nodes : 0)
      },
      edges: {
        from: fromCounts ? fromCounts.edges : 0,
        to: toCounts ? toCounts.edges : 0,
        delta: (toCounts ? toCounts.edges : 0) - (fromCounts ? fromCounts.edges : 0)
      }
    },
    window: {
      // The evidence instants each side describes, not the moment either was
      // written: "January to March" is a claim about the library, not the log.
      from: fromCounts ? fromCounts.asOf : null,
      to: toCounts ? toCounts.asOf : null
    },
    truncated
  };
}

// ------------------------------------------------------------------ engine --

/**
 * @param {object} options
 * @param {object} options.store - createKnowledgeStore() result
 * @param {(iso: string) => object|null} [options.graphFor] - rebuild the graph as
 *        it stood at an instant; the service supplies a closure over sources+build
 * @param {Function} [options.log]
 */
function createTimeline(options = {}) {
  const store = options.store;
  if (!store) throw new Error('createTimeline needs a knowledge store');
  const graphFor = typeof options.graphFor === 'function' ? options.graphFor : null;
  const log = typeof options.log === 'function' ? options.log : () => {};

  /** Load the payload behind a snapshot pointer; null when the row is gone. */
  function graphOf(snapshot) {
    if (!snapshot) return null;
    return hydrateGraph(store.getGraph(snapshot.graphId));
  }

  /** The nearest stored checkpoint at or before an instant. */
  function checkpointAt(instant) {
    return instant ? store.snapshotAsOf(instant) : store.latestSnapshot();
  }

  /**
   * Rebuild one instant, tolerating a builder failure.
   *
   * A reconstruction that throws is reported as "no graph" rather than an empty
   * one: an error is not evidence that the library was empty, and silently
   * substituting zeros would put a fabrication on the chart.
   */
  function reconstruct(instant) {
    if (!graphFor || !instant) return null;
    try {
      const graph = graphFor(instant);
      return graph && Array.isArray(graph.nodes) ? graph : null;
    } catch (error) {
      log(`timeline: reconstruction for ${instant} failed: ${error && error.message ? error.message : error}`);
      return null;
    }
  }

  // ---------------------------------------------------------------- record --

  /**
   * Store a graph and point a snapshot at it.
   *
   * The graph is saved first because a snapshot is only a pointer; writing the
   * pointer before the payload would leave history aimed at a row that does not
   * exist yet if the process died between the two statements.
   *
   * An automatic rebuild of an unchanged graph writes nothing. That is not an
   * optimisation, it is the point of content addressing: a library that has not
   * changed has no new state to record, and logging one would fill the timeline
   * with entries that all describe the same day's reading. `explicit` is the
   * reader asking for a checkpoint anyway, and that always writes.
   *
   * @returns {{ snapshot: object, created: boolean, trimmed: object, asOf: string|null, graphId: string }}
   */
  function record({ graph, reason = 'manual', asOf = null, label = null, sourceCount = 0 } = {}) {
    if (!graph || !graph.id) throw new Error('timeline.record needs a graph with an id');
    const automatic = AUTOMATIC_REASONS.has(String(reason));
    // Order: the caller's instant, then the instant the graph itself was built
    // for (a reconstruction knows exactly which moment it describes), then the
    // newest dated fact in the graph. Only a graph with no dates at all falls
    // through to the store's write time, because a snapshot row needs an instant
    // and inventing a date for undated evidence would be worse than recording
    // the moment the claim was made.
    const usedAsOf = timestamp(asOf) || timestamp(graph.asOf) || latestEvidence(graph) || null;

    const latest = store.latestSnapshot();
    if (automatic && latest && latest.graphId === graph.id) {
      return {
        snapshot: latest,
        created: false,
        trimmed: { removed: 0, graphsRemoved: 0 },
        asOf: latest.asOf,
        graphId: latest.graphId
      };
    }

    const saved = store.saveGraph(graph);
    const recorded = store.recordSnapshot({
      graphId: graph.id,
      asOf: usedAsOf,
      reason: String(reason),
      label,
      sourceCount: Number(sourceCount) || 0
    });
    // Trimming after the write, never before: a retention boundary that removes
    // the row we just wrote would make `record` report a snapshot that is gone.
    const trimmed = store.trimSnapshots();
    log(`timeline: ${recorded.created ? 'recorded' : 'reused'} snapshot ${recorded.snapshot.id} `
      + `for graph ${graph.id.slice(0, 12)} (${reason}${saved.created ? ', new payload' : ', existing payload'})`
      + (trimmed.removed ? `, trimmed ${trimmed.removed}` : ''));

    return {
      snapshot: recorded.snapshot,
      created: recorded.created,
      trimmed,
      asOf: recorded.snapshot.asOf,
      graphId: recorded.snapshot.graphId
    };
  }

  // ------------------------------------------------------------------ list --

  /**
   * Snapshots in ascending `asOf` order with the counts already stored on their
   * graph rows.
   *
   * Counts come from `knowledge_graphs.node_count` / `edge_count` rather than a
   * parse of the JSON payload: the row was written from the same nodes array the
   * hash covers, so it cannot disagree with the payload, and listing history
   * must not deserialise every graph it mentions.
   */
  function list({ limit = 120 } = {}) {
    return store.listSnapshots(limit).map((snapshot) => {
      const row = store.getGraph(snapshot.graphId);
      return {
        id: snapshot.id,
        graphId: snapshot.graphId,
        asOf: snapshot.asOf,
        reason: snapshot.reason,
        label: snapshot.label,
        sourceCount: snapshot.sourceCount,
        createdAt: snapshot.createdAt,
        stats: {
          nodes: row ? Number(row.node_count) || 0 : 0,
          edges: row ? Number(row.edge_count) || 0 : 0
        }
      };
    });
  }

  // ----------------------------------------------------------------- point --

  /**
   * One moment in history.
   *
   * Resolution order for an instant:
   *
   *   1. a snapshot pointing at exactly that instant -> `basis: 'snapshot'`
   *   2. otherwise a reconstruction via `graphFor` -> `basis: 'reconstructed'`
   *   3. otherwise the nearest earlier snapshot -> `basis: 'snapshot'`
   *
   * The reconstruction is preferred over a checkpoint because a checkpoint can
   * be months old; the reconstruction is the same builder run against the same
   * evidence with a cut-off, so it is the more precise claim. When it is used,
   * `snapshot` is the checkpoint it was anchored on (possibly null) and the
   * caller must key the view by `graph.id`, not by `snapshot.graphId`.
   *
   * Nothing is returned before the earliest dated fact: there is no state to
   * show there, and an empty graph would read as "the library was empty".
   *
   * @returns {{ snapshot: object|null, graph: object, basis: string, asOf: string|null }|null}
   */
  function point({ snapshotId = null, asOf = null, month = null } = {}) {
    if (snapshotId != null) {
      const snapshot = store.snapshotById(snapshotId);
      if (!snapshot) {
        log(`timeline: point ${snapshotId} is not a stored snapshot`);
        return null;
      }
      const graph = graphOf(snapshot);
      if (!graph || !(graph.nodes || []).length) {
        log(`timeline: snapshot ${snapshot.id} has no graph payload`);
        return null;
      }
      return { snapshot, graph, basis: 'snapshot', asOf: snapshot.asOf };
    }

    const instant = month ? monthEnd(month) : (asOf ? timestamp(asOf) : null);
    if (!instant) {
      const latest = store.latestSnapshot();
      if (!latest) {
        log('timeline: no snapshot recorded yet');
        return null;
      }
      const graph = graphOf(latest);
      if (!graph || !(graph.nodes || []).length) return null;
      return { snapshot: latest, graph, basis: 'snapshot', asOf: latest.asOf };
    }

    const nearest = checkpointAt(instant);
    const exact = Boolean(nearest && nearest.asOf === instant);

    let graph = null;
    let basis = 'snapshot';
    if (graphFor && !exact) {
      const built = reconstruct(instant);
      // An all-zero reconstruction at an instant where a non-empty checkpoint
      // exists would claim the library emptied itself and then refilled; that is
      // an artefact of the cut-off, so it is discarded in favour of the
      // checkpoint. An all-zero reconstruction with no checkpoint is genuinely
      // "nothing here yet".
      if (built && (built.nodes || []).length) {
        graph = built;
        basis = 'reconstructed';
      }
    }

    if (!graph) {
      if (!nearest) {
        log(`timeline: nothing recorded at or before ${instant}`);
        return null;
      }
      graph = graphOf(nearest);
      basis = 'snapshot';
    }

    if (!graph || !(graph.nodes || []).length) {
      log(`timeline: no evidence at ${instant}`);
      return null;
    }

    return {
      snapshot: nearest,
      graph,
      basis,
      asOf: graph.asOf || instant
    };
  }

  // ----------------------------------------------------------------- delta --

  /**
   * What changed between two snapshots.
   *
   * A missing `from` snapshot means "there was no earlier state" and the diff is
   * "everything that exists now". A `from` snapshot whose graph row was trimmed
   * is treated the same way rather than thrown away: the pointer is still honest
   * about when it was taken, only its payload is gone. A missing `to` side is
   * refused, because a change has to arrive somewhere.
   */
  function delta({ fromId = null, toId = null } = {}) {
    const to = toId == null ? store.latestSnapshot() : store.snapshotById(toId);
    if (!to) {
      log(`timeline: delta target ${toId} is not a stored snapshot`);
      return null;
    }
    const from = fromId == null ? null : store.snapshotById(fromId);
    if (fromId != null && !from) {
      log(`timeline: delta source ${fromId} is not a stored snapshot`);
      return null;
    }

    const nextGraph = graphOf(to);
    if (!nextGraph) {
      log(`timeline: delta target ${to.id} has no graph payload`);
      return null;
    }
    const previousGraph = from ? graphOf(from) : null;

    const diff = diffGraphs(previousGraph, nextGraph);
    return {
      ...diff,
      // The graph-level `from`/`to` describe content; the snapshot rows say which
      // pointer and which reason produced it, so a reader can tell an automatic
      // rebuild from a request they made.
      from: diff.from ? { ...diff.from, snapshot: from } : null,
      to: { ...diff.to, snapshot: to }
    };
  }

  // ---------------------------------------------------------------- series --

  /**
   * One row per month, oldest first.
   *
   * Each month is evaluated once and cached, because a month is needed twice:
   * once for its own row and once as the comparison for `isNew`. With `graphFor`
   * that is one build per month, so the work is bounded by `maxPoints` rather
   * than by the length of the requested range.
   *
   * A month with no evidence is still returned, with zero counts, `basis:
   * 'empty'` and no new subjects. A chart needs a continuous axis, and dropping
   * the month would move every later point one bucket left, which is a quieter
   * and worse lie than an explicit zero.
   */
  function series({ months = 12, to = null, from = null, maxPoints = 36 } = {}) {
    const toMonth = monthOf(to) || monthOf(new Date().toISOString());
    if (!toMonth) return [];
    const requested = Math.max(1, Math.min(LIMITS.timelinePoints, Number(months) || 12));
    const fromMonth = monthOf(from) || shiftMonth(toMonth, -(requested - 1));
    if (!fromMonth) return [];

    const cap = Math.max(1, Math.min(LIMITS.timelinePoints, Number(maxPoints) || 36));
    let buckets = monthsBetween(fromMonth, toMonth);
    if (!buckets.length) return [];
    // Keep the most recent months: an axis that starts thirty years ago tells a
    // reader nothing about this year, and the newest months are the ones a
    // dashboard is asked about.
    if (buckets.length > cap) buckets = buckets.slice(-cap);

    const cache = new Map();
    const evaluate = (month) => {
      if (cache.has(month)) return cache.get(month);
      const instant = monthEnd(month);
      let graph = null;
      let basis = 'empty';
      let snapshot = null;

      if (graphFor) {
        const built = reconstruct(instant);
        if (built && (built.nodes || []).length) {
          graph = built;
          basis = 'reconstructed';
        }
      } else {
        // Without a builder the newest checkpoint at or before the month is the
        // last state anyone recorded. It is reported as `basis: 'snapshot'` so a
        // caller can label it "as last recorded" instead of reading it as a
        // measurement taken inside that month.
        snapshot = checkpointAt(instant);
        const loaded = snapshot ? graphOf(snapshot) : null;
        if (loaded && (loaded.nodes || []).length) {
          graph = loaded;
          basis = 'snapshot';
        }
      }

      const entry = { month, asOf: instant, graph, basis, snapshot };
      cache.set(month, entry);
      return entry;
    };

    const row = (month) => {
      const current = evaluate(month);
      const previous = evaluate(shiftMonth(month, -1));
      // "New" is a comparison, never an absolute date: a subject is new when it
      // is here and was not here last month. When last month has no evidence
      // there is nothing to compare against, so nothing is marked new - the
      // first month of a collection is not a month of discoveries.
      const comparable = previous.basis !== 'empty' && Boolean(previous.graph);
      const previousSlugs = comparable ? new Set(subjectRows(previous.graph).map((entry) => entry.slug)) : null;
      const previousDocuments = comparable ? new Set(documentRows(previous.graph).map((entry) => entry.id)) : null;

      const subjects = (current.graph ? subjectRows(current.graph) : [])
        .slice(0, MONTH_SUBJECT_CAP)
        .map((entry) => ({ ...entry, isNew: Boolean(previousSlugs && !previousSlugs.has(entry.slug)) }));
      const documents = current.graph ? documentRows(current.graph) : [];

      return {
        month,
        asOf: current.asOf,
        graphId: current.graph ? current.graph.id : null,
        basis: current.basis,
        nodes: current.graph ? (current.graph.nodes || []).length : 0,
        edges: current.graph ? (current.graph.edges || []).length : 0,
        documents: documents.length,
        subjects,
        newSubjects: subjects.filter((entry) => entry.isNew),
        newDocuments: documents
          .filter((entry) => previousDocuments && !previousDocuments.has(entry.id))
          .slice(0, DIFF_ARRAY_CAP)
          .map((entry) => ({ id: entry.id, label: entry.label, firstSeenAt: entry.firstSeenAt })),
        // Minutes are the capped activity metric from the builder, so a month
        // cannot claim more reading than the library recorded through it.
        readingMinutes: Math.round(documents.reduce((sum, entry) => sum + entry.minutes, 0))
      };
    };

    return buckets.map(row);
  }

  // ----------------------------------------------------------- month lookup --

  /**
   * The newest snapshot recorded inside one month bucket, or null.
   *
   * Used by callers that want the checkpoint for a specific month rather than
   * the nearest one at or before an instant, which is what `point` returns.
   */
  function snapshotForMonth(month) {
    const key = String(month || '');
    const instant = monthEnd(key);
    if (!instant) return null;
    const snapshot = store.snapshotAsOf(instant);
    if (!snapshot || monthOf(snapshot.asOf) !== key) return null;
    return snapshot;
  }

  return { record, list, point, delta, series, snapshotForMonth };
}

module.exports = { createTimeline, diffGraphs, monthOf, earliestEvidence };
