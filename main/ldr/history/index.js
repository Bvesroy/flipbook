/* ============================================================================
   Local Deep Research bridge — unified, searchable research history.

   `createHistory({ store })` keeps one bounded collection (`history`) holding
   runs, chats, digests and searches in a single newest-first list. Every entry
   carries a *real* timestamp supplied by the caller; missing or unparseable
   timestamps are stored as '' and are never invented from the clock.

   This is deliberately a plain, synchronous, throw-free value factory: it
   returns plain values and never wraps them in a `{ ok, ... }` envelope — that
   is the service layer's job (contracts.ok/fail). Every public method swallows
   its own failures and returns an honest empty/plain value. Nothing here
   imports Electron, touches the DOM or opens a socket; all persistence goes
   through the injected `store`.

   Search is lexical and case-insensitive over title / query / summary with
   word-boundary-aware scoring. Scores are derived strictly from real matches;
   entries with no matching term are excluded (no zero-score padding).
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');

/** Persisted collection and hard bound. The store also caps at 5 MB. */
const COLLECTION = 'history';
const MAX_ENTRIES = 500;

/** Valid history kinds. Unknown values are kept verbatim but bounded. */
const TYPES = Object.freeze(['run', 'chat', 'digest', 'search']);

/** Search bounds: keep a hostile query from turning into unbounded work. */
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = MAX_ENTRIES;
const MAX_TERMS = 12;
const MAX_OCCURRENCES_PER_FIELD = 25;
const SCORE_SUMMARY_CHARS = 1500;

/** Word-boundary weights by field, and the weaker mid-word/substring weight. */
const WEIGHTS = Object.freeze({
  title: { boundary: 12, substring: 3 },
  query: { boundary: 8, substring: 2 },
  summary: { boundary: 4, substring: 1 }
});
const ALL_TERMS_BONUS = 3;

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                          */
/* -------------------------------------------------------------------------- */

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Bounded, control-char-free text. Never throws. */
function text(value, max) {
  if (value === null || value === undefined) return '';
  try {
    return String(value)
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max || 200);
  } catch (_) {
    return '';
  }
}

/** Collision-resistant identifier; only used when a caller omits `id`. */
function makeId() {
  try {
    return `hist_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  } catch (_) {
    return `hist_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

/** Parse any supported time input into epoch ms, or null. */
function toMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  try {
    const t = Date.parse(String(value));
    return Number.isFinite(t) ? t : null;
  } catch (_) {
    return null;
  }
}

/** Real timestamps only: a parseable input becomes ISO, otherwise ''. */
function normalizeAt(value) {
  const t = toMs(value);
  if (t === null) return '';
  try {
    const iso = new Date(t).toISOString();
    return typeof iso === 'string' ? iso : '';
  } catch (_) {
    return '';
  }
}

function timeOrZero(value) {
  const t = toMs(value);
  return t === null ? 0 : t;
}

/** Normalise an arbitrary input into the exact shape persisted per entry. */
function normalizeEntry(entry) {
  const src = isObject(entry) ? entry : {};
  return {
    id: text(src.id, 160) || makeId(),
    type: text(src.type, 40) || 'search',
    title: text(src.title, 300),
    query: text(src.query, 1000),
    at: normalizeAt(src.at),
    summary: text(src.summary, 4000),
    refId: text(src.refId, 160)
  };
}

/** Defensive copy for callers, so persisted state cannot be mutated by them. */
function publicEntry(entry) {
  return {
    id: text(entry.id, 160),
    type: text(entry.type, 40),
    title: text(entry.title, 300),
    query: text(entry.query, 1000),
    at: normalizeAt(entry.at),
    summary: text(entry.summary, 4000),
    refId: text(entry.refId, 160)
  };
}

/** Newest first; stable sort preserves insertion order for equal timestamps. */
function newestFirst(a, b) {
  return timeOrZero(b.at) - timeOrZero(a.at);
}

/** Unicode-aware word character test for boundary detection. */
function isWordChar(ch) {
  return Boolean(ch) && /[\p{L}\p{N}]/u.test(ch);
}

/**
 * Score every occurrence of one lowercased term in one lowercased field.
 * A match that starts or ends on a word boundary scores well; an exact whole
 * word scores highest; a purely mid-word substring scores lowest. No regex is
 * built from user input, so metacharacters in the query are harmless.
 */
function scoreField(field, term, weights) {
  if (!field || !term) return 0;
  let score = 0;
  let from = 0;
  let seen = 0;
  while (seen < MAX_OCCURRENCES_PER_FIELD) {
    const idx = field.indexOf(term, from);
    if (idx < 0) break;
    const before = idx > 0 ? field[idx - 1] : '';
    const end = idx + term.length;
    const after = end < field.length ? field[end] : '';
    const boundaryBefore = !isWordChar(before);
    const boundaryAfter = !isWordChar(after);
    if (boundaryBefore && boundaryAfter) score += weights.boundary;
    else if (boundaryBefore || boundaryAfter) score += weights.boundary * 0.6;
    else score += weights.substring;
    seen += 1;
    from = end > idx ? end : idx + 1;
  }
  return score;
}

/** Case-insensitive, bounded tokenisation. */
function tokenize(query) {
  try {
    const tokens = String(query === null || query === undefined ? '' : query)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [];
    const unique = [];
    for (const token of tokens) {
      if (!unique.includes(token)) unique.push(token);
      if (unique.length >= MAX_TERMS) break;
    }
    return unique;
  } catch (_) {
    return [];
  }
}

/** True if an entry matches any requested type. Empty filter means all. */
function matchesType(entryType, filter) {
  if (!filter) return true;
  const wanted = Array.isArray(filter) ? filter : [filter];
  const clean = wanted.map((value) => text(value, 40).toLowerCase()).filter(Boolean);
  if (!clean.length) return true;
  return clean.includes(String(entryType || '').toLowerCase());
}

/** Bounded byType rows: [{ type, count }], most frequent first. */
function byTypeRows(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const key = String(entry.type || '') || 'search';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts, ([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || String(a.type).localeCompare(String(b.type)));
}

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * @param {object} options
 * @param {object} options.store  collection store exposing read/write
 */
function createHistory({ store } = {}) {
  const hasRead = Boolean(store && typeof store.read === 'function');
  const hasWrite = Boolean(store && typeof store.write === 'function');

  /** Read, coerce and order the persisted collection. Never throws. */
  function loadEntries() {
    if (!hasRead) return [];
    try {
      const raw = store.read(COLLECTION, []);
      if (!Array.isArray(raw)) return [];
      return raw
        .filter(isObject)
        .map(normalizeEntry)
        .sort(newestFirst)
        .slice(0, MAX_ENTRIES);
    } catch (_) {
      return [];
    }
  }

  /** Persist a full snapshot. Returns whether the write succeeded. */
  function persist(entries) {
    if (!hasWrite) return false;
    try {
      store.write(COLLECTION, entries.slice(0, MAX_ENTRIES).map(publicEntry));
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Add one entry. Re-adding an existing id replaces it (dedupe by id) and
   * moves it to the head of the list. The collection is capped at 500 and
   * kept newest first. Returns the stored entry, or null on failure.
   */
  function add(entry) {
    try {
      const stored = normalizeEntry(entry);
      if (!stored.id) return null;
      const remaining = loadEntries().filter((item) => item.id !== stored.id);
      const next = [stored, ...remaining].sort(newestFirst).slice(0, MAX_ENTRIES);
      return persist(next) ? stored : null;
    } catch (_) {
      return null;
    }
  }

  /** All entries, newest first. Optional numeric `limit` bounds the result. */
  function list(opts) {
    try {
      let max = MAX_ENTRIES;
      if (isObject(opts) && opts.limit !== undefined) {
        const n = Number(opts.limit);
        if (Number.isFinite(n) && n >= 0) max = Math.min(Math.floor(n), MAX_ENTRIES);
      }
      return loadEntries().slice(0, max).map(publicEntry);
    } catch (_) {
      return [];
    }
  }

  /** One entry by id, or null. Never throws. */
  function get(id) {
    try {
      const cleanId = text(id, 160);
      if (!cleanId) return null;
      const found = loadEntries().find((item) => item.id === cleanId);
      return found ? publicEntry(found) : null;
    } catch (_) {
      return null;
    }
  }

  /** Remove one entry by id. Returns the removed entry, or null. */
  function remove(id) {
    try {
      const cleanId = text(id, 160);
      if (!cleanId) return null;
      const all = loadEntries();
      const found = all.find((item) => item.id === cleanId);
      if (!found) return null;
      const remaining = all.filter((item) => item.id !== cleanId);
      return persist(remaining) ? publicEntry(found) : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Case-insensitive lexical search over title / query / summary with
   * word-boundary-aware scoring. `opts.type` (or `opts.types`) filters by kind;
   * `opts.from` / `opts.to` (aliases `since` / `until`) bound the real timestamp.
   * Only entries with a positive, real score are returned, best match first,
   * then newest first. Never throws.
   */
  function search(query, opts) {
    try {
      const terms = tokenize(query);
      if (!terms.length) return [];

      const options = isObject(opts) ? opts : {};
      const fromRaw = options.from !== undefined ? options.from : options.since;
      const toRaw = options.to !== undefined ? options.to : options.until;
      const fromMs = toMs(fromRaw);
      const toMsValue = toMs(toRaw);
      const typeFilter = options.type !== undefined ? options.type : options.types;

      let max = DEFAULT_SEARCH_LIMIT;
      if (options.limit !== undefined) {
        const n = Number(options.limit);
        if (Number.isFinite(n)) max = Math.min(Math.max(0, Math.floor(n)), MAX_SEARCH_LIMIT);
      }

      const results = [];
      for (const entry of loadEntries()) {
        if (!matchesType(entry.type, typeFilter)) continue;

        const atMs = toMs(entry.at);
        if (fromMs !== null && (atMs === null || atMs < fromMs)) continue;
        if (toMsValue !== null && (atMs === null || atMs > toMsValue)) continue;

        const title = String(entry.title || '').toLowerCase().slice(0, 300);
        const queryText = String(entry.query || '').toLowerCase().slice(0, 1000);
        const summary = String(entry.summary || '').toLowerCase().slice(0, SCORE_SUMMARY_CHARS);

        let score = 0;
        let matchedTerms = 0;
        for (const term of terms) {
          let termScore = 0;
          termScore += scoreField(title, term, WEIGHTS.title);
          termScore += scoreField(queryText, term, WEIGHTS.query);
          termScore += scoreField(summary, term, WEIGHTS.summary);
          if (termScore > 0) matchedTerms += 1;
          score += termScore;
        }
        if (score <= 0) continue; // real scored results only
        if (matchedTerms === terms.length) score += ALL_TERMS_BONUS * terms.length;
        score = Math.round(score * 100) / 100;

        results.push(Object.assign(publicEntry(entry), { score }));
      }

      results.sort((a, b) => b.score - a.score || newestFirst(a, b));
      return results.slice(0, max);
    } catch (_) {
      return [];
    }
  }

  /** Collection summary: { total, byType, oldest, newest }. Never throws. */
  function stats() {
    try {
      const all = loadEntries();
      let oldest = '';
      let newest = '';
      let oldestMs = null;
      let newestMs = null;
      for (const entry of all) {
        const atMs = toMs(entry.at);
        if (atMs === null) continue;
        if (oldestMs === null || atMs < oldestMs) { oldestMs = atMs; oldest = entry.at; }
        if (newestMs === null || atMs > newestMs) { newestMs = atMs; newest = entry.at; }
      }
      return { total: all.length, byType: byTypeRows(all), oldest, newest };
    } catch (_) {
      return { total: 0, byType: [], oldest: '', newest: '' };
    }
  }

  return { add, search, list, get, remove, stats };
}

module.exports = {
  createHistory,
  COLLECTION,
  MAX_ENTRIES,
  TYPES
};
