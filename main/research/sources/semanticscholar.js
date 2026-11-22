/* ============================================================================
   Semantic Scholar Graph API — semantic search, forward and backward citations.

   Semantic Scholar is the only tier-1 source here with both a real citation
   graph (references AND citations) and a paper-search endpoint, which makes it
   the backbone of the citation intelligence and the "foundational/derivative"
   categories. An unauthenticated client gets roughly one request per second;
   the domain limiter already carries that gap, and an optional key (secret
   `semanticscholar`) raises the ceiling.

   Field selection is deliberate: the paper endpoint is asked for exactly the
   fields the app reads, so responses stay small and the byte ceiling is never a
   surprise.

   Docs: https://api.semanticscholar.org/api-docs/graph
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok, yearsAgo } = require('./common');

const API = 'https://api.semanticscholar.org/graph/v1/paper';

const FIELDS = [
  'title', 'abstract', 'externalIds', 'openAccessPdf', 'publicationDate',
  'year', 'venue', 'authors', 'citationCount', 'influentialCitationCount',
  'referenceCount', 'journal', 'fieldsOfStudy', 'publicationTypes'
].join(',');

function headersFor(ctx) {
  const headers = { 'user-agent': 'Flipbook/1.0 (research discovery)' };
  const secrets = ctx.secrets || {};
  if (secrets.semanticscholar || secrets.semanticscholarApiKey) {
    headers['x-api-key'] = secrets.semanticscholar || secrets.semanticscholarApiKey;
  }
  return headers;
}

function mapSearchResult(record) {
  return {
    title: record.title,
    abstract: record.abstract,
    paperId: record.paperId,
    externalIds: record.externalIds,
    openAccessPdf: record.openAccessPdf,
    publicationDate: record.publicationDate,
    year: record.year,
    venue: record.venue && record.venue.displayName ? record.venue.displayName : record.venue,
    authors: record.authors,
    citationCount: record.citationCount,
    influentialCitationCount: record.influentialCitationCount,
    referenceCount: record.referenceCount,
    journal: record.journal,
    fieldsOfStudy: record.fieldsOfStudy,
    publicationTypes: record.publicationTypes
  };
}

function createSemanticScholarSource() {
  return makeSource({
    id: 'semanticscholar',
    label: 'Semantic Scholar',
    tier: 1,
    needs: [],
    home: 'https://www.semanticscholar.org',
    note: 'Semantic paper search with citation counts, influential references and an open-access PDF lookup.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: true,
      citations: true,
      openAccess: true,
      downloadUrl: true,
      fullText: true
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      if (record.pdfUrl) return record.pdfUrl;
      return (record.openAccessPdf && record.openAccessPdf.url) || null;
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('semanticscholar', 'invalid', 'no query');
      const url = `${API}/search?query=${encodeURIComponent(query)}`
        + `&fields=${FIELDS}&limit=${limit}&sort=relevance`;
      const res = await getJson(ctx, url, { headers: headersFor(ctx), timeoutMs: 15000 });
      if (!res.ok) return failed('semanticscholar', res.reason);
      return ok('semanticscholar', (res.json.data || []).map(mapSearchResult));
    },

    async byIdentifier(ctx, ids = {}) {
      const endpoint = ids.semanticScholarId
        ? `${API}/${encodeURIComponent(ids.semanticScholarId)}`
        : ids.doi
          ? `${API}/DOI:${encodeURIComponent(ids.doi)}`
          : ids.arxivId
            ? `${API}/arXiv:${encodeURIComponent(ids.arxivId)}`
            : ids.pmid
              ? `${API}/PMID:${encodeURIComponent(ids.pmid)}`
              : null;
      if (!endpoint) return null;
      const url = `${endpoint}?fields=${FIELDS}`;
      const res = await getJson(ctx, url, { headers: headersFor(ctx), timeoutMs: 15000 });
      if (!res.ok) return { error: res.reason, record: null };
      if (res.json.error || !res.json.title) return { error: res.json.error || 'invalid', record: null };
      return { error: null, record: mapSearchResult(res.json) };
    },

    /** Backward citations: what this paper references. */
    async references(ctx, ids = {}, params = {}) {
      const id = ids.semanticScholarId || (ids.doi ? `DOI:${ids.doi}` : ids.arxivId ? `arXiv:${ids.arxivId}` : null);
      if (!id) return failed('semanticscholar', 'unsupported', 'no identifier');
      const limit = clampLimit(params.limit || 40);
      const url = `${API}/${encodeURIComponent(id)}/references?fields=${FIELDS}&limit=${limit}`;
      const res = await getJson(ctx, url, { headers: headersFor(ctx), timeoutMs: 15000 });
      if (!res.ok) return failed('semanticscholar', res.reason);
      // references returns { data: [{ citingPaper, citedPaper }] }.
      const records = (res.json.data || [])
        .map((entry) => entry.citedPaper)
        .filter(Boolean)
        .map(mapSearchResult);
      return ok('semanticscholar', records);
    },

    /** Forward citations: what cites this paper. */
    async citations(ctx, ids = {}, params = {}) {
      const id = ids.semanticScholarId || (ids.doi ? `DOI:${ids.doi}` : ids.arxivId ? `arXiv:${ids.arxivId}` : null);
      if (!id) return failed('semanticscholar', 'unsupported', 'no identifier');
      const limit = clampLimit(params.limit || 40);
      // Only work from the last `params.maxAgeYears` years for the "newer"
      // category; the default window is long so foundational lists stay rich.
      const year = Number(params.yearFrom) || null;
      const fromDate = year ? `${year}-01-01` : params.recent ? yearsAgo(params.recent, ctx.now) : null;
      const dateFilter = fromDate ? `&fromPublicationDate=${fromDate}` : '';
      const url = `${API}/${encodeURIComponent(id)}/citations?fields=${FIELDS}&limit=${limit}${dateFilter}`;
      const res = await getJson(ctx, url, { headers: headersFor(ctx), timeoutMs: 15000 });
      if (!res.ok) return failed('semanticscholar', res.reason);
      const records = (res.json.data || [])
        .map((entry) => entry.citingPaper)
        .filter(Boolean)
        .map(mapSearchResult);
      return ok('semanticscholar', records);
    }
  });
}

module.exports = { createSemanticScholarSource, mapSearchResult, FIELDS };