/* ============================================================================
   PDF text geometry — assistant side.

   The geometric primitives now live in Feature 3's text engine
   (`main/text/geometry.js`), because the reader's selection layer and the
   assistant's evidence engine must produce the *same* rect for the same words.
   Two copies of `rectsForSpan` is two answers to "where is this sentence", and
   the panel's highlight would disagree with the reader's selection by a pixel or
   a line depending on which copy drifted first.

   What stays here is the assistant-specific part: choosing the quote window that
   supports a question.
   ========================================================================== */

const { LIMITS } = require('./contracts');
const {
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
  roundRect,
  sameLine,
  STOPWORDS
} = require('../text/geometry');

function queryTerms(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9\u00c0-\u024f]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

/**
 * The sentence window that best supports `query`, capped at `maxChars`.
 *
 * Evidence quotes must come from the page, so this never builds new prose: it
 * picks sentences that already exist, expands to neighbours while there is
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
  while (size() < Math.min(maxChars, 320)) {
    const growTo = to + 1 < parts.length ? 'to' : from > 0 ? 'from' : null;
    if (growTo === 'to') { if (parts[to + 1].end - parts[from].start > maxChars) break; to += 1; }
    else if (growTo === 'from') { if (parts[to].end - parts[from - 1].start > maxChars) break; from -= 1; }
    else break;
  }
  let start = parts[from].start;
  let end = parts[to].end;
  if (end - start > maxChars) end = start + maxChars;
  const quote = src.slice(start, end).replace(/\s+/g, ' ').trim();
  if (!quote) return null;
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
  sameLine,
  STOPWORDS
};
