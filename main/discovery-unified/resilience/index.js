'use strict';

/**
 * Resilience barrel — additive federated-source fault tolerance.
 * Zero dependencies, CommonJS, no Electron APIs; callers inject all side effects.
 */

const { createCircuitBreaker, CircuitOpenError, CIRCUIT_STATES } = require('./circuit-breaker');
const { withFallback, withFallbackChain, recoverPartial, withDeadline } = require('./fallback');
const { createDeadLetter, REDACTED, sanitizeString } = require('./dead-letter');
const { withRetry, fullJitterDelay, abortError: retryAbortError } = require('./retry');
const {
  REASON_CODES, RETRY_TABLE, CODE_PATTERNS, IPC_ERROR_CODES, REASON_TO_IPC,
  codeOf, retryHint, isAbort, normalizeError, toIpcCode, toIpcError,
} = require('./errors');

module.exports = {
  // circuit breaker
  createCircuitBreaker,
  CircuitOpenError,
  CIRCUIT_STATES,
  // fallback / degradation
  withFallback,
  withFallbackChain,
  recoverPartial,
  withDeadline,
  // dead-letter queue
  createDeadLetter,
  REDACTED,
  sanitizeString,
  // retry
  withRetry,
  fullJitterDelay,
  retryAbortError,
  // shared classification helpers (additive; useful to federation/telemetry agents)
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
