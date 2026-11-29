'use strict';

// Feature 40 — Intelligent Book & Content Comparison.
//
// Additive backend module. It never requires another feature module at load
// time: sibling services are received through `services` (a Map or a plain
// object) and every read has a bounded SQL fallback against the shared store.
// The pure helpers at the bottom are exported for tests and do no I/O.

const C = require('./contracts');

const LIMITS = Object.freeze({
  PASSAGES: 160,          // per side
  PASSAGE_CHARS: 1600,    // per passage
  QUOTE_CHARS: 420,
  NODES: 200,
  EQUATIONS: 80,
  FIGURES: 80,
  SHINGLES: 3000,
  PHRASES: 20,
  ITEMS: 20,
  CONTRADICTIONS: 12,
  CANDIDATES: 10,         // per passage, from the inverted index
  PAIRS: 140,             // total scored passage pairs
  LIST: 100
});

const STOPWORDS = new Set((
  'a an the and or but if then than that this these those of in on at to for from by with without into onto over under ' +
  'is are was were be been being it its as not no nor so such we our you your they their he she his her i me my ' +
  'can could may might must shall should will would do does did done have has had here there which who whom whose ' +
  'about above after again against all also any because before below between both each few further how more most ' +
  'other some only own same too very just don now using used use given thus via'
).split(/\s+/));

// Only genuinely mutually exclusive attributes belong here. Notation terms
// (scalar/vector/matrix) are deliberately absent: a scalar form and a vector
// form of the same formula are not opposing claims.
const ANTONYM_PAIRS = Object.freeze([
  ['solid', 'liquid'], ['solid', 'vapor'], ['liquid', 'vapor'],
  ['hot', 'cold'], ['increase', 'decrease'], ['higher', 'lower'],
  ['more', 'less'], ['positive', 'negative'], ['true', 'false'],
  ['always', 'never'], ['all', 'none'], ['before', 'after'],
  ['constant', 'variable'], ['static', 'dynamic'], ['open', 'closed'],
  ['active', 'inactive'], ['required', 'optional'], ['possible', 'impossible'],
  ['present', 'absent'], ['equal', 'unequal'], ['accept', 'reject'],
  ['enable', 'disable'], ['rise', 'fall'], ['faster', 'slower'],
  ['stable', 'unstable'], ['safe', 'unsafe'], ['wet', 'dry']
]);

const NEG_RE = /\b(not|never|cannot|can't|isn't|aren't|doesn't|didn't|won't)\b/i;
const INEQUALITY_RE = /≠|!==?|\bnot\s+equal\b|\bunequal\b/i;
const NOTATION_RE = /\b(vector|scalar|matrix|tensor|notation|component|boldface)\b|\b(?:vector|scalar|matrix|component)\s+form\b/i;
const METHOD_RE = /\b(method|methods|methodology|approach|procedure|protocol|algorithm|experiment|experimental|setup|apparatus|dataset|sample|measurement|derivation|proof|implementation)\b/i;
const CONCLUSION_RE = /\b(conclusion|conclusions|therefore|thus|hence|in summary|we find|we conclude|results show|the results indicate|overall)\b/i;
const DEFINITION_RE = /\b(is defined as|is defined to be|means|refers to|is called|denotes|by definition)\b/i;

const CAVEAT_TEXT = Object.freeze({
  'extraction-dependent':
    'Differences are computed from retrieved passages, not from the rendered page. Reflowed text can appear changed, and text inside images is not read.',
  'no-extractable-text':
    'One side has no retrieved passages, so text comparison and change detection are unavailable for it.',
  'contradiction-requires-two-passages':
    'A contradiction is reported only when two explicit opposing passages were retrieved for the same subject under the same assumptions.'
});

/* ------------------------------------------------------------------ */
/* Pure text helpers                                                   */
/* ------------------------------------------------------------------ */

function str(v) {
  return v == null ? '' : String(v);
}

function parseJson(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try {
    const parsed = JSON.parse(v);
    return parsed == null ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function stringList(v) {
  if (Array.isArray(v)) return v.map(str).map((s) => s.trim()).filter(Boolean);
  if (v && typeof v === 'object') return Object.keys(v).map(str).filter(Boolean);
  const s = str(v).trim();
  if (!s) return [];
  if (s.startsWith('[')) {
    const parsed = parseJson(s, null);
    if (Array.isArray(parsed)) return stringList(parsed);
  }
  return s.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
}

function normalizeText(s) {
  return str(s)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/≠/g, ' notequal ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stem(w) {
  const s = str(w);
  if (s.length > 4 && s.endsWith('ies')) return s.slice(0, -3) + 'y';
  if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) return s.slice(0, -1);
  return s;
}

function contentTokens(s) {
  const out = [];
  for (const raw of normalizeText(s).split(' ')) {
    if (!raw || STOPWORDS.has(raw)) continue;
    const w = stem(raw);
    if (w && !STOPWORDS.has(w)) out.push(w);
  }
  return out;
}

function tokenSet(s) {
  return new Set(contentTokens(s));
}

function jaccard(a, b) {
  if (!a || !b || !a.size || !b.size) return 0;
  let inter = 0;
  const smaller = a.size <= b.size ? a : b;
  const larger = smaller === a ? b : a;
  for (const w of smaller) if (larger.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

function round(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000 : 0;
}

function excerpt(s, max = 220) {
  const t = str(s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function firstNonEmpty(...values) {
  for (const v of values) {
    if (v == null) continue;
    const s = str(v).trim();
    if (s) return s;
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* Contradiction discipline                                            */
/* ------------------------------------------------------------------ */

function detectOpposition(rawA, rawB) {
  const A = tokenSet(rawA);
  const B = tokenSet(rawB);
  const pairs = [];
  const wordsA = new Set();
  const wordsB = new Set();
  for (const [x, y] of ANTONYM_PAIRS) {
    if (A.has(x) && B.has(y)) {
      pairs.push([x, y]); wordsA.add(x); wordsB.add(y);
    } else if (A.has(y) && B.has(x)) {
      pairs.push([y, x]); wordsA.add(y); wordsB.add(x);
    }
  }
  const inequalityA = INEQUALITY_RE.test(rawA);
  const inequalityB = INEQUALITY_RE.test(rawB);
  const inequality = inequalityA !== inequalityB;
  const negA = NEG_RE.test(rawA);
  const negB = NEG_RE.test(rawB);
  const negOpposition = negA !== negB && jaccard(A, B) >= 0.3;
  return {
    any: pairs.length > 0 || inequality || negOpposition,
    pairs, inequality, negOpposition, wordsA, wordsB
  };
}

function qualifierInfo(metaA, metaB, rawA, rawB) {
  const a = metaA && typeof metaA === 'object' ? metaA : {};
  const b = metaB && typeof metaB === 'object' ? metaB : {};
  const dateA = firstNonEmpty(a.publishedAt, a.year, a.date, a.edition, a.publicationYear);
  const dateB = firstNonEmpty(b.publishedAt, b.year, b.date, b.edition, b.publicationYear);
  const editionDiff = !!dateA && !!dateB && dateA !== dateB;
  const asmA = stringList(a.assumptions).map(stem).sort();
  const asmB = stringList(b.assumptions).map(stem).sort();
  const assumptionsDiff = !!asmA.length && !!asmB.length && asmA.join('|') !== asmB.join('|');
  const contextA = firstNonEmpty(a.context, a.section, a.nodeTitle);
  const contextB = firstNonEmpty(b.context, b.section, b.nodeTitle);
  const contextDiff = !!contextA && !!contextB && contextA !== contextB;
  const notation = NOTATION_RE.test(rawA) || NOTATION_RE.test(rawB) || !!firstNonEmpty(str(a.notation), str(b.notation));
  return {
    editionDiff, assumptionsDiff, contextDiff, notation,
    explained: editionDiff || assumptionsDiff || contextDiff
  };
}

/**
 * 0..1. High ONLY for mutually exclusive claims about the same subject under
 * the same assumptions. Notation, edition/date, context and assumption
 * differences are explicitly downgraded — they are not contradictions.
 */
function contradictionScore(a, b, metaA = {}, metaB = {}) {
  const rawA = str(a);
  const rawB = str(b);
  if (!rawA.trim() || !rawB.trim()) return 0;

  const opposition = detectOpposition(rawA, rawB);
  const qualifiers = qualifierInfo(metaA, metaB, rawA, rawB);
  const A = tokenSet(rawA);
  const B = tokenSet(rawB);
  const lexical = jaccard(A, B);

  if (!opposition.any) {
    // Lexical divergence is a difference, never a contradiction by itself.
    if (qualifiers.explained || qualifiers.notation) return 0.04;
    return round(Math.min(0.22, 0.05 + 0.15 * (1 - lexical)));
  }

  // Opposing words across editions, contexts or assumption sets describe a
  // changed premise, not two incompatible claims under one premise.
  if (qualifiers.explained) return 0.2;

  const frameA = new Set([...A].filter((w) => !opposition.wordsA.has(w)));
  const frameB = new Set([...B].filter((w) => !opposition.wordsB.has(w)));
  const frameJac = jaccard(frameA, frameB);
  const shortPair = A.size <= 3 || B.size <= 3; // bare antonym pair, implicit subject
  if (!shortPair && frameJac < 0.12) return 0.18;

  let score = 0.6
    + 0.2 * Math.min(1, (shortPair ? 0.5 : frameJac) / 0.5)
    + 0.1 * Math.min(1, opposition.pairs.length)
    + (opposition.inequality ? 0.05 : 0)
    + (opposition.negOpposition ? 0.05 : 0);
  if (qualifiers.notation) score -= 0.1;
  return round(Math.min(0.96, score));
}

function quoteOf(value) {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  return firstNonEmpty(value.quote, value.text, value.passage, value.statement, value.value);
}

/**
 * Classify a candidate difference. Never labels a contradiction unless BOTH
 * explicit opposing passages are present AND the score clears the threshold.
 */
function classifyDifference(diff) {
  const d = diff && typeof diff === 'object' ? diff : {};
  const aQuote = quoteOf(d.aQuote) || quoteOf(d.quoteA) || quoteOf(d.textA) ||
    quoteOf(d.passageA) || quoteOf(d.leftQuote) || quoteOf(d.a) || quoteOf(d.sourceA);
  const bQuote = quoteOf(d.bQuote) || quoteOf(d.quoteB) || quoteOf(d.textB) ||
    quoteOf(d.passageB) || quoteOf(d.rightQuote) || quoteOf(d.b) || quoteOf(d.sourceB);
  const metaA = d.metaA || (d.a && d.a.meta) || d.aMeta || {};
  const metaB = d.metaB || (d.b && d.b.meta) || d.bMeta || {};
  const base = { aQuote, bQuote, metaA, metaB };

  if (!aQuote || !bQuote) {
    return {
      ...base,
      type: 'difference', kind: 'unverified-difference',
      contradiction: false, isContradiction: false,
      score: 0, confidence: 0,
      reasons: ['requires-two-explicit-passages']
    };
  }

  const score = contradictionScore(aQuote, bQuote, metaA, metaB);
  const opposition = detectOpposition(aQuote, bQuote);
  const isContradiction = score >= 0.6 && opposition.any && !qualifierInfo(metaA, metaB, aQuote, bQuote).explained;
  const reasons = isContradiction
    ? (opposition.pairs.length ? ['opposing-terms', 'shared-subject'] : ['negation-asymmetry', 'shared-subject'])
    : [!opposition.any ? 'no-opposing-terms' : 'not-under-same-assumptions'];

  return {
    ...base,
    type: isContradiction ? 'contradiction' : 'difference',
    kind: isContradiction ? 'contradiction' : 'context-difference',
    contradiction: isContradiction,
    isContradiction,
    score,
    confidence: score,
    reasons
  };
}

/**
 * Pure pairwise passage comparison. Returns term overlap plus a discipline-
 * checked contradiction verdict. No database or renderer access.
 */
function comparePassages(textA, textB, metaA = {}, metaB = {}) {
  const A = tokenSet(textA);
  const B = tokenSet(textB);
  const shared = [...A].filter((w) => B.has(w)).sort();
  const onlyA = [...A].filter((w) => !B.has(w)).sort();
  const onlyB = [...B].filter((w) => !A.has(w)).sort();
  const score = contradictionScore(textA, textB, metaA, metaB);
  const verdict = classifyDifference({ aQuote: textA, bQuote: textB, metaA, metaB });
  const caveats = [];
  if (!str(textA).trim() || !str(textB).trim()) caveats.push('no-extractable-text');
  caveats.push('contradiction-requires-two-passages');

  const differences = [];
  if (onlyA.length) differences.push({ kind: 'unique-to-a', text: onlyA.slice(0, 24).join(', '), terms: onlyA.slice(0, 24) });
  if (onlyB.length) differences.push({ kind: 'unique-to-b', text: onlyB.slice(0, 24).join(', '), terms: onlyB.slice(0, 24) });
  if (verdict.contradiction) {
    differences.push({ kind: 'contradiction', text: `${excerpt(textA)} ↔ ${excerpt(textB)}`, aQuote: textA, bQuote: textB, classification: verdict });
  }

  return {
    similarity: round(jaccard(A, B)),
    identical: !!str(textA).trim() && normalizeText(textA) === normalizeText(textB),
    sharedTerms: shared.slice(0, 40),
    aOnlyTerms: onlyA.slice(0, 40),
    bOnlyTerms: onlyB.slice(0, 40),
    differences,
    contradictionScore: score,
    contradiction: verdict.contradiction,
    verdict,
    contradictions: verdict.contradiction ? [verdict] : [],
    caveats
  };
}

/* ------------------------------------------------------------------ */
/* Service factory                                                     */
/* ------------------------------------------------------------------ */

function ensureCompareSchema(db) {
  if (!db || typeof db.exec !== 'function') return;
  // Identical to kernel schema.js: additive no-op when the kernel already
  // created the table, and safe in a minimal test database.
  db.exec(`
    CREATE TABLE IF NOT EXISTS bi_comparisons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'books',
      document_a INTEGER NOT NULL,
      document_b INTEGER NOT NULL,
      node_a INTEGER,
      node_b INTEGER,
      result_json TEXT NOT NULL DEFAULT '{}',
      saved_to_notebook INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function createCompareService({ store, jobs, text, events = () => {}, services } = {}) {
  if (!store || !store.db) throw new Error('compare needs store with db');
  const db = store.db;
  try { ensureCompareSchema(db); } catch (_) { /* read-only db: reads still work */ }

  const stmt = typeof store.stmt === 'function'
    ? store.stmt.bind(store)
    : (sql) => db.prepare(sql);
  const nowIso = () => (typeof store.nowIso === 'function' ? store.nowIso() : C.nowIso());
  const emit = (name, payload) => {
    try { if (typeof events === 'function') events(name, payload); } catch (_) { /* logging never breaks a compare */ }
  };

  function safeAll(sql, params = []) {
    try { return stmt(sql).all(...params) || []; } catch (_) { return []; }
  }

  function service(name) {
    if (!services) return null;
    if (typeof services.get === 'function') return services.get(name) || null; // kernel Map
    return services[name] || null;
  }

  function invokeService(s, methods, args) {
    if (!s) return null;
    for (const method of methods) {
      if (typeof s[method] !== 'function') continue;
      try {
        const out = s[method](...args);
        if (out && typeof out.then === 'function') continue; // run() stays synchronous
        if (out != null) return out;
      } catch (_) { /* fall through to the next method / SQL */ }
    }
    return null;
  }

  function unwrapArray(value, keys) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object') return [];
    if (value.ok === false) return [];
    if (Array.isArray(value.data)) return value.data;
    for (const key of keys) {
      if (Array.isArray(value[key])) return value[key];
      if (value.data && Array.isArray(value.data[key])) return value.data[key];
    }
    return [];
  }

  function resolveDocument(ref) {
    const bookId = ref && typeof ref === 'object'
      ? Number(firstNonEmpty(ref.bookId, ref.book_id, ref.id, ref.documentId, ref.document_id))
      : Number(ref);
    const docId = ref && typeof ref === 'object'
      ? Number(firstNonEmpty(ref.documentId, ref.document_id, ref.id, ref.bookId, ref.book_id))
      : Number(ref);
    let row = null;
    if (Number.isFinite(bookId)) row = safeAll('SELECT * FROM bi_documents WHERE book_id = ?', [bookId])[0] || null;
    if (!row && Number.isFinite(docId) && docId !== bookId) {
      row = safeAll('SELECT * FROM bi_documents WHERE id = ?', [docId])[0] || null;
    }
    const meta = parseJson(row && row.metadata_json, {});
    const overrides = parseJson(row && row.user_overrides_json, {});
    const merged = { ...meta, ...overrides };
    return {
      id: row ? Number(row.id) : (Number.isFinite(docId) ? docId : null),
      bookId: row ? Number(row.book_id) : (Number.isFinite(bookId) ? bookId : null),
      title: firstNonEmpty(merged.title, merged.name) || 'Untitled',
      author: firstNonEmpty(merged.author, merged.authors),
      year: firstNonEmpty(merged.year, merged.publishedAt ? String(merged.publishedAt).slice(0, 4) : ''),
      publishedAt: firstNonEmpty(merged.publishedAt, merged.date),
      edition: firstNonEmpty(merged.edition),
      publisher: firstNonEmpty(merged.publisher),
      format: firstNonEmpty(merged.format, row && row.doc_type) || 'pdf',
      pageCount: Number(merged.pageCount || (row && row.page_count) || 0) || 0,
      sizeBytes: Number(merged.sizeBytes || 0) || 0,
      language: firstNonEmpty(row && row.language),
      assumptions: stringList(merged.assumptions)
    };
  }

  function descendantIds(rootId, nodes) {
    const byParent = new Map();
    for (const n of nodes) {
      const p = n.parentId == null ? null : Number(n.parentId);
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(Number(n.id));
    }
    const out = [Number(rootId)];
    const queue = [Number(rootId)];
    const seen = new Set(out);
    while (queue.length && out.length < LIMITS.NODES) {
      const id = queue.shift();
      for (const child of byParent.get(id) || []) {
        if (seen.has(child)) continue;
        seen.add(child);
        out.push(child);
        queue.push(child);
      }
    }
    return out;
  }

  function normalizeNodes(rows) {
    return rows.slice(0, LIMITS.NODES).map((r) => ({
      id: r.id == null ? null : Number(r.id),
      parentId: r.parent_id == null && r.parentId == null ? null : Number(r.parent_id != null ? r.parent_id : r.parentId),
      kind: str(r.kind || 'section'),
      title: str(r.title || ''),
      level: Number(r.level || 0) || 0,
      pageStart: r.page_start == null ? (r.pageStart == null ? null : Number(r.pageStart)) : Number(r.page_start),
      pageEnd: r.page_end == null ? (r.pageEnd == null ? null : Number(r.pageEnd)) : Number(r.page_end),
      summary: str(r.summary || ''),
      concepts: stringList(r.concepts_json != null ? r.concepts_json : r.concepts)
    })).filter((n) => n.id != null);
  }

  function normalizePassages(rows, doc) {
    return rows.slice(0, LIMITS.PASSAGES).map((r) => {
      const text = firstNonEmpty(r.text, r.body, r.content, r.quote, r.plain).slice(0, LIMITS.PASSAGE_CHARS);
      if (!text) return null;
      const node = doc.nodes.find((n) => n.id === Number(r.node_id != null ? r.node_id : r.nodeId));
      return {
        id: r.id == null ? null : Number(r.id),
        nodeId: r.node_id == null ? (r.nodeId == null ? null : Number(r.nodeId)) : Number(r.node_id),
        nodeTitle: node ? node.title : '',
        page: r.page == null ? null : Number(r.page),
        kind: str(r.kind || 'paragraph'),
        text,
        concepts: stringList(r.concepts_json != null ? r.concepts_json : r.concepts),
        confidence: Number(r.confidence || 0) || 0
      };
    }).filter(Boolean);
  }

  function collectSide(doc, nodeId, mode) {
    const side = { doc, passages: [], nodes: [], equations: [], figures: [], dna: {}, caveats: [] };
    if (doc.id == null && doc.bookId == null) {
      side.caveats.push('no-document');
      return side;
    }
    const docId = doc.id;
    const bookId = doc.bookId;

    // Structure nodes (also supplies chapter/section navigation data).
    let nodeRows = invokeService(service('structure'), ['tree', 'list', 'get'], [bookId, nodeId], null);
    nodeRows = unwrapArray(nodeRows, ['nodes', 'items', 'children', 'results']);
    if (!nodeRows.length) {
      nodeRows = safeAll(
        'SELECT id, parent_id, kind, title, page_start, page_end, order_index, level, summary, concepts_json FROM bi_structure_nodes WHERE document_id = ? ORDER BY order_index, id LIMIT ?',
        [docId, LIMITS.NODES]
      );
    }
    side.nodes = normalizeNodes(nodeRows);
    doc.nodes = side.nodes;

    let nodeIds = [];
    if (nodeId != null) nodeIds = descendantIds(Number(nodeId), side.nodes);
    else if (mode === 'chapters') nodeIds = side.nodes.filter((n) => n.level <= 1).map((n) => n.id);

    // Passages.
    let passageRows = invokeService(service('passages'), ['search', 'list', 'get'], [
      '', { documentId: docId, bookId, nodeId: nodeId == null ? undefined : Number(nodeId), limit: LIMITS.PASSAGES }
    ], null);
    if (!unwrapArray(passageRows, ['passages', 'results', 'items']).length) {
      passageRows = invokeService(service('queries'), ['searchPassages', 'pageContext'], [
        '', { documentId: docId, bookId, nodeId: nodeId == null ? undefined : Number(nodeId), limit: LIMITS.PASSAGES }
      ], null);
    }
    passageRows = unwrapArray(passageRows, ['passages', 'results', 'items']);
    if (!passageRows.length) {
      if (nodeIds.length) {
        const marks = nodeIds.map(() => '?').join(',');
        passageRows = safeAll(
          `SELECT id, node_id, page, kind, text, concepts_json FROM bi_passages WHERE document_id = ? AND node_id IN (${marks}) ORDER BY page, id LIMIT ?`,
          [docId, ...nodeIds, LIMITS.PASSAGES]
        );
      } else {
        passageRows = safeAll(
          'SELECT id, node_id, page, kind, text, concepts_json FROM bi_passages WHERE document_id = ? ORDER BY page, id LIMIT ?',
          [docId, LIMITS.PASSAGES]
        );
      }
    }
    side.passages = normalizePassages(passageRows, doc);

    // Equations (used by 'equations' mode and assumption analysis).
    let eqRows = invokeService(service('equations'), ['list', 'search'], [
      { documentId: docId, bookId, nodeId: nodeId == null ? undefined : Number(nodeId), limit: LIMITS.EQUATIONS }
    ], null);
    eqRows = unwrapArray(eqRows, ['equations', 'results', 'items']);
    if (!eqRows.length) {
      eqRows = safeAll(
        'SELECT id, page, node_id, kind, name, latex, plain, variables_json, constants_json, units_json, assumptions_json, context_text FROM bi_equations WHERE document_id = ? ORDER BY page, id LIMIT ?',
        [docId, LIMITS.EQUATIONS]
      );
    }
    side.equations = eqRows.slice(0, LIMITS.EQUATIONS).map((r) => ({
      id: r.id == null ? null : Number(r.id),
      page: r.page == null ? null : Number(r.page),
      nodeId: r.node_id == null ? (r.nodeId == null ? null : Number(r.nodeId)) : Number(r.node_id),
      kind: str(r.kind || 'math'),
      name: str(r.name || ''),
      latex: str(r.latex || ''),
      plain: str(r.plain || ''),
      text: firstNonEmpty(r.plain, r.latex, r.name),
      variables: stringList(r.variables_json),
      constants: stringList(r.constants_json),
      units: stringList(r.units_json),
      assumptions: stringList(r.assumptions_json),
      context: str(r.context_text || '')
    })).filter((e) => e.text);

    // Figures / tables.
    let figRows = invokeService(service('figures'), ['list', 'search'], [
      { documentId: docId, bookId, nodeId: nodeId == null ? undefined : Number(nodeId), limit: LIMITS.FIGURES }
    ], null);
    figRows = unwrapArray(figRows, ['figures', 'results', 'items']);
    if (!figRows.length) {
      figRows = safeAll(
        'SELECT id, page, node_id, kind, caption, nearby_text, ocr_text, table_json FROM bi_figures WHERE document_id = ? ORDER BY page, id LIMIT ?',
        [docId, LIMITS.FIGURES]
      );
    }
    side.figures = figRows.slice(0, LIMITS.FIGURES).map((r) => {
      const table = parseJson(r.table_json, null);
      const tableText = Array.isArray(table) ? table.map((row) => str(row && (row.text || row.caption || row.value))).filter(Boolean).join(' ') : '';
      return {
        id: r.id == null ? null : Number(r.id),
        page: r.page == null ? null : Number(r.page),
        nodeId: r.node_id == null ? (r.nodeId == null ? null : Number(r.nodeId)) : Number(r.node_id),
        kind: str(r.kind || 'illustration'),
        caption: str(r.caption || ''),
        nearby: str(r.nearby_text || ''),
        ocr: str(r.ocr_text || ''),
        text: firstNonEmpty([str(r.caption || ''), str(r.nearby_text || ''), str(r.ocr_text || ''), tableText].filter(Boolean).join(' '))
      };
    }).filter((f) => f.text);

    // Book DNA (concepts, methods, conclusions). Never required.
    let dna = invokeService(service('dna'), ['get', 'explore'], [bookId], null);
    if (dna && dna.ok === true && dna.data) dna = dna.data;
    if (!dna || typeof dna !== 'object') {
      const row = safeAll('SELECT extracted_json, interpreted_json FROM bi_book_dna WHERE document_id = ? LIMIT 1', [docId])[0];
      dna = row || {};
    }
    side.dna = {
      extracted: parseJson(dna.extracted_json != null ? dna.extracted_json : dna.extracted, {}),
      interpreted: parseJson(dna.interpreted_json != null ? dna.interpreted_json : dna.interpreted, {})
    };

    if (!side.passages.length && !side.nodes.length && !side.equations.length && !side.figures.length) {
      side.caveats.push('no-extractable-text');
    }
    return side;
  }

  /* ---- reference + item construction -------------------------------- */

  function refFor(doc, passage) {
    const p = passage && typeof passage === 'object' ? passage : { text: str(passage) };
    const nodeId = p.nodeId != null ? Number(p.nodeId) : null;
    const page = p.page != null ? Number(p.page) : null;
    const quote = excerpt(firstNonEmpty(p.text, p.quote, p.plain, p.latex, p.caption), LIMITS.QUOTE_CHARS);
    const locationObject = {
      bookId: doc.bookId, documentId: doc.id, nodeId, page,
      chapter: p.nodeTitle || null, kind: p.kind || null, quote
    };
    const locate = `${doc.title}${p.nodeTitle ? ' · ' + p.nodeTitle : ''}${page ? ' · p.' + page : ''}`;
    return {
      bookId: doc.bookId,
      documentId: doc.id,
      nodeId,
      page,
      quote,
      passageId: p.id == null ? null : Number(p.id),
      kind: p.kind || null,
      location: locate,
      locationObject,
      navigate: { ...locationObject },
      navigation: { ...locationObject }
    };
  }

  function makeItem(kind, statement, refs, extra = {}) {
    const sourceReferences = refs.filter(Boolean);
    const id = C.stableId(kind, str(statement), sourceReferences.map((r) => `${r.bookId}:${r.nodeId}:${r.page}`).join('|'));
    const first = sourceReferences[0] || null;
    return {
      id,
      kind,
      type: kind,
      statement: str(statement),
      text: str(statement),
      summary: str(statement),
      ...extra,
      sources: sourceReferences,
      sourceReferences,
      refs: sourceReferences,
      a: first,
      b: sourceReferences[1] || null,
      documentId: String(first ? first.bookId : ''),
      evidence: sourceReferences.map((r) => r.quote).filter(Boolean),
      location: sourceReferences.map((r) => r.location).filter(Boolean).join(' ↔ '),
      locationObject: first ? first.locationObject : null,
      navigation: sourceReferences.map((r) => r.navigate)
    };
  }

  function selectPassages(side, mode) {
    const base = side.passages;
    let out = base;
    if (mode === 'equations') {
      out = side.equations.map((e) => ({ ...e, kind: 'equation' }));
    } else if (mode === 'tables-figures') {
      out = side.figures.map((f) => ({ ...f, kind: f.kind || 'figure' }));
    } else if (mode === 'definitions') {
      const defs = base.filter((p) => str(p.kind).toLowerCase() === 'definition' || DEFINITION_RE.test(p.text));
      out = defs.length ? defs : base;
    } else if (mode === 'methods') {
      const methods = base.filter((p) => METHOD_RE.test(p.text));
      const fromDna = firstNonEmpty(str(side.dna.interpreted.methodology), str(side.dna.extracted.methodology), str(side.dna.interpreted.methods));
      if (fromDna) methods.unshift({ id: null, nodeId: null, page: null, kind: 'dna-methodology', text: fromDna });
      out = methods.length ? methods : base;
    } else if (mode === 'concepts') {
      const concepts = [];
      for (const p of base) {
        for (const concept of p.concepts.slice(0, 6)) {
          concepts.push({ id: p.id, nodeId: p.nodeId, nodeTitle: p.nodeTitle, page: p.page, kind: 'concept', text: concept });
        }
      }
      for (const n of side.nodes) {
        if (n.summary) concepts.push({ id: n.id, nodeId: n.id, nodeTitle: n.title, page: n.pageStart, kind: 'concept', text: n.summary });
      }
      out = concepts.length ? concepts : base;
    } else if (mode === 'chapters') {
      const chapters = side.nodes.map((n) => ({
        id: n.id, nodeId: n.id, nodeTitle: n.title, page: n.pageStart, kind: n.kind,
        text: firstNonEmpty(n.summary, n.title)
      })).filter((p) => p.text);
      out = chapters.concat(base);
    }
    return out.slice(0, LIMITS.PASSAGES);
  }

  function buildIndex(bags) {
    const index = new Map();
    bags.forEach((bag, i) => {
      for (const w of bag) {
        let list = index.get(w);
        if (!list) { list = []; index.set(w, list); }
        if (list.length < 60) list.push(i);
      }
    });
    return index;
  }

  function matchAll(from, to, index) {
    return from.map((bag) => {
      const tally = new Map();
      for (const w of bag) {
        for (const j of index.get(w) || []) tally.set(j, (tally.get(j) || 0) + 1);
      }
      const candidates = [...tally.entries()]
        .sort((x, y) => y[1] - x[1] || x[0] - y[0])
        .slice(0, LIMITS.CANDIDATES);
      let best = { score: 0, j: -1, shared: 0 };
      for (const [j] of candidates) {
        const score = jaccard(bag, to[j]);
        if (score > best.score) best = { score, j, shared: tally.get(j) };
      }
      return best;
    });
  }

  function sharedPhrases(passA, passB, docA, docB) {
    const index = new Map();
    let shingleCount = 0;
    for (let j = 0; j < passB.length && shingleCount < LIMITS.SHINGLES; j++) {
      const words = normalizeText(passB[j].text).split(' ').filter(Boolean);
      for (let n = 5; n <= 8 && shingleCount < LIMITS.SHINGLES; n++) {
        for (let i = 0; i + n <= words.length && shingleCount < LIMITS.SHINGLES; i++) {
          const key = words.slice(i, i + n).join(' ');
          if (!index.has(key)) { index.set(key, j); shingleCount++; }
        }
      }
    }
    const found = [];
    for (let i = 0; i < passA.length && found.length < LIMITS.PHRASES; i++) {
      const words = normalizeText(passA[i].text).split(' ').filter(Boolean);
      for (let n = 8; n >= 5 && found.length < LIMITS.PHRASES; n--) {
        for (let k = 0; k + n <= words.length && found.length < LIMITS.PHRASES; k++) {
          const key = words.slice(k, k + n).join(' ');
          const j = index.get(key);
          if (j == null) continue;
          if (found.some((f) => f.statement.includes(key) || key.includes(f.statement))) continue;
          found.push(makeItem('similarity', key, [refFor(docA, passA[i]), refFor(docB, passB[j])], {
            words: n, phrase: true, score: 1
          }));
        }
      }
    }
    return found.slice(0, LIMITS.PHRASES);
  }

  function conceptMap(side) {
    const map = new Map();
    for (const p of side.passages) {
      for (const concept of p.concepts) {
        const key = stem(normalizeText(concept));
        if (key && !map.has(key)) map.set(key, { label: concept, passage: p });
      }
    }
    for (const n of side.nodes) {
      for (const concept of n.concepts) {
        const key = stem(normalizeText(concept));
        if (key && !map.has(key)) map.set(key, { label: concept, passage: { id: n.id, nodeId: n.id, nodeTitle: n.title, page: n.pageStart, kind: n.kind, text: concept } });
      }
    }
    const dnaConcepts = [...stringList(side.dna.extracted.concepts), ...stringList(side.dna.interpreted.concepts)];
    for (const concept of dnaConcepts) {
      const key = stem(normalizeText(concept));
      if (key && !map.has(key)) map.set(key, { label: concept, passage: { id: null, nodeId: null, page: null, kind: 'dna-concept', text: concept } });
    }
    return map;
  }

  function assumptionList(side) {
    const out = [];
    for (const e of side.equations) {
      for (const a of e.assumptions) out.push({ label: a, passage: { id: e.id, nodeId: e.nodeId, page: e.page, kind: 'equation', text: firstNonEmpty(e.plain, e.latex, a) } });
    }
    for (const a of [...stringList(side.dna.extracted.assumptions), ...stringList(side.dna.interpreted.assumptions), ...side.doc.assumptions]) {
      out.push({ label: a, passage: { id: null, nodeId: null, page: null, kind: 'dna-assumption', text: a } });
    }
    return out;
  }

  function dnaText(side, keys) {
    for (const key of keys) {
      const value = firstNonEmpty(str(side.dna.interpreted[key]), str(side.dna.extracted[key]));
      if (value) return value;
    }
    return '';
  }

  function sideStatement(side, mode) {
    const re = mode === 'methods' ? METHOD_RE : CONCLUSION_RE;
    const hits = side.passages.filter((p) => re.test(p.text)).slice(0, 3);
    const fromDna = dnaText(side, mode === 'methods'
      ? ['methodology', 'methods', 'approach']
      : ['conclusions', 'conclusion', 'findings']);
    return {
      text: firstNonEmpty(fromDna, hits.map((p) => p.text).join(' ')),
      passage: hits[0] || { id: null, nodeId: null, page: null, kind: mode, text: fromDna }
    };
  }

  function textDifference(kind, left, right, docA, docB) {
    if (!left.text && !right.text) return [];
    if (!left.text || !right.text) {
      const present = left.text ? { side: 'a', doc: docA, data: left } : { side: 'b', doc: docB, data: right };
      return [makeItem(kind,
        `Stated in ${present.doc.title} but not found in retrieved text from the other side: ${excerpt(present.data.text)}`,
        [refFor(present.doc, present.data.passage)],
        { side: present.side, missingIn: present.side === 'a' ? 'b' : 'a', confidence: C.CONFIDENCE.extract })];
    }
    const score = jaccard(tokenSet(left.text), tokenSet(right.text));
    if (score >= 0.45) return [];
    return [makeItem(kind,
      `${docA.title}: ${excerpt(left.text, 160)} ↔ ${docB.title}: ${excerpt(right.text, 160)}`,
      [refFor(docA, left.passage), refFor(docB, right.passage)],
      { score: round(1 - score), confidence: C.CONFIDENCE.extract })];
  }

  function analysis(sideA, sideB, mode) {
    const docA = sideA.doc;
    const docB = sideB.doc;
    const passA = selectPassages(sideA, mode);
    const passB = selectPassages(sideB, mode);
    const items = {
      similarities: [], differences: [], uniqueInformation: [], contradictions: [],
      missingExplanations: [], differentAssumptions: [], differentMethodologies: [], differentConclusions: []
    };
    const caveats = [];

    const bagsA = passA.map((p) => tokenSet(p.text));
    const bagsB = passB.map((p) => tokenSet(p.text));
    const bestA = matchAll(bagsA, bagsB, buildIndex(bagsB));
    const bestB = matchAll(bagsB, bagsA, buildIndex(bagsA));

    const scored = [];
    bestA.forEach((match, i) => {
      if (match.j < 0) return;
      scored.push({ i, j: match.j, score: match.score });
    });
    scored.sort((x, y) => y.score - x.score);

    let pairCount = 0;
    for (const pair of scored) {
      if (pairCount >= LIMITS.PAIRS) break;
      pairCount++;
      const pA = passA[pair.i];
      const pB = passB[pair.j];
      const refA = refFor(docA, pA);
      const refB = refFor(docB, pB);
      if (pair.score >= 0.25) {
        if (items.similarities.length < LIMITS.ITEMS) {
          items.similarities.push(makeItem('similarity',
            `${excerpt(pA.text, 160)} ↔ ${excerpt(pB.text, 160)}`,
            [refA, refB], { score: pair.score, confidence: C.CONFIDENCE.extract }));
        }
        continue;
      }
      if (pair.score < 0.12) continue; // handled as unique information below
      if (items.differences.length >= LIMITS.ITEMS) continue;
      const verdict = classifyDifference({ aQuote: pA.text, bQuote: pB.text, metaA: docA, metaB: docB });
      if (verdict.contradiction) {
        if (items.contradictions.length < LIMITS.CONTRADICTIONS) {
          items.contradictions.push(makeItem('contradiction',
            `${excerpt(pA.text, 180)} ↔ ${excerpt(pB.text, 180)}`,
            [refA, refB], { score: verdict.score, confidence: verdict.score, reasons: verdict.reasons, classification: verdict }));
        }
      } else if (items.differences.length < LIMITS.ITEMS) {
        items.differences.push(makeItem('difference',
          `${excerpt(pA.text, 160)} ↔ ${excerpt(pB.text, 160)}`,
          [refA, refB], { score: pair.score, confidence: C.CONFIDENCE.extract, classification: verdict, reasons: verdict.reasons }));
      }
    }

    // Contradictions are also checked on every bounded candidate, not only on
    // the highest-overlap pair, but ALWAYS with two explicit passages.
    for (const pair of scored.slice(0, LIMITS.PAIRS)) {
      if (items.contradictions.length >= LIMITS.CONTRADICTIONS) break;
      const pA = passA[pair.i];
      const pB = passB[pair.j];
      const verdict = classifyDifference({ aQuote: pA.text, bQuote: pB.text, metaA: docA, metaB: docB });
      if (!verdict.contradiction) continue;
      const signature = `${pA.text}\u0000${pB.text}`;
      if (items.contradictions.some((c) => c.signature === signature)) continue;
      items.contradictions.push(makeItem('contradiction',
        `${excerpt(pA.text, 180)} ↔ ${excerpt(pB.text, 180)}`,
        [refFor(docA, pA), refFor(docB, pB)],
        { score: verdict.score, confidence: verdict.score, reasons: verdict.reasons, signature }));
    }

    bestA.forEach((match, i) => {
      if (match.score >= 0.12 || items.uniqueInformation.length >= LIMITS.ITEMS) return;
      items.uniqueInformation.push(makeItem('unique-information', excerpt(passA[i].text), [refFor(docA, passA[i])],
        { side: 'a', missingIn: 'b', confidence: C.CONFIDENCE.extract }));
    });
    bestB.forEach((match, j) => {
      if (match.score >= 0.12 || items.uniqueInformation.length >= LIMITS.ITEMS) return;
      items.uniqueInformation.push(makeItem('unique-information', excerpt(passB[j].text), [refFor(docB, passB[j])],
        { side: 'b', missingIn: 'a', confidence: C.CONFIDENCE.extract }));
    });

    items.similarities.push(...sharedPhrases(passA, passB, docA, docB).slice(0, LIMITS.ITEMS));
    items.similarities = items.similarities.slice(0, LIMITS.ITEMS * 2);

    // Missing explanations: a concept indexed on one side and absent on the
    // other. Absence is scoped to retrieved text, never an absolute claim.
    const conceptsA = conceptMap(sideA);
    const conceptsB = conceptMap(sideB);
    for (const [key, entry] of conceptsA) {
      if (items.missingExplanations.length >= LIMITS.ITEMS) break;
      if (conceptsB.has(key)) continue;
      items.missingExplanations.push(makeItem('missing-explanation',
        `${entry.label} appears in ${docA.title} but was not found in retrieved text from ${docB.title}`,
        [refFor(docA, entry.passage)], { concept: entry.label, side: 'a', missingIn: 'b', confidence: C.CONFIDENCE.inferred }));
    }
    for (const [key, entry] of conceptsB) {
      if (items.missingExplanations.length >= LIMITS.ITEMS) break;
      if (conceptsA.has(key)) continue;
      items.missingExplanations.push(makeItem('missing-explanation',
        `${entry.label} appears in ${docB.title} but was not found in retrieved text from ${docA.title}`,
        [refFor(docB, entry.passage)], { concept: entry.label, side: 'b', missingIn: 'a', confidence: C.CONFIDENCE.inferred }));
    }

    // Different assumptions. A shared assumption is not a difference.
    const asmListA = assumptionList(sideA);
    const asmListB = assumptionList(sideB);
    const keyB = new Set(asmListB.map((x) => stem(normalizeText(x.label))));
    for (const entry of asmListA) {
      if (items.differentAssumptions.length >= LIMITS.ITEMS) break;
      const key = stem(normalizeText(entry.label));
      if (!key || keyB.has(key)) continue;
      items.differentAssumptions.push(makeItem('different-assumption',
        `${entry.label} is stated in ${docA.title} but not found in retrieved text from ${docB.title}`,
        [refFor(docA, entry.passage)], { assumption: entry.label, side: 'a', confidence: C.CONFIDENCE.extract }));
    }
    const keyA = new Set(asmListA.map((x) => stem(normalizeText(x.label))));
    for (const entry of asmListB) {
      if (items.differentAssumptions.length >= LIMITS.ITEMS) break;
      const key = stem(normalizeText(entry.label));
      if (!key || keyA.has(key)) continue;
      items.differentAssumptions.push(makeItem('different-assumption',
        `${entry.label} is stated in ${docB.title} but not found in retrieved text from ${docA.title}`,
        [refFor(docB, entry.passage)], { assumption: entry.label, side: 'b', confidence: C.CONFIDENCE.extract }));
    }

    // Methodology and conclusions use the same no-fabrication rule: a claim is
    // only reported with the passage (or DNA record) that actually contains it.
    items.differentMethodologies.push(...textDifference('different-methodology',
      sideStatement(sideA, 'methods'), sideStatement(sideB, 'methods'), docA, docB).slice(0, LIMITS.ITEMS));
    items.differentConclusions.push(...textDifference('different-conclusion',
      sideStatement(sideA, 'conclusions'), sideStatement(sideB, 'conclusions'), docA, docB).slice(0, LIMITS.ITEMS));

    if (!passA.length || !passB.length) caveats.push('no-extractable-text');
    if (items.differences.length || items.uniqueInformation.length || items.differentAssumptions.length) {
      caveats.push('extraction-dependent');
    }
    caveats.push('contradiction-requires-two-passages');
    return { items, caveats: [...new Set(caveats)], passA, passB };
  }

  /* ---- result composition ------------------------------------------- */

  function metadataRows(a, b) {
    const fields = [
      { key: 'title', label: 'Title', get: (d) => d.title },
      { key: 'author', label: 'Author', get: (d) => d.author },
      { key: 'format', label: 'Format', get: (d) => d.format },
      { key: 'pageCount', label: 'Page count', get: (d) => d.pageCount },
      { key: 'publishedAt', label: 'Published', get: (d) => firstNonEmpty(d.publishedAt, d.year) },
      { key: 'publisher', label: 'Publisher', get: (d) => d.publisher }
    ];
    return fields.map((f) => {
      const va = str(f.get(a)).trim();
      const vb = str(f.get(b)).trim();
      let status;
      if (!va && !vb) status = 'missing-both';
      else if (!va) status = 'missing-left';
      else if (!vb) status = 'missing-right';
      else if (va.toLowerCase() === vb.toLowerCase()) status = 'same';
      else status = 'differs';
      return { key: f.key, label: f.label, left: va || '—', right: vb || '—', status };
    });
  }

  function cell(doc, value, refs) {
    const sources = refs.filter(Boolean);
    return {
      documentId: String(doc.bookId),
      value: value ? excerpt(value, 400) : 'Not found in retrieved text',
      missing: !value,
      evidence: sources.map((r) => r.quote).filter(Boolean),
      location: sources.map((r) => r.location).filter(Boolean).join('; '),
      locationObject: sources[0] ? sources[0].locationObject : null,
      source: sources[0] || null
    };
  }

  const VALID_MODES = new Set(['books', 'chapters', 'concepts', 'methods', 'equations', 'tables-figures', 'definitions']);

  /** Run a bounded comparison. Synchronous; never throws for missing indexes. */
  function run(input = {}) {
    const data = input && typeof input === 'object' ? input : {};
    const mode = VALID_MODES.has(String(data.mode || 'books')) ? String(data.mode) : 'books';
    const aRef = data.a != null ? data.a : (data.bookA != null ? data.bookA : data.documentA);
    const bRef = data.b != null ? data.b : (data.bookB != null ? data.bookB : data.documentB);
    if (aRef == null || bRef == null) throw new Error('compare.run needs both a and b');

    const docA = resolveDocument(aRef);
    const docB = resolveDocument(bRef);
    const nodeA = data.nodeA != null ? data.nodeA : data.node_a;
    const nodeB = data.nodeB != null ? data.nodeB : data.node_b;
    const sideA = collectSide(docA, nodeA == null ? null : Number(nodeA), mode);
    const sideB = collectSide(docB, nodeB == null ? null : Number(nodeB), mode);
    const { items, caveats, passA, passB } = analysis(sideA, sideB, mode);

    const docAId = String(docA.bookId != null ? docA.bookId : docA.id);
    const docBId = String(docB.bookId != null ? docB.bookId : docB.id);
    const methodA = sideStatement(sideA, 'methods');
    const methodB = sideStatement(sideB, 'methods');
    const conclA = sideStatement(sideA, 'conclusions');
    const conclB = sideStatement(sideB, 'conclusions');

    const result = {
      generatedAt: nowIso(),
      mode,
      a: docA,
      b: docB,
      left: {
        title: docA.title, author: docA.author, format: docA.format,
        pageCount: docA.pageCount, publishedAt: docA.publishedAt, publisher: docA.publisher
      },
      right: {
        title: docB.title, author: docB.author, format: docB.format,
        pageCount: docB.pageCount, publishedAt: docB.publishedAt, publisher: docB.publisher
      },
      meta: metadataRows(docA, docB),
      pageCount: { left: docA.pageCount, right: docB.pageCount, same: docA.pageCount === docB.pageCount },
      extractable: { left: passA.length, right: passB.length },
      caveats,
      caveatText: CAVEAT_TEXT,
      phrases: items.similarities.filter((s) => s.phrase).map((s) => ({
        text: s.statement, words: s.words,
        aPage: s.a ? s.a.page : null, bPage: s.b ? s.b.page : null,
        chars: s.statement.length, sources: s.sources
      })),
      changes: {
        onlyLeft: items.uniqueInformation.filter((u) => u.side === 'a'),
        onlyRight: items.uniqueInformation.filter((u) => u.side === 'b'),
        comparedLeft: passA.length, comparedRight: passB.length, caveats
      },
      // research-lab/lab-compare.js compatibility
      documents: [
        { id: docAId, title: docA.title, year: docA.year, authors: docA.author },
        { id: docBId, title: docB.title, year: docB.year, authors: docB.author }
      ],
      fields: {
        methodology: {
          [docAId]: cell(docA, methodA.text, [refFor(docA, methodA.passage)]),
          [docBId]: cell(docB, methodB.text, [refFor(docB, methodB.passage)])
        },
        conclusions: {
          [docAId]: cell(docA, conclA.text, [refFor(docA, conclA.passage)]),
          [docBId]: cell(docB, conclB.text, [refFor(docB, conclB.passage)])
        }
      },
      analysis: {
        agreement: items.similarities.slice(0, LIMITS.ITEMS),
        disagreement: items.differences.slice(0, LIMITS.ITEMS),
        conflicts: items.contradictions.slice(0, LIMITS.CONTRADICTIONS),
        methodological: items.differentMethodologies.slice(0, LIMITS.ITEMS),
        assumptions: items.differentAssumptions.slice(0, LIMITS.ITEMS),
        conclusions: items.differentConclusions.slice(0, LIMITS.ITEMS),
        missing: items.missingExplanations.slice(0, LIMITS.ITEMS)
      },
      ...items,
      // snake_case aliases for callers that use the prose spelling
      unique_information: items.uniqueInformation,
      missing_explanations: items.missingExplanations,
      different_assumptions: items.differentAssumptions,
      different_methodologies: items.differentMethodologies,
      different_conclusions: items.differentConclusions,
      counts: {
        similarities: items.similarities.length,
        differences: items.differences.length,
        uniqueInformation: items.uniqueInformation.length,
        contradictions: items.contradictions.length,
        missingExplanations: items.missingExplanations.length,
        differentAssumptions: items.differentAssumptions.length,
        differentMethodologies: items.differentMethodologies.length,
        differentConclusions: items.differentConclusions.length
      }
    };

    emit(C.EVENTS.COMPARE, {
      action: 'run', mode, a: docA.bookId, b: docB.bookId, nodeA, nodeB, counts: result.counts
    });
    return result;
  }

  /* ---- persistence --------------------------------------------------- */

  function toIdOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function shape(row) {
    const parsed = parseJson(row.result_json, {});
    return {
      ...parsed,
      id: Number(row.id),
      kind: str(row.kind),
      mode: str(row.kind),
      documentA: Number(row.document_a),
      documentB: Number(row.document_b),
      nodeA: row.node_a == null ? null : Number(row.node_a),
      nodeB: row.node_b == null ? null : Number(row.node_b),
      savedToNotebook: !!row.saved_to_notebook,
      saved_to_notebook: !!row.saved_to_notebook,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      result: parsed
    };
  }

  /** Persist a run() result into bi_comparisons; returns the stored record. */
  function save(result, opts = {}) {
    const r = result && typeof result === 'object' ? result : {};
    const aRef = r.a != null ? r.a : (r.documentA != null ? r.documentA : r.bookA);
    const bRef = r.b != null ? r.b : (r.documentB != null ? r.documentB : r.bookB);
    const docA = resolveDocument(aRef);
    const docB = resolveDocument(bRef);
    const nodeA = toIdOrNull(r.nodeA != null ? r.nodeA : r.node_a);
    const nodeB = toIdOrNull(r.nodeB != null ? r.nodeB : r.node_b);
    const kind = firstNonEmpty(r.mode, r.kind, 'books');
    const options = opts && typeof opts === 'object' ? opts : {};
    const notebook = options.savedToNotebook === true || options.saved_to_notebook === true ||
      r.savedToNotebook === true || r.saved_to_notebook === true || r.saved_to_notebook === 1;
    const iso = nowIso();
    const info = stmt(`INSERT INTO bi_comparisons
      (kind, document_a, document_b, node_a, node_b, result_json, saved_to_notebook, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      kind,
      docA.id != null ? docA.id : (Number(aRef) || 0),
      docB.id != null ? docB.id : (Number(bRef) || 0),
      nodeA, nodeB, JSON.stringify(r), notebook ? 1 : 0, iso, iso
    );
    const id = Number(info && info.lastInsertRowid);
    emit(C.EVENTS.COMPARE, { action: 'save', id, kind });
    return get(id);
  }

  function get(id) {
    const row = safeAll('SELECT * FROM bi_comparisons WHERE id = ?', [Number(id)])[0];
    return row ? shape(row) : null;
  }

  function list(filters = {}) {
    const f = filters && typeof filters === 'object' ? filters : {};
    const clauses = [];
    const params = [];
    if (f.kind) { clauses.push('kind = ?'); params.push(String(f.kind)); }
    if (f.savedToNotebook !== undefined) { clauses.push('saved_to_notebook = ?'); params.push(f.savedToNotebook ? 1 : 0); }
    const limit = Math.max(1, Math.min(1000, Number(f.limit) || LIMITS.LIST));
    const sql = 'SELECT * FROM bi_comparisons' +
      (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') +
      ' ORDER BY id DESC LIMIT ?';
    params.push(limit);
    return safeAll(sql, params).map(shape);
  }

  async function runWithGemini(input = {}) {
    const base = run(input);
    const req = input && typeof input === 'object' ? input : {};
    const gem = (services && typeof services.get === 'function' && services.get('gemini'))
      || (services && services.gemini)
      || require('./gemini');
    const a = base.a || {};
    const b = base.b || {};
    const bookA = { id: a.bookId, title: a.title || `Book #${a.bookId}`, author: a.author };
    const bookB = { id: b.bookId, title: b.title || `Book #${b.bookId}`, author: b.author };
    const cacheKey = C.stableId('gemini:compare', String(a.bookId || ''), String(b.bookId || ''), String(base.mode || 'books'), String(base.nodeA || ''), String(base.nodeB || ''));
    if (!req.force && store && typeof store.readCache === 'function') {
      const cached = store.readCache(cacheKey);
      if (cached && cached.ok) return { ...cached, comparison: base, cached: true };
    }
    const topic = req.topic || `Deep comparison (${base.mode}) of these two works: similarities, differences, assumptions, methodologies, and conclusions.`;
    const gemRes = await gem.synthesizeBooks([bookA, bookB], topic);
    if (!gemRes || !gemRes.ok) {
      return { ...(gemRes || { ok: false, error: 'Gemini unavailable' }), comparison: base };
    }
    const out = {
      ok: true,
      comparison: base,
      gemini: {
        synthesis: gemRes.synthesis,
        commonThemes: gemRes.commonThemes,
        contrasts: gemRes.contrasts,
        connections: gemRes.connections,
        readingOrder: gemRes.readingOrder
      },
      model: gemRes.model,
      usage: gemRes.usage
    };
    if (store && typeof store.touchCache === 'function') {
      store.touchCache(cacheKey, out, 7 * 24 * 3600 * 1000);
    }
    return out;
  }

  return { name: 'compare', run, runWithGemini, save, list, get, modes: [...VALID_MODES] };
}

module.exports = {
  createCompareService,
  comparePassages,
  classifyDifference,
  contradictionScore
};
