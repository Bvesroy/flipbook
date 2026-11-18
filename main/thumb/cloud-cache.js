/**
 * L3 — the cloud thumbnail cache.
 *
 * A PDF behind a link is expensive twice: fetching it and rendering it. Both
 * are avoided by caching the rendered page 1 against the document's identity
 * *and* its revision, where the revision comes from whatever the host gives us
 * — an ETag, a Drive revision id, a length, or the offline copy's validator.
 *
 * Two rules keep this honest:
 *
 *   - A thumbnail is only served when its recorded revision still matches the
 *     source. When the validators differ, the old image is stale and the caller
 *     re-renders; it is never shown for a different document.
 *   - When no validator exists at all (plain static host, no ETag), the entry
 *     is revalidated after a time-to-live instead of being trusted forever.
 *
 * Thumbnails live in their own directory. They are not part of the offline
 * document download pipeline and must never be counted as one: a cached 12 kB
 * preview is not a copy of the book.
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days for validator-less sources
const INDEX_VERSION = 1;

class CloudThumbnailCache {
  /**
   * @param {object} opts
   * @param {string} opts.dir            directory for cloud thumbnail images
   * @param {import('./disk-cache').DiskThumbnailCache} opts.disk
   * @param {number} [opts.ttlMs]        revalidation interval when no validator
   * @param {() => number} [opts.now]    injectable clock, for tests
   */
  constructor({ dir, disk, ttlMs = DEFAULT_TTL_MS, now = () => Date.now(), onEvent = null } = {}) {
    this.dir = dir;
    this.disk = disk;
    this.ttlMs = ttlMs;
    this.now = now;
    this.onEvent = onEvent;
    this.indexPath = path.join(dir, 'cloud-index.json');
    this.index = this._load();
    this._dirty = false;
    this._flushTimer = null;
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      if (raw && raw.version === INDEX_VERSION && raw.entries && typeof raw.entries === 'object') {
        return raw.entries;
      }
    } catch (_) {}
    return {};
  }

  _scheduleFlush() {
    this._dirty = true;
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this.flush();
    }, 120);
    if (typeof this._flushTimer.unref === 'function') this._flushTimer.unref();
  }

  flush() {
    if (!this._dirty) return false;
    this._dirty = false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.indexPath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify({ version: INDEX_VERSION, entries: this.index }, null, 1));
      fs.renameSync(tmp, this.indexPath);
      return true;
    } catch (err) {
      if (this.onEvent) {
        try {
          this.onEvent({ name: 'cloud-index-write-failed', error: err.message });
        } catch (_) {}
      }
      return false;
    }
  }

  /** Record/replace the cached revision for one remote identity. */
  record(identity, { key, variantKeys = [], etag = null, length = null, revision = null, url = null, pageCount = null, checkedAt = null }) {
    this.index[identity] = {
      key,
      variantKeys,
      etag,
      length,
      revision,
      url,
      pageCount,
      checkedAt: checkedAt || this.now(),
      cachedAt: this.index[identity] ? this.index[identity].cachedAt : this.now()
    };
    this._scheduleFlush();
  }

  /**
   * Decide what a cached cloud thumbnail is still good for.
   *
   * @returns {{state: 'missing'|'fresh'|'stale', key: string|null, reason: string}}
   */
  lookup(identity, { etag = null, length = null, revision = null } = {}) {
    const entry = this.index[identity];
    if (!entry) return { state: 'missing', key: null, reason: 'no-entry' };
    if (!this.disk.has(entry.key, 'grid') && !this.disk.has(entry.key, 'list') && !this.disk.has(entry.key, 'large')) {
      return { state: 'missing', key: null, reason: 'image-gone' };
    }
    if (revision && entry.revision && revision !== entry.revision) {
      return { state: 'stale', key: entry.key, reason: 'revision-changed' };
    }
    if (etag && entry.etag && etag !== entry.etag) {
      return { state: 'stale', key: entry.key, reason: 'etag-changed' };
    }
    if (length != null && entry.length != null && Number(length) !== Number(entry.length)) {
      return { state: 'stale', key: entry.key, reason: 'length-changed' };
    }
    if (!etag && !revision) {
      const age = this.now() - (entry.cachedAt || 0);
      if (age > this.ttlMs) return { state: 'stale', key: entry.key, reason: 'ttl-expired' };
    }
    return { state: 'fresh', key: entry.key, reason: 'validators-match' };
  }

  /** Note that a source was checked and has not changed. */
  touch(identity, validators = {}) {
    const entry = this.index[identity];
    if (!entry) return false;
    entry.checkedAt = this.now();
    if (validators.etag) entry.etag = validators.etag;
    if (validators.length != null) entry.length = Number(validators.length);
    if (validators.revision) entry.revision = validators.revision;
    this._scheduleFlush();
    return true;
  }

  forget(identity) {
    const entry = this.index[identity];
    if (!entry) return false;
    delete this.index[identity];
    this._scheduleFlush();
    if (this.disk && entry.key) this.disk.removeKey(entry.key);
    return true;
  }

  forgetKey(key) {
    for (const [identity, entry] of Object.entries(this.index)) {
      if (entry.key === key) {
        delete this.index[identity];
        this._dirty = true;
      }
    }
    this._scheduleFlush();
  }

  get(identity) {
    return this.index[identity] || null;
  }

  /** Entries whose source changed or whose TTL ran out, for background refresh. */
  staleEntries({ limit = 50 } = {}) {
    const out = [];
    for (const [identity, entry] of Object.entries(this.index)) {
      const present = this.disk && this.disk.has(entry.key, 'grid');
      const age = this.now() - (entry.cachedAt || 0);
      if (!present) out.push({ identity, entry, reason: 'image-gone' });
      else if (!entry.etag && !entry.revision && age > this.ttlMs) out.push({ identity, entry, reason: 'ttl-expired' });
      if (out.length >= limit) break;
    }
    return out;
  }

  stats() {
    const entries = Object.keys(this.index).length;
    let withEtag = 0;
    for (const entry of Object.values(this.index)) {
      if (entry.etag || entry.revision) withEtag++;
    }
    return { dir: this.dir, entries, withValidator: withEtag, ttlMs: this.ttlMs };
  }
}

module.exports = { CloudThumbnailCache, DEFAULT_TTL_MS };
