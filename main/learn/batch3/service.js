/* ============================================================================
   Batch 3 service façade.

   One object is constructed in main/ipc.js and handed to registerLearn3Ipc.
   It owns the database handle and the shared adapters, builds each feature
   engine once, and delegates. Concepts and grounding are composed here from
   the existing kintel/knowledge substrate — they are not re-implemented.

   An engine file that has not shipped yet degrades to an ENGINE_UNAVAILABLE
   error rather than preventing the app from starting.
   ========================================================================== */
'use strict';

const path = require('node:path');
const C = require('./contracts');
const { createBatch3Store, parseJson } = require('./store');
const grounding = require('./grounding');

const DEFAULT_SETTINGS = Object.freeze({
  dailyLimit: 30,
  desiredRetention: 0.9,
  studyDays: [0, 1, 2, 3, 4, 5, 6],
  reminders: false,
  algorithm: 'fsrs',
  fixedIntervalDays: 3,
  tutorMode: 'socratic',
  difficulty: 'medium',
  offlineOnly: false
});

function unavailable(name) {
  return () => {
    const err = new Error(`Batch 3 engine ${name} is unavailable in this build`);
    err.code = 'ENGINE_UNAVAILABLE';
    throw err;
  };
}

function stub(factory, name) {
  try {
    return factory();
  } catch (_) {
    const fn = unavailable(name);
    return new Proxy({}, { get: () => fn });
  }
}

function stubEngine(name) {
  const fn = unavailable(name);
  return new Proxy({}, { get: () => fn });
}

const ENGINE_FILES = {
  courses: ['createCourseBuilderEngine', 'course-builder.js'],
  adaptive: ['createAdaptiveEngine', 'adaptive.js'],
  tutor: ['createTutorEngine', 'tutor.js'],
  spaced: ['createSpacedEngine', 'spaced.js'],
  recall: ['createRecallEngine', 'recall.js'],
  mastery: ['createMasteryEngine', 'mastery.js'],
  exam: ['createExamEngine', 'exam.js'],
  visualizer: ['createVisualizerEngine', 'visualizer.js'],
  formula: ['createFormulaEngine', 'formula.js'],
  roadmap: ['createRoadmapEngine', 'roadmap.js']
};

function createLearn3Service({
  db,
  contracts = C,
  grounding: g = grounding,
  store = null,
  userData = null,
  ai = null,
  now = () => new Date(),
  kintel = null,
  intelligence = null,
  knowledge = null
} = {}) {
  if (!db) throw new Error('createLearn3Service needs a database');
  const s = store || createBatch3Store({ db, now });
  const context = { db, contracts, grounding: g, store: s, now, ai };
  const engines = {};
  for (const [name, [exportName, file]] of Object.entries(ENGINE_FILES)) {
    engines[name] = stubEngine(exportName);
    try {
      const mod = require(path.join(__dirname, file));
      const factory = mod[exportName] || mod.factory;
      if (typeof factory === 'function') engines[name] = stub(() => factory(context), exportName);
    } catch (_) {
      /* keep the degrading stub installed above */
    }
  }

  function settings() {
    return { ...DEFAULT_SETTINGS, ...(s.setting('dashboard3', {}) || {}) };
  }

  function updateSettings(patch = {}) {
    const next = { ...settings(), ...patch };
    for (const key of Object.keys(next)) {
      if (!(key in DEFAULT_SETTINGS)) delete next[key];
    }
    next.dailyLimit = C.clamp(next.dailyLimit, 1, 500);
    next.desiredRetention = C.clamp(next.desiredRetention, 0.7, 0.99);
    next.studyDays = Array.isArray(next.studyDays)
      ? [...new Set(next.studyDays.map((d) => Math.trunc(Number(d))).filter((d) => d >= 0 && d <= 6))]
      : DEFAULT_SETTINGS.studyDays;
    s.setSetting('dashboard3', next);
    if (patch.desiredRetention != null || patch.dailyLimit != null || patch.algorithm != null) {
      try { engines.spaced.configure(next); } catch (_) { /* engine may be absent */ }
    }
    s.event('settings:updated', { keys: Object.keys(patch) });
    return next;
  }

  function dashboard() {
    const courses = s.list('learn3_courses', { order: 'updated_at DESC', limit: 8 });
    const concepts = s.count('learn3_concepts');
    const questions = s.count('learn3_questions');
    const cards = s.count('learn3_cards');
    const exams = s.list('learn3_exams', { where: "status IN ('draft','in_progress')", order: 'created_at DESC', limit: 5 });
    const queue = [];
    try { queue.push(...engines.spaced.queue({ limit: 8 })); } catch (_) { /* offline / absent */ }
    const recent = s.list('learn3_events', { order: 'id DESC', limit: 12 })
      .map((e) => ({ id: e.id, kind: e.kind, actor: e.actor, createdAt: e.created_at, payload: e.payload_json }));
    return {
      courses: courses.map((c) => ({
        id: c.id, courseId: c.course_id, title: c.title, objective: c.objective,
        level: c.level, status: c.status, version: c.version, userEdited: !!c.user_edited
      })),
      stats: {
        courses: courses.length, concepts, questions, cards,
        dueReviews: queue.length, activeExams: exams.length
      },
      reviewQueue: queue,
      upcomingAssessments: exams.map((e) => ({ id: e.id, courseId: e.course_id, status: e.status, startedAt: e.started_at })),
      recentActivity: recent,
      recommendations: [],
      caveats: [C.CAVEATS.gap, C.CAVEATS.recommendation]
    };
  }

  /* --- concepts: adapter over ki_concepts + learn3 overlay ---------------- */

  function conceptRow(conceptKey) {
    const row = s.get('learn3_concepts', String(conceptKey), 'concept_key');
    if (!row) return null;
    const evidence = g.conceptEvidence({ db, conceptKey, limit: 10 });
    const mastery = s.get('learn3_mastery', String(conceptKey), 'concept_key');
    return {
      id: row.concept_key,
      conceptKey: row.concept_key,
      label: (evidence.concept && evidence.concept.label) || row.concept_key,
      description: (s.setting(`concept:overlay:${row.concept_key}`, {}) || {}).description || null,
      tags: (s.setting(`concept:overlay:${row.concept_key}`, {}) || {}).tags || [],
      courseId: row.course_id,
      moduleId: row.module_id,
      status: row.status,
      learningState: mastery ? mastery.state : 'not_started',
      masteryState: mastery ? C.toMasteryState(mastery.state) : 'unexplored',
      confidence: mastery ? mastery.confidence : 0,
      difficulty: row.difficulty,
      prerequisites: row.prerequisites_json || [],
      related: row.related_json || [],
      sources: row.sources_json || (evidence.sources || []),
      reviewState: evidence.concept ? evidence.concept.status : 'unverified',
      origin: evidence.concept ? evidence.concept.origin : null,
      caveat: C.CAVEATS.concept
    };
  }

  const concepts = {
    list(opts = {}) {
      const where = [];
      const params = [];
      if (opts.courseId != null) { where.push('course_id = ?'); params.push(Number(opts.courseId)); }
      if (opts.state) { where.push('status = ?'); params.push(String(opts.state)); }
      const rows = s.list('learn3_concepts', {
        where: where.join(' AND '), params, order: 'concept_key ASC', limit: opts.limit || 200
      });
      return rows.map((r) => conceptRow(r.concept_key)).filter(Boolean);
    },
    get(id) { return conceptRow(id); },
    update(id, patch = {}) {
      const current = s.setting(`concept:overlay:${id}`, {}) || {};
      const next = { ...current };
      for (const key of ['label', 'description', 'tags']) {
        if (patch[key] !== undefined) next[key] = patch[key];
      }
      s.setSetting(`concept:overlay:${id}`, next);
      s.event('concept:updated', { id });
      return conceptRow(id);
    },
    state(id) {
      const row = s.get('learn3_mastery', String(id), 'concept_key');
      return row ? engines.mastery.get(id) : { conceptKey: id, state: 'not_started', confidence: 0, sources: [] };
    },
    prereqs(id) {
      return s.list('learn3_concept_prereqs', { where: 'concept_key = ?', params: [String(id)], order: 'prereq_key ASC' })
        .map((r) => ({ conceptKey: r.prereq_key, strength: r.strength, kind: r.kind, label: (g.conceptEvidence({ db, conceptKey: r.prereq_key }).concept || {}).label || r.prereq_key }));
    },
    next(id, opts = {}) {
      try { return engines.adaptive.nextConcept({ courseId: opts.courseId, conceptKey: id, limit: opts.limit || 5 }); }
      catch (_) { return []; }
    },
    mastery(id) { return engines.mastery.get(id); },
    setMastery(id, assessment = {}) {
      const record = engines.mastery.set(id, assessment);
      if (assessment.correctness != null) {
        try {
          engines.adaptive.recordAttempt({
            conceptKey: id,
            correctness: assessment.correctness,
            verified: !!assessment.verified,
            questionDifficulty: assessment.questionDifficulty,
            confidenceBefore: assessment.confidenceBefore,
            confidenceAfter: assessment.confidenceAfter,
            timeSpent: assessment.timeSpent
          });
        } catch (_) { /* adaptive engine optional */ }
      }
      if (kintel && typeof kintel.setMastery === 'function') {
        try { kintel.setMastery(id, C.toMasteryState(record.state), { source: 'learn3', confidence: record.confidence }); }
        catch (_) { /* canonical store optional */ }
      }
      return record;
    },
    graph(opts = {}) {
      const where = opts.courseId != null ? 'course_id = ?' : '';
      const params = opts.courseId != null ? [Number(opts.courseId)] : [];
      const nodes = s.list('learn3_concepts', { where, params, order: 'concept_key ASC', limit: 500 })
        .map((r) => {
          const row = conceptRow(r.concept_key);
          return { id: r.concept_key, label: row.label, state: row.learningState, sources: row.sources };
        });
      const edges = s.list('learn3_concept_prereqs', { order: 'concept_key ASC', limit: 2000 })
        .map((r) => ({ from: r.prereq_key, to: r.concept_key, kind: r.kind, strength: r.strength }));
      return { nodes, edges, caveat: C.CAVEATS.connection || C.CAVEATS.pathway };
    }
  };

  const groundingApi = {
    search(query, opts = {}) { return g.search({ db, query, bookIds: opts.bookIds || [], limit: opts.limit || 20 }); },
    sources(ref = {}) {
      if (ref.conceptKey) return g.conceptEvidence({ db, conceptKey: ref.conceptKey, limit: ref.limit || 20 }).sources;
      if (ref.passageId) {
        const p = g.passageById({ db, passageId: ref.passageId });
        return p ? [p.source] : [];
      }
      return g.bookPassages({ db, bookId: ref.bookId, limit: ref.limit || 40 }).map((p) => p.source);
    },
    passage(passageId, opts = {}) { return g.passageById({ db, passageId }); }
  };

  function analytics(opts = {}) {
    const where = opts.since ? "created_at >= ?" : '';
    const params = opts.since ? [String(opts.since)] : [];
    const rows = s.list('learn3_events', { where, params, order: 'id DESC', limit: opts.limit || 200 });
    const counts = {};
    for (const row of rows) counts[row.kind] = (counts[row.kind] || 0) + 1;
    return {
      summary: { since: opts.since || null, events: rows.length, byKind: counts, concepts: s.count('learn3_concepts'), attempts: s.count('learn3_attempts'), reviews: s.count('learn3_reviews') },
      events: rows.map((e) => ({ id: e.id, kind: e.kind, actor: e.actor, createdAt: e.created_at, payload: e.payload_json })),
      caveats: [C.CAVEATS.activity || C.CAVEATS.identity]
    };
  }

  return {
    db,
    store: s,
    contracts,
    grounding: groundingApi,
    engines,
    services: { kintel, intelligence, knowledge },
    userData,
    dashboard,
    settings: { get: settings, update: updateSettings },
    concepts,
    courses: engines.courses,
    recall: {
      ...engines.recall,
      deck: {
        create: (input) => engines.recall.deckCreate(input || {}),
        list: (opts) => engines.recall.deckList(opts || {}),
        export: (id, opts) => engines.recall.deckExport(id, opts || {})
      }
    },
    review: engines.spaced,
    exam: engines.exam,
    tutor: engines.tutor,
    visualize: engines.visualizer,
    formula: engines.formula,
    roadmap: engines.roadmap,
    analytics: { summary: (o) => analytics(o).summary, events: (o) => analytics(o).events }
  };
}

module.exports = {
  createLearn3Service,
  DEFAULT_SETTINGS
};
