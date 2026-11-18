/* ============================================================================
   PDFDocumentIndexer.

   One document, one index, on disk, keyed by the file's identity. Reopening a
   book reuses the index; editing the file invalidates it; nothing is ever
   written next to the reader's PDF.

   Build pipeline and why each step is where it is:

     extract   pdf.js on the main process, page by page. Slow for a 900-page book
               (seconds to a minute), which is why every page is appended to a
               `.partial` file as it is finished: closing the reader mid-index
               loses nothing, and the next open resumes at the next page.
     chunk     pure string work over the extracted pages.
     embed     optional. Batched, abortable, and *allowed to fail*: a machine with
               no embedding model still gets BM25 retrieval, and the index records
               that it is keyword-only so the UI can say so instead of implying
               semantic search ran.
     publish   atomic rename of the finished index, then the `.partial` goes away.

   Indexing never runs on the render thread and never blocks a page render: the
   only coupling is a progress event.
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { INDEX_VERSION, LIMITS } = require('./contracts');
const { extractDocument } = require('./extract');
const { buildChunks, listSections } = require('./chunk');

function abortError() {
  const err = new Error('Indexing cancelled');
  err.code = 'aborted';
  return err;
}

/** Identity of a file's contents, cheap enough to run on every open.
 *
 *  Size plus mtime alone is not enough (a replaced file can preserve both), and a
 *  full hash of a 300 MB scan is not cheap. Hashing the first and last 256 KiB
 *  plus the size and mtime catches every realistic edit while reading 0.5 MB. */
async function fileFingerprint(filePath) {
  const stat = await fs.promises.stat(filePath);
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const span = 256 * 1024;
    const first = Buffer.alloc(Math.min(span, stat.size));
    await handle.read(first, 0, first.length, 0);
    const lastLen = Math.min(span, stat.size);
    const last = Buffer.alloc(lastLen);
    if (lastLen > 0) await handle.read(last, 0, lastLen, Math.max(0, stat.size - lastLen));
    const hash = crypto.createHash('sha256');
    hash.update(String(stat.size));
    hash.update(String(Math.round(stat.mtimeMs)));
    hash.update(first);
    hash.update(last);
    return {
      docId: hash.digest('hex').slice(0, 32),
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      filePath
    };
  } finally {
    await handle.close();
  }
}

function createIndexer({
  cacheDir,
  ocr = null,
  getEmbedder = async () => null,
  onProgress = () => {},
  logger = () => {},
  extract = extractDocument,
  embedBatchSize = LIMITS.embedBatchSize,
  maxCachedIndexes = 40
} = {}) {
  if (!cacheDir) throw new Error('createIndexer needs a cacheDir');

  const inFlight = new Map();     // docId -> Promise<index>
  const memory = new Map();       // docId -> index (most recent few)

  const indexPath = (docId) => path.join(cacheDir, `${docId}.json`);
  const partialPath = (docId) => path.join(cacheDir, `${docId}.partial.jsonl`);

  async function ensureDir() {
    await fs.promises.mkdir(cacheDir, { recursive: true });
  }

  async function readIndex(docId) {
    if (memory.has(docId)) return memory.get(docId);
    try {
      const raw = await fs.promises.readFile(indexPath(docId), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed.version !== INDEX_VERSION) return null;
      remember(docId, parsed);
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function remember(docId, index) {
    memory.set(docId, index);
    if (memory.size > 3) {
      const oldest = memory.keys().next().value;
      if (oldest !== docId) memory.delete(oldest);
    }
  }

  async function writeAtomic(target, data) {
    const tmp = `${target}.tmp`;
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, target);
  }

  /** Read back a `.partial` file from an interrupted build. */
  async function readPartial(docId) {
    const file = partialPath(docId);
    let raw;
    try {
      raw = await fs.promises.readFile(file, 'utf8');
    } catch (err) {
      return null;
    }
    const lines = raw.split('\n').filter(Boolean);
    const pages = [];
    let meta = null;
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        if (row.__meta) meta = row.__meta;
        else if (row.page) pages.push(row.page);
      } catch (err) {
        // A half-written last line is expected after a crash; ignore it.
      }
    }
    if (!pages.length) return null;
    return { meta, pages };
  }

  async function clear(docId) {
    memory.delete(docId);
    for (const file of [indexPath(docId), partialPath(docId)]) {
      try { await fs.promises.unlink(file); } catch (err) { /* already gone */ }
    }
  }

  async function clearAll() {
    memory.clear();
    try {
      const names = await fs.promises.readdir(cacheDir);
      for (const name of names) {
        if (!/\.(json|jsonl)$/.test(name)) continue;
        try { await fs.promises.unlink(path.join(cacheDir, name)); } catch (err) { /* already gone */ }
      }
    } catch (err) { /* nothing cached */ }
  }

  /** Drop the least recently written indexes beyond the cap. */
  async function prune() {
    try {
      const names = (await fs.promises.readdir(cacheDir)).filter((n) => n.endsWith('.json'));
      if (names.length <= maxCachedIndexes) return;
      const stats = await Promise.all(names.map(async (name) => ({
        name,
        mtime: (await fs.promises.stat(path.join(cacheDir, name))).mtimeMs
      })));
      stats.sort((a, b) => a.mtime - b.mtime);
      for (const entry of stats.slice(0, stats.length - maxCachedIndexes)) {
        try { await fs.promises.unlink(path.join(cacheDir, entry.name)); } catch (err) { /* already gone */ }
      }
    } catch (err) { /* a full cache is not a failure */ }
  }

  /**
   * Build (or resume building) an index.
   *
   * @returns {Promise<Object>} the finished index
   */
  async function build({ filePath, docId = null, title = null, signal = null, force = false } = {}) {
    const fingerprint = await fileFingerprint(filePath);
    const id = docId || fingerprint.docId;
    if (inFlight.has(id)) return inFlight.get(id);

    const run = (async () => {
      await ensureDir();
      if (!force) {
        const cached = await readIndex(id);
        if (cached && cached.fingerprint && cached.fingerprint.size === fingerprint.size && cached.fingerprint.mtimeMs === fingerprint.mtimeMs) {
          onProgress({ docId: id, phase: 'cached', percent: 1, pages: cached.pageCount, page: cached.pageCount });
          return cached;
        }
      }

      const partialFile = partialPath(id);
      const resumed = force ? null : await readPartial(id);
      if (force) {
        try { await fs.promises.unlink(partialFile); } catch (err) { /* nothing to clear */ }
      }

      const pages = resumed ? resumed.pages.slice() : [];
      const startPage = pages.length + 1;
      if (!resumed) {
        await writeAtomic(partialFile, `${JSON.stringify({ __meta: { docId: id, filePath, title, version: INDEX_VERSION, startedAt: new Date().toISOString() } })}\n`);
      }

      onProgress({ docId: id, phase: 'extract', page: pages.length, pages: pages.length, percent: 0 });

      // ---- extract -------------------------------------------------------
      let pageCount = resumed && resumed.meta && resumed.meta.pageCount ? resumed.meta.pageCount : null;
      const result = await extract({
        filePath,
        fromPage: startPage,
        signal,
        ocr,
        onProgress: (p) => {
          onProgress({ docId: id, phase: 'extract', page: p.page, pages: p.pages, percent: Math.min(0.9, p.page / Math.max(1, p.pages)) });
        }
      });
      pageCount = result.pageCount;
      for (const page of result.pages) {
        pages.push(page);
        // Appended as it is produced: a closed window resumes at this page
        // instead of re-reading the whole book.
        await fs.promises.appendFile(partialFile, `${JSON.stringify({ page })}\n`);
      }
      if (signal && signal.aborted) throw abortError();

      // ---- chunk ---------------------------------------------------------
      onProgress({ docId: id, phase: 'chunk', percent: 0.9, pages: pageCount || pages.length, page: pages.length });
      const chunks = buildChunks(pages);
      const sections = listSections(pages);

      // ---- embed (optional, degradable) ----------------------------------
      let embedding = null;
      let embeddingError = null;
      const embedder = await getEmbedder();
      if (embedder && chunks.length) {
        try {
          const vectors = [];
          for (let i = 0; i < chunks.length; i += embedBatchSize) {
            if (signal && signal.aborted) throw abortError();
            const batch = chunks.slice(i, i + embedBatchSize);
            const res = await embedder.provider.embed({
              texts: batch.map((c) => `${c.section ? `${c.section}. ` : ''}${c.text}`),
              signal
            });
            for (const vec of res.vectors) vectors.push(vec.map((v) => Math.round(v * 100000) / 100000));
            onProgress({
              docId: id,
              phase: 'embed',
              percent: 0.9 + 0.09 * Math.min(1, (i + batch.length) / chunks.length),
              pages: pageCount || pages.length,
              page: pages.length,
              embedded: Math.min(chunks.length, i + batch.length),
              chunks: chunks.length
            });
          }
          if (vectors.length === chunks.length) {
            chunks.forEach((chunk, i) => { chunk.vec = vectors[i]; });
            embedding = { providerId: embedder.id, model: embedder.model, dimensions: vectors[0] ? vectors[0].length : 0 };
          }
        } catch (err) {
          if (err && err.code === 'aborted') throw err;
          embeddingError = err && err.message ? err.message : String(err);
          logger(`index ${id}: embeddings skipped (${embeddingError})`);
        }
      }

      const ocrPages = pages.filter((p) => p.ocr).map((p) => p.n);
      const index = {
        version: INDEX_VERSION,
        docId: id,
        title: title || path.basename(filePath),
        filePath,
        fingerprint: { size: fingerprint.size, mtimeMs: fingerprint.mtimeMs },
        builtAt: new Date().toISOString(),
        pageCount: pageCount || pages.length,
        pages,
        chunks,
        sections,
        embedding,
        embeddingError,
        ocrPages,
        stats: {
          chars: pages.reduce((n, p) => n + (p.text ? p.text.length : 0), 0),
          chunkCount: chunks.length,
          textPages: pages.filter((p) => (p.text || '').length > 40).length
        }
      };

      await ensureDir();
      await writeAtomic(indexPath(id), JSON.stringify(index));
      try { await fs.promises.unlink(partialFile); } catch (err) { /* nothing to remove */ }
      remember(id, index);
      onProgress({ docId: id, phase: 'done', percent: 1, pages: index.pageCount, page: index.pageCount });
      void prune();
      return index;
    })();

    inFlight.set(id, run);
    try {
      return await run;
    } finally {
      inFlight.delete(id);
    }
  }

  /** Cache-first: reuse a valid index, build one otherwise. */
  async function ensure({ filePath, docId = null, title = null, signal = null } = {}) {
    const fingerprint = await fileFingerprint(filePath);
    const id = docId || fingerprint.docId;
    const cached = await readIndex(id);
    if (cached && cached.fingerprint && cached.fingerprint.size === fingerprint.size && cached.fingerprint.mtimeMs === fingerprint.mtimeMs) {
      onProgress({ docId: id, phase: 'cached', percent: 1, pages: cached.pageCount, page: cached.pageCount });
      return cached;
    }
    return build({ filePath, docId: id, title, signal });
  }

  async function status(docId) {
    const index = await readIndex(docId);
    if (!index) {
      let partial = false;
      try {
        const stat = await fs.promises.stat(partialPath(docId));
        partial = stat.size > 3;
      } catch (err) { partial = false; }
      return { indexed: false, partial, docId };
    }
    return {
      indexed: true,
      docId,
      pageCount: index.pageCount,
      chunkCount: index.chunks ? index.chunks.length : 0,
      builtAt: index.builtAt,
      embedding: index.embedding,
      embeddingError: index.embeddingError || null,
      ocrPages: index.ocrPages || [],
      partial: false
    };
  }

  return {
    ensure,
    build,
    status,
    readIndex,
    clear,
    clearAll,
    prune,
    cacheDir,
    indexPath,
    partialPath,
    fingerprint: fileFingerprint,
    has: async (docId) => !!(await readIndex(docId)),
    isBuilding: (docId) => inFlight.has(docId)
  };
}

module.exports = { createIndexer, fileFingerprint };
