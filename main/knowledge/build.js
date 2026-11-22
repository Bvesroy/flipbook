/* ============================================================================
   Knowledge Evolution: the graph builder.

   Pure function from collected evidence to one graph. No database, no network,
   no clock read of its own — which is what makes a historical point and a live
   point produced by the same code with the same rules.

   Two invariants the rest of the feature depends on:

   1. **Determinism.** The same evidence produces byte-identical nodes and edges,
      so the content hash is a real identity and a snapshot can be trusted. Every
      list is sorted, every float is rounded to six decimals, and no field is a
      timestamp of "now" except `builtAt`, which is excluded from the hash.

   2. **Nothing is invented.** Every node and edge exists because a row produced
      it. A weight is a rendering hint — how strongly this document has been read,
      how often these concepts co-occur — never a claim about quality or truth.
      Inference edges carry the origin that produced them, and `prerequisite`
      edges exist only when the curated map supplied one.

   The graph is deliberately *typed*: a `mentions` edge from a book to a subject
   says "this document's metadata matched this subject", while a `co-mentioned`
   edge between two concepts says "these two appear together in N documents".
   The UI is expected to draw them differently, and the payload says which is
   which so it does not have to guess.
   ========================================================================== */

const {
  LIMITS,
  ACTIVITY_WEIGHTS,
  ACTIVITY_CAPS,
  ORIGIN_CONFIDENCE,
  nodeId,
  hashOf,
  clamp01,
  timestamp,
  slugify
} = require('./contracts');
const { subjectById, disciplineLabel } = require('./taxonomy');

/** Round to six decimals so a float never disturbs the content hash. */
function round(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 1e6) / 1e6;
}

/** Activity weight for one document, capped per signal. */
function engagementScore(activity) {
  if (!activity) return 0;
  const cap = (value, limit) => Math.min(Number(value) || 0, limit);
  const parts = [
    cap(activity.opens, 200) * ACTIVITY_WEIGHTS.open,
    cap(activity.pageVisits, ACTIVITY_CAPS.pageVisits) * ACTIVITY_WEIGHTS.pageVisit,
    cap(activity.distinctPages, ACTIVITY_CAPS.distinctPages) * ACTIVITY_WEIGHTS.distinctPage,
    cap(activity.revisits, ACTIVITY_CAPS.revisits) * ACTIVITY_WEIGHTS.revisit,
    cap(activity.minutes, ACTIVITY_CAPS.minutes) * ACTIVITY_WEIGHTS.minute,
    cap(activity.annotations, ACTIVITY_CAPS.annotations) * ACTIVITY_WEIGHTS.annotation,
    cap(activity.notes, ACTIVITY_CAPS.notes) * ACTIVITY_WEIGHTS.note,
    cap(activity.highlights, ACTIVITY_CAPS.highlights) * ACTIVITY_WEIGHTS.highlight,
    cap(activity.bookmarks, ACTIVITY_CAPS.bookmarks) * ACTIVITY_WEIGHTS.bookmark
  ];
  return parts.reduce((sum, value) => sum + value, 0);
}

/** The activity counts visible at a point in time, from the day buckets. */
function activityAsOf(sources, asOf) {
  const byDocument = new Map();
  if (!asOf) {
    for (const [documentId, entry] of Object.entries(sources.activity.byDocument || {})) {
      byDocument.set(documentId, { ...entry });
    }
    return byDocument;
  }
  for (const day of sources.activity.days || []) {
    if (!day || !day.day) continue;
    const at = `${day.day}T23:59:59.999Z`;
    if (at > asOf) continue;
    let entry = byDocument.get(day.documentId);
    if (!entry) {
      entry = {
        opens: 0, lastOpenedAt: null, pageVisits: 0, distinctPages: 0,
        revisits: 0, minutes: 0, annotations: 0, notes: 0, highlights: 0, bookmarks: 0
      };
      byDocument.set(day.documentId, entry);
    }
    entry.opens += Number(day.opens) || 0;
    entry.pageVisits += Number(day.pageVisitCount || day.pageVisits) || 0;
    entry.distinctPages += Number(day.distinctPageCount) || 0;
    entry.minutes += Number(day.minutes) || 0;
    entry.annotations += Number(day.annotations) || 0;
    entry.notes += Number(day.notes) || 0;
    entry.bookmarks += Number(day.bookmarks) || 0;
    if (!entry.lastOpenedAt || `${day.day}T00:00:00.000Z` > entry.lastOpenedAt) {
      entry.lastOpenedAt = `${day.day}T00:00:00.000Z`;
    }
  }
  for (const entry of byDocument.values()) {
    entry.revisits = Math.max(0, entry.pageVisits - entry.distinctPages);
  }
  return byDocument;
}

/** True when `at` is unknown or falls at/ before the cut-off. */
function visibleAt(at, asOf) {
  if (!asOf) return true;
  if (!at) return false; // undated rows cannot be placed in history
  return at <= asOf;
}

/** A concept's node id depends on whether the curated map owns it. */
function conceptNodeId(slug, kind) {
  return kind === 'subject' ? nodeId('subject', slug) : nodeId('concept', slug);
}

/**
 * Build the graph.
 *
 * @param {object} sources - output of sources.collect()
 * @param {object} [options]
 * @param {string|null} [options.asOf] - ISO timestamp; null means "now"
 * @param {number} [options.minCooccurrence=2] - pairs below this are not drawn
 * @param {number} [options.cooccurrenceShare=0.4] - concepts appearing in a larger
 *        share of documents than this are treated as background vocabulary and
 *        excluded from co-occurrence, which is what stops "learning" and "model"
 *        from connecting everything to everything
 * @returns {object} graph payload
 */
function buildGraph(sources, options = {}) {
  const asOf = options.asOf ? timestamp(options.asOf) : null;
  const minCooccurrence = Number.isFinite(options.minCooccurrence) ? options.minCooccurrence : 2;
  const backgroundShare = Number.isFinite(options.cooccurrenceShare) ? options.cooccurrenceShare : 0.4;

  const activity = activityAsOf(sources, asOf);
  const nodes = new Map();
  const edges = new Map();

  const addNode = (node) => {
    if (!node || !node.id) return null;
    const existing = nodes.get(node.id);
    if (existing) {
      existing.weight = Math.max(existing.weight, node.weight || 0);
      if (node.firstSeenAt && (!existing.firstSeenAt || node.firstSeenAt < existing.firstSeenAt)) existing.firstSeenAt = node.firstSeenAt;
      return existing;
    }
    nodes.set(node.id, node);
    return node;
  };

  const addEdge = (edge) => {
    if (!edge || !edge.from || !edge.to || edge.from === edge.to) return null;
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) return null;
    const id = edge.id || hashOf({ from: edge.from, to: edge.to, kind: edge.kind, origin: edge.origin }).slice(0, 24);
    if (edges.has(id)) {
      const previous = edges.get(id);
      previous.weight = Math.max(previous.weight, edge.weight || 0);
      previous.confidence = Math.max(previous.confidence, edge.confidence || 0);
      return previous;
    }
    const entry = {
      id,
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      origin: edge.origin,
      directed: edge.directed !== false,
      confidence: round(clamp01(edge.confidence == null ? ORIGIN_CONFIDENCE[edge.origin] || 0.5 : edge.confidence)),
      weight: round(clamp01(edge.weight == null ? 0.5 : edge.weight)),
      explanation: edge.explanation || null,
      evidence: Array.isArray(edge.evidence) ? edge.evidence.slice(0, 8) : edge.evidence || null,
      at: edge.at || null,
      firstSeenAt: edge.at || null
    };
    edges.set(id, entry);
    return entry;
  };

  // ------------------------------------------------------------- documents --
  const visibleDocuments = [];
  for (const doc of sources.documents) {
    if (!visibleAt(doc.firstSeenAt, asOf)) continue;
    const docActivity = activity.get(doc.id) || null;
    visibleDocuments.push({ doc, docActivity });
  }

  // Notes and highlights are nodes too, and a concept mentioned only by a note
  // still belongs in the graph. Their ids are planned here so concept
  // aggregation can see them before the note nodes themselves are emitted.
  const plannedSupplement = [
    ...(sources.notes || []).filter((note) => visibleAt(note.at, asOf)),
    ...(sources.highlights || []).filter((highlight) => visibleAt(highlight.at, asOf))
  ];
  const plannedNodeIds = new Set(visibleDocuments.map(({ doc }) => doc.id));
  for (const node of plannedSupplement) plannedNodeIds.add(node.id);

  const maxEngagement = Math.max(
    1,
    ...visibleDocuments.map(({ docActivity }) => engagementScore(docActivity))
  );
  const documentWeight = new Map();
  for (const { doc, docActivity } of visibleDocuments) {
    const engagement = engagementScore(docActivity);
    // A floor keeps an unread document visible without pretending it is read.
    const weight = round(0.05 + 0.95 * Math.sqrt(engagement / maxEngagement));
    documentWeight.set(doc.id, weight);
    const completed = Boolean(doc.pageCount && doc.lastPage && doc.lastPage >= doc.pageCount * 0.95);
    addNode({
      id: doc.id,
      kind: doc.kind,
      refId: doc.refId,
      label: doc.title,
      sublabel: [doc.authors && doc.authors[0] ? doc.authors[0].name : null, doc.year]
        .filter(Boolean).join(' · ') || null,
      weight,
      firstSeenAt: doc.firstSeenAt,
      lastActivityAt: (docActivity && docActivity.lastOpenedAt) || doc.lastOpenedAt || null,
      metrics: {
        opens: docActivity ? docActivity.opens : 0,
        pageVisits: docActivity ? docActivity.pageVisits : 0,
        distinctPages: docActivity ? docActivity.distinctPages : 0,
        minutes: round(docActivity ? docActivity.minutes : 0),
        annotations: docActivity ? docActivity.annotations : 0,
        notes: docActivity ? docActivity.notes : 0,
        highlights: docActivity ? docActivity.highlights : 0,
        bookmarks: docActivity ? docActivity.bookmarks : 0,
        completed
      },
      payload: {
        title: doc.title,
        authors: (doc.authors || []).map((entry) => entry.name).slice(0, 12),
        year: doc.year,
        venue: doc.venue,
        origin: doc.origin,
        provider: doc.provider,
        format: doc.format,
        pageCount: doc.pageCount,
        lastPage: doc.lastPage,
        doi: doc.doi,
        arxivId: doc.arxivId,
        citationCount: doc.citationCount,
        tags: (doc.tags || []).slice(0, 12),
        subject: doc.subject,
        category: doc.category,
        queue: doc.queue || null,
        catalogueKey: doc.catalogueKey || (doc.kind === 'paper' ? doc.refId : null)
      }
    });
  }

  // -------------------------------------------------------------- concepts --
  const documentFrequency = new Map();
  for (const concept of sources.concepts) {
    const visibleMentions = concept.mentions.filter((mention) => {
      if (!plannedNodeIds.has(mention.documentId)) return false;
      return visibleAt(mention.at, asOf);
    });
    if (!visibleMentions.length) continue;
    const totalDocs = visibleMentions.length;
    documentFrequency.set(concept.slug, totalDocs);
  }

  const maxMentionWeight = Math.max(
    1,
    ...sources.concepts.map((concept) => {
      let total = 0;
      for (const mention of concept.mentions) {
        if (!plannedNodeIds.has(mention.documentId)) continue;
        if (!visibleAt(mention.at, asOf)) continue;
        total += (documentWeight.get(mention.documentId) || 0) * mention.confidence;
      }
      return total;
    })
  );

  for (const concept of sources.concepts) {
    const visibleMentions = concept.mentions.filter((mention) => plannedNodeIds.has(mention.documentId) && visibleAt(mention.at, asOf));
    if (!visibleMentions.length) continue;
    const id = conceptNodeId(concept.slug, concept.kind);
    let score = 0;
    for (const mention of visibleMentions) score += (documentWeight.get(mention.documentId) || 0) * mention.confidence;
    const weight = round(0.08 + 0.92 * Math.sqrt(score / maxMentionWeight));
    const firstSeenAt = visibleMentions.reduce((earliest, mention) => {
      if (!mention.at) return earliest;
      return !earliest || mention.at < earliest ? mention.at : earliest;
    }, null);
    const subject = subjectById(concept.slug);
    addNode({
      id,
      kind: concept.kind === 'subject' ? 'subject' : 'concept',
      refId: concept.slug,
      label: concept.label,
      sublabel: concept.kind === 'subject'
        ? disciplineLabel(concept.discipline || (subject && subject.discipline))
        : 'extracted phrase',
      weight,
      firstSeenAt,
      lastActivityAt: null,
      metrics: {
        mentions: visibleMentions.length,
        documents: new Set(visibleMentions.map((mention) => mention.documentId)).size
      },
      payload: {
        slug: concept.slug,
        taxonomy: concept.taxonomy || null,
        discipline: concept.discipline || (subject && subject.discipline) || null,
        curated: concept.kind === 'subject',
        prerequisites: subject ? subject.prerequisites : []
      }
    });

    for (const mention of visibleMentions) {
      // Document edges are created here; note and highlight edges are created in
      // their own sections, after those nodes exist.
      if (!nodes.has(mention.documentId)) continue;
      addEdge({
        from: mention.documentId,
        to: id,
        kind: 'mentions',
        origin: concept.kind === 'subject' ? 'metadata' : 'extracted',
        confidence: mention.confidence,
        weight: round((documentWeight.get(mention.documentId) || 0) * mention.confidence),
        explanation: concept.kind === 'subject'
          ? `Matched "${mention.matched}" in the document's ${mention.field}.`
          : `The phrase "${mention.matched}" appears in the document's ${mention.field}.`,
        evidence: [{ kind: 'field', ref: mention.field, value: mention.matched }],
        at: mention.at
      });
    }
  }

  // --------------------------------------------------------------- authors --
  for (const { doc } of visibleDocuments) {
    for (const author of doc.authors || []) {
      if (!author.id || !nodes.has(author.id)) {
        if (!author.id) continue;
        addNode({
          id: author.id,
          kind: 'author',
          refId: author.id.slice('author:'.length),
          label: author.name,
          sublabel: 'author',
          weight: 0.05,
          firstSeenAt: doc.firstSeenAt,
          lastActivityAt: null,
          metrics: { documents: 0 },
          payload: { name: author.name }
        });
      }
      const node = nodes.get(author.id);
      node.weight = round(clamp01(node.weight + (documentWeight.get(doc.id) || 0) * 0.25));
      node.metrics.documents = (node.metrics.documents || 0) + 1;
      addEdge({
        from: doc.id,
        to: author.id,
        kind: 'authored-by',
        origin: 'metadata',
        confidence: 0.95,
        weight: round(documentWeight.get(doc.id) || 0.05),
        explanation: `${author.name} is listed as an author.`,
        evidence: [{ kind: 'field', ref: 'authors', value: author.name }],
        at: doc.firstSeenAt
      });
    }

    for (const collectionId of doc.collections || []) {
      if (!nodes.has(collectionId)) {
        const collection = (sources.collections || []).find((entry) => nodeId('collection', entry.id) === collectionId);
        addNode({
          id: collectionId,
          kind: 'collection',
          refId: collectionId.slice('collection:'.length),
          label: collection ? collection.label : 'Collection',
          sublabel: 'collection',
          weight: 0.05,
          firstSeenAt: doc.firstSeenAt,
          lastActivityAt: null,
          metrics: { documents: 0 },
          payload: { name: collection ? collection.label : null }
        });
      }
      const node = nodes.get(collectionId);
      node.metrics.documents = (node.metrics.documents || 0) + 1;
      node.weight = round(clamp01(node.weight + (documentWeight.get(doc.id) || 0) * 0.3));
      addEdge({
        from: doc.id,
        to: collectionId,
        kind: 'member-of',
        origin: 'library',
        confidence: 0.95,
        weight: 0.4,
        explanation: 'Assigned to this collection.',
        evidence: [],
        at: doc.firstSeenAt
      });
    }
  }

  // ------------------------------------------------------ notes/highlights --
  for (const note of sources.notes || []) {
    if (!visibleAt(note.at, asOf)) continue;
    const documentId = note.bookId == null ? null : nodeId('book', note.bookId);
    if (documentId && !nodes.has(documentId)) continue;
    addNode({
      id: note.id,
      kind: 'note',
      refId: note.refId,
      label: note.label,
      sublabel: note.page == null ? 'note' : `note · p.${note.page}`,
      weight: 0.3,
      firstSeenAt: note.at,
      lastActivityAt: note.at,
      metrics: { characters: (note.text || '').length },
      payload: {
        bookId: note.bookId,
        page: note.page,
        excerpt: String(note.text || '').slice(0, 280)
      }
    });
    if (documentId) {
      addEdge({
        from: note.id,
        to: documentId,
        kind: 'annotated-with',
        origin: 'user',
        confidence: 1,
        weight: 0.6,
        explanation: 'A note written by the reader on this document.',
        evidence: [{ kind: 'note', ref: note.id }],
        at: note.at
      });
    }
    // A note's subjects are strength-2 evidence of what the reader is studying.
    for (const concept of sources.concepts) {
      if (!nodes.has(conceptNodeId(concept.slug, concept.kind))) continue;
      const mention = concept.mentions.find((entry) => entry.documentId === note.id);
      if (!mention) continue;
      addEdge({
        from: note.id,
        to: conceptNodeId(concept.slug, concept.kind),
        kind: 'mentions',
        origin: 'user',
        confidence: 0.75,
        weight: 0.5,
        explanation: `The reader's own note mentions "${mention.matched}".`,
        evidence: [{ kind: 'note', ref: note.id, value: mention.matched }],
        at: note.at
      });
    }
  }

  for (const highlight of sources.highlights || []) {
    if (!visibleAt(highlight.at, asOf)) continue;
    const documentId = highlight.bookId == null ? null : nodeId('book', highlight.bookId);
    if (documentId && !nodes.has(documentId)) continue;
    addNode({
      id: highlight.id,
      kind: 'highlight',
      refId: highlight.refId,
      label: highlight.label,
      sublabel: highlight.page == null ? 'highlight' : `highlight · p.${highlight.page}`,
      weight: 0.2,
      firstSeenAt: highlight.at,
      lastActivityAt: highlight.at,
      metrics: {},
      payload: {
        bookId: highlight.bookId,
        page: highlight.page,
        excerpt: String(highlight.text || '').slice(0, 240),
        color: highlight.color
      }
    });
    if (documentId) {
      addEdge({
        from: highlight.id,
        to: documentId,
        kind: 'annotated-with',
        origin: 'user',
        confidence: 1,
        weight: 0.4,
        explanation: 'A passage the reader highlighted in this document.',
        evidence: [{ kind: 'highlight', ref: highlight.id }],
        at: highlight.at
      });
    }
  }

  // ------------------------------------------------------------ seed edges --
  for (const link of sources.links || []) {
    if (!visibleAt(link.at, asOf) && link.origin !== 'taxonomy') continue;
    // A taxonomy edge is timeless; a dated edge only exists after its date.
    addEdge({
      id: link.id,
      from: link.from,
      to: link.to,
      kind: link.kind,
      origin: link.origin,
      confidence: link.confidence,
      weight: link.weight,
      explanation: link.explanation,
      evidence: link.evidence,
      at: link.at,
      directed: link.directed
    });
  }

  // --------------------------------------------------- concept co-occurrence --
  // Background vocabulary is excluded: a phrase that appears in a large share of
  // the library says nothing about which two documents are related.
  const documentCount = Math.max(1, visibleDocuments.length);
  const usableConcepts = sources.concepts
    .map((concept) => ({ concept, id: conceptNodeId(concept.slug, concept.kind) }))
    .filter(({ concept, id }) => {
      if (!nodes.has(id)) return false;
      const share = (documentFrequency.get(concept.slug) || 0) / documentCount;
      return share <= backgroundShare;
    });

  const pairs = new Map();
  for (const { doc } of visibleDocuments) {
    const present = usableConcepts
      .filter(({ concept }) => concept.mentions.some((mention) => mention.documentId === doc.id && visibleAt(mention.at, asOf)))
      .map(({ concept, id }) => ({ id, slug: concept.slug, label: concept.label }))
      // Concepts with the strongest document-level weight first, then stable id.
      .sort((a, b) => {
        const aw = nodes.get(a.id).weight;
        const bw = nodes.get(b.id).weight;
        return bw - aw || a.id.localeCompare(b.id);
      })
      .slice(0, 8);

    for (let i = 0; i < present.length; i += 1) {
      for (let j = i + 1; j < present.length; j += 1) {
        const left = present[i];
        const right = present[j];
        const key = left.id < right.id ? `${left.id}|${right.id}` : `${right.id}|${left.id}`;
        let entry = pairs.get(key);
        if (!entry) {
          const from = left.id < right.id ? left : right;
          const to = left.id < right.id ? right : left;
          entry = { from: from.id, to: to.id, count: 0, documents: [], labels: [from.label, to.label] };
          pairs.set(key, entry);
        }
        entry.count += 1;
        if (entry.documents.length < 12) entry.documents.push(doc.id);
      }
    }
  }

  for (const pair of pairs.values()) {
    if (pair.count < minCooccurrence) continue;
    // Confidence grows with the count but never reaches 1: co-occurrence is not
    // a relationship, it is a reason to look.
    const confidence = clamp01(0.3 + 0.12 * Math.log2(pair.count + 1));
    addEdge({
      from: pair.from,
      to: pair.to,
      kind: 'co-mentioned',
      origin: 'derived',
      confidence,
      weight: clamp01(0.2 + Math.log2(pair.count + 1) / 6),
      explanation: `${pair.labels[0]} and ${pair.labels[1]} both appear in ${pair.count} document${pair.count === 1 ? '' : 's'}.`,
      evidence: pair.documents.map((documentId) => ({ kind: 'document', ref: documentId })),
      at: null,
      directed: false
    });
  }

  // ------------------------------------------------------------- finalise --
  const nodeList = [...nodes.values()];
  for (const node of nodeList) {
    node.degree = 0;
    node.weight = round(node.weight);
  }
  for (const edge of edges.values()) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (from) from.degree += 1;
    if (to) to.degree += 1;
  }
  // Degree is part of the payload but not part of any weight, so a node's size
  // never changes just because an inference edge appeared next to it.
  nodeList.sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));

  const edgeList = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id));

  const kindCounts = {};
  for (const node of nodeList) kindCounts[node.kind] = (kindCounts[node.kind] || 0) + 1;
  const edgeKindCounts = {};
  for (const edge of edgeList) edgeKindCounts[edge.kind] = (edgeKindCounts[edge.kind] || 0) + 1;

  const hashPayload = {
    asOf,
    nodes: nodeList.map((node) => ({
      id: node.id,
      kind: node.kind,
      label: node.label,
      weight: node.weight,
      firstSeenAt: node.firstSeenAt,
      metrics: node.metrics
    })),
    edges: edgeList.map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
      origin: edge.origin,
      confidence: edge.confidence,
      weight: edge.weight,
      at: edge.at
    }))
  };

  return {
    id: hashOf(hashPayload),
    asOf,
    builtAt: sources.builtAt,
    nodes: nodeList,
    edges: edgeList,
    stats: {
      nodes: nodeList.length,
      edges: edgeList.length,
      documents: (kindCounts.book || 0) + (kindCounts.paper || 0),
      books: kindCounts.book || 0,
      papers: kindCounts.paper || 0,
      subjects: kindCounts.subject || 0,
      concepts: kindCounts.concept || 0,
      authors: kindCounts.author || 0,
      notes: kindCounts.note || 0,
      highlights: kindCounts.highlight || 0,
      collections: kindCounts.collection || 0,
      nodeKinds: kindCounts,
      edgeKinds: edgeKindCounts,
      density: nodeList.length > 1 ? round((edgeList.length * 2) / (nodeList.length * (nodeList.length - 1))) : 0,
      truncated: nodeList.length >= LIMITS.nodes || edgeList.length >= LIMITS.edges,
      sources: sources.sources
    }
  };
}

/** Load one stored graph row back into the payload shape. */
function hydrateGraph(row) {
  if (!row) return null;
  let nodes = [];
  let edges = [];
  try {
    nodes = JSON.parse(row.nodes_json);
  } catch (_) {
    nodes = [];
  }
  try {
    edges = JSON.parse(row.edges_json);
  } catch (_) {
    edges = [];
  }
  return {
    id: row.id,
    asOf: row.as_of || null,
    builtAt: row.built_at,
    nodes,
    edges,
    stats: {
      nodes: nodes.length,
      edges: edges.length,
      nodeKinds: countBy(nodes, 'kind'),
      edgeKinds: countBy(edges, 'kind')
    }
  };
}

function countBy(list, field) {
  const counts = {};
  for (const item of list) counts[item[field]] = (counts[item[field]] || 0) + 1;
  return counts;
}

/** Node lookup map for consumers that ask "what is this id?". */
function indexNodes(nodes) {
  const map = new Map();
  for (const node of nodes || []) map.set(node.id, node);
  return map;
}

/** `subject:<slug>` for a free-text topic, or `null` when nothing matched. */
function subjectNodeFor(topic) {
  const slug = slugify(topic);
  return slug && subjectById(slug) ? nodeId('subject', slug) : null;
}

module.exports = {
  buildGraph,
  hydrateGraph,
  engagementScore,
  activityAsOf,
  indexNodes,
  subjectNodeFor,
  round
};
