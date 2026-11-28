/**
 * main/mcp/errors.js
 *
 * One error type for the whole MCP surface. Every failure an agent can hit is
 * one of these codes, carries a machine-readable `details` object, and — where
 * the caller can repair the problem without asking a human — a `hint` that says
 * how. Tools never throw a bare string at a client.
 */

'use strict';

const CODES = Object.freeze({
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  CONFIRMATION_REQUIRED: 'CONFIRMATION_REQUIRED',
  CONFIRMATION_INVALID: 'CONFIRMATION_INVALID',
  PATH_NOT_ALLOWED: 'PATH_NOT_ALLOWED',
  LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
  UNAVAILABLE: 'UNAVAILABLE',
  UNREADABLE: 'UNREADABLE',
  IO_ERROR: 'IO_ERROR',
  DB_ERROR: 'DB_ERROR',
  TIMEOUT: 'TIMEOUT',
  INTERNAL: 'INTERNAL'
});

/** Codes for which retrying the identical call could plausibly succeed. */
const RETRYABLE = new Set([CODES.TIMEOUT, CODES.CONFLICT, CODES.UNAVAILABLE]);

class McpError extends Error {
  constructor(code, message, { details = null, hint = null, cause = null } = {}) {
    super(message || code);
    this.name = 'McpError';
    this.code = CODES[code] ? code : 'INTERNAL';
    this.details = details || null;
    this.hint = hint || null;
    this.retryable = RETRYABLE.has(this.code);
    if (cause) this.cause = cause;
    this.expose = true;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      hint: this.hint,
      retryable: this.retryable,
      details: this.details
    };
  }
}

/** Shorthand constructors, so call sites read as the failure they describe. */
const invalid = (message, details = null, hint = null) =>
  new McpError(CODES.INVALID_ARGUMENT, message, { details, hint });

const notFound = (message, details = null, hint = null) =>
  new McpError(CODES.NOT_FOUND, message, { details, hint });

const denied = (message, details = null, hint = null) =>
  new McpError(CODES.PERMISSION_DENIED, message, { details, hint });

const unavailable = (message, details = null, hint = null) =>
  new McpError(CODES.UNAVAILABLE, message, { details, hint });

/**
 * Translate anything thrown deep inside a Flipbook service into an McpError.
 * A service that throws a plain Error keeps its message (those messages are
 * written for humans and are the real diagnostic) but gains a code.
 */
function normalizeError(err, { code = 'INTERNAL', tool = null } = {}) {
  if (err instanceof McpError) return err;
  const message = err && err.message ? String(err.message) : 'The operation failed.';
  // An error that already carries a protocol code keeps it: subsystems below
  // this layer raise plain errors with `.code` set, and flattening those to
  // INTERNAL would turn a 409 conflict into a 500.
  const carried = err && typeof err.code === 'string' && Object.values(CODES).includes(err.code) ? err.code : null;
  const guessed = guessCode(message);
  const resolved = carried || (code === 'INTERNAL' && guessed ? guessed : code);
  return new McpError(resolved, message, {
    details: err && err.details ? err.details : { tool, original: err && err.name ? err.name : typeof err },
    cause: err
  });
}

function guessCode(message) {
  const text = String(message).toLowerCase();
  if (/not found|no such|unknown (book|folder|course|journal|paper)|missing/.test(text)) return CODES.NOT_FOUND;
  if (/unreadable|cannot read|no local copy|enoent/.test(text)) return CODES.UNREADABLE;
  if (/permission|denied|not allowed|forbidden/.test(text)) return CODES.PERMISSION_DENIED;
  if (/invalid|required|must be|expects?/.test(text)) return CODES.INVALID_ARGUMENT;
  if (/sqlite|database|constraint|unique/.test(text)) return CODES.DB_ERROR;
  return null;
}

module.exports = {
  CODES,
  McpError,
  invalid,
  notFound,
  denied,
  unavailable,
  normalizeError
};
