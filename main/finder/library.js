/* ============================================================================
   PDF Finder: a downloaded PDF becomes a book.

   This is the only file in the finder that writes library state, and it writes
   it the way the rest of Flipbook already does: a book is a `books` row, the
   file is that row's `path`, and provenance lives in a side table. Nothing here
   creates a parallel "found documents" collection, because a found PDF is not a
   different kind of object from a drag-and-dropped one — it is the same book with
   a recorded origin.

   The three questions it answers, in order:

     is this file already in the library?   → checksum, then published identity
     is this book already in the library?   → DOI / arXiv / ISBN, then the row itself
     what must not be touched?              → reading position, bookmarks, notes,
                                              tags, folders, and the title the
                                              reader may have edited

   Reusing the existing row is what preserves a book's identity: its bookmarks,
   its last-read page, its tags and its collection all hang off the id, so an
   update has to be an update, never a delete-and-insert.
   ========================================================================== */

const fsp = require('node:fs/promises');

const { describeReason } = require('./errors');

const PAGE_COUNT_LIMIT_BYTES = 200 * 1024 * 1024;

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} [options.thumbnails]
 * @param {Function} [options.probeBook] - (filePath) => Promise<number|null>
 * @param {Function} [options.onChange]
 * @param {Function} [options.log]
 */
function createFinderLibrary(options = {}) {
  const store = options.store;
  const thumbnails = options.thumbnails || null;
  const probeBook = typeof options.probeBook === 'function' ? options.probeBook : null;
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};

  if (!store) throw new Error('createFinderLibrary needs a store');

  async function pageCountFor(filePath, sizeBytes) {
    if (probeBook) {
      try {
        const count = await probeBook(filePath);
        if (count) return count;
      } catch (_) { /* fall through to pdf-lib */ }
    }
    if (sizeBytes && sizeBytes > PAGE_COUNT_LIMIT_BYTES) return null;
    try {
      const { PDFDocument } = require('pdf-lib');
      const bytes = await fsp.readFile(filePath);
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      return doc.getPageCount();
    } catch (_) {
      return null;
    }
  }

  /**
   * Turn a finished download into library state.
   *
   * @param {object} book        - the row the item started from (may be remote-only)
   * @param {object} resolution  - pipeline result ({ ids, result })
   * @param {object} download    - downloader result ({ path, bytes, sha256, duplicate })
   * @param {object} [context]   - { batchId }
   * @returns {Promise<{book: object, created: boolean, duplicate: boolean, message: string}>}
   */
  async function register(book, resolution, download, context = {}) {
    const ids = (resolution && resolution.ids) || {};
    const sourceId = resolution && resolution.result ? resolution.result.sourceId : null;
    const sourceLabel = resolution && resolution.result ? resolution.result.label : null;
    const method = resolution && resolution.result ? resolution.result.method : null;
    const pdfUrl = resolution && resolution.result ? resolution.result.finalPdfUrl : null;

    // ---- 1. The same bytes are already here --------------------------------
    // Two different questions hide behind "duplicate":
    //
    //   - The reader selected a row that exists (it is *their* book, with their
    //     bookmarks). They asked for its file, so it gets the file, and the
    //     app says the same PDF also sits in another book. Refusing here would
    //     leave the selected row pointing at nothing after a "successful"
    //     download, which is worse than two rows sharing one file.
    //   - There is no target row and the bytes are already in the library. Then
    //     that book *is* this work, and creating a second row would be the
    //     duplicate this check exists to prevent.
    const bySha = store.getFinderDownloadBySha(download.sha256);
    const shaOwnerId = bySha && bySha.book_id ? Number(bySha.book_id) : null;
    const targetId = book && book.id ? Number(book.id) : null;
    let duplicateOf = null;

    if (shaOwnerId != null && shaOwnerId !== targetId) {
      const owner = store.getBook(shaOwnerId);
      if (owner) {
        if (!targetId) {
          log(`[finder] ${download.sha256.slice(0, 12)} is already book ${owner.id}`);
          return {
            book: owner,
            created: false,
            duplicate: true,
            message: 'This exact PDF is already in your library.'
          };
        }
        duplicateOf = owner;
        log(`[finder] ${download.sha256.slice(0, 12)} is also attached to book ${owner.id}; attaching it to ${targetId} as well`);
      }
    }

    // ---- 2. Which row, if any, already represents this work? ---------------
    let targetBookId = book && book.id ? Number(book.id) : null;
    let created = false;

    if (targetBookId) {
      const existingRow = store.getBook(targetBookId);
      if (!existingRow) {
        targetBookId = null;
      } else if (existingRow.path && existingRow.path !== download.path && !/^https?:/i.test(existingRow.path)) {
        // The row already has a file of its own. Replacing it is still right —
        // this is the same work — but the old file is left on disk rather than
        // deleted, because the reader may have annotated it elsewhere.
        log(`[finder] book ${targetBookId} already had a local file; attaching ${download.path}`);
      }
    }

    if (!targetBookId) {
      const byPublication = store.findBookByPublication
        ? store.findBookByPublication({ doi: ids.doi || null, arxivId: ids.arxivId || null, isbn13: ids.isbn || null })
        : null;
      if (byPublication && byPublication.book) {
        targetBookId = Number(byPublication.book.id);
        log(`[finder] reusing book ${targetBookId} for ${ids.doi || ids.arxivId || 'this paper'}`);
      }
    }

    const pageCount = await pageCountFor(download.path, download.bytes);

    if (targetBookId) {
      const current = store.getBook(targetBookId);
      if (!current) {
        targetBookId = null;
      } else {
        // Note what is *not* in this patch: last_page, folder_id, is_favorite,
        // title and author. Attaching a file must not move a reader's place in
        // the book or rename it.
        const patch = {
          path: download.path,
          sizeBytes: download.bytes,
          format: 'pdf',
          origin: 'local',
          source: 'local',
          storageStatus: 'available'
        };
        if (pageCount) patch.pageCount = pageCount;
        if (!current.description && ids.title) patch.description = current.description || null;
        if (!current.publisher && ids.publisher) patch.publisher = ids.publisher;
        if (!current.publishedAt && ids.year) patch.publishedAt = String(ids.year);
        store.updateBook(targetBookId, patch);
      }
    }

    if (!targetBookId) {
      targetBookId = store.addBook({
        title: ids.title || (book && book.title) || 'Untitled document',
        author: book && book.author ? book.author : null,
        path: download.path,
        pageCount: pageCount || null,
        sizeBytes: download.bytes,
        folderId: book && book.folder_id != null ? book.folder_id : null,
        format: 'pdf'
      });
      store.updateBook(targetBookId, {
        origin: 'local',
        source: 'local',
        storageStatus: 'available',
        publisher: ids.publisher || null,
        publishedAt: ids.year ? String(ids.year) : null,
        description: ids.abstract || null
      });
      created = true;
    }

    // ---- 3. Provenance -----------------------------------------------------
    try {
      store.recordFinderDownload({
        bookId: targetBookId,
        doi: ids.doi || null,
        arxivId: ids.arxivId || null,
        pmcid: ids.pmcid || null,
        provider: sourceId || null,
        sourceLabel: sourceLabel || null,
        method: method || null,
        pdfUrl: pdfUrl || null,
        finalUrl: pdfUrl || null,
        filePath: download.path,
        bytes: download.bytes,
        sha256: download.sha256,
        state: 'ok',
        reason: 'ok',
        batchId: context.batchId || null,
        startedAt: context.startedAt || null
      });
    } catch (err) {
      // Provenance is valuable but not worth losing the registration over.
      log(`[finder] provenance could not be recorded: ${err && err.message}`);
    }

    // The thumbnail is derived from the file that is now on disk. Failure here
    // leaves the book usable and the grid placeholder intact.
    if (thumbnails && typeof thumbnails.request === 'function') {
      Promise.resolve()
        .then(() => thumbnails.request(targetBookId))
        .then(() => onChange({ reason: 'thumbnail', bookId: targetBookId }))
        .catch(() => {});
    }

    const row = store.getBook(targetBookId);
    onChange({ reason: 'registered', bookId: targetBookId, created });
    return {
      book: row,
      created,
      duplicate: Boolean(download.duplicate) || Boolean(duplicateOf),
      message: duplicateOf
        ? `This exact PDF is also attached to “${duplicateOf.title}”.`
        : created
          ? null
          : 'This book was already in your library; its file has been updated.'
    };
  }

  /** Record a failure so the reason survives an app restart. */
  function recordFailure(book, resolution, context = {}) {
    if (!book || !book.id) return null;
    const reason = resolution && resolution.reason ? resolution.reason : 'network';
    const ids = (resolution && resolution.ids) || {};
    try {
      return store.recordFinderDownload({
        bookId: book.id,
        doi: ids.doi || null,
        arxivId: ids.arxivId || null,
        pmcid: ids.pmcid || null,
        state: reason === 'cancelled' ? 'cancelled' : 'failed',
        reason,
        error: describeReason(reason),
        batchId: context.batchId || null
      });
    } catch (err) {
      log(`[finder] failure could not be recorded: ${err && err.message}`);
      return null;
    }
  }

  /** Provenance for one book, newest first. */
  function historyFor(bookId) {
    return store.listFinderDownloads(Number(bookId));
  }

  return { register, recordFailure, historyFor, pageCountFor };
}

module.exports = { createFinderLibrary, PAGE_COUNT_LIMIT_BYTES };