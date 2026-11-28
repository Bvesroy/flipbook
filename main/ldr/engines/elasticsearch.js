/* ============================================================================
   LDR engine: Elasticsearch (opt-in, local document store).

   Elasticsearch is a private/local source: it runs only when explicitly
   enabled in config. The query host may be private, but every RESULT url is
   still validated with assertPublicUrl and internal refs are dropped.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'elasticsearch';

function readConfig(config, key) {
  try {
    if (config && typeof config.get === 'function') return config.get(key);
  } catch (_) { /* ignore */ }
  return undefined;
}
function limitOf(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.max(1, Math.min(100, Math.floor(n)));
}
function safeHost(raw) {
  const value = String(raw || 'http://127.0.0.1:9200').trim();
  if (!/^https?:\/\/[^\s/]+$/.test(value)) return null;
  return value.replace(/\/+$/, '');
}

async function search(query, ctx) {
  const c = ctx || {};
  const log = (msg) => { try { if (typeof c.log === 'function') c.log(msg); } catch (_) {} };
  const enabled = readConfig(c.config, 'engines.elasticsearch.enabled') === true
    || readConfig(c.config, 'engines.elasticsearch.enabled') === 'true';
  if (!enabled) {
    log(`[ldr:${ID}] disabled — enable engines.elasticsearch.enabled to use a local index`);
    return [];
  }
  if (!c.http || typeof c.http.fetchWithRetry !== 'function') {
    log(`[ldr:${ID}] no HTTP client supplied`);
    return [];
  }
  const hosts = readConfig(c.config, 'engines.elasticsearch.hosts');
  const host = safeHost(Array.isArray(hosts) && hosts.length ? hosts[0] : 'http://127.0.0.1:9200');
  if (!host) { log(`[ldr:${ID}] invalid host configuration`); return []; }
  const index = String(readConfig(c.config, 'engines.elasticsearch.index') || '').replace(/[^a-zA-Z0-9_\-.,]/g, '');
  const target = `${host}${index ? `/${index}` : ''}/_search`;

  let response;
  try {
    response = await c.http.fetchWithRetry(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        size: limitOf(c.limit),
        query: { multi_match: { query, fields: ['title^3', 'text', 'abstract', 'body'], type: 'best_fields' } }
      }),
      signal: c.signal,
      respectRobots: false,
      allowPrivate: true
    });
  } catch (err) {
    log(`[ldr:${ID}] query failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  if (!response || response.ok === false) {
    log(`[ldr:${ID}] index returned ${response && response.status ? response.status : 'an error'}`);
    return [];
  }
  let payload = response.json;
  if (!payload) {
    try { payload = JSON.parse(response.text); } catch (_) { return []; }
  }
  const hits = payload && payload.hits && Array.isArray(payload.hits.hits) ? payload.hits.hits : [];
  const out = [];
  const seen = new Set();
  for (const hit of hits) {
    if (!hit || typeof hit !== 'object') continue;
    const source = hit._source && typeof hit._source === 'object' ? hit._source : {};
    const rawUrl = source.url || source.link || source.uri || source.source_url;
    let url;
    try { url = assertPublicUrl(rawUrl); } catch (_) { continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    const result = {
      title: String(source.title || source.name || url).replace(/\s+/g, ' ').trim().slice(0, 300),
      url,
      snippet: String(source.snippet || source.abstract || source.text || source.body || source.description || '')
        .replace(/\s+/g, ' ').trim().slice(0, 1200),
      source: ID
    };
    if (typeof source.publishedAt === 'string' || typeof source.published_date === 'string') {
      result.publishedAt = String(source.publishedAt || source.published_date).slice(0, 40);
    }
    if (Number.isFinite(hit._score)) result.score = hit._score;
    out.push(result);
  }
  return out.slice(0, limitOf(c.limit));
}

module.exports = {
  id: ID,
  label: 'Elasticsearch',
  kind: 'local',
  public: false,
  requiresKey: false,
  search
};
