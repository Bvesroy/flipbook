/* ============================================================================
   LDR engine: Google, via SerpAPI or Programmable Search Engine. Keys are read
   only from config and are never logged or embedded in a result.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'google';

function readConfig(config, key) {
  try {
    if (config && typeof config.get === 'function') return config.get(key);
  } catch (_) { /* ignore */ }
  return undefined;
}
function redact(text, secrets) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[redacted]');
  return out.replace(/([?&](?:api_key|key)=)[^&\s]+/gi, '$1[redacted]');
}
function limitOf(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.max(1, Math.min(20, Math.floor(n)));
}

async function search(query, ctx) {
  const c = ctx || {};
  if (!c.http || typeof c.http.getJson !== 'function') return [];
  const mode = String(readConfig(c.config, 'engines.google.mode') || 'serpapi').toLowerCase();
  const key = readConfig(c.config, 'engines.google.apiKey') || readConfig(c.config, 'engines.google.key');
  const cx = readConfig(c.config, 'engines.google.cx');
  const log = (msg) => { try { if (typeof c.log === 'function') c.log(redact(msg, [key, cx])); } catch (_) {} };
  if (!key) { log(`[ldr:${ID}] no API key configured`); return []; }

  let url;
  if (mode === 'programmable' || mode === 'customsearch' || mode === 'cse') {
    if (!cx) { log(`[ldr:${ID}] programmable search needs a search engine id (cx)`); return []; }
    url = `https://www.googleapis.com/customsearch/v1?q=${encodeURIComponent(query)}&key=${encodeURIComponent(key)}&cx=${encodeURIComponent(cx)}&num=${limitOf(c.limit)}`;
  } else {
    url = `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(key)}&num=${limitOf(c.limit)}`;
  }
  if (c.rateLimiter && typeof c.rateLimiter.take === 'function') {
    try { await c.rateLimiter.take(ID); } catch (_) {}
  }
  let response;
  try {
    response = await c.http.getJson(url, { signal: c.signal, respectRobots: false });
  } catch (err) {
    log(`[ldr:${ID}] request failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  if (!response || response.ok === false) {
    log(`[ldr:${ID}] API returned ${response && response.status ? response.status : 'an error'}`);
    return [];
  }
  const payload = response.json || {};
  const rows = mode === 'programmable' || mode === 'customsearch' || mode === 'cse'
    ? (Array.isArray(payload.items) ? payload.items : [])
    : (Array.isArray(payload.organic_results) ? payload.organic_results : []);
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    let resultUrl;
    try { resultUrl = assertPublicUrl(row.link || row.url); } catch (_) { continue; }
    if (seen.has(resultUrl)) continue;
    seen.add(resultUrl);
    const result = {
      title: String(row.title || resultUrl).replace(/\s+/g, ' ').trim().slice(0, 300),
      url: resultUrl,
      snippet: String(row.snippet || row.description || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
      source: ID
    };
    const published = row.date || row.published_date || (row.pagemap && row.pagemap.metatags && row.pagemap.metatags[0] && row.pagemap.metatags[0]['article:published_time']);
    if (typeof published === 'string') result.publishedAt = published.slice(0, 40);
    out.push(result);
  }
  return out.slice(0, limitOf(c.limit));
}

module.exports = {
  id: ID,
  label: 'Google',
  kind: 'web',
  public: true,
  requiresKey: true,
  search
};
