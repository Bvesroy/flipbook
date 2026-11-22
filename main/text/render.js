/* ============================================================================
   Rendering a page for OCR.

   One canvas implementation, chosen from pdf.js's own resolution path.

   pdf.js ships its own nested copy of `node-canvas` and draws its temporary
   canvases with it. A page rasterised into a canvas from a *different* copy
   fails with "Image or Canvas expected" as soon as the PDF contains an inline
   image — which is exactly the kind of PDF that needs OCR. So the target canvas
   and the temporary ends come from the same module pdf.js resolves, not from the
   application's top-level `canvas`.

   Nothing here decodes images or keeps a raster: the buffer is returned to the
   caller and the canvases are released before the promise settles.
   ========================================================================== */

const path = require('node:path');

let cachedPdfjs = null;

/** pdf.js, loaded once. The legacy build is the one that works outside a DOM,
 *  which the main process is. */
function loadPdfjs() {
  if (!cachedPdfjs) cachedPdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  return cachedPdfjs;
}

let cachedCanvas = null;

/**
 * The `canvas` module pdf.js will use internally.
 *
 * Resolving from pdf.js's directory keeps one implementation in the pipeline.
 * If that copy is missing (a pruned install) the application's own module is used
 * instead: it renders most pages correctly, and the caller reports a render
 * failure honestly for the ones it cannot.
 */
function resolveCanvas(pdfjs) {
  if (cachedCanvas) return cachedCanvas;
  const candidates = [];
  try {
    const anchor = require.resolve('pdfjs-dist/legacy/build/pdf.js');
    candidates.push(path.dirname(anchor));
  } catch (err) { /* pdfjs not installed in this layout */ }
  for (const from of candidates) {
    try {
      cachedCanvas = require(require.resolve('canvas', { paths: [from] }));
      return cachedCanvas;
    } catch (err) { /* try the next candidate */ }
  }
  try {
    cachedCanvas = require('canvas');
    return cachedCanvas;
  } catch (err) {
    return null;
  }
}

/**
 * @param {Object} [options]
 * @param {Object} [options.pdfjs] an already-loaded pdf.js module
 * @param {string} [options.background] page background, '#ffffff' like the reader
 * @returns {((page:Object, scale:number) => Promise<Buffer>) | null} null when no
 *   canvas implementation is available, so the caller reports OCR as unavailable
 *   instead of throwing from a render it cannot do.
 */
function createPngRenderer({ pdfjs = null, background = '#ffffff' } = {}) {
  const canvas = resolveCanvas(pdfjs || loadPdfjs());
  if (!canvas || typeof canvas.createCanvas !== 'function') return null;

  const factory = {
    create(width, height) {
      if (!(width > 0) || !(height > 0)) throw new Error('Invalid canvas size');
      const el = canvas.createCanvas(Math.ceil(width), Math.ceil(height));
      return { canvas: el, context: el.getContext('2d') };
    },
    reset(entry, width, height) {
      if (!entry || !entry.canvas || !(width > 0) || !(height > 0)) return;
      entry.canvas.width = Math.ceil(width);
      entry.canvas.height = Math.ceil(height);
    },
    destroy(entry) {
      if (!entry || !entry.canvas) return;
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
  };

  return async function renderPageToPng(page, scale = 2) {
    const viewport = page.getViewport({ scale });
    const entry = factory.create(viewport.width, viewport.height);
    try {
      const ctx = entry.context;
      // Paper first: an OCR engine reading transparent pixels sees black on black
      // and returns nothing.
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, entry.canvas.width, entry.canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvasFactory: factory }).promise;
      return entry.canvas.toBuffer('image/png');
    } finally {
      try { factory.destroy(entry); } catch (err) { /* already released */ }
    }
  };
}

module.exports = { createPngRenderer, loadPdfjs, resolveCanvas };