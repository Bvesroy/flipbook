/* ============================================================================
   Memory budget and cache coordination.

   Two responsibilities, both process-wide:

   1. `LruCache` — a byte-bounded LRU used for anything the main process keeps
      warm (query results, thumbnail metadata, decoded page bitmaps). Eviction is
      driven by LRU order *and* by memory pressure, so the caches shrink before
      the process swaps rather than after.

   2. `createMemoryBudget` — one sampler for the whole main process. It reports
      `normal` / `elevated` / `critical`, and when pressure rises it asks every
      registered cache to shed a fraction of itself. The scheduler reads the same
      signal to shrink its worker pools, so caches and concurrency react to one
      number instead of two independent guesses.

   Everything here is synchronous and allocation-light; sampling is a single
   `process.memoryUsage()` call on a timer that is `unref`'d so it never holds
   the process open.
   ========================================================================== */

const LEVELS = ['normal', 'elevated', 'critical'];

class LruCache {
  /**
   * @param {object} opts
   * @param {string} opts.name            label used in stats
   * @param {number} [opts.maxEntries]
   * @param {number} [opts.maxBytes]      0/undefined means "no byte bound"
   * @param {(value:any)=>number} [opts.sizeOf] byte estimate per value
   * @param {(value:any,key:any)=>void} [opts.onDispose]
   */
  constructor({ name = 'cache', maxEntries = 256, maxBytes = 0, sizeOf = null, onDispose = null } = {}) {
    this.name = name;
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.sizeOf = sizeOf || (() => 1);
    this.onDispose = onDispose;
    this.map = new Map();
    this.bytes = 0;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  get size() {
    return this.map.size;
  }

  has(key) {
    return this.map.has(key);
  }

  get(key) {
    if (!this.map.has(key)) {
      this.misses += 1;
      return undefined;
    }
    const value = this.map.get(key);
    // Refresh recency: delete + set moves the key to the newest position.
    this.map.delete(key);
    this.map.set(key, value);
    this.hits += 1;
    return value;
  }

  peek(key) {
    return this.map.get(key);
  }

  set(key, value) {
    const bytes = this.sizeOf(value) || 0;
    if (this.map.has(key)) {
      const prev = this.map.get(key);
      this.bytes -= this.sizeOf(prev) || 0;
      this.map.delete(key);
      this._dispose(prev, key);
    }
    this.map.set(key, value);
    this.bytes += bytes;
    this._trim();
    return value;
  }

  delete(key) {
    if (!this.map.has(key)) return false;
    const value = this.map.get(key);
    this.bytes -= this.sizeOf(value) || 0;
    this.map.delete(key);
    this._dispose(value, key);
    return true;
  }

  clear() {
    for (const [key, value] of this.map) this._dispose(value, key);
    this.map.clear();
    this.bytes = 0;
  }

  /** Remove the least-recently-used entries until `count` have been dropped. */
  trim(count = 1) {
    let dropped = 0;
    for (const key of this.map.keys()) {
      if (dropped >= count) break;
      const value = this.map.get(key);
      this.bytes -= this.sizeOf(value) || 0;
      this.map.delete(key);
      this._dispose(value, key);
      this.evictions += 1;
      dropped += 1;
    }
    return dropped;
  }

  /** Evict the oldest `fraction` (0..1) of the cache, used under pressure. */
  shed(fraction = 0.25) {
    const target = Math.ceil(this.map.size * fraction);
    return this.trim(target);
  }

  _trim() {
    if (this.maxEntries > 0 && this.map.size > this.maxEntries) {
      this.trim(this.map.size - this.maxEntries);
    }
    if (this.maxBytes > 0 && this.bytes > this.maxBytes) {
      // Keep evicting until the byte ceiling holds, but never empty a cache
      // that only has one entry: that entry is the current working set.
      while (this.bytes > this.maxBytes && this.map.size > 1) {
        const key = this.map.keys().next().value;
        const value = this.map.get(key);
        this.bytes -= this.sizeOf(value) || 0;
        this.map.delete(key);
        this._dispose(value, key);
        this.evictions += 1;
      }
    }
  }

  _dispose(value, key) {
    if (!this.onDispose) return;
    try {
      this.onDispose(value, key);
    } catch (_) {
      /* a failing disposer must never break the cache */
    }
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      name: this.name,
      entries: this.map.size,
      bytes: this.bytes,
      hits: this.hits,
      misses: this.misses,
      hitRate: total ? Math.round((this.hits / total) * 1000) / 1000 : null,
      evictions: this.evictions
    };
  }

  resetStats() {
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }
}

const DEFAULT_BUDGET_MB = 1024;

/**
 * @param {object} opts
 * @param {number} [opts.budgetMb]           soft ceiling for the main process RSS
 * @param {number} [opts.sampleIntervalMs]   how often to sample memory
 * @param {object} [opts.metrics]            perf metrics instance (optional)
 * @param {(level:string)=>void} [opts.onLevelChange]
 */
function createMemoryBudget({
  budgetMb = Number(process.env.FLIPBOOK_MEMORY_BUDGET_MB) || DEFAULT_BUDGET_MB,
  sampleIntervalMs = 1500,
  metrics = null,
  onLevelChange = null
} = {}) {
  const budgetBytes = budgetMb * 1024 * 1024;
  const caches = new Set();
  const external = new Map(); // key -> bytes tracked outside caches
  const listeners = new Set();
  let level = 'normal';
  let timer = null;
  let lastSample = null;
  let peakRss = 0;
  let externalBytes = 0;

  function sample() {
    const usage = process.memoryUsage();
    peakRss = Math.max(peakRss, usage.rss);
    const ratio = budgetBytes > 0 ? usage.rss / budgetBytes : 0;
    const next = ratio >= 0.9 ? 'critical' : ratio >= 0.72 ? 'elevated' : 'normal';
    lastSample = {
      rssMb: Math.round((usage.rss / (1024 * 1024)) * 10) / 10,
      heapMb: Math.round((usage.heapUsed / (1024 * 1024)) * 10) / 10,
      externalMb: Math.round((usage.external / (1024 * 1024)) * 10) / 10,
      budgetMb,
      ratio: Math.round(ratio * 1000) / 1000,
      peakRssMb: Math.round((peakRss / (1024 * 1024)) * 10) / 10,
      trackedBytes: externalBytes,
      level: next
    };
    if (metrics) {
      metrics.gauge('memory:rssMb', lastSample.rssMb);
      metrics.gauge('memory:heapMb', lastSample.heapMb);
      metrics.gauge('memory:level', LEVELS.indexOf(next));
    }
    if (next !== level) {
      level = next;
      if (next !== 'normal') shedFor(next);
      for (const fn of listeners) {
        try {
          fn(next, lastSample);
        } catch (_) {}
      }
      if (onLevelChange) {
        try {
          onLevelChange(next, lastSample);
        } catch (_) {}
      }
    } else if (next !== 'normal') {
      // Keep shedding while pressure persists, so a slow leak cannot pin us.
      shedFor(next);
    }
    return lastSample;
  }

  function shedFor(nextLevel) {
    const fraction = nextLevel === 'critical' ? 0.5 : 0.2;
    for (const cache of caches) cache.shed(fraction);
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => {
      try {
        sample();
      } catch (_) {}
    }, sampleIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    sample();
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    budgetMb,
    budgetBytes,
    start,
    stop,
    sample,
    get level() {
      return level;
    },
    get last() {
      return lastSample;
    },
    /** Concurrency scaling factor the scheduler multiplies its lane limits by. */
    concurrencyFactor() {
      if (level === 'critical') return 0.25;
      if (level === 'elevated') return 0.6;
      return 1;
    },
    /** True when P3 (background) work should be deferred rather than started. */
    shouldDeferBackground() {
      return level !== 'normal';
    },
    registerCache(cache) {
      caches.add(cache);
      return cache;
    },
    unregisterCache(cache) {
      caches.delete(cache);
    },
    /** Track a buffer that lives outside a cache (a decoded page, a PDF copy). */
    track(key, bytes) {
      const prev = external.get(key) || 0;
      external.set(key, bytes);
      externalBytes += bytes - prev;
      if (metrics) metrics.gauge('memory:trackedMb', Math.round((externalBytes / (1024 * 1024)) * 10) / 10);
      return externalBytes;
    },
    untrack(key) {
      if (!external.has(key)) return externalBytes;
      externalBytes -= external.get(key) || 0;
      external.delete(key);
      if (metrics) metrics.gauge('memory:trackedMb', Math.round((externalBytes / (1024 * 1024)) * 10) / 10);
      return externalBytes;
    },
    get trackedBytes() {
      return externalBytes;
    },
    onPressure(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stats() {
      return {
        level,
        budgetMb,
        sample: lastSample,
        caches: [...caches].map((c) => c.stats()),
        trackedBytes: externalBytes
      };
    }
  };
}

module.exports = { LruCache, createMemoryBudget, LEVELS, DEFAULT_BUDGET_MB };
