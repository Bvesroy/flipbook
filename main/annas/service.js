/* ============================================================================
   Anna's Archive service: the one place the app turns a search record into
   library state.

   Layers below this file do the mechanical work:
     main/annas/client.js    obeys the mirror's contract and its limits,
     main/annas/parse.js     reads the search page,
     main/annas/detail.js    reads the detail page,
     main/annas/keychain.js  owns the account secret key,
     main/annas/sanitize.js  strips everything untrusted down to a field.
   This file owns the decisions: what a saved record is, where a downloaded file
   goes, when a download is a duplicate, and how an acquisition becomes a row the
   rest of Flipbook already understands.

   An acquisition is a book. A downloaded file becomes a normal `books` row with
   real bytes in a real directory, plus one `annas_saved` row holding the
   provenance. Every existing surface - grid, list, folders, tags, categories,
   full-text search, AI organization, bookmarks, reading progress, backup - then
   works on it without being taught about Anna's Archive. A reference-only save
   creates no book at all: it is a wishlist entry, and a library row that cannot
   be opened would be a lie.

   Nothing here circumvents an access control. Search and download both require
   the reader's own account key, a bot challenge is reported as `auth` rather
   than worked around, and the file that lands on disk is exactly the file the
   mirror served to an entitled account.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { createAnnasClient, AnnasError, asAnnasError, resolveBaseUrl, MIRRORS } = require('./client');
const { createSecretStore } = require('./keychain');
const { parseDetailPage } = require('./detail');
const { recordFromJson } = require('./record');
const {
  cleanText,
  safeMd5,
  safeFormat,
  safeTld,
  safeUrl,
  safeInt,
  safeYear,
  isReadableFormat,
  extensionFor,
  safeFileStem
} = require('./sanitize');
const { checkIntegrity, freeSpace } = require('../offline');

const SETTINGS_KEY = 'annas.settings';
const SEARCH_TTL_MS = 5 * 60 * 1000;
const DETAIL_TTL_MS = 30 * 60 * 1000;
const COVER_TTL_MS = 24 * 60 * 60 * 1000;
const COVER_CONCURRENCY = 6;
const MAX_COVER_BYTES = 512 * 1024;
const DOWNLOAD_RETRIES = 2;
const MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024 * 1024;
const DEFAULT_LIMIT = 20;

/** Sort keys the UI offers. All of them are applied to the page already held. */
const SORTS = ['relevance', 'downloads', 'title', 'author', 'year', 'size'];

function sha1(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

/**
 * Infer a format when the record did not state one, from a file name or URL
 * path the mirror returned. Never invents: no extension, no format.
 */
function inferFormat(...candidates) {
  for (const candidate of candidates) {
    const text = String(candidate == null ? '' : candidate);
    const match = /\.([A-Za-z0-9]{1,8})(?:[?#]|$)/.exec(text);
    if (!match) continue;
    const format = safeFormat(match[1]);
    if (format) return format;
  }
  return null;
}

/**
 * Apply the local filters. The mirror exposes one query parameter and no facet
 * parameters, so filters run over the page that was actually returned. Nothing
 * here pretends to have filtered the upstream: `filtered` in the response says
 * how many of `count` survived, and the UI reports both numbers.
 */
function applyFilters(results, filters = {}, sort = 'relevance') {
  const list = Array.isArray(results) ? results.slice() : [];
  const format = safeFormat(filters.format);
  const language = String(filters.language || '').trim().toLowerCase();
  const yearFrom = safeYear(filters.yearFrom);
  const yearTo = safeYear(filters.yearTo);
  const minDownloads = safeInt(filters.minDownloads);
  const withCover = filters.withCover === true;

  let out = list;
  if (format) out = out.filter((r) => r.format === format);
  if (language) out = out.filter((r) => String(r.language || '').toLowerCase().startsWith(language));
  if (yearFrom != null) out = out.filter((r) => r.year != null && r.year >= yearFrom);
  if (yearTo != null) out = out.filter((r) => r.year != null && r.year <= yearTo);
  if (minDownloads != null) out = out.filter((r) => r.downloads != null && r.downloads >= minDownloads);
  if (withCover) out = out.filter((r) => !!r.coverUrl);

  // `sign` is +1 for ascending and -1 for descending, applied to (a - b), so a
  // null sorts last either way and the default (descending) really is the
  // largest/newest/most-downloaded first.
  const sign = String(filters.order || 'desc').toLowerCase() === 'asc' ? 1 : -1;
  const nullLast = (a, b) => (a == null ? 1 : 0) - (b == null ? 1 : 0);
  switch (sort) {
    case 'downloads':
      out.sort((a, b) => nullLast(a.downloads, b.downloads) || ((Number(a.downloads) || 0) - (Number(b.downloads) || 0)) * sign);
      break;
    case 'title':
      out.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), undefined, { sensitivity: 'base' }) * sign);
      break;
    case 'author':
      out.sort((a, b) => String(a.author || '~').localeCompare(String(b.author || '~'), undefined, { sensitivity: 'base' }) * sign);
      break;
    case 'year':
      out.sort((a, b) => nullLast(a.year, b.year) || ((Number(a.year) || 0) - (Number(b.year) || 0)) * sign);
      break;
    case 'size':
      out.sort((a, b) => nullLast(a.sizeBytes, b.sizeBytes) || ((Number(a.sizeBytes) || 0) - (Number(b.sizeBytes) || 0)) * sign);
      break;
    default:
      break;
  }
  return out;
}

function createAnnasService({
  store,
  userData,
  client = null,
  fetchImpl = null,
  secrets = null,
  thumbnails = null,
  onProgress = null,
  onChange = null,
  log = () => {},
  now = () => Date.now(),
  probeBook = null
} = {}) {
  if (!store) throw new Error('createAnnasService needs a store');
  const doFetch = fetchImpl || globalThis.fetch;
  const secretStore = secrets || createSecretStore({ log });
  const api = client || createAnnasClient({ fetchImpl: doFetch, keyProvider: () => secretStore.get(), log, now });

  /** md5 -> { controller, received, total, promise, startedAt } */
  const downloads = new Map();
  /** cacheKey -> Promise, so two clicks on Search make one request. */
  const inflightSearches = new Map();
  /** md5 -> Promise for detail fetches, same reasoning. */
  const inflightDetails = new Map();

  // ------------------------------- settings --------------------------------

  function defaultLibraryDir() {
    // Application Support, never the source repository and never the bundle: an
    // acquired book is user data, and user data does not live inside an app.
    return path.join(userData || process.cwd(), 'Acquired', "Anna's Archive");
  }

  function settings() {
    let parsed = {};
    try {
      parsed = JSON.parse(store.getState(SETTINGS_KEY) || '{}');
    } catch (_) {
      parsed = {};
    }
    const storedTld = safeTld(parsed.tld);
    const tld = MIRRORS.some((mirror) => mirror.tld === storedTld) ? storedTld : MIRRORS[0].tld;
    return {
      tld,
      mirrorHost: (MIRRORS.find((m) => m.tld === tld) || MIRRORS[0]).host,
      libraryDir: parsed.libraryDir || defaultLibraryDir(),
      libraryDirIsDefault: !parsed.libraryDir,
      pageSize: Math.max(5, Math.min(50, Number(parsed.pageSize) || DEFAULT_LIMIT)),
      includeDownloads: parsed.includeDownloads !== false,
      sort: SORTS.includes(parsed.sort) ? parsed.sort : 'relevance',
      saveMode: parsed.saveMode === 'download' ? 'download' : 'reference',
      downloadsEnabled: parsed.downloadsEnabled !== false
    };
  }

  /**
   * Which mirror a response came from. The client may have moved on to another
   * host when the configured one was unreachable, so a base URL is the only
   * honest answer to "where did this page come from" — and an unknown host is
   * simply not reported rather than guessed at.
   */
  function mirrorHostOf(baseUrl) {
    try {
      const host = new URL(String(baseUrl || '')).hostname;
      return (MIRRORS.find((m) => m.host === host) || {}).host || null;
    } catch (_) {
      return null;
    }
  }

  function mirrorTldOf(baseUrl) {
    const host = mirrorHostOf(baseUrl);
    return host ? (MIRRORS.find((m) => m.host === host) || {}).tld || null : null;
  }

  function updateSettings(patch = {}) {
    const current = settings();
    const next = { ...current };
    if (patch.tld !== undefined) {
      const tld = safeTld(patch.tld);
      if (!tld || !MIRRORS.some((m) => m.tld === tld)) {
        throw new AnnasError('That mirror is not one of the mirrors Flipbook offers.', { code: 'invalid' });
      }
      next.tld = tld;
    }
    if (patch.libraryDir !== undefined) {
      if (patch.libraryDir === null) {
        next.libraryDir = defaultLibraryDir();
      } else {
        const dir = String(patch.libraryDir);
        if (!path.isAbsolute(dir)) throw new AnnasError('The library folder must be an absolute path.', { code: 'invalid' });
        next.libraryDir = dir;
      }
    }
    if (patch.pageSize !== undefined) next.pageSize = Math.max(5, Math.min(50, Number(patch.pageSize) || DEFAULT_LIMIT));
    if (patch.includeDownloads !== undefined) next.includeDownloads = !!patch.includeDownloads;
    if (patch.sort !== undefined && SORTS.includes(patch.sort)) next.sort = patch.sort;
    if (patch.saveMode !== undefined) next.saveMode = patch.saveMode === 'download' ? 'download' : 'reference';
    if (patch.downloadsEnabled !== undefined) next.downloadsEnabled = !!patch.downloadsEnabled;

    store.setState(SETTINGS_KEY, JSON.stringify({
      tld: next.tld,
      // A default directory is stored as null so moving to another machine (or
      // another user) follows the app's own default instead of a stale path.
      libraryDir: next.libraryDir === defaultLibraryDir() ? null : next.libraryDir,
      pageSize: next.pageSize,
      includeDownloads: next.includeDownloads,
      sort: next.sort,
      saveMode: next.saveMode,
      downloadsEnabled: next.downloadsEnabled
    }));
    return settings();
  }

  function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function libraryDir() {
    return settings().libraryDir;
  }

  function coversDir() {
    return path.join(libraryDir(), 'Covers');
  }

  function thumbnailDir() {
    // Thumbnails are Flipbook's own product, not a copy of the file, so they are
    // named separately and can be regenerated from the PDF at any time.
    return path.join(libraryDir(), 'Thumbnails');
  }

  // --------------------------------- secrets --------------------------------

  async function keyStatus() {
    const described = await secretStore.describe();
    return {
      configured: described.configured,
      backend: described.backend,
      hint: described.hint,
      warning: described.warning,
      service: described.service,
      // The key itself never crosses this boundary in any form.
      storage: described.backend === 'keychain' ? 'macOS Keychain' : 'this session only'
    };
  }

  /**
   * Save the reader's own key. Verification is optional and separate: storing a
   * key and proving it earlier is a choice, not a side effect of saving it.
   */
  async function setKey(value, { verify = false } = {}) {
    const check = secretStore.validateKey(value);
    if (!check.ok) return { ok: false, message: check.message, status: await keyStatus() };
    let verified = null;
    if (verify) {
      const result = await api.verifyKey({ key: check.key, tld: settings().tld });
      verified = { ok: result.ok, message: result.message };
      if (!result.ok) {
        // A key that does not work is not stored: saving it would leave the app
        // looking configured while every search failed.
        return { ok: false, message: result.message || 'Anna’s Archive rejected that key.', verified, status: await keyStatus() };
      }
    }
    const saved = await secretStore.set(check.key);
    // A replaced key must not keep the previous account's session cookies.
    api.forgetSessions();
    return { ok: saved.ok, message: saved.message, verified, status: await keyStatus() };
  }

  async function removeKey() {
    const result = await secretStore.remove();
    api.forgetSessions();
    return { ...result, status: await keyStatus() };
  }

  async function verifyKey() {
    const key = await secretStore.get();
    if (!key) {
      return { ok: false, configured: false, message: 'No account secret key is saved yet.', code: 'auth' };
    }
    const result = await api.verifyKey({ key, tld: settings().tld });
    return { ...result, configured: true };
  }

  // ------------------------------ search / cache ----------------------------

  function emitProgress(payload) {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress(payload);
    } catch (_) {
      /* a listener must never break a download */
    }
  }

  function notifyChange(payload) {
    if (typeof onChange !== 'function') return;
    try {
      onChange(payload);
    } catch (_) {
      /* ignore */
    }
  }

  function cacheKeyFor(kind, parts) {
    return `annas:${kind}:${sha1(JSON.stringify(parts))}`;
  }

  function readCache(key) {
    try {
      const hit = store.getResearchCache(key);
      if (!hit) return null;
      if (Number(hit.expiresAt) <= now()) return null;
      return JSON.parse(hit.payload);
    } catch (_) {
      return null;
    }
  }

  function writeCache(key, value, ttlMs) {
    try {
      store.setResearchCache(key, JSON.stringify(value), now() + ttlMs);
    } catch (_) {
      /* a cache that cannot be written is not a failure */
    }
  }

  /** Attach the library's own state to a batch of untrusted records. */
  function decorate(results = []) {
    if (!results.length) return [];
    return results.map((record) => {
      const md5 = safeMd5(record.md5);
      const saved = md5 ? store.getAnnasSavedByMd5(md5) : null;
      const book = saved && saved.bookId ? store.getBook(saved.bookId) : null;
      return {
        md5,
        title: cleanText(record.title, 400) || 'Untitled record',
        author: cleanText(record.author, 300),
        format: safeFormat(record.format),
        sizeBytes: safeInt(record.sizeBytes),
        sizeLabel: cleanText(record.sizeLabel, 32) || null,
        year: safeYear(record.year),
        language: cleanText(record.language, 24) || null,
        contentType: cleanText(record.contentType, 64) || null,
        downloads: safeInt(record.downloads),
        coverUrl: safeUrl(record.coverUrl),
        sourceUrl: safeUrl(record.sourceUrl),
        availability: record.format && isReadableFormat(record.format) ? 'readable' : record.format ? 'download-only' : 'unknown',
        saved: !!saved,
        savedKind: saved ? saved.savedKind : null,
        bookId: book ? book.id : null,
        inLibrary: !!book,
        downloadsEnabled: settings().downloadsEnabled,
        metadata: record.metadata && typeof record.metadata === 'object' ? record.metadata : null
      };
    });
  }

  /**
   * Search.
   *
   * Three things happen around the actual request: an identical search inside
   * the TTL is answered from the persistent cache, an identical search already
   * in flight is joined instead of duplicated, and the local filters run over
   * the page that came back.
   */
  /**
   * Turn what the mirror said into what this particular view asked for.
   *
   * The cache holds records, not results: filters, sort order and the
   * saved/in-library flags are applied on the way out. That is why changing a
   * filter costs nothing, and why a record saved in another surface is not
   * shown as unsaved because a list was cached before the save.
   */
  function shape(stored, wantedFilters = {}, wantedSort = null) {
    const conf = settings();
    const records = decorate(stored.results || []);
    const chosenSort = SORTS.includes(wantedSort) ? wantedSort : conf.sort;
    const filtered = applyFilters(records, wantedFilters || {}, chosenSort);
    return {
      query: stored.query,
      page: stored.page,
      limit: stored.limit,
      total: stored.total == null ? null : stored.total,
      count: records.length,
      filtered: filtered.length,
      hasMore: !!stored.hasMore,
      mirror: stored.mirror,
      tld: stored.tld,
      sort: chosenSort,
      filters: wantedFilters || {},
      results: filtered,
      cached: false,
      fetchedAt: stored.fetchedAt || null
    };
  }

  async function search({ query = '', page = 1, limit = null, filters = {}, sort = null, force = false } = {}) {    const text = String(query == null ? '' : query).replace(/\s+/g, ' ').trim();
    if (!text) throw new AnnasError('Enter a title, an author, an ISBN, or an MD5 to search for.', { code: 'invalid' });
    if (text.length > 400) throw new AnnasError('That search is too long to send.', { code: 'invalid' });

    const conf = settings();
    const wantedLimit = Math.max(1, Math.min(50, parseInt(limit, 10) || conf.pageSize));
    const wantedPage = Math.max(1, Math.min(60, parseInt(page, 10) || 1));
    const key = await secretStore.get();

    if (!key) {
      throw new AnnasError(
        'Anna’s Archive search needs your account secret key. Add it under Anna’s Archive → Settings.',
        { code: 'auth', status: 401 }
      );
    }

    const cacheKey = cacheKeyFor('search', [text, wantedPage, wantedLimit, conf.tld, conf.includeDownloads]);
    if (!force) {
      const cached = readCache(cacheKey);
      if (cached && Array.isArray(cached.results)) {
        // The cache holds what the mirror said, not what this particular view
        // asked for. Filters, sort and the saved/in-library flags are applied on
        // the way out, so changing a filter never needs another request and a
        // record saved elsewhere is not shown as unsaved because of a cached
        // copy of a list.
        return { ...shape(cached, filters, sort), cached: true };
      }
    }
    const jointKey = `${cacheKey}:${force ? 'force' : 'soft'}`;
    if (inflightSearches.has(jointKey)) return inflightSearches.get(jointKey);

    const job = (async () => {
      const raw = await api.search({
        query: text,
        page: wantedPage,
        limit: wantedLimit,
        tld: conf.tld,
        includeDownloads: conf.includeDownloads,
        key
      });

      const stored = {
        query: text,
        page: wantedPage,
        limit: wantedLimit,
        total: raw.total,
        hasMore: !!raw.hasMore,
        // The mirror that actually answered. When the configured host is
        // unreachable the client moves to the next one, and the surface should
        // name the host that served the page, not the one that was asked for.
        mirror: mirrorHostOf(raw.baseUrl) || conf.mirrorHost,
        tld: mirrorTldOf(raw.baseUrl) || conf.tld,
        results: raw.results || [],
        fetchedAt: new Date().toISOString()
      };

      const payload = shape(stored, filters, sort);

      writeCache(cacheKey, stored, SEARCH_TTL_MS);
      if (wantedPage === 1) {
        try {
          store.addAnnasSearch(text, { filters: Object.keys(filters || {}).length ? filters : null, resultCount: payload.filtered });
        } catch (err) {
          log(`search history not recorded: ${err.message}`);
        }
      }
      return payload;
    })();

    inflightSearches.set(jointKey, job);
    try {
      return await job;
    } finally {
      inflightSearches.delete(jointKey);
    }
  }

  /**
   * The detail page. The mirror gates `/md5/` behind the same sign-in as search,
   * so this needs the key too. A page that parses to nothing is reported as an
   * error rather than as an empty book.
   */
  async function detail({ md5, force = false } = {}) {
    const hash = safeMd5(md5);
    if (!hash) throw new AnnasError('That is not a valid file identifier.', { code: 'invalid' });

    const conf = settings();
    const cacheKey = cacheKeyFor('detail', [hash, conf.tld]);
    if (!force) {
      const cached = readCache(cacheKey);
      if (cached) return { ...cached, cached: true };
    }
    if (inflightDetails.has(cacheKey)) return inflightDetails.get(cacheKey);

    const job = (async () => {
      const key = await secretStore.get();
      if (!key) {
        throw new AnnasError(
          'Book details need your account secret key. Add it under Anna’s Archive → Settings.',
          { code: 'auth', status: 401 }
        );
      }

      // The metadata record is asked for first: one JSON request carries the
      // merged field set, every source collection and the derived `/md5/<hash>`
      // path. The HTML page stays the fallback, because a record the mirror
      // never cached is a normal answer (`notfound`), not a failure.
      let parsed = null;
      let pageBase = resolveBaseUrl(conf.tld);
      let metadataSource = 'none';
      try {
        const meta = await api.recordJson({ md5: hash, tld: conf.tld, key });
        const fromRecord = recordFromJson(meta.record, { md5: hash, baseUrl: meta.base });
        if (fromRecord && fromRecord.parsed) {
          parsed = fromRecord;
          pageBase = fromRecord.baseUrl || meta.base;
          metadataSource = 'record';
        }
      } catch (err) {
        const error = asAnnasError(err, 'network');
        if (error.code === 'auth') throw error;
        // Any other failure of the metadata endpoint degrades to the page.
        parsed = null;
      }

      if (!parsed) {
        const page = await api.detail({ md5: hash, tld: conf.tld, key });
        parsed = parseDetailPage(page.html, page.base, hash);
        pageBase = page.base;
        metadataSource = parsed.parsed ? 'page' : 'none';
      }

      // What the fast-download contract will actually offer this account: the
      // server (`domain_index`) and collection (`path_index`) lists. One JSON
      // lookup, tolerant of failure — a record page must still render when the
      // download endpoint is rate-limited.
      const serverOptions = { servers: [], paths: [], available: null, message: null };
      if (metadataSource !== 'none') {
        try {
          const probe = await api.fastDownload({ md5: hash, tld: conf.tld, key });
          serverOptions.servers = probe.servers || [];
          serverOptions.paths = probe.paths || [];
          serverOptions.available = true;
          serverOptions.pathIndex = probe.pathIndex;
          serverOptions.domainIndex = probe.domainIndex;
        } catch (err) {
          const error = asAnnasError(err, 'upstream');
          serverOptions.available = false;
          serverOptions.message = error.message;
        }
      }

      const saved = store.getAnnasSavedByMd5(hash);
      const book = saved && saved.bookId ? store.getBook(saved.bookId) : null;
      const payload = {
        md5: hash,
        parsed: parsed.parsed,
        metadataSource,
        // Only a JSON record has these; a parsed page reports null/empty.
        edition: parsed.edition ? cleanText(parsed.edition, 200) : null,
        isbn13: Array.isArray(parsed.isbn13) ? parsed.isbn13.map((v) => cleanText(v, 20)).filter(Boolean).slice(0, 8) : [],
        isbn10: Array.isArray(parsed.isbn10) ? parsed.isbn10.map((v) => cleanText(v, 20)).filter(Boolean).slice(0, 8) : [],
        contentType: parsed.contentType ? cleanText(parsed.contentType, 40) : null,
        collections: Array.isArray(parsed.collections)
          ? parsed.collections.map((v) => cleanText(v, 40)).filter(Boolean).slice(0, 12)
          : [],
        recordSourceCount: safeInt(parsed.recordSourceCount),
        downloadLinks: (Array.isArray(parsed.downloadLinks) ? parsed.downloadLinks : [])
          .slice(0, 8)
          .map((link) => ({
            name: cleanText(link && link.name, 80),
            // Display only: the renderer never opens these, and a URL that is
            // not http(s) never survives record.js in the first place.
            url: safeUrl(link && link.url),
            note: cleanText(link && link.note, 160) || null
          }))
          .filter((link) => link.name),
        torrents: (Array.isArray(parsed.torrents) ? parsed.torrents : []).slice(0, 6).map((t) => ({
          collection: cleanText(t.collection, 60) || null,
          path: cleanText(t.path, 200),
          file: cleanText(t.file, 120) || null
        })),
        fastDownload: serverOptions,
        title: cleanText(parsed.title, 400) || (saved && saved.title) || 'Untitled record',
        authors: (parsed.authors || []).map((a) => cleanText(a, 200)).filter(Boolean).slice(0, 12),
        publisher: cleanText(parsed.publisher, 200) || null,
        year: safeYear(parsed.year),
        isbn: cleanText(parsed.isbn, 40) || null,
        language: cleanText(parsed.language, 40) || null,
        pages: safeInt(parsed.pages),
        format: parsed.format || null,
        formats: (parsed.formats || []).filter((f) => safeFormat(f)),
        sizeLabel: cleanText(parsed.sizeLabel, 40) || null,
        sizeBytes: safeInt(parsed.sizeBytes),
        description: cleanText(parsed.description, 6000),
        coverUrl: safeUrl(parsed.coverUrl) || (saved ? saved.coverUrl : null),
        sourceUrl: safeUrl(parsed.sourceUrl) || safeUrl(`${pageBase}/md5/${hash}`),
        mirror: (() => {
          try {
            return new URL(pageBase).hostname;
          } catch (_) {
            return conf.mirrorHost;
          }
        })(),
        saved: !!saved,
        savedKind: saved ? saved.savedKind : null,
        bookId: book ? book.id : null,
        latestDownload: store.findAnnasDownloadByMd5(hash),
        cached: false,
        fetchedAt: new Date().toISOString()
      };
      writeCache(cacheKey, payload, DETAIL_TTL_MS);
      return payload;
    })();

    inflightDetails.set(cacheKey, job);
    try {
      return await job;
    } finally {
      inflightDetails.delete(cacheKey);
    }
  }

  // --------------------------------- covers ---------------------------------

  function coverPathFor(md5) {
    return path.join(coversDir(), `${md5}.img`);
  }

  /**
   * Fetch one cover and return it as a `data:` URL.
   *
   * The renderer's CSP allows `data:` images and no remote hosts, which is the
   * right way round: a cover URL from the mirror is untrusted content and must
   * not become a network fetch from the renderer. The bytes are fetched here,
   * bounded in size, checked to be an image, cached on disk, and handed over as
   * a value the renderer can display without ever resolving that URL itself.
   */
  async function coverData(md5, sourceUrl) {
    const hash = safeMd5(md5);
    if (!hash) return null;
    const cached = readCache(cacheKeyFor('cover', [hash, sourceUrl || '']));
    if (cached && cached.data) return cached.data;

    const file = coverPathFor(hash);
    try {
      const stat = fs.statSync(file);
      if (stat.size > 0 && stat.size <= MAX_COVER_BYTES) {
        const buf = await fsp.readFile(file);
        const dataUrl = toDataUrl(buf);
        if (dataUrl) {
          writeCache(cacheKeyFor('cover', [hash, sourceUrl || '']), { data: dataUrl }, COVER_TTL_MS);
          return dataUrl;
        }
      }
    } catch (_) {
      /* not cached yet */
    }

    const url = safeUrl(sourceUrl);
    if (!url) return null;
    try {
      const response = await doFetch(url, {
        headers: { accept: 'image/*', 'user-agent': 'Flipbook/1.0' },
        signal: AbortSignal.timeout(12000),
        redirect: 'follow'
      });
      if (!response.ok) return null;
      const type = String(response.headers.get('content-type') || '').toLowerCase();
      if (type && !type.startsWith('image/')) return null;
      const length = Number(response.headers.get('content-length')) || null;
      if (length && length > MAX_COVER_BYTES) return null;
      const buffer = Buffer.from(await response.arrayBuffer());
      if (!buffer.length || buffer.length > MAX_COVER_BYTES) return null;
      const dataUrl = toDataUrl(buffer);
      if (!dataUrl) return null;
      ensureDir(coversDir());
      await fsp.writeFile(file, buffer).catch(() => {});
      writeCache(cacheKeyFor('cover', [hash, sourceUrl || '']), { data: dataUrl }, COVER_TTL_MS);
      return dataUrl;
    } catch (_) {
      return null;
    }
  }

  /** Recognize the four image shapes a cover can be; anything else is refused. */
  function toDataUrl(buffer) {
    if (!buffer || !buffer.length) return null;
    let mime = null;
    if (buffer[0] === 0xff && buffer[1] === 0xd8) mime = 'image/jpeg';
    else if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) mime = 'image/png';
    else if (buffer.slice(0, 4).toString('ascii') === 'GIF8') mime = 'image/gif';
    else if (buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP') mime = 'image/webp';
    if (!mime) return null;
    return `data:${mime};base64,${buffer.toString('base64')}`;
  }

  /** Fill in covers for a batch of results, bounded in count and in time. */
  async function attachCovers(results = [], { limit = 24 } = {}) {
    const targets = results.slice(0, limit).filter((r) => r && r.coverUrl);
    const queue = targets.slice();
    const runners = Array.from({ length: Math.min(COVER_CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const record = queue.shift();
        const data = await coverData(record.md5, record.coverUrl);
        if (data) record.coverData = data;
      }
    });
    await Promise.all(runners);
    return results;
  }

  // -------------------------------- saved books -----------------------------

  /** A record as it will be stored: every field already sanitised. */
  function sanitizeRecord(record = {}) {
    const hash = safeMd5(record.md5);
    if (!hash) throw new AnnasError('That record has no valid file identifier, so it cannot be saved.', { code: 'invalid' });
    return {
      md5: hash,
      title: cleanText(record.title, 400) || 'Untitled record',
      author: cleanText(record.author, 300) || null,
      format: safeFormat(record.format),
      coverUrl: safeUrl(record.coverUrl),
      sourceUrl: safeUrl(record.sourceUrl) || `https://${settings().mirrorHost}/md5/${hash}`,
      downloads: safeInt(record.downloads),
      sizeBytes: safeInt(record.sizeBytes),
      year: safeYear(record.year),
      language: cleanText(record.language, 40) || null,
      contentType: cleanText(record.contentType, 64) || null,
      publisher: cleanText(record.publisher, 200) || null,
      isbn: cleanText(record.isbn, 40) || null,
      metadata: record.metadata && typeof record.metadata === 'object' ? record.metadata : null,
      mirror: settings().mirrorHost
    };
  }

  /**
   * Save a record.
   *
   * `reference` writes provenance only and creates no library row: a saved book
   * the reader cannot open would be a broken book. `download` runs the full
   * acquisition, which registers the file once it has validated.
   */
  async function save(record, { mode = null } = {}) {
    const clean = sanitizeRecord(record);
    const chosen = mode === 'download' || mode === 'reference' ? mode : settings().saveMode;
    const existing = store.getAnnasSavedByMd5(clean.md5);

    if (chosen === 'download') {
      const result = await download({ md5: clean.md5, record: clean });
      return { mode: 'download', record: store.getAnnasSavedByMd5(clean.md5), created: !existing, ...result };
    }

    // Reference-only: keep the row, keep any library link it already has.
    const bookId = existing ? existing.bookId : null;
    const saved = store.upsertAnnasSaved(bookId, { ...clean, savedKind: existing && existing.savedKind === 'download' ? 'download' : 'reference' });
    notifyChange({ reason: 'saved', md5: clean.md5 });
    return { mode: 'reference', record: saved, created: !existing, saved: true };
  }

  /** Remove a saved record, and optionally the library row it produced. */
  async function unsave(bookIdOrMd5, { deleteFile = false } = {}) {
    const value = bookIdOrMd5 == null ? '' : String(bookIdOrMd5);
    const row = /^[a-f0-9]{32}$/i.test(value)
      ? store.getAnnasSavedByMd5(value)
      : store.getAnnasSavedByBook(Number(value));
    if (!row) return { removed: false };

    let fileDeleted = false;
    if (row.bookId) {
      const book = store.getBook(row.bookId);
      const file = book ? book.path : null;
      if (deleteFile && file) {
        // Only ever delete a file this app fetched: it must live in the
        // configured acquisition directory, never somewhere the reader chose.
        if (isInsideLibrary(file)) {
          await fsp.rm(file, { force: true }).catch(() => {});
          fileDeleted = true;
        }
      }
      store.removeAnnasSaved(row.bookId);
      if (deleteFile) store.removeBook(row.bookId);
    } else {
      store.removeAnnasSaved(row.md5);
    }
    notifyChange({ reason: 'unsaved', md5: row.md5, bookId: row.bookId || null });
    return { removed: true, deletedFile: fileDeleted, bookRemoved: !!(deleteFile && row.bookId) };
  }

  function savedList({ kind = null, query = '', sort = 'recent', order = 'desc', limit = 200, offset = 0 } = {}) {
    const rows = store.listAnnasSaved({ kind, query, sort, order, limit, offset });
    return {
      records: rows,
      total: store.countAnnasSaved({ kind, query }),
      counts: {
        all: store.countAnnasSaved({}),
        downloads: store.countAnnasSaved({ kind: 'download' }),
        references: store.countAnnasSaved({ kind: 'reference' })
      }
    };
  }

  function history(limit = 40) {
    return store.listAnnasSearch(limit);
  }

  function clearHistory() {
    const removed = store.clearAnnasSearch();
    notifyChange({ reason: 'history-cleared' });
    return { removed };
  }

  function removeHistoryEntry(id) {
    return { removed: store.removeAnnasSearch(id) };
  }

  // -------------------------------- downloads -------------------------------

  function isInsideLibrary(filePath) {
    if (!filePath) return false;
    const root = path.resolve(libraryDir());
    const rel = path.relative(root, path.resolve(filePath));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /** The file name an acquisition gets. Deterministic, so a repeat is a reuse. */
  function targetPathFor(record, format) {
    const dir = ensureDir(path.join(libraryDir(), 'Books'));
    const stem = safeFileStem(record.title, record.md5);
    return path.join(dir, `${stem}${extensionFor(format)}`);
  }

  /** Read the page count of a downloaded PDF without loading a viewer. */
  async function probePageCount(file) {
    if (typeof probeBook === 'function') {
      try {
        return await probeBook(file);
      } catch (_) {
        return null;
      }
    }
    try {
      const stat = fs.statSync(file);
      // Reading a 1GB PDF into memory to count pages is not worth it; the viewer
      // will fill this in on first open.
      if (stat.size > 200 * 1024 * 1024) return null;
      const { PDFDocument } = require('pdf-lib');
      const bytes = await fsp.readFile(file);
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      return doc.getPageCount();
    } catch (_) {
      return null;
    }
  }

  /** The four bytes at offset 0, as ascii. Used to sniff an unlabelled file. */
  function sniffFormat(file) {
    try {
      const fd = fs.openSync(file, 'r');
      const head = Buffer.alloc(4);
      try {
        fs.readSync(fd, head, 0, 4, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (head.slice(0, 4).toString('ascii') === '%PDF') return 'pdf';
      if (head[0] === 0x50 && head[1] === 0x4b) return 'epub';
      return null;
    } catch (_) {
      return null;
    }
  }

  function isDownloading(md5) {
    return downloads.has(safeMd5(md5) || String(md5));
  }

  function cancelDownload(md5) {
    const job = downloads.get(safeMd5(md5) || String(md5));
    if (!job) return false;
    job.cancelled = true;
    try {
      job.controller.abort();
    } catch (_) {
      /* already gone */
    }
    return true;
  }

  /** Existence check used to answer "is this already downloaded?" honestly. */
  function existingCopy(record) {
    const saved = store.getAnnasSavedByMd5(record.md5);
    const book = saved && saved.bookId ? store.getBook(saved.bookId) : null;
    if (book && book.path && fs.existsSync(book.path)) {
      const check = checkIntegrity(book.path, { format: safeFormat(book.format) || 'pdf' });
      if (check.ok) return { book, path: book.path, bytes: check.sizeBytes };
    }
    const logged = store.findAnnasDownloadByMd5(record.md5, { state: 'complete' });
    if (logged && logged.filePath && fs.existsSync(logged.filePath)) {
      const check = checkIntegrity(logged.filePath, { format: logged.format || 'pdf' });
      if (check.ok) return { book, path: logged.filePath, bytes: check.sizeBytes, logged };
    }
    return null;
  }

  /**
   * Download one record into the acquisition directory and register it.
   *
   * Honest properties this implements:
   *   - progress is the number of bytes actually written, never a timer;
   *   - the bytes land in `.part` and only become the book after they validate,
   *     so an interrupted download can never be read as a truncated book;
   *   - a retry re-resolves the download address, because the mirror's fast
   *     download URLs are time-limited and replaying a stale one is a failure;
   *   - the same md5 never becomes two files or two library rows.
   */
  async function download({ md5, record = null, pathIndex = null, domainIndex = null } = {}) {
    const hash = safeMd5(md5 || (record && record.md5));
    if (!hash) throw new AnnasError('That record has no valid file identifier.', { code: 'invalid' });
    const conf = settings();
    if (!conf.downloadsEnabled) {
      throw new AnnasError('Downloads are turned off in Anna’s Archive settings.', { code: 'disabled' });
    }

    const savedRow = store.getAnnasSavedByMd5(hash);
    const source = sanitizeRecord({
      ...(savedRow || {}),
      ...(record || {}),
      md5: hash,
      title: (record && record.title) || (savedRow && savedRow.title) || 'Untitled record'
    });

    const running = downloads.get(hash);
    if (running) return running.promise;

    const already = existingCopy(source);
    if (already) {
      const refreshed = savedRow || store.upsertAnnasSaved(null, { ...source, savedKind: already.book ? 'download' : 'reference' });
      return {
        downloaded: false,
        reused: true,
        path: already.path,
        bytes: already.bytes,
        book: already.book || null,
        record: refreshed,
        registered: !!already.book
      };
    }

    const key = await secretStore.get();
    if (!key) {
      throw new AnnasError('Downloads need your account secret key. Add it under Anna’s Archive → Settings.', {
        code: 'auth',
        status: 401
      });
    }

    const controller = new AbortController();
    const job = { controller, received: 0, total: null, promise: null, cancelled: false, startedAt: new Date().toISOString() };
    downloads.set(hash, job);

    const logRowId = store.addAnnasDownload({
      md5: hash,
      format: source.format,
      title: source.title,
      author: source.author,
      sourceUrl: source.sourceUrl,
      mirror: conf.mirrorHost,
      state: 'downloading',
      startedAt: job.startedAt
    });

    job.promise = (async () => {
      emitProgress({ md5: hash, phase: 'start', received: 0, total: null, title: source.title });
      let tmpPath = null;
      try {
        const space = freeSpace(libraryDir());
        if (space != null && space < 40 * 1024 * 1024) {
          throw new AnnasError('There is not enough free disk space to download this book.', { code: 'disk' });
        }

        let resolved = null;
        let finalFormat = source.format;
        let lastError = null;

        for (let attempt = 0; attempt <= DOWNLOAD_RETRIES; attempt += 1) {
          try {
            // Re-resolved on every attempt: a fast-download address expires.
            resolved = await api.resolveDownload({
              md5: hash,
              tld: conf.tld,
              key,
              filenameHint: source.title,
              // The reader's choice, when the record page offered one. The
              // contract forwards them as `path_index` / `domain_index`.
              pathIndex,
              domainIndex
            });
            finalFormat = source.format || inferFormat(resolved.filename) || inferFormat(resolved.downloadUrl);
            const ext = extensionFor(finalFormat);
            const target = targetPathFor(source, finalFormat || 'bin');
            tmpPath = `${target}.part`;
            ensureDir(path.dirname(target));

            const response = await doFetch(resolved.downloadUrl, {
              redirect: 'follow',
              signal: controller.signal,
              headers: { accept: '*/*', 'user-agent': 'Flipbook/1.0 (Anna’s Archive acquisition)' }
            });
            if (!response.ok) {
              const code = response.status === 401 || response.status === 403 ? 'auth' : response.status === 429 ? 'rate-limit' : 'upstream';
              throw new AnnasError(`The file host answered HTTP ${response.status}.`, { code, status: response.status });
            }
            const contentType = String(response.headers.get('content-type') || '').toLowerCase();
            if (contentType.includes('text/html')) {
              throw new AnnasError('The file host returned a web page instead of a book file.', { code: 'parse' });
            }
            const declared = Number(response.headers.get('content-length')) || null;
            if (declared && declared > MAX_DOWNLOAD_BYTES) {
              throw new AnnasError('That file is larger than this app will download in one piece.', { code: 'invalid' });
            }
            job.total = declared || resolved.sizeBytes || null;

            const handle = await fsp.open(tmpPath, 'w');
            try {
              const body = response.body;
              if (body && typeof body.getReader === 'function') {
                const reader = body.getReader();
                for (;;) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (!value || !value.length) continue;
                  await handle.write(Buffer.from(value));
                  job.received += value.length;
                  if (job.received > MAX_DOWNLOAD_BYTES) throw new AnnasError('That download exceeded the size limit.', { code: 'invalid' });
                  emitProgress({
                    md5: hash,
                    phase: 'download',
                    received: job.received,
                    total: job.total,
                    percent: job.total ? Math.min(100, Math.round((job.received / job.total) * 100)) : null,
                    title: source.title
                  });
                }
              } else {
                const buffer = Buffer.from(await response.arrayBuffer());
                await handle.write(buffer);
                job.received = buffer.length;
              }
            } finally {
              await handle.close();
            }

            lastError = null;
            break;
          } catch (err) {
            lastError = err;
            job.received = 0;
            if (tmpPath) await fsp.rm(tmpPath, { force: true }).catch(() => {});
            if (controller.signal.aborted || job.cancelled) break;
            if (err instanceof AnnasError && ['auth', 'invalid', 'disk', 'disabled'].includes(err.code)) break;
            if (attempt === DOWNLOAD_RETRIES) break;
            emitProgress({ md5: hash, phase: 'retry', attempt: attempt + 1, message: err.message, title: source.title });
            await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
          }
        }
        if (lastError) throw lastError;
        if (!tmpPath || !fs.existsSync(tmpPath)) {
          throw new AnnasError('The download produced no file.', { code: 'invalid' });
        }

        // A record with no stated format is settled by the bytes themselves.
        if (!finalFormat) finalFormat = sniffFormat(tmpPath);
        if (!finalFormat) finalFormat = 'bin';

        const integrity = checkIntegrity(tmpPath, {
          expectedBytes: job.total && job.total > 0 ? job.total : null,
          format: finalFormat
        });
        if (!integrity.ok) throw new AnnasError(integrity.reason, { code: 'invalid' });

        const finalPath = targetPathFor(source, finalFormat);
        await fsp.rm(finalPath, { force: true }).catch(() => {});
        await fsp.rename(tmpPath, finalPath);
        tmpPath = null;

        const readable = isReadableFormat(finalFormat);
        const pageCount = finalFormat === 'pdf' ? await probePageCount(finalPath) : null;

        // Registration: a readable format becomes a library book. Anything else
        // is kept and recorded, but is not pretended to be openable here.
        let bookId = savedRow && savedRow.bookId ? savedRow.bookId : null;
        if (readable) {
          const book = bookId ? store.getBook(bookId) : null;
          if (book) {
            store.updateBook(bookId, {
              path: finalPath,
              sizeBytes: integrity.sizeBytes,
              format: finalFormat,
              pageCount: pageCount || book.page_count || null,
              origin: 'local',
              source: 'local',
              storageStatus: 'available'
            });
          } else {
            bookId = store.addBook({
              title: source.title,
              author: source.author || null,
              path: finalPath,
              sizeBytes: integrity.sizeBytes,
              pageCount,
              format: finalFormat
            });
          }
          store.updateBook(bookId, {
            origin: 'local',
            source: 'local',
            storageStatus: 'available',
            description: source.metadata && source.metadata.description ? cleanText(source.metadata.description, 6000) : null,
            publisher: source.publisher || null,
            publishedAt: source.year ? String(source.year) : null
          });
          if (thumbnails && typeof thumbnails.request === 'function') {
            Promise.resolve()
              .then(() => thumbnails.request(bookId))
              .then(() => notifyChange({ reason: 'thumbnail', bookId }))
              .catch(() => {});
          }
        }

        const savedRecord = store.upsertAnnasSaved(bookId, { ...source, savedKind: readable ? 'download' : 'reference' });
        store.updateAnnasDownload(logRowId, {
          state: 'complete',
          bytes: integrity.sizeBytes,
          filePath: finalPath,
          bookId,
          format: finalFormat,
          finishedAt: new Date().toISOString()
        });

        emitProgress({ md5: hash, phase: 'done', received: integrity.sizeBytes, total: integrity.sizeBytes, percent: 100, title: source.title });
        notifyChange({ reason: 'downloaded', md5: hash, bookId });

        return {
          downloaded: true,
          path: finalPath,
          bytes: integrity.sizeBytes,
          format: finalFormat,
          pageCount,
          // Which collection and server actually served the file.
          pathIndex: resolved ? resolved.pathIndex : null,
          domainIndex: resolved ? resolved.domainIndex : null,
          registered: readable,
          book: bookId ? store.getBook(bookId) : null,
          record: savedRecord,
          message: readable ? null : 'Saved, but Flipbook cannot open this format yet.'
        };
      } catch (err) {
        if (tmpPath) await fsp.rm(tmpPath, { force: true }).catch(() => {});
        const aborted = controller.signal.aborted || job.cancelled || (err && err.name === 'AbortError');
        const failure = err instanceof AnnasError ? err : asAnnasError(err, 'network');
        store.updateAnnasDownload(logRowId, {
          state: aborted ? 'cancelled' : 'failed',
          error: aborted ? null : failure.message,
          finishedAt: new Date().toISOString()
        });
        emitProgress({
          md5: hash,
          phase: aborted ? 'cancelled' : 'error',
          message: aborted ? 'Download cancelled' : failure.message,
          title: source.title
        });
        notifyChange({ reason: aborted ? 'cancelled' : 'failed', md5: hash });
        if (aborted) return { downloaded: false, cancelled: true, book: null, record: savedRow };
        throw failure;
      } finally {
        downloads.delete(hash);
      }
    })();

    return job.promise;
  }

  /** Delete one downloaded file and forget it, leaving a reference behind. */
  async function removeDownload(bookIdOrMd5) {
    const value = bookIdOrMd5 == null ? '' : String(bookIdOrMd5);
    const saved = /^[a-f0-9]{32}$/i.test(value)
      ? store.getAnnasSavedByMd5(value)
      : store.getAnnasSavedByBook(Number(value));
    const book = saved && saved.bookId ? store.getBook(saved.bookId) : null;
    const file = book && book.path ? book.path : null;
    if (file && isInsideLibrary(file)) await fsp.rm(file, { force: true }).catch(() => {});
    if (saved) store.setAnnasSavedKind(saved.bookId, 'reference');
    if (book) {
      store.removeBook(book.id);
    }
    notifyChange({ reason: 'removed', md5: saved ? saved.md5 : value });
    return { removed: !!(file || book), deletedFile: !!file };
  }

  function downloadStatus() {
    return {
      active: [...downloads.entries()].map(([md5, job]) => ({
        md5,
        received: job.received,
        total: job.total,
        percent: job.total ? Math.round((job.received / job.total) * 100) : null,
        cancelled: !!job.cancelled
      })),
      dir: libraryDir()
    };
  }

  function downloadHistory({ limit = 100, offset = 0, state = null } = {}) {
    const rows = store.listAnnasDownloads({ limit, offset, state });
    return {
      items: rows.map((row) => ({
        ...row,
        exists: !!(row.filePath && fs.existsSync(row.filePath)),
        book: row.bookId ? store.getBook(row.bookId) : null
      })),
      total: store.countAnnasDownloads()
    };
  }

  // -------------------------------- external --------------------------------

  /**
   * Only a mirror's own record page may open outside the app. A source URL from
   * a search row is untrusted text, not an instruction to launch a browser.
   */
  function isAllowedExternal(url) {
    try {
      const parsed = new URL(String(url));
      if (parsed.protocol !== 'https:') return false;
      const hosts = new Set(MIRRORS.map((m) => m.host));
      if (!hosts.has(parsed.hostname)) return false;
      return /^\/md5\/[a-f0-9]{32}$/i.test(parsed.pathname);
    } catch (_) {
      return false;
    }
  }

  // -------------------------------- overview --------------------------------

  function overview() {
    const saved = savedList({ limit: 12 });
    return {
      settings: settings(),
      mirrors: MIRRORS.map((m) => ({ ...m })),
      history: history(12),
      saved: saved.records,
      savedCounts: saved.counts,
      downloads: downloadHistory({ limit: 8 }).items,
      attribution: 'Records are indexed by Anna’s Archive. Flipbook shows what the mirror returns and downloads only what your own account is entitled to.'
    };
  }

  async function status() {
    const key = await keyStatus();
    return {
      key,
      settings: settings(),
      mirrors: MIRRORS.map((m) => ({ ...m })),
      counts: {
        saved: store.countAnnasSaved({}),
        downloads: store.countAnnasSaved({ kind: 'download' }),
        references: store.countAnnasSaved({ kind: 'reference' }),
        downloadLog: store.countAnnasDownloads()
      },
      client: api.inspect(),
      dirs: { library: libraryDir(), covers: coversDir(), thumbnails: thumbnailDir() },
      attribution: 'Anna’s Archive is a third-party index. Flipbook is not affiliated with it.'
    };
  }

  function clearCache() {
    const removed = store.clearResearchCache();
    return { removed };
  }

  /** Which cached covers are on disk, for the storage line in settings. */
  function cacheStats() {
    let covers = 0;
    let coverBytes = 0;
    try {
      for (const name of fs.readdirSync(coversDir())) {
        try {
          const stat = fs.statSync(path.join(coversDir(), name));
          if (stat.isFile()) {
            covers += 1;
            coverBytes += stat.size;
          }
        } catch (_) {
          /* skip */
        }
      }
    } catch (_) {
      /* no cover cache yet */
    }
    return { covers, coverBytes };
  }

  return {
    // key + settings
    keyStatus,
    setKey,
    removeKey,
    verifyKey,
    settings,
    updateSettings,
    // discovery
    search,
    detail,
    coverData,
    attachCovers,
    // saved + history
    save,
    unsave,
    savedList,
    history,
    clearHistory,
    removeHistoryEntry,
    // downloads
    download,
    cancelDownload,
    isDownloading,
    removeDownload,
    downloadStatus,
    downloadHistory,
    // meta
    overview,
    status,
    clearCache,
    cacheStats,
    isAllowedExternal,
    isInsideLibrary,
    // exposed for tests
    targetPathFor,
    sanitizeRecord,
    api,
    secrets: secretStore
  };
}

module.exports = {
  createAnnasService,
  applyFilters,
  inferFormat,
  SORTS,
  SETTINGS_KEY,
  DEFAULT_LIMIT
};
