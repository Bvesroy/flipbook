/* ============================================================================
   Discovery-unified URL guard — the SSRF floor for every outbound destination.

   Mirrors the private-range rules of main/research/ipc.js:99-119 and extends
   them with the full finder floor (main/finder/security.js): no credentials,
   no loopback / link-local / private / CGNAT / metadata / multicast, IPv4 and
   IPv6 handled explicitly, and numeric (decimal / octal / hex) IPv4 spellings
   normalised before the range test.

   Hardening added for the import/connector/telemetry lanes:
     - explicit scheme allowlist (hard floor http/https — callers may only
       NARROW it, never enable file:, javascript:, data:, ...),
     - credentials always rejected,
     - redirect chain length capped and every hop re-validated,
     - assertSafeUrl() throws a typed UrlGuardError (code + reason), while the
       original non-throwing assertExternalUrl()/isSafeUrl() stay unchanged.

   Zero dependencies, CommonJS, plain-node testable.
   ========================================================================== */

'use strict';

const net = require('net');

const DEFAULT_MAX_LENGTH = 2048;
const DEFAULT_MAX_REDIRECTS = 5;

/** Schemes a discovery destination may ever use. Callers can only narrow this. */
const ALLOWED_SCHEMES = Object.freeze(['http:', 'https:']);

/** Stable machine codes carried by UrlGuardError and the internal result. */
const URL_ERROR_CODES = Object.freeze({
  EMPTY: 'ERR_EMPTY_URL',
  TOO_LONG: 'ERR_URL_TOO_LONG',
  CONTROL: 'ERR_CONTROL_CHARACTERS',
  INVALID: 'ERR_INVALID_URL',
  SCHEME: 'ERR_SCHEME_NOT_ALLOWED',
  PLAIN_HTTP: 'ERR_PLAIN_HTTP',
  CREDENTIALS: 'ERR_CREDENTIALS',
  HOST: 'ERR_MISSING_HOST',
  ALLOWLIST: 'ERR_HOST_NOT_ALLOWED',
  PRIVATE: 'ERR_PRIVATE_ADDRESS',
  REDIRECT_CHAIN: 'ERR_REDIRECT_CHAIN',
  REDIRECT_LIMIT: 'ERR_REDIRECT_LIMIT',
  UNSAFE: 'ERR_UNSAFE_URL'
});

/**
 * Typed failure for assertSafeUrl / assertSafeRedirectChain.
 * `code` is a stable machine value; `reason` is the human sentence;
 * `details` carries optional context (e.g. the failing redirect hop).
 */
class UrlGuardError extends Error {
  constructor(code, reason, details = null) {
    super(reason || code);
    this.name = 'UrlGuardError';
    this.code = code || URL_ERROR_CODES.UNSAFE;
    this.reason = reason || this.code;
    this.details = details;
  }

  toJSON() {
    return { name: this.name, code: this.code, reason: this.reason, details: this.details };
  }
}

function normalizeHost(value) {
  return String(value == null ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '');
}

/** Strip the brackets `new URL` keeps around an IPv6 hostname. */
function bareHost(hostname) {
  return normalizeHost(String(hostname == null ? '' : hostname).replace(/^\[|\]$/g, ''));
}

/** Expand a compressed IPv6 literal into eight 16-bit groups, or null. */
function expandIpv6(raw) {
  let body = bareHost(raw);
  if (!body || !body.includes(':')) return null;

  // WHATWG URL may leave an embedded dotted-IPv4 tail; convert it to hex groups.
  if (/\d+\.\d+\.\d+\.\d+$/.test(body)) {
    const idx = body.lastIndexOf(':');
    if (idx < 0) return null;
    const tail = body.slice(idx + 1).split('.').map(Number);
    if (tail.length !== 4 || tail.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    const hi = ((tail[0] << 8) | tail[1]).toString(16);
    const lo = ((tail[2] << 8) | tail[3]).toString(16);
    body = `${body.slice(0, idx).replace(/:$/, '')}:${hi}:${lo}`;
  }

  const dbl = body.indexOf('::');
  let head = [];
  let tail = [];
  if (dbl !== -1) {
    if (body.indexOf('::', dbl + 2) !== -1) return null;
    const left = body.slice(0, dbl);
    const right = body.slice(dbl + 2);
    if (left) head = left.split(':').filter(Boolean);
    if (right) tail = right.split(':').filter(Boolean);
  } else {
    head = body.split(':').filter(Boolean);
  }
  const parse = (g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : null);
  const headNums = head.map(parse);
  const tailNums = tail.map(parse);
  if ([...headNums, ...tailNums].some((n) => n === null)) return null;

  if (dbl === -1) {
    return headNums.length === 8 ? headNums : null;
  }
  const missing = 8 - (headNums.length + tailNums.length);
  if (missing < 1) return null;
  return [...headNums, ...new Array(missing).fill(0), ...tailNums];
}

function ipv4FromGroups(hi, lo) {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

/** Reserved / private / loopback / link-local / metadata / test IPv4 ranges. */
function isPrivateIpv4(raw) {
  const parts = String(raw).split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0) return true; // "this" network
  if (a === 10) return true; // RFC1918
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 100 && b === 100 && c === 100) return true; // Alibaba metadata 100.100.100.200
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a >= 224) return true; // multicast + reserved (224/4)
  return false;
}

/** True for any reserved / private / loopback / link-local IPv4 or IPv6 literal. */
function isPrivateAddress(address) {
  const raw = bareHost(address);
  if (!raw) return true;
  if (net.isIPv4(raw)) return isPrivateIpv4(raw);
  if (!net.isIPv6(raw)) return true; // fails closed on unknown literal forms
  const g = expandIpv6(raw);
  if (!g) return true;

  // Transition prefixes are only as private as the IPv4 they carry.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isPrivateIpv4(ipv4FromGroups(g[6], g[7])); // ::ffff:a.b.c.d
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isPrivateIpv4(ipv4FromGroups(g[6], g[7])); // NAT64 64:ff9b::/96
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1 && g.slice(3, 6).every((x) => x === 0)) {
    return isPrivateIpv4(ipv4FromGroups(g[6], g[7])); // NAT64 local 64:ff9b:1::/48
  }
  if (g[0] === 0x2002) return isPrivateIpv4(ipv4FromGroups(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return isPrivateIpv4(ipv4FromGroups(g[6], g[7])); // Teredo

  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

/**
 * Decode a decimal / octal / hex IPv4 spelling into dotted decimal.
 * WHATWG URL already normalises most of these; this is the explicit second
 * layer so a raw host that reaches us unnormalised is still judged correctly.
 */
function normalizeNumericHost(host) {
  const h = bareHost(host);
  const part = '(?:0[xX][0-9a-fA-F]+|[0-9]+)';
  if (!new RegExp(`^${part}(?:\\.${part}){0,3}$`).test(h)) return null;
  const values = h.split('.').map((p) => {
    if (/^0[xX]/.test(p)) return parseInt(p.slice(2), 16);
    if (/^0[0-7]+$/.test(p)) return parseInt(p, 8);
    return parseInt(p, 10);
  });
  if (values.some((v) => !Number.isSafeInteger(v) || v < 0)) return null;
  const bytes = [];
  for (let i = 0; i < values.length - 1; i += 1) {
    if (values[i] > 255) return null;
    bytes.push(values[i]);
  }
  const remaining = 4 - (values.length - 1);
  const last = values[values.length - 1];
  if (last > 256 ** remaining - 1) return null;
  for (let i = remaining - 1; i >= 0; i -= 1) bytes.push(Math.floor(last / 256 ** i) & 0xff);
  return bytes.join('.');
}

/** True only for a real public hostname or a public IP literal. */
function isPublicHostname(hostname) {
  const host = bareHost(hostname);
  if (!host) return false;
  if (net.isIPv4(host) || net.isIPv6(host)) return !isPrivateAddress(host);
  if (/^[0-9xX.]+$/.test(host)) {
    const decoded = normalizeNumericHost(host);
    return decoded ? !isPrivateAddress(decoded) : false;
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (/\.(local|internal|home\.arpa|test|invalid|example)$/.test(host)) return false;
  if (!host.includes('.')) return false; // single-label names (printer, instance-data)
  return true;
}

function toList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(normalizeHost).filter(Boolean);
  if (value instanceof Set) return Array.from(value).map(normalizeHost).filter(Boolean);
  if (typeof value === 'string') return value.split(/[,\s]+/).map(normalizeHost).filter(Boolean);
  return [];
}

function hostMatches(host, list) {
  const h = bareHost(host);
  return list.some((d) => h === d || h.endsWith(`.${d}`));
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Resolve the scheme allowlist. A caller may only narrow the hard floor;
 * unsafe schemes (file:, javascript:, data:, ...) are never enableable.
 * An explicit list containing no valid scheme fails closed (empty list).
 */
function allowedSchemesFrom(options) {
  const raw = options.allowedSchemes || options.schemes;
  if (raw == null) return ALLOWED_SCHEMES;
  const entries = Array.isArray(raw) ? raw : String(raw).split(/[,\s]+/);
  const normalized = [];
  for (const item of entries) {
    if (item == null) continue;
    let value = String(item).trim().toLowerCase();
    if (!value) continue;
    if (!value.endsWith(':')) value += ':';
    if (ALLOWED_SCHEMES.includes(value) && !normalized.includes(value)) normalized.push(value);
  }
  return normalized; // [] => every URL is rejected (fail closed)
}

function resultOk(url, host, extra = {}) {
  return { ok: true, reason: null, code: null, url, sanitizedUrl: url, host, ...extra };
}

function resultFail(reason, code) {
  return { ok: false, reason, code: code || URL_ERROR_CODES.UNSAFE, url: null, sanitizedUrl: null, host: null };
}

/** Shared, non-throwing inspector consumed by every public wrapper. */
function inspectUrl(raw, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const maxLength = positiveInt(options.maxLength, DEFAULT_MAX_LENGTH);
  const text = raw == null ? '' : String(raw);
  if (!text) return resultFail('Empty URL', URL_ERROR_CODES.EMPTY);
  if (text.length > maxLength) return resultFail('URL too long', URL_ERROR_CODES.TOO_LONG);
  if (/[\u0000-\u001f\u007f]/.test(text)) return resultFail('Control characters in URL', URL_ERROR_CODES.CONTROL);

  let parsed;
  try {
    parsed = new URL(text);
  } catch (_) {
    return resultFail('Invalid URL', URL_ERROR_CODES.INVALID);
  }

  const schemes = allowedSchemesFrom(options);
  if (!schemes.includes(parsed.protocol)) {
    return resultFail('Only http(s) URLs are allowed', URL_ERROR_CODES.SCHEME);
  }
  if ((options.requireHttps || options.allowHttp === false) && parsed.protocol !== 'https:') {
    return resultFail('Refusing a plain-HTTP destination', URL_ERROR_CODES.PLAIN_HTTP);
  }
  if (parsed.username || parsed.password) {
    return resultFail('Credentials in URL are not allowed', URL_ERROR_CODES.CREDENTIALS);
  }

  const host = bareHost(parsed.hostname);
  if (!host) return resultFail('Missing host', URL_ERROR_CODES.HOST);
  // Zone-id / scoped literals are ambiguous and never needed by a connector.
  if (host.includes('%')) return resultFail('Scoped addresses are not allowed', URL_ERROR_CODES.PRIVATE);

  const allowlist = toList(options.allowlist || options.allowedHosts || options.hosts);
  if (allowlist.length && !hostMatches(host, allowlist)) {
    return resultFail('Host not in allowlist', URL_ERROR_CODES.ALLOWLIST);
  }

  const privateExceptions = toList(options.allowPrivateHost || options.allowPrivateHosts);
  const allowLocal = options.allowLocal === true || hostMatches(host, privateExceptions);
  if (!allowLocal && !isPublicHostname(host)) {
    return resultFail('Local, private or metadata destination blocked', URL_ERROR_CODES.PRIVATE);
  }

  const sanitized = parsed.toString();
  if (sanitized.length > maxLength) return resultFail('URL too long', URL_ERROR_CODES.TOO_LONG);
  return resultOk(sanitized, host, { protocol: parsed.protocol, allowLocal });
}

/**
 * Validate a third-party URL before it becomes a fetch/open target.
 * Never throws; kept byte-for-byte compatible with the original public shape.
 *
 * @param {string} raw candidate URL
 * @param {object} [opts]
 * @param {string[]|Set|string} [opts.allowlist] restrict to these hosts (exact or subdomain)
 * @param {string[]|string} [opts.allowedHosts] alias of allowlist
 * @param {string[]|string} [opts.allowPrivateHost] explicit private-host exception (proxy)
 * @param {number} [opts.maxLength=2048] cap on input and canonical URL length
 * @param {boolean} [opts.requireHttps=false] reject plain http
 * @param {boolean} [opts.allowLocal=false] permit private/loopback destinations
 * @param {string[]|string} [opts.allowedSchemes] narrow http/https only
 * @returns {{ok:boolean,reason:string|null,url:string|null,sanitizedUrl:string|null,host:string|null}}
 */
function assertExternalUrl(raw, opts = {}) {
  const r = inspectUrl(raw, opts);
  return { ok: r.ok, reason: r.reason, url: r.url, sanitizedUrl: r.sanitizedUrl, host: r.host };
}

/**
 * Throwing variant for call sites that must not proceed on an unsafe URL.
 * @returns {{url:string,sanitizedUrl:string,host:string,protocol:string,allowLocal:boolean}}
 * @throws {UrlGuardError} with stable `code` and human `reason`.
 */
function assertSafeUrl(raw, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  if (Array.isArray(options.redirects) && options.redirects.length > 0) {
    const hops = assertSafeRedirectChain([raw, ...options.redirects], options);
    return hops[hops.length - 1];
  }
  const r = inspectUrl(raw, options);
  if (!r.ok) throw new UrlGuardError(r.code, r.reason, { reason: r.reason });
  return {
    url: r.url,
    sanitizedUrl: r.sanitizedUrl,
    host: r.host,
    protocol: r.protocol,
    allowLocal: Boolean(r.allowLocal)
  };
}

/**
 * Re-validate every hop of a redirect chain and cap the number of redirects.
 * The first entry is the initial URL, so chain length N means N-1 redirects.
 * @param {string[]} chain full redirect chain, in order
 * @returns {Array<object>} canonical result for each hop
 * @throws {UrlGuardError}
 */
function assertSafeRedirectChain(chain, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const maxRedirects = positiveInt(options.maxRedirects, DEFAULT_MAX_REDIRECTS);
  if (!Array.isArray(chain) || chain.length === 0) {
    throw new UrlGuardError(
      URL_ERROR_CODES.REDIRECT_CHAIN,
      'Redirect chain must be a non-empty array of URLs'
    );
  }
  const redirects = chain.length - 1;
  if (redirects > maxRedirects) {
    throw new UrlGuardError(
      URL_ERROR_CODES.REDIRECT_LIMIT,
      `Too many redirects: ${redirects} exceeds the cap of ${maxRedirects}`,
      { redirects, maxRedirects }
    );
  }
  return chain.map((hop, index) => {
    const r = inspectUrl(hop, options);
    if (!r.ok) {
      throw new UrlGuardError(
        r.code,
        `Redirect hop ${index} is unsafe: ${r.reason}`,
        { hop: index, reason: r.reason }
      );
    }
    return {
      url: r.url,
      sanitizedUrl: r.sanitizedUrl,
      host: r.host,
      protocol: r.protocol,
      allowLocal: Boolean(r.allowLocal)
    };
  });
}

/** Boolean convenience wrapper. */
function isSafeUrl(raw, opts) {
  return assertExternalUrl(raw, opts).ok;
}

module.exports = {
  assertExternalUrl,
  isSafeUrl,
  isPrivateAddress,
  isPrivateIpv4,
  isPublicHostname,
  normalizeNumericHost,
  normalizeHost,
  bareHost,
  hostMatches,
  expandIpv6,
  DEFAULT_MAX_LENGTH,
  // hardening additions (all additive — no prior export removed)
  assertSafeUrl,
  assertSafeRedirectChain,
  UrlGuardError,
  URL_ERROR_CODES,
  ALLOWED_SCHEMES,
  DEFAULT_MAX_REDIRECTS
};
