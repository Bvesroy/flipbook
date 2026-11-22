/* ============================================================================
   Text cache.

   One directory per document, one file per page, one small manifest. That layout
   is chosen for three properties this feature cannot do without:

     * lazy page reads — showing page 300 of a 900-page book reads one file, not
       a 900-page JSON;
     * incremental writes — a page is persisted the moment it is extracted, so
       closing the reader mid-book loses nothing and the next open resumes with
       every page it already had;
     * cheap invalidation — the manifest carries the file fingerprint and the
       cache version. A changed file, or a changed page-record shape, discards the
       cache instead of half-trusting it.

   Nothing here is on a hot path: the engine keeps an in-memory LRU in front of
   this, and only a miss reaches the disk.
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');

const { TEXT_VERSION } = require('./contracts');

function atomicWrite(file, data) {
  const tmp = `${file}.tmp`;
  return fs.promises.writeFile(tmp, data).then(() => fs.promises.rename(tmp, file));
}

function createTextCache({ cacheDir, logger = () => {} } = {}) {
  if (!cacheDir) throw new Error('createTextCache needs a cacheDir');
  const manifests = new Map(); // docId -> manifest (authoritative in-memory copy)

  const dirFor = (docId) => path.join(cacheDir, String(docId));
  const pagesDir = (docId) => path.join(dirFor(docId), 'p');
  const pagePath = (docId, n) => path.join(pagesDir(docId), `${String(n).padStart(5, '0')}.json`);
  const manifestPath = (docId) => path.join(dirFor(docId), 'manifest.json');
  const searchPath = (docId) => path.join(dirFor(docId), 'search.json');

  async function ensureDir(docId) {
    await fs.promises.mkdir(pagesDir(docId), { recursive: true });
  }

  /**
   * Load a manifest, or return null when there is none for this fingerprint and
   * version. `fingerprint` is optional: pass it to require an exact match.
   */
  async function loadManifest(docId, fingerprint = null) {
    if (manifests.has(docId)) {
      const cached = manifests.get(docId);
      if (!fingerprint) return cached;
      if (cached.fingerprint && cached.fingerprint.size === fingerprint.size
        && cached.fingerprint.mtimeMs === fingerprint.mtimeMs) return cached;
      return null;
    }
    let raw;
    try {
      raw = await fs.promises.readFile(manifestPath(docId), 'utf8');
    } catch (err) {
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return null;
    }
    if (!parsed || parsed.v !== TEXT_VERSION || parsed.docId !== String(docId)) return null;
    if (fingerprint && (!parsed.fingerprint
      || parsed.fingerprint.size !== fingerprint.size
      || parsed.fingerprint.mtimeMs !== fingerprint.mtimeMs)) return null;
    parsed.pages = parsed.pages && typeof parsed.pages === 'object' ? parsed.pages : {};
    manifests.set(docId, parsed);
    return parsed;
  }

  function createManifest(docId, { fingerprint = null, pageCount = 0 } = {}) {
    const manifest = {
      v: TEXT_VERSION,
      docId: String(docId),
      fingerprint,
      pageCount,
      pages: {},
      updatedAt: new Date().toISOString()
    };
    manifests.set(docId, manifest);
    return manifest;
  }

  async function saveManifest(docId) {
    const manifest = manifests.get(docId);
    if (!manifest) return;
    manifest.updatedAt = new Date().toISOString();
    await ensureDir(docId);
    await atomicWrite(manifestPath(docId), JSON.stringify(manifest));
  }

  /** Read one cached page record, or null. A record whose shape does not match
   *  the current contract is treated as absent rather than passed to a caller
   *  that expects `items` to be a list of tuples. */
  async function readPage(docId, n) {
    const manifest = manifests.get(docId);
    if (manifest && !manifest.pages[n]) return null;
    let raw;
    try {
      raw = await fs.promises.readFile(pagePath(docId, n), 'utf8');
    } catch (err) {
      return null;
    }
    try {
      const record = JSON.parse(raw);
      if (!record || record.n !== n || typeof record.text !== 'string'
        || !Array.isArray(record.items) || !Array.isArray(record.lines)) return null;
      record.fromCache = true;
      return record;
    } catch (err) {
      return null;
    }
  }

  async function writePage(docId, page) {
    if (!page || !Number.isFinite(page.n)) return;
    const manifest = manifests.get(docId) || createManifest(docId);
    await ensureDir(docId);
    // Geometry is the bulk of a page record and the reason it is stored as JSON:
    // readable in a debugger, and cheap enough at ~8–25 KB a page.
    await atomicWrite(pagePath(docId, page.n), JSON.stringify(page));
    manifest.pages[page.n] = {
      k: page.kind || null,
      s: page.src || 'native',
      c: Number.isFinite(page.conf) ? Math.round(page.conf * 1000) / 1000 : null
    };
    manifest.updatedAt = new Date().toISOString();
  }

  async function readSearch(docId) {
    try {
      const raw = await fs.promises.readFile(searchPath(docId), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.v !== TEXT_VERSION) return null;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  async function writeSearch(docId, index) {
    await ensureDir(docId);
    await atomicWrite(searchPath(docId), JSON.stringify({ v: TEXT_VERSION, ...index }));
  }

  async function remove(docId) {
    manifests.delete(docId);
    try {
      await fs.promises.rm(dirFor(docId), { recursive: true, force: true });
    } catch (err) {
      logger(`text cache: could not remove ${docId}: ${err && err.message}`);
    }
  }

  function summarize(docId) {
    const manifest = manifests.get(docId);
    if (!manifest) return { pages: 0, kinds: {}, ocrPages: 0, pageCount: 0, cached: false };
    const kinds = {};
    let ocrPages = 0;
    for (const key of Object.keys(manifest.pages)) {
      const entry = manifest.pages[key];
      const kind = entry.k || 'unknown';
      kinds[kind] = (kinds[kind] || 0) + 1;
      if (entry.s === 'ocr') ocrPages += 1;
    }
    return {
      pages: Object.keys(manifest.pages).length,
      kinds,
      ocrPages,
      pageCount: manifest.pageCount,
      cached: true
    };
  }

  /** Drop whole documents, oldest first, until the cache fits its budget. */
  async function prune({ maxDocuments = 12, maxBytes = 512 * 1024 * 1024 } = {}) {
    let names;
    try {
      names = await fs.promises.readdir(cacheDir);
    } catch (err) {
      return { removed: 0 };
    }
    const entries = [];
    let bytes = 0;
    for (const name of names) {
      const dir = path.join(cacheDir, name);
      try {
        const stat = await fs.promises.stat(dir);
        if (!stat.isDirectory()) continue;
        let size = 0;
        const pages = await fs.promises.readdir(path.join(dir, 'p')).catch(() => []);
        for (const p of pages) {
          const s = await fs.promises.stat(path.join(dir, 'p', p)).catch(() => null);
          if (s) size += s.size;
        }
        const m = await fs.promises.stat(path.join(dir, 'manifest.json')).catch(() => null);
        if (m) size += m.size;
        bytes += size;
        entries.push({ name, dir, size, mtime: stat.mtimeMs });
      } catch (err) { /* vanished mid-scan */ }
    }
    entries.sort((a, b) => a.mtime - b.mtime);
    let removed = 0;
    let idx = 0;
    while (idx < entries.length && (entries.length - removed > maxDocuments || bytes > maxBytes)) {
      const entry = entries[idx++];
      try {
        await fs.promises.rm(entry.dir, { recursive: true, force: true });
        bytes -= entry.size;
        manifests.delete(entry.name);
        removed += 1;
      } catch (err) { /* already gone */ }
    }
    return { removed, bytes };
  }

  async function stats() {
    let docs = 0;
    let pages = 0;
    let bytes = 0;
    let names = [];
    try { names = await fs.promises.readdir(cacheDir); } catch (err) { return { documents: 0, pages: 0, bytes: 0 }; }
    for (const name of names) {
      const dir = path.join(cacheDir, name);
      const pagesFound = await fs.promises.readdir(path.join(dir, 'p')).catch(() => null);
      if (!pagesFound) continue;
      docs += 1;
      pages += pagesFound.length;
      for (const p of pagesFound) {
        const s = await fs.promises.stat(path.join(dir, 'p', p)).catch(() => null);
        if (s) bytes += s.size;
      }
    }
    return { documents: docs, pages, bytes };
  }

  return {
    dirFor,
    pagePath,
    loadManifest,
    createManifest,
    saveManifest,
    readPage,
    writePage,
    readSearch,
    writeSearch,
    remove,
    summarize,
    prune,
    stats,
    evictManifest: (docId) => manifests.delete(docId)
  };
}

module.exports = { createTextCache };
