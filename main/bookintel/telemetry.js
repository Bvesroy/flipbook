'use strict';

/* ============================================================================
   Book Intelligence telemetry — bounded, local, JSON/IPC-safe diagnostics.

   WIRING (integration agent — exact):
     1. Create ONE instance at the composition root:
          const telemetry = require('./bookintel/telemetry').createBookIntelTelemetry();
     2. jobs.js takes its broadcast callback in the constructor, so pass
        `record` there. If another consumer also broadcasts, fan out inside
        the arrow function instead of replacing it:
          const jobs = require('./bookintel/jobs').createJobQueue({
            store,
            broadcast: (name, payload) => telemetry.record(name, payload)
          });
        This is the only path that observes jobs.js's real `emit()` calls —
        `emit()` closes over the injected `broadcast`, so no object property
        can intercept it after construction.
     3. `telemetry.instrument(jobs)` is OPTIONAL and best-effort. It only does
        something when `jobs` exposes a writable `_broadcast(name, payload)`
        hook or an EventEmitter-style `on(name, cb)` / `removeListener`. It
        never mutates jobs.js itself and is a safe no-op otherwise.
     4. Expose `telemetry.snapshot()` on the `bookintel:status` IPC handler.
        Call `telemetry.uninstrument()` on shutdown if `instrument()` was used.

   Privacy (matches main/diagnostics.js redaction conventions):
     - absolute paths keep only their last component: `[path]/file.pdf`;
     - emails become `[email]`, credentials/tokens become `[redacted]`;
     - file contents and reading history are NEVER recorded — keys such as
       text/pages/history/payload/result are replaced with `[omitted]`;
     - meta is depth/key/array/string capped, cycle-broken and coerced to
       plain JSON values before it enters the ring buffer.

   Nothing here throws, writes to disk, or reaches the network.
   ========================================================================== */

let JOB_EVENT = 'bookintel:job';
try {
  // Kernel contracts are stable, but stay loadable if the file is mid-write.
  const C = require('./contracts');
  if (C && C.EVENTS && typeof C.EVENTS.JOB === 'string') JOB_EVENT = C.EVENTS.JOB;
} catch (_) { /* keep the literal channel name */ }

const LEVELS = ['debug', 'info', 'warn', 'error'];
const MAX_BUFFER = 500;
const MAX_STRING = 512;
const MAX_DEPTH = 6;
const MAX_KEYS = 40;
const MAX_ARRAY = 20;
const REDACTED = '[redacted]';
const OMITTED = '[omitted]';

// Sensitive value NAMES leak differently from sensitive value PATTERNS; both
// layers are applied (see main/diagnostics.js:290-292 for the house style).
const SENSITIVE_KEY = /(token|secret|password|passphrase|api[_-]?key|apikey|authorization|cookie|email|e-mail|account|username|mailbox|credential|private[_-]?key|bearer)/i;
const CONTENT_KEY = /^(text|content|contents|raw|rawtext|fulltext|body|quote|pages|pagetext|passages|excerpt|snippet|history|readinghistory|readingevents|filecontents|filedata|payload|result|results|embedding|embeddings|vector|vectors|buffer|notes|booktext|metadata_json|evidence_json)$/i;

const ABS_PATH = /(?:[A-Za-z]:[\\/]|~[\\/]|\/)[A-Za-z0-9._~%+@-]+(?:[\\/][A-Za-z0-9._~%+@-]+)+/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TOKEN_PATTERNS = [
  () => /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, // JWT
  () => /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/g,
  () => /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  () => /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  () => /\bAQ[A-Za-z0-9_-]{20,}\b/g,
  () => /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi,
  () => /\b[0-9a-f]{32,}\b/gi,
  () => /\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}\b/g
];

function finite(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

function toIso(ms) {
  try {
    const t = Number(ms);
    return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
  } catch (_) {
    return new Date().toISOString();
  }
}

/** Redact paths/emails/tokens inside a string. Paths keep their base name. */
function redactString(value) {
  let out = value == null ? '' : String(value);
  try {
    out = out.replace(ABS_PATH, (match) => {
      const parts = match.split(/[\\/]/).filter(Boolean);
      const base = parts[parts.length - 1];
      return base ? `[path]/${base}` : '[path]';
    });
    out = out.replace(EMAIL, '[email]');
    for (const make of TOKEN_PATTERNS) out = out.replace(make(), REDACTED);
  } catch (_) {
    return REDACTED;
  }
  return out.slice(0, MAX_STRING);
}

/** Coerce any value into plain, capped, cycle-free, redacted JSON. */
function safeClone(value, depth = 0, seen = new WeakSet()) {
  try {
    if (value == null) return null;
    const t = typeof value;
    if (t === 'string') return redactString(value);
    if (t === 'number') return Number.isFinite(value) ? value : null;
    if (t === 'boolean' || t === 'bigint') return t === 'bigint' ? String(value) : value;
    if (t === 'function' || t === 'symbol' || t === 'undefined') return null;
    if (depth > MAX_DEPTH) return '[truncated]';
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    if (Array.isArray(value)) {
      const out = [];
      const n = Math.min(value.length, MAX_ARRAY);
      for (let i = 0; i < n; i += 1) out.push(safeClone(value[i], depth + 1, seen));
      return out;
    }
    if (value instanceof Error) {
      return { name: String(value.name || 'Error'), message: redactString(value.message || '') };
    }
    if (value instanceof Date) {
      const ms = value.getTime();
      return Number.isFinite(ms) ? value.toISOString() : null;
    }
    const out = {};
    let keys;
    try { keys = Object.keys(value); } catch (_) { return '[unreadable]'; }
    for (const key of keys.slice(0, MAX_KEYS)) {
      if (CONTENT_KEY.test(key)) { out[key] = OMITTED; continue; }
      if (SENSITIVE_KEY.test(key)) { out[key] = REDACTED; continue; }
      let child;
      try { child = value[key]; } catch (_) { out[key] = '[unreadable]'; continue; }
      out[key] = safeClone(child, depth + 1, seen);
    }
    return out;
  } catch (_) {
    return '[unreadable]';
  }
}

/** Only whitelisted scalar fields escape a generic broadcast event. */
function pickEventMeta(payload) {
  const out = {};
  if (!payload || typeof payload !== 'object') return out;
  const allowed = ['id', 'jobId', 'name', 'channel', 'key', 'type', 'status', 'count', 'durationMs', 'message', 'source'];
  for (const key of allowed) {
    if (payload[key] === undefined) continue;
    out[key] = safeClone(payload[key]);
  }
  return out;
}

function safeBucketKey(key) {
  const s = key == null ? '' : String(key);
  if (!s || s.length > 64 || /[\\/\s]/.test(s) || ['__proto__', 'constructor', 'prototype'].includes(s)) return 'unknown';
  return s;
}

function createBookIntelTelemetry(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const uptime = typeof options.uptime === 'function' ? options.uptime : () => (process && typeof process.uptime === 'function' ? process.uptime() : 0);
  const memoryUsage = typeof options.memoryUsage === 'function' ? options.memoryUsage : () => (process && typeof process.memoryUsage === 'function' ? process.memoryUsage() : {});
  const maxBuffer = Math.max(1, Math.min(MAX_BUFFER, Math.floor(finite(options.maxBuffer || MAX_BUFFER))));

  const startedAtIso = toIso(now());
  const ring = [];
  const counters = { events: 0, byLevel: {}, byType: {}, byStatus: {}, byEvent: {} };
  let instrumentMode = 'none';
  let disposeHook = null;

  function inc(bucket, key) {
    const k = safeBucketKey(key);
    bucket[k] = (bucket[k] || 0) + 1;
  }

  function copyEntry(entry) {
    try { return JSON.parse(JSON.stringify(entry)); } catch (_) { return { at: toIso(now()), level: 'info', message: '[unreadable]', meta: null }; }
  }

  function push(entry) {
    try {
      ring.push(entry);
      while (ring.length > maxBuffer) ring.shift();
    } catch (_) { /* telemetry must never break the caller */ }
  }

  /** log(level, message, meta) -> a JSON-safe copy of the stored entry. */
  function log(level, message, meta) {
    const lv = LEVELS.indexOf(level) >= 0 ? level : 'info';
    let entry;
    try {
      entry = { at: toIso(now()), level: lv, message: redactString(message), meta: safeClone(meta) };
    } catch (_) {
      entry = { at: toIso(now()), level: lv, message: '[unreadable]', meta: null };
    }
    push(entry);
    try {
      inc(counters.byLevel, lv);
      counters.events += 1;
    } catch (_) { /* counters are best-effort too */ }
    return copyEntry(entry);
  }

  /**
   * record(name, payload) — the broadcast callback jobs.js accepts.
   * Handles `(name, payload)`, a lone payload object, or a bare job object.
   * Only job identity/counters are kept; payload/result never enter telemetry.
   */
  function record(event, payload) {
    let name = event;
    let data = payload;
    try {
      if (event && typeof event === 'object') { data = event; name = undefined; }
      if (data && typeof data === 'object' && data.job && typeof data.job === 'object') {
        const job = data.job;
        const lifecycle = safeBucketKey(data.type);
        inc(counters.byEvent, lifecycle);
        inc(counters.byType, job.type);
        inc(counters.byStatus, job.status);
        const lv = lifecycle === 'failed' ? 'error' : lifecycle === 'cancelled' ? 'warn' : 'info';
        return log(lv, `job:${lifecycle}`, {
          event: lifecycle,
          jobId: job.id,
          type: job.type,
          status: job.status,
          documentId: job.documentId,
          progress: job.progress,
          total: job.total,
          message: job.message
        });
      }
      const generic = safeBucketKey(name === undefined ? 'event' : name);
      inc(counters.byEvent, generic);
      return log('info', `event:${generic}`, pickEventMeta(data));
    } catch (_) {
      return null;
    }
  }

  /**
   * Best-effort hook for queues that expose `_broadcast` or EventEmitter `on`.
   * Real jobs.js broadcasts through its constructor-injected callback, so the
   * documented wiring above is the reliable path; this is a safe extra.
   */
  function instrument(jobs) {
    if (disposeHook) {
      try { disposeHook(); } catch (_) { /* ignore */ }
      disposeHook = null;
    }
    instrumentMode = 'none';
    if (!jobs || (typeof jobs !== 'object' && typeof jobs !== 'function')) {
      return { hooked: false, mode: 'none', dispose: () => {} };
    }
    try {
      if (typeof jobs._broadcast === 'function') {
        const original = jobs._broadcast;
        const owner = jobs;
        const patched = function (...args) {
          try { record(args[0], args[1]); } catch (_) { /* ignore */ }
          return original.apply(owner, args);
        };
        let attached = false;
        try { jobs._broadcast = patched; attached = jobs._broadcast === patched; } catch (_) { /* frozen */ }
        if (!attached) {
          try {
            Object.defineProperty(jobs, '_broadcast', { value: patched, configurable: true, writable: true });
            attached = jobs._broadcast === patched;
          } catch (_) { /* give up quietly */ }
        }
        if (attached) {
          instrumentMode = 'broadcast-hook';
          disposeHook = () => { try { jobs._broadcast = original; } catch (_) { /* ignore */ } };
          return { hooked: true, mode: instrumentMode, dispose: disposeHook };
        }
      }
      if (typeof jobs.on === 'function' && typeof jobs.removeListener === 'function') {
        const handler = (first, second) => {
          if (second !== undefined) record(first, second);
          else record(JOB_EVENT, first);
        };
        jobs.on(JOB_EVENT, handler);
        instrumentMode = 'event-listener';
        disposeHook = () => { try { jobs.removeListener(JOB_EVENT, handler); } catch (_) { /* ignore */ } };
        return { hooked: true, mode: instrumentMode, dispose: disposeHook };
      }
    } catch (_) { /* instrumentation is optional */ }
    return { hooked: false, mode: 'none', dispose: () => {} };
  }

  /** Remove any hook installed by instrument(). */
  function uninstrument() {
    if (disposeHook) {
      try { disposeHook(); } catch (_) { /* ignore */ }
      disposeHook = null;
    }
    instrumentMode = 'none';
  }

  /** snapshot() -> JSON-safe counters, last 10 entries, uptime and memory. */
  function snapshot() {
    let memory = { rss: 0, heapUsed: 0 };
    try {
      const m = memoryUsage() || {};
      memory = { rss: finite(m.rss), heapUsed: finite(m.heapUsed) };
    } catch (_) { /* keep zeros */ }
    let up = 0;
    try { up = Math.round(finite(uptime())); } catch (_) { /* keep zero */ }
    const out = {
      at: toIso(now()),
      startedAt: startedAtIso,
      uptime: up, // seconds
      memory,
      counters: {
        events: counters.events,
        byLevel: { ...counters.byLevel },
        byType: { ...counters.byType },
        byStatus: { ...counters.byStatus },
        byEvent: { ...counters.byEvent }
      },
      events: ring.slice(-10).map(copyEntry),
      buffered: ring.length,
      maxBuffered: maxBuffer,
      instrumented: instrumentMode
    };
    try { return JSON.parse(JSON.stringify(out)); } catch (_) {
      return { at: toIso(now()), uptime: up, memory, counters: { events: 0, byLevel: {}, byType: {}, byStatus: {}, byEvent: {} }, events: [], buffered: 0, maxBuffered: maxBuffer, instrumented: 'none' };
    }
  }

  return { instrument, snapshot, log, record, uninstrument };
}

module.exports = { createBookIntelTelemetry };
