/* ============================================================================
   Merging OCR into a hybrid page.

   A hybrid page has both native text and image area that native text does not
   cover. Rereading the whole page with OCR and preferring the OCR output would
   throw away perfect native characters; discarding the OCR output loses the part
   of the page that has no text at all. So OCR words are kept only where the
   native text layer is silent:

     * a word whose center falls inside a native run is dropped (it is a second,
       worse reading of the same glyphs);
     * everything else is appended to the page's text as its own block, with its
       own offsets and boxes.

   The result is one text string, one item list, and a `regions` array recording
   what was read from the image, so a highlight can say where it came from.
   ========================================================================== */

const { rectsForSpan } = require('../geometry');

function centerInside(rect, boxes) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  for (const b of boxes) {
    if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) return true;
  }
  return false;
}

/**
 * @param {Object} nativePage  page record with native text
 * @param {Object} ocrPage     assembled OCR page ({text, items, lines, conf})
 * @returns {Object} a new page record with the uncovered OCR words appended
 */
function mergeHybrid(nativePage, ocrPage) {
  if (!ocrPage || !ocrPage.text) return nativePage;
  const nativeBoxes = (nativePage.items || []).map((it) => ({ x: it[2], y: it[3], w: it[4], h: it[5] }));
  const words = [];
  for (const it of ocrPage.items || []) {
    const box = { x: it[2], y: it[3], w: it[4], h: it[5] };
    if (centerInside(box, nativeBoxes)) continue;
    words.push({ start: it[0], end: it[1], box });
  }
  if (!words.length) return nativePage;

  // Keep the OCR reading order: the kept words are a subsequence of the OCR
  // text, so slicing runs of the original string preserves it.
  let appended = '';
  const items = [];
  const lines = [];
  const shift = nativePage.text.length + 2; // the joining blank line
  let currentLineId = -1;
  let lineStart = null;
  let lineRect = null;

  const flushLine = () => {
    if (!lineStart) return;
    lines.push([lineStart[0], lineStart[1], lineRect.x, lineRect.y, lineRect.w, lineRect.h, 0, 0,
      Math.max(1, Math.round(lineRect.h * 1000))]);
    lineStart = null;
    lineRect = null;
  };

  for (const it of ocrPage.items || []) {
    const box = { x: it[2], y: it[3], w: it[4], h: it[5] };
    if (centerInside(box, nativeBoxes)) continue;
    const slice = ocrPage.text.slice(it[0], it[1]);
    if (!slice) continue;
    if (appended.length) appended += ' ';
    const start = shift + appended.length;
    appended += slice;
    items.push([start, shift + appended.length, it[2], it[3], it[4], it[5], it[6] || 0]);
    // Reconstruct line grouping from the OCR lines the word came from.
    const lineId = (ocrPage.lines || []).findIndex((l) => it[0] >= l[0] && it[0] < l[1]);
    if (lineId !== currentLineId) {
      flushLine();
      currentLineId = lineId;
      lineStart = [start, shift + appended.length];
      lineRect = { x: box.x, y: box.y, w: box.w, h: box.h };
    } else if (lineStart) {
      lineStart[1] = shift + appended.length;
      const x0 = Math.min(lineRect.x, box.x);
      const y0 = Math.min(lineRect.y, box.y);
      lineRect = {
        x: x0,
        y: y0,
        w: Math.max(lineRect.x + lineRect.w, box.x + box.w) - x0,
        h: Math.max(lineRect.y + lineRect.h, box.y + box.h) - y0
      };
    }
  }
  flushLine();
  if (!appended) return nativePage;

  const text = `${nativePage.text}\n\n${appended}`;
  const regions = (nativePage.classify && nativePage.classify.facts
    ? nativePage.classify.facts.imageRegions || []
    : []).map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));

  return {
    ...nativePage,
    text,
    items: [...nativePage.items, ...items],
    lines: [...nativePage.lines, ...lines],
    regions: regions.length ? regions : undefined,
    ocrRegions: {
      addedWords: items.length,
      rects: items.length ? rectsForSpan(items, items[0][0], items[items.length - 1][1]) : []
    },
    conf: ocrPage.conf || 0,
    // The page keeps `src: 'native'` — most of it is native. `ocrRegions` is how
    // the UI knows part of it was read from the image.
    merged: true
  };
}

module.exports = { mergeHybrid, centerInside };
