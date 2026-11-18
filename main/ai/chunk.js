/* ============================================================================
   Chunking.

   A chunk is the unit of retrieval, so it has to satisfy three things at once:

     - it must read like prose (a paragraph, or a couple of short ones), because
       it is quoted back to the reader and sent to a model;
     - it must remember exactly where it came from (`parts`: page + character
       offsets), because an answer drawn from it has to become a highlight;
     - it must not straddle so many pages that its evidence cannot be pointed at.

   Splitting is boundary-first: paragraph breaks, then sentence ends, then line
   breaks. A hard character cut is the last resort and is recorded as such.
   ========================================================================== */

const { LIMITS } = require('./contracts');
const { sentences } = require('./geometry');

const PARAGRAPH = '\n\n';

/** Split one page's text into units that respect paragraph and sentence edges. */
function pageUnits(page) {
  const text = page.text || '';
  const units = [];
  const push = (start, end) => {
    if (end <= start) return;
    const raw = text.slice(start, end);
    if (!raw.trim()) return;
    units.push({ page: page.n, start, end, text: raw });
  };
  const skipSpace = (at, end) => {
    let i = at;
    while (i < end && /\s/.test(text[i])) i += 1;
    return i;
  };
  /** Last resort for prose with no sentence end (a table of contents, a run of
   *  OCR words): cut on a space near the limit, or exactly at it when there is
   *  none. A unit must never exceed chunkMaxChars. */
  const hardCut = (from, to) => {
    let at = from;
    while (to - at > LIMITS.chunkMaxChars) {
      let cut = text.lastIndexOf(' ', at + LIMITS.chunkMaxChars);
      if (cut <= at) cut = at + LIMITS.chunkMaxChars;
      push(at, cut);
      at = skipSpace(cut, to);
    }
    push(at, to);
  };

  let cursor = 0;
  const paragraphs = [];
  let idx = text.indexOf(PARAGRAPH);
  while (idx >= 0) {
    paragraphs.push([cursor, idx]);
    cursor = idx + PARAGRAPH.length;
    idx = text.indexOf(PARAGRAPH, cursor);
  }
  paragraphs.push([cursor, text.length]);

  for (const [from, to] of paragraphs) {
    const raw = text.slice(from, to);
    if (!raw.trim()) continue;
    if (raw.length <= LIMITS.chunkMaxChars) {
      push(from, to);
      continue;
    }

    // A long paragraph: pack whole sentences up to the limit, and only cut
    // inside a sentence when that sentence alone cannot fit.
    const parts = sentences(raw);
    let start = 0;
    let packed = 0;
    for (const part of parts) {
      if (part.end - start <= LIMITS.chunkMaxChars) {
        packed = part.end;
        continue;
      }
      if (packed > start) {
        push(from + start, from + packed);
        start = skipSpace(from + packed, to) - from;
        packed = start;
      }
      if (part.end - start > LIMITS.chunkMaxChars) {
        let at = start;
        while (part.end - at > LIMITS.chunkMaxChars) {
          let cut = raw.lastIndexOf(' ', at + LIMITS.chunkMaxChars);
          if (cut <= at) cut = at + LIMITS.chunkMaxChars;
          push(from + at, from + cut);
          at = skipSpace(from + cut, to) - from;
        }
        start = at;
      }
      packed = part.end;
    }
    if (raw.length - start > 0) push(from + start, to);
  }
  return units;
}

/**
 * Build chunks for a document.
 *
 * @param {Array} pages  extractor output
 * @param {Object} [opts]
 * @returns {Array} chunks
 */
function buildChunks(pages, {
  targetChars = LIMITS.chunkTargetChars,
  maxChars = LIMITS.chunkMaxChars,
  minChars = LIMITS.chunkMinChars
} = {}) {
  const chunks = [];
  let current = null;
  let section = '';
  const headings = new Map();
  // Headings are collected first so a chunk that begins mid-section still knows
  // which section it belongs to.
  for (const page of pages) {
    (page.sections || []).forEach((h) => headings.set(`${page.n}:${h.start}`, h));
  }

  const flush = () => {
    if (!current) return;
    const text = current.units.map((u) => u.text).join(PARAGRAPH).trim();
    if (text) {
      const first = current.units[0];
      const last = current.units[current.units.length - 1];
      chunks.push({
        id: `c${chunks.length}`,
        index: chunks.length,
        pageStart: first.page,
        pageEnd: last.page,
        offsetStart: first.start,
        offsetEnd: last.end,
        text,
        section: current.section || '',
        parts: current.units.map((u) => ({ page: u.page, start: u.start, end: u.end })),
        chars: text.length
      });
    }
    current = null;
  };

  for (const page of pages) {
    // A heading on this page opens a section for the chunks that follow it.
    const localHeadings = (page.sections || []).slice().sort((a, b) => a.start - b.start);
    let nextHeading = 0;
    for (const unit of pageUnits(page)) {
      while (nextHeading < localHeadings.length && localHeadings[nextHeading].start <= unit.start) {
        flush();
        section = localHeadings[nextHeading].title;
        nextHeading += 1;
      }
      if (!current) current = { units: [], section };
      // The join adds a blank line between units, and the limit is a property of
      // the chunk the model sees, not of the sum of its parts.
      const projected = current.units.reduce((n, u) => n + u.text.length + PARAGRAPH.length, 0) + unit.text.length;
      if (projected > maxChars && current.units.length) flush();
      if (!current) current = { units: [], section };
      current.units.push(unit);
      const size = current.units.reduce((n, u) => n + u.text.length + PARAGRAPH.length, 0) - PARAGRAPH.length;
      if (size >= targetChars) flush();
    }
    // Do not let a chunk wander across many pages: evidence for a five-page chunk
    // is a passage a reader cannot scan.
    if (current && current.units.length && current.units[current.units.length - 1].page - current.units[0].page >= 2) {
      flush();
    }
  }
  flush();

  // Fold a runt tail chunk into its predecessor rather than keeping a fragment
  // that has no chance of ranking.
  for (let i = chunks.length - 1; i > 0; i--) {
    const c = chunks[i];
    if (c.text.length >= minChars) continue;
    const prev = chunks[i - 1];
    if (prev.text.length + c.text.length + PARAGRAPH.length > maxChars) continue;
    prev.text = `${prev.text}\n\n${c.text}`;
    prev.parts = prev.parts.concat(c.parts);
    prev.pageEnd = c.pageEnd;
    prev.offsetEnd = c.offsetEnd;
    prev.chars = prev.text.length;
    chunks.splice(i, 1);
  }
  chunks.forEach((c, i) => { c.index = i; c.id = `c${i}`; });
  return chunks;
}

/** Section names in document order, for "ask about the limitations section". */
function listSections(pages) {
  const seen = new Set();
  const out = [];
  for (const page of pages) {
    for (const h of page.sections || []) {
      const title = h.title.trim();
      if (!title || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      out.push({ title, page: page.n });
    }
  }
  return out;
}

module.exports = { buildChunks, pageUnits, listSections };
