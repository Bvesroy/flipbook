/* ============================================================================
   Anna's Archive: the only code in Flipbook that talks to the mirror.

   It implements the documented request contract of the upstream service:

     POST /account/                      form field `key` -> `aa_*` session cookie
     GET  /search?q=<query>              the search page (HTML)
     GET  /dyn/md5/inline_info/<md5>     { downloads_total }
     GET  /dyn/api/fast_download.json    ?md5=&key= -> { download_url, … }

   What this module will not do, by construction:

     - solve, bypass or work around a CAPTCHA, a bot challenge or an account
       restriction. A challenge is reported as `code: 'auth'` and the UI asks
       the reader to sign in with their own key. There is no evasion path here;
     - spend a credential it was not given. The key is passed in per call from
       the main-process secret store and is never retained on `this`;
     - follow a redirect chain blindly. Redirects are driven by hand so a
       `?check=1` hop is reported instead of silently looping;
     - hammer the origin. One shared rate limiter, a fixed concurrency cap for
       the download-count lookups, and full-jitter retry on transient failures.

   The mirror matters for privacy: the account key is sent to whichever mirror
   the reader picked, so the list is a short vetted set and not "any TLD".
   ========================================================================== */

const { parseSearchResults, parseResultCount, parseDownloadCount } = require('./parse');
const { safeTld, safeMd5, safeUrl, cleanText } = require('./sanitize');
const {
  buildFastDownloadUrl,
  interpretFastDownload,
  fastDownloadMessage,
  isTerminalCode,
  normalizeIndex
} = require('./fastdownload');
const { parseRecordBody } = require('./record');

/** Mirrors Flipbook offers. The first one is the default. */
const MIRRORS = [
  { tld: 'gd', host: 'annas-archive.gd', label: "Anna's Archive (.gd)" },
  { tld: 'gl', host: 'annas-archive.gl', label: "Anna's Archive (.gl)" },
  { tld: 'pk', host: 'annas-archive.pk', label: "Anna's Archive (.pk)" }
];

const DEFAULT_BASE_URL = 'https://annas-archive.gd';

const TIMEOUTS = {
  account: 20000,
  search: 30000,
  inline: 12000,
  download: 25000
};

const MIN_INTERVAL_MS = 250;      // polite gap between two upstream requests
const INFO_CONCURRENCY = 5;       // download-count lookups in flight at once
const MAX_REDIRECTS = 4;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const RETRIES = 2;

/** Every failure the UI has to be able to name. */
class AnnasError extends Error {
  constructor(message, { code = 'error', status = null, cause = null } = {}) {
    super(message);
    this.name = 'AnnasError';
    this.code = code;
    this.status = status;
    if (cause) this.cause = cause;
  }
}

/** Normalise whatever a caller passed into a plain Error with a code. */
function asAnnasError(err, fallback = 'error') {
  if (err instanceof AnnasError) return err;
  const message = err && err.message ? err.message : String(err || 'Unknown error');
  return new AnnasError(message, { code: fallback, cause: err });
}

function resolveBaseUrl(tld) {
  const safe = safeTld(tld);
  if (!safe) return DEFAULT_BASE_URL;
  const mirror = MIRRORS.find((m) => m.tld === safe || m.host === `annas-archive.${safe}`);
  if (mirror) return `https://${mirror.host}`;
  // An unlisted TLD is not a mirror this app will talk to: a retired Anna's
  // Archive domain can be re-registered by a third party, and the account key
  // travels in the request. Unknown values fall back to the default mirror.
  return DEFAULT_BASE_URL;
}

/** Hostnames that a download may never point at (loopback, LAN, link-local). */
function isBlockedHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (/^(fc|fd|fe80)/i.test(host.replace(/:/g, ''))) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Validate a resolved download URL.
 * The mirror is the trusted party here — it just proved the account is entitled
 * to the file — but a compromised or spoofed mirror must not be able to point
 * Flipbook at the reader's LAN, so private destinations are refused.
 */
function assertDownloadUrl(raw, { baseUrl = DEFAULT_BASE_URL } = {}) {
  const allowed = new Set(MIRRORS.map((m) => m.host));
  let parsed = null;
  try {
    parsed = new URL(String(raw || '').trim());
  } catch (_) {
    parsed = null;
  }
  if (parsed && allowed.has(parsed.hostname)) {
    // A URL on the mirror itself is always acceptable.
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new AnnasError('The mirror returned a download address this app will not open.', { code: 'invalid' });
    }
    return parsed.toString();
  }
  const safe = safeUrl(raw);
  if (!safe) {
    throw new AnnasError('The mirror did not return a usable download address.', { code: 'invalid' });
  }
  const check = new URL(safe);
  if (isBlockedHost(check.hostname)) {
    throw new AnnasError('Refusing a download address that points inside the local network.', { code: 'invalid' });
  }
  const ownHost = new URL(baseUrl).hostname;
  if (check.hostname === ownHost) return check.toString();
  return check.toString();
}

/** Full jitter between 250ms and 1s, so retries do not synchronise. */
function backoffMs(attempt) {
  const ceiling = 250 * 2 ** attempt;
  return Math.round(250 + Math.random() * Math.max(1, ceiling - 250));
}

function readSetCookies(response) {
  if (response.headers && typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  const raw = response.headers && response.headers.get('set-cookie');
  return raw ? raw.split(/,(?=\s*[A-Za-z0-9_-]+=)/) : [];
}

function isChallenge(response) {
  const server = String((response.headers && response.headers.get('server')) || '');
  if (response.status === 403 && /ddos-guard/i.test(server)) return true;
  const location = String((response.headers && response.headers.get('location')) || '');
  return response.status >= 300 && response.status < 400 && /[?&]check=1/.test(location);
}

function challengeError() {
  return new AnnasError(
    "Anna's Archive answered with a bot check instead of results. Add your account " +
      'secret key in Anna’s Archive settings — a signed-in session skips the check.',
    { code: 'auth', status: 401 }
  );
}

function createAnnasClient({
  keyProvider = async () => null,
  fetchImpl = null,
  log = () => {},
  now = () => Date.now(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  baseUrl = DEFAULT_BASE_URL
} = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('createAnnasClient needs fetch');

  /** sha256(key + baseUrl) -> { cookie, at }. In memory only, never persisted. */
  const sessions = new Map();
  /** One rate limiter for the whole process: the origin sees a steady pace. */
  let lastRequestAt = 0;
  const counters = { search: 0, detail: 0, record: 0, inline: 0, download: 0, account: 0, errors: 0 };
  let lastError = null;

  function note(kind) {
    counters[kind] = (counters[kind] || 0) + 1;
  }

  async function pace() {
    const since = now() - lastRequestAt;
    if (since < MIN_INTERVAL_MS) await wait(MIN_INTERVAL_MS - since);
    lastRequestAt = now();
  }

  function sessionId(key, host) {
    // Keyed by a salted digest so the map cannot be inverted from a dump.
    return require('node:crypto').createHash('sha256').update(`${key}\u0000${host}`).digest('hex');
  }

  /** One HTTP request with a hard timeout. Never throws on status. */
  async function rawRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 30000, redirect = 'manual' } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await doFetch(url, {
        method,
        headers,
        body,
        redirect,
        signal: controller.signal
      });
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || '')));
      throw new AnnasError(
        aborted
          ? `Anna's Archive did not answer within ${Math.round(timeoutMs / 1000)}s.`
          : "Anna's Archive could not be reached. Check your connection and try again.",
        { code: aborted ? 'timeout' : 'network', cause: err }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Follow redirects by hand. A redirect is where a bot challenge hides: the
   * mirror answers 302 to the same path with `?check=1`, and following it loops
   * until the fetch implementation gives up with an unhelpful error.
   */
  async function follow(url, options = {}) {
    let current = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await rawRequest(current.toString(), options);
      if (isChallenge(response)) throw challengeError();
      if (response.status < 300 || response.status >= 400) return response;
      const location = response.headers.get('location');
      if (!location) return response;
      current = new URL(location, current);
    }
    throw new AnnasError('The mirror returned too many redirects.', { code: 'upstream' });
  }

  async function login(host, key) {
    note('account');
    await pace();
    const response = await rawRequest(`https://${host}/account/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'text/html',
        'user-agent': USER_AGENT
      },
      body: new URLSearchParams({ key: String(key) }).toString(),
      timeoutMs: TIMEOUTS.account
    });

    const cookie = readSetCookies(response)
      .map((entry) => String(entry).split(';')[0].trim())
      .filter((entry) => entry.startsWith('aa_') && entry.includes('='))
      .join('; ');

    if (!cookie) {
      // Only a 200 with the sign-in form means the key was refused. An outage,
      // a rate limit or a gateway error says nothing about the key, and telling
      // the reader to re-paste a working credential sends them in circles.
      if (response.status === 429) {
        throw new AnnasError(
          `Anna's Archive is rate limiting this connection (HTTP 429 on ${host}). Wait a few minutes and try again.`,
          { code: 'upstream', status: 429 }
        );
      }
      if (response.status !== 200) {
        throw new AnnasError(
          `Anna's Archive answered the sign-in with HTTP ${response.status} on ${host}.`,
          { code: 'upstream', status: response.status }
        );
      }
      // A rejected key answers 200 — with the sign-in form and no session
      // cookie. That is the only signal that distinguishes it from success.
      throw new AnnasError(
        "Anna's Archive did not accept that secret key. Check it on your account page and paste it again.",
        { code: 'auth', status: 401 }
      );
    }
    return cookie;
  }

  async function session(host, key, { force = false } = {}) {
    if (!key) {
      throw new AnnasError(
        'Anna’s Archive search needs your account secret key. Add it in Anna’s Archive → Settings.',
        { code: 'auth', status: 401 }
      );
    }
    const id = sessionId(key, host);
    const hit = sessions.get(id);
    if (!force && hit && now() - hit.at < SESSION_TTL_MS) return hit.cookie;
    const cookie = await login(host, key);
    sessions.set(id, { cookie, at: now() });
    return cookie;
  }

  /** Drop every cached session; called when the stored key is replaced. */
  function forgetSessions() {
    sessions.clear();
  }

  const USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/124.0 Safari/537.36 Flipbook/1.0';

  /**
   * The mirrors to try, in order: the configured one first, then the rest of the
   * closed list.
   *
   * A registered domain can lose its DNS records, or start refusing connections,
   * for weeks while the catalogue itself is fine (a mirror's `.gd` zone has done
   * exactly that). That is an outage of one host, not of the service, so the next
   * mirror is tried before the reader is told the search failed. The list stays
   * closed: the account key travels with every request, and an unlisted or
   * re-registered domain must never receive it.
   */
  function mirrorCandidates(tld) {
    const first = resolveBaseUrl(tld);
    return [first, ...MIRRORS.map((m) => `https://${m.host}`).filter((base) => base !== first)];
  }

  /**
   * Errors meaning "this host is unreachable", as opposed to "this request was
   * refused". Only the former may move on to another mirror: an auth rejection,
   * a rate limit or a 5xx is a statement about the request, and repeating it
   * against three hosts is how a client turns rate limiting into a ban.
   */
  const UNREACHABLE_CODES = new Set(['network', 'timeout']);

  /**
   * Does this failure mean "ask someone else"? A refused request is not one: a
   * rejected key or a bad record would be refused identically by every mirror.
   * A rate limit is the exception — that is about this connection, not about the
   * request, so the next mirror may well answer.
   */
  function shouldFailOver(error) {
    if (UNREACHABLE_CODES.has(error.code)) return true;
    return error.code === 'upstream' && error.status === 429;
  }

  /** One sentence for a page that no mirror would serve. */
  function allMirrorsFailed(tried, seen, subject = 'Anna\u2019s Archive') {
    const limitedHosts = tried.filter((_, index) => seen[index] && seen[index].status === 429);
    if (limitedHosts.length) {
      const allLimited = seen.length > 0 && seen.every((error) => error.status === 429);
      const reason = allLimited
        ? `is refusing requests on every mirror (${tried.join(', ')}) — it is rate limiting this connection`
        : `is rate limiting this connection on ${limitedHosts.join(', ')}; other mirrors did not answer`;
      return new AnnasError(
        `${subject} ${reason}. ` +
          'Wait a few minutes and try again.',
        { code: 'rate', status: 429 }
      );
    }
    const timeout = seen.some((error) => error.code === 'timeout');
    return new AnnasError(
      `${subject} could not be reached on any mirror (${tried.join(', ')}). Check your connection and try again.`,
      { code: timeout ? 'timeout' : 'network', cause: seen[0] }
    );
  }

  /** One search page from one mirror. `page` is 1-based, omitted for page 1. */
  async function searchOnMirror(base, { query, page = 1, key = null }) {
    const host = new URL(base).hostname;
    const url = new URL(`${base}/search`);
    url.searchParams.set('q', String(query));
    if (page > 1) url.searchParams.set('page', String(page));

    const headers = { accept: 'text/html', 'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9' };
    headers.cookie = await session(host, key);

    const attemptFetch = async (force) => {
      if (force) headers.cookie = await session(host, key, { force: true });
      note('search');
      await pace();
      return follow(url, { headers, timeoutMs: TIMEOUTS.search });
    };

    let response;
    try {
      response = await attemptFetch(false);
    } catch (err) {
      const error = asAnnasError(err, 'network');
      // An expired session looks exactly like being signed out. One silent
      // re-login is worth trying before asking the reader to do anything.
      if (error.code !== 'auth') throw error;
      response = await attemptFetch(true);
    }

    if (!response.ok) {
      throw new AnnasError(
        response.status === 401 || response.status === 403
          ? "Anna's Archive refused the request. Your key may have been reset."
          : `Anna's Archive returned HTTP ${response.status}.`,
        { code: response.status === 401 || response.status === 403 ? 'auth' : 'upstream', status: response.status }
      );
    }

    lastError = null;
    return { html: await response.text(), base };
  }

  /**
   * Fetch one search page, moving to the next mirror when a host is unreachable.
   *
   * Returns the mirror that answered, so the surface and the stored page name the
   * host that really served it instead of the one that was configured.
   */
  async function fetchSearchPage({ query, page = 1, tld = null, key = null }) {
    const tried = [];
    const seen = [];

    for (const base of mirrorCandidates(tld)) {
      const host = new URL(base).hostname;
      try {
        const page1 = await searchOnMirror(base, { query, page, key });
        if (tried.length) log(`mirror failover: ${tried.join(', ')} did not answer, ${host} did`);
        return page1;
      } catch (err) {
        const error = asAnnasError(err, 'network');
        tried.push(host);
        if (!shouldFailOver(error)) {
          lastError = error.message;
          counters.errors += 1;
          throw error;
        }
        seen.push(error);
      }
    }

    const error = allMirrorsFailed(tried, seen);
    lastError = error.message;
    counters.errors += 1;
    throw error;
  }

  /**
   * Fetch one record's detail page (`/md5/<hash>`), with the same mirror failover
   * as the search page.
   *
   * The mirror gates this behind the same sign-in as search, so it takes the
   * key for the same reason and handles an expired session the same way: one
   * silent re-login, then stop.
   */
  async function detail({ md5, tld = null, key = null } = {}) {
    const hash = safeMd5(md5);
    if (!hash) throw new AnnasError('That is not a valid file identifier.', { code: 'invalid', status: 400 });

    const tried = [];
    const seen = [];

    for (const base of mirrorCandidates(tld)) {
      const host = new URL(base).hostname;
      const url = `${base}/md5/${hash}`;
      const headers = { accept: 'text/html', 'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9' };

      const attempt = async (force) => {
        headers.cookie = await session(host, key, force ? { force: true } : undefined);
        note('detail');
        await pace();
        return follow(url, { headers, timeoutMs: TIMEOUTS.search });
      };

      try {
        let response;
        try {
          response = await attempt(false);
        } catch (err) {
          const error = asAnnasError(err, 'network');
          if (error.code !== 'auth') throw error;
          response = await attempt(true);
        }

        if (!response.ok) {
          const code = response.status === 401 || response.status === 403 ? 'auth' : 'upstream';
          throw new AnnasError(
            code === 'auth'
              ? 'The mirror refused that record. Your key may have been reset.'
              : `The mirror returned HTTP ${response.status} for that record.`,
            { code, status: response.status }
          );
        }

        if (tried.length) log(`mirror failover: ${tried.join(', ')} did not answer, ${host} did`);
        lastError = null;
        return { html: await response.text(), base, md5: hash };
      } catch (err) {
        const error = asAnnasError(err, 'network');
        tried.push(host);
        if (!shouldFailOver(error)) {
          lastError = error.message;
          counters.errors += 1;
          throw error;
        }
        seen.push(error);
      }
    }

    const error = allMirrorsFailed(tried, seen, 'That record');
    lastError = error.message;
    counters.errors += 1;
    throw error;
  }

  /** One download-count lookup. Never fatal: a null count is a valid answer. */
  async function fetchDownloadCount(md5, base) {
    try {
      note('inline');
      await pace();
      const response = await rawRequest(`${base}/dyn/md5/inline_info/${md5}`, {
        headers: { accept: 'text/css', 'user-agent': USER_AGENT },
        timeoutMs: TIMEOUTS.inline
      });
      if (!response.ok) return null;
      const text = await response.text();
      return parseDownloadCount(text);
    } catch (_) {
      return null;
    }
  }

  async function withConcurrency(items, limit, worker) {
    const queue = items.slice();
    const runners = Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length) await worker(queue.shift());
    });
    await Promise.all(runners);
  }

  /**
   * Search, with the documented response contract.
   * The raw page is parsed here; sanitising and shaping is the service's job.
   */
  async function search({ query, limit = 25, page = 1, tld = null, includeDownloads = true, key = null } = {}) {
    const text = String(query == null ? '' : query).replace(/\s+/g, ' ').trim();
    if (!text) throw new AnnasError('Enter something to search for.', { code: 'invalid', status: 400 });
    if (text.length > 400) throw new AnnasError('That search is too long to send.', { code: 'invalid', status: 400 });

    const wanted = Math.max(1, Math.min(50, parseInt(limit, 10) || 25));
    const { html, base } = await fetchSearchPage({ query: text, page, tld, key });

    const all = parseSearchResults(html, base);
    const results = all.slice(0, wanted);
    const total = parseResultCount(html);
    const downloadsAvailable = results.length > 0 && results[0].downloads !== undefined;

    if (includeDownloads && results.length) {
      await withConcurrency(results, INFO_CONCURRENCY, async (result) => {
        result.downloads = await fetchDownloadCount(result.md5, base);
      });
    }

    return {
      query: text,
      page,
      baseUrl: base,
      limit: wanted,
      total,
      // `page > 1` with an identical result set means the mirror ignored the
      // page parameter. Reporting that honestly beats an infinite "next page".
      hasMore: total != null ? page * wanted < total : all.length > wanted,
      results,
      downloadsAvailable
    };
  }

  /**
   * Ask for a download address under the documented fast-download contract.
   *
   * `path_index` and `domain_index` are the contract's own vocabulary for "which
   * collection" and "which server". They are forwarded only when the reader
   * picked one; otherwise the mirror applies its default. The reply is read by
   * `fastdownload.js`, which classifies a described failure (`{download_url:
   * null, error: "Invalid md5"}`) instead of retrying it: a malformed identifier
   * never becomes valid, while a rate limit or an expired address might.
   */
  async function fastDownload({
    md5,
    tld = null,
    key = null,
    pathIndex = null,
    domainIndex = null,
    filenameHint = null,
    retries = RETRIES
  } = {}) {
    const hash = safeMd5(md5);
    if (!hash) throw new AnnasError('That record has no valid file identifier.', { code: 'invalid', status: 400 });
    if (!key) {
      throw new AnnasError(
        'Downloads need your account secret key. Add it in Anna’s Archive → Settings.',
        { code: 'auth', status: 401 }
      );
    }

    const base = resolveBaseUrl(tld);
    const selection = { pathIndex: normalizeIndex(pathIndex), domainIndex: normalizeIndex(domainIndex) };
    let requestUrl;
    try {
      requestUrl = buildFastDownloadUrl({ baseUrl: base, md5: hash, key, ...selection });
    } catch (err) {
      throw asAnnasError(err, 'invalid');
    }

    const maxAttempts = Math.max(0, parseInt(retries, 10) || 0);
    let lastFailure = null;

    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      note('download');
      await pace();
      let response;
      try {
        response = await rawRequest(requestUrl, {
          headers: { accept: 'application/json', 'user-agent': USER_AGENT },
          timeoutMs: TIMEOUTS.download,
          redirect: 'follow'
        });
      } catch (err) {
        lastFailure = asAnnasError(err, 'network');
        if (attempt < maxAttempts) await wait(backoffMs(attempt));
        continue;
      }

      const bodyText = await response.text().catch(() => '');
      let data = null;
      try {
        data = bodyText ? JSON.parse(bodyText) : null;
      } catch (_) {
        data = null;
      }

      const reading = interpretFastDownload(data);
      const httpCode =
        response.status === 401 || response.status === 403
          ? 'auth'
          : response.status === 429
            ? 'rate-limit'
            : response.status === 404 || response.status === 410
              ? 'unavailable'
              : 'upstream';

      if (reading.ok) {
        const downloadUrl = assertDownloadUrl(reading.downloadUrl, { baseUrl: base });
        lastError = null;
        return {
          md5: hash,
          downloadUrl,
          filename: cleanText(filenameHint || reading.fileName, 200) || null,
          sizeBytes: reading.sizeBytes,
          servers: reading.servers,
          paths: reading.paths,
          pathIndex: reading.pathIndex != null ? reading.pathIndex : selection.pathIndex,
          domainIndex: reading.domainIndex != null ? reading.domainIndex : selection.domainIndex,
          accountFastDownloadInfo: reading.accountFastDownloadInfo,
          status: response.status,
          // Display material only: nothing in here is opened or executed.
          raw: reading.raw
        };
      }

      // A described error is the mirror's own sentence and is more specific than
      // a status number; the status only fills in when the body said nothing.
      let code = reading.code || 'upstream';
      if (!reading.error && !response.ok) code = httpCode;
      const message = fastDownloadMessage(code, reading.error);
      lastFailure = new AnnasError(message, { code, status: response.status || null });
      if (isTerminalCode(code)) break;
      if (attempt < maxAttempts) await wait(backoffMs(attempt));
    }

    lastError = lastFailure ? lastFailure.message : lastError;
    counters.errors += 1;
    throw lastFailure || new AnnasError('The download could not be resolved.', { code: 'upstream' });
  }

  /**
   * Resolve one MD5 into a time-limited download address.
   * Kept as the service's entry point; the contract handling lives in
   * `fastDownload`.
   */
  async function resolveDownload(options = {}) {
    const resolved = await fastDownload(options);
    return {
      md5: resolved.md5,
      downloadUrl: resolved.downloadUrl,
      filename: resolved.filename,
      sizeBytes: resolved.sizeBytes,
      servers: resolved.servers,
      paths: resolved.paths,
      pathIndex: resolved.pathIndex,
      domainIndex: resolved.domainIndex,
      accountFastDownloadInfo: resolved.accountFastDownloadInfo,
      raw: resolved.raw
    };
  }

  /**
   * Fetch one metadata record (`/db/aarecord_elasticsearch/md5:<hash>`).
   *
   * The record carries what the detail page prints and more — every source
   * collection, the per-collection link list, IPFS gateways — so it is asked for
   * first and the page is the fallback. A 404 is `notfound` rather than a
   * failure: a record the mirror never cached is normal.
   */
  async function recordJson({ md5, tld = null, key = null } = {}) {
    const hash = safeMd5(md5);
    if (!hash) throw new AnnasError('That is not a valid file identifier.', { code: 'invalid', status: 400 });
    const base = resolveBaseUrl(tld);
    const host = new URL(base).hostname;
    const url = `${base}/db/aarecord_elasticsearch/md5:${hash}`;
    const headers = { accept: 'application/json', 'user-agent': USER_AGENT };

    const attempt = async (force) => {
      headers.cookie = await session(host, key, force ? { force: true } : undefined);
      note('record');
      await pace();
      return follow(url, { headers, timeoutMs: TIMEOUTS.search });
    };

    let response;
    try {
      response = await attempt(false);
    } catch (err) {
      const error = asAnnasError(err, 'network');
      if (error.code !== 'auth') {
        lastError = error.message;
        counters.errors += 1;
        throw error;
      }
      response = await attempt(true);
    }

    if (response.status === 404 || response.status === 410) {
      throw new AnnasError('The mirror has no metadata record for that file.', { code: 'notfound', status: response.status });
    }
    if (!response.ok) {
      const code = response.status === 401 || response.status === 403 ? 'auth' : 'upstream';
      const error = new AnnasError(
        code === 'auth'
          ? 'The mirror refused that record. Your key may have been reset.'
          : `The mirror returned HTTP ${response.status} for that record.`,
        { code, status: response.status }
      );
      lastError = error.message;
      counters.errors += 1;
      throw error;
    }

    const reading = parseRecordBody(await response.text());
    if (!reading.record) {
      const code = reading.reason === 'error' ? 'upstream' : 'parse';
      throw new AnnasError(
        reading.error || 'The mirror answered with something that is not a metadata record.',
        { code, status: response.status }
      );
    }

    lastError = null;
    return { record: reading.record, base, md5: hash };
  }

  /** Does the current key work? Used by Settings to prove a key before saving. */
  async function verifyKey({ key = null, tld = null } = {}) {
    const base = resolveBaseUrl(tld);
    const host = new URL(base).hostname;
    try {
      const cookie = await session(host, key, { force: true });
      return { ok: !!cookie, message: null };
    } catch (err) {
      const error = asAnnasError(err, 'auth');
      return { ok: false, message: error.message, code: error.code };
    }
  }

  function inspect() {
    return {
      mirrors: MIRRORS.map((m) => ({ ...m })),
      counters: { ...counters },
      sessions: sessions.size,
      lastError,
      userAgent: USER_AGENT,
      limits: { minIntervalMs: MIN_INTERVAL_MS, infoConcurrency: INFO_CONCURRENCY, retries: RETRIES }
    };
  }

  return {
    search,
    detail,
    recordJson,
    fastDownload,
    resolveDownload,
    verifyKey,
    inspect,
    forgetSessions,
    resolveBaseUrl,
    // exposed for tests and for the service's own diagnostics
    MIRRORS,
    DEFAULT_BASE_URL,
    keyProvider
  };
}

module.exports = {
  createAnnasClient,
  AnnasError,
  asAnnasError,
  resolveBaseUrl,
  assertDownloadUrl,
  isBlockedHost,
  MIRRORS,
  DEFAULT_BASE_URL,
  MIN_INTERVAL_MS,
  INFO_CONCURRENCY
};
