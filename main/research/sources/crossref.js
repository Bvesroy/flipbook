/* ============================================================================
   Crossref — DOI metadata, the citation-adjacent metadata authority.

   Crossref is where DOIs are minted, so its record of a DOI's title, authors,
   year and venue is the one the other sources are usually copying. It is also a
   search endpoint, though a weaker one than OpenAlex or Semantic Scholar, which
   is why it ranks lower for discovery but is used to resolve a DOI the other
   sources only returned a partial record for.

   `query.bibliographic` is Crossref's best single search: it matches the whole
   bibliographic record rather than just the title or author field.

   Docs: https://api.crossref.org/swagger-ui/index.html
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://api.crossref.org/works';

function mapItem(item) {
  if (!item || !item.DOI) return null;
  const author = (item.author || []).map((entry) => ([entry.given, entry.family].filter(Boolean).join(' ') || entry.name || '').trim()).filter(Boolean);
  const type = item.type || null;
  return {
    doi: item.DOI,
    title: (item.title && item.title[0]) || (item['container-title'] && item['container-title'][0]) || '',
    container_title: item['container-title'] && item['container-title'][0],
    publisher: item.publisher,
    author,
    issued: item.issued,
    published: item.published || item.issued,
    is_referenced_by_count: item['is-referenced-by-count'],
    abstract: item.abstract || null,
    link: item.link || null,
    URL: item.URL,
    type,
    ISBN: item.ISBN && item.ISBN[0],
    language: item.language
  };
}

function createCrossrefSource() {
  return makeSource({
    id: 'crossref',
    label: 'Crossref',
    tier: 1,
    needs: [],
    home: 'https://search.crossref.org',
    note: 'DOI metadata authority and bibliographic search.',
    capabilities: {
      search: true,
      byIdentifier: true,
      references: false,
      citations: false,
      openAccess: false,
      downloadUrl: false,
      fullText: true
    },

    async search(ctx, params = {}) {
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('crossref', 'invalid', 'no query');
      const rows = limit > 20 ? 20 : limit; // Crossref caps rows per request
      // No `select`: Crossref rejects the whole request with HTTP 400 when one
      // requested field is not selectable, and `is-referenced-by-count` is one
      // of them. A full payload is larger and always works.
      const url = `${API}?query.bibliographic=${encodeURIComponent(query)}`
        + `&rows=${rows}&mailto=flipbook%40example.com`;
      const res = await getJson(ctx, url, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery; mailto:flipbook@example.com)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('crossref', res.reason);
      const items = (res.json.message && res.json.message.items) || [];
      // Crossref's `select` does not strip authors reliably; mapItem guards.
      return ok('crossref', items.map(mapItem).filter(Boolean));
    },

    async byIdentifier(ctx, ids = {}) {
      const doi = ids.doi;
      if (!doi) return null;
      const res = await getJson(ctx, `${API}/${encodeURIComponent(doi)}`, { headers: { 'user-agent': 'Flipbook/1.0 (research discovery; mailto:flipbook@example.com)' }, timeoutMs: 20000 });
      if (!res.ok) return { error: res.reason, record: null };
      const item = res.json.message;
      if (!item || !item.DOI) return { error: 'invalid', record: null };
      return { error: null, record: mapItem(item) };
    }
  });
}

module.exports = { createCrossrefSource, mapItem };