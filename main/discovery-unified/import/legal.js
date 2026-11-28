'use strict';

/**
 * Legal gate for direct imports (INTERFACE.md §9).
 *
 * The only two ways a download is permitted:
 *   1. the connector asserts `availability === 'open_access'`, or
 *   2. the caller has explicitly configured an authorized credential for THIS
 *      document (source / DOI / ISBN / fingerprint match).
 *
 * Everything else yields a legal preview or source link and `allowed:false`.
 * This module never fetches a URL, never guesses rights from a filename, and
 * never attempts to defeat a paywall, a login challenge or DRM. Credentials
 * found in config are only returned as `credentialHeaders` for the INJECTED
 * http client; they are never placed in a rationale, a license note or a result.
 *
 * Pure CommonJS, zero dependencies, no Electron APIs.
 */

/** Stable machine reasons. `rationale` is the always-present human sentence. */
const REASONS = Object.freeze({
  OPEN_ACCESS: 'open_access',
  AUTHORIZED: 'authorized_credential',
  RESTRICTED: 'restricted',
  LICENSED: 'licensed',
  PREVIEW: 'preview',
  UNKNOWN: 'unknown_rights',
  DRM: 'drm_protected',
  NO_URL: 'no_legal_download_url',
  INVALID: 'invalid_document'
});

/** Explicit rationale strings — no silent refusals and no silent approvals. */
const RATIONALE = Object.freeze({
  OPEN_ACCESS: "Open access: the connector asserts availability 'open_access'; download is permitted from the URL it supplied.",
  OPEN_ACCESS_FLAG: "The document claims openAccess but does not assert availability 'open_access'; download refused until the connector states the rights explicitly.",
  AUTHORIZED: "Authorized credential configured for this resource; the provider's normal authenticated access is used. No paywall or DRM bypass was attempted.",
  AUTHORIZED_NO_RULE: "A credential was supplied but none is scoped to this document; download refused rather than trying keys speculatively.",
  RESTRICTED: "Restricted: availability is 'restricted' and no authorized credential is configured for this document. Download refused; use the legal preview or source link.",
  LICENSED: "Licensed: availability is 'licensed' and no authorized credential is configured for this document. Download refused; use the legal preview or source link.",
  PREVIEW: "Preview only: availability is 'preview'. Download refused; use the preview or source link.",
  UNKNOWN: "Unknown rights: availability is 'unknown'. Download refused until a connector asserts open access or an authorized credential is configured.",
  DRM: "DRM-protected resource: download refused. Access it through the provider's own reader with your account.",
  NO_URL: "No legal download URL was supplied by the connector; only a preview or source link can be offered.",
  INVALID: "The value is not a document object; no rights can be established so nothing may be downloaded."
});

/** @param {unknown} value @returns {boolean} */
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** @param {unknown} value @returns {string} DOI without a resolver prefix, lowercase. */
function normalizeDoi(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim().toLowerCase();
}

/** @param {unknown} value @returns {string} ISBN digits (and trailing X), uppercase. */
function normalizeIsbn(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[^0-9Xx]/g, '').toUpperCase();
}

/**
 * Only http(s) URLs are ever offered as links or download targets. A `file:`,
 * `javascript:` or protocol-relative string is not a legal web link here.
 * @param {unknown} value @returns {string|null}
 */
function safeHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null;
    return url.toString();
  } catch (_) {
    return null;
  }
}

/** @param {object} doc @returns {boolean} explicit DRM markers only, no guessing. */
function isDrmProtected(doc) {
  if (doc.drm === true || doc.encrypted === true) return true;
  if (doc.identifiers && isPlainObject(doc.identifiers) && doc.identifiers.drm) return true;
  const rights = `${typeof doc.rights === 'string' ? doc.rights : ''} ${typeof doc.license === 'string' ? doc.license : ''}`;
  return /\bdrm\b|digital restrictions|copy-protection/i.test(rights);
}

/** @param {unknown} value @returns {Array<object|string>} */
function authorizationRules(config) {
  const c = isPlainObject(config) ? config : {};
  const rules = [];
  for (const key of ['authorizedAccess', 'authorizedCredentials']) {
    if (Array.isArray(c[key])) rules.push(...c[key]);
    else if (isPlainObject(c[key])) rules.push(c[key]);
  }
  if (Array.isArray(c.authorizedSources)) rules.push(...c.authorizedSources);
  return rules;
}

/**
 * Match a credential ONLY when a rule names this document. No wildcard and no
 * "try every key" behaviour: speculative credentials are an auth bypass.
 * @returns {{matched:boolean, label:string|null, headers:object|null}}
 */
function matchAuthorization(doc, config) {
  const doi = normalizeDoi(doc.doi);
  const isbn = normalizeIsbn(doc.isbn);
  for (const raw of authorizationRules(config)) {
    const rule = typeof raw === 'string' ? { source: raw } : (isPlainObject(raw) ? raw : null);
    if (!rule) continue;
    const checks = [];
    if (typeof rule.source === 'string') checks.push(rule.source === doc.source);
    if (typeof rule.id === 'string') checks.push(rule.id === doc.id);
    if (typeof rule.doi === 'string') checks.push(normalizeDoi(rule.doi) !== '' && normalizeDoi(rule.doi) === doi);
    if (typeof rule.isbn === 'string') checks.push(normalizeIsbn(rule.isbn) !== '' && normalizeIsbn(rule.isbn) === isbn);
    if (typeof rule.fingerprint === 'string') checks.push(rule.fingerprint === doc.fingerprint);
    if (checks.length === 0 || checks.indexOf(true) === -1) continue;

    /** @type {object} */
    const headers = {};
    if (isPlainObject(rule.headers)) {
      for (const key of Object.keys(rule.headers)) {
        if (typeof rule.headers[key] === 'string' || typeof rule.headers[key] === 'number') {
          headers[key] = String(rule.headers[key]);
        }
      }
    } else if (typeof rule.credential === 'string' && rule.credential) {
      headers.Authorization = `Bearer ${rule.credential}`;
    }
    const label = typeof rule.label === 'string' && rule.label
      ? rule.label
      : (typeof rule.source === 'string' ? rule.source : 'configured credential');
    return { matched: true, label, headers: Object.keys(headers).length ? headers : null };
  }
  return { matched: false, label: null, headers: null };
}

/**
 * Decide whether a document may be downloaded. Never throws.
 *
 * @param {unknown} document - UnifiedDocument-shaped object
 * @param {object} [config] - caller config (only authorization rules are read)
 * @returns {{ok:boolean, allowed:boolean, reason:string, rationale:string,
 *            legalLink:string|null, downloadUrl:string|null,
 *            credentialHeaders:object|null, licenseNote:string, license:string|null}}
 */
function checkLegalAccess(document, config) {
  const invalid = () => {
    const decision = {
      ok: false, allowed: false, reason: REASONS.INVALID, rationale: RATIONALE.INVALID,
      legalLink: null, downloadUrl: null, credentialHeaders: null, license: null, licenseNote: ''
    };
    decision.licenseNote = licenseNoteFor(document, decision);
    return decision;
  };
  if (!isPlainObject(document)) return invalid();

  const doc = document;
  const sourceUrl = safeHttpUrl(doc.sourceUrl) || safeHttpUrl(doc.url);
  const previewUrl = safeHttpUrl(doc.previewUrl);
  const legalLink = previewUrl || sourceUrl;
  const license = typeof doc.license === 'string' && doc.license ? doc.license : null;

  /** @param {string} reason @param {string} rationale @param {object|null} [headers] */
  const deny = (reason, rationale, headers = null) => {
    const decision = {
      ok: false, allowed: false, reason, rationale, legalLink,
      downloadUrl: null, credentialHeaders: headers, license, licenseNote: ''
    };
    decision.licenseNote = licenseNoteFor(doc, decision);
    return decision;
  };

  if (isDrmProtected(doc)) return deny(REASONS.DRM, RATIONALE.DRM);

  const auth = matchAuthorization(doc, config);
  const openAccess = doc.availability === 'open_access';
  if (!openAccess && !auth.matched) {
    if (doc.availability === 'restricted') return deny(REASONS.RESTRICTED, RATIONALE.RESTRICTED);
    if (doc.availability === 'licensed') return deny(REASONS.LICENSED, RATIONALE.LICENSED);
    if (doc.availability === 'preview') return deny(REASONS.PREVIEW, RATIONALE.PREVIEW);
    return deny(REASONS.UNKNOWN, doc.openAccess === true ? RATIONALE.OPEN_ACCESS_FLAG : RATIONALE.UNKNOWN);
  }

  const downloadUrl = safeHttpUrl(doc.downloadUrl) || (openAccess ? safeHttpUrl(doc.url) : null);
  if (!downloadUrl) return deny(REASONS.NO_URL, RATIONALE.NO_URL, auth.headers);

  const allowed = openAccess || auth.matched;
  const reason = openAccess ? REASONS.OPEN_ACCESS : REASONS.AUTHORIZED;
  const rationale = openAccess ? RATIONALE.OPEN_ACCESS : RATIONALE.AUTHORIZED;
  const decision = {
    ok: allowed, allowed, reason, rationale, legalLink, downloadUrl,
    credentialHeaders: auth.matched ? auth.headers : null, license, licenseNote: ''
  };
  decision.licenseNote = licenseNoteFor(doc, decision);
  return decision;
}

/**
 * Attribution + license note stored with every import, permitted or refused.
 * Includes the fields §9 requires to be saved: source URL, DOI, authors,
 * publication, cover and citation are assembled by the service; this function
 * owns the human-readable rights sentence only.
 * @param {unknown} document @param {object} [decision]
 * @returns {string}
 */
function licenseNoteFor(document, decision) {
  const doc = isPlainObject(document) ? document : {};
  const parts = [];
  const name = typeof doc.sourceName === 'string' && doc.sourceName ? doc.sourceName : doc.source;
  if (typeof name === 'string' && name) parts.push(`Source: ${name}.`);
  const url = safeHttpUrl(doc.sourceUrl) || safeHttpUrl(doc.url);
  if (url) parts.push(`Landing page: ${url}.`);
  const doi = normalizeDoi(doc.doi);
  if (doi) parts.push(`DOI: ${doi}.`);
  parts.push(`License: ${decision && decision.license ? decision.license : 'not stated in metadata'}.`);
  if (typeof doc.rights === 'string' && doc.rights) parts.push(`Rights: ${doc.rights}.`);
  if (isPlainObject(doc.provenance) && typeof doc.provenance.licenseNote === 'string' && doc.provenance.licenseNote) {
    parts.push(`Provider note: ${doc.provenance.licenseNote}.`);
  }
  if (decision && decision.allowed) {
    parts.push(decision.reason === REASONS.AUTHORIZED
      ? 'Downloaded under a configured authorized credential; provider terms still apply.'
      : 'Downloaded from a connector-asserted open-access URL; attribution and license retained.');
  } else if (decision) {
    parts.push(`No file downloaded. ${decision.rationale}`);
  }
  return parts.join(' ');
}

module.exports = {
  checkLegalAccess,
  licenseNoteFor,
  matchAuthorization,
  isDrmProtected,
  normalizeDoi,
  normalizeIsbn,
  safeHttpUrl,
  REASONS,
  RATIONALE
};
