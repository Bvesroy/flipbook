/* ============================================================================
   LDR per-user registry — password auth, bearer tokens, namespaced data.

   CommonJS, Node built-ins only, no Electron/DOM. Every public method returns
   a contracts envelope ({ok:true,value} / {ok:false,error,code}) and never
   throws. No plaintext password or plaintext bearer token is ever persisted:
   passwords become salted scrypt hashes, tokens become SHA-256 digests, and
   each user's data is isolated under an HMAC-derived collection key.
   ========================================================================== */

'use strict';

const nodeCrypto = require('node:crypto');
const contracts = require('../contracts');
const { ok, fail, CODES } = contracts;

const USERS_COLLECTION = 'users';
const NS_SECRET_COLLECTION = 'users-namespace-secret';
const NS_PREFIX = 'user_';

const SALT_BYTES = 16;
const KEY_BYTES = 32;
const TOKEN_BYTES = 32;
const ID_BYTES = 16;
// N=16384 per contract; r/p/maxmem mirror the project's secure-store module.
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24h

const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const PASSWORD_MIN = 12;
const PASSWORD_MAX = 1024;

/** Merge injected crypto over the built-in, so partial mocks still work. */
function pickCrypto(provided) {
  const src = provided && typeof provided === 'object' ? provided : {};
  return {
    scryptSync: typeof src.scryptSync === 'function' ? src.scryptSync.bind(src) : nodeCrypto.scryptSync,
    randomBytes: typeof src.randomBytes === 'function' ? src.randomBytes.bind(src) : nodeCrypto.randomBytes,
    timingSafeEqual: typeof src.timingSafeEqual === 'function' ? src.timingSafeEqual.bind(src) : nodeCrypto.timingSafeEqual,
    createHash: typeof src.createHash === 'function' ? src.createHash.bind(src) : nodeCrypto.createHash,
    createHmac: typeof src.createHmac === 'function' ? src.createHmac.bind(src) : nodeCrypto.createHmac
  };
}

function createUserRegistry(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const store = opts.store;
  const cm = pickCrypto(opts.cryptoModule);

  const ttlMs = Number.isFinite(opts.tokenTtlMs) && opts.tokenTtlMs > 0
    ? opts.tokenTtlMs
    : (Number.isFinite(opts.tokenTtl) && opts.tokenTtl > 0 ? opts.tokenTtl : DEFAULT_TTL_MS);
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();

  function hasStore() {
    return !!store && typeof store.read === 'function' && typeof store.write === 'function';
  }

  /* ---- Stable HMAC secret. Persisted so namespaces survive a restart. ---- */
  let secretBuf;
  try {
    const stored = hasStore() ? store.read(NS_SECRET_COLLECTION, undefined) : undefined;
    if (stored && typeof stored.secret === 'string' && /^[0-9a-f]{64}$/i.test(stored.secret)) {
      secretBuf = Buffer.from(stored.secret, 'hex');
    } else {
      secretBuf = Buffer.from(cm.randomBytes(KEY_BYTES));
      if (hasStore()) {
        try {
          store.write(NS_SECRET_COLLECTION, { v: 1, secret: secretBuf.toString('hex') });
        } catch (_) { /* read-only store: keep the in-memory secret for this process */ }
      }
    }
  } catch (_) {
    secretBuf = Buffer.from(cm.randomBytes(KEY_BYTES));
  }
  if (!secretBuf || secretBuf.length < 16) secretBuf = Buffer.from(cm.randomBytes(KEY_BYTES));

  /** Collection key isolating one user's data. Raw string helper, never throws. */
  function namespaceFor(id) {
    try {
      const mac = cm.createHmac('sha256', secretBuf)
        .update(String(id == null ? '' : id))
        .digest('hex');
      return NS_PREFIX + mac;
    } catch (_) {
      return null;
    }
  }

  /* ---- Store accessors: tolerate corrupt/missing collections. ---- */
  function isRecord(r) {
    return !!r && typeof r === 'object' && typeof r.id === 'string' &&
      typeof r.username === 'string' && typeof r.salt === 'string' &&
      typeof r.hash === 'string';
  }

  function readUsers() {
    const value = store.read(USERS_COLLECTION, []);
    return Array.isArray(value) ? value.filter(isRecord) : [];
  }

  function writeUsers(users) {
    store.write(USERS_COLLECTION, users);
  }

  /* ---- Crypto primitives. ---- */
  function hashPassword(password, saltHex) {
    const derived = cm.scryptSync(String(password), Buffer.from(saltHex, 'hex'), KEY_BYTES, SCRYPT_OPTIONS);
    return Buffer.from(derived).toString('hex');
  }

  function hashToken(token) {
    return cm.createHash('sha256').update(token, 'utf8').digest('hex');
  }

  function safeEqual(a, b) {
    const ba = Buffer.from(String(a == null ? '' : a), 'utf8');
    const bb = Buffer.from(String(b == null ? '' : b), 'utf8');
    if (ba.length !== bb.length) return false;
    return !!cm.timingSafeEqual(ba, bb);
  }

  /** Public projection — never includes salt, hash, tokenHash or a token. */
  function publicUser(u) {
    return {
      id: u.id,
      username: u.username,
      namespace: namespaceFor(u.id),
      createdAt: u.createdAt
    };
  }

  /** Wrap every method: no exception crosses the boundary. */
  function guard(fn) {
    return function guarded(...args) {
      try {
        if (!hasStore()) {
          return fail(new Error('A store with read() and write() is required.'), CODES.unavailable);
        }
        return fn(...args);
      } catch (error) {
        return fail(error);
      }
    };
  }

  const create = guard(function create(username, password) {
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
      return fail(new Error('Username must be 3-32 letters, digits, _ or -.'), CODES.invalid);
    }
    if (typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      return fail(new Error(`Password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters.`), CODES.invalid);
    }
    const users = readUsers();
    if (users.some((u) => u.username === username)) {
      return fail(new Error('That username is already taken.'), CODES.invalid);
    }
    const salt = Buffer.from(cm.randomBytes(SALT_BYTES)).toString('hex');
    const hash = hashPassword(password, salt);
    const record = {
      id: 'usr_' + Buffer.from(cm.randomBytes(ID_BYTES)).toString('hex'),
      username,
      salt,
      hash,
      tokenHash: '',
      tokenExpiresAt: 0,
      createdAt: new Date(now()).toISOString()
    };
    users.push(record);
    writeUsers(users);
    return ok(publicUser(record));
  });

  const authenticate = guard(function authenticate(username, password) {
    if (typeof username !== 'string' || typeof password !== 'string') {
      return fail(new Error('A username and password are required.'), CODES.invalid);
    }
    const users = readUsers();
    const user = users.find((u) => u.username === username);
    // Always derive, even for an unknown user, to keep timing uniform.
    const saltHex = user && typeof user.salt === 'string' ? user.salt : '00'.repeat(SALT_BYTES);
    const candidateHash = hashPassword(password, saltHex);
    if (!user || !safeEqual(candidateHash, user.hash)) {
      return fail(new Error('Invalid username or password.'), CODES.invalid);
    }
    return ok(publicUser(user));
  });

  const tokenFor = guard(function tokenFor(id) {
    const users = readUsers();
    const user = users.find((u) => u.id === id);
    if (!user) return fail(new Error('User not found.'), CODES.notFound);
    const token = Buffer.from(cm.randomBytes(TOKEN_BYTES)).toString('base64url');
    user.tokenHash = hashToken(token);
    user.tokenExpiresAt = now() + ttlMs;
    writeUsers(users);
    return ok({ id: user.id, token, tokenExpiresAt: user.tokenExpiresAt });
  });

  const resolve = guard(function resolve(token) {
    if (typeof token !== 'string' || !token) {
      return fail(new Error('A bearer token is required.'), CODES.invalid);
    }
    const needle = hashToken(token);
    const users = readUsers();
    const current = now();
    let found = null;
    for (const u of users) {
      if (u.tokenHash && safeEqual(needle, u.tokenHash)) {
        found = u;
        break;
      }
    }
    if (!found || !Number.isFinite(found.tokenExpiresAt) || found.tokenExpiresAt <= current) {
      return fail(new Error('Token is invalid or has expired.'), CODES.invalid);
    }
    return ok(publicUser(found));
  });

  const remove = guard(function remove(id) {
    const users = readUsers();
    const index = users.findIndex((u) => u.id === id);
    if (index === -1) return fail(new Error('User not found.'), CODES.notFound);
    const [removed] = users.splice(index, 1);
    writeUsers(users);
    try {
      if (typeof store.remove === 'function') store.remove(namespaceFor(removed.id));
    } catch (_) { /* namespaced data may not exist yet */ }
    return ok({ id: removed.id, removed: true });
  });

  const list = guard(function list() {
    return ok(readUsers().map(publicUser));
  });

  return { create, authenticate, tokenFor, resolve, remove, list, namespaceFor };
}

module.exports = { createUserRegistry };
