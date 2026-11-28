/* ============================================================================
   Shared connector plumbing (additive, zero dependencies).

   Every connector in this directory is honest about what it can reach: it
   honours AbortSignal, validates HTTP status and payload shape, maps failures
   to INTERFACE.md §2 error codes, and preserves the untouched source payload
   in `raw`. `normalizeLegacyResult` from ../contracts does the UnifiedDocument
   shaping; a minimal local fallback keeps this module loadable in isolation.
   ========================================================================== */

'use strict';

const crypto = require('crypto');

/** Default ceiling for a single metadata response body (8 MiB). */
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

let C = null;
try {
  C = require('../contracts'); // eslint-disable-line global-require
} catch (_) {
  C = null;
}

class LocalConnectorError extends Error {
  constructor(message, code, details) {
    super(message);
    this.name = 'ConnectorError';
    this.code = code || 'UNKNOWN';
    this.details = details === undefined ? null : details;
  }
}

const ConnectorError = (C && C.ConnectorError) || LocalConnectorError;

function makeConnector(spec) {
  if (C && typeof C.makeConnector === 'function') return C.makeConnector(spec);
  const s = spec || {};
  return {
    id: s.id,
    name: s.name || s.id,
    category: s.category || 'additional',
    capabilities: Array.isArray(s.capabilities) ? s.capabilities : [],
    requiresAuth: Boolean(s.requiresAuth),
    authEnv: s.authEnv || null,
    rateLimit: s.rateLimit || { requests: 1, perMs: 1000 },
    timeoutMs: s.timeoutMs || 8000,
    enabledByDefault: s.enabledByDefault !== false,
    availabilityNote: s.availabilityNote || '',
    search: s.search || (async function* () { throw new ConnectorError('search() not implemented', 'NOT_IMPLEMENTED'); }),
    health: s.health || (async () => ({ ok: false, detail: 'health check not implemented' })),
    normalize: s.normalize || (() => { throw new ConnectorError('normalize() not implemented', 'NOT_IMPLEMENTED'); })
  };
}

function makeSearchEvent(type, fields) {
  if (C && typeof C.makeSearchEvent === 'function') return C.makeSearchEvent(type, fields);
  return Object.assign({ type }, fields || {});
}

function fallbackDocument(record, sourceId) {
  const r = record && typeof record === 'object' ? record : {};
  const title = typeof r.title === 'string' ? r.title : '';
  const id = String(r.id || r.sourceRecordId || `${sourceId}:${title}`);
  const fingerprintData = `${r.doi || ''}|${r.isbn || ''}|${title}|${r.year || ''}|${JSON.stringify((r.authors || [])[0] || '')}`;
  const fetchedAt = new Date().toISOString();
  const provenance = r.provenance && typeof r.provenance === 'object'
    ? r.provenance
    : { connector: sourceId, query: r.query || null, endpoint: r.endpoint || null, fetchedAt };
  return {
    id,
    fingerprint: typeof r.fingerprint === 'string' && r.fingerprint.startsWith('sha256:')
      ? r.fingerprint
      : `sha256:${crypto.createHash('sha256').update(fingerprintData).digest('hex')}`,
    kind: r.kind || 'document',
    title,
    subtitle: r.subtitle || null,
    authors: Array.isArray(r.authors) ? r.authors.map((a) => (typeof a === 'string' ? { name: a } : a)) : [],
    year: Number.isFinite(r.year) ? r.year : null,
    publishedAt: r.publishedAt || null,
    abstract: r.abstract || '',
    description: r.description || '',
    source: sourceId,
    sourceName: r.sourceName || sourceId,
    sourceUrl: r.sourceUrl || r.landingUrl || '',
    sourceCategory: r.sourceCategory || 'additional',
    doi: r.doi || null,
    isbn: r.isbn || null,
    identifiers: r.identifiers && typeof r.identifiers === 'object' ? r.identifiers : {},
    url: r.url || r.landingUrl || null,
    license: r.license || null,
    rights: r.rights || null,
    availability: r.availability || (r.openAccess ? 'open_access' : 'unknown'),
    openAccess: Boolean(r.openAccess),
    fileFormats: Array.isArray(r.fileFormats) ? r.fileFormats : [],
    previewUrl: r.previewUrl || null,
    downloadUrl: r.availability === 'open_access' ? (r.downloadUrl || null) : null,
    thumbnailUrl: r.thumbnailUrl || null,
    keywords: Array.isArray(r.keywords) ? r.keywords : [],
    subjects: Array.isArray(r.subjects) ? r.subjects : [],
    language: r.language || null,
    citationCount: Number.isFinite(r.citationCount) ? r.citationCount : null,
    referencedByCount: Number.isFinite(r.referencedByCount) ? r.referencedByCount : null,
    references: Array.isArray(r.references) ? r.references : [],
    entities: Array.isArray(r.entities) ? r.entities : [],
    relations: Array.isArray(r.relations) ? r.relations : [],
    retrievedAt: r.retrievedAt || fetchedAt,
    raw: r.raw === undefined ? r : r.raw,
    provenance,
    score: Number.isFinite(r.score) ? r.score : null,
    explanations: Array.isArray(r.explanations) ? r.explanations : []
  };
}

function normalizeRecord(raw, sourceId, extra) {
  const mapped = Object.assign({}, extra || {}, { raw });
  if (C && typeof C.normalizeLegacyResult === 'function') return C.normalizeLegacyResult(mapped, sourceId);
  return fallbackDocument(mapped, sourceId);
}

/** Query model §4 accepts both a plain string and a Query object. */
function queryText(query) {
  if (typeof query === 'string') return query.trim();
  if (!query || typeof query !== 'object') return '';
  if (typeof query.text === 'string' && query.text.trim()) return query.text.trim();
  if (Array.isArray(query.expanded)) {
    for (const term of query.expanded) if (typeof term === 'string' && term.trim()) return term.trim();
  }
  if (query.advanced && typeof query.advanced.q === 'string') return query.advanced.q.trim();
  return '';
}

function limitFor(query, ctx, fallback) {
  const wanted = (query && typeof query === 'object' && Number(query.limit)) ||
    (query && query.filters && Number(query.filters.limit)) ||
    (ctx && ctx.config && Number(ctx.config.maxResultsPerSource));
  if (!Number.isFinite(wanted) || wanted <= 0) return fallback;
  return Math.min(Math.floor(wanted), 100);
}

function envValue(name, ctx) {
  if (!name) return null;
  const injected = ctx && ctx.config && ctx.config.env && ctx.config.env[name];
  if (injected) return String(injected);
  const fromProcess = typeof process !== 'undefined' && process.env ? process.env[name] : null;
  return fromProcess ? String(fromProcess) : null;
}

function resolveFetch(ctx) {
  const direct = ctx && ctx.fetch;
  const configured = ctx && ctx.config && ctx.config.fetch;
  const fn = direct || configured || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (typeof fn !== 'function') throw new ConnectorError('No fetch implementation available; inject ctx.fetch', 'UNKNOWN');
  return fn;
}

function abortError(signal) {
  const err = new ConnectorError('Request cancelled', 'ABORTED');
  err.cause = signal && signal.reason ? signal.reason : undefined;
  return err;
}

/** Combine the caller's signal with a real timeout. No timer survives the call. */
function timedSignal(signal, timeoutMs) {
  const controller = new AbortController();
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 8000;
  let timedOut = false;
  const onAbort = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('connector timeout'));
  }, ms);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return {
    signal: controller.signal,
    isTimeout: () => timedOut,
    clear() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  };
}

function sleep(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError(signal));
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortError(signal)); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function statusToError(status, headers) {
  if (status === 401 || status === 403) return new ConnectorError(`HTTP ${status}: access denied`, 'UNAUTHORIZED', { status });
  if (status === 429) {
    const retryAfter = Number(headers && (headers.get ? headers.get('retry-after') : headers['retry-after']));
    return new ConnectorError('HTTP 429: rate limited', 'RATE_LIMITED', { status, retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1000 : null });
  }
  if (status >= 500) return new ConnectorError(`HTTP ${status}: upstream failure`, 'UPSTREAM', { status });
  return new ConnectorError(`HTTP ${status}: unexpected response`, 'INVALID_RESPONSE', { status });
}

function errorFromThrow(err, signal, timedOut) {
  if (signal && signal.aborted) return abortError(signal);
  if (timedOut && timedOut()) return new ConnectorError('Request timed out', 'TIMEOUT');
  if (err instanceof ConnectorError) return err;
  if (err && err.name === 'AbortError') return new ConnectorError('Request cancelled', 'ABORTED');
  if (err && err.code === 'ENOTFOUND') return new ConnectorError('DNS/network failure', 'UPSTREAM', { cause: err.message });
  return new ConnectorError(err && err.message ? err.message : 'network failure', 'UPSTREAM');
}

/**
 * GET JSON (or text) with status validation, full-jitter retry and injected I/O.
 * `ctx.http.getJson/getText` from runtime/http.js is preferred when present;
 * otherwise the injected `ctx.fetch` (or global fetch) is used directly.
 */
async function request(ctx, url, options = {}) {
  const opts = options || {};
  const timeoutMs = Number(opts.timeoutMs) || Number(ctx && ctx.timeoutMs) || 8000;
  const retries = Number.isFinite(opts.retries) ? Math.max(0, opts.retries) : 1;
  const expect = opts.expect === 'text' ? 'text' : 'json';
  const headers = Object.assign({
    accept: expect === 'text' ? 'text/plain, application/xml, */*' : 'application/json, */*',
    'user-agent': 'Flipbook-Discovery/1.0 (metadata; contact: local user)'
  }, opts.headers || {});
  const t = timedSignal(ctx && ctx.signal, timeoutMs);
  let attempt = 0;
  try {
    for (;;) {
      try {
        let json;
        let text;
        let status;
        let responseHeaders = {};
        if (expect === 'json' && ctx && ctx.http && typeof ctx.http.getJson === 'function') {
          const res = await ctx.http.getJson(url, { signal: t.signal, timeoutMs, headers });
          if (!res || res.ok === false) {
            const mapped = res && (res.status ? statusToError(res.status, res.headers || responseHeaders)
              : new ConnectorError((res && res.reason) || 'upstream request failed', 'UPSTREAM', res));
            throw mapped;
          }
          json = Object.prototype.hasOwnProperty.call(res, 'json') ? res.json : res;
          status = Number(res.status) || 200;
          responseHeaders = res.headers || {};
        } else if (expect === 'text' && ctx && ctx.http && typeof ctx.http.getText === 'function') {
          const res = await ctx.http.getText(url, { signal: t.signal, timeoutMs, headers });
          if (!res || res.ok === false) {
            throw res && res.status ? statusToError(res.status, res.headers || {}) : new ConnectorError('upstream request failed', 'UPSTREAM');
          }
          text = typeof res.text === 'string' ? res.text : String(res.body || '');
          status = Number(res.status) || 200;
          responseHeaders = res.headers || {};
        } else {
          const fetchImpl = resolveFetch(ctx);
          const res = await fetchImpl(url, {
            method: opts.method || 'GET',
            headers,
            body: opts.body,
            signal: t.signal
          });
          status = Number(res && res.status) || 0;
          responseHeaders = res && res.headers ? res.headers : {};
          if (!status || status < 200 || status >= 300) throw statusToError(status, responseHeaders);
          if (expect === 'text') text = await res.text();
          else {
            const body = await res.text();
            try { json = JSON.parse(body); } catch (_) { throw new ConnectorError('Invalid JSON response', 'INVALID_RESPONSE', { status }); }
          }
        }
        if (expect === 'json' && typeof opts.validate === 'function' && !opts.validate(json)) {
          throw new ConnectorError('Unexpected JSON payload shape', 'INVALID_RESPONSE', { status });
        }
        return { url, status, headers: responseHeaders, json: json === undefined ? null : json, text: text === undefined ? null : text };
      } catch (err) {
        if (ctx && ctx.signal && ctx.signal.aborted) throw abortError(ctx.signal);
        const mapped = errorFromThrow(err, t.signal, t.isTimeout);
        const retryable = mapped.code === 'RATE_LIMITED' || mapped.code === 'UPSTREAM';
        if (retryable && attempt < retries && !(t.signal.aborted)) {
          attempt += 1;
          const base = mapped.code === 'RATE_LIMITED'
            ? Math.min(2000, Number((mapped.details || {}).retryAfterMs) || 500)
            : 200 * Math.pow(2, attempt - 1);
          await sleep(Math.random() * base, t.signal); // full jitter
          continue;
        }
        throw mapped;
      }
    }
  } finally {
    t.clear();
  }
}

function provenance(ctx, endpoint, licenseNote) {
  const p = {
    connector: (ctx && ctx.connectorId) || null,
    query: (ctx && ctx.query) || null,
    endpoint: endpoint || null,
    fetchedAt: new Date().toISOString()
  };
  if (licenseNote) p.licenseNote = licenseNote;
  return p;
}

/** Optional injected limiter; a missing limiter is never a reason to fail. */
async function waitForSlot(ctx, id) {
  const limiter = ctx && ctx.rateLimiter;
  if (!limiter) return;
  try {
    if (typeof limiter.wait === 'function') await limiter.wait(id);
    else if (typeof limiter.acquire === 'function') await limiter.acquire(id);
    else if (typeof limiter.take === 'function') await limiter.take(id);
  } catch (err) {
    if (ctx && ctx.signal && ctx.signal.aborted) throw abortError(ctx.signal);
    // A limiter failure must not invent results; surface it as a typed error.
    throw new ConnectorError(`Rate limiter failed: ${err && err.message ? err.message : 'unknown'}`, 'UNKNOWN');
  }
}

function childCtx(ctx, id, query) {
  return Object.assign({}, ctx || {}, { connectorId: id, query: queryText(query) });
}

function configOf(ctx) {
  return (ctx && ctx.config) || {};
}

module.exports = {
  ConnectorError,
  makeConnector,
  makeSearchEvent,
  normalizeRecord,
  queryText,
  limitFor,
  envValue,
  resolveFetch,
  timedSignal,
  request,
  provenance,
  waitForSlot,
  childCtx,
  configOf,
  abortError
};
