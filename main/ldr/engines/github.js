/* ============================================================================
   Local Deep Research bridge — GitHub repository search engine.

   Uses only the shared HTTP client and the pure contract guards. The token is
   optional: GitHub allows unauthenticated search at a lower rate limit, so a
   keyless run is still honest rather than fabricated. Never throws.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const ID = 'github';
const API = 'https://api.github.com/search/repositories';
const DEFAULT_LIMIT = 20;
const MAX_PER_PAGE = 100;

function log(ctx, message) {
  try {
    if (ctx && typeof ctx.log === 'function') ctx.log(`[ldr:${ID}] ${message}`);
  } catch (_) { /* logging is optional */ }
}

/** Read both flat dotted keys and one nested object, never throwing. */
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
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(MAX_PER_PAGE, Math.floor(n))) : DEFAULT_LIMIT;
}

function clean(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Validate + dedupe one result. A bad URL is dropped, never returned. */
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
  label: 'GitHub',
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
      const token = clean(read('engines.github.token', ''), 200);
      const headers = {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28'
      };
      if (token) headers.authorization = `Bearer ${token}`;

      const url = `${API}?q=${encodeURIComponent(q)}&per_page=${limit}&sort=stars&order=desc`;
      const res = await ctx.http.getJson(url, { headers, signal: ctx.signal });
      if (!res || !res.ok) {
        log(ctx, `search failed${res && res.code ? ` (${res.code}${res.status ? ` ${res.status}` : ''})` : ''}`);
        return results;
      }

      const items = res.json && Array.isArray(res.json.items) ? res.json.items : [];
      for (const item of items) {
        if (results.length >= limit) break;
        if (!item || typeof item !== 'object') continue;
        addResult(results, seen, ctx, {
          title: item.full_name,
          url: item.html_url,
          snippet: item.description,
          publishedAt: item.updated_at
        });
      }
    } catch (err) {
      log(ctx, `search error: ${err && err.message ? err.message : String(err)}`);
    }
    return results.slice(0, limit);
  }
};
