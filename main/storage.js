// File-state model: the single authority on where a book's bytes live and
// whether they can be read right now.
//
// Two orthogonal facts describe storage, and they must not be collapsed:
//
//   origin       - where the canonical bytes live, and whether Flipbook owns them
//                  'local'  | managed copy in books/, Flipbook owns it
//                  'linked' | the user's own file, tracked in place
//                  'remote' | on the network; nothing is owned
//
//   availability - a *derived* projection of whether the book can be read
//                  'offline'     | readable from disk, no network needed
//                  'online-only' | readable only by streaming this session
//                  'missing'     | not readable at all
//                  'unknown'     | not probed yet
//
// Availability is never persisted as a truth claim: a file can vanish between
// launches, and a stored 'offline' that is really 'missing' is worse than no
// value. A last-known value may be written for display, and the projection is
// always recomputed before a read is attempted.
//
// This module is deliberately free of Electron and of network code. The caller
// passes booksDir and, for verification, a probe function. That keeps the state
// machine unit-testable without a window.

const fs = require('node:fs');
const path = require('node:path');

const ORIGINS = Object.freeze(['local', 'linked', 'remote']);
const AVAILABILITY = Object.freeze(['offline', 'online-only', 'missing', 'unknown']);
const OFFLINE_STATES = Object.freeze(['none', 'downloading', 'complete', 'stale']);

// Asset kinds. `original` exists exactly when origin is 'local'; `offline-copy`
// exists exactly when a remote book has been downloaded. They never coexist for
// one book, because a book has one identity and one canonical byte source.
const ASSET_KINDS = Object.freeze(['original', 'offline-copy', 'cover', 'paginated', 'backup', 'annotation-sidecar']);

const EXT_BY_KIND = { original: 'pdf', 'offline-copy': 'pdf', cover: 'png' };

function originOf(row) {
  if (!row) return 'local';
  if (ORIGINS.includes(row.origin)) return row.origin;
  // Rows written before the origin column existed carry only `source`.
  return row.source === 'remote' ? 'remote' : 'local';
}

function offlineStateOf(row) {
  const state = row && row.offline_state;
  return OFFLINE_STATES.includes(state) ? state : 'none';
}

/** Stable, human-debuggable identity for logs, cache keys and dedupe messages. */
function bookKey(row) {
  if (!row) return 'unknown';
  const origin = originOf(row);
  const id = row.id == null ? 'new' : String(row.id);
  if (origin === 'remote') {
    const provider = row.remote_provider || 'web';
    const remoteId = row.remote_id || (row.remote_url ? shortHash(row.remote_url) : 'unknown');
    return `remote:${provider}:${remoteId}`;
  }
  return `${origin}:${id}`;
}

function shortHash(value) {
  let h = 5381;
  const s = String(value);
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** Absolute path for a Flipbook-owned asset. The only place these names are built. */
function managedPath(booksDir, kind, bookId, ext) {
  if (!booksDir) throw new Error('managedPath needs booksDir');
  if (!ASSET_KINDS.includes(kind)) throw new Error(`Unknown asset kind: ${kind}`);
  const suffix = ext || EXT_BY_KIND[kind] || 'bin';
  return path.join(booksDir, `${bookId}.${kind}.${suffix}`);
}

function isInsideBooksDir(filePath, booksDir) {
  if (!filePath || !booksDir) return false;
  const rel = path.relative(path.resolve(booksDir), path.resolve(filePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Cheap, synchronous projection. Reads columns and stats at most one local file.
 * Never touches the network - callers needing network truth use verifyStorage.
 *
 * @returns {{origin:string, availability:string, hasOfflineCopy:boolean,
 *            offlineState:string, readable:boolean, reason:string|null, path:string|null}}
 */
/**
 * A journal is a document the app owns rather than a file it can point at.
 * Everything downstream (open, read, badges, backup) asks storage about it, so
 * the answer lives here instead of in five special cases.
 */
function isVirtual(row) {
  return !!row && row.format === 'journal';
}

function describeStorage(row) {
  const origin = originOf(row);
  const offlineState = offlineStateOf(row);
  const copyPath = row && row.offline_copy_path ? row.offline_copy_path : null;

  // A journal has no file to stat. Probing an empty path would report every
  // journal as missing, which is exactly the kind of lie this module exists to
  // prevent: the pages are in SQLite, so the document is always readable.
  if (isVirtual(row)) {
    const virtual = result(origin, 'offline', false, offlineState, true, null, null);
    virtual.virtual = true;
    virtual.readVia = 'journal';
    return virtual;
  }

  if (origin === 'remote') {
    if (offlineState === 'downloading') {
      return result(origin, 'online-only', false, offlineState, true, null, row.path || null);
    }
    if (copyPath) {
      const probe = probeLocal(copyPath);
      if (probe.ok) return result(origin, 'offline', true, offlineState, true, null, copyPath);
      // The cached copy went missing under us: the book is streamable again,
      // not broken. The next read will notice the copy is gone and re-download.
      return result(origin, 'online-only', false, 'none', true, null, row.path || null);
    }
    if (offlineState === 'none' && !row.path) {
      return result(origin, 'unknown', false, offlineState, false, 'not-probed', null);
    }
    return result(origin, 'online-only', false, offlineState, true, null, row.path || null);
  }

  // local | linked: the book is a file on this machine.
  if (!row || !row.path) {
    return result(origin, 'unknown', false, offlineState, false, 'not-probed', null);
  }
  const probe = probeLocal(row.path);
  if (probe.ok) return result(origin, 'offline', false, offlineState, true, null, row.path);
  return result(origin, 'missing', false, offlineState, false, probe.reason, row.path);
}

function result(origin, availability, hasOfflineCopy, offlineState, readable, reason, readPath) {
  return { origin, availability, hasOfflineCopy, offlineState, readable, reason, path: readPath };
}

/**
 * What the reader must actually open. One path per open, never a hybrid:
 * a book either streams or reads bytes from disk.
 *
 * @returns {{path:string, via:'local'|'offline-copy'|'stream'}|null}
 */
function resolveReadPath(row, description) {
  const desc = description || describeStorage(row);
  if (!desc.readable) return null;
  if (desc.virtual || desc.readVia === 'journal') return { path: null, via: 'journal' };
  if (desc.origin === 'remote') {
    if (desc.availability === 'offline' && desc.path) return { path: desc.path, via: 'offline-copy' };
    return { path: desc.path, via: 'stream' };
  }
  return { path: desc.path, via: 'local' };
}

function probeLocal(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return { ok: false, reason: 'not-a-file' };
    fs.accessSync(filePath, fs.constants.R_OK);
    return { ok: true, size: st.size, mtimeMs: st.mtimeMs, sizeMatches: null };
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { ok: false, reason: 'file-not-found' };
    if (err.code === 'EACCES' || err.code === 'EPERM') return { ok: false, reason: 'permission-denied' };
    return { ok: false, reason: err.code ? err.code.toLowerCase() : 'unreadable' };
  }
}

/**
 * Network-or-disk truth. For remote rows this HEADs the source and compares
 * validators so a changed upstream is reported as stale rather than trusted.
 *
 * `probe` is injected: (url, { signal, timeoutMs }) => Promise<{ ok, status,
 * etag, lastModified, length }>. If no probe is supplied, a remote row is
 * reported on its local facts alone and never given a false 'offline'.
 *
 * @returns {Promise<object>} the same shape as describeStorage, plus `stale`
 */
async function verifyStorage(row, { probe = null, signal = null, timeoutMs = 4000 } = {}) {
  const base = describeStorage(row);
  if (base.origin !== 'remote' || typeof probe !== 'function') {
    return { ...base, stale: false, checkedAt: new Date().toISOString() };
  }

  let remote = null;
  try {
    remote = await probe(row.path, { signal, timeoutMs });
  } catch (err) {
    return { ...base, stale: false, checkedAt: new Date().toISOString(), verifyError: err.message };
  }

  const dead = remote && (remote.status === 404 || remote.status === 410 || remote.ok === false && remote.dead);
  if (dead) {
    return { ...result('remote', 'missing', base.hasOfflineCopy, base.offlineState, false, 'link-dead', base.path),
      stale: false, checkedAt: new Date().toISOString() };
  }

  const validator = (remote && (remote.etag || remote.lastModified)) || null;
  const known = row.offline_validator || null;
  const stale = !!(base.offlineState === 'complete' && validator && known && validator !== known);

  return {
    ...base,
    // A stale copy is still readable offline; it is flagged so the UI can offer
    // an update, not hidden so the user loses access.
    stale,
    checkedAt: new Date().toISOString(),
    remote: remote ? { status: remote.status, length: remote.length, validator } : null
  };
}

/** Library-wide counts for the sidebar and settings. */
function summarise(rows, describe = describeStorage) {
  const out = { offline: 0, 'online-only': 0, missing: 0, unknown: 0, total: 0, bytes: 0 };
  for (const row of rows || []) {
    const d = describe(row);
    out[d.availability] = (out[d.availability] || 0) + 1;
    out.total++;
    if (row.offline_state === 'complete' && row.offline_copy_bytes) out.bytes += row.offline_copy_bytes;
  }
  return out;
}

module.exports = {
  ORIGINS,
  AVAILABILITY,
  OFFLINE_STATES,
  ASSET_KINDS,
  bookKey,
  originOf,
  offlineStateOf,
  isVirtual,
  managedPath,
  isInsideBooksDir,
  describeStorage,
  resolveReadPath,
  verifyStorage,
  summarise
};
