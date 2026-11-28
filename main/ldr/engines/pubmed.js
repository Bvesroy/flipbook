/* ============================================================================
   LDR engine: PubMed (NCBI E-utilities). Public, no key. Three steps:
   esearch -> esummary -> efetch (abstracts, unless disabled). Never throws.
   ========================================================================== */
'use strict';

const { assertPublicUrl } = require('../contracts');

const ID = 'pubmed';
const LABEL = 'PubMed';
const SEARCH = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi';
const SUMMARY = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi';
const FETCH = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi';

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
  return String(raw == null ? '' : raw).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function abstractOf(xml, pmid) {
  const blocks = xml.match(/<PubmedArticle>[\s\S]*?<\/PubmedArticle>/gi) || [];
  for (const block of blocks) {
    if (!new RegExp(`<PMID[^>]*>\\s*${pmid}\\s*<\\/PMID>`, 'i').test(block)) continue;
    return (block.match(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/gi) || [])
      .map((part) => clean(part.replace(/^<AbstractText[^>]*>/i, '').replace(/<\/AbstractText>$/i, '')))
      .filter(Boolean).join(' ');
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
  const days = Number(cfg(c, 'engines.pubmed.daysLimit'));
  const term = Number.isFinite(days) && days > 0
    ? `${query.trim()} AND ("last ${Math.floor(days)} days"[dp])`
    : query.trim();
  const identity = {};
  const apiKey = cfg(c, 'engines.pubmed.apiKey');
  const email = cfg(c, 'engines.pubmed.email');
  if (apiKey) identity.api_key = apiKey;
  if (email) identity.email = email;
  const extra = new URLSearchParams(identity).toString();
  const searchUrl = `${SEARCH}?db=pubmed&term=${encodeURIComponent(term)}&retmax=${limitOf(c)}&retmode=json&sort=relevance${extra ? '&' + extra : ''}`;

  let found;
  try {
    found = jsonOf(await c.http.getJson(searchUrl, { signal: c.signal, respectRobots: false }));
  } catch (err) {
    log(c, `[ldr:${ID}] esearch failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  const result = found && found.esearchresult ? found.esearchresult : {};
  if (Number(result.count) < 0) return [];
  const ids = Array.isArray(result.idlist) ? result.idlist.filter((id) => /^\d+$/.test(String(id))) : [];
  if (!ids.length) return [];

  let summary;
  try {
    summary = jsonOf(await c.http.getJson(
      `${SUMMARY}?db=pubmed&id=${ids.join(',')}&retmode=json${extra ? '&' + extra : ''}`,
      { signal: c.signal, respectRobots: false }
    ));
  } catch (err) {
    log(c, `[ldr:${ID}] esummary failed: ${err && err.message ? err.message : String(err)}`);
    return [];
  }
  const records = summary && summary.result ? summary.result : {};

  let abstracts = '';
  const wantAbstracts = cfg(c, 'engines.pubmed.abstracts') !== false;
  if (wantAbstracts && typeof c.http.getText === 'function') {
    try {
      const fetched = await c.http.getText(
        `${FETCH}?db=pubmed&id=${ids.join(',')}&retmode=xml${extra ? '&' + extra : ''}`,
        { signal: c.signal, respectRobots: false }
      );
      abstracts = fetched && typeof fetched.text === 'string' ? fetched.text : (typeof fetched === 'string' ? fetched : '');
    } catch (_) { /* a failed efetch still leaves title rows */ }
  }

  const out = [];
  for (const id of ids) {
    const row = records[String(id)] || {};
    const title = clean(row.title);
    const authors = Array.isArray(row.authors) ? row.authors.map((a) => a && a.name).filter(Boolean) : [];
    const bits = [clean(abstractOf(abstracts, id)), clean(row.fulljournalname || row.source)];
    if (authors.length) bits.push(authors.slice(0, 3).join(', ') + (authors.length > 3 ? ', et al.' : ''));
    if (row.elocationid) bits.push(clean(row.elocationid));
    let url;
    try { url = assertPublicUrl(`https://pubmed.ncbi.nlm.nih.gov/${id}/`); } catch (_) { continue; }
    out.push({
      title: title || `PubMed ${id}`,
      url,
      snippet: bits.filter(Boolean).join(' — ').slice(0, 1200) || title,
      source: ID,
      publishedAt: row.pubdate || undefined
    });
    if (out.length >= limitOf(c)) break;
  }
  return out;
}

module.exports = { id: ID, label: LABEL, kind: 'web', public: true, requiresKey: false, academic: true, search };
