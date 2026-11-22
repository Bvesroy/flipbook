/* ============================================================================
   Page classification.

   The decision at the heart of this feature: does this page already have text,
   or does it need to be read out of an image? It is answered per page, because a
   document is not one thing — a scanned chapter bound into a digital book, a
   page of equations that lost its ToUnicode map, a hybrid page with a text layer
   over a scan are all normal and all need different handling.

   Pure function, no I/O: the extractor hands over facts it already measured, and
   this returns a kind, the evidence for it, and a confidence. That makes the
   whole classifier testable at its boundaries, which is the only way a
   threshold-driven heuristic can be trusted.

   Kinds:

     native   selectable embedded text covering the page. No OCR, ever.
     scanned  an image of a page, no usable text. OCR on demand.
     hybrid   native text plus substantial image area with text too sparse for
              the area — a text layer over a scan, or a figure with a caption.
              OCR fills only the regions native text does not cover.
     partial  text exists but is damaged (broken encoding, replacement bytes,
              token soup). OCR on demand, and native text is kept as the lesser
              evil rather than thrown away.
     empty    nothing to read: a blank page, a divider, a cover with no glyphs.
   ========================================================================== */

const { PAGE_KIND, CLASSIFY } = require('./contracts');

/** Characters that mean "the font map is broken", not "the text is unusual". */
const GARBAGE_RE = /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const ALPHA_RE = /[\p{L}\p{N}]/u;

function countChars(text) {
  return String(text == null ? '' : text).replace(/\s/g, '').length;
}

function garbageRatioOf(text) {
  const src = String(text == null ? '' : text);
  if (!src.length) return 0;
  let bad = 0;
  for (const ch of src) if (GARBAGE_RE.test(ch)) bad += 1;
  return bad / src.length;
}

function alphaRatioOf(text) {
  const src = String(text == null ? '' : text);
  if (!src.length) return 0;
  let good = 0;
  for (const ch of src) if (ALPHA_RE.test(ch)) good += 1;
  return good / src.length;
}

function meanTokenCharsOf(text) {
  const tokens = String(text == null ? '' : text).split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length < 3) return 0;
  let total = 0;
  for (const t of tokens) total += t.length;
  return total / tokens.length;
}

/** Confidence that a page kind is right, from how far the evidence sits from the
 *  threshold that decided it. Never 1: a heuristic that claims certainty is
 *  lying about its own inputs. */
function confidenceFor(kind, facts, ratios) {
  const clamp = (v) => Math.max(0.4, Math.min(0.98, v));
  if (kind === PAGE_KIND.EMPTY) return facts.imageCount ? 0.75 : 0.9;
  if (kind === PAGE_KIND.SCANNED) {
    if (!facts.textChars) return clamp(0.75 + Math.min(0.2, facts.imageArea));
    return clamp(0.7 + Math.min(0.2, 1 - facts.textChars / CLASSIFY.minChars));
  }
  if (kind === PAGE_KIND.PARTIAL) {
    const worst = Math.max(
      ratios.garbage / CLASSIFY.maxGarbageRatio,
      ratios.garbage ? 1 + ratios.garbage : 0,
      ratios.alpha ? CLASSIFY.minAlphaRatio / Math.max(0.001, ratios.alpha) : 0,
      ratios.meanToken ? ratios.meanToken / CLASSIFY.maxMeanTokenChars : 0
    );
    return clamp(0.6 + Math.min(0.35, (worst - 1) * 0.5));
  }
  if (kind === PAGE_KIND.HYBRID) {
    const area = facts.imageArea / CLASSIFY.imageAreaHybrid;
    return clamp(0.6 + Math.min(0.3, (area - 1) * 0.4));
  }
  // Native: confident when the text is long, its characters are sane and the
  // page is not mostly image.
  const len = Math.min(1, facts.textChars / 600);
  const cleanliness = Math.min(1, ratios.alpha / Math.max(0.001, CLASSIFY.minAlphaRatio));
  return clamp(0.55 + 0.25 * len + 0.15 * Math.min(1, cleanliness) - 0.2 * Math.min(1, facts.imageArea));
}

/** Density of text over the page area not covered by images, in characters per
 *  normalized unit. A figure page whose only text is "Figure 3. Loss curves" is
 *  sparse by this measure; a body page is not. */
function textDensity(facts) {
  const free = Math.max(0.15, 1 - Math.min(0.95, facts.imageArea));
  return facts.textChars / free;
}

/**
 * Classify one page.
 *
 * @param {Object} record  page record from the native extractor
 * @param {Object} facts   measure/operator facts for the same page
 * @returns {{kind:string, confidence:number, reasons:string[], ocrNeeded:boolean|'regions', rotated:boolean, ratios:Object}}
 */
function classifyPage(record, facts = {}) {
  const text = (record && record.text) || '';
  const measured = {
    textChars: Number.isFinite(facts.textChars) ? facts.textChars : countChars(text),
    itemCount: Number.isFinite(facts.itemCount) ? facts.itemCount : (record && record.items ? record.items.length : 0),
    lineCount: Number.isFinite(facts.lineCount) ? facts.lineCount : (record && record.lines ? record.lines.length : 0),
    imageArea: Number.isFinite(facts.imageArea) ? Math.max(0, Math.min(1, facts.imageArea)) : 0,
    imageCount: Number.isFinite(facts.imageCount) ? facts.imageCount : 0,
    imageRegions: Array.isArray(facts.imageRegions) ? facts.imageRegions : [],
    imageAnalysis: facts.imageAnalysis || 'skipped'
  };
  const ratios = {
    garbage: garbageRatioOf(text),
    alpha: alphaRatioOf(text),
    meanToken: meanTokenCharsOf(text)
  };
  const reasons = [];

  let kind;
  if (measured.textChars === 0) {
    if (measured.imageArea >= CLASSIFY.imageAreaScanned) {
      kind = PAGE_KIND.SCANNED;
      reasons.push(`no characters, image covers ${(measured.imageArea * 100).toFixed(0)}% of the page`);
    } else {
      kind = PAGE_KIND.EMPTY;
      reasons.push(measured.imageCount
        ? 'no characters and no image area to read'
        : 'no characters and no images');
    }
  } else if (ratios.garbage > CLASSIFY.maxGarbageRatio) {
    kind = PAGE_KIND.PARTIAL;
    reasons.push(`${(ratios.garbage * 100).toFixed(1)}% of characters are replacement or control bytes`);
  } else if (ratios.alpha < CLASSIFY.minAlphaRatio) {
    kind = PAGE_KIND.PARTIAL;
    reasons.push(`only ${(ratios.alpha * 100).toFixed(0)}% of characters are letters or digits`);
  } else if (ratios.meanToken > CLASSIFY.maxMeanTokenChars) {
    kind = PAGE_KIND.PARTIAL;
    reasons.push(`mean token length ${ratios.meanToken.toFixed(0)} suggests a broken font map`);
  } else if (measured.imageArea >= CLASSIFY.imageAreaHybrid
    && textDensity(measured) < CLASSIFY.minCharsPerArea) {
    kind = PAGE_KIND.HYBRID;
    reasons.push(`image covers ${(measured.imageArea * 100).toFixed(0)}% of the page; `
      + `${measured.textChars} characters over the rest is caption-level text`);
  } else if (measured.textChars < CLASSIFY.minChars && measured.imageArea >= CLASSIFY.imageAreaScanned) {
    kind = PAGE_KIND.SCANNED;
    reasons.push(`${measured.textChars} characters over a scan is a page number, not text`);
  } else {
    kind = PAGE_KIND.NATIVE;
    if (measured.imageAnalysis === 'skipped') {
      reasons.push(`${measured.textChars} characters: body-text density, image analysis not needed`);
    } else {
      reasons.push(`${measured.textChars} characters of coherent text`);
    }
  }

  const rotated = Boolean(record && Number(record.rot) % 180 !== 0);
  if (rotated) reasons.push(`page is rotated ${record.rot}°; OCR orientation retry is allowed`);

  const ocrNeeded = kind === PAGE_KIND.SCANNED || kind === PAGE_KIND.PARTIAL
    ? true
    : kind === PAGE_KIND.HYBRID ? 'regions' : false;

  return {
    kind,
    confidence: confidenceFor(kind, measured, ratios),
    reasons,
    ocrNeeded,
    rotated,
    selectable: measured.textChars > 0,
    ratios,
    facts: measured
  };
}

/** Which kinds a document holds, and what that costs. Used by the panel status
 *  line and the benchmark report: "this book is 412 native pages and 6 scans". */
function summarizeKinds(pages) {
  const counts = { native: 0, scanned: 0, hybrid: 0, partial: 0, empty: 0 };
  let chars = 0;
  let ocrPages = 0;
  for (const page of pages || []) {
    const kind = (page && page.kind) || PAGE_KIND.NATIVE;
    if (counts[kind] == null) counts.native += 1;
    else counts[kind] += 1;
    chars += ((page && page.text) || '').length;
    if (page && (page.ocr || kind === PAGE_KIND.SCANNED)) ocrPages += 1;
  }
  const total = counts.native + counts.scanned + counts.hybrid + counts.partial + counts.empty;
  return {
    total,
    counts,
    chars,
    ocrPages,
    needsOcr: counts.scanned + counts.partial,
    nativeShare: total ? (counts.native + counts.hybrid) / total : 0
  };
}

module.exports = {
  classifyPage,
  summarizeKinds,
  textDensity,
  garbageRatioOf,
  alphaRatioOf,
  meanTokenCharsOf,
  countChars
};
