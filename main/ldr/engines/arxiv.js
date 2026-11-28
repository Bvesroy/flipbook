/* ============================================================================
   LDR engine: arXiv (Atom API). Public, no key. Never throws across IPC.
   Identifiers are rebuilt onto arxiv.org so a hostile feed cannot repoint a
   click at another host.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'arxiv';
const LABEL = 'arXiv';
const API = 'https://export.arxiv.org/api/query';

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
function decode(raw) {
  return String(raw == null ? '' : raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) || 0))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
function tag(block, name) {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block || '');
  return m ? decode(m[1]) : '';
}
function allTags(block, name) {
  const out = [];
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'gi');
  let m;
  while ((m = re.exec(block || '')) !== null) out.push(decode(m[1]));
  return out;
}
/** Extract an arXiv identifier and rebuild a canonical https link from it. */
function canonicalUrl(id) {
  const m = /(?:arxiv\.org\/abs\/)?((?:[a-z-]+\.[A-Z]{2}\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?)/i.exec(String(id || ''));
  return m ? `https://arxiv.org/abs/${m[1]}` : '';
}

async function search(query, ctx) {
  const c = ctx || {};
  if (typeof query !== 'string' || !query.trim()) return [];
  if (c.signal && c.signal.aborted) return [];
  if (!c.http || typeof c.http.getText !== 'function') {
    log(c, `[ldr:${ID}] no HTTP client supplied`);
    return [];
  }
  if (c.rateLimiter && typeof c.rateLimiter.take === 'function') {
    try { await c.rateLimiter.take(ID); } catch (_) { /* ignore */ }
  }
  const sortBy = String(cfg(c, 'engines.arxiv.sortBy') || 'relevance');
  const sortOrder = String(cfg(c, 'engines.arxiv.sortOrder') || 'descending');
  const url = `${API}?search_query=all:${encodeURIComponent(query.trim())}&start=0&max_results=${limitOf(c)}&sortBy=${encodeURIComponent(sortBy)}&sortOrder=${encodeURIComponent(sortOrder)}`;
  let result;
  try {
    result = await c.http.getText(url, { signal: c.signal, respectRobots: false });
  } catch (err) {
    log(c, `[ldr:${ID}] request failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  const xml = result && typeof result.text === 'string' ? result.text
    : (typeof result === 'string' ? result : '');
  if (!xml) return [];
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    if (c.signal && c.signal.aborted) break;
    const urlValue = canonicalUrl(tag(entry, 'id'));
    if (!urlValue) continue;
    let safeUrl;
    try { safeUrl = assertPublicUrl(urlValue); } catch (_) { continue; }
    if (seen.has(safeUrl)) continue;
    seen.add(safeUrl);
    const authors = allTags(entry, 'name');
    const doi = tag(entry, 'doi') || tag(entry, 'arxiv:doi');
    const bits = [tag(entry, 'summary')];
    if (authors.length) bits.push(authors.slice(0, 3).join(', ') + (authors.length > 3 ? ', et al.' : ''));
    if (doi) bits.push(`doi:${doi}`);
    out.push({
      title: tag(entry, 'title'),
      url: safeUrl,
      snippet: bits.filter(Boolean).join(' — ').slice(0, 1200),
      source: ID,
      publishedAt: tag(entry, 'published') || undefined
    });
    if (out.length >= limitOf(c)) break;
  }
  return out;
}

module.exports = { id: ID, label: LABEL, kind: 'web', public: true, requiresKey: false, academic: true, search };
