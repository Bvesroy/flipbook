// main/intelligence/util.js
//
// Small, dependency-free helpers shared by the analytics engine. Everything
// here is pure: no database, no filesystem, no clock reads unless a caller
// passes one in. That is what lets the aggregation code be tested without
// Electron.
'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Fold a label into a stable, URL-safe identity. */
function slug(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Human label for a slug-like value that arrives from metadata. */
function titleCase(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (text !== text.toLowerCase()) return text;
  return text.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function clamp01(value) {
  return clamp(value, 0, 1);
}

function logNorm(value, ceiling) {
  const n = Math.max(0, Number(value) || 0);
  const cap = Math.max(1, Number(ceiling) || 1);
  return clamp01(Math.log1p(n) / Math.log1p(cap));
}

function sum(list, pick) {
  let total = 0;
  for (const item of list) total += Number(pick ? pick(item) : item) || 0;
  return total;
}

function percentile(values, p) {
  const list = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!list.length) return 0;
  const rank = clamp(p, 0, 1) * (list.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return list[lo];
  return list[lo] + (list[hi] - list[lo]) * (rank - lo);
}

function parseTime(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Local calendar day (`YYYY-MM-DD`) for a timestamp.
 *
 * Reading sessions store their own local `day` key; this helper is only used
 * for records that carry an ISO instant (reading_history, created_at). Using
 * the local calendar is deliberate: a reader's "yesterday" is their wall clock,
 * not UTC's.
 */
function dayKey(value) {
  const date = value instanceof Date ? value : new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return null;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function startOfDay(date) {
  const d = new Date(date instanceof Date ? date.getTime() : date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(date, days) {
  const d = new Date(date instanceof Date ? date.getTime() : date);
  d.setDate(d.getDate() + days);
  return d;
}

function daysBetween(from, to) {
  return Math.max(0, Math.round((startOfDay(to) - startOfDay(from)) / DAY_MS));
}

function eachDay(from, to) {
  const out = [];
  let cursor = startOfDay(from);
  const end = startOfDay(to);
  while (cursor <= end) {
    out.push(dayKey(cursor));
    cursor = addDays(cursor, 1);
  }
  return out;
}

function monthKey(value) {
  const key = dayKey(value);
  return key ? key.slice(0, 7) : null;
}

function monthLabel(key) {
  const [y, m] = String(key).split('-').map(Number);
  if (!y || !m) return String(key || '');
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
}

/** Monday-first ISO week key: `2026-W07`. */
function weekKey(value) {
  const date = startOfDay(value instanceof Date ? value : new Date(value));
  if (Number.isNaN(date.getTime())) return null;
  const day = (date.getDay() + 6) % 7;
  const monday = addDays(date, -day);
  const thursday = addDays(monday, 3);
  const jan1 = new Date(thursday.getFullYear(), 0, 1);
  const week = 1 + Math.round((startOfDay(thursday) - startOfDay(jan1)) / DAY_MS / 7);
  return `${thursday.getFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Deterministic PRNG (mulberry32). Quiz regeneration for the same source is stable. */
function seededRandom(seed) {
  let a = hashString(String(seed)) >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shuffle(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function sample(list, count, random) {
  if (list.length <= count) return list.slice();
  return shuffle(list, random).slice(0, count);
}

const STOPWORDS = new Set(
  (`a about above after again against all also am an and any are aren't as at be because been before being below between both but by
  can cannot could couldn't did didn't do does doesn't doing don't down during each few for from further had hadn't has hasn't have
  haven't having he her here hers herself him himself his how i if in into is isn't it its itself just let's me more most mustn't my
  myself no nor not of off on once only or other ought our ours ourselves out over own same shan't she should shouldn't so some such
  than that the their theirs them themselves then there these they this those through to too under until up very was wasn't we were
  weren't what when where which while who whom why will with won't would wouldn't you your yours yourself yourselves
  using used use paper show shows shown propose proposed present presents result results approach method methods figure table section
  however therefore thus moreover furthermore within without across via based data new two three one first second also may can
  study studies work works et al fig eq eqn ie eg etc`).split(/\s+/)
);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function contentTerms(text) {
  return tokenize(text).filter((t) => t.length >= 4 && t.length <= 28 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

/** Frequency table of meaningful terms, longest-first for stable tie-breaks. */
function termFrequency(text, { limit = 60 } = {}) {
  const counts = new Map();
  for (const term of contentTerms(text)) counts.set(term, (counts.get(term) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, count]) => ({ term, count }));
}

/**
 * Split prose into candidate sentences. Deliberately conservative: it drops
 * fragments that are mostly references, equations, URLs, table rows or
 * all-caps headings, because those generate unusable quiz questions.
 */
function splitSentences(text) {
  const clean = String(text || '')
    .replace(/\r/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/([.!?])\s+(?=[A-Z(])/g, '$1\n');
  return clean
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      if (line.length < 40 || line.length > 460) return false;
      if (/^(figure|table|equation|algorithm|appendix|references)\b/i.test(line)) return false;
      if (/https?:\/\/|www\./.test(line)) return false;
      if ((line.match(/\d/g) || []).length > line.length * 0.22) return false;
      if (line === line.toUpperCase() && line.length < 90) return false;
      if (!/[.!?]$/.test(line)) return false;
      return (line.match(/[a-z]{3,}/g) || []).length >= 7;
    });
}

/** Multi-word capitalised phrases: proper nouns and named methods. */
function properNounPhrases(text) {
  const found = [];
  const re = /\b([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,}){0,3})\b/g;
  let match;
  while ((match = re.exec(String(text || '')))) {
    const phrase = match[1];
    if (phrase.split(/\s+/).length === 1 && STOPWORDS.has(phrase.toLowerCase())) continue;
    found.push(phrase);
  }
  return found;
}

/** Merge segment lists without duplicating a label (case-insensitive). */
function uniqueLabels(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    const label = typeof item === 'string' ? item : item && (item.label || item.title || item.name);
    const clean = String(label || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(typeof item === 'string' ? { label: clean, source: 'string' } : Object.assign({}, item, { label: clean }));
  }
  return out;
}

/** JSON columns tolerate a corrupt value everywhere in this module. */
function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed == null ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

/** `[a, b]` from either a JSON array, a comma list, or a single value. */
function parseList(value) {
  const parsed = parseJson(value, null);
  if (Array.isArray(parsed)) {
    return parsed
      .map((entry) => (typeof entry === 'string' ? entry : entry && (entry.name || entry.label || entry.title)))
      .filter(Boolean);
  }
  if (typeof parsed === 'string') return parsed.split(/[;,|]/).map((s) => s.trim()).filter(Boolean);
  if (value == null) return [];
  return String(value)
    .split(/[;,|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
}

function minutes(ms) {
  return round((Number(ms) || 0) / 60000, 1);
}

function pct(part, whole) {
  const denominator = Number(whole) || 0;
  if (denominator <= 0) return 0;
  return round((Number(part) || 0) / denominator * 100, 1);
}

module.exports = {
  DAY_MS,
  slug,
  titleCase,
  clamp,
  clamp01,
  logNorm,
  sum,
  percentile,
  parseTime,
  dayKey,
  startOfDay,
  addDays,
  daysBetween,
  eachDay,
  monthKey,
  monthLabel,
  weekKey,
  seededRandom,
  hashString,
  shuffle,
  sample,
  STOPWORDS,
  tokenize,
  contentTerms,
  termFrequency,
  splitSentences,
  properNounPhrases,
  uniqueLabels,
  parseJson,
  parseList,
  round,
  minutes,
  pct
};
