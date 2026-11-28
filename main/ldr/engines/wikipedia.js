/* ============================================================================
   LDR engine: Wikipedia (MediaWiki opensearch API).

   Contract: main/ldr/engines/<id>.js — no keys, no direct network, never
   throws across IPC. All requests go through ctx.http.getJson and every
   returned URL is checked against contracts.assertPublicUrl by the caller.
   ========================================================================== */
'use strict';

const contracts = require('../contracts');

const ID = 'wikipedia';
const LABEL = 'Wikipedia';
const API = 'https://en.wikipedia.org/w/api.php';

function log(ctx, message) {
  if (ctx && typeof ctx.log === 'function') {
    try { ctx.log(message); } catch (_) { /* logging must never break an engine */ }
  }
}

/** Accept both the http.js envelope ({ok,json}) and bare-payload test stubs. */
function payloadOf(result, ctx) {
  if (!result || typeof result !== 'object') return null;
  if (result.ok === false) {
    log(ctx, `[ldr:${ID}] request failed: ${result.error || result.code || 'unknown error'}`);
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(result, 'json')) return result.json || null;
  return result;
}

function webAllowed(egress) {
  if (!egress) return true;
  if (typeof egress === 'string') return egress === 'public' || egress === 'unprotected' || egress === 'adaptive';
  if (typeof egress !== 'object') return true;
  if (egress.allowed === false) return false;
  const descriptor = egress.descriptor && typeof egress.descriptor === 'object' ? egress.descriptor : egress;
  return descriptor.allowWeb !== false;
}

function limitOf(ctx) {
  const raw = ctx && ctx.limit;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 10;
  return Math.max(1, Math.min(50, Math.floor(value)));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' };

function plainText(raw) {
  return String(raw == null ? '' : raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
      const key = name.toLowerCase();
      if (ENTITIES[key] != null) return ENTITIES[key];
      if (/^#x/i.test(name)) return String.fromCodePoint(parseInt(name.slice(2), 16) || 0);
      if (/^#/.test(name)) return String.fromCodePoint(parseInt(name.slice(1), 10) || 0);
      return whole;
    })
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

function cleanUrl(raw, httpsOnly) {
  try {
    return contracts.assertPublicUrl(raw, httpsOnly ? { httpsOnly: true } : {});
  } catch (_) {
    return null;
  }
}

function titleToUrl(title) {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(String(title).replace(/\s+/g, '_'))}`;
}

/** Normalise an opensearch tuple or a query.list=search response. */
function toResults(payload, limit) {
  const rows = [];

  if (Array.isArray(payload)) {
    // opensearch: [ query, titles[], descriptions[], urls[] ]
    const titles = Array.isArray(payload[1]) ? payload[1] : [];
    const descriptions = Array.isArray(payload[2]) ? payload[2] : [];
    const urls = Array.isArray(payload[3]) ? payload[3] : [];
    for (let i = 0; i < titles.length && rows.length < limit; i += 1) {
      const url = cleanUrl(urls[i] || titleToUrl(titles[i]), true);
      if (!url) continue;
      rows.push({ title: plainText(titles[i]) || url, url, snippet: plainText(descriptions[i]), source: ID });
    }
    return rows;
  }

  if (payload && typeof payload === 'object') {
    const found = payload.query && Array.isArray(payload.query.search)
      ? payload.query.search
      : (Array.isArray(payload.results) ? payload.results : []);
    for (const item of found) {
      if (rows.length >= limit) break;
      if (!item || typeof item !== 'object') continue;
      const title = plainText(item.title);
      const candidate = item.fullurl || item.url || (title ? titleToUrl(title) : '');
      const url = cleanUrl(candidate, true);
      if (!url) continue;
      const row = { title: title || url, url, snippet: plainText(item.snippet || item.extract || item.description), source: ID };
      const publishedAt = item.timestamp || item.publishedAt;
      if (typeof publishedAt === 'string' && publishedAt) row.publishedAt = publishedAt;
      rows.push(row);
    }
  }

  return rows;
}

async function search(query, ctx) {
  try {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const q = typeof query === 'string' ? query.trim() : '';
    if (!q) return [];
    if (!webAllowed(c.egress)) {
      log(c, `[ldr:${ID}] skipped: egress descriptor does not allow web engines.`);
      return [];
    }
    if (!c.http || typeof c.http.getJson !== 'function') {
      log(c, `[ldr:${ID}] skipped: no HTTP client was supplied.`);
      return [];
    }
    const limiter = c.rateLimiter;
    if (limiter && typeof limiter.take === 'function') {
      try { await limiter.take(ID); } catch (_) { /* best-effort only */ }
    }

    const limit = limitOf(c);
    const url = `${API}?${new URLSearchParams({
      action: 'opensearch',
      search: q,
      limit: String(limit),
      namespace: '0',
      format: 'json',
      origin: '*'
    })}`;
    const options = c.signal ? { signal: c.signal } : undefined;
    const result = await c.http.getJson(url, options);
    const payload = payloadOf(result, c);
    if (payload == null) return [];
    const rows = toResults(payload, limit);
    if (!rows.length) log(c, `[ldr:${ID}] no results for: ${q}`);
    return rows;
  } catch (err) {
    log(c, `[ldr:${ID}] search failed: ${(err && err.message) || String(err)}`);
    return [];
  }
}

module.exports = {
  id: ID,
  label: LABEL,
  kind: 'web',
  public: true,
  requiresKey: false,
  search
};
