/* ============================================================================
   Anna's Archive: the fast-download JSON contract, in one pure module.

   `GET /dyn/api/fast_download.json` is the only endpoint that hands out a file
   address, and it has a small, rigid contract:

     - `md5` is required and is the identity of the file;
     - `key` is the reader's own secret key, and the account must be a member;
     - `path_index` (optional, integer >= 0) picks the collection the file is
       served from when the same MD5 exists in more than one;
     - `domain_index` (optional, integer >= 0) picks the download server, e.g.
       `0` is "Fast Partner Server #1";
     - these two mirror the page route `/fast_download/{md5}/{path_index}/{domain_index}`.

   A good answer is 200 or 204 with a `download_url` string and an
   `account_fast_download_info` object describing which servers and collections
   the account may use. A bad answer is a different status code, a
   `download_url` of `null`, and an `error` string — for instance
   `{ "download_url": null, "error": "Invalid md5" }`.

   Two behaviours this module exists to enforce, because both were wrong when
   the contract was assumed rather than read:

     1. A described error is classified. `Invalid md5` is final: asking twice
        cannot make a malformed identifier valid, so it is not retried. A rate
        limit or an expired address is transient and is retried with backoff.
     2. `account_fast_download_info` is not decoration. It is the only place the
        server and collection indexes are named, so it is parsed into the two
        option lists the record page offers and the download call can then use.

   Nothing here performs I/O, so the contract can be tested on its own.
   ========================================================================== */

const { cleanText, safeMd5 } = require('./sanitize');

/** Errors that a second identical request cannot fix. */
const TERMINAL_CODES = new Set(['invalid', 'auth', 'unavailable', 'disabled']);

/** Keys a mirror may use for the server index; the first one present wins. */
const DOMAIN_KEYS = ['domain_index', 'domainIndex', 'domain_id', 'domainId', 'server_index', 'serverIndex'];
/** Keys a mirror may use for the collection (path) index. */
const PATH_KEYS = ['path_index', 'pathIndex', 'path_id', 'pathId', 'collection_index', 'collectionIndex'];
/** Where a human-readable label hides inside one option object. */
const LABEL_KEYS = ['label', 'name', 'title', 'domain', 'host', 'server', 'description', 'url'];

/** An index is only usable when it is a non-negative integer. */
function normalizeIndex(value) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : parseInt(String(value).trim(), 10);
  if (!Number.isFinite(n) || n < 0 || n > 10000) return null;
  return Math.trunc(n);
}

/**
 * Build the request URL for one fast-download lookup.
 * The key is URL-encoded; the indexes are omitted entirely when absent, so the
 * mirror applies its own default rather than receiving `domain_index=null`.
 */
function buildFastDownloadUrl({ baseUrl = 'https://annas-archive.gd', md5, key = '', pathIndex = null, domainIndex = null } = {}) {
  const hash = safeMd5(md5);
  if (!hash) throw Object.assign(new Error('That record has no valid file identifier.'), { code: 'invalid' });
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const parts = [`md5=${hash}`];
  const pi = normalizeIndex(pathIndex);
  const di = normalizeIndex(domainIndex);
  if (pi != null) parts.push(`path_index=${pi}`);
  if (di != null) parts.push(`domain_index=${di}`);
  if (key) parts.push(`key=${encodeURIComponent(String(key))}`);
  return `${base}/dyn/api/fast_download.json?${parts.join('&')}`;
}

/** Which field an option object uses for its index, or null. */
function indexOf(node, keys) {
  for (const key of keys) {
    if (node[key] == null || node[key] === '') continue;
    const n = normalizeIndex(node[key]);
    if (n != null) return n;
  }
  return null;
}

function labelOf(node) {
  for (const key of LABEL_KEYS) {
    const value = node[key];
    if (typeof value === 'string' && value.trim()) return cleanText(value, 120);
  }
  return null;
}

/**
 * Read `account_fast_download_info` into two ordered option lists.
 *
 * The shape is not schema'd upstream and has changed between mirrors, so this
 * walks the object instead of indexing into an assumed layout: any node that
 * carries a non-negative `domain_index` is a server, any node that carries a
 * `path_index` is a collection. Arrays of strings under a key that names
 * domains or paths are read positionally, because that is the other shape the
 * mirror uses (`{ domains: ["Fast Partner Server #1", …] }`).
 *
 * Nothing is invented: an option exists only if the payload named it, and an
 * index seen twice is kept once (first label wins).
 */
function readAccountFastDownloadInfo(info, { maxDepth = 4 } = {}) {
  const servers = new Map();
  const paths = new Map();
  if (!info || typeof info !== 'object') return { servers: [], paths: [] };

  const addServer = (index, label) => {
    if (index == null || servers.has(index)) return;
    servers.set(index, { domainIndex: index, label: label || `Server ${index}` });
  };
  const addPath = (index, label) => {
    if (index == null || paths.has(index)) return;
    paths.set(index, { pathIndex: index, label: label || `Collection ${index}` });
  };

  const walk = (node, keyName, depth) => {
    if (!node || depth > maxDepth) return;
    if (Array.isArray(node)) {
      const isDomains = /domain|server/i.test(keyName || '');
      const isPaths = /path|collection/i.test(keyName || '');
      node.forEach((entry, position) => {
        if (typeof entry === 'string') {
          // A positional list of names: position is the index.
          if (isDomains) addServer(position, cleanText(entry, 120));
          else if (isPaths) addPath(position, cleanText(entry, 120));
          return;
        }
        if (entry && typeof entry === 'object') walk(entry, keyName, depth + 1);
      });
      return;
    }
    if (typeof node !== 'object') return;

    const domain = indexOf(node, DOMAIN_KEYS);
    const pathIndex = indexOf(node, PATH_KEYS);
    if (domain != null) addServer(domain, labelOf(node));
    if (pathIndex != null) addPath(pathIndex, labelOf(node));

    for (const [childKey, child] of Object.entries(node)) {
      if (child && typeof child === 'object') walk(child, childKey, depth + 1);
    }
  };

  walk(info, '', 0);
  const byIndex = (a, b) => a.domainIndex - b.domainIndex;
  const byPath = (a, b) => a.pathIndex - b.pathIndex;
  return {
    servers: [...servers.values()].sort(byIndex),
    paths: [...paths.values()].sort(byPath)
  };
}

/**
 * Turn an `error` sentence into a code the UI can act on.
 * Order matters: "Invalid key" is auth, "Invalid md5" is invalid.
 */
function classifyFastDownloadError(message) {
  const text = String(message || '').toLowerCase();
  if (!text) return 'upstream';
  if (/invalid (md5|hash|file|id)/.test(text)) return 'invalid';
  if (/(secret )?key|membership|member|account|sign[ -]?in|log[ -]?in|not (a )?member/.test(text)) return 'auth';
  if (/rate|too many|slow down|throttl|429/.test(text)) return 'rate-limit';
  if (/expire|expired|stale|again later|gone/.test(text)) return 'expired';
  if (/not (found|available)|no (download|file)|unavailable|withdrawn|removed|blocked/.test(text)) return 'unavailable';
  return 'upstream';
}

function isTerminalCode(code) {
  return TERMINAL_CODES.has(code);
}

/** Accept a byte count as a number or as "4.3 MB". Never as a guess. */
function sizeInBytes(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.trunc(value);
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return parseInt(text, 10);
  const match = /^([\d.]+)\s*(B|KB|MB|GB)$/i.exec(text);
  if (!match) return null;
  const factor = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[match[2].toUpperCase()];
  const n = Math.round(parseFloat(match[1]) * factor);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Read one fast-download response body.
 *
 * @param {unknown} data     the parsed JSON body (or null when it was not JSON)
 * @returns {{ ok:boolean, downloadUrl:string|null, fileName:string|null,
 *             sizeBytes:number|null, servers:Array, paths:Array,
 *             accountFastDownloadInfo:object|null, error:string|null,
 *             code:string|null, terminal:boolean, raw:object|null }}
 *
 * The failure rules are the contract's, not an interpretation of it: a
 * `download_url` that is null or missing is a failure even on HTTP 200, and an
 * `error` string is the mirror's own description of why.
 */
function interpretFastDownload(data) {
  const payload = data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  const info = payload ? payload.account_fast_download_info || payload.accountFastDownloadInfo || null : null;
  const { servers, paths } = readAccountFastDownloadInfo(info);
  const base = {
    ok: false,
    downloadUrl: null,
    fileName: null,
    sizeBytes: null,
    servers,
    paths,
    accountFastDownloadInfo: info && typeof info === 'object' ? info : null,
    error: null,
    code: null,
    terminal: false,
    raw: payload
  };

  if (!payload) return { ...base, code: 'parse' };

  const described = cleanText(payload.error || payload.message || payload.detail, 400);
  if (described) {
    const code = classifyFastDownloadError(described);
    return { ...base, error: described, code, terminal: isTerminalCode(code) };
  }

  const rawUrl =
    typeof payload.download_url === 'string'
      ? payload.download_url
      : typeof payload.downloadUrl === 'string'
        ? payload.downloadUrl
        : typeof payload.url === 'string'
          ? payload.url
          : null;

  if (!rawUrl || !rawUrl.trim()) {
    // No address and no sentence: the contract says this is a bad response, but
    // it did not say why, so the caller reports the status code instead.
    return { ...base, code: 'upstream' };
  }

  return {
    ...base,
    ok: true,
    downloadUrl: rawUrl.trim(),
    fileName: cleanText(payload.file_name || payload.filename || payload.name, 200) || null,
    sizeBytes: sizeInBytes(payload.file_size || payload.filesize || payload.size),
    // Echo back the selection the mirror confirms, when it states one.
    pathIndex: normalizeIndex(payload.path_index != null ? payload.path_index : payload.pathIndex),
    domainIndex: normalizeIndex(payload.domain_index != null ? payload.domain_index : payload.domainIndex)
  };
}

/** One sentence per code, for the UI. The mirror's own words win when present. */
function fastDownloadMessage(code, described = null) {
  if (described) return described;
  switch (code) {
    case 'invalid':
      return 'The mirror says that file identifier is not valid, so there is nothing to download.';
    case 'auth':
      return "Anna's Archive refused the download. The key may be wrong, or this account is not a member.";
    case 'rate-limit':
      return "Anna's Archive is rate-limiting downloads. Wait a moment and try again.";
    case 'expired':
      return 'The download address expired before the file was fetched. Try the download again.';
    case 'unavailable':
      return 'The mirror has no fast-download server for this file right now. Open the record page on the mirror instead.';
    case 'parse':
      return 'The mirror answered with something that is not a download record.';
    default:
      return 'The mirror did not return a download address.';
  }
}

module.exports = {
  TERMINAL_CODES,
  buildFastDownloadUrl,
  readAccountFastDownloadInfo,
  classifyFastDownloadError,
  isTerminalCode,
  interpretFastDownload,
  fastDownloadMessage,
  normalizeIndex,
  sizeInBytes
};
