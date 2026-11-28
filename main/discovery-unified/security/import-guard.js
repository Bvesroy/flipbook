/* ============================================================================
   Import target guard — the last gate before an untrusted document becomes a
   file write in the user's library.

   Three independent checks, all of which must pass:
     1. RIGHTS   — only a connector-confirmed `availability === 'open_access'`
                   document, or a document explicitly named by a caller-
                   supplied scoped authorization rule, may be imported.
                   A bare `openAccess: true` claim is NOT confirmation.
     2. NAME     — the filename is rebuilt from safe characters only: no
                   separators, no `..`, no NUL/control chars, no absolute path,
                   extension limited to an allowlist, length capped.
     3. PATH     — the resolved target must be a single path segment directly
                   inside the resolved target directory (lexical containment);
                   an existing symlink at the target is refused.

   Self-contained: mirrors the semantics of import/legal.js §9 without requiring
   that api-integrator-owned module, so loading the security barrel can never
   fail because a sibling module is still being written. Every fs/path
   dependency is injectable through `fsLike`, keeping it plain-node testable.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');
const nodePath = require('node:path');

const IMPORT_ERROR_CODES = Object.freeze({
  DOCUMENT: 'ERR_INVALID_DOCUMENT',
  RIGHTS: 'ERR_IMPORT_NOT_PERMITTED',
  DRM: 'ERR_DRM_PROTECTED',
  TARGET_DIR: 'ERR_INVALID_TARGET_DIR',
  FILENAME: 'ERR_UNSAFE_FILENAME',
  ESCAPE: 'ERR_PATH_ESCAPE',
  LINK: 'ERR_UNSAFE_LINK'
});

const DEFAULT_MAX_FILENAME = 120;
const ALLOWED_EXTENSIONS = Object.freeze(['pdf', 'epub', 'mobi', 'txt']);

/** Typed failure for assertSafeImportTarget. */
class ImportGuardError extends Error {
  constructor(code, reason, details = null) {
    super(reason || code);
    this.name = 'ImportGuardError';
    this.code = code || IMPORT_ERROR_CODES.DOCUMENT;
    this.reason = reason || this.code;
    this.details = details;
  }

  toJSON() {
    return { name: this.name, code: this.code, reason: this.reason, details: this.details };
  }
}

/** @param {unknown} value @returns {boolean} */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stringField(value, max = 200) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, max);
}

function normalizeDoi(value) {
  return stringField(value).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim().toLowerCase();
}

function normalizeIsbn(value) {
  return stringField(value).replace(/[^0-9Xx]/g, '').toUpperCase();
}

/** Explicit DRM markers only; no guessing from a filename. */
function isDrmProtected(doc) {
  if (doc.drm === true || doc.encrypted === true) return true;
  if (isPlainObject(doc.identifiers) && doc.identifiers.drm) return true;
  const rights = `${stringField(doc.rights)} ${stringField(doc.license)}`;
  return /\bdrm\b|digital restrictions|copy-protection/i.test(rights);
}

/**
 * Authorization rules must come from the CALLER, never from the document —
 * otherwise an untrusted document could authorize its own import. Only a rule
 * naming this exact document (source/id/doi/isbn/fingerprint) matches; there
 * are no wildcards and no speculative "try every key" behaviour.
 */
function authorizationRules(opts) {
  const config = isPlainObject(opts) ? opts : {};
  const rules = [];
  for (const key of ['authorizedAccess', 'authorizedCredentials']) {
    if (Array.isArray(config[key])) rules.push(...config[key]);
    else if (isPlainObject(config[key])) rules.push(config[key]);
  }
  if (Array.isArray(config.authorizedSources)) rules.push(...config.authorizedSources);
  return rules.filter((rule) => isPlainObject(rule) || typeof rule === 'string');
}

function matchAuthorization(doc, opts) {
  const doi = normalizeDoi(doc.doi);
  const isbn = normalizeIsbn(doc.isbn);
  for (const raw of authorizationRules(opts)) {
    const rule = typeof raw === 'string' ? { source: raw } : raw;
    const checks = [];
    if (typeof rule.source === 'string') checks.push(rule.source === doc.source);
    if (typeof rule.id === 'string') checks.push(rule.id === doc.id);
    if (typeof rule.doi === 'string') checks.push(doi !== '' && normalizeDoi(rule.doi) === doi);
    if (typeof rule.isbn === 'string') checks.push(isbn !== '' && normalizeIsbn(rule.isbn) === isbn);
    if (typeof rule.fingerprint === 'string') checks.push(rule.fingerprint === doc.fingerprint);
    if (checks.length === 0 || !checks.includes(true)) continue;
    return { matched: true, reason: 'authorized_credential' };
  }
  return { matched: false, reason: null };
}

/**
 * @returns {{allowed:boolean, reason:string, license:string|null, code:string|null}}
 */
function assessRights(document, opts) {
  const licenseValue = stringField(document && document.license, 200);
  const license = licenseValue || null;
  const fail = (reason, code) => ({ allowed: false, reason, license, code });

  if (!isPlainObject(document)) return fail('invalid_document', IMPORT_ERROR_CODES.DOCUMENT);
  if (isDrmProtected(document)) return fail('drm_protected', IMPORT_ERROR_CODES.DRM);

  // The only unqualified grant: the connector asserted open access explicitly.
  if (document.availability === 'open_access') {
    return { allowed: true, reason: 'open_access', license, code: null };
  }
  // A licensable resource is importable only when a scoped authorization exists.
  if (matchAuthorization(document, opts).matched) {
    return { allowed: true, reason: 'authorized_credential', license, code: null };
  }
  if (document.availability === 'licensed') return fail('licensed', IMPORT_ERROR_CODES.RIGHTS);
  if (document.availability === 'restricted') return fail('restricted', IMPORT_ERROR_CODES.RIGHTS);
  if (document.availability === 'preview') return fail('preview', IMPORT_ERROR_CODES.RIGHTS);
  if (document.openAccess === true) return fail('unconfirmed_open_access', IMPORT_ERROR_CODES.RIGHTS);
  return fail('unknown_rights', IMPORT_ERROR_CODES.RIGHTS);
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function allowedExtension(document, opts) {
  const candidates = [];
  if (document && typeof document.fileFormat === 'string') candidates.push(document.fileFormat);
  if (document && Array.isArray(document.fileFormats)) candidates.push(...document.fileFormats);
  if (document && typeof document.mimeType === 'string') candidates.push(document.mimeType);
  if (document && typeof document.fileName === 'string') {
    const m = /\.([A-Za-z0-9]{1,8})$/.exec(document.fileName);
    if (m) candidates.push(m[1]);
  }
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    let ext = raw.trim().toLowerCase().replace(/^\./, '');
    if (ext.startsWith('application/') || ext.includes('/')) ext = ext.split('/').pop();
    if (ALLOWED_EXTENSIONS.includes(ext)) return ext;
  }
  const forced = opts && typeof opts.extension === 'string' ? opts.extension.toLowerCase().replace(/^\./, '') : '';
  return ALLOWED_EXTENSIONS.includes(forced) ? forced : null;
}

/**
 * Rebuild a single safe path segment. Untrusted metadata is never used as a
 * path verbatim: separators, traversal dots and unknown characters are removed
 * before any filesystem call happens.
 */
function sanitizeFilename(document, opts = {}) {
  const candidates = [
    document && document.fileName,
    document && document.filename,
    document && document.title,
    document && document.id
  ];
  let raw = '';
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      raw = candidate;
      break;
    }
  }

  const maxLength = positiveInt(opts.maxFilenameLength, DEFAULT_MAX_FILENAME);
  let name = raw
    .replace(/\\/g, '/')          // Windows separators are separators too
    .split('/')                   // drop any directory component
    .pop() || '';
  name = stringField(name, maxLength * 2);
  name = name
    .replace(/\.{2,}/g, '.')      // no traversal runs
    .replace(/[^A-Za-z0-9._ -]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength);

  if (!name || name === '.' || name === '..') {
    // Deterministic fallback derived only from bounded identity strings.
    const seed = [document && document.id, document && document.fingerprint, document && document.sourceUrl]
      .map((v) => stringField(v, 200))
      .join('|');
    const digest = crypto.createHash('sha256').update(seed || 'document').digest('hex').slice(0, 12);
    name = `document-${digest}`;
  }

  const ext = allowedExtension(document, opts);
  name = name.replace(/\.[A-Za-z0-9]{1,8}$/, ''); // strip untrusted/duplicate extension
  if (!name) name = 'document';
  return ext ? `${name}.${ext}` : name;
}

/** Pick an injectable path module; accept `fsLike.path` or a path-like `fsLike`. */
function pathModuleFrom(fsLike) {
  if (fsLike && fsLike.path && typeof fsLike.path.resolve === 'function') return fsLike.path;
  if (fsLike && typeof fsLike.resolve === 'function' && typeof fsLike.join === 'function') return fsLike;
  return nodePath;
}

/**
 * Non-throwing form. Returns a normalized descriptor on success and a
 * `{ ok:false, reason, code }` descriptor on any refusal; never writes files.
 */
function checkImportTarget(document, targetDir, fsLike, opts = {}) {
  const rights = assessRights(document, opts);
  if (!rights.allowed) {
    return { ok: false, reason: rights.reason, code: rights.code, license: rights.license };
  }
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    return {
      ok: false, reason: 'invalid_target_dir', code: IMPORT_ERROR_CODES.TARGET_DIR,
      license: rights.license
    };
  }
  if (/[\u0000-\u001f\u007f]/.test(targetDir)) {
    return {
      ok: false, reason: 'control_characters_in_target_dir', code: IMPORT_ERROR_CODES.TARGET_DIR,
      license: rights.license
    };
  }

  const pathModule = pathModuleFrom(fsLike);
  const filename = sanitizeFilename(document, isPlainObject(opts) ? opts : {});
  if (
    !filename ||
    filename.includes('..') ||
    filename.includes('/') ||
    filename.includes('\\') ||
    pathModule.basename(filename) !== filename ||
    pathModule.isAbsolute(filename)
  ) {
    return {
      ok: false, reason: 'unsafe_filename', code: IMPORT_ERROR_CODES.FILENAME,
      license: rights.license
    };
  }

  const base = pathModule.resolve(targetDir);
  const candidate = pathModule.resolve(base, filename);
  const relative = pathModule.relative(base, candidate);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${pathModule.sep}`) ||
    pathModule.isAbsolute(relative) ||
    pathModule.dirname(candidate) !== base
  ) {
    return {
      ok: false, reason: 'path_escape', code: IMPORT_ERROR_CODES.ESCAPE,
      license: rights.license
    };
  }

  // If a stat seam is injected, refuse an existing symlink at the target.
  const statFn = fsLike && typeof fsLike.statSync === 'function'
    ? fsLike.statSync
    : (fsLike && fsLike.fs && typeof fsLike.fs.statSync === 'function' ? fsLike.fs.statSync : null);
  if (statFn) {
    try {
      const stat = statFn(candidate);
      if (stat && typeof stat.isSymbolicLink === 'function' && stat.isSymbolicLink()) {
        return {
          ok: false, reason: 'symlink_target', code: IMPORT_ERROR_CODES.LINK,
          license: rights.license
        };
      }
    } catch (_) {
      // A missing target is expected; it will be created by the caller.
    }
  }

  return {
    ok: true,
    reason: rights.reason,
    code: null,
    license: rights.license,
    filename,
    targetDir: base,
    path: candidate
  };
}

/**
 * Assert that an untrusted document may be written into targetDir.
 * @param {unknown} document
 * @param {string} targetDir
 * @param {object} [fsLike] injectable path/stat seam
 * @param {object} [opts] caller-supplied scoped authorization rules / options
 * @returns {{ok:true,reason:string,license:string|null,filename:string,targetDir:string,path:string}}
 * @throws {ImportGuardError}
 */
function assertSafeImportTarget(document, targetDir, fsLike, opts = {}) {
  const result = checkImportTarget(document, targetDir, fsLike, opts);
  if (!result.ok) throw new ImportGuardError(result.code, result.reason, { license: result.license });
  return result;
}

module.exports = {
  assertSafeImportTarget,
  checkImportTarget,
  assessRights,
  sanitizeFilename,
  isDrmProtected,
  matchAuthorization,
  ImportGuardError,
  IMPORT_ERROR_CODES,
  ALLOWED_EXTENSIONS,
  DEFAULT_MAX_FILENAME
};
