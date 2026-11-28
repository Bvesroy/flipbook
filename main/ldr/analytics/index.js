/* ============================================================================
   Local Deep Research bridge — analytics.

   Accumulates one normalised record per finished run in the `analytics`
   collection and derives the cost / usage / latency aggregates for the
   renderer's Analytics tab. This module is deliberately a plain, synchronous,
   throw-free value factory: it returns plain values and never wraps them in a
   `{ ok, ... }` envelope — that is the service layer's job (contracts.ok/fail).
   Nothing here imports Electron, touches the DOM or opens a socket; every
   side effect goes through the injected `store`.

   Documented caveat (LDR incomplete metrics): engines and strategies do not
   always report token counts or a measurable duration. Those runs are still
   recorded, but their missing numbers are NOT invented — they are excluded
   from the relevant sums/averages and the dashboard carries an explicit
   warning so the UI never presents a partial total as a complete one.
   ========================================================================== */

'use strict';

const COLLECTION = 'analytics';

/** Persistence cap — the store also enforces a 5 MB collection ceiling. */
const MAX_RECORDS = 1000;

/** UI-facing caps: never hand the renderer an unbounded array. */
const DEFAULT_QUERY_LIMIT = 100;
const MAX_QUERY_LIMIT = 1000;
const MAX_STRATEGY_ROWS = 20;
const MAX_ENGINE_ROWS = 20;
const MAX_DAY_ROWS = 30;
const MAX_RECENT_ROWS = 25;
const MAX_SOURCES_STORED = 50;

const INCOMPLETE_WARNING =
  'Some recorded runs are missing token counts or duration data. Those values are excluded ' +
  'from the totals and averages above, so the figures shown under-report actual usage.';

const SUCCESS_STATES = new Set(['completed', 'success', 'succeeded', 'ok', 'done']);
const FAILED_STATES = new Set(['failed', 'error', 'errored']);

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                          */
/* -------------------------------------------------------------------------- */

/** Finite number or null. Blank / null / undefined / non-numeric => null. */
function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Bounded, control-char-free text. */
function text(value, max) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 200);
}

/** Round to at most 2 decimals so the UI never shows floating-point dust. */
function round(value) {
  return Math.round(value * 100) / 100;
}

/** Parse any supported time input into an epoch millisecond value or null. */
function toTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const t = Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

/** The best timestamp a record carries, for filtering and day grouping. */
function recordTimestamp(record) {
  return toTimestamp(record.endedAt || record.startedAt || record.recordedAt);
}

/** A record is incomplete when token counts or duration are not all finite. */
function isIncomplete(record) {
  return !(
    Number.isFinite(record.durationMs) &&
    Number.isFinite(record.tokens.prompt) &&
    Number.isFinite(record.tokens.completion)
  );
}

/** Safely turn a stored source entry into a compact JSON-safe descriptor. */
function cleanSource(source) {
  if (source === null || source === undefined) return null;
  if (typeof source === 'string') return text(source, 300);
  if (typeof source !== 'object') return null;
  return {
    title: text(source.title, 200),
    url: text(source.url, 500),
    source: text(source.source, 100)
  };
}

/** Normalise an arbitrary input into the shape persisted for one run. */
function normalizeRecord(entry, seq, recordedAt) {
  const src = entry && typeof entry === 'object' ? entry : {};
  const tokens = src.tokens && typeof src.tokens === 'object' ? src.tokens : {};
  const prompt = finiteNumber(tokens.prompt);
  const completion = finiteNumber(tokens.completion);

  const rawSources = Array.isArray(src.sources) ? src.sources : [];
  const sources = rawSources.slice(0, MAX_SOURCES_STORED).map(cleanSource).filter(Boolean);

  let findingsCount = 0;
  if (typeof src.findings === 'number') findingsCount = Math.max(0, Math.floor(finiteNumber(src.findings) || 0));
  else if (Array.isArray(src.findings)) findingsCount = src.findings.length;

  const errorText = src.error
    ? (typeof src.error === 'object' ? text(src.error.message, 500) : text(src.error, 500))
    : '';

  return {
    seq,
    runId: text(src.runId, 120),
    strategy: text(src.strategy, 100),
    engine: text(src.engine, 100),
    startedAt: typeof src.startedAt === 'string' ? src.startedAt : '',
    endedAt: typeof src.endedAt === 'string' ? src.endedAt : '',
    durationMs: finiteNumber(src.durationMs),
    tokens: { prompt, completion },
    sources,
    sourcesCount: rawSources.length,
    findingsCount,
    status: text(src.status, 40) || 'unknown',
    error: errorText,
    recordedAt
  };
}

/** Defensive coercion for records read back from disk (older schema tolerant). */
function coerceStored(record, index) {
  const src = record && typeof record === 'object' ? record : {};
  const tokens = src.tokens && typeof src.tokens === 'object' ? src.tokens : {};
  return {
    seq: Number.isFinite(src.seq) ? src.seq : 0,
    index,
    runId: text(src.runId, 120),
    strategy: text(src.strategy, 100),
    engine: text(src.engine, 100),
    startedAt: typeof src.startedAt === 'string' ? src.startedAt : '',
    endedAt: typeof src.endedAt === 'string' ? src.endedAt : '',
    recordedAt: typeof src.recordedAt === 'string' ? src.recordedAt : '',
    durationMs: finiteNumber(src.durationMs),
    tokens: {
      prompt: finiteNumber(tokens.prompt),
      completion: finiteNumber(tokens.completion)
    },
    sources: Array.isArray(src.sources) ? src.sources : [],
    sourcesCount: Number.isFinite(src.sourcesCount) ? src.sourcesCount : (Array.isArray(src.sources) ? src.sources.length : 0),
    findingsCount: Number.isFinite(src.findingsCount) ? src.findingsCount : 0,
    status: text(src.status, 40) || 'unknown',
    error: text(src.error, 500)
  };
}

/** Drop the internal sort helper before handing a record to the renderer. */
function publicRecord(record) {
  if (!record || typeof record !== 'object') return record;
  const { index, ...rest } = record;
  return rest;
}

/** Newest-first: explicit sequence first, then timestamp, then load order. */
function newestFirst(a, b) {
  if (a.seq !== b.seq) return b.seq - a.seq;
  const at = recordTimestamp(a) || 0;
  const bt = recordTimestamp(b) || 0;
  if (at !== bt) return bt - at;
  return (b.index || 0) - (a.index || 0);
}

/**
 * Aggregate a list of (already normalised) records. Missing token/duration
 * values are skipped, never treated as zero, so an incomplete record cannot
 * drag an average down or inflate a count.
 */
function summarize(records) {
  let successful = 0;
  let failed = 0;
  let prompt = 0;
  let completion = 0;
  let durationSum = 0;
  let durationCount = 0;
  let complete = 0;

  for (const record of records) {
    const status = String(record.status || '').toLowerCase();
    if (SUCCESS_STATES.has(status)) successful += 1;
    if (FAILED_STATES.has(status)) failed += 1;

    if (Number.isFinite(record.tokens.prompt)) prompt += record.tokens.prompt;
    if (Number.isFinite(record.tokens.completion)) completion += record.tokens.completion;
    if (Number.isFinite(record.durationMs)) {
      durationSum += record.durationMs;
      durationCount += 1;
    }
    if (!isIncomplete(record)) complete += 1;
  }

  return {
    runs: records.length,
    successful,
    failed,
    tokens: prompt + completion,
    tokenBreakdown: { prompt, completion },
    avgDurationMs: durationCount ? round(durationSum / durationCount) : 0,
    completeRecords: complete,
    incompleteRecords: records.length - complete
  };
}

/** Group records by a key function and summarize each bucket, bounded. */
function groupBy(records, keyFn, keyName, cap) {
  const buckets = new Map();
  for (const record of records) {
    const key = keyFn(record);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(record);
  }
  const rows = [];
  for (const [key, group] of buckets) {
    const stats = summarize(group);
    rows.push({ [keyName]: key, ...stats });
  }
  rows.sort((a, b) => b.runs - a.runs || String(a[keyName]).localeCompare(String(b[keyName])));
  return rows.slice(0, cap);
}

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * @param {object} options
 * @param {object} options.store        collection store with read/write/remove
 * @param {function} [options.now]      ISO timestamp source (injectable)
 */
function createAnalytics({ store, now = () => new Date().toISOString() } = {}) {
  const hasRead = Boolean(store && typeof store.read === 'function');
  const hasWrite = Boolean(store && typeof store.write === 'function');
  const hasRemove = Boolean(store && typeof store.remove === 'function');

  /** Read, coerce and order the persisted collection. Never throws. */
  function loadRecords() {
    if (!hasRead) return [];
    try {
      const raw = store.read(COLLECTION, []);
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((record) => record && typeof record === 'object')
        .map((record, index) => coerceStored(record, index))
        .sort(newestFirst);
    } catch (_) {
      return [];
    }
  }

  /** Highest sequence currently persisted, for a stable newest-first order. */
  function nextSeq(records) {
    let max = 0;
    for (const record of records) {
      if (Number.isFinite(record.seq)) max = Math.max(max, record.seq);
    }
    return max + 1;
  }

  /** Persist a full collection snapshot. Returns whether the write succeeded. */
  function persist(records) {
    if (!hasWrite) return false;
    try {
      store.write(COLLECTION, records.slice(0, MAX_RECORDS));
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Record one finished run. Returns the persisted record, or null on failure.
   * The new entry is prepended so the collection stays newest-first, and the
   * array is hard-capped at MAX_RECORDS entries.
   */
  function record(entry) {
    try {
      const existing = loadRecords();
      const timestamp = typeof now === 'function' ? now() : new Date().toISOString();
      const stored = normalizeRecord(entry, nextSeq(existing), timestamp);
      const collection = [stored, ...existing].slice(0, MAX_RECORDS);
      // Strip the transient sort helper before persisting (it is re-derived).
      const clean = collection.map(({ index, ...rest }) => rest);
      return persist(clean) ? stored : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Filter the collection and return the matching slice plus aggregates over
   * all matches (not just the returned slice). Never throws.
   */
  function query({ from, to, strategy, engine, limit } = {}) {
    try {
      const fromTs = toTimestamp(from);
      const toTs = toTimestamp(to);
      const strategyFilter = text(strategy, 100).toLowerCase();
      const engineFilter = text(engine, 100).toLowerCase();
      let max = finiteNumber(limit);
      if (max === null || max < 1) max = DEFAULT_QUERY_LIMIT;
      max = Math.min(Math.floor(max), MAX_QUERY_LIMIT);

      const all = loadRecords();
      const matches = all.filter((record) => {
        const ts = recordTimestamp(record);
        if (fromTs !== null && (ts === null || ts < fromTs)) return false;
        if (toTs !== null && (ts === null || ts > toTs)) return false;
        if (strategyFilter && String(record.strategy).toLowerCase() !== strategyFilter) return false;
        if (engineFilter && String(record.engine).toLowerCase() !== engineFilter) return false;
        return true;
      });

      return {
        total: matches.length,
        records: matches.slice(0, max).map(publicRecord),
        aggregates: summarize(matches)
      };
    } catch (_) {
      return {
        total: 0,
        records: [],
        aggregates: summarize([])
      };
    }
  }

  /** Full dashboard payload for the renderer Analytics tab. Never throws. */
  function dashboard() {
    try {
      const all = loadRecords();
      const incomplete = all.filter(isIncomplete).length;
      const byDay = groupBy(
        all,
        (record) => {
          const ts = recordTimestamp(record);
          if (ts === null) return 'unknown';
          const day = new Date(ts);
          if (Number.isNaN(day.getTime())) return 'unknown';
          return day.toISOString().slice(0, 10);
        },
        'day',
        MAX_DAY_ROWS
      );

      return {
        totals: summarize(all),
        byStrategy: groupBy(all, (r) => r.strategy || 'unknown', 'strategy', MAX_STRATEGY_ROWS),
        byEngine: groupBy(all, (r) => r.engine || 'unknown', 'engine', MAX_ENGINE_ROWS),
        byDay,
        recent: all.slice(0, MAX_RECENT_ROWS).map(publicRecord),
        incompleteMetricsWarning: incomplete ? INCOMPLETE_WARNING : ''
      };
    } catch (_) {
      return {
        totals: summarize([]),
        byStrategy: [],
        byEngine: [],
        byDay: [],
        recent: [],
        incompleteMetricsWarning: ''
      };
    }
  }

  /** Escape one CSV cell and neutralise spreadsheet formula injection. */
  function csvCell(value) {
    let cell = value === null || value === undefined ? '' : String(value);
    // Drop control characters that break CSV rows, keep ordinary whitespace.
    cell = cell.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ');
    // A leading = + - @ (optionally after whitespace) can be read as a formula.
    if (/^\s*[=+\-@]/.test(cell)) cell = `'${cell}`;
    if (/[",\r\n]/.test(cell)) cell = `"${cell.replace(/"/g, '""')}"`;
    return cell;
  }

  /** Build a safe CSV string of the whole collection. Never throws. */
  function exportCsv() {
    const columns = [
      ['runId', (r) => r.runId],
      ['strategy', (r) => r.strategy],
      ['engine', (r) => r.engine],
      ['startedAt', (r) => r.startedAt],
      ['endedAt', (r) => r.endedAt],
      ['recordedAt', (r) => r.recordedAt],
      ['durationMs', (r) => r.durationMs],
      ['promptTokens', (r) => r.tokens.prompt],
      ['completionTokens', (r) => r.tokens.completion],
      ['totalTokens', (r) => (
        Number.isFinite(r.tokens.prompt) && Number.isFinite(r.tokens.completion)
          ? r.tokens.prompt + r.tokens.completion
          : ''
      )],
      ['findings', (r) => r.findingsCount],
      ['sources', (r) => r.sourcesCount],
      ['status', (r) => r.status],
      ['error', (r) => r.error]
    ];
    try {
      const lines = [columns.map(([name]) => csvCell(name)).join(',')];
      for (const record of loadRecords()) {
        lines.push(columns.map(([, get]) => csvCell(get(record))).join(','));
      }
      return lines.join('\r\n');
    } catch (_) {
      return columns.map(([name]) => csvCell(name)).join(',');
    }
  }

  /** Clear the analytics collection and any in-process state. Never throws. */
  function reset() {
    try {
      if (hasRemove) store.remove(COLLECTION);
      else if (hasWrite) store.write(COLLECTION, []);
      return true;
    } catch (_) {
      return false;
    }
  }

  return { record, query, dashboard, exportCsv, reset };
}

module.exports = { createAnalytics, COLLECTION, MAX_RECORDS, INCOMPLETE_WARNING };
