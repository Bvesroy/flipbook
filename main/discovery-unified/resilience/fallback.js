'use strict';

const { normalizeError, codeOf, retryHint, REASON_CODES } = require('./errors');

/**
 * Graceful-degradation primitives. Core honesty rules:
 *  - A failed source never breaks the whole search.
 *  - Failed sources contribute ZERO documents; nothing is ever invented.
 *  - Any substituted value is tagged `degraded:true`, `source:'fallback'` and
 *    carries a structured warning explaining why it was used.
 *  - The caller's original error is preserved in the warning/error fields.
 *  - Timeouts and caller cancellation are first-class: a timeout is a TIMEOUT
 *    diagnostic (fallback may proceed); an ABORT is never silently replaced
 *    with another source's data.
 */

function invoke(side, args) {
  if (side == null) return Promise.resolve(undefined);
  if (typeof side === 'function') return Promise.resolve().then(() => side(...args));
  return Promise.resolve(side); // thenable or plain value
}

function abortError() {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  err.code = REASON_CODES.ABORTED;
  return err;
}

function timeoutError(ms, phase) {
  const err = new Error(`${phase} timed out after ${ms}ms`);
  err.name = 'TimeoutError';
  err.code = REASON_CODES.TIMEOUT;
  return err;
}

/**
 * Race a side against a deadline and an AbortSignal. Always attaches handlers
 * to the underlying promise, so a late resolution/rejection cannot become an
 * unhandled rejection after a timeout or abort.
 */
function withDeadline(promise, ms, signal, phase) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => settle(reject, abortError());

    Promise.resolve(promise).then((v) => settle(resolve, v), (e) => settle(reject, e));
    if (signal) {
      if (signal.aborted) { onAbort(); return; }
      if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    }
    if (Number.isFinite(ms) && ms > 0) {
      timer = setTimeout(() => settle(reject, timeoutError(ms, phase)), ms);
    }
  });
}

/** Detect a resolved value that is itself an honest failure envelope. */
function envelopeFailure(value, opts) {
  if (value && typeof value === 'object' && value.ok === false) {
    const code = value.code || codeOf(value.error || value.message || 'ok:false');
    const err = value.error instanceof Error ? value.error : new Error(value.message || String(value.error || code));
    if (!err.code) err.code = code;
    return err;
  }
  if (typeof opts.isFailure === 'function') {
    const verdict = opts.isFailure(value);
    if (verdict) return verdict instanceof Error ? verdict : new Error('primary reported failure');
  }
  return null;
}

function warningFor(error, source, phase) {
  const diag = normalizeError(error, { source, phase, at: new Date().toISOString() });
  return {
    code: diag.code,
    message: diag.message,
    source: diag.source,
    phase: diag.phase,
    at: diag.at,
    retry: diag.retry,
  };
}

function makeFallbackGate(options) {
  return function shouldFallback(diag) {
    // Caller cancellation is never silently replaced with another source's data.
    if (diag.code === REASON_CODES.ABORTED) return false;
    const gate = options.fallbackOn;
    if (Array.isArray(gate)) return gate.map(String).includes(diag.code);
    if (typeof gate === 'function') {
      try { return Boolean(gate(diag)); } catch (_) { return false; }
    }
    return true;
  };
}

function makeReporter(options) {
  return function report(diag, source, phase) {
    if (typeof options.onError === 'function') {
      try { options.onError(warningFor(diag, source, phase)); } catch (_) { /* logging is best-effort */ }
    }
  };
}

/**
 * Wrap a primary source with a fallback.
 *
 * @param {function|any} primary  invoked/awaited first; a rejection triggers fallback
 * @param {function|any} [fallback] invoked/awaited only on primary failure
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs] deadline for primary (no timeout when unset)
 * @param {number} [opts.fallbackTimeoutMs] deadline for fallback (defaults to timeoutMs)
 * @param {AbortSignal} [opts.signal] caller cancellation; aborts never trigger fallback
 * @param {boolean[]|string[]|function} [opts.fallbackOn] restrict which codes trigger fallback
 * @param {function} [opts.isFailure] treat a resolved primary value as a failure
 * @param {function} [opts.onError] structured diagnostic sink
 * @param {string} [opts.source] source label for warnings
 * @returns {( ...args:any[]) => Promise<{
 *   ok:boolean, value:any|null, source:'primary'|'fallback'|null,
 *   degraded:boolean, attempts:number, warnings:object[], error:object|null
 * }>}
 */
function withFallback(primary, fallback, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const label = options.source || 'source';
  const signal = options.signal || null;
  const timeoutMs = options.timeoutMs;
  const fallbackTimeoutMs = options.fallbackTimeoutMs === undefined ? timeoutMs : options.fallbackTimeoutMs;
  const shouldFallback = makeFallbackGate(options);
  const report = makeReporter(options);

  return async function run(...args) {
    if (signal && signal.aborted) {
      const diag = normalizeError(abortError(), { source: label, phase: 'primary' });
      report(diag, label, 'primary');
      return {
        ok: false, value: null, source: null, degraded: false, attempts: 0,
        warnings: [warningFor(diag, label, 'primary')], error: diag,
      };
    }

    let primaryValue;
    try {
      primaryValue = await withDeadline(invoke(primary, args), timeoutMs, signal, 'primary');
      const failure = envelopeFailure(primaryValue, options);
      if (failure) throw failure;
    } catch (err) {
      const diag = normalizeError(err, { source: label, phase: 'primary' });
      report(diag, label, 'primary');
      const primaryWarning = warningFor(diag, label, 'primary');

      if (fallback == null || !shouldFallback(diag)) {
        return {
          ok: false, value: null, source: null, degraded: false, attempts: 1,
          warnings: [primaryWarning], error: diag,
        };
      }

      try {
        const fallbackValue = await withDeadline(invoke(fallback, args), fallbackTimeoutMs, signal, 'fallback');
        const fbFailure = envelopeFailure(fallbackValue, options);
        if (fbFailure) throw fbFailure;
        return {
          ok: true, value: fallbackValue, source: 'fallback', degraded: true, attempts: 2,
          warnings: [primaryWarning], error: null,
        };
      } catch (fbErr) {
        const fbDiag = normalizeError(fbErr, { source: label, phase: 'fallback' });
        fbDiag.code = REASON_CODES.FALLBACK_FAILED;
        fbDiag.retry = retryHint(REASON_CODES.FALLBACK_FAILED);
        report(fbDiag, label, 'fallback');
        return {
          ok: false, value: null, source: null, degraded: false, attempts: 2,
          warnings: [primaryWarning, warningFor(fbDiag, label, 'fallback')], error: fbDiag,
        };
      }
    }

    return {
      ok: true, value: primaryValue, source: 'primary', degraded: false, attempts: 1,
      warnings: [], error: null,
    };
  };
}

/**
 * Try an ordered list of sources: candidates[0] is primary, the rest are
 * fallbacks tried in order. Every failed attempt yields a structured warning;
 * only the first success is used, tagged degraded when it came from a fallback.
 * Abort stops the chain immediately.
 *
 * @param {Array<function|any>} candidates
 * @param {object} [opts] same options as withFallback
 */
function withFallbackChain(candidates, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const label = options.source || 'source';
  const signal = options.signal || null;
  const timeoutMs = options.timeoutMs;
  const shouldFallback = makeFallbackGate(options);
  const report = makeReporter(options);
  const list = Array.isArray(candidates) ? candidates : [candidates];

  return async function run(...args) {
    const warnings = [];
    if (list.length === 0 || (signal && signal.aborted)) {
      const err = list.length === 0
        ? Object.assign(new Error('No fallback configured'), { code: REASON_CODES.NO_FALLBACK })
        : abortError();
      const diag = normalizeError(err, { source: label, phase: 'primary' });
      report(diag, label, 'primary');
      return {
        ok: false, value: null, source: null, degraded: false, attempts: 0,
        warnings: [warningFor(diag, label, 'primary')], error: diag,
      };
    }

    let lastDiag = null;
    let attempted = 0;
    for (let i = 0; i < list.length; i += 1) {
      const phase = i === 0 ? 'primary' : `fallback:${i}`;
      attempted += 1;
      try {
        const value = await withDeadline(invoke(list[i], args), timeoutMs, signal, phase);
        const failure = envelopeFailure(value, options);
        if (failure) throw failure;
        return {
          ok: true,
          value,
          source: i === 0 ? 'primary' : 'fallback',
          degraded: i > 0,
          attempts: attempted,
          warnings,
          error: null,
        };
      } catch (err) {
        const diag = normalizeError(err, { source: label, phase });
        report(diag, label, phase);
        warnings.push(warningFor(diag, label, phase));
        lastDiag = diag;
        if (diag.code === REASON_CODES.ABORTED || (i === 0 && !shouldFallback(diag))) break;
      }
    }

    return {
      ok: false, value: null, source: null, degraded: false, attempts: attempted,
      warnings, error: lastDiag,
    };
  };
}

function labelOf(result, index) {
  if (!result || typeof result !== 'object') return `source${index}`;
  return result.source || result.item || result.key || `source${index}`;
}

function extractDocuments(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    if (Array.isArray(value.documents)) return value.documents;
    if (Array.isArray(value.value)) return value.value;
    if (value.id || value.fingerprint || value.title) return [value];
  }
  return [];
}

function dedupeDocuments(documents) {
  const seen = new Set();
  const out = [];
  for (const doc of documents) {
    const key = doc && typeof doc === 'object'
      ? (doc.fingerprint || doc.id || null)
      : null;
    if (key != null && seen.has(key)) continue;
    if (key != null) seen.add(key);
    out.push(doc);
  }
  return out;
}

/**
 * Aggregate settled per-source results into one honest partial result.
 *
 * @param {Array<object>|Object<string,object>} results - entries shaped like
 *   runtime/pool.js outcomes: { item|source, ok, value, error }
 * @param {object} [opts] { dedupe?:boolean, now?:function, onError?:function }
 * @returns {{
 *   ok:boolean, status:'complete'|'partial'|'failed',
 *   partial:boolean, documents:Array, warnings:Array,
 *   sources:{succeeded:string[], failed:string[]},
 *   counts:{total:number,succeeded:number,failed:number,documents:number},
 *   error:object|null
 * }}
 */
function recoverPartial(results, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  let entries;
  if (Array.isArray(results)) {
    entries = results.map((r, i) => ({ label: labelOf(r, i), result: r }));
  } else if (results && typeof results === 'object') {
    entries = Object.keys(results).map((k) => ({
      label: labelOf(results[k], 0) !== 'source0' ? labelOf(results[k], 0) : k,
      result: results[k],
    }));
  } else {
    entries = [];
  }

  const documents = [];
  const warnings = [];
  const succeeded = [];
  const failed = [];

  entries.forEach(({ label, result }, index) => {
    const isOk = result && typeof result === 'object'
      ? (typeof result.ok === 'boolean' ? result.ok : !result.error)
      : Boolean(result);
    if (isOk) {
      const docs = extractDocuments(result && typeof result === 'object' ? (result.value !== undefined ? result.value : result) : result);
      for (const doc of docs) documents.push(doc);
      succeeded.push(label);
    } else {
      const err = (result && typeof result === 'object' && result.error) ? result.error : result;
      const diag = normalizeError(err, { source: label, phase: 'search' });
      failed.push(label);
      warnings.push(warningFor(diag, label, 'search'));
      if (typeof options.onError === 'function') {
        try { options.onError(warnings[warnings.length - 1]); } catch (_) { /* best-effort */ }
      }
    }
    void index;
  });

  const finalDocuments = options.dedupe ? dedupeDocuments(documents) : documents;
  const total = entries.length;
  const status = failed.length === 0 ? 'complete' : (succeeded.length > 0 ? 'partial' : 'failed');
  // Honest `ok`: partial success is still a usable result; total failure is not.
  const ok = succeeded.length > 0 || total === 0;

  return {
    ok,
    status,
    partial: status === 'partial',
    documents: finalDocuments,
    warnings,
    sources: { succeeded, failed },
    counts: {
      total,
      succeeded: succeeded.length,
      failed: failed.length,
      documents: finalDocuments.length,
    },
    error: (status === 'failed' && warnings.length) ? warnings[0] : null,
  };
}

module.exports = { withFallback, withFallbackChain, recoverPartial, withDeadline };
