/* ============================================================================
   Duplicate identity for the unified library.

   "The same document in two places" can mean three different things, and the
   All Files view is only honest if it distinguishes them:

   1. **Byte-identical.** Both files hash to the same SHA-256. This is a fact,
      and the rows are collapsed without a warning.
   2. **Same provider object.** The same Drive file id, Dropbox id or Graph id
      seen twice. Also a fact, and it is already prevented by the UNIQUE
      (account_id, remote_id) on cloud_items.
   3. **Looks the same.** Same title, author and size, no hash. That is a
      guess. It is surfaced as a *possible* duplicate and never auto-collapsed,
      because collapsing a wrong guess hides a document.

   The optimisation that makes this affordable: hash only files whose *size*
   collides with another file. A library of 10,000 PDFs has almost no size
   collisions, so the hashing pass touches a handful of files rather than
   reading ten gigabytes. The size is also the cheapest possible filter — it
   comes from the books row, already loaded.

   Cross-provider hashes are never compared. Drive gives MD5, Dropbox gives its
   own tree hash, OneDrive gives SHA-256 or QuickXor; `providerHashKind` travels
   with the value and a comparison between different kinds is refused rather
   than approximated.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { CloudError } = require('./errors');
const { ERROR_CODES, DUPLICATE_REASONS } = require('./constants');

const HASH_CHUNK = 1024 * 1024;
/** Beyond this a file is only hashed when the caller explicitly asks for it. */
const BIG_FILE_BYTES = 1024 * 1024 * 1024;

/** Stream a file through SHA-256 without holding it in memory. */
async function hashFile(filePath, { signal, maxBytes = Infinity } = {}) {
  const stat = await fsp.stat(filePath);
  if (stat.size > maxBytes) {
    throw new CloudError(ERROR_CODES.QUOTA, 'That file is too large to hash in this pass.', {
      details: { size: stat.size, maxBytes }
    });
  }
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath, { highWaterMark: HASH_CHUNK });
  let read = 0;
  try {
    for await (const chunk of stream) {
      if (signal && signal.aborted) {
        stream.destroy();
        throw new CloudError(ERROR_CODES.CANCELLED, 'Hashing was cancelled.');
      }
      read += chunk.length;
      hash.update(chunk);
    }
  } finally {
    stream.destroy();
  }
  return { sha256: hash.digest('hex'), sizeBytes: read, mtimeMs: stat.mtimeMs };
}

/** The file a book's bytes live in right now: its own path or its offline copy. */
function sourceFileFor(book) {
  if (!book) return null;
  const candidates = [book.offline_copy_path, book.offlineCopyPath, book.path].filter(Boolean);
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    if (/^[a-z]+:\/\//i.test(candidate) && !candidate.startsWith('file://')) continue;
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return { path: candidate, size: stat.size, mtimeMs: stat.mtimeMs };
    } catch (_) {}
  }
  return null;
}

/**
 * @param {object} options
 * @param {object} options.store  the library store (listAll, getBook)
 * @param {object} options.repo   the cloud repo
 * @param {Function} [options.log]
 * @param {Function} [options.onProgress] ({ phase, done, total })
 */
function createDeduper(options = {}) {
  const { store, repo } = options;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

  /** Hash one book, using the cached hash when the file has not moved. */
  async function ensureHash(book, { force = false, signal, maxBytes = BIG_FILE_BYTES } = {}) {
    const source = sourceFileFor(book);
    if (!source) return null;
    const cached = repo.hashes.get(book.id);
    if (!force && cached && cached.sha256 && cached.sizeBytes === source.size && cached.mtimeMs === source.mtimeMs) {
      return cached;
    }
    try {
      const result = await hashFile(source.path, { signal, maxBytes });
      repo.hashes.set(book.id, result);
      return { bookId: book.id, ...result };
    } catch (err) {
      // An unreadable file is not a duplicate and not an error the library
      // should shout about; it is simply unhashable in this pass.
      log(`cloud: could not hash book ${book.id}: ${err && err.code ? err.code : err && err.message}`);
      return null;
    }
  }

  /**
   * Find duplicate pairs.
   *
   * @param {object} [scanOptions]
   * @param {boolean} [scanOptions.full] hash big files too
   * @param {AbortSignal} [scanOptions.signal]
   * @param {number} [scanOptions.limit] stop after this many hashes
   */
  async function scan(scanOptions = {}) {
    const books = store.listAll({}) || [];
    const bySize = new Map();
    for (const book of books) {
      const size = Number(book.size_bytes) || 0;
      if (!size) continue;
      if (!bySize.has(size)) bySize.set(size, []);
      bySize.get(size).push(book);
    }

    const candidates = [];
    for (const group of bySize.values()) {
      if (group.length > 1) candidates.push(...group);
    }

    // Provider-native hashes: comparable only within the same kind, and only
    // for rows that already carry a book.
    const providerGroups = new Map();
    for (const book of books) {
      if (!book.cloud_account_id) continue;
      let item = null;
      try {
        item = repo.items.byBook(book.id);
      } catch (_) {}
      if (!item || !item.providerHash || !item.providerHashKind) continue;
      const key = `${item.providerHashKind}:${item.providerHash}`;
      if (!providerGroups.has(key)) providerGroups.set(key, []);
      providerGroups.get(key).push({ book, item });
    }

    let hashed = 0;
    let pairs = 0;
    const clusters = new Map();
    const limit = Number.isFinite(scanOptions.limit) ? scanOptions.limit : Infinity;

    for (let index = 0; index < candidates.length; index += 1) {
      if (scanOptions.signal && scanOptions.signal.aborted) break;
      if (hashed >= limit) break;
      const book = candidates[index];
      const hash = await ensureHash(book, {
        signal: scanOptions.signal,
        maxBytes: scanOptions.full ? Infinity : BIG_FILE_BYTES
      });
      onProgress({ phase: 'hashing', done: index + 1, total: candidates.length });
      if (!hash) continue;
      hashed += 1;
      const key = `${hash.sha256}:${hash.sizeBytes}`;
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(book);
    }

    const localIds = new Set(books.filter((b) => (b.origin || b.source) !== 'remote').map((b) => b.id));

    for (const cluster of clusters.values()) {
      if (cluster.length < 2) continue;
      // Prefer a local row as the primary: it opens without a network call and
      // its path is a real file the user can find.
      const sorted = cluster.slice().sort((a, b) => {
        const aLocal = localIds.has(a.id) ? 0 : 1;
        const bLocal = localIds.has(b.id) ? 0 : 1;
        if (aLocal !== bLocal) return aLocal - bLocal;
        return a.id - b.id;
      });
      const primary = sorted[0];
      for (const duplicate of sorted.slice(1)) {
        repo.duplicates.upsert({
          primaryBookId: primary.id,
          duplicateBookId: duplicate.id,
          reason: DUPLICATE_REASONS.CONTENT_HASH,
          confidence: 1
        });
        pairs += 1;
      }
    }

    for (const group of providerGroups.values()) {
      if (group.length < 2) continue;
      const sorted = group.slice().sort((a, b) => {
        const aLocal = localIds.has(a.book.id) ? 0 : 1;
        const bLocal = localIds.has(b.book.id) ? 0 : 1;
        if (aLocal !== bLocal) return aLocal - bLocal;
        return a.book.id - b.book.id;
      });
      for (const entry of sorted.slice(1)) {
        repo.duplicates.upsert({
          primaryBookId: sorted[0].book.id,
          duplicateBookId: entry.book.id,
          reason: DUPLICATE_REASONS.PROVIDER_ID,
          confidence: 1
        });
        pairs += 1;
      }
    }

    log(`cloud: duplicate scan hashed ${hashed}/${candidates.length} size-colliding books, ${pairs} pairs`);
    return {
      candidates: candidates.length,
      hashed,
      clusters: clusters.size,
      pairs,
      // Metadata-only matches are reported, never collapsed.
      probable: await probableDuplicates(books)
    };
  }

  /**
   * Title+author+size agreement with no hash behind it. Returned for display
   * only; the caller must not merge these rows.
   */
  async function probableDuplicates(books) {
    const key = (book) => [
      String(book.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
      String(book.author || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
      Number(book.size_bytes) || 0
    ].join('|');
    const groups = new Map();
    for (const book of books) {
      const k = key(book);
      if (!k || k.startsWith('|') || !Number(book.size_bytes)) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(book);
    }
    const out = [];
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const ids = group.map((b) => b.id);
      const already = repo.duplicates.list().some((pair) => ids.includes(pair.primaryBookId) && ids.includes(pair.duplicateBookId));
      if (already) continue;
      out.push({
        reason: DUPLICATE_REASONS.METADATA,
        confidence: 0.5,
        bookIds: ids,
        title: group[0].title,
        sizeBytes: Number(group[0].size_bytes)
      });
    }
    return out.slice(0, 100);
  }

  /** Canonical id for a book: the primary of its duplicate group, or itself. */
  function canonicalId(bookId) {
    const map = repo.duplicates.map();
    return map[bookId] || bookId;
  }

  /**
   * Collapse a duplicate pair permanently (the user chose "Keep one").
   * Only the mapping is dismissed; both rows and both files survive.
   */
  function forget(bookId) {
    repo.duplicates.clearFor(bookId);
    return true;
  }

  return { scan, ensureHash, canonicalId, forget, probableDuplicates, sourceFileFor };
}

module.exports = { createDeduper, hashFile, sourceFileFor, BIG_FILE_BYTES };
