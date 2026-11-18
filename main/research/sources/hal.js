/* ============================================================================
   HAL — the French open research archive.

   HAL is one of the largest institutional open archives in the world and its
   unkeyed API returns structured metadata with open-access PDFs. Included as a
   tier-2 source partly for coverage and partly because it is a canonical
   *institutional repository* — the kind of place the brief asks to connect to.

   Docs: https://api.archives-ouvertes.fr/docs/search/
   ========================================================================== */

const { getJson, makeSource, clampLimit, orQuery, failed, ok } = require('./common');

const API = 'https://api.archives-ouvertes.fr/search';

function mapRecord(record) {
  if (!record) return null;
  const file = (record.file || []).find((entry) => /pdf/i.test(entry.mime_type || entry.format || ''));
  return {
    title: Array.isArray(record.title) ? record.title[0] : record.title,
    abstract: Array.isArray(record.abstract) ? record.abstract[0] : record.abstract,
    authors: (record.authFullName || record.authId || []).filter(Boolean),
    year: record.producedDate_s ? Number(String(record.producedDate_s).slice(0, 4)) : record.year_s,
    publication_date: record.producedDate_s || record.submittedDate_s,
    doi: record.doiId_s || record.doiId || null,
    arxivId: record.arxivId || null,
    pmcid: record.pmcId || null,
    venue: record.journalTitle_s || (record.journal && record.journal.title) || null,
    publisher: record.publisher || null,
    isOpenAccess: Boolean(record.uri_s || file),
    pdfUrl: file && file.uri,
    landingUrl: record.uri_s || (record.links && record.links[0]),
    license: record.license,
    keywords: (record.keyword_s || record.keyword || []).filter(Boolean)
  };
}

function createHalSource() {
  return makeSource({
    id: 'hal',
    label: 'HAL Open Science',
    tier: 2,
    needs: [],
    home: 'https://hal.science',
    note: 'Institutional open archive.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = orQuery(params, { max: 3 });
      if (!query) return failed('hal', 'invalid', 'no query');
      const url = `${API}?q=${encodeURIComponent(`text:(${query})`)}&rows=${limit}&fl=title_s,title,abstract_s,abstract,authFullName_s,producedDate_s,doiId_s,doiId,arxivId,pmcId,journalTitle_s,publisher,uri_s,file,license,keyword_s,keyword`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('hal', res.reason);
      return ok('hal', (res.json.response && res.json.response.docs || []).map(mapRecord).filter((entry) => entry && entry.title));
    }
  });
}

module.exports = { createHalSource, mapRecord };