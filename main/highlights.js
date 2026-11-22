// main/highlights.js
//
// Text-highlight persistence and PDF export.
//
// Highlights live beside the CAP annotations in the app's data directory, never
// inside the book. The original PDF is opened read-only and the export writes a
// *new* file, so the reader's copy stays byte-identical to what they imported.
const fs = require('node:fs');
const path = require('node:path');

function highlightsFilePath(bookId, dir) {
  return path.join(dir, `${bookId}.highlights.json`);
}

function loadHighlights(bookId, dir) {
  let raw;
  try {
    raw = fs.readFileSync(highlightsFilePath(bookId, dir), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveHighlights(bookId, list, dir) {
  const filePath = highlightsFilePath(bookId, dir);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(Array.isArray(list) ? list : [], null, 2));
  fs.renameSync(tmpPath, filePath);
}

function hexToRgb(color, fallback) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || ''));
  const hex = m ? m[1] : fallback || 'f6e58d';
  return {
    r: parseInt(hex.slice(0, 2), 16) / 255,
    g: parseInt(hex.slice(2, 4), 16) / 255,
    b: parseInt(hex.slice(4, 6), 16) / 255
  };
}

/**
 * Map a normalised point on the *displayed* page back to normalised coordinates
 * on the unrotated page (origin top-left). pdf.js rotates the page clockwise for
 * display, so this is the inverse of that rotation.
 */
function displayToPage(nx, ny, rotation) {
  const r = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  if (r === 90) return { x: ny, y: 1 - nx };
  if (r === 180) return { x: 1 - nx, y: 1 - ny };
  if (r === 270) return { x: 1 - ny, y: nx };
  return { x: nx, y: ny };
}

function boxToPage(box, rotation, pageWidth, pageHeight) {
  const center = displayToPage(box.cx, box.cy, rotation);
  const quarter = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const swap = quarter === 90 || quarter === 270;
  const w = (swap ? box.h : box.w) * pageWidth;
  const h = (swap ? box.w : box.h) * pageHeight;
  return {
    cx: center.x * pageWidth,
    // PDF user space has its origin at the bottom-left.
    cy: (1 - center.y) * pageHeight,
    w: Math.max(0.5, w),
    h: Math.max(0.5, h),
    // Screen angle is clockwise with y down; pdf-lib rotates counter-clockwise
    // about the box origin.
    angle: -(box.angle || 0) - (quarter * Math.PI) / 180
  };
}

/**
 * Draw one styled box. `local` offsets the band inside the box for underline and
 * strikethrough, expressed as a fraction of the box height from the top.
 */
function drawBox(page, box, style, color, opacity, pdfLib) {
  const { rgb, degrees } = pdfLib;
  const c = hexToRgb(color);
  const cos = Math.cos(box.angle);
  const sin = Math.sin(box.angle);

  const band = (offsetFraction, heightFraction) => {
    const w = box.w;
    const h = Math.max(0.75, box.h * heightFraction);
    // Local offset from the box centre along the box's own y axis (downwards).
    const oy = box.h * offsetFraction;
    const localX = 0;
    const localY = oy;
    // Rotate the local centre offset into page space.
    const dx = localX * cos - localY * sin;
    const dy = localX * sin + localY * cos;
    const cx = box.cx + dx;
    const cy = box.cy - dy; // pdf y is up
    // Bottom-left corner of the rotated sub-box.
    const hw = w / 2;
    const hh = h / 2;
    const bx = cx - (hw * cos - hh * sin);
    const by = cy - (hw * sin + hh * cos);
    return { x: bx, y: by, width: w, height: h, rotate: degrees((box.angle * 180) / Math.PI) };
  };

  let rect;
  if (style === 'underline') rect = band(0.4, 0.14);
  else if (style === 'wavy') rect = band(0.4, 0.14);
  else if (style === 'strikethrough') rect = band(0, 0.1);
  else {
    const hw = box.w / 2;
    const hh = box.h / 2;
    rect = {
      x: box.cx - (hw * cos - hh * sin),
      y: box.cy - (hw * sin + hh * cos),
      width: box.w,
      height: box.h,
      rotate: degrees((box.angle * 180) / Math.PI)
    };
  }
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    rotate: rect.rotate,
    color: rgb(c.r, c.g, c.b),
    opacity: style === 'underline' || style === 'wavy' || style === 'strikethrough' ? Math.min(1, opacity + 0.3) : opacity,
    borderWidth: 0
  });
}

/**
 * Write an annotated copy of `srcPath` to `outPath`.
 * @returns {Promise<{ok:boolean, path?:string, count?:number, error?:string}>}
 */
async function exportHighlightsToPdf(srcPath, outPath, highlights) {
  if (!srcPath || !outPath) return { ok: false, error: 'missing path' };
  if (path.resolve(srcPath) === path.resolve(outPath)) {
    return { ok: false, error: 'refusing to overwrite the original PDF' };
  }
  const pdfLib = require('pdf-lib');
  const { PDFDocument } = pdfLib;
  const bytes = await fs.promises.readFile(srcPath);
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();

  let count = 0;
  for (const h of Array.isArray(highlights) ? highlights : []) {
    const segments = Array.isArray(h.segments) && h.segments.length
      ? h.segments
      : [{ page: h.page, rects: h.rects || [] }];
    for (const seg of segments) {
      const index = Math.round(Number(seg.page)) - 1;
      const page = pages[index];
      if (!page) continue;
      const rotation = page.getRotation().angle || 0;
      const pageWidth = page.getWidth();
      const pageHeight = page.getHeight();
      for (const rect of seg.rects || []) {
        const box = boxToPage(rect, rotation, pageWidth, pageHeight);
        drawBox(page, box, h.style, h.color, typeof h.opacity === 'number' ? h.opacity : 0.42, pdfLib);
        count++;
      }
    }
  }

  // Metadata keeps the annotation layer self-describing when the copy travels.
  doc.setSubject('Flipbook highlights');
  doc.setKeywords([
    `flipbook:highlights=${(Array.isArray(highlights) ? highlights : []).length}`,
    `flipbook:boxes=${count}`
  ]);
  doc.setProducer('Flipbook');
  const out = await doc.save();
  await fs.promises.writeFile(outPath, out);
  return { ok: true, path: outPath, count, boxes: count };
}

module.exports = {
  highlightsFilePath,
  loadHighlights,
  saveHighlights,
  exportHighlightsToPdf,
  displayToPage,
  boxToPage
};
