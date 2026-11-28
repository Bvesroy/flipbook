'use strict';

// Batch 4 "Book Intelligence" read-side query helpers.
//
// Design rules enforced here:
//   * every value that came from a caller is bound as a parameter, never
//     concatenated into SQL;
//   * FTS5 MATCH expressions are built from sanitised, individually quoted
//     tokens so user text can never be interpreted as FTS syntax;
//   * full-text search degrades to a parameterised LIKE scan when FTS5 is
//     unavailable, when MATCH throws, or when the FTS index is empty;
//   * JSON is decoded in JavaScript, never with SQL json functions;
//   * all returned values are plain, JSON-serializable objects.

const C = require('./contracts');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const FTS_OPERATORS = new Set(['AND', 'OR', 'NOT', 'NEAR']);

// Keys whose values may legitimately contain concept names. Other object keys
// (summaries, descriptions, raw text) are deliberately ignored.
const NEST_KEYS = [
  'concepts', 'conceptsJson', 'topConcepts', 'keyConcepts', 'mainConcepts',
  'topics', 'themes', 'keywords', 'terms', 'tags', 'subjects', 'entities',
  'signals', 'ideas', 'patterns', 'items', 'values', 'nodes', 'children'
];
const LABEL_KEYS = ['concept', 'label', 'name', 'term', 'title', 'key', 'topic', 'value'];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function clampLimit(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(v)));
}

function tokenize(input) {
  if (input == null) return [];
  const value = typeof input === 'string'
    ? input
    : (typeof input === 'number' && Number.isFinite(input) ? String(input) : '');
  if (!value) return [];
  return (value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ')
    .match(/[\p{L}\p{N}]+/gu) || []);
}

function operatorFrom(filters) {
  const raw = filters && typeof filters === 'object'
    ? (filters.operator || filters.mode)
    : null;
  return String(raw == null ? '' : raw).toUpperCase() === 'OR' ? 'OR' : 'AND';
}

// Build a safe FTS5 MATCH expression. Every token is emitted as a double-quoted
// phrase; FTS operators, column filters and punctuation from the user are
// stripped before quoting, so the result can only ever be a chain of literal
// phrases joined by a fixed AND/OR chosen by the caller (not by the text).
function buildFtsQuery(query, options = {}) {
  const op = operatorFrom(options) === 'OR' ? 'OR' : 'AND';
  const terms = tokenize(query).filter((t) => !FTS_OPERATORS.has(t.toUpperCase()));
  if (!terms.length) return '';
  return terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(` ${op} `);
}

function intOrNull(value, min = 1) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const i = Math.trunc(n);
  return i >= min ? i : null;
}

function cleanString(value, maxLength = 64) {
  if (value == null) return null;
  const s = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return null;
  return s.slice(0, maxLength);
}

// Normalise, validate and bound every supported filter. Strings stay strings;
// safety comes from parameter binding at query time, never from SQL escaping.
function parseFilters(filters = {}) {
  const f = filters && typeof filters === 'object' ? filters : {};
  let from = intOrNull(f.from, 0);
  let to = intOrNull(f.to, 0);
  if (from != null && to != null && from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  return {
    bookId: intOrNull(f.bookId, 1),
    nodeId: intOrNull(f.nodeId, 1),
    page: intOrNull(f.page, 0),
    kind: cleanString(f.kind, 64),
    limit: clampLimit(f.limit),
    from,
    to
  };
}

// ---------------------------------------------------------------------------
// Concept decoding (JSON parsed in JS only)
// ---------------------------------------------------------------------------

function looksLikeConcept(value) {
  if (typeof value !== 'string') return false;
  const s = value.replace(/\s+/g, ' ').trim();
  return s.length > 0 && s.length <= 120 && !/[\r\n]/.test(s) && s.split(' ').length <= 10;
}

function normaliseConcept(value) {
  if (!looksLikeConcept(value)) return null;
  return value.replace(/\s+/g, ' ').trim();
}

function confidenceOf(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? C.clamp01(n) : fallback;
}

function walkConcepts(value, base, out, depth = 0) {
  if (value == null || depth > 5) return;
  if (typeof value === 'string') {
    const concept = normaliseConcept(value);
    if (concept) out.push({ concept, confidence: base });
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walkConcepts(item, base, out, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;

  let label = null;
  for (const key of LABEL_KEYS) {
    if (typeof value[key] === 'string') {
      label = normaliseConcept(value[key]);
      if (label) break;
    }
  }
  if (label) {
    const explicit = value.confidence != null ? value.confidence
      : (value.weight != null ? value.weight : value.score);
    out.push({ concept: label, confidence: confidenceOf(explicit, base) });
    for (const key of NEST_KEYS) {
      if (value[key] != null && value[key] !== label) walkConcepts(value[key], base, out, depth + 1);
    }
    return;
  }

  const entries = Object.entries(value);
  // Plain map form: { "thrust": 0.8, "nozzle": 0.6 }
  if (entries.length && entries.every(([, v]) => v == null || typeof v === 'number'
      || (typeof v === 'string' && looksLikeConcept(v)))) {
    for (const [key, v] of entries) {
      const concept = normaliseConcept(key);
      if (!concept) continue;
      out.push({ concept, confidence: typeof v === 'number' ? confidenceOf(v, base) : base });
    }
    return;
  }
  for (const key of NEST_KEYS) {
    if (value[key] != null) walkConcepts(value[key], base, out, depth + 1);
  }
}

function collectConcepts(jsonText, base, out) {
  walkConcepts(C.json(jsonText, null), base, out, 0);
}

function conceptList(jsonText) {
  const out = [];
  collectConcepts(jsonText, C.CONFIDENCE.extract, out);
  return out.map((entry) => entry.concept);
}

function aggregateConcepts(entries) {
  const byKey = new Map();
  for (const entry of entries) {
    const key = entry.concept.toLowerCase();
    let current = byKey.get(key);
    if (!current) {
      current = { concept: entry.concept, count: 0, total: 0 };
      byKey.set(key, current);
    }
    current.count += 1;
    current.total += C.clamp01(entry.confidence);
  }
  return [...byKey.values()]
    .map((entry) => ({
      concept: entry.concept,
      count: entry.count,
      confidence: C.clamp01(entry.total / entry.count)
    }))
    .sort((a, b) => b.count - a.count
      || b.confidence - a.confidence
      || a.concept.localeCompare(b.concept))
    .slice(0, MAX_LIMIT);
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

function createBookIntelQueries({ store } = {}) {
  if (!store || !store.db || typeof store.stmt !== 'function') {
    throw new Error('createBookIntelQueries needs store');
  }
  const stmt = store.stmt;

  function tableExists(name) {
    try {
      return !!stmt("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(String(name));
    } catch (_) {
      return false;
    }
  }

  function hasFts() {
    return tableExists('bi_passages_fts');
  }

  function whereFor(f) {
    const where = [];
    const params = [];
    if (f.bookId != null) { where.push('d.book_id = ?'); params.push(f.bookId); }
    if (f.nodeId != null) { where.push('p.node_id = ?'); params.push(f.nodeId); }
    if (f.page != null) { where.push('p.page = ?'); params.push(f.page); }
    if (f.from != null) { where.push('p.page >= ?'); params.push(f.from); }
    if (f.to != null) { where.push('p.page <= ?'); params.push(f.to); }
    if (f.kind != null) { where.push('p.kind = ? COLLATE NOCASE'); params.push(f.kind); }
    return { where, params };
  }

  // The app's `books` table is optional in unit tests that create only the
  // Batch 4 kernel schema. Keep that join conditional; all SQL text is static.
  function passageColumns(withBooks, withScore) {
    const title = withBooks ? 'b.title' : 'NULL';
    const path = withBooks ? 'b.path' : 'NULL';
    const score = withScore ? '-bm25(bi_passages_fts)' : '0';
    return `p.id AS passageId,
      COALESCE(d.book_id, p.document_id) AS bookId,
      ${title} AS bookTitle,
      ${path} AS bookPath,
      d.metadata_json AS metadataJson,
      COALESCE(n.id, p.node_id) AS nodeId,
      COALESCE(n.title, (SELECT s.title FROM bi_structure_nodes s
        WHERE s.document_id = p.document_id AND s.kind = 'chapter'
          AND p.page BETWEEN s.page_start AND s.page_end
        ORDER BY s.page_start DESC, s.id ASC LIMIT 1)) AS chapter,
      p.page AS page,
      p.text AS text,
      p.kind AS kind,
      p.confidence AS confidence,
      ${score} AS score`;
  }

  function mapPassage(row) {
    const metadata = C.json(row.metadataJson, {});
    return {
      passageId: Number(row.passageId),
      bookId: Number(row.bookId),
      bookTitle: row.bookTitle || metadata.title || null,
      chapter: row.chapter || null,
      nodeId: row.nodeId == null ? null : Number(row.nodeId),
      page: row.page == null ? null : Number(row.page),
      text: String(row.text == null ? '' : row.text),
      score: Number(row.score) || 0
    };
  }

  function ftsSql(f, operator) {
    const withBooks = tableExists('books');
    const bookJoin = withBooks ? 'LEFT JOIN books b ON b.id = d.book_id' : '';
    const { where, params } = whereFor(f);
    const sql = `SELECT ${passageColumns(withBooks, true)}
      FROM bi_passages_fts
      JOIN bi_passages p ON p.id = bi_passages_fts.rowid
      LEFT JOIN bi_documents d ON d.id = p.document_id
      ${bookJoin}
      LEFT JOIN bi_structure_nodes n ON n.id = p.node_id
      WHERE bi_passages_fts MATCH ?${where.length ? ` AND ${where.join(' AND ')}` : ''}
      ORDER BY bm25(bi_passages_fts) ASC, p.id ASC
      LIMIT ?`;
    return { sql, params: [operator, ...params, f.limit] };
  }

  function fallbackSql(f, terms, operator) {
    const withBooks = tableExists('books');
    const bookJoin = withBooks ? 'LEFT JOIN books b ON b.id = d.book_id' : '';
    const { where, params } = whereFor(f);
    // Escape LIKE metacharacters in every user token; wildcards are added by
    // us only. `ESCAPE '\'` makes the backslash literal unambiguous.
    const likes = [];
    const likeParams = [];
    for (const term of terms) {
      const safe = term.replace(/[\\%_]/g, '\\$&');
      likes.push(`p.text LIKE ? ESCAPE '\\'`);
      likeParams.push(`%${safe}%`);
    }
    const predicate = likes.length ? `(${likes.join(` ${operator} `)})` : '1 = 1';
    const sql = `SELECT ${passageColumns(withBooks, false)}
      FROM bi_passages p
      LEFT JOIN bi_documents d ON d.id = p.document_id
      ${bookJoin}
      LEFT JOIN bi_structure_nodes n ON n.id = p.node_id
      WHERE ${predicate}${where.length ? ` AND ${where.join(' AND ')}` : ''}
      ORDER BY p.page ASC, p.id ASC
      LIMIT ?`;
    return { sql, params: [...likeParams, ...params, f.limit] };
  }

  function searchFallback(query, filters) {
    const terms = tokenize(query).filter((t) => !FTS_OPERATORS.has(t.toUpperCase()));
    if (!terms.length) return [];
    try {
      const f = parseFilters(filters);
      const { sql, params } = fallbackSql(f, terms, operatorFrom(filters));
      return stmt(sql).all(...params).map(mapPassage);
    } catch (_) {
      return [];
    }
  }

  function searchPassages(query, filters) {
    const terms = tokenize(query).filter((t) => !FTS_OPERATORS.has(t.toUpperCase()));
    if (!terms.length) return [];
    const f = parseFilters(filters);
    const match = buildFtsQuery(query, { operator: operatorFrom(filters) });
    if (!match || !hasFts()) return searchFallback(query, filters);
    try {
      const { sql, params } = ftsSql(f, match);
      const rows = stmt(sql).all(...params);
      // An external-content FTS index may exist while still being empty (no
      // triggers / indexing job yet). Fall back so search still works.
      if (!rows.length) return searchFallback(query, filters);
      return rows.map(mapPassage);
    } catch (_) {
      return searchFallback(query, filters);
    }
  }

  function documentIds(bookId) {
    const id = intOrNull(bookId, 1);
    if (id == null) return [];
    let rows = [];
    try {
      rows = stmt('SELECT id FROM bi_documents WHERE book_id = ?').all(id) || [];
    } catch (_) { /* keep direct-id fallback below */ }
    const ids = rows.map((row) => Number(row.id)).filter((n) => Number.isFinite(n));
    // Some callers pass a document id directly; tolerate it without duplicating.
    if (!ids.includes(id)) ids.push(id);
    return ids;
  }

  function inList(ids) {
    return ids.map(() => '?').join(',');
  }

  function topConcepts(bookId) {
    const ids = documentIds(bookId);
    if (!ids.length) return [];
    const list = inList(ids);
    const entries = [];
    try {
      const passages = stmt(`SELECT concepts_json FROM bi_passages WHERE document_id IN (${list})`).all(...ids);
      const nodes = stmt(`SELECT concepts_json FROM bi_structure_nodes WHERE document_id IN (${list})`).all(...ids);
      const dna = stmt(`SELECT extracted_json, interpreted_json, corrections_json
        FROM bi_book_dna WHERE document_id IN (${list})`).all(...ids);
      for (const row of passages || []) collectConcepts(row.concepts_json, C.CONFIDENCE.extract, entries);
      for (const row of nodes || []) collectConcepts(row.concepts_json, C.CONFIDENCE.extract, entries);
      for (const row of dna || []) {
        collectConcepts(row.extracted_json, C.CONFIDENCE.api, entries);
        collectConcepts(row.interpreted_json, C.CONFIDENCE.inferred, entries);
        collectConcepts(row.corrections_json, C.CONFIDENCE.user, entries);
      }
    } catch (_) {
      return [];
    }
    return aggregateConcepts(entries);
  }

  function navigationFor(bookId, page, ids) {
    const withBooks = bookId != null && tableExists('books');
    let book = null;
    if (withBooks) {
      try {
        book = stmt('SELECT id, title, path, page_count, format FROM books WHERE id = ?').get(bookId);
      } catch (_) { book = null; }
    }
    let doc = null;
    if (ids.length) {
      try {
        doc = stmt(`SELECT id, book_id, metadata_json FROM bi_documents
          WHERE id IN (${inList(ids)}) ORDER BY id ASC LIMIT 1`).get(...ids);
      } catch (_) { doc = null; }
    }
    const metadata = C.json(doc ? doc.metadata_json : null, {});
    const title = (book && book.title) || metadata.title || null;
    const path = (book && book.path) || null;
    const pageCount = (book && book.page_count) || metadata.pageCount || null;
    let chapterNode = null;
    if (ids.length && page != null) {
      try {
        chapterNode = stmt(`SELECT id, title, kind, page_start, page_end
          FROM bi_structure_nodes
          WHERE document_id IN (${inList(ids)})
            AND (page_start IS NULL OR page_start <= ?)
            AND (page_end IS NULL OR page_end >= ?)
          ORDER BY level ASC, page_start DESC, id ASC LIMIT 1`).get(...ids, page, page);
      } catch (_) { chapterNode = null; }
    }
    return {
      bookId,
      documentId: doc ? Number(doc.id) : null,
      page,
      title,
      path,
      pageCount: pageCount == null ? null : Number(pageCount),
      format: (book && book.format) || 'pdf',
      nodeId: chapterNode ? Number(chapterNode.id) : null,
      chapter: chapterNode ? chapterNode.title || null : null,
      prevPage: page != null && page > 1 ? page - 1 : null,
      nextPage: page != null && pageCount != null && page < Number(pageCount) ? page + 1 : null,
      // Payload for the "open original page" feature.
      open: { bookId, page, path }
    };
  }

  function pageContext(bookId, page) {
    const id = intOrNull(bookId, 1);
    const pg = intOrNull(page, 0);
    const ids = documentIds(id);
    const result = {
      bookId: id,
      page: pg,
      passages: [],
      figures: [],
      equations: [],
      citations: [],
      navigation: navigationFor(id, pg, ids)
    };
    if (!ids.length || pg == null) return result;
    const list = inList(ids);
    try {
      result.passages = (stmt(`SELECT id, node_id, kind, page, text, concepts_json, confidence
        FROM bi_passages WHERE document_id IN (${list}) AND page = ?
        ORDER BY id ASC LIMIT 200`).all(...ids, pg) || []).map((row) => ({
        passageId: Number(row.id),
        nodeId: row.node_id == null ? null : Number(row.node_id),
        kind: row.kind,
        page: row.page == null ? null : Number(row.page),
        text: String(row.text == null ? '' : row.text),
        concepts: conceptList(row.concepts_json),
        confidence: C.clamp01(row.confidence)
      }));

      result.figures = (stmt(`SELECT id, page, node_id, kind, image_path, caption,
        nearby_text, ocr_text, table_json, concepts_json, confidence
        FROM bi_figures WHERE document_id IN (${list}) AND page = ?
        ORDER BY id ASC LIMIT 200`).all(...ids, pg) || []).map((row) => ({
        figureId: Number(row.id),
        nodeId: row.node_id == null ? null : Number(row.node_id),
        page: row.page == null ? null : Number(row.page),
        kind: row.kind,
        imagePath: row.image_path || null,
        caption: row.caption || null,
        nearbyText: row.nearby_text || null,
        ocrText: row.ocr_text || null,
        table: C.json(row.table_json, null),
        concepts: conceptList(row.concepts_json),
        confidence: C.clamp01(row.confidence)
      }));

      result.equations = (stmt(`SELECT id, page, node_id, kind, name, latex, mathml, plain,
        variables_json, constants_json, units_json, assumptions_json, context_text, confidence
        FROM bi_equations WHERE document_id IN (${list}) AND page = ?
        ORDER BY id ASC LIMIT 200`).all(...ids, pg) || []).map((row) => ({
        equationId: Number(row.id),
        nodeId: row.node_id == null ? null : Number(row.node_id),
        page: row.page == null ? null : Number(row.page),
        kind: row.kind,
        name: row.name || null,
        latex: row.latex || null,
        mathml: row.mathml || null,
        plain: row.plain || null,
        variables: C.json(row.variables_json, []),
        constants: C.json(row.constants_json, []),
        units: C.json(row.units_json, []),
        assumptions: C.json(row.assumptions_json, []),
        contextText: row.context_text || null,
        confidence: C.clamp01(row.confidence)
      }));

      result.citations = (stmt(`SELECT id, page, raw_text, target_type, target_title,
        authors_json, year, doi, url, venue, external_id, verified, match_confidence, resolved_json
        FROM bi_citations WHERE source_document_id IN (${list}) AND page = ?
        ORDER BY id ASC LIMIT 200`).all(...ids, pg) || []).map((row) => ({
        citationId: Number(row.id),
        page: row.page == null ? null : Number(row.page),
        rawText: row.raw_text || null,
        targetType: row.target_type,
        targetTitle: row.target_title || null,
        authors: C.json(row.authors_json, []),
        year: row.year == null ? null : Number(row.year),
        doi: row.doi || null,
        url: row.url || null,
        venue: row.venue || null,
        externalId: row.external_id || null,
        verified: !!row.verified,
        matchConfidence: C.clamp01(row.match_confidence),
        resolved: C.json(row.resolved_json, {})
      }));
    } catch (_) {
      /* Return whatever was collected so far; never throw into IPC. */
    }
    return result;
  }

  return {
    name: 'queries',
    searchPassages,
    searchFallback,
    topConcepts,
    pageContext
  };
}

module.exports = {
  createBookIntelQueries,
  buildFtsQuery,
  parseFilters,
  clampLimit
};
