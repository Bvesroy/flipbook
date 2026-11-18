/**
 * L2 — the persistent thumbnail cache.
 *
 * One directory, one file per (document revision, size). Entries survive
 * restarts, so a book is rendered once in its life, not once per launch.
 *
 * Three properties matter more than speed here:
 *
 *   - A half-written file must never be read. Every write lands in a temp file
 *     and is renamed into place.
 *   - A corrupt file must cost one re-render, not a broken library. Every read
 *     checks the image magic bytes and the sidecar cheapness, and a bad entry
 *     is deleted instead of surfaced.
 *   - The directory must not grow without bound. Eviction is by last use, and
 *     it runs on idle, never on the path of a request.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = {
  jpeg: Buffer.from([0xff, 0xd8, 0xff]),
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47])
};

const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 180;

function sniffExtension(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer.subarray(0, 3).equals(MAGIC.jpeg)) return 'jpg';
  if (buffer.subarray(0, 4).equals(MAGIC.png)) return 'png';
  return null;
}

function contentTypeFor(ext) {
  return ext === 'png' ? 'image/png' : 'image/jpeg';
}

function writeAtomic(targetPath, buffer) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch (_) {}
    throw err;
  }
}

class DiskThumbnailCache {
  /**
   * @param {object} opts
   * @param {string} opts.dir       directory that holds image files
   * @param {number} [opts.maxBytes] budget for pruning
   * @param {(event: object) => void} [opts.onEvent] diagnostics hook
   */
  constructor({ dir, maxBytes = DEFAULT_MAX_BYTES, maxAgeMs = DEFAULT_MAX_AGE_MS, onEvent = null } = {}) {
    this.dir = dir;
    this.maxBytes = maxBytes;
    this.maxAgeMs = maxAgeMs;
    this.onEvent = onEvent;
    this.metaSuffix = '.meta.json';
    this.counters = { hits: 0, misses: 0, writes: 0, corrupt: 0, evictions: 0, writeErrors: 0 };
    fs.mkdirSync(dir, { recursive: true });
  }

  imagePath(key, variant, ext = 'jpg') {
    return path.join(this.dir, `${key}-${variant}.${ext}`);
  }

  metaPath(key) {
    return path.join(this.dir, `${key}${this.metaSuffix}`);
  }

  readMeta(key) {
    try {
      const raw = fs.readFileSync(this.metaPath(key), 'utf8');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  writeMeta(key, meta) {
    try {
      writeAtomic(this.metaPath(key), Buffer.from(JSON.stringify(meta), 'utf8'));
    } catch (err) {
      this.counters.writeErrors++;
      this._event('meta-write-failed', { key, error: err.message });
    }
  }

  /**
   * Read one variant. Returns `{ buffer, ext, meta, contentType }` or null.
   * A file that fails validation is removed so the next request re-renders
   * instead of failing forever.
   */
  read(key, variant) {
    const meta = this.readMeta(key);
    const entry = meta && meta.variants ? meta.variants[variant] : null;
    if (!entry) {
      this.counters.misses++;
      return null;
    }
    const file = this.imagePath(key, variant, entry.ext);
    let buffer;
    try {
      buffer = fs.readFileSync(file);
    } catch (_) {
      this.counters.misses++;
      return null;
    }
    const detected = sniffExtension(buffer);
    if (!detected || (entry.bytes && buffer.length !== entry.bytes)) {
      this.counters.corrupt++;
      this._event('corrupt-entry', { key, variant, expected: entry.bytes, got: buffer.length });
      this.remove(key, variant, entry.ext);
      this.counters.misses++;
      return null;
    }
    // Touch for LRU: mtime is what pruning sorts by.
    try {
      const now = new Date();
      fs.utimesSync(file, now, now);
    } catch (_) {}
    this.counters.hits++;
    return { buffer, ext: detected, contentType: contentTypeFor(detected), meta: { ...meta, variant: entry } };
  }

  /** Does a variant exist and look readable? Cheap: no image bytes are read. */
  has(key, variant) {
    const meta = this.readMeta(key);
    if (!meta || !meta.variants || !meta.variants[variant]) return false;
    try {
      return fs.statSync(this.imagePath(key, variant, meta.variants[variant].ext)).size > 0;
    } catch (_) {
      return false;
    }
  }

  /**
   * Write one variant plus its sidecar. `meta` describes the whole document
   * revision (source, version, page size, page count) and is merged.
   */
  write(key, variant, buffer, meta = {}) {
    const ext = sniffExtension(buffer);
    if (!ext) {
      this.counters.writeErrors++;
      this._event('refused-unrecognised-image', { key, variant, bytes: buffer ? buffer.length : 0 });
      return null;
    }
    const literalPath = this.imagePath(key, variant, ext);
    let saved = true;
    try {
      writeAtomic(literalPath, buffer);
    } catch (err) {
      saved = false;
      this.counters.writeErrors++;
      this._event('write-failed', { key, variant, error: err.message });
    }
    if (!saved) return null;

    const previous = this.readMeta(key) || {};
    const variants = { ...(previous.variants || {}) };
    variants[variant] = {
      ext,
      bytes: buffer.length,
      width: meta.width || null,
      height: meta.height || null,
      at: Date.now()
    };
    const merged = {
      key,
      source: meta.source || previous.source || null,
      version: meta.version || previous.version || null,
      pageCount: meta.pageCount != null ? meta.pageCount : (previous.pageCount != null ? previous.pageCount : null),
      aspectRatio: meta.aspectRatio || previous.aspectRatio || null,
      origWidth: meta.origWidth || previous.origWidth || null,
      origHeight: meta.origHeight || previous.origHeight || null,
      renderedAt: meta.renderedAt || previous.renderedAt || Date.now(),
      cloud: meta.cloud || previous.cloud || null,
      variants
    };
    this.writeMeta(key, merged);
    this.counters.writes++;
    return merged;
  }

  /** Remove one variant (and the sidecar when it was the last one). */
  remove(key, variant, ext = null) {
    const meta = this.readMeta(key);
    const entry = meta && meta.variants ? meta.variants[variant] : null;
    const targetExt = ext || (entry && entry.ext) || 'jpg';
    try {
      fs.unlinkSync(this.imagePath(key, variant, targetExt));
    } catch (_) {
      // try the other container before giving up
      for (const alt of ['jpg', 'png']) {
        if (alt === targetExt) continue;
        try {
          fs.unlinkSync(this.imagePath(key, variant, alt));
        } catch (_) {}
      }
    }
    if (meta && meta.variants) {
      delete meta.variants[variant];
      if (Object.keys(meta.variants).length === 0) {
        try {
          fs.unlinkSync(this.metaPath(key));
        } catch (_) {}
      } else {
        this.writeMeta(key, meta);
      }
    }
  }

  /** Remove every variant of a document revision. */
  removeKey(key) {
    const meta = this.readMeta(key);
    if (meta && meta.variants) {
      for (const [variant, entry] of Object.entries(meta.variants)) {
        try {
          fs.unlinkSync(this.imagePath(key, variant, entry.ext));
        } catch (_) {}
      }
    }
    try {
      fs.unlinkSync(this.metaPath(key));
    } catch (_) {}
    for (const variant of ['list', 'grid', 'large']) {
      for (const ext of ['jpg', 'png']) {
        try {
          fs.unlinkSync(this.imagePath(key, variant, ext));
        } catch (_) {}
      }
    }
  }

  /** Total bytes and file count held on disk. */
  usage() {
    let bytes = 0;
    let files = 0;
    let entries = 0;
    let newest = 0;
    let oldest = Infinity;
    let list;
    try {
      list = fs.readdirSync(this.dir, { withFileTypes: true });
    } catch (_) {
      return { bytes: 0, files: 0, entries: 0, newest: null, oldest: null };
    }
    for (const dirent of list) {
      if (!dirent.isFile()) continue;
      const full = path.join(this.dir, dirent.name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (_) {
        continue;
      }
      files++;
      bytes += stat.size;
      if (dirent.name.endsWith(this.metaSuffix)) {
        entries++;
        newest = Math.max(newest, stat.mtimeMs);
        oldest = Math.min(oldest, stat.mtimeMs);
      }
    }
    return {
      bytes,
      files,
      entries,
      newest: newest || null,
      oldest: Number.isFinite(oldest) ? oldest : null
    };
  }

  /**
   * Evict least-recently-used documents until the directory fits its budget.
   *
   * Eviction is per document key, not per file: a thumbnail and its sidecar are
   * one unit, and deleting only the image would leave bytes on disk that no
   * prune could ever reclaim. A key's recency is the youngest of its files, so
   * touching the grid variant keeps the whole family alive.
   */
  prune({ maxBytes = this.maxBytes, maxAgeMs = this.maxAgeMs, now = Date.now() } = {}) {
    let list;
    try {
      list = fs.readdirSync(this.dir, { withFileTypes: true });
    } catch (_) {
      return { removed: 0, freed: 0 };
    }

    const byKey = new Map();
    let total = 0;
    for (const dirent of list) {
      if (!dirent.isFile()) continue;
      const full = path.join(this.dir, dirent.name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch (_) {
        continue;
      }
      total += stat.size;

      if (dirent.name.includes('.tmp-')) {
        // A write that never completed, from a crash. Free to delete.
        try {
          fs.unlinkSync(full);
          total -= stat.size;
        } catch (_) {}
        continue;
      }

      const key = dirent.name.endsWith(this.metaSuffix)
        ? dirent.name.slice(0, -this.metaSuffix.length)
        : dirent.name.replace(/-[a-z]+\.[a-z0-9]+$/, '');
      let entry = byKey.get(key);
      if (!entry) {
        entry = { files: [], bytes: 0, youngest: 0 };
        byKey.set(key, entry);
      }
      entry.files.push(full);
      entry.bytes += stat.size;
      entry.youngest = Math.max(entry.youngest, stat.mtimeMs);
    }

    const order = Array.from(byKey.entries()).sort((a, b) => a[1].youngest - b[1].youngest);

    let removed = 0;
    let freed = 0;
    for (const [, entry] of order) {
      const expired = maxAgeMs > 0 && now - entry.youngest > maxAgeMs;
      if (total <= maxBytes && !expired) break;
      let deletedAll = true;
      for (const file of entry.files) {
        try {
          fs.unlinkSync(file);
        } catch (_) {
          deletedAll = false;
        }
      }
      if (deletedAll) {
        total -= entry.bytes;
        freed += entry.bytes;
        removed++;
        this.counters.evictions++;
      }
    }

    if (removed > 0) this._event('pruned', { removed, freed });
    return { removed, freed };
  }

  /** Move aside entries written by the pre-engine cache so they can be reused. */
  adoptLegacyFile(legacyPath, key, variant, meta) {
    try {
      const buffer = fs.readFileSync(legacyPath);
      if (!sniffExtension(buffer)) return false;
      return !!this.write(key, variant, buffer, meta);
    } catch (_) {
      return false;
    }
  }

  stats() {
    return { dir: this.dir, ...this.counters, ...this.usage() };
  }

  _event(name, payload) {
    if (!this.onEvent) return;
    try {
      this.onEvent({ name, ...payload });
    } catch (_) {}
  }
}

module.exports = { DiskThumbnailCache, sniffExtension, contentTypeFor, writeAtomic, DEFAULT_MAX_BYTES };
