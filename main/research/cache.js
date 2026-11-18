/* ============================================================================
   Research Discovery: the cache.

   The rule this file exists to enforce: reopening a PDF must never wait on an
   academic API. Every network answer the module produces is stored in the
   existing `research_cache` table (schema already present — this module adds no
   new cache table) under a namespaced key, with an explicit expiry, and read
   back synchronously on the next open.

   Three behaviours that matter:

     - **Stale-while-refreshing.** An expired entry is still returned when the
       caller passes `allowStale`, with `stale: true`. The panel paints
       immediately from that value and a background refresh replaces it. Without
       this, every expiry is a visible freeze.
     - **Negative caching.** A source that returned 429 is remembered as failed
       for a short TTL, so a 7-category discovery run does not send seven
       identical requests into the same rate limit.
     - **Corruption is not fatal.** A row whose payload will not parse is
       deleted and treated as a miss. A cache is not a source of truth.
   ========================================================================== */

const { CACHE_PREFIX, TTL_MS } = require('./constants');

/**
 * @param {object} options
 * @param {object} options.store       - a Flipbook store (getResearchCache / setResearchCache / pruneResearchCache)
 * @param {Function} [options.now]     - injectable clock (tests)
 * @param {Function} [options.log]
 * @param {boolean}  [options.enabled=true]
 */
function createCache(options = {}) {
  const store = options.store;
  if (!store || typeof store.getResearchCache !== 'function') {
    throw new Error('createCache needs a store with research_cache support');
  }
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const log = typeof options.log === 'function' ? options.log : () => {};
  let enabled = options.enabled !== false;

  /** Serialise a key deterministically: object keys sorted, so `{a,b}` == `{b,a}`. */
  function stableStringify(value) {
    if (value === null || value === undefined) return '';
    if (typeof value !== 'object') return String(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${key}:${stableStringify(value[key])}`).join(',')}}`;
  }

  /** Build the namespaced key for a namespace + parameters pair. */
  function keyFor(namespace, params) {
    const prefix = CACHE_PREFIX[namespace] || `rs:${namespace}:`;
    const serialised = stableStringify(params || {});
    // Length-guard the key: a huge abstract in a search query would otherwise
    // produce a multi-kilobyte primary key.
    const trimmed = serialised.length > 400 ? `${serialised.slice(0, 400)}#${hash(serialised)}` : serialised;
    return `${prefix}${trimmed}`;
  }

  function hash(value) {
    let h = 0x811c9dc5;
    const text = String(value);
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  /**
   * Read an entry.
   *
   * @param {string} namespace
   * @param {object} params
   * @param {{ allowStale?: boolean }} [opts]
   * @returns {{ value: any, stale: boolean, ageMs: number } | null}
   */
  function get(namespace, params, opts = {}) {
    if (!enabled) return null;
    const key = keyFor(namespace, params);
    let row;
    try {
      row = store.getResearchCache(key);
    } catch (err) {
      log(`cache read failed: ${err && err.message}`);
      return null;
    }
    if (!row) return null;

    let parsed;
    try {
      parsed = JSON.parse(row.payload);
    } catch (_) {
      // A payload that will not parse is worse than no payload: remove it.
      try { store.setResearchCache(key, 'null', now() - 1); } catch (__) { /* ignore */ }
      return null;
    }

    const ageMs = Math.max(0, now() - (Number(row.expiresAt) - ttlOf(namespace)));
    const fresh = Number(row.expiresAt) > now();
    if (!fresh && !opts.allowStale) return null;
    return { value: parsed, stale: !fresh, ageMs };
  }

  /** The TTL a namespace is configured with, used only to compute `ageMs`. */
  function ttlOf(namespace) {
    return TTL_MS[namespace] || TTL_MS.search;
  }

  /**
   * Write an entry.
   *
   * @param {string} namespace
   * @param {object} params
   * @param {any} value
   * @param {number} [ttlMs]
   */
  function set(namespace, params, value, ttlMs) {
    if (!enabled) return false;
    const key = keyFor(namespace, params);
    const ttl = Number.isFinite(ttlMs) ? ttlMs : ttlOf(namespace);
    try {
      store.setResearchCache(key, JSON.stringify(value === undefined ? null : value), now() + ttl);
      return true;
    } catch (err) {
      log(`cache write failed: ${err && err.message}`);
      return false;
    }
  }

  /** Remove one entry. */
  function drop(namespace, params) {
    try {
      store.setResearchCache(keyFor(namespace, params), 'null', now() - 1);
      return true;
    } catch (_) {
      return false;
    }
  }

  /** Drop everything under a namespace. */
  function clearNamespace(namespace) {
    const prefix = CACHE_PREFIX[namespace] || `rs:${namespace}:`;
    try {
      const removed = store.clearResearchCache ? store.clearResearchCache(prefix) : 0;
      return removed;
    } catch (err) {
      log(`cache clear failed: ${err && err.message}`);
      return 0;
    }
  }

  /** Remove expired rows. Called once per session, not per request. */
  function prune() {
    try {
      const removed = typeof store.pruneResearchCache === 'function' ? store.pruneResearchCache(now()) : 0;
      return removed;
    } catch (err) {
      log(`cache prune failed: ${err && err.message}`);
      return 0;
    }
  }

  /**
   * Remember that a source failed, for a short while.
   *
   * Keyed by source id *and* the shape of the request, so one failed topic query
   * does not suppress a different topic.
   */
  function noteFailure(sourceId, reason, params = {}) {
    set('negative', { sourceId, params }, { sourceId, reason, at: now() }, TTL_MS.negative);
  }

  /** The remembered failure for a source+request, or null. */
  function failureFor(sourceId, params = {}) {
    const hit = get('negative', { sourceId, params });
    return hit && hit.value ? hit.value : null;
  }

  return {
    get,
    set,
    drop,
    clearNamespace,
    prune,
    keyFor,
    stableStringify,
    noteFailure,
    failureFor,
    /** Escape hatch for tests and for a settings change that asks for a clean slate. */
    configure(patch = {}) {
      if (typeof patch.enabled === 'boolean') enabled = patch.enabled;
      return { enabled };
    },
    get enabled() { return enabled; }
  };
}

module.exports = { createCache };
