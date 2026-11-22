/* ============================================================================
   Open Library — open, editable library catalog from the Internet Archive.

   Open Library indexes millions of book titles, editions, author biographies,
   and ISBNs, offering lending access and catalog records.

   Docs:
     - https://openlibrary.org/developers/api
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const SEARCH_API = 'https://openlibrary.org/search.json';
const WORKS_API = 'https://openlibrary.org';

function mapDoc(doc) {
  if (!doc || !doc.title) return null;
  const authors = Array.isArray(doc.author_name)
    ? doc.author_name
    : (doc.author_name ? [doc.author_name] : []);

  const year = doc.first_publish_year || (doc.publish_year && doc.publish_year[0]) || null;
  const publisher = doc.publisher && (Array.isArray(doc.publisher) ? doc.publisher[0] : doc.publisher);
  const isbn = doc.isbn && (Array.isArray(doc.isbn) ? doc.isbn[0] : doc.isbn);

  const key = doc.key || null;
  const landingUrl = key ? (key.startsWith('http') ? key : `https://openlibrary.org${key}`) : null;
  const coverId = doc.cover_i || (doc.covers && doc.covers[0]) || null;
  const thumbnailUrl = coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : null;

  const isOpenAccess = Boolean(doc.ebook_access === 'borrowable' || doc.ebook_access === 'public');

  return {
    source: 'openlibrary',
    sourceRecordId: key || isbn || doc.title,
    title: doc.title,
    authors: authors.filter(Boolean),
    abstract: typeof doc.description === 'string' ? doc.description : (doc.description && doc.description.value) || null,
    year,
    publication_date: year ? `${year}-01-01` : null,
    venue: publisher || null,
    publisher: publisher || null,
    isbn: isbn || null,
    kind: 'book',
    documentType: 'book',
    peerReviewed: null,
    peerReviewStatus: 'unknown',
    isOpenAccess,
    oa_status: isOpenAccess ? 'borrowable' : null,
    openAccessStatus: isOpenAccess ? 'open' : 'closed',
    landingUrl,
    externalUrl: landingUrl,
    fullTextUrl: landingUrl,
    pdfUrl: null,
    thumbnailUrl,
    keywords: Array.isArray(doc.subject) ? doc.subject.slice(0, 15) : []
  };
}

function createOpenLibrarySource() {
  return makeSource({
    id: 'openlibrary',
    label: 'Open Library',
    tier: 2,
    needs: [],
    home: 'https://openlibrary.org',
    note: 'Open, editable library catalog for books and author records.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: false,
      downloadUrl: false,
      fullText: true
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('openlibrary', 'invalid', 'no query');

      const url = `${SEARCH_API}?q=${encodeURIComponent(query)}&limit=${limit}`;
      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (Open Library Connector)' },
        timeoutMs: 20000
      });

      if (!res.ok) return failed('openlibrary', res.reason);
      const docs = (res.json && res.json.docs) || [];
      const records = docs.map(mapDoc).filter(Boolean);
      return ok('openlibrary', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const isbn = ids.isbn;
      const key = ids.openlibraryId || ids.key;
      if (!isbn && !key) return null;

      const endpoint = isbn
        ? `${WORKS_API}/isbn/${encodeURIComponent(isbn)}.json`
        : `${WORKS_API}${key.startsWith('/') ? key : `/${key}`}.json`;

      const res = await getJson(ctx, endpoint, {
        headers: { 'user-agent': 'Flipbook/1.0 (Open Library Connector)' },
        timeoutMs: 15000
      });

      if (!res.ok) return { error: res.reason, record: null };
      const doc = res.json;
      if (!doc || !doc.title) return { error: 'invalid', record: null };
      const record = mapDoc(doc);
      return { error: record ? null : 'invalid', record };
    }
  });
}

module.exports = { createOpenLibrarySource, mapDoc };
