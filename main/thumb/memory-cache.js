/**
 * L1 — the in-memory thumbnail cache.
 *
 * Holds encoded thumbnail bytes for documents that were recently on screen.
 * It never decodes anything: the payload goes straight to the protocol handler
 * or over IPC. Eviction is LRU by byte budget, because the number of documents
 * a user browses is unbounded but their memory is not.
 */

const DEFAULT_BUDGET = 48 * 1024 * 1024;

class MemoryThumbnailCache {
  constructor({ maxBytes = DEFAULT_BUDGET, onEvict = null, metrics = null } = {}) {
    this.maxBytes = maxBytes;
    this.metrics = metrics;
    this.onEvict = onEvict;
    this.map = new Map(); // key -> { buffer, meta, bytes }
    this.bytes = 0;
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
    this.sets = 0;
  }

  get size() {
    return this.map.size;
  }

  /** Move a hit to the young end of the Map so it is evicted last. */
  get(key) {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits++;
    return entry;
  }

  has(key) {
    return this.map.has(key);
  }

  set(key, buffer, meta = {}) {
    if (!buffer || !buffer.length) return null;
    if (buffer.length > this.maxBytes) return null; // one huge image never fits
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.map.delete(key);
    }
    const entry = { buffer, meta, bytes: buffer.length };
    this.map.set(key, entry);
    this.bytes += entry.bytes;
    this.sets++;
    this.evict();
    if (this.metrics && typeof this.metrics.gauge === 'function') {
      try {
        this.metrics.gauge('thumb:l1Mb', Math.round((this.bytes / (1024 * 1024)) * 10) / 10);
      } catch (_) {}
    }
    return entry;
  }

  evict() {
    while (this.bytes > this.maxBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      this.bytes -= oldest.bytes;
      this.evictions++;
      if (this.onEvict) {
        try {
          this.onEvict(oldestKey, oldest);
        } catch (_) {}
      }
    }
  }

  delete(key) {
    const entry = this.map.get(key);
    if (!entry) return false;
    this.map.delete(key);
    this.bytes -= entry.bytes;
    return true;
  }

  /** Drop every variant of a document revision. */
  deletePrefix(prefix) {
    let removed = 0;
    for (const key of Array.from(this.map.keys())) {
      if (key.startsWith(prefix)) {
        this.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }

  /**
   * Give back a fraction of the budget when the process is under pressure.
   * Called by `main/memory-budget.js`; the oldest entries go first, which is
   * exactly the LRU order the cache already keeps.
   */
  shed(fraction = 0.2) {
    const keep = Math.max(0, 1 - Math.max(0, Math.min(1, fraction)));
    const targetBytes = Math.floor(this.bytes * keep);
    let shed = 0;
    while (this.bytes > targetBytes && this.map.size > 0) {
      const oldestKey = this.map.keys().next().value;
      const oldest = this.map.get(oldestKey);
      this.map.delete(oldestKey);
      this.bytes -= oldest.bytes;
      shed += oldest.bytes;
      this.evictions++;
    }
    if (this.metrics && typeof this.metrics.gauge === 'function') {
      try {
        this.metrics.gauge('thumb:l1Mb', Math.round((this.bytes / (1024 * 1024)) * 10) / 10);
      } catch (_) {}
    }
    return shed;
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      entries: this.map.size,
      bytes: this.bytes,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      sets: this.sets,
      evictions: this.evictions,
      hitRate: total === 0 ? 0 : Math.round((this.hits / total) * 1000) / 1000,
      name: 'thumbnail-l1'
    };
  }
}

module.exports = { MemoryThumbnailCache, DEFAULT_BUDGET };
