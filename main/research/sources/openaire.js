/* ============================================================================
   OpenAIRE — European research outputs, open-access by design.

   OpenAIRE aggregates European repository and funder outputs and returns rich
   record-level metadata with open-access locations, no key required. It is a
   good counterweight to the US-centric sources and a reliable open-access feed.

   Docs: https://develop.openaire.eu/
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://api.openaire.eu/graph/v1/researchProducts';

function mapResult(entry) {
  if (!entry || !entry.mainTitle) return null;
  const doi = (Array.isArray(entry.pids) ? entry.pids : []).find((pid) => pid && pid.scheme === 'doi');
  const description = Array.isArray(entry.descriptions) && entry.descriptions[0]
    ? String(entry.descriptions[0]).replace(/<[^>]+>/g, ' ').trim()
    : null;
  const subjectLabels = (Array.isArray(entry.subjects) ? entry.subjects : [])
    .map((subject) => subject && subject.subject && subject.subject.value)
    .filter(Boolean);
  return {
    doi: doi && doi.value,
    title: entry.mainTitle,
    authors: (Array.isArray(entry.authors) ? entry.authors : []).map((author) => author.fullName || author.name).filter(Boolean),
    year: entry.publicationDate ? Number(String(entry.publicationDate).slice(0, 4)) : null,
    publication_date: entry.publicationDate ? String(entry.publicationDate).slice(0, 10) : null,
    abstract: description,
    venue: entry.container && (entry.container.title || entry.container.name) || null,
    publisher: entry.publisher || null,
    keywords: subjectLabels,
    subjects: subjectLabels,
    landingUrl: null,
    pdfUrl: null,
    isOpenAccess: Boolean(entry.bestAccessRight && entry.bestAccessRight.classname && /open/i.test(String(entry.bestAccessRight.classname))),
    oa_status: entry.bestAccessRight && entry.bestAccessRight.classname || null,
    kind: entry.type || 'publication'
  };
}

function createOpenaireSource() {
  return makeSource({
    id: 'openaire',
    label: 'OpenAIRE',
    tier: 1,
    needs: [],
    home: 'https://explore.openaire.eu',
    note: 'European research publications and repositories, open access by design.',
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
      if (!query) return failed('openaire', 'invalid', 'no query');
      // The Graph API's paging parameter is `pageSize`; `size` is a 400 with the
      // list of valid parameters, which is how this was found.
      const url = `${API}?search=${encodeURIComponent(query)}&type=publication&pageSize=${limit}`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 12000 });
      if (!res.ok) return failed('openaire', res.reason);
      const results = (res.json.results || []).map(mapResult).filter((entry) => entry && entry.title);
      return ok('openaire', results);
    },

    async byIdentifier(ctx, ids = {}) {
      const doi = ids.doi;
      if (!doi) return null;
      const url = `${API}?pid=${encodeURIComponent(doi)}&type=publication&pageSize=1`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 12000 });
      if (!res.ok) return { error: res.reason, record: null };
      const results = (res.json.results || []).map(mapResult).filter((entry) => entry && entry.title);
      return { error: results.length ? null : 'invalid', record: results[0] || null };
    }
  });
}

module.exports = { createOpenaireSource, mapResult };