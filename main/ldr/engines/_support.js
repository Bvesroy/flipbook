/* ============================================================================
   Local Deep Research bridge — shared helpers for the academic engines.

   Not an engine (the registry only ever loads `./<engine-id>.js`): this module
   exists so arXiv, PubMed and Semantic Scholar share one text-cleaning,
   bounding, URL-validation and config-reading implementation instead of three
   near-copies. It touches no network, no DOM and no filesystem, and every
   function is total — junk in, bounded empty value out.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

/** Longest query the engines accept, matching contracts.normalizeQuery. */
const MAX_QUERY = 500;
/** Longest snippet a row may carry (engines/index.js truncates at 1000). */
const MAX_SNIPPET = 900;

/** Log through the caller's sink; a throwing sink must not break a search. */
function log(ctx, id, message) {
  try {
    if (ctx && typeof ctx.log === 'function') ctx.log(`[ldr:${id}] ${message}`);
  } catch (_) { /* logging is optional */ }
}

/**
 * Read settings from either a Map-like `get(key)` store or a plain object.
 * Returns a `read(path, fallback)` function that accepts dotted paths.
 */
function readConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  const getter = typeof source.get === 'function' ? (key) => source.get(key) : null;

  function raw(key) {
    try {
      if (getter) return getter(key);
    } catch (_) { /* fall through to the object shape */ }
    return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
  }

  return function read(keyPath, fallback) {
    const direct = raw(keyPath);
    if (direct !== undefined && direct !== null && direct !== '') return direct;
    const parts = String(keyPath).split('.');
    let node = raw(parts[0]);
    for (let i = 1; i < parts.length && node && typeof node === 'object'; i += 1) {
      node = node[parts[i]];
    }
    return node !== undefined && node !== null && node !== '' ? node : fallback;
  };
}

/** Bounded, single-line query text. Returns '' when nothing usable survives. */
function queryOf(raw) {
  const q = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  return q && q.length <= MAX_QUERY ? q : '';
}

/** Clamp a requested result count into [1, max]. */
function limitOf(raw, fallback, max) {
  const n = Number(raw);
  const ceiling = Number.isFinite(max) && max > 0 ? Math.floor(max) : 20;
  const base = Number.isFinite(fallback) && fallback > 0 ? Math.floor(fallback) : 10;
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(ceiling, Math.floor(n))) : base;
}

/** Control characters and runs of whitespace out, bounded length in. */
function clean(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 300);
}

/** Strip markup and HTML entities from a snippet-sized string. */
function stripMarkup(value) {
  const text = String(value == null ? '' : value)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x0*27;/gi, "'");
  return clean(decodeEntities(text), MAX_SNIPPET);
}

/** Decode the five XML entities arXiv/PubMed actually emit. */
function decodeEntities(value) {
  return String(value == null ? '' : value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (whole, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    })
    .replace(/&#x([0-9a-f]+);/gi, (whole, code) => {
      const n = parseInt(code, 16);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    })
    .replace(/&amp;/g, '&');
}

/**
 * Validate and append one row. Returns true when the row was kept. Duplicate,
 * private or malformed URLs are dropped with a log line, never an exception.
 */
function addResult(out, seen, ctx, id, raw) {
  if (!raw || typeof raw !== 'object') return false;
  let url;
  try {
    url = contracts.assertPublicUrl(raw.url);
  } catch (_) {
    log(ctx, id, `dropped result with an invalid or private URL: ${clean(raw.url, 160)}`);
    return false;
  }
  if (seen.has(url)) return false;
  seen.add(url);
  const entry = {
    title: clean(raw.title, 300) || url,
    url,
    snippet: clean(raw.snippet, MAX_SNIPPET),
    source: id
  };
  const publishedAt = clean(raw.publishedAt, 64);
  if (publishedAt) entry.publishedAt = publishedAt;
  out.push(entry);
  return true;
}

/** Await one rate-limiter slot; pacing is best-effort and never fatal. */
async function pace(ctx, id) {
  const limiter = ctx && ctx.rateLimiter;
  if (!limiter || typeof limiter.take !== 'function') return;
  try { await limiter.take(id); } catch (_) { /* pacing is best-effort */ }
}

/** Report an outcome to the circuit breaker when the client supports it. */
function report(ctx, id, status) {
  const limiter = ctx && ctx.rateLimiter;
  if (!limiter || typeof limiter.onStatus !== 'function') return;
  try { limiter.onStatus(id, status); } catch (_) { /* never fatal */ }
}

function aborted(ctx) {
  return !!(ctx && ctx.signal && ctx.signal.aborted);
}

module.exports = {
  MAX_QUERY,
  MAX_SNIPPET,
  log,
  readConfig,
  queryOf,
  limitOf,
  clean,
  stripMarkup,
  decodeEntities,
  addResult,
  pace,
  report,
  aborted
};
