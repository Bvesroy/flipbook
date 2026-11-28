/* ============================================================================
   Batch 1 — Feature 7: serendipity / Unexpected Discoveries.

   Combines reading history, graph adjacency, topic clustering and novelty. A
   discovery is an exploration prompt, never an assessment of what you should
   study. Hide / not-interested feedback permanently suppresses a topic.
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }
const TAXONOMY = optional('../knowledge/taxonomy');

function createSerendipity(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || optional('./contracts') || {};
  const caveat = (c.CAVEATS && c.CAVEATS.serendipity)
    || 'Unexpected Discoveries are exploration prompts ranked by novelty against your library.';
  const fold = typeof c.fold === 'function' ? c.fold : (v) => String(v || '').toLowerCase();
  const clamp01 = typeof c.clamp01 === 'function' ? c.clamp01 : (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const limit = Math.max(1, Math.min(24, (c.LIMITS && c.LIMITS.discoveries) || 24));

  function table(name) {
    try { return !!db && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); }
    catch { return false; }
  }
  function all(sql, ...params) {
    try { return db.prepare(sql).all(...params) || []; } catch { return []; }
  }

  function interests() {
    const set = new Set();
    const evidence = [];
    if (table('books')) {
      for (const row of all('SELECT id, title, subject, category, tags FROM books LIMIT 5000')) {
        for (const value of [row.subject, row.category, row.tags, row.title]) {
          if (typeof value !== 'string' || !value.trim()) continue;
          const matches = TAXONOMY && TAXONOMY.matchSubjects ? TAXONOMY.matchSubjects(value, { limit: 3 }) : [];
          for (const match of matches) {
            set.add(match.id);
            evidence.push({ kind: 'library-metadata', id: row.id, label: match.label });
          }
        }
      }
    }
    if (table('reading_history')) {
      for (const row of all('SELECT book_id, minutes, visits FROM reading_history LIMIT 5000')) {
        const book = table('books') ? all('SELECT title, subject, category FROM books WHERE id = ?', row.book_id)[0] : null;
        if (!book) continue;
        const matches = TAXONOMY && TAXONOMY.matchSubjects
          ? TAXONOMY.matchSubjects(`${book.title || ''} ${book.subject || ''} ${book.category || ''}`, { limit: 2 }) : [];
        for (const match of matches) {
          set.add(match.id);
          evidence.push({ kind: 'reading', id: row.book_id, label: match.label, minutes: row.minutes, visits: row.visits });
        }
      }
    }
    if (store && typeof store.listEdges === 'function') {
      for (const edge of store.listEdges({ limit: 200 })) {
        set.add(fold(edge.toId));
        set.add(fold(edge.fromId));
      }
    }
    return { set, evidence };
  }

  function suppressed() {
    const out = new Set();
    if (!store || typeof store.listFeedback !== 'function') return out;
    for (const entry of store.listFeedback({ limit: 500 })) {
      if (entry.action === 'hide' || entry.action === 'not-interested') out.add(fold(entry.itemId));
    }
    return out;
  }

  function booksFor(label) {
    if (!table('books')) return [];
    const rows = all(`SELECT id, title FROM books WHERE title LIKE ? OR subject LIKE ? OR category LIKE ? OR tags LIKE ? LIMIT 8`,
      `%${label}%`, `%${label}%`, `%${label}%`, `%${label}%`);
    return rows.map((row) => ({ id: row.id, title: row.title || `Book ${row.id}` }));
  }

  function graphNeighbours(id) {
    const out = [];
    if (store && typeof store.listEdges === 'function') {
      for (const edge of store.listEdges({ fromId: id, limit: 100 })) out.push(edge.toId);
    }
    return out;
  }

  function discover(options = {}) {
    const { set: interested, evidence } = interests();
    const hidden = suppressed();
    if (!interested.size) {
      return { ok: true, items: [], caveat, reason: 'no-reading-history' };
    }

    const candidates = new Map();
    const subjects = (TAXONOMY && TAXONOMY.SUBJECTS) || [];
    for (const subject of subjects) {
      if (!subject || interested.has(subject.id) || hidden.has(fold(subject.id)) || hidden.has(fold(subject.label))) continue;
      const prerequisites = new Set((subject.prerequisites || []).map(fold));
      let shared = 0;
      for (const id of interested) if (prerequisites.has(fold(id)) || prerequisites.has(id)) shared += 1;
      const discipline = subject.discipline || 'general';
      const neighbours = graphNeighbours(`subject:${subject.id}`).length;
      const relevance = clamp01(shared / Math.max(1, prerequisites.size || 1));
      const novelty = clamp01(1 - relevance + Math.min(0.2, neighbours * 0.05));
      if (relevance <= 0 && neighbours === 0 && !shared) continue;
      candidates.set(subject.id, {
        id: subject.id,
        title: subject.label,
        kind: 'subject',
        discipline,
        relevance: Number(relevance.toFixed(4)),
        novelty: Number(novelty.toFixed(4)),
        score: Number((0.55 * relevance + 0.45 * novelty).toFixed(4)),
        connections: [...prerequisites].filter((id) => interested.has(id)).map((id) => ({ id, basis: 'curated-prerequisite' })),
        books: booksFor(subject.label),
        why: [
          shared ? `${shared} prerequisite(s) of "${subject.label}" already appear in your library.` : `Graph adjacency links "${subject.label}" to your library.`,
          `Novelty ${novelty.toFixed(2)} reflects distance from topics already present.`
        ],
        whyUnexpected: `"${subject.label}" sits next to, but is not identical with, subjects you already read about.`,
        origin: 'derived', confidence: clamp01(0.5 + shared * 0.05),
        evidence: evidence.slice(0, 4),
        caveat, status: 'suggestion'
      });
    }

    // Semantic neighbours from the existing related() helper, when available.
    if (deps && deps.search && typeof deps.search.related === 'function') {
      try {
        const related = deps.search.related([...interested].slice(0, 10), { limit: 10 });
        const items = Array.isArray(related) ? related : (related && related.items) || [];
        for (const item of items.slice(0, 8)) {
          const label = item.title || item.label;
          const id = `semantic:${fold(label || '')}`;
          if (!label || hidden.has(fold(label)) || hidden.has(fold(id))) continue;
          if (candidates.has(id)) continue;
          candidates.set(id, {
            id, title: String(label), kind: item.kind || 'topic',
            discipline: item.discipline || 'semantic-neighbour',
            relevance: clamp01(item.score != null ? item.score : 0.5),
            novelty: clamp01(item.novelty != null ? item.novelty : 0.6),
            score: clamp01(item.score != null ? item.score : 0.5),
            connections: [], books: booksFor(String(label)).slice(0, 6),
            why: ['The existing search index returned this document as semantically related to subjects in your library.'],
            whyUnexpected: 'It is indexed near your interests but is not one of the subjects you already read about.',
            origin: 'search-index', confidence: clamp01(item.confidence != null ? item.confidence : 0.5),
            evidence: Array.isArray(item.evidence) ? item.evidence : [], caveat, status: 'suggestion'
          });
        }
      } catch (err) { log && log(`[kintel] semantic neighbours unavailable: ${err && err.message ? err.message : err}`); }
    }

    const items = [...candidates.values()]
      .sort((a, b) => (0.6 * b.novelty + 0.4 * b.relevance) - (0.6 * a.novelty + 0.4 * a.relevance))
      .slice(0, options.limit ? Math.max(1, Math.min(limit, Number(options.limit))) : limit);

    if (typeof emit === 'function') {
      try { emit({ type: 'serendipity:discovered', count: items.length, suppressed: hidden.size }); } catch { /* noop */ }
    }
    return { ok: true, items, caveat, suppressedCount: hidden.size, basis: 'reading-history+taxonomy+graph' };
  }

  function feedback(record) {
    if (!store || typeof store.recordFeedback !== 'function') {
      return { ok: false, reason: 'store-unavailable', caveat };
    }
    const result = store.recordFeedback(record || {});
    return { ok: result.ok, feedback: result, suppressedCount: suppressed().size, caveat };
  }

  return { discover, feedback };
}

module.exports = { createSerendipity };
