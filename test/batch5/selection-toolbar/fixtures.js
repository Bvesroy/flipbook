/* ============================================================================
   Batch 5 / Feature 45 (selection-toolbar) — shared test fixtures.

   AUTHORITATIVE SOURCE: docs/batch5/CONTRACT.md (v1.0, read in full).
   The feature implementation is written in parallel by the core agent, so all
   loads here are defensive: a missing module is reported, never fabricated.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FEATURE = 'selection-toolbar';
const FEATURE_DIR = path.join(REPO_ROOT, 'main', 'batch5', FEATURE);
const RENDERER_DIR = path.join(REPO_ROOT, 'renderer', 'batch5', FEATURE);
const ENTRY = path.join(FEATURE_DIR, 'index.js');
const SHARED = path.join(REPO_ROOT, 'main', 'batch5', 'contract.js');
const CONTRACT_DOC = path.join(REPO_ROOT, 'docs', 'batch5', 'CONTRACT.md');

/** Load a CommonJS module defensively (parallel swarm: it may not exist yet). */
function load(file) {
  try {
    const resolved = require.resolve(file);
    delete require.cache[resolved];
    return { ok: true, value: require(resolved), path: resolved };
  } catch (err) {
    return {
      ok: false,
      code: (err && err.code) || 'ERROR',
      reason: (err && err.message) || String(err)
    };
  }
}

function featureFiles() {
  const out = [];
  for (const dir of [FEATURE_DIR, RENDERER_DIR]) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.js')) out.push(path.join(dir, name));
    }
  }
  return out.sort();
}

/** All feature modules that could be loaded right now, as { file, exports }. */
function loadFeatureRoots() {
  const entry = load(ENTRY);
  const roots = [];
  if (entry.ok) roots.push({ file: ENTRY, exports: entry.value });
  for (const file of featureFiles()) {
    if (file === ENTRY || !file.startsWith(FEATURE_DIR)) continue;
    const loaded = load(file);
    if (loaded.ok) roots.push({ file, exports: loaded.value });
  }
  return { entry, roots };
}

/** Read a dotted path without throwing on null intermediate values. */
function getPath(obj, dotted) {
  let cur = obj;
  for (const key of dotted.split('.')) {
    if (cur == null || (typeof cur !== 'object' && typeof cur !== 'function')) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** First non-null candidate export across all loaded roots. */
function findExport(roots, candidates) {
  for (const root of roots) {
    for (const name of candidates) {
      const value = getPath(root.exports, name);
      if (value !== undefined && value !== null) return { value, via: `${path.basename(root.file)}:${name}` };
    }
  }
  return null;
}

/** First defined value among result-shape candidates. */
function resultValue(out, candidates) {
  for (const name of candidates) {
    const value = getPath(out, name);
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

/**
 * Try a set of argument shapes against a discovered function and return the
 * first successful (awaited) result. Records why each shape failed so a test
 * can report an honest skip instead of a false pass.
 */
async function callShapes(fn, shapes) {
  const failures = [];
  for (const args of shapes) {
    try {
      const value = await fn(...args);
      return { ok: true, value, args };
    } catch (err) {
      failures.push(`${JSON.stringify(args)} => ${(err && err.message) || String(err)}`);
    }
  }
  return { ok: false, failures };
}

/* -------------------------------------------------------------------------
   Contract-derived canonical data
   ------------------------------------------------------------------------- */

/**
 * 13 toolbar action OPS. CONTRACT.md §9 line 236-238 lists 14 user-facing
 * capabilities; `copy` is a clipboard/local action and is not a server op,
 * leaving 13 addressable ops. `copy` is still checked as a capability in the
 * contract test. Documented in REPORT.md as an interpretation, not a fact.
 */
const ACTION_OPS = Object.freeze([
  'highlight',
  'underline',
  'strikethrough',
  'note',
  'library-search',
  'related-concepts',
  'similar-explanations',
  'explain',
  'questions',
  'notebook',
  'course',
  'flashcard',
  'references'
]);

/** All 14 capabilities literally named in CONTRACT.md §9 for feature 45. */
const CAPABILITIES = Object.freeze([...ACTION_OPS.slice(0, 4), 'copy', ...ACTION_OPS.slice(4)]);

const QUOTE_CASES = Object.freeze([
  { name: 'plain ASCII', quote: 'The quick brown fox jumps over the lazy dog.' },
  { name: 'double quotes', quote: 'She said "hello" and left.' },
  { name: 'single quotes and apostrophe', quote: "It's quoted: 'alpha' 'beta'." },
  { name: 'mixed quotes and backticks', quote: '`code` "double" \'single\' end.' },
  { name: 'LF newlines', quote: 'line one\nline two\nline three' },
  { name: 'CRLF newlines', quote: 'crlf one\r\ncrlf two' },
  { name: 'tabs', quote: 'col1\tcol2\tcol3' },
  { name: 'leading/trailing whitespace', quote: '  keep me exactly  ' },
  { name: 'unicode Latin + accents', quote: 'Café naïve — résumé, crème brûlée.' },
  { name: 'unicode CJK', quote: '第一章：知识的边界（一九四九）' },
  { name: 'unicode emoji + combining marks', quote: '🧪 e\u0301 (e + combining acute) ✅' },
  { name: 'unicode RTL', quote: 'اللغة العربية — معرفة' },
  { name: 'empty string', quote: '' },
  { name: 'blank string', quote: '   ' }
]);

const RECT_CASES = Object.freeze([
  { name: 'exact in-range rect', input: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, expected: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } },
  { name: 'full page', input: { x: 0, y: 0, w: 1, h: 1 }, expected: { x: 0, y: 0, w: 1, h: 1 } },
  { name: 'zero-size rect', input: { x: 0.5, y: 0.5, w: 0, h: 0 }, expected: { x: 0.5, y: 0.5, w: 0, h: 0 } },
  { name: 'negative coords clamped to 0', input: { x: -0.2, y: -0.5, w: 0.1, h: 0.1 }, expected: { x: 0, y: 0, w: 0.1, h: 0.1 } },
  { name: 'w beyond right edge clipped', input: { x: 0.8, y: 0.1, w: 0.9, h: 0.2 }, expected: { x: 0.8, y: 0.1, w: 0.2, h: 0.2 } },
  { name: 'h beyond bottom edge clipped', input: { x: 0.1, y: 0.7, w: 0.2, h: 0.8 }, expected: { x: 0.1, y: 0.7, w: 0.2, h: 0.3 } },
  { name: 'width/height aliases', input: { x: 0.2, y: 0.3, width: 0.25, height: 0.35 }, expected: { x: 0.2, y: 0.3, w: 0.25, h: 0.35 } },
  { name: 'pixel coords clamped to page', input: { x: 200, y: 300, w: 100, h: 150 }, expected: { x: 1, y: 1, w: 0, h: 0 } },
  { name: 'missing h yields null rect', input: { x: 0.1, y: 0.2, w: 0.3 }, expected: null },
  { name: 'non-numeric w yields null rect', input: { x: 0.1, y: 0.2, w: 'abc', h: 0.4 }, expected: null },
  { name: 'empty rect object yields null rect', input: {}, expected: null }
]);

/** CONTRACT.md §6: confidence < 0.7 => needsReview true, quote not usable. */
const OCR_CASES = Object.freeze([
  { name: '0.69 below threshold', confidence: 0.69, needsReview: true },
  { name: '0.699999 just below', confidence: 0.699999, needsReview: true },
  { name: '0 exactly', confidence: 0, needsReview: true },
  { name: '-0.1 negative', confidence: -0.1, needsReview: true },
  { name: '0.7 at threshold', confidence: 0.7, needsReview: false },
  { name: '0.70 float representation', confidence: 0.70, needsReview: false },
  { name: '0.700001 just above', confidence: 0.700001, needsReview: false },
  { name: '1.0 maximum', confidence: 1, needsReview: false },
  { name: '1.2 above range accepted', confidence: 1.2, needsReview: false },
  { name: 'null confidence fails closed', confidence: null, needsReview: true },
  { name: 'undefined confidence fails closed', confidence: undefined, needsReview: true },
  { name: 'NaN confidence fails closed', confidence: NaN, needsReview: true },
  { name: 'numeric string coerced', confidence: '0.8', needsReview: false }
]);

/** Probe argument shapes for discovered feature exports. */
const SHAPES = Object.freeze({
  ocr: [
    [(c) => ({ text: 'OCR passage', confidence: c, method: 'ocr' })],
    [{ confidence: 0.69, quote: 'OCR passage', extractionMethod: 'ocr' }]
  ],
  label: [['ocr'], ['selection'], [{ method: 'ocr' }]],
  query: [['Café naïve "quantum" theory'], [{ quote: 'Café naïve "quantum" theory' }], [{ text: 'Café naïve "quantum" theory' }]],
  capture: [
    [{ bookId: 1, page: 3, quote: 'exact passage', rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } }],
    [{ selection: { bookId: 1, page: 3, quote: 'exact passage', rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } } }]
  ]
});

const VALID_SELECTION = Object.freeze({
  bookId: 7,
  page: 12,
  chapter: 'Chapter 3',
  section: '3.2',
  quote: 'An exact passage with “smart quotes”\nand a newline.',
  rect: { x: 0.12, y: 0.34, w: 0.45, h: 0.56 },
  note: 'verification fixture',
  method: 'selection',
  confidence: 1
});

const INVALID_SELECTIONS = Object.freeze([
  { name: 'null', value: null },
  { name: 'undefined', value: undefined },
  { name: 'empty object', value: {} },
  { name: 'empty quote', value: { bookId: 7, page: 12, quote: '' } },
  { name: 'quote only (no bookId/page)', value: { quote: 'orphan quote' } },
  { name: 'bookId only', value: { bookId: 7 } },
  { name: 'page only', value: { page: 12 } },
  { name: 'negative bookId', value: { bookId: -1, page: 12, quote: 'x' } },
  { name: 'NaN page', value: { bookId: 7, page: NaN, quote: 'x' } },
  { name: 'non-string quote', value: { bookId: 7, page: 12, quote: 42 } },
  { name: 'malformed rect', value: { bookId: 7, page: 12, quote: 'x', rect: { x: 'nope', y: 0, w: 1, h: 1 } } },
  { name: 'array instead of object', value: [1, 2, 3] },
  { name: 'string instead of object', value: 'just a string' }
]);

/** Reference oracle for CONTRACT.md §6 (source-grounding rule). */
function referenceOcrGuard(input) {
  const confidence = Number(input && input.confidence);
  const needsReview = !Number.isFinite(confidence) || confidence < 0.7;
  const raw = input && (input.text != null ? input.text : input.quote);
  return {
    needsReview,
    quote: needsReview || typeof raw !== 'string' ? null : raw
  };
}

/** Reference oracle for extraction-method labels (shape contract only). */
const REFERENCE_EXTRACTION_LABELS = Object.freeze({
  selection: 'Selected text',
  'text-layer': 'PDF text layer',
  ocr: 'OCR (optical character recognition)',
  manual: 'Manually entered',
  annotation: 'Existing annotation',
  library: 'Library search'
});

/** Reference oracle for library-search query construction. */
function referenceLibraryQuery(quote) {
  if (typeof quote !== 'string' || !quote.trim()) return null;
  return quote.replace(/\s+/g, ' ').trim();
}

const QUERY_CASES = Object.freeze([
  { name: 'plain quote', quote: 'quantum entanglement', expect: 'quantum entanglement' },
  { name: 'unicode preserved', quote: 'Café naïve 理論', expect: 'Café naïve 理論' },
  { name: 'newlines collapsed', quote: 'line one\nline two', expect: 'line one line two' },
  { name: 'tabs collapsed', quote: 'a\tb\tc', expect: 'a b c' },
  { name: 'mixed quotes retained', quote: '"hello" \'world\'', expect: '"hello" \'world\'' },
  { name: 'whitespace trimmed', quote: '  padded  ', expect: 'padded' },
  { name: 'empty quote', quote: '', expect: null },
  { name: 'blank quote', quote: '   ', expect: null },
  { name: 'non-string quote', quote: 42, expect: null }
]);

module.exports = {
  REPO_ROOT,
  FEATURE,
  FEATURE_DIR,
  RENDERER_DIR,
  ENTRY,
  SHARED,
  CONTRACT_DOC,
  load,
  featureFiles,
  loadFeatureRoots,
  getPath,
  findExport,
  resultValue,
  callShapes,
  ACTION_OPS,
  CAPABILITIES,
  QUOTE_CASES,
  RECT_CASES,
  OCR_CASES,
  SHAPES,
  VALID_SELECTION,
  INVALID_SELECTIONS,
  referenceOcrGuard,
  REFERENCE_EXTRACTION_LABELS,
  referenceLibraryQuery,
  QUERY_CASES
};
