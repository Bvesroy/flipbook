/**
 * main/agent/indexer.js
 *
 * The one thing that turns a PDF on disk into something an agent can search:
 * metadata rows in `book_search_fts`, page text in `book_page_texts_fts`.
 *
 * The window process already does this through IPC; this is the same work with
 * no window, so `flipbook index --local` and the app's own background indexer
 * cannot disagree about what a book contains. Every page is read through the
 * shared text engine, so classification (native text vs scanned) and the
 * extracted strings are identical to the reader's.
 */

'use strict';

const DEFAULT_PAGE_BUDGET = 5000;

/**
 * @param {object} options
 * @param {object} options.services  needs store and, for page text, text
 */
function createLibraryIndexer({ services, log = () => {}, events = null } = {}) {
  const store = services.store;

  const pending = (limit = 200) => {
    const rows = store.listPendingIndexBooks() || [];
    const out = [];
    for (const row of rows.slice(0, Math.max(1, limit))) {
      const state = store.getSearchIndexStatus ? store.getSearchIndexStatus(row.id) : null;
      out.push({
        bookId: Number(row.id),
        title: row.title,
        format: row.format || 'pdf',
        status: state ? state.status : 'pending',
        indexedPages: state ? Number(state.page_count_indexed) || 0 : 0
      });
    }
    return out;
  };

  /**
   * Index one book.
   *
   * Metadata is always indexed. Page text is indexed when the text engine is
   * present and the file is readable; when it is not, the book is marked
   * metadata-only rather than left looking `pending` forever.
   */
  async function indexBook(bookId, { pages = null, signal = null, maxPages = DEFAULT_PAGE_BUDGET } = {}) {
    const id = Number(bookId);
    const row = store.getBook(id);
    if (!row) {
      const error = new Error(`No book with id ${bookId}.`);
      error.code = 'NOT_FOUND';
      throw error;
    }

    store.indexBookMetadata(id);

    if (!services.text || typeof services.openTextDocument !== 'function') {
      return { bookId: id, metadata: true, pagesIndexed: 0, text: 'unavailable' };
    }

    let totalPages = row.page_count == null ? null : Number(row.page_count);
    try {
      const descriptor = await services.openTextDocument(id);
      if (descriptor && descriptor.pageCount) totalPages = Number(descriptor.pageCount);
    } catch (err) {
      // A book that cannot be opened is reported, not retried in a loop.
      if (store.getDb) {
        try {
          store.getDb()
            .prepare(
              `INSERT INTO search_index_status (book_id, indexed_at, page_count_indexed, status, error)
               VALUES (?, datetime('now'), 0, 'failed', ?)
               ON CONFLICT(book_id) DO UPDATE SET status = 'failed', error = excluded.error, indexed_at = excluded.indexed_at`
            )
            .run(id, err.message);
        } catch (_) {}
      }
      return { bookId: id, metadata: true, pagesIndexed: 0, text: 'unreadable', error: err.message };
    }

    const wanted = Array.isArray(pages) && pages.length ? pages.map(Number).filter((n) => n >= 1) : null;
    const upper = totalPages ? Math.min(totalPages, maxPages) : maxPages;
    const list = wanted || (totalPages ? Array.from({ length: upper }, (_, index) => index + 1) : []);

    const collected = [];
    for (const pageNumber of list) {
      if (signal && signal.aborted) break;
      let record = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        record = await services.text.page(id, pageNumber, { ocr: 'never' });
      } catch (err) {
        if (pageNumber === 1) return { bookId: id, metadata: true, pagesIndexed: 0, text: 'unreadable', error: err.message };
      }
      if (record && record.text && record.text.trim()) collected.push({ page: pageNumber, text: record.text });
    }

    store.indexBookPages(id, collected);
    if (events) events.emit('pdf.indexing.completed', { bookId: id, pages: collected.length, title: row.title }, { source: 'indexer' });
    return { bookId: id, metadata: true, pagesIndexed: collected.length, totalPages, text: collected.length ? 'indexed' : 'empty' };
  }

  /** Index everything pending, reporting progress and honouring cancellation. */
  async function indexPending({ limit = 200, progress = () => {}, signal = null, maxPages = DEFAULT_PAGE_BUDGET } = {}) {
    const queue = pending(limit);
    const indexed = [];
    const failed = [];
    let done = 0;
    for (const entry of queue) {
      if ((signal && signal.aborted) || (progress.isCancelled && progress.isCancelled())) break;
      try {
        // eslint-disable-next-line no-await-in-loop
        const result = await indexBook(entry.bookId, { signal, maxPages });
        indexed.push(result);
      } catch (err) {
        failed.push({ bookId: entry.bookId, error: err.message });
      }
      done += 1;
      progress({ progress: Math.round((done / Math.max(1, queue.length)) * 100), done, total: queue.length, step: `indexed ${done}/${queue.length}` });
    }
    return { queued: queue.length, indexed: indexed.length, failed, books: indexed };
  }

  /** Index state for one book, in the shape the query engine reports. */
  function state(bookId) {
    const row = store.getSearchIndexStatus ? store.getSearchIndexStatus(Number(bookId)) : null;
    return row
      ? {
          bookId: Number(bookId),
          status: row.status,
          pagesIndexed: Number(row.page_count_indexed) || 0,
          indexedAt: row.indexed_at || null,
          error: row.error || null
        }
      : { bookId: Number(bookId), status: 'unknown', pagesIndexed: 0, indexedAt: null, error: null };
  }

  /** Library-wide coverage: how much of the collection an agent can actually search. */
  function coverage() {
    try {
      const db = store.getDb();
      const total = Number(db.prepare('SELECT COUNT(*) AS n FROM books').get().n) || 0;
      const indexed = Number(db.prepare("SELECT COUNT(*) AS n FROM search_index_status WHERE status = 'indexed'").get().n) || 0;
      const pendingCount = Number(db.prepare("SELECT COUNT(*) AS n FROM search_index_status WHERE status = 'pending'").get().n) || 0;
      const failed = Number(db.prepare("SELECT COUNT(*) AS n FROM search_index_status WHERE status = 'failed'").get().n) || 0;
      const pages = Number(db.prepare('SELECT COUNT(*) AS n FROM book_page_texts').get().n) || 0;
      return { books: total, indexed, pending: pendingCount, failed, unindexed: Math.max(0, total - indexed - pendingCount - failed), pageRows: pages };
    } catch (err) {
      log(`[agent] index coverage unavailable: ${err.message}`);
      return null;
    }
  }

  return { indexBook, indexPending, pending, state, coverage };
}

module.exports = { createLibraryIndexer, DEFAULT_PAGE_BUDGET };
