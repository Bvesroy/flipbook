/* ============================================================================
   IEEE Xplore API — engineering and computer science.

   IEEE's API needs an institutional API key (`ieee`) and is gated by licensing,
   which is exactly the "subject to API access and licensing" caveat the brief
   called out. It is implemented so it is ready the moment a key exists, and it
   is disabled — without complaint — until then. The engine is designed to lose
   any one source without noticing.

   Docs: https://developer.ieee.org/docs
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://ieeexploreapi.ieee.org/api/v1/search/articles';

function mapRecord(record) {
  if (!record) return null;
  return {
    title: record.title,
    abstract: record.abstract,
    authors: record.authors && record.authors.authors ? record.authors.authors.map((author) => author.full_name || author.author_name) : [],
    year: record.publication_year,
    publication_date: record.publication_date,
    venue: record.publication_title || record.publication,
    publisher: record.publisher,
    doi: record.doi,
    isOpenAccess: record.is_open_access === '1' || record.is_open_access === 'true',
    openAccessFlag: record.is_open_access,
    pdfUrl: record.pdf_url,
    keywords: record.keywords ? record.keywords.keyword.map((entry) => entry.keyword || entry.kwd).filter(Boolean) : [],
    landingUrl: record.html_url
  };
}

function createIeeeSource() {
  return makeSource({
    id: 'ieee',
    label: 'IEEE Xplore',
    tier: 1,
    needs: ['key'],
    home: 'https://ieeexplore.ieee.org',
    note: 'Engineering and computer science. Needs an IEEE Xplore API key.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const key = ctx.secrets && (ctx.secrets.ieee || ctx.secrets.ieeeApiKey);
      if (!key) return failed('ieee', 'auth', 'missing key');
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('ieee', 'invalid', 'no query');
      const url = `${API}?apikey=${encodeURIComponent(key)}&querytext=${encodeURIComponent(query)}&max_records=${limit}&format=json`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('ieee', res.reason);
      const articles = (res.json.articles || []).map(mapRecord).filter(Boolean);
      return ok('ieee', articles);
    }
  });
}

module.exports = { createIeeeSource, mapRecord };