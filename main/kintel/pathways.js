/* ============================================================================
   Batch 1 — Feature 9: concept dependency engine.

   The curated taxonomy is the only automatic source allowed to assert a
   prerequisite; explicit user edges are the other. Multiple sequences are
   produced because a subject may have more than one valid route. Cycles are
   reported, never silently dropped.
   ========================================================================== */
'use strict';

function optional(name) { try { return require(name); } catch { return null; } }
const TAXONOMY = optional('../knowledge/taxonomy');

function createPathways(context = {}) {
  const { db, store, deps, emit, log } = context;
  const c = context.contracts || optional('./contracts') || {};
  const caveat = (c.CAVEATS && c.CAVEATS.base && c.CAVEATS.base.pathway)
    || 'The order comes from a curated prerequisite map, not from your documents. Missing means no matching document here.';
  const fold = typeof c.fold === 'function' ? c.fold : (v) => String(v || '').toLowerCase();
  const limit = Math.max(1, Math.min(12, (c.LIMITS && c.LIMITS.altPaths) || 12));

  function table(name) {
    try { return !!db && !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); }
    catch { return false; }
  }
  function all(sql, ...params) {
    try { return db.prepare(sql).all(...params) || []; } catch { return []; }
  }
  function labelOf(id) {
    const subject = TAXONOMY && TAXONOMY.subjectById ? TAXONOMY.subjectById(id) : null;
    if (subject) return subject.label;
    if (store && typeof store.getConcept === 'function') {
      const concept = store.getConcept(id);
      if (concept) return concept.label;
    }
    return String(id).replace(/-/g, ' ');
  }
  function booksFor(label) {
    if (!table('books')) return [];
    const needle = fold(label);
    if (needle.length < 3) return [];
    return all('SELECT id, title, subject, category, tags FROM books LIMIT 5000')
      .filter((row) => fold(`${row.title || ''} ${row.subject || ''} ${row.category || ''} ${row.tags || ''}`).includes(needle))
      .slice(0, 8)
      .map((row) => ({ id: row.id, title: row.title || `Book ${row.id}` }));
  }

  function edges() {
    const list = [];
    if (TAXONOMY && typeof TAXONOMY.prerequisiteEdges === 'function') {
      for (const edge of (TAXONOMY.prerequisiteEdges() || [])) {
        if (edge && edge.from && edge.to) {
          list.push({ from: edge.from, to: edge.to, origin: 'taxonomy', confidence: 1 });
        }
      }
    }
    if (store && typeof store.listEdges === 'function') {
      for (const edge of store.listEdges({ kind: 'prerequisite', limit: 400 })) {
        if (edge.origin !== 'user' && edge.status !== 'confirmed') continue;
        const from = String(edge.fromId).replace(/^concept:/, '').replace(/^subject:/, '');
        const to = String(edge.toId).replace(/^concept:/, '').replace(/^subject:/, '');
        if (from && to) list.push({ from, to, origin: 'user', confidence: edge.confidence });
      }
    }
    return list;
  }

  function detectCycles(list) {
    const graph = new Map();
    for (const edge of list) {
      if (!graph.has(edge.from)) graph.set(edge.from, []);
      graph.get(edge.from).push(edge.to);
    }
    const cycles = [];
    const state = new Map();
    const stack = [];
    const seen = new Set();
    function visit(node) {
      if (state.get(node) === 'visiting') {
        const at = stack.indexOf(node);
        const cycle = stack.slice(at).concat(node);
        const key = [...cycle].sort().join('|');
        if (!seen.has(key)) { seen.add(key); cycles.push({ nodes: cycle, basis: 'dfs-back-edge' }); }
        return;
      }
      if (state.get(node) === 'done') return;
      state.set(node, 'visiting');
      stack.push(node);
      for (const next of graph.get(node) || []) visit(next);
      stack.pop();
      state.set(node, 'done');
    }
    for (const node of graph.keys()) visit(node);
    return cycles.slice(0, 20);
  }

  function alternatives(topic, options = {}) {
    const label = typeof topic === 'string' ? topic : (topic && topic.label) || '';
    if (!label.trim()) {
      return { ok: false, reason: 'empty-topic', topic: '', paths: [], caveat };
    }
    const list = edges();
    const cycles = detectCycles(list);
    const prerequisites = new Map();
    for (const edge of list) {
      if (!prerequisites.has(edge.to)) prerequisites.set(edge.to, []);
      prerequisites.get(edge.to).push(edge);
    }

    let target = null;
    if (TAXONOMY && typeof TAXONOMY.subjectFor === 'function') {
      const match = TAXONOMY.subjectFor(label);
      target = typeof match === 'string' ? match : (match && match.id) || null;
    }
    if (!target && TAXONOMY && typeof TAXONOMY.matchSubjects === 'function') {
      const matches = TAXONOMY.matchSubjects(label, { limit: 1 });
      target = matches && matches[0] ? matches[0].id : null;
    }
    if (!target) {
      const folded = fold(label);
      for (const id of prerequisites.keys()) if (fold(id) === folded) { target = id; break; }
    }
    if (!target) {
      return { ok: true, topic: label, paths: [], cycles, caveat, reason: 'no-curated-subject' };
    }

    const paths = [];
    const visited = new Set();
    function walk(node, chain) {
      if (paths.length >= limit || chain.length > 24 || visited.has(node)) return;
      const parents = (prerequisites.get(node) || [])
        .slice()
        .sort((a, b) => b.confidence - a.confidence || a.from.localeCompare(b.from));
      if (!parents.length) {
        paths.push({ ...chain, steps: chain.steps.slice().reverse() });
        return;
      }
      visited.add(node);
      for (const parent of parents) {
        const subject = TAXONOMY && TAXONOMY.subjectById ? TAXONOMY.subjectById(parent.from) : null;
        const step = {
          id: parent.from,
          label: subject ? subject.label : labelOf(parent.from),
          state: booksFor(subject ? subject.label : labelOf(parent.from)).length ? 'available' : 'missing',
          why: [`Curated prerequisite of ${labelOf(node)} (origin: ${parent.origin}).`],
          books: booksFor(subject ? subject.label : labelOf(parent.from)),
          prerequisites: (prerequisites.get(parent.from) || []).map((edge) => ({ id: edge.from, label: labelOf(edge.from), basis: edge.origin })),
          alternatives: parents.length > 1
            ? parents.filter((entry) => entry.from !== parent.from).map((entry) => ({ id: entry.from, label: labelOf(entry.from) }))
            : [],
          evidence: [{ basis: parent.origin === 'user' ? 'explicit-user-edge' : 'curated-taxonomy' }],
          origin: parent.origin,
          confidence: parent.confidence
        };
        walk(parent.from, { steps: [...chain.steps, step] });
      }
      visited.delete(node);
    }
    walk(target, { steps: [{
      id: target, label: labelOf(target), state: booksFor(labelOf(target)).length ? 'available' : 'missing',
      why: ['Target subject of this learning query.'], books: booksFor(labelOf(target)),
      prerequisites: [], alternatives: [], evidence: [{ basis: 'query-target' }], origin: 'query', confidence: 1
    }] });

    const result = {
      ok: true,
      topic: label,
      target,
      paths: paths.slice(0, limit).map((path, index) => ({
        id: `path-${index + 1}`,
        rationale: 'Curated prerequisite chain; alternatives are exposed where more than one prerequisite exists.',
        steps: path.steps,
        origin: 'taxonomy',
        confidence: 1,
        caveat
      })),
      cycles,
      caveat,
      counts: { paths: paths.length, cycles: cycles.length }
    };
    if (typeof emit === 'function') {
      try { emit({ type: 'pathways:generated', topic: label, paths: paths.length, cycles: cycles.length }); } catch { /* noop */ }
    }
    return result;
  }

  function validate(options = {}) {
    const list = edges();
    const cycles = detectCycles(list);
    const known = new Set((TAXONOMY && TAXONOMY.SUBJECTS || []).map((subject) => subject.id));
    const dangling = [];
    for (const edge of list) {
      if (!known.has(edge.from) && edge.origin === 'taxonomy') dangling.push({ id: edge.from, basis: 'unknown-taxonomy-id' });
      if (!known.has(edge.to) && edge.origin === 'taxonomy') dangling.push({ id: edge.to, basis: 'unknown-taxonomy-id' });
    }
    return {
      ok: true,
      cycles,
      dangling: dangling.slice(0, 20),
      alternativeCount: list.length,
      checked: list.length,
      caveat,
      counts: { cycles: cycles.length, dangling: dangling.length }
    };
  }

  return { alternatives, validate };
}

module.exports = { createPathways };
