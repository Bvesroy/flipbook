/* ============================================================================
   Z-Library: search, detail, download, and a book in the library.

   The contract this service holds, and why each part of it exists:

     - **The renderer never chooses a file path, a URL or a download address.**
       It sends a book id and a file hash, both validated to digits and hex. The
       service resolves the address through the client, with the account the
       reader stored, and writes into a directory it computed itself.

     - **A download becomes a book only after it validates.** The bytes land in
       a `.part` file, are checked for a real PDF/EPUB signature and for the
       length the mirror declared, and only then are renamed into place. An
       interrupted download can never be opened as a truncated book, and a book
       row is never created for a file that failed.

     - **The same book never becomes two files.** An acquisition is keyed by the
       Z-Library id: an existing `<id>-*.pdf` on disk that still passes the
       integrity check is reused, and its library row is looked up rather than
       duplicated.

     - **A credential is not here.** It lives in the macOS Keychain
       (`main/annas/keychain.js` with its own service name) as one opaque JSON
       item. This module reads it per request, keeps the resulting session in
       memory for six hours, and never returns either one to the renderer — only
       `configured`, `mode` and a masked account hint.

     - **Progress is measured.** `received` is bytes actually written, `total` is
       the mirror's own `Content-Length`. There is no timer pretending to be a
       download.

   Downloads are off by default in the sense that they require an account. The
   reader can search and read the catalogue with no credential at all; only the
   file needs one, which is what the mirror itself enforces.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { createZlibClient, asZlibError, ZlibError, DEFAULT_DOMAIN, OFFICIAL_MIRRORS, MAX_DOWNLOAD_BYTES } = require('./client');
const { createSecretStore } = require('../annas/keychain');
const { checkIntegrity, freeSpace } = require('../offline');
const {
  cleanText, safeBookId, safeHash, safeDomain, safeFormat, isReadableFormat, extensionFor, safeStem
} = require('./sanitize');

const SETTINGS_KEY = 'flipbook.zlib.settings';
const SECRET_SERVICE = 'com.flipbook.zlib';
const SECRET_ACCOUNT = 'zlib-account';
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const SEARCH_TTL_MS = 5 * 60 * 1000;
const DISK_HEADROOM = 64 * 1024 * 1024;
const DOWNLOAD_RETRIES = 1;

/** Formats Flipbook will keep and, when the reader can open it, shelve. */
const ACCEPTED_FORMATS = new Set(['pdf', 'epub']);

function defaultLibraryDir(userData) {
  return path.join(userData || process.cwd(), 'Acquired', 'Z-Library');
}

/**
 * The credential, as one JSON string for the Keychain.
 *
 * Two shapes are supported because the two upstream endpoints fail separately:
 * `/eapi/user/login` is rate-limited and challenged independently of the rest of
 * the EAPI, while a token copied from a signed-in browser session works against
 * every other endpoint. A reader whose password sign-in is blocked can still
 * paste their two session cookies.
 */
function encodeCredentials(input = {}) {
  const mode = input.mode === 'token' ? 'token' : 'password';
  if (mode === 'token') {
    const userId = safeBookId(input.userId);
    const userKey = String(input.userKey == null ? '' : input.userKey).trim();
    if (!userId) return { ok: false, message: 'The account id is the number in your Z-Library cookie. It is digits only.' };
    if (!/^[\x21-\x7e]{8,200}$/.test(userKey)) return { ok: false, message: 'That session key does not look like a Z-Library remix_userkey.' };
    return { ok: true, value: encodeBlob({ v: 1, mode, userId, userKey }) };
  }
  const email = String(input.email == null ? '' : input.email).trim();
  const password = String(input.password == null ? '' : input.password);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, message: 'Enter the email address of your Z-Library account.' };
  if (password.length < 1 || password.length > 200) return { ok: false, message: 'Enter your Z-Library password.' };
  return { ok: true, value: encodeBlob({ v: 1, mode, email, password }) };
}

/**
 * Base64, not plain JSON.
 *
 * The Keychain store this app already has (`main/annas/keychain.js`) refuses a
 * value containing whitespace, because for an API key a space is always a paste
 * accident. A password may legitimately contain one, so the blob is encoded
 * into a single printable token before it is stored and decoded after it is
 * read. Nothing about the credential leaves this module either way.
 */
function encodeBlob(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

function decodeBlob(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
  } catch (_) {
    return null;
  }
}

function decodeCredentials(raw) {
  if (!raw) return null;
  try {
    const parsed = decodeBlob(raw);
    if (!parsed || parsed.v !== 1) return null;
    if (parsed.mode === 'token') {
      const userId = safeBookId(parsed.userId);
      const userKey = cleanText(parsed.userKey, 200);
      return userId && userKey ? { mode: 'token', userId, userKey } : null;
    }
    if (parsed.mode === 'password') {
      const email = cleanText(parsed.email, 200);
      const password = parsed.password == null ? '' : String(parsed.password);
      return email && password ? { mode: 'password', email, password } : null;
    }
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * @param {object} options
 * @param {object} options.store
 * @param {string} options.userData
 */
function createZlibService({
  store,
  userData = null,
  client = null,
  secrets = null,
  thumbnails = null,
  onProgress = null,
  onChange = null,
  onImported = null,
  log = () => {},
  now = () => Date.now(),
  fetchImpl = null
} = {}) {
  if (!store) throw new Error('createZlibService needs a store');
  const api = client || createZlibClient({ fetchImpl, log, now });
  const secretStore = secrets || createSecretStore({ service: SECRET_SERVICE, account: SECRET_ACCOUNT, log });

  /** id -> { controller, promise, received, total, title } */
  const downloads = new Map();
  /** cacheKey -> { at, value } */
  const searchCache = new Map();
  /** cacheKey -> Promise, so two clicks on Search make one request. */
  const inflightSearches = new Map();
  /** `${id}:${hash}` -> Promise for detail fetches. */
  const inflightDetails = new Map();
  /** id -> bookId, filled when a download registers a row. */
  const registered = new Map();
  /** coverUrl -> cover fetch result (LRU bounded to 100 entries). */
  const COVER_CACHE_MAX = 100;
  const coverCache = new Map();

  /** The last credential state read, so `isConfigured()` can answer synchronously. */
  let credentialState = { configured: false, backend: secretStore.supported ? 'keychain' : 'memory', mode: null, hint: null };
  let session = null; // { userId, userKey, at, mode }
  let credentialRead = null;

  // ------------------------------- settings --------------------------------

  function settings() {
    let parsed = {};
    try {
      parsed = JSON.parse(store.getState(SETTINGS_KEY) || '{}');
    } catch (_) {
      parsed = {};
    }
    const domain = safeDomain(parsed.domain, { official: OFFICIAL_MIRRORS.map((m) => m.host) });
    return {
      domain: domain ? domain.host : DEFAULT_DOMAIN,
      domainIsCustom: domain ? domain.custom : false,
      downloadsEnabled: parsed.downloadsEnabled !== false,
      libraryDir: parsed.libraryDir || defaultLibraryDir(userData),
      libraryDirIsDefault: !parsed.libraryDir,
      extensions: Array.isArray(parsed.extensions) && parsed.extensions.length
        ? parsed.extensions.map((value) => safeFormat(value)).filter(Boolean).slice(0, 4)
        : ['pdf', 'epub'],
      language: cleanText(parsed.language, 24) || 'english'
    };
  }

  function updateSettings(patch = {}) {
    const current = settings();
    const next = { ...current };
    if (patch.domain !== undefined) {
      const parsed = safeDomain(patch.domain, { official: OFFICIAL_MIRRORS.map((m) => m.host) });
      if (!parsed) throw new ZlibError('That is not an https address a mirror could live at.', { code: 'invalid' });
      next.domain = parsed.host;
      next.domainIsCustom = parsed.custom;
    }
    if (patch.downloadsEnabled !== undefined) next.downloadsEnabled = !!patch.downloadsEnabled;
    if (patch.libraryDir !== undefined) {
      if (patch.libraryDir === null) {
        next.libraryDir = defaultLibraryDir(userData);
      } else {
        const dir = String(patch.libraryDir);
        if (!path.isAbsolute(dir)) throw new ZlibError('The library folder must be an absolute path.', { code: 'invalid' });
        next.libraryDir = dir;
      }
    }
    if (patch.extensions !== undefined) {
      const list = (Array.isArray(patch.extensions) ? patch.extensions : [])
        .map((value) => safeFormat(value)).filter((value) => value && ACCEPTED_FORMATS.has(value));
      next.extensions = list.length ? [...new Set(list)].slice(0, 4) : ['pdf', 'epub'];
    }
    if (patch.language !== undefined) next.language = cleanText(patch.language, 24) || 'english';

    store.setState(SETTINGS_KEY, JSON.stringify({
      domain: next.domain,
      downloadsEnabled: next.downloadsEnabled,
      // A default directory is stored as null so the path follows the app's own
      // default on another machine instead of pointing at a folder that is not there.
      libraryDir: next.libraryDir === defaultLibraryDir(userData) ? null : next.libraryDir,
      extensions: next.extensions,
      language: next.language
    }));
    return settings();
  }

  function libraryDir() {
    return settings().libraryDir;
  }

  function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // ------------------------------ credentials ------------------------------

  async function readCredential() {
    try {
      return await secretStore.get();
    } catch (err) {
      log(`zlib secret could not be read: ${err && err.message}`);
      return null;
    }
  }

  /** Refresh the synchronous "is an account stored" flag. Safe to call often. */
  async function refreshCredentialState() {
    credentialRead = (async () => {
      const raw = await readCredential();
      const decoded = decodeCredentials(raw);
      let description = null;
      try {
        description = await secretStore.describe();
      } catch (_) {
        description = null;
      }
      credentialState = {
        configured: Boolean(decoded),
        backend: description && description.backend ? description.backend : (secretStore.supported ? 'keychain' : 'memory'),
        mode: decoded ? decoded.mode : null,
        hint: decoded && decoded.mode === 'password'
          ? maskEmail(decoded.email)
          : decoded ? `account ${decoded.userId}` : null,
        warning: description && description.warning ? description.warning : null
      };
      if (!decoded) session = null;
      return credentialState;
    })();
    return credentialRead;
  }

  function maskEmail(email) {
    const text = String(email || '');
    const at = text.indexOf('@');
    if (at < 1) return text ? `${text.slice(0, 1)}…` : null;
    const local = text.slice(0, at);
    return `${local.slice(0, Math.min(2, local.length))}…${text.slice(at)}`;
  }

  function isConfigured() {
    return credentialState.configured === true;
  }

  /** The session, logging in with the stored credential when there is no valid one. */
  async function currentSession({ force = false, signal = null } = {}) {
    if (!credentialState.configured && credentialRead) await Promise.resolve(credentialRead).catch(() => null);
    const raw = await readCredential();
    const decoded = decodeCredentials(raw);
    if (!decoded) {
      session = null;
      throw new ZlibError('Add your Z-Library account in Settings → Z-Library.', { code: 'auth' });
    }
    const conf = settings();
    const fresh = session && !force && session.mode === decoded.mode && (now() - session.at) < SESSION_TTL_MS
      && session.domain === conf.domain;
    if (fresh) return session;

    if (decoded.mode === 'token') {
      const candidate = { userId: decoded.userId, userKey: decoded.userKey, mode: 'token', at: now(), domain: conf.domain, quota: null };
      const user = await api.profile({ session: candidate, domain: conf.domain, signal });
      session = { ...candidate, at: now(), quota: quotaOf(user) };
      return session;
    }

    const user = await api.login({ credentials: decoded, domain: conf.domain, signal });
    session = {
      userId: user.id,
      userKey: user.key,
      mode: 'password',
      domain: conf.domain,
      at: now(),
      quota: quotaOf(user)
    };
    return session;
  }

  function quotaOf(user) {
    if (!user) return null;
    return {
      downloadsToday: user.downloadsToday !== undefined ? user.downloadsToday : null,
      downloadLimit: user.downloadLimit !== undefined ? user.downloadLimit : null,
      premium: Boolean(user.premium)
    };
  }

  /** Never returns the credential. */
  async function credentialsStatus() {
    const state = credentialState.configured ? credentialState : await refreshCredentialState();
    return { ...state, sessionActive: Boolean(session), quota: session ? session.quota || null : null };
  }

  /**
   * Store an account and, optionally, prove it in the same call.
   * `verify` is on by default because a credential that cannot sign in is not a
   * useful thing to tell the reader has been saved.
   */
  async function setCredentials(input = {}, { verify = true } = {}) {
    const encoded = encodeCredentials(input);
    if (!encoded.ok) return { ok: false, message: encoded.message };
    const stored = await secretStore.set(encoded.value);
    if (!stored || stored.ok === false) {
      return { ok: false, message: (stored && stored.message) || 'The credential could not be stored.' };
    }
    session = null;
    await refreshCredentialState();
    let verified = null;
    if (verify) {
      try {
        const active = await currentSession({ force: true });
        const user = await api.profile({ session: active, domain: settings().domain });
        active.quota = quotaOf(user);
        verified = { ok: true, account: user.email || user.name || `account ${user.id}`, quota: active.quota };
      } catch (err) {
        const wrapped = asZlibError(err);
        verified = { ok: false, code: wrapped.code, message: wrapped.message };
      }
    }
    return {
      ok: true,
      stored: stored.stored || null,
      message: stored.message || null,
      verified,
      status: await credentialsStatus()
    };
  }

  async function removeCredentials() {
    const result = await secretStore.remove();
    session = null;
    await refreshCredentialState();
    return { ok: result.ok !== false, ...result, status: await credentialsStatus() };
  }

  /** Re-check the account against the configured mirror. */
  async function verify() {
    try {
      const active = await currentSession({ force: true });
      const user = await api.profile({ session: active, domain: settings().domain });
      active.quota = quotaOf(user);
      return { ok: true, account: user.email || user.name || `account ${user.id}`, quota: active.quota, status: await credentialsStatus() };
    } catch (err) {
      const wrapped = asZlibError(err);
      return { ok: false, code: wrapped.code, message: wrapped.message };
    }
  }

  // ------------------------------- searching -------------------------------

  function searchKey(params) {
    const conf = settings();
    const extensions = Array.isArray(params.extensions) && params.extensions.length
      ? params.extensions.map((value) => safeFormat(value)).filter(Boolean)
      : (params.formatsOnly ? conf.extensions : null);
    return JSON.stringify([
      conf.domain,
      String(params.query || '').trim().toLowerCase(),
      Number(params.page) || 1,
      Number(params.limit) || 20,
      extensions,
      params.languages || null,
      params.yearFrom || null,
      params.yearTo || null,
      params.order || null,
      params.formatsOnly === true,
      params.contentType || null
    ]);
  }

  /**
   * Search the catalogue.
   *
   * A stored account is used when there is one, because the quota and the
   * account's own ranking come with it. A missing account is not a failure: the
   * catalogue is browsable anonymously, so the request is retried once without
   * a session rather than telling the reader to sign in before they can look.
   */
  async function search(params = {}) {
    const query = String(params.query == null ? '' : params.query).trim();
    if (!query) throw new ZlibError('Enter something to search for.', { code: 'invalid' });
    const conf = settings();
    const key = searchKey({ ...params, query });
    const cached = searchCache.get(key);
    if (cached && now() - cached.at < SEARCH_TTL_MS) return { ...cached.value, cached: true };
    if (inflightSearches.has(key)) return inflightSearches.get(key);

    const limit = Math.max(1, Math.min(50, Number(params.limit) || 20));
    const extensions = Array.isArray(params.extensions) && params.extensions.length
      ? params.extensions
      : (params.formatsOnly ? conf.extensions : null);

    const job = (async () => {
      let active = null;
      try {
        active = await currentSession();
      } catch (err) {
        const wrapped = asZlibError(err);
        if (wrapped.code !== 'auth') throw wrapped;
        active = null; // anonymous browsing is allowed
      }
      let result;
      try {
        result = await api.search({
          session: active,
          domain: conf.domain,
          query,
          page: params.page,
          limit,
          extensions,
          languages: params.languages || (conf.language ? [conf.language] : null),
          yearFrom: params.yearFrom,
          yearTo: params.yearTo,
          order: params.order,
          contentType: params.contentType || null,
          signal: params.signal || null
        });
      } catch (err) {
        const wrapped = asZlibError(err);
        // A session that expired between the cache check and the request is
        // worth exactly one retry, without it.
        if (wrapped.code === 'auth' && active) {
          session = null;
          result = await api.search({
            session: null, domain: conf.domain, query, page: params.page, limit,
            extensions, languages: params.languages || (conf.language ? [conf.language] : null),
            yearFrom: params.yearFrom, yearTo: params.yearTo, order: params.order,
            contentType: params.contentType || null, signal: params.signal || null
          });
        } else {
          throw wrapped;
        }
      }
      const value = {
        ok: true,
        books: result.books,
        page: result.page,
        totalPages: result.totalPages,
        totalItems: result.totalItems,
        anonymous: !active,
        quota: session ? session.quota || null : null
      };
      searchCache.set(key, { at: now(), value });
      // Bounded: a long session cannot grow this without limit.
      if (searchCache.size > 40) searchCache.delete(searchCache.keys().next().value);
      return value;
    })();

    inflightSearches.set(key, job);
    try {
      return await job;
    } finally {
      inflightSearches.delete(key);
    }
  }

  async function detail({ id, hash } = {}) {
    const cleanId = safeBookId(id);
    const cleanHash = safeHash(hash);
    if (!cleanId || !cleanHash) throw new ZlibError('That result has no usable book id or file hash.', { code: 'invalid' });
    const key = `${cleanId}:${cleanHash}:${settings().domain}`;
    if (inflightDetails.has(key)) return inflightDetails.get(key);
    const job = (async () => {
      let active = null;
      try {
        active = await currentSession();
      } catch (_) {
        active = null;
      }
      return api.detail({ session: active, domain: settings().domain, id: cleanId, hash: cleanHash, signal: null });
    })();
    inflightDetails.set(key, job);
    try {
      return await job;
    } finally {
      inflightDetails.delete(key);
    }
  }

  // ------------------------------- downloads -------------------------------

  function emitProgress(payload) {
    if (typeof onProgress === 'function') {
      try {
        onProgress(payload);
      } catch (_) {
        /* a renderer listener that throws must not break a download */
      }
    }
  }

  function notifyChange(payload) {
    if (typeof onChange === 'function') {
      try {
        onChange(payload);
      } catch (_) {
        /* same */
      }
    }
  }

  /** Every file already on disk for this id, so a re-download cannot duplicate. */
  function existingAcquisition(id) {
    const dir = libraryDir();
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch (_) {
      return null;
    }
    const match = entries.find((entry) => entry.startsWith(`${id}-`) && !entry.endsWith('.part'));
    if (!match) return null;
    const filePath = path.join(dir, match);
    const format = safeFormat(match.split('.').pop());
    const integrity = checkIntegrity(filePath, { format: format || 'pdf' });
    if (!integrity.ok) return null;
    let book = null;
    try {
      const rows = store.listBooks ? store.listBooks({ limit: 100000 }) : [];
      book = rows.find((row) => row.path === filePath) || null;
    } catch (_) {
      book = null;
    }
    return { path: filePath, bytes: integrity.sizeBytes, format, bookId: book ? book.id : null };
  }

  function assignDestination(bookId, { folderId = null, collectionId = null } = {}) {
    if (bookId == null) return false;
    let assigned = false;
    if (folderId != null && folderId !== '') {
      const numFolderId = Number(folderId);
      if (Number.isInteger(numFolderId) && numFolderId > 0 && typeof store.setBookFolders === 'function') {
        store.setBookFolders(bookId, numFolderId);
        assigned = true;
      }
    }
    if (collectionId != null && collectionId !== '') {
      if (typeof store.addCollectionItem === 'function') {
        store.addCollectionItem(collectionId, { bookId });
        assigned = true;
      } else if (typeof store.setBookFolders === 'function') {
        const numColId = Number(collectionId);
        if (Number.isInteger(numColId) && numColId > 0) {
          store.setBookFolders(bookId, numColId);
          assigned = true;
        }
      }
    }
    return assigned;
  }

  function needsDetailDescription(record) {
    if (!record) return true;
    const desc = String(record.description || '').trim();
    if (!desc || desc.length < 20) return true;
    return desc.endsWith('…') || desc.endsWith('...');
  }

  /**
   * Download one book and, when it is readable here, shelve it.
   *
   * `open` only tells the caller's UI what the reader asked for; the service
   * never opens a window, so the decision stays in the renderer.
   */
  async function download({ id, hash, record = null, title = null, folderId = null, collectionId = null } = {}) {
    const cleanId = safeBookId(id);
    const cleanHash = safeHash(hash);
    if (!cleanId || !cleanHash) throw new ZlibError('That result has no usable book id or file hash.', { code: 'invalid' });
    const conf = settings();
    if (!conf.downloadsEnabled) {
      throw new ZlibError('Downloads are turned off in Settings → Z-Library.', { code: 'disabled' });
    }
    const running = downloads.get(cleanId);
    if (running) return running.promise;

    const already = existingAcquisition(cleanId);
    if (already) {
      const bookId = already.bookId || registered.get(cleanId) || null;
      const wasRegistered = bookId != null && registered.has(cleanId);
      if (bookId != null) registered.set(cleanId, bookId);
      const assigned = assignDestination(bookId, { folderId, collectionId });
      if (assigned || (bookId != null && !wasRegistered)) {
        notifyChange({ reason: 'reused', id: cleanId, bookId, assigned });
      }
      return {
        ok: true,
        downloaded: false,
        reused: true,
        bookId,
        path: already.path,
        bytes: already.bytes,
        format: already.format,
        readable: already.format === 'pdf',
        record
      };
    }

    const job = {
      controller: new AbortController(),
      phase: 'start',
      received: 0,
      total: null,
      percent: null,
      error: null,
      code: null,
      title: title || (record && record.title) || null,
      startedAt: now()
    };
    downloads.set(cleanId, job);

    job.promise = (async () => {
      emitProgress({ id: cleanId, phase: 'start', received: 0, total: null, title: job.title, percent: null });
      let partPath = null;
      let lastError = null;
      try {
        const dir = ensureDir(libraryDir());
        const space = freeSpace(dir);
        if (space != null && space < DISK_HEADROOM) {
          throw new ZlibError('There is not enough free disk space to download this book.', { code: 'disk' });
        }
        const active = await currentSession();
        // A record the renderer passed is metadata only. Its size is never used
        // as the expected length: a catalogue's `filesize` is a display value,
        // and failing an otherwise good download on it would be a guess
        // pretending to be a check.
        const supplied = Boolean(record && record.title);
        let book = supplied ? { ...record } : await api.detail({
          session: active, domain: conf.domain, id: cleanId, hash: cleanHash
        });
        if (supplied && needsDetailDescription(book)) {
          const detailed = await api.detail({
            session: active, domain: conf.domain, id: cleanId, hash: cleanHash
          }).catch(() => null);
          if (detailed && typeof detailed === 'object') {
            book = {
              ...book,
              description: detailed.description || book.description || null,
              publisher: book.publisher || detailed.publisher || null,
              pages: book.pages || detailed.pages || null,
              year: book.year || detailed.year || null,
              authors: (Array.isArray(book.authors) && book.authors.length) ? book.authors : (detailed.authors || []),
              extension: book.extension || detailed.extension || null
            };
          }
        }
        const title2 = cleanText(book.title || job.title, 300) || `Z-Library ${cleanId}`;
        const stem = safeStem(title2, cleanId);
        let format = safeFormat(book.extension) || safeFormat((book.hash || '').split('.').pop()) || null;

        for (let attempt = 0; attempt <= DOWNLOAD_RETRIES; attempt += 1) {
          try {
            partPath = path.join(dir, `${stem}.${format || 'pdf'}.part`);
            const result = await api.download({
              session: active,
              domain: conf.domain,
              id: cleanId,
              hash: cleanHash,
              targetPath: partPath,
              // Never the catalogue's displayed size: this service checks the
              // transport length and the file signature instead, which are
              // facts rather than a rounded label.
              expectedBytes: null,
              fallbackFormat: format,
              signal: job.controller.signal,
              onProgress: (payload) => {
                job.phase = 'downloading';
                job.received = payload.received;
                job.total = payload.total;
                job.percent = payload.percent;
                emitProgress({
                  id: cleanId,
                  phase: 'downloading',
                  received: payload.received,
                  total: payload.total,
                  percent: payload.percent,
                  title: title2
                });
              }
            });
            format = result.format || format || 'pdf';
            job.phase = 'verifying';
            const integrity = checkIntegrity(partPath, { format });
            if (!integrity.ok) throw new ZlibError(integrity.reason, { code: 'invalid' });

            const finalPath = path.join(dir, `${stem}.${extensionFor(format).replace(/^\./, '')}`);
            await fsp.rm(finalPath, { force: true }).catch(() => {});
            await fsp.rename(partPath, finalPath);
            partPath = null;

            const readable = format === 'pdf';
            const shelvable = isReadableFormat(format) && ACCEPTED_FORMATS.has(format);
            let bookId = null;
            if (shelvable) {
              job.phase = 'importing';
              bookId = store.addBook({
                title: title2,
                author: (book.authors && book.authors[0]) || null,
                path: finalPath,
                sizeBytes: integrity.sizeBytes,
                format,
                pageCount: book.pages || null
              });
              store.updateBook(bookId, {
                origin: 'local',
                source: 'local',
                storageStatus: 'available',
                description: book.description || null,
                publisher: book.publisher || null,
                publishedAt: book.year ? String(book.year) : null
              });
              assignDestination(bookId, { folderId, collectionId });
              registered.set(cleanId, bookId);
              if (thumbnails && typeof thumbnails.request === 'function') {
                Promise.resolve().then(() => thumbnails.request(bookId)).catch(() => {});
              }
              if (typeof onImported === 'function') {
                Promise.resolve().then(() => onImported(bookId)).catch(() => {});
              }
            }

            job.phase = 'done';
            job.received = integrity.sizeBytes;
            job.total = integrity.sizeBytes;
            job.percent = 100;
            emitProgress({
              id: cleanId, phase: 'done', received: integrity.sizeBytes,
              total: integrity.sizeBytes, percent: 100, title: title2, bookId
            });
            notifyChange({ reason: 'downloaded', id: cleanId, bookId });

            return {
              ok: true,
              downloaded: true,
              bookId,
              path: finalPath,
              bytes: integrity.sizeBytes,
              format,
              readable,
              title: title2,
              record: book
            };
          } catch (err) {
            lastError = asZlibError(err);
            if (lastError.code === 'cancelled' || lastError.code === 'auth' || lastError.code === 'quota') break;
            if (attempt < DOWNLOAD_RETRIES) {
              await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
            }
          }
        }
        throw lastError || new ZlibError('The download failed.', { code: 'error' });
      } catch (err) {
        const wrapped = asZlibError(err);
        const isCancelled = wrapped.code === 'cancelled';
        const phase = isCancelled ? 'cancelled' : 'failed';
        job.phase = phase;
        job.code = wrapped.code;
        job.error = wrapped.message;
        emitProgress({ id: cleanId, phase, received: job.received, total: job.total, percent: null, title: job.title, code: wrapped.code, message: wrapped.message });
        notifyChange({ reason: isCancelled ? 'download-cancelled' : 'download-failed', id: cleanId, code: wrapped.code });
        throw wrapped;
      } finally {
        if (partPath) await fsp.rm(partPath, { force: true }).catch(() => {});
        downloads.delete(cleanId);
      }
    })();

    return job.promise;
  }

  function cancelDownload(id) {
    const cleanId = safeBookId(id);
    if (!cleanId) return { ok: false, reason: 'invalid' };
    const job = downloads.get(cleanId);
    if (!job) return { ok: false, reason: 'not-running' };
    job.phase = 'cancelled';
    job.code = 'cancelled';
    job.controller.abort();
    return { ok: true };
  }

  function downloadStatus() {
    return {
      ok: true,
      active: [...downloads.entries()].map(([id, job]) => ({
        id,
        phase: job.phase,
        received: job.received,
        total: job.total,
        percent: job.percent,
        error: job.error,
        code: job.code,
        title: job.title,
        startedAt: job.startedAt
      })),
      dir: libraryDir()
    };
  }

  async function getCover(url) {
    const key = String(url || '').trim();
    if (!key) return { ok: false, error: 'Missing cover URL.', code: 'invalid' };
    if (coverCache.has(key)) {
      const cached = coverCache.get(key);
      coverCache.delete(key);
      coverCache.set(key, cached);
      return cached;
    }
    if (typeof api.fetchCover !== 'function') {
      return { ok: false, error: 'Cover fetching is unavailable.', code: 'unsupported' };
    }
    const result = await api.fetchCover(key);
    if (result && result.ok && result.dataUrl) {
      coverCache.set(key, result);
      if (coverCache.size > COVER_CACHE_MAX) {
        coverCache.delete(coverCache.keys().next().value);
      }
    }
    return result;
  }

  async function probeMirrors(opts = {}) {
    if (typeof api.probeMirrors !== 'function') {
      return { ok: false, error: 'Mirror probing is unavailable.', code: 'unsupported' };
    }
    return api.probeMirrors(opts);
  }

  // --------------------------------- status --------------------------------

  async function status() {
    if (!credentialState.configured) await refreshCredentialState();
    const conf = settings();
    return {
      ok: true,
      configured: credentialState.configured,
      backend: credentialState.backend,
      mode: credentialState.mode,
      account: credentialState.hint,
      warning: credentialState.warning || null,
      sessionActive: Boolean(session),
      quota: session ? session.quota || null : null,
      domain: conf.domain,
      domainIsCustom: conf.domainIsCustom,
      downloadsEnabled: conf.downloadsEnabled,
      libraryDir: conf.libraryDir,
      libraryDirIsDefault: conf.libraryDirIsDefault,
      extensions: conf.extensions,
      language: conf.language,
      mirrors: OFFICIAL_MIRRORS,
      limitBytes: MAX_DOWNLOAD_BYTES
    };
  }

  /**
   * The narrow surface Research Discovery uses.
   *
   * A connector gets a list of plain records and nothing else: no session, no
   * credential, no download path. Discovery may therefore show what the
   * catalogue holds without ever being able to fetch a file, even if the
   * connector is compromised.
   */
  async function discoverySearch({ query, limit = 10 } = {}) {
    const conf = settings();
    let active = null;
    try {
      active = await currentSession();
    } catch (_) {
      active = null;
    }
    const result = await api.search({
      session: active,
      domain: conf.domain,
      query,
      limit: Math.max(1, Math.min(20, Number(limit) || 10)),
      extensions: conf.extensions,
      // `language` is null when the reader has no preference, and a filter of
      // `[null]` would ask the mirror for books in no language at all.
      languages: conf.language && conf.language !== 'any' ? [conf.language] : null
    });
    return { ok: true, books: result.books, totalItems: result.totalItems, anonymous: !active };
  }

  // Fail closed and early: a service constructed with no credential store still
  // answers `configured: false` instead of pretending a key might appear.
  void refreshCredentialState().catch(() => {});

  return {
    settings,
    updateSettings,
    status,
    credentials: {
      status: credentialsStatus,
      set: setCredentials,
      remove: removeCredentials,
      verify
    },
    isConfigured,
    refreshCredentialState,
    search,
    detail,
    download,
    cancelDownload,
    downloadStatus,
    getCover,
    probeMirrors,
    discoverySearch,
    libraryDir,
    // Exposed for the harness: the same client the service uses, so a test can
    // assert what was requested without reaching into module internals.
    client: api
  };
}

module.exports = {
  createZlibService,
  SETTINGS_KEY,
  SECRET_SERVICE,
  SECRET_ACCOUNT,
  encodeCredentials,
  decodeCredentials,
  ACCEPTED_FORMATS,
  SESSION_TTL_MS,
  SEARCH_TTL_MS
};