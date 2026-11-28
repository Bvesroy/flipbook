/* ============================================================================
   Local Deep Research bridge — Wikinews search engine.

   The en.wikinews.org MediaWiki API is fully public; `origin=*` is sent as the
   protocol requires. Article URLs are built from page titles and still pass
   through contracts.assertPublicUrl before they are returned. Never throws.
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const ID = 'wikinews';
const API = 'https://en.wikinews.org/w/api.php';
const BASE = 'https://en.wikinews.org/wiki/';
const DEFAULT_LIMIT = 20;
const MAX_SRLIMIT = 50;

function log(ctx, message) {
  try {
    if (ctx && typeof ctx.log === 'function') ctx.log(`[ldr:${ID}] ${message}`);
  } catch (_) { /* logging is optional */ }
}

function queryOf(raw) {
  const q = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  return q && q.length <= 500 ? q : '';
}

function limitOf(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.min(MAX_SRLIMIT, Math.floor(n))) : DEFAULT_LIMIT;
}

function clean(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** MediaWiki snippets contain markup and HTML entities; keep the readable text. */
function stripMarkup(value) {
  let text = String(value == null ? '' : value)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'")
    .replace(/&#x0*27;/gi, "'");
  return clean(text, 600);
}

function articleUrl(title) {
  const page = clean(title, 300).replace(/\s+/g, '_');
  return page ? `${BASE}${encodeURIComponent(page)}` : '';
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
  label: 'Wikinews',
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

      const params = new URLSearchParams({
        action: 'query',
        list: 'search',
        srsearch: q,
        srnamespace: '0',
        srlimit: String(limit),
        srprop: 'snippet|timestamp',
        format: 'json',
        origin: '*'
      });
      const res = await ctx.http.getJson(`${API}?${params.toString()}`, { signal: ctx.signal });
      if (!res || !res.ok) {
        log(ctx, `search failed${res && res.code ? ` (${res.code}${res.status ? ` ${res.status}` : ''})` : ''}`);
        return results;
      }

      const pages = res.json && res.json.query && Array.isArray(res.json.query.search)
        ? res.json.query.search
        : [];
      for (const item of pages) {
        if (results.length >= limit) break;
        if (!item || typeof item !== 'object') continue;
        addResult(results, seen, ctx, {
          title: item.title,
          url: articleUrl(item.title),
          snippet: stripMarkup(item.snippet),
          publishedAt: item.timestamp
        });
      }
    } catch (err) {
      log(ctx, `search error: ${err && err.message ? err.message : String(err)}`);
    }
    return results.slice(0, limit);
  }
};
