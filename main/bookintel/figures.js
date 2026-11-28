'use strict';

// FEATURE 36 — Scientific Diagram, Figure & Table Intelligence.
// Cue-based detection from extracted text + optional injected OCR/adapters.
const C = require('./contracts');

const CAPTION = /^(figure|fig\.?|table|plate|chart|diagram|schematic|illustration|map|graph)\s*([0-9]+(?:\.[0-9]+)*)?\s*[:.\-–—]?\s*(.*)$/i;
const KIND_WORDS = {
  graph: /\b(graph|plot|spectrum|curve|axis|axes|wavelength|frequency)\b/i,
  chart: /\b(chart|bar chart|pie chart|histogram|distribution)\b/i,
  flowchart: /\b(flowchart|flow chart|process flow|decision tree)\b/i,
  circuit: /\b(circuit|resistor|capacitor|transistor|schematic diagram)\b/i,
  map: /\b(map|latitude|longitude|contour|geographic)\b/i,
  plot: /\b(scatter|plot|phase space|log scale)\b/i,
  table: /\b(table|column|row|header)\b/i,
  setup: /\b(experiment|apparatus|setup|instrument|detector|telescope)\b/i,
  schematic: /\b(schematic|block diagram|architecture)\b/i,
  diagram: /\b(diagram|illustration|figure)\b/i
};

function parseCaption(text) {
  const s = String(text || '').trim();
  const m = s.match(CAPTION);
  if (!m) return { kind: null, number: null, caption: s, confidence: 0.25 };
  const kind = /^table/i.test(m[1]) ? 'table' : 'illustration';
  return { kind, number: m[2] || null, caption: (m[3] || s).trim(), confidence: m[2] ? 0.8 : 0.5 };
}

function classifyFigure(caption, nearbyText = '') {
  const s = `${caption || ''} ${nearbyText || ''}`;
  for (const [kind, re] of Object.entries(KIND_WORDS)) if (re.test(s)) return { kind, confidence: 0.75 };
  const parsed = parseCaption(caption);
  return { kind: parsed.kind || 'illustration', confidence: parsed.confidence };
}

function tableFromText(text) {
  // Preserve inter-column whitespace — collapsing it destroys the column
  // boundaries we need to detect. Only trim line ends.
  const lines = String(text || '').split('\n').map((l) => l.replace(/[\t ]+$/, '').replace(/^[\t ]+/, '')).filter((l) => l.length > 0);
  if (lines.length < 2) return { headers: [], rows: [], confidence: 0, uncertain: true };
  const split = (line) => line.split(/\s{2,}|\t+/).map((c) => c.trim()).filter(Boolean);
  const raw = lines.map(split);
  const cols = Math.max(...raw.map((r) => r.length));
  if (cols < 2) return { headers: [], rows: [], confidence: 0.2, uncertain: true };
  const firstIsHeader = raw[0].length === cols && !raw[0].every((c) => /^-?\d+(?:\.\d+)?$/.test(c));
  const headers = firstIsHeader ? raw[0] : Array.from({ length: cols }, () => null);
  const rows = raw.slice(firstIsHeader ? 1 : 0).map((r) => Array.from({ length: cols }, (_, i) => (r[i] == null || r[i] === '' ? null : r[i])));
  const missing = rows.reduce((n, r) => n + r.filter((c) => c == null).length, 0);
  return { headers, rows, confidence: C.clamp01(0.8 - missing / (rows.length * cols + 1)), uncertain: missing > 0 };
}

function describe(caption, nearby, kind) {
  const c = String(caption || '').trim();
  const n = String(nearby || '').trim().replace(/\s+/g, ' ');
  if (!c && !n) return { description: 'No caption or surrounding text was extracted.', uncertain: true };
  const base = c || n.slice(0, 240);
  return { description: `${kind ? kind[0].toUpperCase() + kind.slice(1) + ': ' : ''}${base}`, uncertain: !c };
}

function createFiguresService({ store, jobs, text, events = () => {}, services } = {}) {
  if (!store) throw new Error('figures service needs store');
  const { db } = store;
  const emit = (name, payload) => { try { events(name, payload); } catch (_) {} };

  function resolvePath(bookId) {
    if (services && typeof services.getBook === 'function') {
      const b = services.getBook(bookId);
      if (b && (b.path || b.filePath)) return b.path || b.filePath;
    }
    try {
      const row = store.db.prepare('SELECT path FROM books WHERE id = ?').get(Number(bookId));
      return row && row.path ? row.path : null;
    } catch (_) { return null; }
  }

  function shape(r) {
    const caption = r.caption || '';
    const nearby = r.nearby_text || '';
    const kind = r.kind || 'illustration';
    const desc = describe(caption, nearby, kind);
    return {
      id: r.id, figureId: r.id, documentId: r.document_id, bookId: r.document_id,
      page: r.page, nodeId: r.node_id, kind, caption, nearbyText: nearby,
      ocrText: r.ocr_text, imagePath: r.image_path || null, image_path: r.image_path || null,
      table: C.json(r.table_json, null), tableJson: r.table_json || null,
      concepts: C.json(r.concepts_json, []), confidence: Number(r.confidence) || 0,
      uncertain: (Number(r.confidence) || 0) < 0.5 || desc.uncertain,
      description: desc.description,
      navigation: { bookId: r.document_id, page: r.page, nodeId: r.node_id }
    };
  }

  function list(filters = {}) {
    const clauses = [];
    const args = [];
    if (filters.bookId != null) { clauses.push('document_id = ?'); args.push(Number(filters.bookId)); }
    if (filters.page != null) { clauses.push('page = ?'); args.push(Number(filters.page)); }
    if (filters.kind) { clauses.push('kind = ?'); args.push(String(filters.kind)); }
    const limit = Math.max(1, Math.min(500, Number(filters.limit) || 200));
    const rows = db.prepare(`SELECT * FROM bi_figures ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''} ORDER BY page, id LIMIT ?`).all(...args, limit);
    return { figures: rows.map(shape), items: rows.map(shape), total: rows.length };
  }

  function search(query) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return { results: [], total: 0 };
    const rows = db.prepare('SELECT * FROM bi_figures LIMIT 2000').all();
    const results = rows.filter((r) => {
      const hay = `${r.caption || ''} ${r.nearby_text || ''} ${r.ocr_text || ''} ${r.table_json || ''} ${r.kind || ''}`.toLowerCase();
      return hay.includes(q);
    }).map(shape);
    return { results, figures: results, total: results.length };
  }

  function get(id) {
    const r = db.prepare('SELECT * FROM bi_figures WHERE id = ?').get(Number(id));
    return r ? shape(r) : null;
  }

  function compare(a, b) {
    const fa = typeof a === 'object' ? a : get(a);
    const fb = typeof b === 'object' ? b : get(b);
    if (!fa || !fb) return { similarities: [], differences: [], confidence: 0, evidence: [], navigation: [] };
    const similarity = C.clamp01(
      (fa.kind === fb.kind ? 0.4 : 0) +
      (fa.concepts || []).filter((c) => (fb.concepts || []).includes(c)).length * 0.15 +
      (String(fa.caption || '').toLowerCase() === String(fb.caption || '').toLowerCase() ? 0.3 : 0)
    );
    return {
      similarity, confidence: similarity,
      similarities: fa.kind === fb.kind ? [{ label: `Both are ${fa.kind}`, source: [fa.navigation, fb.navigation] }] : [],
      differences: fa.kind !== fb.kind ? [{ label: `Different kinds: ${fa.kind} vs ${fb.kind}`, source: [fa.navigation, fb.navigation] }] : [],
      evidence: [fa.caption, fb.caption].filter(Boolean),
      navigation: [fa.navigation, fb.navigation],
      note: 'Similarity is based on captions, concepts and kind only; image identity was not verified.'
    };
  }

  function extractOnPages(bookId, pages, ctx) {
    const out = [];
    for (const p of pages || []) {
      if (ctx && ctx.shouldCancel && ctx.shouldCancel()) break;
      const lines = String(p.text || '').split('\n').map((l) => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i += 1) {
        const parsed = parseCaption(lines[i]);
        if (!parsed.number && !/^(table|figure|fig\.)/i.test(lines[i])) continue;
        const nearby = lines.slice(Math.max(0, i - 2), i + 4).join(' ').slice(0, 800);
        const cls = classifyFigure(lines[i], nearby);
        const kind = /^table/i.test(lines[i]) ? 'table' : cls.kind;
        const tableJson = kind === 'table' ? JSON.stringify(tableFromText(lines.slice(i, Math.min(lines.length, i + 12)).join('\n'))) : null;
        const confidence = C.confidence([0.7, parsed.confidence], [0.3, cls.confidence]);
        out.push({ page: p.page, kind, caption: parsed.caption || lines[i], nearby, tableJson, confidence });
      }
      if (ctx && ctx.progress) ctx.progress(out.length, pages.length, 'Extracting figures');
    }
    return out;
  }

  function persist(bookId, found) {
    const doc = store.getDocument(bookId);
    const documentId = doc ? doc.id : Number(bookId);
    let created = 0;
    const insert = db.prepare(`INSERT OR IGNORE INTO bi_figures
      (document_id, page, node_id, kind, image_path, caption, nearby_text, ocr_text, table_json, concepts_json, confidence)
      VALUES (?, ?, NULL, ?, NULL, ?, ?, NULL, ?, '[]', ?)`);
    for (const f of found) {
      const info = insert.run(documentId, f.page, f.kind, f.caption || null, f.nearby || null, f.tableJson || null, f.confidence);
      created += info.changes;
      if (info.changes) store.addEvidence({ entityType: 'figure', entityId: String(documentId + ':' + f.page + ':' + f.kind), quote: f.caption, sourceLocation: `page ${f.page}`, explanation: 'caption cue extraction', confidence: f.confidence });
    }
    emit(C.EVENTS.INDEX, { bookId: Number(bookId), figures: created });
    return { bookId: Number(bookId), created, total: found.length };
  }

  function extract(bookId) {
    const filePath = resolvePath(bookId);
    const handler = async (ctx) => {
      const pages = filePath ? await text.pages(filePath, {
        from: 1, to: 2000,
        onProgress: ({ page, pages: total }) => ctx.progress(page, total, 'Scanning pages'),
        shouldCancel: ctx.shouldCancel
      }) : [];
      const found = extractOnPages(bookId, pages, ctx);
      return persist(bookId, found);
    };
    if (jobs) {
      jobs.register('figures', handler);
      const p = jobs.enqueue('figures', { documentId: Number(bookId), payload: { bookId: Number(bookId) }, idempotencyKey: C.stableId('figures', String(bookId)) });
      return Promise.resolve(p).then((j) => ({ jobId: j.id, bookId: Number(bookId) }));
    }
    return Promise.resolve(handler({ progress() {}, shouldCancel: () => false, payload: {} })).then(() => list({ bookId }));
  }

  return { name: 'figures', extract, list, search, compare, get };
}

module.exports = { createFiguresService, parseCaption, classifyFigure, tableFromText, describe };
