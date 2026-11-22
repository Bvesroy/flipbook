/* ============================================================================
   Assembling OCR words into a page record.

   Both OCR engines report words, not a page: a string, a normalized box and a
   confidence. This turns that into exactly the shape the native extractor
   produces — `text` plus `items` (offset ranges and boxes) plus `lines` — so
   nothing downstream has to know whether a page was read from a text layer or
   from a picture. The selection engine, the highlighter, the search index and
   the AI evidence engine all consume one shape.

   Reading order is the engine's own grouping when it has one (tesseract reports
   block/paragraph/line; Vision reports observations in reading order), and
   geometric sorting when it does not.
   ========================================================================== */

const { unionRect } = require('../geometry');

/**
 * @param {Array<Object>} words [{t, x, y, w, h, c, block?, par?, line?}] normalized 0..1
 * @param {Object} [opts] { columns: number[] } not used yet; kept explicit
 * @returns {{text:string, items:Array, lines:Array, conf:number}}
 */
function assemble(words, opts = {}) {
  const list = (Array.isArray(words) ? words : [])
    .filter((w) => w && typeof w.t === 'string' && w.t.trim() && Number.isFinite(w.x) && Number.isFinite(w.y))
    .map((w) => ({
      t: w.t.trim(),
      x: w.x,
      y: w.y,
      w: Math.max(0.0001, w.w),
      h: Math.max(0.0001, w.h),
      c: Number.isFinite(w.c) ? w.c : 0,
      block: Number.isFinite(w.block) ? w.block : 0,
      par: Number.isFinite(w.par) ? w.par : 0,
      line: Number.isFinite(w.line) ? w.line : 0
    }));
  if (!list.length) return { text: '', items: [], lines: [], conf: 0 };

  const grouped = list.some((w) => w.line > 0 || w.par > 0 || w.block > 0);
  if (grouped) {
    list.sort((a, b) => a.block - b.block || a.par - b.par || a.line - b.line
      || a.y - b.y || a.x - b.x);
  } else {
    // Vision returns observations top-to-bottom, but a two-column page comes
    // back interleaved by line. Cluster by baseline first, then order lines top
    // to bottom and words left to right inside a line.
    const rows = [];
    for (const w of list.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
      const center = w.y + w.h / 2;
      let row = rows.find((r) => Math.abs(r.center - center) <= Math.max(r.h, w.h) * 0.5);
      if (!row) {
        row = { center, h: w.h, words: [] };
        rows.push(row);
      }
      row.h = Math.max(row.h, w.h);
      row.words.push(w);
    }
    rows.sort((a, b) => a.center - b.center);
    const ordered = [];
    for (const row of rows) {
      row.words.sort((a, b) => a.x - b.x);
      ordered.push(...row.words);
    }
    list.length = 0;
    list.push(...ordered);
  }

  let text = '';
  const items = [];
  const lines = [];
  let currentKey = null;
  let currentLine = null;
  let confSum = 0;
  let confN = 0;

  const flushLine = () => {
    if (!currentLine) return;
    const r = currentLine.rect;
    // OCR reports boxes, not font sizes. The box height is the only size signal
    // there is, so it is used as a proportional proxy rather than left at zero,
    // which would make every short line look like a heading to the detector.
    const sizeProxy = Math.max(1, Math.round(r.h * 1000));
    lines.push([currentLine.start, currentLine.end, r.x, r.y, r.w, r.h, 0, 0, sizeProxy]);
    currentLine = null;
  };

  for (const word of list) {
    const key = grouped ? `${word.block}:${word.par}:${word.line}` : `${word.line}`;
    if (key !== currentKey) {
      flushLine();
      currentKey = key;
      if (text.length) text += '\n';
      currentLine = { start: text.length, end: text.length, rect: { x: word.x, y: word.y, w: word.w, h: word.h } };
    } else {
      text += ' ';
    }
    const start = text.length;
    text += word.t;
    items.push([start, text.length, word.x, word.y, word.w, word.h, 0]);
    confSum += word.c;
    confN += 1;
    if (currentLine) {
      currentLine.rect = unionRect(currentLine.rect, { x: word.x, y: word.y, w: word.w, h: word.h });
      currentLine.end = text.length;
    }
  }
  flushLine();
  // No trim, and no whitespace collapse: `items` and `lines` record offsets into
  // this exact string, so rewriting it would move every highlight.
  return { text, items, lines, conf: confN ? confSum / confN : 0 };
}

module.exports = { assemble };
