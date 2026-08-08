const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCanvas } = require('canvas');
const { PDFDocument } = require('pdf-lib');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

const STANDARD_FONTS_DIR = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;
const COVER_SCALE = 0.25;
const PLACEHOLDER_COVER_WIDTH = 50;
const PLACEHOLDER_COVER_HEIGHT = 75;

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
  const canvas = createCanvas(PLACEHOLDER_COVER_WIDTH, PLACEHOLDER_COVER_HEIGHT);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, PLACEHOLDER_COVER_WIDTH, PLACEHOLDER_COVER_HEIGHT);
  return canvas.toBuffer('image/png');
}

async function renderFirstPageCover(pdf) {
  const page = await pdf.getPage(1);
  const viewport = page.getViewport({ scale: COVER_SCALE });
  const canvas = createCanvas(Math.max(1, Math.floor(viewport.width)), Math.max(1, Math.floor(viewport.height)));
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas.toBuffer('image/png');
}

async function extractMetadata(data) {
  let pageCount = null;
  let coverPng = null;
  try {
    const pdf = await pdfjsLib.getDocument({
      data,
      useWorkerFetch: false,
      isEvalSupported: false,
      standardFontDataUrl: STANDARD_FONTS_DIR
    }).promise;
    try {
      pageCount = pdf.numPages;
      try {
        coverPng = await renderFirstPageCover(pdf);
      } catch (err) {
        coverPng = null;
      }
    } finally {
      await pdf.destroy();
    }
  } catch (err) {
    pageCount = null;
  }
  if (pageCount == null) {
    try {
      const doc = await PDFDocument.load(data);
      pageCount = doc.getPageCount();
    } catch (err) {
      pageCount = null;
    }
  }
  return { pageCount, coverPng };
}

function writeAtomic(targetPath, writeFn) {
  const tmpPath = `${targetPath}.tmp-${process.pid}`;
  writeFn(tmpPath);
  fs.renameSync(tmpPath, targetPath);
}

function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

async function importPdf(store, srcPath, booksDir) {
  const dir = resolveBooksDir(booksDir);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(srcPath);
  const title = path.basename(srcPath, path.extname(srcPath));
  const destName = `${Date.now()}-${base}`;
  const destPath = path.join(dir, destName);
  const coverName = `${destName.replace(/\.[^.]+$/, '')}.png`;
  const coverPath = path.join(dir, coverName);
  const written = [];
  try {
    const data = fs.readFileSync(srcPath);
    writeAtomic(destPath, (tmp) => fs.copyFileSync(srcPath, tmp));
    written.push(destPath);
    const { pageCount, coverPng } = await extractMetadata(data);
    const png = coverPng || placeholderCover();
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

function removePdf(store, id) {
  const book = store.getBook(id);
  if (!book) return false;
  unlinkIfExists(book.path);
  unlinkIfExists(book.cover_path);
  unlinkIfExists(`${book.path}.json`);
  return store.removeBook(id);
}

module.exports = { importPdf, removePdf, getBooksDir };
