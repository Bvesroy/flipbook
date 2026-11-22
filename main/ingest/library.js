/* ============================================================================
   Research Ingest: a retrieved paper becomes a library document.

   This is the only file in this module that writes library state, and it writes
   it the way the finder already does — a book is a `books` row, the file is that
   row's `path`, and provenance lives beside it. There is no second "research
   library": a paper found by an agent is the same kind of object as a
   drag-and-dropped PDF, with a recorded origin.

   Three questions, answered in this order:

     is this exact file already here?     → SHA-256 (finder_downloads)
     is this work already here?           → DOI / arXiv id (publication_meta)
     what must not be touched?            → the reader's folder, title, tags,
                                            reading position, notes, bookmarks

   The collection membership is a row, never a copy. That is what lets a paper
   be in a research collection and in the reader's own folder at the same time
   without one of them winning.

   The stage of a paper (Foundations … Future) is recorded on the membership
   snapshot and on the reading-queue row. The collection is one flat collection
   whose UI groups by stage, rather than five sibling collections: a reader's
   collection list is not flooded by a research run, and a book never has to be
   moved out of the folder they filed it in.
   ========================================================================== */

const fs = require('node:fs');

const { canonicalKeyFor } = require('../research/dedupe');

/** The collection name a session uses. */
function collectionNameFor(session) {
  const label = String((session && session.summary && session.summary.collectionName)
    || (session && session.title)
    || 'Untitled research').trim();
  return label.slice(0, 120) || 'Untitled research';
}

/**
 * @param {object} options
 * @param {object} options.store          - the library store (books rows)
 * @param {object} options.workspaceStore - collections (workspace store)
 * @param {Function} [options.probeBook]
 * @param {Function} [options.log]
 */
function createIngestLibrary(options = {}) {
  const store = options.store;
  const workspaceStore = options.workspaceStore || null;
  const log = typeof options.log === 'function' ? options.log : () => {};

  if (!store) throw new Error('createIngestLibrary needs a store');

  /**
   * The library row that already represents this work, if there is one.
   *
   * SHA-256 first: an identical file is the strongest possible evidence and it
   * catches a paper whose identifiers changed. Identifiers second, because a
   * DOI and its arXiv preprint are one work and must not become two cards.
   */
  function findExisting(paper = {}, extra = {}) {
    const sha256 = extra.sha256 || paper.sha256 || null;
    if (sha256 && typeof store.getFinderDownloadBySha === 'function') {
      try {
        const row = store.getFinderDownloadBySha(String(sha256));
        if (row && row.book_id != null) {
          const book = store.getBook(Number(row.book_id));
          if (book) return { book, by: 'sha256' };
        }
      } catch (err) {
        log(`[ingest] sha lookup failed: ${err && err.message}`);
      }
    }

    const doi = paper.doi || null;
    const arxivId = paper.arxivId || null;
    if ((doi || arxivId) && typeof store.findBookByPublication === 'function') {
      const found = store.findBookByPublication({ doi, arxivId });
      if (found && found.book) return { book: found.book, by: doi ? 'doi' : 'arxiv' };
    }
    return null;
  }

  /**
   * Create a library row for a paper we hold only as a record.
   *
   * This is a real, successful outcome: the reader gets the paper's metadata,
   * its DOI, its source link and its place in the reading order, and can open
   * the landing page from the library. It is never counted as a downloaded file.
   */
  function registerMetadata(paper = {}, context = {}) {
    const title = String(paper.title || '').trim();
    if (!title) return { ok: false, reason: 'no-metadata' };

    const existing = findExisting(paper);
    if (existing) return { ok: true, created: false, book: existing.book, reason: 'existing' };

    const doi = paper.doi || null;
    const arxivId = paper.arxivId || null;
    const landing = /^https?:\/\//i.test(String(paper.landingUrl || '')) ? paper.landingUrl : null;
    const pdf = /^https?:\/\//i.test(String(paper.pdfUrl || '')) ? paper.pdfUrl : null;
    const path = landing || pdf || (doi ? `https://doi.org/${doi}` : (arxivId ? `https://arxiv.org/abs/${arxivId}` : null));
    if (!path) return { ok: false, reason: 'no-identifier' };

    const author = Array.isArray(paper.authors) && paper.authors.length
      ? paper.authors.join(', ')
      : (paper.authors || null);

    const bookId = store.addBook({
      title,
      author: author ? String(author).slice(0, 500) : null,
      path,
      pageCount: null,
      sizeBytes: null,
      folderId: context.folderId == null ? null : Number(context.folderId),
      format: 'pdf'
    });

    store.updateBook(bookId, {
      origin: 'remote',
      source: 'remote',
      remoteUrl: path,
      remoteProvider: paper.source || (Array.isArray(paper.sources) ? paper.sources[0] : null) || 'research',
      remoteId: doi || arxivId || null,
      storageStatus: 'unknown',
      description: paper.abstract || null,
      publisher: paper.publisher || null,
      publishedAt: paper.year ? String(paper.year) : null
    });

    if (typeof store.upsertPublicationMeta === 'function') {
      try {
        store.upsertPublicationMeta(bookId, {
          source: 'research-ingest',
          doi,
          arxivId,
          venue: paper.venue || null,
          publisher: paper.publisher || null,
          year: paper.year || null,
          abstract: paper.abstract || null,
          citationCount: paper.citationCount == null ? null : Number(paper.citationCount),
          isOpenAccess: paper.isOpenAccess === true,
          pdfUrl: pdf,
          sourceUrl: landing,
          provenance: {
            source: 'research-ingest',
            sessionId: context.sessionId || null,
            key: canonicalKeyFor(paper)
          }
        });
      } catch (err) {
        log(`[ingest] publication metadata could not be stored: ${err && err.message}`);
      }
    }

    return { ok: true, created: true, book: store.getBook(bookId), reason: 'created' };
  }

  /**
   * The collection a session imports into.
   *
   * `collectionMode` is the reader's choice: a fresh collection named after the
   * run, an existing collection they picked, or none at all. In session mode an
   * existing collection with the same name is reused, so re-running a session
   * does not create "… (2)".
   */
  function ensureCollection(session, settings = {}) {
    if (!workspaceStore) return { collection: null, created: false, reason: 'no-workspace-store' };
    const mode = settings.collectionMode || 'session';
    if (mode === 'none' || settings.createCollection === false) {
      return { collection: null, created: false, reason: 'disabled' };
    }

    if (mode === 'existing' && settings.destinationCollectionId) {
      const collection = workspaceStore.listCollections().find((entry) => entry.id === settings.destinationCollectionId);
      if (collection) return { collection, created: false, reason: 'existing' };
      // A chosen collection that no longer exists is not an error: fall through
      // to a new one rather than importing into nothing.
      log('[ingest] the chosen destination collection no longer exists');
    }

    const name = collectionNameFor(session);
    const existing = workspaceStore.listCollections().find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (existing) return { collection: existing, created: false, reason: 'existing' };

    const collection = workspaceStore.createCollection({
      name,
      description: `Imported by Research Ingest from “${session && session.title ? session.title : 'an open paper'}”. ${new Date().toISOString().slice(0, 10)}`,
      color: null
    });
    return { collection, created: true, reason: 'created' };
  }

  /**
   * Put a book in a collection, once.
   *
   * The snapshot is what the collection row shows: the paper's own metadata, its
   * stage, its source and its verification verdict. It is a snapshot on purpose —
   * a queue row must still render when the source API is down.
   */
  function attach(collectionId, bookId, meta = {}) {
    if (!workspaceStore || !collectionId || bookId == null) return null;
    const book = store.getBook(Number(bookId));
    try {
      return workspaceStore.addCollectionItem(collectionId, {
        kind: 'book',
        refId: `book:${Number(bookId)}`,
        bookId: Number(bookId),
        title: (book && book.title) || meta.title || null,
        snapshot: {
          source: 'research-ingest',
          sessionId: meta.sessionId || null,
          canonicalKey: meta.canonicalKey || null,
          stage: meta.stage || null,
          acquisition: meta.acquisition || null,
          verification: meta.verification || null,
          doi: meta.doi || null,
          arxivId: meta.arxivId || null,
          sourceUrl: meta.sourceUrl || null,
          pdfUrl: meta.pdfUrl || null,
          sha256: meta.sha256 || null,
          bytes: meta.bytes == null ? null : Number(meta.bytes),
          pageCount: meta.pageCount == null ? null : Number(meta.pageCount),
          year: meta.year || null,
          venue: meta.venue || null,
          authors: Array.isArray(meta.authors) ? meta.authors.slice(0, 12) : []
        }
      });
    } catch (err) {
      log(`[ingest] could not attach book ${bookId} to collection ${collectionId}: ${err && err.message}`);
      return null;
    }
  }

  /** Detach this session's memberships (used when a session is removed). */
  function detachSession(sessionId) {
    if (!workspaceStore) return 0;
    let removed = 0;
    for (const collection of workspaceStore.listCollections({ withItems: true })) {
      for (const item of collection.items || []) {
        if (item.snapshot && item.snapshot.sessionId === sessionId) {
          if (workspaceStore.removeCollectionItem(item.id)) removed += 1;
        }
      }
    }
    return removed;
  }

  /** Does this book's file exist on disk right now? */
  function localFileFor(book) {
    if (!book) return null;
    const candidates = [book.offline_copy_path, book.path].filter(Boolean);
    for (const candidate of candidates) {
      if (/^https?:/i.test(String(candidate))) continue;
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).size > 0) return candidate;
      } catch (_) { /* keep looking */ }
    }
    return null;
  }

  return { findExisting, registerMetadata, ensureCollection, attach, detachSession, localFileFor, collectionNameFor };
}

module.exports = { createIngestLibrary, collectionNameFor };
