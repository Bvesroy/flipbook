/* ============================================================================
   Batch 1 — Feature 6: knowledge gap detection.

   Augments the existing honest gap analysis. A gap is a statement about this
   library, not about the reader. Opening a book never creates mastery; only an
   explicit mastery row or sustained reading evidence can move a concept out of
   'unexplored', and even then it is only 'partial'.
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }
const TAXONOMY = optional('../knowledge/taxonomy');

function createGapsEngine(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || optional('./contracts') || {};
  const baseCaveat = (c.CAVEATS && c.CAVEATS.base && c.CAVEATS.base.gap)
    || 'Gaps describe documents in this library, not what you know.';
  const detailCaveat = (c.CAVEATS && c.CAVEATS.gapDetail) || '';
  const caveat = `${baseCaveat} ${detailCaveat}`.trim();
  const clamp01 = typeof c.clamp01 === 'function' ? c.clamp01 : (v) => Math.min(1, Math.max(0, Number(v) || 0));
  const fold = typeof c.fold === 'function' ? c.fold : (v) => String(v || '').toLowerCase();
  const limit = Math.max(1, Math.min(40, (c.LIMITS && c.LIMITS.gapCandidates) || 40));

  function table(name) {
    try { return !!db && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); }
    catch { return false; }
  }
  function all(sql, ...params) {
    try { return db.prepare(sql).all(...params) || []; } catch { return []; }
  }

  function targetConcepts(target) {
    const concepts = [];
    const seen = new Set();
    const add = (id, label, relation) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      concepts.push({ id, label, relation });
    };
    if (TAXONOMY && typeof TAXONOMY.matchSubjects === 'function') {
      for (const match of (TAXONOMY.matchSubjects(String(target || ''), { limit: 8 }) || [])) {
        add(match.id, match.label, 'matched-target');
        const subject = TAXONOMY.subjectById(match.id);
        for (const prerequisiteId of (subject && subject.prerequisites) || []) {
          const prerequisite = TAXONOMY.subjectById(prerequisiteId);
          if (prerequisite) add(prerequisite.id, prerequisite.label, 'curated-prerequisite');
        }
      }
    }
    return concepts;
  }

  function readingEvidence(label) {
    const evidence = [];
    const needle = fold(label);
    if (!needle || needle.length < 3) return evidence;
    if (table('books')) {
      const rows = all(`SELECT id, title, subject, category, tags FROM books WHERE title LIKE ? OR subject LIKE ? OR category LIKE ? OR tags LIKE ? LIMIT 20`,
        `%${label}%`, `%${label}%`, `%${label}%`, `%${label}%`);
      for (const row of rows) {
        evidence.push({ kind: 'document', id: row.id, label: row.title, basis: 'library-metadata' });
      }
    }
    if (table('notes')) {
      const rows = all('SELECT id, book_id, page, content FROM notes LIMIT 2000');
      for (const row of rows) {
        if (fold(row.content || '').includes(needle)) {
          evidence.push({ kind: 'note', id: row.id, bookId: row.book_id, page: row.page, basis: 'reader-note' });
        }
      }
    }
    if (table('annotations')) {
      const rows = all('SELECT id, book_id, page, content FROM annotations LIMIT 2000');
      for (const row of rows) {
        if (fold(row.content || '').includes(needle)) {
          evidence.push({ kind: 'highlight', id: row.id, bookId: row.book_id, page: row.page, basis: 'reader-highlight' });
        }
      }
    }
    return evidence.slice(0, 12);
  }

  function stateFor(concept) {
    const mastery = store && typeof store.getMastery === 'function' ? store.getMastery(concept.id) : null;
    if (mastery && ['covered', 'advanced'].includes(mastery.state)) {
      return {
        kind: mastery.state === 'advanced' ? 'advanced' : 'covered',
        state: mastery.state,
        why: [`You explicitly marked "${concept.label}" as ${mastery.state}.`],
        evidence: mastery.evidence || [{ kind: 'mastery', basis: 'explicit-user-state' }],
        confidence: 1
      };
    }
    if (mastery && mastery.state === 'partial') {
      return {
        kind: 'partial', state: 'partial',
        why: [`You marked "${concept.label}" as partially understood.`],
        evidence: mastery.evidence || [{ kind: 'mastery', basis: 'explicit-user-state' }],
        confidence: 0.9
      };
    }
    const evidence = readingEvidence(concept.label);
    if (evidence.length >= 2) {
      return {
        kind: 'partial', state: 'partial',
        why: [`${evidence.length} documents or annotations in this library mention "${concept.label}"; that is exposure, not mastery.`],
        evidence, confidence: 0.6
      };
    }
    return {
      kind: 'unexplored', state: 'unexplored',
      why: [`No explicit mastery state and only ${evidence.length} local mention(s) of "${concept.label}". Absence is not evidence of ignorance.`],
      evidence, confidence: 0.3
    };
  }

  function recommendedBooks(gaps) {
    const out = [];
    const seen = new Set();
    if (!table('books')) return out;
    const books = all('SELECT id, title, subject, category, tags, description FROM books ORDER BY id LIMIT 5000');
    for (const gap of gaps) {
      const needle = fold(gap.label);
      if (needle.length < 3) continue;
      for (const book of books) {
        if (out.length >= limit) break;
        if (seen.has(book.id)) continue;
        const hay = fold(`${book.title || ''} ${book.subject || ''} ${book.category || ''} ${book.tags || ''} ${book.description || ''}`);
        if (!hay.includes(needle)) continue;
        seen.add(book.id);
        out.push({
          id: book.id, title: book.title || `Book ${book.id}`,
          addresses: gap.id,
          why: [`Title or metadata of this stored book mentions "${gap.label}", a concept flagged as ${gap.kind}.`],
          evidence: [{ field: 'metadata', value: gap.label, basis: 'library-record' }],
          origin: 'library', confidence: 0.7, caveat
        });
      }
    }
    return out;
  }

  function detect(target, options = {}) {
    const label = typeof target === 'string' ? target : (target && target.label) || '';
    if (!label.trim()) {
      return { ok: false, reason: 'empty-target', target: '', covered: [], partial: [], unexplored: [], advanced: [], recommendedBooks: [], basis: [], caveat };
    }

    const concepts = targetConcepts(label);
    const covered = []; const partial = []; const unexplored = []; const advanced = [];
    const basis = [];
    for (const concept of concepts.slice(0, limit)) {
      const evaluated = { ...concept, ...stateFor(concept), caveat };
      if (evaluated.kind === 'covered') covered.push(evaluated);
      else if (evaluated.kind === 'advanced') advanced.push(evaluated);
      else if (evaluated.kind === 'partial') partial.push(evaluated);
      else unexplored.push(evaluated);
    }
    for (const concept of concepts) {
      basis.push({
        id: concept.id, label: concept.label, relation: concept.relation,
        origin: 'taxonomy', confidence: 1,
        evidence: [{ basis: 'curated-prerequisite-map' }]
      });
    }

    let upstream = null;
    if (deps && deps.knowledge && typeof deps.knowledge.gaps === 'function') {
      try { upstream = deps.knowledge.gaps(options); } catch (err) {
        log && log(`[kintel] upstream gap analysis unavailable: ${err && err.message ? err.message : err}`);
      }
    }

    const gaps = [...unexplored, ...partial].slice(0, limit);
    const result = {
      ok: true,
      target: label,
      covered, partial, unexplored, advanced,
      recommendedBooks: recommendedBooks(gaps),
      basis,
      upstream: upstream ? { available: true, caveat: upstream.caveat || baseCaveat } : { available: false, reason: 'knowledge-service-unavailable' },
      caveat,
      counts: {
        covered: covered.length, partial: partial.length,
        unexplored: unexplored.length, advanced: advanced.length
      }
    };
    if (typeof emit === 'function') {
      try { emit({ type: 'gaps:detected', target: label, counts: result.counts }); } catch { /* noop */ }
    }
    return result;
  }

  return { detect };
}

module.exports = { createGapsEngine };
