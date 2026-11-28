const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const {
  SUPPORTED_BOOK_EXTENSIONS,
  isSupportedBookFile,
  detectBookFormat,
  walkBooks,
  extractBasicBookMetadata
} = require('./book-formats');

const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const CMAP_DIR = path.join(pdfjsDir, 'cmaps') + path.sep;
const STANDARD_FONTS_DIR = path.join(pdfjsDir, 'standard_fonts') + path.sep;

const TARGET_WIDTH = 480;
const MAX_HEIGHT = 680;
const MAX_SCALE = 2.0;

const PLACEHOLDER_COVER_WIDTH = 120;
const PLACEHOLDER_COVER_HEIGHT = 160;
const PLACEHOLDER_COVER_B64 = 'iVBORw0KGgoAAAANSUhEUgAAADIAAABLCAYAAAAyEtS4AAAABmJLR0QA/wD/AP+gvaeTAAAAd0lEQVRoge3PwQ2AIADAQGD/KX3xdANdwsQL6U3QzmvfzzjA+jvgK41oGtE0omlE04imEU0jmkY0jWga0TSiaUTTiKYRTSOaRjSNaBrRNKJpRNOIphFNI5pGNI1oGtE0omlE04imEU0jmkY0jWga0TSiaURzzMgLtsUET1sqatoAAAAASUVORK5CYII=';

function loadCanvas() {
  try {
    return require('canvas');
  } catch (err) {
    return null;
  }
}

/**
 * Byte-range transport for local files so large PDFs are never read whole into memory.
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

function getBooksDir(userDataPath) {
  return path.join(userDataPath, 'books');
}

function resolveBooksDir(booksDir) {
  if (booksDir) return booksDir;
  if (process.versions.electron) {
    return getBooksDir(require('electron').app.getPath('userData'));
  }
  return path.join(os.homedir(), '.flipbook', 'books');
}

function placeholderCover() {
  const canvas = loadCanvas();
  if (!canvas) return Buffer.from(PLACEHOLDER_COVER_B64, 'base64');
  const c = canvas.createCanvas(PLACEHOLDER_COVER_WIDTH, PLACEHOLDER_COVER_HEIGHT);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, PLACEHOLDER_COVER_WIDTH, PLACEHOLDER_COVER_HEIGHT);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, PLACEHOLDER_COVER_WIDTH - 2, PLACEHOLDER_COVER_HEIGHT - 2);
  return c.toBuffer('image/png');
}

async function renderFirstPageCover(pdf) {
  const canvas = loadCanvas();
  if (!canvas) return null;
  const page = await pdf.getPage(1);
  const unscaledVp = page.getViewport({ scale: 1.0 });
  const origWidth = unscaledVp.width || 612;
  const origHeight = unscaledVp.height || 792;
  const aspectRatio = origWidth / origHeight;

  const scale = Math.min(TARGET_WIDTH / origWidth, MAX_HEIGHT / origHeight, MAX_SCALE);
  const viewport = page.getViewport({ scale });
  const width = Math.max(1, Math.round(viewport.width));
  const height = Math.max(1, Math.round(viewport.height));

  const c = canvas.createCanvas(width, height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  const pngBuf = c.toBuffer('image/png');
  return { pngBuf, width, height, aspectRatio };
}

/**
 * Extract metadata and render page 1 cover.
 * Accepts either a file path string or Uint8Array/Buffer.
 * When given a file path, uses byte-range transport to avoid loading large files into memory.
 */
async function extractMetadata(input) {
  let pageCount = null;
  let coverPng = null;
  let width = null;
  let height = null;
  let aspectRatio = null;

  let transport = null;
  let docSource = null;

  if (typeof input === 'string') {
    const stat = fs.statSync(input);
    transport = new LocalFileRangeTransport(input, stat.size);
    docSource = {
      range: transport,
      length: stat.size,
      disableRange: false,
      disableStream: false
    };
  } else {
    docSource = { data: input };
  }

  try {
    const pdf = await pdfjsLib.getDocument({
      ...docSource,
      useWorkerFetch: false,
      isEvalSupported: false,
      cMapUrl: CMAP_DIR,
      cMapPacked: true,
      standardFontDataUrl: STANDARD_FONTS_DIR
    }).promise;

    try {
      pageCount = pdf.numPages;
      try {
        const coverResult = await renderFirstPageCover(pdf);
        if (coverResult) {
          coverPng = coverResult.pngBuf;
          width = coverResult.width;
          height = coverResult.height;
          aspectRatio = coverResult.aspectRatio;
        }
      } catch (err) {
        coverPng = null;
      }
    } finally {
      await pdf.destroy();
    }
  } catch (err) {
    pageCount = null;
  } finally {
    if (transport) transport.close();
  }

  if (pageCount == null) {
    try {
      const data = typeof input === 'string' ? fs.readFileSync(input) : input;
      const doc = await PDFDocument.load(data);
      pageCount = doc.getPageCount();
    } catch (err) {
      pageCount = null;
    }
  }

  return { pageCount, coverPng, width, height, aspectRatio };
}

function writeAtomic(targetPath, writeFn) {
  const tmpPath = `${targetPath}.tmp-${crypto.randomUUID()}`;
  try {
    writeFn(tmpPath);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    unlinkIfExists(tmpPath);
    throw err;
  }
}

function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

/**
 * Filenames live in a 255-byte limit, and a download from a catalogue can spend
 * all of it on the title, the authors, the year, the publisher and a content
 * hash before the extension. Importing adds a timestamp, a random tag and — for
 * the moment between writing and renaming — a `.tmp-<uuid>` suffix, so a name
 * that already fits in the source folder can still overflow in the library.
 * Everything worth reading lives in the book's title column, so the file name is
 * allowed to be a shortened version of it.
 */
const NAME_BYTE_BUDGET = 200; // 255, less the atomic-write suffix and slack

function safeFileName(base, reservedBytes = 0) {
  const raw = String(base || '');
  const ext = path.extname(raw).slice(0, 16);
  const rawStem = path.basename(raw, path.extname(raw));
  const budget = Math.max(24, NAME_BYTE_BUDGET - reservedBytes - Buffer.byteLength(ext));
  let stem = '';
  let bytes = 0;
  for (const ch of rawStem) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > budget) break;
    stem += ch;
    bytes += size;
  }
  stem = stem
    .replace(/[\u0000-\u001f\u007f/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/, '');
  return `${stem || 'book'}${ext}`;
}

/** SHA-256 of a file, streamed so a 400-page PDF costs no more memory than a small one. */
function hashFile(filePath) {
  return new Promise((resolve) => {
    let hash;
    try {
      hash = crypto.createHash('sha256');
    } catch (_) {
      resolve(null);
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', () => resolve(null));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * The book this file already is, if it is one.
 *
 * Importing copies the file into the library, so the same PDF picked twice has
 * two different paths and looks new every time. Path equality cannot answer
 * this; content can. Only books of exactly the same byte length are hashed, so
 * the usual case — a file nobody has imported before — costs one directory of
 * arithmetic and no reads beyond the source itself.
 */
async function findSameFile(store, srcPath) {
  let stat;
  try {
    stat = fs.statSync(srcPath);
  } catch (_) {
    return null;
  }
  if (!stat.isFile()) return null;
  const candidates = typeof store.booksBySize === 'function' ? store.booksBySize(stat.size) : [];
  if (!candidates || !candidates.length) return null;
  const target = await hashFile(srcPath);
  if (!target) return null;
  for (const row of candidates) {
    if (!row || !row.path || row.path === srcPath) continue;
    if (!fs.existsSync(row.path)) continue;
    const other = await hashFile(row.path);
    if (other && other === target) return row;
  }
  return null;
}

async function importPdf(store, srcPath, booksDir) {
  const dir = resolveBooksDir(booksDir);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(srcPath);
  const title = path.basename(srcPath, path.extname(srcPath));
  const prefix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-`;
  const destName = `${prefix}${safeFileName(base, prefix.length)}`;
  const destPath = path.join(dir, destName);
  const coverName = `${destName.replace(/\.[^.]+$/, '')}.png`;
  const coverPath = path.join(dir, coverName);
  const written = [];
  try {
    writeAtomic(destPath, (tmp) => fs.copyFileSync(srcPath, tmp));
    written.push(destPath);
    // Range transport: never loads the entire file into memory
    const { pageCount, coverPng } = await extractMetadata(destPath);
    const png = (coverPng && Buffer.isBuffer(coverPng)) ? coverPng : placeholderCover();
    writeAtomic(coverPath, (tmp) => fs.writeFileSync(tmp, png));
    written.push(coverPath);
    const id = store.addBook({
      title,
      path: destPath,
      coverPath,
      pageCount,
      sizeBytes: fs.statSync(srcPath).size
    });
    return store.getBook(id);
  } catch (err) {
    for (const f of written) unlinkIfExists(f);
    throw err;
  }
}

async function importBookFile(store, srcPath, booksDir) {
  const format = detectBookFormat(srcPath);
  if (!format) {
    throw new Error(`Unsupported book format: ${path.extname(srcPath) || '(none)'}`);
  }
  if (format === 'pdf') {
    return importPdf(store, srcPath, booksDir);
  }
  const dir = resolveBooksDir(booksDir);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(srcPath);
  const prefix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-`;
  const destName = `${prefix}${safeFileName(base, prefix.length)}`;
  const destPath = path.join(dir, destName);
  const coverName = `${destName.replace(/\.[^.]+$/, '')}.png`;
  const coverPath = path.join(dir, coverName);
  const written = [];
  try {
    const stat = fs.statSync(srcPath);
    writeAtomic(destPath, (tmp) => fs.copyFileSync(srcPath, tmp));
    written.push(destPath);
    const meta = extractBasicBookMetadata(destPath, format);
    writeAtomic(coverPath, (tmp) => fs.writeFileSync(tmp, placeholderCover()));
    written.push(coverPath);
    const id = store.addBook({
      title: meta.title || path.basename(srcPath, path.extname(srcPath)),
      author: meta.author || null,
      path: destPath,
      coverPath,
      pageCount: meta.pageCount || 1,
      sizeBytes: stat.size,
      format
    });
    return store.getBook(id);
  } catch (err) {
    for (const f of written) unlinkIfExists(f);
    throw err;
  }
}

function removePdf(store, id) {
  const book = store.getBook(id);
  if (!book) return false;
  unlinkIfExists(book.path);
  unlinkIfExists(book.cover_path);
  unlinkIfExists(`${book.path}.json`);
  return store.removeBook(id);
}

module.exports = {
  importPdf,
  importBookFile,
  isSupportedBookFile,
  detectBookFormat,
  walkBooks,
  extractBasicBookMetadata,
  SUPPORTED_BOOK_EXTENSIONS,
  findSameFile,
  hashFile,
  safeFileName,
  removePdf,
  getBooksDir,
  placeholderCover,
  extractMetadata,
  renderFirstPageCover,
  writeAtomic,
  LocalFileRangeTransport
};
