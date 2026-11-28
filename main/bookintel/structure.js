'use strict';

// FEATURE 34 — Automatic Chapter & Document Structure Recovery.
// Multi-signal heading detection; no invented structure.
const C = require('./contracts');

const NUMBERED = /^(\d+(?:\.\d+)*|[IVXLCDM]+)\.?\s+(.+)$/;
const TOC_LINE = /^(.*?)\.{2,}\s*(\d+)\s*$/;
const LABELS = /^(chapter|section|appendix|references|bibliography|conclusion|introduction|index|foreword|preface|abstract)\b/i;

function normalizeLine(line) { return String(line || '').trim().replace(/\s+/g, ' '); }

function classifyHeading(line, context = {}) {
  const text = normalizeLine(line);
  if (!text || text.length > 160) return { isHeading: false, confidence: 0, reasons: [] };
  const reasons = [];
  let score = 0;
  const numbered = text.match(NUMBERED);
  if (numbered) {
    reasons.push('numbered prefix');
    score += 0.3;
    const dots = (numbered[1].match(/\./g) || []).length;
    score += dots === 0 ? 0.18 : dots === 1 ? 0.12 : 0.06;
  }
  if (LABELS.test(text)) { reasons.push('structural label'); score += 0.3; }
  if (context.allCaps || (/^[A-Z0-9][A-Z0-9 ,:;'\-]{3,}$/.test(text) && !/\b(the|and|of|for)\b/i.test(text))) {
    reasons.push('all caps'); score += 0.12;
  }
  if (context.prevBlank) { reasons.push('preceded by blank'); score += 0.1; }
  if (context.nextBlank) { reasons.push('followed by blank'); score += 0.08; }
  if (context.fontSize && context.bodyFontSize && context.fontSize > context.bodyFontSize * 1.08) {
    reasons.push('larger font'); score += 0.18;
  }
  if (context.bold) { reasons.push('bold'); score += 0.12; }
  if (context.repeated) { reasons.push('repeated header/footer'); score -= 0.4; }
  if (/[.?!]$/.test(text) && text.split(/\s+/).length > 8) { reasons.push('sentence-like'); score -= 0.2; }
  const level = numbered && (numbered[1].match(/\./g) || []).length > 0
    ? (numbered[1].match(/\./g) || []).length
    : LABELS.test(text) && /^(chapter|appendix)/i.test(text) ? 0 : context.level != null ? Number(context.level) : 1;
  return { isHeading: score >= 0.42 && !context.repeated, confidence: C.clamp01(score), reasons, level: Math.max(0, Math.min(6, Math.round(level))), title: text };
}

function findTocPages(pages) {
  const out = [];
  for (const p of pages || []) {
    const lines = String(p.text || '').split('\n').map(normalizeLine).filter(Boolean);
    const hits = lines.filter((l) => TOC_LINE.test(l)).length;
    if (hits >= 3 && /contents|table of contents|contents/i.test(lines.slice(0, 6).join(' '))) {
      out.push({ page: p.page, confidence: 0.8, lines: hits });
    } else if (hits >= 5) {
      out.push({ page: p.page, confidence: 0.55, lines: hits });
    }
  }
  return out;
}

function buildHierarchy(candidates) {
  const items = (candidates || []).filter((c) => c && c.title).map((c) => ({
    id: c.id || C.stableId('node', c.title, c.page || 0),
    title: c.title, kind: c.kind || 'section', page: c.page || 1,
    level: Math.max(0, Math.min(6, Number(c.level) || 0)), confidence: C.clamp01(c.confidence != null ? c.confidence : 0.5)
  })).sort((a, b) => a.page - b.page || a.level - b.level);
  const root = { id: 'root', children: [] };
  const stack = [{ level: -1, node: root }];
  for (const item of items) {
    let node = item;
    if (item.level === 0) {
      node = { ...item, children: [] };
      root.children.push(node);
      stack.length = 1;
      stack.push({ level: 0, node });
    } else {
      while (stack.length > 1 && stack[stack.length - 1].level >= item.level) stack.pop();
      const parent = stack[stack.length - 1].node || root;
      node = { ...item, children: [] };
      (parent.children || (parent.children = [])).push(node);
      stack.push({ level: item.level, node });
    }
  }
  return root.children;
}

function createStructureService({ store, jobs, text, events = () => {}, services } = {}) {
  if (!store) throw new Error('structure service needs store');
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

  function rows(bookId) {
    return db.prepare('SELECT * FROM bi_structure_nodes WHERE document_id = ? ORDER BY order_index, id').all(Number(bookId));
  }

  function tree(bookId) {
    const list = rows(bookId);
    if (!list.length) return { bookId: Number(bookId), nodes: [], total: 0 };
    const byId = new Map(list.map((r) => [r.id, { ...r, children: [] }]));
    const roots = [];
    for (const node of byId.values()) {
      if (node.parent_id && byId.has(node.parent_id)) byId.get(node.parent_id).children.push(node);
      else roots.push(node);
    }
    return { bookId: Number(bookId), nodes: roots, total: list.length };
  }

  function navigate(bookId, nodeId) {
    const r = db.prepare('SELECT * FROM bi_structure_nodes WHERE document_id = ? AND id = ?').get(Number(bookId), Number(nodeId));
    if (!r) return { bookId: Number(bookId), nodeId: Number(nodeId), page: null, found: false };
    return { bookId: Number(bookId), nodeId: r.id, title: r.title, page: r.page_start, path: null, found: true };
  }

  function search(bookId, q) {
    const query = normalizeLine(q).toLowerCase();
    const hits = rows(bookId)
      .filter((r) => normalizeLine(r.title).toLowerCase().includes(query) || normalizeLine(r.summary).toLowerCase().includes(query))
      .map((r) => ({ nodeId: r.id, title: r.title, page: r.page_start, kind: r.kind, confidence: Number(r.confidence) || 0 }));
    return { bookId: Number(bookId), query: String(q || ''), results: hits, items: hits, total: hits.length };
  }

  function summary(bookId, nodeId) {
    const r = db.prepare('SELECT * FROM bi_structure_nodes WHERE document_id = ? AND id = ?').get(Number(bookId), Number(nodeId));
    return r ? { nodeId: r.id, title: r.title, summary: r.summary || '', concepts: C.json(r.concepts_json, []) } : { nodeId: Number(nodeId), summary: '', concepts: [] };
  }

  function detectFromPages(pages) {
    const toc = findTocPages(pages);
    const counts = new Map();
    for (const p of pages || []) {
      for (const line of String(p.text || '').split('\n')) {
        const n = normalizeLine(line);
        if (n) counts.set(n, (counts.get(n) || 0) + 1);
      }
    }
    const repeated = new Set([...counts.entries()].filter(([, n]) => n >= Math.max(3, pages.length * 0.4)).map(([l]) => l));
    const candidates = [];
    let emptyPages = 0;
    for (const p of pages || []) {
      const lines = String(p.text || '').split('\n').map(normalizeLine);
      if (String(p.text || '').trim().length < 12) emptyPages += 1;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line || repeated.has(line)) continue;
        const h = classifyHeading(line, {
          prevBlank: !lines[i - 1], nextBlank: !lines[i + 1],
          repeated: repeated.has(line), page: p.page
        });
        if (h.isHeading) candidates.push({ ...h, kind: h.level === 0 ? 'chapter' : 'section', page: p.page, pageStart: p.page, confidence: h.confidence });
      }
    }
    const scanned = pages.length && emptyPages / pages.length > 0.7;
    if (scanned) return { nodes: [], pageCount: pages.length, confidence: 0.2, scanned: true, reasons: ['insufficient text for reliable structure'] };
    const tocEvidence = toc.length ? { pages: toc.map((t) => t.page), confidence: 0.6 } : null;
    // Merge TOC entries when present: they carry explicit page numbers.
    if (tocEvidence) {
      for (const t of toc) {
        for (const line of String((pages.find((p) => p.page === t.page) || {}).text || '').split('\n')) {
          const m = normalizeLine(line).match(TOC_LINE);
          if (!m) continue;
          const h = classifyHeading(m[1], { page: Number(m[2]) });
          candidates.push({ ...h, title: normalizeLine(m[1]), kind: 'chapter', page: Number(m[2]), pageStart: Number(m[2]), confidence: C.clamp01(0.6 + h.confidence * 0.3), source: 'toc' });
        }
      }
    }
    const seen = new Set();
    const unique = candidates.filter((c) => {
      const k = `${c.title}|${c.page}`;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    });
    return { nodes: buildHierarchy(unique), flat: unique, pageCount: pages.length, confidence: unique.length ? C.clamp01(0.5 + Math.min(0.3, unique.length / 100)) : 0.2, scanned: false, toc: tocEvidence };
  }

  function detect(pages) { return detectFromPages(pages || []); }

  function persist(bookId, detection) {
    const flat = detection.flat || [];
    db.prepare('DELETE FROM bi_structure_nodes WHERE document_id = ?').run(Number(bookId));
    const order = [];
    const insert = (node, parentId, index) => {
      const info = db.prepare(`INSERT INTO bi_structure_nodes
        (document_id, parent_id, kind, title, page_start, page_end, order_index, level, confidence, evidence_json, summary, concepts_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        Number(bookId), parentId || null, node.kind || 'section', node.title || null,
        node.pageStart || node.page || null, node.pageEnd || null, index, node.level || 0,
        node.confidence || 0, JSON.stringify(node.reasons || []), node.summary || null, JSON.stringify(node.concepts || [])
      );
      const id = Number(info.lastInsertRowid);
      order.push(id);
      for (const [i, child] of (node.children || []).entries()) insert(child, id, i);
    };
    for (const [i, node] of (detection.nodes || []).entries()) insert(node, null, i);
    emit(C.EVENTS.STRUCTURE, { bookId: Number(bookId), nodes: order.length });
    return { bookId: Number(bookId), nodes: order.length, confidence: detection.confidence };
  }

  function rebuild(bookId) {
    const filePath = resolvePath(bookId);
    const handler = async (ctx) => {
      const pages = filePath ? await text.pages(filePath, {
        from: 1, to: 2000,
        onProgress: ({ page, pages: total }) => ctx.progress(page, total, 'Detecting structure'),
        shouldCancel: ctx.shouldCancel
      }) : [];
      if (ctx.shouldCancel()) return { cancelled: true };
      const detection = detectFromPages(pages);
      const result = persist(bookId, detection);
      store.touchCache(C.stableId('structure', String(bookId)), { at: C.nowIso() }, 24 * 3600 * 1000);
      return result;
    };
    if (jobs) {
      jobs.register('structure', handler);
      const p = jobs.enqueue('structure', { documentId: Number(bookId), payload: { bookId: Number(bookId) }, idempotencyKey: C.stableId('structure', String(bookId), 'rebuild') });
      return Promise.resolve(p).then((j) => ({ jobId: j.id, bookId: Number(bookId) }));
    }
    return Promise.resolve(handler({ progress() {}, shouldCancel: () => false, payload: {} })).then(() => tree(bookId));
  }

  return { name: 'structure', rebuild, tree, navigate, search, summary, detect };
}

module.exports = { createStructureService, classifyHeading, buildHierarchy, findTocPages };
