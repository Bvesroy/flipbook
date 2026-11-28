/* ============================================================================
   Batch 1 — Feature 5: cross-book "Connected Knowledge".

   Reads existing evidence only: ki_concepts / ki_edges, workspace document_links,
   research_edges, book metadata and knowledge_concepts. It never invents a
   chapter or page reference; absent evidence becomes empty arrays plus an
   explicit note in why[].
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }
const TAXONOMY = optional('../knowledge/taxonomy');

function createConnections(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || optional('./contracts') || {};
  const caveat = (c.CAVEATS && c.CAVEATS.connection)
    || 'Connections are derived from shared concepts, citations or metadata; they do not mean one document endorses another.';
  const limit = Math.max(1, Math.min(40, (c.LIMITS && c.LIMITS.connections) || 40));
  const fold = typeof c.fold === 'function' ? c.fold : (v) => String(v || '').toLowerCase();
  const nodeId = typeof c.nodeId === 'function' ? c.nodeId : (kind, ref) => `${kind}:${ref}`;
  const parseNodeId = typeof c.parseNodeId === 'function' ? c.parseNodeId : () => null;
  const clamp01 = typeof c.clamp01 === 'function' ? c.clamp01 : (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const CONFIDENCE = (c.CONFIDENCE) || { user: 1, citation: 0.95, metadata: 0.8, derived: 0.5, 'local-extract': 0.7 };

  function table(name) {
    try { return !!db && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); }
    catch { return false; }
  }
  function all(sql, ...params) {
    try { return db.prepare(sql).all(...params) || []; } catch { return []; }
  }
  function bookTitle(id) {
    if (!table('books')) return null;
    const row = all('SELECT title FROM books WHERE id = ?', id)[0];
    return row && row.title ? String(row.title) : null;
  }
  function labelFor(nodeIdValue) {
    const parsed = parseNodeId(nodeIdValue);
    if (!parsed) return String(nodeIdValue);
    if (parsed.kind === 'book' || parsed.kind === 'paper') {
      return bookTitle(parsed.ref) || `${parsed.kind}:${parsed.ref}`;
    }
    if (parsed.kind === 'concept') {
      const row = all('SELECT label FROM ki_concepts WHERE slug = ?', parsed.ref)[0];
      return row && row.label ? row.label : parsed.ref;
    }
    return parsed.ref;
  }

  /** Resolve a ref into { id, kind, ref, title, concepts[], subjects[] }. */
  function resolve(ref) {
    if (ref && typeof ref === 'object') {
      const id = ref.id || ref.nodeId;
      if (id) return resolve(id);
      return null;
    }
    const text = String(ref || '');
    const parsed = parseNodeId(text);
    if (parsed) {
      return {
        id: text, kind: parsed.kind, ref: parsed.ref,
        title: labelFor(text),
        concepts: parsed.kind === 'book' ? conceptsForBook(parsed.ref) : [parsed.ref]
      };
    }
    if (/^\d+$/.test(text)) {
      return { id: nodeId('book', text), kind: 'book', ref: text, title: bookTitle(Number(text)), concepts: conceptsForBook(text) };
    }
    return null;
  }

  function conceptsForBook(bookId) {
    const ids = new Set();
    if (table('ki_concepts')) {
      for (const row of all('SELECT slug FROM ki_concepts WHERE book_id = ?', String(bookId))) ids.add(row.slug);
    }
    if (table('knowledge_concepts') && table('knowledge_graphs')) {
      // Metadata concepts are joined through knowledge graph payloads only when
      // present; a missing payload never becomes an invented concept.
      for (const row of all('SELECT nodes_json FROM knowledge_graphs ORDER BY built_at DESC LIMIT 1')) {
        try {
          const nodes = JSON.parse(row.nodes_json || '[]');
          for (const node of nodes) {
            if (node && node.kind === 'concept' && node.label && fold(node.label) === fold(String(bookId))) ids.add(node.label);
          }
        } catch { /* noop */ }
      }
    }
    if (table('books')) {
      const row = all('SELECT title, subject, category, tags, description FROM books WHERE id = ?', Number(bookId) || bookId)[0];
      if (row) {
        for (const value of [row.subject, row.category, row.tags, row.description]) {
          if (!value || typeof value !== 'string') continue;
          for (const match of (TAXONOMY && TAXONOMY.matchSubjects ? TAXONOMY.matchSubjects(value, { limit: 4 }) : [])) {
            ids.add(match.label);
          }
        }
      }
    }
    return [...ids].slice(0, 30);
  }

  function evidenceFor(bookId, conceptLabel) {
    if (!table('book_page_texts') || !conceptLabel) return [];
    const needle = String(conceptLabel);
    if (needle.length < 4) return [];
    try {
      const rows = db.prepare(`SELECT page, text FROM book_page_texts WHERE book_id = ? AND text LIKE ? LIMIT 2`)
        .all(bookId, `%${needle}%`);
      return rows
        .filter((row) => fold(row.text || '').includes(fold(needle)))
        .map((row) => ({ page: Number(row.page), quote: String(row.text).slice(0, 320), basis: 'indexed-page-text' }))
        .filter((row) => Number.isInteger(row.page));
    } catch { return []; }
  }

  function connected(ref, options = {}) {
    const source = resolve(ref);
    const empty = { ok: true, source, connections: [], caveat, reason: source ? 'no-connections' : 'unresolved-ref' };
    if (!source) return { ...empty, ok: false };

    const byTarget = new Map();
    const add = (entry) => {
      if (!entry || !entry.targetId || entry.targetId === source.id) return;
      const key = `${entry.targetId}|${entry.kind}`;
      const existing = byTarget.get(key);
      if (!existing || entry.confidence > existing.confidence) byTarget.set(key, entry);
    };

    // 1. Shared concepts via ki_concepts: books holding the same slug.
    if (table('ki_concepts') && source.kind === 'book') {
      for (const concept of source.concepts.slice(0, 20)) {
        const slug = fold(concept).replace(/\s+/g, '-');
        const rows = all(`SELECT DISTINCT book_id FROM ki_concepts WHERE slug = ? AND book_id IS NOT NULL LIMIT 50`, slug);
        for (const row of rows) {
          if (String(row.book_id) === String(source.ref)) continue;
          const bookId = Number(row.book_id);
          if (!Number.isFinite(bookId)) continue;
          const targetId = nodeId('book', bookId);
          add({
            targetId, title: bookTitle(bookId) || `Book ${bookId}`, kind: 'shared-concept',
            concepts: [concept], chapters: [],
            evidence: evidenceFor(bookId, concept),
            why: [`Both documents are indexed with concept "${concept}".`],
            origin: 'derived', confidence: CONFIDENCE.derived || 0.5, status: 'unverified'
          });
        }
      }
    }

    // 2. Verified semantic associations and user links.
    if (store && typeof store.listEdges === 'function') {
      for (const edge of store.listEdges({ fromId: source.id, limit: 200 })) {
        const target = edge.toId === source.id ? edge.fromId : edge.toId;
        if (target === source.id) continue;
        add({
          targetId: target, title: labelFor(target), kind: edge.kind,
          concepts: [], chapters: [], evidence: edge.evidence || [],
          why: [edge.explanation || `Stored ${edge.kind} association.`],
          origin: edge.origin, confidence: edge.confidence,
          status: edge.status || 'unverified'
        });
      }
    }

    // 3. Explicit workspace document links (read-only).
    if (table('document_links') && source.kind === 'book') {
      const links = all(`SELECT from_book_id, to_book_id, kind, source, explanation, evidence_json, confidence
        FROM document_links WHERE from_book_id = ? OR to_book_id = ? LIMIT 100`, Number(source.ref), Number(source.ref));
      for (const link of links) {
        const targetIdValue = String(link.from_book_id) === String(source.ref) ? link.to_book_id : link.from_book_id;
        const targetId = nodeId('book', targetIdValue);
        let evidence = [];
        try { evidence = JSON.parse(link.evidence_json || '[]'); } catch { evidence = []; }
        add({
          targetId, title: bookTitle(targetIdValue) || `Book ${targetIdValue}`,
          kind: link.kind || 'related',
          concepts: [], chapters: [],
          evidence: Array.isArray(evidence) ? evidence.filter((item) => item && (item.page != null || item.text)) : [],
          why: [link.explanation || 'An explicit document link recorded in this library.'],
          origin: link.source === 'manual' ? 'user' : 'derived',
          confidence: clamp01(link.confidence != null ? link.confidence : 0.7),
          status: link.source === 'manual' ? 'confirmed' : 'unverified'
        });
      }
    }

    // 4. Metadata relationships: same author or subject, only when real values exist.
    if (table('books') && source.kind === 'book') {
      const row = all('SELECT author, subject, category FROM books WHERE id = ?', Number(source.ref) || source.ref)[0];
      if (row) {
        for (const [field, kind] of [['author', 'same-author'], ['subject', 'same-subject'], ['category', 'same-category']]) {
          const value = row[field];
          if (!value || typeof value !== 'string' || !value.trim()) continue;
          const matches = all(`SELECT id, title FROM books WHERE ${field} = ? AND id <> ? LIMIT 20`, value, Number(source.ref) || source.ref);
          for (const match of matches) {
            add({
              targetId: nodeId('book', match.id), title: match.title || `Book ${match.id}`,
              kind, concepts: [], chapters: [],
              evidence: [{ field, value, basis: 'metadata' }],
              why: [`Both records carry ${field} "${value}".`],
              origin: 'metadata', confidence: CONFIDENCE.metadata || 0.8, status: 'verified-metadata'
            });
          }
        }
      }
    }

    // 5. Citation edges from research (bibliographic facts).
    if (table('research_edges')) {
      const key = nodeId('book', source.ref);
      const edges = all(`SELECT from_key, to_key, kind, strength, evidence FROM research_edges
        WHERE from_key = ? OR to_key = ? LIMIT 100`, key, key);
      for (const edge of edges) {
        const other = edge.from_key === key ? edge.to_key : edge.from_key;
        if (!other) continue;
        let evidence = [];
        try { evidence = JSON.parse(edge.evidence || '[]'); } catch { evidence = []; }
        add({
          targetId: other, title: labelFor(other), kind: edge.kind || 'cites',
          concepts: [], chapters: [], evidence: Array.isArray(evidence) ? evidence : [],
          why: ['A bibliographic citation edge exists in the research catalogue.'],
          origin: 'citation', confidence: clamp01(edge.strength != null ? edge.strength : CONFIDENCE.citation),
          status: 'verified-citation'
        });
      }
    }

    const connections = [...byTarget.values()]
      .map((entry) => ({
        ...entry,
        why: entry.evidence.length ? entry.why
          : [...entry.why, 'No verbatim evidence was located in indexed text; this is a metadata-level association only.'],
        caveat
      }))
      .sort((a, b) => b.confidence - a.confidence || a.targetId.localeCompare(b.targetId))
      .slice(0, options.limit ? Math.max(1, Math.min(limit, Number(options.limit))) : limit);

    if (store && typeof store.upsertEdge === 'function') {
      for (const connection of connections) {
        try {
          store.upsertEdge({
            fromId: source.id, toId: connection.targetId, kind: connection.kind,
            origin: connection.origin, confidence: connection.confidence,
            explanation: connection.why.join(' '), evidence: connection.evidence,
            status: connection.status
          });
        } catch (err) { log && log(`[kintel] connection persist failed: ${err && err.message ? err.message : err}`); }
      }
    }

    return { ok: true, source, connections, caveat, counts: { connections: connections.length } };
  }

  function findRelated(ref, options = {}) {
    return connected(ref, { ...options, limit: options.limit || limit });
  }

  return { connected, findRelated };
}

module.exports = { createConnections };
