/* ============================================================================
   LDR engine: Semantic Scholar (Graph API). Public, optional key. Never
   throws; a result with no usable link is dropped rather than invented.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'semantic-scholar';
const LABEL = 'Semantic Scholar';
const API = 'https://api.semanticscholar.org/graph/v1/paper/search';
const FIELDS = 'title,abstract,url,year,publicationDate,venue,publicationVenue,authors,externalIds,citationCount,tldr';

function log(ctx, msg) {
  if (ctx && typeof ctx.log === 'function') {
    try { ctx.log(msg); } catch (_) { /* ignore */ }
  }
}
function limitOf(ctx) {
  const n = Number(ctx && ctx.limit);
  if (!Number.isFinite(n) || n <= 0) return 10;
  return Math.max(1, Math.min(50, Math.floor(n)));
}
function cfg(ctx, key) {
  try { return ctx && ctx.config && typeof ctx.config.get === 'function' ? ctx.config.get(key) : undefined; }
  catch (_) { return undefined; }
}
function jsonOf(result) {
  if (!result || typeof result !== 'object' || result.ok === false) return null;
  return Object.prototype.hasOwnProperty.call(result, 'json') ? result.json : result;
}
function clean(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}
function linkOf(row) {
  const candidates = [];
  if (row.url) candidates.push(row.url);
  if (row.externalIds && row.externalIds.DOI) candidates.push(`https://doi.org/${row.externalIds.DOI}`);
  if (/^[a-f0-9]{40}$/i.test(String(row.paperId || ''))) {
    candidates.push(`https://www.semanticscholar.org/paper/${row.paperId}`);
  }
  for (const candidate of candidates) {
    try { return assertPublicUrl(candidate); } catch (_) { /* try the next */ }
  }
  return '';
}

async function search(query, ctx) {
  const c = ctx || {};
  if (typeof query !== 'string' || !query.trim()) return [];
  if (c.signal && c.signal.aborted) return [];
  if (!c.http || typeof c.http.getJson !== 'function') {
    log(c, `[ldr:${ID}] no HTTP client supplied`);
    return [];
  }
  if (c.rateLimiter && typeof c.rateLimiter.take === 'function') {
    try { await c.rateLimiter.take(ID); } catch (_) { /* ignore */ }
  }
  const params = new URLSearchParams({
    query: query.trim(),
    limit: String(limitOf(c)),
    fields: FIELDS
  });
  const headers = {};
  const apiKey = cfg(c, 'engines.semantic-scholar.apiKey');
  if (apiKey) headers['x-api-key'] = apiKey;
  const from = cfg(c, 'engines.semantic-scholar.yearFrom');
  const to = cfg(c, 'engines.semantic-scholar.yearTo');
  if (Number.isFinite(Number(from)) && Number.isFinite(Number(to))) {
    params.set('year', `${Math.floor(Number(from))}-${Math.floor(Number(to))}`);
  }
  const fieldsOfStudy = cfg(c, 'engines.semantic-scholar.fieldsOfStudy');
  if (fieldsOfStudy) {
    params.set('fieldsOfStudy', String(fieldsOfStudy).split(',').map((s) => s.trim()).filter(Boolean).join(','));
  }
  let result;
  try {
    result = await c.http.getJson(`${API}?${params.toString()}`, {
      signal: c.signal,
      respectRobots: false,
      headers: Object.keys(headers).length ? headers : undefined
    });
  } catch (err) {
    log(c, `[ldr:${ID}] request failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  const payload = jsonOf(result);
  const rows = payload && Array.isArray(payload.data) ? payload.data : [];
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const url = linkOf(row);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const venue = clean((row.publicationVenue && row.publicationVenue.name) || row.venue);
    const bits = [
      clean(row.tldr && row.tldr.text) || clean(row.abstract),
      venue,
      Number.isFinite(row.citationCount) ? `cited by ${row.citationCount}` : ''
    ];
    out.push({
      title: clean(row.title) || url,
      url,
      snippet: bits.filter(Boolean).join(' — ').slice(0, 1200),
      source: ID,
      publishedAt: row.publicationDate || (row.year ? String(row.year) : undefined)
    });
    if (out.length >= limitOf(c)) break;
  }
  return out;
}

module.exports = { id: ID, label: LABEL, kind: 'web', public: true, requiresKey: false, academic: true, search };
