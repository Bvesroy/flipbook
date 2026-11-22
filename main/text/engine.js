/* ============================================================================
   The text engine.

   One object per process. It owns the answer to "what does this page say, where
   are its words, and how was that established" for every open document, and it
   exposes that answer to the reader's selection layer, the find bar, the
   highlighter and the AI assistant through one API. Nothing else in Flipbook
   parses a PDF for text.

   Design commitments, in the order they constrain the code:

   1. Native first. A page is read from the PDF's own text layer. OCR is bought
      only for a page that the classifier says has no usable text, and only when
      a user action (select, search, highlight) or an explicit index request asks
      for it. Background prefetch never OCRs.

   2. Lazy by page. Opening a book costs a fingerprint, not a page parse. Page 300
      is extracted when page 300 is needed, cached, and never extracted again.

   3. Cached on disk, bounded in RAM. Page records live in an LRU with a byte
      cap; the disk cache is per page so a restart resumes instead of rebuilding.

   4. One record shape. `text` plus `items` plus `lines`, whether the words came
      from the text layer or from an OCR engine. Downstream code never branches on
      provenance except to label it.

   5. Cancellable. Indexing and OCR hold AbortControllers, and cancelling stops
      the work rather than orphaning it.
   ========================================================================== */

const fs = require('node:fs');

const {
  PAGE_KIND, LIMITS, TEXT_ERROR, textError, qualityPreset, DEFAULT_QUALITY
} = require('./contracts');
const { classifyPage, summarizeKinds } = require('./classify');
const {
  buildSelection, wordAt, locateAll, locateText, contextFor, wordsFromPage, paragraphAt, sentenceAt
} = require('./geometry');
const native = require('./native');
const { createTextCache } = require('./cache');
const { createSearchIndex } = require('./search');
const { createOcrEngine } = require('./ocr');
const { createPngRenderer } = require('./render');
const { mergeHybrid } = require('./ocr/merge');
const { createMemoryBudget, LruCache } = require('../memory-budget');
const { fileFingerprint } = require('./fingerprint');

/** Rough byte cost of a page record, used for the RAM bound. Cheap to compute
 *  and within ~20 % of the truth, which is all an eviction heuristic needs. */
function pageBytes(page) {
  if (!page) return 0;
  return 160 + (page.text ? page.text.length * 2 : 0) + (page.items ? page.items.length * 56 : 0)
    + (page.lines ? page.lines.length * 72 : 0);
}

/** A per-document task queue with bounded concurrency and a priority order.
 *  Lower numbers run first: the page the reader is looking at is 0, a page turn
 *  ahead is 2, an index sweep is 8. */
function createQueue({ max }) {
  let running = 0;
  const queue = [];

  function drain() {
    while (running < max && queue.length) {
      const item = queue.shift();
      running += 1;
      Promise.resolve()
        .then(item.task)
        .then(item.resolve, item.reject)
        .finally(() => {
          running -= 1;
          drain();
        });
    }
  }

  return {
    push(task, priority = 5) {
      return new Promise((resolve, reject) => {
        const item = { task, priority, resolve, reject };
        let at = queue.length;
        for (let i = 0; i < queue.length; i++) {
          if (queue[i].priority > priority) { at = i; break; }
        }
        queue.splice(at, 0, item);
        drain();
      });
    },
    get pending() { return queue.length + running; },
    clear(reason = 'cancelled') {
      const items = queue.splice(0, queue.length);
      for (const item of items) {
        const err = new Error(reason);
        err.code = 'aborted';
        item.reject(err);
      }
    }
  };
}

const DOC_LIB = { lib: null };

function createTextEngine({
  userDataPath = null,
  cacheDir = null,
  renderPageToPng = null,
  ocr = null,
  pdfjs = null,
  logger = () => {},
  broadcast = () => {},
  budget = null,
  quality = DEFAULT_QUALITY,
  languages = ['en'],
  pageCacheBytes = LIMITS.pageCacheBytes,
  maxOpenDocuments = LIMITS.maxOpenDocuments,
  platform = process.platform,
  extractConcurrency = LIMITS.extractConcurrency
} = {}) {
  const root = cacheDir || (userDataPath ? `${userDataPath}/text-cache` : null);
  const cache = createTextCache({ cacheDir: root, logger });
  const memoryBudget = budget || createMemoryBudget({ name: 'text' });
  const pageCache = new LruCache({
    name: 'text-pages',
    maxEntries: 512,
    maxBytes: pageCacheBytes,
    sizeOf: pageBytes
  });
  if (memoryBudget && typeof memoryBudget.register === 'function') {
    memoryBudget.register(pageCache);
  }

  const ocrEngine = ocr || (userDataPath
    ? createOcrEngine({ userDataPath, quality, languages, logger, platform })
    : null);
  const docs = new Map(); // bookId -> entry
  let currentQuality = quality;
  let pruned = false;
  const counters = {
    documentsOpened: 0,
    pagesExtracted: 0,
    pagesFromDisk: 0,
    pagesFromMemory: 0,
    ocrPages: 0,
    ocrFailures: 0,
    selections: 0,
    searches: 0,
    searchBuilds: 0,
    extractMs: 0,
    ocrMs: 0,
    searchMs: 0
  };

  function library() {
    if (pdfjs) return pdfjs;
    if (!DOC_LIB.lib) DOC_LIB.lib = native.defaultPdfjs();
    return DOC_LIB.lib;
  }

  function emit(event) {
    try { broadcast('text:progress', event); } catch (err) { /* a listener is not a dependency */ }
  }

  // ------------------------------------------------------------------ docs --

  function entryFor(bookId) {
    const entry = docs.get(bookId);
    if (!entry) {
      throw textError(TEXT_ERROR.DOCUMENT_UNKNOWN, 'That document is not open for text extraction.');
    }
    return entry;
  }

  /**
   * Register a document.
   *
   * @param {Object} opts { bookId, filePath, data, pageCount, title }
   * @returns {Promise<Object>} { bookId, docId, pageCount, cached, summary }
   */
  async function openBook({ bookId, filePath = null, data = null, pageCount = null, title = null } = {}) {
    if (bookId == null) throw textError(TEXT_ERROR.DOCUMENT_UNKNOWN, 'openBook needs a bookId.');
    if (!filePath && !data) {
      throw textError(TEXT_ERROR.DOCUMENT_UNREADABLE, 'There is no local copy of this book to read text from.');
    }
    const previous = docs.get(bookId);
    if (previous) await closeBook(bookId);

    let fingerprint = null;
    try {
      fingerprint = filePath ? await fileFingerprint(filePath) : null;
    } catch (err) {
      throw textError(TEXT_ERROR.DOCUMENT_UNREADABLE, 'That file is no longer readable.', { cause: err && err.message });
    }
    // A data-only document (an import, a benchmark fixture) is keyed by a hash of
    // the bytes so reopening the same bytes reuses the same cache.
    const docId = fingerprint ? fingerprint.docId : require('./fingerprint').bufferFingerprint(data).docId;

    const entry = {
      bookId,
      title,
      filePath,
      data: data ? Buffer.from(data) : null,
      fingerprint,
      docId,
      doc: null,
      opening: null,
      pageCount: Number.isFinite(pageCount) && pageCount > 0 ? pageCount : 0,
      manifest: null,
      pending: new Map(),
      queue: createQueue({ max: extractConcurrency }),
      search: null,
      searchReady: false,
      searchLoading: null,
      indexing: null,
      searchSavedAt: 0,
      indexController: null,
      lastUsed: Date.now(),
      summaryCache: null,
      busy: 0
    };

    let manifest = null;
    if (root) manifest = await cache.loadManifest(docId, fingerprint);
    entry.manifest = manifest || (root ? cache.createManifest(docId, { fingerprint, pageCount: entry.pageCount }) : null);
    if (manifest && manifest.pageCount) entry.pageCount = manifest.pageCount;
    docs.set(bookId, entry);
    counters.documentsOpened += 1;
    // Prune the document cache once per process. Doing it on every open would
    // stat the whole cache directory for each book the reader touches; doing it
    // never is how a 12-document budget becomes 200.
    if (root && !pruned) {
      pruned = true;
      setImmediate(() => {
        cache.prune().catch((err) => logger(`text: cache prune failed: ${err && err.message}`));
      });
    }

    return {
      bookId,
      docId,
      pageCount: entry.pageCount,
      cached: Boolean(manifest),
      cachedPages: manifest ? Object.keys(manifest.pages).length : 0,
      summary: summaryOf(entry)
    };
  }

  async function closeBook(bookId) {
    const entry = docs.get(bookId);
    if (!entry) return false;
    if (entry.indexController) {
      try { entry.indexController.abort(); } catch (err) { /* already aborted */ }
      entry.indexController = null;
    }
    entry.queue.clear('document closed');
    // Drop this document's pages from the LRU so memory follows the open set.
    for (const key of [...pageCache.map.keys()]) {
      if (key.startsWith(`${entry.docId}:`)) pageCache.delete(key);
    }
    if (entry.manifest && root) {
      try { await cache.saveManifest(entry.docId); } catch (err) { /* best effort */ }
    }
    await destroyDoc(entry);
    docs.delete(bookId);
    return true;
  }

  async function destroyDoc(entry) {
    if (!entry.doc) return;
    const doc = entry.doc;
    entry.doc = null;
    try { await doc.destroy(); } catch (err) { /* already gone */ }
  }

  /** Keep at most N pdf.js documents open; the least recently used idle one is
   *  destroyed. A document with work in flight is skipped, not killed. */
  async function enforceOpenLimit(keep) {
    const open = [...docs.values()].filter((d) => d.doc && d !== keep);
    if (open.length + 1 <= maxOpenDocuments) return;
    open.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const candidate of open) {
      if (candidate.queue.pending > 0) continue;
      await destroyDoc(candidate);
      if ([...docs.values()].filter((d) => d.doc).length + 1 <= maxOpenDocuments) break;
    }
  }

  async function ensureDoc(entry) {
    if (entry.doc) return entry.doc;
    if (entry.opening) return entry.opening;
    entry.opening = (async () => {
      await enforceOpenLimit(entry);
      let bytes = entry.data;
      if (!bytes && entry.filePath) {
        try {
          bytes = new Uint8Array(await fs.promises.readFile(entry.filePath));
        } catch (err) {
          throw textError(TEXT_ERROR.DOCUMENT_UNREADABLE, 'That file could not be read.', { cause: err && err.message });
        }
      }
      if (!bytes) throw textError(TEXT_ERROR.DOCUMENT_UNREADABLE, 'There is no document data to parse.');
      const lib = library();
      let doc;
      try {
        doc = await lib.getDocument({
          // pdf.js takes ownership of the buffer in some paths; hand it a copy.
          data: bytes.slice ? bytes.slice() : bytes,
          useWorkerFetch: false,
          isEvalSupported: false,
          disableFontFace: true,
          standardFontDataUrl: native.STANDARD_FONTS_DIR
        }).promise;
      } catch (err) {
        const password = err && (err.name === 'PasswordException' || /password/i.test(err.message || ''));
        throw textError(
          password ? TEXT_ERROR.ENCRYPTED : TEXT_ERROR.CORRUPT,
          password
            ? 'This PDF is password-protected, so its text cannot be read.'
            : 'This PDF could not be parsed.',
          { cause: err && err.message }
        );
      }
      entry.doc = doc;
      entry.lastUsed = Date.now();
      if (!entry.pageCount) entry.pageCount = doc.numPages;
      if (entry.manifest && !entry.manifest.pageCount) {
        entry.manifest.pageCount = entry.pageCount;
        if (root) cache.saveManifest(entry.docId).catch(() => {});
      }
      return doc;
    })();
    try {
      return await entry.opening;
    } finally {
      entry.opening = null;
    }
  }

  // ----------------------------------------------------------- extraction --

  function remember(entry, page) {
    page.__bytes = pageBytes(page);
    pageCache.set(`${entry.docId}:${page.n}`, page);
    return page;
  }

  function normalizeCached(entry, record) {
    if (!record.classify) {
      // A cache written before classification existed, or by a page stored
      // without evidence: classify from the text it has. No image facts are
      // available, so the verdict leans on the text alone.
      const verdict = classifyPage(record, {
        textChars: record.text.replace(/\s/g, '').length,
        itemCount: record.items.length,
        lineCount: record.lines.length,
        imageAnalysis: 'skipped'
      });
      record.kind = record.kind || verdict.kind;
      record.classify = verdict;
    }
    record.src = record.src || (record.ocr ? 'ocr' : 'native');
    record.ocr = record.src === 'ocr';
    return record;
  }

  /** The page raster used for OCR. The host may provide its own (the app hands
   *  over one that shares its canvas stack); otherwise the engine builds one, so
   *  a headless caller does not have to know that OCR needs a renderer at all. */
  let ownedRenderer = null;
  function pageRenderer() {
    if (renderPageToPng) return renderPageToPng;
    if (!ownedRenderer) ownedRenderer = createPngRenderer();
    return ownedRenderer;
  }

  async function renderOcr(entry, pdfjsPage, record, { signal = null, quality: qualityName = null } = {}) {
    if (!ocrEngine) {
      throw textError(TEXT_ERROR.OCR_UNAVAILABLE, 'No OCR engine is configured.');
    }
    const render = pageRenderer();
    if (!render) {
      throw textError(TEXT_ERROR.OCR_UNAVAILABLE, 'This document cannot be rasterised for OCR.');
    }
    const preset = qualityPreset(qualityName || currentQuality);
    const width = record.w || 1;
    const scale = Math.min(preset.maxWidthPx / width, Math.max(1, preset.targetWidthPx / width));
    const started = Date.now();
    const png = await render(pdfjsPage, scale);
    if (!png) throw textError(TEXT_ERROR.OCR_FAILED, 'The page could not be rendered for OCR.');
    const result = await ocrEngine.recognize(png, {
      width: Math.round(width * scale),
      height: Math.round((record.h || 1) * scale),
      quality: preset.name,
      languages,
      signal
    });
    counters.ocrMs += Date.now() - started;
    return result;
  }

  /** Apply OCR to a page record. Scanned pages are replaced; hybrid pages are
   *  merged so native characters are preserved and only the gaps are filled. */
  function applyOcr(record, result) {
    if (!result || !result.text) return record;
    if (record.kind === PAGE_KIND.HYBRID) {
      const merged = mergeHybrid(record, result);
      merged.conf = result.conf || 0;
      merged.ocrEngineUsed = result.engine;
      return merged;
    }
    return {
      ...record,
      text: result.text,
      items: result.items,
      lines: result.lines,
      ocr: true,
      src: 'ocr',
      conf: result.conf || 0,
      ocrEngineUsed: result.engine,
      sections: native.detectSections(result.lines, result.text)
    };
  }

  async function extractPage(entry, n, { priority = 3, signal = null, ocr: ocrMode = 'never', quality: qualityName = null } = {}) {
    const doc = await ensureDoc(entry);
    let pdfjsPage = null;
    const started = Date.now();
    try {
      pdfjsPage = await doc.getPage(n);
    } catch (err) {
      throw textError(TEXT_ERROR.PAGE_OUT_OF_RANGE, `Page ${n} is not in this document.`, { cause: err && err.message });
    }
    try {
      const { record, facts } = await native.extractPageNative(pdfjsPage, n, { lib: library() });
      const verdict = classifyPage(record, facts);
      record.kind = verdict.kind;
      record.classify = verdict;
      counters.pagesExtracted += 1;

      const wantsOcr = ocrMode === 'force'
        || (ocrMode === 'auto' && (verdict.ocrNeeded === true || verdict.ocrNeeded === 'regions'));
      if (wantsOcr && ocrEngine) {
        try {
          const result = await renderOcr(entry, pdfjsPage, record, { signal, quality: qualityName });
          const applied = applyOcr(record, result);
          Object.assign(record, applied);
          counters.ocrPages += 1;
          emit({ bookId: entry.bookId, phase: 'ocr', page: n, pages: entry.pageCount, engine: result.engine });
        } catch (err) {
          if (err && err.code === TEXT_ERROR.OCR_CANCELLED) throw err;
          counters.ocrFailures += 1;
          // Keep the native text (possibly none) and record why OCR did not run
          // rather than silently returning a page that looks empty.
          record.ocrError = (err && err.code) || 'ocr_failed';
          logger(`text: OCR failed on page ${n}: ${err && err.message}`);
        }
      }
      return record;
    } finally {
      counters.extractMs += Date.now() - started;
      try { pdfjsPage.cleanup(); } catch (err) { /* page already released */ }
    }
  }

  /** Whether this request needs OCR that the record does not already carry. */
  function wantsOcr(record, ocrMode) {
    if (!record || ocrMode === 'never') return false;
    if (record.src === 'ocr' || record.ocr) return false;
    if (ocrMode === 'force') return true;
    const kind = record.kind;
    if (kind === PAGE_KIND.SCANNED) return true;
    if (kind === PAGE_KIND.PARTIAL) return true;
    return Boolean(record.classify && record.classify.ocrNeeded);
  }

  /**
   * The one page-access primitive.
   *
   * Order: memory LRU, disk cache, native extraction, OCR (only if asked).
   * Concurrent callers for the same page share one promise, so a drag-select
   * that fires ten times does one extraction.
   */
  async function ensurePage(entry, n, { priority = 3, signal = null, ocr: ocrMode = 'never', quality: qualityName = null } = {}) {
    const number = Math.max(1, Math.floor(Number(n) || 1));
    if (entry.pageCount && number > entry.pageCount) {
      throw textError(TEXT_ERROR.PAGE_OUT_OF_RANGE, `Page ${number} is past the end of this document.`);
    }
    const key = `${entry.docId}:${number}`;
    const hot = pageCache.get(key);
    if (hot) {
      // A warm record satisfies a read, but not a request to OCR a page that was
      // read without it: OCR runs on demand for the page the reader is looking
      // at, even when a native (empty) reading is already cached.
      if (!wantsOcr(hot, ocrMode)) {
        counters.pagesFromMemory += 1;
        return hot;
      }
    } else if (entry.pending.has(number)) {
      return entry.pending.get(number);
    }

    const promise = (async () => {
      if (root) {
        const diskPage = await cache.readPage(entry.docId, number);
        if (diskPage) {
          counters.pagesFromDisk += 1;
          const record = normalizeCached(entry, diskPage);
          // A cached page that was never OCR'd can still be OCR'd on demand.
          if (!wantsOcr(record, ocrMode)) {
            remember(entry, record);
            indexPage(entry, record);
            return record;
          }
        }
      }
      entry.busy += 1;
      try {
        const record = await entry.queue.push(
          () => extractPage(entry, number, { signal, ocr: ocrMode, quality: qualityName }),
          priority
        );
        remember(entry, record);
        if (root) {
          await cache.writePage(entry.docId, record);
          const manifest = entry.manifest;
          if (manifest && root) {
            // Save the manifest every few pages rather than per page: it is a
            // single small file and a 900-page sweep would otherwise rewrite it
            // 900 times.
            const count = Object.keys(manifest.pages).length;
            if (count % 8 === 0) await cache.saveManifest(entry.docId);
          }
        }
        indexPage(entry, record);
        if (number % 24 === 0) {
          emit({ bookId: entry.bookId, phase: 'extract', page: number, pages: entry.pageCount });
        }
        return record;
      } finally {
        entry.busy -= 1;
      }
    })().finally(() => entry.pending.delete(number));

    entry.pending.set(number, promise);
    return promise;
  }

  async function page(bookId, n, { ocr: ocrMode = 'never', quality: qualityName = null, signal = null } = {}) {
    const entry = entryFor(bookId);
    entry.lastUsed = Date.now();
    const record = await ensurePage(entry, n, { ocr: ocrMode, quality: qualityName, signal });
    return shapePage(record);
  }

  /** The record as consumers see it: the cached object is never handed out, so a
   *  caller cannot mutate a cached page by accident. */
  function shapePage(record) {
    const { __bytes, __words, ...rest } = record;
    return {
      ...rest,
      words: wordsFromPage(record).slice(0, 20000).map((w) => ({
        text: w.text, start: w.start, end: w.end, line: w.line, rect: w.rect
      }))
    };
  }

  // --------------------------------------------------------------- search --

  function indexPage(entry, record) {
    if (!entry.search || entry.searchReady) {
      if (entry.search && entry.search.hasPage(record.n)) entry.search.removePage(record.n);
      if (entry.search) entry.search.addPage(record.n, record.text);
      return;
    }
    entry.search.removePage(record.n);
    entry.search.addPage(record.n, record.text);
  }

  function ensureSearchObject(entry) {
    if (!entry.search) entry.search = createSearchIndex({ docId: entry.docId });
    return entry.search;
  }

  /**
   * Build (or resume) the findable-text index for a document.
   *
   * Native text only: a page that is a scan contributes nothing until the user
   * explicitly indexes scans (`indexPages`). That is the difference between a
   * search that is fast on every book and one that silently spends minutes of CPU
   * the first time it sees a scanned paper.
   */
  async function ensureSearchIndex(entry, { signal = null, onProgress = null } = {}) {
    if (entry.searchReady) return entry.search;
    if (entry.searchLoading) return entry.searchLoading;
    entry.searchLoading = (async () => {
      const index = ensureSearchObject(entry);
      if (root) {
        const saved = await cache.readSearch(entry.docId);
        if (saved && saved.pageCount > 0) index.load(saved);
      }
      const pageCount = entry.pageCount || entry.manifest?.pageCount || 0;
      if (!pageCount) {
        await ensureDoc(entry);
      }
      const total = entry.pageCount;
      let added = 0;
      for (let n = 1; n <= total; n++) {
        if (signal && signal.aborted) throw textError(TEXT_ERROR.INDEX_CANCELLED, 'Indexing was cancelled.');
        if (index.hasPage(n)) continue;
        const record = await ensurePage(entry, n, { priority: 8, signal, ocr: 'never' });
        index.addPage(n, record.text || '');
        added += 1;
        if (onProgress && added % 16 === 0) onProgress({ page: n, pages: total });
        if (root && added % 32 === 0) {
          await cache.writeSearch(entry.docId, index.serialize());
        }
      }
      if (root) await cache.writeSearch(entry.docId, index.serialize());
      entry.searchReady = true;
      counters.searchBuilds += 1;
      if (onProgress) onProgress({ page: total, pages: total, done: true });
      return index;
    })();
    try {
      return await entry.searchLoading;
    } finally {
      entry.searchLoading = null;
    }
  }

  /**
   * Index a bounded slice of pages so a first search answers quickly.
   *
   * A reader who types three letters into the find bar should not wait for a
   * 400-page book to be walked. Sixteen pages cover the opening of a document
   * and any page already in the LRU is nearly free; the rest arrives from the
   * background build, and the caller is told the answer is partial.
   */
  async function eagerIndex(entry, { budgetMs = LIMITS.searchBudgetMs, pages = LIMITS.searchEagerPages } = {}) {
    const index = ensureSearchObject(entry);
    const total = entry.pageCount || 0;
    const started = Date.now();
    let done = 0;
    for (let n = 1; n <= total && done < pages; n++) {
      if (index.hasPage(n)) continue;
      if (Date.now() - started > budgetMs) break;
      try {
        const record = await ensurePage(entry, n, { priority: 6, ocr: 'never' });
        index.addPage(n, record.text || '');
      } catch (err) {
        /* A page that cannot be read is not a page that stops the index. */
      }
      done += 1;
    }
    return done;
  }

  /**
   * Search the document.
   *
   * The index returns candidate pages cheaply; every hit is then verified against
   * the page's real text and turned into offsets and boxes. A hit is never
   * reported from the index alone, because the reader is going to land on it.
   */
  async function search(bookId, query, { limit = 50, page: pageScope = null, signal = null } = {}) {
    const entry = entryFor(bookId);
    entry.lastUsed = Date.now();
    const started = Date.now();
    counters.searches += 1;
    let partial = false;
    let index;
    if (entry.searchReady) {
      index = ensureSearchObject(entry);
    } else if (entry.indexing) {
      // A build is already running. Answer from whatever it has published so far
      // rather than starting a second one or blocking on the first.
      index = ensureSearchObject(entry);
      partial = true;
    } else {
      index = ensureSearchObject(entry);
      if (root) {
        const saved = await cache.readSearch(entry.docId);
        if (saved && saved.pageCount > 0) index.load(saved);
      }
      await eagerIndex(entry);
      partial = true;
      const controller = new AbortController();
      entry.indexController = controller;
      entry.indexing = ensureSearchIndex(entry, { signal: controller.signal })
        .catch(() => null)
        .finally(() => {
          entry.indexing = null;
          if (entry.indexController === controller) entry.indexController = null;
        });
    }
    const candidates = index.search(query, { limit: Math.max(12, limit * 3), pageScope });
    const hits = [];
    const seen = new Set();
    for (const candidate of candidates) {
      if (hits.length >= limit) break;
      if (seen.has(candidate.page)) continue;
      seen.add(candidate.page);
      const record = await ensurePage(entry, candidate.page, { ocr: 'never', signal });
      const found = locateAll(record.text, query, { limit: 12 });
      if (!found.length) continue;
      hits.push({
        page: candidate.page,
        kind: record.kind,
        source: record.src,
        count: found.length,
        matches: found.map((m) => {
          const selection = buildSelection(record, m.start, m.end, { mode: 'auto' });
          return selection
            ? {
                start: selection.start,
                end: selection.end,
                text: selection.text,
                rects: selection.rects,
                scrollTarget: selection.scrollTarget,
                context: contextFor(record, selection.start, selection.end, { chars: LIMITS.contextChars })
              }
            : null;
        }).filter(Boolean)
      });
    }
    const scanned = entry.manifest ? countKind(entry, PAGE_KIND.SCANNED) + countKind(entry, PAGE_KIND.PARTIAL) : 0;
    counters.searchMs += Date.now() - started;
    return {
      query,
      hits: hits.reduce((n, h) => n + h.matches.length, 0),
      pages: hits,
      scannedPages: scanned,
      indexedPages: index.pageNumbers().length,
      // True when the index is still filling in. The reader says so instead of
      // implying that "2 matches" is the whole book.
      partial,
      building: Boolean(entry.indexing),
      tookMs: Date.now() - started
    };
  }

  /** Force-OCR specific pages so their text becomes searchable. This is the only
   *  path that spends OCR on pages nobody is looking at, and it is explicit. */
  async function indexPages(bookId, pages, { signal = null, onProgress = null, quality: qualityName = null } = {}) {
    const entry = entryFor(bookId);
    const list = (Array.isArray(pages) ? pages : [])
      .map((n) => Math.max(1, Math.floor(Number(n) || 0)))
      .filter((n) => n > 0)
      .slice(0, LIMITS.maxOcrPagesPerRequest);
    const index = ensureSearchObject(entry);
    let done = 0;
    for (const n of list) {
      if (signal && signal.aborted) throw textError(TEXT_ERROR.OCR_CANCELLED, 'OCR was cancelled.');
      pageCache.delete(`${entry.docId}:${n}`);
      const record = await ensurePage(entry, n, { priority: 2, signal, ocr: 'auto', quality: qualityName });
      index.addPage(n, record.text || '');
      done += 1;
      if (onProgress) onProgress({ page: n, done, pages: list.length });
    }
    if (root) await cache.writeSearch(entry.docId, index.serialize());
    entry.searchReady = entry.searchReady || index.pageNumbers().length > 0;
    return { pages: done, index: index.stats() };
  }

  // ------------------------------------------------------------ selection --

  async function selectionFor(entry, n, start, end, { mode = 'auto', ocr: ocrMode = 'auto', quality: qualityName = null } = {}) {
    let record;
    try {
      record = await ensurePage(entry, n, { ocr: ocrMode, quality: qualityName });
    } catch (err) {
      if (err && err.code === TEXT_ERROR.OCR_UNAVAILABLE) throw err;
      throw err;
    }
    const selection = buildSelection(record, start, end, { mode });
    if (!selection) {
      if (!record.text || !record.text.trim()) {
        throw textError(
          record.kind === PAGE_KIND.SCANNED && ocrMode === 'never' ? TEXT_ERROR.OCR_UNAVAILABLE : TEXT_ERROR.EMPTY_SELECTION,
          record.kind === PAGE_KIND.SCANNED
            ? 'This page is a scan. OCR is needed before its text can be selected.'
            : 'There is no text at that position on this page.'
        );
      }
      throw textError(TEXT_ERROR.EMPTY_SELECTION, 'There is no text at that position on this page.');
    }
    counters.selections += 1;
    return selection;
  }

  async function select(bookId, { page: n, start = 0, end = 0, mode = 'auto', ocr: ocrMode = 'auto', quality: qualityName = null } = {}) {
    const entry = entryFor(bookId);
    return selectionFor(entry, n, start, end, { mode, ocr: ocrMode, quality: qualityName });
  }

  /** Select by point: what a double-click or the start of a drag really means. */
  async function selectAt(bookId, { page: n, x = 0, y = 0, mode = 'word', ocr: ocrMode = 'auto' } = {}) {
    const entry = entryFor(bookId);
    const record = await ensurePage(entry, n, { ocr: ocrMode });
    if (!record.items.length) {
      throw textError(TEXT_ERROR.EMPTY_SELECTION, 'There is no text at that position on this page.');
    }
    const px = Math.max(0, Math.min(1, Number(x) || 0));
    const py = Math.max(0, Math.min(1, Number(y) || 0));
    let best = null;
    for (const it of record.items) {
      const [s, e, ix, iy, iw, ih, dir] = it;
      if (px >= ix && px <= ix + iw && py >= iy && py <= iy + ih) {
        const ratio = dir === 1 ? (py - iy) / (ih || 1) : (px - ix) / (iw || 1);
        const offset = s + Math.round(Math.max(0, Math.min(1, ratio)) * Math.max(0, e - s));
        best = { offset, dist: 0 };
        break;
      }
      // Nearest item by distance, so a click in the margin still lands somewhere
      // sensible instead of throwing.
      const cx = Math.max(ix, Math.min(px, ix + iw));
      const cy = Math.max(iy, Math.min(py, iy + ih));
      const dist = Math.hypot(px - cx, py - cy);
      if (!best || dist < best.dist) best = { offset: s, dist };
    }
    if (!best) throw textError(TEXT_ERROR.EMPTY_SELECTION, 'There is no text at that position on this page.');
    const word = wordAt(record, best.offset);
    const range = word ? { start: word.start, end: word.end } : { start: best.offset, end: best.offset + 1 };
    return selectionFor(entry, n, range.start, range.end, { mode, ocr: ocrMode });
  }

  /** Select a unit around an offset (double-click word, triple-click paragraph). */
  async function selectUnit(bookId, { page: n, offset = 0, unit = 'word', ocr: ocrMode = 'auto' } = {}) {
    const entry = entryFor(bookId);
    const record = await ensurePage(entry, n, { ocr: ocrMode });
    if (unit === 'paragraph') {
      const para = paragraphAt(record, offset);
      if (para) return selectionFor(entry, n, para.start, para.end, { mode: 'char', ocr: ocrMode });
    }
    if (unit === 'sentence') {
      const sentence = sentenceAt(record, offset);
      if (sentence) return selectionFor(entry, n, sentence.start, sentence.end, { mode: 'char', ocr: ocrMode });
    }
    return selectionFor(entry, n, offset, offset + 1, { mode: 'word', ocr: ocrMode });
  }

  /** The selection a quote deserves. Highlights and evidence both start here, so
   *  geometry for the same quote cannot differ between them. */
  async function selectQuote(bookId, { page: n, quote, ocr: ocrMode = 'never' } = {}) {
    const entry = entryFor(bookId);
    const record = await ensurePage(entry, n, { ocr: ocrMode });
    const found = locateText(record.text, quote);
    if (!found) return null;
    return selectionFor(entry, n, found.start, found.end, { mode: 'char', ocr: 'never' });
  }

  async function context(bookId, { page: n, start = 0, end = 0, chars = LIMITS.contextChars } = {}) {
    const entry = entryFor(bookId);
    const record = await ensurePage(entry, n, { ocr: 'auto' });
    return {
      page: n,
      kind: record.kind,
      source: record.src,
      ...contextFor(record, start, end, { chars })
    };
  }

  // ------------------------------------------------------------ prefetch --

  /**
   * Warm the pages around the reader.
   *
   * Native only, always. A prefetch that OCRs is a prefetch that spends seconds
   * of CPU on a page the reader may never look at, which is the exact behaviour
   * this feature exists to avoid.
   */
  async function prefetch(bookId, pages, { current = null } = {}) {
    const entry = entryFor(bookId);
    const list = (Array.isArray(pages) ? pages : [])
      .map((n) => Math.max(1, Math.floor(Number(n) || 0)))
      .filter((n) => n > 0)
      .slice(0, 16);
    const distance = (n) => (current ? Math.abs(n - current) : 0);
    list.sort((a, b) => distance(a) - distance(b));
    const results = [];
    for (const n of list) {
      try {
        const record = await ensurePage(entry, n, { priority: current === n ? 0 : 2 + distance(n), ocr: 'never' });
        results.push({ page: n, kind: record.kind, chars: record.text.length });
      } catch (err) {
        results.push({ page: n, error: (err && err.code) || 'failed' });
      }
    }
    return results;
  }

  // --------------------------------------------------------------- report --

  function countKind(entry, kind) {
    const manifest = entry.manifest;
    if (!manifest) return 0;
    let n = 0;
    for (const key of Object.keys(manifest.pages)) if (manifest.pages[key].k === kind) n += 1;
    return n;
  }

  function summaryOf(entry) {
    const manifest = entry.manifest;
    const kinds = {};
    let cachedPages = 0;
    let ocrPages = 0;
    if (manifest) {
      for (const key of Object.keys(manifest.pages)) {
        const cell = manifest.pages[key];
        const kind = cell.k || 'unknown';
        kinds[kind] = (kinds[kind] || 0) + 1;
        cachedPages += 1;
        if (cell.s === 'ocr') ocrPages += 1;
      }
    }
    return {
      bookId: entry.bookId,
      docId: entry.docId,
      pageCount: entry.pageCount,
      cachedPages,
      kinds,
      ocrPages,
      needsOcr: (kinds[PAGE_KIND.SCANNED] || 0) + (kinds[PAGE_KIND.PARTIAL] || 0),
      nativePages: (kinds[PAGE_KIND.NATIVE] || 0) + (kinds[PAGE_KIND.HYBRID] || 0),
      searchReady: entry.searchReady,
      indexedPages: entry.search ? entry.search.pageNumbers().length : 0
    };
  }

  function summary(bookId) {
    return summaryOf(entryFor(bookId));
  }

  /**
   * Sample a document so the UI can say what it is without reading all of it.
   *
   * Extracts at most `limit` pages, spread evenly (first pages included, because
   * covers and front matter are where scans hide), natively, and reports the mix.
   */
  async function analyze(bookId, { limit = 12, signal = null } = {}) {
    const entry = entryFor(bookId);
    await ensureDoc(entry);
    const total = entry.pageCount;
    const wanted = [];
    const step = Math.max(1, Math.floor(total / Math.max(1, limit)));
    for (let n = 1; n <= total && wanted.length < limit; n += step) wanted.push(n);
    if (total && !wanted.includes(total) && wanted.length < limit) wanted.push(total);
    const pages = [];
    for (const n of wanted) {
      if (signal && signal.aborted) throw textError(TEXT_ERROR.INDEX_CANCELLED, 'Analysis was cancelled.');
      const record = await ensurePage(entry, n, { priority: 4, ocr: 'never', signal });
      pages.push({ page: n, kind: record.kind, chars: record.text.length, src: record.src });
    }
    const summaryOut = summarizeKinds(pages.map((p) => ({ kind: p.kind, text: ' '.repeat(p.chars) })));
    return {
      bookId,
      pageCount: total,
      sampled: pages.length,
      pages,
      kinds: pages.reduce((acc, p) => {
        acc[p.kind] = (acc[p.kind] || 0) + 1;
        return acc;
      }, {}),
      nativeShare: summaryOut.nativeShare,
      needsOcr: pages.filter((p) => p.kind === PAGE_KIND.SCANNED || p.kind === PAGE_KIND.PARTIAL).length,
      cached: summaryOf(entry)
    };
  }

  async function ocrStatus() {
    if (!ocrEngine) return { available: false, engine: null, reason: 'disabled' };
    try {
      const status = await ocrEngine.probe();
      return { ...status, quality: currentQuality, languages, stats: ocrEngine.stats() };
    } catch (err) {
      return { available: false, engine: null, reason: err && err.message, quality: currentQuality };
    }
  }

  function cancel(bookId) {
    const entry = docs.get(bookId);
    if (!entry) return false;
    if (entry.indexController) {
      try { entry.indexController.abort(); } catch (err) { /* already aborted */ }
      entry.indexController = null;
    }
    entry.queue.clear('cancelled');
    return true;
  }

  /** Start a cancellable index build. Returns promptly; progress arrives on
   *  `text:progress`. */
  function buildIndex(bookId, { signal = null } = {}) {
    const entry = entryFor(bookId);
    const controller = new AbortController();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    entry.indexController = controller;
    const run = ensureSearchIndex(entry, {
      signal: controller.signal,
      onProgress: (p) => emit({ bookId, phase: 'index', ...p })
    }).then((index) => {
      emit({ bookId, phase: 'index', done: true, pages: index.pageNumbers().length });
      return { pages: index.pageNumbers().length, ...index.stats() };
    }).finally(() => {
      if (entry.indexController === controller) entry.indexController = null;
    });
    return run;
  }

  /** Clear this document's cache, memory and disk. */
  async function clearCache(bookId) {
    const entry = entryFor(bookId);
    for (const key of [...pageCache.map.keys()]) {
      if (key.startsWith(`${entry.docId}:`)) pageCache.delete(key);
    }
    entry.search = null;
    entry.searchReady = false;
    entry.indexing = null;
    entry.manifest = root ? cache.createManifest(entry.docId, { fingerprint: entry.fingerprint, pageCount: entry.pageCount }) : null;
    if (root) await cache.remove(entry.docId);
    return true;
  }

  function stats() {
    return {
      ...counters,
      quality: currentQuality,
      languages,
      documents: [...docs.values()].map((entry) => ({
        bookId: entry.bookId,
        docId: entry.docId,
        pageCount: entry.pageCount,
        open: Boolean(entry.doc),
        pending: entry.pending.size,
        queued: entry.queue.pending,
        searchReady: entry.searchReady,
        indexedPages: entry.search ? entry.search.pageNumbers().length : 0,
        summary: summaryOf(entry)
      })),
      pageCache: {
        entries: pageCache.size,
        bytes: pageCache.bytes,
        hits: pageCache.hits,
        misses: pageCache.misses,
        evictions: pageCache.evictions,
        maxBytes: pageCache.maxBytes
      },
      ocr: ocrEngine ? ocrEngine.stats() : null,
      memory: memoryBudget && typeof memoryBudget.sample === 'function'
        ? { level: memoryBudget.level, rssMb: Math.round(memoryBudget.rssBytes / (1024 * 1024)) }
        : null
    };
  }

  function setQuality(name) {
    const preset = qualityPreset(name);
    currentQuality = preset.name;
    return currentQuality;
  }

  return {
    // lifecycle
    openBook,
    closeBook,
    clearCache,
    // pages
    page,
    prefetch,
    analyze,
    summary,
    // selection
    select,
    selectAt,
    selectUnit,
    selectQuote,
    context,
    // search
    search,
    indexPages,
    buildIndex,
    indexState: (bookId) => {
      const entry = entryFor(bookId);
      return {
        ready: entry.searchReady,
        pages: entry.search ? entry.search.pageNumbers().length : 0,
        stats: entry.search ? entry.search.stats() : null
      };
    },
    // ocr
    ocrStatus,
    // housekeeping
    cancel,
    setQuality,
    getQuality: () => currentQuality,
    stats,
    // exposed for tests and the benchmark harness
    _internals: { pageCache, counters, cache, docs, classifyPage }
  };
}

module.exports = { createTextEngine, createQueue, pageBytes };
