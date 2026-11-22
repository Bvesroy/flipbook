/**
 * main/export-pdf.js
 *
 * Flatten the annotation model onto a real PDF, with the handwriting fonts
 * embedded as subset TrueType. This is the "Flatten & Export" path: the PDF
 * that comes out is the PDF you were looking at, with the ink burned in, so it
 * opens identically in Preview, Acrobat, a print driver, or a phone that has
 * never heard of Caveat.
 *
 * Two design rules hold the file together:
 *
 * 1. Geometry comes from the annotation record, not from the canvas. Every
 *    object is stored in normalized page space, so the same record maps onto a
 *    Letter page and an A4 page without re-measuring anything.
 * 2. Handwriting keeps its seed. Natural mode draws each glyph through the same
 *    deterministic jitter the screen uses (M.hwVariation), so an exported page
 *    is a facsimile of the page, not a re-roll of it.
 *
 * Fonts are embedded with `subset: true`: only the glyphs actually used go into
 * the file, which keeps a 15-family library from turning a 2 MB book into a
 * 20 MB one. Embedding is permitted by both licences shipped with the library
 * (SIL OFL 1.1 and Apache 2.0); each family's licence file travels beside it in
 * renderer/assets/fonts/handwriting/.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { PDFDocument, degrees, rgb, StandardFonts } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');

const M = require('../renderer/annotate/model.js');

// Catalog paths are stored relative to renderer/ so the renderer can load them
// with a plain <link>/FontFace URL; the main process resolves them the same way.
const RENDERER_ROOT = path.join(__dirname, '..', 'renderer');
const FONT_ROOT = path.join(RENDERER_ROOT, 'assets', 'fonts', 'handwriting');
const CATALOG_PATH = path.join(FONT_ROOT, 'catalog.json');

// ---------------------------------------------------------------------------
// Colour + geometry helpers
// ---------------------------------------------------------------------------

function parseHex(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw || raw === 'transparent' || raw === 'none') return null;
  const hex = raw.startsWith('#') ? raw.slice(1) : raw;
  const full = hex.length === 3
    ? hex.split('').map((c) => c + c).join('')
    : hex.padEnd(6, '0').slice(0, 6);
  const n = Number.parseInt(full, 16);
  if (!Number.isFinite(n)) return null;
  return {
    r: ((n >> 16) & 0xff) / 255,
    g: ((n >> 8) & 0xff) / 255,
    b: (n & 0xff) / 255
  };
}

function colorOf(value, fallback) {
  return parseHex(value) || parseHex(fallback) || { r: 0, g: 0, b: 0 };
}

function opacityOf(a) {
  const v = a.opacity == null ? 1 : Number(a.opacity);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

/**
 * CSS rotates an object about its own centre; pdf-lib rotates the drawn text
 * about the anchor point it is given. Computing where the rotated top-left
 * corner lands makes the two agree for any angle.
 */
function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function rotatedOrigin(box, pageW, pageH, rotationDeg) {
  // Every field is coerced: a sidecar hand-edited on a phone, or an object
  // written by an older phase, must not put NaN into a pdf-lib call.
  const bx = num(box.x);
  const by = num(box.y);
  const bw = num(box.width);
  const bh = num(box.height);
  const w = bw * pageW;
  const h = bh * pageH;
  const cx = (bx + bw / 2) * pageW;
  const cy = pageH - (by + bh / 2) * pageH;
  const rad = (rotationDeg || 0) * Math.PI / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = -w / 2;
  const dy = h / 2;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
    width: w,
    height: h,
    centerX: cx,
    centerY: cy,
    cx,
    cy
  };
}

const toX = (nx, pageW) => num(nx) * pageW;
const toY = (ny, pageH) => pageH - num(ny) * pageH;

// ---------------------------------------------------------------------------
// Font loading
// ---------------------------------------------------------------------------

/**
 * Per-export font cache. `embed` is lazy: a book whose handwriting is all one
 * hand embeds one face even though fifteen are installed.
 */
function createFontBook(pdfDoc, catalog) {
  const bySlug = new Map();
  for (const family of (catalog && (catalog.fonts || catalog.families)) || []) {
    bySlug.set(family.slug, family);
  }

  const embedded = new Map();
  const warnings = [];
  let embeddedCount = 0;

  async function embed(slug, weight) {
    const family = bySlug.get(slug);
    if (!family) {
      warnings.push(`Handwriting font "${slug}" is not installed; used Helvetica for one object.`);
      return pdfDoc.embedFont(StandardFonts.Helvetica);
    }
    const faces = family.files || family.faces || [];
    const pick = faces.find((f) => {
      const list = Array.isArray(f.weights) ? f.weights : [f.weight];
      return list.some((w) => Number(w) === Number(weight));
    }) || faces[0];
    if (!pick) {
      warnings.push(`"${family.family}" has no usable face; used Helvetica.`);
      return pdfDoc.embedFont(StandardFonts.Helvetica);
    }
    const rel = pick.path || pick.file;
    const key = rel;
    if (embedded.has(key)) return embedded.get(key);

    try {
      const abs = path.join(RENDERER_ROOT, rel);
      const bytes = fs.readFileSync(abs);
      const font = await pdfDoc.embedFont(bytes, { subset: true });
      embedded.set(key, font);
      embeddedCount += 1;
      return font;
    } catch (err) {
      warnings.push(`Could not embed "${family.family}" (${err.message}); used Helvetica.`);
      const fallback = await pdfDoc.embedFont(StandardFonts.Helvetica);
      embedded.set(key, fallback);
      return fallback;
    }
  }

  return {
    embed,
    warnings,
    bySlug,
    get embeddedCount() { return embeddedCount; }
  };
}

// ---------------------------------------------------------------------------
// Per-type painters
// ---------------------------------------------------------------------------

function paintFreehand(page, a, pageW, pageH) {
  const d = a.data || {};
  const pts = Array.isArray(d.points) ? d.points.filter(Boolean) : [];
  if (pts.length < 2) return false;

  const tool = a.toolType || 'pen';
  const scale = pageW / 800;
  let width = Math.max(0.4, (a.strokeWidth || 2.5) * scale);
  let alpha = opacityOf(a);

  if (tool === 'highlighter') {
    width = Math.max(4, width * 2.5);
    alpha = Math.min(alpha, 0.45);
  } else if (tool === 'pencil') {
    width = Math.max(0.4, width * 0.75);
    alpha *= 0.85;
  } else if (tool === 'marker') {
    width = Math.max(1.5, width * 1.8);
    alpha *= 0.85;
  }

  const color = colorOf(a.color, '#1c1c1e');

  // Segment by segment: one drawLine for the whole stroke would straighten the
  // polyline, and a stroke is exactly the thing that must not be straightened.
  for (let i = 1; i < pts.length; i++) {
    page.drawLine({
      start: { x: toX(pts[i - 1][0], pageW), y: toY(pts[i - 1][1], pageH) },
      end: { x: toX(pts[i][0], pageW), y: toY(pts[i][1], pageH) },
      thickness: width,
      color: rgb(color.r, color.g, color.b),
      opacity: alpha,
      lineCap: 1
    });
  }
  return true;
}

function paintShape(page, a, pageW, pageH) {
  const d = a.data || {};
  const kind = d.shapeKind || 'rectangle';
  const stroke = colorOf(a.color, '#007aff');
  const fill = parseHex(a.fillColor);
  const scale = pageW / 800;
  const thickness = Math.max(0.4, (a.strokeWidth || 2) * scale);
  const alpha = opacityOf(a);

  const x = toX(a.x, pageW);
  const top = toY(a.y, pageH);
  const w = a.width * pageW;
  const h = a.height * pageH;
  const rotation = degrees(a.rotation || 0);

  if (kind === 'line') {
    const s = d.lineStart || { x: a.x, y: a.y };
    const e = d.lineEnd || { x: a.x + a.width, y: a.y + a.height };
    page.drawLine({
      start: { x: toX(s.x, pageW), y: toY(s.y, pageH) },
      end: { x: toX(e.x, pageW), y: toY(e.y, pageH) },
      thickness,
      color: rgb(stroke.r, stroke.g, stroke.b),
      opacity: alpha
    });
    return true;
  }

  if (kind === 'circle' || kind === 'ellipse') {
    const rx = kind === 'circle' ? Math.min(w, h) / 2 : w / 2;
    const ry = kind === 'circle' ? Math.min(w, h) / 2 : h / 2;
    page.drawEllipse({
      x: x + rx,
      y: top - ry,
      xScale: rx,
      yScale: ry,
      borderColor: rgb(stroke.r, stroke.g, stroke.b),
      borderWidth: thickness,
      borderOpacity: alpha,
      color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
      opacity: fill ? alpha : undefined,
      rotate: rotation
    });
    return true;
  }

  const rect = { x, y: top - h, width: w, height: h };
  page.drawRectangle({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    borderColor: rgb(stroke.r, stroke.g, stroke.b),
    borderWidth: thickness,
    borderOpacity: alpha,
    color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
    opacity: fill ? alpha : undefined,
    rotate: rotation
  });
  return true;
}

function paintArrow(page, a, pageW, pageH) {
  const d = a.data || {};
  const scale = pageW / 800;
  const thickness = Math.max(0.6, (a.strokeWidth || 2.5) * scale);
  const color = colorOf(a.color, '#007aff');
  const alpha = opacityOf(a);

  const start = d.start || { x: a.x, y: a.y };
  const end = d.end || { x: a.x + a.width, y: a.y + a.height };
  const x0 = toX(start.x, pageW);
  const y0 = toY(start.y, pageH);
  const x1 = toX(end.x, pageW);
  const y1 = toY(end.y, pageH);

  page.drawLine({
    start: { x: x0, y: y0 },
    end: { x: x1, y: y1 },
    thickness,
    color: rgb(color.r, color.g, color.b),
    opacity: alpha
  });

  // Arrowheads are two short lines: cheaper than a filled polygon and they
  // survive a print driver that flattens transparency.
  const head = Math.max(4, (d.headSize || 12) * scale);
  const angle = Math.atan2(y1 - y0, x1 - x0);
  const wings = [angle + Math.PI * 5 / 6, angle - Math.PI * 5 / 6];
  for (const wing of wings) {
    page.drawLine({
      start: { x: x1, y: y1 },
      end: { x: x1 + Math.cos(wing) * head, y: y1 + Math.sin(wing) * head },
      thickness,
      color: rgb(color.r, color.g, color.b),
      opacity: alpha
    });
  }
  return true;
}

function paintStandardText(page, a, pageW, pageH, font) {
  const d = a.data || {};
  const text = String(d.text || '');
  if (!text.trim()) return false;

  const scale = pageW / 800;
  const size = Math.max(4, (Number(d.fontSize) || 16) * scale);
  if (num(a.x) < 0 || num(a.x) > 1 || num(a.y) < 0 || num(a.y) > 1) return false;
  const color = colorOf(a.color, '#1c1c1e');
  const lineHeight = size * 1.35;
  const origin = rotatedOrigin(a, pageW, pageH, a.rotation || 0);

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    page.drawText(lines[i], {
      x: origin.x,
      y: origin.y - size - i * lineHeight,
      size,
      font,
      color: rgb(color.r, color.g, color.b),
      opacity: opacityOf(a),
      rotate: degrees(a.rotation || 0)
    });
  }
  return true;
}

async function paintHandwriting(page, a, pageW, pageH, fonts) {
  const d = a.data || {};
  const text = String(d.text || '');
  if (!text.trim()) return false;

  const font = await fonts.embed(d.fontSlug, d.weight);
  const scale = M.hwScaleForPixels(pageH);
  const size = Math.max(1, M.hwFontPixels(d.fontSize, pageH));
  const tracking = (Number(d.letterSpacing) || 0) * scale;
  const lineHeight = size * (Number(d.lineSpacing) || 1.32);
  const boxW = Math.max(1, a.width * pageW);
  const boxH = Math.max(1, a.height * pageH);
  const origin = rotatedOrigin(a, pageW, pageH, a.rotation || 0);

  const measure = (t) => {
    if (!t) return 0;
    try {
      return font.widthOfTextAtSize(t, size) + tracking * t.length;
    } catch (_) {
      // A subset font only carries the glyphs it was asked for; measuring a
      // character it does not have must not abort the export.
      return t.length * size * 0.5;
    }
  };

  const lines = M.hwWrapText(text, boxW, measure);
  const align = d.align || 'left';
  const mode = d.mode === 'natural' ? 'natural' : 'exact';
  const variation = d.variation == null ? 1 : d.variation;
  const seed = Number(d.seed) || 0;
  const ink = colorOf(a.color, '#1f2a44');
  const baseAlpha = opacityOf(a);
  const firstBaseline = origin.y - (lineHeight * 0.5 + size * 0.34);

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!line) continue;
    const lineVar = M.hwLineVariation(seed, li, variation);
    const y = firstBaseline - li * lineHeight - lineVar.dy * size;

    let x = origin.x;
    if (align !== 'left') {
      const slack = Math.max(0, boxW - measure(line));
      x += align === 'center' ? slack / 2 : slack;
    }

    if (mode === 'exact') {
      page.drawText(line, {
        x,
        y,
        size,
        font,
        color: rgb(ink.r, ink.g, ink.b),
        opacity: baseAlpha,
        rotate: degrees((a.rotation || 0) + (lineVar.rotateDeg || 0))
      });
      continue;
    }

    // Natural mode: the glyph placement the screen shows, seeded per object.
    let penX = x;
    for (let ci = 0; ci < line.length; ci++) {
      const ch = line[ci];
      const v = M.hwVariation(seed, ci, li, variation);
      const gx = penX + v.dx * size;
      const gy = y + v.dy * size;
      let alpha = baseAlpha;
      if (d.inkTexture) {
        const n = M.hwUnit(seed, (li * 100003 + ci) * 5 + 17);
        alpha = baseAlpha * (0.78 + Math.abs(n) * 0.22);
      }
      try {
        page.drawText(ch, {
          x: gx,
          y: gy,
          size: v.scale !== 1 ? size * v.scale : size,
          font,
          color: rgb(ink.r, ink.g, ink.b),
          opacity: alpha,
          rotate: degrees((a.rotation || 0) + (v.rotateDeg || 0))
        });
      } catch (_) {
        // A glyph the subset lacks is skipped rather than silently shifted.
      }
      penX += measure(ch);
    }
  }

  void boxH;
  return true;
}

function paintLegacyRects(page, a, pageW, pageH, alpha) {
  const d = a.data || {};
  const color = colorOf(a.color || d.color, '#ffd60a');
  const rects = Array.isArray(d.rects) ? d.rects : [];
  if (!rects.length) return false;
  for (const r of rects) {
    page.drawRectangle({
      x: toX(r.x, pageW),
      y: toY(r.y + r.h, pageH),
      width: r.w * pageW,
      height: r.h * pageH,
      color: rgb(color.r, color.g, color.b),
      opacity: alpha
    });
  }
  return true;
}

function paintStickyNote(page, a, pageW, pageH, font) {
  const d = a.data || {};
  const color = colorOf(a.color, '#faf3e3');
  const x = toX(a.x, pageW);
  const top = toY(a.y, pageH);
  const w = a.width * pageW;
  const h = a.height * pageH;

  page.drawRectangle({
    x,
    y: top - h,
    width: w,
    height: h,
    color: rgb(color.r, color.g, color.b),
    borderColor: rgb(0.85, 0.82, 0.76),
    borderWidth: 0.5
  });

  const text = String(d.text || '');
  // The paper card is still worth drawing for a note with no words yet.
  if (!text.trim()) return true;

  const size = Math.max(3, (Number(d.fontSize) || 12.5) * (pageW / 800));
  const lineHeight = size * 1.4;
  const pad = size * 0.6;
  const maxWidth = Math.max(1, w - pad * 2);
  const lines = M.hwWrapText(text, maxWidth, (t) => {
    try {
      return font.widthOfTextAtSize(t, size);
    } catch (_) {
      return t.length * size * 0.5;
    }
  });

  for (let i = 0; i < lines.length; i++) {
    const y = top - pad - size - i * lineHeight;
    if (y < top - h) break;
    page.drawText(lines[i], {
      x: x + pad,
      y,
      size,
      font,
      color: rgb(0.29, 0.25, 0.2)
    });
  }
  return true;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Draw every annotation onto its page.
 *
 * Order is (page, zIndex) so layer banding on screen is layer banding in print.
 * `options.onProgress(page, total)` lets the caller drive a progress UI.
 */
async function paintAll(pdfDoc, annotations, options = {}) {
  pdfDoc.registerFontkit(fontkit);
  const catalog = options.catalog || readCatalog();
  const fonts = createFontBook(pdfDoc, catalog);
  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const pages = pdfDoc.getPages();
  const list = (annotations || [])
    .filter((a) => a && a.visible !== false && a.hidden !== true)
    .filter((a) => Number(a.page) >= 1 && Number(a.page) <= pages.length)
    .sort((a, b) => (a.page !== b.page ? a.page - b.page : (a.zIndex || 0) - (b.zIndex || 0)));

  let drawn = 0;
  for (const a of list) {
    const page = pages[a.page - 1];
    const { width: pageW, height: pageH } = page.getSize();

    let painted = false;
    switch (a.type) {
      case 'freehand':
        painted = paintFreehand(page, a, pageW, pageH);
        break;
      case 'shape':
        painted = paintShape(page, a, pageW, pageH);
        break;
      case 'arrow':
      case 'connector':
        painted = paintArrow(page, a, pageW, pageH);
        break;
      case 'text':
        painted = paintStandardText(page, a, pageW, pageH, helvetica);
        break;
      case 'handwriting':
        painted = await paintHandwriting(page, a, pageW, pageH, fonts);
        break;
      case 'highlight':
        painted = paintLegacyRects(page, a, pageW, pageH, Math.min(0.4, opacityOf(a)));
        break;
      case 'underline': {
        const d = a.data || {};
        const color = colorOf(a.color || d.color, '#ffd60a');
        for (const r of Array.isArray(d.rects) ? d.rects : []) {
          page.drawRectangle({
            x: toX(r.x, pageW),
            y: toY(r.y + r.h, pageH),
            width: r.w * pageW,
            height: Math.max(0.7, pageH * 0.0035),
            color: rgb(color.r, color.g, color.b),
            opacity: opacityOf(a)
          });
        }
        break;
      }
      case 'sticky':
        painted = paintStickyNote(page, a, pageW, pageH, helvetica);
        break;
      default:
        break;
    }
    if (painted) drawn += 1;
    if (typeof options.onProgress === 'function') {
      options.onProgress(a.page, pages.length);
    }
  }

  return { drawn, warnings: fonts.warnings, embedded: fonts.embeddedCount };
}

function readCatalog() {
  try {
    return JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
  } catch (_) {
    return { fonts: [] };
  }
}

/**
 * Copy `srcPath` to `destPath` with the annotations flattened in.
 *
 * `annotations` is the plain array from the sidecar envelope. Returns
 * `{ ok, destPath, drawn, warnings }`; it never throws on a missing font,
 * because a book with one unknown hand should still export.
 */
async function exportAnnotatedPdf(options) {
  const {
    srcPath,
    destPath,
    annotations = [],
    compress = true,
    onProgress
  } = options || {};

  if (!srcPath || !fs.existsSync(srcPath)) {
    return { ok: false, error: `Source PDF not found: ${srcPath}`, drawn: 0, warnings: [] };
  }

  const bytes = fs.readFileSync(srcPath);
  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

  const result = await paintAll(pdfDoc, annotations, { onProgress, catalog: options.catalog });

  // Mark the file as annotated so a later run does not paste ink twice.
  try {
    pdfDoc.setProducer('Flipbook');
    pdfDoc.setCreator('Flipbook — annotations flattened');
    const keywords = pdfDoc.getKeywords();
    pdfDoc.setKeywords([...(keywords ? keywords.split(',').map((s) => s.trim()).filter(Boolean) : []), 'flipbook-annotated']);
  } catch (_) {
    /* metadata is a nicety, not a requirement */
  }

  const out = await pdfDoc.save({ useObjectStreams: Boolean(compress), addDefaultPage: false });
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, Buffer.from(out));

  return {
    ok: true,
    destPath,
    drawn: result.drawn,
    warnings: result.warnings,
    bytes: out.length
  };
}

module.exports = {
  exportAnnotatedPdf,
  paintAll,
  readCatalog,
  createFontBook,
  CATALOG_PATH,
  parseHex,
  rotatedOrigin,
  FONT_ROOT,
  RENDERER_ROOT
};
