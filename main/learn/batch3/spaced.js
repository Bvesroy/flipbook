/* ============================================================================
   Feature 26 — Scientific Spaced Repetition (deterministic, offline FSRS-style).

   Forgetting curve, FSRS power-law form:
       R(t) = (1 + t / (9 * S)) ^ -1
   where S is memory stability in DAYS and t is elapsed time in DAYS.
   The interval that reaches a desired retention r is the algebraic inverse:
       I = 9 * S * (1 / r - 1)
   rounded up to a minimum of one day. A small, reproducible +/-10% jitter is
   applied to I so that a cohort does not collapse onto one review date. The
   jitter is derived from stableKey(cardId + reviewCount) — never Math.random —
   so identical inputs always produce identical schedules.

   Three schedulers are supported, all with per-card state persisted in the
   latest learn3_reviews.fsrs_state_json row:
     * fsrs  — the power curve above (default)
     * sm2   — classic SM-2 ease factor (also stored in fsrs_state_json)
     * fixed — config.fixedIntervalDays

   No dependencies, no network, no eval. Every DB call goes through store.
   ========================================================================== */
'use strict';

const DEFAULT_CONFIG = Object.freeze({
  dailyLimit: 30,
  desiredRetention: 0.9,
  studyDays: [0, 1, 2, 3, 4, 5, 6],
  reminders: false,
  algorithm: 'fsrs',
  fixedIntervalDays: 1
});

const GRADE = Object.freeze({ again: 1, hard: 2, good: 3, easy: 4 });
const INITIAL_STABILITY = Object.freeze([0.4, 1.0, 2.5, 5.0]); // indexed by grade-1
const RETENTION_MULTIPLIER = Object.freeze([0.2, 0.6, 1.0, 1.6]); // indexed by grade-2
const DAY_MS = 86400000;
const MAX_S = 36500;
const MAX_INTERVAL_DAYS = 36500;

/** Error with a stable machine-readable code. */
function asId(value, field) {
  if (typeof value === 'string' && value.trim() && !/^\d+$/.test(value.trim())) return value.trim();
  return C.id(value, field);
}

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/** Graceful timestamp parser for ISO strings and SQLite 'YYYY-MM-DD HH:MM:SS'. */
function parseTime(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string' && typeof value !== 'number') return NaN;
  let s = String(value).trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) s += 'Z';
  return Date.parse(s);
}

/** YYYY-MM-DD key in UTC, for calendar grouping and "today" comparisons. */
function dateKey(value) {
  const t = parseTime(value);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString().slice(0, 10);
}

function iso(t) {
  return new Date(t).toISOString();
}

/**
 * Deterministic jitter in [0.9, 1.1]. stableKey returns 32 hex chars; the
 * leading 32 bits are enough resolution and keep the value reproducible.
 */
function jitterFor(cardId, reviewCount) {
  const hash = String(require('./contracts').stableKey(String(cardId) + String(reviewCount)));
  const n = parseInt(hash.slice(0, 8), 16) / 4294967295;
  return 0.9 + 0.2 * (Number.isFinite(n) ? n : 0.5);
}

function createSpacedEngine({ db, contracts: injectedContracts, grounding, store, now = () => new Date(), ai = null } = {}) {
  const C = injectedContracts || require('./contracts');
  if (!store || typeof store.list !== 'function' || typeof store.exec !== 'function') {
    throw fail('MISSING_STORE', 'createSpacedEngine needs a Batch 3 store');
  }
  const CARDS = C.SCHEMA_KEYS.cards;
  const REVIEWS = C.SCHEMA_KEYS.reviews;
  // `db`, `grounding` and `ai` are accepted for interface symmetry; this
  // scheduler is intentionally deterministic and never calls a model.
  void db; void grounding; void ai;

  function currentDate() {
    const value = typeof now === 'function' ? now() : now;
    const date = value instanceof Date ? value : new Date(value);
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return new Date();
    return date;
  }

  function currentMs() {
    return currentDate().getTime();
  }

  /* ---------------------------- configuration ---------------------------- */

  function normalizeConfig(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const dailyLimit = Math.trunc(C.clamp(Number(src.dailyLimit), 1, 1000));
    const desiredRetention = C.clamp(Number(src.desiredRetention), 0.7, 0.99);
    let studyDays = DEFAULT_CONFIG.studyDays.slice();
    if (Array.isArray(src.studyDays)) {
      const days = src.studyDays
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      studyDays = Array.from(new Set(days)).sort((a, b) => a - b);
    }
    const algorithm = C.oneOf(src.algorithm, C.SCHEDULER_KINDS, 'algorithm', { fallback: 'fsrs' });
    const fixedIntervalDays = Math.trunc(C.clamp(Number(src.fixedIntervalDays), 1, 3650));
    return {
      dailyLimit,
      desiredRetention,
      studyDays,
      reminders: C.bool(src.reminders),
      algorithm,
      fixedIntervalDays
    };
  }

  function config() {
    const stored = store.setting('reviewConfig', {});
    return normalizeConfig(stored && typeof stored === 'object' ? stored : {});
  }

  function configure(patch) {
    const current = store.setting('reviewConfig', {});
    const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
    const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
    const merged = normalizeConfig(Object.assign({}, base, input));
    store.setSetting('reviewConfig', merged);
    return Object.assign({}, merged);
  }

  /* ------------------------------- DB reads ------------------------------ */

  /** Cursor-paginated store.list (store.list caps a single page at 1000). */
  function listAll(table, { where = '', params = [], order = 'id ASC' } = {}) {
    const out = [];
    let cursor = 0;
    for (;;) {
      const clauses = [];
      const args = [];
      if (where) {
        clauses.push(`(${where})`);
        args.push(...params);
      }
      clauses.push('id > ?');
      args.push(cursor);
      const rows = store.list(table, {
        where: clauses.join(' AND '), params: args, order, limit: 500
      });
      out.push(...rows);
      if (rows.length < 500) break;
      const next = Number(rows[rows.length - 1] && rows[rows.length - 1].id);
      if (!Number.isFinite(next) || next <= cursor) break;
      cursor = next;
    }
    return out;
  }

  function latestReview(cardId) {
    const rows = store.list(REVIEWS, {
      where: 'card_id = ?', params: [cardId], order: 'id DESC', limit: 1
    });
    return rows && rows.length ? rows[0] : null;
  }

  function stateOf(review) {
    const state = review && review.fsrs_state_json;
    return state && typeof state === 'object' && !Array.isArray(state) ? state : null;
  }

  /* ------------------------------- scheduler ----------------------------- */

  /** R(t) = (1 + t / (9S))^-1, t and S both in days. */
  function retrievability(stability, elapsedDays) {
    const S = Math.max(0.05, Number(stability) || 0.05);
    const t = Math.max(0, Number(elapsedDays) || 0);
    return 1 / (1 + t / (9 * S));
  }

  /** I = 9S(1/r - 1), floored at one day. */
  function intervalForRetention(stability, desiredRetention) {
    const S = Math.min(MAX_S, Math.max(0.05, Number(stability) || 0.05));
    const r = C.clamp(Number(desiredRetention) || DEFAULT_CONFIG.desiredRetention, 0.7, 0.99);
    return Math.max(1, 9 * S * (1 / r - 1));
  }

  function gradeOf(outcome) {
    if (outcome == null || outcome === '') {
      throw fail('INVALID_OUTCOME', 'outcome is required; expected one of again, hard, good, easy');
    }
    const value = C.oneOf(outcome, C.REVIEW_OUTCOMES, 'outcome');
    if (!Object.prototype.hasOwnProperty.call(GRADE, value)) {
      throw fail('INVALID_OUTCOME', `outcome must be one of ${C.REVIEW_OUTCOMES.join(', ')}`);
    }
    return GRADE[value];
  }

  function roundDays(value) {
    return Math.round(value * 10000) / 10000;
  }

  /**
   * Pure next-state computation. `prior` is the newest learn3_reviews row for
   * the card (parsed by the store); all state lives there, never globally.
   */
  function computeNext(card, outcome, opts = {}) {
    const cfg = config();
    const grade = gradeOf(outcome);
    const prior = opts.prior || null;
    const priorState = stateOf(prior);
    const reviewCount = priorState && Number.isFinite(Number(priorState.reviewCount))
      ? Math.trunc(Number(priorState.reviewCount)) + 1
      : 1;

    const hasPrior = !!priorState && Number.isFinite(Number(priorState.stability));
    const S = hasPrior ? Math.min(MAX_S, Math.max(0.05, Number(priorState.stability))) : INITIAL_STABILITY[grade - 1];
    const D = hasPrior ? C.clamp01(Number(priorState.difficulty)) : C.clamp01(1 - 0.15 * (grade - 1));

    let elapsedDays;
    if (opts.elapsedDays != null) {
      elapsedDays = Math.max(0, C.clamp(Number(opts.elapsedDays), 0, 36500));
    } else if (hasPrior) {
      const last = parseTime(priorState.lastReviewedAt) || parseTime(prior && prior.created_at);
      elapsedDays = Number.isFinite(last) ? Math.max(0, (currentMs() - last) / DAY_MS) : 0;
    } else {
      elapsedDays = 0;
    }

    const R = retrievability(S, elapsedDays);

    let nextS;
    let nextD;
    if (grade === 1) {
      nextS = Math.max(0.4, S * 0.3);
      nextD = C.clamp01(D + 0.15);
    } else {
      nextS = Math.max(0.05, S * (1 + 1.2 * (1 - R) * RETENTION_MULTIPLIER[grade - 2]));
      nextD = C.clamp01(D + 0.1 * (3 - grade));
    }
    nextS = Math.min(MAX_S, nextS);

    // SM-2 ease is per card and carried inside the same state blob.
    let ease = hasPrior && Number.isFinite(Number(priorState.ease)) ? Number(priorState.ease) : 2.5;
    let reps = hasPrior && Number.isFinite(Number(priorState.reps)) ? Math.trunc(Number(priorState.reps)) : 0;
    let baseInterval;
    if (cfg.algorithm === 'sm2') {
      const q = grade + 1; // again=2 .. easy=5 on the classic 0..5 scale
      ease = C.clamp(ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)), 1.3, 3.5);
      reps = grade === 1 ? 0 : reps + 1;
      if (grade === 1 || reps <= 1) baseInterval = 1;
      else if (reps === 2) baseInterval = 6;
      else {
        const previous = hasPrior && Number.isFinite(Number(priorState.intervalDays))
          ? Number(priorState.intervalDays) : 6;
        baseInterval = Math.max(1, previous) * ease;
      }
    } else if (cfg.algorithm === 'fixed') {
      baseInterval = cfg.fixedIntervalDays;
    } else {
      baseInterval = intervalForRetention(nextS, cfg.desiredRetention);
    }

    const jitter = jitterFor(card.id, reviewCount);
    const intervalDays = Math.min(MAX_INTERVAL_DAYS, Math.max(1, roundDays(baseInterval * jitter)));
    const reviewedAt = iso(currentMs());
    const scheduledAt = iso(currentMs() + intervalDays * DAY_MS);

    const state = {
      version: 1,
      algorithm: cfg.algorithm,
      formula: 'fsrs-power',
      stability: roundDays(nextS),
      difficulty: roundDays(nextD),
      retrievability: roundDays(R),
      intervalDays,
      scheduledAt,
      desiredRetention: cfg.desiredRetention,
      elapsedDays: roundDays(elapsedDays),
      priorStability: roundDays(S),
      priorDifficulty: roundDays(D),
      grade,
      outcome,
      reviewCount,
      jitter,
      ease: roundDays(ease),
      reps,
      confidence: opts.confidence == null ? null : C.clamp(Number(opts.confidence), 0, 1),
      lastReviewedAt: reviewedAt
    };

    return {
      cardId: card.id,
      outcome,
      stability: state.stability,
      difficulty: state.difficulty,
      retrievability: state.retrievability,
      intervalDays,
      scheduledAt,
      elapsedDays: state.elapsedDays,
      reviewCount,
      state
    };
  }

  /**
   * Write the next review row for a card and return its interval in days.
   * Uses store.exec rather than store.insert: learn3_reviews has no
   * `updated_at` column, while store.insert adds one for every non-meta table.
   */
  function schedule(cardId, outcome, opts = {}) {
    const id = asId(cardId, 'cardId');
    gradeOf(outcome); // validate before any write
    const card = store.get(CARDS, id);
    if (!card) throw fail('CARD_NOT_FOUND', `card ${id} does not exist`);
    const prior = latestReview(id);
    const result = computeNext(card, outcome, Object.assign({}, opts, { prior }));
    const s = result.state;
    store.exec(
      `INSERT INTO ${REVIEWS} (card_id, outcome, stability, difficulty, elapsed, scheduled_at, fsrs_state_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        result.cardId,
        result.outcome,
        s.stability,
        s.difficulty,
        Math.round(s.elapsedDays),
        result.scheduledAt,
        JSON.stringify(s),
        s.lastReviewedAt
      ]
    );
    store.update(CARDS, id, { difficulty: s.difficulty });
    return result.intervalDays;
  }

  /* ---------------------------- queue / views ---------------------------- */

  function dayBounds(atMs) {
    const d = new Date(atMs);
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return { start: start, end: start + DAY_MS, key: iso(start).slice(0, 10) };
  }

  function snapshot(opts = {}) {
    const at = opts.at != null && Number.isFinite(parseTime(opts.at)) ? parseTime(opts.at) : currentMs();
    const clauses = ["status = 'active'"];
    const params = [];
    if (opts.deckId != null && opts.deckId !== '') {
      clauses.push('deck_id = ?');
      params.push(opts.deckId);
    }
    if (opts.conceptKey != null && opts.conceptKey !== '') {
      clauses.push('concept_key = ?');
      params.push(opts.conceptKey);
    }
    const cards = listAll(CARDS, { where: clauses.join(' AND '), params });
    const reviews = listAll(REVIEWS);
    const newest = new Map();
    for (const row of reviews) {
      const key = Number(row.card_id);
      const prev = newest.get(key);
      if (!prev || Number(row.id) > Number(prev.id)) newest.set(key, row);
    }

    return cards.map((card) => {
      const review = newest.get(Number(card.id)) || null;
      const state = stateOf(review);
      const S = state && Number.isFinite(Number(state.stability))
        ? Math.min(MAX_S, Math.max(0.05, Number(state.stability))) : 0.4;
      const D = state && Number.isFinite(Number(state.difficulty))
        ? C.clamp01(Number(state.difficulty)) : 0.55;
      const effectiveAt = review ? (parseTime(review.scheduled_at) || at) : at;
      const elapsedDays = review ? Math.max(0, (at - effectiveAt) / DAY_MS) : 0;
      const R = retrievability(S, elapsedDays);
      const intervalDays = state && Number.isFinite(Number(state.intervalDays))
        ? Number(state.intervalDays)
        : roundDays(intervalForRetention(S, config().desiredRetention));
      return {
        card,
        review,
        state,
        effectiveAt,
        item: {
          cardId: card.id,
          front: card.front,
          back: card.back,
          sources: Array.isArray(card.sources_json) ? card.sources_json : [],
          stability: roundDays(S),
          difficulty: roundDays(D),
          elapsedDays: roundDays(elapsedDays),
          retrievability: roundDays(R),
          intervalDays: roundDays(intervalDays),
          conceptKey: card.concept_key == null ? null : card.concept_key,
          deckId: card.deck_id == null ? null : Number(card.deck_id)
        }
      };
    });
  }

  function limitOf(opts, fallback) {
    if (opts && opts.limit != null) {
      return Math.max(0, Math.min(1000, Math.trunc(C.clamp(Number(opts.limit), 0, 1000))));
    }
    return fallback;
  }

  function queue(opts = {}) {
    const cfg = config();
    const at = opts.at != null && Number.isFinite(parseTime(opts.at)) ? parseTime(opts.at) : currentMs();
    const bounds = dayBounds(at);
    if (!cfg.studyDays.includes(new Date(at).getUTCDay())) return [];

    const reviewedTodayIds = new Set();
    let reviewedToday = 0;
    for (const row of listAll(REVIEWS)) {
      const created = parseTime(row.created_at);
      if (Number.isFinite(created) && created >= bounds.start && created < bounds.end) {
        reviewedToday += 1;
        reviewedTodayIds.add(Number(row.card_id));
      }
    }
    const remaining = Math.max(0, cfg.dailyLimit - reviewedToday);
    const cap = Math.min(limitOf(opts, remaining), remaining);
    if (cap <= 0) return [];

    return snapshot(opts)
      .filter((entry) => entry.effectiveAt <= at && !reviewedTodayIds.has(entry.item.cardId))
      .sort((a, b) => a.effectiveAt - b.effectiveAt || a.item.cardId - b.item.cardId)
      .slice(0, cap)
      .map((entry) => entry.item);
  }

  function due(opts = {}) {
    const at = opts.at != null && Number.isFinite(parseTime(opts.at)) ? parseTime(opts.at) : currentMs();
    return snapshot(opts)
      .filter((entry) => entry.effectiveAt > at)
      .sort((a, b) => a.effectiveAt - b.effectiveAt || a.item.cardId - b.item.cardId)
      .slice(0, limitOf(opts, 200))
      .map((entry) => entry.item);
  }

  function overdue(opts = {}) {
    const at = opts.at != null && Number.isFinite(parseTime(opts.at)) ? parseTime(opts.at) : currentMs();
    const cutoff = at - DAY_MS;
    return snapshot(opts)
      .filter((entry) => entry.effectiveAt < cutoff)
      .sort((a, b) => a.effectiveAt - b.effectiveAt || a.item.cardId - b.item.cardId)
      .slice(0, limitOf(opts, 200))
      .map((entry) => entry.item);
  }

  function calendar(opts = {}) {
    const rows = listAll(REVIEWS);
    const keys = rows.map((row) => dateKey(row.scheduled_at)).filter(Boolean).sort();
    const from = opts.from != null ? dateKey(opts.from) : null;
    const to = opts.to != null ? dateKey(opts.to) : null;
    const counts = new Map();
    for (const key of keys) {
      if (from && key < from) continue;
      if (to && key > to) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return Array.from(counts.keys()).sort().map((date) => ({ date, count: counts.get(date) }));
  }

  /* ------------------------------- submit -------------------------------- */

  function submit(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw fail('INVALID_INPUT', 'submit expects an object with cardId and outcome');
    }
    const cardId = asId(input.cardId, 'cardId');
    const outcome = C.oneOf(input.outcome, C.REVIEW_OUTCOMES, 'outcome');
    gradeOf(outcome);
    const elapsedDays = input.elapsedDays == null || input.elapsedDays === ''
      ? null : C.numberIn(input.elapsedDays, 0, 36500, 'elapsedDays', null);
    const confidence = input.confidence == null || input.confidence === ''
      ? null : C.numberIn(input.confidence, 0, 1, 'confidence', null);

    const detail = store.transaction(() => {
      schedule(cardId, outcome, { elapsedDays, confidence });
      const row = latestReview(cardId);
      if (!row) throw fail('REVIEW_WRITE_FAILED', `review for card ${cardId} was not persisted`);
      const state = stateOf(row) || {};
      const card = store.get(CARDS, cardId);
      const sources = card && Array.isArray(card.sources_json) ? card.sources_json : [];
      const result = {
        ok: true,
        cardId,
        outcome,
        stability: Number.isFinite(Number(state.stability)) ? Number(state.stability) : 0,
        difficulty: Number.isFinite(Number(state.difficulty)) ? Number(state.difficulty) : 0,
        retrievability: Number.isFinite(Number(state.retrievability)) ? Number(state.retrievability) : 0,
        intervalDays: Number.isFinite(Number(state.intervalDays)) ? Number(state.intervalDays) : 0,
        scheduledAt: row.scheduled_at,
        sources
      };
      store.event('review:submit', {
        cardId,
        outcome,
        intervalDays: result.intervalDays,
        stability: result.stability,
        difficulty: result.difficulty,
        retrievability: result.retrievability,
        scheduledAt: result.scheduledAt,
        algorithm: state.algorithm || 'fsrs'
      });
      return result;
    });
    return detail;
  }

  /* -------------------------------- stats -------------------------------- */

  function stats(opts = {}) {
    const at = opts.at != null && Number.isFinite(parseTime(opts.at)) ? parseTime(opts.at) : currentMs();
    const bounds = dayBounds(at);
    const entries = snapshot({ at });
    const reviews = listAll(REVIEWS);

    let reviewedToday = 0;
    const byOutcome = {};
    for (const outcome of C.REVIEW_OUTCOMES) byOutcome[outcome] = 0;
    for (const row of reviews) {
      const created = parseTime(row.created_at);
      if (Number.isFinite(created) && created >= bounds.start && created < bounds.end) reviewedToday += 1;
      if (Object.prototype.hasOwnProperty.call(byOutcome, row.outcome)) byOutcome[row.outcome] += 1;
    }

    const dueEntries = entries.filter((entry) => entry.effectiveAt <= at);
    const overdueEntries = entries.filter((entry) => entry.effectiveAt < at - DAY_MS);
    const withState = entries.filter((entry) => entry.state && Number.isFinite(Number(entry.state.stability)));

    return {
      totalCards: entries.length,
      dueCount: dueEntries.length,
      overdueCount: overdueEntries.length,
      reviewedToday,
      avgStability: withState.length
        ? roundDays(C.mean(withState.map((entry) => Number(entry.state.stability)))) : 0,
      avgDifficulty: withState.length
        ? roundDays(C.mean(withState.map((entry) => C.clamp01(Number(entry.state.difficulty))))) : 0,
      estimatedRetention: dueEntries.length
        ? roundDays(C.mean(dueEntries.map((entry) => entry.item.retrievability))) : 0,
      // Explicit label: this is a model estimate, not a measured recall rate.
      retentionEstimateLabel: 'estimate: mean predicted retrievability (R) of due cards',
      byOutcome
    };
  }

  return {
    queue,
    due,
    overdue,
    submit,
    calendar,
    stats,
    configure,
    schedule
  };
}

module.exports = { createSpacedEngine };
