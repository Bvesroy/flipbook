// Progressive cloud reading: byte ranges in, pdf.js pages out.
//
// pdf.js wants random access, so the source is HTTP Range requests. Three
// measured problems with the naive version of that (numbers in
// docs/performance-contract.md):
//
//   1. One round trip per 256 KB window, serialised. Time to first page was
//      `windows x RTT` - 46 round trips for a 12 MB document.
//   2. Every reopen refetched everything: nothing survived the session.
//   3. Opening blocked on a probe (HEAD, then a GET) before pdf.js saw a byte.
//
// So this module now has three collaborators:
//
//   RangeQueue (main/range-queue.js)   - coalesce, pipeline, prioritise, cancel
//   SegmentCache (main/remote-cache.js) - persist windows by document revision
//   RemoteDocument (below)             - assemble windows from memory, disk and
//                                        network, and prefetch the parts the
//                                        reader is about to need
//
// The in-memory buffer is still the source of truth for live reads, and it is
// still bounded, because a 300 MB book must not become a 300 MB resident set.
// The disk cache is *not* an offline copy: it is a disposable read cache in its
// own directory, it is never marked as an offline download, and no book's
// offline state is derived from it.

const { createRangeQueue, PRIORITY } = require('./range-queue');
const { openBodyStream } = require('./drive-pipe');

// One open body stream per document is the bulk transport; range requests are
// the exception, for jumps. Measured against Drive on this machine
// (docs/benchmarks/drive-2026-11-18.md):
//
//   ranged GET 256 KiB   2.7-3.3 s to first byte    ~90 KB/s
//   ranged GET 1 MiB     1.5-5.5 s to first byte    294-413 KB/s
//   full-body GET        one TTFB                  1.4 MB/s sustained
//   aggregate, 12 conns                            1.67 MB/s (per-file ceiling)
//
// A read is therefore allowed to wait on the stream only when it lands inside
// this reach; further ahead than this a range request is genuinely faster than
// waiting for the stream to walk to it.
const PIPE_WAIT_AHEAD = 8 * 1024 * 1024;
const PIPE_RUNWAY = 4 * 1024 * 1024;
const PIPE_WAIT_BUDGET_MS = 5000;

const MAX_FULL_FETCH = 512 * 1024 * 1024; // refuse to pull a whole file beyond this into RAM
const PROBE_WINDOW = 1024 * 1024;         // first window when the size is unknown
// One window, sized so page one plus the page tree usually arrive in a single
// round trip. Bigger is not better: Drive serves at roughly 250 KB/s once the
// connection is warm, so a 4 MB window measured 9.4 s against 1.5-3 s for 1 MB,
// and the reader blocks on the whole window before it can paint. A book smaller
// than the window still arrives whole, and then every later page is a memory
// hit.
const FULL_OPEN_WINDOW = 1024 * 1024;
// The cross-reference table lives at the end, but pdf.js does not read the last
// few kilobytes there: it reads a 512 KB chunk. A tail smaller than one chunk
// left the tail window useless and cost a full extra Drive round trip, measured
// at 2-5.5 s each, before page one could be parsed.
const TAIL_WINDOW = 512 * 1024;
const READAHEAD_BYTES = 512 * 1024;       // speculative read past the demand window
const MEMORY_CAP = 64 * 1024 * 1024;      // per-document resident ceiling
// Sweep windows are large and aligned, and they never start below the reader's
// frontier. Both matter: an aligned 1 MiB window either contains the 256 KiB
// window a read wants (so the queue shares it, no bytes twice) or does not
// touch it. A 256 KiB sweep was tried and was worse on both axes - the extra
// scheduling cost showed up as latency and the boundary overlaps came back.
const SWEEP_WINDOW = 1024 * 1024;
const SWEEP_PARALLEL = 8;                 // windows kept in flight ahead of demand
const SWEEP_LOOKAHEAD = 8 * 1024 * 1024;  // never speculate further ahead than this
// Drive's latency for a single ranged read was measured anywhere between 1.2 s
// and 11.5 s for the same file on the same connection. An open blocks on that
// one request, so after this long a second identical request is raced against
// it and the loser is aborted. A fast host never pays for it; a stalled one
// falls back to the median latency instead of the tail of the distribution.
const HEDGE_AFTER_MS = 1500;
// How long the first window may spend filling before the open is handed to the
// reader with whatever has arrived. Sized by measurement: a fast host returns a
// megabyte inside this budget, a slow one returns a few hundred kilobytes and the
// page still opens.
const HEAD_WINDOW_BUDGET_MS = 1200;

// host -> "answers ranged requests with 206". Learned from probes and used to
// decide whether a tail read may be fired before the probe has answered. On an
// unknown host that guess can be wrong in the expensive direction: a host
// without range support answers the speculative suffix request with the entire
// document, which is then downloaded twice.
const rangeHosts = new Map();

function hostSupportsRanges(url) {
  try {
    return rangeHosts.get(new URL(url).host) === true;
  } catch (_) {
    return false;
  }
}

/**
 * Normalise a share URL into something fetchable.
 * Google Drive and OneDrive share links are HTML pages by default; these
 * rewrites point them at the raw bytes.
 */
function normalizeShareUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl).trim());
  } catch (err) {
    throw new Error('That does not look like a link');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http and https links are supported');
  }

  const host = url.hostname.replace(/^www\./, '');

  // A Drive folder is a container, not a file. It is reported as such so the
  // caller can expand it into the files it holds instead of probing a page.
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const folderMatch = url.pathname.match(/(?:\/drive)?(?:\/u\/\d+)?(?:\/mobile|\/corp)?\/folders\/([A-Za-z0-9_-]+)/);
    if (folderMatch) {
      return {
        kind: 'folder',
        url: url.toString(),
        provider: 'gdrive-folder',
        remoteId: folderMatch[1]
      };
    }
    if (/folderview/i.test(url.pathname) && url.searchParams.get('id')) {
      return {
        kind: 'folder',
        url: url.toString(),
        provider: 'gdrive-folder',
        remoteId: url.searchParams.get('id')
      };
    }
  }

  // Google Drive: /file/d/<id>/view, open?id=<id>, or uc?id=<id>
  if (host === 'drive.google.com' || host === 'docs.google.com' || host === 'drive.usercontent.google.com') {
    let id = null;
    const fileMatch = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
    if (fileMatch) id = fileMatch[1];
    if (!id) id = url.searchParams.get('id');
    if (id) {
      return {
        kind: 'file',
        // Drive's share URL redirects to `drive.usercontent.google.com`, and
        // that hop measured ~0.9 s on every request. The direct host answers
        // the same bytes and honours Range from the first request, so the
        // redirect is gone from the hot path instead of being paid per window.
        url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
        provider: 'gdrive',
        remoteId: id
      };
    }
  }

  // OneDrive / SharePoint: a `download=1` query gets the bytes.
  if (host.endsWith('onedrive.live.com') || host.endsWith('1drv.ms') || host.endsWith('sharepoint.com')) {
    const u = new URL(url.toString());
    u.searchParams.set('download', '1');
    return { kind: 'file', url: u.toString(), provider: 'onedrive', remoteId: url.pathname.split('/').pop() || null };
  }

  if (host === 'dropbox.com' || host.endsWith('.dropbox.com')) {
    const u = new URL(url.toString());
    u.searchParams.set('dl', '1');
    return { kind: 'file', url: u.toString(), provider: 'dropbox', remoteId: null };
  }

  return { kind: 'file', url: url.toString(), provider: host, remoteId: null };
}

function fileNameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').pop() || '');
    if (last && last.includes('.')) return last;
    const id = u.searchParams.get('id');
    if (id) return `drive-${id.slice(0, 8)}.pdf`;
  } catch (err) {
    /* fall through */
  }
  return 'streamed.pdf';
}

/**
 * Follows HTTP redirects manually while preserving custom headers (such as Range)
 * across cross-origin hops (e.g. drive.google.com -> drive.usercontent.google.com).
 * Standard fetch drops Range on cross-origin redirects.
 */
/**
 * Fetch with a couple of retries for transport-level failures.
 *
 * A dropped connection arrives from undici as a TypeError with no HTTP status,
 * which is what a flaky link or a reset CDN edge looks like. An open that gives
 * up on the first one fails on bad wifi for no reason.
 */
/**
 * Read up to `limit` bytes of a response body, tolerating a dropped connection.
 *
 * A range response that dies mid-body is not a failed open: the headers already
 * carried the length and the revision, and whatever arrived is a usable head.
 * Throwing here would turn a flaky link into "this book cannot be opened".
 */
/**
 * Read up to `limit` bytes from the head of a response.
 *
 * `budgetMs` makes the window self-sizing: reading stops at whichever comes
 * first, the byte limit or the time budget, and returns what arrived. A fast
 * host fills the whole window in one round trip; a slow one gives up early and
 * lets the reader start, because on Drive the window is not free - 1 MB at the
 * observed ~400 KB/s is 2.5 s of the open spent before pdf.js can even ask for
 * its first object.
 */
async function readHeadBytes(res, limit, { budgetMs = 0 } = {}) {
  const parts = [];
  let received = 0;
  let complete = false;
  const startedAt = Date.now();
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    while (received < limit) {
      if (budgetMs && received > 0 && Date.now() - startedAt > budgetMs) break;
      let chunk;
      try {
        chunk = await reader.read();
      } catch (_) {
        break;
      }
      if (!chunk || chunk.done) {
        complete = true;
        break;
      }
      if (chunk.value && chunk.value.length) {
        parts.push(Buffer.from(chunk.value));
        received += chunk.value.length;
      }
    }
    if (!complete) {
      try { await reader.cancel(); } catch (_) { /* already gone */ }
    }
  } else if (typeof res.arrayBuffer === 'function') {
    try {
      const all = Buffer.from(await res.arrayBuffer());
      parts.push(Buffer.from(all.subarray(0, limit)));
      received = all.length;
      complete = all.length <= limit;
    } catch (_) {
      /* treat as an empty head */
    }
  }
  return { bytes: Buffer.concat(parts), complete };
}

async function fetchWithRetry(url, options = {}, { attempts = 3, delayMs = 120 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fetch(url, options);
    } catch (err) {
      lastError = err;
      if (err && err.name === 'AbortError') throw err;
      if (attempt === attempts - 1) break;
      await new Promise((r) => setTimeout(r, delayMs * (attempt + 1)));
    }
  }
  throw lastError;
}

async function fetchWithRedirects(url, options = {}, maxRedirects = 6) {
  let currentUrl = url;
  let redirects = 0;
  while (redirects < maxRedirects) {
    const res = await fetchWithRetry(currentUrl, {
      ...options,
      redirect: 'manual'
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      currentUrl = new URL(loc, currentUrl).toString();
      redirects++;
      continue;
    }
    return res;
  }
  return fetch(currentUrl, { ...options, redirect: 'follow' });
}

/**
 * Work out which Drive item an anchor points at.
 *
 * Only the URL *path* counts. Drive's own page chrome links to the account
 * login with `?continue=https://drive.google.com/drive/folders/<id>`; reading
 * the whole href picked that up as a folder entry named "Sign in" whose id was
 * the folder currently being listed, which both hid the real children and made
 * every folder look like it contained a single self-referencing subfolder.
 */
function driveAnchorTarget(href) {
  if (!href) return null;
  let url;
  try {
    url = new URL(decodeEntities(String(href)), 'https://drive.google.com');
  } catch (_) {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host !== 'drive.google.com' && host !== 'docs.google.com' && host !== 'drive.usercontent.google.com') {
    return null;
  }
  const fileMatch = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{20,50})/);
  if (fileMatch) return { id: fileMatch[1], isFolder: false };
  const folderMatch = url.pathname.match(/\/folders\/([A-Za-z0-9_-]{20,50})/);
  if (folderMatch) return { id: folderMatch[1], isFolder: true };
  if (/\/folderview/i.test(url.pathname)) {
    const id = url.searchParams.get('id');
    if (id && /^[A-Za-z0-9_-]{20,50}$/.test(id)) return { id, isFolder: true };
  }
  return null;
}

/**
 * Extract anchor tags pointing to /file/d/ or /folders/ or with data-id attributes
 * directly from static HTML.
 */
function parseDriveHtmlLinks(html) {
  if (!html || typeof html !== 'string') return [];
  const map = new Map();
  const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const target = driveAnchorTarget(m[1]);
    if (!target || map.has(target.id)) continue;
    const inner = m[2];
    const textMatch = inner.match(/flip-entry-title">([^<]+)</) ||
                      inner.match(/aria-label="([^"]+)"/) ||
                      inner.match(/title="([^"]+)"/) ||
                      [null, inner.replace(/<[^>]+>/g, '').trim()];
    const rawName = textMatch && textMatch[1] ? decodeEntities(textMatch[1]).trim() : '';
    map.set(target.id, {
      id: target.id,
      name: rawName || (target.isFolder ? 'Untitled folder' : `drive-${target.id.slice(0, 8)}.pdf`),
      isFolder: target.isFolder
    });
  }
  return Array.from(map.values());
}

/**
 * The name of the folder being listed, taken from the page itself so a folder
 * added from a link is not stored in the library as "Drive folder".
 */
function parseDriveFolderTitle(html) {
  if (!html || typeof html !== 'string') return null;
  const clean = (text) => {
    const value = decodeEntities(String(text || '')).replace(/\s*[\u2013\u2014-]\s*Google Drive\s*$/i, '').trim();
    if (!value || /^Google Drive$/i.test(value)) return null;
    return value;
  };
  const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  const fromTitle = titleTag ? clean(titleTag[1]) : null;
  if (fromTitle) return fromTitle;
  const og = html.match(/property=["']og:title["'][^>]*content=["']([^"']*)["']/i) ||
             html.match(/content=["']([^"']*)["'][^>]*property=["']og:title["']/i);
  return og ? clean(og[1]) : null;
}

/** Legacy embeddedfolderview markup: one `id="entry-<id>"` block per item. */
function parseDriveLegacyEntries(html) {
  if (!html || typeof html !== 'string') return [];
  const entries = [];
  const re = /id="entry-([A-Za-z0-9_-]{20,50})"([\s\S]*?)(?=id="entry-|$)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const chunk = m[2];
    const titleMatch = chunk.match(/flip-entry-title">([^<]*)</);
    entries.push({
      id: m[1],
      name: titleMatch ? decodeEntities(titleMatch[1]).trim() : null,
      isFolder: /\/folder\b|type-folder|application\/vnd\.google-apps\.folder/i.test(chunk)
    });
  }
  return entries;
}

/**
 * Extracts items from Google Wiz / AF_initDataCallback payloads.
 */
function parseDriveWiz(html) {
  if (!html || typeof html !== 'string') return [];
  const map = new Map();
  const re = /AF_initDataCallback\s*\(\s*\{[\s\S]*?data\s*:\s*(\[[\s\S]*?\])\s*\}\s*\)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const data = JSON.parse(m[1]);
      extractItemsFromTree(data, map);
    } catch (_) {}
  }
  return Array.from(map.values());
}

/**
 * List what is inside a public Drive folder.
 *
 * Checks multiple strategies:
 * 1. Direct folder URL and embeddedfolderview fetching.
 * 2. Parsing static anchor links in HTML.
 * 3. Parsing window['_DRIVE_ivd'] embedded initial data state.
 * 4. Parsing AF_initDataCallback payloads.
 * 5. Legacy entry- HTML nodes for backwards compatibility.
 * 6. Regex extraction of data-id attributes and PDF titles.
 * 7. Electron background offscreen session when running inside the app.
 */
const DRIVE_HTML_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

// A listing is a page fetch, and Drive takes 1.9-2.4 s for one. Browsing a
// folder tree re-asks on every navigation and every breadcrumb step, so the
// answer is kept for a short while. Sixty seconds is long enough to move around
// a folder you just opened and short enough that a file added in Drive shows up
// without a restart.
const DRIVE_LISTING_TTL_MS = 60 * 1000;
const driveListingCache = new Map();  // folderId -> { at, info }
const DRIVE_LISTING_CACHE_MAX = 64;

/** Drop the in-memory listing cache. Used by tests and by an explicit refresh. */
function clearDriveListingCache(folderId = null) {
  if (folderId) driveListingCache.delete(folderId);
  else driveListingCache.clear();
}

function cacheDriveListing(folderId, info) {
  if (!folderId || !info) return;
  driveListingCache.set(folderId, { at: Date.now(), info });
  while (driveListingCache.size > DRIVE_LISTING_CACHE_MAX) {
    const oldest = driveListingCache.keys().next().value;
    driveListingCache.delete(oldest);
  }
}

/**
 * Fetch a folder's two public views at once.
 *
 * They are not interchangeable, which is why both are asked for:
 *
 *   embeddedfolderview  20 KB, carries the children as `id="entry-..."` blocks
 *   /drive/folders/…    ~590 KB shell, carries the folder's real <title> and,
 *                       for small folders, an initial-data payload with the
 *                       same children
 *
 * Asking sequentially cost the full latency of the shell page before the useful
 * page was even requested (measured 2.4 s + 2.1 s, and the shell page alone had
 * zero entries). In parallel it costs the slower of the two, once.
 */
async function fetchDriveFolderPages(folderId, signal) {
  const id = encodeURIComponent(folderId);
  const targets = [
    ['embedded', `https://drive.google.com/embeddedfolderview?id=${id}#list`],
    ['drive', `https://drive.google.com/drive/folders/${id}`]
  ];
  const settled = await Promise.allSettled(targets.map(async ([name, url]) => {
    const res = await fetch(url, { headers: DRIVE_HTML_HEADERS, redirect: 'follow', signal });
    if (!res.ok) throw new Error(`${name} answered HTTP ${res.status}`);
    const text = await res.text();
    if (!text || text.length < 20) throw new Error(`${name} answered an empty page`);
    return [name, text];
  }));
  const pages = {};
  for (const result of settled) {
    if (result.status === 'fulfilled') pages[result.value[0]] = result.value[1];
  }
  return pages;
}

// Strategies, in no particular order: `driveFolderEntries` scores every one of
// them and keeps the richest answer. Picking the first that answered anything
// was the bug that turned a 28-item folder into a 1-item folder, because the
// anchor scan finds a page-chrome link before the entries are even parsed.
const DRIVE_ENTRY_STRATEGIES = ['parseDriveHtmlLinks', 'parseDriveIvd', 'parseDriveWiz', 'parseDriveLegacyEntries', 'parseDriveHtmlAttributes'];

function parseDriveEntries(html, folderId) {
  if (!html || typeof html !== 'string') return [];
  const strategies = [parseDriveHtmlLinks, parseDriveIvd, parseDriveWiz, parseDriveLegacyEntries, parseDriveHtmlAttributes];
  let best = [];
  for (const parse of strategies) {
    let found = [];
    try {
      found = parse(html) || [];
    } catch (_) {
      continue;
    }
    const children = found.filter((e) => e && e.id && e.id !== folderId);
    if (children.length > best.length) best = children;
  }
  return best;
}

const PLACEHOLDER_NAME = /^drive-[A-Za-z0-9]{8}\.pdf$/i;

/** Union of several parse results, keeping the record that knows the real name. */
function mergeDriveEntries(lists) {
  const map = new Map();
  const named = (e) => !!(e && e.name && !PLACEHOLDER_NAME.test(e.name));
  const taken = new Set();
  const ordered = lists.slice().sort((a, b) => b.length - a.length);
  for (const list of ordered) {
    for (const entry of list) {
      if (!entry || !entry.id) continue;
      const prev = map.get(entry.id);
      if (!prev) {
        map.set(entry.id, entry);
        continue;
      }
      if (!named(prev) && named(entry)) map.set(entry.id, entry);
      else if (entry.isFolder && !prev.isFolder && !named(prev)) map.set(entry.id, entry);
    }
  }
  for (const key of map.keys()) taken.add(key);
  return Array.from(taken).map((id) => map.get(id));
}

/**
 * Read a Drive folder page into its real name and its real children.
 *
 * The folder's own id is removed from the result. Every strategy reads the
 * page's chrome as well as its data, and a child whose id is the id being
 * listed is a navigation loop, not a child.
 */
async function driveFolderInfo(folderId, { signal, includeFolders = false, refresh = false, warm = false } = {}) {
  const hit = refresh ? null : driveListingCache.get(folderId);
  if (hit && Date.now() - hit.at < DRIVE_LISTING_TTL_MS) {
    return shapeDriveListing(hit.info, includeFolders);
  }

  const pages = await fetchDriveFolderPages(folderId, signal);
  const htmls = Object.values(pages).filter(Boolean);
  const html = htmls.join('\n');

  if (!htmls.length) {
    throw new Error('Google Drive did not answer. Check the connection and try again.');
  }

  if (/Request access|You need access/i.test(html) && !/entry-|_DRIVE_ivd|data-id|AF_initDataCallback/i.test(html)) {
    throw new Error(
      'That folder is not shared publicly. Set it to "Anyone with the link" and try again.'
    );
  }

  let entries = mergeDriveEntries(htmls.map((h) => parseDriveEntries(h, folderId)));

  // Last resort: let a real browser render the folder. Electron only.
  if (!entries.length) {
    try {
      const offscreen = await listDriveFolderOffscreen(folderId);
      if (offscreen && offscreen.length) entries = offscreen.filter((e) => e && e.id && e.id !== folderId);
    } catch (_) {}
  }

  const title = htmls.map((h) => parseDriveFolderTitle(h)).find(Boolean) || null;
  const info = { title, entries };
  if (entries.length) {
    cacheDriveListing(folderId, info);
    // Warm the subfolders in the background so entering one is instant; the
    // user is far more likely to open a child than to wait on nothing.
    if (!warm) void warmDriveSubfolders(entries);
  }
  return shapeDriveListing(info, includeFolders);
}

/** Trim a raw listing to the caller's shape. */
function shapeDriveListing(info, includeFolders) {
  const entries = (info.entries || []);
  const title = info.title || null;
  if (!entries.length) return { title, entries: [] };
  const kept = includeFolders
    ? entries.filter((e) => e.isFolder || !e.name || /\.pdf$/i.test(e.name))
    : entries.filter((e) => !e.isFolder && (!e.name || /\.pdf$/i.test(e.name)));
  if (!kept.length) {
    throw new Error(`That folder holds ${entries.length} file(s), but none of them are PDFs.`);
  }
  return { title, entries: kept };
}

/**
 * Fetch the listings of a folder's children before they are asked for.
 *
 * A Drive listing costs ~2 s of server latency and nothing else, so eight
 * subfolders resolved with a concurrency of three cost roughly the same as two
 * and make every subsequent navigation a cache hit.
 */
let _warmActive = 0;
const WARM_CONCURRENCY = 3;
const WARM_MAX_SUBFOLDERS = 8;

function warmDriveSubfolders(entries) {
  const folders = (entries || []).filter((e) => e && e.isFolder && e.id)
    .filter((e) => !driveListingCache.has(e.id))
    .slice(0, WARM_MAX_SUBFOLDERS);
  if (!folders.length) return;
  let index = 0;
  const worker = async () => {
    while (index < folders.length) {
      if (_warmActive >= WARM_CONCURRENCY) return;
      const target = folders[index++];
      _warmActive++;
      try {
        await driveFolderInfo(target.id, { includeFolders: true, warm: true });
      } catch (_) {
        // A subfolder that cannot be listed is discovered when it is opened,
        // with a real error the user can act on.
      } finally {
        _warmActive--;
      }
    }
  };
  for (let i = 0; i < Math.min(WARM_CONCURRENCY, folders.length); i++) void worker();
}

/** The children of a Drive folder, with folders kept only on request. */
async function listDriveFolder(folderId, opts = {}) {
  const info = await driveFolderInfo(folderId, opts);
  return info.entries;
}

/**
 * Parses window['_DRIVE_ivd'] or window._DRIVE_ivd serialized array from HTML.
 */
function parseDriveIvd(html) {
  if (!html || typeof html !== 'string') return [];
  const match = html.match(/(?:window\[\s*['_"]_DRIVE_ivd['"]\s*\]|_DRIVE_ivd)\s*=\s*'([^']+)'/) ||
                html.match(/(?:window\[\s*['_"]_DRIVE_ivd['"]\s*\]|_DRIVE_ivd)\s*=\s*"([^"]+)"/);
  if (!match || !match[1]) return [];

  const raw = match[1];
  let unescaped;
  try {
    unescaped = raw
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, u) => String.fromCharCode(parseInt(u, 16)));
  } catch (_) {
    unescaped = raw;
  }

  try {
    const data = JSON.parse(unescaped);
    const map = new Map();
    extractItemsFromTree(data, map);
    return Array.from(map.values());
  } catch (_) {
    return extractDriveItemsFromText(unescaped);
  }
}

function extractItemsFromTree(node, map) {
  if (!node) return;
  if (Array.isArray(node)) {
    // A Drive item array typically has [id, ..., name, mimeType, ...]
    if (typeof node[0] === 'string' && /^[A-Za-z0-9_-]{20,50}$/.test(node[0])) {
      const id = node[0];
      let name = null;
      let isFolder = false;
      for (let i = 1; i < Math.min(node.length, 10); i++) {
        const val = node[i];
        if (typeof val === 'string') {
          if (/application\/vnd\.google-apps\.folder|\/folder\b/i.test(val)) {
            isFolder = true;
          } else if (/\.pdf$/i.test(val) || (!name && val.length > 2 && !/^[A-Za-z0-9_-]{20,}$/.test(val))) {
            if (!name || /\.pdf$/i.test(val)) {
              name = val;
            }
          }
        }
      }
      if (!map.has(id)) {
        map.set(id, { id, name: name ? decodeEntities(name) : `drive-${id.slice(0, 8)}.pdf`, isFolder });
      }
    }
    for (const item of node) {
      if (item && typeof item === 'object') {
        extractItemsFromTree(item, map);
      }
    }
  } else if (typeof node === 'object') {
    if (node.id && typeof node.id === 'string' && /^[A-Za-z0-9_-]{20,50}$/.test(node.id)) {
      const isFolder = !!(node.isFolder || /folder/i.test(node.mimeType || '') || /folder/i.test(node.type || ''));
      const name = node.name || node.title || `drive-${node.id.slice(0, 8)}.pdf`;
      map.set(node.id, { id: node.id, name: decodeEntities(name), isFolder });
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        extractItemsFromTree(val, map);
      }
    }
  }
}

function extractDriveItemsFromText(text) {
  const map = new Map();
  const idRe = /["']([A-Za-z0-9_-]{25,45})["']\s*,\s*[^,]*,\s*["']([^"']+\.pdf)["']/gi;
  let m;
  while ((m = idRe.exec(text)) !== null) {
    const id = m[1];
    const name = decodeEntities(m[2]);
    map.set(id, { id, name, isFolder: false });
  }
  return Array.from(map.values());
}

function parseDriveHtmlAttributes(html) {
  const map = new Map();
  const re = /data-id="([A-Za-z0-9_-]{20,50})"([\s\S]*?)(?=data-id=|$)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    const chunk = m[2];
    const nameMatch = chunk.match(/aria-label="([^"]+)"/) || chunk.match(/flip-entry-title">([^<]+)</) || chunk.match(/title="([^"]+)"/);
    const name = nameMatch ? decodeEntities(nameMatch[1]) : null;
    const isFolder = /folder/i.test(chunk);
    if (!map.has(id)) {
      map.set(id, { id, name: name || `drive-${id.slice(0, 8)}.pdf`, isFolder });
    }
  }
  return Array.from(map.values());
}

async function listDriveFolderOffscreen(folderId) {
  try {
    const { BrowserWindow } = require('electron');
    if (!BrowserWindow) return null;
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        offscreen: true,
        nodeIntegration: false,
        contextIsolation: true
      }
    });
    try {
      await win.loadURL(`https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`, {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
      });
      await new Promise((r) => setTimeout(r, 2200));
      const res = await win.webContents.executeJavaScript(`
        (() => {
          if (window._DRIVE_ivd) return { ivd: window._DRIVE_ivd };
          const items = [];
          const seen = new Set();
          // 1. Anchors to files and folders
          document.querySelectorAll('a[href*="/file/d/"], a[href*="/folders/"]').forEach(a => {
            const fileM = a.href.match(/\\/file\\/d\\/([A-Za-z0-9_-]{20,50})/);
            const folderM = a.href.match(/\\/folders\\/([A-Za-z0-9_-]{20,50})/);
            const id = fileM ? fileM[1] : (folderM ? folderM[1] : null);
            if (id && !seen.has(id)) {
              seen.add(id);
              const text = (a.getAttribute('aria-label') || a.innerText || a.title || '').trim();
              items.push({ id, name: text || (fileM ? \`drive-\${id.slice(0, 8)}.pdf\` : 'Folder'), isFolder: !!folderM });
            }
          });
          // 2. Data attributes
          document.querySelectorAll('[data-id], [data-item-id]').forEach(el => {
            const id = el.getAttribute('data-id') || el.getAttribute('data-item-id');
            if (id && id.length >= 20 && id.length <= 50 && !seen.has(id)) {
              seen.add(id);
              const nameEl = el.querySelector('[aria-label]') || el;
              const name = (nameEl.getAttribute('aria-label') || nameEl.innerText || nameEl.title || '').trim();
              const isFolder = /folder/i.test(el.className || '') || /folder/i.test(el.getAttribute('data-target') || '');
              items.push({ id, name: name || \`drive-\${id.slice(0, 8)}.pdf\`, isFolder });
            }
          });
          return { items };
        })()
      `);
      if (res && res.ivd) {
        const parsed = parseDriveIvd(res.ivd);
        if (parsed && parsed.length) return parsed;
      }
      if (res && res.items && res.items.length) {
        return res.items;
      }
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  } catch (_) {}
  return null;
}

function decodeEntities(str) {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '\u2013')
    .replace(/&mdash;/g, '\u2014')
    .replace(/&#(\d{1,7});/g, (_, code) => {
      const n = Number(code);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : _;
    })
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => {
      const n = parseInt(hex, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : _;
    });
}

/**
 * Extract a direct download URL from Google Drive HTML warning/interstitial pages
 * (e.g. virus scan warnings for large files).
 */
function extractDriveDownloadUrl(html, baseUrl) {
  if (!html || typeof html !== 'string') return null;

  // 1. Direct download button or link
  const linkMatch = html.match(/id=["']uc-download-link["'][^>]*href=["']([^"']+)["']/i) ||
                    html.match(/href=["']([^"']+)["'][^>]*id=["']uc-download-link["']/i);
  if (linkMatch && linkMatch[1]) {
    try {
      return new URL(decodeEntities(linkMatch[1]), baseUrl).toString();
    } catch (_) {}
  }

  // 2. Form submission (common on virus scan warning pages)
  const formMatch = html.match(/<form[^>]*action=["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i);
  if (formMatch) {
    const action = decodeEntities(formMatch[1]);
    const formBody = formMatch[2];
    const inputs = {};
    const inputRe = /<input[^>]*name=["']([^"']+)["'][^>]*value=["']([^"']*)["']/gi;
    let im;
    while ((im = inputRe.exec(formBody)) !== null) {
      inputs[im[1]] = decodeEntities(im[2]);
    }
    try {
      const u = new URL(action, baseUrl);
      for (const [k, v] of Object.entries(inputs)) {
        u.searchParams.set(k, v);
      }
      return u.toString();
    } catch (_) {}
  }

  // 3. Confirm token in HTML
  const confirmMatch = html.match(/name=["']confirm["'][^>]*value=["']([^"']+)["']/i) ||
                       html.match(/confirm=([A-Za-z0-9_-]+)/i);
  if (confirmMatch) {
    try {
      const u = new URL(baseUrl);
      u.searchParams.set('confirm', confirmMatch[1]);
      return u.toString();
    } catch (_) {}
  }

  return null;
}

/**
 * Peek at the first bytes of a PDF and report whether it is linearised.
 *
 * A linearised file puts a parameter dictionary and page 1's objects at the
 * front, so page 1 is reachable with one small read. Knowing this up front lets
 * the reader skip the tail fetch in the critical path and lets us say honestly
 * whether a document can open quickly.
 */
function detectLinearization(bytes) {
  if (!bytes || bytes.length < 8) return { isPdf: false, linearized: false, version: null };
  const head = Buffer.from(bytes.buffer ? bytes : Buffer.from(bytes)).subarray(0, Math.min(bytes.length, 4096));
  const text = head.toString('latin1');
  const isPdf = text.startsWith('%PDF-');
  const versionMatch = text.match(/^%PDF-(\d\.\d)/);
  // `/Linearized` must appear in the first object, before the first `endobj`.
  const firstObject = text.split('endobj')[0] || text;
  const linearized = isPdf && /\/Linearized\b/.test(firstObject);
  return { isPdf, linearized, version: versionMatch ? versionMatch[1] : null };
}

function parseContentRange(header) {
  if (!header) return null;
  const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(String(header));
  if (!m) return null;
  return { start: Number(m[1]), end: Number(m[2]), total: m[3] === '*' ? null : Number(m[3]) };
}

function headerOf(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

/**
 * Resolve a document's descriptor in one round trip.
 *
 * The old implementation issued HEAD and then a ranged GET: two round trips
 * before the reader could start, on every book, including books whose descriptor
 * was already on disk. Now a single ranged GET answers everything at once -
 * status 206 means ranges work, Content-Range gives the length, and the body of
 * that response is the head of the file, which is exactly what a linearised
 * document needs to render page 1. The bytes are handed back so the caller can
 * put them straight into the cache instead of fetching them twice.
 *
 * A host that answers 200 (no range support) is detected from the same response;
 * so is an HTML interstitial such as Google Drive's virus-scan warning.
 */
/**
 * One ranged read, with a duplicate raced against a stalled first attempt.
 *
 * The winner keeps its connection; everything still in flight is aborted so the
 * duplicate never costs more than the bandwidth it already spent.
 */
async function hedgedFetch(url, headers, signal, hedgeAfterMs = HEDGE_AFTER_MS) {
  const attempts = [];
  const fire = () => {
    const ctl = new AbortController();
    if (signal) {
      if (signal.aborted) ctl.abort();
      else signal.addEventListener('abort', () => ctl.abort(), { once: true });
    }
    const promise = fetchWithRedirects(url, { headers, signal: ctl.signal })
      .then((res) => ({ res, ctl }))
      .catch((err) => {
        throw err;
      });
    attempts.push(ctl);
    return promise;
  };

  const first = fire();
  let timer = null;
  const hedge = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(fire());
    }, hedgeAfterMs);
    if (typeof timer.unref === 'function') timer.unref();
  });

  try {
    const winner = await Promise.race([first, hedge]);
    if (timer) clearTimeout(timer);
    for (const ctl of attempts) {
      if (ctl !== winner.ctl) {
        try { ctl.abort(); } catch (_) {}
      }
    }
    return winner.res;
  } catch (err) {
    if (timer) clearTimeout(timer);
    throw err;
  }
}

async function probe(url, { signal, headBytes = PROBE_WINDOW, ifNoneMatch = null, depth = 0 } = {}) {
  const headers = { Range: `bytes=0-${Math.max(0, headBytes - 1)}` };
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;

  let res;
  try {
    // A revalidation asks about a known revision and must not be duplicated.
    res = ifNoneMatch
      ? await fetchWithRedirects(url, { headers, signal })
      : await hedgedFetch(url, headers, signal);
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    // Some hosts reject a ranged GET outright. HEAD is a poor second choice but
    // it is better than failing the open.
    const head = await fetchWithRedirects(url, { method: 'HEAD', signal }).catch(() => null);
    if (!head || !head.ok) throw err;
    return descriptorFromHead(head, url);
  }

  const finalUrl = res.url || url;
  const contentType = (headerOf(res.headers, 'content-type') || '').toLowerCase();
  const etag = headerOf(res.headers, 'etag');
  const lastModified = headerOf(res.headers, 'last-modified');

  if (res.status === 304) {
    return { finalUrl, notModified: true, etag: etag || ifNoneMatch, lastModified, contentType, length: null };
  }

  const range = parseContentRange(headerOf(res.headers, 'content-range'));

  if (contentType.includes('text/html')) {
    const html = await res.text().catch(() => '');
    if (depth < 3) {
      const direct = extractDriveDownloadUrl(html, finalUrl);
      if (direct && direct !== url && direct !== finalUrl) {
        return probe(direct, { signal, headBytes, ifNoneMatch, depth: depth + 1 });
      }
    }
    return {
      finalUrl,
      supportsRange: false,
      length: null,
      contentType,
      etag,
      lastModified,
      fileName: guessName(res.headers, finalUrl),
      linearized: false,
      headBytes: Buffer.alloc(0),
      html: true
    };
  }

  const supportsRange = res.status === 206 && !!range;
  // Both hosts are remembered: the caller asks about the url it passed in, while
  // Drive answers from a different host after a redirect, and learning only the
  // latter meant the parallel tail was never unlocked.
  for (const u of [url, finalUrl]) {
    try {
      rangeHosts.set(new URL(u).host, supportsRange);
    } catch (_) {
      /* an unparseable url cannot be remembered */
    }
  }
  const length = range && range.total != null
    ? range.total
    : Number(headerOf(res.headers, 'content-length')) || null;

  let body = Buffer.alloc(0);
  let fullBody = null;
  if (supportsRange) {
    const head = await readHeadBytes(res, headBytes, { budgetMs: HEAD_WINDOW_BUDGET_MS });
    body = head.bytes;
    // A document smaller than the window came back whole. Keep it: a second
    // request for a tail we already hold is pure latency.
    if (range && range.total != null && body.length === range.total) fullBody = body;
  } else if (res.status === 416) {
    return {
      finalUrl, supportsRange: false, length: 0, contentType, etag, lastModified,
      fileName: guessName(res.headers, finalUrl), linearized: false, headBytes: Buffer.alloc(0)
    };
  } else if (res.status === 200) {
    // 200: the host is sending the whole document. Read the head for detection
    // and, if the body ends inside the window, keep the whole file - otherwise
    // the open would download it twice.
    const head = await readHeadBytes(res, headBytes);
    body = head.bytes;
    if (head.complete) fullBody = body;
  }

  const detected = detectLinearization(body);

  return {
    finalUrl,
    supportsRange,
    length: Number.isFinite(length) ? length : null,
    contentType: detected.isPdf ? 'application/pdf' : contentType,
    etag,
    lastModified,
    fileName: guessName(res.headers, finalUrl),
    linearized: detected.linearized,
    pdfVersion: detected.version,
    headBytes: body,
    headStart: 0,
    // Present only when a non-range host's whole body was read during the probe.
    fullBody
  };
}

/** Descriptor from a HEAD response, used only when a ranged GET is refused. */
function descriptorFromHead(res, url) {
  const contentType = (headerOf(res.headers, 'content-type') || '').toLowerCase();
  const lenRaw = headerOf(res.headers, 'content-length');
  const acceptRanges = (headerOf(res.headers, 'accept-ranges') || '').toLowerCase();
  return {
    finalUrl: res.url || url,
    supportsRange: acceptRanges.includes('bytes'),
    length: lenRaw ? Number(lenRaw) : null,
    contentType,
    etag: headerOf(res.headers, 'etag'),
    lastModified: headerOf(res.headers, 'last-modified'),
    fileName: guessName(res.headers, res.url || url),
    linearized: false,
    headBytes: Buffer.alloc(0),
    headStart: 0
  };
}

function guessName(headers, url) {
  const cd = headerOf(headers, 'content-disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
  if (m && m[1]) {
    try {
      return decodeURIComponent(m[1]);
    } catch (_) {
      return m[1];
    }
  }
  return fileNameFromUrl(url);
}

/** Remove `covered` windows from `windows`. Both are `[start, end)` pairs. */
function subtractWindows(windows, covered) {
  let result = windows.map(([a, b]) => [a, b]);
  for (const [ca, cb] of covered) {
    const next = [];
    for (const [a, b] of result) {
      if (cb <= a || ca >= b) {
        next.push([a, b]);
        continue;
      }
      if (a < ca) next.push([a, ca]);
      if (cb < b) next.push([cb, b]);
    }
    result = next;
  }
  return result.filter(([a, b]) => b > a);
}

/**
 * A live remote document: the thing pdf.js reads from, and the only place that
 * decides whether a window comes from memory, from disk, or from the network.
 *
 * Read order for a window: memory, then the persistent cache, then the network
 * for whatever gaps are left. A window that is half-cached therefore costs
 * one request for the missing half, not a full refetch.
 */
class RemoteDocument {
  constructor(descriptor, {
    signal,
    onProgress,
    cache = null,
    metrics = null,
    coalesce = true,
    concurrency = 4,
    scheduler = null,
    readaheadBytes = READAHEAD_BYTES,
    // Speculative fetching (read-ahead, background sweep, tail prefetch). On by
    // default because it is what makes a high-latency open bearable; off for
    // tests and for callers that must issue byte-for-byte predictable traffic.
    speculative = true,
    // The continuous body stream (main/drive-pipe.js), when the caller started
    // one. It is the bulk transport: reads inside its reach wait for the bytes
    // it is already pulling instead of paying another round trip.
    pipe = null,
    log = () => {}
  } = {}) {
    this.descriptor = descriptor;
    this.signal = signal || null;
    this.pipe = pipe || null;
    this.onProgress = onProgress || null;
    this.cache = cache || null;
    this.metrics = metrics || null;
    this.full = null;          // Buffer when the whole file is held
    this.chunks = [];          // [{ start, end, buffer }] for ranged reads, end exclusive
    this.bytesFetched = 0;
    this.closed = false;
    this.fetchPromise = null;  // Deduplicate in-flight full fetches
    this.direction = 1;        // last navigation direction, for read-ahead
    this.readaheadBytes = readaheadBytes;
    this.log = log;
    this._prefetching = new Set();
    // Speculative windows currently in flight, so a demand read that lands
    // inside one waits for it instead of paying for the same bytes twice. With
    // 4 MB sweep windows over a 9 MB document the overlap cost 17% of a full
    // sequential pass.
    this._inflight = new Map(); // "from-to" -> { from, to, promise }
    this._sweepCursor = 0;     // next byte the background fill will ask for
    this._demandEnd = 0;       // furthest byte any demand read has reached
    this._sweeping = false;
    this._demandPending = 0;   // demand reads in flight
    this.speculative = speculative !== false;
    this.coalesce = coalesce !== false;
    this.scheduler = scheduler || null;

    // One queue per document: it owns window coalescing, priority ordering and
    // duplicate suppression. Concurrency is admitted through the shared
    // scheduler's network lane when the caller supplied one, so range traffic
    // cannot crowd out thumbnails or text extraction.
    this.queue = createRangeQueue({
      fetchRange: (start, end, opts) => this.fetchRange(start, end, opts),
      concurrency,
      scheduler: this.scheduler,
      signal: this.signal,
      log
    });
  }

  get length() {
    return this.full ? this.full.length : this.descriptor.length;
  }

  get fetched() {
    return this.bytesFetched + this.pipeBytes;
  }

  /** Bytes the body stream has already delivered over the network. */
  get pipeBytes() {
    if (!this.pipe) return 0;
    return Math.max(0, this.pipe.cursor - this.pipe.base);
  }

  get supportsRange() {
    return !!this.descriptor.supportsRange;
  }

  /** Bytes currently held in memory (not on disk). */
  get resident() {
    return this.full ? this.full.length : this.chunks.reduce((n, c) => n + c.buffer.length, 0);
  }

  /** One HTTP range request. `end` is inclusive, as HTTP spells it. */
  async fetchRange(start, end, opts = {}) {
    if (this.metrics) this.metrics.count('httpRequests');
    const r = await fetch(this.descriptor.finalUrl, {
      headers: { Range: `bytes=${start}-${end}` },
      redirect: 'follow',
      signal: opts.signal || this.signal
    });
    if (r.status === 416) {
      // Range Not Satisfiable (e.g. read past EOF)
      return Buffer.alloc(0);
    }
    if (r.status !== 206 && r.status !== 200) {
      const err = new Error(`Range request failed (HTTP ${r.status})`);
      err.status = r.status;
      throw err;
    }

    if (r.status === 200) {
      // Server returned the full file rather than a partial range.
      this.descriptor.supportsRange = false;
      const all = await this.fetchAll();
      return all.subarray(start, Math.min(end + 1, all.length));
    }

    const buf = Buffer.from(await r.arrayBuffer());
    this.bytesFetched += buf.length;
    if (this.metrics) this.metrics.count('rangeBytes', buf.length);
    if (this.onProgress) {
      const total = this.descriptor.length || null;
      const pct = total ? Math.min(100, Math.round((this.bytesFetched / total) * 100)) : 0;
      this.onProgress({ received: this.bytesFetched, total, percent: pct });
    }
    return buf;
  }

  async fetchAll() {
    if (this.full) return this.full;
    if (this.fetchPromise) return this.fetchPromise;

    if (this.descriptor.length && this.descriptor.length > MAX_FULL_FETCH) {
      throw new Error(
        `This file is ${Math.round(this.descriptor.length / 1048576)} MB and the link does not support partial downloads, so it cannot be streamed.`
      );
    }

    this.fetchPromise = (async () => {
      const r = await fetch(this.descriptor.finalUrl, { redirect: 'follow', signal: this.signal });
      if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);

      const totalHeader = r.headers && r.headers.get ? r.headers.get('content-length') : null;
      const totalBytes = totalHeader ? Number(totalHeader) : (this.descriptor.length || null);
      if (totalBytes && !this.descriptor.length) {
        this.descriptor.length = totalBytes;
      }

      let buf;
      if (r.body && typeof r.body.getReader === 'function') {
        const reader = r.body.getReader();
        const parts = [];
        let received = 0;
        while (true) {
          if (this.closed) {
            try { await reader.cancel(); } catch (_) {}
            break;
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) {
            const part = Buffer.isBuffer(value) ? value : Buffer.from(value);
            parts.push(part);
            received += part.length;
            this.bytesFetched = received;
            if (this.onProgress) {
              const percent = totalBytes ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
              this.onProgress({ received, total: totalBytes, percent });
            }
          }
        }
        buf = Buffer.concat(parts);
      } else if (typeof r.arrayBuffer === 'function') {
        buf = Buffer.from(await r.arrayBuffer());
        this.bytesFetched = buf.length;
        if (this.onProgress) {
          this.onProgress({ received: buf.length, total: buf.length, percent: 100 });
        }
      } else {
        buf = Buffer.alloc(0);
      }

      this.full = buf;
      this.descriptor.length = buf.length;
      // A host without range support still yields a usable cache: one whole-file
      // write makes every later open of this book free.
      if (this.cache && buf.length) {
        void this.cache.store(0, buf).catch(() => {});
      }
      return buf;
    })();

    try {
      return await this.fetchPromise;
    } finally {
      this.fetchPromise = null;
    }
  }

  /** Ask the queue (or the network directly) for an inclusive range. */
  async #request(start, endInclusive, priority) {
    const t0 = this.metrics ? Date.now() : 0;
    let buf;
    if (this.queue) {
      buf = await this.queue.request(start, endInclusive, { priority, signal: this.signal });
    } else {
      buf = await this.fetchRange(start, endInclusive);
    }
    if (this.metrics) this.metrics.time('rangeMs', Date.now() - t0);
    return buf;
  }

  /** Serve [start, stop] inclusive from memory when a chunk covers it. */
  readFromChunks(start, stop) {
    for (const c of this.chunks) {
      if (c.start <= start && c.end > stop) {
        return new Uint8Array(c.buffer.subarray(start - c.start, stop - c.start + 1));
      }
    }
    return null;
  }

  /**
   * Read [from, to) from the body stream's received bytes, waiting for it when
   * the window is inside its reach. Returns null when the caller should use a
   * range request instead - too far ahead, or the stream ended early.
   */
  async #pipeRead(from, to) {
    const pipe = this.pipe;
    if (!pipe || pipe.closed) return null;
    if (from < pipe.base) return null;
    if (to <= pipe.cursor) {
      const ready = pipe.read(from, to);
      if (ready) return Buffer.from(ready);
    }
    if (!pipe.active) return null;
    // A host that will not honour Range has no other transport: the stream is
    // the document, so reach is not a reason to refuse here.
    if (this.descriptor.supportsRange !== false && to > pipe.cursor + PIPE_WAIT_AHEAD) return null;
    const bytes = await pipe.awaitRange(from, to, { budgetMs: PIPE_WAIT_BUDGET_MS });
    return bytes ? Buffer.from(bytes) : null;
  }

  /** Attach a body stream started after the document was constructed. */
  attachPipe(pipe) {
    this.pipe = pipe || null;
    return this;
  }

  remember(start, buffer) {
    if (!buffer || !buffer.length) return;
    this.chunks.push({ start, end: start + buffer.length, buffer });
    this.trimCache();
  }

  /**
   * Read [start, end) bytes.
   *
   * The order matters: memory, then disk, then only the gaps from the network.
   * Every network window is written back to the cache before it is returned, so a
   * network interruption costs the windows that were in flight and nothing more.
   */
  async getBytes(start, end) {
    if (this.closed) throw new Error('Document closed');
    const length = this.length;
    let stop = end - 1;
    if (length != null) stop = Math.min(stop, length - 1);
    if (stop < start) return new Uint8Array(0);

    if (this.full) {
      return new Uint8Array(this.full.subarray(start, Math.min(end, this.full.length)));
    }

    const memory = this.readFromChunks(start, stop);
    if (memory) {
      if (this.metrics) this.metrics.count('memoryBytes', memory.length);
      return memory;
    }

    this.#noteDemand(stop + 1);

    if (this.descriptor.supportsRange === false) {
      // A body stream is still a valid transport for a host that refuses
      // Range: it delivers the document in order, and the reader is walking in
      // order. Only when there is no stream does this become a full fetch.
      const streamed = await this.#pipeRead(start, stop + 1);
      if (streamed && streamed.length) {
        if (this.cache) void this.cache.store(start, streamed).catch(() => {});
        this.remember(start, streamed);
        return new Uint8Array(streamed);
      }
      // Check the cap before pulling anything: a link that cannot do ranges
      // means the whole file lands in RAM.
      if (this.descriptor.length && this.descriptor.length > MAX_FULL_FETCH) {
        throw new Error(
          `This file is ${Math.round(this.descriptor.length / 1048576)} MB and the link does not support partial downloads, so it cannot be streamed.`
        );
      }
      const all = await this.fetchAll();
      if (this.metrics) this.metrics.mark('fullFetch');
      return new Uint8Array(all.subarray(start, Math.min(end, all.length)));
    }

    const windowEnd = stop + 1;
    // What is already local: memory chunks and cached segments, merged. Only the
    // complement is fetched, so a window that straddles two remembered chunks
    // does not refetch the overlap - that overlap was 26% of the transfer in an
    // earlier version of this file.
    let covered = this.#coveredIntervals(start, windowEnd);
    let holes = subtractWindows([[start, windowEnd]], covered);

    // A sweep or prefetch already on the wire for these bytes is not fetched
    // again: wait for it, then read it out of memory. `covered` is recomputed
    // with `holes`, because the bytes that arrived while waiting are filled from
    // memory later and would otherwise be left as zeroes in the returned window -
    // a document that reads as "Invalid PDF structure".
    if (holes.length) {
      const waited = await this.#awaitCoveringHoles(holes);
      if (waited === null) {
        covered = this.#coveredIntervals(start, windowEnd);
        holes = subtractWindows([[start, windowEnd]], covered);
      }
    }

    const out = Buffer.alloc(windowEnd - start);

    if (holes.length) {
      this._demandPending++;
      try {
        await Promise.all(mergeWindows(holes).map(async ([from, to]) => {
          // The stream is already pulling these bytes: waiting for it costs no
          // round trip at all. Only outside its reach does a range request win.
          const streamed = await this.#pipeRead(from, to);
          if (streamed && streamed.length) {
            if (this.cache) void this.cache.store(from, streamed).catch(() => {});
            streamed.copy(out, from - start);
            return;
          }
          const buf = await this.#request(from, to - 1, PRIORITY.visible);
          if (!buf || !buf.length) return;
          buf.copy(out, from - start);
          if (this.cache) void this.cache.store(from, buf).catch(() => {});
        }));
      } finally {
        this._demandPending--;
      }
      if (this.full) {
        return new Uint8Array(this.full.subarray(start, Math.min(end, this.full.length)));
      }
    }

    if (covered.length) {
      const filled = await this.#fillLocal(out, start, covered);
      if (filled.length) {
        // A segment that vanished between the plan and the read: fetch it now
        // rather than returning a window with a hole in it.
        this._demandPending++;
        try {
          await Promise.all(filled.map(async ([from, to]) => {
            const buf = await this.#request(from, to - 1, PRIORITY.visible);
            if (buf && buf.length) buf.copy(out, from - start);
          }));
        } finally {
          this._demandPending--;
        }
      }
    }

    if (holes.length === 0) {
      if (this.metrics) this.metrics.count('cacheHits');
    } else if (covered.length) {
      if (this.metrics) this.metrics.count('partialCacheHits');
    }

    this.remember(start, out);
    this.#readahead(start, stop);
    return new Uint8Array(out);
  }

  /** Local coverage of [start, end): memory chunks plus cached segments. */
  #coveredIntervals(start, end) {
    const spans = [];
    for (const chunk of this.chunks) {
      const from = Math.max(chunk.start, start);
      const to = Math.min(chunk.end, end);
      if (to > from) spans.push([from, to]);
    }
    if (this.cache) {
      for (const seg of this.cache.segments) {
        const from = Math.max(seg.start, start);
        const to = Math.min(seg.end, end);
        if (to > from) spans.push([from, to]);
      }
    }
    return mergeWindows(spans);
  }

  /**
   * Copy locally held spans into `out`. Returns the spans that could not be
   * read (a segment deleted underneath a live document), which the caller
   * refetches instead of silently returning a corrupt window.
   */
  async #fillLocal(out, start, spans) {
    const missing = [];
    for (const [from, to] of spans) {
      const memory = this.readFromChunks(from, to - 1);
      if (memory) {
        Buffer.from(memory.buffer, memory.byteOffset, memory.length).copy(out, from - start);
        if (this.metrics) this.metrics.count('memoryBytes', memory.length);
        continue;
      }
      if (!this.cache) {
        missing.push([from, to]);
        continue;
      }
      const buf = await this.cache.read(from, to).catch(() => null);
      if (buf) {
        buf.copy(out, from - start);
        if (this.metrics) this.metrics.count('cacheBytes', buf.length);
      } else {
        missing.push([from, to]);
      }
    }
    return missing;
  }

  /** Speculatively pull the window just past what the reader asked for. */
  #readahead(start, stop) {
    if (!this.speculative || !this.descriptor.supportsRange) return;
    const forward = this.direction >= 0;
    const from = forward ? stop + 1 : Math.max(0, start - this.readaheadBytes);
    const to = forward ? stop + this.readaheadBytes : start - 1;
    if (to < from) return;
    void this.prefetch(from, to, { priority: PRIORITY.prefetch });
  }

  /**
   * Fetch a window in the background. Never throws and never duplicates an
   * in-flight prefetch, because a page turn can legitimately ask twice.
   */
  prefetch(start, endInclusive, { priority = PRIORITY.prefetch } = {}) {
    if (this.closed) return Promise.resolve();
    const length = this.length;
    if (length != null) endInclusive = Math.min(endInclusive, length - 1);
    if (endInclusive < start || endInclusive < 0) return Promise.resolve();
    // With a body stream running, "prefetch" means "let the stream keep
    // going" - no request, no duplicate bytes. A ranged prefetch on top of the
    // stream transferred the document twice (203% in the regression test).
    if (this.pipe && this.pipe.active && start >= this.pipe.base
        && endInclusive + 1 <= this.pipe.cursor + PIPE_WAIT_AHEAD) {
      this.pipe.nudge(endInclusive + 1 + SWEEP_LOOKAHEAD);
      return Promise.resolve();
    }
    if (!this.descriptor.supportsRange) return Promise.resolve();
    if (!this.speculative && priority !== PRIORITY.visible) return Promise.resolve();
    if (this.readFromChunks(start, endInclusive)) return Promise.resolve();
    if (this.cache) {
      const plan = this.cache.plan(start, endInclusive + 1);
      if (!plan.holes.length) return Promise.resolve();
      return this.#prefetchMissing(plan.holes, priority);
    }
    return this.#prefetchMissing([[start, endInclusive + 1]], priority);
  }

  /**
   * Fetch a speculative window, remembering it and recording it as in flight.
   *
   * `remember` is what makes the win real: a prefetched window that only went to
   * disk was invisible to `readFromChunks`, so the demand read that followed
   * re-downloaded it.
   */
  #speculativeFetch(from, to, priority) {
    const key = `${from}-${to}`;
    const running = this._inflight.get(key);
    if (running) return running.promise;
    const promise = this.#request(from, to - 1, priority)
      .then((buf) => {
        if (buf && buf.length) {
          this.remember(from, buf);
          if (this.cache) void this.cache.store(from, buf).catch(() => {});
          if (this.metrics) this.metrics.count('speculativeBytes', buf.length);
        }
        return buf;
      })
      .catch(() => null)
      .finally(() => this._inflight.delete(key));
    this._inflight.set(key, { from, to, promise });
    return promise;
  }

  /** Resolve once any speculative window covering [from, to) has landed. */
  async #awaitCoveringHoles(holes) {
    if (!this._inflight.size) return holes;
    const waits = [];
    for (const [from, to] of holes) {
      for (const entry of this._inflight.values()) {
        if (entry.from <= from && entry.to >= to) waits.push(entry.promise);
      }
    }
    if (!waits.length) return holes;
    await Promise.all(waits);
    return null;
  }

  #prefetchMissing(holes, priority) {
    const jobs = mergeWindows(holes).map(([from, to]) => {
      const key = `${from}-${to}`;
      if (this._prefetching.has(key)) return Promise.resolve();
      this._prefetching.add(key);
      return this.#speculativeFetch(from, to, priority)
        .then((buf) => {
          if (this.metrics) this.metrics.count('prefetchBytes', buf ? buf.length : 0);
        })
        .finally(() => this._prefetching.delete(key));
    });
    return Promise.all(jobs);
  }

  /**
   * The cross-reference table sits at the end of a non-linearised PDF, so the
   * reader will ask for it first. Asking now, at the moment the book opens,
   * turns that into a request that overlaps the head fetch instead of following
   * it.
   */
  prefetchTail() {
    const length = this.length;
    if (!this.speculative || !length || !this.descriptor.supportsRange) return Promise.resolve();
    // A small document was already read whole by the probe's head window.
    if (length <= PROBE_WINDOW) return Promise.resolve();
    const from = Math.max(0, length - TAIL_WINDOW);
    if (this.metrics) this.metrics.mark('tailRequested');
    // A small document is cheaper to wait for than to ask for twice: the stream
    // reaches the tail within about the time a range request spends waiting for
    // its first byte, and skipping the request keeps the transfer at 100% of
    // the file instead of 120%.
    if (this.pipe && this.pipe.active && length <= PIPE_WAIT_AHEAD * 2) {
      this.pipe.nudge(length);
      if (this.metrics) this.metrics.mark('tailFromStream');
      return Promise.resolve();
    }
    // Straight to the network, even when a body stream is running: pdf.js
    // cannot render page one until it has the cross-reference table, so this is
    // the one window worth an extra request rather than a wait. It is also why
    // the tail is requested exactly once - `#prefetchMissing` deduplicates.
    return this.#prefetchMissing([[from, length]], PRIORITY.adjacent);
  }

  /**
   * Note how far demand has reached, and keep the background fill moving.
   *
   * This is the piece that makes a high-latency link usable. pdf.js walks the
   * page tree in order and its own windows are serialised, so every window it
   * asks for would otherwise cost a full round trip. The sweep walks forward in
   * 1 MB windows behind the demand cursor, so the next windows pdf.js wants are
   * usually already in memory by the time it asks.
   *
   * It is bounded on purpose: never more than SWEEP_LOOKAHEAD ahead of demand,
   * never at a priority that can starve a real read, and it stops dead when the
   * book closes.
   */
  #noteDemand(end) {
    if (end > this._demandEnd) this._demandEnd = end;
    // With a body stream running, the sweep is redundant: the stream is already
    // walking forward at the host's ceiling. All it needs is permission to keep
    // going, which `nudge` grants without another request.
    if (this.pipe && this.pipe.active) {
      // Runway behind demand, not the swept 8 MiB: the stream delivers bytes at
      // the host's ceiling, so 4 MiB is nearly three seconds of buffer for the
      // next page turn, and asking for twice that pulled 23% of a 90 MB book to
      // show its first page.
      this.pipe.nudge(this._demandEnd + PIPE_RUNWAY);
      return;
    }
    if (this.speculative && !this._sweeping) void this.#sweep();
  }

  async #sweep() {
    if (this._sweeping || this.closed) return;
    if (!this.descriptor.supportsRange) return;
    if (this.pipe && this.pipe.active) return;
    this._sweeping = true;
    try {
      while (!this.closed) {
        const length = this.length;
        if (!length) break;
        const horizon = Math.min(length, this._demandEnd + SWEEP_LOOKAHEAD);
        const frontier = Math.ceil(this._demandEnd / SWEEP_WINDOW) * SWEEP_WINDOW;
        this._sweepCursor = Math.max(this._sweepCursor, frontier);
        const windows = [];
        while (windows.length < SWEEP_PARALLEL && this._sweepCursor < horizon) {
          windows.push(this._sweepCursor);
          this._sweepCursor += SWEEP_WINDOW;
        }
        if (!windows.length) break;
        await Promise.all(windows.map((from) => this.#sweepWindow(from, length)));
      }
    } catch (_) {
      // A sweep is speculative: a failure just means demand does the work.
    } finally {
      this._sweeping = false;
    }
  }

  async #sweepWindow(from, length) {
    const to = Math.min(from + SWEEP_WINDOW, length) - 1;
    const holes = subtractWindows([[from, to + 1]], this.#coveredIntervals(from, to + 1));
    for (const [gapFrom, gapTo] of holes) {
      if (this.closed) return;
      const buf = await this.#speculativeFetch(gapFrom, gapTo, PRIORITY.prefetch);
      if (buf && buf.length && this.metrics) this.metrics.count('sweepBytes', buf.length);
    }
  }

  /** Remember which way the reader is going, so read-ahead follows them. */
  setDirection(direction) {
    this.direction = direction >= 0 ? 1 : -1;
  }

  /** Keep the in-memory footprint bounded during long reading sessions. */
  trimCache() {
    let total = this.chunks.reduce((n, c) => n + c.buffer.length, 0);
    while (total > MEMORY_CAP && this.chunks.length > 1) {
      const dropped = this.chunks.shift();
      total -= dropped.buffer.length;
    }
  }

  /** Flush the index and release everything. The disk cache is kept. */
  async close() {
    this.closed = true;
    if (this.queue) this.queue.close();
    if (this.pipe) {
      this.pipe.close();
      this.pipe = null;
    }
    this.full = null;
    this.chunks = [];
    this.bytesFetched = 0;
    this._prefetching.clear();
    if (this.cache) await this.cache.flush().catch(() => {});
  }

  stats() {
    return {
      length: this.length,
      supportsRange: this.supportsRange,
      bytesFetched: this.fetched,
      rangeBytes: this.bytesFetched,
      pipeBytes: this.pipeBytes,
      residentBytes: this.resident,
      cacheBytes: this.cache ? this.cache.bytesCached : 0,
      cacheHits: this.cache ? this.cache.hits : 0,
      cacheMisses: this.cache ? this.cache.misses : 0,
      linearized: !!this.descriptor.linearized,
      sweepCursor: this._sweepCursor,
      demandEnd: this._demandEnd,
      pipe: this.pipe
        ? {
            base: this.pipe.base,
            cursor: this.pipe.cursor,
            length: this.pipe.length,
            demand: this.pipe.demand,
            active: this.pipe.active,
            failed: this.pipe.failed ? this.pipe.failed.message : null
          }
        : null,
      queue: this.queue
        ? { ...this.queue.stats, inFlight: this.queue.inFlight, waiting: this.queue.size }
        : null
    };
  }
}

/** Merge overlapping or touching windows. Input `[start, end)` pairs. */
function mergeWindows(windows) {
  const sorted = windows
    .filter((w) => Array.isArray(w) && w[1] > w[0])
    .slice()
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [start, end] of sorted) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/**
 * Build an object pdf.js can consume directly. pdf.js accepts an object with
 * `length` and `getByteRange` (or a plain array). Using getByteRange keeps
 * fetching lazy, so opening a 200 MB PDF does not read 200 MB.
 */
function pdfSource(doc) {
  const src = {
    length: doc.length,
    async getByteRange(begin, end) {
      const bytes = await doc.getBytes(begin, end);
      return bytes;
    }
  };
  return src;
}

/**
 * Open a streamed document from a share link.
 *
 * Two paths, and the difference is the whole point of the module:
 *
 *   cache hit  - build the descriptor from the cache index. No network on the
 *                open path at all; revalidation happens in the background and
 *                the caller decides what to do if the revision changed.
 *   cache miss - one ranged GET resolves everything (length, revision, range
 *                support, linearisation, head bytes) and the head bytes go into
 *                the cache so page 1 does not fetch them twice.
 *
 * Either way the tail is requested immediately at low priority: pdf.js needs the
 * cross-reference table before it can render anything.
 */
/**
 * Start the tail read in the same round trip as the probe.
 *
 * A non-linearised PDF keeps its cross-reference table at the end, and pdf.js
 * asks for it before anything else. The old order was probe, then tail: two
 * full network latencies before pdf.js could even parse the page tree. Drive
 * charges 1.2-3 s per ranged read, so overlapping them is worth seconds on
 * every open. The request is issued blind (a suffix range needs no length) and
 * is only adopted if its Content-Range agrees with the descriptor.
 */
function startTailRead(url, { signal, bytes = TAIL_WINDOW } = {}) {
  return (async () => {
    const res = await fetchWithRedirects(url, {
      headers: { Range: `bytes=-${bytes}` },
      signal
    });
    if (!res || res.status !== 206) return null;
    const range = parseContentRange(headerOf(res.headers, 'content-range'));
    if (!range || !range.total) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length) return null;
    // A suffix response is only believable if it lands exactly on the end.
    if (range.start + buffer.length !== range.total) return null;
    return { start: range.start, total: range.total, buffer };
  })().catch(() => null);
}

/** Take the early tail if it is still valid, otherwise fetch it the normal way. */
async function adoptEarlyTail(tailPromise, doc, descriptor, cache, metrics) {
  const tail = await tailPromise;
  const usable = tail
    && descriptor.supportsRange
    && descriptor.length
    && tail.total === descriptor.length
    && tail.start < descriptor.length;
  if (!usable) {
    // No range support, an HTML interstitial or a document that changed under
    // us: fall back to the ordinary prefetch so the open still overlaps what it
    // can.
    void doc.prefetchTail();
    return null;
  }
  if (doc.closed) return null;
  doc.remember(tail.start, tail.buffer);
  if (cache) void cache.store(tail.start, tail.buffer).catch(() => {});
  if (metrics) metrics.mark('tailFromParallelRead');
  return tail;
}

/**
 * Open the continuous body stream and derive the descriptor from its headers.
 *
 * Returns null on every condition that means "use the ranged probe instead": a
 * transport error, a non-file status, an HTML interstitial (a Drive login or
 * virus-scan page), or a body with no declared length. The caller then pays the
 * old round trip, which is the correct fallback rather than a wrong guess.
 */
async function tryStreamDescriptor(url, { signal, startByte = 0, cache, metrics, onProgress, log } = {}) {
  let opened;
  try {
    opened = await openBodyStream(url, {
      signal,
      startByte,
      blockSize: SWEEP_WINDOW,
      onBlock: cache ? (start, buffer) => { void cache.store(start, buffer).catch(() => {}); } : null,
      onProgress,
      onEnd: (reason) => { if (log) log(`body stream ${reason}`); }
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    if (log) log(`body stream unavailable: ${err.message}`);
    return null;
  }

  const { stream, response, descriptor } = opened;
  const contentType = descriptor.contentType || '';
  const usable = (descriptor.status === 200 || descriptor.status === 206)
    && !contentType.includes('text/html')
    && Number.isFinite(descriptor.length)
    && descriptor.length > 0;
  if (!usable) {
    stream.close();
    if (metrics) metrics.mark('bodyStreamRejected');
    return null;
  }

  if (metrics) metrics.mark('bodyStream');
  try { rangeHosts.set(new URL(descriptor.finalUrl).host, true); } catch (_) { /* unparseable host */ }

  return {
    stream,
    descriptor: {
      finalUrl: descriptor.finalUrl,
      supportsRange: descriptor.supportsRange,
      length: descriptor.length,
      contentType: contentType || 'application/pdf',
      etag: descriptor.etag || null,
      lastModified: descriptor.lastModified || null,
      fileName: guessName(response.headers, descriptor.finalUrl),
      linearized: null,
      headBytes: null,
      headStart: 0
    }
  };
}

/** First byte offset the document does not already hold locally, or null. */
function firstMissingByte(doc, length) {
  if (!length) return 0;
  const spans = [];
  for (const chunk of doc.chunks) spans.push([chunk.start, chunk.end]);
  if (doc.cache) {
    for (const seg of doc.cache.segments) spans.push([seg.start, seg.end]);
  }
  let at = 0;
  for (const [from, to] of mergeWindows(spans)) {
    if (from > at) return at;
    at = Math.max(at, to);
  }
  return at < length ? at : null;
}

async function openRemote(rawUrl, {
  signal,
  onProgress,
  cache = null,
  metrics = null,
  scheduler = null,
  probeFirst = true,
  // Ignore the cached descriptor even when one exists. Used by the revision
  // check, where the whole point is to ask the host what it has right now.
  forceProbe = false,
  speculative = process.env.FLIPBOOK_STREAM_SPECULATIVE !== '0',
  // Keep one continuous body stream running for the document. This is the
  // transport that actually reaches the host's bandwidth (see the numbers at
  // the top of this file); off only for callers that must issue predictable
  // traffic.
  streamBody = speculative && process.env.FLIPBOOK_STREAM_PIPE !== '0',
  // Size of the first window. Callers that know the document size pass it so a
  // small book is fetched whole in one round trip instead of in pieces.
  headBytes = PROBE_WINDOW,
  log = () => {}
} = {}) {
  const normalized = normalizeShareUrl(rawUrl);
  if (normalized.kind === 'folder') {
    throw new Error('That is a folder link. Add it and every PDF inside is listed.');
  }

  const cached = cache && cache.usable ? cache.descriptor : null;
  let descriptor = null;
  let servedFromCache = false;
  let earlyTail = null;       // tail read started in parallel with the probe
  let wholeInFirstWindow = false;
  let pipe = null;            // continuous body stream, when one is running

  if (cached && cached.length && !forceProbe) {
    descriptor = {
      finalUrl: normalized.url,
      supportsRange: cached.supportsRange !== false,
      length: cached.length,
      contentType: cached.contentType,
      etag: cached.etag,
      lastModified: cached.lastModified,
      fileName: cached.fileName || fileNameFromUrl(normalized.url),
      linearized: null,
      headBytes: null,
      headStart: 0
    };
    servedFromCache = true;
    if (metrics) metrics.mark('descriptorFromCache');
  } else if (probeFirst) {
    // Cold open: the stream *is* the probe. Its response headers carry the size,
    // the range support and the type, and its body is already arriving, so the
    // open no longer costs one round trip before the first byte of the book.
    const streamed = streamBody
      ? await tryStreamDescriptor(normalized.url, { signal, cache, metrics, onProgress, log })
      : null;

    if (streamed) {
      descriptor = streamed.descriptor;
      pipe = streamed.stream;
      assertUsableDescriptor(descriptor);
    } else {
      const tailAbort = new AbortController();
      const abortTail = () => tailAbort.abort();
      if (signal) signal.addEventListener('abort', abortTail, { once: true });
      earlyTail = speculative && hostSupportsRanges(normalized.url)
        ? startTailRead(normalized.url, { signal: tailAbort.signal })
        : null;
      descriptor = await probe(normalized.url, { signal, headBytes });
      if (descriptor.fullBody && descriptor.fullBody.length) {
        // The first window already held the whole document, so the tail would
        // download bytes we have. Drop it and read nothing else.
        abortTail();
        earlyTail = null;
        wholeInFirstWindow = true;
        if (metrics) metrics.mark('wholeDocumentInFirstWindow');
      }
      assertUsableDescriptor(descriptor);
    }

    if (cache) {
      await cache.setMeta({
        url: descriptor.finalUrl,
        etag: descriptor.etag || null,
        lastModified: descriptor.lastModified || null,
        length: descriptor.length,
        contentType: descriptor.contentType,
        fileName: descriptor.fileName,
        supportsRange: descriptor.supportsRange !== false
      }).catch(() => {});
      if (descriptor.headBytes && descriptor.headBytes.length) {
        await cache.store(descriptor.headStart || 0, descriptor.headBytes).catch(() => {});
      }
    }
    if (metrics) metrics.mark(pipe ? 'streamOpen' : 'probe');
  } else {
    throw new Error('No cached copy of this document yet; open it once with the network up.');
  }

  const doc = new RemoteDocument(descriptor, {
    signal,
    onProgress,
    cache,
    metrics,
    scheduler,
    speculative,
    pipe,
    log
  });

  // Reopened from disk with bytes still missing: resume the stream at the first
  // byte the cache does not hold. Without this, every miss after a reopen was a
  // 1 MiB ranged window, which is the slow path this module exists to remove.
  if (!pipe && streamBody && speculative && descriptor.supportsRange && descriptor.length && !descriptor.fullBody) {
    const resumeAt = firstMissingByte(doc, descriptor.length);
    if (resumeAt != null && descriptor.length - resumeAt > 64 * 1024) {
      void tryStreamDescriptor(descriptor.finalUrl, { signal, startByte: resumeAt, cache, metrics, onProgress, log })
        .then((resumed) => {
          if (!resumed) return;
          if (doc.closed) { resumed.stream.close(); return; }
          doc.attachPipe(resumed.stream);
          resumed.stream.nudge(doc._demandEnd + SWEEP_LOOKAHEAD);
        })
        .catch(() => {});
    }
  }

  if (descriptor.fullBody && descriptor.fullBody.length) {
    // A host without range support already gave us the whole file during the
    // probe. Adopt it rather than downloading the same bytes a second time.
    doc.full = descriptor.fullBody;
    doc.descriptor.length = descriptor.fullBody.length;
    doc.bytesFetched = descriptor.fullBody.length;
    if (cache) void cache.store(0, descriptor.fullBody).catch(() => {});
  }

  // The bytes the probe already downloaded belong in memory, not only on disk.
  // They were written to the segment cache but never remembered, so the first
  // page read went back to the network for bytes the open had just fetched -
  // 1 MB, two to five seconds, on every cold open.
  if (!doc.full && descriptor.headBytes && descriptor.headBytes.length) {
    doc.remember(descriptor.headStart || 0, Buffer.from(descriptor.headBytes));
  } else if (!doc.full && servedFromCache && cache) {
    // Reopened from disk: pull the first window into memory so the page tree and
    // page one do not each cost a round trip. A disk read is milliseconds where
    // the network read it replaces was measured at 2-5 s.
    const head = await cache.read(0, Math.min(PROBE_WINDOW, descriptor.length || PROBE_WINDOW)).catch(() => null);
    if (head && head.length) doc.remember(0, head);
  }

  if (earlyTail) {
    // Fire and forget: the reader is about to ask for the tail anyway. Only when
    // speculative fetching is on: with it off the caller has said "do not go to
    // the network for anything I did not ask for", which is exactly what a
    // background tail fetch is.
    void adoptEarlyTail(earlyTail, doc, descriptor, cache, metrics);
  } else if (!wholeInFirstWindow && descriptor.supportsRange && descriptor.length && speculative) {
    void doc.prefetchTail();
  }

  return {
    doc,
    provider: normalized.provider,
    remoteId: normalized.remoteId,
    descriptor,
    cached: servedFromCache
  };
}

/** Reject the descriptors that cannot be read, with a message a user can act on. */
function assertUsableDescriptor(descriptor) {
  if (descriptor.length === 0) {
    // An empty body from Drive almost always means the share settings are not
    // public, not that the file is broken.
    throw new Error(
      'That link returned no file. Check the share setting is "Anyone with the link", and that it points at a file rather than a folder.'
    );
  }
  if (descriptor.html || (descriptor.contentType && descriptor.contentType.includes('text/html'))) {
    throw new Error(
      'That link opens a web page instead of a PDF. Use the file\'s own share link (Share → Copy link) rather than a preview page.'
    );
  }
  if (descriptor.length == null && !descriptor.supportsRange) {
    throw new Error('That link did not report a size and does not support partial downloads.');
  }
  return descriptor;
}

/**
 * Cheap revision check, used to notice a cloud document that changed under a
 * cached copy. A 304 means the cached bytes are still exactly right.
 */
async function revalidate(url, { etag = null, signal = null } = {}) {
  if (!etag) return { checked: false, changed: true };
  const info = await probe(url, { ifNoneMatch: etag, signal, headBytes: 1024 });
  if (info.notModified) return { checked: true, changed: false, length: null };
  return { checked: true, changed: true, length: info.length, etag: info.etag || null };
}

module.exports = {
  normalizeShareUrl,
  listDriveFolder,
  driveFolderInfo,
  clearDriveListingCache,
  fileNameFromUrl,
  probe,
  revalidate,
  openRemote,
  pdfSource,
  RemoteDocument,
  detectLinearization,
  mergeWindows,
  extractDriveDownloadUrl,
  MAX_FULL_FETCH,
  PROBE_WINDOW,
  FULL_OPEN_WINDOW,
  TAIL_WINDOW,
  READAHEAD_BYTES,
  MEMORY_CAP,
  SWEEP_WINDOW,
  SWEEP_PARALLEL,
  SWEEP_LOOKAHEAD,
  PRIORITY
};
