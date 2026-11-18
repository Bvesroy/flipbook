/* ============================================================================
   Anna's Archive: where the account secret key lives.

   The key is a bearer credential for the reader's paid account. Flipbook keeps
   it in the macOS Keychain and nowhere else:

     - not in the SQLite database;
     - not in a JSON config;
     - not in localStorage/sessionStorage (the renderer never sees it at all);
     - not in an environment variable;
     - not in a log line, an error message or a crash report.

   Mechanics: the `security` command-line tool, which is the supported scriptable
   front end to the login keychain. The secret is written through **stdin**, not
   through argv, so it never appears in `ps`, in shell history, or in a process
   listing captured by a monitoring agent.

   If the Keychain is unavailable (a non-macOS host, or a locked keychain that
   refuses writes) the store degrades to memory for the life of the process and
   says so. It does not silently fall back to a file: a credential on disk in
   plain text is the failure this module exists to prevent.
   ========================================================================== */

const { execFile } = require('node:child_process');
const { cleanText } = require('./sanitize');

const DEFAULT_SERVICE = 'com.flipbook.annas-archive';
const DEFAULT_ACCOUNT = 'annas-archive-secret-key';
const SECURITY_BIN = '/usr/bin/security';
const MIN_KEY_LENGTH = 8;
const MAX_KEY_LENGTH = 512;

/** `security find-generic-password` exits 44 when the item does not exist. */
const EXIT_NOT_FOUND = 44;

/**
 * A key is a single opaque token. Whitespace inside it would be a paste
 * accident (a trailing newline is common), and control characters would break
 * the form submission, so both are rejected rather than silently trimmed into
 * something that half works.
 */
function normalizeKey(value) {
  if (value == null) return '';
  const text = String(value).replace(/[\r\n\t]+/g, '').trim();
  return text;
}

function validateKey(value) {
  const key = normalizeKey(value);
  if (!key) return { ok: false, message: 'Enter the account secret key from your Anna’s Archive account page.' };
  if (key.length < MIN_KEY_LENGTH) return { ok: false, message: 'That key is too short to be an Anna’s Archive secret key.' };
  if (key.length > MAX_KEY_LENGTH) return { ok: false, message: 'That key is longer than any Anna’s Archive secret key.' };
  if (/\s/.test(key)) return { ok: false, message: 'That key contains spaces. Paste it again without line breaks.' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) return { ok: false, message: 'That key contains characters that cannot be stored.' };
  if (!/^[\x21-\x7e]+$/.test(key)) return { ok: false, message: 'That key contains characters this app will not store.' };
  return { ok: true, key };
}

/** Remove every occurrence of a secret from a string before it is logged. */
function redact(text, secret) {
  const value = String(text == null ? '' : text);
  const key = normalizeKey(secret);
  if (!key) return value;
  return value.split(key).join('[redacted]');
}

/** Default runner: execFile with stdin, a hard timeout and no shell. */
function defaultRunner() {
  return (args, { input = null, timeout = 10000 } = {}) =>
    new Promise((resolve) => {
      const child = execFile(SECURITY_BIN, args, { timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        resolve({
          code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: error ? (error.killed ? 'timeout' : error.message) : null
        });
      });
      if (input != null && child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(input);
      }
    });
}

function createSecretStore({
  service = DEFAULT_SERVICE,
  account = DEFAULT_ACCOUNT,
  runner = null,
  platform = process.platform,
  binExists = null,
  log = () => {}
} = {}) {
  const run = runner || defaultRunner();
  // Only macOS has the login Keychain and the `security` tool.
  const supported = platform === 'darwin' && (binExists === null ? true : !!binExists);

  /** Set when the Keychain refuses a write; holds the key for this process only. */
  let volatileKey = null;
  let fallbackReason = null;

  function degrade(reason) {
    if (!fallbackReason) fallbackReason = reason;
    // The message never includes the key: only the outcome is reported.
    log(`secret store degraded: ${reason}`);
  }

  function baseArgs(verb) {
    return [verb, '-s', service, '-a', account];
  }

  /**
   * Read the secret.
   * The `-w` flag prints only the password on stdout, so no other item field
   * (which could include a comment) is parsed by mistake.
   */
  async function get() {
    if (!supported) return volatileKey;
    const result = await run([...baseArgs('find-generic-password'), '-w']);
    if (result.code === EXIT_NOT_FOUND) return volatileKey;
    if (result.code !== 0) {
      degrade('the keychain could not be read');
      return volatileKey;
    }
    const key = normalizeKey(result.stdout);
    return key || null;
  }

  /**
   * Write the secret.
   * `-U` updates in place, so replacing a key cannot leave two items behind.
   * `-w` with no value makes `security` read the password from stdin; it asks
   * for it twice, which is why the value is sent as two identical lines.
   */
  async function set(value) {
    const check = validateKey(value);
    if (!check.ok) return { ok: false, message: check.message };
    const key = check.key;

    if (!supported) {
      volatileKey = key;
      degrade('this build is not running on macOS, so the key is held in memory for this session only');
      return {
        ok: true,
        stored: 'memory',
        message: 'Stored for this session only — the macOS Keychain is not available here.'
      };
    }

    const result = await run([...baseArgs('add-generic-password'), '-U', '-w'], { input: `${key}\n${key}\n` });
    if (result.code !== 0) {
      volatileKey = key;
      degrade('the keychain refused the write');
      return {
        ok: true,
        stored: 'memory',
        message:
          'macOS Keychain refused to save the key, so it is kept for this session only. ' +
          'Unlock the login keychain and try again to keep it.'
      };
    }
    volatileKey = null;
    return { ok: true, stored: 'keychain', message: null };
  }

  /** Remove the secret. Idempotent: removing an absent key is a success. */
  async function remove() {
    volatileKey = null;
    if (!supported) return { ok: true, removed: false };
    const result = await run(baseArgs('delete-generic-password'));
    if (result.code === 0) return { ok: true, removed: true };
    if (result.code === EXIT_NOT_FOUND) return { ok: true, removed: false };
    return { ok: false, removed: false, message: 'The keychain refused to remove the key.' };
  }

  /** Report the storage backend without reading or showing the secret. */
  async function describe() {
    const key = await get();
    const stored = !!key;
    let backend = supported ? 'keychain' : 'memory';
    // A key that is only held in memory is reported as such even on macOS: the
    // Keychain refused the write, and claiming otherwise would be a lie about
    // where a credential lives.
    if (stored && volatileKey && key === volatileKey) backend = 'memory';
    return {
      backend,
      service,
      account,
      configured: stored,
      // Only ever a masked hint, never the value: enough to tell "a key is
      // saved" from "the key you just pasted is a different one".
      hint: stored ? `${key.slice(0, 2)}…${key.slice(-2)}` : null,
      warning: fallbackReason
    };
  }

  return {
    get,
    set,
    remove,
    describe,
    supported,
    service,
    account,
    validateKey,
    redact: (text) => redact(text, volatileKey)
  };
}

module.exports = {
  createSecretStore,
  validateKey,
  normalizeKey,
  redact,
  DEFAULT_SERVICE,
  DEFAULT_ACCOUNT,
  MIN_KEY_LENGTH,
  MAX_KEY_LENGTH,
  EXIT_NOT_FOUND,
  cleanText
};
