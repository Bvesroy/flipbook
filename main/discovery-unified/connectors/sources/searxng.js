/* SearXNG — metasearch against a user-configured instance (JSON API only). */
'use strict';

const S = require('../support');

const ID = 'searxng';
const NOTE = 'SearXNG queries a user-configured instance with format=json. Configure searxngUrl, settings["ldr.searxng.url"], or SEARXNG_URL; unavailable when unconfigured.';

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function validHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href.replace(/\/+$/, '');
  } catch (_) {
    return null;
  }
}

function resolveInstanceUrl(config, ctx) {
  let candidate = (config && config.searxngUrl) || (ctx && ctx.config && ctx.config.searxngUrl) || null;
  if (!candidate && ctx && ctx.settings) {
    if (typeof ctx.settings.get === 'function') {
      try { candidate = ctx.settings.get('ldr.searxng.url'); } catch (_) { candidate = null; }
    } else if (typeof ctx.settings === 'object') {
      candidate = ctx.settings['ldr.searxng.url'];
    }
  }
  if (!candidate) candidate = S.envValue('SEARXNG_URL', ctx);
  return validHttpUrl(candidate);
}

function resultDoc(item) {
  const url = validHttpUrl(item && item.url);
  if (!url) return null;
  const title = cleanText(item && item.title) || url;
  const snippet = cleanText((item && (item.content || item.snippet)) || '');
  const engines = Array.isArray(item && item.engines)
    ? item.engines.filter((e) => typeof e === 'string' && e)
    : (item && typeof item.engine === 'string' && item.engine ? [item.engine] : []);
  const thumb = validHttpUrl(item && (item.thumbnail || item.img_src));

  return {
    id: `${ID}:${url}`,
    kind: 'webpage',
    title,
    abstract: snippet,
    description: snippet,
    source: ID,
    sourceName: 'SearXNG',
    sourceUrl: url,
    sourceCategory: 'general',
    url,
    previewUrl: url,
    thumbnailUrl: thumb,
    publishedAt: (item && (item.publishedDate || item.publishedAt)) || null,
    availability: 'preview',
    openAccess: false,
    fileFormats: ['html'],
    keywords: engines,
    raw: item
  };
}

function createSearxngConnector(options = {}) {
  const config = (options && options.config) || {};

  return S.makeConnector({
    id: ID,
    name: 'SearXNG',
    category: 'general',
    capabilities: ['search', 'preview'],
    requiresAuth: false,
    authEnv: 'SEARXNG_URL',
    rateLimit: { requests: 2, perMs: 1000 },
    timeoutMs: 8000,
    enabledByDefault: true,
    availabilityNote: NOTE,

    async *search(query, ctx) {
      const base = resolveInstanceUrl(config, ctx);
      if (!base) {
        throw new S.ConnectorError(
          'SearXNG instance URL is not configured (set ldr.searxng.url or SEARXNG_URL).',
          'UNAUTHORIZED',
          { status: 'unavailable', availabilityNote: NOTE }
        );
      }
      const text = S.queryText(query);
      if (!text) throw new S.ConnectorError('Empty query', 'INVALID_RESPONSE');
      await S.waitForSlot(ctx, ID);
      const limit = S.limitFor(query, ctx, 20);
      const url = `${base}/search?${new URLSearchParams({ q: text, format: 'json' }).toString()}`;
      const res = await S.request(ctx, url, { timeoutMs: Number(ctx && ctx.timeoutMs) || 8000 });
      if (!res.json || typeof res.json !== 'object') {
        throw new S.ConnectorError('Unexpected SearXNG response', 'INVALID_RESPONSE');
      }
      if (res.json.error) {
        throw new S.ConnectorError(String(res.json.error), 'UPSTREAM');
      }
      const rows = res.json.results;
      if (!Array.isArray(rows)) {
        throw new S.ConnectorError('SearXNG response missing results array', 'INVALID_RESPONSE');
      }
      const docs = [];
      for (const item of rows) {
        if (docs.length >= limit) break;
        if (!item || typeof item !== 'object') continue;
        const mapped = resultDoc(item);
        if (!mapped) continue;
        const doc = S.normalizeRecord(item, ID, Object.assign({}, mapped, { endpoint: url }));
        doc.provenance = S.provenance(S.childCtx(ctx, ID, query), url, NOTE);
        docs.push(doc);
      }
      if (docs.length) yield docs;
    },

    async health(ctx) {
      const base = resolveInstanceUrl(config, ctx);
      if (!base) {
        return {
          ok: false,
          status: 'unavailable',
          availabilityNote: NOTE,
          detail: 'No SearXNG instance URL configured.'
        };
      }
      if (ctx && ctx.healthProbe === true) {
        try {
          await S.request(ctx, `${base}/search?${new URLSearchParams({ q: 'test', format: 'json' }).toString()}`, { timeoutMs: 5000 });
          return { ok: true, detail: `SearXNG reachable at ${base}` };
        } catch (err) {
          return { ok: false, detail: err.message, code: err.code };
        }
      }
      return { ok: true, status: 'ok', detail: `SearXNG instance configured (${base}); network not probed.` };
    },

    normalize(payload) {
      return S.normalizeRecord(payload, ID, resultDoc(payload) || payload);
    }
  });
}

module.exports = { createSearxngConnector };
