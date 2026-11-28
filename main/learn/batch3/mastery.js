/* ============================================================================
   Batch 3 — Concept Mastery Tracker (Feature 24).

   One engine, one write path: every mutation goes to learn3_* tables through the
   injected batch-3 store. Labels, passages and books come only from grounding
   evidence or declared concept sources; nothing here invents a citation. Mastery
   is earned by verified, correct attempts — reading time is never an input.
   ========================================================================== */
'use strict';

const DEFAULT_STATES = Object.freeze([
  'not_started', 'exploring', 'learning', 'practicing', 'needs_revision', 'proficient', 'mastered'
]);

const ACTIONS = Object.freeze({
  not_started: 'Read the first supporting passage',
  exploring: 'Summarise the passage in your own words',
  learning: 'Answer a short recall question',
  practicing: 'Complete a mixed-difficulty assessment',
  needs_revision: 'Review the missed prerequisite and retry',
  proficient: 'Attempt advanced/application questions',
  mastered: 'Schedule a spaced review and teach it to someone'
});

/** A response at or above this share is counted as a correct attempt. */
const CORRECT_THRESHOLD = 0.5;
const PROFICIENT_REQUIRED = 5; // verified correct attempts
const MASTERED_REQUIRED = 10; // verified correct attempts
const PRACTICING_REQUIRED = 3; // verified correct attempts
const RANK = Object.freeze({
  not_started: 0,
  exploring: 1,
  learning: 2,
  needs_revision: 2,
  practicing: 3,
  proficient: 4,
  mastered: 5
});

function createMasteryEngine({
  db,
  contracts: C = {},
  grounding = {},
  store,
  now = () => new Date(),
  ai = null
} = {}) {
  if (!db) throw new Error('createMasteryEngine needs a database');
  if (!store) throw new Error('createMasteryEngine needs a store');
  void ai; // no model, no network: this engine is deterministic evidence bookkeeping

  const keys = C.SCHEMA_KEYS && typeof C.SCHEMA_KEYS === 'object' ? C.SCHEMA_KEYS : {};
  const T = Object.freeze({
    mastery: keys.mastery || 'learn3_mastery',
    attempts: keys.attempts || 'learn3_attempts',
    concepts: keys.concepts || 'learn3_concepts',
    prereqs: keys.concept_prereqs || 'learn3_concept_prereqs',
    courses: keys.courses || 'learn3_courses',
    questions: keys.questions || 'learn3_questions',
    events: keys.events || 'learn3_events'
  });
  const STATES = Array.isArray(C.LEARNING_STATES) && C.LEARNING_STATES.length
    ? C.LEARNING_STATES
    : DEFAULT_STATES;
  const TO_MASTERY = C.LEARNING_TO_MASTERY && typeof C.LEARNING_TO_MASTERY === 'object'
    ? C.LEARNING_TO_MASTERY
    : {
        not_started: 'unexplored', exploring: 'unexplored', learning: 'partial',
        practicing: 'covered', needs_revision: 'partial', proficient: 'covered', mastered: 'advanced'
      };

  // ------------------------------------------------------------- primitives --

  function isoNow() {
    const value = now();
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  }

  function requireKey(conceptKey) {
    const key = conceptKey == null ? '' : String(conceptKey).trim();
    if (!key) throw new Error('conceptKey is required');
    return key;
  }

  function clampNum(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  function int(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  }

  function clampLimit(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(1, Math.min(1000, Math.trunc(n))) : fallback;
  }

  function requireCorrectness(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1) {
      throw new Error('correctness must be a finite number between 0 and 1');
    }
    return n;
  }

  function noteText(value) {
    if (value == null || value === '') return null;
    if (typeof C.text === 'function') return C.text(value, { max: 2000, field: 'note' });
    const s = String(value).trim();
    return s ? s.slice(0, 2000) : null;
  }

  function parseVal(value, fallback) {
    if (value == null || value === '') return fallback;
    if (typeof value === 'object') return value;
    try {
      const parsed = JSON.parse(value);
      return parsed == null ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  // ------------------------------------------------------------ sql adapters --

  function oneSql(sql, params = []) {
    if (typeof store.one === 'function') return store.one(sql, params);
    return db.prepare(sql).get(...params) || null;
  }

  function manySql(sql, params = []) {
    if (typeof store.many === 'function') return store.many(sql, params);
    return db.prepare(sql).all(...params);
  }

  function runSql(sql, params = []) {
    if (typeof store.exec === 'function') return store.exec(sql, params);
    return db.prepare(sql).run(...params);
  }

  // A missing sibling table must not turn a read-only view into a crash.
  function safeOne(sql, params = []) {
    try { return oneSql(sql, params); } catch (_) { return null; }
  }

  function safeMany(sql, params = []) {
    try { return manySql(sql, params); } catch (_) { return []; }
  }

  function nextId(prefix, seed) {
    if (store && typeof store.stableId === 'function') return store.stableId(prefix, seed);
    if (typeof C.makeId === 'function') return C.makeId(prefix);
    return `${prefix}:${seed}`;
  }

  // --------------------------------------------------------------- grounding --

  function evidence(conceptKey) {
    if (!grounding || typeof grounding.conceptEvidence !== 'function') {
      return { concept: null, sources: [] };
    }
    try {
      const result = grounding.conceptEvidence({ db, conceptKey: String(conceptKey), limit: 20 });
      if (!result || typeof result !== 'object') return { concept: null, sources: [] };
      return {
        concept: result.concept && typeof result.concept === 'object' ? result.concept : null,
        sources: Array.isArray(result.sources) ? result.sources : []
      };
    } catch (_) {
      return { concept: null, sources: [] };
    }
  }

  function dedupeSources(list) {
    const seen = new Set();
    const out = [];
    for (const ref of list) {
      if (!ref || typeof ref !== 'object') continue;
      let marker;
      try {
        marker = typeof C.stableKey === 'function' ? C.stableKey(ref) : JSON.stringify(ref);
      } catch (_) {
        marker = JSON.stringify(ref);
      }
      if (seen.has(marker)) continue;
      seen.add(marker);
      out.push(ref);
    }
    return out;
  }

  function groundedSources(conceptKey, conceptRow) {
    const ev = evidence(conceptKey);
    const declared = parseVal(conceptRow && conceptRow.sources_json, []);
    return dedupeSources([
      ...ev.sources,
      ...(Array.isArray(declared) ? declared : [])
    ]);
  }

  // ------------------------------------------------------------------ master --

  /** Parse the audit trail. The manual override flag is carried inside the
   *  trail as the last entry with an explicit `manualOverride` boolean, so the
   *  column stays a plain array of audit entries. */
  function parseHistory(value) {
    const parsed = parseVal(value, []);
    const entries = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray(parsed.entries) ? parsed.entries : []);
    let manualOverride = !Array.isArray(parsed) && parsed && parsed.manualOverride === true;
    for (const entry of entries) {
      if (entry && typeof entry === 'object' && typeof entry.manualOverride === 'boolean') {
        manualOverride = entry.manualOverride;
      }
    }
    return { entries, manualOverride };
  }

  function masteryRow(conceptKey) {
    return safeOne(`SELECT * FROM ${T.mastery} WHERE concept_key = ?`, [conceptKey]);
  }

  function ensureConceptRow(conceptKey) {
    try {
      const exists = store.get(T.concepts, conceptKey, 'concept_key');
      if (exists) return true;
      const evidence = grounding.conceptEvidence({ db, conceptKey, limit: 5 });
      store.insert(T.concepts, {
        concept_key: conceptKey,
        status: 'draft',
        confidence: 0,
        difficulty: 0.5,
        prerequisites_json: [],
        related_json: [],
        sources_json: (evidence && evidence.sources) || []
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  function ensureMasteryRow(conceptKey) {
    ensureConceptRow(conceptKey);
    const found = masteryRow(conceptKey);
    if (found) return found;
    const id = nextId('mastery', conceptKey);
    const base = [conceptKey, 'not_started', 0, '[]'];
    try {
      runSql(
        `INSERT INTO ${T.mastery}
           (id, concept_key, state, confidence, attempts_count, correct_count, incorrect_count,
            review_count, streak, ease, last_reviewed_at, history_json)
         VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 2.5, datetime('now'), ?)`,
        [id, ...base]
      );
    } catch (_) {
      runSql(
        `INSERT INTO ${T.mastery}
           (concept_key, state, confidence, attempts_count, correct_count, incorrect_count,
            review_count, streak, ease, last_reviewed_at, history_json)
         VALUES (?, ?, ?, 0, 0, 0, 0, 0, 2.5, datetime('now'), ?)`,
        base
      );
    }
    return masteryRow(conceptKey) || {
      concept_key: conceptKey, state: 'not_started', confidence: 0, history_json: '[]'
    };
  }

  function currentState(conceptKey) {
    const row = masteryRow(conceptKey);
    return row && STATES.includes(row.state) ? row.state : 'not_started';
  }

  function masteryStateOf(state) {
    if (typeof C.toMasteryState === 'function') return C.toMasteryState(state);
    return TO_MASTERY[state] || null;
  }

  // --------------------------------------------------------------- attempts --

  function attemptsFor(conceptKey) {
    return safeMany(
      `SELECT * FROM ${T.attempts} WHERE concept_key = ? ORDER BY created_at ASC, id ASC`,
      [conceptKey]
    );
  }

  function performanceOf(attempts) {
    const isCorrect = (a) => Number(a.correctness) >= CORRECT_THRESHOLD;
    const isVerified = (a) => a.verified === true || Number(a.verified) === 1 || a.verified === 'true';
    const correct = attempts.filter(isCorrect).length;
    const verifiedCorrect = attempts.filter((a) => isVerified(a) && isCorrect(a)).length;
    const scores = attempts.map((a) => clampNum(a.correctness));
    const recent = scores.slice(-5);
    const avg = (values) => (values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : 0);
    const byDifficulty = {};
    for (const attempt of attempts) {
      const key = attempt.question_difficulty == null || attempt.question_difficulty === ''
        ? 'unspecified'
        : String(attempt.question_difficulty);
      if (!byDifficulty[key]) byDifficulty[key] = { attempts: 0, correct: 0 };
      byDifficulty[key].attempts += 1;
      if (isCorrect(attempt)) byDifficulty[key].correct += 1;
    }
    return {
      attempts: attempts.length,
      correct,
      incorrect: attempts.length - correct,
      verified: attempts.filter(isVerified).length,
      verifiedCorrect,
      averageCorrectness: avg(scores),
      recentCorrectness: avg(recent),
      byDifficulty
    };
  }

  function insertAttempt(conceptKey, fields) {
    const at = fields.at;
    try {
      store.insert(T.attempts, {
        concept_key: conceptKey,
        correctness: fields.correctness,
        verified: fields.verified ? 1 : 0,
        confidence_before: fields.confidence_before || 0,
        confidence_after: fields.confidence_after || 0,
        question_difficulty: fields.questionDifficulty == null ? 0 : Number(fields.questionDifficulty) || 0,
        created_at: at
      });
    } catch (_) {
      /* an unwritable attempt must not abort the mastery update */
    }
  }

  // ------------------------------------------------------------ progression --

  function decideState(fromState, correctness, verified, verifiedCorrect) {
    const correct = correctness >= CORRECT_THRESHOLD;
    if (fromState === 'needs_revision' && (!verified || !correct)) return 'needs_revision';

    // Unverified evidence can only pull a concept back for review; it can
    // never promote it. A verified miss is a genuine gap and also pulls back.
    if (!verified) {
      return correct || fromState === 'not_started' ? fromState : 'needs_revision';
    }
    if (!correct) return 'needs_revision';

    let desired = 'learning';
    if (verifiedCorrect >= MASTERED_REQUIRED) desired = 'mastered';
    else if (verifiedCorrect >= PROFICIENT_REQUIRED) desired = 'proficient';
    else if (verifiedCorrect >= PRACTICING_REQUIRED) desired = 'practicing';

    if (fromState === 'needs_revision') return desired;
    const rank = (state) => (RANK[state] == null ? -1 : RANK[state]);
    return rank(desired) > rank(fromState) ? desired : fromState;
  }

  function enforceMasteryGate(state, verified, verifiedCorrect) {
    let out = state;
    if (out === 'mastered' && (!verified || verifiedCorrect < MASTERED_REQUIRED)) {
      out = verifiedCorrect >= PROFICIENT_REQUIRED ? 'proficient' : 'practicing';
    }
    if (out === 'proficient' && (!verified || verifiedCorrect < PROFICIENT_REQUIRED)) {
      out = 'practicing';
    }
    return out;
  }

  function emit(kind, payload, actor) {
    if (!store || typeof store.event !== 'function') return;
    try {
      store.event(kind, payload, actor);
    } catch (_) {
      // Events are ancillary; the mastery write itself must remain durable.
    }
  }

  // --------------------------------------------------------------- next step --

  function nextAction(conceptKey) {
    const key = requireKey(conceptKey);
    const state = currentState(key);
    const ev = evidence(key);
    return {
      state,
      action: ACTIONS[state] || ACTIONS.not_started,
      sources: ev.sources,
      reason: `Learning state is "${state}"; this is the next evidence-appropriate step for this concept.`
    };
  }

  // -------------------------------------------------------------------- get --

  function get(conceptKey) {
    const key = requireKey(conceptKey);
    const row = masteryRow(key) || {};
    const state = STATES.includes(row.state) ? row.state : 'not_started';
    const history = parseHistory(row.history_json);
    const ev = evidence(key);
    const conceptRow = safeOne(`SELECT * FROM ${T.concepts} WHERE concept_key = ?`, [key]);
    const sources = groundedSources(key, conceptRow);
    const prereqRows = safeMany(`SELECT * FROM ${T.prereqs} WHERE concept_key = ?`, [key]);
    const related = parseVal(conceptRow && conceptRow.related_json, []);
    const performance = performanceOf(attemptsFor(key));

    const books = new Map();
    if (ev.concept && ev.concept.bookId != null) {
      const bid = Number(ev.concept.bookId);
      if (Number.isFinite(bid) && bid > 0) {
        books.set(bid, { bookId: bid, title: null, chapter: ev.concept.chapter || null, page: ev.concept.page == null ? null : Number(ev.concept.page) });
      }
    }
    for (const ref of sources) {
      if (!ref || ref.bookId == null) continue;
      const bid = Number(ref.bookId);
      if (!Number.isFinite(bid) || bid <= 0 || books.has(bid)) continue;
      books.set(bid, {
        bookId: bid,
        title: ref.bookTitle || ref.title || null,
        chapter: ref.chapter || null,
        page: ref.page == null ? null : Number(ref.page)
      });
    }

    const label = ev.concept && ev.concept.label ? String(ev.concept.label) : null;
    return {
      conceptKey: key,
      label,
      displayLabel: label || key,
      state,
      masteryState: masteryStateOf(state),
      confidence: clampNum(row.confidence),
      attemptsCount: int(row.attempts_count),
      correctCount: int(row.correct_count),
      incorrectCount: int(row.incorrect_count),
      reviewCount: int(row.review_count),
      streak: int(row.streak),
      ease: Number.isFinite(Number(row.ease)) ? Number(row.ease) : 2.5,
      lastReviewedAt: row.last_reviewed_at || null,
      manualOverride: history.manualOverride,
      assessmentPerformance: performance,
      revisionHistory: history.entries,
      prerequisites: prereqRows.map((p) => ({
        conceptKey: p.prereq_key,
        strength: Number.isFinite(Number(p.strength)) ? Number(p.strength) : 0,
        kind: p.kind || null
      })),
      relatedConcepts: Array.isArray(related) ? related : [],
      sources,
      supportingBooks: [...books.values()],
      recommendedNextAction: nextAction(key)
    };
  }

  // --------------------------------------------------------------- mutators --

  function set(conceptKey, assessment = {}) {
    if (assessment.correctness == null) assessment = { ...assessment, correctness: assessment.state ? 1 : 0 };
    const key = requireKey(conceptKey);
    if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)) {
      throw new Error('set expects an assessment object');
    }
    const correctness = requireCorrectness(assessment.correctness);
    const verified = assessment.verified === true || assessment.verified === 1 || assessment.verified === 'true';
    const source = assessment.source == null || assessment.source === ''
      ? 'assessment'
      : String(assessment.source);
    if (source === 'user' && assessment.state) {
      const row = ensureMasteryRow(key);
      const hist = parseHistory(row.history_json);
      const entry = { source: 'user', at: isoNow(), correctness, verified, fromState: row.state, toState: String(assessment.state), note: noteText(assessment.note), manualOverride: true };
      store.update(T.mastery, key, { state: String(assessment.state), confidence: row.confidence || 0, history_json: JSON.stringify([...hist.entries, entry]) }, 'concept_key');
      const updated = masteryRow(key);
      store.event('mastery:changed', { conceptKey: key, state: updated.state, source: 'user' });
      return updated;
    }
    if (source !== 'assessment' && source !== 'user') {
      throw new Error('assessment.source must be "assessment" or "user"');
    }
    const note = noteText(assessment.note);
    const difficulty = assessment.questionDifficulty == null || assessment.questionDifficulty === ''
      ? null
      : String(assessment.questionDifficulty);

    const row = ensureMasteryRow(key);
    const fromState = STATES.includes(row.state) ? row.state : 'not_started';
    const before = clampNum(row.confidence);
    const previous = attemptsFor(key);
    const verifiedCorrect = previous.filter((a) =>
      (a.verified === true || Number(a.verified) === 1) && Number(a.correctness) >= CORRECT_THRESHOLD
    ).length + (verified && correctness >= CORRECT_THRESHOLD ? 1 : 0);

    let confidence = before;
    if (assessment.confidence != null && assessment.confidence !== '') {
      confidence = clampNum(assessment.confidence);
    } else {
      const scores = [...previous.map((a) => clampNum(a.correctness)), correctness];
      confidence = scores.reduce((sum, n) => sum + n, 0) / scores.length;
    }

    const at = isoNow();
    let toState = enforceMasteryGate(
      decideState(fromState, correctness, verified, verifiedCorrect),
      verified,
      verifiedCorrect
    );

    const history = parseHistory(row.history_json);
    // A user's explicit state always wins until the override is cleared.
    if (history.manualOverride) {
      toState = fromState;
      confidence = before;
    }

    insertAttempt(key, {
      at,
      correctness,
      verified,
      confidence_before: before,
      confidence_after: confidence,
      questionDifficulty: difficulty
    });

    const correct = correctness >= CORRECT_THRESHOLD;
    const entry = { source, at, correctness, verified, fromState, toState, note };
    const newHistory = [...history.entries, entry];
    runSql(
      `UPDATE ${T.mastery}
          SET state = ?, confidence = ?, attempts_count = ?, correct_count = ?, incorrect_count = ?,
              review_count = ?, streak = ?, last_reviewed_at = ?, history_json = ?
        WHERE concept_key = ?`,
      [
        toState,
        confidence,
        int(row.attempts_count) + 1,
        int(row.correct_count) + (correct ? 1 : 0),
        int(row.incorrect_count) + (correct ? 0 : 1),
        int(row.review_count) + 1,
        correct ? int(row.streak) + 1 : 0,
        at,
        JSON.stringify(newHistory),
        key
      ]
    );
    emit('mastery:changed', {
      conceptKey: key, fromState, toState, source, correctness, verified, at, note
    }, source === 'user' ? 'user' : 'assessment');
    return get(key);
  }

  function update(conceptKey, patch = {}) {
    const key = requireKey(conceptKey);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('update expects a patch object');
    }
    const row = ensureMasteryRow(key);
    const fromState = STATES.includes(row.state) ? row.state : 'not_started';
    const history = parseHistory(row.history_json);

    let toState = fromState;
    if (patch.state != null && patch.state !== '') {
      const requested = String(patch.state);
      if (!STATES.includes(requested)) {
        throw new Error(`state must be one of ${STATES.join(', ')}`);
      }
      toState = requested;
    }
    const toConfidence = patch.confidence != null && patch.confidence !== ''
      ? clampNum(patch.confidence)
      : clampNum(row.confidence);

    let manualOverride = history.manualOverride;
    if (patch.manualOverride === false) manualOverride = false;
    else if (patch.manualOverride === true) manualOverride = true;
    else if ((patch.state != null && patch.state !== '') || (patch.confidence != null && patch.confidence !== '')) {
      manualOverride = true;
    }

    const at = isoNow();
    const entry = {
      source: 'user',
      at,
      correctness: null,
      verified: null,
      fromState,
      toState,
      note: noteText(patch.note),
      manualOverride
    };
    runSql(
      `UPDATE ${T.mastery} SET state = ?, confidence = ?, history_json = ?, last_reviewed_at = ?
        WHERE concept_key = ?`,
      [toState, toConfidence, JSON.stringify([...history.entries, entry]), at, key]
    );
    emit('mastery:changed', {
      conceptKey: key, fromState, toState, source: 'user', note: entry.note, at, manualOverride
    }, 'user');
    return get(key);
  }

  function history(conceptKey) {
    const key = requireKey(conceptKey);
    return parseHistory((masteryRow(key) || {}).history_json).entries;
  }

  // -------------------------------------------------------------- read views --

  function conceptKeys(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const clauses = [];
    const params = [];
    if (o.courseId != null && o.courseId !== '') {
      clauses.push('c.course_id = ?');
      params.push(String(o.courseId));
    }
    if (o.state != null && o.state !== '') {
      const state = String(o.state);
      if (!STATES.includes(state)) throw new Error(`state must be one of ${STATES.join(', ')}`);
      clauses.push('m.state = ?');
      params.push(state);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = clampLimit(o.limit, 200);
    const rows = safeMany(
      `SELECT m.concept_key FROM ${T.mastery} m
         LEFT JOIN ${T.concepts} c ON c.concept_key = m.concept_key
        ${where}
        ORDER BY m.attempts_count DESC, m.concept_key ASC LIMIT ?`,
      [...params, limit]
    );
    return rows.map((r) => r.concept_key).filter(Boolean);
  }

  function list(opts = {}) {
    return conceptKeys(opts).map((key) => get(key));
  }

  function summary(opts = {}) {
    const records = list(opts);
    const counts = {};
    STATES.forEach((state) => { counts[state] = 0; });
    records.forEach((record) => { if (counts[record.state] != null) counts[record.state] += 1; });

    const advanced = records.filter((r) => r.state === 'proficient' || r.state === 'mastered');
    const requirementFor = (record) => (record.state === 'mastered' ? MASTERED_REQUIRED : PROFICIENT_REQUIRED);
    const sufficientlyVerified = (record) => record.assessmentPerformance.verifiedCorrect >= requirementFor(record);
    const verifiedAdvanced = advanced.filter(sufficientlyVerified);
    const insufficientEvidence = advanced.filter((r) => !sufficientlyVerified(r)).map((r) => ({
      conceptKey: r.conceptKey,
      state: r.state,
      verifiedCorrect: r.assessmentPerformance.verifiedCorrect,
      required: requirementFor(r),
      reason: `State "${r.state}" lacks the required verified correct attempts (${r.assessmentPerformance.verifiedCorrect}/${requirementFor(r)}).`
    }));

    return {
      total: records.length,
      counts,
      proficientCount: counts.proficient || 0,
      masteredCount: counts.mastered || 0,
      masteryRate: records.length ? advanced.length / records.length : 0,
      verifiedMasteryRate: records.length ? verifiedAdvanced.length / records.length : 0,
      verifiedShareOfMastery: advanced.length ? verifiedAdvanced.length / advanced.length : 0,
      verifiedMasteredCount: verifiedAdvanced.length,
      insufficientEvidence
    };
  }

  function heatmap(opts = {}) {
    return list(opts).map((record) => ({
      conceptKey: record.conceptKey,
      label: record.displayLabel,
      state: record.state,
      masteryState: record.masteryState,
      confidence: record.confidence,
      weight: record.confidence,
      text: `${record.displayLabel} — ${record.state} (${Math.round(record.confidence * 100)}% confidence)`
    }));
  }

  function graph(opts = {}) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const params = [];
    let sql = `SELECT * FROM ${T.concepts}`;
    if (o.courseId != null && o.courseId !== '') {
      sql += ' WHERE course_id = ?';
      params.push(String(o.courseId));
    }
    sql += ' ORDER BY concept_key ASC LIMIT ?';
    params.push(clampLimit(o.limit, 200));
    const rows = safeMany(sql, params);
    const included = new Set(rows.map((r) => r.concept_key));

    const nodes = rows.map((row) => {
      const ev = evidence(row.concept_key);
      const declared = parseVal(row.sources_json, []);
      const label = ev.concept && ev.concept.label ? String(ev.concept.label) : row.concept_key;
      return {
        conceptKey: row.concept_key,
        label,
        displayLabel: label,
        courseId: row.course_id || null,
        moduleId: row.module_id || null,
        status: row.status || null,
        state: currentState(row.concept_key),
        masteryState: masteryStateOf(currentState(row.concept_key)),
        confidence: clampNum(row.confidence),
        difficulty: row.difficulty || null,
        prerequisites: parseVal(row.prerequisites_json, []),
        related: parseVal(row.related_json, []),
        sources: dedupeSources([...ev.sources, ...(Array.isArray(declared) ? declared : [])])
      };
    });

    const prereqRows = safeMany(`SELECT * FROM ${T.prereqs}`);
    const edges = prereqRows
      .filter((p) => included.has(p.concept_key) && included.has(p.prereq_key))
      .map((p) => ({
        from: p.prereq_key,
        to: p.concept_key,
        type: 'prerequisite',
        strength: Number.isFinite(Number(p.strength)) ? Number(p.strength) : 0,
        kind: p.kind || null
      }));

    return { nodes, edges };
  }

  return {
    get,
    list,
    set,
    history,
    summary,
    nextAction,
    heatmap,
    graph,
    update
  };
}

module.exports = { createMasteryEngine };
