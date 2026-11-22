/* ============================================================================
   Document registry.

   One parsed pdf.js document per *book*, shared by every tab that shows it.
   Two tabs on the same PDF therefore read the same bytes and the same page
   tree, while keeping their own page, zoom and scroll — document identity and
   tab identity stay separate, which is the whole point of the tab model.

   A document stays parsed for as long as a tab refers to it (reference
   counted) and is destroyed the moment the last tab closes: pdf.js holds the
   whole object graph and, for a streamed book, a live range transport, so
   leaving either behind would be a leak rather than a cache.

   Parsing runs through a small queue so opening six tabs at once does not
   parse six documents in the same tick on a machine that has other work to do.
   ========================================================================== */
(() => {
  if (typeof pdfjsLib !== 'undefined' && pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  }

  const MAX_PARALLEL = 3;

  /** bookId -> entry */
  const entries = new Map();
  const queue = [];
  let running = 0;

  const progressListeners = new Set();

  function emitProgress(event) {
    for (const listener of progressListeners) {
      try {
        listener(event);
      } catch (_) {
        /* a broken listener must not stop the stream */
      }
    }
  }

  function entryFor(bookId) {
    return entries.get(String(bookId)) || null;
  }

  function acquire(bookId, options = {}) {
    const key = String(bookId);
    const existing = entries.get(key);
    if (existing) existing.refs += 1;
    if (existing) return existing.promise;
    return createEntry(key, options);
  }

  /** Every tab that asked for this book has let go of it. */
  function release(bookId) {
    const key = String(bookId);
    const entry = entries.get(key);
    if (!entry) return false;
    entry.refs -= 1;
    if (entry.refs > 0) return false;
    entries.delete(key);
    void dispose(entry);
    return true;
  }

  /** Drop the parsed document without waiting for the last tab (used when the
   *  window goes away and when a tab fails to open). */
  function forget(bookId) {
    const key = String(bookId);
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    void dispose(entry);
    return true;
  }

  async function dispose(entry) {
    try {
      entry.releaseStream?.();
    } catch (_) {}
    try {
      const doc = entry.sourcePromise ? await entry.sourcePromise.catch(() => null) : null;
      if (doc && typeof doc.destroy === 'function') await doc.destroy();
      else if (entry.loadingTask && typeof entry.loadingTask.destroy === 'function') await entry.loadingTask.destroy();
    } catch (_) {
      /* already destroyed, or never finished parsing */
    }
  }

  function createEntry(key, options) {
    const entry = { bookId: key, refs: 1, book: options.book || null, loadingTask: null, sourcePromise: null, releaseStream: null };
    entries.set(key, entry);

    entry.promise = enqueue(async () => {
      // A journal is a document type with its own source. Asking the journal
      // service for it returns the same { book, pdf } pair a PDF produces, so
      // every consumer downstream — tabs, split view, highlighting, search —
      // treats the two identically.
      if (String(key).startsWith('journal:')) {
        const payload = await window.flipbook.journal.open(key);
        if (!payload || !payload.journal) throw new Error('That journal no longer exists');
        if (typeof window.JournalDocument !== 'object' || typeof window.JournalDocument.create !== 'function') {
          throw new Error('The journal renderer is not loaded');
        }
        entry.book = payload.book;
        entry.journal = payload.journal;
        emitProgress({ bookId: key, phase: 'parsing' });
        const pdf = window.JournalDocument.create(payload.journal);
        entry.sourcePromise = Promise.resolve(pdf);
        return { book: payload.book, pdf, numPages: pdf.numPages, via: 'journal', journal: payload.journal };
      }

      const book = entry.book || (await window.flipbook.openBook(key));
      if (!book) throw new Error('Book not found');
      entry.book = book;
      const via = book.readVia || (book.source === 'remote' ? 'stream' : 'local');

      let docSource;
      if (via === 'stream') {
        docSource = await openStreamSource(entry, book);
      } else {
        const buf = await window.flipbook.readFile(book.id);
        if (!buf) throw new Error('The file for this book could not be read');
        docSource = { data: buf };
        emitProgress({ bookId: key, phase: 'parsing' });
      }

      const task = pdfjsLib.getDocument(docSource);
      entry.loadingTask = task;
      const doc = await task.promise;
      entry.sourcePromise = Promise.resolve(doc);
      return { book, pdf: doc, numPages: doc.numPages, via };
    });

    entry.promise.catch(() => {
      // A failure is not cached: the next tab to ask retries from the start.
      if (entries.get(key) === entry) entries.delete(key);
      void dispose(entry);
    });

    return entry.promise;
  }

  /**
   * Range-backed source for a cloud book. Mirrors the reader's previous inline
   * implementation, which is now owned here so a second tab on the same PDF
   * shares one transport instead of opening a second stream.
   */
  async function openStreamSource(entry, book) {
    const key = entry.bookId;
    const info = await window.flipbook.openStream(book.id);
    emitProgress({ bookId: key, phase: 'streaming', cached: Boolean(info && info.cached), received: 0, total: info && info.length });

    const unsubscribe = window.flipbook.onStreamProgress
      ? window.flipbook.onStreamProgress((p) => {
          if (!p || p.id !== book.id) return;
          emitProgress({
            bookId: key,
            phase: 'streaming',
            received: p.received || 0,
            total: p.total || (info && info.length) || 0,
            percent: p.percent || 0
          });
        })
      : null;

    const transport = new pdfjsLib.PDFDataRangeTransport(info.length, null, false, info.fileName);

    transport.requestDataRange = async (begin, end) => {
      try {
        const bytes = await window.flipbook.readStreamRange(book.id, begin, end);
        transport.onDataRange(begin, bytes);
      } catch (err) {
        transport.onDataRange(begin, new Uint8Array(0));
        transport.onDataProgress?.(0);
        emitProgress({ bookId: key, phase: 'error', error: err.message });
      }
    };

    entry.releaseStream = () => {
      if (unsubscribe) unsubscribe();
      window.flipbook.closeStream(book.id).catch(() => {});
    };

    return {
      range: transport,
      length: info.length,
      disableRange: false,
      disableStream: false,
      rangeChunkSize: 524288
    };
  }

  // ------------------------------- the queue -------------------------------

  function enqueue(job) {
    return new Promise((resolve, reject) => {
      queue.push({ job, resolve, reject });
      pump();
    });
  }

  function pump() {
    while (running < MAX_PARALLEL && queue.length) {
      const task = queue.shift();
      running += 1;
      Promise.resolve()
        .then(task.job)
        .then(task.resolve, task.reject)
        .finally(() => {
          running -= 1;
          pump();
        });
    }
  }

  function stats() {
    return {
      documents: entries.size,
      refs: [...entries.values()].reduce((sum, e) => sum + e.refs, 0),
      queued: queue.length,
      running
    };
  }

  function onProgress(handler) {
    progressListeners.add(handler);
    return () => progressListeners.delete(handler);
  }

  function clear() {
    for (const key of [...entries.keys()]) forget(key);
  }

  window.DocumentRegistry = {
    acquire,
    release,
    forget,
    entryFor,
    has: (id) => entries.has(String(id)),
    progressFor: (id) => {
      const entry = entries.get(String(id));
      return entry ? entry.book : null;
    },
    onProgress,
    stats,
    clear
  };
})();