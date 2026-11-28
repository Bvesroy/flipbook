/**
 * main/mcp/envelope.js
 *
 * The response contract every Flipbook MCP tool keeps.
 *
 * Success:  { ok: true,  data, meta: { operationId, durationMs, tool } }
 * Failure:  { ok: false, error: { code, message, hint, retryable, details },
 *             meta: { operationId, durationMs, tool } }
 *
 * `meta` is always present so an agent can correlate a result with the
 * operation log without a second round trip. Paginated results put their
 * bookkeeping in `page` inside `data` rather than in `meta`, so a client can
 * pass the whole `data` object along without stripping transport fields.
 */

'use strict';

const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

function clampLimit(value, { fallback = DEFAULT_PAGE_SIZE, max = MAX_PAGE_SIZE } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), max);
}

function clampOffset(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/** Decode an opaque cursor into an offset; an unreadable cursor starts at 0. */
function offsetFromCursor(cursor) {
  if (cursor == null || cursor === '') return 0;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    return clampOffset(parsed && parsed.offset);
  } catch (_) {
    return 0;
  }
}

function cursorFor(offset) {
  return Buffer.from(JSON.stringify({ offset: clampOffset(offset) }), 'utf8').toString('base64url');
}

/**
 * Slice a list that the caller already measured (`total` is the un-sliced
 * count when the source can report it cheaply; otherwise it is the list
 * length, which is honest for an already-materialised array).
 */
function paginate(items, { limit, offset, cursor, total = null } = {}) {
  const list = Array.isArray(items) ? items : [];
  const start = cursor != null && cursor !== '' ? offsetFromCursor(cursor) : clampOffset(offset);
  const size = clampLimit(limit);
  const slice = list.slice(start, start + size);
  const overall = total == null ? list.length : Number(total) || 0;
  const consumed = start + slice.length;
  const hasMore = consumed < overall;
  return {
    items: slice,
    page: {
      limit: size,
      offset: start,
      count: slice.length,
      total: overall,
      hasMore,
      nextCursor: hasMore ? cursorFor(consumed) : null
    }
  };
}

function okResult(data, meta = {}) {
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: true, data, meta }) }],
    structuredContent: { ok: true, data, meta },
    isError: false
  };
}

function errResult(error, meta = {}) {
  const payload = {
    ok: false,
    error: {
      code: error.code || 'INTERNAL',
      message: error.message || 'The operation failed.',
      hint: error.hint || null,
      retryable: Boolean(error.retryable),
      details: error.details || null
    },
    meta
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError: true
  };
}

/** JSON-safe projection: dates to ISO strings, BigInt and Buffers out of the way. */
function jsonSafe(value, seen = new WeakSet()) {
  if (value == null) return value;
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') return value;
  if (type === 'bigint') return Number(value);
  if (type === 'function' || type === 'symbol') return undefined;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return { type: 'buffer', bytes: value.length };
  if (Array.isArray(value)) return value.map((entry) => jsonSafe(entry, seen));
  if (type === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const safe = jsonSafe(entry, seen);
      if (safe !== undefined) out[key] = safe;
    }
    seen.delete(value);
    return out;
  }
  return undefined;
}

module.exports = {
  MAX_PAGE_SIZE,
  DEFAULT_PAGE_SIZE,
  clampLimit,
  clampOffset,
  cursorFor,
  offsetFromCursor,
  paginate,
  okResult,
  errResult,
  jsonSafe
};
