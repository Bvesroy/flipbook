/* ============================================================================
   Internet Archive — non-profit library of millions of free books, movies,
   software, music, websites, and research documents.

   Docs:
     - https://archive.org/help/advancedsearch.php
     - https://archive.org/services/docs/api/metadata.html
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const SEARCH_API = 'https://archive.org/advancedsearch.php';
const METADATA_API = 'https://archive.org/metadata';

function mapDoc(doc) {
  if (!doc || (!doc.title && !doc.identifier)) return null;
  const identifier = doc.identifier || null;
  const title = doc.title || identifier;
  const creator = doc.creator
    ? (Array.isArray(doc.creator) ? doc.creator : [doc.creator])
    : [];

  const year = doc.year
    ? Number(String(doc.year).slice(0, 4))
    : (doc.publicdate ? Number(String(doc.publicdate).slice(0, 4)) : null);

  const publisher = doc.publisher
    ? (Array.isArray(doc.publisher) ? doc.publisher[0] : doc.publisher)
    : null;

  const abstract = doc.description
    ? (Array.isArray(doc.description) ? doc.description.join(' ') : String(doc.description))
    : null;

  const cleanAbstract = abstract ? abstract.replace(/<[^>]+>/g, ' ').trim() : null;

  return {
    source: 'archive',
    sourceRecordId: identifier,
    title,
    authors: creator.filter(Boolean),
    abstract: cleanAbstract,
    year,
    publication_date: doc.date || (year ? `${year}-01-01` : null),
    venue: publisher,
    publisher,
    kind: 'book',
    documentType: doc.mediatype || 'book',
    isOpenAccess: true,
    oa_status: 'repository',
    openAccessStatus: 'open',
    peerReviewed: null,
    peerReviewStatus: 'unknown',
    landingUrl: identifier ? `https://archive.org/details/${encodeURIComponent(identifier)}` : null,
    externalUrl: identifier ? `https://archive.org/details/${encodeURIComponent(identifier)}` : null,
    pdfUrl: identifier ? `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(identifier)}.pdf` : null,
    fullTextUrl: identifier ? `https://archive.org/details/${encodeURIComponent(identifier)}` : null,
    thumbnailUrl: identifier ? `https://archive.org/services/img/${encodeURIComponent(identifier)}` : null,
    license: doc.licenseurl || null,
    keywords: Array.isArray(doc.subject) ? doc.subject : (doc.subject ? [doc.subject] : [])
  };
}

function createArchiveSource() {
  return makeSource({
    id: 'archive',
    label: 'Internet Archive',
    tier: 2,
    needs: [],
    home: 'https://archive.org',
    note: 'Universal digital library of free books and documents.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('archive', 'invalid', 'no query');

      const searchQuery = `(${query}) AND mediatype:(texts)`;
      const url = `${SEARCH_API}?q=${encodeURIComponent(searchQuery)}`
        + '&fl[]=identifier,title,creator,year,publisher,description,mediatype,licenseurl,publicdate,subject'
        + `&sort[]=&rows=${limit}&page=1&output=json`;

      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (Internet Archive Connector)' },
        timeoutMs: 20000
      });

      if (!res.ok) return failed('archive', res.reason);
      const docs = (res.json && res.json.response && res.json.response.docs) || [];
      const records = docs.map(mapDoc).filter(Boolean);
      return ok('archive', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const id = ids.archiveId || ids.identifier || (ids.isbn ? `isbn:${ids.isbn}` : null);
      if (!id) return null;

      const url = `${METADATA_API}/${encodeURIComponent(id)}`;
      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (Internet Archive Connector)' },
        timeoutMs: 15000
      });

      if (!res.ok) return { error: res.reason, record: null };
      const metadata = (res.json && res.json.metadata) || null;
      if (!metadata || !metadata.title) return { error: 'invalid', record: null };
      const record = mapDoc(metadata);
      return { error: record ? null : 'invalid', record };
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      const id = record.sourceRecordId || record.identifier;
      return id ? `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(id)}.pdf` : null;
    }
  });
}

module.exports = { createArchiveSource, mapDoc };
