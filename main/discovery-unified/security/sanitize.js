/* ============================================================================
   Discovery-unified sanitizers.

   Applied at every trust boundary (query input, source payload, HTTP params):
   strip control characters, cap strings / arrays / object size / depth / node
   count, drop prototype-pollution keys (__proto__, constructor, prototype) at
   ANY depth, and never mutate the caller's input. `raw` is kept, but cleaned.

   Zero dependencies, CommonJS, plain-node testable.
   ========================================================================== */

'use strict';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;

const DEFAULT_LIMITS = Object.freeze({
  maxDepth: 12,
  maxString: 20000,
  maxArray: 500,
  maxKeys: 200,
  maxNodes: 5000,
  maxBytes: 1000000
});

const DOC_LIMITS = Object.freeze({
  maxDepth: 12,
  maxString: 20000,
  maxArray: 500,
  maxKeys: 200,
  maxNodes: 5000,
  maxBytes: 1000000
});

const RAW_LIMITS = Object.freeze({
  maxDepth: 16,
  maxString: 50000,
  maxArray: 2000,
  maxKeys: 500,
  maxNodes: 10000,
  maxBytes: 2000000
});

const QUERY_LIMITS = Object.freeze({
  maxDepth: 8,
  maxString: 4000,
  maxArray: 200,
  maxKeys: 100,
  maxNodes: 2000,
  maxBytes: 100000
});

const PARAM_LIMITS = Object.freeze({
  maxDepth: 6,
  maxString: 4000,
  maxArray: 100,
  maxKeys: 200,
  maxNodes: 2000,
  maxBytes: 100000
});

/** Tighter budget for anything crossing into logs / telemetry. */
const LOG_LIMITS = Object.freeze({
  maxDepth: 8,
  maxString: 2000,
  maxArray: 100,
  maxKeys: 80,
  maxNodes: 1000,
  maxBytes: 100000
});

function limitsFrom(options, base) {
  if (!options || typeof options !== 'object') return base;
  const out = Object.assign({}, base);
  for (const key of Object.keys(base)) {
    if (Number.isFinite(options[key]) && options[key] > 0) out[key] = options[key];
  }
  return out;
}

/** Remove C0/C1/DEL control characters (never collapse whitespace silently). */
function stripControl(value) {
  return String(value == null ? '' : value).replace(CONTROL_RE, '');
}

function cleanString(value, max) {
  return stripControl(value).slice(0, max);
}

function finiteOrNull(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function freshCtx() {
  return { seen: new WeakSet(), nodes: 0, bytes: 0 };
}

/** Cap a string by characters AND by the running byte budget of this copy. */
function takeString(value, limits, ctx) {
  const text = cleanString(value, limits.maxString);
  if (ctx) {
    if (ctx.bytes + text.length > limits.maxBytes) return null;
    ctx.bytes += text.length;
  }
  return text;
}

/**
 * Deep, non-mutating, pollution-proof copy of any JSON-like value.
 * Getter access is avoided by reading value descriptors instead of `obj[key]`.
 */
function clean(value, ctx, limits, depth = 0) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return takeString(value, limits, ctx);
  if (type === 'number') return finiteOrNull(value);
  if (type === 'boolean') return value;
  if (type === 'bigint' || type === 'symbol') return cleanString(String(value), limits.maxString);
  if (type !== 'object') return null; // functions, undefined

  if (ctx.seen.has(value) || ctx.nodes >= limits.maxNodes || depth >= limits.maxDepth) return null;
  ctx.nodes += 1;
  ctx.seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = [];
    const n = Math.min(value.length, limits.maxArray);
    for (let i = 0; i < n; i += 1) {
      out.push(clean(value[i], ctx, limits, depth + 1));
    }
  } else {
    out = {};
    let keys = 0;
    for (const key of Object.keys(value)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      if (keys >= limits.maxKeys) break;
      const safeKey = cleanString(key, 200);
      if (!safeKey || DANGEROUS_KEYS.has(safeKey)) continue;
      if (ctx.bytes + safeKey.length > limits.maxBytes) break;
      ctx.bytes += safeKey.length;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      const child = descriptor && 'value' in descriptor ? descriptor.value : null;
      out[safeKey] = clean(child, ctx, limits, depth + 1);
      keys += 1;
    }
  }
  ctx.seen.delete(value);
  return out;
}

function cleanObject(value, limits) {
  const out = clean(value, freshCtx(), limits);
  return out && typeof out === 'object' && !Array.isArray(out) ? out : {};
}

function stringArray(value, limits) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, limits.maxArray).map((v) => cleanString(v, limits.maxString));
}

const QUERY_ENUMS = {
  intent: ['keyword', 'semantic', 'question', 'entity'],
  scope: ['all', 'external', 'library'],
  sort: ['relevance', 'date', 'citations', 'title']
};

function pickEnum(value, allowed, fallback) {
  const v = cleanString(value, 100);
  return allowed.includes(v) ? v : fallback;
}

/**
 * Sanitize the query model (INTERFACE.md §4). Accepts an object or a raw text
 * string. Returns a fresh, capped object with safe defaults and no dangerous
 * keys at any depth.
 */
function sanitizeQuery(query, options = {}) {
  const limits = limitsFrom(options, QUERY_LIMITS);
  const source = typeof query === 'string' ? { text: query } : query;
  const base = cleanObject(source, limits);

  const out = {
    text: cleanString(base.text, limits.maxString),
    expanded: stringArray(base.expanded, limits).filter((s) => s.length > 0),
    intent: pickEnum(base.intent, QUERY_ENUMS.intent, 'keyword'),
    operators: objectOrEmpty(base.operators),
    filters: objectOrEmpty(base.filters),
    scope: pickEnum(base.scope, QUERY_ENUMS.scope, 'all'),
    sources: stringArray(base.sources, limits).filter((s) => s.length > 0),
    sort: pickEnum(base.sort, QUERY_ENUMS.sort, 'relevance'),
    advanced: objectOrEmpty(base.advanced)
  };

  const ops = out.operators;
  for (const key of ['exact', 'exclude', 'site']) {
    ops[key] = stringArray(ops[key], limits).filter((s) => s.length > 0);
  }
  if ('author' in ops) ops.author = cleanString(ops.author, limits.maxString);
  for (const key of ['yearFrom', 'yearTo']) {
    if (key in ops) ops[key] = finiteOrNull(ops[key]);
  }
  const filters = out.filters;
  for (const key of ['yearFrom', 'yearTo']) {
    if (key in filters) filters[key] = finiteOrNull(filters[key]);
  }
  if ('openAccess' in filters) filters.openAccess = Boolean(filters.openAccess);
  return out;
}

function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const DOC_STRING_FIELDS = [
  'id', 'fingerprint', 'kind', 'title', 'subtitle', 'abstract', 'description',
  'source', 'sourceName', 'sourceUrl', 'sourceCategory', 'doi', 'isbn', 'url',
  'license', 'rights', 'availability', 'previewUrl', 'downloadUrl',
  'thumbnailUrl', 'language', 'publishedAt', 'retrievedAt'
];
const DOC_STRING_ARRAY_FIELDS = [
  'fileFormats', 'keywords', 'subjects', 'references'
];
const DOC_NUMBER_FIELDS = ['year', 'citationCount', 'referencedByCount', 'score'];
const DOC_OBJECT_ARRAY_FIELDS = ['authors', 'entities', 'relations', 'explanations'];

/**
 * Sanitize a UnifiedDocument. `raw` survives (deep-cleaned) so connectors keep
 * all source-specific fields; dangerous keys are removed at every depth.
 * Returns null for a non-object input.
 */
function sanitizeDocument(doc, options = {}) {
  const limits = limitsFrom(options, DOC_LIMITS);
  const base = clean(doc, freshCtx(), limits);
  if (!base || typeof base !== 'object' || Array.isArray(base)) return null;

  for (const key of DOC_STRING_FIELDS) {
    if (key in base) base[key] = cleanString(base[key], limits.maxString);
  }
  for (const key of DOC_STRING_ARRAY_FIELDS) {
    if (key in base) base[key] = stringArray(base[key], limits);
  }
  for (const key of DOC_NUMBER_FIELDS) {
    if (key in base) base[key] = finiteOrNull(base[key]);
  }
  if ('openAccess' in base) base.openAccess = Boolean(base.openAccess);
  for (const key of DOC_OBJECT_ARRAY_FIELDS) {
    if (Array.isArray(base[key])) {
      base[key] = base[key]
        .slice(0, limits.maxArray)
        .filter((v) => v && typeof v === 'object' && !Array.isArray(v));
    }
  }

  // Raw gets its own generous budget; still pollution-proof and capped.
  base.raw = clean(doc && typeof doc === 'object' ? doc.raw : null, freshCtx(), limitsFrom(options, RAW_LIMITS));
  if (!base.raw || typeof base.raw !== 'object' || Array.isArray(base.raw)) base.raw = {};
  base.provenance = cleanObject(base.provenance, limits);
  return base;
}

/** Accept object, URLSearchParams, [k,v] pairs or a raw query string. */
function toEntries(params) {
  if (params == null) return [];
  if (typeof params === 'string') {
    try {
      return Array.from(new URLSearchParams(params).entries());
    } catch (_) {
      return [];
    }
  }
  if (typeof URLSearchParams !== 'undefined' && params instanceof URLSearchParams) {
    return Array.from(params.entries());
  }
  if (Array.isArray(params)) {
    return params
      .filter((p) => Array.isArray(p) && p.length >= 2)
      .map((p) => [p[0], p[1]]);
  }
  if (typeof params === 'object') return Object.entries(params);
  return [];
}

/** Sanitize HTTP/search parameters into a flat object of strings or string arrays. */
function sanitizeSearchParams(params, options = {}) {
  const limits = limitsFrom(options, PARAM_LIMITS);
  const out = {};
  let keys = 0;
  for (const [rawKey, rawValue] of toEntries(params)) {
    if (keys >= limits.maxKeys) break;
    const key = cleanString(rawKey, 200);
    if (!key || DANGEROUS_KEYS.has(key)) continue;
    const value = Array.isArray(rawValue)
      ? stringArray(rawValue, limits)
      : cleanString(rawValue, limits.maxString);
    if (Object.prototype.hasOwnProperty.call(out, key)) {
      const existing = Array.isArray(out[key]) ? out[key] : [out[key]];
      out[key] = existing.concat(value).slice(0, limits.maxArray);
    } else {
      out[key] = value;
      keys += 1;
    }
  }
  return out;
}

/* --------------------------------------------------------------------------
   Log / telemetry boundary.

   Anything crossing into a log sink is deep-copied under a tighter budget,
   stripped of control characters, and redacted for emails, URL userinfo,
   secret-bearing query parameters, auth schemes and credential-shaped values.
   Contract-shaped fields (id, fingerprint, title, sourceUrl, license,
   availability, openAccess, authors, ...) are PRESERVED — only their values
   are redacted when they actually match a secret pattern. Sensitive field
   names keep the key but replace the value with a marker.
   -------------------------------------------------------------------------- */

const REDACTED = '[redacted]';
const REDACTED_EMAIL = '[redacted-email]';

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const URL_USERINFO_RE = /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/)[^/\s@]+@/g;
const SECRET_QUERY_RE = /([?&](?:access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|token|secret|password|passwd|auth|authorization|cookie|session|sig|signature|code)=)[^&#\s]+/gi;
const AUTH_SCHEME_RE = /\b(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{6,})/gi;

const SECRET_VALUE_PATTERNS = [
  /\b(?:sk|rk|pk|svc)-[A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[A-Za-z0-9_-]{20,}\b/g,
  /\bAQ\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|glpat)[_-][A-Za-z0-9_-]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b[A-Fa-f0-9]{32,}\b/g,
  /\b(?=[A-Za-z0-9_-]{20,}\b)(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}\b/g
];

const SENSITIVE_KEY_RE = /(?:password|passwd|secret|token|apikey|credential|cookie|session|authorization|bearer|privatekey|accesskey|clientsecret|dsn|connectionstring)/i;

/** True for field names whose VALUE must never reach a log sink. 'author' is deliberately safe. */
function isSensitiveKey(key) {
  return SENSITIVE_KEY_RE.test(String(key).toLowerCase().replace(/[^a-z0-9]/g, ''));
}

/** Redact one string. Non-strings are stringified; control chars are removed. */
function redactSensitive(value) {
  let text = stripControl(value);
  if (!text) return '';
  text = text.replace(URL_USERINFO_RE, `$1${REDACTED}@`);
  text = text.replace(SECRET_QUERY_RE, `$1${REDACTED}`);
  text = text.replace(AUTH_SCHEME_RE, `$1 ${REDACTED}`);
  text = text.replace(EMAIL_RE, REDACTED_EMAIL);
  for (const pattern of SECRET_VALUE_PATTERNS) text = text.replace(pattern, REDACTED);
  return text;
}

/**
 * Bounded, non-mutating, redacted copy safe to hand to logs/telemetry.
 * Accepts strings (query text) or JSON-like objects (fields / document slices).
 */
function cleanForLog(value, ctx, limits, depth = 0) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return takeString(redactSensitive(value), limits, ctx);
  if (type === 'number') return finiteOrNull(value);
  if (type === 'boolean') return value;
  if (type === 'bigint' || type === 'symbol') return takeString(redactSensitive(String(value)), limits, ctx);
  if (type !== 'object') return null;

  if (value instanceof Error) {
    return {
      name: takeString(value.name, limits, ctx),
      message: takeString(redactSensitive(value.message || ''), limits, ctx),
      code: value.code == null ? null : takeString(redactSensitive(value.code), limits, ctx)
    };
  }
  if (ctx.seen.has(value) || ctx.nodes >= limits.maxNodes || depth >= limits.maxDepth) return null;
  ctx.nodes += 1;
  ctx.seen.add(value);

  let out;
  if (Array.isArray(value)) {
    out = [];
    const n = Math.min(value.length, limits.maxArray);
    for (let i = 0; i < n; i += 1) out.push(cleanForLog(value[i], ctx, limits, depth + 1));
  } else {
    out = {};
    let keys = 0;
    for (const key of Object.keys(value)) {
      if (keys >= limits.maxKeys) break;
      const safeKey = cleanString(key, 200);
      if (!safeKey || DANGEROUS_KEYS.has(safeKey)) continue;
      if (ctx.bytes + safeKey.length > limits.maxBytes) break;
      ctx.bytes += safeKey.length;
      if (isSensitiveKey(safeKey)) {
        out[safeKey] = REDACTED; // keep the field, mask the value
        keys += 1;
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      const child = descriptor && 'value' in descriptor ? descriptor.value : null;
      out[safeKey] = cleanForLog(child, ctx, limits, depth + 1);
      keys += 1;
    }
  }
  ctx.seen.delete(value);
  return out;
}

function sanitizeForLog(value, options = {}) {
  return cleanForLog(value, freshCtx(), limitsFrom(options, LOG_LIMITS), 0);
}

module.exports = {
  sanitizeQuery,
  sanitizeDocument,
  sanitizeSearchParams,
  clean,
  stripControl,
  DANGEROUS_KEYS,
  DEFAULT_LIMITS,
  // hardening additions
  sanitizeForLog,
  redactSensitive,
  isSensitiveKey,
  LOG_LIMITS,
  REDACTED,
  REDACTED_EMAIL
};
