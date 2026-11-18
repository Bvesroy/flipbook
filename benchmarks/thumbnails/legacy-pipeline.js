/*
 * FROZEN COPY of main/thumbnails.js as it existed before the thumbnail engine.
 * Kept only so benchmarks/thumbnails/baseline.js can keep measuring the
 * pipeline that shipped, on the same machine, after the rewrite.
 * Nothing in the application imports this file.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const CMAP_DIR = path.join(pdfjsDir, 'cmaps') + path.sep;
const STANDARD_FONTS_DIR = path.join(pdfjsDir, 'standard_fonts') + path.sep;

const TARGET_WIDTH = 480;
const MAX_HEIGHT = 680;
const MAX_SCALE = 2.0;

function loadCanvas() {
  try {
    return require('canvas');
  } catch (err) {
    return null;
  }
}

/**
 * Byte-range transport for reading local PDF files without loading the
 * full document into memory.
 */
class LocalFileRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  constructor(filePath, length) {
    super(length, null, false, path.basename(filePath));
    this.filePath = filePath;
    this.fd = fs.openSync(filePath, 'r');
    this.closed = false;
  }

  requestDataRange(begin, end) {
    setImmediate(() => {
      if (this.closed || this.fd === null) return;
      try {
        const len = Math.max(0, end - begin);
        const buf = Buffer.alloc(len);
        const bytesRead = fs.readSync(this.fd, buf, 0, len, begin);
        this.onDataRange(begin, new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
      } catch (err) {
        this.onDataRange(begin, new Uint8Array(0));
      }
    });
  }

  close() {
    this.closed = true;
    if (this.fd !== null) {
      try {
        fs.closeSync(this.fd);
      } catch (_) {}
      this.fd = null;
    }
  }
}

/**
 * Byte-range transport for reading remote / cloud-streamed PDFs without
 * downloading the entire document.
 */
class RemoteRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  constructor(remoteDoc, length, fileName) {
    super(length, null, false, fileName || 'remote.pdf');
    this.remoteDoc = remoteDoc;
    this.closed = false;
  }

  requestDataRange(begin, end) {
    setImmediate(async () => {
      if (this.closed || this.remoteDoc.closed) return;
      try {
        const chunk = typeof this.remoteDoc.getBytes === 'function'
          ? await this.remoteDoc.getBytes(begin, end)
          : (typeof this.remoteDoc.readRange === 'function' ? await this.remoteDoc.readRange(begin, end) : new Uint8Array(0));
        this.onDataRange(begin, chunk);
      } catch (err) {
        this.onDataRange(begin, new Uint8Array(0));
      }
    });
  }

  close() {
    this.closed = true;
  }
}

function writeAtomic(targetPath, bufferOrWriteFn) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp-${crypto.randomUUID()}`;
  try {
    if (typeof bufferOrWriteFn === 'function') {
      bufferOrWriteFn(tmpPath);
    } else {
      fs.writeFileSync(tmpPath, bufferOrWriteFn);
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

/**
 * Render page 1 of a PDF into a high-quality PNG thumbnail buffer
 * preserving the original page aspect ratio.
 */
async function renderPage1Thumbnail(docSource, { targetWidth = TARGET_WIDTH, maxHeight = MAX_HEIGHT } = {}) {
  const canvas = loadCanvas();
  if (!canvas) throw new Error('Canvas rendering engine is not available');

  const loadingTask = pdfjsLib.getDocument({
    ...docSource,
    cMapUrl: CMAP_DIR,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONTS_DIR,
    isEvalSupported: false,
    useWorkerFetch: false
  });

  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(1);
    const unscaledVp = page.getViewport({ scale: 1.0 });
    const origWidth = unscaledVp.width || 612;
    const origHeight = unscaledVp.height || 792;
    const aspectRatio = origWidth / origHeight;

    const scale = Math.min(targetWidth / origWidth, maxHeight / origHeight, MAX_SCALE);
    const vp = page.getViewport({ scale });
    const width = Math.max(1, Math.round(vp.width));
    const height = Math.max(1, Math.round(vp.height));

    const c = canvas.createCanvas(width, height);
    const ctx = c.getContext('2d');

    // Fill white background for pages with transparent or missing backgrounds
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);

    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const pngBuf = c.toBuffer('image/png');

    return {
      pngBuf,
      width,
      height,
      aspectRatio,
      origWidth,
      origHeight,
      pageCount: pdf.numPages
    };
  } finally {
    try {
      await pdf.destroy();
    } catch (_) {}
  }
}

/**
 * Render thumbnail for a local PDF file path using byte-range transport.
 * Avoids loading the full file into memory.
 */
async function renderThumbnailForLocalFile(filePath, opts = {}) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`);
  if (stat.size === 0) throw new Error(`Empty PDF file: ${filePath}`);

  const transport = new LocalFileRangeTransport(filePath, stat.size);
  try {
    const docSource = {
      range: transport,
      length: stat.size,
      disableRange: false,
      disableStream: false
    };
    return await renderPage1Thumbnail(docSource, opts);
  } finally {
    transport.close();
  }
}

/**
 * Render thumbnail for a remote / cloud-streamed PDF using byte-range transport.
 * Uses HTTP range requests to read only page 1 and xrefs.
 */
async function renderThumbnailForRemote(url, { openRemoteFn } = {}) {
  const opener = openRemoteFn || require('../../main/stream').openRemote;
  const remoteResult = await opener(url);
  const remoteDoc = remoteResult && remoteResult.doc ? remoteResult.doc : remoteResult;
  const length = remoteDoc.length || (remoteResult.descriptor ? remoteResult.descriptor.length : 0);
  const transport = new RemoteRangeTransport(remoteDoc, length, 'cloud.pdf');
  try {
    const docSource = {
      range: transport,
      length: length,
      disableRange: false,
      disableStream: false
    };
    return await renderPage1Thumbnail(docSource);
  } finally {
    transport.close();
    try {
      if (typeof remoteDoc.close === 'function') {
        remoteDoc.close();
      }
    } catch (_) {}
  }
}

// Global in-flight task deduplicator and concurrency limiter
const inFlightTasks = new Map();
let activeRenders = 0;
const MAX_CONCURRENT_RENDERS = 3;
const renderQueue = [];

function pumpQueue() {
  while (activeRenders < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
    const next = renderQueue.shift();
    activeRenders++;
    next.task()
      .then(next.resolve, next.reject)
      .finally(() => {
        activeRenders--;
        pumpQueue();
      });
  }
}

function scheduleRender(key, renderFn) {
  if (inFlightTasks.has(key)) {
    return inFlightTasks.get(key);
  }

  const promise = new Promise((resolve, reject) => {
    renderQueue.push({
      task: renderFn,
      resolve,
      reject
    });
    pumpQueue();
  }).finally(() => {
    inFlightTasks.delete(key);
  });

  inFlightTasks.set(key, promise);
  return promise;
}

/**
 * Create a ThumbnailManager instance bound to userData and booksDir.
 */
function createThumbnailManager({ userData, booksDir, store }) {
  const thumbnailsDir = path.join(userData, 'thumbnails');
  fs.mkdirSync(thumbnailsDir, { recursive: true });

  function getThumbnailsDir() {
    return thumbnailsDir;
  }

  function readMeta(metaPath) {
    try {
      if (fs.existsSync(metaPath)) {
        return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      }
    } catch (_) {}
    return null;
  }

  function writeMeta(metaPath, data) {
    try {
      writeAtomic(metaPath, Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
    } catch (_) {}
  }

  /**
   * Check if a generated thumbnail file is valid (exists, non-zero, not old placeholder)
   */
  function isCoverValid(coverPath, sourceStat = null) {
    if (!coverPath || typeof coverPath !== 'string') return false;
    try {
      if (!fs.existsSync(coverPath)) return false;
      const st = fs.statSync(coverPath);
      // Old placeholder was <= 450 bytes. Genuine first page PNG is > 1000 bytes.
      if (st.size <= 450) return false;
      if (sourceStat && sourceStat.mtimeMs > st.mtimeMs) {
        return false; // source file was modified after thumbnail was generated
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Get or generate the thumbnail for a library book entry.
   * Caches the result on disk and updates the SQLite book row.
   */
  async function getThumbnailForBook(bookId, { force = false } = {}) {
    if (!store) throw new Error('Store required for getThumbnailForBook');
    const book = store.getBook(bookId);
    if (!book) throw new Error(`Book not found: ${bookId}`);

    const isRemote = book.origin === 'remote' || book.source === 'remote';
    const effectiveLocalPath = book.offline_copy_path && fs.existsSync(book.offline_copy_path)
      ? book.offline_copy_path
      : (!isRemote && book.path && fs.existsSync(book.path) ? book.path : null);

    const destCoverName = `${bookId}.cover.png`;
    const destPath = path.join(booksDir, destCoverName);
    const metaPath = path.join(thumbnailsDir, `book-${bookId}.meta.json`);

    let sourceStat = null;
    if (effectiveLocalPath) {
      try {
        sourceStat = fs.statSync(effectiveLocalPath);
      } catch (_) {}
    }

    // Check if existing cover_path or destPath is valid and fresh
    const existingCover = book.cover_path && fs.existsSync(book.cover_path) ? book.cover_path : destPath;
    if (!force && isCoverValid(existingCover, sourceStat)) {
      const meta = readMeta(metaPath);
      return {
        path: existingCover,
        cached: true,
        width: meta ? meta.width : null,
        height: meta ? meta.height : null,
        aspectRatio: meta ? meta.aspectRatio : null,
        pageCount: meta ? meta.pageCount : book.page_count
      };
    }

    // Generate thumbnail
    const taskKey = `book:${bookId}`;
    return scheduleRender(taskKey, async () => {
      let renderResult = null;
      let usedSource = effectiveLocalPath;

      if (effectiveLocalPath) {
        renderResult = await renderThumbnailForLocalFile(effectiveLocalPath);
      } else if (isRemote && (book.remote_url || book.path)) {
        const streamUrl = book.remote_url || book.path;
        renderResult = await renderThumbnailForRemote(streamUrl);
        usedSource = streamUrl;
      } else {
        throw new Error(`No accessible source for book ${bookId}`);
      }

      writeAtomic(destPath, renderResult.pngBuf);

      const metaData = {
        bookId,
        source: usedSource,
        width: renderResult.width,
        height: renderResult.height,
        aspectRatio: renderResult.aspectRatio,
        origWidth: renderResult.origWidth,
        origHeight: renderResult.origHeight,
        pageCount: renderResult.pageCount,
        renderedAt: Date.now(),
        sourceMtime: sourceStat ? sourceStat.mtimeMs : null,
        sourceSize: sourceStat ? sourceStat.size : null
      };
      writeMeta(metaPath, metaData);

      // Update book row with cover_path and page_count
      try {
        store.updateBook(bookId, {
          coverPath: destPath,
          pageCount: book.page_count || renderResult.pageCount
        });
      } catch (_) {}

      return {
        path: destPath,
        cached: false,
        width: renderResult.width,
        height: renderResult.height,
        aspectRatio: renderResult.aspectRatio,
        pageCount: renderResult.pageCount
      };
    });
  }

  /**
   * Get or generate a thumbnail for an arbitrary local file path (e.g. from folder browsing).
   */
  async function getThumbnailForFile(filePath, { force = false } = {}) {
    if (!filePath || typeof filePath !== 'string') throw new Error('File path required');
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) throw new Error(`File does not exist: ${filePath}`);

    const stat = fs.statSync(resolved);
    const hash = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 16);
    const destPath = path.join(thumbnailsDir, `file-${hash}.png`);
    const metaPath = path.join(thumbnailsDir, `file-${hash}.meta.json`);

    if (!force && fs.existsSync(destPath)) {
      const meta = readMeta(metaPath);
      if (meta && meta.sourceMtime === stat.mtimeMs && meta.sourceSize === stat.size) {
        return {
          path: destPath,
          cached: true,
          width: meta.width,
          height: meta.height,
          aspectRatio: meta.aspectRatio,
          pageCount: meta.pageCount
        };
      }
    }

    const taskKey = `file:${hash}`;
    return scheduleRender(taskKey, async () => {
      const renderResult = await renderThumbnailForLocalFile(resolved);
      writeAtomic(destPath, renderResult.pngBuf);

      const metaData = {
        filePath: resolved,
        width: renderResult.width,
        height: renderResult.height,
        aspectRatio: renderResult.aspectRatio,
        origWidth: renderResult.origWidth,
        origHeight: renderResult.origHeight,
        pageCount: renderResult.pageCount,
        renderedAt: Date.now(),
        sourceMtime: stat.mtimeMs,
        sourceSize: stat.size
      };
      writeMeta(metaPath, metaData);

      return {
        path: destPath,
        cached: false,
        width: renderResult.width,
        height: renderResult.height,
        aspectRatio: renderResult.aspectRatio,
        pageCount: renderResult.pageCount
      };
    });
  }

  /**
   * Get or generate a thumbnail for a remote cloud PDF (e.g. cloud folder file).
   */
  async function getThumbnailForRemoteFile({ url, remoteId }, { force = false } = {}) {
    if (!url && !remoteId) throw new Error('Remote URL or ID required');
    const effectiveUrl = url || `https://drive.google.com/uc?export=download&id=${remoteId}&confirm=t`;
    const hash = crypto.createHash('sha256').update(effectiveUrl).digest('hex').slice(0, 16);
    const destPath = path.join(thumbnailsDir, `remote-${hash}.png`);
    const metaPath = path.join(thumbnailsDir, `remote-${hash}.meta.json`);

    if (!force && fs.existsSync(destPath)) {
      const meta = readMeta(metaPath);
      if (meta) {
        return {
          path: destPath,
          cached: true,
          width: meta.width,
          height: meta.height,
          aspectRatio: meta.aspectRatio,
          pageCount: meta.pageCount
        };
      }
    }

    const taskKey = `remote:${hash}`;
    return scheduleRender(taskKey, async () => {
      const renderResult = await renderThumbnailForRemote(effectiveUrl);
      writeAtomic(destPath, renderResult.pngBuf);

      const metaData = {
        url: effectiveUrl,
        remoteId: remoteId || null,
        width: renderResult.width,
        height: renderResult.height,
        aspectRatio: renderResult.aspectRatio,
        origWidth: renderResult.origWidth,
        origHeight: renderResult.origHeight,
        pageCount: renderResult.pageCount,
        renderedAt: Date.now()
      };
      writeMeta(metaPath, metaData);

      return {
        path: destPath,
        cached: false,
        width: renderResult.width,
        height: renderResult.height,
        aspectRatio: renderResult.aspectRatio,
        pageCount: renderResult.pageCount
      };
    });
  }

  /**
   * Invalidate thumbnail cache for a book or file.
   */
  function invalidate(idOrPath) {
    if (typeof idOrPath === 'number' || /^\d+$/.test(idOrPath)) {
      const id = Number(idOrPath);
      const metaPath = path.join(thumbnailsDir, `book-${id}.meta.json`);
      const destPath = path.join(booksDir, `${id}.cover.png`);
      try { if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath); } catch (_) {}
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (_) {}
    } else if (typeof idOrPath === 'string') {
      const hash = crypto.createHash('sha256').update(path.resolve(idOrPath)).digest('hex').slice(0, 16);
      const metaPath = path.join(thumbnailsDir, `file-${hash}.meta.json`);
      const destPath = path.join(thumbnailsDir, `file-${hash}.png`);
      try { if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath); } catch (_) {}
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (_) {}
    }
  }

  /**
   * Background reconciliation: scan books in library and generate thumbnails
   * for any book whose cover is missing or stale.
   */
  async function reconcileLibraryThumbnails({ onUpdate } = {}) {
    if (!store) return;
    const books = store.listAll({});
    for (const b of books) {
      try {
        const coverValid = isCoverValid(b.cover_path);
        if (!coverValid) {
          getThumbnailForBook(b.id)
            .then((res) => {
              if (onUpdate) onUpdate(b.id, res);
            })
            .catch(() => {});
        }
      } catch (_) {}
    }
  }

  return {
    getThumbnailsDir,
    getThumbnailForBook,
    getThumbnailForFile,
    getThumbnailForRemoteFile,
    invalidate,
    reconcileLibraryThumbnails,
    renderPage1Thumbnail,
    renderThumbnailForLocalFile,
    renderThumbnailForRemote,
    LocalFileRangeTransport,
    RemoteRangeTransport
  };
}

module.exports = {
  createThumbnailManager,
  renderPage1Thumbnail,
  renderThumbnailForLocalFile,
  renderThumbnailForRemote,
  LocalFileRangeTransport,
  RemoteRangeTransport,
  TARGET_WIDTH,
  MAX_HEIGHT,
  MAX_SCALE
};
