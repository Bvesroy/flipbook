/* Wikipedia — MediaWiki search with extracts, pageimages, and HTML/PDF links. */
'use strict';

const S = require('../support');

const ID = 'wikipedia';
const DEFAULT_API = 'https://en.wikipedia.org/w/api.php';
const NOTE = 'Wikipedia MediaWiki search returns CC-BY-SA-4.0 article metadata, summaries, thumbnails, and HTML/PDF links; no bulk scraping is performed. Override with config.wikipediaApi for another language or MediaWiki installation.';

function stripTags(value) {
  return String(value == null ? '' : value)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function httpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
}

function articleUrl(page) {
  const full = httpUrl(page && page.fullurl) || httpUrl(page && page.url);
  if (full) return full;
  const title = stripTags(page && page.title);
  if (!title) return 'https://en.wikipedia.org';
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
}

function pdfUrl(title) {
  const clean = stripTags(title);
  if (!clean) return null;
  return `https://en.wikipedia.org/api/rest_v1/page/pdf/${encodeURIComponent(clean.replace(/\s+/g, '_'))}`;
}

function pageDoc(page) {
  const title = stripTags(page && page.title);
  const url = articleUrl(page);
  const abstract = stripTags((page && (page.extract || page.snippet || page.description)) || '');
  const thumbnailUrl = httpUrl(page && page.thumbnail && page.thumbnail.source) || httpUrl(page && page.thumbnailUrl);
  const identifiers = {};
  if (page && page.pageid != null) identifiers.wikipediaPageId = String(page.pageid);
  if (title) identifiers.wikipediaTitle = title;

  return {
    id: `${ID}:${(page && page.pageid) || title || url}`,
    kind: 'article',
    title: title || url,
    abstract,
    description: abstract,
    source: ID,
    sourceName: 'Wikipedia',
    sourceUrl: url,
    sourceCategory: 'general',
    url,
    previewUrl: url,
    downloadUrl: pdfUrl(title),
    thumbnailUrl,
    license: 'CC-BY-SA-4.0',
    rights: 'Text available under CC-BY-SA-4.0; media files carry per-file licences',
    openAccess: true,
    availability: 'open_access',
    fileFormats: ['html', 'pdf'],
    publishedAt: (page && page.timestamp) || null,
    identifiers,
    raw: page
  };
}

function extractPages(json) {
  if (!json || typeof json !== 'object') return null;
  const q = json.query;
  if (!q || typeof q !== 'object') return [];
  if (Array.isArray(q.pages)) {
    return q.pages.slice().sort((a, b) => (Number(a && a.index) || 0) - (Number(b && b.index) || 0));
  }
  if (q.pages && typeof q.pages === 'object') {
    return Object.values(q.pages).sort((a, b) => (Number(a && a.index) || 0) - (Number(b && b.index) || 0));
  }
  if (Array.isArray(q.search)) return q.search;
  return null;
}

function createWikipediaConnector(options = {}) {
  const config = (options && options.config) || {};
  const api = config.wikipediaApi || DEFAULT_API;

  return S.makeConnector({
    id: ID,
    name: 'Wikipedia',
    category: 'general',
    capabilities: ['search', 'metadata', 'preview', 'pdf'],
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
        generator: 'search',
        gsrsearch: text,
        gsrnamespace: '0',
        gsrlimit: String(limit),
        prop: 'extracts|pageimages|info',
        inprop: 'url',
        exintro: '1',
        explaintext: '1',
        exsentences: '3',
        exlimit: 'max',
        piprop: 'thumbnail',
        pithumbsize: '320',
        redirects: '1',
        format: 'json',
        formatversion: '2',
        origin: '*'
      });
      const url = `${api}?${params.toString()}`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000 });
      if (res.json && res.json.error) {
        throw new S.ConnectorError(res.json.error.info || 'Wikipedia API error', 'UPSTREAM', res.json.error);
      }
      const pages = extractPages(res.json);
      if (!Array.isArray(pages)) throw new S.ConnectorError('Unexpected Wikipedia search response', 'INVALID_RESPONSE');
      const docs = pages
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
          return { ok: true, detail: 'Wikipedia API reachable' };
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

module.exports = { createWikipediaConnector };
