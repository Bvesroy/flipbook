/* ============================================================================
   AI extraction adapter.

   There is exactly one native PDF text extractor in Flipbook, and it lives in
   `main/text/native.js` (Feature 3). This file is the assistant's adapter onto
   it: the AI indexer wants a whole document in one call, with an optional OCR
   hook per page, and that is what is exposed here.

   Keeping the adapter instead of a second implementation is the whole point. Two
   extractors drift — one learns to split a two-column page differently, and the
   panel's quote geometry stops matching the reader's selection geometry for the
   same words. The page record shape is identical either way:

     { n, w, h, rot, text, items, lines, ocr, sections, kind }
   ========================================================================== */

const fs = require('node:fs');

const native = require('../text/native');
const { bestQuoteWindow } = require('./geometry');

const SCANNED_TEXT_THRESHOLD = native.SCANNED_TEXT_THRESHOLD;

/**
 * Extract one page natively, then optionally let the caller OCR a page whose own
 * text is too sparse to answer anything. The OCR hook is only consulted for a
 * page that reads as a scan.
 */
async function extractPage(page, pageNumber, { Util = null, OPS = null, ocrPage = null, lib = null } = {}) {
  const api = lib || (Util ? { Util, OPS: OPS || {} } : null);
  const { record } = await native.extractPageNative(page, pageNumber, { lib: api });
  record.ocr = false;

  if (record.text.replace(/\s/g, '').length < SCANNED_TEXT_THRESHOLD && ocrPage) {
    const ocr = await ocrPage(pageNumber, { width: record.w, height: record.h });
    if (ocr && ocr.text) {
      record.text = ocr.text;
      record.items = ocr.items || [];
      record.lines = ocr.lines || [];
      record.ocr = true;
      record.kind = 'scanned';
      record.src = 'ocr';
      record.conf = Number.isFinite(ocr.confidence) ? ocr.confidence : Number.isFinite(ocr.conf) ? ocr.conf : 0;
    }
  }

  record.sections = native.detectSections(record.lines, record.text);
  return record;
}

/**
 * Extract a whole document.
 *
 * @param {Object} opts
 * @param {string} [opts.filePath]     local PDF; alternatively `data`
 * @param {Uint8Array} [opts.data]
 * @param {number} [opts.maxPages]
 * @param {number} [opts.fromPage]     resume from a page already partially done
 * @param {(p:{page:number,pages:number})=>void} [opts.onProgress]
 * @param {AbortSignal} [opts.signal]
 * @param {Object} [opts.pdfjs]        injectable for tests
 * @param {Object} [opts.ocr]          { recognizePage(page, n, {width,height}) }
 */
async function extractDocument({
  filePath = null,
  data = null,
  maxPages = null,
  fromPage = 1,
  onProgress = null,
  signal = null,
  ocr = null,
  pdfjs = null
} = {}) {
  const lib = pdfjs || native.defaultPdfjs();
  let bytes = data;
  if (!bytes) {
    if (!filePath) throw new Error('extractDocument needs a filePath or data');
    bytes = new Uint8Array(await fs.promises.readFile(filePath));
  }
  const doc = await lib.getDocument({
    data: bytes.slice ? bytes.slice() : bytes,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    standardFontDataUrl: native.STANDARD_FONTS_DIR
  }).promise;

  const pages = [];
  try {
    const start = Math.max(1, Math.floor(fromPage) || 1);
    const total = maxPages ? Math.min(doc.numPages, start + maxPages - 1) : doc.numPages;
    for (let i = start; i <= total; i++) {
      if (signal && signal.aborted) {
        const err = new Error('Extraction cancelled');
        err.code = 'aborted';
        throw err;
      }
      const page = await doc.getPage(i);
      const ocrPage = ocr && typeof ocr.recognizePage === 'function'
        ? (pageNumber, box) => ocr.recognizePage(page, pageNumber, box)
        : null;
      pages.push(await extractPage(page, i, { lib, ocrPage }));
      page.cleanup();
      if (onProgress) onProgress({ page: i, pages: total });
    }
    return { pageCount: doc.numPages, pages, textChars: pages.reduce((n, p) => n + p.text.length, 0) };
  } finally {
    try { await doc.destroy(); } catch (err) { /* nothing left to release */ }
  }
}

/** Convenience for a caller that only wants the best quote on one page. */
function pageQuote(page, query, maxChars) {
  if (!page) return null;
  const win = bestQuoteWindow(page.text, query, { maxChars });
  return win ? win.text : null;
}

module.exports = {
  extractDocument,
  extractPage,
  extractPageNative: native.extractPageNative,
  extractPageText: native.extractPageText,
  analyzeImages: native.analyzeImages,
  detectSections: native.detectSections,
  clusterLines: native.clusterLines,
  orderLines: native.orderLines,
  buildPageText: native.buildPageText,
  pageQuote,
  SCANNED_TEXT_THRESHOLD
};
