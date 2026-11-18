/* ============================================================================
   PDF Finder: the one error type the module throws.

   `reason` is the same vocabulary the UI shows and the database stores, so a
   failure keeps its meaning all the way from the network layer to the batch
   list. `detail` is for a log line, never for the reader.
   ========================================================================== */

class FinderError extends Error {
  constructor(message, { reason = 'network', status = null, retryAfterMs = null, detail = null, cause = null } = {}) {
    super(message);
    this.name = 'FinderError';
    this.reason = reason;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.detail = detail;
    if (cause) this.cause = cause;
  }

  /** True when retrying unchanged could plausibly succeed later. */
  get retryable() {
    return this.reason === 'timeout' || this.reason === 'network' || this.reason === 'blocked';
  }
}

/** Build a cancellation error that callers can distinguish from a failure. */
function cancellationError(message = 'Cancelled') {
  const err = new FinderError(message, { reason: 'cancelled' });
  err.name = 'AbortError';
  err.cancelled = true;
  return err;
}

/** Map an arbitrary thrown value onto the shared reason vocabulary. */
function classifyError(err) {
  if (!err) return 'network';
  if (err.cancelled || err.reason === 'cancelled' || (err.name === 'AbortError' && err.cancelled)) return 'cancelled';
  if (err instanceof FinderError) return err.reason;
  const message = String(err.message || err).toLowerCase();
  const status = Number(err.status) || 0;
  if (err.name === 'AbortError' || message.includes('timeout') || message.includes('timed out') || message.includes('aborted')) {
    return 'timeout';
  }
  if (status === 429 || message.includes('rate limit') || message.includes('too many')) return 'blocked';
  if (status === 401 || status === 403 || message.includes('unauthorized') || message.includes('forbidden')) return 'auth';
  if (status === 404 || status === 410) return 'nopdf';
  return 'network';
}

/**
 * Human-readable text for a reason, used by the batch manager and the UI.
 *
 * An unknown reason is reported as such rather than folded into "No open PDF
 * found": that would turn a programming error into a plausible-sounding outcome
 * and hide it from whoever reads the batch.
 */
const { REASONS } = require('./constants');
function describeReason(reason) {
  if (reason && Object.prototype.hasOwnProperty.call(REASONS, reason)) return REASONS[reason];
  return 'Something went wrong';
}

module.exports = { FinderError, cancellationError, classifyError, describeReason };
