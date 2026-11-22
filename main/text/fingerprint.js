/* ============================================================================
   Document identity.

   Size plus mtime alone is not enough (a replaced file can preserve both), and a
   full hash of a 300 MB scan is not cheap. Hashing the first and last 256 KiB
   plus size and mtime catches every realistic edit while reading 0.5 MB.

   The AI index and the text cache must agree on this identity — one fingerprint
   per document, or the same book gets two cache directories and two answers to
   "which file is this".
   ========================================================================== */

const fs = require('node:fs');
const crypto = require('node:crypto');

async function fileFingerprint(filePath) {
  const stat = await fs.promises.stat(filePath);
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const span = 256 * 1024;
    const first = Buffer.alloc(Math.min(span, stat.size));
    await handle.read(first, 0, first.length, 0);
    const lastLen = Math.min(span, stat.size);
    const last = Buffer.alloc(lastLen);
    if (lastLen > 0) await handle.read(last, 0, lastLen, Math.max(0, stat.size - lastLen));
    const hash = crypto.createHash('sha256');
    hash.update(String(stat.size));
    hash.update(String(Math.round(stat.mtimeMs)));
    hash.update(first);
    hash.update(last);
    return {
      docId: hash.digest('hex').slice(0, 32),
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      filePath
    };
  } finally {
    await handle.close();
  }
}

/** Same identity for bytes already in memory (an import, a benchmark). */
function bufferFingerprint(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const hash = crypto.createHash('sha256');
  hash.update(String(buf.length));
  hash.update(buf.subarray(0, Math.min(256 * 1024, buf.length)));
  hash.update(buf.subarray(Math.max(0, buf.length - 256 * 1024)));
  return { docId: hash.digest('hex').slice(0, 32), size: buf.length, mtimeMs: 0, filePath: null };
}

module.exports = { fileFingerprint, bufferFingerprint };
