// Streams PDFs from a share link without writing them to disk.
//
// pdf.js wants random access, so the ideal is HTTP Range requests: fetch only
// the byte windows it asks for and keep them in memory for the session. Not
// every host honours Range (a Google Drive `uc?export=download` link often
// returns 200 with the whole body and no Accept-Ranges), so each source is
// probed once and falls back to a single full fetch held in memory.
//
// Nothing here ever touches the filesystem. When the book is closed the buffer
// is dropped and the memory is released.

const MAX_FULL_FETCH = 512 * 1024 * 1024; // refuse to pull a whole file beyond this into RAM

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
    const folderMatch = url.pathname.match(/\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)/);
    if (folderMatch) {
      return {
        kind: 'folder',
        url: url.toString(),
        provider: 'gdrive-folder',
        remoteId: folderMatch[1]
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
        url: `https://drive.google.com/uc?export=download&id=${id}&confirm=t`,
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
 * List the PDFs inside a public Drive folder.
 *
 * Drive has no anonymous listing API, but the embedded folder view renders the
 * same contents for "anyone with the link" folders. It is a page of HTML, so we
 * read the entry ids and titles out of it. Only ids are trusted; names are used
 * for display.
 */
async function listDriveFolder(folderId, { signal, includeFolders = false } = {}) {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const res = await fetch(url, { redirect: 'follow', signal });
  if (!res.ok) throw new Error(`Could not read that folder (HTTP ${res.status}).`);
  const html = await res.text();

  if (/Request access|You need access|Sign in/i.test(html) && !/entry-/.test(html)) {
    throw new Error(
      'That folder is not shared publicly. Set it to "Anyone with the link" and try again.'
    );
  }

  // Each entry carries its id in the element id and its name in the title div.
  // The icon class tells a container from a file, which is what makes nested
  // folders navigable instead of flattened away.
  const entries = [];
  const re = /id="entry-([A-Za-z0-9_-]{20,})"([\s\S]*?)(?=id="entry-|$)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const id = m[1];
    const chunk = m[2];
    const titleMatch = chunk.match(/flip-entry-title">([^<]*)</);
    const name = titleMatch ? decodeEntities(titleMatch[1]) : null;
    const isFolder = /\/folder\b|type-folder|application\/vnd\.google-apps\.folder/i.test(chunk);
    entries.push({ id, name, isFolder });
  }

  if (!entries.length) {
    // A genuinely empty folder is a real answer, not a failure. The caller
    // distinguishes the two so the UI can say "this folder is empty" rather
    // than inventing an error.
    return [];
  }

  // Browsing a folder keeps containers so the tree can be entered.
  if (includeFolders) {
    const kept = entries.filter((e) => e.isFolder || !e.name || /\.pdf$/i.test(e.name));
    if (!kept.length) {
      throw new Error(`That folder holds ${entries.length} file(s), but none of them are PDFs.`);
    }
    return kept;
  }

  // Keep the PDFs. An entry with no name is kept, since Drive may omit titles
  // for some layouts and we would rather try than drop a book.
  const pdfs = entries.filter((e) => !e.isFolder && (!e.name || /\.pdf$/i.test(e.name)));
  if (!pdfs.length) {
    throw new Error(`That folder holds ${entries.length} file(s), but none of them are PDFs.`);
  }
  return pdfs;
}

function decodeEntities(str) {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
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
 * Probe a URL once: does it support Range, what is its length, what is it?
 * Returns a small descriptor; never reads the whole body.
 */
async function probe(url, { signal } = {}) {
  let head = null;
  let finalUrl = url;
  let headers = new Headers();

  try {
    head = await fetch(url, { method: 'HEAD', redirect: 'follow', signal });
    finalUrl = head.url || url;
    headers = head.headers;
  } catch (err) {
    // Some hosts fail HEAD requests completely. Fall through to GET.
  }

  const acceptRanges = (headers.get('accept-ranges') || '').toLowerCase();
  const lenRaw = headers.get('content-length');
  let contentType = (headers.get('content-type') || '').toLowerCase();
  let length = lenRaw ? Number(lenRaw) : null;
  let supportsRange = acceptRanges.includes('bytes');

  // If HEAD failed, or didn't confirm Range, or returned HTML (e.g. Google Drive interstitial):
  if (!supportsRange || contentType.includes('text/html') || !head || !head.ok) {
    try {
      const r = await fetch(finalUrl, { headers: { Range: 'bytes=0-1' }, redirect: 'follow', signal });
      finalUrl = r.url || finalUrl;
      const getContentType = (r.headers.get('content-type') || '').toLowerCase();

      if (getContentType.includes('text/html')) {
        const text = await r.text();
        const directUrl = extractDriveDownloadUrl(text, finalUrl);
        if (directUrl && directUrl !== url && directUrl !== finalUrl) {
          return probe(directUrl, { signal });
        }
        contentType = getContentType;
      } else {
        contentType = getContentType || contentType;
        supportsRange = r.status === 206;
        const cr = r.headers.get('content-range');
        if (cr) {
          const m = cr.match(/\/(\d+)/);
          if (m) length = Number(m[1]);
        } else {
          const cl = r.headers.get('content-length');
          if (cl) length = Number(cl);
        }
        if (r.headers.get('etag')) {
          headers.set('etag', r.headers.get('etag'));
        }
        if (r.headers.get('content-disposition')) {
          headers.set('content-disposition', r.headers.get('content-disposition'));
        }
      }
      if (r.body && !r.bodyUsed) {
        try {
          await r.body.cancel();
        } catch (_) {}
      }
    } catch (err) {
      if (!head) throw err;
    }
  }

  return {
    finalUrl,
    supportsRange,
    length: Number.isFinite(length) ? length : null,
    contentType,
    etag: headers.get('etag') || null,
    fileName: guessName(headers, finalUrl)
  };
}

function guessName(headers, url) {
  const cd = headers.get('content-disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
  if (m && m[1]) return decodeURIComponent(m[1]);
  return fileNameFromUrl(url);
}

/**
 * An in-memory byte store with optional range fetching.
 * `getBytes(start, end)` resolves with exactly the requested window.
 */
class RemoteDocument {
  constructor(descriptor, { signal } = {}) {
    this.descriptor = descriptor;
    this.signal = signal;
    this.full = null;          // Buffer when the whole file is held
    this.chunks = [];          // [{ start, end, buffer }] for ranged reads
    this.bytesFetched = 0;
    this.closed = false;
  }

  get length() {
    return this.full ? this.full.length : this.descriptor.length;
  }

  get fetched() {
    return this.bytesFetched;
  }

  async fetchRange(start, end) {
    const r = await fetch(this.descriptor.finalUrl, {
      headers: { Range: `bytes=${start}-${end}` },
      redirect: 'follow',
      signal: this.signal
    });
    if (r.status === 416) {
      // Range Not Satisfiable (e.g. read past EOF)
      return Buffer.alloc(0);
    }
    if (r.status !== 206 && r.status !== 200) {
      throw new Error(`Range request failed (HTTP ${r.status})`);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (r.status === 200) {
      // Server returned the full file rather than a partial range
      this.full = buf;
      this.descriptor.length = buf.length;
      this.descriptor.supportsRange = false;
      this.bytesFetched += buf.length;
      return buf.subarray(start, Math.min(end + 1, buf.length));
    }
    this.bytesFetched += buf.length;
    return buf;
  }

  async fetchAll() {
    if (this.full) return this.full;
    if (this.descriptor.length && this.descriptor.length > MAX_FULL_FETCH) {
      throw new Error(
        `This file is ${Math.round(this.descriptor.length / 1048576)} MB and the link does not support partial downloads, so it cannot be streamed.`
      );
    }
    const r = await fetch(this.descriptor.finalUrl, { redirect: 'follow', signal: this.signal });
    if (!r.ok) throw new Error(`Download failed (HTTP ${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    this.bytesFetched += buf.length;
    this.full = buf;
    this.descriptor.length = buf.length;
    return buf;
  }

  /** Read [start, end) bytes, fetching only what is missing. */
  async getBytes(start, end) {
    if (this.closed) throw new Error('Document closed');
    const stop = end - 1;

    if (this.full) {
      return new Uint8Array(this.full.subarray(start, Math.min(end, this.full.length)));
    }

    if (this.descriptor.length != null && start >= this.descriptor.length) {
      return new Uint8Array(0);
    }

    if (!this.descriptor.supportsRange) {
      // Check the cap before pulling anything: a link that cannot do ranges
      // means the whole file lands in RAM.
      if (this.descriptor.length && this.descriptor.length > MAX_FULL_FETCH) {
        throw new Error(
          `This file is ${Math.round(this.descriptor.length / 1048576)} MB and the link does not support partial downloads, so it cannot be streamed.`
        );
      }
      const all = await this.fetchAll();
      return new Uint8Array(all.subarray(start, Math.min(end, all.length)));
    }

    // Serve from cache when the whole window is already present.
    for (const c of this.chunks) {
      if (c.start <= start && c.end >= stop) {
        const offset = start - c.start;
        return new Uint8Array(c.buffer.subarray(offset, offset + (end - start)));
      }
    }

    const buf = await this.fetchRange(start, stop);
    if (this.full) {
      return new Uint8Array(this.full.subarray(start, Math.min(end, this.full.length)));
    }
    this.chunks.push({ start, end: start + buf.length, buffer: buf });
    this.trimCache();
    return new Uint8Array(buf.subarray(0, Math.min(end - start, buf.length)));
  }

  /** Keep the in-memory footprint bounded during long reading sessions. */
  trimCache() {
    let total = this.chunks.reduce((n, c) => n + c.buffer.length, 0);
    const CAP = 64 * 1024 * 1024;
    while (total > CAP && this.chunks.length > 1) {
      const dropped = this.chunks.shift();
      total -= dropped.buffer.length;
    }
  }

  close() {
    this.closed = true;
    this.full = null;
    this.chunks = [];
    this.bytesFetched = 0;
  }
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

/** Open a streamed document from a share link. */
async function openRemote(rawUrl, { signal } = {}) {
  const normalized = normalizeShareUrl(rawUrl);
  if (normalized.kind === 'folder') {
    throw new Error('That is a folder link. Add it and every PDF inside is listed.');
  }
  const descriptor = await probe(normalized.url, { signal });
  if (descriptor.length === 0) {
    // An empty body from Drive almost always means the share settings are not
    // public, not that the file is broken.
    throw new Error(
      'That link returned no file. Check the share setting is "Anyone with the link", and that it points at a file rather than a folder.'
    );
  }
  if (descriptor.contentType && descriptor.contentType.includes('text/html')) {
    throw new Error(
      'That link opens a web page instead of a PDF. Use the file\'s own share link (Share → Copy link) rather than a preview page.'
    );
  }
  const doc = new RemoteDocument(descriptor, { signal });
  return { doc, provider: normalized.provider, remoteId: normalized.remoteId, descriptor };
}

module.exports = {
  normalizeShareUrl,
  listDriveFolder,
  fileNameFromUrl,
  probe,
  openRemote,
  pdfSource,
  RemoteDocument,
  extractDriveDownloadUrl,
  MAX_FULL_FETCH
};
