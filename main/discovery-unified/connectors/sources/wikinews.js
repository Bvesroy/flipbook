/* Wikinews — public MediaWiki news search API. */
'use strict';

const S = require('../support');

const ID = 'wikinews';
const DEFAULT_API = 'https://en.wikinews.org/w/api.php';
const NOTE = 'Wikinews MediaWiki search returns CC-BY-2.5 news article metadata and source links; per-article licensing can be verified on the linked page.';

function stripMarkup(value) {
  return String(value == null ? '' : value)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function pageDoc(page) {
  const title = stripMarkup(page && page.title);
  const url = title
    ? `https://en.wikinews.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`
    : 'https://en.wikinews.org';
  const snippet = stripMarkup((page && page.snippet) || '');
  const timestamp = (page && page.timestamp) || null;
  const yearMatch = typeof timestamp === 'string' ? /^(\d{4})/.exec(timestamp) : null;
  const identifiers = {};
  if (page && page.pageid != null) identifiers.wikinewsPageId = String(page.pageid);

  return {
    id: `${ID}:${(page && page.pageid) || title || url}`,
    kind: 'article',
    title: title || url,
    abstract: snippet,
    description: snippet,
    year: yearMatch ? Number(yearMatch[1]) : null,
    publishedAt: timestamp,
    source: ID,
    sourceName: 'Wikinews',
    sourceUrl: url,
    sourceCategory: 'general',
    url,
    previewUrl: url,
    license: 'CC-BY-2.5',
    rights: 'Wikinews articles are published under CC-BY-2.5 unless otherwise noted',
    availability: 'open_access',
    openAccess: true,
    fileFormats: ['html'],
    identifiers,
    raw: page
  };
}

function createWikinewsConnector(options = {}) {
  const config = (options && options.config) || {};
  const api = config.wikinewsApi || DEFAULT_API;

  return S.makeConnector({
    id: ID,
    name: 'Wikinews',
    category: 'general',
    capabilities: ['search', 'metadata', 'preview'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 2, perMs: 1000 },
    timeoutMs: 8000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const limit = Math.min(S.limitFor(query, ctx, 20), 50);
      const params = new URLSearchParams({
        action: 'query',
        list: 'search',
        srsearch: text,
        srnamespace: '0',
        srlimit: String(limit),
        srprop: 'snippet|timestamp',
        format: 'json',
        formatversion: '2',
        origin: '*'
      });
      const url = `${api}?${params.toString()}`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000 });
      const results = res.json && res.json.query && res.json.query.search;
      if (!Array.isArray(results)) throw new S.ConnectorError('Unexpected Wikinews search response', 'INVALID_RESPONSE');
      const docs = results
        .filter((page) => page && typeof page === 'object' && page.title)
        .map((page) => {
          const doc = S.normalizeRecord(page, ID, Object.assign({}, pageDoc(page), { endpoint: url }));
          doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
          return doc;
        });
      if (docs.length) yield docs;
    },

    async health(ctx) {
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `${api}?action=query&meta=siteinfo&format=json`, { timeoutMs: 5000 });
          return { ok: true, detail: 'Wikinews API reachable' };
        } catch (err) {
          return { ok: false, detail: err.message, code: err.code };
        }
      }
      return { ok: true, status: 'ok', detail: 'Public API configured; network not probed. ' + NOTE };
    },

    normalize(payload) {
      return S.normalizeRecord(payload, ID, payload && (payload.title || payload.pageid) ? pageDoc(payload) : payload);
    }
  });
}

module.exports = { createWikinewsConnector };
