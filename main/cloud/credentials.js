/* ============================================================================
   Cloud Explorer: the credential vault.

   Access and refresh tokens live in exactly one place: a file under the app's
   userData directory, encrypted with Electron's `safeStorage`, which on macOS
   is a Keychain-backed key. The plaintext form exists only inside this module
   and the HTTP request that uses it.

   The rules this file exists to make structural:

   * **No token ever crosses IPC.** The renderer receives account metadata
     (label, provider, status, expiry) and never a token, not even a masked one.
     The preload bridge has no method that returns a credential.
   * **No token in a log or an error.** `describe()` is what any other module
     is allowed to see; it returns booleans (`hasAccessToken`) not values.
   * **Atomic writes.** A crash during a token refresh must leave the previous
     vault readable, not a half-written file that signs the user out of every
     provider at once.
   * **Encryption is not optional.** If `safeStorage` is unavailable the vault
     refuses to store, and the UI says why. The alternative — a plaintext
     fallback — is the bug that makes every other security claim in this
     feature false.
   * **0600 / 0700.** The file is only as private as its mode bits.

   A test may inject a `cipher` with the same shape as safeStorage's
   encryptString/decryptString pair; production never does.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { CloudError } = require('./errors');
const { ERROR_CODES } = require('./constants');

const VAULT_VERSION = 1;

/** Load Electron's safeStorage lazily: this module is required before ready. */
function defaultCipher() {
  try {
    // eslint-disable-next-line global-require
    const electron = require('electron');
    const safeStorage = electron && electron.safeStorage;
    if (!safeStorage) return null;
    return {
      available: () => {
        try {
          return safeStorage.isEncryptionAvailable();
        } catch (_) {
          return false;
        }
      },
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (buffer) => safeStorage.decryptString(buffer),
      name: process.platform === 'darwin' ? 'macOS Keychain' : 'OS credential store'
    };
  } catch (_) {
    return null;
  }
}

/** Empty vault document. `accounts` is keyed by account id, never by provider. */
function emptyVault() {
  return { version: VAULT_VERSION, accounts: {}, updatedAt: null };
}

class CredentialVault {
  /**
   * @param {object} options
   * @param {string} options.dir            userData/cloud
   * @param {Function} [options.cipher]
   * @param {Function} [options.log]
   */
  constructor(options = {}) {
    if (!options.dir) throw new CloudError(ERROR_CODES.INTERNAL, 'The credential vault needs a directory.');
    this.dir = options.dir;
    this.file = path.join(options.dir, 'credentials.enc.json');
    this.cipher = options.cipher || defaultCipher();
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this._cache = null;
    this._queue = Promise.resolve();
    this._warnedUnavailable = false;
  }

  /** True when the platform can encrypt at rest right now. */
  available() {
    try {
      return Boolean(this.cipher && this.cipher.available());
    } catch (_) {
      return false;
    }
  }

  /** Human name for the store, for the settings UI. */
  cipherName() {
    return (this.cipher && this.cipher.name) || 'unavailable';
  }

  async _load() {
    if (this._cache) return this._cache;
    let raw;
    try {
      raw = await fsp.readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') {
        this._cache = emptyVault();
        return this._cache;
      }
      throw new CloudError(ERROR_CODES.INTERNAL, 'The encrypted credential store could not be read.', {
        details: { file: this.file }
      });
    }
    let document;
    try {
      document = JSON.parse(raw);
    } catch (_) {
      // A corrupt vault is a recovery event, not a silent reset: rename it so
      // the user (or support) can see what happened, then start empty.
      const aside = `${this.file}.corrupt-${Date.now()}`;
      try {
        await fsp.rename(this.file, aside);
      } catch (_) {}
      this.log(`cloud: credential vault was unreadable; moved to ${path.basename(aside)}`);
      this._cache = emptyVault();
      return this._cache;
    }
    if (!document || document.version !== VAULT_VERSION || typeof document.accounts !== 'object') {
      this._cache = emptyVault();
      return this._cache;
    }
    this._cache = document;
    return this._cache;
  }

  async _persist(document) {
    if (!this.available()) {
      throw new CloudError(
        ERROR_CODES.INTERNAL,
        `Secure credential storage (${this.cipherName()}) is not available, so Flipbook will not store cloud tokens.`,
        { details: { cipher: this.cipherName() } }
      );
    }
    await fsp.mkdir(this.dir, { recursive: true, mode: 0o700 });
    try {
      await fsp.chmod(this.dir, 0o700);
    } catch (_) {}
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const payload = JSON.stringify(document);
    const encrypted = this.cipher.encrypt(payload);
    const fileBody = JSON.stringify({
      version: VAULT_VERSION,
      cipher: this.cipherName(),
      updatedAt: new Date().toISOString(),
      // Base64 of an opaque encrypted blob. Even the account keys are inside it.
      data: Buffer.from(encrypted).toString('base64')
    });
    const handle = await fsp.open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(fileBody, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsp.rename(tmp, this.file);
    try {
      await fsp.chmod(this.file, 0o600);
    } catch (_) {}
    this._cache = document;
  }

  /** Serialise writes so two refreshes cannot interleave into one lost update. */
  _withLock(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  async _readDocument() {
    if (!this.available()) {
      if (!this._warnedUnavailable) {
        this._warnedUnavailable = true;
        this.log('cloud: secure credential storage is unavailable; no tokens will be read or written');
      }
      return emptyVault();
    }
    const fileDocument = await this._loadFileDocument();
    return fileDocument;
  }

  async _loadFileDocument() {
    let raw;
    try {
      raw = await fsp.readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return emptyVault();
      throw new CloudError(ERROR_CODES.INTERNAL, 'The encrypted credential store could not be read.');
    }
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch (_) {
      const aside = `${this.file}.corrupt-${Date.now()}`;
      try {
        await fsp.rename(this.file, aside);
      } catch (_) {}
      this.log('cloud: credential envelope was unreadable; moved aside');
      return emptyVault();
    }
    if (!envelope || envelope.version !== VAULT_VERSION || typeof envelope.data !== 'string') {
      return emptyVault();
    }
    let plain;
    try {
      plain = this.cipher.decrypt(Buffer.from(envelope.data, 'base64'));
    } catch (err) {
      // The Keychain item changed (restored machine, different user). Never
      // silently discard: move aside and report that reconnection is needed.
      const aside = `${this.file}.undecryptable-${Date.now()}`;
      try {
        await fsp.rename(this.file, aside);
      } catch (_) {}
      this.log('cloud: stored credentials could not be decrypted with the current key; reconnect required');
      return emptyVault();
    }
    try {
      const document = JSON.parse(plain);
      if (!document || typeof document.accounts !== 'object') return emptyVault();
      document.version = VAULT_VERSION;
      return document;
    } catch (_) {
      return emptyVault();
    }
  }

  /**
   * Read one account's token bundle.
   * Callers are main-process modules only; this method is never exposed over IPC.
   */
  async get(accountId) {
    const document = await this._readDocument();
    const record = document.accounts[String(accountId)];
    if (!record) return null;
    return {
      accessToken: record.accessToken || null,
      refreshToken: record.refreshToken || null,
      tokenType: record.tokenType || 'Bearer',
      scope: record.scope || '',
      expiresAt: Number(record.expiresAt) || 0,
      obtainedAt: Number(record.obtainedAt) || 0
    };
  }

  /** Store (or replace) one account's tokens. */
  async set(accountId, tokens) {
    if (!tokens || typeof tokens.accessToken !== 'string' || tokens.accessToken.length === 0) {
      throw new CloudError(ERROR_CODES.INTERNAL, 'Refusing to store an empty access token.');
    }
    return this._withLock(async () => {
      const document = await this._readDocument();
      document.accounts[String(accountId)] = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken || null,
        tokenType: tokens.tokenType || 'Bearer',
        scope: tokens.scope || '',
        expiresAt: Number(tokens.expiresAt) || 0,
        obtainedAt: Date.now()
      };
      document.updatedAt = new Date().toISOString();
      await this._persist(document);
      return true;
    });
  }

  /** Patch only the access token after a refresh, keeping the refresh token. */
  async refresh(accountId, patch) {
    return this._withLock(async () => {
      const document = await this._readDocument();
      const key = String(accountId);
      const existing = document.accounts[key];
      if (!existing) {
        throw new CloudError(ERROR_CODES.AUTH_REQUIRED, 'That account is no longer connected.');
      }
      document.accounts[key] = {
        ...existing,
        accessToken: patch.accessToken || existing.accessToken,
        refreshToken: patch.refreshToken || existing.refreshToken,
        tokenType: patch.tokenType || existing.tokenType,
        scope: patch.scope || existing.scope,
        expiresAt: Number(patch.expiresAt) || existing.expiresAt,
        obtainedAt: Date.now()
      };
      document.updatedAt = new Date().toISOString();
      await this._persist(document);
      return true;
    });
  }

  async delete(accountId) {
    return this._withLock(async () => {
      const document = await this._readDocument();
      if (!document.accounts[String(accountId)]) return false;
      delete document.accounts[String(accountId)];
      document.updatedAt = new Date().toISOString();
      await this._persist(document);
      return true;
    });
  }

  /** Account ids that still have a token bundle. Never returns any token. */
  async ids() {
    const document = await this._readDocument();
    return Object.keys(document.accounts);
  }

  /** Metadata only, for diagnostics and the settings screen. */
  async describe(accountId) {
    const tokens = await this.get(accountId);
    if (!tokens) return { connected: false, hasAccessToken: false, hasRefreshToken: false };
    return {
      connected: true,
      hasAccessToken: Boolean(tokens.accessToken),
      hasRefreshToken: Boolean(tokens.refreshToken),
      expiresAt: tokens.expiresAt,
      expired: tokens.expiresAt > 0 && tokens.expiresAt <= Date.now(),
      scope: tokens.scope,
      obtainedAt: tokens.obtainedAt
    };
  }

  /** Remove every token. Used by "Disconnect all", never by sync. */
  async clear() {
    return this._withLock(async () => {
      await this._persist(emptyVault());
      return true;
    });
  }

  /**
   * Re-encrypt every record. A no-op today, but the intent is explicit: a
   * future key rotation has one entry point instead of a migration script.
   */
  async rewrap() {
    return this._withLock(async () => {
      const document = await this._readDocument();
      await this._persist(document);
      return true;
    });
  }
}

/** Build a vault rooted at `userData/cloud`. */
function createVault({ userData, cipher, log } = {}) {
  if (!userData) throw new CloudError(ERROR_CODES.INTERNAL, 'createVault needs userData.');
  return new CredentialVault({ dir: path.join(userData, 'cloud'), cipher, log });
}

module.exports = { CredentialVault, createVault, defaultCipher, VAULT_VERSION };
