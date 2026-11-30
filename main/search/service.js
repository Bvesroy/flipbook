/* ============================================================================
   main/search/service.js — Background indexing service.

   Owns the lifecycle the engine and the UI must not care about:

     * discovery — what in Flipbook is indexable right now (books, notes,
       annotations, highlights, folders, journals), including cloud rows that
       have no local bytes;
     * the queue — bounded concurrency, cancellation, progress, crash recovery;
     * change detection — mtime/size first, content hash second, filesystem
       watchers third, so a search never triggers a rescan;
     * maintenance — integrity checks, full rebuilds, pruning of documents
       Flipbook no longer knows about.

   The service never touches the reader's tables and never blocks the UI thread:
   extraction is async, writes are synchronous but short, and the whole pass runs
   on the main process's event loop between frames.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const { createIndexManager, collectAcademySources } = require('./indexer');
const { createSearchEngine } = require('./engine');
const { extractDocument, fileSignature, normaliseFormat } = require('./extract');
const { CONCEPTS } = require('./semantic');
const { DEFAULT_WEIGHTS } = require('./rank');

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_MAX_PAGES = 4000;

/** Hash of the extracted text, which is what we actually indexed. */
function textHash(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 20);
}

function safeRead(filePath, max = 2048) {
  try {
    return fs.readFileSync(filePath, 'utf8').slice(0, max);
  } catch (_) {
    return '';
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store        Flipbook's store (books, folders, tags, notes)
 * @param {object} [deps.text]      the reader's text engine, for page text + OCR
 * @param {object} [deps.journals]  the journal store, when present
 * @param {(event:string, payload:object)=>void} [deps.emit]
 */
function createSearchService({ store, text = null, journals = null, emit = () => {}, log = () => {}, concurrency = DEFAULT_CONCURRENCY } = {}) {
  const db = store.getDb();
  const manager = createIndexManager({ db, log });
  const engine = createSearchEngine({ db, indexManager: manager, log });

  // The text engine is built later in the main process than this service, so it
  // arrives as a getter. Resolving it per call also keeps the service usable in
  // tests, where there is no text engine at all: OCR and page text then simply
  // report themselves unavailable instead of throwing.
  const textEngine = () => (typeof text === 'function' ? text() : text);
  const journalStore = () => (typeof journals === 'function' ? journals() : journals);

  let weights = { ...DEFAULT_WEIGHTS };
  try {
    const saved = manager.setting('ranking.weights', null);
    if (saved && typeof saved === 'object') weights = { ...weights, ...saved };
  } catch (_) { /* first run */ }

  const ocrSettings = Object.assign({ pdf: true, images: true }, manager.setting('indexing.ocr', {}));

  // ---- crash recovery ----------------------------------------------------
  const recovered = db
    .prepare("UPDATE sx_status SET status='pending', reason='recovered after restart' WHERE status='indexing'")
    .run().changes;
  if (recovered) log(`[search] recovered ${recovered} interrupted indexing jobs`);

  // ---- discovery ---------------------------------------------------------

  function folderPathOf(folderId) {
    if (folderId == null) return { name: '', path: '' };
    try {
      const trail = store.folderTrail(folderId) || [];
      return {
        name: trail.length ? trail[trail.length - 1].name || '' : '',
        path: trail.map((f) => f.name).filter(Boolean).join(' / ')
      };
    } catch (_) {
      return { name: '', path: '' };
    }
  }

  function bookSource(book) {
    const folder = folderPathOf(book.folder_id);
    let tags = [];
    let categories = [];
    try { tags = (store.listBookTags(book.id) || []).map((t) => t.name); } catch (_) { tags = []; }
    try {
      categories = (store.getBookCategories(book.id) || []).map((c) => {
        const trail = store.getCategoryPath(c.id) || [];
        return trail.map((n) => n.name).join(' > ');
      });
    } catch (_) { categories = []; }

    let paper = null;
    let publication = null;
    try { paper = store.getPaperMeta(book.id); } catch (_) { paper = null; }
    try { publication = store.getPublicationMeta(book.id); } catch (_) { publication = null; }

    const format = normaliseFormat(book.format, book.path);
    const exists = book.path ? fs.existsSync(book.path) : false;
    const availability = exists ? 'local' : (book.offline_state === 'available' || book.origin === 'cloud' ? 'cloud' : 'missing');

    const metaText = [
      book.publisher, book.subject, book.description, book.genre,
      paper ? paper.abstract : '', paper ? (paper.categories || []).join(' ') : '',
      publication ? publication.venue : '', publication ? publication.publisher : '',
      publication ? (publication.subjects || []).join(' ') : ''
    ].filter(Boolean).join('\n');

    return {
      doc_id: `book:${book.id}`,
      kind: 'book',
      book_id: book.id,
      path: book.path || null,
      title: book.title || '',
      filename: book.path ? path.basename(book.path) : '',
      author: book.author || (publication && publication.authors ? publication.authors : '') || '',
      folder: folder.name,
      folder_path: folder.path,
      format,
      availability,
      pages: Number(book.page_count) || 0,
      modified_at: book.modified_at || publication?.updatedAt || null,
      extra: {
        tags,
        categories,
        categoryPath: categories.join(' | '),
        subject: book.subject || null,
        publisher: book.publisher || null,
        genre: book.genre || null,
        abstract: (paper && paper.abstract) || book.description || '',
        metaText,
        coverPath: book.cover_path || null,
        favorite: Boolean(book.is_favorite),
        lastPage: Number(book.last_page) || 0,
        openCount: Number(book.open_count || 0),
        year: (paper && paper.published) || (publication && publication.year) || null,
        doi: (paper && paper.doi) || (publication && publication.doi) || null,
        arxivId: (paper && paper.arxiv_id) || null,
        readingStatus: book.shelf || (Number(book.last_page) > 0 ? 'reading' : 'unread'),
        createdAt: book.created_at || null,
        headings: ''
      },
      // OCR hooks are per-book because the text engine is document-scoped.
      _ocrPage: async (pageNumber) => {
        const text = textEngine();
        if (!text || !ocrSettings.pdf) return null;
        try {
          if (typeof text.openBook === 'function') {
            await text.openBook({ bookId: book.id, filePath: book.path, pageCount: book.page_count || 0, title: book.title });
          }
          const record = await text.page(book.id, pageNumber, { ocr: 'always' });
          return record && record.text ? record.text : null;
        } catch (_) {
          return null;
        }
      }
    };
  }

  function noteSource(row) {
    let book = null;
    try { book = store.getBook(row.book_id); } catch (_) { book = null; }
    return {
      doc_id: `note:${row.id}`,
      kind: 'note',
      book_id: row.book_id,
      title: book ? `Note in “${book.title}”${row.page ? ` · p.${row.page}` : ''}` : `Note ${row.id}`,
      author: book ? book.author || '' : '',
      folder: folderPathOf(book ? book.folder_id : null).name,
      folder_path: folderPathOf(book ? book.folder_id : null).path,
      format: 'note',
      availability: 'local',
      pages: row.page ? 1 : 0,
      modified_at: row.created_at || null,
      text: row.content || '',
      page: row.page || null,
      extra: { tags: [], categories: [], abstract: '', metaText: '', coverPath: book ? book.cover_path : null, createdAt: row.created_at }
    };
  }

  function annotationSource(row) {
    let payload = {};
    try { payload = row.data_json ? JSON.parse(row.data_json) : {}; } catch (_) { payload = {}; }
    const body = [
      payload.text, payload.quote, payload.note, payload.comment, payload.label,
      payload.content, payload.handwriting && payload.handwriting.text
    ].filter(Boolean).join('\n');
    if (!body.trim()) return null;
    let book = null;
    try { book = store.getBook(row.book_id); } catch (_) { book = null; }
    return {
      doc_id: `annotation:${row.id}`,
      kind: row.type === 'highlight' ? 'highlight' : 'annotation',
      book_id: row.book_id,
      title: book ? `${row.type === 'highlight' ? 'Highlight' : 'Annotation'} in “${book.title}”${row.page ? ` · p.${row.page}` : ''}` : `Annotation ${row.id}`,
      author: book ? book.author || '' : '',
      folder: folderPathOf(book ? book.folder_id : null).name,
      folder_path: folderPathOf(book ? book.folder_id : null).path,
      format: 'annotation',
      availability: 'local',
      pages: row.page ? 1 : 0,
      modified_at: row.created_at || null,
      text: body,
      page: row.page || null,
      extra: { tags: [], categories: [], abstract: '', coverPath: book ? book.cover_path : null, createdAt: row.created_at, annotationType: row.type }
    };
  }

  function folderSource(row) {
    const trail = folderPathOf(row.id);
    return {
      doc_id: `folder:${row.id}`,
      kind: 'folder',
      title: row.name || '',
      folder: trail.name,
      folder_path: trail.path,
      path: row.path || null,
      format: 'folder',
      availability: 'local',
      pages: 0,
      modified_at: row.added_at || null,
      text: [row.name, row.path, row.bookmark, row.provider].filter(Boolean).join('\n'),
      extra: { tags: [], categories: [], abstract: '', kind: row.kind || 'collection' }
    };
  }

  function journalSource(journal) {
    const pages = Array.isArray(journal.pages) ? journal.pages : [];
    const text = pages
      .map((page) => {
        const bits = [];
        if (page.text) bits.push(page.text);
        if (Array.isArray(page.blocks)) {
          for (const block of page.blocks) if (block && block.text) bits.push(block.text);
        }
        return bits.join('\n');
      })
      .filter(Boolean)
      .join('\n\n');
    if (!text.trim()) return null;
    return {
      doc_id: `journal:${journal.id}`,
      kind: 'journal',
      title: journal.title || 'Journal',
      format: 'journal',
      availability: 'local',
      pages: pages.length,
      modified_at: journal.updatedAt || journal.updated_at || null,
      text,
      extra: { tags: journal.tags || [], categories: [], abstract: '', createdAt: journal.createdAt || null }
    };
  }

  /** Everything indexable, as source descriptors. */
  function collectSources() {
    const sources = [];
    let books = [];
    try { books = store.listAll() || []; } catch (_) { books = []; }
    for (const book of books) sources.push(bookSource(book));

    try {
      const notes = db.prepare('SELECT * FROM notes').all();
      for (const note of notes) sources.push(noteSource(note));
    } catch (_) { /* table absent on very old databases */ }

    try {
      const annotations = db.prepare('SELECT * FROM annotations').all();
      for (const row of annotations) {
        const source = annotationSource(row);
        if (source) sources.push(source);
      }
    } catch (_) { /* optional */ }

    try {
      const folders = db.prepare('SELECT * FROM folders').all();
      for (const folder of folders) sources.push(folderSource(folder));
    } catch (_) { /* optional */ }

    const journalSource_ = journalStore();
    if (journalSource_ && typeof journalSource_.list === 'function') {
      try {
        for (const journal of journalSource_.list({ limit: 5000 }) || []) {
          const source = journalSource(journal);
          if (source) sources.push(source);
        }
      } catch (_) { /* journals are optional */ }
    }

    try {
      for (const academySrc of collectAcademySources(db)) {
        sources.push(academySrc);
      }
    } catch (_) { /* academy tables are optional */ }

    return sources;
  }

  // ---- single-document indexing ------------------------------------------

  async function indexSource(source, { signal = null, maxPages = DEFAULT_MAX_PAGES, maxChars = null, force = false } = {}) {
    const docId = source.doc_id;
    const signature = source.path ? fileSignature(source.path) : { mtime: null, size: null };
    const existing = manager.get(docId);

    if (!force && existing) {
      const unchanged = source.path
        ? (signature.mtime != null && existing.mtime != null && Math.abs(existing.mtime - signature.mtime) < 1 && (existing.size == null || signature.size === existing.size))
        : (existing.modified_at && source.modified_at && existing.modified_at === source.modified_at);
      if (unchanged && existing.chunk_count > 0) {
        return { docId, skipped: true, reason: 'unchanged', chunks: existing.chunk_count };
      }
    }

    manager.setStatus(docId, 'indexing');

    let extraction;
    try {
      extraction = await extractDocument(
        {
          path: source.path || null,
          format: source.format,
          kind: source.kind,
          text: source.text,
          page: source.page,
          title: source.title,
          author: source.author,
          availability: source.availability,
          ocrPage: source._ocrPage || null,
          ocrText: ocrSettings.images ? ocrImage : null
        },
        { maxPages, maxChars: maxChars || undefined }
      );
    } catch (err) {
      manager.setStatus(docId, 'failed', { error: err.message });
      return { docId, failed: true, error: err.message };
    }

    if (extraction.unavailable && !extraction.chunks.length) {
      // A cloud row with no local bytes, or a format we cannot read. Recorded so
      // the diagnostics panel can say *why* the document is not searchable.
      manager.setStatus(docId, 'skipped', { reason: extraction.unavailable });
      const record = {
        ...source,
        mtime: signature.mtime,
        size: signature.size,
        content_hash: '',
        pages: source.pages || 0,
        chars: 0
      };
      // Keep the metadata searchable even without content: a cloud book's title
      // and tags are still worth finding.
      manager.save(stripTransient(record), [{
        page: null,
        ord: 0,
        kind: 'meta',
        text: [source.title, source.author, source.folder_path, (source.extra?.tags || []).join(' '), source.extra?.abstract].filter(Boolean).join('\n')
      }].filter((c) => c.text.trim()));
      return { docId, skipped: true, reason: extraction.unavailable, chunks: 0 };
    }

    const chunks = extraction.chunks || [];
    const record = {
      ...stripTransient(source),
      pages: extraction.pages || source.pages || 0,
      mtime: signature.mtime,
      size: signature.size,
      content_hash: textHash(chunks.map((c) => c.text).join('\n')),
      chars: extraction.chars,
      extra: {
        ...(source.extra || {}),
        headings: extraction.headings || '',
        abstract: (source.extra && source.extra.abstract) || (extraction.meta && extraction.meta.abstract) || '',
        scanned: Boolean(extraction.meta && extraction.meta.scanned),
        ocrPages: chunks.filter((c) => c.kind === 'ocr').length
      }
    };
    if (extraction.title && !record.title) record.title = extraction.title;
    if (extraction.author && !record.author) record.author = extraction.author;

    const saved = manager.save(record, chunks);
    emit('search:indexed', { docId, kind: source.kind, chunks: saved.chunks });
    return { docId, chunks: saved.chunks, terms: saved.terms, pages: record.pages };
  }

  function stripTransient(source) {
    const { _ocrPage, ...rest } = source;
    return rest;
  }

  // ---- queue --------------------------------------------------------------

  let running = 0;
  let cancelled = false;
  const queue = [];
  const listeners = new Set();

  function enqueue(job) {
    queue.push(job);
    drain();
  }

  function drain() {
    if (cancelled) return;
    while (running < concurrency && queue.length) {
      const job = queue.shift();
      running += 1;
      Promise.resolve()
        .then(job)
        .catch((err) => log(`[search] job failed: ${err.message}`))
        .finally(() => {
          running -= 1;
          drain();
        });
    }
  }

  /**
   * Index everything, or everything that is stale.
   *
   * @param {object} options
   * @param {boolean} [options.force]     re-extract even when the file is unchanged
   * @param {number}  [options.maxPages]
   * @param {(p:object)=>void} [options.progress]
   */
  async function indexAll({ force = false, maxPages = DEFAULT_MAX_PAGES, progress = () => {}, signal = null } = {}) {
    const sources = collectSources();
    const total = sources.length;
    let done = 0;
    let indexed = 0;
    let skipped = 0;
    const failed = [];

    cancelled = false;
    const workers = [];
    let cursor = 0;

    const next = () => {
      const index = cursor;
      cursor += 1;
      return index < total ? index : null;
    };

    const worker = async () => {
      for (;;) {
        if ((signal && signal.aborted) || cancelled) return;
        const index = next();
        if (index == null) return;
        const source = sources[index];
        try {
          const result = await indexSource(source, { force, maxPages, signal });
          if (result.failed) failed.push({ docId: source.doc_id, error: result.error });
          else if (result.skipped) skipped += 1;
          else indexed += 1;
        } catch (err) {
          failed.push({ docId: source.doc_id, error: err.message });
        }
        done += 1;
        const payload = {
          total,
          done,
          indexed,
          skipped,
          failed: failed.length,
          current: source.title || source.doc_id,
          progress: Math.round((done / Math.max(1, total)) * 100)
        };
        progress(payload);
        emit('search:indexProgress', payload);
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    for (let i = 0; i < concurrency; i += 1) workers.push(worker());
    await Promise.all(workers);

    // Documents Flipbook no longer knows about must not linger in the index.
    const known = new Set(collectSources().map((s) => s.doc_id));
    const pruned = manager.pruneUnknown(known);
    engine.refreshCounts();

    return { total, indexed, skipped, failed, pruned: pruned.removed };
  }

  function cancelIndexing() {
    cancelled = true;
    queue.length = 0;
  }

  async function indexDoc(docId, options = {}) {
    const source = collectSources().find((s) => s.doc_id === String(docId));
    if (!source) {
      manager.remove(String(docId));
      return { docId, removed: true };
    }
    return indexSource(source, options);
  }

  function removeDoc(docId) {
    return manager.remove(String(docId));
  }

  /** Re-index every document that mentions this book (notes, annotations). */
  async function reindexForBook(bookId, options = {}) {
    const id = Number(bookId);
    const sources = collectSources().filter((s) => Number(s.book_id) === id);
    const results = [];
    for (const source of sources) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await indexSource(source, options));
    }
    return results;
  }

  // ---- change detection ---------------------------------------------------

  const watchers = [];
  let watchTimer = null;

  function startWatching() {
    if (watchers.length) return { watching: watchers.length };
    let folders = [];
    try { folders = store.listFolders() || []; } catch (_) { folders = []; }
    const paths = new Set();
    for (const folder of folders) {
      if (!folder.path) continue;
      try {
        if (fs.statSync(folder.path).isDirectory()) paths.add(folder.path);
      } catch (_) { /* a cloud folder link with no local bytes */ }
    }
    for (const dir of paths) {
      try {
        const watcher = fs.watch(dir, { recursive: true, persistent: false }, () => {
          if (watchTimer) return;
          watchTimer = setTimeout(() => {
            watchTimer = null;
            const stale = manager.staleDocuments({ limit: 200 });
            for (const entry of stale) {
              if (entry.reason === 'missing') manager.remove(entry.docId);
              else enqueue(() => indexDoc(entry.docId));
            }
            if (stale.length) emit('search:stale', { count: stale.length });
          }, 1500);
        });
        watchers.push(watcher);
      } catch (err) {
        log(`[search] cannot watch ${dir}: ${err.message}`);
      }
    }
    return { watching: watchers.length };
  }

  function stopWatching() {
    for (const watcher of watchers) {
      try { watcher.close(); } catch (_) { /* already gone */ }
    }
    watchers.length = 0;
    return { watching: 0 };
  }

  function scanForChanges() {
    const stale = manager.staleDocuments({ limit: 500 });
    return { stale: stale.length, entries: stale.slice(0, 50) };
  }

  // ---- public surface -----------------------------------------------------

  function search(rawQuery, filters = {}, options = {}) {
    const result = engine.search(rawQuery, filters, { ...options, weights });
    if (String(rawQuery || '').trim().length >= 2 && result.total > 0) {
      try { manager.recordSearch(rawQuery, result.total, result.tookMs); } catch (_) { /* history is best effort */ }
    }
    return result;
  }

  function diagnostics() {
    const coverage = manager.coverage();
    const integrity = manager.integrity({ deep: false });
    let dbBytes = 0;
    try {
      const row = db.prepare("SELECT SUM(pgsize) AS n FROM dbstat WHERE name LIKE 'sx_%'").get();
      dbBytes = row && row.n ? Number(row.n) : 0;
    } catch (_) {
      try {
        dbBytes = Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }));
      } catch (_) { dbBytes = 0; }
    }
    return {
      coverage,
      integrity,
      weights,
      ocr: ocrSettings,
      concurrency,
      concepts: CONCEPTS.length,
      supportedFormats: require('./extract').SUPPORTED_FORMATS,
      databaseBytes: dbBytes,
      indexReady: coverage.documents > 0,
      watching: watchers.length
    };
  }

  function rebuild({ progress = () => {} } = {}) {
    manager.reset();
    engine.refreshCounts();
    return indexAll({ force: true, progress });
  }

  function setWeights(patch = {}) {
    weights = { ...weights, ...patch };
    manager.setSetting('ranking.weights', weights);
    return weights;
  }

  function setOcr(patch = {}) {
    Object.assign(ocrSettings, patch);
    manager.setSetting('indexing.ocr', ocrSettings);
    return ocrSettings;
  }

  return {
    db,
    manager,
    engine,
    search,
    suggest: (prefix, options) => engine.suggest(prefix, options),
    related: (docIds, options) => engine.related(docIds, options),
    // The UI wants the words, newest first. The stored rows also carry hit
    // counts and timestamps for diagnostics, and `historyRows` keeps those.
    history: (limit) => manager.history(limit).map((row) => (typeof row === 'string' ? row : row.query)),
    historyRows: (limit) => manager.history(limit),
    clearHistory: () => manager.clearHistory(),
    collectSources,
    indexSource,
    indexAll,
    indexDoc,
    removeDoc,
    reindexForBook,
    cancelIndexing,
    startWatching,
    stopWatching,
    scanForChanges,
    diagnostics,
    rebuild,
    integrity: (options) => manager.integrity(options),
    coverage: () => manager.coverage(),
    setWeights,
    setOcr,
    getWeights: () => ({ ...weights }),
    get indexing() { return running > 0 || queue.length > 0; }
  };
}

/* ------------------------------------------------------------------------- */
/* Image OCR                                                                  */
/* ------------------------------------------------------------------------- */

const OCR_BINS = ['/opt/homebrew/bin/tesseract', '/usr/local/bin/tesseract', '/usr/bin/tesseract', 'tesseract'];

/**
 * OCR a single image file. Returns null when no OCR binary is installed — the
 * document is then indexed as metadata-only rather than as an empty document
 * that pretends to be searchable.
 */
function ocrImage(filePath) {
  return new Promise((resolve) => {
    const attempt = (index) => {
      if (index >= OCR_BINS.length) return resolve(null);
      execFile(OCR_BINS[index], [filePath, 'stdout', '--psm', '3'], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        if (err || !stdout || !stdout.trim()) return attempt(index + 1);
        return resolve(stdout);
      });
    };
    attempt(0);
  });
}

module.exports = { createSearchService, ocrImage, textHash, safeRead };
