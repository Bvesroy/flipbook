/* ============================================================================
   LDR engine: Tavily (keyed, POST). The key is read only from config and is
   never logged. All requests go through the shared guarded HTTP client.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'tavily';
const ENDPOINT = 'https://api.tavily.com/search';

function readConfig(config, key) {
  try {
    if (config && typeof config.get === 'function') return config.get(key);
  } catch (_) { /* ignore */ }
  return undefined;
}
function redact(text, secrets) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[redacted]');
  return out;
}
function limitOf(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 5;
  return Math.max(1, Math.min(20, Math.floor(n)));
}

async function search(query, ctx) {
  const c = ctx || {};
  const key = readConfig(c.config, 'engines.tavily.apiKey') || readConfig(c.config, 'engines.tavily.key');
  const log = (msg) => { try { if (typeof c.log === 'function') c.log(redact(msg, [key])); } catch (_) {} };
  if (!key) {
    log(`[ldr:${ID}] no API key configured`);
    return [];
  }
  if (!c.http || typeof c.http.fetchWithRetry !== 'function') {
    log(`[ldr:${ID}] no HTTP client supplied`);
    return [];
  }
  if (c.rateLimiter && typeof c.rateLimiter.take === 'function') {
    try { await c.rateLimiter.take(ID); } catch (_) {}
  }
  let response;
  try {
    response = await c.http.fetchWithRetry(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ api_key: key, query, max_results: limitOf(c.limit), search_depth: 'basic' }),
      signal: c.signal,
      respectRobots: false
    });
  } catch (err) {
    log(`[ldr:${ID}] request failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  if (!response || response.ok === false) {
    log(`[ldr:${ID}] API returned ${response && response.status ? response.status : 'an error'}`);
    return [];
  }
  let payload = response.json;
  if (!payload) {
    try { payload = JSON.parse(response.text); } catch (_) { return []; }
  }
  const rows = Array.isArray(payload) ? payload : (payload.results || []);
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    let url;
    try { url = assertPublicUrl(row.url); } catch (_) { continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    const result = {
      title: String(row.title || url).replace(/\s+/g, ' ').trim().slice(0, 300),
      url,
      snippet: String(row.content || row.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
      source: ID
    };
    if (typeof row.score === 'number' && Number.isFinite(row.score)) result.score = row.score;
    if (typeof row.published_date === 'string') result.publishedAt = row.published_date.slice(0, 40);
    out.push(result);
  }
  return out.slice(0, limitOf(c.limit));
}

module.exports = {
  id: ID,
  label: 'Tavily',
  kind: 'web',
  public: true,
  requiresKey: true,
  search
};
