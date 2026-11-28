'use strict';

// Feature 39 — Visual Reading Analytics & Content Heatmaps.
//
// Local-first, aggregate-only analytics over the kernel-owned bi_reading_events
// table. There is deliberately no network, upload or export path in this module:
// reading history never leaves the machine. Duration is reported strictly as
// "time spent" and is never converted into mastery, understanding or a score.
//
// Integration note: this module reads the shared kernel tables (bi_reading_events,
// bi_structure_nodes, bi_documents, bi_book_dna) through the shared store. It owns
// no schema of its own and does not duplicate the existing main/reading subsystem.

const C = require('./contracts');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 365;
const MAX_WINDOW_DAYS = 3650;
const MAX_EVENTS = 20000;      // hard ceiling on any raw event scan
const MAX_ROWS = 500;          // hard ceiling on aggregate result sets
const MAX_CALENDAR_DAYS = 370;
const MAX_DURATION_MS = 6 * 60 * 60 * 1000; // renderer cannot invent a week of reading
const MAX_CONCEPT_KEY = 200;
const MAX_SOURCE = 64;
const MAX_SUBJECT_LEN = 80;
const MAX_SUBJECTS_PER_BOOK = 20;
const DEFAULT_RETENTION_DAYS = 365;
const WIDE_FROM = '1970-01-01T00:00:00.000Z';

// Renderer input is untrusted: only these event types are accepted. Anything
// outside the whitelist is a no-op, so a stale or hostile renderer cannot fill
// the event table with junk.
const EVENT_TYPES = Object.freeze([
  'open', 'close', 'page', 'chapter', 'concept', 'revisit', 'search',
  'subject', 'highlight', 'note', 'complete', 'completed', 'finish', 'finished'
]);
const EVENT_TYPE_SET = new Set(EVENT_TYPES);

const COMPLETION_TYPES = new Set(['complete', 'completed', 'finish', 'finished']);

const HEAT_STOPS = Object.freeze([
  { at: 0, c: [30, 58, 95] },
  { at: 0.33, c: [47, 158, 143] },
  { at: 0.66, c: [242, 193, 78] },
  { at: 1, c: [224, 83, 61] }
]);

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

function parseDate(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

function startOfUtcDay(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** UTC day key for an ISO timestamp. Invalid input yields ''. */
function bucketDay(iso) {
  if (iso == null || iso === '') return '';
  const d = parseDate(iso);
  return d ? isoDay(d.getTime()) : '';
}

/** A colour ramp for a normalised 0..1 heat value. Pure and JSON-serialisable. */
function heatColor(value) {
  const n = Number(value);
  const intensity = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
  let lo = HEAT_STOPS[0];
  let hi = HEAT_STOPS[HEAT_STOPS.length - 1];
  for (let i = 0; i < HEAT_STOPS.length - 1; i += 1) {
    if (intensity >= HEAT_STOPS[i].at && intensity <= HEAT_STOPS[i + 1].at) {
      lo = HEAT_STOPS[i];
      hi = HEAT_STOPS[i + 1];
      break;
    }
  }
  const span = hi.at - lo.at || 1;
  const t = (intensity - lo.at) / span;
  const rgb = lo.c.map((channel, i) => Math.round(channel + (hi.c[i] - channel) * t));
  const hex = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  return { intensity: round3(intensity), rgb, hex, css: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})` };
}

/** Dense day-by-day calendar from bounded events. Every day in the range gets a row. */
function buildCalendar(events, from, to) {
  const list = Array.isArray(events) ? events : [];
  let startD = parseDate(from);
  let endD = parseDate(to);

  // Pure fallback: derive the window from the supplied events, never from the clock.
  if (!startD || !endD) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const ev of list) {
      const t = Date.parse(ev && (ev.occurredAt || ev.occurred_at || ev.at));
      if (Number.isFinite(t)) {
        if (t < lo) lo = t;
        if (t > hi) hi = t;
      }
    }
    if (!startD && Number.isFinite(lo)) startD = new Date(lo);
    if (!endD && Number.isFinite(hi)) endD = new Date(hi);
  }
  if (!startD || !endD) return { days: [], from: null, to: null, total: 0, max: 0 };

  let start = startOfUtcDay(startD.getTime());
  const end = startOfUtcDay(endD.getTime());
  if (start > end) start = end;
  let span = Math.round((end - start) / DAY_MS) + 1;
  if (span > MAX_CALENDAR_DAYS) {
    start = end - (MAX_CALENDAR_DAYS - 1) * DAY_MS;
    span = MAX_CALENDAR_DAYS;
  }

  const counts = new Map();
  for (const ev of list) {
    const day = bucketDay(ev && (ev.occurredAt || ev.occurred_at || ev.at));
    if (day) counts.set(day, (counts.get(day) || 0) + 1);
  }

  const days = [];
  let max = 0;
  for (let i = 0; i < span; i += 1) {
    const date = isoDay(start + i * DAY_MS);
    const count = counts.get(date) || 0;
    if (count > max) max = count;
    days.push({ date, count, intensity: 0 });
  }
  for (const day of days) day.intensity = max > 0 ? round3(day.count / max) : 0;
  const total = days.reduce((sum, day) => sum + day.count, 0);
  return { days, from: days[0].date, to: days[days.length - 1].date, total, max };
}

// ---------------------------------------------------------------------------
// Service-scoped helpers
// ---------------------------------------------------------------------------

function positiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function has(obj, key) {
  return obj != null && Object.prototype.hasOwnProperty.call(obj, key);
}

function cleanString(value, max) {
  if (value == null) return null;
  const s = String(value).slice(0, max).trim();
  return s || null;
}

function targetOf(row) {
  return {
    bookId: row.bookId != null ? Number(row.bookId) : (row.book_id != null ? Number(row.book_id) : null),
    nodeId: row.nodeId != null ? Number(row.nodeId) : (row.node_id != null ? Number(row.node_id) : null),
    page: row.page != null ? Number(row.page) : null
  };
}

function mapEvent(row) {
  return {
    id: row.id,
    bookId: row.book_id,
    nodeId: row.node_id == null ? null : Number(row.node_id),
    conceptKey: row.concept_key || null,
    eventType: row.event_type,
    page: row.page == null ? null : Number(row.page),
    durationMs: row.duration_ms == null ? 0 : Number(row.duration_ms),
    source: row.source,
    occurredAt: row.occurred_at
  };
}

function createAnalyticsService({ store, events = () => {} } = {}) {
  if (!store || typeof store.stmt !== 'function' || typeof store.getSetting !== 'function') {
    throw new Error('createAnalyticsService needs the shared store');
  }
  const db = store.db;
  const stmt = (sql) => store.stmt(sql);

  function nowMs() {
    const t = Date.parse(store.nowIso());
    return Number.isFinite(t) ? t : Date.now();
  }

  function emit(reason, extra = {}) {
    if (typeof events !== 'function') return;
    try {
      events(C.EVENTS.ANALYTICS, { reason, ...extra });
    } catch (_) {
      // A broken broadcaster must never break local analytics.
    }
  }

  function enabled() {
    return store.getSetting('analytics.enabled', true) !== false;
  }

  // --- bounded query plumbing -------------------------------------------------

  function resolveRange(filters = {}) {
    const to = parseDate(filters.to);
    const endMs = to ? to.getTime() : nowMs();
    const from = parseDate(filters.from);
    let startMs = from ? from.getTime() : endMs - DEFAULT_WINDOW_DAYS * DAY_MS;
    if (!Number.isFinite(startMs)) startMs = endMs - DEFAULT_WINDOW_DAYS * DAY_MS;
    if (startMs > endMs) {
      const tmp = startMs;
      startMs = endMs;
      endMs = tmp;
      // endMs is shadowed below with a let copy; recompute into local variables.
    }
    const end = Math.min(endMs, startMs + MAX_WINDOW_DAYS * DAY_MS);
    return {
      from: new Date(startMs).toISOString(),
      to: new Date(end).toISOString(),
      bookId: positiveInt(filters.bookId),
      limit: clampInt(filters.limit, 1, MAX_ROWS, MAX_ROWS)
    };
  }

  function wideRange() {
    return {
      from: WIDE_FROM,
      to: new Date(nowMs()).toISOString(),
      bookId: null,
      limit: MAX_ROWS
    };
  }

  const SQL_EVENTS = `SELECT id, book_id, node_id, concept_key, event_type, page, duration_ms, source, occurred_at
    FROM bi_reading_events
    WHERE occurred_at >= ? AND occurred_at <= ? AND (? IS NULL OR book_id = ?)
    ORDER BY occurred_at ASC, id ASC LIMIT ?`;

  function fetchEvents(range) {
    return stmt(SQL_EVENTS).all(
      range.from, range.to, range.bookId, range.bookId, MAX_EVENTS
    );
  }

  function countEvents(range) {
    const row = stmt(`SELECT COUNT(*) AS n FROM bi_reading_events
      WHERE occurred_at >= ? AND occurred_at <= ? AND (? IS NULL OR book_id = ?)`)
      .get(range.from, range.to, range.bookId, range.bookId);
    return row ? Number(row.n) || 0 : 0;
  }

  const SQL_BOOKS = `SELECT e.book_id AS bookId,
      COUNT(*) AS events,
      COALESCE(SUM(e.duration_ms), 0) AS timeSpentMs,
      COUNT(DISTINCT e.node_id) AS chapters,
      COUNT(DISTINCT e.concept_key) AS concepts,
      MAX(e.page) AS page,
      MIN(e.occurred_at) AS firstAt,
      MAX(e.occurred_at) AS lastAt,
      (SELECT x.node_id FROM bi_reading_events x
        WHERE x.book_id = e.book_id AND x.node_id IS NOT NULL
        ORDER BY x.occurred_at DESC, x.id DESC LIMIT 1) AS nodeId
    FROM bi_reading_events e
    WHERE e.occurred_at >= ? AND e.occurred_at <= ? AND (? IS NULL OR e.book_id = ?)
    GROUP BY e.book_id
    ORDER BY events DESC, lastAt DESC LIMIT ?`;

  const SQL_CHAPTERS = `SELECT e.book_id AS bookId, e.node_id AS nodeId,
      MAX(n.title) AS chapterTitle,
      MAX(n.kind) AS nodeKind,
      MAX(COALESCE(e.page, n.page_start)) AS page,
      COUNT(*) AS events,
      COALESCE(SUM(e.duration_ms), 0) AS timeSpentMs,
      COUNT(DISTINCT e.concept_key) AS concepts,
      MAX(e.occurred_at) AS lastAt
    FROM bi_reading_events e
    LEFT JOIN bi_structure_nodes n ON n.id = e.node_id
    WHERE e.occurred_at >= ? AND e.occurred_at <= ? AND (? IS NULL OR e.book_id = ?)
      AND e.node_id IS NOT NULL
    GROUP BY e.book_id, e.node_id
    ORDER BY events DESC, lastAt DESC LIMIT ?`;

  const SQL_CONCEPTS = `SELECT c.concept, c.count, c.revisits, c.books, c.lastAt,
      rep.book_id AS bookId, rep.node_id AS nodeId, rep.page AS page
    FROM (
      SELECT e.concept_key AS concept, COUNT(*) AS count,
        SUM(CASE WHEN e.event_type = 'revisit' THEN 1 ELSE 0 END) AS revisits,
        COUNT(DISTINCT e.book_id) AS books,
        MAX(e.occurred_at) AS lastAt,
        MIN(e.id) AS repId
      FROM bi_reading_events e
      WHERE e.occurred_at >= ? AND e.occurred_at <= ? AND (? IS NULL OR e.book_id = ?)
        AND e.concept_key IS NOT NULL
      GROUP BY e.concept_key
      ORDER BY revisits DESC, count DESC LIMIT ?
    ) c
    LEFT JOIN bi_reading_events rep ON rep.id = c.repId
    ORDER BY c.revisits DESC, c.count DESC LIMIT ?`;

  const SQL_CELLS = `SELECT e.book_id AS bookId, e.page AS page,
      COUNT(*) AS count, MAX(e.node_id) AS nodeId, MAX(e.occurred_at) AS lastAt
    FROM bi_reading_events e
    WHERE e.occurred_at >= ? AND e.occurred_at <= ? AND (? IS NULL OR e.book_id = ?)
      AND e.page IS NOT NULL
    GROUP BY e.book_id, e.page
    ORDER BY count DESC, lastAt DESC LIMIT ?`;

  const SQL_UNFINISHED = `SELECT e.book_id AS bookId,
      COUNT(*) AS events,
      COALESCE(SUM(e.duration_ms), 0) AS timeSpentMs,
      MAX(e.page) AS page,
      MIN(e.occurred_at) AS firstAt,
      MAX(e.occurred_at) AS lastAt,
      SUM(CASE WHEN e.event_type IN ('complete','completed','finish','finished') THEN 1 ELSE 0 END) AS completions,
      (SELECT x.node_id FROM bi_reading_events x
        WHERE x.book_id = e.book_id AND x.node_id IS NOT NULL
        ORDER BY x.occurred_at DESC, x.id DESC LIMIT 1) AS nodeId
    FROM bi_reading_events e
    WHERE e.occurred_at >= ? AND e.occurred_at <= ? AND (? IS NULL OR e.book_id = ?)
    GROUP BY e.book_id
    HAVING completions = 0
    ORDER BY lastAt DESC LIMIT ?`;

  function bookStats(range) {
    return stmt(SQL_BOOKS).all(
      range.from, range.to, range.bookId, range.bookId, range.limit
    );
  }

  function chapterStats(range) {
    return stmt(SQL_CHAPTERS).all(
      range.from, range.to, range.bookId, range.bookId, range.limit
    );
  }

  function conceptStats(range) {
    return stmt(SQL_CONCEPTS).all(
      range.from, range.to, range.bookId, range.bookId, range.limit, range.limit
    );
  }

  function pageCells(range) {
    return stmt(SQL_CELLS).all(
      range.from, range.to, range.bookId, range.bookId, range.limit
    );
  }

  function unfinishedRows(range) {
    return stmt(SQL_UNFINISHED).all(
      range.from, range.to, range.bookId, range.bookId, range.limit
    );
  }

  // Bounded document lookup used for titles and subject mapping. Never reads
  // an unbounded table: both sides carry a hard LIMIT.
  function documentsMap() {
    let docs = [];
    let dna = [];
    try {
      docs = stmt('SELECT id, book_id, metadata_json FROM bi_documents LIMIT ?').all(MAX_ROWS);
    } catch (_) { /* kernel tables are guaranteed; stay defensive */ }
    try {
      dna = stmt('SELECT document_id, extracted_json FROM bi_book_dna LIMIT ?').all(MAX_ROWS);
    } catch (_) { /* optional table */ }

    const dnaByDoc = new Map();
    for (const row of dna) dnaByDoc.set(Number(row.document_id), C.json(row.extracted_json, {}));
    const byBook = new Map();
    for (const row of docs) {
      const bookId = Number(row.book_id);
      const metadata = C.json(row.metadata_json, {});
      const extracted = dnaByDoc.get(Number(row.id)) || {};
      byBook.set(bookId, { title: metadata.title || metadata.name || null, metadata, subjects: collectSubjects(metadata, extracted) });
    }
    return byBook;
  }

  function collectSubjects(metadata, extracted) {
    const found = [];
    const push = (value) => {
      if (Array.isArray(value)) {
        for (const item of value) push(item);
        return;
      }
      if (typeof value !== 'string') return;
      const s = value.replace(/\s+/g, ' ').trim().slice(0, MAX_SUBJECT_LEN);
      if (s) found.push(s);
    };
    if (metadata && typeof metadata === 'object') {
      push(metadata.subject);
      push(metadata.subjects);
      push(metadata.keywords);
      push(metadata.tags);
    }
    if (extracted && typeof extracted === 'object') {
      push(extracted.subject);
      push(extracted.subjects);
      push(extracted.topics);
      push(extracted.keywords);
    }
    const seen = new Set();
    const result = [];
    for (const name of found) {
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(name);
      }
    }
    return result.slice(0, MAX_SUBJECTS_PER_BOOK);
  }

  function subjectStats(events, docs) {
    const map = new Map();
    for (const ev of events) {
      let names = (docs.get(ev.bookId) && docs.get(ev.bookId).subjects) || [];
      const key = ev.conceptKey || '';
      if (ev.eventType === 'subject' && key) {
        names = [key.replace(/^subject:\s*/i, ''), ...names];
      } else if (/^subject:/i.test(key)) {
        names = [key.replace(/^subject:\s*/i, ''), ...names];
      }
      if (!names.length) continue;
      for (const name of names) {
        const k = name.toLowerCase();
        let rec = map.get(k);
        if (!rec) {
          rec = { name, count: 0, books: new Set(), target: targetOf(ev), lastAt: '' };
          map.set(k, rec);
        }
        rec.count += 1;
        rec.books.add(ev.bookId);
        if ((ev.occurredAt || '') >= rec.lastAt) {
          rec.lastAt = ev.occurredAt || '';
          rec.target = targetOf(ev);
        }
      }
    }
    const sorted = [...map.values()]
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, MAX_ROWS);
    const max = sorted.length ? sorted[0].count : 0;
    return sorted.map((rec) => ({
      name: rec.name,
      count: rec.count,
      books: rec.books.size,
      bookIds: [...rec.books],
      intensity: max > 0 ? round3(rec.count / max) : 0,
      target: rec.target
    }));
  }

  function activity(events) {
    const hours = new Array(24).fill(0);
    const weekdays = new Array(7).fill(0);
    for (const ev of events) {
      const t = Date.parse(ev.occurredAt);
      if (!Number.isFinite(t)) continue;
      const d = new Date(t);
      hours[d.getUTCHours()] += 1;
      weekdays[d.getUTCDay()] += 1;
    }
    return {
      byHour: hours.map((count, hour) => ({ hour, count })),
      byWeekday: weekdays.map((count, day) => ({ day, count }))
    };
  }

  function timeline(events) {
    const buckets = new Map();
    for (const ev of events) {
      const day = bucketDay(ev.occurredAt);
      if (!day) continue;
      let rec = buckets.get(day);
      if (!rec) {
        rec = { count: 0, target: targetOf(ev), lastAt: '', concept: null };
        buckets.set(day, rec);
      }
      rec.count += 1;
      if ((ev.occurredAt || '') >= rec.lastAt) {
        rec.lastAt = ev.occurredAt || '';
        rec.target = targetOf(ev);
        rec.concept = ev.conceptKey || rec.concept;
      }
    }
    const points = [...buckets.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([t, rec]) => ({ t, count: rec.count, label: t, topConcept: rec.concept, target: rec.target }));
    return { points };
  }

  function patterns(concepts, subjects) {
    const out = [];
    for (const c of concepts) {
      if (c.books > 1) {
        out.push({ kind: 'cross-book', concept: c.concept, books: c.books, count: c.count, target: c.target });
      }
      if (c.revisits > 0) {
        out.push({ kind: 'revisit', concept: c.concept, revisits: c.revisits, count: c.count, target: c.target });
      }
    }
    for (const s of subjects.slice(0, 10)) {
      out.push({ kind: 'subject-focus', subject: s.name, count: s.count, target: s.target });
    }
    return out.slice(0, MAX_ROWS);
  }

  function decoratedBooks(rows, docs, range) {
    return rows.map((row) => {
      const doc = docs.get(Number(row.bookId));
      const pageCount = doc && Number(doc.metadata && (doc.metadata.pageCount || doc.metadata.page_count));
      const page = row.page == null ? null : Number(row.page);
      return {
        bookId: Number(row.bookId),
        nodeId: row.nodeId == null ? null : Number(row.nodeId),
        page,
        title: doc ? doc.title : null,
        events: Number(row.events) || 0,
        timeSpentMs: Number(row.timeSpentMs) || 0,
        timeSpentLabel: 'time spent',
        chapters: Number(row.chapters) || 0,
        concepts: Number(row.concepts) || 0,
        firstAt: row.firstAt || null,
        lastAt: row.lastAt || null,
        progressPercent: Number.isFinite(pageCount) && pageCount > 0 && page
          ? Math.min(100, Math.round((page / pageCount) * 100))
          : null,
        window: { from: range.from, to: range.to },
        target: targetOf(row)
      };
    });
  }

  function decoratedChapters(rows) {
    return rows.map((row) => ({
      bookId: Number(row.bookId),
      nodeId: Number(row.nodeId),
      page: row.page == null ? null : Number(row.page),
      chapter: row.chapterTitle || null,
      title: row.chapterTitle || null,
      kind: row.nodeKind || null,
      events: Number(row.events) || 0,
      timeSpentMs: Number(row.timeSpentMs) || 0,
      timeSpentLabel: 'time spent',
      concepts: Number(row.concepts) || 0,
      lastAt: row.lastAt || null,
      target: targetOf(row)
    }));
  }

  function decoratedConcepts(rows) {
    return rows.map((row) => ({
      concept: row.concept,
      count: Number(row.count) || 0,
      revisits: Number(row.revisits) || 0,
      books: Number(row.books) || 0,
      lastAt: row.lastAt || null,
      target: targetOf(row)
    }));
  }

  function emptyOverview() {
    return {
      enabled: false,
      window: { from: null, to: null },
      totals: { events: 0, sampled: 0, books: 0, chapters: 0, concepts: 0, subjects: 0, timeSpentMs: 0 },
      timeSpentLabel: 'time spent',
      disclaimer: 'Duration measures time spent only; it is not evidence of understanding or mastery.',
      history: { firstAt: null, lastAt: null, events: 0 },
      byBook: [], books: [], byChapter: [], chapters: [],
      subjects: [], revisited: [], patterns: [],
      activity: { byHour: [], byWeekday: [] },
      timeline: { points: [] },
      unfinished: [], unfinishedCount: 0
    };
  }

  function emptyHeatmap() {
    return {
      enabled: false,
      window: { from: null, to: null },
      calendar: { days: [], from: null, to: null, total: 0, max: 0 },
      days: [], subjects: [], cells: [], books: [], chapters: [],
      timeline: { points: [] }, points: [],
      timeSpentLabel: 'time spent'
    };
  }

  // --- public methods ---------------------------------------------------------

  /** Cheap, validated, single-insert write. No-op when analytics is disabled. */
  function record(input = {}) {
    if (!enabled()) return { recorded: false, reason: 'disabled' };
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { recorded: false, reason: 'invalid' };
    }
    const bookId = positiveInt(input.bookId);
    if (!bookId) return { recorded: false, reason: 'invalid_book' };

    const rawType = input.eventType == null || input.eventType === '' ? 'open' : String(input.eventType);
    if (!EVENT_TYPE_SET.has(rawType)) return { recorded: false, reason: 'invalid_event_type' };

    const rawDuration = Number(input.durationMs);
    const durationMs = Number.isFinite(rawDuration) && rawDuration > 0
      ? Math.min(MAX_DURATION_MS, Math.floor(rawDuration))
      : 0;
    const rawPage = Number(input.page);
    const page = Number.isFinite(rawPage) && rawPage >= 0 ? Math.floor(rawPage) : null;
    const rawNode = positiveInt(input.nodeId);
    const occurredDate = parseDate(input.occurredAt);
    const skew = occurredDate ? nowMs() + 5 * 60 * 1000 : -Infinity;
    const occurredAt = occurredDate && occurredDate.getTime() <= skew
      ? occurredDate.toISOString()
      : new Date(nowMs()).toISOString();

    // One INSERT into the kernel-owned table via the store's cached statement.
    // No read-before-write, no enrichment, no network.
    store.logEvent({
      bookId,
      nodeId: rawNode,
      conceptKey: cleanString(input.conceptKey, MAX_CONCEPT_KEY),
      eventType: rawType,
      page,
      durationMs,
      source: cleanString(input.source, MAX_SOURCE) || 'local',
      occurredAt
    });
    return { recorded: true, eventType: rawType, durationMs, timeSpentLabel: 'time spent' };
  }

  /** Aggregate overview: progress, subjects, concepts, activity and exploration patterns. */
  function overview(filters = {}) {
    if (!enabled()) return emptyOverview();
    const range = resolveRange(filters);
    const events = fetchEvents(range);
    const docs = documentsMap();
    const books = decoratedBooks(bookStats(range), docs, range);
    const chapters = decoratedChapters(chapterStats(range));
    const concepts = decoratedConcepts(conceptStats(range));
    const subjects = subjectStats(events, docs);
    const unfinished = unfinishedRows(range).map((row) => {
      const target = targetOf(row);
      return {
        ...target,
        title: docs.get(Number(row.bookId)) ? docs.get(Number(row.bookId)).title : null,
        events: Number(row.events) || 0,
        timeSpentMs: Number(row.timeSpentMs) || 0,
        firstAt: row.firstAt || null,
        lastAt: row.lastAt || null,
        target
      };
    });
    const tl = timeline(events);
    const timeSpentMs = events.reduce((sum, ev) => sum + (ev.durationMs || 0), 0);
    return {
      enabled: true,
      window: { from: range.from, to: range.to },
      totals: {
        events: countEvents(range),
        sampled: events.length,
        books: books.length,
        chapters: chapters.length,
        concepts: concepts.length,
        subjects: subjects.length,
        timeSpentMs
      },
      timeSpentLabel: 'time spent',
      disclaimer: 'Duration measures time spent only; it is not evidence of understanding or mastery.',
      history: {
        firstAt: events.length ? events[0].occurredAt : null,
        lastAt: events.length ? events[events.length - 1].occurredAt : null,
        events: countEvents(range)
      },
      byBook: books,
      books,
      byChapter: chapters,
      chapters,
      subjects,
      revisited: concepts,
      patterns: patterns(concepts, subjects),
      activity: activity(events),
      timeline: tl,
      unfinished,
      unfinishedCount: unfinished.length
    };
  }

  /** Visualisation bundle: calendar, subject heatmap, maps and activity timeline. */
  function heatmap(filters = {}) {
    if (!enabled()) return emptyHeatmap();
    const range = resolveRange(filters);
    const events = fetchEvents(range);
    const docs = documentsMap();
    const calendar = buildCalendar(events, range.from, range.to);
    const subjects = subjectStats(events, docs);
    const cells = pageCells(range).map((row) => ({
      ...targetOf(row),
      count: Number(row.count) || 0,
      lastAt: row.lastAt || null
    }));
    const books = decoratedBooks(bookStats(range), docs, range);
    const chapters = decoratedChapters(chapterStats(range));
    const tl = timeline(events);
    return {
      enabled: true,
      window: { from: range.from, to: range.to },
      calendar,
      days: calendar.days,
      subjects,
      cells,
      books,
      chapters,
      timeline: tl,
      points: tl.points,
      timeSpentLabel: 'time spent'
    };
  }

  /** Local-only reading history for one book. Never broadcast or exported. */
  function journey(bookId) {
    const id = positiveInt(bookId);
    if (!enabled() || !id) return { bookId: id, steps: [], events: [], count: 0, enabled: enabled() };
    const range = resolveRange({ bookId: id, limit: MAX_ROWS });
    const rows = stmt(`SELECT e.*, n.title AS chapterTitle
      FROM bi_reading_events e
      LEFT JOIN bi_structure_nodes n ON n.id = e.node_id
      WHERE e.book_id = ? AND e.occurred_at >= ? AND e.occurred_at <= ?
      ORDER BY e.occurred_at ASC, e.id ASC LIMIT ?`)
      .all(id, range.from, range.to, range.limit);
    const steps = rows.map((row) => ({
      at: row.occurred_at,
      bookId: Number(row.book_id),
      nodeId: row.node_id == null ? null : Number(row.node_id),
      chapter: row.chapterTitle || null,
      concept: row.concept_key || null,
      type: row.event_type,
      timeSpentMs: row.duration_ms == null ? 0 : Number(row.duration_ms),
      page: row.page == null ? null : Number(row.page),
      target: targetOf(row)
    }));
    return {
      bookId: id,
      steps,
      events: rows.map(mapEvent),
      count: steps.length,
      enabled: true,
      timeSpentLabel: 'time spent'
    };
  }

  /** Whitelisted configuration. Can disable analytics and/or purge local events. */
  function configure(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new TypeError('analytics.configure needs an object');
    }
    let isEnabled = enabled();
    if (has(patch, 'enabled')) {
      if (typeof patch.enabled !== 'boolean') throw new TypeError('analytics.enabled must be a boolean');
      isEnabled = patch.enabled;
      store.setSetting('analytics.enabled', isEnabled);
    }
    if (has(patch, 'retentionDays')) {
      const days = clampInt(patch.retentionDays, 1, 3650, null);
      if (days == null) throw new TypeError('analytics.retentionDays must be an integer between 1 and 3650');
      store.setSetting('analytics.retentionDays', days);
    }
    if (has(patch, 'purgeOnDisable')) {
      if (typeof patch.purgeOnDisable !== 'boolean') {
        throw new TypeError('analytics.purgeOnDisable must be a boolean');
      }
      store.setSetting('analytics.purgeOnDisable', patch.purgeOnDisable);
    }

    const purgeOnDisable = store.getSetting('analytics.purgeOnDisable', false) === true;
    let purged = 0;
    if (patch.purge === true || (isEnabled === false && purgeOnDisable)) {
      const row = stmt('SELECT COUNT(*) AS n FROM bi_reading_events').get();
      purged = row ? Number(row.n) || 0 : 0;
      if (purged) stmt('DELETE FROM bi_reading_events').run();
    }

    const config = {
      enabled: isEnabled,
      localOnly: true,
      uploadEnabled: false,
      retentionDays: store.getSetting('analytics.retentionDays', DEFAULT_RETENTION_DAYS),
      purgeOnDisable,
      purged
    };
    emit('configure', { enabled: config.enabled, purged });
    return config;
  }

  /** Books with activity but no completion event, bounded and local-only. */
  function unfinished() {
    if (!enabled()) return { books: [], count: 0, enabled: false, timeSpentLabel: 'time spent' };
    const range = wideRange();
    const docs = documentsMap();
    const books = unfinishedRows(range).map((row) => {
      const doc = docs.get(Number(row.bookId));
      const pageCount = doc && Number(doc.metadata && (doc.metadata.pageCount || doc.metadata.page_count));
      const page = row.page == null ? null : Number(row.page);
      const target = targetOf(row);
      return {
        ...target,
        title: doc ? doc.title : null,
        events: Number(row.events) || 0,
        timeSpentMs: Number(row.timeSpentMs) || 0,
        timeSpentLabel: 'time spent',
        firstAt: row.firstAt || null,
        lastAt: row.lastAt || null,
        progressPercent: Number.isFinite(pageCount) && pageCount > 0 && page
          ? Math.min(100, Math.round((page / pageCount) * 100))
          : null,
        target
      };
    });
    return { books, count: books.length, enabled: true, timeSpentLabel: 'time spent' };
  }

  /** Most explored subjects and their share of bounded activity. */
  function subjectDistribution() {
    if (!enabled()) return { subjects: [], distribution: {}, count: 0, enabled: false };
    const range = resolveRange({});
    const docs = documentsMap();
    const subjects = subjectStats(fetchEvents(range), docs);
    return {
      subjects,
      distribution: Object.fromEntries(subjects.map((s) => [s.name, s.count])),
      count: subjects.length,
      window: { from: range.from, to: range.to },
      enabled: true
    };
  }

  return {
    name: 'analytics',
    db,
    record,
    overview,
    heatmap,
    journey,
    configure,
    unfinished,
    subjectDistribution
  };
}

module.exports = {
  createAnalyticsService,
  bucketDay,
  buildCalendar,
  heatColor,
  EVENT_TYPES
};
