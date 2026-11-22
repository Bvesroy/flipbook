/* ============================================================================
   Research Ingest: what the bytes are, decided once.

   A file's name proves nothing. `.pdf` is a string a server, a redirect, an OS
   or a bug can put on anything: an HTML login page, a paywall interstitial, a
   truncated transfer, a zero-byte placeholder. So nothing here reads
   `path.extname()` to reach a verdict. Every other module in the ingest layer
   asks *this* file, and this file only says what it can prove from the bytes:

     1. the path is a file, and not a directory;
     2. it holds bytes, and not more than the ceiling (decided from `stat`, so an
        oversize file is never read);
     3. `%PDF-` sits in the first 1024 bytes; 4. `%%EOF` sits in the last 2048,
        so a transfer that ended early fails even when the server said it was
        complete; 5. the SHA-256 equals the hash that was recorded; 6. the
        document opens with `pdf-lib` and reports a page count.

   An encrypted PDF is a readable PDF: Flipbook draws it with the lock in
   place, so it is `verified` with `encrypted: true`, not a failure. Every path
   through this module returns a Verdict and nothing throws: a caller on a
   download worker needs an answer, not an exception, and "I could not read
   the file" is an answer.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { PDFDocument } = require('pdf-lib');

const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const HEADER_WINDOW = 1024;
const TAIL_WINDOW = 2048;
const HEADER_SAMPLE = 8;
const MAX_ERROR_CHARS = 200;

const PDF_MAGIC = Buffer.from('%PDF-');
const EOF_MAGIC = Buffer.from('%%EOF');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // EPUB, OOXML, plain zip

/** Only consulted when the bytes themselves say nothing. */
const EXTENSION_MIME = Object.freeze({
  pdf: 'application/pdf', html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml',
  zip: 'application/zip', epub: 'application/epub+zip', ps: 'application/postscript',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', djvu: 'image/vnd.djvu',
  txt: 'text/plain', json: 'application/json', xml: 'application/xml'
});

const MIME_LABEL = Object.freeze({
  'application/pdf': 'a PDF', 'text/html': 'an HTML page', 'application/xhtml+xml': 'an HTML page',
  'text/plain': 'plain text', 'application/zip': 'a ZIP archive', 'application/epub+zip': 'an EPUB archive',
  'image/png': 'a PNG image', 'image/jpeg': 'a JPEG image'
});

/** One phrase naming what the bytes actually look like. */
const describeMime = (mime) => MIME_LABEL[mime] || `content of type ${mime}`;

/** Lowercase hex SHA-256 of a buffer. */
const sha256Bytes = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** Accept a Buffer, a Uint8Array view or an ArrayBuffer; anything else is null. */
function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  return null;
}

/** A file name's extension, or '' when it has none. Never used to prove a PDF. */
function extensionOf(fileName) {
  const match = /\.([a-z0-9]+)$/i.exec(typeof fileName === 'string' ? fileName.trim() : '');
  return match ? match[1].toLowerCase() : '';
}

/** One clipped line of an error, so a verdict stays a verdict. */
function shortError(err) {
  const flat = String((err && err.message) || err || 'unknown error').replace(/\s+/g, ' ').trim();
  return flat.length > MAX_ERROR_CHARS ? `${flat.slice(0, MAX_ERROR_CHARS - 3)}...` : flat;
}

/** The complete, always-present verdict shape. `ok` is true only for verified. */
function makeVerdict(fields = {}) {
  const status = fields.status || 'unchecked';
  return {
    status,
    ok: status === 'verified',
    reason: fields.reason == null ? null : fields.reason,
    detail: fields.detail || '',
    bytes: Number.isFinite(fields.bytes) ? fields.bytes : null,
    sha256: fields.sha256 || null,
    mime: fields.mime || 'application/octet-stream',
    pageCount: Number.isFinite(fields.pageCount) ? fields.pageCount : null,
    encrypted: fields.encrypted === true,
    version: fields.version || null,
    header: typeof fields.header === 'string' ? fields.header : ''
  };
}

/** `%PDF-1.7` from the header window, or null when there is no version token. */
function versionFor(bytes) {
  const head = bytes.subarray(0, Math.min(HEADER_WINDOW, bytes.length)).toString('latin1');
  const match = /%PDF-(\d+\.\d+)/.exec(head);
  return match ? `%PDF-${match[1]}` : null;
}

/**
 * The MIME type the bytes themselves declare: magic bytes first, in a fixed
 * order, and the extension map only as a last resort for formats this module
 * cannot recognise. An extension never overrides a signature.
 */
function sniffMime(buffer, fileName) {
  const bytes = toBuffer(buffer);
  if (bytes && bytes.length) {
    const window = bytes.subarray(0, Math.min(HEADER_WINDOW, bytes.length));
    if (window.indexOf(PDF_MAGIC) !== -1) return 'application/pdf';

    // HTML may open with a BOM, whitespace, a comment or an XML prolog.
    const text = window.toString('latin1').toLowerCase();
    if (text.includes('<!doctype html') || text.includes('<html')) return 'text/html';

    if (bytes.length >= 4 && bytes.subarray(0, 4).equals(ZIP_MAGIC)) return 'application/zip';
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_MAGIC)) return 'image/png';
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  }
  return EXTENSION_MIME[extensionOf(fileName)] || 'application/octet-stream';
}

/** SHA-256 of a file on disk, streamed so a large PDF never sits in memory twice. */
async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** Options normalised once, so both entry points apply the same ceilings. */
function normalizeOptions(options) {
  const source = options && typeof options === 'object' ? options : {};
  const maxBytes = Number(source.maxBytes);
  const expectedBytes = Number(source.expectedBytes);
  return {
    maxBytes: Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES,
    expectedBytes: Number.isFinite(expectedBytes) && expectedBytes > 0 ? expectedBytes : null,
    expectedSha256: typeof source.expectedSha256 === 'string' ? source.expectedSha256.trim().toLowerCase() : '',
    fileName: typeof source.fileName === 'string' ? source.fileName : null
  };
}

/** The first `length` bytes of a file, for verdicts that must not read it whole. */
async function readPrefix(filePath, length) {
  let handle = null;
  try {
    handle = await fsp.open(filePath, 'r');
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } catch (_) {
    return Buffer.alloc(0);
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** The single decision procedure both entry points share: bytes -> Verdict. */
async function judge(bytes, options) {
  const size = bytes.length;
  const base = {
    bytes: size,
    mime: sniffMime(bytes, options.fileName),
    header: bytes.subarray(0, HEADER_SAMPLE).toString('latin1'),
    version: versionFor(bytes)
  };
  const fail = (status, reason, detail, extra = {}) => makeVerdict({ ...base, ...extra, status, reason, detail });

  // 1. It has bytes. An empty file is a transfer that delivered nothing.
  if (size === 0) return fail('truncated', 'truncated', 'The file is empty; no bytes arrived.');

  // 2. It is inside the ceiling.
  if (size > options.maxBytes) {
    return fail('oversize', 'too-large', `The file is ${size} bytes, over the ${options.maxBytes}-byte limit.`);
  }

  // 3. It is the size that was recorded, when a size was recorded.
  if (options.expectedBytes != null && size !== options.expectedBytes) {
    return fail('mismatch', 'hash-mismatch', `The file is ${size} bytes but ${options.expectedBytes} were recorded.`);
  }

  // 4. It starts with a PDF header. Nothing else is ever handed to pdf-lib.
  if (bytes.subarray(0, Math.min(HEADER_WINDOW, size)).indexOf(PDF_MAGIC) === -1) {
    return fail('not-pdf', 'not-pdf', `The server sent ${describeMime(base.mime)}, which has no %PDF- header.`);
  }

  // 5. It ends with a PDF trailer, so the transfer reached the end of the file.
  if (bytes.subarray(Math.max(0, size - TAIL_WINDOW)).indexOf(EOF_MAGIC) === -1) {
    return fail('truncated', 'truncated', `The file has no %%EOF trailer in its last ${TAIL_WINDOW} bytes, so it stopped early.`);
  }

  // 6. The bytes are the bytes that were recorded.
  const sha256 = sha256Bytes(bytes);
  const expected = options.expectedSha256;
  if (expected && !/^[a-f0-9]{64}$/.test(expected)) {
    return fail('mismatch', 'hash-mismatch', 'The expected SHA-256 is not a 64-character hex digest.', { sha256 });
  }
  if (expected && sha256 !== expected) {
    return fail('mismatch', 'hash-mismatch', `The SHA-256 on disk is ${sha256}, not ${expected}.`, { sha256 });
  }

  // 7. The document opens and reports a page count.
  let doc = null;
  let pageCount = null;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    pageCount = doc.getPageCount();
  } catch (err) {
    return fail('corrupt', 'invalid-file', `The PDF did not parse: ${shortError(err)}`, { sha256 });
  }

  const encrypted = doc.isEncrypted === true;
  const pages = pageCount === 1 ? '1 page' : `${pageCount} pages`;
  return makeVerdict({
    ...base,
    sha256,
    status: 'verified',
    pageCount,
    encrypted,
    detail: encrypted
      ? `The PDF is encrypted and parses into ${pages}; Flipbook opens it with the lock in place.`
      : `The PDF parses into ${pages}.`
  });
}

/**
 * Verify a file on disk: `{ expectedSha256, expectedBytes, maxBytes, fileName }`.
 * Never throws — every failure, including a missing file, is a verdict.
 */
async function verifyPdfFile(filePath, options = {}) {
  const opts = normalizeOptions(options);
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return makeVerdict({ status: 'unchecked', detail: 'No file path was supplied, so nothing was checked.' });
  }
  if (!opts.fileName) opts.fileName = filePath;

  let stat = null;
  try {
    stat = await fsp.stat(filePath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return makeVerdict({ status: 'missing-file', reason: 'unknown', detail: `There is no file at ${filePath}.` });
    }
    const detail = `The file could not be inspected: ${shortError(err)}`;
    return makeVerdict({ status: 'unchecked', reason: 'unknown', detail });
  }
  if (!stat.isFile()) {
    return makeVerdict({ status: 'missing-file', reason: 'unknown', detail: `The path ${filePath} is not a regular file.` });
  }

  // The ceiling is decided from stat, before a single byte of the body is read.
  if (stat.size > opts.maxBytes || (opts.expectedBytes != null && stat.size !== opts.expectedBytes)) {
    const prefix = await readPrefix(filePath, HEADER_WINDOW);
    const seen = {
      bytes: stat.size,
      mime: sniffMime(prefix, opts.fileName),
      header: prefix.subarray(0, HEADER_SAMPLE).toString('latin1'),
      version: versionFor(prefix)
    };
    if (stat.size > opts.maxBytes) {
      const detail = `The file is ${stat.size} bytes, over the ${opts.maxBytes}-byte limit.`;
      return makeVerdict({ ...seen, status: 'oversize', reason: 'too-large', detail });
    }
    const detail = `The file is ${stat.size} bytes but ${opts.expectedBytes} were recorded.`;
    return makeVerdict({ ...seen, status: 'mismatch', reason: 'hash-mismatch', detail });
  }

  let bytes = null;
  try {
    bytes = await fsp.readFile(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const detail = `The file disappeared while it was being read: ${filePath}.`;
      return makeVerdict({ status: 'missing-file', reason: 'unknown', detail });
    }
    return makeVerdict({ status: 'unchecked', reason: 'unknown', detail: `The file could not be read: ${shortError(err)}` });
  }

  return judge(bytes, opts);
}

/** Verify a buffer: the same checks in the same order, without touching disk. */
async function verifyBuffer(buffer, options = {}) {
  const bytes = toBuffer(buffer);
  if (!bytes) {
    return makeVerdict({ status: 'unchecked', detail: 'No bytes were supplied, so nothing was checked.' });
  }
  return judge(bytes, normalizeOptions(options));
}

module.exports = { verifyPdfFile, verifyBuffer, sniffMime, sha256File };
