/* ============================================================================
   Batch 5 / Feature 45 — pure selection-capture model.

   No I/O, no Electron, no clients. The quote is preserved BYTE-FOR-BYTE: the
   shared asString() helper collapses whitespace, so it is deliberately NOT used
   for the quote. Only the source ref goes through parsePageRef().
   ========================================================================== */
'use strict';

const { fail, uid, now, parsePageRef } = require('../contract');

const MAX_QUOTE_CHARS = 20000;
const OCR_CONFIDENCE_FLOOR = 0.7;

/** Extract a verbatim, validated quote. Whitespace is never rewritten. */
function validQuote(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_QUOTE_CHARS || value.trim().length === 0) {
    throw fail(`quote must be a non-empty string of at most ${MAX_QUOTE_CHARS} characters`, 'EINVAL');
  }
  return value;
}

function normalizeMethod(value) {
  if (value == null) return 'text';
  const raw = String(value).toLowerCase();
  if (raw === 'text' || raw === 'native') return 'text';
  if (raw === 'ocr' || raw === 'vision') return 'ocr';
  throw fail("method must be 'text' or 'ocr'", 'EINVAL');
}

/**
 * A numeric confidence is accepted only when it is finite and within 0..1.
 * Missing or non-finite values are NOT rejected here: the OCR guard below turns
 * them into `needsReview` instead of pretending a confidence was supplied.
 */
function normalizeConfidence(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n < 0 || n > 1) throw fail('confidence must be within 0..1', 'EINVAL');
  return n;
}

/**
 * Capture a selection.
 *
 * Guarantees:
 *   - `quote` is the exact input string (unicode, newlines and tabs intact);
 *   - native text is always an exact quote;
 *   - OCR below 0.7, or with missing/unreadable confidence, is flagged for
 *     review and is NEVER exposed as an exact quote.
 */
function capture(input) {
  const src = input && typeof input === 'object' ? input : {};
  const quote = validQuote(src.quote != null ? src.quote : src.text);
  const method = normalizeMethod(
    src.method != null ? src.method : (src.extractionMethod != null ? src.extractionMethod : src.source)
  );
  const confidence = normalizeConfidence(src.confidence != null ? src.confidence : src.conf);
  const source = parsePageRef(Object.assign({}, src, { quote }));

  let needsReview = false;
  let exactQuote = false;
  if (method === 'ocr') {
    if (confidence == null || !Number.isFinite(confidence) || confidence < OCR_CONFIDENCE_FLOOR) {
      needsReview = true;
    } else {
      exactQuote = true;
    }
  } else {
    exactQuote = true;
    needsReview = false;
  }

  return {
    id: uid('sel'),
    createdAt: now(),
    quote,
    source,
    method,
    confidence,
    needsReview,
    exactQuote
  };
}

module.exports = { capture, validQuote, normalizeMethod, normalizeConfidence, MAX_QUOTE_CHARS, OCR_CONFIDENCE_FLOOR };
