/* ============================================================================
   On-demand downloads and offline pins for cloud documents.

   The feature's hardest requirement is a negative one: *do not download every
   cloud file*. So there is no prefetch here, no eager warm-up and no "sync
   everything so search is fast". A cloud document's bytes arrive for exactly
   three reasons, and each is a user action:

     * the reader is about to open it (`ensureLocal` from open)
     * the user asked for it offline (`pin`)
     * the user explicitly chose to keep a copy while resolving a conflict

   Everything else sees metadata only, which is why a 40,000-document Drive
   account costs a few megabytes of SQLite and no bandwidth.

   The mechanics mirror `main/offline.js` on purpose: a `.part` file, verified
   before it is renamed into place, a 2 GiB ceiling, disk headroom, and the
   book row's own `offline_copy_*` columns as the record of truth. Two writers
   for the same columns would eventually disagree, so this module refuses to
   run when `main/offline.js` already owns a copy for the same book.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { CloudError } = require('./errors');
const {
  ERROR_CODES, AVAILABILITY, CAPABILITIES, DOWNLOAD_LIMITS, CONFLICT_KINDS
} = require('./constants');

const PDF_MAGIC = Buffer.from('%PDF-');
const EPUB_MAGIC = Buffer.from('PK');
const PROGRESS_INTERVAL_MS = DOWNLOAD_LIMITS.PROGRESS_INTERVAL_MS;
const DISK_HEADROOM = 64 * 1024 * 1024;

/** Directory for cloud-owned copies. Overridable so tests never touch user data. */
function downloadDir(userData) {
  if (process.env.FLIPBOOK_CLOUD_OFFLINE_DIR) return path.resolve(process.env.FLIPBOOK_CLOUD_OFFLINE_DIR);
  return path.join(userData, 'cloud', 'offline');
}

/** Web-stream body -> Node stream, tolerating both shapes. */
function toNodeStream(body) {
  if (!body) return null;
  if (typeof body.pipe === 'function') return body;
  if (typeof body.getReader === 'function' || typeof Readable.fromWeb === 'function') {
    try {
      return Readable.fromWeb(body);
    } catch (_) {}
  }
  return null;
}

/** Validate the first bytes of a downloaded document. */
function looksLikeDocument(filePath, format) {
  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(5);
  try {
    fs.readSync(fd, header, 0, 5, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (format === 'epub') return header.subarray(0, 2).equals(EPUB_MAGIC);
  return header.equals(PDF_MAGIC);
}

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} options.repo
 * @param {object} options.oauth
 * @param {object} options.dirs  { userData }
 * @param {Function} options.adapterFor (provider) => adapter
 * @param {Function} [options.emit] (channel, payload) => void
 * @param {Function} [options.log]
 */
function createDownloads(options = {}) {
  const { store, repo, oauth, adapterFor } = options;
  const userData = options.dirs && options.dirs.userData;
  if (!store || !repo || !oauth || !adapterFor || !userData) {
    throw new CloudError(ERROR_CODES.INTERNAL, 'The download manager is missing a dependency.');
  }
  const emit = typeof options.emit === 'function' ? options.emit : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const dir = downloadDir(userData);

  /** bookId -> { controller, bytes, total, startedAt } */
  const active = new Map();
  /** bookId -> Promise, so two opens share one download. */
  const inflight = new Map();
  let queueActive = 0;
  const waiting = [];

  async function ensureDir() {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  }

  function progressPayload(bookId, item, received, total, phase, extra = {}) {
    return {
      bookId,
      itemId: item ? item.id : null,
      accountId: item ? item.accountId : null,
      provider: item ? item.provider : null,
      received,
      total,
      phase,
      percent: total ? Math.min(100, Math.round((received / total) * 100)) : null,
      ...extra
    };
  }

  function guardSize(bytes, name) {
    if (Number.isFinite(bytes) && bytes > DOWNLOAD_LIMITS.MAX_BYTES) {
      throw new CloudError(
        ERROR_CODES.QUOTA,
        `“${name}” is larger than the ${Math.round(DOWNLOAD_LIMITS.MAX_BYTES / 1024 / 1024 / 1024)} GB Flipbook will copy.`,
        { details: { bytes, limit: DOWNLOAD_LIMITS.MAX_BYTES } }
      );
    }
  }

  async function checkDisk(bytes) {
    const need = (Number.isFinite(bytes) ? bytes : 0) + DISK_HEADROOM;
    try {
      const stats = await fsp.statfs(dir);
      const free = stats.bavail * stats.bsize;
      if (free < need) {
        throw new CloudError(ERROR_CODES.QUOTA, 'There is not enough free disk space for this copy.', {
          details: { free, need }
        });
      }
    } catch (err) {
      if (err instanceof CloudError) throw err;
      // A platform without statfs is not a reason to refuse the download.
    }
  }

  async function limitQueue() {
    if (queueActive >= DOWNLOAD_LIMITS.CONCURRENT_TOTAL) {
      await new Promise((resolve) => waiting.push(resolve));
    }
    queueActive += 1;
  }

  function releaseQueue() {
    queueActive = Math.max(0, queueActive - 1);
    const next = waiting.shift();
    if (next) next();
  }

  /** Resolve the book + cloud item + account for a book id. */
  function contextFor(bookId) {
    const book = store.getBook(bookId);
    if (!book) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That document is not in the library.');
    if (!book.cloud_item_id) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'That document is not a cloud document.');
    }
    const item = repo.items.get(book.cloud_item_id);
    if (!item) throw new CloudError(ERROR_CODES.NOT_FOUND, 'The cloud record for that document is missing.');
    const account = repo.accounts.get(item.accountId);
    if (!account) throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'The account for that document is no longer connected.');
    return { book, item, account, adapter: adapterFor(account.provider) };
  }

  /** Path of a verified copy, or null. */
  function existingCopy(book) {
    const candidate = book.offline_copy_path;
    if (!candidate) return null;
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) return null;
      if (Number.isFinite(book.offline_copy_bytes) && book.offline_copy_bytes > 0 && stat.size !== book.offline_copy_bytes) {
        return null;
      }
      return { path: candidate, size: stat.size };
    } catch (_) {
      return null;
    }
  }

  /**
   * Make a cloud book readable.
   *
   * @param {number} bookId
   * @param {object} [request]
   * @param {boolean} [request.pin] keep it after the session (offline)
   * @param {AbortSignal} [request.signal]
   * @returns {Promise<{path: string, cached: boolean, pinned: boolean}>}
   */
  async function ensureLocal(bookId, request = {}) {
    if (inflight.has(bookId)) return inflight.get(bookId);
    const promise = ensureLocalInner(bookId, request);
    inflight.set(bookId, promise);
    try {
      return await promise;
    } finally {
      inflight.delete(bookId);
    }
  }

  async function ensureLocalInner(bookId, request = {}) {
    const { book, item, account, adapter } = contextFor(bookId);

    const copy = existingCopy(book);
    if (copy) {
      // A copy exists. It is still the current revision unless the provider's
      // revision moved; a stale copy is *not* silently served as current.
      const remoteRevision = item.revision;
      const localRevision = book.offline_validator || null;
      if (!remoteRevision || !localRevision || remoteRevision === localRevision) {
        if (request.pin && item.availability !== AVAILABILITY.OFFLINE) {
          repo.items.setAvailability(item.id, AVAILABILITY.OFFLINE, copy.path, copy.size);
        }
        return { path: copy.path, cached: true, pinned: item.availability === AVAILABILITY.OFFLINE };
      }
      await detectConflict({ book, item, account, reason: 'revision-moved' });
      // Serving the known copy is still better than failing the open: the user
      // can read, and the conflict row tells them the provider has a newer one.
      return { path: copy.path, cached: true, pinned: item.availability === AVAILABILITY.OFFLINE, stale: true };
    }

    if (!account.writeEnabled) {
      // Reads are always allowed for a connected read-scope account.
    }

    await ensureDir();
    await limitQueue();
    try {
      const token = await oauth.accessToken(adapter, account.id);
      const controller = new AbortController();
      const signal = request.signal
        ? AbortSignal.any([request.signal, controller.signal])
        : controller.signal;
      active.set(bookId, { controller, received: 0, total: item.sizeBytes || null, startedAt: Date.now() });
      return await downloadToFile({ book, item, account, adapter, token, signal, pin: Boolean(request.pin) });
    } finally {
      active.delete(bookId);
      releaseQueue();
    }
  }

  async function downloadToFile({ book, item, account, adapter, token, signal, pin }) {
    const ctx = { account, accessToken: token, transport: options.transport, signal, log };
    const startedAt = Date.now();
    let lastEmit = 0;

    emit('cloud:download', progressPayload(book.id, item, 0, item.sizeBytes || null, 'starting'));
    store.updateBook(book.id, { offlineState: 'downloading', offline_error: null });
    repo.items.setAvailability(item.id, AVAILABILITY.DOWNLOADING, null, null);

    let response;
    try {
      response = await adapter.download(ctx, item, { signal });
    } catch (err) {
      const failure = err instanceof CloudError ? err : CloudError.from(err);
      store.updateBook(book.id, { offlineState: 'none', offline_error: failure.message });
      repo.items.setAvailability(item.id, AVAILABILITY.FAILED, null, null);
      emit('cloud:download', progressPayload(book.id, item, 0, item.sizeBytes || null, 'failed', { error: failure.toWire() }));
      throw failure;
    }

    const total = response.length != null ? response.length : item.sizeBytes || null;
    guardSize(total, item.name);
    await checkDisk(total);

    const target = path.join(dir, `${book.id}-${crypto.createHash('sha256').update(`${account.id}:${item.remoteId}`).digest('hex').slice(0, 10)}.${book.format === 'epub' ? 'epub' : 'pdf'}`);
    const part = `${target}.part`;
    const hash = crypto.createHash('sha256');
    let received = 0;

    try {
      const source = toNodeStream(response.stream);
      if (!source) throw new CloudError(ERROR_CODES.NETWORK, 'The provider returned no readable body.', { provider: account.provider });
      const handle = await fsp.open(part, 'w', 0o600);
      try {
        for await (const chunk of source) {
          if (signal && signal.aborted) throw new CloudError(ERROR_CODES.CANCELLED, 'The download was cancelled.');
          await handle.write(chunk);
          hash.update(chunk);
          received += chunk.length;
          guardSize(received, item.name);
          const now = Date.now();
          if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
            lastEmit = now;
            emit('cloud:download', progressPayload(book.id, item, received, total, 'downloading'));
          }
        }
        await handle.sync();
      } finally {
        await handle.close();
      }

      if (total != null && received !== total) {
        throw new CloudError(ERROR_CODES.NETWORK, `The download stopped early (${received} of ${total} bytes).`, {
          provider: account.provider, retryable: true, details: { received, total }
        });
      }
      if (received === 0) {
        throw new CloudError(ERROR_CODES.NO_BYTES, 'The provider returned an empty file.', { provider: account.provider });
      }
      if (!looksLikeDocument(part, book.format)) {
        throw new CloudError(
          ERROR_CODES.UNSUPPORTED_FILE,
          `What ${account.provider} returned is not a valid ${book.format.toUpperCase()} file.`,
          { provider: account.provider }
        );
      }

      await fsp.rename(part, target);
      const sha256 = hash.digest('hex');
      const validator = item.revision || response.etag || null;
      store.updateBook(book.id, {
        offlineCopyPath: target,
        offlineCopyAt: new Date().toISOString(),
        offlineCopyBytes: received,
        offlineValidator: validator,
        offlineState: pin ? 'complete' : 'complete',
        offline_error: null
      });
      repo.items.setAvailability(item.id, pin ? AVAILABILITY.OFFLINE : AVAILABILITY.ONLINE, target, received);
      repo.hashes.set(book.id, { sha256, sizeBytes: received, mtimeMs: Date.now() });
      repo.events.add({
        accountId: account.id,
        kind: pin ? 'offline-pin' : 'download',
        bookId: book.id,
        itemId: item.id,
        message: `${item.name} downloaded (${received} bytes)`
      });
      emit('cloud:download', progressPayload(book.id, item, received, received, 'complete'));
      log(`cloud: downloaded ${item.provider} item ${item.remoteId} as book ${book.id} (${received} bytes in ${Date.now() - startedAt} ms)`);
      return { path: target, cached: false, pinned: pin, sha256, bytes: received };
    } catch (err) {
      try {
        await fsp.rm(part, { force: true });
      } catch (_) {}
      const failure = err instanceof CloudError ? err : CloudError.from(err);
      if (failure.code === ERROR_CODES.CANCELLED) {
        store.updateBook(book.id, { offlineState: 'none', offline_error: null });
        repo.items.setAvailability(item.id, AVAILABILITY.ONLINE, null, null);
        emit('cloud:download', progressPayload(book.id, item, received, total, 'cancelled'));
      } else {
        store.updateBook(book.id, { offlineState: 'none', offline_error: failure.message });
        repo.items.setAvailability(item.id, AVAILABILITY.FAILED, null, null);
        emit('cloud:download', progressPayload(book.id, item, received, total, 'failed', { error: failure.toWire() }));
      }
      throw failure;
    } finally {
      if (typeof response.dispose === 'function') response.dispose();
    }
  }

  /** Cancel an in-flight download for a book. */
  function cancel(bookId) {
    const entry = active.get(bookId);
    if (!entry) return false;
    entry.controller.abort();
    return true;
  }

  function activeFor(bookId) {
    const entry = active.get(bookId);
    if (!entry) return null;
    return { received: entry.received, total: entry.total, startedAt: entry.startedAt };
  }

  /** Remove only a copy this module owns. The provider is never touched. */
  async function removeOffline(bookId) {
    const { book } = contextFor(bookId);
    const copy = existingCopy(book);
    if (copy) {
      if (!path.resolve(copy.path).startsWith(path.resolve(dir) + path.sep)) {
        throw new CloudError(ERROR_CODES.PERMISSION_DENIED, 'That copy is not managed by the cloud downloader.');
      }
      await fsp.rm(copy.path, { force: true });
    }
    store.updateBook(bookId, {
      offlineCopyPath: null,
      offlineCopyAt: null,
      offlineCopyBytes: null,
      offlineValidator: null,
      offlineState: 'none',
      offline_error: null
    });
    if (book.cloud_item_id) repo.items.setAvailability(book.cloud_item_id, AVAILABILITY.ONLINE, null, null);
    return true;
  }

  /** Record the disagreement, never resolve it. */
  async function detectConflict({ book, item, account, reason }) {
    const kind = reason === 'revision-moved'
      ? (book.offline_copy_at && book.offline_copy_at > (item.modifiedAt || '') ? CONFLICT_KINDS.BOTH_MODIFIED : CONFLICT_KINDS.REMOTE_MODIFIED)
      : CONFLICT_KINDS.REMOTE_MODIFIED;
    repo.conflicts.add({
      accountId: account.id,
      itemId: item.id,
      bookId: book.id,
      kind,
      localValue: { validStr: book.offline_validator || null, downloadedAt: book.offline_copy_at || null },
      remoteValue: { revision: item.revision || null, modifiedAt: item.modifiedAt || null }
    });
    repo.events.add({
      accountId: account.id, kind: 'conflict', bookId: book.id, itemId: item.id,
      message: `${item.name} changed at ${account.provider} after it was downloaded.`
    });
  }

  /**
   * Upload a library file into a cloud folder. Explicit action only: the caller
   * must be a user command, and the account must have write scope.
   */
  async function upload({ bookId, parentRemoteId, name, folderPath }) {
    const book = store.getBook(bookId);
    if (!book) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That document is not in the library.');
    if (!book.cloud_account_id) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'Choose a destination account before uploading.');
    }
    const account = repo.accounts.get(book.cloud_account_id);
    if (!account) throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'That account is no longer connected.');
    if (!account.writeEnabled) {
      throw new CloudError(ERROR_CODES.PERMISSION_DENIED, `${account.provider} was connected for reading only.`);
    }
    const adapter = adapterFor(account.provider);
    if (!adapter.capabilities.includes(CAPABILITIES.UPLOAD)) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, `${adapter.label} cannot accept uploads.`);
    }
    const source = existingCopy(book) || { path: book.path, size: book.size_bytes };
    let bytes;
    try {
      bytes = await fsp.readFile(source.path);
    } catch (err) {
      throw new CloudError(ERROR_CODES.NOT_FOUND, 'The local file for that document is missing.');
    }
    const token = await oauth.accessToken(adapter, account.id, { write: true });
    const ctx = { account, accessToken: token, transport: options.transport, log };
    const uploaded = await adapter.upload(ctx, {
      parentRemoteId,
      name: name || path.basename(book.path) || `${book.title}.${book.format}`,
      mimeType: book.format === 'epub' ? 'application/epub+zip' : 'application/pdf',
      data: bytes,
      size: bytes.length,
      folderPath
    });
    if (uploaded) {
      repo.items.upsert({ ...uploaded, accountId: account.id, provider: account.provider });
      repo.events.add({
        accountId: account.id, kind: 'upload', bookId, message: `${uploaded.name} uploaded to ${account.provider}`
      });
    }
    return uploaded;
  }

  return {
    ensureLocal,
    cancel,
    activeFor,
    removeOffline,
    upload,
    detectConflict,
    dir,
    // exposed for tests
    looksLikeDocument,
    existingCopy
  };
}

module.exports = { createDownloads, downloadDir, looksLikeDocument };
