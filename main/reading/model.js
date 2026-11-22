/* ============================================================================
   Reading intelligence: the pure half.

   Every rule that decides what counts as reading lives here, with no database
   and no clock of its own, so the arithmetic that produces a streak, a session
   duration or a progress percentage can be tested against fixed inputs instead
   of against whatever the machine happened to be doing.

   Three decisions are worth stating because they are the difference between an
   honest log and a flattering one:

     * Idle time is never reading time. A gap between heartbeats is credited as
       active only up to the idle threshold; the rest is counted as idle. A
       hidden window, a locked screen or a stalled timer therefore cannot
       inflate a session.
     * Status is derived from recorded activity, not from intent. A document is
       "in progress" because pages were turned and time was spent, not because
       it was opened.
     * Streaks reward consistency, not volume. A day qualifies by reaching the
       configured minimum of *active* minutes, so leaving the app open overnight
       achieves nothing.
   ========================================================================== */

'use strict';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const STATUSES = Object.freeze(['unread', 'started', 'in_progress', 'completed', 'paused', 'archived']);

const DEFAULT_SETTINGS = Object.freeze({
  // A beat gap longer than this is treated as "the reader left". The first
  // `idleThresholdMs` of the gap is still credited (they were probably reading
  // when the timer stalled); everything after it is idle.
  idleThresholdMs: 2 * MINUTE_MS,
  // How often an active session reports in. Ten seconds is small enough that a
  // crash loses almost nothing and large enough that the write cost is noise.
  heartbeatMs: 10 * 1000,
  // A day counts toward a streak when this much *active* reading happened.
  minActiveMsPerDay: 1 * MINUTE_MS,
  // 'active': any qualifying day. 'daily-goal': the day's goal must be met.
  streakMode: 'active',
  dailyGoalMinutes: 30,
  // A document with no activity for this long is reported as abandoned. It is
  // a label on a dashboard, never a state transition: the document is not
  // closed, moved or archived because time passed.
  abandonedAfterDays: 30,
  // Raw event retention. Aggregates are permanent; the event log is detail.
  eventRetentionDays: 180,
  // A gentle note after a lot of reading in one day. 0 disables it. It never
  // gates progress, streaks or milestones: nothing is rewarded for overuse.
  dailySoftCapMinutes: 0
});

const SETTING_BOUNDS = Object.freeze({
  idleThresholdMs: { min: 15 * 1000, max: 15 * MINUTE_MS },
  heartbeatMs: { min: 5 * 1000, max: 60 * 1000 },
  minActiveMsPerDay: { min: 0, max: 120 * MINUTE_MS },
  dailyGoalMinutes: { min: 0, max: 600 },
  abandonedAfterDays: { min: 7, max: 365 },
  eventRetentionDays: { min: 7, max: 3650 },
  dailySoftCapMinutes: { min: 0, max: 1440 }
});

const MILESTONES = Object.freeze({
  hours: [1, 5, 10, 25, 50, 100, 250, 500, 1000],
  streak: [3, 7, 14, 30, 60, 100, 365],
  completedDocuments: [1, 5, 10, 25, 50, 100, 250],
  pages: [100, 500, 1000, 5000, 10000, 25000, 50000],
  sessions: [10, 50, 100, 500, 1000, 5000]
});

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizePage(value, pageCount) {
  const max = Number(pageCount) > 0 ? Math.floor(Number(pageCount)) : 100000;
  return Math.round(clampNumber(value, 1, max, 1));
}

/** Local calendar day key, YYYY-MM-DD. Reading is a local-time activity. */
function dayKey(value = new Date()) {
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) return dayKey(new Date());
  const y = at.getFullYear();
  const m = String(at.getMonth() + 1).padStart(2, '0');
  const d = String(at.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Local midnight for a YYYY-MM-DD key. */
function parseDayKey(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return null;
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(at.getTime()) ? null : at;
}

function addDays(day, count) {
  const at = parseDayKey(day) || new Date();
  return dayKey(new Date(at.getTime() + Number(count || 0) * DAY_MS));
}

function daysBetween(fromDay, toDay) {
  const from = parseDayKey(fromDay);
  const to = parseDayKey(toDay);
  if (!from || !to) return 0;
  return Math.round((to.getTime() - from.getTime()) / DAY_MS);
}

/**
 * Split a heartbeat gap into active and idle time.
 *
 * The `active` flag is the renderer's statement that real input happened inside
 * the gap. Even then the credit is capped at the idle threshold: a timer that
 * fired after four minutes of silence is not evidence of four minutes of
 * reading. `maxGapMs` exists so a laptop resuming from sleep does not record a
 * nine-hour idle block; idle is bounded by the same sane ceiling.
 */
function classifyGap({ gapMs, active, idleThresholdMs = DEFAULT_SETTINGS.idleThresholdMs, maxGapMs = 6 * HOUR_MS } = {}) {
  const gap = Math.min(Math.max(Number(gapMs) || 0, 0), maxGapMs);
  const threshold = Math.max(1000, Number(idleThresholdMs) || DEFAULT_SETTINGS.idleThresholdMs);
  if (gap === 0) return { activeMs: 0, idleMs: 0, gapMs: 0 };
  if (!active) return { activeMs: 0, idleMs: gap, gapMs: gap };
  const activeMs = Math.min(gap, threshold);
  return { activeMs, idleMs: gap - activeMs, gapMs: gap };
}

/** 0..1 progress for a page in a document. An unknown page count is 0. */
function progressPercent(page, pageCount) {
  const total = Number(pageCount);
  if (!Number.isFinite(total) || total <= 0) return 0;
  const p = Math.max(0, Math.min(total, Number(page) || 0));
  return Math.round((p / total) * 10000) / 10000;
}

function progressPage(percent, pageCount) {
  const total = Number(pageCount);
  if (!Number.isFinite(total) || total <= 0) return null;
  const pct = clampNumber(percent, 0, 1, 0);
  return Math.max(1, Math.round(pct * total));
}

/**
 * The status a document should hold after recorded activity, without ever
 * overriding a deliberate manual state (archived, or a status the reader set).
 */
function deriveStatus({ current = 'unread', page = 1, pageCount = 0, activeMs = 0, manual = false } = {}) {
  const status = STATUSES.includes(current) ? current : 'unread';
  const total = Number(pageCount) || 0;
  const reachedEnd = total > 1 && Number(page) >= total;
  if (!manual && reachedEnd) return 'completed';
  if (manual) return status;
  if (status === 'archived') return 'archived';
  if (status === 'completed') return 'completed';
  if (status === 'paused') return 'in_progress';
  if (status === 'in_progress') return 'in_progress';
  if (Number(page) > 1 || Number(activeMs) >= MINUTE_MS) return 'in_progress';
  if (status === 'unread' && (Number(activeMs) > 0 || Number(page) > 0)) return 'started';
  return status;
}

/**
 * Consecutive qualifying days.
 *
 * `days` is [{day, activeMs}] in any order. A streak stays current when the
 * last qualifying day is today or yesterday: reading yesterday and not yet
 * today is not a broken streak, and the dashboard should not say it is.
 */
function computeStreak({ days = [], today = dayKey(), minActiveMs = DEFAULT_SETTINGS.minActiveMsPerDay } = {}) {
  const minimum = Math.max(0, Number(minActiveMs) || 0);
  const qualified = new Map();
  for (const row of days) {
    if (!row || !row.day) continue;
    const ms = Number(row.activeMs) || 0;
    if (ms >= minimum && ms > 0) qualified.set(String(row.day), ms);
  }
  let longest = 0;
  let run = 0;
  let previous = null;
  for (const day of [...qualified.keys()].sort()) {
    run = previous && daysBetween(previous, day) === 1 ? run + 1 : 1;
    previous = day;
    if (run > longest) longest = run;
  }
  let current = 0;
  let cursor = qualified.has(today) ? today : addDays(today, -1);
  if (qualified.has(cursor)) {
    while (qualified.has(cursor)) {
      current += 1;
      cursor = addDays(cursor, -1);
    }
  }
  return {
    current,
    longest,
    lastQualifiedDay: previous,
    qualifiedToday: qualified.has(today),
    minActiveMs: minimum
  };
}

/** ISO-8601 week key, weeks starting Monday: YYYY-Www. */
function isoWeekKey(value) {
  const at = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  // Thursday decides the ISO week-year.
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const week1 = new Date(d.getFullYear(), 0, 4);
  const week = 1 + Math.round(((d.getTime() - week1.getTime()) / DAY_MS - 3 + ((week1.getDay() + 6) % 7)) / 7);
  return `${d.getFullYear()}-W${String(week).padStart(2, '0')}`;
}

function startOfWeek(value = new Date()) {
  const at = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  const day = (at.getDay() + 6) % 7;
  at.setDate(at.getDate() - day);
  at.setHours(0, 0, 0, 0);
  return at;
}

function startOfMonth(value = new Date()) {
  const at = value instanceof Date ? value : new Date(value);
  return new Date(at.getFullYear(), at.getMonth(), 1, 0, 0, 0, 0);
}

/**
 * Inclusive ISO range for a dashboard period. `all` starts at the epoch so a
 * query never has to special-case "no lower bound".
 */
function periodRange(period = 'month', now = new Date()) {
  const at = now instanceof Date ? now : new Date(now);
  const end = new Date(at.getTime());
  let start;
  if (period === 'day') {
    start = new Date(at.getFullYear(), at.getMonth(), at.getDate(), 0, 0, 0, 0);
  } else if (period === 'week') {
    start = startOfWeek(at);
  } else if (period === 'year') {
    start = new Date(at.getFullYear(), 0, 1, 0, 0, 0, 0);
  } else if (period === 'all') {
    start = new Date(0);
  } else {
    start = startOfMonth(at);
  }
  return { from: start.toISOString(), to: end.toISOString(), fromDay: dayKey(start), toDay: dayKey(end) };
}

function rangeDayCount(fromDay, toDay) {
  return Math.max(1, daysBetween(fromDay, toDay) + 1);
}

function hours(ms) {
  return Math.round((Number(ms) || 0) / HOUR_MS * 100) / 100;
}

/** Pages per hour of *active* reading. Idle time never raises this number. */
function readingSpeed(pages, activeMs) {
  const h = (Number(activeMs) || 0) / HOUR_MS;
  if (h <= 0) return 0;
  return Math.round(((Number(pages) || 0) / h) * 100) / 100;
}

/** Pages strictly between the lowest and highest page in a session that were
    never shown. Revisits are not skips, and neither is the start page. */
function skippedPages(sequence = []) {
  const pages = [...new Set(sequence.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 1))].sort((a, b) => a - b);
  if (pages.length < 2) return [];
  const seen = new Set(pages);
  const out = [];
  for (let p = pages[0] + 1; p < pages[pages.length - 1]; p += 1) {
    if (!seen.has(p)) out.push(p);
  }
  return out;
}

function normalizeSettings(patch = {}, base = DEFAULT_SETTINGS) {
  const source = patch && typeof patch === 'object' ? patch : {};
  const out = { ...DEFAULT_SETTINGS, ...(base || {}) };
  for (const key of Object.keys(SETTING_BOUNDS)) {
    if (source[key] === undefined) continue;
    const bounds = SETTING_BOUNDS[key];
    out[key] = Math.round(clampNumber(source[key], bounds.min, bounds.max, out[key]));
  }
  if (source.streakMode === 'active' || source.streakMode === 'daily-goal') out.streakMode = source.streakMode;
  return out;
}

/** Which milestones the recorded totals have crossed and not yet recorded. */
function milestonesCrossed(totals = {}, achieved = new Set()) {
  const values = {
    hours: Number(totals.totalHours) || 0,
    streak: Number(totals.longestStreak) || 0,
    completedDocuments: Number(totals.completedDocuments) || 0,
    pages: Number(totals.pagesRead) || 0,
    sessions: Number(totals.sessions) || 0
  };
  const out = [];
  for (const [kind, thresholds] of Object.entries(MILESTONES)) {
    for (const threshold of thresholds) {
      const key = `${kind}:${threshold}`;
      if (achieved.has(key)) continue;
      if (values[kind] >= threshold) out.push({ kind, threshold, key });
    }
  }
  return out;
}

function goalPeriodRange(period = 'month', now = new Date()) {
  const at = now instanceof Date ? now : new Date(now);
  if (period === 'day') {
    const start = new Date(at.getFullYear(), at.getMonth(), at.getDate(), 0, 0, 0, 0);
    return { from: start.toISOString(), to: at.toISOString(), fromDay: dayKey(start), toDay: dayKey(at) };
  }
  if (period === 'week') {
    const start = startOfWeek(at);
    return { from: start.toISOString(), to: at.toISOString(), fromDay: dayKey(start), toDay: dayKey(at) };
  }
  if (period === 'year') {
    const start = new Date(at.getFullYear(), 0, 1, 0, 0, 0, 0);
    return { from: start.toISOString(), to: at.toISOString(), fromDay: dayKey(start), toDay: dayKey(at) };
  }
  const start = startOfMonth(at);
  return { from: start.toISOString(), to: at.toISOString(), fromDay: dayKey(start), toDay: dayKey(at) };
}

/**
 * One goal's progress from the aggregate totals it measures. `minutes` uses
 * active time only; `days` counts qualifying days; `pages` sums page visits.
 */
function goalValue(metric, totals = {}) {
  if (metric === 'minutes') return Math.round((Number(totals.activeMs) || 0) / MINUTE_MS);
  if (metric === 'hours') return hours(totals.activeMs);
  if (metric === 'pages') return Number(totals.pagesRead) || 0;
  if (metric === 'sessions') return Number(totals.sessions) || 0;
  if (metric === 'days') return Number(totals.activeDays) || 0;
  return 0;
}

function goalProgress(goal = {}, totals = {}) {
  const target = Number(goal.target) || 0;
  const value = goalValue(goal.metric, totals);
  return {
    ...goal,
    value,
    percent: target > 0 ? Math.min(1, Math.round((value / target) * 10000) / 10000) : 0,
    met: target > 0 && value >= target
  };
}

function sanitizeGoal(input = {}) {
  const scopes = ['global', 'subject', 'book'];
  const metrics = ['minutes', 'hours', 'pages', 'sessions', 'days'];
  const periods = ['day', 'week', 'month', 'year'];
  const scope = scopes.includes(input.scope) ? input.scope : 'global';
  const metric = metrics.includes(input.metric) ? input.metric : 'minutes';
  const period = periods.includes(input.period) ? input.period : 'month';
  const target = clampNumber(input.target, 0, 1000000, 0);
  return {
    scope,
    subject: scope === 'subject' ? String(input.subject || '').trim() || null : null,
    bookId: scope === 'book' && input.bookId != null ? Math.trunc(Number(input.bookId)) : null,
    metric,
    period,
    target,
    startsOn: /^\d{4}-\d{2}-\d{2}$/.test(String(input.startsOn || '')) ? input.startsOn : dayKey(),
    active: input.active === false ? 0 : 1
  };
}

module.exports = {
  MINUTE_MS,
  HOUR_MS,
  DAY_MS,
  STATUSES,
  DEFAULT_SETTINGS,
  SETTING_BOUNDS,
  MILESTONES,
  clampNumber,
  normalizePage,
  dayKey,
  parseDayKey,
  addDays,
  daysBetween,
  classifyGap,
  progressPercent,
  progressPage,
  deriveStatus,
  computeStreak,
  isoWeekKey,
  startOfWeek,
  startOfMonth,
  periodRange,
  rangeDayCount,
  hours,
  readingSpeed,
  skippedPages,
  normalizeSettings,
  milestonesCrossed,
  goalPeriodRange,
  goalValue,
  goalProgress,
  sanitizeGoal
};
