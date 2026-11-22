/* ============================================================================
   Text engine contracts (Feature 3).

   One file, one vocabulary. Everything in main/text — classification, native
   extraction, OCR fallback, geometry, search, caching — and everything that
   consumes the engine (main/ai, main/ipc, the renderer) agrees on the names
   below. Nothing here touches Electron, disk, network or a renderer, so it can
   be unit-tested in a plain Node process.

   The invariant this feature exists to protect:

     a page of text is extracted natively when the PDF has one, and OCR is only
     bought for a page that does not. Classification decides which, once per
     page, and records the reason it decided that.

   Page record shape — the one object every consumer receives:

     {
       n: 1,                      // 1-based page number
       w: 612, h: 792, rot: 0,    // page box in units, rotation in degrees
       kind: 'native',            // PAGE_KIND
       src: 'native',             // 'native' | 'ocr'   (how this text was read)
       text: '…',                 // reading order, offsets are into this string
       items: [[s,e,x,y,w,h,dir]],// run spans + normalized rects (0..1)
       lines: [[s,e,x,y,w,h,col,dir,fontSize]],
       ocr: false,                // true when src === 'ocr'
       conf: null,                // mean OCR confidence 0..1 when ocr
       classify: { … }            // classification evidence (see classify.js)
     }

   Rects are normalized page space, origin top-left, rotation already applied by
   the extractor's viewport matrix. No screen coordinate is ever stored: zoom,
   scroll and device pixel ratio are renderer concerns.
   ========================================================================== */

/** Bumped whenever the on-disk page cache or manifest layout changes. A cache
 *  written by an older version is discarded rather than partially trusted. */
const TEXT_VERSION = 1;

/** Page-level classification. A document is not one thing: a scanned chapter
 *  bound into a digital book is normal, and the whole point of classifying per
 *  page is to OCR only that chapter. */
const PAGE_KIND = Object.freeze({
  /** Selectable embedded text, the only required path. */
  NATIVE: 'native',
  /** An image of a page. No usable text layer. */
  SCANNED: 'scanned',
  /** Native text plus large image regions (a text layer over a scan, or a page
   *  dominated by a figure with a caption). OCR fills only the gaps. */
  HYBRID: 'hybrid',
  /** Text exists but is damaged: broken font encoding, replacement characters,
   *  control bytes, or literally unreadable glyph soup. */
  PARTIAL: 'partial',
  /** No text and no image: a blank page, a divider, an empty cover. */
  EMPTY: 'empty'
});

const PAGE_KINDS = Object.freeze(Object.values(PAGE_KIND));

/** Neutral name for "this page needs OCR before it can be selected". */
const NEEDS_OCR = Object.freeze([PAGE_KIND.SCANNED, PAGE_KIND.PARTIAL]);
/** Kinds where OCR is allowed to add words next to native ones. */
const OCR_MERGEABLE = Object.freeze([PAGE_KIND.HYBRID]);

/** Which pages are worth showing a progress bar for. */
const SELECTABLE_KINDS = Object.freeze([PAGE_KIND.NATIVE, PAGE_KIND.HYBRID]);

/** OCR quality presets. The numbers are the whole point of this table, so they
 *  are in one place and are what the benchmark measures.
 *
 *  `renderScale` is chosen to land body text near 200–300 px tall on the page,
 *  which is where Vision and tesseract both stop improving. Rendering a scan at
 *  4× costs 12× the pixels and 4× the time for no accuracy. */
const OCR_QUALITY = Object.freeze({
  fast: Object.freeze({
    name: 'fast',
    targetWidthPx: 1400,
    maxWidthPx: 1600,
    visionLevel: 'fast',
    languageCorrection: false,
    tesseract: Object.freeze({ oem: 1, psm: 3 }),
    minConfidence: 0.30
  }),
  balanced: Object.freeze({
    name: 'balanced',
    targetWidthPx: 2000,
    maxWidthPx: 2600,
    visionLevel: 'accurate',
    languageCorrection: true,
    tesseract: Object.freeze({ oem: 1, psm: 3 }),
    minConfidence: 0.30
  }),
  accurate: Object.freeze({
    name: 'accurate',
    targetWidthPx: 2600,
    maxWidthPx: 3400,
    visionLevel: 'accurate',
    languageCorrection: true,
    // Tesseract's LSTM at 3 is the accurate model; psm 1 ("automatic with OSD")
    // is the only mode that reliably handles a rotated scan, which is why the
    // accurate preset pays for it and the other two do not.
    tesseract: Object.freeze({ oem: 1, psm: 1 }),
    minConfidence: 0.25
  })
});

const DEFAULT_QUALITY = 'balanced';

function qualityPreset(name) {
  return OCR_QUALITY[name] || OCR_QUALITY[DEFAULT_QUALITY];
}

/** Thresholds. Every heuristic in classify.js reads from here, so a reviewer can
 *  see the whole classifier without reading the code that applies it, and the
 *  tests can pin the boundaries. */
const CLASSIFY = Object.freeze({
  /** Fewer real characters than this on a page is not body text. Latin pages of
   *  prose carry thousands; a cover with a title carries dozens; a page number
   *  alone carries three. */
  minChars: 24,
  /** Text density below this (characters per normalized page area) on a page
   *  that is mostly an image means the text is a caption or an overlay, not a
   *  text layer. */
  minCharsPerArea: 260,
  /** Normalized fraction of the page covered by drawn images. */
  imageAreaScanned: 0.05,
  imageAreaHybrid: 0.25,
  /** Fractions of characters that may be replacement/control glyphs before the
   *  text layer is declared damaged rather than merely unusual. */
  maxGarbageRatio: 0.02,
  /** A well-formed text layer is mostly letters and digits. Math-heavy pages are
   *  the reason this is not 0.6. */
  minAlphaRatio: 0.35,
  /** Mean token length above this means the font mapping produced garbage
   *  (`VHDUHD` runs, ligature soup) even though every byte decoded. */
  maxMeanTokenChars: 26
});

/** Engine limits, all in one place. */
const LIMITS = Object.freeze({
  /** Page geometry kept in RAM at once (bytes, estimated). */
  pageCacheBytes: 64 * 1024 * 1024,
  /** Documents whose pdf.js handle/lookup tables stay open. */
  maxOpenDocuments: 2,
  /** Concurrent page extractions inside one document. Two, not eight: pdf.js
   *  parsing is CPU-bound in this process, and a third worker buys nothing while
   *  making the visible page wait behind background pages. */
  extractConcurrency: 2,
  /** Pages ahead of the reader that are prefetched when a window is announced. */
  prefetchRadius: 3,
  /** Search. */
  maxSearchResults: 200,
  // A first search must answer before the whole book is indexed. This is how
  // many pages it reads eagerly, and how long it may spend doing it.
  searchEagerPages: 16,
  searchBudgetMs: 700,
  contextChars: 60,
  /** OCR. */
  ocrTimeoutMs: 60000,
  maxOcrPagesPerRequest: 24,
  /** Word index. */
  maxIndexedTokenLength: 40,
  minIndexedTokenLength: 2
});

/** Error codes the renderer is allowed to branch on. Kept deliberately small;
 *  an engine that cannot say why it failed is a bug in the engine. */
const TEXT_ERROR = Object.freeze({
  DOCUMENT_UNKNOWN: 'text_document_unknown',
  DOCUMENT_UNREADABLE: 'text_document_unreadable',
  ENCRYPTED: 'text_document_encrypted',
  PAGE_OUT_OF_RANGE: 'text_page_out_of_range',
  EMPTY_SELECTION: 'text_empty_selection',
  OCR_UNAVAILABLE: 'text_ocr_unavailable',
  OCR_FAILED: 'text_ocr_failed',
  OCR_CANCELLED: 'text_ocr_cancelled',
  INDEX_CANCELLED: 'text_index_cancelled',
  CORRUPT: 'text_document_corrupt'
});

function textError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/** Reading order of a run, as stored in `items[i][6]` and `lines[i][7]`. */
const DIR = Object.freeze({ HORIZONTAL: 0, VERTICAL: 1 });

module.exports = {
  TEXT_VERSION,
  PAGE_KIND,
  PAGE_KINDS,
  NEEDS_OCR,
  OCR_MERGEABLE,
  SELECTABLE_KINDS,
  OCR_QUALITY,
  DEFAULT_QUALITY,
  qualityPreset,
  CLASSIFY,
  LIMITS,
  TEXT_ERROR,
  textError,
  DIR
};
