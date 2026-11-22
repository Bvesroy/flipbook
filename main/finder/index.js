/* ============================================================================
   PDF Finder: the assembled service.

   Everything below this file is a piece — resolvers, sources, downloader, batch,
   library. This file is the seam the rest of the app talks to, and it is the only
   place that decides:

     - where the download directory is by default (Application Support, never
       the app bundle, never the source tree);
     - how a settings save reaches the Keychain versus `library_state`;
     - how a batch's progress becomes one `onProgress` event;
     - how a single-document Download and a batch item share the exact same
       resolve → download → register path, so the two can never disagree about
       what "found" means.

   It is constructed once by main/ipc.js and holds no window references.
   ========================================================================== */

const path = require('node:path');

const {
  DEFAULTS,
  SETTINGS_KEY,
  HISTORY_KEY,
  KEYCHAIN_SERVICE,
  REASONS
} = require('./constants');
const { createCredentialStore } = require('./credentials');
const { createSettingsService } = require('./settings');
const { createDomainLimiter } = require('./ratelimit');
const { createHttpClient } = require('./http');
const { createPipeline } = require('./pipeline');
const { createDownloader } = require('./download');
const { createBatchManager } = require('./batch');
const { createFinderLibrary } = require('./library');
const { describeReason, FinderError } = require('./errors');

/**
 * @param {object} options
 * @param {object} options.store
 * @param {string} [options.userData]
 * @param {object} [options.thumbnails]
 * @param {Function} [options.probeBook]
 * @param {Function} [options.onProgress] - (event) => void
 * @param {Function} [options.onChange]   - (event) => void
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 * @param {Function} [options.fetchImpl]
 * @param {object}   [options.dns]
 * @param {boolean}  [options.useKeychain=true]
 */
function createFinderService(options = {}) {
  const store = options.store;
  if (!store) throw new Error('createFinderService needs a store');

  const userData = options.userData || process.cwd();
  const thumbnails = options.thumbnails || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = options.now || (() => Date.now());
  const emitProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const emitChange = typeof options.onChange === 'function' ? options.onChange : () => {};

  // ------------------------------- plumbing --------------------------------

  function defaultDownloadDir() {
    // User data lives in Application Support. A PDF downloaded by the reader is
    // their document, not a build artifact.
    return path.join(userData, 'Research', 'PDF Finder');
  }

  const credentials = createCredentialStore({
    service: KEYCHAIN_SERVICE,
    enabled: options.useKeychain !== false,
    log
  });

  const settingsService = createSettingsService({
    store,
    credentials,
    defaultDownloadDir: defaultDownloadDir()
  });

  const limiter = createDomainLimiter({
    defaultGapMs: DEFAULTS.domainGapMs,
    log
  });

  const http = createHttpClient({
    fetchImpl: options.fetchImpl,
    dns: options.dns,
    limiter,
    log
  });

  /** The settings + secrets a pipeline run needs, read fresh each time. */
  async function context() {
    const settings = settingsService.load();
    const secrets = await settingsService.secrets();
    if (limiter.setDefaultGap) limiter.setDefaultGap(settings.domainGapMs);
    else if (limiter.configure) limiter.configure({ defaultGapMs: settings.domainGapMs });
    return { settings, secrets };
  }

  const pipeline = createPipeline({ http, limiter, context, log, now });
  const downloader = createDownloader({ http, settings: () => settingsService.load(), log });

  const library = createFinderLibrary({
    store,
    thumbnails,
    probeBook: options.probeBook,
    onChange: (event) => emitChange({ scope: 'finder', ...event }),
    log
  });

  const history = {
    async load() {
      const raw = store.getState(HISTORY_KEY);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        return [];
      }
    },
    async save(rows) {
      store.setState(HISTORY_KEY, JSON.stringify(Array.isArray(rows) ? rows : []));
    }
  };

  const batch = createBatchManager({
    pipeline,
    downloader,
    settings: async () => settingsService.load(),
    getBook: async (bookId) => store.getBook(Number(bookId)),
    getPaper: async (book) => (store.getPaperMeta ? store.getPaperMeta(book.id) : null),
    save: async (book, resolution, download) => {
      const registered = await library.register(book, resolution, download, {
        batchId: batch.status().id,
        startedAt: new Date(now()).toISOString()
      });
      return registered.book;
    },
    history,
    onChange: (summary) => {
      emitProgress({
        scope: 'finder',
        kind: 'batch',
        state: summary.state,
        totals: summary.totals,
        items: summary.items.map((item) => ({
          bookId: item.bookId,
          title: item.title,
          state: item.state,
          reason: item.reason,
          message: item.message,
          provider: item.provider,
          sourceLabel: item.sourceLabel,
          bytes: item.bytes,
          received: item.received,
          total: item.total,
          path: item.path,
          attempts: item.attempts,
          attemptLog: item.attemptLog
        }))
      });
    },
    log,
    now
  });

  // ---------------------------- single document ----------------------------

  /** Resolve one book without downloading anything. */
  async function find(bookId) {
    const book = store.getBook(Number(bookId));
    if (!book) throw new FinderError('That book is not in the library.', { reason: 'not-registered' });
    const result = await batch.findOne(book);
    if (!result.ok) library.recordFailure(book, result, {});
    return result;
  }

  /** Resolve, download and register one book. */
  async function download(bookId, downloadOptions = {}) {
    const book = store.getBook(Number(bookId));
    if (!book) throw new FinderError('That book is not in the library.', { reason: 'not-registered' });
    const settings = settingsService.load();
    const resolution = await batch.findOne(book, { mode: downloadOptions.mode });
    if (!resolution.ok) {
      library.recordFailure(book, resolution, {});
      return {
        ok: false,
        reason: resolution.reason,
        message: resolution.message,
        attempts: resolution.attempts,
        ids: resolution.ids
      };
    }

    const file = await downloader.download({
      url: resolution.result.finalPdfUrl,
      headers: resolution.result.headers || {},
      allowPrivateHost: resolution.result.allowPrivateHost || '',
      destDir: settings.downloadDir,
      title: book.title,
      maxBytes: settings.maxDownloadBytes,
      signal: downloadOptions.signal || null,
      onProgress: (progress) => {
        emitProgress({
          scope: 'finder',
          kind: 'item',
          bookId: book.id,
          received: progress.received,
          total: progress.total || 0
        });
      }
    });

    const registered = await library.register(book, resolution, file, {
      startedAt: new Date(now()).toISOString()
    });

    return {
      ok: true,
      reason: 'ok',
      message: registered.message,
      book: registered.book,
      created: registered.created,
      duplicate: registered.duplicate,
      path: file.path,
      bytes: file.bytes,
      sha256: file.sha256,
      provider: resolution.result.sourceId,
      sourceLabel: resolution.result.label,
      method: resolution.result.method,
      url: resolution.result.finalPdfUrl,
      ids: resolution.ids,
      attempts: resolution.attempts
    };
  }

  // -------------------------------- batches --------------------------------

  /**
   * Import a discovered paper into the library.
   *
   * A discovery result is not a book. This function is the seam that turns one
   * into a real library row by reusing the same pipeline a found PDF goes
   * through: an existing book that already represents the work is reused, a new
   * row is created only when there is none, the resolver is asked for an open
   * copy, and the downloader/registrar do the rest.
   *
   * A direct `pdfUrl` from the source is used as a fallback when the resolver
   * cannot find an open copy. A paper with neither an identifier nor an open URL
   * is refused rather than downloaded from a guessed address.
   *
   * @param {object} paper - a normalised research paper
   * @param {object} [options]
   * @returns {Promise<object>}
   */
  async function importDiscovered(paper, options = {}) {
    if (!paper || !paper.title) {
      throw new FinderError('That record has no title to import.', { reason: 'no-metadata' });
    }
    const ids = {
      title: paper.title,
      doi: paper.doi || null,
      arxivId: paper.arxivId || null,
      year: paper.year || null,
      publisher: paper.publisher || null,
      abstract: paper.abstract || null
    };
    const pdfUrl = /^https?:\/\//i.test(String(paper.pdfUrl || '')) ? paper.pdfUrl : null;
    const landingUrl = /^https?:\/\//i.test(String(paper.landingUrl || '')) ? paper.landingUrl : null;
    if (!ids.doi && !ids.arxivId && !pdfUrl) {
      return { ok: false, reason: 'no-identifier', message: 'This record has no DOI, arXiv id or open PDF to fetch.' };
    }

    const existing = store.findBookByPublication
      ? store.findBookByPublication({ doi: ids.doi, arxivId: ids.arxivId })
      : null;
    let book = existing && existing.book ? existing.book : null;
    const localFile = book
      ? (book.offline_copy_path || (!/^https?:/i.test(String(book.path || '')) ? book.path : null))
      : null;
    if (localFile && fs.existsSync(localFile)) {
      return { ok: true, alreadyInLibrary: true, book, message: 'This paper is already in your library.' };
    }

    if (!book) {
      const folderId = options.folderId == null ? null : Number(options.folderId);
      const bookId = store.addBook({
        title: ids.title,
        author: Array.isArray(paper.authors) ? paper.authors.join(', ') || null : (paper.authors || null),
        path: pdfUrl || landingUrl || (ids.doi ? `https://doi.org/${ids.doi}` : `https://arxiv.org/abs/${ids.arxivId}`),
        pageCount: null,
        sizeBytes: null,
        folderId,
        format: 'pdf'
      });
      store.updateBook(bookId, {
        origin: 'remote',
        source: 'remote',
        remoteUrl: pdfUrl || landingUrl || null,
        remoteProvider: Array.isArray(paper.sources) && paper.sources.length ? paper.sources[0] : 'discovery',
        remoteId: ids.doi || ids.arxivId || null,
        storageStatus: pdfUrl ? 'available' : 'unknown',
        description: paper.abstract || null,
        publisher: ids.publisher || null,
        publishedAt: ids.year ? String(ids.year) : null
      });
      if (store.upsertPublicationMeta) {
        try {
          store.upsertPublicationMeta(bookId, {
            source: 'discovery',
            doi: ids.doi,
            arxivId: ids.arxivId,
            venue: paper.venue || null,
            publisher: ids.publisher,
            year: ids.year,
            abstract: ids.abstract,
            citationCount: paper.citationCount == null ? null : Number(paper.citationCount),
            isOpenAccess: paper.isOpenAccess === true,
            pdfUrl,
            sourceUrl: landingUrl,
            provenance: { source: 'discovery', sources: paper.sources || [] }
          });
        } catch (err) {
          log(`[finder] publication metadata could not be stored: ${err && err.message}`);
        }
      }
      book = store.getBook(bookId);
    }

    let resolution = await batch.findOne(book);
    if (!resolution.ok && pdfUrl) {
      // The resolver could not find an open copy through an identifier, but the
      // source did hand us a URL. Use it, and record that this was a direct
      // fetch rather than pretending the resolver found it.
      resolution = {
        ok: true,
        ids,
        result: {
          sourceId: Array.isArray(paper.sources) && paper.sources.length ? paper.sources[0] : 'discovery',
          label: 'Discovery result',
          method: 'direct',
          finalPdfUrl: pdfUrl,
          headers: {},
          allowPrivateHost: ''
        },
        attempts: [{ provider: 'discovery', reason: 'direct-url' }]
      };
    }
    if (!resolution.ok) {
      library.recordFailure(book, resolution, {});
      return {
        ok: false,
        reason: resolution.reason,
        message: resolution.message || 'No open copy of this paper could be found.',
        bookId: book.id,
        attempts: resolution.attempts
      };
    }

    const settings = settingsService.load();
    const file = await downloader.download({
      url: resolution.result.finalPdfUrl,
      headers: resolution.result.headers || {},
      allowPrivateHost: resolution.result.allowPrivateHost || '',
      destDir: settings.downloadDir,
      title: book.title,
      maxBytes: settings.maxDownloadBytes,
      signal: options.signal || null,
      onProgress: (progress) => {
        emitProgress({
          scope: 'finder',
          kind: 'item',
          bookId: book.id,
          received: progress.received,
          total: progress.total || 0
        });
      }
    });

    const registered = await library.register(book, resolution, file, {
      startedAt: new Date(now()).toISOString()
    });
    return {
      ok: true,
      message: registered.message,
      book: registered.book,
      created: registered.created,
      duplicate: registered.duplicate,
      path: file.path,
      bytes: file.bytes,
      provider: resolution.result.sourceId,
      method: resolution.result.method,
      url: resolution.result.finalPdfUrl
    };
  }

  async function startBatch(bookIds, batchOptions = {}) {
    const wanted = Array.isArray(bookIds) ? bookIds : [];
    const items = wanted
      .map((entry) => (entry && typeof entry === 'object' ? entry : { bookId: entry }))
      .map((entry) => {
        const bookId = Number(entry.bookId != null ? entry.bookId : entry.id);
        const book = Number.isFinite(bookId) ? store.getBook(bookId) : null;
        return book ? { bookId: book.id, title: book.title, book } : null;
      })
      .filter(Boolean);
    if (!items.length) throw new FinderError('Select at least one book first.', { reason: 'unsupported' });
    return batch.start(items, { mode: batchOptions.mode, reason: batchOptions.reason });
  }

  // -------------------------------- settings -------------------------------

  function getSettings() {
    return settingsService.load();
  }

  async function saveSettings(patch) {
    return settingsService.save(patch);
  }

  async function describeSettings() {
    const described = await settingsService.describe();
    const settings = described.settings || settingsService.load();
    return {
      settings: { ...settings, downloadDirIsDefault: settings.downloadDir === defaultDownloadDir() },
      credentials: described.credentials,
      defaults: described.defaults,
      limits: described.limits,
      providers: described.providers,
      reasons: REASONS,
      keychain: credentials.available ? credentials.available() : { available: false, warning: '' },
      running: batch.isRunning(),
      batch: batch.status()
    };
  }

  async function setCredential(name, value) {
    return settingsService.setCredential(name, value);
  }

  async function clearCredential(name) {
    return settingsService.clearCredential(name);
  }

  // --------------------------------- status --------------------------------

  async function status() {
    return {
      batch: batch.status(),
      settings: getSettings(),
      history: await batch.history(),
      keychain: credentials.available ? credentials.available() : { available: false, warning: '' }
    };
  }

  return {
    // settings
    getSettings,
    saveSettings,
    describeSettings,
    setCredential,
    clearCredential,
    defaultDownloadDir,
    // single document
    find,
    download,
    importDiscovered,
    // batch
    startBatch,
    pause: () => batch.pause(),
    resume: () => batch.resume(),
    cancel: () => batch.cancel(),
    retryFailed: (opts) => batch.retryFailed(opts),
    retryAfterAuth: (opts) => batch.retryAfterAuth(opts),
    status,
    batchStatus: () => batch.status(),
    history: () => batch.history(),
    clearHistory: () => batch.clearHistory(),
    isRunning: () => batch.isRunning(),
    // provenance
    provenance: (bookId) => library.historyFor(bookId),
    reasonText: (reason) => describeReason(reason),
    // teardown
    dispose() {
      batch.cancel();
      limiter.reset();
    }
  };
}

module.exports = { createFinderService, SETTINGS_KEY, HISTORY_KEY };
