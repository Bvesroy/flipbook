/* ============================================================================
   CitationManager.

   The last gate between a language model and a reader who is being asked to
   trust a page number. A model may only cite the sources it was given:

     * `[S2]` becomes a citation whose page and rects were established by the
       extractor, not by the model;
     * `[S9]` when only S1–S6 exist is removed from the answer and counted;
     * `[p. 42]` typed into the prose is removed as well. Page numbers reach the
       reader through the citation objects, never through model prose — that is
       the only way "never fabricate a page reference" can be enforced rather
       than requested;
     * a quotation in curly quotes is matched back against the source text. One
       that cannot be found is flagged, so the reader can see which sentence is
       the model's gloss.

   When nothing survives, the answer is replaced with the required sentence.
   An ungrounded answer is worse than an honest miss.
   ========================================================================== */

const { INSUFFICIENT_EVIDENCE_SENTENCE } = require('./contracts');
const geometry = require('./geometry');

const SOURCE_MARKER = /\[\s*(S\d+(?:\s*[,;]\s*S\d+)*)\s*\]/gi;
/** A page reference the model wrote itself. Deliberately broad: any of these is
 *  removed, because the correct channel for a page number is a source marker. */
const PAGE_MARKER = /\[\s*(?:p|pp|page|pages)\.?\s*\d+(?:\s*[-–]\s*\d+)?\s*\]/gi;

function normalizeQuote(text) {
  return geometry.normalizeSpace(text)
    .toLowerCase()
    .replace(/[“”„‟"']/g, '')
    .replace(/[.,;:!?]+$/g, '');
}

/** Every quoted span in the answer, with offsets. Curly quotes first because the
 *  prompt asks for them; straight quotes are accepted as a fallback so a model
 *  that ignores the instruction is still checked. */
function findQuotes(text) {
  const out = [];
  const src = String(text || '');
  const re = /[“"]([^”"]{8,600})[”"]/g;
  let m = re.exec(src);
  while (m) {
    out.push({ start: m.index, end: m.index + m[0].length, inner: m[1] });
    m = re.exec(src);
  }
  return out;
}

/**
 * @param {Object} opts
 * @param {string} opts.text        raw model output
 * @param {Array} opts.sources      evidence sources (S1…Sn)
 * @param {boolean} [opts.allowExternal]
 * @returns {Object} finalized answer
 */
function finalizeAnswer({ text, sources = [], allowExternal = false } = {}) {
  const raw = String(text == null ? '' : text);
  const byId = new Map(sources.map((s) => [s.id, s]));
  const used = [];
  const warnings = [];

  let cleaned = raw
    .replace(PAGE_MARKER, '')
    .replace(SOURCE_MARKER, (match, group) => {
      const ids = group.split(/[,;]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
      const valid = ids.filter((id) => byId.has(id));
      const invalid = ids.filter((id) => !byId.has(id));
      if (invalid.length) {
        warnings.push(`Removed ${invalid.length} citation${invalid.length === 1 ? '' : 's'} to sources that were not retrieved.`);
      }
      for (const id of valid) if (!used.includes(id)) used.push(id);
      if (!valid.length) return '';
      return `[${valid.join(', ')}]`;
    });

  cleaned = cleaned.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();

  // Quotation audit. A quote that appears in no retrieved source is the model's
  // own paraphrase wearing quotation marks; it must not be presented as the
  // author's words, so it is reported rather than silently accepted.
  const sourceText = normalizeQuote(sources.map((s) => s.quote).join(' \n '));
  const quotes = findQuotes(cleaned);
  const unverifiedQuotes = [];
  for (const q of quotes) {
    const needle = normalizeQuote(q.inner);
    if (needle.length < 8) continue;
    if (sourceText.includes(needle)) continue;
    // A long quote may be partially composed of source text; accept it only if a
    // substantial run of it is verbatim.
    const probe = needle.slice(0, Math.min(60, needle.length));
    if (sourceText.includes(probe)) continue;
    unverifiedQuotes.push(q.inner.slice(0, 200));
  }
  if (unverifiedQuotes.length) {
    warnings.push('A quotation could not be matched to the retrieved passages and is shown as the assistant’s wording, not the author’s.');
  }

  const citations = used
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((s) => ({
      sourceId: s.id,
      page: s.page,
      quote: s.quote,
      rects: s.rects,
      precise: s.precise
    }));

  const insufficientAlreadySaid = normalizeQuote(cleaned).includes(normalizeQuote(INSUFFICIENT_EVIDENCE_SENTENCE));
  const empty = !cleaned || normalizeQuote(cleaned).length < 2;

  if (!citations.length && !allowExternal) {
    return {
      text: INSUFFICIENT_EVIDENCE_SENTENCE,
      citations: [],
      insufficient: true,
      usedSourceIds: [],
      unverifiedQuotes,
      warnings: insufficientAlreadySaid ? warnings : [...warnings, 'The answer was not backed by any retrieved passage, so it was withheld.'],
      discarded: empty || insufficientAlreadySaid ? null : cleaned.slice(0, 4000),
      sourceMap: sources
    };
  }

  return {
    text: empty ? INSUFFICIENT_EVIDENCE_SENTENCE : cleaned,
    citations,
    insufficient: empty,
    usedSourceIds: used,
    unverifiedQuotes,
    warnings,
    discarded: null,
    sourceMap: sources
  };
}

/**
 * Split an answer into prose runs and citation markers so the renderer can build
 * clickable chips without re-parsing (or re-trusting) the text.
 */
function segmentAnswer(text, citations = []) {
  const byId = new Map(citations.map((c) => [c.sourceId, c]));
  const src = String(text || '');
  const out = [];
  let cursor = 0;
  const re = /\[\s*(S\d+(?:\s*,\s*S\d+)*)\s*\]/g;
  let m = re.exec(src);
  while (m) {
    if (m.index > cursor) out.push({ type: 'text', text: src.slice(cursor, m.index) });
    const ids = m[1].split(',').map((s) => s.trim());
    out.push({
      type: 'cite',
      ids,
      citations: ids.map((id) => byId.get(id)).filter(Boolean)
    });
    cursor = m.index + m[0].length;
    m = re.exec(src);
  }
  if (cursor < src.length) out.push({ type: 'text', text: src.slice(cursor) });
  return out;
}

module.exports = { finalizeAnswer, segmentAnswer, findQuotes, normalizeQuote, INSUFFICIENT_EVIDENCE_SENTENCE };
