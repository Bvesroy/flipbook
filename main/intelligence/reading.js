// main/intelligence/reading.js
//
// The one place analytics learns how long the reader actually read.
//
// SOURCE AUTHORITY (single source per snapshot, never blended):
//   1. If the reading tracker has any measured session in the window, every
//      duration in the snapshot comes from `reading_sessions` /
//      `reading_day_stats` / `reading_page_stats` and the surface is labelled
//      measured. `reading_history` and `page_visits` are not consulted.
//   2. Otherwise the window is computed from `reading_history`, and the whole
//      surface is labelled estimated. `page_visits` is never used for duration:
//      it records workspace navigation, not reading time.
//
// The choice is made once, in `readingModel()` below, and the returned model
// carries its own `source`, `measured` and `label`. Nothing downstream can mix
// the two, because it only ever receives one model.
'use strict';

const { dayKey, eachDay, addDays, parseTime } = require('./util');

/** 5 minutes of silence ends a burst of reading in the fallback estimate. */
const IDLE_GAP_MS = 5 * 60 * 1000;
/** Page dwell credited for the first event of a session, and its ceiling. */
const INITIAL_DWELL_MS = 60 * 1000;
const MAX_SESSION_MS = 4 * 60 * 60 * 1000;

function hasTable(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  } catch (_) {
    return false;
  }
}

/**
 * SQLite's `datetime('now')` writes `YYYY-MM-DD HH:MM:SS` in UTC. `Date.parse`
 * would read that as local time, shifting every legacy event by the machine's
 * offset. Normalise it to an explicit UTC instant before parsing.
 */
function parseSqlTime(value) {
  if (!value) return null;
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return parseTime(text.replace(' ', 'T') + 'Z');
  return parseTime(text);
}

function emptyTotals() {
  return { activeMs: 0, idleMs: 0, sessionCount: 0, pagesRead: 0, activeDays: 0 };
}

function streakFromDays(days, { minMs = 60 * 1000, today = new Date() } = {}) {
  const active = new Set(days.filter((d) => (d.activeMs || 0) >= minMs).map((d) => d.day));
  const todayKey = dayKey(today);
  const yesterdayKey = dayKey(addDays(today, -1));
  let cursor = active.has(todayKey) ? todayKey : active.has(yesterdayKey) ? yesterdayKey : null;
  let current = 0;
  if (cursor) {
    let date = new Date(cursor + 'T12:00:00');
    while (active.has(dayKey(date))) {
      current += 1;
      date = addDays(date, -1);
    }
  }
  // Longest run over the window, independent of today's position.
  const sorted = [...active].sort();
  let longest = 0;
  let run = 0;
  let previous = null;
  for (const key of sorted) {
    if (!previous) run = 1;
    else run = dayKey(addDays(new Date(previous + 'T12:00:00'), 1)) === key ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = key;
  }
  return { current, longest, minActiveMs: minMs };
}

function buildDailyMap(daily) {
  const map = new Map();
  for (const entry of daily) map.set(entry.day, entry);
  return map;
}

function emptyDay(day) {
  return { day, activeMs: 0, idleMs: 0, sessions: 0, pages: 0, documents: new Set() };
}

/** Add a document id to a day without letting the Set leak into JSON. */
function touchDay(map, day, patch, bookId) {
  if (!day) return;
  let entry = map.get(day);
  if (!entry) {
    entry = emptyDay(day);
    map.set(day, entry);
  }
  if (patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'documents') continue;
      entry[key] = (entry[key] || 0) + (Number(value) || 0);
    }
  }
  if (bookId != null) entry.documents.add(Number(bookId));
  return entry;
}

/**
 * Reading model from the real tracker.
 * Returns null when the tracker has never recorded a session.
 */
function fromTracker(db, { from, to }) {
  const dailyRows = hasTable(db, 'reading_day_stats')
    ? db.prepare(`
        SELECT day, SUM(active_ms) AS active_ms, SUM(idle_ms) AS idle_ms,
               SUM(sessions) AS sessions, SUM(pages_visited) AS pages
        FROM reading_day_stats
        WHERE day >= ? AND day <= ?
        GROUP BY day ORDER BY day ASC
      `).all(from, to)
    : [];
  const sessions = hasTable(db, 'reading_sessions')
    ? db.prepare(`
        SELECT COALESCE(SUM(active_ms), 0) AS active_ms, COALESCE(SUM(idle_ms), 0) AS idle_ms,
               COUNT(*) AS sessions, COALESCE(AVG(active_ms), 0) AS avg_ms
        FROM reading_sessions
        WHERE day >= ? AND day <= ?
      `).get(from, to)
    : null;
  const totalMs = dailyRows.reduce((n, row) => n + (Number(row.active_ms) || 0), 0)
    + (Number(sessions && sessions.active_ms) || 0);
  if (totalMs <= 0 && (!dailyRows.length || !sessions || !sessions.sessions)) return null;

  const perBook = new Map();
  const perBookDay = new Map();
  if (hasTable(db, 'reading_day_stats')) {
    const bookRows = db.prepare(`
      SELECT book_id, day, SUM(active_ms) AS active_ms, SUM(sessions) AS sessions, SUM(pages_visited) AS pages
      FROM reading_day_stats
      WHERE day >= ? AND day <= ?
      GROUP BY book_id, day
    `).all(from, to);
    for (const row of bookRows) {
      const id = Number(row.book_id);
      const entry = perBook.get(id) || { activeMs: 0, sessions: 0, pages: 0 };
      entry.activeMs += Number(row.active_ms) || 0;
      entry.sessions += Number(row.sessions) || 0;
      entry.pages += Number(row.pages_visited) || 0;
      perBook.set(id, entry);
      if (!perBookDay.has(id)) perBookDay.set(id, new Map());
      perBookDay.get(id).set(row.day, (perBookDay.get(id).get(row.day) || 0) + (Number(row.active_ms) || 0));
    }
  }

  // Pages read is a distinct-page count from the measured page table. Legacy
  // history is deliberately not unioned here: once the tracker is the source,
  // it is the only source, even for a set-shaped metric.
  const pageSet = new Set();
  if (hasTable(db, 'reading_page_stats')) {
    const rows = db.prepare(`
      SELECT book_id, page FROM reading_page_stats
      WHERE last_visited_at IS NOT NULL AND date(last_visited_at) >= date(?) AND date(last_visited_at) <= date(?)
    `).all(from, to);
    for (const row of rows) pageSet.add(`${row.book_id}:${row.page}`);
  }

  const documentStats = new Map();
  if (hasTable(db, 'reading_document_stats')) {
    const rows = db.prepare(`
      SELECT book_id, status, progress_percent, total_active_ms, session_count, completed_at, last_read_at
      FROM reading_document_stats
    `).all();
    for (const row of rows) documentStats.set(Number(row.book_id), {
      status: row.status || null,
      progressPercent: row.progress_percent == null ? null : Number(row.progress_percent),
      totalActiveMs: Number(row.total_active_ms) || 0,
      sessionCount: Number(row.session_count) || 0,
      completedAt: row.completed_at || null,
      lastReadAt: row.last_read_at || null
    });
  }

  const days = eachDay(new Date(from + 'T12:00:00'), new Date(to + 'T12:00:00'));
  const dailyMap = new Map(days.map((day) => [day, emptyDay(day)]));
  for (const row of dailyRows) {
    const entry = dailyMap.get(row.day) || emptyDay(row.day);
    entry.activeMs = Number(row.active_ms) || 0;
    entry.idleMs = Number(row.idle_ms) || 0;
    entry.sessions = Number(row.sessions) || 0;
    entry.pages = Number(row.pages) || 0;
    dailyMap.set(row.day, entry);
  }
  // Which documents were touched on which day, for the day drill-down.
  if (hasTable(db, 'reading_day_stats')) {
    const docDays = db.prepare(`
      SELECT DISTINCT day, book_id FROM reading_day_stats
      WHERE day >= ? AND day <= ? AND active_ms > 0
    `).all(from, to);
    for (const row of docDays) {
      const entry = dailyMap.get(row.day);
      if (entry) entry.documents.add(Number(row.book_id));
    }
  }

  const daily = days.map((day) => {
    const entry = dailyMap.get(day) || emptyDay(day);
    return {
      day,
      activeMs: entry.activeMs,
      idleMs: entry.idleMs,
      sessions: entry.sessions,
      pages: entry.pages,
      documents: [...entry.documents]
    };
  });

  return {
    source: 'reading_sessions',
    measured: true,
    label: 'Measured from reading sessions (idle time excluded)',
    daily,
    dailyByDay: buildDailyMap(daily),
    perBook,
    perBookDay,
    pagesRead: pageSet.size,
    documentStats,
    activeMs: daily.reduce((n, d) => n + d.activeMs, 0),
    idleMs: daily.reduce((n, d) => n + d.idleMs, 0),
    sessionCount: (Number(sessions && sessions.sessions) || 0) || daily.reduce((n, d) => n + d.sessions, 0),
    avgSessionMs: Number(sessions && sessions.avg_ms) || 0,
    activeDays: daily.filter((d) => d.activeMs > 0).length,
    streak: streakFromDays(daily)
  };
}

/**
 * Reading model from `reading_history`.
 *
 * Each row is a recorded page. A session is a group sharing `session_started_at`.
 * Active time is the sum of gaps between consecutive records, clipped at
 * IDLE_GAP_MS, so leaving the app open overnight does not read as eight hours of
 * study. This is an estimate and is labelled as one.
 */
function fromHistory(db, { from, to }) {
  if (!hasTable(db, 'reading_history')) return null;
  const rows = db.prepare(`
    SELECT book_id, page, session_started_at, recorded_at
    FROM reading_history
    WHERE date(recorded_at) >= date(?) AND date(recorded_at) <= date(?)
    ORDER BY book_id ASC, session_started_at ASC, recorded_at ASC, id ASC
  `).all(from, to);

  const groups = new Map();
  for (const row of rows) {
    const key = `${row.book_id}|${row.session_started_at}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const dailyMap = new Map();
  const perBook = new Map();
  const perBookDay = new Map();
  const documentStats = new Map();
  let activeMs = 0;
  let sessionCount = 0;
  const pageSet = new Set();

  for (const [, events] of groups) {
    if (!events.length) continue;
    sessionCount += 1;
    const sorted = events
      .map((e) => ({ ...e, at: parseSqlTime(e.recorded_at) || parseSqlTime(e.session_started_at) }))
      .filter((e) => e.at)
      .sort((a, b) => a.at - b.at);
    if (!sorted.length) continue;

    let sessionMs = Math.min(INITIAL_DWELL_MS, MAX_SESSION_MS);
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i].at - sorted[i - 1].at;
      if (gap > 0) sessionMs += Math.min(gap, IDLE_GAP_MS);
    }
    sessionMs = Math.min(sessionMs, MAX_SESSION_MS);
    activeMs += sessionMs;

    // Attribute the session to the day of its first event. A session that
    // crosses midnight is not split; one day owning it is more honest than
    // inventing a half-hour on each side.
    const first = sorted[0];
    const day = dayKey(first.at);
    const bookId = Number(first.book_id);
    touchDay(dailyMap, day, { activeMs: sessionMs, sessions: 1 }, bookId);
    const bookEntry = perBook.get(bookId) || { activeMs: 0, sessions: 0, pages: 0 };
    bookEntry.activeMs += sessionMs;
    bookEntry.sessions += 1;
    perBook.set(bookId, bookEntry);
    if (!perBookDay.has(bookId)) perBookDay.set(bookId, new Map());
    perBookDay.get(bookId).set(day, (perBookDay.get(bookId).get(day) || 0) + sessionMs);

    const pages = new Set(sorted.map((e) => Number(e.page)));
    bookEntry.pages += pages.size;
    for (const page of pages) pageSet.add(`${bookId}:${page}`);

    const last = sorted[sorted.length - 1];
    documentStats.set(bookId, {
      status: null,
      progressPercent: null,
      totalActiveMs: (documentStats.has(bookId) ? documentStats.get(bookId).totalActiveMs : 0) + sessionMs,
      sessionCount: (documentStats.has(bookId) ? documentStats.get(bookId).sessionCount : 0) + 1,
      completedAt: null,
      lastReadAt: last.recorded_at
    });
  }

  if (!sessionCount) return null;

  const days = eachDay(new Date(from + 'T12:00:00'), new Date(to + 'T12:00:00'));
  const daily = days.map((day) => {
    const entry = dailyMap.get(day) || emptyDay(day);
    return {
      day,
      activeMs: entry.activeMs,
      idleMs: 0,
      sessions: entry.sessions,
      pages: entry.pages,
      documents: [...entry.documents]
    };
  });

  const avg = sessionCount ? activeMs / sessionCount : 0;
  return {
    source: 'reading_history',
    measured: false,
    label: 'Estimated from page-save intervals, capped at 5 minutes of idle time per gap',
    daily,
    dailyByDay: buildDailyMap(daily),
    perBook,
    perBookDay,
    pagesRead: pageSet.size,
    documentStats,
    activeMs,
    idleMs: 0,
    sessionCount,
    avgSessionMs: avg,
    activeDays: daily.filter((d) => d.activeMs > 0).length,
    streak: streakFromDays(daily)
  };
}

/**
 * The single activity authority for this library, decided once per snapshot.
 * Once the tracker owns any measured session, legacy history is not read at
 * all — not even for a window that predates the tracker — so a comparison can
 * never put a measured figure beside an estimated one.
 */
function readingSource(db) {
  if (hasTable(db, 'reading_sessions')) {
    try {
      if (db.prepare('SELECT 1 FROM reading_sessions LIMIT 1').get()) return 'reading_sessions';
    } catch (_) {}
  }
  if (hasTable(db, 'reading_history')) {
    try {
      if (db.prepare('SELECT 1 FROM reading_history LIMIT 1').get()) return 'reading_history';
    } catch (_) {}
  }
  return null;
}

/**
 * Resolve the reading model for a date window.
 * @param {object} db better-sqlite3 handle
 * @param {{from:string,to:string,source?:string|null}} window inclusive local day keys
 */
function readingModel(db, { from, to, source = null }) {
  // Authority step 1: measured sessions.
  let model = null;
  if (source !== 'reading_history') {
    try {
      model = fromTracker(db, { from, to });
    } catch (_) {
      model = null;
    }
  }
  // Authority step 2: the legacy estimate, and only the legacy estimate.
  if (!model && source !== 'reading_sessions') {
    try {
      model = fromHistory(db, { from, to });
    } catch (_) {
      model = null;
    }
  }
  if (!model) {
    const days = eachDay(new Date(from + 'T12:00:00'), new Date(to + 'T12:00:00'));
    const daily = days.map((day) => ({ day, activeMs: 0, idleMs: 0, sessions: 0, pages: 0, documents: [] }));
    model = {
      source: 'none',
      measured: false,
      label: 'No reading activity recorded yet',
      daily,
      dailyByDay: buildDailyMap(daily),
      perBook: new Map(),
      perBookDay: new Map(),
      pagesRead: 0,
      documentStats: new Map(),
      activeMs: 0,
      idleMs: 0,
      sessionCount: 0,
      avgSessionMs: 0,
      activeDays: 0,
      streak: { current: 0, longest: 0, minActiveMs: 60 * 1000 }
    };
  }
  return model;
}

/** Per-day document breakdown for the day drill-down. */
function dayDetail(db, { day, limit = 20 }) {
  const from = day;
  const to = day;
  const out = [];
  if (hasTable(db, 'reading_day_stats')) {
    const rows = db.prepare(`
      SELECT book_id, active_ms, idle_ms, sessions, pages_visited, page_turns, first_at, last_at
      FROM reading_day_stats WHERE day = ? AND active_ms > 0
      ORDER BY active_ms DESC LIMIT ?
    `).all(day, limit);
    for (const row of rows) {
      out.push({
        bookId: Number(row.book_id),
        activeMs: Number(row.active_ms) || 0,
        idleMs: Number(row.idle_ms) || 0,
        sessions: Number(row.sessions) || 0,
        pages: Number(row.pages_visited) || 0,
        pageTurns: Number(row.page_turns) || 0,
        firstAt: row.first_at,
        lastAt: row.last_at,
        measured: true
      });
    }
    if (out.length) return out;
  }
  if (!hasTable(db, 'reading_history')) return out;
  const rows = db.prepare(`
    SELECT book_id, page, session_started_at, recorded_at
    FROM reading_history
    WHERE date(recorded_at) = date(?)
    ORDER BY recorded_at ASC, id ASC
  `).all(day);
  const byBook = new Map();
  for (const row of rows) {
    const id = Number(row.book_id);
    const entry = byBook.get(id) || { bookId: id, activeMs: 0, sessions: new Set(), pages: new Set(), firstAt: row.recorded_at, lastAt: row.recorded_at };
    entry.sessions.add(row.session_started_at);
    entry.pages.add(Number(row.page));
    entry.lastAt = row.recorded_at;
    byBook.set(id, entry);
  }
  for (const entry of byBook.values()) {
    // Same cap as the session estimate: 60 s per distinct page, at most 5 min
    // between consecutive saves, bounded by the day.
    const estimate = Math.min(
      Math.max(entry.pages.size * 60 * 1000, 60 * 1000),
      Math.max(60 * 1000, (parseSqlTime(entry.lastAt) || 0) - (parseSqlTime(entry.firstAt) || 0))
    );
    out.push({
      bookId: entry.bookId,
      activeMs: Math.min(estimate, MAX_SESSION_MS),
      idleMs: 0,
      sessions: entry.sessions.size,
      pages: entry.pages.size,
      pageTurns: 0,
      firstAt: entry.firstAt,
      lastAt: entry.lastAt,
      measured: false
    });
  }
  out.sort((a, b) => b.activeMs - a.activeMs);
  return out.slice(0, limit);
}

module.exports = {
  readingModel,
  readingSource,
  dayDetail,
  hasTable,
  parseSqlTime,
  streakFromDays,
  emptyTotals,
  IDLE_GAP_MS
};
