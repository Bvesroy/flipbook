/* ============================================================================
   LDR strategy registry and canonical runner.

   Descriptors are static so the UI can list strategies without loading a
   module; module lookup is lazy, id-checked against contracts.STRATEGIES and
   wrapped in try/catch so a strategy still being written by a parallel agent
   degrades to code 'unavailable' instead of crashing the bridge.

   Every result is fenced before it crosses IPC: the query goes through
   normalizeQuery, findings are capped at 200, every finding URL is validated
   (flipbook:// refs only for local-docs) and the whole report is capped at
   100k characters. Nothing here throws across runStrategy().
   ========================================================================== */
'use strict';

const contracts = require('../contracts');

const MAX_FINDINGS = 200;
const MAX_REPORT_CHARS = 100000;
const MAX_SUMMARY_CHARS = 100000;
const MAX_TITLE_CHARS = 500;
const MAX_SNIPPET_CHARS = 5000;
const MAX_SOURCE_CHARS = 120;
const MAX_URL_CHARS = 2048;
const MAX_SECTIONS = 100;
const MAX_SECTION_BODY_CHARS = 10000;
const MAX_SOURCES = 200;
const MAX_STAT_KEYS = 100;
const MAX_STAT_VALUE_CHARS = 2000;
const MAX_LABEL_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 500;

/** Static fallback descriptors. Mirrors ids in contracts.STRATEGIES. */
const DESCRIPTORS = Object.freeze([
  Object.freeze({
    id: 'quick-summary',
    label: 'Quick Summary',
    description: 'A short, sourced answer assembled from the strongest results.'
  }),
  Object.freeze({
    id: 'detailed-research',
    label: 'Detailed Research',
    description: 'Multi-source research with cross-checked, cited findings.'
  }),
  Object.freeze({
    id: 'report-generation',
    label: 'Report Generation',
    description: 'A structured markdown report with sections and citations.'
  }),
  Object.freeze({
    id: 'document-analysis',
    label: 'Document Analysis',
    description: 'Analysis grounded in local FlipBook documents.'
  }),
  Object.freeze({
    id: 'adaptive-agent',
    label: 'Adaptive Agent',
    description: 'Chooses engines per query and stops on diminishing returns.'
  })
]);

const ALLOWED = new Set(contracts.STRATEGIES);
const DESCRIPTOR_BY_ID = new Map(DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]));
const INTERNAL_REF = /^flipbook:\/\//i;

/* ------------------------------------------------------------------ helpers */

function text(value, max) {
  if (value == null) return '';
  return String(value).replace(/\u0000/g, '').trim().slice(0, max);
}

/**
 * Load a strategy module on demand. The id is checked against the closed
 * vocabulary before it can become a require path, and every require failure
 * is swallowed so a missing file is indistinguishable from an absent feature.
 */
function loadStrategy(id) {
  if (typeof id !== 'string' || !ALLOWED.has(id)) return null;
  try {
    const module = require(`./${id}.js`);
    return module && typeof module === 'object' ? module : null;
  } catch (_) {
    return null;
  }
}

/**
 * Third-party URLs must pass the shared guard. Internal flipbook:// refs are
 * kept only when the row is explicitly attributed to the local-docs engine.
 */
function safeUrl(rawUrl, source) {
  const candidate = text(rawUrl, MAX_URL_CHARS);
  if (!candidate) return '';
  if (INTERNAL_REF.test(candidate)) return source === 'local-docs' ? candidate : '';
  try {
    return contracts.assertPublicUrl(candidate);
  } catch (_) {
    return '';
  }
}

function sanitizeFinding(item, strategyId) {
  if (!item || typeof item !== 'object') return null;
  const source = text(item.source, MAX_SOURCE_CHARS) || strategyId;
  return {
    title: text(item.title, MAX_TITLE_CHARS),
    url: safeUrl(item.url, source),
    snippet: text(item.snippet, MAX_SNIPPET_CHARS),
    source
  };
}

function sanitizeSources(raw, strategyId) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (out.length >= MAX_SOURCES) break;
    if (entry == null) continue;
    if (typeof entry === 'string') {
      const value = text(entry, MAX_TITLE_CHARS);
      if (value) out.push(value);
    } else if (typeof entry === 'object') {
      const source = text(entry.source, MAX_SOURCE_CHARS) || strategyId;
      out.push({
        title: text(entry.title, MAX_TITLE_CHARS),
        url: safeUrl(entry.url, source),
        source
      });
    }
  }
  return out;
}

function sanitizeSections(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (out.length >= MAX_SECTIONS) break;
    if (!entry || typeof entry !== 'object') continue;
    out.push({
      heading: text(entry.heading != null ? entry.heading : entry.title, MAX_TITLE_CHARS),
      body: text(entry.body != null ? entry.body : entry.content, MAX_SECTION_BODY_CHARS)
    });
  }
  return out;
}

function sanitizeStats(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_STAT_KEYS) break;
    if (typeof value === 'string') out[key] = text(value, MAX_STAT_VALUE_CHARS);
    else if (typeof value === 'number') out[key] = Number.isFinite(value) ? value : 0;
    else if (typeof value === 'boolean' || value === null) out[key] = value;
  }
  return out;
}

/** Hard ceiling on the serialised report so no IPC payload can run away. */
function enforceReportCap(value) {
  const size = () => {
    try {
      return JSON.stringify(value).length;
    } catch (_) {
      return 0;
    }
  };
  while (value.findings.length && size() > MAX_REPORT_CHARS) value.findings.pop();
  let overflow = size() - MAX_REPORT_CHARS;
  if (overflow > 0 && value.summary) {
    value.summary = value.summary.slice(0, Math.max(0, value.summary.length - overflow));
    overflow = size() - MAX_REPORT_CHARS;
  }
  if (overflow > 0 && value.report) {
    value.report = value.report.slice(0, Math.max(0, value.report.length - overflow));
  }
  return value;
}

function canonicalize(result, strategyId) {
  const value = {
    summary: text(result.summary, MAX_SUMMARY_CHARS),
    findings: [],
    sources: sanitizeSources(result.sources, strategyId),
    stats: sanitizeStats(result.stats)
  };
  const rawFindings = Array.isArray(result.findings) ? result.findings : [];
  for (const item of rawFindings) {
    if (value.findings.length >= MAX_FINDINGS) break;
    const row = sanitizeFinding(item, strategyId);
    if (row) value.findings.push(row);
  }
  if (typeof result.report === 'string' && result.report.trim()) {
    value.report = text(result.report, MAX_REPORT_CHARS);
  }
  if (Array.isArray(result.sections)) value.sections = sanitizeSections(result.sections);
  return enforceReportCap(value);
}

/* ------------------------------------------------------------------ registry */

/** Descriptors for all five strategies; module metadata wins when available. */
function listStrategies() {
  return contracts.STRATEGIES.map((id) => {
    const base = DESCRIPTOR_BY_ID.get(id) || { id, label: id, description: '' };
    const module = loadStrategy(id);
    if (!module) return Object.assign({}, base);
    return {
      id: base.id,
      label: typeof module.label === 'string' && module.label.trim()
        ? text(module.label, MAX_LABEL_CHARS)
        : base.label,
      description: typeof module.description === 'string' && module.description.trim()
        ? text(module.description, MAX_DESCRIPTION_CHARS)
        : base.description
    };
  });
}

/** The live module for a known id, or null when it cannot be loaded. */
function getStrategy(id) {
  const module = loadStrategy(id);
  return module && typeof module.run === 'function' ? module : null;
}

/** Run one strategy and return a canonical envelope. Never throws. */
async function runStrategy(params) {
  const p = params && typeof params === 'object' ? params : {};
  const id = typeof p.id === 'string' ? p.id.trim() : '';

  if (!id) return contracts.fail(new Error('A strategy id is required.'), contracts.CODES.invalid);
  if (!ALLOWED.has(id)) return contracts.fail(new Error(`Unknown strategy "${id}".`), contracts.CODES.notFound);

  let query;
  try {
    query = contracts.normalizeQuery(p.query);
  } catch (err) {
    return contracts.fail(err, (err && err.code) || contracts.CODES.invalid);
  }

  const module = loadStrategy(id);
  if (!module || typeof module.run !== 'function') {
    return contracts.fail(new Error(`Strategy "${id}" is not available.`), contracts.CODES.unavailable);
  }

  let result;
  try {
    const callerCtx = p.ctx && typeof p.ctx === 'object' && !Array.isArray(p.ctx) ? p.ctx : {};
    result = await module.run(query, Object.assign({}, callerCtx, { query }));
  } catch (err) {
    return contracts.fail(err, (err && err.code) || contracts.CODES.error);
  }

  if (!result || typeof result !== 'object') {
    return contracts.fail(new Error(`Strategy "${id}" returned an invalid result.`), contracts.CODES.error);
  }
  if (result.ok === false) return contracts.fail(result.error, result.code);

  const payload = result.ok === true && result.value && typeof result.value === 'object' ? result.value : result;
  try {
    return contracts.ok(canonicalize(payload, id));
  } catch (err) {
    return contracts.fail(err, (err && err.code) || contracts.CODES.error);
  }
}

module.exports = {
  listStrategies,
  getStrategy,
  runStrategy,
  DESCRIPTORS,
  MAX_FINDINGS,
  MAX_REPORT_CHARS
};
