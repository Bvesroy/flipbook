'use strict';

/**
 * Feature 22 — Adaptive Learning Engine (Batch 3).
 *
 * Pure, dependency-free learning statistics over the Batch 3 store. All SQL
 * goes through `store` helpers; no network, no eval, no new dependencies.
 *
 * Evidence rules that are enforced here, not merely documented:
 *  - Bayesian knowledge tracing keeps one posterior p(L) per concept.
 *  - Reading time is stored on the attempt and never touches the posterior.
 *  - An unverified attempt can lower a mastery state but never raise it.
 *  - Manual (source:'user') history entries are anchors and are never replayed.
 *  - An IRT-lite item difficulty is withheld until 8 attempts exist.
 */

const DEFAULT_PARAMS = Object.freeze({ prior: 0.2, learn: 0.25, slip: 0.15, guess: 0.25 });
const PARAMS_KEY = 'adaptive.params';
const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_DAYS = 7;
const RECENT_LIMIT = 10;
const IRT_MIN_ATTEMPTS = 8;
const POSTERIOR_MIN_ATTEMPTS = 3;
const STATE_RANK = Object.freeze({
  not_started: 0,
  exploring: 1,
  learning: 2,
  needs_revision: 2,
  practicing: 3,
  proficient: 4,
  mastered: 5
});
const INSUFFICIENT = Object.freeze({ verified: false, reason: 'insufficient-evidence', estimate: null });

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                        */
/* -------------------------------------------------------------------------- */

function finite(value, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function unit(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = finite(value, NaN);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

/** Keep degenerate probabilities out of denominators without changing intent. */
function probability(value, fallback) {
  if (value === null || value === undefined) return fallback;
  const n = unit(value, fallback);
  return Math.max(1e-6, Math.min(1 - 1e-6, n));
}

function iso(now, value) {
  if (value) {
    const d = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const d = now instanceof Date ? now : new Date(now());
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

function timestampMs(value) {
  if (!value) return NaN;
  const d = value instanceof Date ? value : new Date(value);
  return d.getTime();
}

function isCorrect(correctness) {
  return unit(correctness, 0) >= 0.5;
}

function asVerified(value, required) {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 'verified') return true;
  if (value === 0 || value === 'unverifiable' || value === 'failed') return false;
  if (required && value === undefined) return false;
  return false;
}

function parseJson(json, fallback) {
  if (json === null || json === undefined || json === '') return fallback;
  if (typeof json === 'string') {
    try {
      const parsed = JSON.parse(json);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (_err) {
      return fallback;
    }
  }
  return json;
}

function limitOf(opts, fallback = 200) {
  const n = finite(opts && opts.limit, fallback);
  return Math.max(1, Math.min(1000, Math.trunc(n)));
}

function courseFilter(opts) {
  const courseId = opts && opts.courseId;
  return courseId === null || courseId === undefined || courseId === '' ? null : String(courseId);
}

function meanOf(values, fallback = 0) {
  if (!values.length) return fallback;
  let sum = 0;
  for (const value of values) sum += finite(value, 0);
  return sum / values.length;
}

/* -------------------------------------------------------------------------- */
/* Bayesian knowledge tracing                                                */
/* -------------------------------------------------------------------------- */

function readParams(store) {
  const configured = typeof store.setting === 'function' ? store.setting(PARAMS_KEY, null) : null;
  const source = configured && typeof configured === 'object' ? configured : {};
  const params = {};
  for (const key of Object.keys(DEFAULT_PARAMS)) {
    params[key] = probability(source[key], DEFAULT_PARAMS[key]);
  }
  return params;
}

/**
 * One BKT opportunity. `post` is the posterior after observing the answer;
 * `next` is the value carried into the NEXT opportunity (learning transition).
 */
function bktStep(prior, correctness, params) {
  const p = probability(prior, DEFAULT_PARAMS.prior);
  let post;
  if (isCorrect(correctness)) {
    const denom = p + (1 - p) * params.slip;
    post = denom > 0 ? p / denom : p;
  } else {
    const denom = p * params.guess + (1 - p) * (1 - params.slip);
    post = denom > 0 ? (p * params.guess) / denom : p;
  }
  post = Math.max(0, Math.min(1, finite(post, p)));
  const next = post + (1 - post) * params.learn;
  return { post, next: Math.max(0, Math.min(1, next)) };
}

/**
 * Recompute the posterior from append-only history, but treat every
 * source:'user' entry as an authoritative anchor: its pAfter is copied, never
 * recomputed. Returns the carried posterior for the next opportunity.
 */
function replayHistory(history, params, fallback) {
  let carried = probability(fallback, DEFAULT_PARAMS.prior);
  if (!Array.isArray(history)) return carried;
  for (const entry of history) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.source === 'user' && entry.pAfter !== undefined && entry.pAfter !== null) {
      carried = probability(entry.pAfter, carried);
      continue;
    }
    const step = bktStep(carried, entry.correctness, params);
    carried = entry.pAfter === undefined || entry.pAfter === null ? step.next : probability(entry.pAfter, step.next);
  }
  return carried;
}

function userAnchor(history, fallback) {
  if (!Array.isArray(history)) return fallback;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (entry && entry.source === 'user' && entry.pAfter !== undefined && entry.pAfter !== null) {
      return probability(entry.pAfter, fallback);
    }
  }
  return fallback;
}

function historyOf(row, store) {
  if (!row) return [];
  const parsed = parseJson(row.history_json, []);
  return Array.isArray(parsed) ? parsed : [];
}

function verifiedCorrectCount(history) {
  return history.filter((entry) => entry && entry.verified === true && isCorrect(entry.correctness)).length;
}

function verifiedAttemptCount(history) {
  return history.filter((entry) => entry && entry.verified === true).length;
}

function recentRates(history, limit = RECENT_LIMIT) {
  const recent = Array.isArray(history) ? history.slice(-limit) : [];
  const misses = recent.filter((entry) => entry && !isCorrect(entry.correctness)).length;
  return {
    count: recent.length,
    missRate: recent.length ? misses / recent.length : 0,
    lastMissAt: null,
    lastVerifiedMissAt: null
  };
}

function lastMissTimestamps(history) {
  let lastMissAt = null;
  let lastVerifiedMissAt = null;
  if (!Array.isArray(history)) return { lastMissAt, lastVerifiedMissAt };
  for (const entry of history) {
    if (!entry || isCorrect(entry.correctness)) continue;
    const at = entry.at || null;
    if (at) lastMissAt = at;
    if (entry.verified === true && at) lastVerifiedMissAt = at;
  }
  return { lastMissAt, lastVerifiedMissAt };
}

function recentVerifiedMiss(history, window = 3) {
  if (!Array.isArray(history)) return false;
  const recent = history.slice(-window);
  return recent.some((entry) => entry && entry.verified === true && !isCorrect(entry.correctness));
}

function chooseState({ posterior, attempts, history, params }) {
  if (attempts <= 0) return 'not_started';
  if (attempts < 2) return 'exploring';
  const vCorrect = verifiedCorrectCount(history);
  if (recentVerifiedMiss(history)) return 'needs_revision';
  if (posterior >= 0.95 && vCorrect >= 10) return 'mastered';
  if (posterior >= 0.85 && vCorrect >= 5) return 'proficient';
  if (posterior < 0.45) return 'learning';
  return 'practicing';
}

/* -------------------------------------------------------------------------- */
/* Engine                                                                    */
/* -------------------------------------------------------------------------- */

function createAdaptiveEngine({ db, contracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  const schema = (contracts && contracts.SCHEMA_KEYS) || {};
  const table = {
    attempts: schema.attempts || 'learn3_attempts',
    mastery: schema.mastery || 'learn3_mastery',
    concepts: schema.concepts || 'learn3_concepts',
    prereqs: schema.concept_prereqs || 'learn3_concept_prereqs',
    events: schema.events || 'learn3_events'
  };
  const caveats = (contracts && contracts.CAVEATS) || {};
  const toMasteryState = contracts && typeof contracts.toMasteryState === 'function'
    ? contracts.toMasteryState
    : (state) => null;
  const clamp01 = contracts && typeof contracts.clamp01 === 'function'
    ? contracts.clamp01
    : (value) => Math.max(0, Math.min(1, finite(value, 0)));

  function requireStore() {
    if (!store || typeof store.get !== 'function' || typeof store.list !== 'function') {
      throw new Error('adaptive engine requires a Batch 3 store');
    }
  }

  function conceptKeyOf(value) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError('conceptKey must be a non-empty string');
    }
    return value.trim();
  }

  function masteryRow(conceptKey) {
    requireStore();
    return store.get(table.mastery, conceptKey, 'concept_key') || null;
  }

  function attemptsFor(conceptKey) {
    requireStore();
    return store.list(table.attempts, {
      where: 'concept_key = ?',
      params: [conceptKey],
      order: 'created_at ASC, id ASC',
      limit: 1000
    });
  }

  function allMastery(opts) {
    requireStore();
    const courseId = courseFilter(opts);
    if (!courseId) return store.list(table.mastery, { order: 'confidence ASC', limit: limitOf(opts, 1000) });
    // Course membership lives in learn3_concepts; join only through store helpers.
    const concepts = store.list(table.concepts, {
      where: 'course_id = ?',
      params: [courseId],
      order: 'concept_key ASC',
      limit: 1000
    });
    const keys = new Set(concepts.map((row) => row && row.concept_key).filter(Boolean));
    return store.list(table.mastery, { order: 'confidence ASC', limit: 1000 })
      .filter((row) => row && keys.has(row.concept_key));
  }

  /** Public probability view with an explicit evidence floor. */
  function posteriorOf(row, attempts) {
    const count = attempts !== undefined ? attempts : (row ? finite(row.attempts_count, 0) : 0);
    if (count < POSTERIOR_MIN_ATTEMPTS) return null;
    return clamp01(finite(row && row.confidence, DEFAULT_PARAMS.prior));
  }

  /* ------------------------------ recordAttempt --------------------------- */

  function recordAttempt(input = {}) {
    requireStore();
    if (!input || typeof input !== 'object') throw new TypeError('recordAttempt requires an input object');
    const conceptKey = conceptKeyOf(input.conceptKey);
    if (input.correctness === undefined || input.correctness === null) {
      throw new TypeError('correctness is required (0..1)');
    }
    const correctness = unit(input.correctness, null);
    if (correctness === null) throw new TypeError('correctness must be a number in 0..1');
    if (input.verified === undefined || input.verified === null) {
      throw new TypeError('verified is required');
    }
    const verified = asVerified(input.verified, true);
    const params = readParams(store);
    const at = iso(now, input.createdAt || input.at);
    const row = masteryRow(conceptKey);
    const history = historyOf(row, store);
    const attemptsBefore = row ? Math.trunc(finite(row.attempts_count, history.length)) : history.length;
    const confidenceBefore = verified === false ? userAnchor(history, finite(row && row.confidence, params.prior)) : userAnchor(history, finite(row && row.confidence, params.prior));
    const correct = isCorrect(correctness);

    let posterior;
    let carried;
    if (input.source === 'user' || input.manual === true) {
      // Manual override: authoritative, append-only, never recomputed away.
      posterior = clamp01(unit(input.pAfter !== undefined ? input.pAfter : confidenceBefore, confidenceBefore));
      carried = posterior;
    } else {
      const step = bktStep(confidenceBefore, correctness, params);
      posterior = step.post;
      carried = step.next;
    }

    const entry = {
      at,
      correctness,
      verified,
      pBefore: clamp01(confidenceBefore),
      pAfter: clamp01(posterior),
      source: input.source === 'user' || input.manual === true ? 'user' : 'assessment'
    };
    history.push(entry);

    let state = chooseState({
      posterior,
      attempts: attemptsBefore + 1,
      history,
      params
    });
    if (!verified) {
      const baseline = row && row.state ? row.state : 'exploring';
      if ((STATE_RANK[state] || 0) > (STATE_RANK[baseline] || 0)) state = baseline;
    }

    const correctCount = correct ? 1 : 0;
    const streak = correct ? (verified ? Math.trunc(finite(row && row.streak, 0)) + 1 : 0) : 0;
    const patch = {
      concept_key: conceptKey,
      state,
      confidence: clamp01(posterior),
      attempts_count: attemptsBefore + 1,
      correct_count: Math.trunc(finite(row && row.correct_count, 0)) + correctCount,
      incorrect_count: Math.trunc(finite(row && row.incorrect_count, 0)) + (correct ? 0 : 1),
      review_count: Math.trunc(finite(row && row.review_count, 0)) + (input.isReview ? 1 : 0),
      streak,
      ease: finite(row && row.ease, 2.5),
      last_reviewed_at: at,
      history_json: JSON.stringify(history)
    };

    if (row) {
      store.update(table.mastery, conceptKey, patch, 'concept_key');
    } else {
      const inserted = store.insert(table.mastery, patch);
      if (inserted && inserted.changes === 0) store.update(table.mastery, conceptKey, patch, 'concept_key');
    }

    const attemptId = input.id || `attempt:${Date.now().toString(36)}:${Math.floor(Math.random() * 1e9).toString(36)}`;
    store.insert(table.attempts, {
      id: attemptId,
      assessment_id: input.assessmentId || null,
      question_id: input.questionId || null,
      concept_key: conceptKey,
      answer: input.answer === undefined ? null : input.answer,
      correctness,
      verified: verified ? 1 : 0,
      confidence_before: clamp01(confidenceBefore),
      confidence_after: input.confidenceAfter === undefined || input.confidenceAfter === null
        ? null
        : clamp01(input.confidenceAfter),
      time_spent: input.timeSpent === undefined || input.timeSpent === null
        ? null
        : Math.max(0, Math.trunc(finite(input.timeSpent, 0))),
      question_difficulty: input.questionDifficulty === undefined || input.questionDifficulty === null
        ? null
        : unit(input.questionDifficulty, null),
      created_at: at
    });

    if (typeof store.event === 'function') {
      try {
        store.event('adaptive.attempt', { conceptKey, verified, correctness, state }, 'system');
      } catch (_err) {
        // Event logging is best-effort; evidence writes above are authoritative.
      }
    }

    return {
      conceptKey,
      state,
      masteryState: toMasteryState(state),
      posterior: clamp01(posterior),
      pBefore: clamp01(confidenceBefore),
      nextPosterior: clamp01(carried),
      attempts: attemptsBefore + 1,
      verified,
      historyLength: history.length,
      insufficientEvidence: attemptsBefore + 1 < POSTERIOR_MIN_ATTEMPTS,
      caveat: caveats.gapDetail || null
    };
  }

  /* -------------------------------- estimate ----------------------------- */

  function estimate(conceptKey) {
    requireStore();
    const key = conceptKeyOf(conceptKey);
    const attempts = attemptsFor(key);
    const count = attempts.length;
    if (count < IRT_MIN_ATTEMPTS) {
      return {
        conceptKey: key,
        attempts: count,
        posterior: posteriorOf(masteryRow(key), count),
        confident: count >= POSTERIOR_MIN_ATTEMPTS,
        ...INSUFFICIENT
      };
    }
    const difficulties = attempts
      .map((row) => (row && row.question_difficulty !== null && row.question_difficulty !== undefined
        ? unit(row.question_difficulty, 0.5)
        : null))
      .filter((value) => value !== null);
    const meanDifficulty = meanOf(difficulties, 0.5);
    const meanCorrectness = meanOf(attempts.map((row) => (row ? unit(row.correctness, 0) : 0)), 0);
    const b = clamp01(meanDifficulty + (1 - meanCorrectness) * 0.3);
    return {
      conceptKey: key,
      attempts: count,
      posterior: posteriorOf(masteryRow(key), count),
      confident: count >= POSTERIOR_MIN_ATTEMPTS,
      verified: true,
      reason: null,
      estimate: b,
      meanDifficulty,
      meanCorrectness,
      caveat: caveats.gapDetail || null
    };
  }

  /* ------------------------------ concept lists -------------------------- */

  function conceptViews(opts) {
    const rows = allMastery(opts);
    return rows.map((row) => {
      const history = historyOf(row, store);
      const rates = recentRates(history);
      const stamps = lastMissTimestamps(history);
      const attempts = Math.trunc(finite(row.attempts_count, history.length));
      return {
        conceptKey: row.concept_key,
        state: row.state || 'not_started',
        masteryState: toMasteryState(row.state || 'not_started'),
        posterior: posteriorOf(row, attempts),
        rawPosterior: clamp01(finite(row.confidence, DEFAULT_PARAMS.prior)),
        attempts,
        verifiedCorrect: verifiedCorrectCount(history),
        verifiedAttempts: verifiedAttemptCount(history),
        recentMissRate: rates.missRate,
        lastMissAt: stamps.lastMissAt,
        lastVerifiedMissAt: stamps.lastVerifiedMissAt,
        history
      };
    });
  }

  function weakConcepts(opts = {}) {
    const results = conceptViews(opts)
      .filter((view) => view.posterior !== null && (view.posterior < 0.5 || view.recentMissRate > 0.4))
      .sort((a, b) => a.posterior - b.posterior || a.conceptKey.localeCompare(b.conceptKey));
    return results.slice(0, limitOf(opts)).map((view) => ({
      conceptKey: view.conceptKey,
      state: view.state,
      posterior: view.posterior,
      attempts: view.attempts,
      recentMissRate: view.recentMissRate,
      reason: view.posterior < 0.5 ? 'low-posterior' : 'recent-misses',
      caveat: caveats.gapDetail || null
    }));
  }

  function strongConcepts(opts = {}) {
    return conceptViews(opts)
      .filter((view) => view.posterior !== null && view.posterior >= 0.8 && view.verifiedCorrect > 0)
      .sort((a, b) => b.posterior - a.posterior || a.conceptKey.localeCompare(b.conceptKey))
      .slice(0, limitOf(opts))
      .map((view) => ({
        conceptKey: view.conceptKey,
        state: view.state,
        posterior: view.posterior,
        attempts: view.attempts,
        verifiedCorrect: view.verifiedCorrect,
        reason: 'verified-high-posterior',
        caveat: caveats.gapDetail || null
      }));
  }

  function needsRevision(opts = {}) {
    const cutoff = Date.now() - RECENT_DAYS * DAY_MS;
    return conceptViews(opts)
      .filter((view) => {
        if (view.state === 'needs_revision') return true;
        const at = timestampMs(view.lastVerifiedMissAt);
        return Number.isFinite(at) && at < cutoff;
      })
      .sort((a, b) => {
        const av = timestampMs(a.lastVerifiedMissAt) || 0;
        const bv = timestampMs(b.lastVerifiedMissAt) || 0;
        return bv - av || a.conceptKey.localeCompare(b.conceptKey);
      })
      .slice(0, limitOf(opts))
      .map((view) => ({
        conceptKey: view.conceptKey,
        state: view.state,
        posterior: view.posterior,
        lastVerifiedMissAt: view.lastVerifiedMissAt,
        reason: view.state === 'needs_revision' ? 'recent-verified-miss' : 'stale-verified-miss',
        caveat: caveats.gapDetail || null
      }));
  }

  function readyForAdvanced(opts = {}) {
    return conceptViews(opts)
      .filter((view) => (view.state === 'proficient' || view.state === 'mastered') && view.verifiedCorrect > 0)
      .sort((a, b) => (b.posterior || 0) - (a.posterior || 0) || a.conceptKey.localeCompare(b.conceptKey))
      .slice(0, limitOf(opts))
      .map((view) => ({
        conceptKey: view.conceptKey,
        state: view.state,
        posterior: view.posterior,
        verifiedCorrect: view.verifiedCorrect,
        reason: 'verified-mastery',
        caveat: caveats.gapDetail || null
      }));
  }

  /* ----------------------------- selectDifficulty ------------------------ */

  function selectDifficulty(conceptKey) {
    requireStore();
    const key = conceptKeyOf(conceptKey);
    const est = estimate(key);
    const posterior = est.posterior === null ? DEFAULT_PARAMS.prior : est.posterior;
    const itemDifficulty = est.estimate === null ? 0.5 : est.estimate;
    const score = 0.6 * (1 - posterior) + 0.4 * itemDifficulty;
    let difficulty;
    let reason;
    if (posterior < 0.4 || score < 0.35) {
      difficulty = 'easy';
      reason = posterior < 0.4 ? 'low posterior: build recall first' : 'low evidence-adjusted difficulty';
    } else if (score >= 0.65) {
      difficulty = 'hard';
      reason = 'high posterior with difficult items';
    } else {
      difficulty = 'medium';
      reason = 'moderate posterior and item difficulty';
    }
    if (difficulty === (contracts && contracts.DIFFICULTIES && contracts.DIFFICULTIES.HARD)) {
      // Enum alias parity: value already a wire string, nothing to convert.
    }
    return {
      difficulty,
      reason,
      evidence: {
        attempts: est.attempts,
        estimate: est.estimate,
        posterior: est.posterior,
        confident: est.confident
      },
      caveat: est.estimate === null ? (caveats.gapDetail || null) : null
    };
  }

  /* -------------------------------- nextConcept -------------------------- */

  function prereqsFor(conceptKey) {
    requireStore();
    return store.list(table.prereqs, {
      where: 'concept_key = ?',
      params: [conceptKey],
      order: 'prereq_key ASC',
      limit: 1000
    }).map((row) => row && (row.prereq_key || row.prerequisite_key)).filter(Boolean);
  }

  function sourcesFor(conceptKey) {
    requireStore();
    const concept = store.get(table.concepts, conceptKey, 'concept_key');
    const fromRow = concept ? parseJson(concept.sources_json, []) : [];
    if (Array.isArray(fromRow) && fromRow.length) return fromRow;
    if (grounding && typeof grounding.conceptEvidence === 'function') {
      try {
        const evidence = grounding.conceptEvidence({ db, conceptKey, limit: 5 });
        if (Array.isArray(evidence)) return evidence;
        if (evidence && Array.isArray(evidence.sources)) return evidence.sources;
      } catch (_err) {
        // Grounding is optional: an empty source list is honest, an invented one is not.
      }
    }
    return [];
  }

  function nextConcept(opts = {}) {
    requireStore();
    const courseId = courseFilter(opts);
    const concepts = store.list(table.concepts, courseId
      ? { where: 'course_id = ?', params: [courseId], order: 'concept_key ASC', limit: 1000 }
      : { order: 'concept_key ASC', limit: 1000 });
    if (!concepts.length) return null;

    const stateByKey = new Map();
    for (const row of allMastery({ ...opts, limit: 1000 })) {
      if (row && row.concept_key) stateByKey.set(row.concept_key, row.state || 'not_started');
    }
    const weak = new Map(weakConcepts({ ...opts, limit: 1000 }).map((view) => [view.conceptKey, view]));
    const keys = concepts.map((row) => row.concept_key).filter(Boolean);
    let best = null;

    for (const key of keys) {
      const prereqs = prereqsFor(key);
      const unmet = prereqs.filter((prereq) => !['proficient', 'mastered'].includes(stateByKey.get(prereq)));
      const view = weak.get(key);
      const eligible = Boolean(view) && !unmet.length;
      if (!eligible) continue;
      const value = 1 - view.posterior + Math.min(0.25, view.recentMissRate * 0.25);
      if (!best || value > best.value) best = { key, value, view, unmet, reason: 'weak-concept-with-mastered-prerequisites' };
    }

    if (!best) {
      for (const key of keys) {
        const view = weak.get(key);
        const prereqs = prereqsFor(key);
        const unmet = prereqs.filter((prereq) => !['proficient', 'mastered'].includes(stateByKey.get(prereq)));
        if (!view) continue;
        const value = (1 - view.posterior) - (unmet.length ? 0.2 * unmet.length : 0);
        if (!best || value > best.value) best = { key, value, view, unmet, reason: unmet.length ? 'weak-concept-prerequisites-pending' : 'weak-concept' };
      }
    }

    if (!best) {
      for (const key of keys) {
        const state = stateByKey.get(key) || 'not_started';
        if (state !== 'not_started') continue;
        const prereqs = prereqsFor(key);
        const unmet = prereqs.filter((prereq) => !['proficient', 'mastered'].includes(stateByKey.get(prereq)));
        const value = unmet.length ? -unmet.length : 0;
        if (!best || value > best.value) best = { key, value, view: null, unmet, reason: unmet.length ? 'unexplored-prerequisites-pending' : 'unexplored-concept' };
      }
    }

    if (!best) return null;
    return {
      conceptKey: best.key,
      reason: best.reason,
      sources: sourcesFor(best.key),
      evidence: best.view
        ? {
            posterior: best.view.posterior,
            attempts: best.view.attempts,
            state: best.view.state
          }
        : { posterior: null, attempts: 0, state: 'not_started' },
      caveats: {
        gapDetail: caveats.gapDetail || null,
        search: caveats.search || null
      }
    };
  }

  /* -------------------------- summary / insights ------------------------- */

  function insufficientEvidenceKeys(opts) {
    const courseId = courseFilter(opts);
    const concepts = store.list(table.concepts, courseId
      ? { where: 'course_id = ?', params: [courseId], order: 'concept_key ASC', limit: 1000 }
      : { order: 'concept_key ASC', limit: 1000 });
    const covered = new Set(conceptViews(opts).map((view) => view.conceptKey));
    const keys = concepts.map((row) => row && row.concept_key).filter(Boolean);
    const all = keys.length ? keys : [...covered];
    return all.filter((key) => !covered.has(key) || conceptViews(opts)
      .some((view) => view.conceptKey === key && view.attempts < POSTERIOR_MIN_ATTEMPTS));
  }

  function summary(opts = {}) {
    requireStore();
    const views = conceptViews(opts);
    const states = {};
    let posteriorSum = 0;
    let posteriorCount = 0;
    for (const view of views) {
      const state = view.state || 'not_started';
      states[state] = (states[state] || 0) + 1;
      if (view.posterior !== null) {
        posteriorSum += view.posterior;
        posteriorCount += 1;
      }
    }
    const weak = weakConcepts({ ...opts, limit: 1000 });
    const strong = strongConcepts({ ...opts, limit: 1000 });
    const revision = needsRevision({ ...opts, limit: 1000 });
    const advanced = readyForAdvanced({ ...opts, limit: 1000 });
    const insufficient = insufficientEvidenceKeys(opts);
    return {
      conceptCount: views.length,
      byState: states,
      attempts: views.reduce((sum, view) => sum + view.attempts, 0),
      averagePosterior: posteriorCount ? posteriorSum / posteriorCount : null,
      posteriorCount,
      weakCount: weak.length,
      strongCount: strong.length,
      needsRevisionCount: revision.length,
      readyForAdvancedCount: advanced.length,
      insufficientEvidence: insufficient,
      caveats: {
        gapDetail: caveats.gapDetail || null,
        search: caveats.search || null
      }
    };
  }

  function insights(opts = {}) {
    requireStore();
    const views = conceptViews(opts);
    const weak = weakConcepts({ ...opts, limit: 1000 });
    const strong = strongConcepts({ ...opts, limit: 1000 });
    const revision = needsRevision({ ...opts, limit: 1000 });
    const advanced = readyForAdvanced({ ...opts, limit: 1000 });
    const insufficient = insufficientEvidenceKeys(opts);
    const items = [];

    if (weak.length) {
      items.push({
        kind: 'weak-concepts',
        message: `${weak.length} concept(s) show low posterior or recent misses; prioritise deliberate practice.`,
        conceptKeys: weak.map((view) => view.conceptKey),
        evidence: 'sufficient'
      });
    }
    if (revision.length) {
      items.push({
        kind: 'needs-revision',
        message: `${revision.length} concept(s) need revision after verified misses.`,
        conceptKeys: revision.map((view) => view.conceptKey),
        evidence: 'sufficient'
      });
    }
    if (advanced.length) {
      items.push({
        kind: 'ready-for-advanced',
        message: `${advanced.length} concept(s) have verified mastery and can support advanced material.`,
        conceptKeys: advanced.map((view) => view.conceptKey),
        evidence: 'sufficient'
      });
    }
    if (strong.length && !advanced.length) {
      items.push({
        kind: 'no-advanced-readiness',
        message: `${strong.length} concept(s) are strong but none have the verified evidence required for advanced work.`,
        conceptKeys: strong.map((view) => view.conceptKey),
        evidence: 'partial'
      });
    }
    if (insufficient.length) {
      items.push({
        kind: 'insufficient-evidence',
        message: `${insufficient.length} concept(s) have fewer than ${POSTERIOR_MIN_ATTEMPTS} attempts; no confident posterior is claimed.`,
        conceptKeys: insufficient,
        evidence: 'insufficient'
      });
    }
    items.push({
      kind: 'method-note',
      message: 'Reading time is recorded but never used as evidence of understanding; unverified answers never raise mastery.',
      conceptKeys: [],
      evidence: 'method'
    });

    return {
      insights: items,
      counts: {
        concepts: views.length,
        weak: weak.length,
        strong: strong.length,
        needsRevision: revision.length,
        readyForAdvanced: advanced.length
      },
      insufficientEvidence: insufficient,
      caveats: {
        gapDetail: caveats.gapDetail || null,
        search: caveats.search || null
      }
    };
  }

  // `ai` is accepted for interface parity but never called: this engine is
  // deterministic and performs no network or model calls.
  void ai;

  return {
    recordAttempt,
    estimate,
    weakConcepts,
    strongConcepts,
    needsRevision,
    readyForAdvanced,
    selectDifficulty,
    nextConcept,
    summary,
    insights
  };
}

module.exports = { createAdaptiveEngine };
