'use strict';

/**
 * Shared, dependency-free error classification for the resilience layer.
 *
 * Reason codes align with constants.js CONNECTOR_ERROR_CODES
 * (RATE_LIMITED, UNAUTHORIZED, TIMEOUT, ABORTED, NOT_IMPLEMENTED,
 *  INVALID_RESPONSE, UPSTREAM, UNKNOWN) plus resilience-local codes
 * (CIRCUIT_OPEN, FALLBACK_FAILED, NO_FALLBACK, DEAD_LETTER_FULL,
 *  PRIMARY_FAILED).
 *
 * ipc-contract.jsERROR_CODES are READ-ONLY. This module never imports or
 * mutates that contract; it mirrors the codes into IPC_ERROR_CODES and maps
 * every reason code onto one via REASON_TO_IPC, so a diagnostic can be dropped
 * straight into the envelope's `error: { code, message, details? }` slot with
 * `toIpcError()`. No raw Error stacks are ever emitted — only stable codes and
 * messages.
 */

const REASON_CODES = Object.freeze({
  RATE_LIMITED: 'RATE_LIMITED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  TIMEOUT: 'TIMEOUT',
  ABORTED: 'ABORTED',
  NOT_IMPLEMENTED: 'NOT_IMPLEMENTED',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  UPSTREAM: 'UPSTREAM',
  UNKNOWN: 'UNKNOWN',
  CIRCUIT_OPEN: 'CIRCUIT_OPEN',
  FALLBACK_FAILED: 'FALLBACK_FAILED',
  NO_FALLBACK: 'NO_FALLBACK',
  DEAD_LETTER_FULL: 'DEAD_LETTER_FULL',
  PRIMARY_FAILED: 'PRIMARY_FAILED',
});

/** Exact mirror of ipc-contract.js ERROR_CODES (read-only contract). */
const IPC_ERROR_CODES = Object.freeze({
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
  internal: 'internal',
});

/** Resilience reason code -> ipc-contract envelope code. */
const REASON_TO_IPC = Object.freeze({
  RATE_LIMITED: IPC_ERROR_CODES.rate_limited,
  UNAUTHORIZED: IPC_ERROR_CODES.license_restricted,
  TIMEOUT: IPC_ERROR_CODES.timeout,
  ABORTED: IPC_ERROR_CODES.cancelled,
  NOT_IMPLEMENTED: IPC_ERROR_CODES.source_unavailable,
  INVALID_RESPONSE: IPC_ERROR_CODES.internal,
  UPSTREAM: IPC_ERROR_CODES.source_unavailable,
  UNKNOWN: IPC_ERROR_CODES.internal,
  CIRCUIT_OPEN: IPC_ERROR_CODES.source_unavailable,
  FALLBACK_FAILED: IPC_ERROR_CODES.source_unavailable,
  NO_FALLBACK: IPC_ERROR_CODES.source_unavailable,
  DEAD_LETTER_FULL: IPC_ERROR_CODES.internal,
  PRIMARY_FAILED: IPC_ERROR_CODES.source_unavailable,
});

/** Ordered pattern -> code. First match wins; explicit error.code wins over all. */
const CODE_PATTERNS = [
  [/\brate[ _-]?limit|429\b|too many requests/i, REASON_CODES.RATE_LIMITED],
  [/\b401\b|\b403\b|unauthor|forbidden|api[ _-]?key|credential/i, REASON_CODES.UNAUTHORIZED],
  [/\btimeout|timed[ _-]?out|etimedout/i, REASON_CODES.TIMEOUT],
  [/\babort|cancel|aborted/i, REASON_CODES.ABORTED],
  [/\bnot[ _-]?implement|unsupported capability/i, REASON_CODES.NOT_IMPLEMENTED],
  [/\binvalid[ _-]?(response|json)|parse error|schema|malformed/i, REASON_CODES.INVALID_RESPONSE],
  [/\bupstream|bad gateway|service unavailable|\b5\d\d\b/i, REASON_CODES.UPSTREAM],
];

/** Strategy + human suggestion per reason code. */
const RETRY_TABLE = Object.freeze({
  RATE_LIMITED:   { retryable: true,  strategy: 'exponential-jitter',    suggestion: 'Respect Retry-After; retry with exponential backoff + full jitter.' },
  UNAUTHORIZED:   { retryable: false, strategy: 'none',                  suggestion: 'Configure valid credentials before retrying; do not retry blindly.' },
  TIMEOUT:        { retryable: true,  strategy: 'exponential-jitter',    suggestion: 'Retry with backoff; consider raising timeoutMs for this source.' },
  ABORTED:        { retryable: false, strategy: 'none',                  suggestion: 'Request was cancelled by the caller; retry only on explicit user action.' },
  NOT_IMPLEMENTED:{ retryable: false, strategy: 'none',                  suggestion: 'Connector lacks this capability; disable or reconfigure the source.' },
  INVALID_RESPONSE:{retryable: true,  strategy: 'exponential-jitter',    suggestion: 'Upstream payload failed validation; retry after transient upstream fix.' },
  UPSTREAM:       { retryable: true,  strategy: 'exponential-jitter',    suggestion: 'Upstream is degraded; retry with exponential backoff + full jitter.' },
  UNKNOWN:        { retryable: true,  strategy: 'exponential-jitter',    suggestion: 'Unclassified failure; retry conservatively with backoff + full jitter.' },
  CIRCUIT_OPEN:   { retryable: true,  strategy: 'wait-cooldown',         suggestion: 'Source circuit is open; retry after the cooldown elapses and a probe succeeds.' },
  FALLBACK_FAILED:{ retryable: false, strategy: 'none',                  suggestion: 'Both primary and fallback failed; report partial results, do not synthesize.' },
  NO_FALLBACK:    { retryable: false, strategy: 'none',                  suggestion: 'No fallback configured; surface the failure honestly to the caller.' },
  DEAD_LETTER_FULL:{retryable: false, strategy: 'none',                  suggestion: 'Dead-letter buffer is bounded; oldest entries were evicted.' },
  PRIMARY_FAILED: { retryable: true,  strategy: 'exponential-jitter',    suggestion: 'Primary source failed; serving fallback value tagged as degraded.' },
});

/** @returns {string} a stable reason code for an arbitrary thrown value. */
function codeOf(error, fallbackCode) {
  const fallback = fallbackCode && REASON_CODES[fallbackCode] ? fallbackCode : REASON_CODES.UNKNOWN;
  if (error && typeof error === 'object') {
    if (REASON_CODES[error.code]) return error.code;
    if (REASON_CODES[error.reason]) return error.reason;
  }
  if (error && typeof error.name === 'string' && /abort/i.test(error.name)) return REASON_CODES.ABORTED;
  const text = String(error && error.message != null ? error.message : error || '');
  for (const [pattern, code] of CODE_PATTERNS) if (pattern.test(text)) return code;
  return fallback;
}

/** @returns {{retryable:boolean,strategy:string,suggestion:string}} */
function retryHint(code) {
  return Object.assign({ retryable: false, strategy: 'none', suggestion: 'No retry hint available.' },
    RETRY_TABLE[code] || {});
}

/** True when the value represents a caller cancellation, not a source failure. */
function isAbort(error) {
  if (!error) return false;
  if (typeof error === 'object') {
    if (error.code === REASON_CODES.ABORTED) return true;
    if (typeof error.name === 'string' && /^(abort|cancel)/i.test(error.name)) return true;
  }
  return /\babort|cancel/i.test(String(error));
}

/**
 * Structured diagnostic record — never includes a raw stack.
 * @param {unknown} error
 * @param {object} [extra] - merged diagnostic fields (source, phase, ...)
 */
function normalizeError(error, extra) {
  const code = codeOf(error);
  const message = error && error.message != null ? String(error.message) : String(error == null ? code : error);
  const record = {
    code,
    message,
    name: error && error.name ? String(error.name) : null,
    retry: retryHint(code),
  };
  if (extra && typeof extra === 'object') Object.assign(record, extra);
  return record;
}

/** @returns {string} the ipc-contract envelope code for a reason code. */
function toIpcCode(reason) {
  return REASON_TO_IPC[reason] || IPC_ERROR_CODES.internal;
}

/**
 * Convert any thrown value (or an already-normalized diagnostic) into the
 * ipc-contract error envelope shape: { code, message, details? }.
 * `details` keeps the internal reason/retry/source metadata but never a stack.
 */
function toIpcError(error, extra) {
  const looksNormalized = error && typeof error === 'object'
    && typeof error.code === 'string' && error.message != null && error.retry;
  const diag = looksNormalized ? error : normalizeError(error, extra);
  const code = toIpcCode(diag.code);
  const details = {};
  if (diag.code) details.reason = diag.code;
  if (diag.source) details.source = diag.source;
  if (diag.phase) details.phase = diag.phase;
  if (diag.retry) details.retry = diag.retry;
  if (extra && typeof extra === 'object') {
    for (const key of Object.keys(extra)) {
      if (key !== 'source' && key !== 'phase') details[key] = extra[key];
    }
  }
  const out = { code, message: String(diag.message || code) };
  if (Object.keys(details).length) out.details = details;
  return out;
}

module.exports = {
  REASON_CODES,
  RETRY_TABLE,
  CODE_PATTERNS,
  IPC_ERROR_CODES,
  REASON_TO_IPC,
  codeOf,
  retryHint,
  isAbort,
  normalizeError,
  toIpcCode,
  toIpcError,
};
