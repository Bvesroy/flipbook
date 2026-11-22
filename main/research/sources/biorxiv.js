/* ============================================================================
   bioRxiv — preprint server for biology operated by Cold Spring Harbor Laboratory.

   bioRxiv preprints are non-peer-reviewed research articles that have not been
   formally certified by peer review. All articles are open access and provide
   direct PDF downloads.

   Docs:
     - https://api.biorxiv.org/
     - https://www.biorxiv.org/about-biorxiv
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const EPMC_API = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const CSHL_API = 'https://api.biorxiv.org/details/biorxiv';

function mapEpmcRecord(record) {
  if (!record || !record.title) return null;
  const doi = record.doi || (record.id && /^10\.1101\//.test(record.id) ? record.id : null);
  const authors = record.authorString
    ? record.authorString.split(/\s*;\s*/)
    : (Array.isArray(record.authors) ? record.authors.map((a) => a.fullName || a.name || a) : []);

  const year = record.pubYear ? Number(record.pubYear) : null;
  const cleanDoi = doi ? String(doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '') : null;

  return {
    source: 'biorxiv',
    sourceRecordId: cleanDoi || record.id || record.title,
    doi: cleanDoi,
    title: record.title,
    authors: authors.filter(Boolean),
    abstract: record.abstractText || null,
    venue: 'bioRxiv',
    publisher: 'Cold Spring Harbor Laboratory',
    year,
    publication_date: record.firstPublicationDate || (year ? `${year}-01-01` : null),
    kind: 'preprint',
    documentType: 'preprint',
    peerReviewed: false,
    peerReviewStatus: 'preprint',
    isOpenAccess: true,
    oa_status: 'green',
    openAccessStatus: 'green',
    pdfUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}.full.pdf` : null,
    fullTextUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}` : null,
    landingUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}` : null,
    externalUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}` : null,
    keywords: []
  };
}

function mapCshlRecord(item) {
  if (!item || !item.title) return null;
  const cleanDoi = item.doi ? String(item.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '') : null;
  const authors = item.authors ? String(item.authors).split(/\s*;\s*/) : [];
  const year = item.date ? Number(String(item.date).slice(0, 4)) : null;

  return {
    source: 'biorxiv',
    sourceRecordId: cleanDoi || item.title,
    doi: cleanDoi,
    title: item.title,
    authors: authors.filter(Boolean),
    abstract: item.abstract || null,
    venue: 'bioRxiv',
    publisher: 'Cold Spring Harbor Laboratory',
    year,
    publication_date: item.date || (year ? `${year}-01-01` : null),
    kind: 'preprint',
    documentType: 'preprint',
    peerReviewed: false,
    peerReviewStatus: 'preprint',
    isOpenAccess: true,
    oa_status: 'green',
    openAccessStatus: 'green',
    pdfUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}.full.pdf` : null,
    fullTextUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}` : null,
    landingUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}` : null,
    externalUrl: cleanDoi ? `https://www.biorxiv.org/content/${cleanDoi}` : null,
    keywords: item.category ? [item.category] : []
  };
}

function createBiorxivSource() {
  return makeSource({
    id: 'biorxiv',
    label: 'bioRxiv',
    tier: 2,
    needs: [],
    home: 'https://www.biorxiv.org',
    note: 'Preprints in biological sciences from Cold Spring Harbor Laboratory.',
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
      if (!query) return failed('biorxiv', 'invalid', 'no query');

      const searchQuery = `SRC:PPR AND (PUBLISHER:"bioRxiv" OR BOOK_PUBLISHER:"bioRxiv") AND (${query})`;
      const url = `${EPMC_API}?query=${encodeURIComponent(searchQuery)}&format=json&pageSize=${limit}&resultType=core`;

      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (bioRxiv Connector)' },
        timeoutMs: 20000
      });

      if (!res.ok) return failed('biorxiv', res.reason);
      const items = (res.json && res.json.resultList && res.json.resultList.result) || [];
      const records = items.map(mapEpmcRecord).filter(Boolean);
      return ok('biorxiv', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const doi = ids.doi;
      if (!doi) return null;
      const cleanDoi = String(doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
      const url = `${CSHL_API}/${encodeURIComponent(cleanDoi)}`;

      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (bioRxiv Connector)' },
        timeoutMs: 15000
      });

      if (!res.ok) return { error: res.reason, record: null };
      const collection = (res.json && res.json.collection) || [];
      if (!collection.length) return { error: 'invalid', record: null };
      const record = mapCshlRecord(collection[collection.length - 1]); // latest version
      return { error: record ? null : 'invalid', record };
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      const doi = record.doi;
      return doi ? `https://www.biorxiv.org/content/${doi}.full.pdf` : null;
    }
  });
}

module.exports = { createBiorxivSource, mapEpmcRecord, mapCshlRecord };
