'use strict';

/**
 * Feature 35 — Deep Passage-Level Knowledge Index.
 *
 * Indexes paragraph/section/definition/explanation/example/proof/derivation/
 * table/caption/equation/reference passages into `bi_passages`, keeps the
 * optional `bi_passages_fts` mirror in sync, and answers queries with a hybrid
 * of BM25, domain-independent concept expansion, optional injected embeddings
 * and heading/context boosts.
 *
 * Integration note: this module deliberately reuses the *existing* universal
 * search lexical kernel (`main/text/search`) and concept rings
 * (`main/search/semantic`) when they are present, emits hits in a shape the
 * universal engine can consume (`docId`, `page`, `snippet`, `chunkKind`,
 * `matchedTerms`), and mirrors newly indexed passages into `sx_chunk` /
 * `sx_chunk_fts` when that index exists. It is therefore a passage-level feed
 * into the one search system, not a second disconnected engine. Everything is
 * guarded so the module also works standalone in a bare test database.
 */

const crypto = require('node:crypto');
const C = require('./contracts');
const { hasFts } = require('./schema');

// --- shared lexical/concept kernel (optional, never a hard dependency) --------
let sharedText = null;
let sharedSemantic = null;
try { sharedText = require('../text/search'); } catch (_) { /* standalone fallback */ }
try { sharedSemantic = require('../search/semantic'); } catch (_) { /* standalone fallback */ }

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for',
  'from', 'has', 'have', 'how', 'in', 'is', 'it', 'its', 'of', 'on', 'or',
  'that', 'the', 'their', 'this', 'to', 'was', 'were', 'what', 'when', 'where',
  'which', 'why', 'with', 'you', 'your', 'we', 'our', 'i', 'me', 'my', 'they',
  'them', 'he', 'she', 'his', 'her', 'not', 'but', 'if', 'then', 'than', 'so',
  'such', 'into', 'about', 'also', 'more', 'most', 'some', 'any', 'each', 'will',
  'would', 'should', 'could', 'may', 'might', 'must', 'been', 'being', 'there',
  'here', 'these', 'those', 'via', 'per', 'using', 'used', 'use', 'one', 'two'
]);

function fold(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function stem(term) {
  let t = term;
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`;
  else if (t.length > 4 && t.endsWith('sses')) t = t.slice(0, -2);
  else if (t.length > 4 && t.endsWith('ses')) t = t.slice(0, -1);
  else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  if (t.length > 6 && t.endsWith('ation')) t = `${t.slice(0, -5)}ate`;
  else if (t.length > 6 && t.endsWith('ally')) t = t.slice(0, -2);
  else if (t.length > 5 && t.endsWith('ly')) t = t.slice(0, -2);
  return t;
}

function localTokenize(text) {
  const out = [];
  for (const raw of fold(text).split(/[^a-z0-9\u00c0-\u024f]+/)) {
    if (raw.length < 3 || raw.length > 40) continue;
    if (STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw) && raw.length < 2) continue;
    out.push(stem(raw));
  }
  return out;
}

// One tokenizer for pure exports and for indexing => expansion and BM25 agree
// with the universal engine's view of a word.
const tokenize = sharedText && typeof sharedText.tokenize === 'function'
  ? sharedText.tokenize
  : localTokenize;

// --- domain-independent concept rings ---------------------------------------
// The built-in map is general (science/engineering/humanities) and is merged
// with the universal engine's rings when available; no single book is baked in.
const BUILTIN_RINGS = [
  {
    id: 'propulsion', w: 0.9, terms: [
      'thrust', 'propulsion', 'propulsive', 'force', 'momentum', 'impulse',
      'acceleration', 'rocket', 'motor', 'engine', 'solid rocket motor',
      'propellant', 'propellant grain', 'grain', 'nozzle', 'rocket nozzle',
      'combustion', 'combustion chamber', 'oxidizer', 'binder', 'burn rate',
      'specific impulse', 'exhaust', 'launch vehicle', 'thrust equation',
      'conservation of momentum', 'mass flow rate', 'pressure'
    ]
  },
  { id: 'mechanics', w: 0.75, terms: ['mechanics', 'newton', 'newtonian', 'velocity', 'acceleration', 'momentum', 'force', 'energy', 'kinetic', 'potential', 'inertia', 'equilibrium', 'torque', 'dynamics'] },
  { id: 'thermodynamics', w: 0.8, terms: ['thermodynamics', 'temperature', 'heat', 'entropy', 'enthalpy', 'energy', 'work', 'cycle', 'gas', 'pressure', 'specific heat', 'first law', 'second law'] },
  { id: 'physics', w: 0.7, terms: ['physics', 'physical', 'quantum', 'relativity', 'wave', 'frequency', 'wavelength', 'photon', 'particle', 'field', 'radiation', 'optics', 'electricity', 'magnetism'] },
  { id: 'chemistry', w: 0.75, terms: ['chemistry', 'chemical', 'reaction', 'molecule', 'compound', 'catalyst', 'bond', 'acid', 'base', 'solvent', 'stoichiometry', 'oxidation', 'reduction'] },
  { id: 'biology', w: 0.75, terms: ['biology', 'biological', 'cell', 'organism', 'protein', 'enzyme', 'gene', 'genome', 'dna', 'rna', 'species', 'evolution', 'metabolism'] },
  { id: 'mathematics', w: 0.7, terms: ['mathematics', 'theorem', 'proof', 'lemma', 'algebra', 'calculus', 'geometry', 'topology', 'probability', 'statistics', 'matrix', 'integral', 'derivative', 'equation'] },
  { id: 'computing', w: 0.7, terms: ['computer', 'computing', 'algorithm', 'software', 'program', 'compiler', 'database', 'network', 'protocol', 'kernel', 'distributed', 'data structure'] },
  { id: 'engineering', w: 0.7, terms: ['engineering', 'mechanical', 'electrical', 'structural', 'materials', 'tolerance', 'beam', 'circuit', 'bearing', 'actuator', 'design', 'manufacturing'] },
  { id: 'astronomy', w: 0.8, terms: ['astronomy', 'telescope', 'observatory', 'galaxy', 'planet', 'orbit', 'orbital mechanics', 'star', 'cosmos', 'astrophysics', 'space'] },
  { id: 'statistics', w: 0.7, terms: ['statistics', 'statistical', 'regression', 'correlation', 'variance', 'sample', 'hypothesis', 'significance', 'bayesian', 'distribution'] },
  { id: 'research', w: 0.6, terms: ['research', 'experiment', 'method', 'measurement', 'observation', 'result', 'analysis', 'conclusion', 'hypothesis', 'evidence'] },
  { id: 'reference', w: 0.55, terms: ['reference', 'citation', 'bibliography', 'doi', 'et al', 'journal', 'volume', 'edition', 'publisher'] }
];

let RINGS_CACHE = null;
function rings() {
  if (RINGS_CACHE) return RINGS_CACHE;
  const seen = new Map();
  const add = (ring) => {
    if (!ring || !Array.isArray(ring.terms)) return;
    const id = String(ring.id || C.stableId('concept', ring.terms[0]));
    if (!seen.has(id)) seen.set(id, { id, w: C.clamp01(ring.w == null ? 0.6 : ring.w), terms: [] });
    const target = seen.get(id);
    for (const term of ring.terms) {
      const t = String(term || '').trim();
      if (t && !target.terms.includes(t)) target.terms.push(t);
    }
  };
  BUILTIN_RINGS.forEach(add);
  if (sharedSemantic && Array.isArray(sharedSemantic.CONCEPTS)) sharedSemantic.CONCEPTS.forEach(add);
  // Existing universal-search rings win on weight when an id collides.
  if (sharedSemantic && Array.isArray(sharedSemantic.CONCEPTS)) {
    for (const ring of sharedSemantic.CONCEPTS) {
      if (seen.has(String(ring.id))) seen.get(String(ring.id)).w = C.clamp01(ring.w);
    }
  }
  RINGS_CACHE = [...seen.values()];
  return RINGS_CACHE;
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function ringsForTokens(tokens) {
  const tokenSet = new Set(tokens);
  const out = [];
  for (const ring of rings()) {
    let hits = 0;
    const surfaces = [];
    for (const surface of ring.terms) {
      const parts = tokenize(surface);
      const matched = parts.length > 0 && parts.every((p) => tokenSet.has(p));
      if (matched) { hits += 1; if (surfaces.length < 8) surfaces.push(surface); }
    }
    if (hits) out.push({ id: ring.id, w: ring.w, hits, surfaces });
  }
  return out;
}

// --- exported pure functions -------------------------------------------------

/**
 * Okapi BM25. No dependencies. `stats` = { avgdl, df: { term: n }, N }.
 * Missing/zerodf values degrade gracefully instead of producing NaNs.
 */
function bm25Score(queryTokens, docTokens, stats = {}) {
  const k1 = Number(stats.k1 == null ? 1.2 : stats.k1);
  const b = Number(stats.b == null ? 0.75 : stats.b);
  const q = (Array.isArray(queryTokens) ? queryTokens : [queryTokens])
    .filter((t) => typeof t === 'string' && t.trim()).map((t) => tokenize(t)[0] || fold(t).trim()).filter(Boolean);
  const d = (Array.isArray(docTokens) ? docTokens : [docTokens])
    .filter((t) => typeof t === 'string' && t.trim()).map((t) => tokenize(t)[0] || fold(t).trim()).filter(Boolean);
  if (!q.length || !d.length) return 0;

  const tf = new Map();
  for (const term of d) tf.set(term, (tf.get(term) || 0) + 1);
  const df = stats.df && typeof stats.df === 'object' ? stats.df : {};
  const N = Math.max(1, Number(stats.N) || 1);
  const dl = d.length;
  const avgdl = Math.max(0.01, Number(stats.avgdl) > 0 ? Number(stats.avgdl) : dl);
  const norm = 1 - b + b * (dl / avgdl);

  let score = 0;
  for (const term of new Set(q)) {
    const f = tf.get(term) || 0;
    if (!f) continue;
    const n = Math.max(0, Number(df[term]) || 0);
    const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
    score += Math.max(0, idf) * (f * (k1 + 1)) / (f + k1 * norm);
  }
  return Number.isFinite(score) ? score : 0;
}

/**
 * Expand a natural-language query through the concept rings.
 * Returns an array of unique stemmed terms; named properties `.terms`
 * (original tokens), `.concepts` (ring ids), `.rings` and `.weights`
 * carry the structured evidence. Arrays stay JSON-serializable.
 */
function synonymExpansion(query) {
  const raw = fold(query);
  const terms = tokenize(query);
  const matched = new Map();
  for (const ring of rings()) {
    let weight = 0;
    let hits = 0;
    for (const surface of ring.terms) {
      const parts = tokenize(surface);
      if (!parts.length) continue;
      const phraseHit = parts.length > 1 && raw.includes(fold(surface));
      const tokenHit = parts.length === 1 && terms.includes(parts[0]);
      const wordHit = parts.length === 1 && new RegExp(`\\b${escapeRe(fold(surface))}\\b`).test(raw);
      if (phraseHit || tokenHit || wordHit) { hits += 1; weight = Math.max(weight, ring.w); }
    }
    if (hits) matched.set(ring.id, { id: ring.id, w: weight, hits });
  }

  const expanded = [];
  const weights = {};
  const push = (t, w) => {
    if (!t) return;
    const at = expanded.indexOf(t);
    if (at < 0) expanded.push(t);
    weights[t] = Math.max(weights[t] || 0, w);
  };
  terms.forEach((t) => push(t, 1));
  for (const ring of rings()) {
    if (!matched.has(ring.id)) continue;
    for (const surface of ring.terms) {
      for (const t of tokenize(surface)) push(t, matched.get(ring.id).w);
    }
  }
  const out = expanded.slice(0, 80);
  out.terms = terms;
  out.concepts = [...matched.keys()];
  out.rings = [...matched.values()];
  out.weights = weights;
  out.query = String(query == null ? '' : query);
  return out;
}

/** Human-readable evidence for why a passage matched a query. Pure. */
function explainMatch(query, passage) {
  const p = typeof passage === 'string' ? { text: passage } : (passage && typeof passage === 'object' ? passage : {});
  const text = String(p.text || '');
  const docTokens = tokenize(text);
  const qTokens = tokenize(query);
  const expansion = synonymExpansion(query);
  const docSet = new Set(docTokens);

  const matchedTerms = [...new Set([...qTokens, ...expansion].filter((t) => docSet.has(t)))];
  const exactTerms = qTokens.filter((t) => docSet.has(t));
  const conceptTerms = matchedTerms.filter((t) => !qTokens.includes(t));
  const contextText = [p.chapter, p.title, p.nodeTitle, p.context].filter(Boolean).join(' ');
  const contextTerms = [...new Set(tokenize(contextText).filter((t) => qTokens.includes(t) || expansion.includes(t)))];
  const passageRings = ringsForTokens(docTokens);
  const passageRingIds = passageRings.map((r) => r.id);
  const queryRingIds = expansion.concepts || [];
  const matchedConcepts = queryRingIds.filter((id) => passageRingIds.includes(id));
  const declaredConcepts = Array.isArray(p.concepts) ? p.concepts : [];

  const reasons = [];
  if (exactTerms.length) reasons.push(`exact terms matched: ${exactTerms.slice(0, 8).join(', ')}`);
  if (conceptTerms.length) {
    reasons.push(`concept expansion matched synonyms: ${conceptTerms.slice(0, 8).join(', ')}`);
  }
  if (matchedConcepts.length) reasons.push(`shared concepts: ${matchedConcepts.slice(0, 5).join(', ')}`);
  if (contextTerms.length) reasons.push(`heading/chapter context matched: ${contextTerms.slice(0, 6).join(', ')}`);
  if (declaredConcepts.length) {
    const sharedDeclared = declaredConcepts.filter((c) => queryRingIds.includes(String(c)));
    if (sharedDeclared.length) reasons.push(`indexed concepts matched: ${sharedDeclared.join(', ')}`);
  }
  if (p.kind && queryKindIntent(query)) reasons.push(`passage kind "${p.kind}" matches query intent`);
  const summary = reasons.length ? reasons.join('; ') : 'no direct term or concept evidence';
  return {
    matchedTerms,
    exactTerms,
    conceptTerms,
    matchedConcepts,
    concepts: passageRingIds,
    contextTerms,
    reasons,
    summary,
    confidence: C.clamp01(0.25 + 0.15 * Math.min(4, exactTerms.length) + 0.1 * matchedConcepts.length)
  };
}

function queryKindIntent(query) {
  const q = fold(query);
  if (/\b(definition|define|what is|what are|defined as)\b/.test(q)) return 'definition';
  if (/\b(example|examples|instance|e g)\b/.test(q)) return 'example';
  if (/\b(proof|prove|show that|demonstrate)\b/.test(q)) return 'proof';
  if (/\b(derive|derivation|deduce|calculate)\b/.test(q)) return 'derivation';
  if (/\b(table|tabulate|data)\b/.test(q)) return 'table';
  if (/\b(figure|caption|diagram|illustration)\b/.test(q)) return 'caption';
  if (/\b(reference|citation|bibliography|source)\b/.test(q)) return 'reference';
  if (/\b(equation|formula|expression)\b/.test(q)) return 'equation';
  return null;
}

// --- passage classification / chunking --------------------------------------

const KIND_RULES = [
  ['definition', /^(definition|def\.?|glossary)\b|\bis defined as\b|\brefers to\b|\bmeans that\b/i],
  ['proof', /^(proof|proposition|lemma|theorem)\b|\bq\.e\.d\.?\b|\bwe prove\b|\bit follows that\b/i],
  ['derivation', /^(derivation|derive)\b|\bsubstituting\b|\bhence\b|\bfrom equation\b|\bsimplifying\b/i],
  ['example', /^(example|example\s+\d|e\.g\.)\b|\bfor example\b|\bconsider (?:a|an|the)\b|\bsuppose that\b/i],
  ['reference', /^\[\d+\]|\b et al\.?\b|\b(?:bibliography|references|doi:|arxiv:)\b/i],
  ['caption', /^(figure|fig\.?|table|chart|plate)\s*\d+[\.:\-]/i],
  ['table', /(^|\n)\s*\|.*\||\t[^\t]+\t|\btable\s*\d+\s*:/i],
  ['equation', /[=≈≡∑∫∂≤≥∝]/],
  ['explanation', /\bbecause\b|\bthis means\b|\bin other words\b|\bthe reason\b|\bsince\b|\bconsequently\b/i],
  ['section', /^\d+(?:\.\d+){0,3}\s+[^\n]{2,80}$|^(chapter|section)\s+\d/i]
];

function classifyPassage(text) {
  const s = String(text || '').trim();
  const lines = s.split('\n');
  for (let i = 0; i < KIND_RULES.length; i += 1) {
    const [kind, re] = KIND_RULES[i];
    if (re.test(s) || (lines[0] && re.test(lines[0]))) {
      return { kind, confidence: C.clamp01(0.62 + 0.06 * (KIND_RULES.length - i) / KIND_RULES.length) };
    }
  }
  return { kind: 'paragraph', confidence: C.CONFIDENCE.extract };
}

function headingOf(text) {
  const first = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  if (first.length > 120) return '';
  if (/^\d+(?:\.\d+){0,4}\s+\S/.test(first) || /^(chapter|section|appendix)\s+\d/i.test(first)) return first;
  return '';
}

function localChunks(pages, maxChars = 1200) {
  const out = [];
  for (const page of pages || []) {
    const text = String(page.text || '');
    if (!text.trim()) continue;
    const paras = text.split(/\n{2,}|(?<=[.!?])\s{2,}/).map((s) => s.trim()).filter(Boolean);
    let buf = '';
    let offset = 0;
    const flush = () => {
      const t = buf.trim();
      if (t.length >= 40) out.push({ page: page.page, offset, text: t, length: t.length });
      buf = '';
      offset += 1;
    };
    for (const para of paras) {
      if (buf && buf.length + para.length + 2 > maxChars) flush();
      buf += (buf ? '\n\n' : '') + para;
    }
    if (buf.trim()) flush();
  }
  return out;
}

function hashText(text) {
  return crypto.createHash('sha256').update(fold(text).replace(/\s+/g, ' ').trim()).digest('hex');
}

// --- service ----------------------------------------------------------------

const INDEX_JOB = 'passages.index';

function createPassagesService({ store, jobs, text, events = () => {}, services = {}, options = {} } = {}) {
  if (!store || !store.db) throw new Error('passages needs a store with a database');
  const db = store.db;
  const extractor = text || services.text || null;
  const opts = {
    maxChars: 1200,
    candidateLimit: 2000,
    resultLimit: 60,
    maxEvidence: 50,
    mirrorToUniversal: options.mirrorToUniversal !== false,
    ...options
  };
  const prepare = (sql) => (typeof store.stmt === 'function' ? store.stmt(sql) : db.prepare(sql));
  const fire = (name, payload) => { try { events(name, payload); } catch (_) { /* events are best effort */ } };

  let ftsEnabled = false;
  let ftsTriggered = false;
  let statsCache = null;
  let statsSignature = '';
  let embeddingsFailed = false;

  function tableExists(name) {
    try {
      return !!db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(String(name));
    } catch (_) { return false; }
  }

  function ensureSchema() {
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_bi_pass_hash ON bi_passages(text_hash)');
    } catch (_) { /* existing builds may not have the column yet */ }
    ftsEnabled = hasFts(db) && tableExists('bi_passages');
    if (!ftsEnabled) return;
    try {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS bi_passages_ai AFTER INSERT ON bi_passages BEGIN
          INSERT INTO bi_passages_fts(rowid, text) VALUES (new.id, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS bi_passages_ad AFTER DELETE ON bi_passages BEGIN
          INSERT INTO bi_passages_fts(bi_passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
        END;
        CREATE TRIGGER IF NOT EXISTS bi_passages_au AFTER UPDATE ON bi_passages BEGIN
          INSERT INTO bi_passages_fts(bi_passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
          INSERT INTO bi_passages_fts(rowid, text) VALUES (new.id, new.text);
        END;
      `);
      ftsTriggered = true;
    } catch (_) {
      ftsTriggered = false; // fall back to explicit inserts below
    }
    if (!ftsTriggered) {
      try {
        db.exec(`INSERT INTO bi_passages_fts(rowid, text)
          SELECT p.id, p.text FROM bi_passages p
          WHERE NOT EXISTS (SELECT 1 FROM bi_passages_fts f WHERE f.rowid = p.id)`);
      } catch (_) { /* backfill is best effort */ }
    }
  }
  ensureSchema();

  function insertFts(id, textValue) {
    if (!ftsEnabled || ftsTriggered) return;
    try {
      // Explicit mirror insert when no trigger owns the sync.
      db.prepare('DELETE FROM bi_passages_fts WHERE rowid = ?').run(Number(id));
      db.prepare('INSERT INTO bi_passages_fts(rowid, text) VALUES (?, ?)').run(Number(id), String(textValue));
    } catch (_) { /* LIKE fallback remains available */ }
  }

  function deleteFts(row) {
    if (!ftsEnabled || ftsTriggered || !row) return;
    try {
      db.prepare("INSERT INTO bi_passages_fts(bi_passages_fts, rowid, text) VALUES ('delete', ?, ?)")
        .run(Number(row.id), String(row.text || ''));
    } catch (_) { /* non-fatal */ }
  }

  // --- helpers --------------------------------------------------------------

  function bookRow(bookId) {
    if (!tableExists('books')) return null;
    try { return db.prepare('SELECT id, title, path, page_count FROM books WHERE id = ?').get(Number(bookId)) || null; }
    catch (_) { return null; }
  }

  function documentFor(bookId) {
    let doc = null;
    try { doc = store.getDocument ? store.getDocument(Number(bookId)) : db.prepare('SELECT * FROM bi_documents WHERE book_id = ?').get(Number(bookId)); }
    catch (_) { doc = null; }
    const book = bookRow(bookId);
    if (!doc && book && store.upsertDocument) {
      try { doc = store.upsertDocument({ bookId: Number(bookId), docType: 'book', scanStatus: 'pending', metadata: { title: book.title } }); }
      catch (_) { /* proceed without a document row */ }
    }
    return { doc, book };
  }

  function loadNodes(documentId) {
    if (!tableExists('bi_structure_nodes')) return [];
    try {
      return db.prepare(`SELECT id, title, page_start, page_end, order_index, level, kind
        FROM bi_structure_nodes WHERE document_id = ? ORDER BY page_start, order_index`).all(Number(documentId)) || [];
    } catch (_) { return []; }
  }

  function nodeForPage(page, nodes, fallbackTitle) {
    let best = null;
    for (const node of nodes) {
      const start = node.page_start == null ? -Infinity : Number(node.page_start);
      const end = node.page_end == null ? Infinity : Number(node.page_end);
      if (start <= page && end >= page) {
        if (!best || (Number(node.level) || 0) >= (Number(best.level) || 0)) best = node;
      }
    }
    if (!best) {
      for (const node of nodes) {
        if (node.page_start == null || Number(node.page_start) > page) continue;
        if (!best || Number(node.page_start) > Number(best.page_start)) best = node;
      }
    }
    return { id: best ? best.id : null, title: (best && best.title) || fallbackTitle || '' };
  }

  function recognizeConcepts(text, contextText) {
    const found = [];
    const seen = new Set();
    for (const ring of ringsForTokens([...tokenize(text), ...tokenize(contextText)])) {
      if (seen.has(ring.id)) continue;
      seen.add(ring.id);
      found.push(ring.id);
      for (const surface of ring.surfaces.slice(0, 3)) {
        const s = String(surface);
        if (!seen.has(s)) { seen.add(s); found.push(s); }
      }
      if (found.length >= 14) break;
    }
    return found;
  }

  async function embedMany(texts) {
    if (!services.embeddings || embeddingsFailed || !texts.length) return [];
    try {
      const embedder = services.embeddings;
      const fn = typeof embedder.embed === 'function' ? embedder.embed
        : (typeof embedder.embedPassages === 'function' ? embedder.embedPassages : null);
      if (!fn) return [];
      const vectors = await fn.call(embedder, texts);
      if (!Array.isArray(vectors)) return [];
      return vectors.map((v) => (v && v.length ? Buffer.from(Float32Array.from(v).buffer) : null));
    } catch (_) {
      embeddingsFailed = true; // optional capability: degrade, never fail indexing
      return [];
    }
  }

  async function runIndex(ctx) {
    const payload = ctx.payload || {};
    const bookId = Number(payload.bookId || ctx.documentId);
    const { doc, book } = documentFor(bookId);
    const documentId = doc ? Number(doc.id) : bookId;
    const filePath = payload.filePath || (book && book.path) ||
      (doc && doc.metadata && (doc.metadata.path || doc.metadata.filePath)) || '';

    let fingerprint = payload.fingerprint || (doc && doc.fingerprint) || null;
    if (filePath && extractor && typeof extractor.fingerprint === 'function') {
      try {
        const fp = await extractor.fingerprint(filePath);
        if (fp && fp.sha256) fingerprint = fp.sha256;
      } catch (_) { /* keep the document fingerprint */ }
    }
    const cacheKey = `passages:index:${bookId}`;
    let cached = null;
    try { cached = store.readCache ? store.readCache(cacheKey) : null; } catch (_) { /* ignore */ }
    if (cached && fingerprint && cached.fingerprint === fingerprint && cached.count > 0) {
      return { bookId, documentId, fingerprint, indexed: 0, skipped: cached.count, unchanged: true, total: cached.count };
    }

    let pages = [];
    if (extractor && typeof extractor.pages === 'function') {
      pages = await extractor.pages(filePath, {
        onProgress: (info) => {
          try { ctx.progress(info && info.page ? info.page - 1 : 0, info && info.pages ? info.pages : 1, 'Extracting pages'); } catch (_) {}
        },
        shouldCancel: () => { try { return !!ctx.shouldCancel(); } catch (_) { return false; } }
      });
    }
    pages = Array.isArray(pages) ? pages : [];
    const chunks = extractor && typeof extractor.chunkPages === 'function'
      ? extractor.chunkPages(pages, { maxChars: opts.maxChars })
      : localChunks(pages, opts.maxChars);

    const nodes = loadNodes(documentId);
    const existingStmt = prepare(`SELECT id FROM bi_passages
      WHERE document_id = ? AND node_id IS ? AND page IS ? AND kind = ? AND text_hash = ? LIMIT 1`);
    const insertStmt = prepare(`INSERT INTO bi_passages
      (document_id, node_id, page, kind, text, text_hash, concepts_json, confidence, embedding)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    const toInsert = [];
    const seenKeys = new Set();
    for (let i = 0; i < chunks.length; i += 1) {
      if (i % 16 === 0) {
        if (ctx.shouldCancel && ctx.shouldCancel()) {
          return { bookId, documentId, fingerprint, indexed: toInsert.length, skipped: 0, total: chunks.length, cancelled: true };
        }
        try { ctx.progress(i, chunks.length, `Classifying passages ${i}/${chunks.length}`); } catch (_) {}
      }
      const chunk = chunks[i];
      const textValue = String(chunk.text || '').trim();
      if (textValue.length < 20) continue;
      const heading = headingOf(textValue);
      const node = nodeForPage(Number(chunk.page) || 0, nodes, heading);
      const classified = classifyPassage(textValue);
      const textHash = hashText(textValue);
      const key = `${classified.kind}|${chunk.page}|${textHash}|${node.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      if (node.id != null && existingStmt.get(documentId, Number(node.id), Number(chunk.page) || null, classified.kind, textHash)) continue;
      if (node.id == null && db.prepare('SELECT id FROM bi_passages WHERE document_id = ? AND page IS ? AND kind = ? AND text_hash = ? LIMIT 1')
        .get(documentId, Number(chunk.page) || null, classified.kind, textHash)) continue;
      const concepts = recognizeConcepts(textValue, node.title);
      const confidence = C.confidence([0.75, classified.confidence], [0.25, concepts.length ? C.CONFIDENCE.inferred : C.CONFIDENCE.extract]);
      toInsert.push({
        documentId, bookId, nodeId: node.id, chapter: node.title,
        page: Number(chunk.page) || null, kind: classified.kind,
        text: textValue, textHash, concepts, confidence
      });
    }

    const getGemini = () => {
      try {
        if (services && typeof services.get === 'function' && services.get('gemini')) return services.get('gemini');
        if (services && services.gemini) return services.gemini;
        return require('./gemini');
      } catch (_) { return null; }
    };

    if (toInsert.length > 0 && payload.useGemini !== false) {
      try {
        const gem = getGemini();
        const status = gem && typeof gem.getGeminiStatus === 'function' ? await gem.getGeminiStatus() : null;
        if (status && status.configured && status.enabled) {
          const gemKey = C.stableId('gemini:passages-concepts', String(bookId), String(fingerprint || ''));
          let conceptsByIndex = store.readCache ? store.readCache(gemKey) : null;
          if (!conceptsByIndex) {
            const sampleRows = toInsert.slice(0, 8).map((p, idx) => ({
              idx,
              kind: p.kind,
              text: p.text.slice(0, 450)
            }));
            const gemRes = await gem.generateJSON({
              system: 'You are FlipBook Book Intelligence. Extract 2-5 concise key concepts per passage.',
              schemaHint: '{"items":[{"idx":0,"concepts":["concept 1","concept 2"]}]}',
              prompt: `Book: ${(book && book.title) || `Book #${bookId}`}\nPassages:\n${JSON.stringify(sampleRows)}`,
              temperature: 0.15,
              maxTokens: 900
            });
            if (gemRes && gemRes.ok && gemRes.data && Array.isArray(gemRes.data.items)) {
              conceptsByIndex = {};
              for (const item of gemRes.data.items) {
                if (item && Number.isFinite(Number(item.idx)) && Array.isArray(item.concepts)) {
                  conceptsByIndex[Number(item.idx)] = item.concepts.map((c) => String(c).trim()).filter(Boolean).slice(0, 6);
                }
              }
              if (store.touchCache) store.touchCache(gemKey, conceptsByIndex, 7 * 24 * 3600 * 1000);
            }
          }
          if (conceptsByIndex && typeof conceptsByIndex === 'object') {
            for (const [idxStr, extra] of Object.entries(conceptsByIndex)) {
              const row = toInsert[Number(idxStr)];
              if (row && Array.isArray(extra) && extra.length) {
                row.concepts = [...new Set([...(row.concepts || []), ...extra])];
              }
            }
          }
        }
      } catch (_) { /* optional Gemini concept enrichment */ }
    }

    const vectors = await embedMany(toInsert.map((p) => p.text));
    let inserted = 0;
    let mirrored = 0;
    const insertedRows = [];
    const write = () => {
      for (let i = 0; i < toInsert.length; i += 1) {
        const p = toInsert[i];
        const info = insertStmt.run(
          p.documentId, p.nodeId, p.page, p.kind, p.text, p.textHash,
          JSON.stringify(p.concepts), p.confidence, vectors[i] || null
        );
        const id = Number(info.lastInsertRowid);
        inserted += 1;
        insertFts(id, p.text);
        insertedRows.push({ ...p, id });
      }
    };
    try {
      if (typeof store.tx === 'function') store.tx(write); else write();
    } catch (_) {
      // A concurrent indexer may have won a UNIQUE race; fall back to row-wise
      // inserts so one duplicate never kills the whole job.
      for (const p of toInsert) {
        try {
          const info = insertStmt.run(
            p.documentId, p.nodeId, p.page, p.kind, p.text, p.textHash,
            JSON.stringify(p.concepts), p.confidence, vectors[toInsert.indexOf(p)] || null
          );
          const id = Number(info.lastInsertRowid);
          inserted += 1;
          insertFts(id, p.text);
          insertedRows.push({ ...p, id });
        } catch (_) { /* duplicate or malformed row: skip */ }
      }
    }

    if (insertedRows.length) {
      let evidence = 0;
      for (const row of insertedRows) {
        if (evidence >= opts.maxEvidence) break;
        if (!row.concepts.length || !store.addEvidence) continue;
        try {
          store.addEvidence({
            entityType: 'passage', entityId: String(row.id),
            quote: row.text.slice(0, 240),
            sourceLocation: `book:${row.bookId} page:${row.page || ''}`,
            explanation: `concept recognition: ${row.concepts.slice(0, 6).join(', ')}`,
            confidence: C.clamp01(row.confidence * C.CONFIDENCE.inferred)
          });
          evidence += 1;
        } catch (_) { /* evidence is best effort */ }
      }
      mirrored = mirrorToUniversal(bookId, insertedRows);
    }

    const result = {
      bookId, documentId, fingerprint,
      indexed: inserted,
      skipped: Math.max(0, chunks.length - inserted),
      total: chunks.length,
      mirrored,
      fts: ftsEnabled
    };
    try {
      const value = { fingerprint, at: C.nowIso(), count: chunks.length || inserted, indexed: inserted };
      if (store.touchCache) store.touchCache(cacheKey, value);
      else db.prepare(`INSERT INTO bi_cache (key, value_json, expires_at) VALUES (?, ?, NULL)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`)
        .run(cacheKey, JSON.stringify(value));
    } catch (_) { /* cache is an optimisation only */ }
    fire(C.EVENTS.INDEX, { bookId, phase: 'done', processed: inserted, total: chunks.length });
    try { ctx.progress(chunks.length, chunks.length, 'Passages indexed'); } catch (_) {}
    return result;
  }

  function index(bookId) {
    const id = Number(bookId);
    if (!Number.isFinite(id) || id <= 0) throw new Error('passages.index needs a positive bookId');
    const { doc } = documentFor(id);
    if (!doc) throw new Error(`book ${id} has no bookintel document`);
    const filePath = bookRow(id) && bookRow(id).path ? bookRow(id).path : null;
    const payload = { bookId: id, documentId: Number(doc.id), filePath, fingerprint: doc.fingerprint || null };
    if (jobs && typeof jobs.register === 'function' && !jobs.__passagesRegistered) {
      try {
        jobs.register(INDEX_JOB, (ctx) => runIndex(ctx));
        jobs.__passagesRegistered = true;
      } catch (_) { /* already registered elsewhere */ }
    }
    if (jobs && typeof jobs.enqueue === 'function') {
      const job = jobs.enqueue(INDEX_JOB, {
        documentId: Number(doc.id),
        payload,
        idempotencyKey: C.stableId(INDEX_JOB, id, doc.fingerprint || '')
      });
      return Promise.resolve(job).then((j) => ({ jobId: j && j.id ? Number(j.id) : null, bookId: id }));
    }
    return runIndex({ payload, documentId: Number(doc.id), progress: () => {}, shouldCancel: () => false })
      .then((result) => ({ jobId: null, bookId: id, ...result }));
  }

  // --- mirrored feed into the existing universal search index ---------------
  function mirrorToUniversal(bookId, rows) {
    if (!opts.mirrorToUniversal) return 0;
    try {
      if (!tableExists('sx_doc') || !tableExists('sx_chunk')) return 0;
      const docId = `book:${Number(bookId)}`;
      if (!db.prepare('SELECT doc_id FROM sx_doc WHERE doc_id = ?').get(docId)) return 0;
      const exists = db.prepare('SELECT 1 FROM sx_chunk WHERE doc_id = ? AND page IS ? AND text = ? LIMIT 1');
      const insertChunk = db.prepare('INSERT INTO sx_chunk (doc_id, page, ord, kind, len, text) VALUES (?, ?, ?, ?, ?, ?)');
      const insertFtsChunk = tableExists('sx_chunk_fts')
        ? db.prepare('INSERT INTO sx_chunk_fts (rowid, text) VALUES (?, ?)') : null;
      const bumpTerm = tableExists('sx_term')
        ? db.prepare(`INSERT INTO sx_term (term, df) VALUES (?, 1)
            ON CONFLICT(term) DO UPDATE SET df = sx_term.df + 1`) : null;
      let count = 0;
      const work = () => {
        for (const row of rows) {
          if (exists.get(docId, row.page == null ? null : Number(row.page), row.text)) continue;
          const ord = Number(row.page || 0) * 100000 + (row.id % 100000);
          const info = insertChunk.run(docId, row.page == null ? null : Number(row.page), ord,
            `bookintel-${row.kind}`, String(row.text).length, String(row.text));
          const rid = Number(info.lastInsertRowid);
          if (insertFtsChunk) { try { insertFtsChunk.run(rid, String(row.text)); } catch (_) {} }
          if (bumpTerm) {
            for (const term of [...new Set(tokenize(row.text))].slice(0, 24)) {
              try { bumpTerm.run(term); } catch (_) {}
            }
          }
          count += 1;
        }
      };
      if (typeof store.tx === 'function') store.tx(work); else work();
      return count;
    } catch (_) { return 0; }
  }

  // --- corpus statistics ----------------------------------------------------
  function corpusStats() {
    let sig = '0:0';
    try {
      const row = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS m FROM bi_passages').get();
      sig = `${row.n}:${row.m}`;
    } catch (_) { /* no table: empty corpus */ }
    if (statsCache && statsSignature === sig) return statsCache;
    if (store.readCache) {
      try {
        const cached = store.readCache(`passages:stats:${sig}`);
        if (cached && cached.N != null && cached.df) {
          statsCache = cached; statsSignature = sig; return cached;
        }
      } catch (_) { /* ignore */ }
    }
    const df = {};
    let N = 0;
    let totalLen = 0;
    try {
      for (const row of db.prepare('SELECT id, text FROM bi_passages').all()) {
        const tokens = tokenize(String(row.text || ''));
        N += 1;
        totalLen += tokens.length;
        for (const term of new Set(tokens)) df[term] = (df[term] || 0) + 1;
      }
    } catch (_) { /* empty corpus */ }
    const stats = { N, avgdl: N ? totalLen / N : 1, df };
    statsCache = stats;
    statsSignature = sig;
    try { if (store.touchCache) store.touchCache(`passages:stats:${sig}`, stats, 10 * 60 * 1000); } catch (_) {}
    return stats;
  }

  // --- candidate retrieval --------------------------------------------------
  function matchExpression(terms) {
    return terms.slice(0, 48)
      .map((t) => `"${String(t).replace(/"/g, '""')}"*`)
      .join(' OR ');
  }

  function retrieveCandidates(query, expansion, filters) {
    const ids = [];
    const seen = new Set();
    const add = (rows) => {
      for (const row of rows || []) {
        const id = Number(row.id != null ? row.id : row.passageId);
        if (id && !seen.has(id)) { seen.add(id); ids.push(id); }
      }
    };

    if (ftsEnabled) {
      try {
        const expr = matchExpression(expansion);
        if (expr) {
          add(db.prepare(`SELECT f.rowid AS id FROM bi_passages_fts f
            WHERE bi_passages_fts MATCH ? ORDER BY bm25(bi_passages_fts) LIMIT ?`)
            .all(expr, Number(opts.candidateLimit) || 2000));
        }
      } catch (_) { /* fall through to queries/LIKE */ }
    }

    if (!ids.length) {
      let queries = services.queries || null;
      if (!queries) {
        try {
          const mod = require('./queries');
          if (mod && typeof mod.createBookIntelQueries === 'function') {
            queries = mod.createBookIntelQueries({ store, jobs, text: extractor, events, services });
          }
        } catch (_) { /* queries.js may not be wired yet */ }
      }
      if (queries && typeof queries.searchFallback === 'function') {
        try {
          const result = queries.searchFallback(String(query || ''), filters || {});
          add((result && result.results) || []);
        } catch (_) { /* LIKE fallback failed: use our own below */ }
      }
    }

    if (!ids.length && expansion.length) {
      const clauses = expansion.slice(0, 32).map(() => 'p.text LIKE ?').join(' OR ');
      const args = expansion.slice(0, 32).map((t) => `%${t}%`);
      try {
        add(db.prepare(`SELECT p.id FROM bi_passages p WHERE ${clauses} LIMIT ?`)
          .all(...args, Number(opts.candidateLimit) || 2000));
      } catch (_) { /* no passages table */ }
    }

    if (!ids.length && expansion.concepts && expansion.concepts.length) {
      // Pure concept query with no lexical overlap: bounded scan, filtered later.
      try {
        add(db.prepare('SELECT id FROM bi_passages ORDER BY id DESC LIMIT ?')
          .all(Number(opts.candidateLimit) || 2000));
      } catch (_) { /* no passages table */ }
    }
    return ids;
  }

  function loadRows(ids) {
    const hasBooks = tableExists('books');
    const select = `SELECT p.*, d.book_id AS d_book_id, d.metadata_json AS d_metadata,
      n.title AS node_title ${hasBooks ? ', b.title AS book_title' : ''}
      FROM bi_passages p
      LEFT JOIN bi_documents d ON d.id = p.document_id
      LEFT JOIN bi_structure_nodes n ON n.id = p.node_id
      ${hasBooks ? 'LEFT JOIN books b ON b.id = d.book_id' : ''}
      WHERE p.id = ?`;
    const stmt = prepare(select);
    const out = [];
    for (const id of ids) {
      try { const row = stmt.get(Number(id)); if (row) out.push(row); } catch (_) { /* skip */ }
    }
    return out;
  }

  function passesFilters(row, filters) {
    const f = filters || {};
    if (f.bookId != null && Number(row.book_id || row.d_book_id) !== Number(f.bookId)) return false;
    if (f.documentId != null && Number(row.document_id) !== Number(f.documentId)) return false;
    if (f.nodeId != null && Number(row.node_id) !== Number(f.nodeId)) return false;
    if (f.passageId != null && Number(row.id) !== Number(f.passageId)) return false;
    if (f.page != null && Number(row.page) !== Number(f.page)) return false;
    if (f.pageFrom != null && Number(row.page) < Number(f.pageFrom)) return false;
    if (f.pageTo != null && Number(row.page) > Number(f.pageTo)) return false;
    if (f.kind != null) {
      const kinds = Array.isArray(f.kind) ? f.kind.map(fold) : [fold(f.kind)];
      if (!kinds.includes(fold(row.kind))) return false;
    }
    if (f.kinds && Array.isArray(f.kinds) && !f.kinds.map(fold).includes(fold(row.kind))) return false;
    if (f.chapter && !fold(row.node_title || '').includes(fold(f.chapter))) return false;
    if (f.bookTitle && !fold(row.book_title || '').includes(fold(f.bookTitle))) return false;
    return true;
  }

  function vectorOf(blob) {
    if (!blob) return null;
    try {
      if (Buffer.isBuffer(blob)) return new Float32Array(blob.buffer, blob.byteOffset, Math.floor(blob.byteLength / 4));
      if (Array.isArray(blob)) return Float32Array.from(blob);
      if (blob instanceof Float32Array) return blob;
    } catch (_) { /* ignore malformed vectors */ }
    return null;
  }

  function cosine(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0; let na = 0; let nb = 0;
    for (let i = 0; i < a.length; i += 1) {
      dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i];
    }
    if (na <= 0 || nb <= 0) return 0;
    return Math.max(-1, Math.min(1, dot / (Math.sqrt(na) * Math.sqrt(nb))));
  }

  function syncQueryVector(query) {
    if (!services.embeddings || embeddingsFailed) return null;
    const embedder = services.embeddings;
    const fn = typeof embedder.embedSync === 'function' ? embedder.embedSync
      : (typeof embedder.embedOneSync === 'function' ? embedder.embedOneSync : null);
    if (!fn) return null;
    try { return Float32Array.from(fn.call(embedder, String(query))); } catch (_) { return null; }
  }

  function explanationFor(query, row, chapter, factors) {
    const base = explainMatch(query, {
      text: row.text, chapter, kind: row.kind,
      concepts: C.json(row.concepts_json, [])
    });
    const factorText = [];
    if (factors.lexical > 0) factorText.push(`BM25 lexical score ${factors.lexical.toFixed(3)}`);
    if (factors.concept > 0) factorText.push(`concept boost ${factors.concept.toFixed(3)}`);
    if (factors.context > 0) factorText.push(`heading context boost ${factors.context.toFixed(3)}`);
    if (factors.kind > 0) factorText.push(`passage-kind boost ${factors.kind.toFixed(3)}`);
    if (factors.semantic > 0) factorText.push(`embedding similarity ${factors.semantic.toFixed(3)}`);
    return {
      ...base,
      factors,
      summary: `${base.summary}${factorText.length ? `; ranked by ${factorText.join(', ')}` : ''}`
    };
  }

  function toResult(row, query, queryExpansion, stats, qTokens, qVector, scoreOverride) {
    const bookId = Number(row.book_id || row.d_book_id || 0);
    let meta = {};
    try { meta = C.json(row.d_metadata, {}); } catch (_) { meta = {}; }
    const bookTitle = row.book_title || meta.title || '';
    const chapter = row.node_title || headingOf(row.text) || '';
    const docTokens = tokenize(String(row.text || ''));
    const exactBm25 = bm25Score(qTokens, docTokens, stats);
    const expandedTerms = [...new Set(queryExpansion.filter((t) => !qTokens.includes(t)))].slice(0, 40);
    const expandedBm25 = bm25Score(expandedTerms, docTokens, stats);
    const lexical = exactBm25 + 0.35 * Math.min(expandedBm25, exactBm25 + 2);

    const passageRings = ringsForTokens(docTokens);
    const queryRings = new Map((queryExpansion.rings || []).map((r) => [r.id, r.w]));
    let concept = 0;
    const shared = [];
    for (const ring of passageRings) {
      if (queryRings.has(ring.id)) {
        concept += 0.22 * queryRings.get(ring.id) * Math.min(2, ring.hits);
        shared.push(ring.id);
      }
    }
    const contextTerms = tokenize(chapter).filter((t) => qTokens.includes(t) || queryExpansion.includes(t));
    const context = contextTerms.length ? 0.26 * (contextTerms.length / Math.max(1, tokenize(chapter).length)) : 0;
    const intent = queryKindIntent(query);
    const kind = intent && row.kind === intent ? 0.28 : (intent && row.kind === 'paragraph' ? 0 : 0);
    const semantic = qVector ? cosine(qVector, vectorOf(row.embedding)) : 0;
    const semanticBoost = semantic > 0 ? 0.4 * Math.max(0, semantic) : 0;
    const raw = scoreOverride == null ? lexical + concept + context + kind + semanticBoost : Number(scoreOverride);
    const score = Number.isFinite(raw) ? raw : 0;
    const explanation = explanationFor(query, row, chapter, {
      lexical: Number(lexical.toFixed(6)),
      concept: Number(concept.toFixed(6)),
      context: Number(context.toFixed(6)),
      kind: Number(kind.toFixed(6)),
      semantic: Number(semanticBoost.toFixed(6))
    });
    const snippetText = String(row.text || '');
    return {
      id: Number(row.id),
      passageId: Number(row.id),
      documentId: Number(row.document_id),
      bookId,
      bookTitle,
      chapter,
      nodeId: row.node_id == null ? null : Number(row.node_id),
      page: row.page == null ? null : Number(row.page),
      kind: row.kind,
      text: snippetText,
      concepts: C.json(row.concepts_json, []),
      confidence: Number(row.confidence) || 0,
      score: Number(score.toFixed(6)),
      relevanceScore: Number(score.toFixed(6)),
      relevance: C.clamp01(score / (score + 2)),
      relevanceExplanation: explanation,
      explanation: explanation.summary,
      matchedTerms: explanation.matchedTerms,
      matchedConcepts: explanation.matchedConcepts,
      navigation: { bookId, page: row.page == null ? null : Number(row.page), nodeId: row.node_id == null ? null : Number(row.node_id) },
      // universal-search compatible fields
      docId: `book:${bookId}`,
      title: bookTitle,
      snippet: snippetText.length > 300 ? `${snippetText.slice(0, 297)}...` : snippetText,
      chunkKind: row.kind,
      hasEmbedding: !!row.embedding
    };
  }

  function search(query, filters = {}) {
    const started = Date.now();
    const q = String(query == null ? '' : query).trim();
    const f = filters || {};
    const limit = Math.max(1, Math.min(Number(f.limit || opts.resultLimit) || opts.resultLimit, 500));
    const qTokens = tokenize(q);
    const expansion = synonymExpansion(q);
    if (!qTokens.length && !(expansion.concepts || []).length) {
      return { query: q, filters: f, results: [], total: 0, tookMs: 0 };
    }
    const stats = corpusStats();
    const qVector = syncQueryVector(q);
    const ids = retrieveCandidates(q, expansion, f);
    const rows = loadRows(ids).filter((row) => passesFilters(row, f));
    const scored = rows.map((row) => toResult(row, q, expansion, stats, qTokens, qVector));

    const deduped = [];
    const seen = new Set();
    for (const result of scored) {
      const key = `${result.documentId}|${result.page}|${fold(result.text).slice(0, 240)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(result);
    }
    const minScore = f.minScore == null ? -Infinity : Number(f.minScore);
    const kept = deduped.filter((r) => r.score >= minScore);
    kept.sort((a, b) => b.score - a.score || a.bookId - b.bookId || (a.page || 0) - (b.page || 0) || a.id - b.id);
    const offset = Math.max(0, Number(f.offset) || 0);
    const results = kept.slice(offset, offset + limit);
    return {
      query: q,
      filters: f,
      results,
      total: kept.length,
      concepts: expansion.concepts,
      expandedTerms: [...expansion].slice(0, 40),
      tookMs: Number((Date.now() - started).toFixed(2))
    };
  }

  function get(passageId) {
    const id = Number(passageId);
    if (!Number.isFinite(id)) return null;
    const rows = loadRows([id]);
    if (!rows.length) return null;
    const expansion = synonymExpansion(rows[0].text);
    return toResult(rows[0], '', expansion, corpusStats(), [], null, 0);
  }

  function related(passageId, filters = {}) {
    const id = Number(passageId);
    if (!Number.isFinite(id)) return [];
    const source = loadRows([id])[0];
    if (!source) return [];
    const sourceTokens = new Set(tokenize(String(source.text || '')));
    const sourceRings = new Set(ringsForTokens([...sourceTokens]).map((r) => r.id));
    const limit = Math.max(1, Math.min(Number(filters.limit) || 12, 100));
    let candidates = [];
    try {
      candidates = db.prepare(`SELECT id FROM bi_passages WHERE document_id = ? AND id <> ?
        ORDER BY ABS(COALESCE(page, 0) - ?) LIMIT 600`)
        .all(Number(source.document_id), id, Number(source.page) || 0);
    } catch (_) { return []; }
    const stats = corpusStats();
    const scored = [];
    for (const row of loadRows(candidates.map((c) => c.id))) {
      if (!passesFilters(row, filters)) continue;
      const tokens = new Set(tokenize(String(row.text || '')));
      let overlap = 0;
      for (const t of sourceTokens) if (tokens.has(t)) overlap += 1;
      const union = Math.max(1, sourceTokens.size + tokens.size - overlap);
      const rings = ringsForTokens([...tokens]);
      let sharedRings = 0;
      for (const ring of rings) if (sourceRings.has(ring.id)) sharedRings += 1;
      const proximity = source.node_id != null && row.node_id === source.node_id ? 0.12
        : (source.page != null && Math.abs(Number(row.page || 0) - Number(source.page)) <= 2 ? 0.06 : 0);
      const score = overlap / union + 0.18 * sharedRings + proximity;
      if (score <= 0) continue;
      scored.push(toResult(row, String(source.text || '').slice(0, 120), synonymExpansion(String(source.text || '').slice(0, 120)), stats, [], null, Number(score.toFixed(6))));
    }
    scored.sort((a, b) => b.score - a.score || a.id - b.id);
    return scored.slice(0, limit);
  }

  /** Map a passage hit onto the universal engine's hit shape for merging. */
  function asUniversalHit(result) {
    if (!result) return null;
    return {
      docId: result.docId,
      id: result.bookId,
      kind: 'book',
      title: result.bookTitle,
      page: result.page,
      chunkKind: result.chunkKind,
      snippet: result.snippet,
      matchedTerms: result.matchedTerms,
      score: result.score,
      relevance: result.relevance,
      concepts: result.matchedConcepts,
      navigation: result.navigation,
      passageId: result.passageId
    };
  }

  async function explain(passage, bookTitle = '', mode = 'clear') {
    const gem = (services && typeof services.get === 'function' && services.get('gemini'))
      || (services && services.gemini)
      || require('./gemini');
    return gem.explainPassage(passage, bookTitle, mode);
  }

  return {
    name: 'passages',
    index,
    search,
    get,
    related,
    explain,
    asUniversalHit,
    mirrorToUniversal,
    corpusStats,
    statistics: () => ({
      passages: (() => { try { return Number(db.prepare('SELECT COUNT(*) AS n FROM bi_passages').get().n); } catch (_) { return 0; } })(),
      fts: ftsEnabled,
      triggers: ftsTriggered,
      embeddings: !!(services.embeddings && !embeddingsFailed)
    })
  };
}

module.exports = {
  createPassagesService,
  bm25Score,
  synonymExpansion,
  explainMatch,
  classifyPassage,
  localChunks,
  ringsForTokens,
  queryKindIntent,
  INDEX_JOB
};
