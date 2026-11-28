/* ============================================================================
   LDR strategy: Report Generation.

   Produces a deterministic, structured markdown report from real search
   findings, with an optional model-written draft that is always labelled and
   never used as evidence. Nothing here invents a paper, URL, number or quote.
   ========================================================================== */
'use strict';

const { assertPublicUrl, normalizeQuery } = require('../contracts');

const ID = 'report-generation';
const MAX_FINDINGS = 12;
const MAX_MODEL_CHARS = 6000;
const SECTIONS = ['Summary', 'Method', 'Findings', 'Gaps', 'Sources', 'Not included'];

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
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 500);
}
function safeUrl(raw) {
  try { return assertPublicUrl(String(raw || '')); } catch (_) { return ''; }
}
function md(value) {
  return one(value, 1200).replace(/([\\`*_{}\[\]()#+\-.!|>])/g, '\\$1');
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

async function search(ctx, query, engines, limit) {
  const ids = Array.isArray(engines) && engines.length ? engines : ['wikipedia', 'github', 'wikinews', 'guardian'];
  const calls = [];
  if (ctx.engines && typeof ctx.engines.searchMany === 'function') {
    calls.push(() => ctx.engines.searchMany({ query, engines: ids, limit, ctx }));
  }
  if (typeof ctx.search === 'function') {
    calls.push(() => ctx.search(query, { engines: ids, limit, signal: ctx.signal }));
  }
  for (const call of calls) {
    if (!alive(ctx)) break;
    try {
      const raw = await call();
      const rows = normalize(raw);
      if (rows.length) return rows;
    } catch (err) {
      log(ctx, `[ldr:${ID}] search failed: ${err && err.message ? err.message : String(err)}`);
    }
  }
  return [];
}

function collect(rows) {
  const findings = [];
  const seenUrls = new Set();
  const seenTitles = new Set();
  let dropped = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') { dropped++; continue; }
    const url = safeUrl(row.url);
    if (!url) { dropped++; continue; }
    const key = url.split('#')[0].replace(/\/+$/, '').toLowerCase();
    if (seenUrls.has(key)) { dropped++; continue; }
    seenUrls.add(key);
    const title = one(row.title, 300);
    if (title) {
      const titleKey = title.toLowerCase();
      if (seenTitles.has(titleKey)) { dropped++; continue; }
      seenTitles.add(titleKey);
    }
    if (findings.length >= MAX_FINDINGS) { dropped++; continue; }
    findings.push({
      id: `F${findings.length + 1}`,
      title: title || url,
      url,
      snippet: one(row.snippet, 900),
      source: one(row.source, 80) || 'search'
    });
  }
  return { findings, dropped };
}

function citations(finding) {
  return `[${finding.id}](${finding.url})`;
}

function assemble(subject, findings, mode, draft, stats) {
  const sources = Array.from(new Set(findings.map((f) => f.source))).sort();
  const lines = [];
  lines.push(`# Research report: ${one(subject, 300)}`);
  lines.push('');
  lines.push(`_Mode: ${mode} · ${findings.length} finding(s) · ${sources.length} source(s) · ${new Date().toISOString()}_`);
  lines.push('');
  lines.push('## Table of contents');
  for (const section of SECTIONS) {
    lines.push(`- [${section}](#${section.toLowerCase().replace(/[^a-z0-9]+/g, '-')})`);
  }
  lines.push('');
  lines.push('## Summary');
  lines.push('');
  if (findings.length) {
    lines.push(`This report assembles ${findings.length} sourced finding(s) from ${sources.length} distinct source(s) for the question: ${one(subject, 300)}.`);
  } else {
    lines.push(`No sourced findings were returned for the question: ${one(subject, 300)}. No conclusion is drawn.`);
  }
  lines.push('');
  lines.push('## Method');
  lines.push('');
  lines.push('Public search sources were queried with the question. Results were deduplicated by URL and title, every URL was validated before inclusion, and only snippets actually returned by a source are quoted. Relevance percentages are not published because none were measured.');
  lines.push('');
  lines.push('## Findings');
  lines.push('');
  if (findings.length) {
    for (const finding of findings) {
      lines.push(`### ${finding.id} — ${md(finding.title)} — ${md(finding.source)}`);
      lines.push('');
      if (finding.snippet) lines.push(`> ${md(finding.snippet)}`);
      lines.push('');
      lines.push(`Source: ${citations(finding)}`);
      lines.push('');
    }
  } else {
    lines.push('_No findings to report._');
    lines.push('');
  }
  lines.push('## Gaps');
  lines.push('');
  lines.push(stats.dropped
    ? `${stats.dropped} returned record(s) were left out: invalid URL, duplicate, or above the finding cap.`
    : 'No records were dropped for URL validity or duplication.');
  lines.push('');
  lines.push('## Sources');
  lines.push('');
  lines.push('| Id | Source | Title | Link |');
  lines.push('| --- | --- | --- | --- |');
  for (const finding of findings) {
    lines.push(`| ${finding.id} | ${md(finding.source)} | ${md(finding.title)} | ${citations(finding)} |`);
  }
  if (!findings.length) lines.push('| — | — | — | — |');
  lines.push('');
  lines.push('## Not included');
  lines.push('');
  lines.push('- Full texts were not fetched; a snippet is not a primary source.');
  lines.push('- Model-written text, when present, is a draft and is not evidence.');
  if (stats.blocked && stats.blocked.length) lines.push(`- Engines blocked by policy: ${stats.blocked.map((b) => md(b)).join(', ')}.`);
  lines.push('');
  if (draft) {
    lines.push('### Model draft [model-generated]');
    lines.push('');
    lines.push(draft);
    lines.push('');
  }
  return lines.join('\n');
}

async function maybeDraft(ctx, subject, findings) {
  if (!ctx.llm || typeof ctx.llm.complete !== 'function' || !findings.length || !alive(ctx)) return '';
  let prompt;
  try {
    if (ctx.prompts && typeof ctx.prompts.report === 'function') {
      prompt = ctx.prompts.report(subject, findings.map((f) => `${f.id}: ${f.title} — ${f.snippet}`).join('\n'), SECTIONS);
    } else {
      prompt = `Write a short report draft for "${one(subject, 300)}" using ONLY the supplied findings. Do not invent URLs, identifiers, numbers or citations. Say when evidence is insufficient.\n\n${findings.map((f) => `${f.id}: ${f.title} — ${f.snippet}`).join('\n')}`;
    }
  } catch (_) { return ''; }
  let result;
  try {
    result = await ctx.llm.complete({
      provider: ctx.llmProvider,
      model: ctx.llmModel,
      messages: [{ role: 'user', content: one(prompt, MAX_MODEL_CHARS) }],
      maxTokens: 900,
      signal: ctx.signal
    });
  } catch (err) {
    log(ctx, `[ldr:${ID}] model draft failed: ${err && err.message ? err.message : String(err)}`);
    return '';
  }
  const text = typeof result === 'string' ? result : (result && (result.text || (result.value && result.value.text)));
  if (!text) return '';
  return one(text, MAX_MODEL_CHARS)
    .replace(/https?:\/\/\S+/gi, '[link omitted — see Sources]')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

async function run(query, ctx) {
  let subject;
  try { subject = normalizeQuery(query); } catch (_) { subject = one(query, 500); }
  const stats = { mode: 'deterministic', findings: 0, sources: 0, dropped: 0, blocked: [], cancelled: false };
  const ids = Array.isArray(ctx && ctx.engines) ? ctx.engines.slice() : [];
  emit(ctx, 'stage', { stage: 'search', strategy: ID, engines: ids.slice() });
  const rows = await search(ctx || {}, subject, ids, (ctx && ctx.limit) || 10);
  const { findings, dropped } = collect(rows);
  stats.dropped = dropped;
  stats.findings = findings.length;
  stats.sources = new Set(findings.map((f) => f.source)).size;
  for (const finding of findings) emit(ctx, 'finding', finding);
  if (!alive(ctx)) {
    stats.cancelled = true;
    return { summary: `Partial report for "${subject}" before cancellation.`, findings, sources: Array.from(new Set(findings.map((f) => f.source))), sections: [], stats };
  }
  emit(ctx, 'stage', { stage: 'synthesise', strategy: ID });
  const draft = await maybeDraft(ctx, subject, findings);
  if (draft) stats.mode = 'deterministic+model-draft';
  const report = assemble(subject, findings, stats.mode, draft, stats);
  const sections = SECTIONS.map((title) => ({
    id: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    title,
    content: one(report.split(`## ${title}`)[1] || '', 10000)
  }));
  emit(ctx, 'done', { strategy: ID, findings: findings.length });
  return {
    summary: `Report on "${subject}" with ${findings.length} finding(s) from ${stats.sources} source(s). [${stats.mode}]`,
    findings,
    sources: Array.from(new Set(findings.map((f) => f.source))).sort(),
    sections,
    report,
    stats
  };
}

module.exports = {
  id: ID,
  label: 'Report Generation',
  description: 'A structured markdown report with sections, citations and an explicitly labelled model draft.',
  run
};
