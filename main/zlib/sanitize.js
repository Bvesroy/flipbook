/* ============================================================================
   Z-Library: the boundary between third-party data and this app.

   Everything below this file is either a string from a Z-Library response, a
   value typed into a settings field, or a URL that response asked us to open.
   None of it is trusted:

     - a book id is digits, an item hash is lowercase hex, an extension is one
       of the formats the reader may actually open;
     - a mirror is an https origin with no credentials, no path and no IP
       literal, and a redirect that points at the loopback interface, a LAN
       range, a link-local address or a `.local` name is refused rather than
       fetched (the account cookie travels with the request, so a spoofed
       destination is a credential leak, not just a funny URL);
     - text has markup and control characters removed before it reaches a row.

   The shared cleaners live in `main/annas/sanitize.js` and are re-exported
   rather than copied: one definition of "a filesystem-safe title" is better
   than two that drift.
   ========================================================================== */

const {
  cleanText,
  safeInt,
  safeYear,
  safeFormat,
  isReadableFormat,
  extensionFor,
  KNOWN_FORMATS,
  READABLE_FORMATS
} = require('../annas/sanitize');

/** A Z-Library item id. The catalogue's ids are decimal and nothing else. */
function safeBookId(value) {
  const text = String(value == null ? '' : value).trim();
  if (!/^\d{1,20}$/.test(text)) return null;
  return text;
}

/** The short hash that names one file of one book. Lowercase hex, 5–40 chars. */
function safeHash(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  if (!/^[a-f0-9]{5,40}$/.test(text)) return null;
  return text;
}

/** A language code Z-Library uses in its filters ("english", "german", …). */
function safeLanguage(value) {
  const text = String(value == null ? '' : value).trim().toLowerCase();
  if (!text) return null;
  if (!/^[a-z][a-z -]{1,24}$/.test(text)) return null;
  return text;
}

function isBlockedIpv4(a, b) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

/** True for addresses a request carrying a credential must never be sent to. */
function isBlockedHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '::1' || host === '::' || host === '0.0.0.0' || /^(?:0+:){7}0*[01]$/.test(host)) return true;

  // IPv4-mapped IPv6 addresses (::ffff:127.0.0.1, ::ffff:7f00:1, 0:0:0:0:0:ffff:...)
  const mappedV4 = /^(?:::ffff:|(?:0+:){5}ffff:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(host);
  if (mappedV4) {
    return isBlockedIpv4(Number(mappedV4[1]), Number(mappedV4[2]));
  }
  const mappedHex = /^(?:::ffff:|(?:0+:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    return isBlockedIpv4((hi >> 8) & 0xff, hi & 0xff);
  }
  if (/^(?:::ffff:|(?:0+:){5}ffff:)/i.test(host)) return true;

  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10).
  const flat = host.replace(/:/g, '');
  if (/^(fc|fd)/i.test(flat) || /^fe[89ab]/i.test(flat)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    return isBlockedIpv4(Number(v4[1]), Number(v4[2]));
  }
  return false;
}

/**
 * A mirror the app may talk to.
 *
 * The value is an origin: scheme plus host, no path, no query, no credentials.
 * Personal Z-Library domains are ordinary subdomains of a shared host, so they
 * cannot be enumerated ahead of time — the reader configures their own, and
 * `custom: true` tells the UI to say so rather than pretend it is an official
 * mirror. Anything that is not a public https host is rejected.
 */
function safeDomain(value, { official = [] } = {}) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  // A mirror is an origin. A path or a query in the field means the reader
  // pasted a record URL, and using its host while ignoring the rest would look
  // like it worked while silently dropping what they meant.
  if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname !== '') return null;
  if (parsed.search || parsed.hash) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host.length > 253) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  if (!host.includes('.')) return null;
  if (isBlockedHost(host)) return null;
  if (/^\d+$/.test(host.split('.').pop())) return null; // bare IPv4 literal
  if (/^-|-$/.test(host) || host.includes('..')) return null;
  const origin = `https://${host}`;
  const isOfficial = official.some((entry) => entry === host);
  return { origin, host, custom: !isOfficial };
}

/**
 * An https URL a book's cover may be fetched from.
 * Covers are loaded by the main process so the renderer never talks to a
 * third-party image host; a non-https or private address is simply dropped and
 * the card falls back to a placeholder.
 */
function safeCoverUrl(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
  } catch (_) {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (isBlockedHost(parsed.hostname)) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

/** A filename hinted by a Content-Disposition header, reduced to something safe. */
function safeFilenameHint(value, max = 120) {
  const base = String(value == null ? '' : value)
    .split(/[\\/]/)
    .pop()
    .replace(/[^A-Za-z0-9._ -]+/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, max);
  return base || null;
}

/** A filesystem stem for an acquisition: `<id>-<slug>`, never empty. */
function safeStem(title, id, max = 80) {
  const base = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  const fallback = safeBookId(id) || 'book';
  return base ? `${fallback}-${base}` : fallback;
}

/**
 * Sanitize a server-supplied filename: strip path traversal, control/bidi
 * characters, OS-unsafe characters, and trailing Z-Library branding suffixes.
 */
function sanitizeFilename(value, max = 160) {
  let name = String(value == null ? '' : value)
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '';
  // Strip ASCII control chars (0x00-0x1f, 0x7f) and Unicode bidi overrides.
  name = name.replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  name = name.replace(/[<>:"|?*]+/g, '_').replace(/^\.+/, '').trim();
  if (!name || name === '.' || name === '..') return 'download';

  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0 && dot < name.length - 1;
  let base = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';

  // Strip trailing " (z-library.sk, ...)" or " (z-lib...)" branding.
  const idx = base.lastIndexOf(' (');
  if (idx >= 0) {
    const tail = base.slice(idx + 2);
    if (tail.endsWith(')') && /z-lib|1lib|zlib/i.test(tail)) {
      base = base.slice(0, idx).trim();
    }
  }
  base = base.replace(/[. ]+$/, '');
  if (!base || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(base)) {
    base = base ? `_${base}` : 'download';
  }
  const combined = `${base}${ext}`.slice(0, max).trim();
  return combined || 'download';
}

module.exports = {
  cleanText,
  safeInt,
  safeYear,
  safeFormat,
  isReadableFormat,
  extensionFor,
  safeBookId,
  safeHash,
  safeLanguage,
  safeDomain,
  safeCoverUrl,
  safeFilenameHint,
  safeStem,
  sanitizeFilename,
  isBlockedHost,
  KNOWN_FORMATS,
  READABLE_FORMATS
};