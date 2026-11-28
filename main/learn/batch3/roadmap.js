/* ============================================================================
   Feature 30 — Learning Dependency & Roadmap system.

   A read-through engine over the Batch 3 learn tables. It never invents a
   concept, a book or a source: the first read seeds a roadmap only from rows
   that already exist in learn3_courses / learn3_modules / learn3_chapters /
   learn3_concepts, and every later read recomputes readiness from required
   edges plus the live learn3_mastery table.

   All persistence goes through the injected store helpers. No new deps, no
   network, no eval, no direct db.prepare outside the grounding adapter.
   ========================================================================== */
'use strict';

const fallbackContracts = require('./contracts');
const fallbackGrounding = require('./grounding');

const SATISFYING_STATES = Object.freeze(['proficient', 'mastered']);
const EDGE_KINDS = Object.freeze(['required', 'optional']);

function createRoadmapEngine({ db, contracts = fallbackContracts, grounding = fallbackGrounding, store, now = () => new Date(), ai = null } = {}) {
  if (!store || typeof store.transaction !== 'function') {
    throw new Error('createRoadmapEngine needs a Batch 3 store');
  }

  const T = contracts;
  const keys = T.SCHEMA_KEYS;
  const TABLES = {
    courses: keys.courses,
    modules: keys.modules,
    chapters: keys.chapters,
    concepts: keys.concepts,
    mastery: keys.mastery,
    nodes: keys.roadmap_nodes,
    edges: keys.roadmap_edges,
    events: keys.events
  };

  // The caveat is owned by the base vocabulary; attach it verbatim, never paraphrase.
  const PATHWAY_CAVEAT = T.CAVEATS && T.CAVEATS.pathway;

  void ai; // reserved for optional future assisted authoring; unused here.

  /* ---------------------------------------------------------------- helpers */

  function fail(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
  }

  function timestamp() {
    return typeof T.nowIso === 'function' ? T.nowIso(now()) : new Date().toISOString();
  }

  function toId(value, field) {
    if (typeof value === 'string' && value.trim() && !/^\d+$/.test(value.trim())) return value.trim();
    return T.id(value, field || 'id');
  }

  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    if (typeof T.clamp === 'function') return T.clamp(n, min, max);
    return Math.min(max, Math.max(min, n));
  }

  function metaOf(row) {
    let meta = row && row.metadata_json;
    if (typeof meta === 'string') {
      try { meta = JSON.parse(meta); } catch (_) { meta = {}; }
    }
    return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  }

  function labelOf(row, meta) {
    if (meta && typeof meta.label === 'string' && meta.label) return meta.label;
    if (row && row.title) return String(row.title);
    if (row && row.concept_key) return String(row.concept_key);
    return '';
  }

  function sourcesOf(meta) {
    return meta && Array.isArray(meta.sources) ? meta.sources : [];
  }

  /** event() is a best-effort side effect: it never turns a valid mutation into a failure. */
  function emit(kind, payload, actor) {
    const who = actor || 'user';
    const body = payload || {};
    try {
      if (typeof store.event === 'function') {
        store.event(kind, body, who);
        return;
      }
    } catch (_) {
      // Some store shims add updated_at to every insert; fall through to a direct helper call.
    }
    try {
      store.exec(
        `INSERT INTO ${TABLES.events} (kind, actor, payload_json, created_at) VALUES (?, ?, ?, ?)`,
        [kind, who, JSON.stringify(body), timestamp()]
      );
    } catch (_) {
      // Auditing must never break the roadmap mutation itself.
    }
  }

  function mapNode(row) {
    const meta = metaOf(row);
    return {
      id: row.id,
      nodeType: row.node_type,
      parentId: row.parent_id == null ? null : row.parent_id,
      conceptKey: row.concept_key || null,
      label: labelOf(row, meta),
      position: Number(row.position) || 0,
      status: row.status || 'planned',
      sources: sourcesOf(meta),
      metadata: meta
    };
  }

  function mapEdge(row) {
    return {
      id: row.id,
      from: Number(row.from_id),
      to: Number(row.to_id),
      kind: row.kind
    };
  }

  function getCourse(courseId) {
    const cid = toId(courseId, 'courseId');
    const course = store.get(TABLES.courses, cid);
    if (!course) throw fail('COURSE_NOT_FOUND', `course ${cid} does not exist`);
    return course;
  }

  function nodesFor(cid) {
    return store.list(TABLES.nodes, {
      where: 'course_id = ?',
      params: [cid],
      order: 'position ASC, id ASC',
      limit: 1000
    });
  }

  function edgesFor(nodeIds) {
    const allowed = new Set(nodeIds.map(String));
    return store.list(TABLES.edges, { order: 'id ASC', limit: 1000 })
      .filter((row) => allowed.has(String(row.from_id)) && allowed.has(String(row.to_id)));
  }

  function nodeById(cid, nodeId, field) {
    const nid = toId(nodeId, field || 'nodeId');
    const row = store.get(TABLES.nodes, nid);
    if (!row || String(row.course_id) !== String(cid)) {
      throw fail('NODE_NOT_FOUND', `roadmap node ${nid} does not belong to course ${cid}`);
    }
    return row;
  }

  function nextPosition(cid) {
    let max = -1;
    for (const row of nodesFor(cid)) max = Math.max(max, Number(row.position) || 0);
    return max + 1;
  }

  /* ----------------------------------------------------------- grounding */

  function conceptRow(key) {
    if (key == null || key === '') return null;
    return store.get(TABLES.concepts, String(key), 'concept_key');
  }

  function conceptLabel(key, row) {
    try {
      const evidence = grounding.conceptEvidence({ db, conceptKey: String(key), limit: 1 });
      if (evidence && evidence.concept && evidence.concept.label) return String(evidence.concept.label);
    } catch (_) { /* fall back to the indexed label below */ }
    try {
      const indexed = store.one('SELECT label FROM ki_concepts WHERE slug = ?', [String(key)]);
      if (indexed && indexed.label) return String(indexed.label);
    } catch (_) { /* concept_key is still a real DB value */ }
    return row && row.title ? String(row.title) : String(key);
  }

  function normaliseSources(input) {
    if (!Array.isArray(input)) return [];
    const out = [];
    for (const entry of input) {
      if (!entry || typeof entry !== 'object') continue;
      try {
        out.push(T.sourceRef ? T.sourceRef(entry) : entry);
      } catch (_) {
        // A real DB row with an unusual shape stays real; only malformed values are dropped.
        if (entry.bookId != null || entry.passageId || entry.nodeId || entry.graphNodeId || entry.noteId) out.push(entry);
      }
    }
    return out;
  }

  /** Sources for a concept come from its own row first, then from indexed evidence. */
  function sourcesForConcept(key, row) {
    let sources = normaliseSources(row && row.sources_json);
    if (!sources.length) {
      try {
        const evidence = grounding.conceptEvidence({ db, conceptKey: String(key), limit: 20 });
        sources = normaliseSources(evidence && evidence.sources);
      } catch (_) { sources = []; }
    }
    return sources;
  }

  /* ------------------------------------------------------------- graph */

  function hasPath(edges, start, target) {
    if (start == null || target == null) return false;
    if (String(start) === String(target)) return true;
    const adjacency = new Map();
    for (const edge of edges) {
      const from = String(edge.from_id != null ? edge.from_id : edge.from);
      const to = String(edge.to_id != null ? edge.to_id : edge.to);
      if (!adjacency.has(from)) adjacency.set(from, []);
      adjacency.get(from).push(to);
    }
    const seen = new Set();
    const stack = [String(start)];
    while (stack.length) {
      const current = stack.pop();
      if (String(current) === String(target)) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const next of adjacency.get(current) || []) stack.push(next);
    }
    return false;
  }

  function assertNoCycle(from, to) {
    if (String(from) === String(to)) throw fail('SELF_EDGE', 'a roadmap node cannot depend on itself');
    if (hasPath(store.list(TABLES.edges, { order: 'id ASC', limit: 1000 }), to, from)) {
      throw fail('CYCLE_DETECTED', 'this dependency would create a cycle');
    }
  }

  function insertEdge(from, to, kind) {
    const existing = store.one(
      `SELECT * FROM ${TABLES.edges} WHERE from_id = ? AND to_id = ?`,
      [from, to]
    );
    if (existing) return mapEdge(existing);
    assertNoCycle(from, to);
    // roadmap_edges has no updated_at column: write through exec rather than store.insert.
    store.exec(
      `INSERT INTO ${TABLES.edges} (from_id, to_id, kind, created_at) VALUES (?, ?, ?, ?)`,
      [from, to, kind, timestamp()]
    );
    const created = store.one(
      `SELECT * FROM ${TABLES.edges} WHERE from_id = ? AND to_id = ?`,
      [from, to]
    );
    return mapEdge(created);
  }

  /* -------------------------------------------------------------- seed */

  function seed(course, cid) {
    const existing = nodesFor(cid);
    if (existing.length) return;

    const modules = store.list(TABLES.modules, {
      where: 'course_id = ?', params: [cid], order: 'position ASC, id ASC', limit: 500
    });
    const moduleIds = modules.map((m) => String(m.id));
    const chapters = moduleIds.length
      ? store.list(TABLES.chapters, {
          where: `module_id IN (${moduleIds.map(() => '?').join(',')})`,
          params: moduleIds, order: 'module_id ASC, position ASC, id ASC', limit: 1000
        })
      : [];
    const concepts = store.list(TABLES.concepts, {
      where: 'course_id = ?', params: [cid], order: 'module_id ASC, chapter_id ASC, rowid ASC', limit: 1000
    });

    let position = 0;
    const add = (input) => store.insert(TABLES.nodes, {
      course_id: cid,
      node_type: input.nodeType,
      parent_id: input.parentId == null ? null : input.parentId,
      concept_key: input.conceptKey || null,
      position: position++,
      status: input.status || 'planned',
      metadata_json: input.metadata || {}
    }).id;

    const subjectId = add({
      nodeType: 'subject',
      parentId: null,
      conceptKey: null,
      label: course.title || 'Course',
      metadata: { x: 0, y: 0, label: course.title || 'Course', sources: [], seeded: true }
    });

    const moduleNode = new Map();
    const chapterNode = new Map();
    const conceptNode = new Map();

    modules.forEach((module, i) => {
      const x = clampNumber(40 + i * 260, -1e6, 1e6, 0);
      const label = module.title || `Module ${i + 1}`;
      const id = add({
        nodeType: 'module',
        parentId: subjectId,
        label,
        metadata: { x, y: 120, label, sources: [], seeded: true, moduleId: String(module.id) }
      });
      moduleNode.set(String(module.id), id);
    });

    chapters.forEach((chapter, j) => {
      const parent = moduleNode.get(String(chapter.module_id)) || subjectId;
      const moduleIndex = modules.findIndex((m) => String(m.id) === String(chapter.module_id));
      const x = clampNumber(40 + Math.max(0, moduleIndex) * 260 + 20, -1e6, 1e6, 0);
      const label = chapter.title || chapter.chapter_label || `Chapter ${j + 1}`;
      const id = add({
        nodeType: 'reading',
        parentId: parent,
        label,
        metadata: {
          x, y: clampNumber(240 + j * 84, -1e6, 1e6, 240), label,
          sources: normaliseSources(chapter.sources_json), seeded: true,
          chapterId: String(chapter.id)
        }
      });
      chapterNode.set(String(chapter.id), id);
    });

    for (const concept of concepts) {
      const key = String(concept.concept_key);
      const parent = chapterNode.get(String(concept.chapter_id)) ||
        moduleNode.get(String(concept.module_id)) || subjectId;
      const label = conceptLabel(key, concept);
      const sources = sourcesForConcept(key, concept);
      const baseX = concept.chapter_id && chapterNode.has(String(concept.chapter_id)) ? 100 : 80;
      const id = add({
        nodeType: 'concept',
        parentId: parent,
        conceptKey: key,
        label,
        metadata: {
          x: clampNumber(baseX + conceptNode.size * 12, -1e6, 1e6, baseX),
          y: clampNumber(320 + conceptNode.size * 60, -1e6, 1e6, 320),
          label, sources, seeded: true
        }
      });
      conceptNode.set(key, id);
    }

    // Dependencies mirror real prerequisite rows. Hierarchy itself is parent_id,
    // so only prerequisites become required edges; chapter -> concept links are optional.
    for (const concept of concepts) {
      const key = String(concept.concept_key);
      const target = conceptNode.get(key);
      let prereqs = [];
      try { prereqs = Array.isArray(concept.prerequisites_json) ? concept.prerequisites_json : []; } catch (_) { prereqs = []; }
      for (const prereq of prereqs) {
        const prereqKey = typeof prereq === 'string' ? prereq : prereq && (prereq.conceptKey || prereq.key || prereq.slug);
        const from = prereqKey ? conceptNode.get(String(prereqKey)) : null;
        if (from && from !== target) {
          try { insertEdge(from, target, 'required'); } catch (_) { /* skip cyclic/duplicate seeded rows */ }
        }
      }
      if (concept.chapter_id && chapterNode.has(String(concept.chapter_id))) {
        try { insertEdge(chapterNode.get(String(concept.chapter_id)), target, 'optional'); } catch (_) { /* no-op */ }
      }
    }
  }

  function load(cid, course) {
    let rows = nodesFor(cid);
    if (!rows.length) {
      store.transaction(() => seed(course, cid));
      rows = nodesFor(cid);
    }
    const edges = edgesFor(rows.map((row) => String(row.id)));
    return { rows, edges };
  }

  /* ----------------------------------------------------------- progress */

  function computeProgress(cid, rows, edges) {
    const mastery = new Map();
    for (const row of store.list(TABLES.mastery, { limit: 1000 })) {
      mastery.set(String(row.concept_key), String(row.state || ''));
    }

    const isSatisfied = (row) => {
      if (row.status === 'done') return true;
      if (!row.concept_key) return false;
      return SATISFYING_STATES.includes(mastery.get(String(row.concept_key)) || '');
    };

    const reasons = (row) => {
      if (row.status === 'done') return 'done';
      const state = row.concept_key ? mastery.get(String(row.concept_key)) : null;
      if (!state || state === 'unseen' || state === 'not_started') return 'not_started';
      return `mastery:${state}`;
    };

    // Every learnable node counts as required. The curated hierarchy nodes
    // (subject, milestone) are navigation/landmarks, not work items.
    const required = rows.filter((row) => row.node_type !== 'subject' && row.node_type !== 'milestone');
    const completed = required.filter(isSatisfied).length;
    const total = required.length;
    const percent = total ? Math.round((completed / total) * 100) : 0;

    const remaining = required.filter((row) => !isSatisfied(row)).map((row) => ({
      nodeId: row.id,
      label: labelOf(row, metaOf(row)),
      reason: reasons(row)
    }));

    const incoming = new Map();
    for (const edge of edges) {
      if (String(edge.kind) !== 'required') continue;
      if (!incoming.has(String(edge.to_id))) incoming.set(String(edge.to_id), []);
      incoming.get(String(edge.to_id)).push(String(edge.from_id));
    }
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    const ready = rows
      .filter((row) => row.node_type !== 'subject' && row.node_type !== 'milestone' && !isSatisfied(row))
      .filter((row) => (incoming.get(String(row.id)) || []).every((from) => {
        const prereq = byId.get(from);
        return prereq ? isSatisfied(prereq) : true;
      }))
      .map((row) => String(row.id));

    const milestones = rows.filter((row) => row.node_type === 'milestone').map((row) => {
      const meta = metaOf(row);
      const nodeIds = Array.isArray(meta.nodeIds) ? meta.nodeIds.map(Number) : [];
      const targets = nodeIds.length
        ? nodeIds.map((nid) => byId.get(nid)).filter(Boolean)
        : required;
      return {
        label: labelOf(row, meta),
        targetAt: meta.targetAt || null,
        achieved: targets.length > 0 && targets.every(isSatisfied)
      };
    });

    return {
      percent,
      completed,
      total,
      remaining,
      ready,
      milestones,
      courseId: cid
    };
  }

  /* --------------------------------------------------------------- API */

  function get(courseId) {
    const course = getCourse(courseId);
    const cid = course.id;
    const { rows, edges } = load(cid, course);
    const nodes = rows.map(mapNode);
    const nodeIds = new Set(nodes.map((node) => node.id));
    return {
      courseId: cid,
      title: course.title,
      objective: course.objective || null,
      level: course.level || 'beginner',
      nodes,
      edges: edges.map(mapEdge).filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
      milestones: nodes
        .filter((node) => node.nodeType === 'milestone')
        .map((node) => ({
          id: node.id,
          label: node.label,
          targetAt: node.metadata.targetAt || null,
          nodeIds: Array.isArray(node.metadata.nodeIds) ? node.metadata.nodeIds : [],
          status: node.status
        })),
      progress: computeProgress(cid, rows, edges),
      caveat: PATHWAY_CAVEAT,
      pathwayCaveat: PATHWAY_CAVEAT,
      caveats: { pathway: PATHWAY_CAVEAT }
    };
  }

  function update(courseId, patch = {}) {
    const course = getCourse(courseId);
    if (patch.title == null) throw fail('INVALID_TITLE', 'title is required');
    const title = T.text(patch.title, { max: 200, required: true, field: 'title' });
    const changes = { title, user_edited: 1 };
    if (patch.objective != null) changes.objective = T.text(patch.objective, { max: 2000, field: 'objective' });
    store.update(TABLES.courses, course.id, changes);
    emit('roadmap:progress', { courseId: course.id, mutation: 'update', title }, 'user');
    return {
      courseId: course.id,
      title,
      objective: changes.objective === undefined ? course.objective || null : changes.objective,
      level: course.level || 'beginner',
      userEdited: 1
    };
  }

  function addNode(courseId, input = {}) {
    const course = getCourse(courseId);
    const cid = course.id;
    const nodeType = T.oneOf(input.nodeType, T.ROADMAP_NODE_TYPES, 'nodeType', { fallback: 'concept' });

    let parentId = null;
    if (input.parentId != null && input.parentId !== '') {
      parentId = nodeById(cid, input.parentId, 'parentId').id;
    }

    let conceptKey = null;
    let sources = normaliseSources(input.sources);
    let label = input.label ? T.text(input.label, { max: 200, field: 'label' }) : null;
    if (input.conceptKey != null && input.conceptKey !== '') {
      conceptKey = String(input.conceptKey);
      const row = conceptRow(conceptKey);
      if (!row) throw fail('UNKNOWN_CONCEPT', `concept ${conceptKey} is not in learn3_concepts`);
      if (!label) label = conceptLabel(conceptKey, row);
      const grounded = sourcesForConcept(conceptKey, row);
      if (!sources.length) sources = grounded;
    }
    if (!label) label = nodeType === 'milestone' ? 'Milestone' : nodeType;

    const meta = {
      label,
      sources,
      x: clampNumber(input.x, -1e6, 1e6, 0),
      y: clampNumber(input.y, -1e6, 1e6, 0),
      userEdited: true
    };
    if (input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)) {
      for (const [key, value] of Object.entries(input.metadata)) {
        if (key !== 'x' && key !== 'y' && key !== 'sources') meta[key] = value;
      }
    }
    const inserted = store.insert(TABLES.nodes, {
      course_id: cid,
      node_type: nodeType,
      parent_id: parentId,
      concept_key: conceptKey,
      position: clampNumber(input.position, 0, 1e6, nextPosition(cid)),
      status: input.status ? String(input.status) : 'planned',
      metadata_json: meta
    });
    const row = store.get(TABLES.nodes, inserted.id);
    emit('roadmap:progress', { courseId: cid, mutation: 'addNode', nodeId: inserted.id }, 'user');
    return mapNode(row);
  }

  function addEdge(courseId, input = {}) {
    const course = getCourse(courseId);
    const cid = course.id;
    const from = nodeById(cid, input.from, 'from').id;
    const to = nodeById(cid, input.to, 'to').id;
    const kind = T.oneOf(input.kind, EDGE_KINDS, 'kind', { fallback: 'required' });
    const edge = insertEdge(from, to, kind);
    emit('roadmap:progress', { courseId: cid, mutation: 'addEdge', edgeId: edge.id }, 'user');
    return edge;
  }

  function move(courseId, nodeId, input = {}) {
    const course = getCourse(courseId);
    const cid = course.id;
    const row = nodeById(cid, nodeId, 'nodeId');
    const meta = metaOf(row);
    meta.x = clampNumber(input.x, -1e6, 1e6, Number(meta.x) || 0);
    meta.y = clampNumber(input.y, -1e6, 1e6, Number(meta.y) || 0);
    store.update(TABLES.nodes, row.id, { metadata_json: meta });
    const updated = store.get(TABLES.nodes, row.id);
    emit('roadmap:progress', { courseId: cid, mutation: 'move', nodeId: row.id }, 'user');
    return mapNode(updated);
  }

  function reorder(courseId, orderedIds = []) {
    const course = getCourse(courseId);
    const cid = course.id;
    if (!Array.isArray(orderedIds)) throw fail('INVALID_ORDER', 'orderedIds must be an array');
    const rows = nodesFor(cid);
    const known = new Set(rows.map((row) => String(row.id)));
    const ordered = orderedIds.map((value) => toId(value, 'orderedIds'));
    for (const nid of ordered) {
      if (!known.has(nid)) throw fail('NODE_NOT_FOUND', `node ${nid} is not in course ${cid}`);
    }
    const seen = new Set();
    for (const nid of ordered) {
      if (seen.has(nid)) throw fail('INVALID_ORDER', `node ${nid} appears twice in orderedIds`);
      seen.add(nid);
    }
    const remainder = rows.map((row) => String(row.id)).filter((nid) => !seen.has(nid));
    const finalOrder = ordered.concat(remainder);
    store.transaction(() => {
      finalOrder.forEach((nid, index) => {
        store.update(TABLES.nodes, nid, { position: index });
      });
    });
    emit('roadmap:progress', { courseId: cid, mutation: 'reorder', orderedIds: ordered }, 'user');
    return nodesFor(cid).map(mapNode);
  }

  function milestone(courseId, input = {}) {
    const course = getCourse(courseId);
    const cid = course.id;
    const label = T.text(input.label, { max: 200, required: true, field: 'label' });
    let nodeIds = [];
    if (input.nodeIds != null) {
      if (!Array.isArray(input.nodeIds)) throw fail('INVALID_NODE_IDS', 'nodeIds must be an array');
      nodeIds = input.nodeIds.map((value) => nodeById(cid, value, 'nodeIds').id);
    }
    let targetAt = null;
    if (input.targetAt != null && input.targetAt !== '') {
      targetAt = input.targetAt instanceof Date ? input.targetAt.toISOString() : String(input.targetAt);
    }
    const meta = {
      label,
      targetAt,
      nodeIds,
      x: clampNumber(input.x, -1e6, 1e6, 0),
      y: clampNumber(input.y, -1e6, 1e6, 0),
      sources: normaliseSources(input.sources),
      userEdited: true
    };
    const inserted = store.insert(TABLES.nodes, {
      course_id: cid,
      node_type: 'milestone',
      parent_id: input.parentId != null && input.parentId !== '' ? nodeById(cid, input.parentId, 'parentId').id : null,
      concept_key: null,
      position: nextPosition(cid),
      status: 'planned',
      metadata_json: meta
    });
    const row = store.get(TABLES.nodes, inserted.id);
    emit('roadmap:progress', { courseId: cid, mutation: 'milestone', nodeId: inserted.id }, 'user');
    return mapNode(row);
  }

  function progress(courseId) {
    const course = getCourse(courseId);
    const cid = course.id;
    const { rows, edges } = load(cid, course);
    return computeProgress(cid, rows, edges);
  }

  return { get, update, addNode, addEdge, move, reorder, milestone, progress };
}

module.exports = createRoadmapEngine;
module.exports.createRoadmapEngine = createRoadmapEngine;
