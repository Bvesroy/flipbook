/* ============================================================================
   PDF text geometry.

   The whole highlighting feature rests on one claim: a rect handed to the
   renderer is the rect the PDF's own text items occupy. This module is the only
   place that claim is computed, so it can be tested in isolation, in a plain
   Node process, with no canvas, no window and no PDF renderer.

   Coordinate system: normalized page space, (0,0) at the top-left of the page as
   displayed and (1,1) at the bottom-right, with page rotation already applied by
   the caller's viewport matrix. Normalized page space means a highlight does not
   care about zoom, device pixel ratio, page size or whether the reader has
   scrolled — the renderer multiplies by the element's own box and is done.
   ========================================================================== */

const { LIMITS } = require('./contracts');

/** Axis-aligned box from a pdf.js text item.
 *
 *  `t` is `Util.transform(viewport.transform, item.transform)`: the text item's
 *  matrix already composed with the page viewport. Column 4/5 of `t` is the
 *  baseline origin, columns 0/1 are the writing direction scaled by font size,
 *  and columns 2/3 are the "up" direction (toward the tops of the glyphs) scaled
 *  the same way. Multiplying the item's advance width along the writing
 *  direction and the ascent along "up" gives the four corners of the run, and
 *  their axis-aligned hull is correct for 0°, 90°, 180° and 270° pages alike.
 *
 *  Returns null for an item with no advance (whitespace between words), because
 *  a zero-width rect would be a highlight on nothing.
 */
function itemRectUnits(t, advanceWidth) {
  if (!t || !Number.isFinite(advanceWidth) || advanceWidth <= 0) return null;
  const [a, b, c, d, e, f] = t;
  const fontSize = Math.hypot(c, d);
  if (!(fontSize > 0)) return null;
  // Unit writing direction and unit "up" direction, both in page units.
  const ux = a / fontSize;
  const uy = b / fontSize;
  const ax = c / fontSize;
  const ay = d / fontSize;
  const w = advanceWidth;
  const p0 = [e, f];
  const p1 = [e + ux * w, f + uy * w];
  // The ascent is taken as one em: the hull only has to cover the glyphs that
  // were actually drawn, and pdf.js does not report per-item ascent here.
  const p2 = [e + ax * fontSize, f + ay * fontSize];
  const p3 = [p1[0] + ax * fontSize, p1[1] + ay * fontSize];
  const xs = [p0[0], p1[0], p2[0], p3[0]];
  const ys = [p0[1], p1[1], p2[1], p3[1]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Page units -> normalized page space. Rects outside the page (rotated runs
 *  whose hull spills past the trim box) are clamped rather than dropped: a
 *  partially visible line should still be highlightable. */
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

/** Two rects on the same visual line, close enough to be one highlight. */
function sameLine(a, b) {
  const ay = a.y + a.h / 2;
  const by = b.y + b.h / 2;
  const tol = Math.max(a.h, b.h) * 0.55;
  return Math.abs(ay - by) <= tol;
}

/**
 * Union the item rects that fall inside a character span into as few boxes as
 * possible: one per visual line, with runs that touch on the same line merged
 * again. A three-line sentence becomes three boxes, not forty glyph boxes —
 * which is both the cheap thing to draw and the thing that looks like a
 * highlighter rather than a mosaic.
 *
 * @param {Array<Array<number>>} items  [start, end, x, y, w, h, dir]
 * @param {number} start
 * @param {number} end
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
    if (line) {
      line.rect = unionRect(line.rect, rect);
    } else {
      byLine.push({ rect });
    }
  }
  byLine.sort((a, b) => (Math.abs(a.rect.y - b.rect.y) > 0.002 ? a.rect.y - b.rect.y : a.rect.x - b.rect.x));
  return byLine.map((l) => roundRect(l.rect));
}

/** The rect a reader should be scrolled to: the first line of the passage
 *  normally, but a passage that starts with a stray one-word line ("1") reads
 *  badly, so prefer the widest rect among the first two lines. */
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
// Text locating
// --------------------------------------------------------------------------

function normalizeSpace(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

/** A lowercase map from a whitespace-collapsed string back to the offsets of
 *  the original. Built so a quote copied out of a rendered page (which has
 *  different line breaks and hyphenation from the extracted text) can still be
 *  located without the caller having to guess which whitespace differed. */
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

/** Find `needle` in `haystack` ignoring whitespace runs and case, and report the
 *  span in *haystack* offsets. Returns null when the text is not there — which
 *  is the correct answer for a quote a model invented. */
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

// --------------------------------------------------------------------------
// Quote selection
// --------------------------------------------------------------------------

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were',
  'be', 'been', 'by', 'as', 'at', 'from', 'that', 'this', 'these', 'those', 'it', 'its', 'what',
  'which', 'who', 'how', 'why', 'when', 'where', 'does', 'do', 'did', 'say', 'says', 'about',
  'author', 'discuss', 'discusses', 'explain', 'explains', 'find', 'give', 'me', 'can', 'you'
]);

function queryTerms(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9\u00c0-\u024f]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

/** Split text into sentences, keeping offsets. Abbreviations and decimals are
 *  the usual way this goes wrong, so a sentence break requires the next
 *  character to look like the start of a sentence. */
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

/**
 * The sentence window that best supports `query`, capped at `maxChars`.
 *
 * Evidence quotes must come from the page, so this never builds new prose: it
 * picks the sentences that already exist, expands to neighbours while there is
 * budget, and returns offsets so the caller can slice the original string.
 */
function bestQuoteWindow(text, query, { maxChars = LIMITS.maxQuoteChars } = {}) {
  const src = String(text == null ? '' : text);
  if (!src) return null;
  const terms = queryTerms(query);
  const parts = sentences(src);
  if (!parts.length) {
    const end = Math.min(src.length, maxChars);
    return { start: 0, end, text: src.slice(0, end) };
  }

  let best = { idx: 0, score: 0 };
  parts.forEach((part, idx) => {
    const lower = src.slice(part.start, part.end).toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (!term) continue;
      if (lower.includes(term)) score += 1;
      if (lower.includes(term.slice(0, Math.max(4, term.length - 2)))) score += 0.4;
    }
    // A very short sentence that matches is usually a heading: useful, but not
    // on its own the evidence for an answer.
    if (part.end - part.start < 40) score *= 0.6;
    if (score > best.score) best = { idx, score };
  });

  let from = best.idx;
  let to = best.idx;
  const size = () => parts[to].end - parts[from].start;
  // Grow to a readable window: the best sentence plus its neighbours while the
  // budget allows, preferring the following sentence.
  while (size() < Math.min(maxChars, 320)) {
    const growTo = to + 1 < parts.length ? 'to' : from > 0 ? 'from' : null;
    if (growTo === 'to') { if (parts[to + 1].end - parts[from].start > maxChars) break; to += 1; }
    else if (growTo === 'from') { if (parts[to].end - parts[from - 1].start > maxChars) break; from -= 1; }
    else break;
  }
  // Hard cap: trim from the end, snapping to a sentence boundary where possible.
  let start = parts[from].start;
  let end = parts[to].end;
  if (end - start > maxChars) end = start + maxChars;
  const quote = src.slice(start, end).replace(/\s+/g, ' ').trim();
  if (!quote) return null;
  // Re-anchor after collapsing whitespace so the caller can still slice offsets.
  const leading = src.slice(start, end).length - src.slice(start, end).replace(/^\s+/, '').length;
  return { start: start + leading, end: start + leading + quote.length, text: quote };
}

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
  sentences,
  bestQuoteWindow,
  queryTerms,
  roundRect,
  STOPWORDS
};
