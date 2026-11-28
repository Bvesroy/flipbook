'use strict';

/**
 * Byte-level validation and atomic installation for discovery imports.
 *
 * Deliberately narrow: this module proves SIZE and HASH. It does not parse PDF
 * or EPUB structure — that belongs to the injected extractor/verifier. A file
 * that reaches `atomicRename` has already passed validation; a file that fails
 * never replaces an existing library file.
 *
 * Pure CommonJS, Node built-ins only, no Electron APIs. Every fs dependency is
 * injectable so the functions stay testable against a fake filesystem.
 */

const crypto = require('node:crypto');
const defaultFs = require('node:fs/promises');
const defaultPath = require('node:path');

/** Frozen local verdict vocabulary (distinct from ingest/contracts.js). */
const STATUS = Object.freeze({
  VERIFIED: 'verified',
  MISMATCH: 'mismatch',
  OVERSIZE: 'oversize',
  UNDERSIZE: 'undersize',
  UNCHECKED: 'unchecked'
});

/** @param {unknown} value @returns {boolean} */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Lowercase hex SHA-256 of a Buffer, Uint8Array or string. */
function sha256(value) {
  if (typeof value === 'string') return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
  if (Buffer.isBuffer(value)) return crypto.createHash('sha256').update(value).digest('hex');
  if (value instanceof Uint8Array) {
    return crypto.createHash('sha256').update(Buffer.from(value.buffer, value.byteOffset, value.byteLength)).digest('hex');
  }
  throw new TypeError('sha256: expected a Buffer, Uint8Array or string');
}

/** Streamed SHA-256 of a file on disk; never loads a large PDF into memory. */
async function sha256File(filePath, options = {}) {
  const fs = options.fs || defaultFs;
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** @returns {number|null} finite number > 0, else null. */
function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @returns {string|null} a 64-hex digest, lowercased, else null. */
function digest(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/^sha256:/i, '');
  return /^[a-f0-9]{64}$/.test(v) ? v : null;
}

/** Constant-time equality for two validated digests. */
function sameDigest(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch (_) {
    return a === b;
  }
}

/** Complete validation verdict; `ok` is true only for STATUS.VERIFIED. */
function makeVerdict(fields = {}) {
  return {
    ok: fields.status === STATUS.VERIFIED,
    status: fields.status || STATUS.UNCHECKED,
    reason: fields.reason || null,
    detail: fields.detail || '',
    size: Number.isFinite(fields.size) ? fields.size : null,
    sha256: fields.sha256 || null,
    expectedBytes: Number.isFinite(fields.expectedBytes) ? fields.expectedBytes : null,
    expectedSha256: fields.expectedSha256 || null
  };
}

/**
 * Decide size + hash correctness for a measured file.
 * Options: `{size, sha256, expectedBytes, expectedSha256, minBytes, maxBytes}`.
 * `size` and `sha256` are measurements supplied by the caller, so the same
 * decision is shared by buffer and on-disk validation.
 */
function validateMeasured(options = {}) {
  const o = isPlainObject(options) ? options : {};
  const size = Number(o.size);
  const measured = digest(o.sha256);
  const expectedBytes = positiveNumber(o.expectedBytes);
  const expectedSha256 = digest(o.expectedSha256);
  const maxBytes = positiveNumber(o.maxBytes);
  const minBytes = positiveNumber(o.minBytes) || 1;
  const base = { expectedBytes, expectedSha256, size: Number.isFinite(size) ? size : null, sha256: measured };

  if (!Number.isFinite(size) || size < 0) {
    return makeVerdict({ ...base, status: STATUS.UNCHECKED, reason: 'no-size',
      detail: 'No usable file size was measured, so the file cannot be verified.' });
  }
  if (maxBytes !== null && size > maxBytes) {
    return makeVerdict({ ...base, status: STATUS.OVERSIZE, reason: 'too-large',
      detail: `The file is ${size} bytes, over the ${maxBytes}-byte ceiling.` });
  }
  if (size < minBytes) {
    return makeVerdict({ ...base, status: STATUS.UNDERSIZE, reason: 'empty-file',
      detail: `The file is ${size} bytes; at least ${minBytes} byte is required.` });
  }
  if (expectedBytes !== null && size !== expectedBytes) {
    return makeVerdict({ ...base, status: STATUS.MISMATCH, reason: 'size-mismatch',
      detail: `The file is ${size} bytes but ${expectedBytes} bytes were expected.` });
  }
  if (!measured) {
    return makeVerdict({ ...base, status: STATUS.UNCHECKED, reason: 'no-hash',
      detail: 'No SHA-256 was measured for the file.' });
  }
  if (expectedSha256 && !sameDigest(measured, expectedSha256)) {
    return makeVerdict({ ...base, status: STATUS.MISMATCH, reason: 'hash-mismatch',
      detail: `The measured SHA-256 ${measured} differs from the expected ${expectedSha256}.` });
  }
  return makeVerdict({ ...base, status: STATUS.VERIFIED, reason: null,
    detail: expectedSha256
      ? `Size ${size} bytes and SHA-256 match the expected values.`
      : `Size ${size} bytes is within the ceiling; SHA-256 ${measured} recorded.` });
}

/** Validate bytes already in memory (no disk access). */
function validateBuffer(buffer, options = {}) {
  let bytes;
  try {
    bytes = Buffer.isBuffer(buffer) ? buffer
      : (buffer instanceof Uint8Array ? Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength) : null);
  } catch (_) {
    bytes = null;
  }
  if (!bytes) {
    return makeVerdict({ ...(isPlainObject(options) ? options : {}), status: STATUS.UNCHECKED,
      reason: 'no-bytes', detail: 'No bytes were supplied, so nothing could be verified.' });
  }
  return validateMeasured({ ...options, size: bytes.length, sha256: sha256(bytes) });
}

/** Validate a file on disk. A missing or unreadable file is a verdict, not a throw. */
async function validateFile(filePath, options = {}) {
  const o = isPlainObject(options) ? options : {};
  const fs = o.fs || defaultFs;
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return makeVerdict({ status: STATUS.UNCHECKED, reason: 'no-path', detail: 'No file path was supplied.' });
  }
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch (err) {
    return makeVerdict({ status: STATUS.UNCHECKED, reason: 'unreadable',
      detail: `The file could not be inspected: ${(err && err.message) || String(err)}` });
  }
  if (!stat.isFile()) {
    return makeVerdict({ status: STATUS.UNCHECKED, reason: 'not-a-file',
      detail: `${filePath} is not a regular file.` });
  }
  const maxBytes = positiveNumber(o.maxBytes);
  if (maxBytes !== null && stat.size > maxBytes) {
    // Decide the oversize case from stat alone: the body is never read.
    return validateMeasured({ ...o, size: stat.size, sha256: null });
  }
  let measured;
  try {
    measured = await sha256File(filePath, { fs });
  } catch (err) {
    return makeVerdict({ ...o, size: stat.size, status: STATUS.UNCHECKED, reason: 'unreadable',
      detail: `The SHA-256 could not be computed: ${(err && err.message) || String(err)}` });
  }
  return validateMeasured({ ...o, size: stat.size, sha256: measured });
}

/** Deterministic-ish scratch name for a resumable partial download. */
function partPathFor(filePath, pathModule = defaultPath) {
  return `${filePath}.part`;
}

/**
 * Install `src` at `dest` atomically. With `overwrite:false` the destination is
 * created with `link`, which fails EEXIST atomically instead of clobbering an
 * existing library file. Cross-device copies are staged inside the destination
 * directory first, so the final step is still a single atomic operation.
 *
 * @returns {Promise<{path:string, overwritten:boolean}>}
 */
async function atomicRename(src, dest, options = {}) {
  if (typeof src !== 'string' || typeof dest !== 'string' || !src || !dest) {
    throw new TypeError('atomicRename: src and dest must be non-empty strings');
  }
  const o = isPlainObject(options) ? options : {};
  const fs = o.fs || defaultFs;
  const pathModule = o.path || defaultPath;
  const overwrite = o.overwrite === true;
  if (pathModule.resolve(src) === pathModule.resolve(dest)) {
    return { path: dest, overwritten: false };
  }
  await fs.mkdir(pathModule.dirname(dest), { recursive: true });

  const install = async (from) => {
    if (overwrite) {
      await fs.rename(from, dest);
      return true;
    }
    await fs.link(from, dest); // EEXIST when the library file is already there
    await fs.unlink(from);
    return false;
  };

  try {
    return { path: dest, overwritten: await install(src) };
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
    const staged = pathModule.join(
      pathModule.dirname(dest),
      `.${pathModule.basename(dest)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    );
    try {
      await fs.copyFile(src, staged);
      const overwritten = await install(staged);
      await fs.unlink(src).catch(() => {});
      return { path: dest, overwritten };
    } catch (inner) {
      await fs.unlink(staged).catch(() => {});
      throw inner;
    }
  }
}

module.exports = {
  STATUS,
  sha256,
  sha256File,
  validateMeasured,
  validateBuffer,
  validateFile,
  partPathFor,
  atomicRename
};
