/* ============================================================================
   PDF Finder: getting the bytes onto disk.

   The resolver proved a URL is a PDF. This writes it, under the same rules the
   rest of Flipbook already uses for offline copies (see main/offline.js): a
   `.part` file first, integrity check second, atomic rename last. A failure
   never leaves a half file where a book expects a whole one.

   What this adds on top:

     - the byte ceiling is enforced *during* the transfer, not after, so a
       mislabelled 4 GB "PDF" costs 200 MB of traffic at worst;
     - the signature is checked on the first chunk, so an HTML login page that
       passed a HEAD check never reaches the disk;
     - a partial transfer can resume: the `.part` is kept with a small sidecar
       recording the validator (`ETag`/`Last-Modified`) and the byte count, and
       the next attempt sends `Range` + `If-Range`. If the server has changed
       the file the validator fails and the transfer restarts from zero;
     - the filename is derived from the title, sanitised, and then *asserted* to
       live inside the download directory before anything is written — the safe
       name is a convenience, the assertion is the guarantee.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { safeFilename } = require('./security');
const { FinderError } = require('./errors');
const { checkIntegrity, freeSpace, DISK_HEADROOM } = require('../offline');

const PART_SUFFIX = '.part';
const META_SUFFIX = '.part.json';
const FIRST_CHUNK_BYTES = 8 * 1024;

/** True if `target` is inside `dir` after resolution (blocks `../` traversal). */
function isInside(dir, target) {
  const resolvedDir = path.resolve(dir) + path.sep;
  const resolvedTarget = path.resolve(target);
  return resolvedTarget.startsWith(resolvedDir);
}

/** The file name a resolved PDF should be saved as. */
function fileNameFor(title, fallback) {
  const stem = safeFilename(title || fallback || 'document', { maxLength: 90, fallback: 'document' });
  return stem.toLowerCase().endsWith('.pdf') ? stem : `${stem}.pdf`;
}

async function readMeta(metaPath) {
  try {
    const raw = await fsp.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} options
 * @param {object} options.http          - createHttpClient() instance
 * @param {Function} [options.log]
 */
function createDownloader(options = {}) {
  const http = options.http;
  const log = typeof options.log === 'function' ? options.log : () => {};
  if (!http) throw new Error('createDownloader needs an http client');

  /**
   * @param {object} request
   * @param {string} request.url
   * @param {string} request.destDir
   * @param {string} request.title
   * @param {object} [request.headers]
   * @param {string} [request.allowPrivateHost]
   * @param {number} [request.maxBytes]
   * @param {number} [request.expectedBytes]
   * @param {AbortSignal} [request.signal]
   * @param {Function} [request.onProgress] - ({received, total})
   * @param {boolean} [request.overwrite]
   * @returns {Promise<{path: string, bytes: number, sha256: string, resumed: boolean, duplicate: boolean}>}
   */
  async function download(request) {
    const {
      url,
      destDir,
      title,
      headers = {},
      allowPrivateHost = '',
      maxBytes = 200 * 1024 * 1024,
      expectedBytes = null,
      signal = null,
      onProgress = null,
      overwrite = false
    } = request || {};

    if (!url || !destDir) throw new FinderError('download needs a url and a destination', { reason: 'unsupported' });

    await fsp.mkdir(destDir, { recursive: true });

    const targetPath = path.join(destDir, fileNameFor(title, 'document'));
    if (!isInside(destDir, targetPath)) {
      throw new FinderError('Refusing to write outside the download directory', { reason: 'unsupported' });
    }

    // An identical file already sitting in the directory is a duplicate, not an
    // error: the caller decides whether to register it or skip the book.
    if (!overwrite) {
      try {
        const stat = await fsp.stat(targetPath);
        if (stat.size > 0) {
          const existing = checkIntegrity(targetPath, { expectedBytes: stat.size });
          if (existing.ok) {
            return { path: targetPath, bytes: stat.size, sha256: existing.sha256, resumed: false, duplicate: true };
          }
          // A previous file that fails integrity is replaced, never extended.
          await fsp.rm(targetPath, { force: true });
        }
      } catch (_) { /* nothing there */ }
    }

    const partPath = `${targetPath}${PART_SUFFIX}`;
    const metaPath = `${targetPath}${META_SUFFIX}`;

    // ---- resume bookkeeping ------------------------------------------------
    let resumeFrom = 0;
    let validator = '';
    if (await exists(partPath)) {
      const meta = await readMeta(metaPath);
      const stat = await fsp.stat(partPath).catch(() => null);
      if (meta && stat && stat.size > 0 && meta.url === url && meta.validator) {
        resumeFrom = stat.size;
        validator = String(meta.validator);
      } else {
        await fsp.rm(partPath, { force: true });
        await fsp.rm(metaPath, { force: true });
      }
    }

    // ---- disk space --------------------------------------------------------
    const available = await freeSpace(destDir);
    const projected = (expectedBytes != null ? expectedBytes : maxBytes);
    if (available != null && available < Math.min(projected, maxBytes) + DISK_HEADROOM) {
      throw new FinderError('Not enough disk space for this download', { reason: 'disk' });
    }

    const sendHeaders = { accept: 'application/pdf,*/*;q=0.8', ...headers };
    if (resumeFrom > 0) {
      sendHeaders.range = `bytes=${resumeFrom}-`;
      sendHeaders['if-range'] = validator;
    }

    let response;
    try {
      response = await http.request(url, {
        headers: sendHeaders,
        timeoutMs: settingsTimeout(options.settings),
        body: 'stream',
        allowPrivateHost,
        signal,
        maxBytes
      });
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.reason === 'cancelled')) {
        throw new FinderError('Download cancelled', { reason: 'cancelled' });
      }
      throw err instanceof FinderError ? err : new FinderError('The download could not start', { reason: (err && err.reason) || 'network', cause: err });
    }

    if (!response.ok) {
      // A 416 means the .part is already the whole file as far as the server is
      // concerned; anything else is a real failure and the .part is discarded.
      if (response.status === 416) {
        await fsp.rm(partPath, { force: true });
        await fsp.rm(metaPath, { force: true });
      }
      throw new FinderError(`The server answered ${response.status}`, { reason: response.reason || 'network', status: response.status });
    }

    // The server may ignore Range and answer 200 with the whole file.
    const resumed = resumeFrom > 0 && response.status === 206;
    if (resumeFrom > 0 && !resumed) {
      resumeFrom = 0;
      await fsp.rm(partPath, { force: true });
    }

    // `content-length` on a 206 is the remainder, not the file, so the total
    // comes from `content-range` when the server sent it.
    const responseHeaders = response.headers || {};
    const contentLength = Number(response.contentLength || 0) || 0;
    const rangeMatch = String(responseHeaders['content-range'] || '').match(/bytes\s+\d+-\d+\/(\d+)/i);
    const total = rangeMatch
      ? Number(rangeMatch[1])
      : contentLength > 0
        ? contentLength + (resumed ? resumeFrom : 0)
        : (expectedBytes != null ? expectedBytes : 0);
    if (total > maxBytes) {
      throw new FinderError(`The file is larger than the ${Math.round(maxBytes / 1048576)} MB limit`, { reason: 'invalid' });
    }
    const validatorValue = String(responseHeaders['etag'] || responseHeaders['last-modified'] || '');

    await fsp.writeFile(metaPath, JSON.stringify({ url, validator: validatorValue, received: resumeFrom }), 'utf8');

    // ---- stream to disk ----------------------------------------------------
    const handle = await fsp.open(partPath, resumed ? 'r+' : 'w');
    const hash = crypto.createHash('sha256');
    let received = resumeFrom;
    let firstChunk = null;
    let written = resumeFrom;

    try {
      if (resumed) {
        // Hash what is already on disk so the checksum covers the whole file.
        const existing = await fsp.readFile(partPath);
        hash.update(existing);
        firstChunk = existing.subarray(0, FIRST_CHUNK_BYTES);
      }

      const reader = response.reader;
      for (;;) {
        if (signal && signal.aborted) throw new FinderError('Download cancelled', { reason: 'cancelled' });
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.length) continue;
        const chunk = Buffer.from(value);

        if (!firstChunk) {
          firstChunk = chunk.subarray(0, FIRST_CHUNK_BYTES);
          if (firstChunk.indexOf(Buffer.from('%PDF-', 'latin1')) === -1) {
            throw new FinderError('The server sent HTML instead of a PDF', { reason: 'invalid' });
          }
        }

        received += chunk.length;
        if (received > maxBytes) {
          throw new FinderError(`The file is larger than the ${Math.round(maxBytes / 1048576)} MB limit`, { reason: 'invalid' });
        }

        hash.update(chunk);
        await handle.write(chunk, 0, chunk.length, written);
        written += chunk.length;
        if (typeof onProgress === 'function') {
          try { onProgress({ received, total }); } catch (_) { /* a UI callback must not break a download */ }
        }
      }
    } catch (err) {
      // Keep the partial file when the failure was transient: the next attempt
      // resumes from here instead of spending the bytes again.
      const reason = err && err.reason ? err.reason : 'network';
      const keep = reason === 'cancelled' || reason === 'timeout' || reason === 'network';
      await handle.close().catch(() => {});
      if (!keep) {
        await fsp.rm(partPath, { force: true });
        await fsp.rm(metaPath, { force: true });
      } else {
        await fsp.writeFile(metaPath, JSON.stringify({ url, validator: validatorValue, received }), 'utf8').catch(() => {});
      }
      log(`[finder] download failed (${reason}) at ${received} bytes`);
      throw err instanceof FinderError ? err : new FinderError('The download was interrupted', { reason, cause: err });
    }
    await handle.close();

    // ---- validate, then publish -------------------------------------------
    const integrity = checkIntegrity(partPath, { expectedBytes: total > 0 ? total : null });
    if (!integrity.ok) {
      await fsp.rm(partPath, { force: true });
      await fsp.rm(metaPath, { force: true });
      throw new FinderError(integrity.reason || 'The downloaded file is not a valid PDF', { reason: 'invalid' });
    }

    await fsp.rename(partPath, targetPath);
    await fsp.rm(metaPath, { force: true });

    const sha256 = integrity.sha256 || hash.digest('hex');
    return { path: targetPath, bytes: integrity.sizeBytes, sha256, resumed, duplicate: false };
  }

  return { download, fileNameFor, isInside };
}

/**
 * The request timeout comes from the reader's settings, which may be a live
 * object or a getter (the service reads it fresh so a changed setting applies
 * to the next download, not the next launch).
 */
function settingsTimeout(settings) {
  const resolved = typeof settings === 'function' ? settings() : settings;
  const value = resolved && Number(resolved.requestTimeoutMs);
  return Number.isFinite(value) && value > 0 ? Math.max(value, 30000) : 30000;
}

async function exists(filePath) {
  try {
    await fsp.stat(filePath);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { createDownloader, fileNameFor, isInside, PART_SUFFIX, META_SUFFIX };
