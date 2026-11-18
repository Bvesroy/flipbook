/* ============================================================================
   Zenodo — EU open research data and publications.

   Zenodo (CERN's repository) hosts software, datasets and publications with
   open-access files and a clean unkeyed API. It is a tier-2 source because it
   is repository-shaped rather than citation-shaped, but its records are
   unusually well-typed and it always knows whether a file is legally open.

   Docs: https://developers.zenodo.org/
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://zenodo.org/api/records';

function mapRecord(record) {
  if (!record || !record.metadata) return null;
  const metadata = record.metadata;
  const files = Array.isArray(record.files) ? record.files : [];
  const firstPdf = files.find((file) => /\.pdf$/i.test(file.key || ''));
  return {
    doi: metadata.doi || null,
    title: metadata.title || '',
    abstract: metadata.description ? String(metadata.description).replace(/<[^>]+>/g, ' ').trim() : null,
    authors: (metadata.creators || []).map((creator) => creator.name || creator.creator_name).filter(Boolean),
    year: metadata.publication_date ? Number(String(metadata.publication_date).slice(0, 4)) : null,
    publication_date: metadata.publication_date || null,
    venue: metadata.journal_title || metadata.type || null,
    publisher: metadata.publisher || null,
    isOpenAccess: metadata.access_right === 'open' || metadata.access_right === 'embargoed',
    oa_status: metadata.access_right,
    pdfUrl: firstPdf ? firstPdf.links && firstPdf.links.self : null,
    landingUrl: record.links && record.links.self_html || record.links && record.links.self || null,
    license: metadata.license && metadata.license.id,
    keywords: metadata.keywords || [],
    version: metadata.version || null
  };
}

function createZenodoSource() {
  return makeSource({
    id: 'zenodo',
    label: 'Zenodo',
    tier: 2,
    needs: [],
    home: 'https://zenodo.org',
    note: 'EU open research data and publications.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('zenodo', 'invalid', 'no query');
      const url = `${API}?q=${encodeURIComponent(query)}&size=${limit}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 12000 });
      if (!res.ok) return failed('zenodo', res.reason);
      return ok('zenodo', (res.json.hits && res.json.hits.hits || []).map(mapRecord).filter(Boolean));
    }
  });
}

module.exports = { createZenodoSource, mapRecord };