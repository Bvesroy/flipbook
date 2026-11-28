/* ============================================================================
   LDR strategy: Document Analysis.

   Searches the user's OWN FlipBook library only. Every finding must carry a
   real internal flipbook:// reference that came from the local-docs engine or
   a library accessor — nothing here invents a document, page or quote.
   ========================================================================== */
'use strict';

const { normalizeQuery, cleanText } = require('../contracts');

const ID = 'document-analysis';
const MAX_FINDINGS = 40;
const REF = /^flipbook:\/\/[a-z0-9/_\-.%]+(?:#page=\d+)?$/i;

function log(ctx, msg) {
  if (ctx && typeof ctx.log === 'function') {
    try { ctx.log(msg); } catch (_) { /* ignore */ }
  }
}
function emit(ctx, type, payload) {
  if (ctx && typeof ctx.emit === 'function' && payload != null) {
    try { ctx.emit(type, payload); } catch (_) { /* ignore */ }
  }
}
function alive(ctx) {
  try { return !(ctx && ctx.signal && ctx.signal.aborted); } catch (_) { return true; }
}
function one(value, max) {
  return cleanText(value == null ? '' : String(value), max || 500);
}
function bookIdOf(book) {
  if (book == null) return null;
  if (typeof book === 'number' || typeof book === 'string') {
    const id = String(book).replace(/[^a-zA-Z0-9_-]/g, '');
    return id ? id.slice(0, 120) : null;
  }
  if (typeof book === 'object') {
    for (const key of ['id', 'bookId', 'documentId', 'key']) {
      if (book[key] != null) return bookIdOf(book[key]);
    }
  }
  return null;
}
function normalize(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.results)) return raw.results;
    if (Array.isArray(raw.findings)) return raw.findings;
    if (raw.value) return normalize(raw.value);
  }
  return [];
}

async function searchLibrary(ctx, query, bookId, limit) {
  const attempts = [];

  // Preferred: the local-docs engine through the injected registry.
  const registry = ctx && ctx.engines;
  if (registry && typeof registry.getEngine === 'function') {
    attempts.push(async () => {
      const engine = registry.getEngine('local-docs');
      if (!engine || typeof engine.search !== 'function') return null;
      return engine.search(query, {
        http: ctx.http,
        config: ctx.config,
        log: ctx.log,
        signal: ctx.signal,
        limit,
        librarySearch: ctx.librarySearch,
        books: ctx.books,
        bookId
      });
    });
  }
  if (ctx && typeof ctx.librarySearch === 'function') {
    attempts.push(() => ctx.librarySearch(query, { bookId, limit, signal: ctx.signal }));
  }
  if (ctx && typeof ctx.search === 'function') {
    attempts.push(() => ctx.search(query, { engines: ['local-docs'], limit, signal: ctx.signal }));
  }
  for (const attempt of attempts) {
    if (!alive(ctx)) break;
    try {
      const raw = await attempt();
      const rows = normalize(raw);
      if (rows.length) return rows;
    } catch (err) {
      log(ctx, `[ldr:${ID}] library search failed: ${err && err.message ? err.message : String(err)}`);
    }
  }
  return [];
}

function toFinding(row) {
  if (!row || typeof row !== 'object') return null;
  let ref = typeof row.url === 'string' ? one(row.url, 500) : '';
  if (!REF.test(ref)) {
    const id = row.bookId != null ? row.bookId : (row.id != null ? row.id : null);
    if (id == null || !/^[a-zA-Z0-9_-]+$/.test(String(id))) return null;
    ref = `flipbook://book/${encodeURIComponent(String(id))}`;
    const page = row.page != null ? Number(row.page) : NaN;
    if (Number.isInteger(page) && page >= 1) ref += `#page=${page}`;
  }
  const quote = row.snippet != null ? row.snippet : (row.excerpt != null ? row.excerpt : (row.text != null ? row.text : (row.quote != null ? row.quote : '')));
  return {
    title: one(row.title, 300) || ref,
    url: ref,
    snippet: one(quote, 900),
    source: 'local-docs',
    scopedToLibrary: true
  };
}

async function maybeAnalysis(ctx, query, findings) {
  if (!ctx || !ctx.llm || typeof ctx.llm.complete !== 'function' || !findings.length || !alive(ctx)) return '';
  let prompt;
  try {
    if (ctx.prompts && typeof ctx.prompts.documentAnalysis === 'function') {
      prompt = ctx.prompts.documentAnalysis(query, findings.map((f) => `${f.title}: ${f.snippet}`).join('\n'));
    } else {
      prompt = `Analyse the question "${one(query, 300)}" using ONLY the supplied local document excerpts. Do not invent a document, page, quote or URL. Say when the evidence is insufficient.\n\n${findings.map((f) => `${f.title}: ${f.snippet}`).join('\n')}`;
    }
  } catch (_) { return ''; }
  let result;
  try {
    result = await ctx.llm.complete({
      provider: ctx.llmProvider,
      model: ctx.llmModel,
      messages: [{ role: 'user', content: one(prompt, MAX_FINDINGS * 200) }],
      maxTokens: 700,
      signal: ctx.signal
    });
  } catch (err) {
    log(ctx, `[ldr:${ID}] model analysis failed: ${err && err.message ? err.message : String(err)}`);
    return '';
  }
  const text = typeof result === 'string' ? result : (result && (result.text || (result.value && result.value.text)));
  return text ? one(text, 6000) : '';
}

async function run(query, ctx) {
  let subject;
  try { subject = normalizeQuery(query); } catch (_) { subject = one(query, 500); }
  const c = ctx || {};
  const bookId = bookIdOf(c.book);
  const stats = {
    mode: 'deterministic',
    reason: '',
    bookId,
    findings: 0,
    droppedNoRef: 0,
    cancelled: false,
    scopedToLibrary: true
  };

  if (c.egress && c.egress.allowPrivateEngines === false && c.egress.effective !== 'public') {
    stats.reason = 'Egress policy does not allow local document search.';
    return { summary: stats.reason, findings: [], sources: [], stats, scopedToLibrary: true };
  }

  emit(c, 'stage', { stage: 'library-search', strategy: ID, bookId });
  const rows = await searchLibrary(c, subject, bookId, (c.limit && Math.min(c.limit, MAX_FINDINGS)) || MAX_FINDINGS);
  const findings = [];
  const seen = new Set();
  for (const row of rows) {
    if (!alive(c)) break;
    const finding = toFinding(row);
    if (!finding) { stats.droppedNoRef++; continue; }
    if (seen.has(finding.url)) continue;
    seen.add(finding.url);
    if (findings.length >= MAX_FINDINGS) break;
    findings.push(finding);
    emit(c, 'finding', finding);
  }
  stats.findings = findings.length;
  if (!alive(c)) {
    stats.cancelled = true;
    return { summary: `Document analysis stopped before completion with ${findings.length} local excerpt(s).`, findings, sources: [], stats, scopedToLibrary: true };
  }
  if (!findings.length) stats.reason = 'No local document excerpt was returned for this question.';

  const analysis = await maybeAnalysis(c, subject, findings);
  if (analysis) {
    stats.mode = 'deterministic+model-draft';
    emit(c, 'analysis', { strategy: ID });
  }
  emit(c, 'done', { strategy: ID, findings: findings.length });
  return {
    summary: findings.length
      ? `Document analysis found ${findings.length} local excerpt(s) for "${subject}". [${stats.mode}]`
      : `${stats.reason} [deterministic]`,
    findings,
    sources: [],
    ...(analysis ? { analysis: `[model-generated] ${analysis}` } : {}),
    stats,
    scopedToLibrary: true
  };
}

module.exports = {
  id: ID,
  label: 'Document Analysis',
  description: 'Analysis grounded only in FlipBook library documents, with real internal references and no invented quotes.',
  run
};
