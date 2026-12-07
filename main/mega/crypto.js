/* ============================================================================
   MEGA link crypto.

   A public MEGA folder link carries a **16-byte** key. Every node inside the
   share has its own 32-byte key, and that key arrives *encrypted* under the
   share key: the `k` field of a node is `<handle>:<43 base64url chars>`. Reading
   one is three steps, and getting any of them slightly wrong yields garbage
   instead of an error — which is why each step is spelled out here and checked
   against real nodes in `test/mega-crypto.test.js`.

     1. AES-128-ECB-decrypt the 32 encoded bytes with the 16-byte share key,
        both blocks, no padding.
     2. Condense the result to the 16-byte AES key by XORing its two halves.
        (MEGA stores key and nonce in one 32-byte blob; the first half is the
        key, the second half seeds the CTR stream.)
     3. Name and attribute blobs are AES-128-CBC with a zero IV, and a `MEGA`
        prefix is stripped when the node was written by the newer client.

   File contents are AES-128-CTR under that same condensed key, seeded with
   bytes 16..24 of the node key as the nonce and a block counter starting at 0.

   Nothing here talks to the network.
   ========================================================================== */

const crypto = require('node:crypto');

const ZERO_IV = Buffer.alloc(16, 0);

/** MEGA's base64url. Node's decoder already accepts `-` and `_`. */
function decodeBase64Url(text) {
  const clean = String(text || '').trim();
  if (!clean) return Buffer.alloc(0);
  return Buffer.from(clean, 'base64');
}

function encodeBase64Url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function xorBytes(a, b) {
  const length = Math.min(a.length, b.length);
  const out = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) out[i] = a[i] ^ b[i];
  return out;
}

function aesEcbDecrypt(key, data) {
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  decipher.setAutoPadding(false);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function aesCbcDecrypt(key, data) {
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, ZERO_IV);
  decipher.setAutoPadding(false);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/**
 * The 16-byte AES key MEGA actually uses, from a 32-byte node key.
 *
 * The two halves are XORed together (MEGA's "condense"): the first half is the
 * key, the second half is the CTR nonce, and both are mixed into the key so a
 * truncated or swapped key cannot accidentally still work.
 */
function condenseKey(nodeKey) {
  if (!Buffer.isBuffer(nodeKey) || nodeKey.length < 32) {
    throw new Error('A MEGA node key must be 32 bytes');
  }
  return xorBytes(nodeKey.subarray(0, 16), nodeKey.subarray(16, 32));
}

/** Nonce for a node's CTR stream: bytes 16..24 of the node key. */
function nonceFor(nodeKey) {
  return nodeKey.subarray(16, 24);
}

/**
 * Read one node key out of its `k` field.
 *
 * A **file** node carries 32 bytes (AES key + CTR nonce, condensed before use);
 * a **folder** node carries 16 bytes, which is the AES key itself. Both arrive
 * scrambled under the share key, except on the node the field names, where the
 * key is already in the clear.
 *
 * @param {Buffer|null} shareKey  16-byte key from the folder link (null for a
 *                                plain file link, where `k` is already the key)
 * @param {string} kField         `<handle>:<key>` or `a:ka/b:kb`
 * @param {string} handle         handle of the node being read
 * @param {{ directory?: boolean }} [options]
 * @returns {{ aesKey: Buffer, nodeKey: Buffer|null }} 16-byte AES key, and the
 *          32-byte node key when the node is a file (needed for CTR content)
 */
function readNodeKey(shareKey, kField, handle, { directory = false } = {}) {
  const alternatives = String(kField || '')
    .split('/')
    .map((part) => part.split(':'))
    .filter((pair) => pair.length >= 2 && pair[pair.length - 1]);

  if (!alternatives.length) throw new Error('A MEGA node has no key');

  // A node can be reachable through several shares; the pair whose handle is the
  // node's own carries the key unscrambled.
  const exact = alternatives.find((pair) => pair[0] === handle);
  const chosen = exact || alternatives[alternatives.length - 1];
  const encoded = decodeBase64Url(chosen[chosen.length - 1]);
  if (!encoded.length) throw new Error('A MEGA node has no key');

  const wantsShortKey = directory || encoded.length < 32;
  if (wantsShortKey) {
    const block = encoded.subarray(0, 16);
    if (block.length < 16) throw new Error('A MEGA folder key must be 16 bytes');
    const aesKey = exact || !shareKey ? Buffer.from(block) : aesEcbDecrypt(shareKey, block);
    return { aesKey, nodeKey: null };
  }

  if (!shareKey) {
    const nodeKey = Buffer.from(encoded.subarray(0, 32));
    return { aesKey: condenseKey(nodeKey), nodeKey };
  }
  const nodeKey = exact
    ? Buffer.from(encoded.subarray(0, 32))
    : aesEcbDecrypt(shareKey, encoded.subarray(0, 32));
  return { aesKey: condenseKey(nodeKey), nodeKey };
}

/**
 * Decrypt a node's attribute blob into the object MEGA stores there (`n` is the
 * name, `c` a creation time, `lbl` a colour label).
 */
function decryptAttributes(aesKey, aField) {
  const raw = decodeBase64Url(aField);
  if (!raw.length) return {};
  let text = aesCbcDecrypt(aesKey, raw).toString('utf8');
  text = text.replace(/\0+$/, '');
  if (text.startsWith('MEGA')) text = text.slice(4);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (_) {
    return {};
  }
}

/**
 * A decrypting stream for file contents, resuming at plaintext byte `start`.
 * MEGA's CTR counter starts at block `start / 16`.
 */
function createDecryptor(nodeKey, start = 0) {
  const at = Math.max(0, Math.floor(start));
  const skip = at % 16;
  const iv = Buffer.alloc(16);
  nonceFor(nodeKey).copy(iv, 0);
  iv.writeBigUInt64BE(BigInt(Math.floor(at / 16)), 8);
  const decipher = crypto.createDecipheriv('aes-128-ctr', condenseKey(nodeKey), iv);
  if (skip) decipher.update(Buffer.alloc(skip));
  return decipher;
}

/**
 * Read a MEGA share link into the pieces needed to list it.
 *
 * Accepted: `https://mega.nz/folder/<root>#<key>`, `https://mega.nz/folder/<root>#<key>/<sub>`,
 * `https://mega.nz/file/<handle>#<key>`, plus Flipbook's own
 * `mega://folder/<root>/<node>#<key>` and `mega://file/<root>/<node>#<key>`
 * forms, which is what the imported rows carry.
 */
function parseMegaLink(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) throw new Error('That is not a MEGA link');

  let kind = null;
  let rest = '';
  let key = '';

  if (/^mega:\/\//i.test(raw)) {
    const after = raw.slice('mega://'.length);
    const hash = after.indexOf('#');
    const body = hash === -1 ? after : after.slice(0, hash);
    key = hash === -1 ? '' : after.slice(hash + 1);
    const [kindRaw, ...parts] = body.split('/');
    kind = String(kindRaw || '').toLowerCase();
    rest = parts.join('/');
  } else {
    let url;
    try {
      url = new URL(raw);
    } catch (_) {
      throw new Error('That is not a MEGA link');
    }
    if (!/(^|\.)mega\.nz$/i.test(url.hostname) && !/(^|\.)mega\.co\.nz$/i.test(url.hostname)) {
      throw new Error('That is not a MEGA link');
    }
    // Path forms: /folder/<root>, /folder/<root>/folder/<sub>, /file/<handle>.
    const match = url.pathname.match(/^\/(folder|file)\/([A-Za-z0-9_-]+)(?:\/folder\/([A-Za-z0-9_-]+))?/);
    if (!match) throw new Error('That MEGA link does not point at a folder or file');
    kind = match[1].toLowerCase();
    rest = [match[2], match[3]].filter(Boolean).join('/');
    // Fragment forms: `#<key>`, `#<key>/folder/<sub>`, `#<key>/file/<handle>`,
    // or the plain `#<key>`. Anything after the key is the node inside the share.
    const fragment = (url.hash || '').replace(/^#/, '');
    const fragmentMatch = fragment.match(/^([A-Za-z0-9_-]+)(?:\/(?:folder|file)\/([A-Za-z0-9_-]+))?/);
    key = fragmentMatch ? fragmentMatch[1] : '';
    if (fragmentMatch && fragmentMatch[2] && !match[3]) {
      rest = `${match[2]}/${fragmentMatch[2]}`;
    }
  }

  if (kind !== 'folder' && kind !== 'file') throw new Error('That MEGA link does not point at a folder or file');
  const [rootHandle, nodeHandle] = rest.split('/').filter(Boolean);
  if (!rootHandle) throw new Error('That MEGA link is missing its folder id');

  const decoded = decodeBase64Url(key);
  // A folder link key is 16 bytes, a file link key 32. Both are usable; a short
  // one is a truncated link, not a key.
  const usable = decoded.length === 16 || decoded.length === 32 ? decoded : null;
  return {
    kind,
    rootHandle,
    nodeHandle: nodeHandle || rootHandle,
    key: usable,
    hasKey: Boolean(usable),
    keyBytes: decoded.length,
    url: raw
  };
}

module.exports = {
  decodeBase64Url,
  encodeBase64Url,
  xorBytes,
  condenseKey,
  nonceFor,
  readNodeKey,
  decryptAttributes,
  createDecryptor,
  parseMegaLink
};
