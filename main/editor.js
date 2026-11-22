const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, degrees, rgb, StandardFonts } = require('pdf-lib');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const { placeholderCover } = require('./books');
const STANDARD_FONTS_DIR = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;

function loadCanvas() {
  try {
    return require('canvas');
  } catch (err) {
    return null;
  }
}

const NEUTRAL_PAGE_DATA_URL = 'data:image/png;base64,' + placeholderCover().toString('base64');

function unlinkIfExists(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

async function writeAtomic(targetPath, saveFn) {
  const tmpPath = `${targetPath}.tmp`;
  try {
    await saveFn(tmpPath);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    unlinkIfExists(tmpPath);
    throw err;
  }
}

async function readDoc(src) {
  return PDFDocument.load(fs.readFileSync(src));
}

async function copyPagesTo(dest, srcDoc, indices) {
  const pages = await dest.copyPages(srcDoc, indices);
  for (const page of pages) dest.addPage(page);
}

async function rotatePdf(src, pages, deg) {
  const doc = await readDoc(src);
  for (const i of pages) doc.getPage(i).setRotation(degrees(deg));
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await doc.save()));
  return { pageCount: doc.getPageCount() };
}

async function deletePdfPages(src, pages) {
  const doc = await readDoc(src);
  for (const i of [...pages].sort((a, b) => b - a)) doc.removePage(i);
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await doc.save()));
  return { pageCount: doc.getPageCount() };
}

async function reorderPdf(src, newOrder) {
  const srcDoc = await readDoc(src);
  const dest = await PDFDocument.create();
  await copyPagesTo(dest, srcDoc, newOrder);
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await dest.save()));
  return { pageCount: dest.getPageCount() };
}

async function extractPdf(src, pages, outPath) {
  const srcDoc = await readDoc(src);
  const dest = await PDFDocument.create();
  await copyPagesTo(dest, srcDoc, pages);
  await writeAtomic(outPath, async (tmp) => fs.writeFileSync(tmp, await dest.save()));
  return { pageCount: dest.getPageCount() };
}

async function mergePdfs(srcs, outPath) {
  const dest = await PDFDocument.create();
  for (const src of srcs) {
    const srcDoc = await readDoc(src);
    await copyPagesTo(dest, srcDoc, srcDoc.getPageIndices());
  }
  await writeAtomic(outPath, async (tmp) => fs.writeFileSync(tmp, await dest.save()));
  return { pageCount: dest.getPageCount() };
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '#000000').trim());
  if (!m) return rgb(0, 0, 0);
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255);
}

async function insertTextPdf(src, pageIndex, { x, y, size = 12, text, color = '#000000', font = 'Helvetica' } = {}) {
  if (!text) throw new Error('insertTextPdf: text is required');
  const doc = await readDoc(src);
  const page = doc.getPage(pageIndex);
  let fontObj;
  try {
    fontObj = await doc.embedFont(font === 'TimesRoman' ? StandardFonts.TimesRoman : font === 'Courier' ? StandardFonts.Courier : StandardFonts.Helvetica);
  } catch (err) {
    fontObj = await doc.embedFont(StandardFonts.Helvetica);
  }
  page.drawText(String(text), { x, y, size, font: fontObj, color: hexToRgb(color) });
  await writeAtomic(src, async (tmp) => fs.writeFileSync(tmp, await doc.save()));
  return { pageCount: doc.getPageCount() };
}

async function extractTextPdf(src, maxPages = null, startPage = 1) {
  const data = new Uint8Array(fs.readFileSync(src));
  const pdf = await pdfjsLib.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    standardFontDataUrl: STANDARD_FONTS_DIR
  }).promise;
  try {
    const out = [];
    const first = Math.max(1, Math.min(pdf.numPages, Number(startPage) || 1));
    const limit = (typeof maxPages === 'number' && maxPages > 0)
      ? Math.min(pdf.numPages, first + maxPages - 1)
      : pdf.numPages;
    for (let i = first; i <= limit; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        text += (item.str != null ? item.str : '');
        if (item.hasEOL) text += '\n';
        else text += ' ';
      }
      out.push({ page: i, text: text.replace(/\s+/g, ' ').trim() });
    }
    return out;
  } finally {
    await pdf.destroy();
  }
}

async function listPages(src, { scale = 0.25 } = {}) {
  const data = new Uint8Array(fs.readFileSync(src));
  const pdf = await pdfjsLib.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    standardFontDataUrl: STANDARD_FONTS_DIR
  }).promise;
  try {
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      let dataUrl = NEUTRAL_PAGE_DATA_URL;
      const canvas = loadCanvas();
      if (canvas) {
        try {
          const page = await pdf.getPage(i);
          const vp = page.getViewport({ scale });
          const c = canvas.createCanvas(Math.max(1, Math.floor(vp.width)), Math.max(1, Math.floor(vp.height)));
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          dataUrl = c.toDataURL('image/png');
        } catch (err) {
          dataUrl = NEUTRAL_PAGE_DATA_URL;
        }
      }
      pages.push({ dataUrl });
    }
    return { pages, pageCount: pdf.numPages };
  } finally {
    await pdf.destroy();
  }
}

module.exports = { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs, insertTextPdf, extractTextPdf, listPages };
