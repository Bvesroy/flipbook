/* ============================================================================
   Local Deep Research bridge — optional encryption at rest.

   Application-layer AES-256-GCM for LDR collections. This mirrors LDR's
   per-user SQLCipher model at the application layer: it protects stored data
   from casual file access, but it is NOT a hardware boundary — the key lives
   in this process, so a compromised main process can still read it. A caller
   opts in; the rest of the store stays plain JSON by default.
   ========================================================================== */
'use strict';

const crypto = require('node:crypto');

const ENVELOPE_VERSION = 1;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const CIPHER = 'aes-256-gcm';
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SALT_FILE = '.ldr-secure-store.salt';

function invalid(message) {
  return Object.assign(new Error(message), { code: 'invalid' });
}

function assertCrypto(cm) {
  if (!cm || typeof cm.createCipheriv !== 'function' ||
      typeof cm.createDecipheriv !== 'function' ||
      typeof cm.randomBytes !== 'function' ||
      typeof cm.scryptSync !== 'function' ||
      typeof cm.createHash !== 'function') {
    throw invalid('cryptoModule must provide scryptSync, createHash, randomBytes, createCipheriv and createDecipheriv.');
  }
  return cm;
}

/** Turn a password + salt into a 32-byte AES-256 key (scrypt, memory-hard). */
function deriveKey(password, salt, cryptoModule) {
  const cm = assertCrypto(cryptoModule || crypto);
  if (typeof password !== 'string' || password.length === 0) {
    throw invalid('A non-empty password is required.');
  }
  let saltBuffer;
  if (Buffer.isBuffer(salt)) {
    saltBuffer = salt;
  } else if (typeof salt === 'string' && salt.length > 0) {
    saltBuffer = Buffer.from(salt, 'utf8');
  } else {
    throw invalid('A salt (Buffer or non-empty string) is required.');
  }
  if (saltBuffer.length === 0) {
    throw invalid('The salt must not be empty.');
  }
  return cm.scryptSync(password, saltBuffer, KEY_BYTES, SCRYPT_OPTIONS);
}

/** Stable fallback salt when no on-disk salt is available. */
function deterministicSalt(scope, cm) {
  return cm.createHash('sha256')
    .update(`flipbook-ldr-secure-store:${String(scope)}`)
    .digest()
    .subarray(0, SALT_BYTES);
}

/** Per-directory random salt persisted next to the store (best effort). */
function loadOrCreateSalt(dir, fsModule, cm) {
  if (!dir || !fsModule ||
      typeof fsModule.readFileSync !== 'function' ||
      typeof fsModule.writeFileSync !== 'function') {
    return deterministicSalt(dir || 'default', cm);
  }
  const file = `${String(dir).replace(/\/+$/, '')}/${SALT_FILE}`;
  try {
    const raw = fsModule.readFileSync(file);
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (buffer.length >= SALT_BYTES) return buffer.subarray(0, SALT_BYTES);
  } catch (_) {
    // First run — generate below.
  }
  const salt = cm.randomBytes(SALT_BYTES);
  try {
    fsModule.writeFileSync(file, salt, { mode: 0o600 });
  } catch (_) {
    // In-memory fallback: still works for the lifetime of this process.
  }
  return salt;
}

function isEnvelope(value) {
  return !!value && typeof value === 'object' &&
    value.v === ENVELOPE_VERSION &&
    typeof value.iv === 'string' &&
    typeof value.authTag === 'string' &&
    typeof value.ciphertext === 'string';
}

/** encrypt/decrypt pair bound to one derived key. */
function makeCodec(key, cm) {
  function encrypt(plainString) {
    if (typeof plainString !== 'string') {
      throw invalid('encrypt() expects a plain string.');
    }
    const iv = cm.randomBytes(IV_BYTES);
    const cipher = cm.createCipheriv(CIPHER, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plainString, 'utf8'), cipher.final()]);
    return {
      v: ENVELOPE_VERSION,
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64')
    };
  }

  function decrypt(envelope) {
    if (!envelope || typeof envelope !== 'object') {
      throw invalid('decrypt() expects an envelope object.');
    }
    const { v, iv, authTag, ciphertext } = envelope;
    if (v !== ENVELOPE_VERSION) {
      throw invalid(`Unsupported envelope version: ${String(v)}`);
    }
    if (typeof iv !== 'string' || typeof authTag !== 'string' || typeof ciphertext !== 'string') {
      throw invalid('The envelope is missing iv, authTag or ciphertext.');
    }
    let ivBuffer;
    let tagBuffer;
    let dataBuffer;
    try {
      ivBuffer = Buffer.from(iv, 'base64');
      tagBuffer = Buffer.from(authTag, 'base64');
      dataBuffer = Buffer.from(ciphertext, 'base64');
    } catch (_) {
      throw invalid('The envelope contains malformed base64.');
    }
    if (ivBuffer.length !== IV_BYTES || tagBuffer.length !== TAG_BYTES) {
      throw invalid('The envelope has an invalid iv or authentication tag.');
    }
    try {
      const decipher = cm.createDecipheriv(CIPHER, key, ivBuffer);
      decipher.setAuthTag(tagBuffer);
      return Buffer.concat([decipher.update(dataBuffer), decipher.final()]).toString('utf8');
    } catch (_) {
      // GCM tag mismatch is indistinguishable from a wrong password here.
      throw invalid('Invalid password or corrupted data.');
    }
  }

  return { encrypt, decrypt };
}

function createSecureStore(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const cm = assertCrypto(opts.cryptoModule || crypto);
  const password = opts.password;
  if (typeof password !== 'string' || password.length === 0) {
    throw invalid('A non-empty password is required.');
  }
  const salt = loadOrCreateSalt(opts.dir, opts.fsModule, cm);
  const key = deriveKey(password, salt, cm);
  const codec = makeCodec(key, cm);
  return { encrypt: codec.encrypt, decrypt: codec.decrypt, salt };
}

/** Wrap a JSON store collection so its values are transparently encrypted. */
function createEncryptedCollectionAdapter(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const store = opts.store;
  const name = opts.name;
  const password = opts.password;
  if (!store || typeof store.read !== 'function' || typeof store.write !== 'function') {
    throw invalid('An underlying store with read() and write() is required.');
  }
  if (typeof name !== 'string' || name.length === 0) {
    throw invalid('A collection name is required.');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw invalid('A non-empty password is required.');
  }
  const cm = assertCrypto(opts.cryptoModule || crypto);
  const salt = cm.createHash('sha256')
    .update(`flipbook-ldr-collection:${name}`)
    .digest()
    .subarray(0, SALT_BYTES);
  const codec = makeCodec(deriveKey(password, salt, cm), cm);

  function read(fallback) {
    let stored;
    try {
      stored = store.read(name, undefined);
    } catch (_) {
      return fallback;
    }
    if (stored == null) return fallback;
    if (!isEnvelope(stored)) return stored; // legacy plaintext passes through
    const plain = codec.decrypt(stored); // wrong password -> throws code 'invalid'
    try {
      return JSON.parse(plain);
    } catch (_) {
      return plain;
    }
  }

  function write(value) {
    let text;
    try {
      text = JSON.stringify(value);
    } catch (_) {
      text = String(value);
    }
    if (typeof text !== 'string') text = 'null';
    return store.write(name, codec.encrypt(text));
  }

  const adapter = { read, write };
  if (typeof store.remove === 'function') {
    adapter.remove = (...args) => store.remove(...args);
  }
  if (typeof store.status === 'function') {
    adapter.status = () => store.status();
  }
  return adapter;
}

module.exports = {
  createSecureStore,
  deriveKey,
  createEncryptedCollectionAdapter,
  ENVELOPE_VERSION
};
