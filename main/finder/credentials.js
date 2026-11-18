/* ============================================================================
   PDF Finder: where API keys and the institutional proxy live.

   Secrets go in the macOS Keychain through the `security` tool and nowhere else:

     - not in the SQLite database (settings there hold only the *name* of a
       credential and whether it is set);
     - not in a JSON file;
     - not in the renderer (the preload bridge reports `has: true`, never a value);
     - not in a log line, an error message or a batch record.

   The secret is written through stdin rather than argv, so it never appears in
   `ps` or in shell history.

   When the Keychain is unavailable — a non-macOS host, a locked keychain that
   refuses writes — the store degrades to memory for the life of the process and
   says so in `available()`. It never falls back to a file: a credential on disk
   in clear text is the failure this module exists to prevent.
   ========================================================================== */

const { execFile } = require('node:child_process');
const { KEYCHAIN_SERVICE } = require('./constants');
const { normalizeHost } = require('./security');

const SECURITY_BIN = '/usr/bin/security';
const EXIT_NOT_FOUND = 44;
const MAX_SECRET_LENGTH = 2048;

/** Credential names this module owns. */
const ACCOUNTS = {
  unpaywallEmail: 'unpaywall-email',
  coreApiKey: 'core-api-key',
  openalexApiKey: 'openalex-api-key',
  semanticscholarApiKey: 'semanticscholar-api-key',
  institutionalProxyUrl: 'institutional-proxy-url'
};

const KNOWN_NAMES = new Set(Object.values(ACCOUNTS));

function runSecurity(args, { input = null } = {}) {
  return new Promise((resolve) => {
    const child = execFile(SECURITY_BIN, args, { timeout: 10000, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const code = typeof error.code === 'number' ? error.code : null;
        resolve({ ok: false, code, stderr: String(stderr || error.message || '') });
        return;
      }
      resolve({ ok: true, stdout: String(stdout || '') });
    });
    if (input != null && child.stdin) {
      child.stdin.end(String(input));
    }
  });
}

/** Trim a value for storage; reject control characters outright. */
function normalizeSecret(value) {
  const text = String(value == null ? '' : value).replace(/[\r\n]+/g, '').trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) return '';
  return text.slice(0, MAX_SECRET_LENGTH);
}

/** A proxy base URL must be http(s) with a host; anything else is not a proxy. */
function validateProxyUrl(value) {
  const text = normalizeSecret(value);
  if (!text) return { ok: true, value: '' };
  try {
    const url = new URL(text);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, message: 'The proxy address must start with http:// or https://.' };
    }
    if (!normalizeHost(url.hostname)) return { ok: false, message: 'The proxy address needs a host name.' };
    return { ok: true, value: text, host: normalizeHost(url.hostname) };
  } catch (_) {
    return { ok: false, message: 'That is not a valid URL.' };
  }
}

/** An email for the Unpaywall/OpenAlex polite pools. */
function validateEmail(value) {
  const text = normalizeSecret(value);
  if (!text) return { ok: true, value: '' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text)) return { ok: false, message: 'That is not a valid email address.' };
  return { ok: true, value: text };
}

/**
 * @param {object} [options]
 * @param {string} [options.service]      - Keychain service name
 * @param {boolean} [options.enabled]     - false in tests: memory only
 */
function createCredentialStore(options = {}) {
  const service = options.service || KEYCHAIN_SERVICE;
  const enabled = options.enabled !== false && process.platform === 'darwin';
  const memory = new Map();
  let keychainOk = enabled;
  let keychainWarning = '';

  function markUnavailable(stderr) {
    keychainOk = false;
    keychainWarning = stderr ? String(stderr).slice(0, 200) : 'The macOS Keychain is not available.';
  }

  async function get(name) {
    if (!KNOWN_NAMES.has(name)) return '';
    if (!keychainOk) return memory.get(name) || '';
    const result = await runSecurity(['find-generic-password', '-s', service, '-a', name, '-w']);
    if (result.ok) return normalizeSecret(result.stdout);
    if (result.code === EXIT_NOT_FOUND) return '';
    // A locked or missing keychain is a real state; report it rather than
    // pretending the credential is absent and asking the reader again.
    markUnavailable(result.stderr);
    return memory.get(name) || '';
  }

  async function set(name, value) {
    if (!KNOWN_NAMES.has(name)) return { ok: false, message: 'Unknown credential.' };
    const secret = normalizeSecret(value);
    if (!secret) return remove(name);
    if (secret.length > MAX_SECRET_LENGTH) return { ok: false, message: 'That value is too long to store.' };
    if (!keychainOk) {
      memory.set(name, secret);
      return { ok: true, stored: 'memory', message: 'Stored for this session only; the Keychain is unavailable.' };
    }
    // -U updates an existing item, so setting a key twice does not fail.
    const result = await runSecurity(
      ['add-generic-password', '-U', '-s', service, '-a', name, '-w'],
      { input: secret }
    );
    if (!result.ok) {
      // Fall back to memory, but say so: a silently dropped credential would
      // look like "the API rejected my key" on the next run.
      memory.set(name, secret);
      markUnavailable(result.stderr);
      return { ok: true, stored: 'memory', message: 'The Keychain refused the write; stored for this session only.' };
    }
    memory.set(name, secret);
    return { ok: true, stored: 'keychain' };
  }

  async function remove(name) {
    if (!KNOWN_NAMES.has(name)) return { ok: false };
    memory.delete(name);
    if (!keychainOk) return { ok: true, removed: true, stored: 'memory' };
    const result = await runSecurity(['delete-generic-password', '-s', service, '-a', name]);
    if (result.ok || result.code === EXIT_NOT_FOUND) return { ok: true, removed: true, stored: 'keychain' };
    return { ok: true, removed: false, message: 'The Keychain refused to delete that item.' };
  }

  /** Which credentials exist, without revealing any value. */
  async function status() {
    const out = {};
    for (const [friendly, account] of Object.entries(ACCOUNTS)) {
      const value = await get(account);
      out[friendly] = { has: Boolean(value), stored: keychainOk ? 'keychain' : 'memory' };
    }
    out.keychain = { available: keychainOk, warning: keychainWarning };
    return out;
  }

  function available() {
    return { available: keychainOk, warning: keychainWarning };
  }

  /** Remove every secret this module owns. Used by "Reset settings". */
  async function clearAll() {
    const results = {};
    for (const account of KNOWN_NAMES) {
      results[account] = await remove(account);
    }
    return results;
  }

  return { get, set, remove, status, available, clearAll, service, ACCOUNTS };
}

module.exports = {
  createCredentialStore,
  ACCOUNTS,
  KNOWN_NAMES,
  validateProxyUrl,
  validateEmail,
  normalizeSecret,
  SECURITY_BIN
};
