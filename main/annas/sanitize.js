/* ============================================================================
   Anna's Archive: untrusted-input hygiene.

   Everything Anna's Archive returns is user-submitted data from a host neither
   we nor the reader controls: titles, author names, cover image URLs, mirror
   names. It reaches a Chromium renderer. So it is treated as an attack surface,
   not as content:

     - text is length-capped and stripped of control characters, so a hostile
       record cannot wedge the layout or smuggle in line separators;
     - URLs are parsed and required to be http(s), which is what stops
       `javascript:` and `data:` from ever becoming an image source or a link;
     - formats are reduced to a small allowlist, because a format string is used
       both as a file extension and as a badge label.

   The renderer never builds DOM from these strings with innerHTML; this module
   is the second layer, not the only one.
   ========================================================================== */

/** Formats Flipbook recognises. Anything else is reported but not downloadable. */
const KNOWN_FORMATS = new Set([
  'pdf', 'epub', 'mobi', 'azw', 'azw3', 'azw4', 'djvu', 'djv', 'fb2', 'cbz',
  'cbr', 'cb7', 'cbt', 'txt', 'rtf', 'doc', 'docx', 'odt', 'html', 'htm',
  'lit', 'pdb', 'chm', 'zip', 'rar'
]);

/** Formats the library can register as a readable book. */
const READABLE_FORMATS = new Set(['pdf', 'epub']);

/** Strip control characters that have no place in a title or a name. */
function stripControl(value) {
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** Normalise whitespace only: a legit title may contain punctuation and CJK. */
function collapse(value) {
  return stripControl(value).replace(/\s+/g, ' ').trim();
}

/**
 * Clean one untrusted string.
 * Returns '' for anything that is not a string, so a missing field is a missing
 * field rather than the literal text "undefined".
 */
function cleanText(value, max = 300) {
  if (value == null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = collapse(value);
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Accept only absolute http(s) URLs. Anything else becomes null.
 * `allowHosts` (a Set of hostnames) narrows it further when the caller knows
 * which host is legitimate — a download URL, for instance, must be the mirror.
 */
function safeUrl(value, { allowHosts = null, max = 2048 } = {}) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > max) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  // Credentials in a URL are never legitimate here and would leak into logs.
  if (parsed.username || parsed.password) return null;
  if (allowHosts && allowHosts.size && !allowHosts.has(parsed.hostname)) return null;
  return parsed.toString();
}

/** A 32-hex MD5, lowercased. The only identifier that reaches a download call. */
function safeMd5(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  return /^[a-f0-9]{32}$/.test(text) ? text : null;
}

/** A file format token, lowercased, allowlisted. */
function safeFormat(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase().replace(/^\./, '');
  if (!text || text.length > 8) return null;
  if (!/^[a-z0-9]+$/.test(text)) return null;
  return KNOWN_FORMATS.has(text) ? text : null;
}

/** A mirror TLD: two or more letters, no dots, no slashes. */
function safeTld(value) {
  const text = String(value == null ? '' : value).trim().replace(/^\.+/, '').toLowerCase();
  return /^[a-z]{2,12}$/.test(text) ? text : null;
}

/**
 * A positive integer out of a value that may be a string, a float or garbage.
 * Used for download counts and file sizes, where NaN must never reach the UI.
 */
function safeInt(value, { max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === 'number' ? value : parseInt(String(value == null ? '' : value).replace(/[^0-9]/g, ''), 10);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(Math.trunc(n), max);
}

/** A 4-digit year between 1000 and next year. */
function safeYear(value) {
  const n = safeInt(value);
  if (n == null) return null;
  const next = new Date().getFullYear() + 1;
  return n >= 1000 && n <= next ? n : null;
}

/** True when the format is one the reader can open from the library. */
function isReadableFormat(value) {
  const format = safeFormat(value);
  return !!format && READABLE_FORMATS.has(format);
}

/** The extension a downloaded file gets. Falls back to `.bin` for safety. */
function extensionFor(format) {
  const safe = safeFormat(format);
  return safe ? `.${safe}` : '.bin';
}

/**
 * A filesystem-safe stem built from a title and an md5.
 * Never returns an empty string, never returns a path separator, and never
 * starts with a dot (which would make the file hidden and invisible in Finder).
 */
function safeFileStem(title, md5, max = 80) {
  const base = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  const hash = safeMd5(md5) || 'unknown';
  return base ? `${base}-${hash.slice(0, 12)}` : hash;
}

module.exports = {
  KNOWN_FORMATS,
  READABLE_FORMATS,
  cleanText,
  safeUrl,
  safeMd5,
  safeFormat,
  safeTld,
  safeInt,
  safeYear,
  isReadableFormat,
  extensionFor,
  safeFileStem
};
