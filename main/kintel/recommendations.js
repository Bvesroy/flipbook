/* ============================================================================
   Batch 1 — Feature 10: explainable knowledge recommendations.

   Augments the existing deterministic recommendation engine. It never emits an
   unexplained item as authoritative: every item names its source and evidence,
   difficulty/prerequisites are null unless a curated value exists, and AI-only
   items are downgraded to 'suggestion'.
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }
const TAXONOMY = optional('../knowledge/taxonomy');

function createExplainableRecommendations(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || optional('./contracts') || {};
  const caveat = (c.CAVEATS && c.CAVEATS.base && c.CAVEATS.base.recommendation)
    || 'Recommendations are ranked by overlap with your library, not by a measure of importance.';
  const limit = Math.max(1, Math.min(40, (c.LIMITS && c.LIMITS.recommendations) || 40));
  const clamp01 = typeof c.clamp01 === 'function' ? c.clamp01 : (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const fold = typeof c.fold === 'function' ? c.fold : (v) => String(v || '').toLowerCase();

  function table(name) {
    try {
      return !!db && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    } catch { return false; }
  }

  const titleCache = new Map();
  function titleFor(id) {
    if (id == null) return null;
    const key = String(id);
    if (titleCache.has(key)) return titleCache.get(key);
    let title = null;
    if (table('books') && /^\d+$/.test(key)) {
      try {
        const row = db.prepare('SELECT title FROM books WHERE id = ?').get(Number(key));
        title = row && row.title ? String(row.title) : null;
      } catch { title = null; }
    }
    titleCache.set(key, title);
    return title;
  }

  function curatedFor(text) {
    if (!TAXONOMY || typeof TAXONOMY.matchSubjects !== 'function' || !text) return [];
    try {
      return TAXONOMY.matchSubjects(String(text), { limit: 5 }) || [];
    } catch { return []; }
  }

  function prerequisitesFor(text) {
    const out = [];
    for (const match of curatedFor(text)) {
      const subject = TAXONOMY.subjectById(match.id);
      for (const id of (subject && subject.prerequisites) || []) {
        const prerequisite = TAXONOMY.subjectById(id);
        if (!prerequisite) continue;
        if (!out.some((entry) => entry.id === prerequisite.id)) {
          out.push({ id: prerequisite.id, label: prerequisite.label, basis: 'curated-taxonomy' });
        }
      }
    }
    return out;
  }

  function difficultyFor(text) {
    for (const match of curatedFor(text)) {
      const subject = TAXONOMY.subjectById(match.id);
      if (subject && subject.difficulty != null && subject.difficulty !== '') {
        return { level: String(subject.difficulty), basis: 'curated-taxonomy' };
      }
    }
    return null;
  }

  function sourceItems(options) {
    const source = deps.intelligence || deps.intelligenceService;
    if (!source || typeof source.recommendations !== 'function') return { items: [], basis: 'unavailable' };
    try {
      const result = source.recommendations(options || {});
      const items = result && Array.isArray(result.recommendations) ? result.recommendations : [];
      return { items, basis: 'intelligence:rules/1' };
    } catch (err) {
      log && log(`[kintel] upstream recommendations unavailable: ${err && err.message ? err.message : err}`);
      return { items: [], basis: 'unavailable' };
    }
  }

  function recommend(options = {}) {
    const { items: upstream, basis } = sourceItems(options);
    if (!upstream.length) {
      return {
        ok: true, items: [], basis, diversity: 0, caveat,
        reason: basis === 'unavailable' ? 'recommendation-source-unavailable' : 'no-recommendations'
      };
    }

    const seen = new Set();
    const items = [];
    for (const raw of upstream) {
      if (items.length >= limit) break;
      const id = raw && (raw.id != null ? raw.id : (raw.bookId != null ? raw.bookId : raw.key));
      const key = id == null ? `${raw && raw.title || ''}|${items.length}` : String(id);
      if (seen.has(key)) continue;
      seen.add(key);

      const title = (raw && (raw.title || raw.label)) || titleFor(id) || (id == null ? 'Untitled' : `Document ${id}`);
      const text = `${title} ${raw && (raw.subject || raw.category || '')} ${raw && (raw.why || '')}`.trim();
      const relatedBooks = [];
      const rawEvidence = Array.isArray(raw && raw.evidence) ? raw.evidence : [];
      const bookIds = Array.isArray(raw && raw.bookIds) ? raw.bookIds.slice()
        : (Array.isArray(raw && raw.relatedBookIds) ? raw.relatedBookIds.slice() : []);
      for (const evidence of rawEvidence) {
        if (!evidence || typeof evidence !== 'object') continue;
        for (const value of [evidence.bookId, evidence.id]) {
          if (value == null) continue;
          const candidate = String(value);
          if (/^\d+$/.test(candidate) && !bookIds.includes(Number(candidate))) bookIds.push(Number(candidate));
        }
      }
      for (const relatedId of bookIds.slice(0, 8)) {
        const relatedTitle = titleFor(relatedId);
        if (relatedTitle) relatedBooks.push({ id: relatedId, title: relatedTitle, basis: 'library-record' });
      }

      const concepts = (raw && Array.isArray(raw.concepts)) ? raw.concepts.map((v) => String(v)) : [];
      for (const match of curatedFor(text)) {
        if (!concepts.includes(match.label)) concepts.push(match.label);
      }

      const why = [];
      if (raw && raw.why) why.push(String(raw.why));
      else if (raw && raw.reason) why.push(String(raw.reason));
      if (raw && raw.source) why.push(`Source: ${String(raw.source)}.`);
      for (const evidence of rawEvidence.slice(0, 3)) {
        if (evidence && (evidence.field || evidence.explanation || evidence.text)) {
          why.push(`Evidence: ${evidence.explanation || evidence.field || evidence.text}`);
        }
      }
      if (!why.length) why.push('This item came from the existing recommendation engine, which did not supply a reason; treat it as an unverified suggestion.');

      const hasEvidence = rawEvidence.length > 0;
      const origin = (raw && raw.source) || basis;
      const declared = raw && raw.confidence != null ? Number(raw.confidence) : null;
      const confidence = clamp01(declared != null && Number.isFinite(declared)
        ? Math.min(hasEvidence ? 0.8 : 0.4, declared)
        : (hasEvidence ? 0.6 : 0.4));
      const aiUsed = !!(raw && raw.aiUsed);

      items.push({
        id: id == null ? key : id,
        title,
        kind: (raw && raw.kind) || (titleFor(id) ? 'book' : 'topic'),
        why,
        relatedBooks,
        connectingConcepts: concepts.slice(0, 10),
        difficulty: difficultyFor(text),
        prerequisites: prerequisitesFor(text),
        projectRelevance: null,
        score: raw && raw.score != null ? clamp01(raw.score) : null,
        origin,
        confidence,
        evidence: rawEvidence,
        caveat,
        aiUsed,
        status: hasEvidence && !aiUsed ? 'evidence-backed' : 'suggestion'
      });

      if (items.length % 10 === 0 && typeof emit === 'function') {
        try { emit({ type: 'recommendations:progress', done: items.length, total: Math.min(upstream.length, limit) }); } catch { /* noop */ }
      }
    }

    const kinds = new Set(items.map((item) => item.kind));
    const diversity = items.length ? clamp01(kinds.size / items.length) : 0;

    return {
      ok: true,
      items,
      basis,
      diversity: Number(diversity.toFixed(4)),
      caveat,
      distinctKinds: kinds.size
    };
  }

  return { recommend };
}

module.exports = { createExplainableRecommendations };
