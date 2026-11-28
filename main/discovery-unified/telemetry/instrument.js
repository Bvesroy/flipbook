'use strict';

// Deterministic, injectable span instrumentation for the unified discovery
// layer. CommonJS, zero dependencies, plain-Node testable. There are NO global
// timers and NO wall-clock reads here: every timestamp comes from the injected
// `now()` function (or a local deterministic counter). No raw query, URL or
// PII value ever reaches the sink — free-text fields are fingerprinted.

const { redact, redactError } = require('./events');

const QUERY_KEYS = new Set([
  'query', 'text', 'q', 'term', 'phrase', 'prompt', 'input', 'expression',
  'querytext', 'searchtext', 'searchterm', 'rawquery', 'keywords',
]);
const QUERY_HINT = /query|searchtext|searchterm|phrase|prompt|freeform/;
const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;

const DEFAULT_STATUS = 'ok';
const MAX_NAME = 128;
const MAX_ID = 64;

function writerFor(emit) {
  if (typeof emit === 'function') return emit;
  if (emit && typeof emit.emit === 'function') return (event) => emit.emit(event);
  if (emit && typeof emit.push === 'function') return (event) => emit.push(event);
  if (emit && typeof emit.write === 'function') return (event) => emit.write(event);
  return null;
}

// Local, deterministic monotonic clock: 1, 2, 3, ... Used only when the caller
// does not inject one. It never reads Date.now/performance/process.hrtime.
function deterministicClock() {
  let tick = 0;
  return () => { tick += 1; return tick; };
}

/** FNV-1a 32-bit, stable across processes. No crypto dependency. */
function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function lengthBucket(n) {
  if (n <= 0) return '0';
  if (n <= 16) return '1-16';
  if (n <= 64) return '17-64';
  if (n <= 256) return '65-256';
  if (n <= 1024) return '257-1024';
  if (n <= 4096) return '1025-4096';
  return '4097+';
}

/**
 * fingerprint(value) -> { algo:'fnv1a32', hash:'xxxxxxxx', lenBucket:'1-16' }
 * Deliberately lossy: a hash + coarse length bucket is enough to correlate
 * latency with query complexity without carrying query text or a URL.
 */
function fingerprint(value) {
  const s = String(value == null ? '' : value);
  return {
    algo: 'fnv1a32',
    hash: fnv1a32(s).toString(16).padStart(8, '0'),
    lenBucket: lengthBucket(s.length),
  };
}

function normalizeKey(key) {
  return String(key == null ? '' : key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isQueryKey(key) {
  const k = normalizeKey(key);
  return QUERY_KEYS.has(k) || QUERY_HINT.test(k);
}

function isUrlValue(value) {
  return typeof value === 'string' && URL_LIKE.test(value.trim());
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * redactSpanAttrs(attrs) -> JSON-safe attributes with all free-text and URL
 * values replaced by a fingerprint, then passed through the shared redactor.
 * Arrays/prototype-pollution keys are handled by the shared redactor.
 */
function redactSpanAttrs(attrs) {
  if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) return {};
  const out = {};
  for (const key of Object.keys(attrs)) {
    const value = attrs[key];
    if ((isQueryKey(key) && typeof value === 'string') || isUrlValue(value)) {
      out[key] = fingerprint(value);
    } else {
      out[key] = value;
    }
  }
  return redact(out, 0, new WeakSet());
}

const STATUS_ALIASES = Object.freeze({
  success: DEFAULT_STATUS, complete: DEFAULT_STATUS, passed: DEFAULT_STATUS,
  fail: 'error', failed: 'error', exception: 'error', throw: 'error',
  cancel: 'cancelled', canceled: 'cancelled', aborted: 'cancelled',
  ok: DEFAULT_STATUS, error: 'error', cancelled: 'cancelled',
});

function normalizeStatus(status) {
  if (status == null) return DEFAULT_STATUS;
  const s = String(status).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(STATUS_ALIASES, s)) return STATUS_ALIASES[s];
  return s.slice(0, 32) || DEFAULT_STATUS;
}

/**
 * createTracer({ emit, now, sink }) -> {
 *   startSpan(name, attrs) -> span { id, name, parentId, end(status, error) },
 *   withSpan(name, fn, attrs) -> fn's result (Promise for async fn),
 *   redactSpanAttrs, fingerprint, activeDepth
 * }
 *
 * `emit` receives one structured event per ended span. `now` is injected;
 * when absent a per-tracer deterministic counter is used. Spans nest via a
 * local stack; `withSpan` ends its span with 'ok' on success and 'error' on
 * throw (including async rejection).
 */
function createTracer(options) {
  const opts = options || {};
  const write = writerFor(opts.emit || opts.sink);
  const now = typeof opts.now === 'function' ? opts.now : deterministicClock();
  const stack = [];
  let sequence = 0;

  function nextId() {
    sequence += 1;
    return 'sp-' + sequence.toString(36);
  }

  function depth() {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (!stack[i].ended) return i + 1;
    }
    return 0;
  }

  function removeFromStack(id) {
    const idx = stack.findIndex((frame) => frame.id === id);
    if (idx >= 0) stack.splice(idx, 1);
  }

  function startSpan(name, attrs) {
    const safeName = String(name == null ? 'span' : name).slice(0, MAX_NAME) || 'span';
    const parentId = depth() > 0 ? stack[depth() - 1].id : null;
    const id = nextId().slice(0, MAX_ID);
    const safeAttrs = redactSpanAttrs(attrs);
    const start = Number(now()) || 0;
    const frame = { id, ended: false };
    stack.push(frame);

    const span = {
      id,
      name: safeName,
      parentId,
      attrs: safeAttrs,
      startMs: start,
      get ended() { return frame.ended; },
      end(status, error) {
        if (frame.ended) return null; // idempotent: no double emit
        frame.ended = true;
        removeFromStack(id);
        const end = Number(now()) || 0;
        const event = {
          type: 'span',
          name: safeName,
          spanId: id,
          parentId,
          status: normalizeStatus(status),
          startMs: start,
          endMs: end,
          durationMs: round2(Math.max(0, end - start)),
          attrs: safeAttrs,
          error: error ? redactError(error) : null,
        };
        if (write) {
          try { write(event); }
          catch (_) { /* telemetry must never break the caller */ }
        }
        return event;
      },
    };
    return span;
  }

  function withSpan(name, fn, attrs) {
    const span = startSpan(name, attrs);
    let result;
    try {
      result = typeof fn === 'function' ? fn(span) : fn;
    } catch (err) {
      span.end('error', err);
      throw err;
    }
    if (result && typeof result.then === 'function') {
      return result.then(
        (value) => { span.end(DEFAULT_STATUS); return value; },
        (err) => { span.end('error', err); throw err; },
      );
    }
    span.end(DEFAULT_STATUS);
    return result;
  }

  return {
    startSpan,
    withSpan,
    redactSpanAttrs,
    fingerprint,
    activeDepth: depth,
  };
}

module.exports = {
  createTracer,
  fingerprint,
  fnv1a32,
  lengthBucket,
  redactSpanAttrs,
  normalizeStatus,
};
