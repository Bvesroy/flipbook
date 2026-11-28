'use strict';

/* ============================================================================
   Unified Discovery IPC contract.

   Pure CommonJS. No Electron APIs, no dependencies, no I/O, no imports.
   Both the handler layer and the preload layer may require this file.

   Design rules:
   - One envelope for every channel: { ok, channel, data, warnings } or
     { ok, channel, error: { code, message, details? }, warnings }.
   - validateParams() is strict and reports every problem; sanitizeParams()
     is permissive and returns a fresh, bounded, JSON-safe copy.
   - Both walk the SAME schema table, so they cannot drift apart.
   - The renderer never supplies credentials, file paths, capability flags or
     fetch targets. URL-shaped values are parsed and private ranges refused.
   ========================================================================== */

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

const CHANNELS = deepFreeze({
  search: 'unified:search',
  cancel: 'unified:cancel',
  sources: 'unified:sources',
  status: 'unified:status',
  import: 'unified:import',
  recommendations: 'unified:recommendations',
  feedback: 'unified:feedback',
  graphBuild: 'unified:graph-build',
  graphExpand: 'unified:graph-expand',
  graphFilter: 'unified:graph-filter',
  settingsGet: 'unified:settings-get',
  settingsSet: 'unified:settings-set',
  history: 'unified:history'
});

/* Progressive search updates travel over one push channel with a typed
   payload. The type names mirror contracts/INTERFACE.md section 3. */
const EVENTS = deepFreeze({
  channel: 'unified:event',
  types: deepFreeze({
    status: 'status',
    results: 'results',
    dedupe: 'dedupe',
    ranked: 'ranked',
    done: 'done',
    error: 'error'
  }),
  statuses: deepFreeze({
    searching: 'searching',
    complete: 'complete',
    failed: 'failed',
    unavailable: 'unavailable',
    cancelled: 'cancelled'
  }),
  states: deepFreeze({
    queued: 'queued',
    running: 'running',
    cancelling: 'cancelling',
    cancelled: 'cancelled',
    complete: 'complete',
    failed: 'failed'
  })
});

const ERROR_CODES = deepFreeze({
  invalid_params: 'invalid_params',
  unknown_channel: 'unknown_channel',
  forbidden_field: 'forbidden_field',
  unsafe_url: 'unsafe_url',
  cancelled: 'cancelled',
  timeout: 'timeout',
  source_unavailable: 'source_unavailable',
  rate_limited: 'rate_limited',
  not_found: 'not_found',
  license_restricted: 'license_restricted',
  evidence_required: 'evidence_required',
  internal: 'internal'
});

const LIMITS = deepFreeze({
  query: 200,
  url: 2048,
  id: 160,
  searchId: 80,
  slug: 64,
  note: 2000,
  anyBytes: 4096,
  maxSources: 26,
  maxDocuments: 100,
  maxNodes: 500,
  maxSettingsKeys: 100
});

const KINDS = deepFreeze(['book', 'paper', 'article', 'dataset', 'code', 'webpage', 'document', 'audio', 'image']);
const AVAILABILITY = deepFreeze(['open_access', 'preview', 'licensed', 'restricted', 'unknown']);
const NODE_KINDS = deepFreeze([
  'topic', 'book', 'paper', 'author', 'researcher', 'institution', 'technology',
  'discipline', 'collection', 'citation'
]);
/* Canonical graph-edge vocabulary. Keep in lockstep with
   constants.GRAPH_EDGE_TYPES and schema.json $defs.GraphEdge.type.
   `extends` was a document Relation type, never a graph edge. */
const RELATION_TYPES = deepFreeze([
  'cites', 'related', 'authored', 'published_at', 'part_of', 'same_as', 'derived_from'
]);

/* ---------------------------------------------------------------- helpers */

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneDefault(value) {
  if (value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

function issue(ctx, path, code, message) {
  if (ctx && ctx.errors) ctx.errors.push({ path, code, message });
}

function normalizeKey(key) {
  return String(key).replace(/[-_]/g, '').toLowerCase();
}

/* Renderer-supplied capability/credential/path escalations are never valid,
   at any depth, on any channel. "author" is deliberately NOT in this set. */
const FORBIDDEN_KEYS = new Set([
  'auth', 'authorization', 'authenv', 'authenticated', 'credential', 'credentials',
  'apikey', 'token', 'accesstoken', 'refreshtoken', 'secret', 'password', 'passwd',
  'cookie', 'sessionid', 'bypass', 'bypassauth', 'skipauth', 'ignoreauth', 'paywall',
  'drm', 'unlock', 'allowprivate', 'allowlocal', 'allowinsecure', 'insecure',
  'rejectunauthorized', 'strictssl', 'proxy', 'localfile', 'filepath', 'file', 'path',
  'downloadurl', 'availability', 'openaccessoverride', 'evidencerequiredfalse'
]);
function isForbiddenKey(key) {
  return FORBIDDEN_KEYS.has(normalizeKey(key));
}

function isUnsafeIpv4(host) {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!parts) return false;
  const [a, b, c] = parts.slice(1).map(Number);
  if (parts.slice(1).map(Number).some((n) => n > 255)) return true;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function isUnsafeIpv6(host) {
  const h = host.toLowerCase();
  if (h.includes('%')) return true;
  if (h === '::' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (h.startsWith('::ffff:') || h.startsWith('0:0:0:0:0:ffff:')) return true;
  const first = h.split(':')[0] || '';
  if (/^(fc|fd)[0-9a-f]*$/.test(first)) return true; // unique local fc00::/7
  if (/^fe[89ab][0-9a-f]*$/.test(first)) return true; // link local fe80::/10
  return false;
}

/** Parse an external link. Returns a normalized http(s) URL or null.
 *  Exported so the egress layer applies the identical guard to outbound links. */
function normalizeExternalUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > LIMITS.url) return null;
  if (/[\u0000-\u001F\u007F]/.test(raw)) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (err) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return null;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return null;
  if (/[\[\]]/.test(host)) return null;
  if (host.includes(':') || rawHost.startsWith('[')) {
    if (isUnsafeIpv6(host)) return null;
  } else if (isUnsafeIpv4(host)) {
    return null;
  }
  return parsed.toString();
}

function looksLikeUrl(value) {
  return typeof value === 'string' &&
    (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(www\.|localhost\b|\d{1,3}\.)/i.test(value));
}

/* JSON-safe bounded copy. Unsafe URL-shaped strings become '' and forbidden
   keys are dropped. Used by sanitizeParams and by error details. */
function cleanAny(value, depth, seen, path, ctx) {
  if (depth > 6) return null;
  if (value === null) return null;
  if (typeof value === 'string') {
    if (looksLikeUrl(value) && !normalizeExternalUrl(value)) {
      issue(ctx, path, 'unsafe_url', 'Only public http(s) links are allowed.');
      return '';
    }
    return value.slice(0, LIMITS.anyBytes);
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return null;
  if (seen.has(value)) {
    issue(ctx, path, 'type', 'Circular values are not allowed.');
    return null;
  }
  seen.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.slice(0, 50).map((item, i) => cleanAny(item, depth + 1, seen, `${path}[${i}]`, ctx));
  } else if (isPlainObject(value)) {
    out = {};
    let count = 0;
    for (const key of Object.keys(value)) {
      if (isForbiddenKey(key)) {
        issue(ctx, `${path}.${key}`, 'forbidden_field', 'That field is not allowed.');
        continue;
      }
      if (++count > 50) break;
      out[key] = cleanAny(value[key], depth + 1, seen, `${path}.${key}`, ctx);
    }
  } else {
    out = null;
  }
  seen.delete(value);
  return out;
}

/* -------------------------------------------------------------- schema DSL */

function rule(kind, opts) {
  return Object.assign({ kind }, opts || {});
}
function str(min, max, opts) {
  return rule('string', Object.assign({ min, max }, opts));
}
function intRule(min, max, opts) {
  return rule('int', Object.assign({ min, max }, opts));
}
function numRule(min, max, opts) {
  return rule('number', Object.assign({ min, max }, opts));
}
function boolRule(def) {
  return rule('bool', { default: def === undefined ? false : def });
}
function oneOf(values, def, opts) {
  return rule('enum', Object.assign({ values, default: def, nullable: def === null }, opts));
}
function arr(item, maxItems, opts) {
  return rule('array', Object.assign({ item, maxItems }, opts));
}
function obj(fields, opts) {
  return rule('object', Object.assign({ fields }, opts));
}
function dict(value, opts) {
  return rule('dict', Object.assign({ value, maxKeys: LIMITS.maxSettingsKeys }, opts));
}
function defaultFor(r) {
  return Object.prototype.hasOwnProperty.call(r, 'default') ? cloneDefault(r.default) : null;
}

const SID = (opts) => str(1, LIMITS.searchId, opts);
const ID = (opts) => str(1, LIMITS.id, opts);
const SLUG = (opts) => rule('slug', Object.assign({ max: LIMITS.slug }, opts));
const NULLABLE_SID = () => str(1, LIMITS.searchId, { nullable: true, default: null });
const NULLABLE_ID = () => str(1, LIMITS.id, { nullable: true, default: null });
const NULLABLE_SLUG = () => rule('slug', { max: LIMITS.slug, nullable: true, default: null });

const RULES = deepFreeze({
  [CHANNELS.search]: {
    text: str(1, LIMITS.query, { required: true }),
    expanded: arr(str(1, LIMITS.query), 8, { default: [] }),
    intent: oneOf(['keyword', 'semantic', 'question', 'entity'], 'keyword'),
    operators: obj({
      exact: arr(str(1, 100), 5, { default: [] }),
      exclude: arr(str(1, 100), 5, { default: [] }),
      site: arr(rule('domain', { max: 200 }), 8, { default: [] }),
      author: str(0, 100, { default: '' }),
      yearFrom: intRule(1000, 2200, { nullable: true, default: null }),
      yearTo: intRule(1000, 2200, { nullable: true, default: null })
    }, { default: {} }),
    filters: obj({
      kind: oneOf(KINDS, null),
      yearFrom: intRule(1000, 2200, { nullable: true, default: null }),
      yearTo: intRule(1000, 2200, { nullable: true, default: null }),
      openAccess: boolRule(false),
      source: NULLABLE_SLUG(),
      license: str(0, 64, { default: '' }),
      availability: oneOf(AVAILABILITY, null)
    }, { default: {} }),
    scope: oneOf(['all', 'external', 'library'], 'all'),
    sources: arr(SLUG(), LIMITS.maxSources, { default: [] }),
    sort: oneOf(['relevance', 'date', 'citations', 'title'], 'relevance'),
    advanced: rule('any', { default: {}, maxBytes: LIMITS.anyBytes }),
    limit: intRule(1, 50, { default: 20 }),
    offset: intRule(0, 10000, { default: 0 }),
    searchId: NULLABLE_SID(),
    force: boolRule(false)
  },

  [CHANNELS.cancel]: { searchId: SID({ required: true }) },

  [CHANNELS.sources]: {
    category: oneOf(['all', 'scientific', 'books', 'general', 'additional'], 'all'),
    refresh: boolRule(false)
  },

  [CHANNELS.status]: {
    searchId: NULLABLE_SID(),
    scope: oneOf(['all', 'search', 'sources', 'import', 'graph'], 'all')
  },

  [CHANNELS.import]: {
    id: ID({ required: true }),
    source: SLUG({ required: true }),
    format: oneOf(['pdf', 'epub', 'source_link', 'preview'], 'source_link'),
    targetFolderId: str(1, 80, { nullable: true, default: null }),
    searchId: NULLABLE_SID()
  },

  [CHANNELS.recommendations]: {
    documentId: NULLABLE_ID(),
    limit: intRule(1, 50, { default: 10 }),
    strategy: oneOf(['semantic', 'coCitation', 'profile', 'hybrid'], 'hybrid'),
    excludeIds: arr(ID(), 50, { default: [] })
  },

  [CHANNELS.feedback]: {
    documentId: ID({ required: true }),
    kind: oneOf(['relevant', 'irrelevant', 'saved', 'opened', 'dismissed'], null, { required: true }),
    searchId: NULLABLE_SID(),
    score: numRule(-1, 1, { nullable: true, default: null }),
    note: str(0, LIMITS.note, { default: '' }),
    source: NULLABLE_SLUG()
  },

  [CHANNELS.graphBuild]: {
    searchId: NULLABLE_SID(),
    documentIds: arr(ID(), LIMITS.maxDocuments, { default: [] }),
    roots: arr(obj({
      id: ID({ required: true }),
      kind: oneOf(NODE_KINDS, null)
    }, { default: {} }), 25, { default: [] }),
    maxNodes: intRule(1, LIMITS.maxNodes, { default: 150 }),
    maxDepth: intRule(0, 4, { default: 2 }),
    includeCitations: boolRule(true),
    evidenceRequired: rule('constTrue', { default: true })
  },

  [CHANNELS.graphExpand]: {
    graphId: str(1, 80, { required: true }),
    /* The live handler needs the current graph; IDs alone cannot reconstruct it
       because graphs are built on demand and cached by searchId only optionally. */
    graph: obj({}, { required: true }),
    nodeId: ID({ required: true }),
    depth: intRule(0, 8, { default: 1 }),
    maxNodes: intRule(1, 200, { default: 50 }),
    hops: intRule(1, 2, { default: 1 }),
    relationTypes: arr(oneOf(RELATION_TYPES, 'related'), 8, { default: [] })
  },

  [CHANNELS.graphFilter]: {
    graphId: str(1, 80, { required: true }),
    graph: obj({}, { required: true }),
    filters: obj({}, { required: true }),
    kinds: arr(oneOf(NODE_KINDS, 'topic'), NODE_KINDS.length, { default: [] }),
    relationTypes: arr(oneOf(RELATION_TYPES, 'related'), 8, { default: [] }),
    minWeight: numRule(0, 1, { default: 0 }),
    sourceIds: arr(SLUG(), LIMITS.maxSources, { default: [] }),
    query: str(0, LIMITS.query, { default: '' }),
    maxNodes: intRule(1, LIMITS.maxNodes, { default: 150 })
  },

  [CHANNELS.settingsGet]: {
    keys: arr(str(1, 120), LIMITS.maxSettingsKeys, { default: [] }),
    key: str(1, 120, { nullable: true, default: null })
  },

  [CHANNELS.settingsSet]: {
    patch: dict(rule('any', { default: null, nullable: true, maxBytes: LIMITS.anyBytes }), { default: {} }),
    key: str(1, 120, { nullable: true, default: null }),
    value: rule('any', { nullable: true, default: null, maxBytes: LIMITS.anyBytes }),
    revision: intRule(0, Number.MAX_SAFE_INTEGER, { nullable: true, default: null })
  },

  [CHANNELS.history]: {
    action: oneOf(['list', 'get', 'delete', 'clear'], 'list'),
    id: NULLABLE_ID(),
    limit: intRule(1, 100, { default: 20 }),
    offset: intRule(0, 10000, { default: 0 }),
    query: str(0, LIMITS.query, { default: '' })
  }
});

/* ------------------------------------------------------------ schema walk */

function markRequired(r, path, ctx) {
  if (r.required) issue(ctx, path, 'required', 'This field is required.');
}

function coerce(r, value, path, ctx) {
  const fallback = defaultFor(r);
  if (value === undefined) {
    markRequired(r, path, ctx);
    return fallback;
  }
  if (value === null) {
    if (r.nullable) return null;
    markRequired(r, path, ctx);
    issue(ctx, path, 'type', 'null is not allowed for this field.');
    return fallback;
  }

  switch (r.kind) {
    case 'string': {
      let out = value;
      if (typeof out !== 'string') {
        issue(ctx, path, 'type', 'Expected a string.');
        out = String(out);
      }
      const min = r.min || 0;
      const max = r.max || LIMITS.query;
      if (out.length < min) issue(ctx, path, 'too_short', `Minimum length is ${min}.`);
      if (out.length > max) issue(ctx, path, 'too_long', `Maximum length is ${max}.`);
      return out.slice(0, max);
    }
    case 'slug': {
      let out = value;
      if (typeof out !== 'string') {
        issue(ctx, path, 'type', 'Expected a connector slug.');
        out = String(out);
      }
      out = out.slice(0, r.max || LIMITS.slug);
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(out) || out.length < 1) {
        issue(ctx, path, 'enum', 'Expected a lowercase connector slug.');
        return fallback;
      }
      return out;
    }
    case 'domain': {
      if (typeof value !== 'string' || !/^[a-z0-9.-]{1,200}$/i.test(value)) {
        issue(ctx, path, 'unsafe_url', 'Expected a hostname, not a URL.');
        return fallback;
      }
      const host = value.toLowerCase().replace(/\.$/, '');
      if (!host || host.includes('..') || host === 'localhost' ||
          host.endsWith('.localhost') || host.endsWith('.local') ||
          host.endsWith('.internal') || isUnsafeIpv4(host) ||
          (host.includes(':') && isUnsafeIpv6(host))) {
        issue(ctx, path, 'unsafe_url', 'That hostname is not a public external host.');
        return fallback;
      }
      return host;
    }
    case 'url': {
      const out = normalizeExternalUrl(value);
      if (!out) {
        issue(ctx, path, 'unsafe_url', 'Only public http(s) links are allowed.');
        return fallback;
      }
      return out;
    }
    case 'int': {
      let n = value;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        issue(ctx, path, 'type', 'Expected an integer.');
        n = Number(n);
      }
      if (!Number.isFinite(n)) return fallback;
      n = Math.trunc(n);
      if (n < r.min || n > r.max) issue(ctx, path, 'range', `Allowed range: ${r.min}..${r.max}.`);
      return Math.max(r.min, Math.min(r.max, n));
    }
    case 'number': {
      let n = value;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        issue(ctx, path, 'type', 'Expected a finite number.');
        n = Number(n);
      }
      if (!Number.isFinite(n)) return fallback;
      if (n < r.min || n > r.max) issue(ctx, path, 'range', `Allowed range: ${r.min}..${r.max}.`);
      return Math.max(r.min, Math.min(r.max, n));
    }
    case 'bool':
      if (typeof value !== 'boolean') issue(ctx, path, 'type', 'Expected a boolean.');
      return value === true;
    case 'enum':
      if (typeof value !== 'string' || !r.values.includes(value)) {
        issue(ctx, path, 'enum', `Allowed values: ${r.values.join(', ')}.`);
        return fallback;
      }
      return value;
    case 'constTrue':
      if (value !== true) {
        issue(ctx, path, ERROR_CODES.evidence_required,
          'Graph edges require metadata evidence; this invariant cannot be disabled.');
      }
      return true;
    case 'array': {
      if (!Array.isArray(value)) {
        issue(ctx, path, 'type', 'Expected an array.');
        return fallback;
      }
      if (value.length > r.maxItems) issue(ctx, path, 'too_long', `Maximum ${r.maxItems} items.`);
      return value.slice(0, r.maxItems).map((item, i) => coerce(r.item, item, `${path}[${i}]`, ctx));
    }
    case 'object':
      if (!isPlainObject(value)) {
        issue(ctx, path, 'type', 'Expected a plain object.');
        return fallback;
      }
      return walk(r.fields, value, path, ctx);
    case 'dict': {
      if (!isPlainObject(value)) {
        issue(ctx, path, 'type', 'Expected a plain object.');
        return fallback;
      }
      const out = {};
      let count = 0;
      for (const key of Object.keys(value)) {
        if (isForbiddenKey(key)) {
          issue(ctx, `${path}.${key}`, ERROR_CODES.forbidden_field, 'That setting is not allowed.');
          continue;
        }
        if (r.keyPattern && !r.keyPattern.test(key)) {
          issue(ctx, `${path}.${key}`, 'enum', 'Setting key is outside the unified.* allowlist.');
          continue;
        }
        if (++count > r.maxKeys) {
          issue(ctx, path, 'too_long', `Maximum ${r.maxKeys} settings keys.`);
          break;
        }
        out[key] = coerce(r.value, value[key], `${path}.${key}`, ctx);
      }
      if (r.required && count === 0) issue(ctx, path, 'required', 'At least one setting is required.');
      return out;
    }
    case 'any': {
      const seen = new WeakSet();
      const cleaned = cleanAny(value, 0, seen, path, ctx);
      const bytes = JSON.stringify(cleaned).length;
      if (bytes > (r.maxBytes || LIMITS.anyBytes)) {
        issue(ctx, path, 'too_long', 'Object is too large.');
        return fallback;
      }
      return cleaned;
    }
    default:
      issue(ctx, path, 'type', 'Unsupported schema rule.');
      return fallback;
  }
}

function walk(schema, input, base, ctx) {
  const out = {};
  for (const key of Object.keys(input)) {
    if (isForbiddenKey(key)) {
      issue(ctx, `${base}.${key}`, ERROR_CODES.forbidden_field, 'That field is not allowed.');
    } else if (!Object.prototype.hasOwnProperty.call(schema, key)) {
      issue(ctx, `${base}.${key}`, 'unknown_field', 'Unknown field for this channel.');
    }
  }
  for (const key of Object.keys(schema)) {
    out[key] = coerce(schema[key], input[key], `${base}.${key}`, ctx);
  }
  return out;
}

/* ----------------------------------------------------------- public API */

function createResult(channel, data, warnings) {
  return {
    ok: true,
    channel: typeof channel === 'string' ? channel : null,
    data: data === undefined ? null : data,
    warnings: Array.isArray(warnings)
      ? warnings.filter((w) => typeof w === 'string').slice(0, 20)
      : []
  };
}

function createError(channel, code, message, details) {
  const err = {
    code: typeof code === 'string' && code ? code : ERROR_CODES.internal,
    message: String(message == null ? 'The unified discovery request failed.' : message).slice(0, 500)
  };
  if (details !== undefined && details !== null) {
    err.details = cleanAny(details, 0, new WeakSet(), 'error.details', null);
  }
  return {
    ok: false,
    channel: typeof channel === 'string' ? channel : null,
    error: err,
    warnings: []
  };
}

function validateParams(channel, params) {
  const errors = [];
  const schema = RULES[channel];
  if (!schema) {
    return {
      ok: false,
      errors: [{ path: 'channel', code: ERROR_CODES.unknown_channel, message: 'Unknown unified channel.' }]
    };
  }
  if (!isPlainObject(params)) {
    return {
      ok: false,
      errors: [{ path: '$', code: 'type', message: 'params must be a plain object.' }]
    };
  }
  walk(schema, params, '$', { errors });
  return { ok: errors.length === 0, errors };
}

function sanitizeParams(channel, params) {
  const schema = RULES[channel];
  if (!schema || !isPlainObject(params)) return {};
  return walk(schema, params, '$', { errors: null });
}

module.exports = Object.freeze({
  CHANNELS,
  EVENTS,
  ERROR_CODES,
  LIMITS,
  createResult,
  createError,
  validateParams,
  sanitizeParams,
  normalizeExternalUrl
});
