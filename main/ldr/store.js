/* ============================================================================
   LDR collection store.

   One named collection is one JSON file under `dir`: `<safe-name>.json`.
   Writes are atomic — write a temp file in the same directory, fsync it, then
   rename over the target — so a crash mid-save leaves the previous value
   intact. The design follows main/journal/store.js but adds an fsync barrier
   and a hard size cap, because LDR collections (runs, analytics, digests) are
   written by background work and must never fill the disk unchecked.

   Nothing here imports Electron, touches the DOM or opens a socket. The fs and
   path modules are injected so the store is testable against a temp directory.
   ========================================================================== */

'use strict';

const defaultFs = require('node:fs');
const defaultPath = require('node:path');
const crypto = require('node:crypto');

/** Maximum serialised size of a single collection, in bytes (5 MiB). */
const MAX_COLLECTION_BYTES = 5 * 1024 * 1024;
const SAFE_NAME = /^[a-z0-9_-]+$/;
const UNSAFE_CHARS = /[^a-z0-9_-]+/g;
const EDGE_CHARS = /^[_-]+|[_-]+$/g;
const MAX_NAME_LENGTH = 120;

function invalid(message) {
  return Object.assign(new Error(message), { code: 'invalid' });
}

/**
 * Map a collection name onto a safe file basename.
 *
 * Ordinary names are normalised: lowercase, every character outside
 * `[a-z0-9_-]` becomes `_`. Names that could escape the directory (path
 * separators, `..`, null bytes, absolute or drive-qualified paths) are
 * rejected outright rather than silently redirected — a traversal attempt is
 * a programming error and should be visible to the caller.
 */
function sanitizeName(raw, pathModule = defaultPath) {
  const name = String(raw == null ? '' : raw);
  if (
    !name ||
    name.includes('\0') ||
    name.includes('/') ||
    name.includes('\\') ||
    name === '.' ||
    name === '..' ||
    name.includes('..') ||
    pathModule.isAbsolute(name) ||
    /^[a-zA-Z]:/.test(name)
  ) {
    throw invalid(`Invalid LDR collection name: ${JSON.stringify(name)}`);
  }
  const safe = name
    .toLowerCase()
    .replace(UNSAFE_CHARS, '_')
    .replace(EDGE_CHARS, '')
    .slice(0, MAX_NAME_LENGTH)
    .replace(EDGE_CHARS, '');
  if (!safe) throw invalid(`Invalid LDR collection name: ${JSON.stringify(name)}`);
  return safe;
}

/** Write every byte of a buffer to a descriptor (writeSync may write short). */
function writeAllSync(fd, buffer, fsModule) {
  let offset = 0;
  while (offset < buffer.length) {
    const written = fsModule.writeSync(fd, buffer, offset, buffer.length - offset, offset);
    offset += Number.isFinite(written) && written > 0 ? written : buffer.length - offset;
  }
}

/** Temp + fsync + rename. On any failure the temp file is removed. */
function writeAtomic(file, payload, { fsModule, pathModule }) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fsModule.openSync(tmp, 'wx', 0o600);
    writeAllSync(fd, Buffer.from(payload, 'utf8'), fsModule);
    fsModule.fsyncSync(fd);
    fsModule.closeSync(fd);
    fd = undefined;
    fsModule.renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) {
      try { fsModule.closeSync(fd); } catch (_) { /* descriptor is already gone */ }
    }
    try { fsModule.unlinkSync(tmp); } catch (_) { /* never created */ }
    throw error;
  }
  // Durability of the rename itself. Directory fsync is unsupported on some
  // platforms and on in-memory fs mocks, so it is strictly best-effort.
  try {
    const dirFd = fsModule.openSync(pathModule.dirname(file), 'r');
    try { fsModule.fsyncSync(dirFd); } finally { fsModule.closeSync(dirFd); }
  } catch (_) { /* not available — the data rename still succeeded */ }
}

/**
 * Create a collection store rooted at `dir`.
 *
 * @param {object} options
 * @param {string} options.dir                       directory for the JSON files
 * @param {object} [options.fsModule]                node:fs (or a compatible mock)
 * @param {object} [options.pathModule]              node:path
 * @param {function} [options.now]                   ISO timestamp source
 */
function createLdrStore({
  dir,
  fsModule = defaultFs,
  pathModule = defaultPath,
  now = () => new Date().toISOString()
} = {}) {
  if (!dir) throw invalid('createLdrStore needs a directory');
  const root = pathModule.resolve(String(dir));

  // safe basename -> { name, bytes, updatedAt }. Populated by write() and used
  // by status() so an injected `now` is observable; stat() is the fallback for
  // collections written by an earlier process.
  const meta = new Map();

  function ensure() {
    fsModule.mkdirSync(root, { recursive: true });
    return root;
  }

  function fileFor(name) {
    const safe = sanitizeName(name, pathModule);
    return { safe, file: pathModule.join(root, `${safe}.json`) };
  }

  /** Read a collection. Missing, corrupt and oversized files all yield `fallback`. */
  function read(name, fallback) {
    let file;
    try {
      file = fileFor(name).file;
    } catch (_) {
      return fallback;
    }
    try {
      const raw = fsModule.readFileSync(file);
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      if (Buffer.byteLength(text, 'utf8') > MAX_COLLECTION_BYTES) return fallback;
      return JSON.parse(text);
    } catch (_) {
      return fallback;
    }
  }

  /** Atomically persist a collection and return the value that was written. */
  function write(name, value) {
    const { safe, file } = fileFor(name);
    const serialisable = value === undefined ? null : value;
    const payload = JSON.stringify(serialisable, null, 2);
    if (payload === undefined) throw invalid('LDR collection value is not serialisable');
    const bytes = Buffer.byteLength(payload, 'utf8');
    if (bytes > MAX_COLLECTION_BYTES) {
      throw invalid(`LDR collection ${JSON.stringify(String(name))} exceeds the 5 MB limit (${bytes} bytes)`);
    }
    ensure();
    writeAtomic(file, payload, { fsModule, pathModule });
    meta.set(safe, { name: String(name), bytes, updatedAt: now() });
    return value;
  }

  /** Delete a collection. Returns whether a file was actually removed. */
  function remove(name) {
    const { safe, file } = fileFor(name);
    let existed = false;
    try {
      fsModule.unlinkSync(file);
      existed = true;
    } catch (_) {
      existed = false;
    }
    meta.delete(safe);
    return existed;
  }

  /** Names of all persisted collections, sorted. */
  function list() {
    let entries = [];
    try {
      entries = fsModule.readdirSync(root) || [];
    } catch (_) {
      entries = [];
    }
    const names = new Set();
    for (const entry of entries) {
      const base = typeof entry === 'string' ? entry : entry && entry.name;
      if (typeof base !== 'string' || !base.endsWith('.json')) continue;
      const safe = base.slice(0, -'.json'.length);
      if (!SAFE_NAME.test(safe)) continue;
      const remembered = meta.get(safe);
      names.add(remembered ? remembered.name : safe);
    }
    for (const remembered of meta.values()) names.add(remembered.name);
    return Array.from(names).sort((a, b) => String(a).localeCompare(String(b)));
  }

  /** Directory, per-collection byte counts/timestamps, and the total. */
  function status() {
    const collections = [];
    let total = 0;
    for (const name of list()) {
      let safe;
      let file;
      try {
        ({ safe, file } = fileFor(name));
      } catch (_) {
        continue;
      }
      const remembered = meta.get(safe);
      // A write in this process owns the metadata: the injected `now` must not
      // be overwritten by the filesystem clock. stat() is the fallback for
      // collections loaded from disk in an earlier process.
      let bytes = remembered ? remembered.bytes : null;
      let updatedAt = remembered ? remembered.updatedAt : null;
      try {
        const stat = fsModule.statSync(file);
        if (bytes === null && stat && Number.isFinite(stat.size)) bytes = stat.size;
        if (!updatedAt && stat && stat.mtime) {
          updatedAt = stat.mtime instanceof Date ? stat.mtime.toISOString() : String(stat.mtime);
        }
      } catch (_) { /* mock or a file removed since list() */ }
      bytes = Number.isFinite(bytes) ? bytes : 0;
      total += bytes;
      collections.push({ name, bytes, updatedAt: updatedAt || now() });
    }
    return { dir: root, collections, bytes: total };
  }

  return { dir: root, read, write, remove, status, list };
}

module.exports = {
  createLdrStore,
  sanitizeName,
  MAX_COLLECTION_BYTES,
  MAX_BYTES: MAX_COLLECTION_BYTES
};
