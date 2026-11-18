/* ============================================================================
   OSF Preprints — open science preprints.

   The Center for Open Science hosts preprints from several discipline-specific
   servers, all served through one unkeyed API. Tier 2: good coverage of early
   and interdisciplinary work, weak citation data.

   Docs: https://developer.osf.io/v2/
   ========================================================================== */

const { getJson, makeSource, clampLimit, termList, failed, ok } = require('./common');

const API = 'https://api.osf.io/v2/preprints/';

function mapRecord(record) {
  if (!record) return null;
  const attributes = record.attributes || {};
  return {
    title: attributes.title || '',
    abstract: attributes.description || null,
    authors: (record.relationships && record.relationships.authors ? null : []),
    year: attributes.date_created ? Number(String(attributes.date_created).slice(0, 4)) : null,
    publication_date: attributes.date_published || attributes.date_created || null,
    venue: attributes.original_publication_date ? null : (record.relationships && record.relationships.provider && record.relationships.provider.links && record.relationships.provider.links.self),
    isOpenAccess: true,
    oa_status: 'repository',
    landingUrl: attributes.article_doi ? null : record.links && record.links.html,
    doi: attributes.article_doi || null,
    keywords: attributes.tags || [],
    pdfUrl: null
  };
}

function createOsfSource() {
  return makeSource({
    id: 'osf',
    label: 'OSF Preprints',
    tier: 2,
    needs: [],
    home: 'https://osf.io/preprints',
    note: 'Open science preprints.',
    capabilities: { search: true, byIdentifier: false, references: false, citations: false, openAccess: true },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      // OSF filters titles, not abstracts, so the query is the anchor title when
      // there is one and the first keyphrase otherwise.
      const terms = termList(params, 1);
      const query = String(params.title || terms[0] || '').trim();
      if (!query) return failed('osf', 'invalid', 'no query');
      // A title filter is an exact-ish match; trimming to the first six words
      // keeps a long title from filtering every result out.
      const trimmed = query.split(/\s+/).slice(0, 6).join(' ');
      const url = `${API}?filter[title]=${encodeURIComponent(trimmed)}&page[size]=${limit}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('osf', res.reason);
      return ok('osf', (res.json.data || []).map(mapRecord).filter((entry) => entry && entry.title));
    }
  });
}

module.exports = { createOsfSource, mapRecord };