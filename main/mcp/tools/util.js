/**
 * main/mcp/tools/util.js
 *
 * Small, dependency-free helpers shared by the tool modules: text clean-up,
 * byte budgeting, and argument coercion. Kept separate so no tool module has to
 * import another one.
 */

'use strict';

const { McpError, CODES } = require('../errors');

const ENTITIES = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' '
};

/**
 * FTS5 snippets arrive wrapped in <mark> tags and HTML entities. An agent wants
 * the words, not the markup; the highlight boundary is preserved as « ».
 */
function htmlToText(input) {
  if (input == null) return '';
  return String(input)
    .replace(/<mark>/gi, '«')
    .replace(/<\/mark>/gi, '»')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/&[a-z]+;/gi, (entity) => ENTITIES[entity.toLowerCase()] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

/** Truncate to a byte budget on a character boundary, reporting what happened. */
function clampText(text, maxBytes) {
  const value = String(text == null ? '' : text);
  const bytes = Buffer.byteLength(value, 'utf8');
  if (!maxBytes || bytes <= maxBytes) return { text: value, truncated: false, bytes, totalBytes: bytes };
  const slice = Buffer.from(value, 'utf8').subarray(0, maxBytes).toString('utf8');
  return { text: slice, truncated: true, bytes: Buffer.byteLength(slice, 'utf8'), totalBytes: bytes };
}

function assertPositiveInt(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new McpError(CODES.INVALID_ARGUMENT, `${name} must be a positive integer.`, { details: { received: value } });
  }
  return n;
}

/** Run an async mapper over a list with a bounded number of workers. */
async function mapLimit(items, limit, mapper) {
  const list = Array.isArray(items) ? items : [];
  const size = Math.max(1, Math.min(Number(limit) || 1, list.length || 1));
  const out = new Array(list.length);
  let cursor = 0;
  const workers = new Array(Math.min(size, list.length)).fill(null).map(async () => {
    for (;;) {
      const index = cursor++;
      if (index >= list.length) return;
      out[index] = await mapper(list[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * A per-key async mutex.
 *
 * The reader edits one book's annotations from one window, so a load, a change
 * and a save there is naturally serialised. Two agents are not: they would both
 * load the same sidecar, each append its own annotation, and the second save
 * would erase the first. This map makes every read-modify-write on the same key
 * run one at a time, which is what the file format assumes.
 */
function createLockMap() {
  const tails = new Map();
  return {
    async withLock(key, fn) {
      const previous = tails.get(key) || Promise.resolve();
      let release = () => {};
      const current = new Promise((resolve) => {
        release = resolve;
      });
      tails.set(key, previous.then(() => current));
      try {
        await previous;
        return await fn();
      } finally {
        release();
        if (tails.get(key) === current) tails.delete(key);
      }
    }
  };
}

module.exports = { htmlToText, clampText, assertPositiveInt, mapLimit, createLockMap };
