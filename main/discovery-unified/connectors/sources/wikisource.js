/* MediaWiki search API — public metadata, links only (no file download). */
'use strict';

const S = require('../support');
const ID = 'wikisource';
const DEFAULT_API = 'https://en.wikipedia.org/w/api.php';
const NOTE = 'MediaWiki search as specified by the connector contract (default endpoint: en.wikipedia.org/w/api.php). Results are encyclopedia/article metadata with source links, not downloaded texts; per-work licensing must be checked on the linked page. Override with config.wikisourceApi for another MediaWiki installation.';

function pageDoc(page, api) {
  const title = page.title || '';
  const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
  return {
    id: `${ID}:${page.pageid || title}`,
    kind: 'document',
    title,
    abstract: typeof page.snippet === 'string' ? page.snippet.replace(/<[^>]+>/g, ' ').trim() : '',
    description: typeof page.snippet === 'string' ? page.snippet.replace(/<[^>]+>/g, ' ').trim() : '',
    sourceName: 'MediaWiki search',
    sourceUrl: url,
    sourceCategory: 'general',
    url,
    previewUrl: url,
    availability: 'preview',
    openAccess: false,
    fileFormats: ['html'],
    identifiers: page.pageid ? { mediawikiPageId: String(page.pageid) } : {},
    raw: page
  };
}

function createWikisourceConnector(options = {}) {
  const config = (options && options.config) || {};
  const api = config.wikisourceApi || DEFAULT_API;
  return S.makeConnector({
    id: ID,
    name: 'MediaWiki search',
    category: 'general',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 1, perMs: 1000 },
    timeoutMs: 8000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const url = `${api}?action=query&list=search&srsearch=${encodeURIComponent(text)}`
        + `&srlimit=${S.limitFor(query, ctx, 20)}&format=json&formatversion=2`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000 });
      const results = res.json && res.json.query && res.json.query.search;
      if (!Array.isArray(results)) throw new S.ConnectorError('Unexpected MediaWiki search response', 'INVALID_RESPONSE');
      const docs = results.map((page) => {
        const doc = S.normalizeRecord(page, ID, Object.assign({}, pageDoc(page, api), { endpoint: url }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
        return doc;
      });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `${api}?action=query&meta=siteinfo&format=json`, { timeoutMs: 5000 });
          return { ok: true, detail: 'MediaWiki API reachable' };
        } catch (err) { return { ok: false, detail: err.message, code: err.code }; }
      }
      return { ok: true, status: 'ok', detail: 'Public API configuration present; network not probed. ' + NOTE };
    },

    normalize(payload) { return S.normalizeRecord(payload, ID, payload && payload.pageid ? pageDoc(payload, api) : payload); }
  });
}

module.exports = { createWikisourceConnector };
