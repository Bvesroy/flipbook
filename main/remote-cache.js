// Persistent cache for byte ranges of a cloud document.
//
// A cloud PDF is read by fetching byte windows, and the same windows are asked
// for again and again: on the first open, on every page turn, and on every
// future open of the same book. This module keeps those windows on disk so a
// second open issues no network requests at all for the parts already seen.
//
// Design rules, each learned from a failure mode:
//
//  * One file per contiguous segment, written to a temp name and renamed into
//    place. A crash mid-write therefore leaves either the old segment or the
//    new one, never a half-written window that would render as corruption.
//
//  * The index is metadata, never truth. Every segment is validated against its
//    file size before use, and a mismatch is treated as a cache miss. A stale
//    index can cost a refetch; it can never serve wrong bytes.
//
//  * Segments are keyed to a document revision (ETag / Last-Modified / length).
//    When the revision changes the whole directory is dropped, because mixing
//    bytes from two revisions produces a PDF that is subtly, silently wrong.
//
//  * This is *not* an offline copy. An offline copy is a whole file the user
//    asked for and Flipbook owns; this is a disposable read cache. They live in
//    different directories and have different lifecycles, and nothing here ever
//    sets a book's offline state.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const CACHE_VERSION = 2;
const MAX_SEGMENT_BYTES = 4 * 1024 * 1024; // merging cap for adjacent segments
const META_FLUSH_MS = 250;

function hashKey(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 20);
}

/** Filesystem-safe directory name for a book key, stable across launches. */
function dirNameFor(bookKey) {
  const readable = String(bookKey || 'unknown')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .slice(0, 60);
  return `${readable}-${hashKey(bookKey)}`;
}

function revisionOf(meta) {
  if (!meta) return null;
  return [meta.length, meta.etag || '', meta.lastModified || ''].join('|');
}

class SegmentCache {
  /**
   * @param {string} dir  directory that holds this document's segments
   */
  constructor(dir) {
    this.dir = dir;
    this.meta = null;
    this.segments = [];      // [{ start, end, file }]  end exclusive
    this._queue = Promise.resolve();
    this._flushTimer = null;
    this.hits = 0;
    this.misses = 0;
    this.bytesServed = 0;
  }

  /** Read the on-disk index. Missing or corrupt metadata is simply "no cache". */
  static async open(dir) {
    const cache = new SegmentCache(dir);
    await cache.loadIndex();
    return cache;
  }

  static openSync(dir) {
    const cache = new SegmentCache(dir);
    const metaPath = path.join(dir, 'meta.json');
    try {
      const raw = fs.readFileSync(metaPath, 'utf8');
      cache.#adopt(JSON.parse(raw));
    } catch (_) {
      cache.meta = null;
      cache.segments = [];
    }
    return cache;
  }

  #adopt(meta) {
    if (!meta || meta.version !== CACHE_VERSION) return;
    this.meta = meta;
    const segments = Array.isArray(meta.segments) ? meta.segments : [];
    this.segments = segments
      .filter((s) => s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.end > s.start)
      .map((s) => ({ start: s.start, end: s.end, file: s.file }));
  }

  async loadIndex() {
    try {
      const raw = await fsp.readFile(path.join(this.dir, 'meta.json'), 'utf8');
      this.#adopt(JSON.parse(raw));
    } catch (_) {
      this.meta = null;
      this.segments = [];
    }
    await this.#dropMissingFiles();
    await this.#dropTempFiles();
    return this;
  }

  /** Document descriptor as learned from the network, if a revision matches. */
  get descriptor() {
    if (!this.meta) return null;
    return {
      length: this.meta.length,
      etag: this.meta.etag || null,
      lastModified: this.meta.lastModified || null,
      contentType: this.meta.contentType || 'application/pdf',
      fileName: this.meta.fileName || null,
      supportsRange: this.meta.supportsRange !== false
    };
  }

  get revision() {
    return revisionOf(this.meta);
  }

  get bytesCached() {
    return this.segments.reduce((n, s) => n + (s.end - s.start), 0);
  }

  /** True when the cache holds metadata for a whole, plausible document. */
  get usable() {
    return !!(this.meta && Number.isInteger(this.meta.length) && this.meta.length > 0);
  }

  /**
   * True when this cache can answer offset questions at all.
   *
   * `usable` is about the *document*: it needs a length before a reader may
   * trust it. Segments themselves are addressed purely by byte offset, so a
   * cache that stored bytes before any metadata was known — which is what a
   * tail-first read does — can still serve those bytes. Gating reads on `usable`
   * threw those segments away on restart.
   */
  get addressable() {
    return Boolean(this.meta || this.segments.length);
  }

  /**
   * Which parts of [start, end) are on disk and which must be fetched.
   * `end` is exclusive, matching the rest of the streaming code.
   */
  plan(start, end) {
    const holes = [];
    const hits = [];
    if (!this.addressable || end <= start) {
      return { hits, holes: [[start, end]] };
    }
    const covering = this.segments
      .filter((s) => s.end > start && s.start < end)
      .sort((a, b) => a.start - b.start);

    let cursor = start;
    for (const seg of covering) {
      const from = Math.max(seg.start, start);
      const to = Math.min(seg.end, end);
      if (from > cursor) holes.push([cursor, from]);
      // `segStart` is the offset of the file's first byte: a hit can begin in
      // the middle of a segment, and copying from hit.start would read the wrong
      // part of the file.
      if (to > from) {
        hits.push({ start: from, end: to, file: seg.file, segStart: seg.start, segEnd: seg.end });
      }
      cursor = Math.max(cursor, to);
    }
    if (cursor < end) holes.push([cursor, end]);
    return { hits, holes };
  }

  /** Read a window that is fully cached, or null when it is not. */
  async read(start, end) {
    const { hits, holes } = this.plan(start, end);
    if (holes.length || !hits.length) {
      this.misses++;
      return null;
    }
    const out = Buffer.alloc(end - start);
    for (const hit of hits) {
      const buf = await fsp.readFile(path.join(this.dir, hit.file));
      if (buf.length !== hit.segEnd - hit.segStart) {
        // The file shrank or was truncated by another process: treat as a miss
        // rather than serving a short window into the caller's buffer.
        await this.forgetFile(hit.file);
        this.misses++;
        return null;
      }
      buf.copy(out, hit.start - start, hit.start - hit.segStart, hit.end - hit.segStart);
    }
    this.hits++;
    this.bytesServed += out.length;
    return out;
  }

  /** Store bytes fetched for [start, start+buffer.length). */
  async store(start, buffer) {
    if (!buffer || !buffer.length) return;
    // Clamp to the document length once it is known; before that, the bytes are
    // still worth keeping because a later read addresses them by offset.
    const limit = Number.isInteger(this.meta && this.meta.length) && this.meta.length > 0
      ? this.meta.length
      : Infinity;
    const end = Math.min(start + buffer.length, limit);
    if (end <= start) return;

    const run = async () => {
      await fsp.mkdir(this.dir, { recursive: true });
      const file = `seg-${start}-${end}.bin`;
      const tmp = path.join(this.dir, `${file}.tmp`);
      await fsp.writeFile(tmp, buffer.subarray(0, end - start));
      await fsp.rename(tmp, path.join(this.dir, file));
      this.#insert({ start, end, file });
      await this.#compact();
      this.scheduleFlush();
    };
    this._queue = this._queue.then(run, run);
    return this._queue;
  }

  #insert(segment) {
    const kept = [];
    for (const existing of this.segments) {
      if (existing.end <= segment.start || existing.start >= segment.end) {
        kept.push(existing);
      } else if (existing.start >= segment.start && existing.end <= segment.end) {
        // Fully covered by the new segment: drop the old file.
        void fsp.unlink(path.join(this.dir, existing.file)).catch(() => {});
      } else {
        kept.push(existing);
      }
    }
    kept.push(segment);
    kept.sort((a, b) => a.start - b.start);
    this.segments = kept;
  }

  /** Merge neighbours so a long read session does not leave thousands of files. */
  async #compact() {
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i + 1 < this.segments.length; i++) {
        const a = this.segments[i];
        const b = this.segments[i + 1];
        if (a.end !== b.start) continue;
        const size = b.end - a.start;
        if (size > MAX_SEGMENT_BYTES) continue;
        const file = `seg-${a.start}-${b.end}.bin`;
        const tmp = path.join(this.dir, `${file}.tmp`);
        try {
          const head = await fsp.readFile(path.join(this.dir, a.file));
          const tail = await fsp.readFile(path.join(this.dir, b.file));
          if (head.length !== a.end - a.start || tail.length !== b.end - b.start) break;
          await fsp.writeFile(tmp, Buffer.concat([head, tail]));
          await fsp.rename(tmp, path.join(this.dir, file));
          await fsp.unlink(path.join(this.dir, a.file)).catch(() => {});
          await fsp.unlink(path.join(this.dir, b.file)).catch(() => {});
          this.segments.splice(i, 2, { start: a.start, end: b.end, file });
          merged = true;
        } catch (_) {
          break;
        }
      }
    }
  }

  async forgetFile(file) {
    this.segments = this.segments.filter((s) => s.file !== file);
    await fsp.unlink(path.join(this.dir, file)).catch(() => {});
    this.scheduleFlush();
  }

  /** Write the descriptor. Called once the document's size/revision is known. */
  async setMeta(patch) {
    const next = {
      version: CACHE_VERSION,
      createdAt: (this.meta && this.meta.createdAt) || Date.now(),
      ...this.meta,
      ...patch,
      updatedAt: Date.now()
    };
    if (this.meta && revisionOf(this.meta) !== revisionOf(next)) {
      // Different revision: old segments are from another document version.
      await this.clearSegments();
    }
    this.meta = next;
    await this.flush();
  }

  scheduleFlush() {
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      if (this._onFlushError) return;
      this.flush().catch(() => {});
    }, META_FLUSH_MS);
    if (typeof this._flushTimer.unref === 'function') this._flushTimer.unref();
  }

  async flush() {
    // Wait for segment writes in flight: writing the index before the files
    // exist would advertise bytes that are not on disk yet.
    if (this._queue) await this._queue.catch(() => {});
    if (!this.meta && !this.segments.length) return;
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    const meta = {
      version: CACHE_VERSION,
      ...(this.meta || {}),
      segments: this.segments.map(({ start, end, file }) => ({ start, end, file }))
    };
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      const tmp = path.join(this.dir, 'meta.json.tmp');
      await fsp.writeFile(tmp, JSON.stringify(meta));
      await fsp.rename(tmp, path.join(this.dir, 'meta.json'));
      this.meta = meta;
    } catch (_) {
      /* a cache that cannot write its index is still a working read cache */
    }
  }

  /**
   * Remove half-written files from an interrupted run.
   *
   * A segment is written to `<name>.tmp` and renamed into place, so a `.tmp`
   * left on disk belongs to a write that never finished and can never be read.
   * Without this they accumulate for the life of the cache.
   */
  async #dropTempFiles() {
    let names = [];
    try {
      names = await fsp.readdir(this.dir);
    } catch (_) {
      return;
    }
    await Promise.all(
      names
        .filter((name) => name.endsWith('.tmp'))
        .map((name) => fsp.unlink(path.join(this.dir, name)).catch(() => {}))
    );
  }

  async #dropMissingFiles() {
    if (!this.segments.length) return;
    const survivors = [];
    for (const seg of this.segments) {
      try {
        const stat = await fsp.stat(path.join(this.dir, seg.file));
        if (stat.size === seg.end - seg.start) survivors.push(seg);
      } catch (_) {
        /* vanished */
      }
    }
    this.segments = survivors;
  }

  async clearSegments() {
    for (const seg of this.segments) {
      await fsp.unlink(path.join(this.dir, seg.file)).catch(() => {});
    }
    this.segments = [];
    await this.flush();
  }

  async clear() {
    this.segments = [];
    this.meta = null;
    await fsp.rm(this.dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * A directory of segment caches, one per book.
 * `maxBytes` bounds the whole cache; least-recently-written books are pruned.
 */
function createRemoteCache({ dir, maxBytes = 512 * 1024 * 1024, log = () => {} } = {}) {
  if (!dir) throw new Error('remote cache needs a directory');
  const openCaches = new Map();

  const cacheDirFor = (bookKey) => path.join(dir, dirNameFor(bookKey));

  async function open(bookKey) {
    const key = String(bookKey);
    if (openCaches.has(key)) return openCaches.get(key);
    const cache = await SegmentCache.open(cacheDirFor(key));
    openCaches.set(key, cache);
    return cache;
  }

  function openSync(bookKey) {
    const key = String(bookKey);
    if (openCaches.has(key)) return openCaches.get(key);
    const cache = SegmentCache.openSync(cacheDirFor(key));
    openCaches.set(key, cache);
    return cache;
  }

  /** The book keys that currently hold cached segments. */
  function books() {
    return [...openCaches.keys()].filter((key) => {
      const cache = openCaches.get(key);
      return cache && cache.segments && cache.segments.length > 0;
    });
  }

  /** Total bytes and document count currently on disk. */
  async function usage() {
    let total = 0;
    let entries = 0;
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch (_) {
      return { bytes: 0, entries: 0, dir };
    }
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        const stat = await fsp.stat(full);
        if (!stat.isDirectory()) continue;
        entries++;
        total += await directorySize(full);
      } catch (_) {
        /* raced with a prune */
      }
    }
    return { bytes: total, entries, dir };
  }

  async function directorySize(full) {
    let sum = 0;
    const names = await fsp.readdir(full).catch(() => []);
    for (const name of names) {
      const stat = await fsp.stat(path.join(full, name)).catch(() => null);
      if (stat && stat.isFile()) sum += stat.size;
    }
    return sum;
  }

  /** Drop least-recently-used books until the cache fits inside maxBytes. */
  async function prune() {
    const names = await fsp.readdir(dir).catch(() => []);
    const stats = [];
    for (const name of names) {
      const full = path.join(dir, name);
      const stat = await fsp.stat(full).catch(() => null);
      if (!stat || !stat.isDirectory()) continue;
      stats.push({ name, full, mtimeMs: stat.mtimeMs, bytes: await directorySize(full) });
    }
    let total = stats.reduce((n, s) => n + s.bytes, 0);
    if (total <= maxBytes) return { removed: 0, bytes: total };
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let removed = 0;
    for (const entry of stats) {
      if (total <= maxBytes) break;
      await fsp.rm(entry.full, { recursive: true, force: true }).catch(() => {});
      total -= entry.bytes;
      removed++;
      log(`pruned ${entry.name} (${entry.bytes} bytes)`);
    }
    return { removed, bytes: total };
  }

  async function clear(bookKey) {
    if (bookKey != null) {
      const key = String(bookKey);
      const cache = openCaches.get(key) || (await open(key));
      await cache.clear();
      openCaches.delete(key);
      return;
    }
    openCaches.clear();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  return { dir, cacheDirFor, open, openSync, books, usage, prune, clear, maxBytes };
}

module.exports = { createRemoteCache, SegmentCache, dirNameFor, CACHE_VERSION, MAX_SEGMENT_BYTES };
