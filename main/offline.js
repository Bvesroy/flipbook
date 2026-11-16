// Offline copies of cloud books.
//
// A cloud book (`origin = 'remote'`) streams from a share link and never touches
// disk. "Make Available Offline" materialises exactly one copy of that file
// under the project's dedicated directory:
//
//     <project>/.flipbook/offline/<bookId>.offline-copy.pdf
//
// and records the mapping in the book's own row (`offline_copy_*`,
// `offline_state`). This module is the only writer of those columns, per
// docs/flipbook-feature-contract.md §3.3.
//
// The copy is an *asset* of the remote book, never a second book: it has no row
// of its own, no title, no progress, and never appears in the library alone.
//
// Lifecycle (books.offline_state):
//   none -> downloading -> complete      (bytes flushed and validated)
//                       -> none          (cancelled or failed; .part deleted)
//   complete -> none                     (Remove Offline Copy; cloud original
//                                         and every anchor/bookmark/progress
//                                         survive untouched)
//
// Nothing here claims a book is offline-ready before the bytes are on disk and
// have passed validation: the state only becomes `complete` after the verified
// `.part` is renamed into place.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/** Directory inside the project root that holds every offline copy. */
const OFFLINE_DIR = path.join('.flipbook', 'offline');

/** Refuse to start a download larger than this. */
const MAX_OFFLINE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

/** Kept free on the volume beyond the file itself so the copy is still usable. */
const DISK_HEADROOM = 32 * 1024 * 1024; // 32 MiB

/** Progress is emitted at most this often, plus always on completion. */
const PROGRESS_INTERVAL_MS = 250;

const PDF_MAGIC = Buffer.from('%PDF-');

// ------------------------------- locations ---------------------------------

/**
 * Resolve the offline directory for a project root.
 * `FLIPBOOK_OFFLINE_DIR` wins so tests and the QA harness never write into the
 * real project tree.
 */
function offlineDirFor(projectRoot) {
  if (process.env.FLIPBOOK_OFFLINE_DIR) return path.resolve(process.env.FLIPBOOK_OFFLINE_DIR);
  const root = projectRoot
    || process.env.FLIPBOOK_PROJECT_ROOT
    || path.resolve(__dirname, '..');
  return path.join(root, OFFLINE_DIR);
}

/** Create the directory when it is needed, and nothing more. */
function ensureOfflineDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    if (err.code !== 'EEXIST') {
      const wrapped = new Error(`Cannot create offline storage directory at ${dir}: ${err.message}`);
      wrapped.code = err.code;
      throw wrapped;
    }
  }
  return dir;
}

/** Derive the file extension for a book row, defaulting to pdf. */
function extFor(row) {
  if (!row) return 'pdf';
  if (row.format) {
    const f = String(row.format).replace(/^\./, '').toLowerCase();
    if (f && f !== 'unknown') return f;
  }
  const source = row.remote_url || row.remoteUrl || row.path || '';
  if (source) {
    try {
      const pathname = source.includes('://') ? new URL(source).pathname : source.split('?')[0].split('#')[0];
      const ext = path.extname(pathname).replace(/^\./, '').toLowerCase();
      if (ext && ext.length >= 2 && ext.length <= 5) return ext;
    } catch (e) {
      /* fallback to pdf */
    }
  }
  return 'pdf';
}

/** The published path for a book's offline copy. One book, one file. Preserves file extension. */
function copyPathFor(dir, bookId, ext = 'pdf') {
  const id = Number(bookId);
  if (!Number.isFinite(id)) throw new Error('An offline copy needs a numeric book id');
  const cleanExt = String(ext || 'pdf').replace(/^\./, '').toLowerCase() || 'pdf';
  return path.join(dir, `${id}.offline-copy.${cleanExt}`);
}

/** The in-progress download. Never readable as an offline copy. */
function partPathFor(dir, bookId) {
  return path.join(dir, `${Number(bookId)}.part`);
}

// ------------------------------- integrity ---------------------------------

/** SHA-256 of a file, streamed so a 600 MB book never lands in memory. */
function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let read;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Validate a finished download before it may be published.
 *
 * Checks, in order: the file exists, is non-empty, matches the expected byte
 * count when one is known, carries the PDF header, and still has its trailing
 * %%EOF (a truncated transfer usually loses it). Only a file passing every
 * applicable check is allowed to become the offline copy.
 *
 * @returns {{ok:boolean, reason?:string, sizeBytes?:number, sha256?:string}}
 */
function checkIntegrity(filePath, { expectedBytes = null, format = 'pdf' } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return { ok: false, reason: 'The downloaded file is missing.' };
  }
  if (!stat.size) return { ok: false, reason: 'The download produced an empty file.' };

  if (expectedBytes != null && expectedBytes > 0 && stat.size !== expectedBytes) {
    return {
      ok: false,
      reason: `The download is ${stat.size} bytes but ${expectedBytes} were expected.`
    };
  }

  const cleanFormat = String(format || 'pdf').toLowerCase().replace(/^\./, '');
  if (cleanFormat === 'pdf') {
    const head = Buffer.alloc(Math.min(1024, stat.size));
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, head, 0, head.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head.indexOf(PDF_MAGIC) === -1) {
      return { ok: false, reason: 'The downloaded file is not a PDF.' };
    }

    const tail = Buffer.alloc(Math.min(2048, stat.size));
    const fd2 = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd2, tail, 0, tail.length, Math.max(0, stat.size - tail.length));
    } finally {
      fs.closeSync(fd2);
    }
    if (tail.indexOf(Buffer.from('%%EOF')) === -1) {
      return { ok: false, reason: 'The download looks truncated (no PDF trailer).' };
    }
  } else if (cleanFormat === 'epub') {
    const head = Buffer.alloc(Math.min(4, stat.size));
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, head, 0, head.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 0x03 || head[3] !== 0x04) {
      return { ok: false, reason: 'The downloaded file is not a valid EPUB archive.' };
    }
  }

  return { ok: true, sizeBytes: stat.size, sha256: hashFile(filePath) };
}

/**
 * Cheap validation of an existing offline copy, used when reading and when
 * reconciling at startup. Never hashes: a size comparison against the recorded
 * byte count plus a readable PDF header is enough to trust a file we wrote.
 */
function validateExisting(filePath, recordedBytes, format = 'pdf') {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return { ok: false, reason: 'missing' };
  }
  if (!stat.size) return { ok: false, reason: 'empty' };
  if (recordedBytes != null && recordedBytes > 0 && stat.size !== recordedBytes) {
    return { ok: false, reason: 'size-changed' };
  }
  const cleanFormat = String(format || 'pdf').toLowerCase().replace(/^\./, '');
  if (cleanFormat === 'pdf') {
    const head = Buffer.alloc(Math.min(1024, stat.size));
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, head, 0, head.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head.indexOf(PDF_MAGIC) === -1) return { ok: false, reason: 'not-a-pdf' };
  }
  return { ok: true, sizeBytes: stat.size };
}

// ------------------------------ disk space ---------------------------------

/** Free bytes on the volume holding `dir`, or null when the platform cannot say. */
function freeSpace(dir) {
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(dir);
      if (st && typeof st.bavail === 'number' && typeof st.bsize === 'number') {
        return st.bavail * st.bsize;
      }
    }
  } catch (err) {
    /* not supported here; callers treat null as "unknown, do not block" */
  }
  return null;
}

/**
 * Pre-flight disk check. Returns a message when the download would not fit,
 * or null when there is room (or when the free space is unknown).
 */
function assertDiskSpace(dir, expectedBytes) {
  const free = freeSpace(dir);
  if (free == null) return null;
  const need = (Number.isFinite(expectedBytes) && expectedBytes > 0 ? expectedBytes : 0) + DISK_HEADROOM;
  if (free < need) {
    const mb = (n) => `${Math.round(n / 1048576)} MB`;
    return `Not enough disk space: ${mb(free)} free, about ${mb(need)} needed.`;
  }
  return null;
}

// -------------------------------- usage ------------------------------------

/** Total bytes and per-book sizes for every published offline copy. */
function offlineUsage(store) {
  const rows = store.listAll({});
  const byBook = [];
  let bytes = 0;
  for (const row of rows) {
    if (row.offline_state !== 'complete' || !row.offline_copy_path) continue;
    let size = row.offline_copy_bytes || 0;
    try {
      size = fs.statSync(row.offline_copy_path).size;
    } catch (err) {
      size = 0;
    }
    if (!size) continue;
    bytes += size;
    byBook.push({ bookId: row.id, bytes: size });
  }
  return { count: byBook.length, bytes, byBook };
}

// ------------------------------- downloads ---------------------------------

/**
 * Build the downloader for one offline directory.
 *
 * @param {object} opts
 * @param {string} opts.dir            absolute offline directory
 * @param {function} [opts.onProgress] ({ bookId, received, total, phase }) => void
 * @param {function} [opts.onChange]   (bookId, row) => void, after a state change
 * @param {function} [opts.fetchImpl]  injected fetch, for tests
 */
function createOfflineDownloader({
  dir = offlineDirFor(),
  onProgress = null,
  onChange = null,
  fetchImpl = null
} = {}) {
  const offlineDir = ensureOfflineDir(dir);
  const doFetch = fetchImpl || ((...args) => fetch(...args));

  // bookId -> { controller, received, startedAt }. Presence means "live job".
  const active = new Map();

  const emitProgress = (payload) => {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress(payload);
    } catch (err) {
      /* a listener must never break a download */
    }
  };

  const emitChange = (bookId, row) => {
    if (typeof onChange !== 'function') return;
    try {
      onChange(bookId, row);
    } catch (err) {
      /* ditto */
    }
  };

  /**
   * Publish the terminal state for a book. Every exit path goes through here so
   * the row and the disk never disagree.
   */
  function settle(store, bookId, patch) {
    const row = store.updateBook(bookId, patch) || store.getBook(bookId);
    emitChange(bookId, row);
    return row;
  }

  function unlinkQuietly(filePath) {
    try {
      fs.unlinkSync(filePath);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  /**
   * Download a cloud book's bytes to the offline directory.
   *
   * @param {object} ctx     { store }
   * @param {number} bookId
   * @param {object} [opts]  { signal, force }
   * @returns {Promise<object>} the updated books row
   */
  async function downloadOffline(ctx, bookId, { signal = null, force = false } = {}) {
    const store = ctx && ctx.store;
    if (!store) throw new Error('downloadOffline needs a store');
    const id = Number(bookId);
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found');
    if ((row.origin || row.source) !== 'remote') {
      throw new Error('That book is already stored on this Mac.');
    }
    if (!row.remote_url && !row.remoteUrl) throw new Error('This book has no link to download from.');
    const source = row.remote_url || row.remoteUrl;
    const ext = extFor(row);

    // Already downloaded and still intact: nothing to do. This is what stops a
    // second click from re-pulling a large file.
    if (!force && row.offline_state === 'complete' && row.offline_copy_path) {
      const check = validateExisting(row.offline_copy_path, row.offline_copy_bytes, ext);
      if (check.ok) return row;
      unlinkQuietly(row.offline_copy_path);
    }

    // Join an in-flight job instead of starting a duplicate.
    const running = active.get(id);
    if (running) return running.promise;

    const controller = new AbortController();
    const job = { controller, received: 0, promise: null, startedAt: Date.now() };
    active.set(id, job);

    // A user cancel and an app-quit both flow into this one signal.
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const finalPath = copyPathFor(offlineDir, id, ext);
    const tmpPath = partPathFor(offlineDir, id);

    job.promise = (async () => {
      // Mark the intent before the first byte. A crash mid-download therefore
      // leaves a row saying 'downloading' with a stale .part, which
      // revalidateAll() cleans up at next start.
      settle(store, id, { offlineState: 'downloading' });
      emitProgress({ bookId: id, received: 0, total: null, phase: 'download' });

      const fail = (message) => {
        unlinkQuietly(tmpPath);
        return settle(store, id, {
          offlineState: 'none',
          offlineCopyPath: null,
          offlineCopyBytes: null,
          offlineCopyAt: null,
          offlineError: message
        });
      };

      try {
        // ---- disk pre-flight, before any bytes are pulled ----
        const spaceProblem = assertDiskSpace(offlineDir, row.size_bytes || null);
        if (spaceProblem) return fail(spaceProblem);

        // ---- fetch ----
        const res = await doFetch(source, {
          redirect: 'follow',
          signal: controller.signal
        });
        if (!res.ok) return fail(`Download failed (HTTP ${res.status}).`);

        const contentType = String(res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html')) {
          return fail(
            'That link returned a web page instead of a PDF. Check the file is shared as "Anyone with the link".'
          );
        }

        const lenHeader = res.headers.get('content-length');
        const declared = lenHeader ? Number(lenHeader) : null;
        const total = Number.isFinite(declared) && declared > 0
          ? declared
          : (Number.isFinite(row.size_bytes) && row.size_bytes > 0 ? row.size_bytes : null);

        if (total && total > MAX_OFFLINE_BYTES) {
          return fail(`This file is larger than the ${Math.round(MAX_OFFLINE_BYTES / 1073741824)} GB offline limit.`);
        }
        // Re-check with the real size now that the headers are in.
        const spaceAfterHeaders = assertDiskSpace(offlineDir, total);
        if (spaceAfterHeaders) return fail(spaceAfterHeaders);

        // ---- stream to .part ----
        const out = fs.createWriteStream(tmpPath, { flags: 'w' });
        let received = 0;
        let lastEmit = 0;

        const writeChunk = (chunk) =>
          new Promise((resolve, reject) => {
            out.write(Buffer.from(chunk), (err) => (err ? reject(err) : resolve()));
          });

        try {
          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (controller.signal.aborted) throw abortError();
              received += value.length;
              job.received = received;
              await writeChunk(value);
              const now = Date.now();
              if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
                lastEmit = now;
                emitProgress({ bookId: id, received, total, phase: 'download' });
              }
            }
          } else if (res.body && typeof res.body[Symbol.asyncIterator] === 'function') {
            for await (const chunk of res.body) {
              if (controller.signal.aborted) throw abortError();
              received += chunk.length;
              job.received = received;
              await writeChunk(chunk);
              const now = Date.now();
              if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
                lastEmit = now;
                emitProgress({ bookId: id, received, total, phase: 'download' });
              }
            }
          } else if (typeof res.arrayBuffer === 'function') {
            // No stream body (some builds, and stubbed responses in tests).
            const buf = Buffer.from(await res.arrayBuffer());
            if (controller.signal.aborted) throw abortError();
            received = buf.length;
            job.received = received;
            await writeChunk(buf);
          }
          if (controller.signal.aborted) throw abortError();

          await new Promise((resolve, reject) => {
            out.end((err) => (err ? reject(err) : resolve()));
          });
        } catch (err) {
          try {
            out.destroy();
          } catch (e) {
            /* already closed */
          }
          throw err;
        }

        emitProgress({ bookId: id, received, total: received, phase: 'verify' });

        // ---- verify, then publish atomically ----
        const verdict = checkIntegrity(tmpPath, { expectedBytes: total, format: ext });
        if (!verdict.ok) return fail(verdict.reason);

        try {
          fs.renameSync(tmpPath, finalPath);
        } catch (err) {
          return fail(`Could not save the offline copy: ${err.message}`);
        }

        let pageCount = row.page_count;
        if (pageCount == null && ext === 'pdf') {
          try {
            const { PDFDocument } = require('pdf-lib');
            const fileBuf = fs.readFileSync(finalPath);
            const doc = await PDFDocument.load(fileBuf, { ignoreEncryption: true });
            pageCount = doc.getPageCount();
          } catch (e) {
            /* ignore if parsing fails */
          }
        }

        const updated = settle(store, id, {
          offlineState: 'complete',
          offlineCopyPath: finalPath,
          offlineCopyAt: new Date().toISOString(),
          offlineCopyBytes: verdict.sizeBytes,
          offlineValidator: row.remote_etag || null,
          offlineError: null,
          pageCount: pageCount || row.page_count || null,
          // A download is the first reliable size measurement for a book that
          // was added from a folder without a probe.
          sizeBytes: row.size_bytes || verdict.sizeBytes
        });
        emitProgress({ bookId: id, received: verdict.sizeBytes, total: verdict.sizeBytes, phase: 'commit' });
        return updated;
      } catch (err) {
        if (controller.signal.aborted || err.name === 'AbortError') {
          unlinkQuietly(tmpPath);
          emitProgress({ bookId: id, received: 0, total: null, phase: 'cancelled' });
          return settle(store, id, { offlineState: 'none', offlineCopyPath: null, offlineError: null });
        }
        return fail(describeFetchError(err));
      } finally {
        active.delete(id);
        if (signal) signal.removeEventListener('abort', onExternalAbort);
      }
    })();

    return job.promise;
  }

  /** Cancel a live download. Returns true when there was one to cancel. */
  function cancelDownload(bookId) {
    const job = active.get(Number(bookId));
    if (!job) return false;
    job.controller.abort();
    return true;
  }

  function isDownloading(bookId) {
    return active.has(Number(bookId));
  }

  /** Abort everything in flight (app quit) and clear the partials. */
  function shutdown() {
    for (const [id, job] of active) {
      try {
        job.controller.abort();
      } catch (err) {
        /* nothing to do */
      }
      unlinkQuietly(partPathFor(offlineDir, id));
    }
    active.clear();
  }

  return {
    dir: offlineDir,
    downloadOffline,
    cancelDownload,
    isDownloading,
    shutdown,
    activeCount: () => active.size
  };
}

// --------------------------- cache housekeeping ----------------------------

/**
 * Startup reconciliation. Two jobs:
 *
 * 1. A row stuck in `downloading` with no live job means the previous run was
 *    killed. The `.part` is stale, so it is deleted and the row returns to
 *    `none`: a phantom download must never survive a restart.
 * 2. A row claiming `complete` whose file is missing, empty, resized or not a
 *    PDF is demoted to `none`. A stored "offline" that is really missing is
 *    worse than no value at all.
 *
 * @returns {{checked:number, cleared:number, missing:number}}
 */
function revalidateAll(ctx) {
  const store = ctx && ctx.store;
  if (!store) throw new Error('revalidateAll needs a store');
  const rows = store.listAll({});
  let checked = 0;
  let cleared = 0;
  let missing = 0;

  for (const row of rows) {
    if (row.offline_state == null || row.offline_state === 'none') continue;
    checked++;

    if (row.offline_state === 'downloading') {
      const id = row.id;
      if (!ctx.isDownloading || !ctx.isDownloading(id)) {
        try {
          fs.unlinkSync(partPathFor(ctx.dir || offlineDirFor(), id));
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
        store.updateBook(id, { offlineState: 'none', offlineCopyPath: null, offlineCopyBytes: null });
        cleared++;
      }
      continue;
    }

    if (row.offline_state === 'complete') {
      const ext = extFor(row);
      const check = row.offline_copy_path
        ? validateExisting(row.offline_copy_path, row.offline_copy_bytes, ext)
        : { ok: false, reason: 'missing' };
      if (!check.ok) {
        // The bytes are gone or no longer trustworthy. Never leave the row
        // asserting the book is available offline.
        store.updateBook(row.id, {
          offlineState: 'none',
          offlineCopyPath: null,
          offlineCopyAt: null,
          offlineCopyBytes: null
        });
        missing++;
      }
    }
  }
  return { checked, cleared, missing };
}

/**
 * Delete one book's offline copy. Only the cached bytes go: the books row, the
 * cloud original, bookmarks, notes, annotations and progress are untouched.
 *
 * @returns {{ok:boolean, bookId:number, freed:number}}
 */
function removeOfflineCopy(ctx, bookId) {
  const store = ctx && ctx.store;
  if (!store) throw new Error('removeOfflineCopy needs a store');
  const id = Number(bookId);
  const row = store.getBook(id);
  if (!row) throw new Error('Book not found');
  if ((row.origin || row.source) !== 'remote') {
    throw new Error('That book is stored on this Mac; removing its offline copy would delete it.');
  }

  if (ctx.cancelDownload) ctx.cancelDownload(id);

  let freed = 0;
  const ext = extFor(row);
  const targets = [row.offline_copy_path, copyPathFor(ctx.dir || offlineDirFor(), id, ext)].filter(Boolean);
  for (const target of new Set(targets)) {
    try {
      freed += fs.statSync(target).size;
    } catch (err) {
      /* not there: nothing to free */
    }
    try {
      fs.unlinkSync(target);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // The bytes survived, so the row must keep saying they are there.
        throw new Error(`The offline copy could not be removed: ${err.message}`);
      }
    }
  }
  try {
    fs.unlinkSync(partPathFor(ctx.dir || offlineDirFor(), id));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const updated = store.updateBook(id, {
    offlineState: 'none',
    offlineCopyPath: null,
    offlineCopyAt: null,
    offlineCopyBytes: null,
    offlineValidator: null,
    offlineError: null
  }) || store.getBook(id);

  if (typeof ctx.onChange === 'function') {
    try {
      ctx.onChange(id, updated);
    } catch (err) {
      /* a listener must not fail the removal */
    }
  }
  return { ok: true, bookId: id, title: row.title, freed };
}

function abortError() {
  const err = new Error('Download cancelled');
  err.name = 'AbortError';
  return err;
}

/** Turn a transport failure into something the user can act on. */
function describeFetchError(err) {
  const msg = String((err && err.message) || err || '');
  if (err && err.name === 'AbortError') return 'Download cancelled';
  if (/ENOSPC/i.test(msg)) return 'Not enough disk space to save this file.';
  if (/EACCES|EPERM/i.test(msg)) return 'Permission denied while writing the offline copy.';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|ENETUNREACH/i.test(msg)) return 'No network connection.';
  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|network/i.test(msg)) {
    return 'The connection dropped. Retry when the network is back.';
  }
  return msg || 'The download failed.';
}

module.exports = {
  OFFLINE_DIR,
  MAX_OFFLINE_BYTES,
  DISK_HEADROOM,
  offlineDirFor,
  ensureOfflineDir,
  extFor,
  copyPathFor,
  partPathFor,
  hashFile,
  checkIntegrity,
  validateExisting,
  freeSpace,
  assertDiskSpace,
  offlineUsage,
  createOfflineDownloader,
  revalidateAll,
  removeOfflineCopy,
  describeFetchError
};
