'use strict';

// Runtime input validation for every Batch 4 backend boundary.
//
// Design rules:
//   * every exported validator is total: it returns a result, never throws;
//   * `value` is a fresh, JSON-serializable, zod-stripped object;
//   * NaN / Infinity / negative ids are rejected, not coerced into row ids;
//   * finite confidence values are clamped to 0..1 through contracts.clamp01;
//   * prototype-pollution keys are refused anywhere in the input tree.

const { z } = require('zod');
const C = require('./contracts');

/**
 * @typedef {Object} ValidationError
 * @property {string} field      Dot-separated path to the offending value ('' for the root).
 * @property {string} message    Human-readable reason.
 * @property {string} code       Stable machine code (zod code or a local code).
 *
 * @typedef {{ ok: true, value: * }} ValidationSuccess
 * @typedef {{ ok: false, errors: ValidationError[] }} ValidationFailure
 * @typedef {ValidationSuccess | ValidationFailure} ValidationResult
 *
 * @typedef {Object} ScanInput
 * @property {number|string} bookId Positive finite book id.
 * @property {string} [filePath] Optional path of the PDF to scan.
 * @property {string} [kind] Document kind, restricted to C.KINDS.documents.
 * @property {number|string} [from] First 1-based page.
 * @property {number|string} [to] Last 1-based page.
 * @property {number|string} [confidence] Minimum confidence, clamped to 0..1.
 *
 * @typedef {Object} Filters
 * @property {number|string} [bookId]
 * @property {number|string} [chapterId]
 * @property {number|string} [page]
 * @property {string} [kind] Document kind, restricted to C.KINDS.documents.
 * @property {number|string} [from]
 * @property {number|string} [to]
 * @property {number|string} [limit] 1..MAX_FILTER_LIMIT.
 *
 * @typedef {Object} SearchInput
 * @property {string} query Non-empty text (trimmed), at most MAX_QUERY_LENGTH chars.
 * @property {Filters} [filters]
 *
 * @typedef {Object} RelationInput
 * @property {number|string} a First book id.
 * @property {number|string} b Second, distinct book id.
 * @property {string} type One of C.KINDS.relations.
 * @property {string} [status] One of RELATION_STATUSES.
 * @property {number|string} [confidence] Clamped to 0..1.
 *
 * @typedef {Object} ComparisonInput
 * @property {number|string} a First book id.
 * @property {number|string} b Second, distinct book id.
 * @property {string} [mode] One of COMPARISON_MODES (default 'full').
 */

const MAX_QUERY_LENGTH = 500;
const MAX_TEXT_LENGTH = 20000;
const MAX_FILTER_LIMIT = 500;
const MAX_TREE_DEPTH = 12;
const MAX_TREE_NODES = 5000;

/** Keys that must never reach an object literal or a JSON merge. */
const FORBIDDEN_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);

/** Metadata fields a user correction may write. Everything else is refused. */
const METADATA_FIELDS = Object.freeze([
  'title', 'subtitle', 'author', 'authors', 'editor', 'editors',
  'translator', 'translators', 'publisher', 'published', 'year', 'date',
  'subject', 'subjects', 'keywords', 'language', 'isbn', 'issn', 'doi',
  'pages', 'pageCount', 'edition', 'series', 'volume', 'description',
  'abstract', 'docType', 'coverPath', 'notes'
]);

/** Fixed vocabulary for bi_relations.status. */
const RELATION_STATUSES = Object.freeze(['suggested', 'pending', 'inferred', 'confirmed', 'rejected']);

/** Fixed vocabulary for comparison mode; exported so callers can enumerate it. */
const COMPARISON_MODES = Object.freeze([
  'metadata', 'dna', 'structure', 'passages', 'figures', 'equations',
  'citations', 'themes', 'full'
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function failure(errors) {
  return { ok: false, errors };
}

function oneError(field, message, code) {
  return { field, message, code: code || 'INVALID_INPUT' };
}

function issueToError(issue) {
  return {
    field: Array.isArray(issue.path) ? issue.path.join('.') : '',
    message: String(issue.message || 'invalid value'),
    code: String(issue.code || 'INVALID_INPUT')
  };
}

/**
 * Walk the input tree looking for prototype-pollution keys, cycles and
 * pathological nesting. Object keys are read defensively: hostile getters and
 * proxies must not turn a validator into a thrown exception.
 * @param {*} root
 * @returns {ValidationError|null}
 */
function findUnsafeNode(root) {
  try {
    const seen = new WeakSet();
    const stack = [{ value: root, path: '', depth: 0 }];
    let nodes = 0;
    while (stack.length) {
      const { value, path, depth } = stack.pop();
      if (value === null || typeof value !== 'object') continue;
      if (seen.has(value)) continue;
      seen.add(value);
      nodes += 1;
      if (nodes > MAX_TREE_NODES) return oneError(path, 'input contains too many object nodes', 'TOO_LARGE');
      if (depth > MAX_TREE_DEPTH) return oneError(path, 'input is nested too deeply', 'TOO_DEEP');
      for (const key of Object.keys(value)) {
        const nextPath = path ? `${path}.${key}` : key;
        if (FORBIDDEN_KEYS.indexOf(key) !== -1) {
          return oneError(nextPath, `key "${key}" is not allowed`, 'FORBIDDEN_KEY');
        }
        const child = value[key];
        if (child !== null && typeof child === 'object') {
          stack.push({ value: child, path: nextPath, depth: depth + 1 });
        }
      }
    }
  } catch (err) {
    return oneError('', 'input could not be inspected safely', 'UNREADABLE_INPUT');
  }
  return null;
}

/**
 * Shared driver: normalize -> safety scan -> zod safeParse. Any unexpected
 * throw (getter, proxy, hostile transform) is converted into a failure result.
 * @param {z.ZodTypeAny} schema
 * @param {*} input
 * @param {(value: *) => *} [normalize]
 * @returns {ValidationResult}
 */
function run(schema, input, normalize) {
  try {
    const candidate = normalize ? normalize(input) : input;
    const unsafe = findUnsafeNode(candidate);
    if (unsafe) return failure([unsafe]);
    const parsed = schema.safeParse(candidate);
    if (parsed.success) return { ok: true, value: parsed.data };
    const errors = parsed.error.issues.map(issueToError);
    return failure(errors.length ? errors : [oneError('', 'invalid input')]);
  } catch (err) {
    return failure([oneError('', `invalid input: ${err && err.message ? err.message : String(err)}`)]);
  }
}

// ---------------------------------------------------------------------------
// Primitive schemas
// ---------------------------------------------------------------------------

function numericString(value) {
  if (typeof value === 'string' && /^\+?\d+$/.test(value.trim())) return Number(value.trim());
  return value;
}

/** Positive, finite, safe integer. Numeric strings from IPC are accepted. */
const bookIdSchema = z.preprocess(
  numericString,
  z.number().int().positive().finite().refine(Number.isSafeInteger, 'book id must be a safe integer')
);

/** 1-based page number. */
const pageSchema = z.preprocess(
  numericString,
  z.number().int().positive().finite().refine(Number.isSafeInteger, 'page must be a safe integer')
);

/** 1..MAX_FILTER_LIMIT result count. */
const limitSchema = z.preprocess(
  numericString,
  z.number().int().finite().min(1).max(MAX_FILTER_LIMIT)
);

/** Finite numeric confidence, clamped into 0..1 (NaN/Infinity refused). */
const confidenceSchema = z.preprocess(
  (value) => {
    if (typeof value === 'string' && value.trim() !== '') {
      const n = Number(value.trim());
      return Number.isFinite(n) ? n : value;
    }
    return value;
  },
  z.number().finite().transform((value) => C.clamp01(value))
);

/** Document kinds come from the single kernel vocabulary, never a local copy. */
const documentKindSchema = z.enum([...C.KINDS.documents]);

/** Relation types come from the kernel vocabulary. */
const relationTypeSchema = z.enum([...C.KINDS.relations]);

/** Relation lifecycle status. */
const relationStatusSchema = z.enum([...RELATION_STATUSES]);

/** Fixed comparison modes. */
const comparisonModeSchema = z.enum([...COMPARISON_MODES]);

/** Chapter/node ids may be numeric row ids or stable string ids. */
const chapterIdSchema = z.union([
  bookIdSchema,
  z.string().trim().min(1).max(128)
]);

/** Any JSON-serializable value used inside a correction patch. */
const jsonValueSchema = z.lazy(() => z.union([
  z.string().max(MAX_TEXT_LENGTH),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(jsonValueSchema).max(200),
  z.record(jsonValueSchema)
]));

// ---------------------------------------------------------------------------
// Composite schemas
// ---------------------------------------------------------------------------

const FILTER_KEYS = Object.freeze(['bookId', 'chapterId', 'page', 'kind', 'from', 'to', 'limit']);

/** Optional search filters. Unknown keys are stripped, not trusted. */
const filtersSchema = z.object({
  bookId: bookIdSchema.optional(),
  chapterId: chapterIdSchema.optional(),
  page: pageSchema.optional(),
  kind: documentKindSchema.optional(),
  from: pageSchema.optional(),
  to: pageSchema.optional(),
  limit: limitSchema.optional()
}).strict().superRefine((value, ctx) => {
  if (value.from != null && value.to != null && value.from > value.to) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['from'],
      message: 'from must be less than or equal to to'
    });
  }
});

/** Scan request: { bookId, ...opts }; also accepts a bare id or an `opts` wrapper. */
const scanInputSchema = z.preprocess(
  (input) => {
    if (typeof input === 'number' || typeof input === 'string') return { bookId: input };
    if (!isRecord(input)) return input;
    const out = { ...input };
    if (isRecord(out.opts)) {
      const opts = out.opts;
      delete out.opts;
      Object.assign(out, opts);
    }
    if (out.bookId === undefined && out.id !== undefined) out.bookId = out.id;
    return out;
  },
  z.object({
    bookId: bookIdSchema,
    filePath: z.string().trim().min(1).max(4096).optional(),
    kind: documentKindSchema.optional(),
    docType: documentKindSchema.optional(),
    language: z.string().trim().min(2).max(35).optional(),
    from: pageSchema.optional(),
    to: pageSchema.optional(),
    maxPages: pageSchema.optional(),
    force: z.boolean().optional(),
    reindex: z.boolean().optional(),
    ocr: z.boolean().optional(),
    confidence: confidenceSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(200).optional()
  }).strip().superRefine((value, ctx) => {
    if (value.from != null && value.to != null && value.from > value.to) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['from'],
        message: 'from must be less than or equal to to'
      });
    }
  })
);

/** Search request: a string, or { query, filters } with flattened filter keys. */
const searchQuerySchema = z.preprocess(
  (input) => {
    if (typeof input === 'string') return { query: input, filters: {} };
    if (!isRecord(input)) return input;
    const out = { ...input };
    if (out.query === undefined) {
      for (const alias of ['q', 'text', 'term', 'search']) {
        if (out[alias] !== undefined) { out.query = out[alias]; break; }
      }
    }
    let filters = isRecord(out.filters) ? { ...out.filters } : {};
    for (const key of FILTER_KEYS) {
      if (key !== 'filters' && out[key] !== undefined && filters[key] === undefined) filters[key] = out[key];
    }
    out.filters = filters;
    return out;
  },
  z.object({
    query: z.string().trim().min(1, 'query must not be empty').max(MAX_QUERY_LENGTH),
    filters: filtersSchema
  }).strip()
);

const METADATA_PATCH_SHAPE = Object.freeze(Object.fromEntries(
  [...METADATA_FIELDS, 'bookId'].map((field) => [field, field === 'bookId' ? bookIdSchema.optional() : jsonValueSchema.optional()])
));

/**
 * Correction patch. Strict by design: only METADATA_FIELDS (plus an optional
 * bookId for callers that pass it alongside) survive, pollution keys never do.
 */
const correctionPatchSchema = z.preprocess(
  (input) => {
    if (!isRecord(input)) return input;
    if (isRecord(input.patch)) return { ...input.patch, ...(input.bookId !== undefined ? { bookId: input.bookId } : {}) };
    if (Object.prototype.hasOwnProperty.call(input, 'field') &&
        Object.prototype.hasOwnProperty.call(input, 'value')) {
      return { [input.field]: input.value };
    }
    return input;
  },
  z.object(METADATA_PATCH_SHAPE).strict()
);

/** Relation request with kernel-restricted type and distinct endpoints. */
const relationSchema = z.preprocess(
  (input) => {
    if (!isRecord(input)) return input;
    const out = { ...input };
    const alias = (target, names) => {
      if (out[target] !== undefined) return;
      for (const name of names) {
        if (out[name] !== undefined) { out[target] = out[name]; break; }
      }
    };
    alias('a', ['bookA', 'documentA', 'from', 'source', 'left', 'idA']);
    alias('b', ['bookB', 'documentB', 'to', 'target', 'right', 'idB']);
    alias('type', ['relationType', 'relation', 'kind']);
    alias('status', ['state']);
    return out;
  },
  z.object({
    a: bookIdSchema,
    b: bookIdSchema,
    type: relationTypeSchema,
    status: relationStatusSchema.default('suggested'),
    confidence: confidenceSchema.optional(),
    evidence: jsonValueSchema.optional()
  }).strip().superRefine((value, ctx) => {
    if (value.a === value.b) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['b'],
        message: 'relation endpoints must be two distinct books'
      });
    }
  })
);

/** Comparison request with a fixed mode and two distinct books. */
const comparisonSchema = z.preprocess(
  (input) => {
    if (!isRecord(input)) return input;
    const out = { ...input };
    const alias = (target, names) => {
      if (out[target] !== undefined) return;
      for (const name of names) {
        if (out[name] !== undefined) { out[target] = out[name]; break; }
      }
    };
    alias('a', ['bookA', 'documentA', 'left', 'idA', 'x']);
    alias('b', ['bookB', 'documentB', 'right', 'idB', 'y']);
    alias('mode', ['type', 'comparisonMode']);
    alias('nodeA', ['node_a']);
    alias('nodeB', ['node_b']);
    if (out.mode === undefined) out.mode = 'full';
    return out;
  },
  z.object({
    a: bookIdSchema,
    b: bookIdSchema,
    mode: comparisonModeSchema,
    nodeA: chapterIdSchema.optional(),
    nodeB: chapterIdSchema.optional(),
    confidence: confidenceSchema.optional()
  }).strip().superRefine((value, ctx) => {
    if (value.a === value.b) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['b'],
        message: 'comparison requires two distinct books'
      });
    }
  })
);

// ---------------------------------------------------------------------------
// Public validators — total functions, never throw
// ---------------------------------------------------------------------------

/** @param {*} input @returns {ValidationResult} */
function validateScanInput(input) {
  return run(scanInputSchema, input);
}

/** @param {*} input @returns {ValidationResult} */
function validateCorrection(input) {
  return run(correctionPatchSchema, input);
}

/** @param {*} input @returns {ValidationResult} */
function validateSearchQuery(input) {
  return run(searchQuerySchema, input);
}

/** @param {*} input @returns {ValidationResult} */
function validateRelation(input) {
  return run(relationSchema, input);
}

/** @param {*} input @returns {ValidationResult} */
function validateComparison(input) {
  return run(comparisonSchema, input);
}

module.exports = {
  validateScanInput,
  validateCorrection,
  validateSearchQuery,
  validateRelation,
  validateComparison,
  bookIdSchema,
  pageSchema,
  limitSchema,
  confidenceSchema,
  documentKindSchema,
  relationTypeSchema,
  relationStatusSchema,
  comparisonModeSchema,
  chapterIdSchema,
  jsonValueSchema,
  filtersSchema,
  scanInputSchema,
  correctionPatchSchema,
  searchQuerySchema,
  relationSchema,
  comparisonSchema,
  METADATA_FIELDS,
  RELATION_STATUSES,
  COMPARISON_MODES,
  FORBIDDEN_KEYS,
  MAX_QUERY_LENGTH,
  MAX_FILTER_LIMIT
};

// ---------------------------------------------------------------------------
// Self-check: node main/bookintel/validators.js
// ---------------------------------------------------------------------------

if (require.main === module) {
  const cases = [
    ['scan valid', validateScanInput, { bookId: 7, kind: 'book', from: 1, to: 12, confidence: 1.8 }, true],
    ['scan numeric string id', validateScanInput, { bookId: '42' }, true],
    ['scan NaN id', validateScanInput, { bookId: NaN }, false],
    ['scan Infinity id', validateScanInput, { bookId: Infinity }, false],
    ['scan negative id', validateScanInput, { bookId: -3 }, false],
    ['scan bad document kind', validateScanInput, { bookId: 1, kind: 'novel' }, false],
    ['scan reversed page range', validateScanInput, { bookId: 1, from: 9, to: 2 }, false],
    ['correction valid', validateCorrection, { title: 'New title', authors: ['A', 'B'] }, true],
    ['correction single field', validateCorrection, { field: 'year', value: 1999 }, true],
    ['correction unknown field', validateCorrection, { favoriteColor: 'blue' }, false],
    ['correction __proto__', validateCorrection, JSON.parse('{"__proto__":{"polluted":true}}'), false],
    ['correction constructor', validateCorrection, { constructor: { x: 1 } }, false],
    ['correction nested prototype', validateCorrection, { title: JSON.parse('{"prototype":1}') }, false],
    ['search valid', validateSearchQuery, { query: '  entropy  ', filters: { bookId: 3, page: 10, limit: 25 } }, true],
    ['search bare string', validateSearchQuery, '  graph theory ', true],
    ['search empty', validateSearchQuery, { query: '   ' }, false],
    ['search too long', validateSearchQuery, { query: 'x'.repeat(MAX_QUERY_LENGTH + 1) }, false],
    ['search bad filter kind', validateSearchQuery, { query: 'q', filters: { kind: 'novel' } }, false],
    ['search limit too high', validateSearchQuery, { query: 'q', filters: { limit: 9999 } }, false],
    ['relation valid', validateRelation, { a: 1, b: 2, type: 'translation', confidence: -2 }, true],
    ['relation bad type', validateRelation, { a: 1, b: 2, type: 'sequel' }, false],
    ['relation same book', validateRelation, { a: 5, b: '5', type: 'edition' }, false],
    ['comparison valid', validateComparison, { a: 1, b: 2, mode: 'dna' }, true],
    ['comparison default mode', validateComparison, { a: 1, b: 2 }, true],
    ['comparison unknown mode', validateComparison, { a: 1, b: 2, mode: 'astrology' }, false],
    ['comparison same book', validateComparison, { a: 8, b: 8, mode: 'full' }, false]
  ];

  let failures = 0;
  for (const [name, fn, input, expectedOk] of cases) {
    const result = fn(input);
    const pass = result.ok === expectedOk &&
      (result.ok ? Object.prototype.toString.call(result.value) === '[object Object]' : Array.isArray(result.errors) && result.errors.length > 0);
    if (!pass) failures += 1;
    const detail = result.ok
      ? `value=${JSON.stringify(result.value)}`
      : `errors=${JSON.stringify(result.errors)}`;
    console.log(`${pass ? 'PASS' : 'FAIL'} ${name}: ok=${result.ok} ${detail}`);
  }
  console.log(`self-check: ${cases.length - failures}/${cases.length} cases passed`);
  process.exitCode = failures === 0 ? 0 : 1;
}
