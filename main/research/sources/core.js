/* ============================================================================
   CORE — open-access search, keyed.

   CORE aggregates open-access repositories, and it is the only tier-1 source
   whose *primary* signal is that the full text is legally available. That makes
   it the anchor of the "Open Access Papers" category rather than just another
   metadata feed. It needs a free API key (secret `core`), so it is disabled
   until one is configured and the engine keeps working without it.

   Docs: https://api.core.ac.uk/docs/v3
   ========================================================================== */

const { getJson, makeSource, clampLimit, queryText, failed, ok } = require('./common');

const API = 'https://api.core.ac.uk/v3/search/works';

function mapRecord(record) {
  if (!record) return null;
  return {
    title: record.title,
    abstract: record.abstract,
    year: record.yearPublished,
    doi: record.doi,
    authors: (record.authors || []).map((author) => author.name || author),
    downloadUrl: record.downloadUrl,
    publishedDate: record.publishedDate,
    publishers: record.publishers && record.publishers[0],
    coreId: record.id,
    citedByCount: record.citedByCount,
    language: record.language && record.language.name,
    openAccess: record.openAccess,
    fullTextIdentifier: record.fullTextIdentifier,
    sourceUrl: record.sourceFulltextUrls && record.sourceFulltextUrls[0]
  };
}

function createCoreSource() {
  return makeSource({
    id: 'core',
    label: 'CORE',
    tier: 1,
    needs: ['key'],
    home: 'https://core.ac.uk',
    note: 'Open-access repository search. Needs a free CORE API key.',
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
      const key = ctx.secrets && (ctx.secrets.core || ctx.secrets.coreApiKey);
      if (!key) return failed('core', 'auth', 'missing key');
      const limit = clampLimit(params.limit);
      const query = queryText(params, 'query');
      if (!query) return failed('core', 'invalid', 'no query');
      const url = `${API}?q=${encodeURIComponent(query)}&limit=${limit}`;
      const res = await getJson(ctx, url, { headers: { authorization: `Bearer ${key}`, 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 20000 });
      if (!res.ok) return failed('core', res.reason);
      const results = (res.json.results || []).map(mapRecord).filter(Boolean);
      return ok('core', results);
    },

    async byIdentifier(ctx, ids = {}) {
      const id = ids.coreId || ids.doi;
      if (!id) return null;
      const key = ctx.secrets && (ctx.secrets.core || ctx.secrets.coreApiKey);
      if (!key) return { error: 'auth', record: null };
      const url = `https://api.core.ac.uk/v3/works/${encodeURIComponent(id)}`;
      const res = await getJson(ctx, url, { headers: { authorization: `Bearer ${key}`, 'user-agent': 'Flipbook/1.0 (research discovery)' }, timeoutMs: 15000 });
      if (!res.ok) return { error: res.reason, record: null };
      const record = mapRecord(res.json);
      return { error: record ? null : 'invalid', record };
    },

    resolveDownloadUrl(record) {
      if (!record) return null;
      return record.downloadUrl || record.pdfUrl || null;
    }
  });
}

module.exports = { createCoreSource, mapRecord };