/* ============================================================================
   Text geometry — the single place a character offset becomes a box.

   Two consumers depend on this and they must agree to the last pixel:

     * the highlight/search overlay, which draws marks over a rendered page;
     * the AI evidence engine, which turns a quote back into rects.

   That is why the geometric primitives live here and `main/ai/geometry.js`
   re-exports them instead of keeping a second copy. A page record carries
   `items[i] = [start, end, x, y, w, h, dir]`: an offset range into the page's
   `text` and the *normalized* (0..1, origin top-left, rotation applied) box the
   characters occupy. Because text and boxes are produced in one pass, any span
   can be projected back to boxes without guessing.

   Selection is defined here too, because "select word / sentence / paragraph"
   is a geometry question — it is answered by expanding an offset range against
   the same structures, never by re-reading the PDF.
   ========================================================================== */

/** Axis-aligned box from a pdf.js text item.
 *
 *  `t` is `Util.transform(viewport.transform, item.transform)`: the text item's
 *  matrix already composed with the page viewport. Column 4/5 of `t` is the
 *  baseline origin, columns 0/1 are the writing direction scaled by font size,
 *  and columns 2/3 are the "up" direction (scaled the same way). Multiplying the
 *  advance width along the writing direction and one em along "up" gives the
 *  four corners of the run; their hull is correct for 0°, 90°, 180° and 270°
 *  pages alike.
 *
 *  Returns null for an item with no advance, because a zero-width rect would be
 *  a highlight on nothing.
 */
function itemRectUnits(t, advanceWidth) {
  if (!t || !Number.isFinite(advanceWidth) || advanceWidth <= 0) return null;
  const [a, b, c, d, e, f] = t;
  const fontSize = Math.hypot(c, d);
  if (!(fontSize > 0)) return null;
  const ux = a / fontSize;
  const uy = b / fontSize;
  const ax = c / fontSize;
  const ay = d / fontSize;
  const w = advanceWidth;
  const p0 = [e, f];
  const p1 = [e + ux * w, f + uy * w];
  // The ascent is taken as one em: the hull only has to cover the glyphs that
  // were drawn, and pdf.js reports no per-item ascent here.
  const p2 = [e + ax * fontSize, f + ay * fontSize];
  const p3 = [p1[0] + ax * fontSize, p1[1] + ay * fontSize];
  const xs = [p0[0], p1[0], p2[0], p3[0]];
  const ys = [p0[1], p1[1], p2[1], p3[1]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Page units -> normalized page space. Rects that spill past the trim box are
 *  clamped rather than dropped: a partially visible line is still highlightable. */
function normalizeRect(rect, pageWidth, pageHeight) {
  if (!rect || !(pageWidth > 0) || !(pageHeight > 0)) return null;
  const x = clamp01(rect.x / pageWidth);
  const y = clamp01(rect.y / pageHeight);
  const x2 = clamp01((rect.x + rect.w) / pageWidth);
  const y2 = clamp01((rect.y + rect.h) / pageHeight);
  if (x2 - x <= 0.0001 || y2 - y <= 0.0001) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

function unionRect(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

function unionAll(rects) {
  let out = null;
  for (const r of rects || []) out = unionRect(out, r);
  return out;
}

const round4 = (v) => Math.round(v * 10000) / 10000;

function roundRect(r) {
  return { x: round4(r.x), y: round4(r.y), w: round4(r.w), h: round4(r.h) };
}

/** Vertical overlap test used to decide two boxes belong to one visual line. */
function sameLine(a, b) {
  const ay = a.y + a.h / 2;
  const by = b.y + b.h / 2;
  const tol = Math.max(a.h, b.h) * 0.5;
  return Math.abs(ay - by) <= tol;
}

/**
 * Union the item rects that fall inside a character span into as few boxes as
 * possible: one per visual line, touching runs merged. A three-line sentence
 * becomes three boxes, not forty glyph boxes — which is both cheap to draw and
 * looks like a highlighter rather than a mosaic.
 *
 * @param {Array<Array<number>>} items  [start, end, x, y, w, h, dir]
 */
function rectsForSpan(items, start, end) {
  if (!Array.isArray(items) || !items.length) return [];
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  const byLine = [];
  for (const it of items) {
    const s = it[0];
    const e = it[1];
    if (!(e > from) || !(s < to)) continue;
    const rect = { x: it[2], y: it[3], w: it[4], h: it[5] };
    if (!(rect.w > 0) || !(rect.h > 0)) continue;
    const line = byLine.find((l) => sameLine(l.rect, rect));
    if (line) line.rect = unionRect(line.rect, rect);
    else byLine.push({ rect });
  }
  byLine.sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 0.002 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
  return byLine.map((l) => roundRect(l.rect));
}

/** The rect a reader should be scrolled to: the first line of the passage
 *  normally, but a passage starting with a stray one-word line ("1") reads
 *  badly, so prefer the widest rect among the first two. */
function scrollTarget(rects) {
  if (!Array.isArray(rects) || !rects.length) return null;
  const head = rects.slice(0, 2);
  return head.reduce((best, r) => (r.w > best.w ? r : best), head[0]);
}

/** Union of a page's rects, used as the page-level anchor of a passage. */
function bounds(rects) {
  return unionAll(rects);
}

// --------------------------------------------------------------------------
// Text locating (offset arithmetic, no geometry)
// --------------------------------------------------------------------------

function normalizeSpace(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

/** A lowercase map from a whitespace-collapsed string back to the offsets of
 *  the original. Built so a quote copied out of a rendered page (which has
 *  different line breaks from the extracted text) can still be located without
 *  the caller guessing which whitespace differed. */
function collapsedIndex(text) {
  const src = String(text == null ? '' : text);
  const chars = [];
  const offsets = [];
  let lastSpace = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const isSpace = /\s/.test(ch);
    if (isSpace) {
      if (lastSpace) continue;
      chars.push(' ');
      offsets.push(i);
      lastSpace = true;
    } else {
      chars.push(ch.toLowerCase());
      offsets.push(i);
      lastSpace = false;
    }
  }
  return { collapsed: chars.join(''), offsets };
}

/** Find `needle` in `haystack` ignoring whitespace runs and case, reporting the
 *  span in *haystack* offsets. Returns null when the text is not there — the
 *  correct answer for a quote that was invented or for a search miss. */
function locateText(haystack, needle) {
  const target = normalizeSpace(needle).toLowerCase();
  if (!target) return null;
  const { collapsed, offsets } = collapsedIndex(haystack);
  const idx = collapsed.indexOf(target);
  if (idx < 0) return null;
  const startOffset = offsets[idx];
  const endIdx = idx + target.length - 1;
  const endOffset = offsets[Math.min(endIdx, offsets.length - 1)] + 1;
  return { start: startOffset, end: endOffset };
}

/** All non-overlapping occurrences of `needle`, case/diacritic-insensitive. */
function locateAll(haystack, needle, { limit = 500, from = 0 } = {}) {
  const out = [];
  const src = String(haystack == null ? '' : haystack);
  if (!src) return out;
  const { collapsed, offsets } = collapsedIndex(src);
  const target = normalizeSpace(needle).toLowerCase();
  if (!target) return out;
  let at = Math.max(0, Math.min(collapsed.length, from));
  while (out.length < limit) {
    const idx = collapsed.indexOf(target, at);
    if (idx < 0) break;
    out.push({ start: offsets[idx], end: offsets[Math.min(idx + target.length - 1, offsets.length - 1)] + 1 });
    at = idx + Math.max(1, target.length);
  }
  return out;
}

/** Split text into sentences, keeping offsets. Abbreviations and decimals are
 *  the usual way this goes wrong, so a break requires the next character to look
 *  like the start of a sentence. */
function sentences(text) {
  const src = String(text == null ? '' : text);
  const out = [];
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '\n') continue;
    let j = i + 1;
    while (j < src.length && /[\s"'”’)\]]/.test(src[j])) j++;
    if (j >= src.length) break;
    if (!/[A-Z0-9\u00c0-\u00de«“"'(]/.test(src[j])) continue;
    const end = i + 1;
    if (end - start > 0) out.push({ start, end });
    start = j;
    i = j - 1;
  }
  if (start < src.length) out.push({ start, end: src.length });
  return out;
}

// --------------------------------------------------------------------------
// Page structures: words, lines, paragraphs
// --------------------------------------------------------------------------

/** Index of the line containing `offset`, or -1. Lines are sorted and disjoint. */
function lineIndexAt(lines, offset) {
  if (!Array.isArray(lines) || !lines.length) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const line = lines[mid];
    if (offset < line[0]) hi = mid - 1;
    else if (offset >= line[1]) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/**
 * Project a word's slice of an item rect onto its own box.
 *
 * A pdf.js text item is usually a whole word or a run of words separated by
 * spaces, so the geometric share of a word inside the item is the share of the
 * item's characters it holds. That is exact for monospaced faces and within a
 * character for proportional ones — and it is the only per-character position
 * available without a second glyph-level parse.
 */
function subRect(rect, fromRatio, toRatio, dir) {
  if (dir === 1) {
    const h = rect.h * (toRatio - fromRatio);
    return { x: rect.x, y: rect.y + rect.h * fromRatio, w: rect.w, h };
  }
  const w = rect.w * (toRatio - fromRatio);
  return { x: rect.x + rect.w * fromRatio, y: rect.y, w, h: rect.h };
}

/**
 * Words of a page, each with its own offsets and box.
 *
 * Words are derived, not stored: the page record keeps runs (cheap, exact) and
 * this turns them into selectable units on demand. Results are memoized on the
 * page record under a non-enumerable key so a drag-select over one page does not
 * rebuild the list per mousemove, while nothing extra is serialized to disk.
 */
function wordsFromPage(page) {
  if (!page || typeof page.text !== 'string') return [];
  if (page.__words) return page.__words;
  const items = Array.isArray(page.items) ? page.items : [];
  const text = page.text;
  const words = [];
  for (const it of items) {
    const s = it[0];
    const e = it[1];
    if (!(e > s)) continue;
    const dir = it[6] === 1 ? 1 : 0;
    const rect = { x: it[2], y: it[3], w: it[4], h: it[5] };
    const run = text.slice(s, e);
    const span = run.length || 1;
    const re = /[^\s]+/g;
    let m;
    while ((m = re.exec(run))) {
      const a = m.index;
      const b = m.index + m[0].length;
      words.push({
        text: m[0],
        start: s + a,
        end: s + b,
        dir,
        line: lineIndexAt(page.lines, s + a),
        rect: subRect(rect, a / span, b / span, dir)
      });
    }
  }
  Object.defineProperty(page, '__words', { value: words, enumerable: false, configurable: true });
  return words;
}

/** The word containing `offset` (or the nearest word before/after it). */
function wordAt(page, offset) {
  const words = wordsFromPage(page);
  if (!words.length) return null;
  const n = Math.max(0, Math.min(page.text.length, offset | 0));
  let lo = 0;
  let hi = words.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const w = words[mid];
    if (n < w.start) hi = mid - 1;
    else if (n >= w.end) lo = mid + 1;
    else return w;
  }
  // Between words (a space or a line break): take the end of the previous word.
  const prev = words[Math.max(0, lo - 1)];
  const next = words[Math.min(words.length - 1, lo)];
  if (!prev) return next;
  if (!next) return prev;
  return n - prev.end <= next.start - n ? prev : next;
}

function sentenceAt(page, offset) {
  if (!page || typeof page.text !== 'string') return null;
  const parts = sentences(page.text);
  if (!parts.length) return null;
  const n = Math.max(0, Math.min(page.text.length, offset | 0));
  for (const part of parts) {
    if (n >= part.start && n < part.end) return part;
  }
  return parts[parts.length - 1];
}

/** Median line height of a page, used as the paragraph-gap yardstick. */
function medianLineGap(lines) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const gap = lines[i][3] - (lines[i - 1][3] + lines[i - 1][5]);
    if (gap > -1) gaps.push(gap);
  }
  if (!gaps.length) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/**
 * The paragraph around `offset`.
 *
 * A paragraph is a run of lines that share a column and read continuously: the
 * text between them has no blank line, the vertical gap stays near the page's
 * median, and the font size does not jump. Headings deliberately break
 * paragraphs, because selecting a heading and its body together is never what a
 * reader meant.
 */
function paragraphAt(page, offset) {
  const lines = Array.isArray(page.lines) ? page.lines : [];
  if (!lines.length) return null;
  const idx = lineIndexAt(lines, Math.max(0, Math.min(page.text.length, offset | 0)));
  if (idx < 0) return null;
  const text = page.text;
  const gapMed = medianLineGap(lines);
  const sizeOf = (l) => Number(l[8]) || 0;
  const sameParagraph = (a, b) => {
    if (a[6] !== b[6]) return false;                       // different column
    if (text.slice(a[1], b[0]).includes('\n\n')) return false; // explicit break
    const gap = b[3] - (a[3] + a[5]);
    if (gapMed > 0 && gap > gapMed * 1.6 + 0.004) return false;
    const sa = sizeOf(a);
    const sb = sizeOf(b);
    if (sa > 0 && sb > 0 && Math.max(sa, sb) / Math.min(sa, sb) > 1.25) return false;
    return true;
  };
  let from = idx;
  let to = idx;
  while (from > 0 && sameParagraph(lines[from - 1], lines[from])) from -= 1;
  while (to + 1 < lines.length && sameParagraph(lines[to], lines[to + 1])) to += 1;
  return { start: lines[from][0], end: lines[to][1] };
}

/** Expand a raw offset range to the requested unit. `mode` is the API's name for
 *  what the reader asked for; junk or absent modes keep the range as given. */
function expandRange(page, start, end, mode = 'auto') {
  const len = page && typeof page.text === 'string' ? page.text.length : 0;
  if (!len) return { start: 0, end: 0 };
  let s = Math.max(0, Math.min(len, Number(start) || 0));
  let e = Math.max(0, Math.min(len, Number(end) || 0));
  if (e < s) [s, e] = [e, s];
  if (e === s) e = Math.min(len, s + 1);

  switch (mode) {
    case 'char':
      return { start: s, end: e };
    case 'word': {
      const a = wordAt(page, s);
      const b = wordAt(page, Math.max(s, e - 1));
      if (!a || !b) return { start: s, end: e };
      return { start: a.start, end: b.end };
    }
    case 'line': {
      const la = lineIndexAt(page.lines, s);
      const lb = lineIndexAt(page.lines, Math.max(s, e - 1));
      if (la < 0 || lb < 0) return { start: s, end: e };
      return { start: page.lines[la][0], end: page.lines[lb][1] };
    }
    case 'sentence': {
      const a = sentenceAt(page, s);
      const b = sentenceAt(page, Math.max(s, e - 1));
      if (!a || !b) return { start: s, end: e };
      return { start: a.start, end: b.end };
    }
    case 'paragraph': {
      const a = paragraphAt(page, s);
      const b = paragraphAt(page, Math.max(s, e - 1));
      if (!a || !b) return { start: s, end: e };
      return { start: a.start, end: b.end };
    }
    default:
      return { start: s, end: e };
  }
}

/** Text around a span, for a preview, a tooltip or an AI context window. */
function contextFor(page, start, end, { chars = 60 } = {}) {
  const text = (page && page.text) || '';
  const s = Math.max(0, Math.min(text.length, start | 0));
  const e = Math.max(s, Math.min(text.length, end | 0));
  const from = Math.max(0, s - chars);
  const to = Math.min(text.length, e + chars);
  return {
    before: normalizeSpace(text.slice(from, s)),
    text: text.slice(s, e),
    after: normalizeSpace(text.slice(e, to))
  };
}

/**
 * The selection payload every consumer receives.
 *
 * `source` is carried through on purpose: the application must be able to say
 * whether a passage is native text or an OCR reading, because their confidence
 * is not the same and a highlight placed on an OCR guess should be described as
 * one.
 */
function buildSelection(page, start, end, { mode = 'auto', source = null } = {}) {
  if (!page || typeof page.text !== 'string') return null;
  const range = expandRange(page, start, end, mode);
  if (!(range.end > range.start)) return null;
  const text = page.text.slice(range.start, range.end);
  if (!text.trim()) return null;
  const rects = rectsForSpan(page.items, range.start, range.end);
  const lineIdx = lineIndexAt(page.lines, range.start);
  return {
    page: page.n,
    start: range.start,
    end: range.end,
    text,
    rects,
    bounds: bounds(rects),
    scrollTarget: scrollTarget(rects),
    line: lineIdx >= 0 ? { index: lineIdx, rect: rectFromLine(page.lines[lineIdx]) } : null,
    source: source || (page.src === 'ocr' || page.ocr ? 'ocr' : 'native'),
    kind: page.kind || null,
    confidence: Number.isFinite(page.conf) && page.conf > 0 ? page.conf : null,
    orientation: lineIdx >= 0 && page.lines[lineIdx][7] === 1 ? 'vertical' : 'horizontal'
  };
}

function rectFromLine(line) {
  return { x: line[2], y: line[3], w: line[4], h: line[5] };
}

/** Words that carry no retrieval signal on their own. Owned here because both the
 *  reader's find index and the assistant's retriever must drop the same ones. */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were',
  'be', 'been', 'by', 'as', 'at', 'from', 'that', 'this', 'these', 'those', 'it', 'its', 'what',
  'which', 'who', 'how', 'why', 'when', 'where', 'does', 'do', 'did', 'say', 'says', 'about',
  'author', 'discuss', 'discusses', 'explain', 'explains', 'find', 'give', 'me', 'can', 'you'
]);

module.exports = {
  itemRectUnits,
  normalizeRect,
  unionRect,
  unionAll,
  rectsForSpan,
  scrollTarget,
  bounds,
  normalizeSpace,
  collapsedIndex,
  locateText,
  locateAll,
  sentences,
  lineIndexAt,
  wordsFromPage,
  wordAt,
  sentenceAt,
  paragraphAt,
  expandRange,
  contextFor,
  buildSelection,
  rectFromLine,
  roundRect,
  sameLine,
  clamp01,
  STOPWORDS
};
