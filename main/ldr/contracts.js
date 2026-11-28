/* ============================================================================
   Local Deep Research bridge — shared contracts (interface lock).

   This is the only file every LDR module and the renderer panel import. It
   defines the IPC channel names, the result envelope, the egress vocabulary,
   the engine/strategy identifiers and the small set of guards every network
   call must pass through. Changing a channel here changes it everywhere, so
   additions are allowed but renames are not.

   Nothing in this file touches Electron, the DOM, the network or the
   filesystem. It is pure and therefore trivially testable.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');

/** IPC channels owned exclusively by this feature. */
const CHANNELS = Object.freeze({
  status: 'ldr:status',
  health: 'ldr:health',
  engines: 'ldr:engines',
  engineSearch: 'ldr:engine:search',
  strategies: 'ldr:strategies',
  run: 'ldr:run',
  runCancel: 'ldr:run:cancel',
  runs: 'ldr:runs',
  runGet: 'ldr:run:get',
  chatStart: 'ldr:chat:start',
  chatSend: 'ldr:chat:send',
  chatList: 'ldr:chat:list',
  chatGet: 'ldr:chat:get',
  chatCancel: 'ldr:chat:cancel',
  subscriptionsCreate: 'ldr:subscriptions:create',
  subscriptionsList: 'ldr:subscriptions:list',
  subscriptionsUpdate: 'ldr:subscriptions:update',
  subscriptionsRemove: 'ldr:subscriptions:remove',
  subscriptionsRun: 'ldr:subscriptions:run',
  digests: 'ldr:digests',
  analytics: 'ldr:analytics',
  egressGet: 'ldr:egress:get',
  egressSet: 'ldr:egress:set',
  configGet: 'ldr:config:get',
  configSet: 'ldr:config:set',
  providers: 'ldr:providers',
  apiStart: 'ldr:api:start',
  apiStop: 'ldr:api:stop',
  apiStatus: 'ldr:api:status',
  mcpStart: 'ldr:mcp:start',
  mcpStop: 'ldr:mcp:stop',
  mcpStatus: 'ldr:mcp:status',
  vectorUpsert: 'ldr:vector:upsert',
  vectorQuery: 'ldr:vector:query',
  vectorStats: 'ldr:vector:stats',
  journalScore: 'ldr:journal:score',
  journalSources: 'ldr:journal:sources',
  journalDashboard: 'ldr:journal:dashboard',
  historyList: 'ldr:history:list',
  historySearch: 'ldr:history:search',
  historyStats: 'ldr:history:stats',
  exportMarkdown: 'ldr:export:markdown',
  exportPdf: 'ldr:export:pdf',
  exportSave: 'ldr:export:save',
  rateLimitStats: 'ldr:ratelimit:stats',
  evalsRun: 'ldr:evals:run',
  evalsList: 'ldr:evals:list',
  evalsGet: 'ldr:evals:get',
  evalsCompare: 'ldr:evals:compare'
});

/** Main -> renderer events. Always carry `{ type, ...payload }`. */
const EVENTS = Object.freeze({
  run: 'ldr:event',
  chat: 'ldr:chat:event',
  digest: 'ldr:digest'
});

/** Egress scope vocabulary, ordered from least to most permissive. */
const EGRESS_SCOPES = Object.freeze(['private', 'strict', 'adaptive', 'public', 'unprotected']);
const DEFAULT_EGRESS = 'adaptive';

/** Research strategies (LDR research modes). */
const STRATEGIES = Object.freeze([
  'quick-summary',
  'detailed-research',
  'report-generation',
  'document-analysis',
  'adaptive-agent'
]);

/**
 * Engine identifiers. Each has a module in `main/ldr/engines/`.
 *
 * The last three are the academic sources ported from Local Deep Research
 * (`web_search_engines/engines/search_engine_{arxiv,pubmed,semantic_scholar}.py`):
 * all three are keyless-public, accept an optional API key for higher limits and
 * return canonical `{ title, url, snippet, source, publishedAt }` rows.
 */
const ENGINES = Object.freeze([
  'arxiv',
  'pubmed',
  'semantic-scholar',
  'wikipedia',
  'searxng',
  'brave',
  'google',
  'tavily',
  'wayback',
  'github',
  'guardian',
  'wikinews',
  'elasticsearch',
  'local-docs',
  'meta'
]);

/** Academic engines: the ones a scholarly query should fan out to first. */
const ACADEMIC_ENGINES = Object.freeze(['arxiv', 'pubmed', 'semantic-scholar']);

/** Closed error vocabulary. */
const CODES = Object.freeze({
  invalid: 'invalid',
  notFound: 'not-found',
  blocked: 'blocked',
  offline: 'offline',
  rateLimited: 'rate-limited',
  cancelled: 'cancelled',
  unavailable: 'unavailable',
  error: 'error'
});

/** Canonical success envelope. */
function ok(value) {
  return { ok: true, value };
}

/** Canonical failure envelope — never throws across the bridge. */
function fail(error, code) {
  const message = error && error.message ? error.message : String(error || 'The request failed.');
  return {
    ok: false,
    error: message,
    code: code || (error && error.code) || CODES.error
  };
}

/** Short, collision-resistant id with a readable prefix. */
function makeId(prefix) {
  return `${String(prefix || 'ldr')}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/** Bound untrusted query text before it reaches an engine or a model. */
function normalizeQuery(raw) {
  const query = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!query) throw Object.assign(new Error('Enter a research question.'), { code: CODES.invalid });
  if (query.length > 500) throw Object.assign(new Error('The question is too long (500 characters maximum).'), { code: CODES.invalid });
  return query;
}

/** Bound free-form settings values without throwing. */
function cleanText(raw, max) {
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max || 200);
}

const PRIVATE_HOST = /^(localhost|127\.|\[::1\]|::1|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|100\.64\.)/i;

/**
 * Expand an IPv4-mapped IPv6 literal (::ffff:127.0.0.1) to its dotted form so
 * the private-range check cannot be bypassed by a mapped address. A URL
 * parser keeps the dots in `hostname`, so the plain "has a dot" test alone
 * would let one through.
 */
function expandMappedIpv6(host) {
  // Dotted-quad form: ::ffff:127.0.0.1
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(host);
  if (dotted) return dotted[1];
  // Hex form: ::ffff:7f00:1 or the full 0:0:0:0:0:ffff:7f00:1
  const match = /^(?:::|0:0:0:0:0:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (match) {
    const high = parseInt(match[1], 16);
    const low = parseInt(match[2], 16);
    return `${(high >> 8) & 255}.${high & 255}.${(low >> 8) & 255}.${low & 255}`;
  }
  return host;
}

/** True for a hostname that is loopback or in a private/reserved range. */
function isPrivateHost(host) {
  const value = expandMappedIpv6(String(host || '').replace(/^\[|\]$/g, '').toLowerCase());
  return PRIVATE_HOST.test(value) || (value.includes(':') && !value.includes('.'));
}

/**
 * Validate a third-party URL. Engines, digests and MCP results all hand back
 * URLs that must never become file://, javascript:// or a request to this
 * machine. Returns a normalised string or throws with `code: 'blocked'`.
 */
function assertPublicUrl(raw, options = {}) {
  let parsed;
  try {
    parsed = new URL(String(raw || ''));
  } catch (_) {
    throw Object.assign(new Error('That is not a URL.'), { code: CODES.invalid });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw Object.assign(new Error('Only http and https links are allowed.'), { code: CODES.blocked });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('Links with credentials are not allowed.'), { code: CODES.blocked });
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || isPrivateHost(host) || !host.includes('.')) {
    throw Object.assign(new Error('That link points at a local or private address.'), { code: CODES.blocked });
  }
  if (options.httpsOnly && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('That source requires https.'), { code: CODES.blocked });
  }
  parsed.hash = '';
  return parsed.toString();
}

/**
 * Resolve an egress scope for a run. A private run may only use local engines
 * and local inference; an adaptive run follows its primary engine. The result
 * is a descriptor the engine and provider layers enforce, not a suggestion.
 */
function resolveEgress(scope, primaryEngine, engineKind) {
  const resolved = EGRESS_SCOPES.includes(scope) ? scope : DEFAULT_EGRESS;
  const kind = engineKind || (primaryEngine === 'local-docs' ? 'local' : 'web');
  let effective = resolved;
  if (resolved === 'adaptive') effective = kind === 'local' ? 'private' : 'public';
  if (resolved === 'strict' && kind !== 'local' && primaryEngine && primaryEngine !== kind) {
    effective = 'strict';
  }
  return {
    requested: resolved,
    effective,
    allowWeb: effective === 'public' || effective === 'unprotected' || (effective === 'strict' && kind === 'local'),
    allowCloudInference: effective === 'public' || effective === 'unprotected' || (effective === 'strict' && kind === 'local'),
    allowPrivateEngines: effective === 'private' || effective === 'unprotected' || kind === 'local',
    localOnly: effective === 'private' || effective === 'strict'
  };
}

/** Small helper for bounded concurrency without a dependency. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit || 4, items.length || 1)) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

module.exports = {
  CHANNELS,
  EVENTS,
  EGRESS_SCOPES,
  DEFAULT_EGRESS,
  STRATEGIES,
  ENGINES,
  ACADEMIC_ENGINES,
  CODES,
  ok,
  fail,
  makeId,
  normalizeQuery,
  cleanText,
  assertPublicUrl,
  isPrivateHost,
  resolveEgress,
  mapLimit
};
