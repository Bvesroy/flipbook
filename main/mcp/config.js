/**
 * main/mcp/config.js
 *
 * The MCP surface's own settings, kept out of the library database on purpose:
 * a permission change must not be able to fail because a book write holds the
 * SQLite write lock, and revoking access must stay possible while the library
 * is busy.
 *
 * Stored at <userData>/mcp/config.json, written atomically, and re-read on
 * every mutation so two windows cannot leave the file half-updated.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CONFIG_VERSION = 1;

const DEFAULTS = Object.freeze({
  version: CONFIG_VERSION,
  enabled: true,
  transport: {
    // Loopback only. A remote client reaches this through an SSH tunnel or a
    // reverse proxy that terminates TLS; the app never listens on a public
    // address by itself.
    http: { enabled: true, host: '127.0.0.1', port: 7333, allowPortFallback: true },
    stdio: { enabled: true }
  },
  permissions: {
    // 'read-only' | 'read-write' | 'full'. Start closed: an agent that has not
    // been granted anything can inspect the library and nothing else.
    mode: 'read-only',
    grants: {}
  },
  roots: {
    // Extra directories an agent may hand to import_book. The books directory,
    // the downloads directory and the journals directory are always allowed
    // and do not need to be listed here.
    importRoots: [],
    exportRoots: []
  },
  limits: {
    pageSize: 50,
    maxPageSize: 200,
    maxTextBytes: 65536,
    maxImportBytes: 524288000,
    maxBatch: 500
  },
  confirmations: { ttlMs: 120000 },
  log: { maxRows: 5000 }
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const MODES = new Set(['read-only', 'read-write', 'full']);

/**
 * Refuse a mode nobody recognises before it is written.
 *
 * `validate` clamps a hand-edited file back to read-only, which is the right
 * thing to do with a typo on disk. A live change is different: silently
 * reverting it looks like the write failed, so it is an error the caller can
 * see and act on.
 */
function assertPatch(patch) {
  const mode = patch && isPlainObject(patch.permissions) ? patch.permissions.mode : undefined;
  if (mode === undefined) return;
  if (!MODES.has(mode)) {
    const err = new Error(`Unknown permission mode “${mode}”. Use read-only, read-write or full.`);
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
}

/** Deep-merge a stored file over the defaults without inventing keys. */
function merge(base, patch) {
  if (!isPlainObject(patch)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(base[key])) out[key] = merge(base[key], value);
    else if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Clamp anything an operator typed by hand into a usable configuration. */
function validate(config) {
  const out = merge(DEFAULTS, config);
  if (!MODES.has(out.permissions.mode)) out.permissions.mode = 'read-only';
  if (!isPlainObject(out.permissions.grants)) out.permissions.grants = {};
  const grants = {};
  for (const [key, value] of Object.entries(out.permissions.grants)) {
    if (typeof value === 'boolean') grants[key] = value;
  }
  out.permissions.grants = grants;

  const port = Number(out.transport.http.port);
  out.transport.http.port = Number.isFinite(port) && port >= 0 && port <= 65535 ? Math.floor(port) : DEFAULTS.transport.http.port;
  const host = String(out.transport.http.host || '');
  // A configuration mistake must not expose the library on a LAN address.
  out.transport.http.host = ['127.0.0.1', 'localhost', '::1'].includes(host) ? host : '127.0.0.1';
  out.transport.http.enabled = out.transport.http.enabled !== false;
  out.transport.stdio.enabled = out.transport.stdio.enabled !== false;
  out.transport.http.allowPortFallback = out.transport.http.allowPortFallback !== false;

  const int = (value, fallback, min, max) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  };
  out.limits.pageSize = int(out.limits.pageSize, 50, 1, 200);
  out.limits.maxPageSize = int(out.limits.maxPageSize, 200, out.limits.pageSize, 500);
  out.limits.maxTextBytes = int(out.limits.maxTextBytes, 65536, 1024, 4 * 1024 * 1024);
  out.limits.maxImportBytes = int(out.limits.maxImportBytes, 524288000, 1024, 8 * 1024 * 1024 * 1024);
  out.limits.maxBatch = int(out.limits.maxBatch, 500, 1, 5000);
  out.confirmations.ttlMs = int(out.confirmations.ttlMs, 120000, 5000, 1800000);
  out.log.maxRows = int(out.log.maxRows, 5000, 100, 200000);

  out.roots.importRoots = Array.isArray(out.roots.importRoots)
    ? out.roots.importRoots.filter((entry) => typeof entry === 'string' && entry.trim()).map((entry) => path.resolve(entry))
    : [];
  out.roots.exportRoots = Array.isArray(out.roots.exportRoots)
    ? out.roots.exportRoots.filter((entry) => typeof entry === 'string' && entry.trim()).map((entry) => path.resolve(entry))
    : [];
  out.enabled = out.enabled !== false;
  out.version = CONFIG_VERSION;
  return out;
}

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * @param {object} options
 * @param {string} options.userData  directory the config and token live in
 * @param {object} [options.overrides] in-memory overrides (tests, CLI flags)
 * @param {(msg: string) => void} [options.log]
 */
function createConfig({ userData, overrides = null, log = () => {} } = {}) {
  if (!userData) throw new Error('createConfig needs a userData directory');
  const dir = path.join(userData, 'mcp');
  const file = path.join(dir, 'config.json');
  let current = read();

  function read() {
    let stored = null;
    try {
      const raw = fs.readFileSync(file, 'utf8');
      stored = JSON.parse(raw);
    } catch (err) {
      if (err.code !== 'ENOENT') log(`[mcp] config unreadable, using defaults: ${err.message}`);
      stored = null;
    }
    // Precedence: defaults, then the stored file an operator edited, then the
    // in-memory overrides a test or a flag set for this process.
    return validate(merge(merge(DEFAULTS, stored || {}), overrides || {}));
  }

  function get() {
    return current;
  }

  /** Deep patch; returns the validated configuration that was written. */
  function update(patch) {
    assertPatch(patch);
    current = validate(merge(current, patch || {}));
    try {
      writeAtomic(file, current);
    } catch (err) {
      log(`[mcp] could not persist config: ${err.message}`);
    }
    return current;
  }

  function reload() {
    current = read();
    return current;
  }

  return { dir, file, get, update, reload, defaults: () => validate(DEFAULTS) };
}

module.exports = { createConfig, DEFAULTS, CONFIG_VERSION, validate, writeAtomic };
