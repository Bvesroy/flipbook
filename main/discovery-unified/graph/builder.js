'use strict';

/**
 * Unified knowledge graph builder (INTERFACE.md §6 and §10).
 *
 * Pure CommonJS: `buildGraph(documents, evidencePolicy) -> {nodes, edges}`.
 * No database, no Electron, no clock, no network. The same documents always
 * produce the same graph, which is what makes the result testable in plain Node.
 *
 * The governing invariant is identical to the mature `main/graph/` projection
 * (see `main/graph/constants.js:39-71`): an edge is a CLAIM. This module reuses
 * that vocabulary conceptually — declared metadata, text/aggregation-derived
 * relations, and no generic-word hairballs — while emitting the canonical wire
 * kinds from INTERFACE.md §6. Every emitted edge names the exact metadata field
 * it came from; an edge with no evidence is DROPPED, not softened.
 */

const E = require('./evidence');

/* The contract vocabulary lives in ../constants (owned by another agent). Load
 * defensively so this module stays runnable in isolation during a parallel
 * swarm; the local fallback is byte-identical to INTERFACE.md §6. */
function vocabulary() {
  try {
    const c = require('../constants');
    return {
      nodeKinds: c.GRAPH_NODE_KINDS || FALLBACK_NODE_KINDS,
      edgeTypes: c.GRAPH_EDGE_TYPES || FALLBACK_EDGE_TYPES
    };
  } catch (_) {
    return { nodeKinds: FALLBACK_NODE_KINDS, edgeTypes: FALLBACK_EDGE_TYPES };
  }
}
const FALLBACK_NODE_KINDS = ['topic', 'book', 'paper', 'author', 'researcher', 'institution', 'technology', 'discipline', 'collection', 'citation'];
const FALLBACK_EDGE_TYPES = ['cites', 'related', 'authored', 'published_at', 'part_of', 'same_as', 'derived_from'];
const VOCAB = vocabulary();

/**
 * Visual identity for every canonical node kind. Pure data: a renderer may map
 * `color`/`shape`/`icon` to its own primitives without changing graph semantics.
 */
const NODE_VISUAL_IDENTITY = Object.freeze({
  topic: Object.freeze({ color: '#4f8cff', shape: 'circle', icon: '◦', size: 12, label: 'Topic' }),
  book: Object.freeze({ color: '#c98a3a', shape: 'rounded-rect', icon: '▤', size: 18, label: 'Book' }),
  paper: Object.freeze({ color: '#3aa7a0', shape: 'rect', icon: '▭', size: 16, label: 'Paper' }),
  author: Object.freeze({ color: '#8a6bd1', shape: 'diamond', icon: '◆', size: 13, label: 'Author' }),
  researcher: Object.freeze({ color: '#6d54b8', shape: 'diamond', icon: '◈', size: 14, label: 'Researcher' }),
  institution: Object.freeze({ color: '#d2708a', shape: 'hexagon', icon: '⬡', size: 15, label: 'Institution' }),
  technology: Object.freeze({ color: '#2f9e6b', shape: 'triangle', icon: '△', size: 13, label: 'Technology' }),
  discipline: Object.freeze({ color: '#7a8b3f', shape: 'octagon', icon: '⬢', size: 15, label: 'Discipline' }),
  collection: Object.freeze({ color: '#b07a55', shape: 'folder', icon: '▣', size: 16, label: 'Collection' }),
  citation: Object.freeze({ color: '#6b7c93', shape: 'small-circle', icon: '·', size: 8, label: 'Citation' })
});

/* Concept node kinds are exactly the entity kinds the schema declares. */
const CONCEPT_KINDS = new Set(['topic', 'technology', 'discipline']);
const RELATION_EDGE_TYPE = Object.freeze({
  cites: 'cites',
  extends: 'derived_from',
  related: 'related',
  same_as: 'same_as',
  part_of: 'part_of'
});

/** Compact deterministic id suffix — stable across processes, no crypto needed. */
function fnv(value) {
  const s = String(value == null ? '' : value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function slug(value) {
  const base = E.clean(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'item';
  return `${base}-${fnv(value)}`;
}

function documentKind(doc) {
  return doc && doc.kind === 'book' ? 'book' : 'paper';
}

function documentNodeId(doc) {
  return `${documentKind(doc)}:${slug(E.clean(doc && doc.id) || E.clean(doc && doc.fingerprint) || E.clean(doc && doc.title))}`;
}

function personNodeId(name) {
  return `person:${slug(name)}`;
}

function conceptNodeId(name, kind) {
  return `${CONCEPT_KINDS.has(kind) ? kind : 'topic'}:${slug(name)}`;
}

function institutionNodeId(name) {
  return `institution:${slug(name)}`;
}

function collectionNodeId(name) {
  return `collection:${slug(name)}`;
}

function citationNodeId(ref) {
  return `citation:${slug(E.normalizeRef(ref))}`;
}

function policyOf(input) {
  const p = E.isObj(input) ? input : {};
  const int = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
  };
  return {
    minSharedTerms: int(p.minSharedTerms, 1, 1, 100),
    maxRelatedPerDoc: int(p.maxRelatedPerDoc, 12, 1, 500),
    maxEdgesPerType: int(p.maxEdgesPerType, 20000, 1, 200000),
    maxConceptNodes: int(p.maxConceptNodes, 1000, 1, 20000),
    includeInferred: p.includeInferred !== false,
    includeCoCitations: p.includeCoCitations !== false,
    maxEvidenceChars: int(p.maxEvidenceChars, 2000, 40, 20000)
  };
}

/** Keep an evidence string bounded without losing the named field paths. */
function boundEvidence(text, maxChars) {
  const s = E.clean(text);
  return s.length <= maxChars ? s : `${s.slice(0, maxChars - 3)}...`;
}

/**
 * Build an evidence-backed graph from UnifiedDocument records.
 * @param {unknown} documents
 * @param {object} [evidencePolicy]
 * @returns {{nodes: Array<object>, edges: Array<object>}}
 */
function buildGraph(documents, evidencePolicy) {
  const policy = policyOf(evidencePolicy);
  const nodeMap = new Map();
  const edgeMap = new Map();
  const counts = Object.create(null);
  const docs = (Array.isArray(documents) ? documents : []).filter(E.isObj);

  /** @param {object} node */
  function addNode(node) {
    if (!node || !node.id || !VOCAB.nodeKinds.includes(node.kind)) return;
    const existing = nodeMap.get(node.id);
    if (!existing) {
      nodeMap.set(node.id, {
        id: node.id,
        kind: node.kind,
        label: E.clean(node.label) || node.id,
        source: node.source === undefined ? null : node.source,
        evidence: E.hasEvidence(node.evidence) ? node.evidence : null,
        props: E.isObj(node.props) ? node.props : {}
      });
      return;
    }
    // Merge only observed data: occurrence counts, source list, longer evidence.
    existing.props.occurrences = (existing.props.occurrences || 1) + 1;
    if (node.source && Array.isArray(existing.props.sources) && !existing.props.sources.includes(node.source)) {
      existing.props.sources.push(node.source);
    }
    if (E.hasEvidence(node.evidence) && (!E.hasEvidence(existing.evidence) || node.evidence.length > existing.evidence.length)) {
      existing.evidence = node.evidence;
    }
  }

  /** @param {object} edge candidate — rejected unless it has a named field. */
  function addEdge(candidate) {
    if (!candidate || !E.hasEvidence(candidate.evidence)) return false;
    if (!VOCAB.edgeTypes.includes(candidate.type)) return false;
    const source = E.clean(candidate.source);
    const target = E.clean(candidate.target);
    if (!source || !target || source === target) return false;
    const key = `${candidate.type}\u0000${source}\u0000${target}`;
    if ((counts[key] || 0) >= policy.maxEdgesPerType) return false;
    const existing = edgeMap.get(key);
    if (existing) {
      // Merge evidence strings from independent observations; never replace a
      // specific field citation with a vague one. Weights are summed and capped.
      const additions = candidate.evidence.split(' + ').filter((part) => !existing.evidence.includes(part));
      if (additions.length) existing.evidence = boundEvidence(`${existing.evidence} + ${additions.join(' + ')}`, policy.maxEvidenceChars);
      existing.weight = Math.min(1, (Number(existing.weight) || 0) + (Number(candidate.weight) || 0));
      return true;
    }
    const weight = Number(candidate.weight);
    edgeMap.set(key, {
      id: `e:${slug(key)}`,
      source,
      target,
      type: candidate.type,
      weight: Number.isFinite(weight) ? Math.min(1, Math.max(0, weight)) : 1,
      evidence: boundEvidence(candidate.evidence, policy.maxEvidenceChars),
      props: E.isObj(candidate.props) ? candidate.props : {}
    });
    counts[key] = 1;
    return true;
  }

  /* ----- Pass 1: document nodes and normalized evidence records ---------- */
  const records = [];
  const docIdByRef = new Map();
  const docByNodeId = new Map();
  for (const doc of docs) {
    const id = documentNodeId(doc);
    if (docByNodeId.has(id)) continue;
    docByNodeId.set(id, doc);
    const description = E.clean(doc.abstract) || E.clean(doc.description) ||
      [E.clean(doc.title), doc.year ? String(doc.year) : '', E.clean(doc.sourceName)].filter(Boolean).join(' — ');
    addNode({
      id,
      kind: documentKind(doc),
      label: E.clean(doc.title) || id,
      source: E.clean(doc.source) || null,
      evidence: E.makeEvidence([{ path: 'id', value: doc.id || doc.title }], 'document identity'),
      props: {
        documentKind: E.clean(doc.kind) || 'document',
        description: description.slice(0, 600),
        year: Number.isFinite(doc.year) ? doc.year : null,
        fingerprint: E.clean(doc.fingerprint) || null,
        doi: E.clean(doc.doi) || null,
        sourceName: E.clean(doc.sourceName) || null,
        subjects: Array.isArray(doc.subjects) ? doc.subjects.slice(0, 12) : [],
        keywords: Array.isArray(doc.keywords) ? doc.keywords.slice(0, 12) : [],
        occurrences: 1
      }
    });
    const record = {
      id,
      doc,
      authors: E.extractAuthors(doc),
      concepts: E.extractConcepts(doc),
      institutions: E.extractInstitutions(doc),
      references: E.extractReferences(doc),
      venue: E.extractVenue(doc),
      collections: E.extractCollections(doc),
      relations: E.extractRelations(doc)
    };
    records.push(record);
    for (const key of [E.normalizeRef(doc.doi), E.normalizeRef(doc.id), E.normalizeRef(doc.title)]) {
      if (key && !docIdByRef.has(key)) docIdByRef.set(key, id);
    }
    if (E.clean(doc.fingerprint)) {
      const key = `fingerprint:${E.normalizeRef(doc.fingerprint)}`;
      if (!docIdByRef.has(key)) docIdByRef.set(key, id);
    }
  }

  /* ----- Pass 2: declared metadata edges -------------------------------- */
  const personKind = new Map();
  for (const rec of records) {
    for (const author of rec.authors) {
      const pid = personNodeId(author.name);
      const kind = author.externalId ? 'researcher' : 'author';
      if (!personKind.has(pid)) personKind.set(pid, { kind, externalId: author.externalId });
      else if (kind === 'researcher') personKind.set(pid, { kind, externalId: author.externalId || personKind.get(pid).externalId });
      const fields = [{ path: author.path, value: author.name }];
      if (author.orcid) fields.push({ path: `${author.path.replace(/\.name$/, '')}.orcid`, value: author.orcid });
      addNode({
        id: pid,
        kind,
        label: author.name,
        source: E.clean(rec.doc.source) || null,
        evidence: E.makeEvidence(fields),
        props: { externalId: author.externalId || null, affiliation: author.affiliation || null, occurrences: 1 }
      });
      addEdge({
        source: pid,
        target: rec.id,
        type: 'authored',
        weight: 1,
        evidence: E.makeEvidence(fields, `authored ${E.clean(rec.doc.title) || rec.id}`),
        props: { origin: 'metadata', evidenceFields: fields.map((f) => f.path) }
      });
    }

    for (const concept of rec.concepts.slice(0, policy.maxConceptNodes)) {
      const cid = conceptNodeId(concept.name, concept.kind);
      addNode({
        id: cid,
        kind: CONCEPT_KINDS.has(concept.kind) ? concept.kind : 'topic',
        label: concept.name,
        source: E.clean(rec.doc.source) || null,
        evidence: E.makeEvidence([{ path: concept.path, value: concept.name }]),
        props: { mentions: 1, occurrences: 1 }
      });
      const mentionFields = [{ path: concept.path, value: concept.name }]
        .concat(E.extractTextMentions(rec.doc, [concept.name]).slice(0, 3));
      addEdge({
        source: rec.id,
        target: cid,
        type: 'related',
        weight: 1,
        evidence: E.makeEvidence(mentionFields, 'declared concept on document'),
        props: { origin: mentionFields.length > 1 ? 'metadata+text' : 'metadata', evidenceFields: mentionFields.map((f) => f.path) }
      });
    }

    for (const inst of rec.institutions) {
      const iid = institutionNodeId(inst.name);
      addNode({
        id: iid,
        kind: 'institution',
        label: inst.name,
        source: E.clean(rec.doc.source) || null,
        evidence: E.makeEvidence([{ path: inst.path, value: inst.name }]),
        props: { occurrences: 1 }
      });
      addEdge({
        source: rec.id,
        target: iid,
        type: 'related',
        weight: 1,
        evidence: E.makeEvidence([{ path: inst.path, value: inst.name }], 'institution stated on document'),
        props: { origin: 'metadata', relationKind: 'affiliated-with', evidenceFields: [inst.path] }
      });
    }

    for (const ref of rec.references) {
      const rid = citationNodeId(ref.ref);
      addNode({
        id: rid,
        kind: 'citation',
        label: ref.ref,
        source: null,
        evidence: E.makeEvidence([{ path: ref.path, value: ref.ref }]),
        props: { normalized: ref.key, occurrences: 1 }
      });
      addEdge({
        source: rec.id,
        target: rid,
        type: 'cites',
        weight: 1,
        evidence: E.makeEvidence([{ path: ref.path, value: ref.ref }], 'reference listed by document'),
        props: { origin: 'metadata', evidenceFields: [ref.path] }
      });
    }

    if (rec.venue) {
      const vid = collectionNodeId(`${rec.venue.path}:${rec.venue.name}`);
      addNode({
        id: vid,
        kind: 'collection',
        label: rec.venue.name,
        source: null,
        evidence: E.makeEvidence([{ path: rec.venue.path, value: rec.venue.name }]),
        props: { venue: true, occurrences: 1 }
      });
      addEdge({
        source: rec.id,
        target: vid,
        type: 'published_at',
        weight: 1,
        evidence: E.makeEvidence([{ path: rec.venue.path, value: rec.venue.name }], 'publication venue'),
        props: { origin: 'metadata', evidenceFields: [rec.venue.path] }
      });
    }

    for (const col of rec.collections) {
      const cid = collectionNodeId(col.name);
      addNode({
        id: cid,
        kind: 'collection',
        label: col.name,
        source: null,
        evidence: E.makeEvidence([{ path: col.path, value: col.name }]),
        props: { venue: false, occurrences: 1 }
      });
      addEdge({
        source: rec.id,
        target: cid,
        type: 'part_of',
        weight: 1,
        evidence: E.makeEvidence([{ path: col.path, value: col.name }], 'collection membership'),
        props: { origin: 'metadata', evidenceFields: [col.path] }
      });
    }

    for (const rel of rec.relations) {
      const type = RELATION_EDGE_TYPE[rel.type];
      if (!type) continue;
      // Evidence must exist AND name the field. Declared relations without an
      // evidence string are intentionally not promoted to graph edges.
      if (!rel.evidence) continue;
      const target = docIdByRef.get(E.normalizeRef(rel.targetId)) ||
        (docByNodeId.has(rel.targetId) ? rel.targetId : citationNodeId(rel.targetId));
      if (target === rec.id) continue;
      if (target.startsWith('citation:')) {
        addNode({
          id: target,
          kind: 'citation',
          label: rel.targetId,
          source: null,
          evidence: E.makeEvidence([{ path: rel.path, value: rel.evidence }]),
          props: { normalized: E.normalizeRef(rel.targetId), occurrences: 1 }
        });
      }
      addEdge({
        source: rec.id,
        target,
        type,
        weight: 1,
        evidence: E.makeEvidence([{ path: rel.path, value: rel.evidence }], `declared relation ${rel.type}`),
        props: { origin: 'metadata', evidenceFields: [rel.path] }
      });
    }
  }

  /* ----- Pass 3: same_as and direct citation between known documents ----- */
  const byIdentity = new Map();
  for (const rec of records) {
    for (const key of [rec.doc.doi ? `doi:${E.normalizeRef(rec.doc.doi)}` : '', rec.doc.fingerprint ? `fingerprint:${E.normalizeRef(rec.doc.fingerprint)}` : '']) {
      if (!key) continue;
      if (!byIdentity.has(key)) byIdentity.set(key, []);
      byIdentity.get(key).push(rec);
    }
  }
  for (const [key, group] of byIdentity) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        addEdge({
          source: group[i].id,
          target: group[j].id,
          type: 'same_as',
          weight: 1,
          evidence: E.makeEvidence([{ path: key.startsWith('doi:') ? 'doi' : 'fingerprint', value: key.slice(key.indexOf(':') + 1) }], 'shared identity'),
          props: { origin: 'metadata', evidenceFields: [key.startsWith('doi:') ? 'doi' : 'fingerprint'] }
        });
      }
    }
  }
  for (const rec of records) {
    for (const ref of rec.references) {
      const target = docIdByRef.get(ref.key);
      if (!target || target === rec.id) continue;
      addEdge({
        source: rec.id,
        target,
        type: 'cites',
        weight: 1,
        evidence: E.makeEvidence([{ path: ref.path, value: ref.ref }], `matches ${target}`),
        props: { origin: 'metadata', evidenceFields: [ref.path] }
      });
    }
  }

  /* ----- Pass 4: inferred, but still evidence-backed, relations ---------- */
  if (policy.includeInferred) {
    const conceptDocs = new Map();
    for (const rec of records) {
      for (const concept of rec.concepts) {
        const cid = conceptNodeId(concept.name, concept.kind);
        if (!conceptDocs.has(cid)) conceptDocs.set(cid, []);
        conceptDocs.get(cid).push({ id: rec.id, concept });
      }
    }
    const sharedByPair = new Map();
    for (const entries of conceptDocs.values()) {
      for (let i = 0; i < entries.length; i += 1) {
        for (let j = i + 1; j < entries.length; j += 1) {
          const a = entries[i];
          const b = entries[j];
          if (a.id === b.id) continue;
          const key = [a.id, b.id].sort().join('\u0000');
          if (!sharedByPair.has(key)) sharedByPair.set(key, []);
          sharedByPair.get(key).push({ fields: [a.concept, b.concept], cid: entries[0].concept.name });
        }
      }
    }
    const pairDegrees = new Map();
    for (const [key, matches] of sharedByPair) {
      if (matches.length < policy.minSharedTerms) continue;
      const [source, target] = key.split('\u0000');
      if ((pairDegrees.get(source) || 0) >= policy.maxRelatedPerDoc ||
        (pairDegrees.get(target) || 0) >= policy.maxRelatedPerDoc) continue;
      const fields = [];
      for (const match of matches) {
        fields.push({ path: match.fields[0].path, value: match.fields[0].name });
        fields.push({ path: match.fields[1].path, value: match.fields[1].name });
      }
      const setA = new Set(records.find((r) => r.id === source).concepts.map((c) => conceptNodeId(c.name, c.kind)));
      const setB = new Set(records.find((r) => r.id === target).concepts.map((c) => conceptNodeId(c.name, c.kind)));
      let intersection = 0;
      for (const c of setA) if (setB.has(c)) intersection += 1;
      const union = new Set([...setA, ...setB]).size || 1;
      const weight = intersection / union;
      if (addEdge({
        source,
        target,
        type: 'related',
        weight,
        evidence: E.makeEvidence(fields.slice(0, 12), `${intersection} shared declared concept(s); Jaccard ${weight.toFixed(2)}`),
        props: { origin: 'text', inferred: true, evidenceFields: fields.slice(0, 12).map((f) => f.path) }
      })) {
        pairDegrees.set(source, (pairDegrees.get(source) || 0) + 1);
        pairDegrees.set(target, (pairDegrees.get(target) || 0) + 1);
      }
    }

    if (policy.includeCoCitations) {
      for (const pair of E.extractCoCitations(records, { maxPairs: policy.maxEdgesPerType })) {
        addEdge({
          source: pair.a,
          target: pair.b,
          type: 'related',
          weight: 0.5,
          evidence: E.makeEvidence(pair.fields, `co-citation of ${pair.reference}`),
          props: { origin: 'metadata', inferred: true, relationKind: 'co-citation', evidenceFields: pair.fields.map((f) => f.path) }
        });
      }
    }
  }

  /* ----- Finalize: drop orphan edges, attach real related items ---------- */
  const nodes = [...nodeMap.values()];
  const validIds = new Set(nodes.map((n) => n.id));
  const edges = [...edgeMap.values()].filter((edge) =>
    validIds.has(edge.source) && validIds.has(edge.target) && E.hasEvidence(edge.evidence));

  const neighbors = new Map(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    neighbors.get(edge.source).push({ id: edge.target, weight: edge.weight });
    neighbors.get(edge.target).push({ id: edge.source, weight: edge.weight });
  }
  const labels = new Map(nodes.map((n) => [n.id, n.label]));
  for (const node of nodes) {
    const related = neighbors.get(node.id)
      .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
      .slice(0, 8)
      .map((entry) => ({ id: entry.id, label: labels.get(entry.id), weight: entry.weight }));
    node.props.degree = neighbors.get(node.id).length;
    node.props.related = related;
    if (node.kind === 'researcher' || node.kind === 'author') {
      const kindInfo = personKind.get(node.id);
      if (kindInfo) node.props.externalId = kindInfo.externalId || null;
    }
  }
  nodes.sort((a, b) => a.id.localeCompare(b.id));
  edges.sort((a, b) => a.id.localeCompare(b.id));
  return { nodes, edges };
}

/**
 * One-hop (or bounded multi-hop) neighborhood of a node. Returns a NEW graph;
 * the input graph is never mutated.
 */
function expandNode(graph, nodeId, ctx) {
  const options = E.isObj(ctx) ? ctx : {};
  const maxDepth = Number.isFinite(options.maxDepth) ? Math.max(0, Math.trunc(options.maxDepth)) : 1;
  const maxNodes = Number.isFinite(options.maxNodes) ? Math.max(1, Math.trunc(options.maxNodes)) : 100;
  const g = E.isObj(graph) ? graph : {};
  const nodes = Array.isArray(g.nodes) ? g.nodes : [];
  const edges = Array.isArray(g.edges) ? g.edges : [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  if (!byId.has(nodeId)) return { center: nodeId, found: false, depth: 0, nodes: [], edges: [], truncated: false };

  const adjacency = new Map(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    if (!adjacency.has(edge.source) || !adjacency.has(edge.target)) continue;
    adjacency.get(edge.source).push(edge);
    adjacency.get(edge.target).push(edge);
  }
  const allowedTypes = Array.isArray(options.edgeTypes) ? new Set(options.edgeTypes) : null;
  const allowedKinds = Array.isArray(options.nodeKinds) ? new Set(options.nodeKinds) : null;
  const selected = new Set([nodeId]);
  const frontier = [nodeId];
  const depths = { [nodeId]: 0 };
  let truncated = false;
  for (let depth = 0; depth < maxDepth && frontier.length; depth += 1) {
    const next = [];
    for (const id of frontier) {
      for (const edge of adjacency.get(id) || []) {
        if (allowedTypes && !allowedTypes.has(edge.type)) continue;
        const other = edge.source === id ? edge.target : edge.source;
        if (!byId.has(other) || (allowedKinds && !allowedKinds.has(byId.get(other).kind))) continue;
        if (!selected.has(other)) {
          selected.add(other);
          depths[other] = depth + 1;
          if (selected.size >= maxNodes) { truncated = true; break; }
          next.push(other);
        }
      }
      if (truncated) break;
    }
    if (truncated) break;
    frontier.splice(0, frontier.length, ...next);
  }
  const outNodes = nodes.filter((n) => selected.has(n.id));
  const outEdges = edges.filter((edge) => selected.has(edge.source) && selected.has(edge.target) &&
    (!allowedTypes || allowedTypes.has(edge.type)) && E.hasEvidence(edge.evidence));
  const reachedDepth = Object.values(depths).reduce((max, value) => Math.max(max, value), 0);
  return { center: nodeId, found: true, depth: reachedDepth, nodes: outNodes, edges: outEdges, truncated };
}

/** Filter a graph without mutating it; edges survive only with both endpoints. */
function filterGraph(graph, filters) {
  const f = E.isObj(filters) ? filters : {};
  const g = E.isObj(graph) ? graph : {};
  const nodes = Array.isArray(g.nodes) ? g.nodes : [];
  const edges = Array.isArray(g.edges) ? g.edges : [];
  const nodeKinds = Array.isArray(f.nodeKinds || f.kinds) ? new Set(f.nodeKinds || f.kinds) : null;
  const edgeTypes = Array.isArray(f.edgeTypes || f.types) ? new Set(f.edgeTypes || f.types) : null;
  const sources = Array.isArray(f.sources || (f.source ? [f.source] : null)) ? new Set(f.sources || [f.source]) : null;
  const minWeight = Number.isFinite(f.minWeight) ? f.minWeight : -Infinity;
  const text = E.clean(f.text).toLowerCase();
  const requireEvidence = f.requireEvidence !== false;
  const limit = Number.isFinite(f.limit) ? Math.max(0, Math.trunc(f.limit)) : Infinity;

  const kept = nodes.filter((node) => {
    if (nodeKinds && !nodeKinds.has(node.kind)) return false;
    if (sources && !sources.has(node.source)) return false;
    if (Number.isFinite(f.yearFrom) && Number.isFinite(node.props && node.props.year) && node.props.year < f.yearFrom) return false;
    if (Number.isFinite(f.yearTo) && Number.isFinite(node.props && node.props.year) && node.props.year > f.yearTo) return false;
    if (text && !`${node.label} ${node.props && node.props.description || ''}`.toLowerCase().includes(text)) return false;
    return true;
  }).slice(0, limit);
  const ids = new Set(kept.map((node) => node.id));
  const keptEdges = edges.filter((edge) =>
    ids.has(edge.source) && ids.has(edge.target) &&
    (!edgeTypes || edgeTypes.has(edge.type)) &&
    (Number(edge.weight) >= minWeight) &&
    (!requireEvidence || E.hasEvidence(edge.evidence)));
  return { nodes: kept, edges: keptEdges };
}

/** Honest summary statistics. No estimate or extrapolation is ever invented. */
function graphStats(graph) {
  const g = E.isObj(graph) ? graph : {};
  const nodes = Array.isArray(g.nodes) ? g.nodes : [];
  const edges = Array.isArray(g.edges) ? g.edges : [];
  const ids = new Set(nodes.map((n) => n.id));
  const nodesByKind = Object.create(null);
  const edgesByType = Object.create(null);
  const degree = Object.create(null);
  for (const node of nodes) {
    nodesByKind[node.kind] = (nodesByKind[node.kind] || 0) + 1;
    degree[node.id] = 0;
  }
  let withEvidence = 0;
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    edgesByType[edge.type] = (edgesByType[edge.type] || 0) + 1;
    degree[edge.source] = (degree[edge.source] || 0) + 1;
    degree[edge.target] = (degree[edge.target] || 0) + 1;
    if (E.hasEvidence(edge.evidence)) withEvidence += 1;
  }
  const degrees = Object.values(degree);
  const totalDegree = degrees.reduce((a, b) => a + b, 0);
  // Weak components by union-find over observed edges only.
  const parent = new Map(nodes.map((n) => [n.id, n.id]));
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(id) !== root) { const next = parent.get(id); parent.set(id, root); id = next; }
    return root;
  };
  for (const edge of edges) {
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    const a = find(edge.source);
    const b = find(edge.target);
    if (a !== b) parent.set(a, b);
  }
  const components = new Set(nodes.map((n) => find(n.id))).size;
  const n = nodes.length;
  const validEdges = Object.values(edgesByType).reduce((a, b) => a + b, 0);
  return {
    nodeCount: n,
    edgeCount: validEdges,
    nodesByKind,
    edgesByType,
    components,
    density: n > 1 ? Number((validEdges / (n * (n - 1) / 2)).toFixed(6)) : 0,
    evidenceCoverage: validEdges ? Number((withEvidence / validEdges).toFixed(6)) : 1,
    degree: {
      min: degrees.length ? Math.min(...degrees) : 0,
      max: degrees.length ? Math.max(...degrees) : 0,
      mean: degrees.length ? Number((totalDegree / degrees.length).toFixed(4)) : 0
    },
    topNodes: nodes.slice().sort((a, b) => (degree[b.id] || 0) - (degree[a.id] || 0) || a.id.localeCompare(b.id))
      .slice(0, 10).map((node) => ({ id: node.id, label: node.label, kind: node.kind, degree: degree[node.id] || 0 }))
  };
}

module.exports = {
  NODE_VISUAL_IDENTITY,
  buildGraph,
  expandNode,
  filterGraph,
  graphStats,
  // exposed for tests and callers that need stable identity derivation
  _ids: { documentNodeId, personNodeId, conceptNodeId, institutionNodeId, collectionNodeId, citationNodeId, slug }
};
