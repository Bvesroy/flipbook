'use strict';

// Batch 4 shared vocabulary. Every feature module and every IPC handler uses
// these names so channels, confidence values and error codes stay consistent.
const crypto = require('node:crypto');

const CH = Object.freeze({
  STATUS: 'bookintel:status',
  SCAN: 'bookintel:scan',
  SCAN_BATCH: 'bookintel:scan:batch',
  METADATA_GET: 'bookintel:metadata:get',
  METADATA_CORRECT: 'bookintel:metadata:correct',
  METADATA_HISTORY: 'bookintel:metadata:history',
  RELATIONS_LIST: 'bookintel:relations:list',
  RELATIONS_INFER: 'bookintel:relations:infer',
  RELATIONS_SET: 'bookintel:relations:set',
  DNA_GET: 'bookintel:dna:get',
  DNA_REBUILD: 'bookintel:dna:rebuild',
  DNA_CORRECT: 'bookintel:dna:correct',
  STRUCTURE_GET: 'bookintel:structure:get',
  STRUCTURE_REBUILD: 'bookintel:structure:rebuild',
  STRUCTURE_SEARCH: 'bookintel:structure:search',
  PASSAGES_SEARCH: 'bookintel:passages:search',
  PASSAGES_INDEX: 'bookintel:passages:index',
  FIGURES_LIST: 'bookintel:figures:list',
  FIGURES_SEARCH: 'bookintel:figures:search',
  FIGURES_COMPARE: 'bookintel:figures:compare',
  EQUATIONS_LIST: 'bookintel:equations:list',
  EQUATIONS_SEARCH: 'bookintel:equations:search',
  EQUATIONS_RELATED: 'bookintel:equations:related',
  CITATIONS_LIST: 'bookintel:citations:list',
  CITATIONS_RESOLVE: 'bookintel:citations:resolve',
  CITATIONS_NETWORK: 'bookintel:citations:network',
  ANALYTICS_OVERVIEW: 'bookintel:analytics:overview',
  ANALYTICS_HEATMAP: 'bookintel:analytics:heatmap',
  ANALYTICS_JOURNEY: 'bookintel:analytics:journey',
  ANALYTICS_CONFIGURE: 'bookintel:analytics:configure',
  COMPARE_RUN: 'bookintel:compare:run',
  COMPARE_SAVE: 'bookintel:compare:save',
  COMPARE_LIST: 'bookintel:compare:list',
  JOBS_LIST: 'bookintel:jobs:list',
  JOBS_PAUSE: 'bookintel:jobs:pause',
  JOBS_RESUME: 'bookintel:jobs:resume',
  JOBS_CANCEL: 'bookintel:jobs:cancel',
  JOBS_RETRY: 'bookintel:jobs:retry',
  SETTINGS_GET: 'bookintel:settings:get',
  SETTINGS_SET: 'bookintel:settings:set'
});

const EVENTS = Object.freeze({
  JOB: 'bookintel:job',
  SCAN: 'bookintel:scan',
  PROFILE: 'bookintel:profile',
  STRUCTURE: 'bookintel:structure',
  INDEX: 'bookintel:index',
  CITATIONS: 'bookintel:citations',
  ANALYTICS: 'bookintel:analytics',
  COMPARE: 'bookintel:compare',
  CHANGED: 'bookintel:changed'
});

// Higher number = more authoritative when two sources disagree.
const RELIABILITY = Object.freeze({
  user: 1.0,
  embedded: 0.95,
  'api:crossref': 0.92,
  'api:openalex': 0.88,
  'api:openlibrary': 0.82,
  'api:arxiv': 0.82,
  'api:arxiv-id': 0.82,
  'api:doi': 0.9,
  ocr: 0.55,
  text: 0.7,
  filename: 0.35,
  folder: 0.3,
  inferred: 0.45,
  heuristic: 0.5
});

const CONFIDENCE = Object.freeze({
  embedded: 0.95,
  api: 0.85,
  extract: 0.7,
  inferred: 0.45,
  user: 1.0,
  low: 0.3
});

const codes = Object.freeze({
  NOT_FOUND: 'NOT_FOUND',
  INVALID_INPUT: 'INVALID_INPUT',
  NO_FILE: 'NO_FILE',
  EXTRACT_FAILED: 'EXTRACT_FAILED',
  NETWORK_FAILED: 'NETWORK_FAILED',
  CANCELLED: 'CANCELLED',
  JOB_FAILED: 'JOB_FAILED',
  DISABLED: 'DISABLED',
  CONFLICT: 'CONFLICT',
  INTERNAL: 'INTERNAL'
});

const KINDS = Object.freeze({
  documents: Object.freeze(['book', 'paper', 'thesis', 'manual', 'report', 'unknown']),
  structures: Object.freeze([
    'chapter', 'section', 'subsection', 'paragraph', 'footnote', 'endnote',
    'appendix', 'references', 'table', 'figure', 'equation', 'frontmatter'
  ]),
  passages: Object.freeze([
    'paragraph', 'definition', 'explanation', 'example', 'proof', 'derivation',
    'table', 'caption', 'equation', 'reference', 'abstract'
  ]),
  figures: Object.freeze([
    'diagram', 'schematic', 'graph', 'chart', 'flowchart', 'circuit', 'map',
    'plot', 'table', 'illustration', 'setup'
  ]),
  equations: Object.freeze(['math', 'physics', 'chemistry', 'proof', 'derivation']),
  relations: Object.freeze(['edition', 'translation', 'volume', 'companion', 'solution-manual', 'same-work']),
  citations: Object.freeze(['paper', 'book', 'thesis', 'website', 'report', 'unknown'])
});

function clamp01(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function confidence(...weights) {
  const pairs = weights.filter((w) => Array.isArray(w) && w.length === 2)
    .map(([w, c]) => [clamp01(w), clamp01(c)]);
  if (!pairs.length) return 0;
  const total = pairs.reduce((s, [w]) => s + w, 0);
  if (total <= 0) return 0;
  return clamp01(pairs.reduce((s, [w, c]) => s + w * c, 0) / total);
}

function ok(data, meta = {}) {
  return { ok: true, data: data === undefined ? null : data, meta: { at: nowIso(), ...meta } };
}

function fail(code, message, meta = {}) {
  const retryable = [codes.NETWORK_FAILED, codes.JOB_FAILED, codes.EXTRACT_FAILED].includes(code);
  return { ok: false, error: { code: code || codes.INTERNAL, message: String(message || 'error'), retryable }, meta: { at: nowIso(), ...meta } };
}

function nowIso() {
  return new Date().toISOString();
}

function stableId(...parts) {
  return crypto.createHash('sha256').update(parts.map((p) => String(p)).join('\u0000')).digest('hex').slice(0, 24);
}

function json(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

module.exports = {
  CH, EVENTS, RELIABILITY, CONFIDENCE, codes, KINDS,
  clamp01, confidence, ok, fail, nowIso, stableId, json
};
