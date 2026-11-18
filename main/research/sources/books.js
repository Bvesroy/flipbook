/* ============================================================================
   Book sources — Google Books, Open Library, the Internet Archive, Gutenberg.

   Flipbook is a book library as well as a paper reader, so discovery should
   reach books and public-domain texts, not just journal articles. These four
   connectors share one shape and one file because they answer the same
   question ("what books are relevant?") and none of them has a citation graph.

   All four are unkeyed. Gutenberg is routed through the community
   `gutendex.com` mirror rather than gutenberg.org's plain-text search because
   it returns structured metadata the normaliser can actually read.

   Docs:
     - https://developers.google.com/books/docs/v1/reference/volumes/list
     - https://openlibrary.org/developers/api
     - https://archive.org/help/advancedsearch.php
     - https://gutendex.com
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const normalize = (raw) => raw;

function googleBooksRecord(volume) {
  const info = volume.volumeInfo || {};
  return {
    title: info.title,
    authors: info.authors || [],
    venue: info.publisher,
    year: info.publishedDate ? Number(String(info.publishedDate).slice(0, 4)) : null,
    publication_date: info.publishedDate || null,
    isbn: (info.industryIdentifiers || []).find((entry) => entry.type === 'ISBN_13' || entry.type === 'ISBN_10') && (info.industryIdentifiers || []).find((entry) => entry.type === 'ISBN_13' || entry.type === 'ISBN_10').identifier,
    abstract: info.description ? String(info.description).replace(/<[^>]+>/g, ' ').trim().slice(0, 4000) : null,
    isOpenAccess: false,
    landingUrl: info.infoLink,
    pdfUrl: null,
    keywords: info.categories || [],
    kind: 'book'
  };
}

function openLibraryRecord(doc) {
  return {
    title: doc.title,
    authors: (doc.author_name || []).map((name) => ({ name })),
    year: doc.first_publish_year,
    venue: doc.publisher && doc.publisher[0],
    isbn: doc.isbn && doc.isbn[0],
    isOpenAccess: Boolean(doc.ebook_access === 'printdisabled'),
    landingUrl: doc.key ? `https://openlibrary.org${doc.key}` : null,
    pdfUrl: null,
    keywords: doc.subject || [],
    kind: 'book'
  };
}

function archiveRecord(doc) {
  return {
    title: doc.title || doc.identifier,
    authors: doc.creator ? (Array.isArray(doc.creator) ? doc.creator : [doc.creator]) : [],
    year: doc.year ? Number(String(doc.year).slice(0, 4)) : null,
    venue: doc.publisher ? (Array.isArray(doc.publisher) ? doc.publisher[0] : doc.publisher) : null,
    isOpenAccess: true,
    oa_status: 'repository',
    landingUrl: `https://archive.org/details/${doc.identifier}`,
    pdfUrl: doc.identifier ? `https://archive.org/download/${doc.identifier}/${doc.identifier}.pdf` : null,
    keywords: doc.subject || [],
    kind: 'book'
  };
}

function gutenbergRecord(book) {
  return {
    title: book.title,
    authors: book.authors ? book.authors.map((author) => author.name) : [],
    venue: 'Project Gutenberg',
    year: null,
    isOpenAccess: true,
    oa_status: 'public-domain',
    landingUrl: book.formats && book.formats['text/html'] || `https://www.gutenberg.org/ebooks/${book.id}`,
    pdfUrl: null,
    keywords: book.subjects || [],
    kind: 'book'
  };
}

function createGoogleBooksSource() {
  return makeSource({
    id: 'googlebooks',
    label: 'Google Books',
    tier: 2,
    needs: [],
    home: 'https://books.google.com',
    note: 'Book metadata across Google\'s scanned catalogue.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: false },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('googlebooks', 'invalid', 'no query');
      const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=${Math.min(limit, 40)}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('googlebooks', res.reason);
      return ok('googlebooks', (res.json.items || []).map(googleBooksRecord).filter((entry) => entry && entry.title));
    }
  });
}

function createOpenLibrarySource() {
  return makeSource({
    id: 'openlibrary',
    label: 'Open Library',
    tier: 2,
    needs: [],
    home: 'https://openlibrary.org',
    note: 'Open-editable catalogue of books.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: false },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('openlibrary', 'invalid', 'no query');
      const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=${limit}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('openlibrary', res.reason);
      return ok('openlibrary', (res.json.docs || []).map(openLibraryRecord).filter((entry) => entry && entry.title));
    }
  });
}

function createArchiveSource() {
  return makeSource({
    id: 'archive',
    label: 'Internet Archive',
    tier: 2,
    needs: [],
    home: 'https://archive.org',
    note: 'Scanned books, documents and open texts.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('archive', 'invalid', 'no query');
      // `title:(a OR b)` is the archive's own syntax; a bare title:sentence
      // matches nothing because the field is tokenised per word.
      const ors = query.split(/\s+/).filter((word) => word.length > 2).slice(0, 5).join(' OR ');
      const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(title:(${ors || query}))`)}`
        + `&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=publisher&fl[]=subject`
        + `&rows=${limit}&page=1&output=json`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('archive', res.reason);
      const docs = (res.json.response && res.json.response.docs) || [];
      return ok('archive', docs.map(archiveRecord).filter((entry) => entry && entry.title));
    }
  });
}

function createGutenbergSource() {
  return makeSource({
    id: 'gutenberg',
    label: 'Project Gutenberg',
    tier: 2,
    needs: [],
    home: 'https://www.gutenberg.org',
    note: 'Public-domain books.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('gutenberg', 'invalid', 'no query');
      const url = `https://gutendex.com/books?search=${encodeURIComponent(query)}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 30000 });
      if (!res.ok) return failed('gutenberg', res.reason);
      return ok('gutenberg', (res.json.results || []).slice(0, limit).map(gutenbergRecord));
    }
  });
}

module.exports = {
  createGoogleBooksSource,
  createOpenLibrarySource,
  createArchiveSource,
  createGutenbergSource,
  googleBooksRecord,
  openLibraryRecord,
  archiveRecord,
  gutenbergRecord,
  normalize
};