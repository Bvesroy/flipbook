/* ============================================================================
   BASE (Bielefeld Academic Search Engine) — multi-repository academic discovery.

   Operated by Bielefeld University Library, BASE is one of the world's most
   voluminous search engines especially for academic web resources, indexing
   over 300 million documents from thousands of repository and journal sources.

   Docs: https://www.base-search.net/about/en/services_api.php
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://api.base-search.net/cgi-bin/BaseHttpSearchInterface.fcgi';

function extractDoi(identifiers) {
  if (!identifiers) return null;
  const list = Array.isArray(identifiers) ? identifiers : [identifiers];
  for (const id of list) {
    if (!id) continue;
    const match = String(id).match(/10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/);
    if (match) return match[0];
  }
  return null;
}

function extractIsbn(identifiers) {
  if (!identifiers) return null;
  const list = Array.isArray(identifiers) ? identifiers : [identifiers];
  for (const id of list) {
    if (!id) continue;
    const clean = String(id).replace(/[^0-9X]/gi, '');
    if (clean.length === 10 || clean.length === 13) return clean;
  }
  return null;
}

function mapDoc(doc) {
  if (!doc) return null;
  const title = Array.isArray(doc.dctitle) ? doc.dctitle[0] : doc.dctitle;
  if (!title) return null;

  const rawAuthors = doc.dccreator || doc.dcauthor;
  const authors = Array.isArray(rawAuthors)
    ? rawAuthors
    : (rawAuthors ? [rawAuthors] : []);

  const abstract = Array.isArray(doc.dcdescription)
    ? doc.dcdescription.join(' ')
    : (doc.dcdescription || null);

  const year = doc.dcyear
    ? Number(String(Array.isArray(doc.dcyear) ? doc.dcyear[0] : doc.dcyear).slice(0, 4))
    : null;

  const venue = Array.isArray(doc.dcsource) ? doc.dcsource[0] : (doc.dcsource || null);
  const publisher = Array.isArray(doc.dcpublisher) ? doc.dcpublisher[0] : (doc.dcpublisher || null);
  const link = Array.isArray(doc.dclink) ? doc.dclink[0] : (doc.dclink || null);

  const doi = extractDoi(doc.dcdoi) || extractDoi(doc.dcidentifier) || extractDoi(doc.dclink);
  const isbn = extractIsbn(doc.dcidentifier);

  const isOpenAccess = doc.dcoa === 1 || doc.dcoa === '1' || doc.dcoa === true;
  const isPdf = Boolean(link && /\.pdf($|\?)/i.test(link));

  const subjects = Array.isArray(doc.dcsubject)
    ? doc.dcsubject
    : (doc.dcsubject ? [doc.dcsubject] : []);

  return {
    source: 'base',
    sourceRecordId: (Array.isArray(doc.dcidentifier) ? doc.dcidentifier[0] : doc.dcidentifier) || doi || link,
    title,
    authors,
    abstract,
    year,
    publication_date: year ? `${year}-01-01` : null,
    venue,
    publisher,
    doi,
    isbn,
    isOpenAccess,
    oa_status: isOpenAccess ? 'open' : null,
    openAccessStatus: isOpenAccess ? 'open' : 'unknown',
    peerReviewed: null,
    peerReviewStatus: 'unknown',
    kind: 'paper',
    documentType: (Array.isArray(doc.dctype) ? doc.dctype[0] : doc.dctype) || 'paper',
    landingUrl: link,
    externalUrl: link,
    pdfUrl: isPdf ? link : null,
    fullTextUrl: link,
    keywords: subjects
  };
}

function createBaseSource() {
  return makeSource({
    id: 'base',
    label: 'BASE',
    tier: 2,
    needs: [],
    home: 'https://www.base-search.net',
    note: 'Bielefeld Academic Search Engine indexing over 300 million scientific documents.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: true,
      downloadUrl: false,
      fullText: true
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('base', 'invalid', 'no query');

      const key = ctx.secrets && (ctx.secrets.base || ctx.secrets.baseApiKey);
      let url = `${API}?func=PerformSearch&query=${encodeURIComponent(query)}&format=json&hits=${limit}`;
      if (key) url += `&token=${encodeURIComponent(key)}`;

      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (BASE Connector)' },
        timeoutMs: 20000
      });

      if (!res.ok) return failed('base', res.reason);
      const docs = (res.json && res.json.response && res.json.response.docs) || [];
      const records = docs.map(mapDoc).filter(Boolean);
      return ok('base', records);
    },

    async byIdentifier(ctx, ids = {}) {
      const id = ids.doi || ids.isbn;
      if (!id) return null;

      const key = ctx.secrets && (ctx.secrets.base || ctx.secrets.baseApiKey);
      let url = `${API}?func=PerformSearch&query=${encodeURIComponent(id)}&format=json&hits=1`;
      if (key) url += `&token=${encodeURIComponent(key)}`;

      const res = await getJson(ctx, url, {
        headers: { 'user-agent': 'Flipbook/1.0 (BASE Connector)' },
        timeoutMs: 15000
      });

      if (!res.ok) return { error: res.reason, record: null };
      const docs = (res.json && res.json.response && res.json.response.docs) || [];
      const record = docs.length ? mapDoc(docs[0]) : null;
      return { error: record ? null : 'invalid', record };
    }
  });
}

module.exports = { createBaseSource, mapDoc };
