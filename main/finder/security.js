/* ============================================================================
   PDF Finder: what the finder is allowed to connect to.

   Every URL that reaches the network passes through this module first, whatever
   produced it — a metadata field, an open-access API response, a landing page
   it extracted a link from, or a redirect hop. The rules are deliberately
   mechanical:

     - http and https only; no credentials embedded in the URL;
     - no loopback, link-local, private, CGNAT or multicast address, so a
       third-party API cannot steer a request at this Mac or its network;
     - DNS is resolved before the request and re-checked, because a hostname
       that looks public can still resolve to 127.0.0.1;
     - every redirect hop is validated again, and a redirect may not downgrade
       https to http;
     - an institutional proxy is the single, explicit exception: its own host
       may be private, because that is what an on-campus proxy is.

   This is the SSRF floor. It is not a content filter: a URL that passes can
   still be paywalled, and the pipeline treats that as data, not as an error.
   ========================================================================== */

const dns = require('node:dns');
const net = require('node:net');

/** Domains whose own host is allowed to be private (proxy base only). */
function normalizeHost(value) {
  return String(value || '').trim().toLowerCase().replace(/\.$/, '');
}

/** True when `host` equals or is a subdomain of one of `domains`. */
function hostMatches(host, domains) {
  const h = normalizeHost(host);
  if (!h) return false;
  for (const domain of domains) {
    const d = normalizeHost(domain);
    if (!d) continue;
    if (h === d || h.endsWith(`.${d}`)) return true;
  }
  return false;
}

/**
 * Parse a URL and reject anything that is not plain http(s) with a hostname and
 * without embedded credentials.
 */
function parseHttpUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch (_) {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  if (url.username || url.password) return null;
  return url;
}

/** Strip the brackets `new URL` keeps around an IPv6 hostname. */
function bareHost(hostname) {
  return normalizeHost(String(hostname || '').replace(/^\[|\]$/g, ''));
}

/**
 * The IPv4 address embedded in an IPv6 transition prefix (`::ffff:a.b.c.d`,
 * NAT64 `64:ff9b::a.b.c.d`), or null when the last two groups are not IPv4.
 */
function embeddedIpv4(raw) {
  const groups = String(raw).split(':').filter(Boolean);
  if (groups.length < 2) return null;
  const high = Number.parseInt(groups[groups.length - 2], 16);
  const low = Number.parseInt(groups[groups.length - 1], 16);
  if (!Number.isInteger(high) || !Number.isInteger(low)) return null;
  if (high < 0 || high > 0xffff || low < 0 || low > 0xffff) return null;
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/** True for IPv4/IPv6 literals in any reserved, private or loopback range. */
function isPrivateAddress(address) {
  const raw = bareHost(address);
  if (!raw) return true;
  if (net.isIPv4(raw)) {
    const parts = raw.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0) return true;                       // "this" network
    if (a === 10) return true;                      // RFC1918
    if (a === 127) return true;                     // loopback
    if (a === 169 && b === 254) return true;        // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true;        // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true;          // benchmarking
    if (a === 198 && b === 51 && c === 100) return true;           // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true;            // TEST-NET-3
    if (a >= 224) return true;                      // multicast + reserved
    return false;
  }
  if (net.isIPv6(raw)) {
    // A NAT64 or v4-mapped address is only as private as the IPv4 it carries.
    // Rejecting the prefix outright would break every subscriber on a NAT64
    // network (carrier Wi-Fi, several mobile ISPs), so unwrap and judge it.
    if (raw.startsWith('::ffff:') || raw.startsWith('64:ff9b::')) {
      const v4 = embeddedIpv4(raw);
      return v4 ? isPrivateAddress(v4) : true;
    }
    if (raw === '::' || raw === '::1') return true;
    if (raw.startsWith('fe8') || raw.startsWith('fe9') || raw.startsWith('fea') || raw.startsWith('feb')) return true; // link-local
    if (raw.startsWith('fc') || raw.startsWith('fd')) return true; // unique local
    return false;
  }
  return true; // not an address literal
}

/**
 * A hostname is only acceptable if it is a real public name: no single-label
 * names (`localhost`, `printer`), no `.local`/`.localhost` mDNS names, and no
 * address literal in a reserved range.
 */
function isPublicHostname(hostname) {
  const host = bareHost(hostname);
  if (!host) return false;
  if (isPrivateAddress(host) && (net.isIPv4(host) || net.isIPv6(host))) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return false;
  if (!host.includes('.') && !net.isIPv6(host)) return false; // single label
  return true;
}

/**
 * The gate every URL must pass.
 *
 * @param {string} raw                     - candidate URL
 * @param {object} [options]
 * @param {string} [options.allowPrivateHost] - exact host allowed to be private
 * @param {boolean} [options.requireHttps]    - reject plain http outright
 * @returns {{ok: true, url: URL} | {ok: false, reason: string}}
 */
function checkUrl(raw, options = {}) {
  const url = parseHttpUrl(raw);
  if (!url) return { ok: false, reason: 'Not an http(s) URL' };
  if (options.requireHttps && url.protocol !== 'https:') {
    return { ok: false, reason: 'Refusing a plain-HTTP destination' };
  }
  const allowHost = normalizeHost(options.allowPrivateHost);
  const host = bareHost(url.hostname);
  if (allowHost && host === allowHost) return { ok: true, url };
  if (!isPublicHostname(url.hostname)) {
    return { ok: false, reason: 'Refusing a local or private destination' };
  }
  return { ok: true, url };
}

/** Convenience wrapper for callers that only need a boolean. */
function isSafeUrl(raw, options = {}) {
  return checkUrl(raw, options).ok;
}

/**
 * Resolve a hostname and reject it when any address is private. Called before
 * each request and again for each redirect hop.
 *
 * A resolver failure is not a security failure: an offline Mac must be able to
 * produce the ordinary network error instead of a security one, so `unknown`
 * hosts are allowed through to the transport, which will fail honestly.
 */
async function checkDns(hostname, options = {}) {
  const host = bareHost(hostname);
  const allowHost = normalizeHost(options.allowPrivateHost);
  if (allowHost && host === allowHost) return { ok: true, addresses: [] };
  if (!host) return { ok: false, reason: 'Missing host' };
  if (net.isIP(host)) {
    return isPrivateAddress(host) ? { ok: false, reason: 'Private address literal' } : { ok: true, addresses: [host] };
  }
  const resolver = options.resolver || dns.promises;
  let records;
  try {
    records = await resolver.lookup(host, { all: true, verbatim: true });
  } catch (err) {
    return { ok: true, addresses: [], unresolved: true };
  }
  if (!Array.isArray(records) || records.length === 0) return { ok: true, addresses: [], unresolved: true };
  for (const record of records) {
    const address = record && record.address ? record.address : record;
    if (isPrivateAddress(address)) {
      return { ok: false, reason: 'Host resolves to a private address' };
    }
  }
  return { ok: true, addresses: records.map((r) => (r && r.address ? r.address : r)) };
}

/** Headers that must not survive a redirect to a different origin. */
const ORIGIN_SCOPED_HEADERS = /^(authorization|proxy-authorization|cookie|referer|origin)$/i;

/**
 * Follow one redirect hop under the security rules.
 * Returns the next URL, or a refusal when the hop is not allowed.
 */
function nextRedirect(currentUrl, location, options = {}) {
  const current = parseHttpUrl(currentUrl);
  if (!current) return { ok: false, reason: 'Invalid current URL' };
  if (!location) return { ok: false, reason: 'Redirect without a Location' };
  let next;
  try {
    next = new URL(String(location), current);
  } catch (_) {
    return { ok: false, reason: 'Malformed redirect target' };
  }
  const checked = checkUrl(next.href, options);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  if (current.protocol === 'https:' && checked.url.protocol !== 'https:') {
    return { ok: false, reason: 'Refusing to downgrade https to http' };
  }
  return { ok: true, url: checked.url };
}

/** Drop credentials when a hop crosses an origin. */
function headersForHop(headers, fromUrl, toUrl) {
  try {
    const from = new URL(fromUrl);
    const to = new URL(toUrl);
    if (from.origin === to.origin) return headers;
  } catch (_) {
    return {};
  }
  const out = {};
  for (const [name, value] of Object.entries(headers || {})) {
    if (ORIGIN_SCOPED_HEADERS.test(name)) continue;
    out[name] = value;
  }
  return out;
}

/**
 * A URL as it may appear in a log line: scheme + host only. Query strings are
 * dropped because signed download URLs carry access tokens.
 */
function redactUrl(raw) {
  try {
    const url = new URL(String(raw));
    return `${url.protocol}//${url.hostname}`;
  } catch (_) {
    return '[invalid URL]';
  }
}

/**
 * A file name derived from a title: bounded, no separators, no leading dots,
 * no reserved Windows names, always ending in `.pdf`.
 */
function safeFilename(title, { fallback = 'document', maxLength = 80 } = {}) {
  const base = String(title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .replace(/[. ]+$/g, '')
    .toLowerCase()
    .replace(/ /g, '-')
    .replace(/[^a-z0-9._-]/g, '');
  const cleaned = base.replace(/^[.-]+/, '').replace(/^$/, fallback);
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const name = reserved.test(cleaned) ? `${cleaned}-file` : cleaned;
  return `${name}.pdf`;
}

module.exports = {
  normalizeHost,
  hostMatches,
  parseHttpUrl,
  isPrivateAddress,
  isPublicHostname,
  checkUrl,
  isSafeUrl,
  checkDns,
  nextRedirect,
  headersForHop,
  redactUrl,
  safeFilename,
  ORIGIN_SCOPED_HEADERS
};
