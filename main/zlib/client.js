/* ============================================================================
   Z-Library: the only code in Flipbook that talks to a Z-Library mirror.

   It implements the mobile EAPI contract (see `parse.js` for the endpoint list
   and the open-source references it was cross-checked against):

     POST /eapi/user/login               form fields email, password
     GET  /eapi/user/profile             account + today's download quota
     POST /eapi/book/search              message, page, limit, extensions[], languages[]
     GET  /eapi/book/{id}/{hash}         one full record
     GET  /eapi/book/{id}/{hash}/file    redirects to the file

   What this module will not do, by construction:

     - solve a challenge. A DiamWall interstitial, a CAPTCHA or a bot gate is
       reported as `blocked` and the UI tells the reader to finish that check in
       their own browser. There is no proof-of-work solver and no evasion path
       here — that would be a different program;
     - keep a credential. The session arrives per call and is passed through the
       headers the EAPI documents (`remix-userid` / `remix-userkey`); it is never
       stored on the client object, never sent to a host that is not the
       configured mirror, and never written to a log;
     - follow a redirect blindly. Hops are walked by hand, capped at four, and a
       destination on a loopback/LAN/link-local address is refused before the
       request is made, because the cookie is attached to it;
     - hammer the origin. One shared rate limiter for every request in the
       process, full-jitter retry on transient failures, and `Retry-After` is
       honoured.

   Personal Z-Library domains are the documented way to download: the shared
   `z-library.*` hosts serve search but refuse files for most accounts. The
   reader configures their own domain, and this client treats it as the origin
   for every request it makes.
   ========================================================================== */

const fsp = require('node:fs/promises');
const path = require('node:path');

const { safeDomain, safeBookId, safeHash, safeFormat, safeFilenameHint, isBlockedHost } = require('./sanitize');
const { parseSearch, parseBook, parseUser, parseFileError } = require('./parse');

/** Mirrors Flipbook offers. The first one is the default. */
const OFFICIAL_MIRRORS = [
  { host: 'z-library.sk', label: 'Z-Library (.sk)' },
  { host: 'z-lib.gd', label: 'Z-Library (.gd)' },
  { host: '1lib.sk', label: 'Z-Library (1lib.sk)' },
  { host: 'z-library.biz', label: 'Z-Library (.biz)' }
];
const OFFICIAL_HOSTS = OFFICIAL_MIRRORS.map((entry) => entry.host);
const DEFAULT_DOMAIN = OFFICIAL_MIRRORS[0].host;

const TIMEOUTS = { request: 20000, search: 30000, detail: 20000, download: 120000 };
const MIN_INTERVAL_MS = 400;
const RETRIES = 2;
const MAX_REDIRECTS = 4;
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 250;

/** Every failure the UI has to be able to name. */
class ZlibError extends Error {
  constructor(message, { code = 'error', status = null, retryAfter = null, cause = null } = {}) {
    super(message);
    this.name = 'ZlibError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
    if (cause) this.cause = cause;
  }
}

/** Normalise anything thrown into a ZlibError with a code. */
function asZlibError(err, fallback = 'error') {
  if (err instanceof ZlibError) return err;
  if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
    return new ZlibError('The request was cancelled.', { code: 'cancelled', cause: err });
  }
  const message = err && err.message ? err.message : String(err || 'Unknown error');
  return new ZlibError(message, { code: fallback, cause: err });
}

/** True when a code means "this will not change if we immediately retry". */
function isTerminalCode(code) {
  return code === 'auth' || code === 'quota' || code === 'notfound' || code === 'invalid' || code === 'blocked';
}

/** Full jitter, capped, so a burst of failures does not synchronise. */
function backoffMs(attempt) {
  const ceiling = Math.min(8000, 500 * 2 ** attempt);
  return Math.round(Math.random() * ceiling);
}

/** A serial rate limiter shared by every request this process makes. */
function createLimiter({ minGapMs = MIN_INTERVAL_MS, now = () => Date.now() } = {}) {
  let queue = Promise.resolve();
  let last = 0;
  return function schedule(task) {
    const run = queue.then(async () => {
      const wait = Math.max(0, last + minGapMs - now());
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      last = now();
      return task();
    });
    // The queue must survive a rejected task, or one failure would wedge it.
    queue = run.then(() => undefined, () => undefined);
    return run;
  };
}

/** The browser-shaped headers the EAPI expects. */
function baseHeaders() {
  return {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'en-US,en;q=0.9',
    'user-agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
      '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
  };
}

/** The credential, spelled the three ways the EAPI documents it. */
function authHeaders(session) {
  if (!session || !session.userId || !session.userKey) return {};
  return {
    'remix-userid': String(session.userId),
    'remix-userkey': String(session.userKey),
    cookie: `remix_userid=${encodeURIComponent(String(session.userId))}; remix_userkey=${encodeURIComponent(String(session.userKey))}`
  };
}

/**
 * @param {object} [options]
 * @param {Function} [options.fetchImpl]
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 * @param {number}   [options.minGapMs]
 */
function createZlibClient({ fetchImpl = null, log = () => {}, now = () => Date.now(), minGapMs = MIN_INTERVAL_MS } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const schedule = createLimiter({ minGapMs, now });
  const counters = { search: 0, detail: 0, login: 0, profile: 0, download: 0, errors: 0, retries: 0 };

  function note(kind, extra) {
    if (counters[kind] !== undefined) counters[kind] += 1;
    if (extra) log(extra);
  }

  /** The origin for a configured domain, or the default mirror. */
  function resolveDomain(value) {
    const parsed = safeDomain(value, { official: OFFICIAL_HOSTS });
    if (!parsed) return { origin: `https://${DEFAULT_DOMAIN}`, host: DEFAULT_DOMAIN, custom: false };
    return parsed;
  }

  function requireId(id, hash) {
    const cleanId = safeBookId(id);
    const cleanHash = safeHash(hash);
    if (!cleanId) throw new ZlibError('That result has no usable book id.', { code: 'invalid' });
    if (!cleanHash) throw new ZlibError('That result has no usable file hash.', { code: 'invalid' });
    return { id: cleanId, hash: cleanHash };
  }

  /** One request with timeout, rate limit, and full-jitter retry. */
  async function request(url, { method = 'GET', body = null, session = null, timeoutMs = TIMEOUTS.request, signal = null, allowAnonymous = true } = {}) {
    if (!allowAnonymous && !session) {
      throw new ZlibError('This request needs your Z-Library account. Add it in Settings → Z-Library.', { code: 'auth' });
    }
    let attempt = 0;
    let lastError = null;
    while (attempt <= RETRIES) {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) throw new ZlibError('The request was cancelled.', { code: 'cancelled' });
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = { ...baseHeaders(), ...authHeaders(session) };
        let payload = null;
        if (body) {
          headers['content-type'] = 'application/x-www-form-urlencoded';
          payload = new URLSearchParams(body).toString();
        }
        const res = await schedule(() => doFetch(url, { method, headers, body: payload, signal: controller.signal, redirect: 'manual' }));
        const text = await res.text();
        if (res.status === 429) {
          const retryAfter = Number(res.headers && res.headers.get ? res.headers.get('retry-after') : 0) || null;
          lastError = new ZlibError('Z-Library is rate limiting this connection. Try again in a minute.', {
            code: 'blocked', status: 429, retryAfter
          });
        } else if (res.status === 401 || res.status === 403) {
          lastError = new ZlibError(
            'Z-Library refused the session. Check the account in Settings → Z-Library.',
            { code: 'auth', status: res.status }
          );
          throw lastError; // terminal: retrying a rejection only spends the quota
        } else if (res.status >= 500) {
          lastError = new ZlibError(`Z-Library answered with HTTP ${res.status}.`, { code: 'network', status: res.status });
        } else {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {
            json = null;
          }
          if (json) return { status: res.status, json, text, url };
          const classified = parseFileError(text);
          if (res.status === 404) {
            throw new ZlibError(classified.message || 'That book is not on this mirror.', { code: 'notfound', status: 404 });
          }
          if (res.status >= 400) {
            throw new ZlibError(classified.message || `Z-Library answered with HTTP ${res.status}.`, { code: classified.code === 'error' ? 'network' : classified.code, status: res.status });
          }
          // A 200 that is not JSON: a challenge page, or an endpoint that
          // changed shape. Both are reported rather than parsed hopefully.
          throw new ZlibError(classified.message || 'Z-Library answered with something that is not JSON.', { code: classified.code === 'error' ? 'invalid' : classified.code, status: res.status });
        }
      } catch (err) {
        const wrapped = asZlibError(err);
        if (wrapped.code === 'cancelled') throw wrapped;
        if (wrapped instanceof ZlibError && isTerminalCode(wrapped.code)) throw wrapped;
        lastError = wrapped;
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      attempt += 1;
      if (attempt <= RETRIES) {
        counters.retries += 1;
        const wait = lastError && lastError.retryAfter ? Math.min(15000, lastError.retryAfter * 1000) : backoffMs(attempt);
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
    counters.errors += 1;
    throw lastError || new ZlibError('Z-Library could not be reached.', { code: 'network' });
  }

  // ---------------------------------------------------------------- verbs --

  /**
   * Exchange an email and password for the session credential.
   * The password is used once and is not retained by this client.
   */
  async function login({ credentials, domain = DEFAULT_DOMAIN, signal = null } = {}) {
    const origin = resolveDomain(domain).origin;
    if (!credentials || credentials.mode !== 'password' || !credentials.email || !credentials.password) {
      throw new ZlibError('Email and password are both needed to sign in.', { code: 'invalid' });
    }
    note('login');
    const res = await request(`${origin}/eapi/user/login`, {
      method: 'POST',
      body: {
        email: String(credentials.email),
        password: String(credentials.password),
        site_mode: 'books',
        action: 'login',
        isSingleLogin: '1',
        redirectUrl: '',
        gg_json_mode: '1'
      },
      timeoutMs: TIMEOUTS.request,
      signal,
      allowAnonymous: true
    });
    const parsed = parseUser(res.json);
    if (!parsed.ok) throw new ZlibError(parsed.message, { code: parsed.code, status: res.status });
    return parsed.user;
  }

  /** Prove a stored token still works and read the quota that comes with it. */
  async function profile({ session, domain = DEFAULT_DOMAIN, signal = null } = {}) {
    if (!session || !session.userId || !session.userKey) {
      throw new ZlibError('No Z-Library session is stored.', { code: 'auth' });
    }
    const origin = resolveDomain(domain).origin;
    note('profile');
    const res = await request(`${origin}/eapi/user/profile`, { session, timeoutMs: TIMEOUTS.request, signal, allowAnonymous: false });
    const parsed = parseUser(res.json);
    if (!parsed.ok) throw new ZlibError(parsed.message, { code: parsed.code, status: res.status });
    return parsed.user;
  }

  /**
   * Search the catalogue.
   *
   * `contentType: 'article'` restricts the search to Z-Library's article pool.
   *
   * Anonymous search is allowed by the mirrors: the EAPI is the Android
   * client's own endpoint, and browsing the catalogue needs no account. The
   * session is attached when there is one so results carry the account's own
   * quota information, but its absence is not an error.
   */
  async function search({
    session = null, domain = DEFAULT_DOMAIN, query, page = 1, limit = 20,
    extensions = null, languages = null, yearFrom = null, yearTo = null, order = null,
    contentType = null, signal = null
  } = {}) {
    const text = String(query == null ? '' : query).trim();
    if (!text) throw new ZlibError('Enter something to search for.', { code: 'invalid' });
    if (text.length > 200) throw new ZlibError('That search text is too long.', { code: 'invalid' });
    const origin = resolveDomain(domain).origin;
    const body = {
      message: text,
      page: String(Math.max(1, Math.min(100, Number(page) || 1))),
      limit: String(Math.max(1, Math.min(50, Number(limit) || 20)))
    };
    const exts = (Array.isArray(extensions) ? extensions : []).map((value) => safeFormat(value)).filter(Boolean);
    if (exts.length) body['extensions[]'] = exts;
    const langs = (Array.isArray(languages) ? languages : []).map((value) => String(value).toLowerCase()).filter((value) => /^[a-z][a-z-]{1,20}$/.test(value));
    if (langs.length) body['languages[]'] = langs;
    if (Number(yearFrom)) body.yearFrom = String(Math.trunc(Number(yearFrom)));
    if (Number(yearTo)) body.yearTo = String(Math.trunc(Number(yearTo)));
    if (order === 'popular' || order === 'date' || order === 'title') body.order = order;
    // The EAPI keeps books and articles in separate pools behind the `e` filter.
    // `e=article` is a filter, not a mode switch: an empty answer means the
    // article pool had nothing, which is a result and not an error.
    if (contentType === 'article') body.e = 'article';

    note('search');
    const res = await request(`${origin}/eapi/book/search`, {
      method: 'POST', body, session, timeoutMs: TIMEOUTS.search, signal
    });
    const parsed = parseSearch(res.json, { domain: resolveDomain(domain).host });
    if (!parsed.ok) throw new ZlibError(parsed.message, { code: parsed.code, status: res.status });
    return parsed;
  }

  /** One full record. Required before a download so the hash is the file's own. */
  async function detail({ session = null, domain = DEFAULT_DOMAIN, id, hash, signal = null } = {}) {
    const clean = requireId(id, hash);
    const origin = resolveDomain(domain).origin;
    note('detail');
    const res = await request(`${origin}/eapi/book/${clean.id}/${clean.hash}`, {
      session, timeoutMs: TIMEOUTS.detail, signal
    });
    const parsed = parseBook(res.json, { domain: resolveDomain(domain).host });
    if (!parsed.ok) throw new ZlibError(parsed.message, { code: parsed.code, status: res.status });
    if (!parsed.book.hash) parsed.book.hash = clean.hash;
    return parsed.book;
  }

  /**
   * Walk the redirect chain of `/eapi/book/{id}/{hash}/file` without fetching
   * the body yet. Returns the address the bytes live at.
   *
   * The credential is attached only while the chain stays on the configured
   * mirror's own host: a redirect to a file host is a presigned address and needs
   * no cookie, and sending the cookie there would hand it to a third party.
   */
  async function resolveFileUrl({ session, domain = DEFAULT_DOMAIN, id, hash, signal = null } = {}) {
    const clean = requireId(id, hash);
    const { origin, host } = resolveDomain(domain);
    let url = `${origin}/eapi/book/${clean.id}/${clean.hash}/file`;
    let auth = session;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = new URL(url);
      if (target.protocol !== 'https:') throw new ZlibError('Z-Library pointed the download at a non-https address.', { code: 'invalid' });
      if (isBlockedHost(target.hostname)) throw new ZlibError('Refusing a download address that points inside the local network.', { code: 'invalid' });
      const sendAuth = target.hostname === host || target.hostname.endsWith(`.${host}`);
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) throw new ZlibError('The download was cancelled.', { code: 'cancelled' });
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(() => controller.abort(), TIMEOUTS.request);
      try {
        const res = await schedule(() => doFetch(url, {
          method: 'GET',
          headers: { ...baseHeaders(), ...(sendAuth ? authHeaders(auth) : {}) },
          redirect: 'manual',
          signal: controller.signal
        }));
        // Any body is drained and discarded: only the Location header matters.
        const location = res.headers && res.headers.get ? res.headers.get('location') : null;
        const type = (res.headers && res.headers.get ? res.headers.get('content-type') : '') || '';
        await res.arrayBuffer().catch(() => null);
        if (res.status >= 300 && res.status < 400 && location) {
          url = new URL(location, url).toString();
          continue;
        }
        if (res.status === 401 || res.status === 403) {
          throw new ZlibError('Z-Library refused the download for this session.', { code: 'auth', status: res.status });
        }
        if (res.status === 404) throw new ZlibError('That file is no longer on this mirror.', { code: 'notfound', status: 404 });
        if (res.status === 429) throw new ZlibError('Z-Library is rate limiting downloads. Try again shortly.', { code: 'blocked', status: 429 });
        if (res.status >= 400) throw new ZlibError(`Z-Library answered the download with HTTP ${res.status}.`, { code: 'network', status: res.status });
        if (/application\/json|text\/html/i.test(type)) {
          const text = await res.text().catch(() => '');
          const classified = parseFileError(text);
          throw new ZlibError(classified.message, { code: classified.code === 'error' ? 'invalid' : classified.code, status: res.status });
        }
        return { url, contentType: type || null };
      } catch (err) {
        throw asZlibError(err);
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    }
    throw new ZlibError('Z-Library redirected the download too many times.', { code: 'invalid' });
  }

  /**
   * Fetch the file for a book into `targetPath` (a `.part` path chosen by the
   * caller) and report real progress. Never becomes the book itself: the caller
   * validates the bytes and renames.
   *
   * Returns `{ path, bytes, contentType, filename, format }`.
   */
  async function download({
    session, domain = DEFAULT_DOMAIN, id, hash, targetPath,
    expectedBytes = null, fallbackFormat = null, signal = null, onProgress = null
  } = {}) {
    const clean = requireId(id, hash);
    if (!targetPath) throw new ZlibError('A download needs a destination.', { code: 'invalid' });
    if (!session || !session.userId || !session.userKey) {
      throw new ZlibError('Downloads need your Z-Library account. Add it in Settings → Z-Library.', { code: 'auth' });
    }

    const resolved = await resolveFileUrl({ session, domain, id: clean.id, hash: clean.hash, signal });

    const { host } = resolveDomain(domain);
    const target = new URL(resolved.url);
    const sendAuth = target.hostname === host || target.hostname.endsWith(`.${host}`);

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) throw new ZlibError('The download was cancelled.', { code: 'cancelled' });
      signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), TIMEOUTS.download);

    let handle = null;
    let received = 0;
    let total = null;
    let lastProgress = 0;
    try {
      const res = await schedule(() => doFetch(resolved.url, {
        method: 'GET',
        headers: { ...baseHeaders(), ...(sendAuth ? authHeaders(session) : {}) },
        redirect: 'follow',
        signal: controller.signal
      }));

      if (res.status === 401 || res.status === 403) throw new ZlibError('Z-Library refused the download for this session.', { code: 'auth', status: res.status });
      if (res.status === 404) throw new ZlibError('That file is no longer on this mirror.', { code: 'notfound', status: res.status });
      if (res.status === 429) throw new ZlibError('Z-Library is rate limiting downloads. Try again shortly.', { code: 'blocked', status: res.status });
      if (!res.ok) throw new ZlibError(`Z-Library answered the download with HTTP ${res.status}.`, { code: res.status >= 500 ? 'network' : 'invalid', status: res.status });

      const type = (res.headers.get('content-type') || '').toLowerCase();
      if (/application\/json|text\/(html|plain)/.test(type)) {
        const text = await res.text().catch(() => '');
        const classified = parseFileError(text);
        throw new ZlibError(classified.message, { code: classified.code === 'error' ? 'invalid' : classified.code, status: res.status });
      }

      const declared = Number(res.headers.get('content-length'));
      total = Number.isFinite(declared) && declared > 0 ? declared : null;
      if (total && total > MAX_DOWNLOAD_BYTES) {
        throw new ZlibError('That file is larger than Flipbook will download in one piece.', { code: 'invalid' });
      }
      const disposition = res.headers.get('content-disposition') || '';
      const filename = safeFilenameHint(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] || target.pathname.split('/').pop());
      const format = safeFormat((filename || '').split('.').pop()) || safeFormat(fallbackFormat) || null;

      await fsp.mkdir(path.dirname(targetPath), { recursive: true });
      await fsp.rm(targetPath, { force: true }).catch(() => {});
      handle = await fsp.open(targetPath, 'w');

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          received += value.byteLength;
          if (received > MAX_DOWNLOAD_BYTES) {
            throw new ZlibError('That file is larger than Flipbook will download in one piece.', { code: 'invalid' });
          }
          await handle.write(Buffer.from(value));
          const nowMs = now();
          if (onProgress && (nowMs - lastProgress >= PROGRESS_INTERVAL_MS)) {
            lastProgress = nowMs;
            onProgress({ received, total, percent: total ? Math.min(99, Math.round((received / total) * 100)) : null });
          }
        }
      } else {
        // A test double without a ReadableStream body. The bytes still have to
        // exist, so this is not a silent empty download.
        const buffer = Buffer.from(await res.arrayBuffer());
        received = buffer.byteLength;
        if (received) await handle.write(buffer);
      }

      if (expectedBytes && Number(expectedBytes) > 0 && received !== Number(expectedBytes)) {
        throw new ZlibError(`The download is ${received} bytes but ${expectedBytes} were expected.`, { code: 'invalid' });
      }
      // The transport's own length is the only length that can be trusted: a
      // catalogue's displayed file size is a rounded number, while a short read
      // against `Content-Length` is a truncated file.
      if (total && received !== total) {
        throw new ZlibError(`The download stopped at ${received} of ${total} bytes.`, { code: 'invalid' });
      }
      if (!received) throw new ZlibError('The download produced an empty file.', { code: 'invalid' });
      if (onProgress) onProgress({ received, total: total || received, percent: 100 });

      return { path: targetPath, bytes: received, contentType: type || null, filename, format };
    } catch (err) {
      const wrapped = asZlibError(err);
      if (wrapped.code === 'cancelled') throw wrapped;
      counters.errors += 1;
      throw wrapped;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (handle) await handle.close().catch(() => {});
    }
  }

  return {
    OFFICIAL_MIRRORS,
    DEFAULT_DOMAIN,
    resolveDomain,
    login,
    profile,
    search,
    detail,
    resolveFileUrl,
    download,
    counters: () => ({ ...counters })
  };
}

module.exports = {
  createZlibClient,
  createLimiter,
  asZlibError,
  isTerminalCode,
  ZlibError,
  OFFICIAL_MIRRORS,
  OFFICIAL_HOSTS,
  DEFAULT_DOMAIN,
  MAX_DOWNLOAD_BYTES,
  TIMEOUTS
};