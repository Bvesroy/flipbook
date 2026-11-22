/* ============================================================================
   Cloud Explorer errors.

   A cloud failure has to survive four hops: provider -> adapter -> sync engine
   -> IPC -> renderer. If each hop invents its own `Error`, the renderer is left
   printing "fetch failed". So every failure is a `CloudError` carrying:

     code      a value from ERROR_CODES, stable across providers
     status    HTTP status when there was one
     provider  the adapter id
     retryable whether the same call may succeed later
     details   structured, renderer-safe data (never a token)

   `toWire()` exists because an Error does not structure-clone: Electron would
   turn it into `{}` and the renderer would lose the code.
   ========================================================================== */

const { ERROR_CODES } = require('./constants');

class CloudError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} message human sentence, safe to show
   * @param {object} [options]
   * @param {number} [options.status]
   * @param {string} [options.provider]
   * @param {boolean} [options.retryable]
   * @param {object} [options.details]
   * @param {Error} [options.cause]
   */
  constructor(code, message, options = {}) {
    super(message || code);
    this.name = 'CloudError';
    this.code = Object.values(ERROR_CODES).includes(code) ? code : ERROR_CODES.INTERNAL;
    this.status = Number.isInteger(options.status) ? options.status : null;
    this.provider = options.provider || null;
    this.retryable = Boolean(options.retryable);
    this.details = options.details && typeof options.details === 'object' ? options.details : null;
    if (options.cause) this.cause = options.cause;
  }

  /** A plain object that survives IPC. Never includes `cause` (it may hold a request). */
  toWire() {
    return {
      name: 'CloudError',
      code: this.code,
      message: this.message,
      status: this.status,
      provider: this.provider,
      retryable: this.retryable,
      details: this.details
    };
  }

  static from(err, fallbackCode = ERROR_CODES.INTERNAL) {
    if (err instanceof CloudError) return err;
    const message = err && err.message ? err.message : String(err || 'Cloud operation failed');
    return new CloudError(fallbackCode, message, { cause: err });
  }
}

/** True when an error is worth another attempt under the shared retry policy. */
function isRetryable(err) {
  if (!(err instanceof CloudError)) return false;
  if (err.retryable) return true;
  return [408, 425, 429, 500, 502, 503, 504].includes(err.status);
}

/** Coerce anything thrown into a wire-safe object for an IPC reply. */
function toWireError(err) {
  if (err instanceof CloudError) return err.toWire();
  if (err && err.code && String(err.code).match(/^[a-z-]+$/)) {
    return { name: 'CloudError', code: err.code, message: err.message || err.code, status: null, provider: null, retryable: false, details: null };
  }
  return {
    name: 'CloudError',
    code: ERROR_CODES.INTERNAL,
    message: (err && err.message) || 'Cloud operation failed',
    status: null,
    provider: null,
    retryable: false,
    details: null
  };
}

module.exports = { CloudError, isRetryable, toWireError };
