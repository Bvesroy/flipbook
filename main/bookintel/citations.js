'use strict';

// FEATURE 38 — Automatic Citation & Bibliography Intelligence.
// Local parsing first; external resolvers are optional injected adapters.
const C = require('./contracts');

function parseReference(text) {
  const raw = String(text || '').trim().replace(/\s+/g, ' ');
  if (!raw) return { raw: '', authors: [], year: null, title: null, venue: null, doi: null, url: null, arxiv: null, uncertain: true, confidence: 0 };
  const doi = (raw.match(/\b(10\.\d{4,9}\/[^\s,;)]+)/i) || [])[1] || null;
  const url = (raw.match(/\bhttps?:\/\/[^\s,;)]+/i) || [])[1] || null;
  const arxiv = (raw.match(/\barXiv:\s*([0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i) || [])[1] || null;
  const yearMatch = raw.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : null;
  // Work on a copy with parenthetical years removed, but keep initials intact.
  let rest = raw.replace(/\(\s*(1[5-9]\d{2}|20\d{2})\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = rest.split(/\.\s+/).filter((p) => p.trim());
  let authorPart = parts.shift() || '';
  const authors = authorPart.split(/,\s*|\s+and\s+/i)
    .map((a) => a.replace(/\s*\([^)]*\)/g, '').replace(/[.;,]+$/g, '').trim())
    .filter((a) => a && /^[A-ZÀ-Ý]/.test(a)).slice(0, 8);
  const title = parts.shift() || (authors.length ? null : rest.slice(0, 160));
  const venue = parts.shift() || null;
  const uncertain = !title || !year || authors.length === 0;
  return {
    raw, authors, year, title, venue, doi, url, arxiv,
    targetType: /\b(journal|proc|vol\.|pp\.)/i.test(raw) ? 'paper' : /\b(book|press|publisher)\b/i.test(raw) ? 'book' : 'unknown',
    uncertain,
    confidence: C.clamp01((title ? 0.35 : 0) + (year ? 0.25 : 0) + (authors.length ? 0.25 : 0) + (doi || url || arxiv ? 0.15 : 0))
  };
}

function normalizeCitation(ref) {
  return {
    title: C.clamp01 ? String(ref.title || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ') : '',
    authors: (ref.authors || []).map((a) => String(a).toLowerCase().trim()),
    year: ref.year || null,
    doi: (ref.doi || '').toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, ''),
    arxiv: ref.arxiv || null
  };
}

function citationSignature(ref) {
  const n = normalizeCitation(ref);
  return C.stableId(n.doi || n.arxiv || n.title, n.authors.slice(0, 3).join('|'), n.year || '');
}

function createCitationsService({ store, jobs, text, events = () => {}, services } = {}) {
  if (!store) throw new Error('citations service needs store');
  const { db } = store;
  const emit = (name, payload) => { try { events(name, payload); } catch (_) {} };

  function resolvePath(bookId) {
    if (services && typeof services.getBook === 'function') {
      const b = services.getBook(bookId);
      if (b && (b.path || b.filePath)) return b.path || b.filePath;
    }
    try {
      const row = db.prepare('SELECT path FROM books WHERE id = ?').get(Number(bookId));
      return row && row.path ? row.path : null;
    } catch (_) { return null; }
  }

  function shape(r) {
    return {
      id: r.id, citationId: r.id, bookId: r.source_document_id, documentId: r.source_document_id,
      page: r.page, rawText: r.raw_text, raw: r.raw_text,
      targetType: r.target_type, title: r.target_title, authors: C.json(r.authors_json, []),
      year: r.year, doi: r.doi, url: r.url, venue: r.venue, externalId: r.external_id,
      verified: !!r.verified, matchConfidence: Number(r.match_confidence) || 0,
      resolved: C.json(r.resolved_json, {}),
      uncertain: !r.verified,
      navigation: { bookId: r.source_document_id, page: r.page }
    };
  }

  function list(bookId) {
    const rows = db.prepare('SELECT * FROM bi_citations WHERE source_document_id = ? ORDER BY page, id').all(Number(bookId));
    return { citations: rows.map(shape), items: rows.map(shape), total: rows.length };
  }

  function get(id) {
    const r = db.prepare('SELECT * FROM bi_citations WHERE id = ?').get(Number(id));
    return r ? shape(r) : null;
  }

  function inLibrary(id) {
    const c = get(id);
    if (!c) return { matches: [], found: false };
    if (!c.doi && !c.title) return { matches: [], found: false };
    const rows = db.prepare('SELECT id, title, author FROM books WHERE (? AND lower(title) LIKE ?) OR (? AND lower(title) LIKE ?) LIMIT 20').all(
      c.title ? 1 : 0, `%${String(c.title || '').toLowerCase().slice(0, 60)}%`,
      c.doi ? 1 : 0, `%${String(c.title || '').toLowerCase().slice(0, 40)}%`
    );
    const matches = rows.filter((b) => b.id !== c.bookId).map((b) => ({ bookId: b.id, title: b.title, author: b.author }));
    return { matches, found: matches.length > 0 };
  }

  async function resolve(id) {
    const c = get(id);
    if (!c) return null;
    const resolver = services && (services.citationResolver || services.resolver);
    if (!resolver || typeof resolver.resolve !== 'function' || (!c.doi && !c.title)) {
      return { ...c, verified: false, note: 'No verified resolver available; local parse only.' };
    }
    try {
      const result = await resolver.resolve({ doi: c.doi, title: c.title, authors: c.authors, year: c.year });
      if (!result || !result.title) return { ...c, verified: false, note: 'Resolver returned no match.' };
      db.prepare('UPDATE bi_citations SET verified = 1, match_confidence = ?, resolved_json = ?, target_title = COALESCE(?, target_title), year = COALESCE(?, year) WHERE id = ?')
        .run(Number(result.confidence) || 0.9, JSON.stringify(result), result.title || null, result.year || null, Number(id));
      emit(C.EVENTS.CITATIONS, { id: Number(id), verified: true });
      return get(id);
    } catch (_) {
      return { ...c, verified: false, note: 'Resolver failed; local parse retained.' };
    }
  }

  function network(bookIds) {
    const ids = (bookIds || []).map(Number).filter(Boolean);
    if (!ids.length) return { nodes: [], edges: [] };
    const ph = ids.map(() => '?').join(',');
    const cites = db.prepare(`SELECT * FROM bi_citations WHERE source_document_id IN (${ph})`).all(...ids);
    const sigs = new Map();
    for (const c of cites) {
      const sig = citationSignature(shape(c));
      sigs.set(sig, (sigs.get(sig) || 0) + 1);
    }
    const nodes = cites.map((c) => ({
      id: c.id, label: shape(c).title || shape(c).rawText.slice(0, 60),
      kind: 'citation', page: c.page, source: c.source_document_id,
      verified: !!c.verified, shared: (sigs.get(citationSignature(shape(c))) || 0) > 1
    }));
    const edges = [];
    for (const c of cites) {
      const e = db.prepare('SELECT citing_document_id, citation_id, context_page FROM bi_citation_edges WHERE citation_id = ?').all(c.id);
      for (const row of e) edges.push({ source: row.citing_document_id, target: c.id, page: row.context_page });
    }
    return { nodes, edges, shared: nodes.filter((n) => n.shared).length };
  }

  function shared() {
    const rows = db.prepare('SELECT * FROM bi_citations').all();
    const map = new Map();
    for (const r of rows) {
      const sig = citationSignature(shape(r));
      if (!map.has(sig)) map.set(sig, []);
      map.get(sig).push(shape(r));
    }
    return [...map.entries()]
      .filter(([, items]) => new Set(items.map((i) => i.bookId)).size > 1)
      .map(([sig, items]) => ({ signature: sig, title: items[0].title || items[0].rawText.slice(0, 80), books: [...new Set(items.map((i) => i.bookId))], count: items.length, items }))
      .sort((a, b) => b.count - a.count);
  }

  function influential() {
    return shared().map((s) => ({ ...s, influence: s.count, confidence: C.clamp01(s.count / 10) }));
  }

  function extractOnPages(bookId, pages, ctx) {
    const found = [];
    for (const p of pages || []) {
      if (ctx && ctx.shouldCancel && ctx.shouldCancel()) break;
      const text = String(p.text || '');
      // Bibliography sections are usually late in the document.
      if (/references|bibliography|works cited|literature cited/i.test(text.slice(0, 500)) || p.page > 0) {
        for (const line of text.split('\n')) {
          const s = line.trim();
          if (s.length < 20 || s.length > 500) continue;
          const ref = parseReference(s);
          if (!ref.title && !ref.doi && !ref.arxiv) continue;
          found.push({ page: p.page, raw: ref.raw, ref });
        }
      }
      if (ctx && ctx.progress) ctx.progress(found.length, pages.length, 'Parsing references');
    }
    return found;
  }

  function persist(bookId, found) {
    const doc = store.getDocument(bookId);
    const documentId = doc ? doc.id : Number(bookId);
    let created = 0;
    const insert = db.prepare(`INSERT OR IGNORE INTO bi_citations
      (source_document_id, page, raw_text, target_type, target_title, authors_json, year, doi, url, venue, verified, match_confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`);
    for (const f of found) {
      const r = f.ref;
      const info = insert.run(documentId, f.page, f.raw, r.targetType, r.title, JSON.stringify(r.authors), r.year, r.doi, r.url, r.venue, r.confidence);
      created += info.changes;
      if (info.changes) {
        const id = Number(info.lastInsertRowid);
        db.prepare('INSERT OR IGNORE INTO bi_citation_edges (citing_document_id, citation_id, context_page) VALUES (?, ?, ?)').run(documentId, id, f.page);
        store.addEvidence({ entityType: 'citation', entityId: String(id), quote: f.raw.slice(0, 400), sourceLocation: `page ${f.page}`, explanation: 'bibliography cue parsing', confidence: r.confidence });
      }
    }
    emit(C.EVENTS.CITATIONS, { bookId: Number(bookId), created });
    return { bookId: Number(bookId), created, total: found.length };
  }

  function extract(bookId) {
    const filePath = resolvePath(bookId);
    const handler = async (ctx) => {
      const pages = filePath ? await text.pages(filePath, {
        from: 1, to: 2000,
        onProgress: ({ page, pages: total }) => ctx.progress(page, total, 'Scanning references'),
        shouldCancel: ctx.shouldCancel
      }) : [];
      return persist(bookId, extractOnPages(bookId, pages, ctx));
    };
    if (jobs) {
      jobs.register('citations', handler);
      const p = jobs.enqueue('citations', { documentId: Number(bookId), payload: { bookId: Number(bookId) }, idempotencyKey: C.stableId('citations', String(bookId)) });
      return Promise.resolve(p).then((j) => ({ jobId: j.id, bookId: Number(bookId) }));
    }
    return Promise.resolve(handler({ progress() {}, shouldCancel: () => false, payload: {} })).then(() => list(bookId));
  }

  return { name: 'citations', extract, list, resolve, network, shared, influential, inLibrary, get };
}

module.exports = { createCitationsService, parseReference, normalizeCitation, citationSignature };
