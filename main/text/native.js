/* ============================================================================
   Native PDF text extraction.

   The primary strategy of Feature 3, and the only required one: a digitally
   produced PDF already contains characters *and* their positions. Reading them
   out of pdf.js costs a few milliseconds per page and needs no model, no
   rasterisation and no OCR.

   This module is the single native extractor in Flipbook. `main/ai/extract.js`
   re-exports it, `main/text/engine.js` calls it directly, and the AI indexer
   consumes the engine's output. A second extractor would be a second answer to
   "what does page 7 say", which is exactly the duplication this feature exists
   to remove.

   What one pass produces:

     * `text` in reading order — columns first, then lines, then runs;
     * `items[i] = [start, end, x, y, w, h, dir]`, an offset range into `text`
       and the normalized box those characters occupy;
     * `lines[i] = [start, end, x, y, w, h, column, dir, fontSize]`;
     * the geometric facts the classifier needs: how much of the page is drawn
       images, and whether the text layer is coherent at all.

   Layout handling, in the order applied:
     1. every text item is projected through the page viewport, so rotation and
        page size are resolved into the page's *displayed* box;
     2. items are clustered into lines by baseline, tolerant of the jitter a PDF
        may have within one visual line;
     3. a line whose runs are separated by a large gap is split, so a phantom
        full-measure line cannot swallow two columns;
     4. lines are clustered into columns by horizontal overlap, with
        full-measure lines treated as block boundaries (headings, abstracts);
     5. blocks are emitted column by column, top to bottom.
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');

const { itemRectUnits, normalizeRect, unionRect } = require('./geometry');

const STANDARD_FONTS_DIR =
  path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;

let cachedPdfjs = null;
/** pdf.js is heavy and stateful; one instance per process is enough. Resolved
 *  lazily so a unit test that only exercises geometry never pays for it. */
function defaultPdfjs() {
  if (!cachedPdfjs) cachedPdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  return cachedPdfjs;
}

/** A page with fewer real characters than this is treated as a scan. Mirrors
 *  CLASSIFY.minChars, and is exported so the AI pipeline keeps its old knob. */
const SCANNED_TEXT_THRESHOLD = 24;

/** Above this many characters a page is body text by definition, so the image
 *  operator list is not walked: whatever figures it holds, its text is complete
 *  and selectable and OCR has nothing to add. Walking operators costs a parse of
 *  the whole content stream, which is the one thing this module must avoid. */
const IMAGE_ANALYSIS_CHAR_CEILING = 800;

function abortError() {
  const err = new Error('Extraction cancelled');
  err.code = 'aborted';
  return err;
}

/** Group items into lines by baseline, separately per orientation so a rotated
 *  running head is not folded into the body text. */
function clusterLines(items) {
  const horiz = items.filter((it) => it.dir === 'h').sort((a, b) => (a.baseY - b.baseY) || (a.x - b.x));
  const vert = items.filter((it) => it.dir === 'v').sort((a, b) => (a.baseX - b.baseX) || (a.y - b.y));
  const lines = [];

  function cluster(list, axis) {
    let current = null;
    for (const it of list) {
      const value = axis === 'y' ? it.baseY : it.baseX;
      if (current) {
        const tol = Math.max(current.fontSize, it.fontSize) * 0.5;
        if (Math.abs(value - current.value) <= tol) {
          current.items.push(it);
          current.fontSize = Math.max(current.fontSize, it.fontSize);
          continue;
        }
      }
      current = { value, items: [it], fontSize: it.fontSize, dir: it.dir };
      lines.push(current);
    }
  }
  cluster(horiz, 'y');
  cluster(vert, 'x');

  for (const line of lines) {
    line.items.sort((a, b) => (line.dir === 'h' ? a.x - b.x : a.y - b.y));
    let rect = null;
    for (const it of line.items) rect = unionRect(rect, it.rect);
    line.rect = rect || { x: 0, y: 0, w: 0, h: 0 };
    line.fontSize = line.items.reduce((m, it) => Math.max(m, it.fontSize), 1);
  }
  return lines;
}

/** Cluster horizontal lines into columns and order them for reading.
 *
 *  The heuristic that makes two-column papers come out right: a line spanning
 *  most of the measure is a heading or a float and ends the current column band.
 *  Everything else joins the column whose horizontal range it overlaps. */
function orderLines(lines, pageWidth) {
  const fullWidthThreshold = pageWidth * 0.62;
  const blocks = [];
  let band = { columns: [], lines: [] };

  const flushBand = () => {
    if (!band.lines.length) return;
    const columns = band.columns;
    band.lines.sort((a, b) => {
      if (a.column !== b.column) return a.column - b.column;
      return a.rect.y - b.rect.y;
    });
    blocks.push({ kind: 'columns', lines: band.lines, columnCount: columns.length });
    band = { columns: [], lines: [] };
  };

  for (const line of lines) {
    const isFull = line.rect.w >= fullWidthThreshold;
    if (isFull) {
      flushBand();
      blocks.push({ kind: 'full', lines: [line], columnCount: 1 });
      continue;
    }
    let match = null;
    for (let i = 0; i < band.columns.length; i++) {
      const col = band.columns[i];
      const overlap = Math.min(col.x1, line.rect.x + line.rect.w) - Math.max(col.x0, line.rect.x);
      if (overlap > line.rect.w * 0.5) { match = i; break; }
      if (Math.abs(line.rect.x - col.x0) <= pageWidth * 0.04) { match = i; break; }
    }
    if (match == null) {
      match = band.columns.length;
      band.columns.push({ x0: line.rect.x, x1: line.rect.x + line.rect.w });
    } else {
      const col = band.columns[match];
      col.x0 = Math.min(col.x0, line.rect.x);
      col.x1 = Math.max(col.x1, line.rect.x + line.rect.w);
    }
    line.column = match;
    band.lines.push(line);
  }
  flushBand();

  // Renumber columns within each band by their left edge: a second column may be
  // discovered before its neighbour, so the discovery order is not reading order.
  for (const block of blocks) {
    if (block.kind !== 'columns') {
      block.lines.forEach((l) => { l.column = 0; l.columnCount = 1; });
      continue;
    }
    const ranges = new Map();
    for (const line of block.lines) {
      const r = ranges.get(line.column);
      ranges.set(line.column, r ? unionRect(r, line.rect) : line.rect);
    }
    const ordered = [...ranges.entries()].sort((a, b) => a[1].x - b[1].x).map(([key]) => key);
    const remap = new Map(ordered.map((key, i) => [key, i]));
    for (const line of block.lines) line.column = remap.get(line.column) || 0;
    block.columnCount = ordered.length;
  }

  return blocks;
}

/**
 * Collapse the whitespace that EOL markers and empty items leave behind, keeping
 * a boundary table from every source offset to its output offset.
 *
 * If the text were rewritten after offsets were recorded, every highlight would
 * land a few characters off (and drift further down the page), so text is only
 * ever collapsed together with this table and spans are remapped through it.
 */
function collapseWhitespace(raw) {
  const chars = [];
  const origin = [];
  const n = raw.length;
  let i = 0;
  while (i < n) {
    const ch = raw[i];
    if (ch === ' ' || ch === '\t') {
      let j = i;
      while (j < n && (raw[j] === ' ' || raw[j] === '\t')) j += 1;
      if (raw[j] === '\n') { i = j; continue; }
      for (let k = i; k < j; k += 1) {
        chars.push(raw[k]);
        origin.push(k);
      }
      i = j;
      continue;
    }
    if (ch === '\n') {
      let j = i;
      while (j < n && raw[j] === '\n') j += 1;
      const keep = Math.min(2, j - i);
      for (let k = 0; k < keep; k += 1) {
        chars.push('\n');
        origin.push(i + k);
      }
      i = j;
      continue;
    }
    chars.push(ch);
    origin.push(i);
    i += 1;
  }

  let start = 0;
  while (start < chars.length && /\s/.test(chars[start])) start += 1;
  let end = chars.length;
  while (end > start && /\s/.test(chars[end - 1])) end -= 1;

  const boundary = new Int32Array(n + 1);
  let p = start;
  for (let s = 0; s <= n; s += 1) {
    while (p < end && origin[p] < s) p += 1;
    boundary[s] = p - start;
  }
  return { text: chars.slice(start, end).join(''), boundary };
}

/** Map a source span through the boundary table produced by collapseWhitespace. */
function remapSpan(boundary, start, end) {
  const last = boundary.length - 1;
  const s = Math.max(0, Math.min(last, Number(start) || 0));
  const e = Math.max(0, Math.min(last, Number(end) || 0));
  return [boundary[s], boundary[e]];
}

/**
 * Build the page text from the ordered runs, recording offsets as it goes.
 *
 * Separators carry meaning: a single newline is a line break inside a paragraph,
 * a double newline is a paragraph or column break, and the chunker and the
 * paragraph selector both prefer to split on the latter.
 */
function buildPageText(blocks) {
  let text = '';
  const items = [];
  const lines = [];
  let prev = null;

  for (const block of blocks) {
    for (const line of block.lines) {
      const startedBlock = prev && (prev.block !== block || prev.column !== line.column);
      if (prev) {
        if (startedBlock) text += '\n\n';
        else if (prev.line !== line) text += '\n';
        else text += ' ';
      }
      const lineStart = text.length;
      for (const it of line.items) {
        const str = it.str;
        if (!str) continue;
        const start = text.length;
        text += str;
        items.push([start, text.length, it.nx, it.ny, it.nw, it.nh, it.dir === 'h' ? 0 : 1]);
        if (it.hasEOL) text += '\n';
      }
      lines.push([
        lineStart,
        text.length,
        line.nx,
        line.ny,
        line.nw,
        line.nh,
        line.column,
        line.dir === 'h' ? 0 : 1,
        Math.round(line.fontSize * 100) / 100
      ]);
      prev = { block, column: line.column, line };
    }
  }

  const collapsed = collapseWhitespace(text);
  const normalizedItems = [];
  for (const item of items) {
    const [start, end] = remapSpan(collapsed.boundary, item[0], item[1]);
    if (end <= start) continue; // an item that was only whitespace
    normalizedItems.push([start, end, item[2], item[3], item[4], item[5], item[6]]);
  }
  const normalizedLines = [];
  for (const line of lines) {
    const [start, end] = remapSpan(collapsed.boundary, line[0], line[1]);
    if (end <= start) continue;
    normalizedLines.push([start, end, ...line.slice(2)]);
  }
  return { text: collapsed.text, items: normalizedItems, lines: normalizedLines };
}

/** Section headings, so "the limitations section" can be scoped without
 *  embeddings. A heading is a short line set larger than the page's body text,
 *  or a line that looks like a numbered/chapter title. */
function detectSections(lines, text) {
  const sizes = [];
  for (const line of lines) {
    const len = line[1] - line[0];
    if (len > 24) sizes.push(line[8]);
  }
  sizes.sort((a, b) => a - b);
  const median = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 12;
  const out = [];
  const headingPattern = /^(chapter\b|part\b|section\b|\d+(\.\d+)*\s+\S|[IVXLC]+\.\s+\S)/i;
  for (const line of lines) {
    const start = line[0];
    const end = line[1];
    const raw = text.slice(start, end).trim();
    if (!raw || raw.length > 90) continue;
    // OCR lines carry no font size. With every size at zero the median is zero
    // too, and a naive ratio test would make every short line a heading.
    const fontSize = Number(line[8]);
    const isBig = Number.isFinite(fontSize) && fontSize > 0 && median > 0
      && fontSize >= median * 1.18 && raw.length < 70;
    const isNumbered = headingPattern.test(raw);
    const isCaps = raw.length > 3 && raw === raw.toUpperCase() && /[A-Z]{3,}/.test(raw) && raw.length < 60;
    if (isBig || isNumbered || isCaps) {
      out.push({ start, end, title: raw.replace(/\s+/g, ' '), fontSize: line[8] });
    }
  }
  return out;
}

/** Corners of a 2×3 matrix applied to the unit square, normalized by the page. */
function imageRectFromMatrix(m, width, height, w, h) {
  const [a, b, c, d, e, f] = m;
  const corners = [
    [e, f],
    [e + a * w, f + b * w],
    [e + c * h, f + d * h],
    [e + a * w + c * h, f + b * w + d * h]
  ];
  const xs = corners.map((p) => p[0] / width);
  const ys = corners.map((p) => p[1] / height);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * How much of the page is drawn images, and where.
 *
 * Only the transform and paint-image operators are tracked, so this walks the
 * content stream once without decoding any image data. The union of the image
 * boxes is used rather than the sum, because two full-page images drawn in
 * sequence (a white background and the scan) must not add up to 200 %.
 */
function analyzeImages(page, lib) {
  const OPS = (lib && lib.OPS) || {};
  const opList = page.__operatorList;
  if (!opList || !Array.isArray(opList.fnArray)) return null;
  const width = page.__viewportWidth;
  const height = page.__viewportHeight;
  if (!(width > 0) || !(height > 0)) return null;

  let ctm = [1, 0, 0, 1, 0, 0];
  let regions = [];
  let count = 0;
  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];
    if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      ctm = args.slice(0, 6).map(Number);
      continue;
    }
    const paints = fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject
      || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject;
    if (!paints) continue;
    count += 1;
    let w = 0;
    let h = 0;
    if (fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const img = args && args[0];
      w = Number(img && (img.width || img.w)) || 0;
      h = Number(img && (img.height || img.h)) || 0;
    } else {
      w = Number(args && args[1]) || 0;
      h = Number(args && args[2]) || 0;
    }
    if (!(w > 0) || !(h > 0)) continue;
    const rect = imageRectFromMatrix(ctm, width, height, w, h);
    const area = Math.max(0, rect.w) * Math.max(0, rect.h);
    if (area <= 0) continue;
    regions.push({ ...rect, area: Math.min(1, area) });
  }
  regions.sort((a, b) => b.area - a.area);
  let union = null;
  for (const r of regions) union = unionRect(union, r);
  return {
    count,
    // Union hull, clamped: a scan rotated past the trim box can extend beyond 1.
    area: union ? Math.max(0, Math.min(1, union.w)) * Math.max(0, Math.min(1, union.h)) : 0,
    regions: regions.slice(0, 12)
  };
}

/**
 * Extract one page natively.
 *
 * Returns the page record plus `facts` — the raw evidence the classifier reads.
 * It never OCRs and never rasterises: that decision belongs to the engine, which
 * knows whether a user actually asked for text on this page.
 */
async function extractPageNative(page, pageNumber, { lib = null } = {}) {
  const api = lib || defaultPdfjs();
  const viewport = page.getViewport({ scale: 1 });
  const width = viewport.width;
  const height = viewport.height;
  const record = {
    n: pageNumber,
    w: Math.round(width * 100) / 100,
    h: Math.round(height * 100) / 100,
    rot: page.rotate || 0,
    kind: null,
    src: 'native',
    text: '',
    items: [],
    lines: [],
    ocr: false,
    conf: null
  };

  let content = null;
  try {
    content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
  } catch (err) {
    content = null;
  }

  const raw = [];
  if (content && Array.isArray(content.items)) {
    for (const it of content.items) {
      if (typeof it.str !== 'string' || !it.str.length || !it.transform) continue;
      const t = api.Util.transform(viewport.transform, it.transform);
      const rect = itemRectUnits(t, it.width);
      if (!rect) continue;
      const fontSize = Math.hypot(t[2], t[3]) || it.height || 10;
      const dir = Math.abs(t[0]) >= Math.abs(t[1]) ? 'h' : 'v';
      const nr = normalizeRect(rect, width, height);
      if (!nr) continue;
      raw.push({
        str: it.str,
        hasEOL: !!it.hasEOL,
        fontSize,
        dir,
        rect,
        x: rect.x,
        y: rect.y,
        baseX: t[4],
        baseY: t[5],
        nx: nr.x,
        ny: nr.y,
        nw: nr.w,
        nh: nr.h
      });
    }
  }

  if (raw.length) {
    const lines = clusterLines(raw);
    for (const line of lines) {
      const nr = normalizeRect(line.rect, width, height) || { x: 0, y: 0, w: 0, h: 0 };
      line.nx = nr.x;
      line.ny = nr.y;
      line.nw = nr.w;
      line.nh = nr.h;
      // A line whose runs are separated by a big gap is not one line of prose;
      // splitting it keeps column detection from seeing a phantom full measure.
      if (line.dir === 'h' && line.items.length > 1) {
        const sorted = line.items;
        const pieces = [sorted[0]];
        const split = [];
        for (let i = 1; i < sorted.length; i++) {
          const prevItem = sorted[i - 1];
          const gap = sorted[i].x - (prevItem.x + prevItem.rect.w);
          if (gap > Math.max(prevItem.fontSize, sorted[i].fontSize) * 2.4) split.push(pieces.length);
          pieces.push(sorted[i]);
        }
        if (split.length) {
          const rebuilt = [];
          let from = 0;
          for (const at of [...split, pieces.length]) {
            const slice = pieces.slice(from, at);
            let r = null;
            for (const s of slice) r = unionRect(r, s.rect);
            const nr2 = normalizeRect(r, width, height) || { x: 0, y: 0, w: 0, h: 0 };
            rebuilt.push({
              value: line.value,
              items: slice,
              fontSize: line.fontSize,
              dir: 'h',
              rect: r,
              nx: nr2.x,
              ny: nr2.y,
              nw: nr2.w,
              nh: nr2.h
            });
            from = at;
          }
          line.__split = rebuilt;
        }
      }
    }
    const flat = [];
    for (const line of lines) {
      if (line.__split) flat.push(...line.__split);
      else flat.push(line);
    }
    const ordered = orderLines(flat.filter((l) => l.dir === 'h'), width);
    const vertical = flat.filter((l) => l.dir === 'v');
    if (vertical.length) {
      // Vertical text is rare enough that a plain top-to-bottom pass is honest.
      ordered.push({ kind: 'full', lines: vertical.slice().sort((a, b) => a.rect.y - b.rect.y), columnCount: 1 });
    }
    const built = buildPageText(ordered);
    record.text = built.text;
    record.items = built.items;
    record.lines = built.lines;
  }

  record.sections = detectSections(record.lines, record.text);

  let images = null;
  const realChars = record.text.replace(/\s/g, '').length;
  if (realChars < IMAGE_ANALYSIS_CHAR_CEILING) {
    try {
      page.__viewportWidth = width;
      page.__viewportHeight = height;
      page.__operatorList = await page.getOperatorList();
      images = analyzeImages(page, api);
    } catch (err) {
      images = null;
    } finally {
      if (page) {
        delete page.__operatorList;
        delete page.__viewportWidth;
        delete page.__viewportHeight;
      }
    }
  }

  const facts = {
    textChars: realChars,
    itemCount: record.items.length,
    lineCount: record.lines.length,
    pageArea: 1,
    imageArea: images ? images.area : 0,
    imageCount: images ? images.count : 0,
    imageRegions: images ? images.regions : [],
    imageAnalysis: images ? 'computed' : 'skipped'
  };
  return { record, facts };
}

/**
 * Extract a whole document natively, page by page.
 *
 * Used by the AI index builder and by the benchmark harness. The interactive
 * reader path uses the engine's lazy per-page API instead, because extracting
 * 900 pages to show page 1 is exactly the wall-clock cost this feature avoids.
 */
async function extractDocumentNative({
  filePath = null,
  data = null,
  maxPages = null,
  fromPage = 1,
  onProgress = null,
  signal = null,
  pdfjs = null
} = {}) {
  const lib = pdfjs || defaultPdfjs();
  let bytes = data;
  if (!bytes) {
    if (!filePath) throw new Error('extractDocumentNative needs a filePath or data');
    bytes = new Uint8Array(await fs.promises.readFile(filePath));
  }
  const doc = await lib.getDocument({
    data: bytes.slice ? bytes.slice() : bytes,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    standardFontDataUrl: STANDARD_FONTS_DIR
  }).promise;

  const pages = [];
  try {
    const start = Math.max(1, Math.floor(fromPage) || 1);
    const total = maxPages ? Math.min(doc.numPages, start + maxPages - 1) : doc.numPages;
    for (let i = start; i <= total; i++) {
      if (signal && signal.aborted) throw abortError();
      const page = await doc.getPage(i);
      const { record } = await extractPageNative(page, i, { lib });
      pages.push(record);
      page.cleanup();
      if (onProgress) onProgress({ page: i, pages: total });
    }
    return { pageCount: doc.numPages, pages, textChars: pages.reduce((n, p) => n + p.text.length, 0) };
  } finally {
    try { await doc.destroy(); } catch (err) { /* nothing left to release */ }
  }
}

/** Convenience for a caller that only wants one page's text. */
async function extractPageText(page, pageNumber, { lib = null } = {}) {
  const { record, facts } = await extractPageNative(page, pageNumber, { lib });
  return { text: record.text, facts, record };
}

module.exports = {
  defaultPdfjs,
  extractPageNative,
  extractPageText,
  extractDocumentNative,
  analyzeImages,
  detectSections,
  clusterLines,
  orderLines,
  buildPageText,
  collapseWhitespace,
  SCANNED_TEXT_THRESHOLD,
  IMAGE_ANALYSIS_CHAR_CEILING,
  STANDARD_FONTS_DIR
};
