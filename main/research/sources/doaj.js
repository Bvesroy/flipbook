/* ============================================================================
   DOAJ — the Directory of Open Access Journals.

   DOAJ indexes only open-access journals, which makes it the cleanest possible
   source for the "verified open access" category: a paper found here is, by
   definition, from a journal the directory vetted. Its search is full-text over
   the article metadata and needs no key.

   Docs: https://doaj.org/api/v2
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://doaj.org/api/v2/search/articles';

function mapRecord(record) {
  if (!record || !record.bibjson) return null;
  const bib = record.bibjson;
  const ids = bib.identifier || [];
  const doi = ids.find((entry) => /^doi$/i.test(entry.type)) || null;
  const pdfLink = (bib.link || []).find((entry) => /fulltext|pdf/i.test(entry.content_type || '')) || null;
  return {
    title: bib.title,
    abstract: bib.abstract,
    doi: doi && doi.id,
    year: bib.year,
    venue: bib.journal && bib.journal.title,
    publisher: bib.journal && bib.journal.publisher,
    authors: (bib.author || []).map((author) => [author.givenname, author.familyname].filter(Boolean).join(' ') || author.name).filter(Boolean),
    isOpenAccess: true,
    oa_status: 'gold',
    pdfUrl: pdfLink && pdfLink.url,
    landingUrl: bib.journal && bib.journal.title ? null : null,
    keywords: bib.keyword || [],
    subjects: (bib.subject || []).map((entry) => entry.term)
  };
}

function createDoajSource() {
  return makeSource({
    id: 'doaj',
    label: 'DOAJ',
    tier: 1,
    needs: [],
    home: 'https://doaj.org',
    note: 'Articles from journals verified as open access.',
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
      if (!query) return failed('doaj', 'invalid', 'no query');
      // DOAJ v2 puts the search phrase in the path, not a query parameter:
      // /api/v2/search/articles/{query}.
      const url = `${API}/${encodeURIComponent(query)}?pageSize=${limit}&page=1`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('doaj', res.reason);
      const results = (res.json.results || []).map(mapRecord).filter(Boolean);
      return ok('doaj', results);
    },

    async byIdentifier(ctx, ids = {}) {
      const id = ids.doi || ids.id;
      if (!id) return null;
      const url = `${API}/${encodeURIComponent(id)}?pageSize=1`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 15000 });
      if (!res.ok) return { error: res.reason, record: null };
      const results = (res.json.results || []).map(mapRecord).filter(Boolean);
      return { error: results.length ? null : 'invalid', record: results[0] || null };
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      return record.pdfUrl || null;
    }
  });
}

module.exports = { createDoajSource, mapRecord };