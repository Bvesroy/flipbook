/* ============================================================================
   Quelle service: the one place the app turns a bibliographic query into
   library state.

   Layers below this own the mechanics (main/quelle/runtime.js starts the CLI,
   main/quelle/client.js speaks its contract, main/quelle/normalize.js decides
   what a record is). This file owns the decisions: what a resolution caches,
   when a stale answer is better than no answer, how a record becomes a book
   row, and what happens when an open-access PDF is found or is not.

   Three rules the code keeps:

   - **Never fabricate.** A field the sources did not send stays null, and the
     record says whether that was checked (`fieldStatus`).
   - **Never clobber.** Applying metadata fills empty columns; a curated title is
     not replaced by a fuzzy match unless the reader asks for it.
   - **Never duplicate a source integration.** Every network call, fallback
     chain, rate limit and licence decision belongs to Quelle. Flipbook runs its
     CLI; it does not re-implement OpenAlex.
   ========================================================================== */

const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');

const { createRuntime, setupManagedRuntime, QuelleError, DOWNLOAD_TIMEOUT_MS } = require('./runtime');
const { createQuelleClient } = require('./client');
const { createSettings } = require('./settings');
const { normalizeSource, detectConflicts, bookPatch, similarity } = require('./normalize');
const { toBibtex } = require('./bibtex');
const { classifyQuery, cacheKey, FIELD_STATUS } = require('./contracts');
const { checkIntegrity, freeSpace } = require('../offline');

const MAX_PARALLEL_INVOCATIONS = 2;

function slugify(value, max = 60) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, max)
    .replace(/-+$/g, '');
}

function fileSafe(value) {
  return String(value || '').replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * A tiny counting semaphore.
 *
 * Quelle is polite to its upstreams on its own, but two simultaneous resolves
 * are already two full fallback chains; more than that just multiplies the
 * chance of an upstream 429 without making the reader's next click faster.
 */
function createSemaphore(limit) {
  let active = 0;
  const waiting = [];
  async function acquire() {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise((resolve) => waiting.push(resolve));
    active += 1;
  }
  function release() {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  }
  return {
    async run(fn) {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    }
  };
}

/** A stored record rebuilt for citation export from a library row. */
function recordFromMeta(meta, book) {
  if (!meta) return null;
  return {
    ...meta,
    title: book ? book.title : null,
    authors: (book && book.author ? String(book.author).split(/,\s*/) : []).map((name) => ({ name, orcid: null, affiliation: null })),
    authorLine: book ? book.author || null : null,
    year: meta.year || (book && book.published_at ? Number(String(book.published_at).slice(0, 4)) || null : null),
    publisher: meta.publisher || (book ? book.publisher || null : null),
    abstract: meta.abstract || (book ? book.description || null : null),
    resolvedAt: meta.resolvedAt || null
  };
}

/**
 * @param {object} deps
 * @param {object} deps.store        library store (SQLite)
 * @param {string} deps.userData     Application Support path for downloads
 * @param {string} [deps.resourcesPath] app bundle resources (packaged runtime)
 * @param {Function} [deps.onProgress] progress for long operations
 * @param {Function} [deps.onChange]   a book row changed
 * @param {Function} [deps.log]        diagnostic line
 */
function createQuelleService({
  store,
  userData = null,
  resourcesPath = null,
  onProgress = null,
  onChange = null,
  log = () => {},
  fetchImpl = globalThis.fetch
} = {}) {
  if (!store) throw new Error('createQuelleService requires a store');

  const runtime = createRuntime({ userData, resourcesPath, log });
  const client = createQuelleClient({ runtime });
  const settingsStore = createSettings({ store, userData });
  const slots = createSemaphore(MAX_PARALLEL_INVOCATIONS);
  const inflight = new Map();   // cache key -> Promise
  const controllers = new Set(); // live AbortControllers, for cancelAll()
  const downloads = new Map();   // bookId -> { controller, promise }

  // Records the renderer is currently looking at.
  //
  // The UI must be able to say "add *this* record" without handing a whole
  // metadata object back to the main process, where it would be re-trusted as
  // if it had come from Quelle. A token refers to a record this service already
  // resolved; the object itself never round-trips through the renderer.
  const recollections = new Map(); // token -> { record, at }
  const RECOLLECTION_TTL_MS = 30 * 60 * 1000;
  const RECOLLECTION_LIMIT = 50;

  function remember(record) {
    if (!record) return null;
    const token = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    recollections.set(token, { record, at: Date.now() });
    const cutoff = Date.now() - RECOLLECTION_TTL_MS;
    for (const [key, entry] of recollections) {
      if (entry.at < cutoff) recollections.delete(key);
    }
    while (recollections.size > RECOLLECTION_LIMIT) {
      const oldest = recollections.keys().next().value;
      recollections.delete(oldest);
    }
    return token;
  }

  function recall(token) {
    const entry = recollections.get(String(token || ''));
    if (!entry) return null;
    if (Date.now() - entry.at > RECOLLECTION_TTL_MS) {
      recollections.delete(String(token));
      return null;
    }
    return entry.record;
  }

  function emitProgress(payload) {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress(payload);
    } catch (_) {
      /* a listener must never break a resolution */
    }
  }

  function notifyChange(bookId) {
    if (typeof onChange !== 'function') return;
    try {
      onChange(bookId);
    } catch (_) {
      /* ignore */
    }
  }

  // -------------------------------- runtime --------------------------------

  async function status({ force = false } = {}) {
    const settings = settingsStore.read();
    const detection = await runtime.detect({ settings, force });
    return {
      settings,
      available: detection.available,
      runtime: detection.runtime ? {
        source: detection.runtime.source,
        command: detection.runtime.command,
        version: detection.runtime.version
      } : null,
      attempts: detection.attempts,
      resolvedCount: (() => {
        try {
          return store.countPublicationBooks();
        } catch (_) {
          return 0;
        }
      })(),
      note: settings.contactEmail
        ? null
        : 'No contact email is set, so Quelle cannot identify itself to Crossref and OpenAlex (polite pool).'
    };
  }

  async function updateSettings(patch = {}) {
    const next = settingsStore.write(patch || {});
    // A changed executable can be a different Quelle; the cached version probe
    // is now a claim about a binary the app is no longer using.
    if (patch && (patch.executablePath !== undefined || patch.pythonPath !== undefined)) runtime.invalidate();
    return { settings: next, status: await status({ force: true }) };
  }

  async function setup() {
    emitProgress({ phase: 'setup', message: 'Preparing the Quelle runtime' });
    const result = await setupManagedRuntime({
      userData,
      onProgress: (payload) => emitProgress({ ...payload, bookId: null })
    });
    runtime.invalidate();
    client.resetSchema();
    const after = await status({ force: true });
    return { ...result, status: after };
  }

  // --------------------------------- cache ---------------------------------

  function readCache(key) {
    try {
      const row = store.getResearchCache(key);
      if (!row) return null;
      if (Number(row.expiresAt) <= Date.now()) return null;
      return JSON.parse(row.payload);
    } catch (_) {
      return null;
    }
  }

  function writeCache(key, payload, ttlMs) {
    try {
      store.setResearchCache(key, JSON.stringify(payload), Date.now() + ttlMs);
    } catch (_) {
      /* caching is an optimization; failing to write it is not an error */
    }
  }

  function snapshot(record, extra = {}) {
    // Only the record travels through the cache: it is already normalised,
    // bounded and free of anything the library has not seen.
    return JSON.parse(JSON.stringify({ record, ...extra }));
  }

  // ------------------------------- resolution ------------------------------

  /**
   * Resolve a query, using the app's cache unless `force`.
   *
   * A network failure is answered with the last successful record when one
   * exists, flagged `stale` — with the failure kept alongside it, so the UI can
   * say "shown from cache, the sources could not be reached" instead of
   * pretending a fresh answer arrived.
   */
  async function resolveQuery(input, { force = false, hint = {}, downloadPdf = false, csl = false, timeoutMs = null } = {}) {
    const classified = classifyQuery(input);
    if (!classified.ok) throw new QuelleError(classified.message, { code: classified.code });

    const settings = settingsStore.read();
    const key = cacheKey(classified, { csl });
    if (!force && !downloadPdf) {
      const hit = readCache(key);
      if (hit && hit.record) {
        emitProgress({ phase: 'cache', message: 'Using a cached resolution', query: classified.canonical });
        return { record: hit.record, csl: hit.csl || null, cached: true, stale: false, query: classified, error: null, token: remember(hit.record) };
      }
    }

    if (!force && inflight.has(key)) {
      emitProgress({ phase: 'queued', message: 'Joining a lookup already in flight', query: classified.canonical });
      const shared = await inflight.get(key);
      return { ...shared, cached: shared.cached, shared: true, token: remember(shared.record) };
    }

    const run = (async () => {
      const controller = new AbortController();
      controllers.add(controller);
      emitProgress({ phase: 'start', message: 'Asking the open sources', query: classified.canonical, type: classified.type });
      try {
        const result = await slots.run(() => client.resolve(classified.canonical, {
          settings,
          downloadPdf,
          noCache: force,
          csl,
          hint,
          taken: store.listPublicationCitekeys(),
          signal: controller.signal,
          timeoutMs
        }));
        const record = normalizeSource(result.payload, {
          query: classified,
          retrievedAt: new Date().toISOString(),
          form: csl ? 'csl' : 'source'
        });
        const payload = { record, csl: csl ? result.payload : null, cached: false, stale: false, query: classified, error: null, token: remember(record) };
        if (!downloadPdf) writeCache(key, snapshot(record, { csl: payload.csl }), settings.cacheTtlMs);
        emitProgress({
          phase: 'done',
          message: `Resolved from ${record.chain.join(', ') || 'an unnamed source'}`,
          query: classified.canonical,
          record
        });
        return payload;
      } catch (err) {
        const fallback = !downloadPdf ? readCache(key) : null;
        if (fallback && fallback.record) {
          // Only a transport-level failure is answered from cache. A definitive
          // "not found" must not be masked by an old record, or a withdrawn
          // DOI would appear to resolve forever.
          const recoverable = err instanceof QuelleError && (err.code === 'network' || err.code === 'timeout');
          if (recoverable) {
            emitProgress({ phase: 'stale', message: err.message, query: classified.canonical });
            return {
              record: { ...fallback.record, stale: true },
              csl: fallback.csl || null,
              cached: true,
              stale: true,
              query: classified,
              error: { code: err.code, message: err.message },
              token: remember(fallback.record)
            };
          }
        }
        throw err;
      } finally {
        controllers.delete(controller);
        inflight.delete(key);
      }
    })();

    inflight.set(key, run);
    return run;
  }

  /** Candidate lists for a title. Search never invents a record. */
  async function searchTitles(input, { limit = 10, hint = {}, sources = [] } = {}) {
    const settings = settingsStore.read();
    const controller = new AbortController();
    controllers.add(controller);
    emitProgress({ phase: 'search', message: 'Searching the open sources', query: String(input || '') });
    try {
      const result = await slots.run(() => client.search(input, { settings, limit, hint, sources, signal: controller.signal }));
      return {
        query: result.query,
        hits: (result.hits || []).map((hit) => ({
          rank: hit.rank,
          title: hit.title,
          authors: (hit.authors || []).map((a) => a && a.name).filter(Boolean),
          authorLine: (hit.authors || []).map((a) => a && a.name).filter(Boolean).join(', ') || null,
          year: hit.year == null ? null : Number(hit.year),
          type: hit.type || 'unknown',
          id: hit.id || null,
          idResolvable: Boolean(hit.id_resolvable),
          ids: hit.ids || {},
          sources: hit.sources || [],
          sourceIds: hit.source_ids || {},
          score: hit.score == null ? null : Number(hit.score)
        })),
        error: null
      };
    } finally {
      controllers.delete(controller);
    }
  }

  /** Quelle's own machine contract, for the About panel and diagnostics. */
  async function schema() {
    return client.schema({ settings: settingsStore.read() });
  }

  /** Quelle's cache statistics; its store is separate from Flipbook's. */
  async function quelleCache() {
    const settings = settingsStore.read();
    return client.cacheList({ settings, limit: 25 });
  }

  // ---------------------------- library integration ------------------------

  /**
   * Attach a resolved record to an existing library row.
   *
   * `apply` writes the fill-only patch to the book columns; the full record is
   * always stored in `publication_meta`. Conflicts between the record and the
   * library are returned, never resolved silently.
   */
  function enrichBook(bookId, { record = null, apply = true, mode = 'fill' } = {}) {
    const book = store.getBook(Number(bookId));
    if (!book) throw new QuelleError('That book is no longer in the library.', { code: 'not-found' });
    if (!record) throw new QuelleError('There is nothing to attach.', { code: 'invalid' });

    const conflicts = detectConflicts(book, record);
    const patch = apply ? bookPatch(record, { existing: book, mode }) : {};
    const stored = store.upsertPublicationMeta(book.id, { ...record, conflicts });

    // `page_count` is deliberately not taken from metadata: the PDF knows its
    // own length and a stale count is a wrong progress bar.
    if (Object.keys(patch).length) {
      store.updateBook(book.id, patch);
      notifyChange(book.id);
    }
    return {
      book: store.getBook(book.id),
      meta: stored,
      applied: Object.keys(patch),
      conflicts,
      record
    };
  }

  /** Resolve a book's own identifiers (or a supplied query) and attach. */
  async function resolveForBook(bookId, { query = null, force = false, apply = true, mode = 'fill' } = {}) {
    const book = store.getBook(Number(bookId));
    if (!book) throw new QuelleError('That book is no longer in the library.', { code: 'not-found' });
    const meta = store.getPublicationMeta(book.id);
    const paper = store.getPaperMeta(book.id);

    const candidate = query
      || (meta && (meta.doi || meta.isbn13 || meta.isbn10 || meta.arxivId))
      || (paper && paper.doi)
      || (paper && paper.arxivId)
      || book.remote_id
      || book.title;

    const resolved = await resolveQuery(candidate, { force, hint: guessHint(book, meta) });
    return enrichBook(book.id, { record: resolved.record, apply, mode });
  }

  /** Which half of Quelle's source set to prefer, from what the library has. */
  function guessHint(book, meta) {
    const kind = (meta && meta.kind) || null;
    if (kind === 'book' || kind === 'book-chapter') return { book: true };
    if (kind === 'article' || kind === 'preprint') return { article: true };
    if (book && book.format === 'epub') return { book: true };
    return {};
  }

  /**
   * Turn a resolved record into a library row. Nothing is downloaded here.
   *
   * A publication with no readable copy is refused rather than added as a card
   * that cannot be opened: the citation can still be copied, exported and
   * refreshed from the lookup pane without a dead entry in the library.
   */
  function saveRecord(record, { folderId = null } = {}) {
    if (!record || !record.title) throw new QuelleError('Nothing to add.', { code: 'invalid' });
    const existing = store.findBookByPublication({
      doi: record.doi,
      isbn13: record.isbn13,
      isbn10: record.isbn10,
      arxivId: record.arxivId
    });
    if (existing) {
      const enriched = enrichBook(existing.book.id, { record, apply: true });
      return { ...enriched, created: false, alreadyInLibrary: true };
    }

    const filePath = record.localPdfPath && fs.existsSync(record.localPdfPath) ? record.localPdfPath : null;
    const streamUrl = record.pdfUrl || null;
    if (!filePath && !streamUrl) {
      throw new QuelleError(
        'That record has no open-access copy, so there is nothing to add to the library. You can still copy or export its citation.',
        { code: 'no-pdf' }
      );
    }

    const bookId = store.addBook({
      title: record.title,
      author: record.authorLine,
      path: filePath || streamUrl,
      pageCount: filePath ? null : record.pageCount,
      folderId,
      format: 'pdf'
    });
    store.updateBook(bookId, {
      origin: filePath ? 'local' : 'remote',
      source: filePath ? 'local' : 'remote',
      remoteUrl: filePath ? null : streamUrl,
      remoteProvider: filePath ? null : 'quelle',
      remoteId: record.doi || record.isbn13 || record.arxivId || null,
      storageStatus: 'available',
      description: record.abstract || null,
      publisher: record.publisher || null,
      publishedAt: record.year ? `${record.year}-01-01` : null
    });
    const stored = store.upsertPublicationMeta(bookId, record);
    notifyChange(bookId);
    return {
      book: store.getBook(bookId),
      meta: stored,
      applied: ['title', 'author', 'description', 'publisher', 'publishedAt'],
      conflicts: [],
      record,
      created: true,
      alreadyInLibrary: false
    };
  }

  // ------------------------------ PDF discovery ----------------------------

  function downloadDir() {
    return settingsStore.read().downloadDir;
  }

  function targetFor(record) {
    const dir = downloadDir();
    const name = `${fileSafe(record.citekey || record.citationKey || slugify(record.title)) || 'publication'}.pdf`;
    return { dir, file: path.join(dir, name) };
  }

  /**
   * Ask Quelle for the record *with* its PDF, which is where its access checks
   * live: arXiv direct, then the OA location a source published, then Unpaywall.
   * Flipbook never decides whether a download is allowed — Quelle does, and its
   * answer for an in-copyright book is "no copy", which is passed through as-is.
   */
  async function findPdf(input, { force = false, hint = {} } = {}) {
    const resolved = await resolveQuery(input, { force, hint, downloadPdf: true });
    const record = resolved.record;
    const availability = describePdfAvailability(record);
    emitProgress({
      phase: availability.available ? 'pdf-found' : 'pdf-missing',
      message: availability.message,
      bookId: null
    });
    return { record, availability, cached: resolved.cached, stale: resolved.stale };
  }

  /**
   * What the record says about a copy, in the reader's terms.
   *
   * `state: 'available'` means Quelle produced a file or a URL it is willing to
   * serve; `unavailable` means it looked and there is no open-access copy;
   * `unchecked` means nothing has asked yet.
   */
  function describePdfAvailability(record) {
    if (!record) return { state: 'unchecked', available: false, message: 'Nothing has been resolved yet.' };
    if (record.localPdfPath) {
      return {
        state: 'available',
        available: true,
        localPath: record.localPdfPath,
        url: null,
        message: 'Quelle downloaded an open-access PDF.'
      };
    }
    if (record.pdfUrl) {
      return {
        state: 'available',
        available: true,
        localPath: null,
        url: record.pdfUrl,
        message: 'An open-access PDF location was published by a source.'
      };
    }
    if (record.isOpenAccess === false) {
      return {
        state: 'unavailable',
        available: false,
        message: 'No open-access copy exists for this record; Quelle does not fetch in-copyright copies.'
      };
    }
    if (record.isOpenAccess === true) {
      return {
        state: 'unavailable',
        available: false,
        message: 'The record is marked open access, but no source published a PDF location.'
      };
    }
    return {
      state: 'unchecked',
      available: false,
      message: 'This record does not carry open-access information.'
    };
  }

  /**
   * Copy a PDF Quelle downloaded into the library's own directory and register
   * it as the book's offline copy.
   *
   * The file is validated as a complete PDF before it is adopted, and the reader
   * keeps their document id, reading position, bookmarks and tags: the bytes
   * arrive, the row stays.
   */
  async function attachPdf(bookId, sourcePath, { move = false } = {}) {
    const book = store.getBook(Number(bookId));
    if (!book) throw new QuelleError('That book is no longer in the library.', { code: 'not-found' });
    const meta = store.getPublicationMeta(book.id);
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new QuelleError('The downloaded file is no longer on disk.', { code: 'missing' });
    }
    const verdict = checkIntegrity(sourcePath, { format: 'pdf' });
    if (!verdict.ok) throw new QuelleError(verdict.reason, { code: 'invalid' });

    const target = targetFor(meta || { title: book.title, citekey: null });
    await fsp.mkdir(target.dir, { recursive: true });
    const space = freeSpace(target.dir);
    if (space != null && space < 20 * 1024 * 1024) {
      throw new QuelleError('There is not enough free disk space to keep this PDF.', { code: 'disk' });
    }

    const tmp = `${target.file}.part`;
    if (move) await fsp.rename(sourcePath, tmp);
    else await fsp.copyFile(sourcePath, tmp);
    const check = checkIntegrity(tmp, { format: 'pdf' });
    if (!check.ok) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw new QuelleError(check.reason, { code: 'invalid' });
    }
    await fsp.rename(tmp, target.file);

    store.updateBook(book.id, {
      offlineCopyPath: target.file,
      offlineCopyAt: new Date().toISOString(),
      offlineCopyBytes: check.sizeBytes,
      offlineState: 'complete',
      offlineError: null,
      storageStatus: 'available',
      sizeBytes: book.size_bytes || check.sizeBytes
    });
    if (meta) store.upsertPublicationMeta(book.id, { ...meta, localPdfPath: target.file });
    emitProgress({ phase: 'pdf-attached', message: 'PDF added to the library', bookId: book.id });
    notifyChange(book.id);
    return { book: store.getBook(book.id), path: target.file, bytes: check.sizeBytes, reused: false };
  }

  /**
   * Find and keep a PDF for a book already in the library.
   *
   * Quelle downloads into its own data directory; the file is then adopted into
   * the library's directory so removing Quelle's cache never breaks a book.
   */
  async function downloadForBook(bookId, { force = false } = {}) {
    const row = store.getBook(Number(bookId));
    if (!row) throw new QuelleError('That book is no longer in the library.', { code: 'not-found' });
    const running = downloads.get(row.id);
    if (running) return running.promise;

    const meta = store.getPublicationMeta(row.id);
    const paper = store.getPaperMeta(row.id);
    const candidate = (meta && (meta.doi || meta.arxivId || meta.isbn13))
      || (paper && (paper.doi || paper.arxivId))
      || row.remote_id
      || row.title;

    const controller = new AbortController();
    const job = { controller, promise: null };
    downloads.set(row.id, job);
    emitProgress({ phase: 'start', bookId: row.id, message: 'Looking for an open-access PDF' });

    job.promise = (async () => {
      try {
        const result = await resolveQuery(candidate, {
          force,
          hint: guessHint(row, meta),
          downloadPdf: true,
          timeoutMs: DOWNLOAD_TIMEOUT_MS
        });
        const record = result.record;
        store.upsertPublicationMeta(row.id, { ...(meta || {}), ...record });
        if (!record.localPdfPath) {
          const availability = describePdfAvailability(record);
          emitProgress({ phase: 'pdf-missing', bookId: row.id, message: availability.message });
          return { book: store.getBook(row.id), downloaded: false, availability, record };
        }
        const attached = await attachPdf(row.id, record.localPdfPath, { move: false });
        emitProgress({ phase: 'done', bookId: row.id, message: 'PDF added to the library', percent: 100 });
        return { ...attached, downloaded: true, availability: describePdfAvailability(record), record };
      } catch (err) {
        emitProgress({
          phase: 'error',
          bookId: row.id,
          message: err && err.message ? err.message : 'The PDF lookup failed.'
        });
        throw err;
      } finally {
        downloads.delete(row.id);
      }
    })();

    return job.promise;
  }

  function cancelDownload(bookId) {
    const job = downloads.get(Number(bookId));
    if (!job) return false;
    job.controller.abort();
    return true;
  }

  /** Cancel every live invocation, e.g. when the lookup pane closes. */
  function cancelAll() {
    let count = 0;
    for (const controller of controllers) {
      controller.abort();
      count += 1;
    }
    for (const job of downloads.values()) {
      job.controller.abort();
      count += 1;
    }
    return count;
  }

  // -------------------------------- citations ------------------------------

  /**
   * Citation outputs. CSL-JSON comes from Quelle itself when the network allows
   * it (the `--csl` rendering is the authority); BibTeX is built locally because
   * Quelle does not emit it.
   */
  async function citation({ bookId = null, record = null, format = 'bibtex', force = false } = {}) {
    let target = record;
    let book = null;
    let meta = null;
    if (bookId != null) {
      book = store.getBook(Number(bookId));
      if (!book) throw new QuelleError('That book is no longer in the library.', { code: 'not-found' });
      meta = store.getPublicationMeta(book.id);
      target = record || (meta ? recordFromMeta(meta, book) : null);
      if (!target) {
        throw new QuelleError('That book has no resolved publication metadata yet.', { code: 'no-metadata' });
      }
    }
    if (!target) throw new QuelleError('There is no record to cite.', { code: 'invalid' });

    const wantsCsl = String(format).toLowerCase() === 'csl-json' || String(format).toLowerCase() === 'csl';
    if (wantsCsl) {
      if (meta && meta.csl) return { format: 'csl-json', payload: meta.csl, cached: true, source: 'stored' };
      const identifier = target.doi || target.arxivId || target.isbn13 || target.isbn10 || target.title;
      try {
        const resolved = await resolveQuery(identifier, { force, csl: true });
        const csl = resolved.csl || null;
        if (csl && book) store.upsertPublicationMeta(book.id, { ...(meta || {}), ...resolved.record, csl });
        if (!csl) throw new QuelleError('Quelle did not return a citation item.', { code: 'empty' });
        return { format: 'csl-json', payload: csl, cached: resolved.cached, source: 'quelle' };
      } catch (err) {
        if (err instanceof QuelleError && err.code === 'no-metadata') throw err;
        // An export must still work offline when the record is already on disk:
        // the local render is labelled as such rather than presented as Quelle's.
        return { format: 'csl-json', payload: localCsl(target, meta), cached: true, source: 'local', error: { code: err.code || 'error', message: err.message } };
      }
    }

    const bib = toBibtex(target);
    return { format: 'bibtex', payload: bib.bibtex, key: bib.key, entryType: bib.entryType, source: 'local' };
  }

  /** A minimal CSL-JSON item built from stored fields, never from guesses. */
  function localCsl(record, meta) {
    const item = { id: (meta && meta.citekey) || record.citekey || record.citationKey || 'item', type: 'document', title: record.title };
    const authors = Array.isArray(record.authors) ? record.authors : [];
    if (authors.length) {
      item.author = authors.map((author) => {
        const parts = String(author.name || '').split(/\s+/).filter(Boolean);
        if (parts.length <= 1) return { family: parts[0] || String(author.name || '') };
        return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') };
      });
    }
    if (record.year) item.issued = { 'date-parts': [[Number(record.year)]] };
    if (record.venue) item['container-title'] = record.venue;
    if (record.publisher) item.publisher = record.publisher;
    if (record.doi) item.DOI = record.doi;
    const isbn = record.isbn13 || record.isbn10;
    if (isbn) item.ISBN = isbn;
    if (record.sourceUrl || record.pdfUrl) item.URL = record.sourceUrl || record.pdfUrl;
    return item;
  }

  // --------------------------------- status --------------------------------

  /**
   * Everything the inspector needs for one book, in one round trip.
   *
   * `checked` distinguishes "the sources were asked and had no abstract" from
   * "nobody has resolved this book yet", which is the difference between a fact
   * and an absence.
   */
  function bookState(bookId) {
    const book = store.getBook(Number(bookId));
    if (!book) return null;
    const meta = store.getPublicationMeta(book.id);
    return {
      bookId: book.id,
      meta,
      checked: Boolean(meta),
      availability: meta ? describePdfAvailability(meta) : describePdfAvailability(null),
      availabilityOfFields: meta ? meta.fieldStatus : null,
      citekey: meta ? meta.citekey : null,
      downloaded: Boolean(book.offline_copy_path),
      offlineState: book.offline_state || 'none',
      conflicts: meta ? meta.conflicts || [] : []
    };
  }

  return {
    status,
    setup,
    updateSettings,
    resolveQuery,
    searchTitles,
    schema,
    quelleCache,
    enrichBook,
    resolveForBook,
    saveRecord,
    findPdf,
    downloadForBook,
    cancelDownload,
    cancelAll,
    attachPdf,
    citation,
    bookState,
    describePdfAvailability,
    recordFromMeta,
    normalizeSource,
    detectConflicts,
    similarity,
    remember,
    recall,
    settings: () => settingsStore.read(),
    fields: FIELD_STATUS
  };
}

module.exports = { createQuelleService, createSemaphore, recordFromMeta, slugify, fileSafe, MAX_PARALLEL_INVOCATIONS };
