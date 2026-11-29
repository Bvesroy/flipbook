/* ============================================================================
   Discovery service: the one object the IPC layer talks to.

   It owns five things and delegates the rest:

     - the hub search (`search.js`), which fans out to arXiv and Anna's Archive;
     - the embedded browser (`browse.js`) and the reader (`reader.js`);
     - the assistant (`assistant.js`);
     - the parallel download queue (`queue.js`), with one executor per source;
     - its own tiny settings blob, because concurrency and the browser home page
       are the reader's choice and belong next to the downloads they control.

   Download executors are *wrappers over existing modules*, not new downloaders:
   a paper goes through the finder's `importDiscovered` (which already resolves
   the PDF, writes provenance and registers the book) and a book goes through
   Anna's Archive's own `download` (which already handles the fast-download key,
   mirrors and dedupe). What the queue adds is the thing neither of them had: a
   selection of twenty becomes twenty jobs across N workers, with one progress
   model and one cancel.
   ========================================================================== */

const { PANES, PANE_ALIASES, DEFAULT_SETTINGS, SETTINGS_KEY, HISTORY_KEY, SEARCH_HISTORY_KEY, SAVED_SEARCHES_KEY, DOWNLOAD_LIMITS, SEARCH_LIMITS } = require('./constants');
const { createDownloadQueue } = require('./queue');
const { createHubSearch } = require('./search');
const { createAssistant } = require('./assistant');
const { createReader } = require('./reader');
const { createBrowserHost } = require('./browse');

function clampInt(value, lo, hi, fallback) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function createDiscoveryService({
  store,
  research = null,
  annas = null,
  libgen = null,
  finder = null,
  ai = null,
  broadcast = () => {},
  log = () => {},
  getWindow = () => null,
  fetchImpl = globalThis.fetch,
  WebContentsViewImpl = null,
  now = Date.now,
  researchService = null,
  sourceRegistry = null
} = {}) {
  if (!store || typeof store.getState !== 'function') {
    throw new Error('Discovery needs the store for its settings.');
  }

  // ------------------------------------------------------------- settings --

  function readSettings() {
    let parsed = null;
    try {
      const raw = store.getState(SETTINGS_KEY);
      parsed = raw ? JSON.parse(raw) : null;
    } catch (err) {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS };
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      concurrency: clampInt(parsed.concurrency, DOWNLOAD_LIMITS.minConcurrency, DOWNLOAD_LIMITS.maxConcurrency, DEFAULT_SETTINGS.concurrency),
      autoDownload: parsed.autoDownload === true,
      homePage: typeof parsed.homePage === 'string' && /^https?:\/\//i.test(parsed.homePage) ? parsed.homePage : DEFAULT_SETTINGS.homePage
    };
  }

  function writeSettings(patch = {}) {
    const current = readSettings();
    const next = { ...current };
    if (patch.concurrency !== undefined) next.concurrency = clampInt(patch.concurrency, DOWNLOAD_LIMITS.minConcurrency, DOWNLOAD_LIMITS.maxConcurrency, current.concurrency);
    if (patch.autoDownload !== undefined) next.autoDownload = patch.autoDownload === true;
    if (patch.homePage !== undefined) {
      const value = String(patch.homePage || '').trim();
      next.homePage = /^https?:\/\//i.test(value) ? value.slice(0, 2048) : current.homePage;
    }
    if (patch.assistantDepth !== undefined && ['brief', 'balanced', 'deep'].includes(patch.assistantDepth)) next.assistantDepth = patch.assistantDepth;
    store.setState(SETTINGS_KEY, JSON.stringify(next));
    queue.setConcurrency(next.concurrency);
    broadcast('discovery:settings', next);
    return next;
  }

  // -------------------------------------------------------------- download --

  async function paperExecutor(payload = {}, ctx = {}) {
    if (!finder || typeof finder.importDiscovered !== 'function') {
      throw Object.assign(new Error('The PDF importer is not available.'), { retryable: false });
    }
    const paper = payload.paper && typeof payload.paper === 'object' ? payload.paper : null;
    if (!paper || !paper.title) throw Object.assign(new Error('That result has no title to fetch.'), { retryable: false });
    if (ctx.report) ctx.report({ message: 'Resolving the PDF' });
    const result = await finder.importDiscovered(paper, { folderId: payload.folderId == null ? null : payload.folderId });
    if (result && result.ok === false) {
      const message = result.message || 'That paper could not be fetched.';
      throw Object.assign(new Error(message), { retryable: result.reason === 'download-failed' || result.reason === 'timeout' });
    }
    const bytes = Number(result && result.bytes) || 0;
    if (ctx.report) ctx.report({ bytes, total: bytes, message: result && result.alreadyInLibrary ? 'Already in your library' : 'Saved to the library' });
    return { bookId: result && result.book ? result.book.id : null, path: (result && result.path) || null, bytes, alreadyInLibrary: !!(result && result.alreadyInLibrary) };
  }

  async function bookExecutor(payload = {}, ctx = {}) {
    const md5 = String(payload.md5 || '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(md5)) throw Object.assign(new Error('That record has no valid file identifier.'), { retryable: false });

    const isLibgen = payload.source === 'libgen' || (payload.record && payload.record.source === 'libgen');
    if (isLibgen) {
      const downloadFn = libgen && (typeof libgen.downloadBook === 'function' ? libgen.downloadBook : (typeof libgen.download === 'function' ? libgen.download : null));
      if (!downloadFn) {
        throw Object.assign(new Error('LibGen downloads are not available.'), { retryable: false });
      }
      if (ctx.report) ctx.report({ message: 'Resolving LibGen mirror' });
      const rec = payload.record && typeof payload.record === 'object' ? payload.record : {};
      const result = await downloadFn({ ...rec, md5 });
      if (result && result.ok === false) {
        throw Object.assign(new Error(result.error || result.message || 'LibGen download failed.'), { retryable: true });
      }
      const bytes = Number(result && (result.sizeBytes ?? result.bytes)) || 0;
      if (ctx.report) ctx.report({ bytes, total: bytes, message: result && result.reused ? 'Already downloaded' : 'Saved to the library' });
      return { path: (result && result.path) || null, bytes, bookId: result && result.book ? result.book.id : (result && result.bookId) || null, reused: !!(result && result.reused) };
    }

    if (!annas || typeof annas.download !== 'function') {
      throw Object.assign(new Error('Anna’s Archive downloads are not available.'), { retryable: false });
    }
    if (ctx.report) ctx.report({ message: 'Asking the mirror for a fast server' });
    const result = await annas.download({ md5, record: payload.record || null, pathIndex: payload.pathIndex ?? null, domainIndex: payload.domainIndex ?? null });
    const bytes = Number(result && result.bytes) || 0;
    if (ctx.report) ctx.report({ bytes, total: bytes, message: result && result.reused ? 'Already downloaded' : 'Saved to the library' });
    return { path: (result && result.path) || null, bytes, bookId: result && result.book ? result.book.id : null, reused: !!(result && result.reused) };
  }

  const executors = { paper: paperExecutor, book: bookExecutor };

  const queue = createDownloadQueue({
    executors,
    concurrency: readSettings().concurrency,
    now,
    log,
    onChange: (status) => {
      broadcast('discovery:downloads', { ...status, persisted: false });
      schedulePersist(status);
    }
  });

  let persistTimer = null;
  function schedulePersist(status) {
    if (status && (status.stats.running > 0 || status.stats.queued > 0)) return;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistHistory();
    }, 800);
    if (persistTimer && typeof persistTimer.unref === 'function') persistTimer.unref();
  }

  function persistHistory() {
    try {
      const finished = queue.status().items.filter((i) => i.state === 'done' || i.state === 'failed' || i.state === 'cancelled').slice(-DOWNLOAD_LIMITS.historySize);
      store.setState(HISTORY_KEY, JSON.stringify(finished.map((i) => ({ id: i.id, kind: i.kind, label: i.label, state: i.state, bytes: i.bytes, error: i.error, finishedAt: i.finishedAt }))));
    } catch (err) {
      log(`[discovery] could not persist download history: ${err && err.message}`);
    }
  }

  function history() {
    try {
      const raw = store.getState(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(-DOWNLOAD_LIMITS.historySize) : [];
    } catch (err) {
      return [];
    }
  }

  // ----------------------------------------------------------------- queue --

  /**
   * Turn a selection of normalised cards into jobs.
   *
   * The caller sends the cards it is showing; this decides which downloader
   * applies, so the renderer never invents a job kind or a URL. An item that
   * cannot be downloaded is returned in `skipped` with the reason, rather than
   * silently disappearing from a batch of twelve.
   */
  function download(items, { folderId = null } = {}) {
    const list = Array.isArray(items) ? items.slice(0, 100) : [];
    const jobs = [];
    const skipped = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (item.kind === 'paper') {
        const raw = item.raw && typeof item.raw === 'object' ? item.raw : item;
        // A card always has a title even when the upstream record did not, and a
        // job without one is refused by the importer before it resolves a PDF.
        const paper = { ...raw, title: raw.title || item.title || 'Untitled paper' };
        if (!/^https?:\/\//i.test(String(paper.pdfUrl || '')) && !paper.arxivId && !paper.doi) {
          skipped.push({ id: item.id || null, title: item.title || null, reason: 'This paper has no open PDF to fetch.' });
          continue;
        }
        jobs.push({
          kind: 'paper',
          label: item.title || paper.title || 'Untitled paper',
          detail: 'arXiv',
          url: paper.pdfUrl || null,
          payload: { paper, folderId }
        });
        continue;
      }
      if (item.kind === 'book') {
        const md5 = String(item.md5 || (item.raw && item.raw.md5) || '').toLowerCase();
        if (!/^[a-f0-9]{32}$/.test(md5)) {
          skipped.push({ id: item.id || null, title: item.title || null, reason: 'This record has no file identifier to download.' });
          continue;
        }
        const source = item.source === 'libgen' ? 'libgen' : 'annas';
        jobs.push({
          kind: 'book',
          label: item.title || 'Untitled book',
          detail: source === 'libgen' ? 'LibGen' : "Anna's Archive",
          url: null,
          payload: { md5, source, record: item.raw || item }
        });
        continue;
      }
      skipped.push({ id: item.id || null, title: item.title || null, reason: 'That result type cannot be downloaded.' });
    }
    const ids = jobs.length ? queue.add(jobs) : [];
    return { ids, queued: ids.length, skipped };
  }

  // ---------------------------------------------------------------- browse --

  const browser = createBrowserHost({ WebContentsViewImpl, getWindow, broadcast, log });

  // ---------------------------------------------------------------- search --

  const hub = createHubSearch({
    research,
    annas,
    libgen,
    researchService,
    sourceRegistry,
    store,
    broadcast,
    log
  });

  // Search History
  function getSearchHistory() {
    try {
      const raw = store.getState(SEARCH_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 50) : [];
    } catch (_) {
      return [];
    }
  }

  function addSearchHistory(entry) {
    if (!entry || !entry.query) return null;
    const list = getSearchHistory().filter((item) => (typeof item === 'string' ? item : item.query) !== entry.query);
    const newEntry = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      query: entry.query,
      filters: entry.filters || null,
      total: entry.total || 0,
      timestamp: Date.now()
    };
    list.unshift(newEntry);
    try {
      store.setState(SEARCH_HISTORY_KEY, JSON.stringify(list.slice(0, 50)));
    } catch (err) {
      log(`[discovery] failed to write search history: ${err.message}`);
    }
    return newEntry;
  }

  function clearSearchHistory() {
    try {
      store.setState(SEARCH_HISTORY_KEY, JSON.stringify([]));
    } catch (_) {}
    return [];
  }

  function deleteSearchHistory(id) {
    const list = getSearchHistory().filter((item) => item.id !== id && item.query !== id);
    try {
      store.setState(SEARCH_HISTORY_KEY, JSON.stringify(list));
    } catch (_) {}
    return list;
  }

  // Saved Searches
  function getSavedSearches() {
    try {
      const raw = store.getState(SAVED_SEARCHES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveSearch(entry) {
    if (!entry || !entry.query) return null;
    const list = getSavedSearches().filter((s) => s.id !== entry.id);
    const savedItem = {
      id: entry.id || `saved-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: entry.name || entry.query,
      query: entry.query,
      filters: entry.filters || null,
      sort: entry.sort || 'relevance',
      savedAt: Date.now()
    };
    list.unshift(savedItem);
    try {
      store.setState(SAVED_SEARCHES_KEY, JSON.stringify(list.slice(0, 50)));
    } catch (_) {}
    return savedItem;
  }

  function deleteSavedSearch(id) {
    const list = getSavedSearches().filter((s) => s.id !== id);
    try {
      store.setState(SAVED_SEARCHES_KEY, JSON.stringify(list));
    } catch (_) {}
    return list;
  }

  async function executeSearch(params) {
    const res = await hub.search(params);
    if (res && res.query && res.total > 0) {
      addSearchHistory({ query: res.query, filters: params.filters, total: res.total });
    }
    return res;
  }

  const assistant = createAssistant({ providers: ai && ai.providers ? ai.providers : null, log, broadcast });

  const reader = createReader({ fetchImpl, log });

  // ------------------------------------------------------------------ api --

  async function overview() {
    const settings = readSettings();
    const status = await assistant.status();
    const downloads = queue.status();

    // Collect sources from registry if available
    let allSources = [
      { id: 'arxiv', label: 'arXiv', available: Boolean(research), note: 'Preprints and open PDFs' },
      { id: 'annas', label: 'Anna’s Archive', available: Boolean(annas), note: 'Books, papers and magazines' },
      { id: 'libgen', label: 'LibGen', available: Boolean(libgen), note: 'Direct book search & import' },
      { id: 'web', label: 'Web', available: browser.available(), note: 'The open web, in a hardened browser' }
    ];

    if (researchService && researchService.sources && typeof researchService.sources.list === 'function') {
      try {
        const resList = await researchService.sources.list();
        const existingIds = new Set(allSources.map((s) => s.id));
        for (const s of resList) {
          if (!existingIds.has(s.id)) {
            allSources.push({
              id: s.id,
              label: s.label,
              available: s.ready,
              enabled: s.enabled,
              note: s.note,
              capabilities: s.capabilities
            });
          }
        }
      } catch (_) {}
    }

    return {
      panes: PANES.slice(),
      settings,
      limits: { concurrency: DOWNLOAD_LIMITS, search: SEARCH_LIMITS },
      sources: allSources,
      assistant: status,
      downloads: { stats: downloads.stats, recent: downloads.items.filter((i) => i.state !== 'queued').slice(-12) },
      history: history(),
      searchHistory: getSearchHistory().slice(0, 10),
      savedSearches: getSavedSearches(),
      browse: browser.state(),
      concurrency: queue.concurrency()
    };
  }

  function paneOf(value) {
    const key = String(value || '').toLowerCase();
    if (PANES.includes(key)) return key;
    if (PANE_ALIASES[key]) return PANE_ALIASES[key];
    return 'search';
  }

  return {
    // hub
    overview,
    paneOf,
    search: executeSearch,
    cancelSearch: (id) => hub.cancelSearch(id),
    suggestions: (q) => hub.getQueryIntelligence(q, getSearchHistory()),
    searchHistory: getSearchHistory,
    getSearchHistory,
    addSearchHistory,
    clearSearchHistory,
    deleteSearchHistory,
    savedSearches: getSavedSearches,
    getSavedSearches,
    saveSearch,
    deleteSavedSearch,
    papers: (params) => hub.papers(params),
    books: (params) => hub.books(params),
    normalize: { paper: hub.normalizePaper, book: hub.normalizeBook },

    // downloads
    download,
    downloads: () => queue.status(),
    downloadStats: () => queue.stats(),
    cancelDownload: (id) => queue.cancel(id),
    cancelAllDownloads: () => queue.cancelAll(),
    retryFailedDownloads: () => queue.retryFailed(),
    clearDownloads: () => {
      const result = queue.clearFinished();
      persistHistory();
      return result;
    },
    pauseDownloads: () => queue.pause(),
    resumeDownloads: () => queue.resume(),
    setConcurrency: (n) => writeSettings({ concurrency: n }).concurrency,

    // browse + read
    browse: {
      state: () => browser.state(),
      navigate: (url) => browser.navigate(url),
      setBounds: (rect) => browser.setBounds(rect),
      show: () => browser.show(),
      hide: () => browser.hide(),
      back: () => browser.back(),
      forward: () => browser.forward(),
      reload: () => browser.reload(),
      stop: () => browser.stop(),
      capture: () => browser.capture(),
      close: () => browser.close(),
      resolve: (input) => browser.resolveAddress(input)
    },
    read: (url) => reader.read(url),

    // assistant
    assistant: {
      status: () => assistant.status(),
      ask: (params) => assistant.ask(params),
      cancel: (id) => assistant.cancel(id)
    },

    // settings
    getSettings: readSettings,
    updateSettings: writeSettings,

    dispose() {
      queue.dispose();
      browser.close();
    },

    _internals: { queue, hub, browser, reader, assistant, executors, readSettings, history }
  };
}

module.exports = { createDiscoveryService };
