/* ============================================================================
   Batch 3 — Feature 21: AI Course Builder.

   Generates a Learn-3 course strictly from evidence Batch 1/2 already indexed.
   Nothing in this engine invents a passage, a book, a quote or a prerequisite:
   every persisted row is checked with contracts.assertGrounded before its write,
   and the plan is fully built (read-only) before the single transaction starts.

   The optional `ai` collaborator is allowed to decorate, never to authorise.
   If it is missing, slow-shaped, or throws, the deterministic grounded plan is
   used unchanged.
   ========================================================================== */
'use strict';

function createCourseBuilderEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  if (!db || !contracts || !grounding || !store) {
    throw new Error('createCourseBuilderEngine needs db, contracts, grounding and store');
  }

  const T = contracts.SCHEMA_KEYS;
  const iso = () => contracts.nowIso(now());
  const fail = (code, message) => ({ ok: false, code, ...(message ? { message } : {}) });
  const asNum = (value, fallback = 0) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  const short = (value, max = 500) =>
    String(value == null ? '' : value).trim().replace(/\s+/g, ' ').slice(0, Math.max(1, max));
  const pick = (row, names) => {
    if (!row) return null;
    for (const name of names) {
      const value = row[name];
      if (value != null && String(value).trim() !== '') return value;
    }
    return null;
  };
  const uniqRefs = (refs) => {
    const seen = new Set();
    const out = [];
    for (const ref of Array.isArray(refs) ? refs : []) {
      if (!ref || typeof ref !== 'object') continue;
      const key = JSON.stringify([ref.bookId, ref.passageId, ref.quote, ref.page]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ref);
    }
    return out;
  };
  const safeSources = (rows) => {
    const out = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const refs = Array.isArray(row && row.sources_json)
        ? row.sources_json
        : row && Array.isArray(row.evidence) ? row.evidence : [];
      for (const ref of refs) if (ref && typeof ref === 'object') out.push(ref);
    }
    return uniqRefs(out);
  };

  /* --------------------------------------------------------------- reads -- */

  function courseRow(id) {
    try {
      return store.get(T.courses, id) || null;
    } catch (_) {
      return null;
    }
  }

  function requireCourse(id) {
    const row = courseRow(id);
    if (!row) throw new Error('course not found');
    return row;
  }

  function courseBooks(courseId) {
    try {
      return store
        .many('SELECT book_id FROM learn_course_books WHERE course_id = ? ORDER BY position ASC', [courseId])
        .map((row) => Number(row.book_id))
        .filter((n) => Number.isFinite(n) && n > 0);
    } catch (_) {
      return [];
    }
  }

  function readFull(id) {
    const course = courseRow(id);
    if (!course) return null;
    const modules = store.list(T.modules, {
      where: 'course_id = ?', params: [id], order: 'position ASC, id ASC', limit: 1000
    });
    const chapters = store.list(T.chapters, {
      where: 'course_id = ?', params: [id], order: 'position ASC, id ASC', limit: 1000
    });
    const concepts = store.list(T.concepts, {
      where: 'course_id = ?', params: [id], order: 'concept_key ASC', limit: 1000
    });
    let prereqs = [];
    let sources = [];
    let sourceRows = [];
    const keys = concepts.map((c) => String(c.concept_key));
    if (keys.length) {
      const holes = keys.map(() => '?').join(',');
      prereqs = store.list(T.concept_prereqs, {
        where: `concept_key IN (${holes})`, params: keys,
        order: 'concept_key ASC, prereq_key ASC', limit: 1000
      });
      sourceRows = store.list(T.concept_sources, {
        where: `concept_key IN (${holes})`, params: keys, order: 'id ASC', limit: 1000
      });
      sources = sourceRows.map((row) => ({
        bookId: asNum(row.book_id, null),
        chapter: row.chapter || null,
        page: asNum(row.page, null),
        passageId: row.passage_id || null,
        quote: row.quote || '',
        kind: row.kind || 'page'
      }));
    }
    const chapterSources = chapters.flatMap((ch) =>
      safeSources([ch]).map((ref) => ({ ...ref, chapterId: ch.id, chapterLabel: ch.chapter_label }))
    );
    return {
      id: course.id,
      courseId: asNum(course.course_id, null),
      pathwayId: course.pathway_id || null,
      title: course.title,
      objective: course.objective || null,
      level: course.level,
      status: course.status,
      version: asNum(course.version, 0),
      userEdited: !!course.user_edited,
      settings: course.settings_json || {},
      createdAt: course.created_at || null,
      updatedAt: course.updated_at || null,
      modules,
      chapters,
      concepts,
      prereqs,
      sources: uniqRefs([...sources, ...chapterSources]),
      sourceRows
    };
  }

  const snapshotOf = (id) => {
    const full = readFull(id);
    return full ? JSON.parse(JSON.stringify(full)) : null;
  };

  /* ------------------------------------------------------------ versions -- */

  function nextVersion(id) {
    const row = courseRow(id);
    return asNum(row && row.version, 0) + 1;
  }

  /** Bump the course version and append a full snapshot event. */
  function recordVersion(id, meta = {}) {
    const version = nextVersion(id);
    store.update(T.courses, id, { user_edited: 1, version });
    const snapshot = snapshotOf(id);
    store.event('course-version', { courseId: id, version, snapshot, ...meta }, 'system');
    return { version, snapshot };
  }

  function version(id) {
    if (!courseRow(id)) return [];
    return store
      .list(T.events, { where: "kind = 'course-version'", order: 'id ASC', limit: 1000 })
      .filter((event) => {
        const payload = event.payload_json || event.payload;
        return payload && String(payload.courseId) === String(id) && asNum(payload.version, 0) > 0;
      })
      .map((event) => {
        const payload = event.payload_json || event.payload;
        return {
          version: asNum(payload.version, 0),
          createdAt: event.created_at || null,
          actor: event.actor || 'system',
          snapshot: payload.snapshot || null,
          meta: payload.meta || null
        };
      })
      .sort((a, b) => a.version - b.version);
  }

  /* ---------------------------------------------------------- grounding --- */

  function groundedPassages(objective, bookIds) {
    const terms = grounding.tokens(objective || '');
    const found = [];
    for (const term of terms) {
      try {
        const hits = grounding.search({ db, query: term, bookIds, limit: 20 });
        for (const hit of Array.isArray(hits) ? hits : []) if (hit && hit.passageId) found.push(hit);
      } catch (_) {
        /* a missing FTS index must not abort a grounded generation */
      }
    }
    // A book's passages are only a fallback when the objective has no usable
    // search terms; otherwise they would make every objective look supported.
    if (terms.length) return uniqRefs(found);
    for (const bookId of bookIds) {
      try {
        const passages = grounding.bookPassages({ db, bookId, limit: 60 });
        for (const passage of Array.isArray(passages) ? passages : []) {
          if (passage && passage.passageId) found.push(passage);
        }
      } catch (_) {
        /* keep whatever the term search already returned */
      }
    }
    return uniqRefs(found);
  }

  /**
   * Prerequisites come only from already-indexed KB facts. Unknown table shapes
   * are tolerated: each probe is isolated and an empty answer is honest.
   */
  function prerequisitesFor(conceptKey) {
    const edges = [];
    const key = String(conceptKey);
    try {
      const rows = store.many('SELECT * FROM ki_edges LIMIT 4000', []);
      for (const row of rows) {
        const kind = String(pick(row, ['kind', 'relation', 'type']) || '').toLowerCase();
        if (!kind.includes('prereq') && String(row.kind) !== 'prerequisite') continue;
        const source = pick(row, ['source', 'from', 'from_slug', 'from_concept', 'source_slug', 'a']);
        const target = pick(row, ['target', 'to', 'to_slug', 'to_concept', 'target_slug', 'b']);
        if (String(target) === key && source != null && String(source) !== key) {
          edges.push({ key: String(source), strength: 1, kind: 'prerequisite' });
        }
      }
    } catch (_) {
      /* ki_edges is optional evidence */
    }
    try {
      const rows = store.many('SELECT * FROM knowledge_pathway_steps LIMIT 4000', []);
      const byPathway = new Map();
      for (const row of rows) {
        const pathway = String(pick(row, ['pathway_id', 'pathway', 'path_id']) || 'path');
        if (!byPathway.has(pathway)) byPathway.set(pathway, []);
        byPathway.get(pathway).push({
          order: asNum(pick(row, ['step_order', 'position', 'step', 'order', 'index']), 0),
          key: pick(row, ['concept_slug', 'concept_key', 'slug', 'node_id', 'concept_id'])
        });
      }
      for (const steps of byPathway.values()) {
        steps.sort((a, b) => a.order - b.order);
        const at = steps.findIndex((s) => s.key != null && String(s.key) === key);
        if (at > 0 && steps[at - 1].key != null && String(steps[at - 1].key) !== key) {
          edges.push({ key: String(steps[at - 1].key), strength: 0.5, kind: 'sequence' });
        }
      }
    } catch (_) {
      /* pathway order is optional evidence */
    }
    const seen = new Set();
    return edges.filter((edge) => {
      if (seen.has(edge.key)) return false;
      seen.add(edge.key);
      return true;
    });
  }

  function aiAssist(context) {
    if (!ai) return null;
    try {
      const fn = typeof ai === 'function'
        ? ai
        : typeof ai.generate === 'function' ? ai.generate.bind(ai) : null;
      if (!fn) return null;
      const out = fn(context);
      if (out && typeof out.then === 'function') return null; // no async dependency
      if (typeof out === 'string') return short(out, 300);
      if (out && typeof out === 'object' && typeof out.note === 'string') return short(out.note, 300);
      return null;
    } catch (_) {
      return null; // deterministic grounded result stands on its own
    }
  }

  /* --------------------------------------------------------- generation --- */

  function plan(input) {
    if (input == null || input.courseId == null || input.courseId === '') return fail('COURSE_REQUIRED');
    let courseId;
    try {
      courseId = contracts.id(input.courseId, 'courseId');
    } catch (_) {
      return fail('COURSE_REQUIRED');
    }
    let baseCourse = null;
    try {
      baseCourse = store.one('SELECT id, title FROM learn_courses WHERE id = ?', [courseId]);
    } catch (_) {
      return fail('COURSE_REQUIRED');
    }
    if (!baseCourse) return fail('COURSE_REQUIRED');

    let bookIds = Array.isArray(input.bookIds)
      ? input.bookIds.map((b) => Number(b)).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    if (!bookIds.length) bookIds = courseBooks(courseId);
    bookIds = [...new Set(bookIds)];

    const objective = short(
      input.objective || baseCourse.title || `Course ${courseId}`,
      2000
    );
    const level = (() => {
      try { return contracts.oneOf(input.level, contracts.LEVELS, 'level', { fallback: 'custom' }); }
      catch (_) { return 'custom'; }
    })();
    const maxModules = (() => {
      try { return contracts.numberIn(input.maxModules, 1, 40, 'maxModules', 8); }
      catch (_) { return 8; }
    })();
    const maxChapters = (() => {
      try { return contracts.numberIn(input.maxChapters, 1, 60, 'maxChapters', 12); }
      catch (_) { return 12; }
    })();

    const passages = groundedPassages(objective, bookIds);
    if (!passages.length) {
      return fail('NO_SOURCE', 'No indexed passage supports this objective in the selected books');
    }

    let concepts = [];
    let books = [];
    try { concepts = grounding.bookConcepts({ db, bookIds, limit: 200 }) || []; } catch (_) { concepts = []; }
    try { books = grounding.libraryBooks({ db, bookIds, limit: 100 }) || []; } catch (_) { books = []; }
    const bookTitles = new Map(books.map((b) => [Number(b.id), String(b.title || '')]));
    const terms = grounding.tokens(objective);

    const groups = [];
    const groupMap = new Map();
    function groupFor(bookId) {
      const key = bookId == null ? 'general' : String(bookId);
      if (!groupMap.has(key)) {
        groups.push({ key, bookId: bookId == null ? null : Number(bookId), passages: [], concepts: [] });
        groupMap.set(key, groups[groups.length - 1]);
      }
      return groupMap.get(key);
    }
    for (const passage of passages) groupFor(passage.bookId).passages.push(passage);
    for (const concept of concepts) groupFor(concept.bookId).concepts.push(concept);

    const orderOf = (group) => {
      const index = bookIds.indexOf(group.bookId);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    };
    groups.sort((a, b) => orderOf(a) - orderOf(b) || String(a.key).localeCompare(String(b.key)));
    const usable = groups.filter((g) => g.passages.length > 0).slice(0, maxModules);
    if (!usable.length) {
      return fail('NO_SOURCE', 'No indexed passage supports this objective in the selected books');
    }

    const modules = [];
    for (let m = 0; m < usable.length; m += 1) {
      const group = usable[m];
      const haystack = `${group.passages.map((p) => p.quote).join(' ')} ${group.concepts
        .map((c) => c.label || '').join(' ')}`.toLowerCase();
      const term = terms.find((t) => haystack.includes(t));
      const title = short(
        bookTitles.get(group.bookId) ||
        (term ? term.charAt(0).toUpperCase() + term.slice(1) : '') ||
        `Module ${m + 1}`,
        200
      );
      const byLabel = new Map();
      for (const passage of group.passages) {
        const label = short(passage.chapter || `Book p.${passage.page}`, 200);
        if (!byLabel.has(label)) byLabel.set(label, []);
        byLabel.get(label).push(passage);
      }
      const chapterDefs = [...byLabel.entries()].slice(0, maxChapters);
      const chapters = chapterDefs.map(([label, chapterPassages], index) => ({
        title: label,
        chapterLabel: label,
        summary: short(chapterPassages[0].quote, 2000),
        position: index,
        pageStart: chapterPassages.reduce((min, p) => Math.min(min, asNum(p.page, 0)), Infinity),
        pageEnd: chapterPassages.reduce((max, p) => Math.max(max, asNum(p.page, 0)), 0),
        sources: uniqRefs(chapterPassages.map((p) => p.source || p))
      }));
      const conceptDefs = [];
      const seenKeys = new Set();
      for (const concept of group.concepts) {
        const key = short(concept.key, 160);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        let chapterIndex = chapterDefs.findIndex(([label]) => concept.chapter && short(concept.chapter, 200) === label);
        if (chapterIndex < 0 && concept.page != null) {
          chapterIndex = chapterDefs.findIndex(([, ps]) => ps.some((p) => asNum(p.page, -1) === asNum(concept.page, -2)));
        }
        if (chapterIndex < 0) chapterIndex = 0;
        const chapterPassages = chapterDefs[chapterIndex][1];
        const related = chapterPassages.find((p) => asNum(p.page, -1) === asNum(concept.page, -2)) || chapterPassages[0];
        let sources = [];
        try {
          const evidence = grounding.conceptEvidence({ db, conceptKey: key, limit: 20 });
          sources = uniqRefs((evidence && evidence.sources) || []);
        } catch (_) { sources = []; }
        if (!sources.length && related) sources = uniqRefs([related.source || related]);
        if (!sources.length) continue; // an ungrounded concept is never persisted
        conceptDefs.push({
          key,
          label: short(concept.label || key, 200),
          definition: short(related && related.quote, 4000),
          confidence: contracts.confidence(concept.confidence == null ? 0 : Number(concept.confidence) || 0),
          status: short(concept.status || 'proposed', 40),
          kind: short(concept.kind || 'topic', 40),
          chapterIndex,
          sources,
          related: group.concepts
            .filter((other) => String(other.key) !== key)
            .slice(0, 12)
            .map((other) => String(other.key))
        });
      }
      modules.push({
        title, summary: short(objective, 2000), position: m,
        bookId: group.bookId, sources: uniqRefs(group.passages.map((p) => p.source || p)),
        chapters, concepts: conceptDefs
      });
    }

    const aiNote = aiAssist({
      objective, bookIds, bookTitles: [...bookTitles.values()],
      conceptKeys: modules.flatMap((m) => m.concepts.map((c) => c.key)),
      passageCount: passages.length
    });

    return {
      ok: true, courseId, objective, level, bookIds, maxModules, maxChapters,
      modules, settings: { bookIds, objective, aiNote, generatedBy: 'course-builder' }
    };
  }

  /* ------------------------------------------------------------ writes ---- */

  function generate(input) {
    const planned = plan(input);
    if (!planned.ok) return planned;
    try {
      const { courseId, objective, level, bookIds, settings } = planned;
      const allSources = uniqRefs(planned.modules.flatMap((m) => m.sources));
      const courseArtifact = contracts.normalizeCourse({
        id: contracts.makeId('course'),
        title: short(objective, 200),
        description: objective,
        level,
        status: 'ready',
        sources: allSources,
        origin: 'derived',
        createdAt: iso()
      });
      contracts.assertGrounded(courseArtifact);

      const inserted = store.transaction(() => {
        store.insert(T.courses, {
          id: courseArtifact.id,
          course_id: courseId,
          pathway_id: null,
          title: courseArtifact.title,
          objective,
          level: courseArtifact.level,
          status: 'ready',
          version: 1,
          user_edited: 0,
          settings_json: settings
        });

        let conceptCount = 0;
        let chapterCount = 0;
        for (const module of planned.modules) {
          const moduleArtifact = contracts.normalizeModule({
            id: contracts.makeId('module'),
            courseId: courseArtifact.id,
            title: module.title,
            summary: module.summary,
            level,
            position: module.position,
            sources: module.sources,
            origin: 'derived',
            createdAt: iso()
          });
          contracts.assertGrounded(moduleArtifact);
          store.insert(T.modules, {
            id: moduleArtifact.id,
            course_id: courseArtifact.id,
            title: moduleArtifact.title,
            objective: objective,
            description: moduleArtifact.summary,
            position: moduleArtifact.position,
            status: 'ready',
            version: 1,
            user_edited: 0,
            settings_json: { bookId: module.bookId, sources: module.sources.length }
          });

          const chapterIds = [];
          for (const chapter of module.chapters) {
            const chapterArtifact = contracts.normalizeChapter({
              id: contracts.makeId('chapter'),
              moduleId: moduleArtifact.id,
              title: chapter.title,
              summary: chapter.summary,
              position: chapter.position,
              pageStart: Number.isFinite(chapter.pageStart) ? chapter.pageStart : null,
              pageEnd: chapter.pageEnd || null,
              sources: chapter.sources,
              origin: 'derived',
              createdAt: iso()
            });
            contracts.assertGrounded(chapterArtifact);
            store.insert(T.chapters, {
              id: chapterArtifact.id,
              module_id: moduleArtifact.id,
              course_id: courseArtifact.id,
              title: chapterArtifact.title,
              description: chapterArtifact.summary,
              chapter_label: chapter.chapterLabel,
              position: chapterArtifact.position,
              status: 'ready',
              sources_json: chapter.sources
            });
            chapterIds.push(chapterArtifact.id);
            chapterCount += 1;
          }

          for (const concept of module.concepts) {
            if (store.get(T.concepts, concept.key, 'concept_key')) continue;
            const chapterId = chapterIds[concept.chapterIndex] || chapterIds[0] || null;
            const conceptArtifact = contracts.normalizeConcept({
              id: contracts.makeId('concept'),
              moduleId: moduleArtifact.id,
              chapterId,
              name: concept.label,
              definition: concept.definition,
              level,
              confidence: concept.confidence,
              tags: concept.related.slice(0, 8),
              sources: concept.sources,
              origin: 'derived',
              createdAt: iso()
            });
            contracts.assertGrounded(conceptArtifact);
            const prereqs = prerequisitesFor(concept.key);
            contracts.assertGrounded({ sources: concept.sources });
            store.insert(T.concepts, {
              concept_key: concept.key,
              module_id: moduleArtifact.id,
              chapter_id: chapterId,
              course_id: courseArtifact.id,
              status: concept.status,
              confidence: conceptArtifact.confidence,
              difficulty: Math.min(1, Number(concept.confidence) || 0.5),
              prerequisites_json: prereqs.map((p) => p.key),
              related_json: concept.related,
              sources_json: concept.sources
            });
            for (const prereq of prereqs) {
              contracts.assertGrounded({ sources: concept.sources });
              store.insert(T.concept_prereqs, {
                concept_key: concept.key,
                prereq_key: prereq.key,
                strength: prereq.strength,
                kind: prereq.kind
              });
            }
            for (const ref of uniqRefs(concept.sources)) {
              const sourceArtifact = { sources: [ref] };
              contracts.assertGrounded(sourceArtifact);
              store.insert(T.concept_sources, {
                id: contracts.makeId('csrc'),
                concept_key: concept.key,
                book_id: ref.bookId,
                chapter: ref.chapter || null,
                page: ref.page || null,
                passage_id: ref.passageId || null,
                quote: ref.quote || null,
                kind: ref.kind || 'page'
              });
            }
            conceptCount += 1;
          }
        }

        const snapshot = snapshotOf(courseArtifact.id);
        store.event('course-version', {
          courseId: courseArtifact.id, version: 1, snapshot,
          meta: { action: 'generate', modules: planned.modules.length, chapters: chapterCount, concepts: conceptCount }
        }, 'system');
        store.event('course-generated', {
          courseId: courseArtifact.id, sourceCourseId: courseId,
          bookIds, modules: planned.modules.length, chapters: chapterCount, concepts: conceptCount
        }, 'system');
        return courseArtifact.id;
      });

      return { ok: true, id: inserted, course: get(inserted) };
    } catch (err) {
      return fail('GENERATION_FAILED', err && err.message ? err.message : String(err));
    }
  }

  /* ----------------------------------------------------------- CRUD ------- */

  function list(opts = {}) {
    const clauses = [];
    const params = [];
    if (opts.level) { clauses.push('level = ?'); params.push(String(opts.level)); }
    if (opts.status) { clauses.push('status = ?'); params.push(String(opts.status)); }
    let limit = 200;
    try { limit = contracts.numberIn(opts.limit, 1, 1000, 'limit', 200); } catch (_) { limit = 200; }
    return store.list(T.courses, {
      where: clauses.join(' AND '), params, order: 'id ASC', limit
    }).map((row) => ({ ...row, settings: row.settings_json || {}, userEdited: !!row.user_edited }));
  }

  function get(id) {
    return readFull(id);
  }

  function deleteCourseById(id) {
    if (!courseRow(id)) return fail('NOT_FOUND', 'course not found');
    store.transaction(() => {
      store.remove(T.courses, id);
      store.event('course-deleted', { courseId: id }, 'system');
    });
    return { ok: true, id };
  }

  function update(id, patch = {}) {
    const row = courseRow(id);
    if (!row) return fail('NOT_FOUND', 'course not found');
    try {
      const existing = readFull(id);
      const merged = contracts.normalizeCourse({
        id: row.id,
        title: patch.title !== undefined ? patch.title : row.title,
        description: patch.objective !== undefined ? patch.objective : row.objective,
        level: patch.level !== undefined ? patch.level : row.level,
        status: patch.status !== undefined ? patch.status : row.status,
        sources: existing.sources,
        createdAt: row.created_at,
        updatedAt: iso()
      });
      contracts.assertGrounded(merged);
      const settings = patch.settings !== undefined ? patch.settings : row.settings_json;
      store.transaction(() => {
        store.update(T.courses, id, {
          title: merged.title,
          objective: merged.description || merged.title,
          level: merged.level,
          status: merged.status,
          settings_json: settings || {}
        });
        recordVersion(id, { action: 'update' });
        store.event('course-updated', { courseId: id }, 'user');
      });
      return get(id);
    } catch (err) {
      return fail('UPDATE_FAILED', err && err.message ? err.message : String(err));
    }
  }

  /* ------------------------------------------------------------- modules -- */

  function sourcesForModule(id, moduleId) {
    const chapters = store.list(T.chapters, {
      where: 'module_id = ?', params: [moduleId], order: 'position ASC', limit: 1000
    });
    const refs = safeSources(chapters);
    if (refs.length) return refs;
    return readFull(id).sources;
  }

  function addModule(id, input = {}) {
    if (!courseRow(id)) return fail('NOT_FOUND', 'course not found');
    try {
      const full = readFull(id);
      const objective = short(input.objective || input.title || full.objective || 'Module', 2000);
      let sources = uniqRefs([
        ...groundedPassages(objective, full.settings.bookIds || []).map((p) => p.source || p),
        ...full.sources
      ]);
      if (!sources.length) return fail('NO_SOURCE', 'No indexed passage supports this module');
      const position = store.count(T.modules, 'course_id = ?', [id]);
      const moduleArtifact = contracts.normalizeModule({
        id: contracts.makeId('module'),
        courseId: id,
        title: short(input.title || objective, 200),
        summary: short(input.description || objective, 2000),
        level: input.level || full.level,
        position,
        sources,
        origin: 'derived',
        createdAt: iso()
      });
      contracts.assertGrounded(moduleArtifact);
      store.transaction(() => {
        store.insert(T.modules, {
          id: moduleArtifact.id,
          course_id: id,
          title: moduleArtifact.title,
          objective,
          description: moduleArtifact.summary,
          position: moduleArtifact.position,
          status: 'ready',
          version: 1,
          user_edited: 1,
          settings_json: input.settings || {}
        });
        recordVersion(id, { action: 'add-module', moduleId: moduleArtifact.id });
        store.event('course-module-added', { courseId: id, moduleId: moduleArtifact.id }, 'user');
      });
      return store.get(T.modules, moduleArtifact.id);
    } catch (err) {
      return fail('ADD_MODULE_FAILED', err && err.message ? err.message : String(err));
    }
  }

  function updateModule(id, moduleId, patch = {}) {
    const module = store.get(T.modules, moduleId);
    if (!module || String(module.course_id) !== String(id)) return fail('NOT_FOUND', 'module not found');
    try {
      const sources = sourcesForModule(id, moduleId);
      if (!sources.length) return fail('NO_SOURCE', 'No indexed passage supports this module');
      const merged = contracts.normalizeModule({
        id: module.id,
        courseId: id,
        title: patch.title !== undefined ? patch.title : module.title,
        summary: patch.description !== undefined ? patch.description : module.description,
        level: patch.level !== undefined ? patch.level : module.level,
        position: patch.position !== undefined ? patch.position : module.position,
        sources,
        origin: 'derived',
        createdAt: module.created_at,
        updatedAt: iso()
      });
      contracts.assertGrounded(merged);
      store.transaction(() => {
        store.update(T.modules, moduleId, {
          title: merged.title,
          objective: patch.objective !== undefined ? patch.objective : module.objective,
          description: merged.summary,
          level: merged.level,
          position: merged.position,
          status: patch.status !== undefined ? patch.status : module.status,
          user_edited: 1
        });
        store.update(T.courses, id, { user_edited: 1 });
        recordVersion(id, { action: 'update-module', moduleId });
        store.event('course-module-updated', { courseId: id, moduleId }, 'user');
      });
      return store.get(T.modules, moduleId);
    } catch (err) {
      return fail('UPDATE_MODULE_FAILED', err && err.message ? err.message : String(err));
    }
  }

  /** Dense renumbering from zero, matching the existing Learn store pattern. */
  function reorderModules(id, orderedIds = []) {
    if (!Array.isArray(orderedIds)) return fail('INVALID_ORDER', 'orderedIds must be an array');
    if (!courseRow(id)) return fail('NOT_FOUND', 'course not found');
    return store.transaction(() => {
      const update = store.db.prepare(`UPDATE ${T.modules} SET position = ? WHERE id = ? AND course_id = ?`);
      const ids = [];
      const seen = new Set();
      for (const raw of orderedIds) {
        const key = String(raw);
        if (seen.has(key)) continue;
        seen.add(key);
        ids.push(key);
      }
      ids.forEach((moduleId, index) => update.run(index, moduleId, id));
      const holes = ids.map(() => '?').join(',');
      const sql = ids.length
        ? `SELECT id FROM ${T.modules} WHERE course_id = ? AND id NOT IN (${holes}) ORDER BY position ASC, id ASC`
        : `SELECT id FROM ${T.modules} WHERE course_id = ? ORDER BY position ASC, id ASC`;
      const remaining = store.many(sql, [id, ...ids]);
      remaining.forEach((row, index) => update.run(ids.length + index, row.id, id));
      store.update(T.courses, id, { user_edited: 1 });
      recordVersion(id, { action: 'reorder-modules' });
      store.event('course-modules-reordered', { courseId: id, order: ids }, 'user');
      return get(id).modules;
    });
  }

  /* ------------------------------------------------------------ chapters -- */

  function sourcesForChapter(module) {
    if (module && Array.isArray(module.sources_json) && module.sources_json.length) return module.sources_json;
    const concepts = store.list(T.concepts, {
      where: 'module_id = ?', params: [module ? module.id : -1], order: 'concept_key ASC', limit: 1000
    });
    return safeSources(concepts);
  }

  function addChapter(id, moduleId, input = {}) {
    const module = store.get(T.modules, moduleId);
    if (!module || String(module.course_id) !== String(id)) return fail('NOT_FOUND', 'module not found');
    try {
      const full = readFull(id);
      const objective = short(input.objective || input.title || full.objective || 'Chapter', 2000);
      let sources = uniqRefs([
        ...groundedPassages(objective, full.settings.bookIds || []).map((p) => p.source || p),
        ...sourcesForChapter(module)
      ]);
      if (!sources.length) return fail('NO_SOURCE', 'No indexed passage supports this chapter');
      const position = store.count(T.chapters, 'module_id = ?', [moduleId]);
      const label = short(input.chapterLabel || input.title || `Book p.${sources[0].page || 1}`, 200);
      const chapterArtifact = contracts.normalizeChapter({
        id: contracts.makeId('chapter'),
        moduleId,
        title: short(input.title || label, 200),
        summary: short(input.description || objective, 2000),
        position,
        pageStart: input.pageStart != null ? input.pageStart : sources[0].page || null,
        pageEnd: input.pageEnd != null ? input.pageEnd : null,
        sources,
        origin: 'derived',
        createdAt: iso()
      });
      contracts.assertGrounded(chapterArtifact);
      store.transaction(() => {
        store.insert(T.chapters, {
          id: chapterArtifact.id,
          module_id: moduleId,
          course_id: id,
          title: chapterArtifact.title,
          description: chapterArtifact.summary,
          chapter_label: label,
          position: chapterArtifact.position,
          status: 'ready',
          sources_json: sources
        });
        store.update(T.modules, moduleId, { user_edited: 1 });
        store.update(T.courses, id, { user_edited: 1 });
        recordVersion(id, { action: 'add-chapter', moduleId, chapterId: chapterArtifact.id });
        store.event('course-chapter-added', { courseId: id, moduleId, chapterId: chapterArtifact.id }, 'user');
      });
      return store.get(T.chapters, chapterArtifact.id);
    } catch (err) {
      return fail('ADD_CHAPTER_FAILED', err && err.message ? err.message : String(err));
    }
  }

  function updateChapter(id, chapterId, patch = {}) {
    const chapter = store.get(T.chapters, chapterId);
    if (!chapter || String(chapter.course_id) !== String(id)) return fail('NOT_FOUND', 'chapter not found');
    try {
      const sources = safeSources([chapter]);
      if (!sources.length) return fail('NO_SOURCE', 'No indexed passage supports this chapter');
      const merged = contracts.normalizeChapter({
        id: chapter.id,
        moduleId: patch.moduleId !== undefined ? patch.moduleId : chapter.module_id,
        title: patch.title !== undefined ? patch.title : chapter.title,
        summary: patch.description !== undefined ? patch.description : chapter.description,
        position: patch.position !== undefined ? patch.position : chapter.position,
        pageStart: patch.pageStart !== undefined ? patch.pageStart : chapter.page_start,
        pageEnd: patch.pageEnd !== undefined ? patch.pageEnd : chapter.page_end,
        sources,
        origin: 'derived',
        createdAt: chapter.created_at,
        updatedAt: iso()
      });
      contracts.assertGrounded(merged);
      store.transaction(() => {
        store.update(T.chapters, chapterId, {
          module_id: merged.moduleId,
          title: merged.title,
          description: merged.summary,
          chapter_label: patch.chapterLabel !== undefined ? patch.chapterLabel : chapter.chapter_label,
          position: merged.position,
          status: patch.status !== undefined ? patch.status : chapter.status,
          sources_json: sources
        });
        store.update(T.courses, id, { user_edited: 1 });
        recordVersion(id, { action: 'update-chapter', chapterId });
        store.event('course-chapter-updated', { courseId: id, chapterId }, 'user');
      });
      return store.get(T.chapters, chapterId);
    } catch (err) {
      return fail('UPDATE_CHAPTER_FAILED', err && err.message ? err.message : String(err));
    }
  }

  function reorderChapters(id, moduleId, orderedIds = []) {
    const module = store.get(T.modules, moduleId);
    if (!module || String(module.course_id) !== String(id)) return fail('NOT_FOUND', 'module not found');
    if (!Array.isArray(orderedIds)) return fail('INVALID_ORDER', 'orderedIds must be an array');
    return store.transaction(() => {
      const update = store.db.prepare(
        `UPDATE ${T.chapters} SET position = ? WHERE id = ? AND module_id = ? AND course_id = ?`
      );
      const ids = [];
      const seen = new Set();
      for (const raw of orderedIds) {
        const key = String(raw);
        if (seen.has(key)) continue;
        seen.add(key);
        ids.push(key);
      }
      ids.forEach((chapterId, index) => update.run(index, chapterId, moduleId, id));
      const holes = ids.map(() => '?').join(',');
      const sql = ids.length
        ? `SELECT id FROM ${T.chapters} WHERE module_id = ? AND course_id = ? AND id NOT IN (${holes}) ORDER BY position ASC, id ASC`
        : `SELECT id FROM ${T.chapters} WHERE module_id = ? AND course_id = ? ORDER BY position ASC, id ASC`;
      const remaining = store.many(sql, [moduleId, id, ...ids]);
      remaining.forEach((row, index) => update.run(ids.length + index, row.id, moduleId, id));
      store.update(T.courses, id, { user_edited: 1 });
      recordVersion(id, { action: 'reorder-chapters', moduleId });
      store.event('course-chapters-reordered', { courseId: id, moduleId, order: ids }, 'user');
      return get(id).chapters.filter((ch) => String(ch.module_id) === String(moduleId));
    });
  }

  /* ------------------------------------------------------------- restore -- */

  function restore(id, versionNumber) {
    const target = asNum(versionNumber, NaN);
    if (!Number.isFinite(target)) return fail('VERSION_NOT_FOUND');
    const course = courseRow(id);
    if (!course) return fail('NOT_FOUND', 'course not found');
    const entry = version(id).find((item) => item.version === target && item.snapshot);
    if (!entry) return fail('VERSION_NOT_FOUND');
    const snap = entry.snapshot;
    try {
      const restored = store.transaction(() => {
        const oldKeys = store
          .list(T.concepts, { where: 'course_id = ?', params: [id], order: 'concept_key ASC', limit: 1000 })
          .map((row) => String(row.concept_key));
        if (oldKeys.length) {
          const holes = oldKeys.map(() => '?').join(',');
          store.exec(`DELETE FROM ${T.concept_prereqs} WHERE concept_key IN (${holes})`, oldKeys);
          store.exec(`DELETE FROM ${T.concept_sources} WHERE concept_key IN (${holes})`, oldKeys);
        }
        store.exec(`DELETE FROM ${T.concepts} WHERE course_id = ?`, [id]);
        store.exec(`DELETE FROM ${T.chapters} WHERE course_id = ?`, [id]);
        store.exec(`DELETE FROM ${T.modules} WHERE course_id = ?`, [id]);

        for (const module of Array.isArray(snap.modules) ? snap.modules : []) {
          const { created_at: createdAt, updated_at: updatedAt, ...moduleRow } = module;
          store.insert(T.modules, { ...moduleRow, course_id: id, id: module.id || contracts.makeId('module') });
        }
        for (const chapter of Array.isArray(snap.chapters) ? snap.chapters : []) {
          const { created_at: createdAt, updated_at: updatedAt, ...chapterRow } = chapter;
          store.insert(T.chapters, { ...chapterRow, course_id: id, id: chapter.id || contracts.makeId('chapter') });
        }
        for (const concept of Array.isArray(snap.concepts) ? snap.concepts : []) {
          const { created_at: createdAt, updated_at: updatedAt, ...conceptRow } = concept;
          contracts.assertGrounded({ sources: conceptRow.sources_json || [] });
          store.insert(T.concepts, { ...conceptRow, course_id: id });
        }
        for (const prereq of Array.isArray(snap.prereqs) ? snap.prereqs : []) {
          store.insert(T.concept_prereqs, { ...prereq });
        }
        for (const source of Array.isArray(snap.sourceRows) ? snap.sourceRows : []) {
          const { created_at: createdAt, updated_at: updatedAt, ...sourceRow } = source;
          contracts.assertGrounded({ sources: [{ bookId: sourceRow.book_id, passageId: sourceRow.passage_id, quote: sourceRow.quote, kind: sourceRow.kind }] });
          store.insert(T.concept_sources, { ...sourceRow, id: sourceRow.id || contracts.makeId('csrc') });
        }

        const next = nextVersion(id);
        store.update(T.courses, id, {
          title: snap.title || course.title,
          objective: snap.objective || course.objective,
          level: snap.level || course.level,
          status: snap.status || course.status,
          settings_json: snap.settings || course.settings_json,
          user_edited: 1,
          version: next
        });
        store.event('course-version', {
          courseId: id, version: next, restoredFrom: target, snapshot: snapshotOf(id),
          meta: { action: 'restore' }
        }, 'system');
        store.event('course-restored', { courseId: id, restoredFrom: target, version: next }, 'user');
        return id;
      });
      return { ok: true, id: restored, course: get(restored) };
    } catch (err) {
      return fail('RESTORE_FAILED', err && err.message ? err.message : String(err));
    }
  }

  return {
    generate,
    get,
    list,
    update,
    delete: deleteCourseById,
    version,
    restore,
    addModule,
    updateModule,
    reorderModules,
    addChapter,
    updateChapter,
    reorderChapters
  };
}

module.exports = { createCourseBuilderEngine };
