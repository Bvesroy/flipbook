'use strict';

// LRU + TTL cache with lazy expiry. No timers are ever created.
// createCache({ ttlMs, max }) -> { get, set, has, delete, clear, stats, keys,
//                                  makeKey, deriveKey, load }
//
// Key hygiene: every string key is normalized + hashed before it touches the
// map, so raw query text / emails / scope names never appear in cache keys.
// `makeKey({ query, scope, sources })` builds a canonical, PII-free compound
// key; callers may keep passing their own strings (they are hashed too).
// Defaults are bounded: a finite max and a finite TTL.

const KEY_VERSION = 'fde2';
const MAX_KEY_INPUT = 4096;
const DEFAULT_MAX = 500;
const DEFAULT_TTL_MS = 5 * 60 * 1000;

function makeAbortError(reason) {
  if (reason && reason.name === 'AbortError') return reason;
  const err = new Error('Aborted');
  err.name = 'AbortError';
  if (reason !== undefined) err.cause = reason;
  return err;
}

function clampInt(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

function cleanText(value, cap) {
  if (value === undefined || value === null) return '';
  let s = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // control chars -> spaces, never glue words
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (s.length > cap) s = s.slice(0, cap);
  return s;
}

function fnv1a(text, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Two independent 32-bit FNV-1a lanes => 64-bit hex, deterministic across
// processes (no crypto/npm dependency), bounded to 16 characters.
function hashKey(text) {
  const a = fnv1a(text, 0x811c9dc5);
  const b = fnv1a(text, 0x9e3779b9);
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

function normalizeKey(key) {
  let raw;
  if (typeof key === 'string') raw = key;
  else {
    try { raw = JSON.stringify(key); }
    catch (_) { raw = String(key); }
  }
  return 'k:' + hashKey(cleanText(raw, MAX_KEY_INPUT));
}

/** Canonical, bounded, PII-free key from query + scope + sources. */
function makeKey(spec) {
  const s = spec && typeof spec === 'object' ? spec : { query: spec };
  const query = cleanText(s.query, MAX_KEY_INPUT);
  const scope = cleanText(s.scope === undefined || s.scope === null ? 'all' : s.scope, 256);
  const rawSources = Array.isArray(s.sources)
    ? s.sources
    : (s.sources === undefined || s.sources === null ? [] : [s.sources]);
  const sources = [];
  for (const src of rawSources) {
    const c = cleanText(src, 256);
    if (c && sources.indexOf(c) === -1) sources.push(c);
  }
  sources.sort();
  let extra = '';
  if (s.extra !== undefined && s.extra !== null) {
    try { extra = cleanText(JSON.stringify(s.extra), 1024); }
    catch (_) { extra = cleanText(String(s.extra), 1024); }
  }
  const canonical = JSON.stringify({ v: KEY_VERSION, q: query, scope, sources, extra });
  return 'dk:' + hashKey(canonical) + ':' + KEY_VERSION;
}

function isAborted(opts) {
  const s = opts && opts.signal;
  return !!(s && s.aborted === true);
}

function createCache(options) {
  const opts = options || {};
  const max = clampInt(opts.max, DEFAULT_MAX, 1, 100000);
  const ttlMs = clampInt(opts.ttlMs, DEFAULT_TTL_MS, 1, 2147483647);
  const now = typeof opts.now === 'function' ? opts.now : Date.now;

  const map = new Map(); // insertion order == least-recently-used first
  const counters = { hits: 0, misses: 0, evictions: 0, expired: 0, sets: 0, deletes: 0, dropped: 0 };

  function expired(rec, t) {
    return rec.expiresAt !== Infinity && t >= rec.expiresAt;
  }

  function purge(key, rec, t) {
    if (!expired(rec, t)) return false;
    map.delete(key);
    counters.expired++;
    return true;
  }

  function touch(key, rec) {
    map.delete(key);
    map.set(key, rec);
  }

  function get(key, callOpts) {
    if (isAborted(callOpts)) return undefined;
    const k = normalizeKey(key);
    const t = now();
    const rec = map.get(k);
    if (rec === undefined) { counters.misses++; return undefined; }
    if (purge(k, rec, t)) { counters.misses++; return undefined; }
    touch(k, rec);
    counters.hits++;
    return rec.value;
  }

  function set(key, value, callOpts) {
    if (isAborted(callOpts)) { counters.dropped++; return undefined; }
    const k = normalizeKey(key);
    const t = now();
    if (map.has(k)) map.delete(k);
    while (map.size >= max) {
      const oldest = map.keys().next();
      if (oldest.done) break;
      map.delete(oldest.value);
      counters.evictions++;
    }
    map.set(k, { value, expiresAt: t + ttlMs });
    counters.sets++;
    return value;
  }

  function has(key, callOpts) {
    if (isAborted(callOpts)) return false;
    const k = normalizeKey(key);
    const t = now();
    const rec = map.get(k);
    if (rec === undefined) return false;
    if (purge(k, rec, t)) return false;
    touch(k, rec);
    return true;
  }

  function del(key, callOpts) {
    if (isAborted(callOpts)) return false;
    const existed = map.delete(normalizeKey(key));
    if (existed) counters.deletes++;
    return existed;
  }

  function clear() {
    const n = map.size;
    map.clear();
    return n;
  }

  function keys() {
    return Array.from(map.keys());
  }

  function stats() {
    return Object.assign({}, counters, { size: map.size, max, ttlMs, keyVersion: KEY_VERSION });
  }

  // Cancellation-safe read-through: never writes a value whose loader outlived
  // the caller's signal, and throws a typed AbortError if cancelled up front.
  async function load(key, loader, callOpts) {
    if (typeof loader !== 'function') throw new TypeError('loader must be a function');
    if (isAborted(callOpts)) throw makeAbortError(callOpts.signal.reason);
    const hit = get(key, callOpts);
    if (hit !== undefined) return hit;
    const value = await loader();
    if (isAborted(callOpts)) throw makeAbortError(callOpts.signal.reason);
    set(key, value, callOpts);
    return value;
  }

  return { get, set, has, delete: del, clear, stats, keys, makeKey, deriveKey: makeKey, load };
}

module.exports = { createCache, makeKey, deriveKey: makeKey, normalizeKey, KEY_VERSION };
