/* ============================================================================
   Local Deep Research bridge — The Guardian Open Platform search engine.

   An API key is optional. Keyless requests are frequently rate-limited (401 /
   429); in that case the engine returns an honest empty list rather than
   inventing results. Never throws.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const ID = 'guardian';
const API = 'https://content.guardianapis.com/search';
const DEFAULT_LIMIT = 20;
const MAX_PAGE_SIZE = 50;

function log(ctx, message) {
  try {
    if (ctx && typeof ctx.log === 'function') ctx.log(`[ldr:${ID}] ${message}`);
  } catch (_) { /* logging is optional */ }
}

function readConfig(config) {
  const source = config && typeof config === 'object' ? config : {};
  const getter = typeof source.get === 'function' ? (key) => source.get(key) : null;

  function raw(key) {
    try {
      if (getter) return getter(key);
    } catch (_) { /* fall through to the object shape */ }
    return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
  }

  return function read(keyPath, fallback) {
    const direct = raw(keyPath);
    if (direct !== undefined && direct !== null && direct !== '') return direct;
    const parts = String(keyPath).split('.');
    let node = raw(parts[0]);
    for (let i = 1; i < parts.length && node && typeof node === 'object'; i += 1) {
      node = node[parts[i]];
    }
    return node !== undefined && node !== null && node !== '' ? node : fallback;
  };
}

function queryOf(raw) {
  const q = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  return q && q.length <= 500 ? q : '';
}

function limitOf(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(n))) : DEFAULT_LIMIT;
}

function clean(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function addResult(out, seen, ctx, raw) {
  let url;
  try {
    url = contracts.assertPublicUrl(raw.url);
  } catch (_) {
    log(ctx, `dropped result with an invalid or private URL: ${clean(raw.url, 160)}`);
    return false;
  }
  if (seen.has(url)) return false;
  seen.add(url);
  const entry = {
    title: clean(raw.title, 300) || url,
    url,
    snippet: clean(raw.snippet, 600),
    source: ID
  };
  if (raw.publishedAt) entry.publishedAt = clean(raw.publishedAt, 64);
  out.push(entry);
  return true;
}

module.exports = {
  id: ID,
  label: 'The Guardian',
  kind: 'web',
  public: true,
  requiresKey: false,

  async search(query, ctx) {
    const results = [];
    const seen = new Set();
    const limit = limitOf(ctx && ctx.limit);
    try {
      const q = queryOf(query);
      if (!q || !ctx || !ctx.http || typeof ctx.http.getJson !== 'function') return results;
      if (ctx.signal && ctx.signal.aborted) return results;

      if (ctx.rateLimiter && typeof ctx.rateLimiter.take === 'function') {
        try { await ctx.rateLimiter.take(ID); } catch (_) { /* pacing is best-effort */ }
      }
      if (ctx.signal && ctx.signal.aborted) return results;

      const read = readConfig(ctx.config);
      const key = clean(read('engines.guardian.apiKey', read('engines.guardian.key', '')), 200);

      const params = new URLSearchParams({
        q,
        'page-size': String(limit),
        'order-by': 'relevance',
        'show-fields': 'trailText,headline'
      });
      if (key) params.set('api-key', key);
      const url = `${API}?${params.toString()}`;

      const res = await ctx.http.getJson(url, { signal: ctx.signal });
      if (!res || !res.ok) {
        const status = res && res.status ? res.status : 0;
        // Keyless access is throttled; this is an expected, honest empty result.
        if (status === 401 || status === 429) log(ctx, `access limited (${status})${key ? '' : ' — no API key configured'}`);
        else log(ctx, `search failed${res && res.code ? ` (${res.code}${status ? ` ${status}` : ''})` : ''}`);
        return results;
      }

      const payload = res.json && res.json.response && typeof res.json.response === 'object'
        ? res.json.response
        : null;
      if (!payload || payload.status && payload.status !== 'ok') {
        log(ctx, `unexpected response status${payload && payload.status ? `: ${clean(payload.status, 60)}` : ''}`);
        return results;
      }

      const items = Array.isArray(payload.results) ? payload.results : [];
      for (const item of items) {
        if (results.length >= limit) break;
        if (!item || typeof item !== 'object') continue;
        const fields = item.fields && typeof item.fields === 'object' ? item.fields : {};
        addResult(results, seen, ctx, {
          title: item.webTitle,
          url: item.webUrl || item.webPath,
          snippet: fields.trailText || fields.headline || item.sectionName,
          publishedAt: item.webPublicationDate
        });
      }
    } catch (err) {
      log(ctx, `search error: ${err && err.message ? err.message : String(err)}`);
    }
    return results.slice(0, limit);
  }
};
