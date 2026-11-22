/* ============================================================================
   AI OCR adapter.

   The OCR engines themselves live in `main/text/ocr/` (Feature 3): Apple Vision
   first, tesseract as the fallback, one assembled page shape. This file is the
   assistant's adapter onto that engine, so the index builder keeps its existing
   injection point (`{ renderPage, tmpDir, languages }` with `probe()` and
   `recognizePage(page, n, box)`) while there is only ever one OCR implementation
   in the process.

   `parseTsv` is kept exported because the AI tests pin the TSV mapping, and
   because it is the honest way to describe what tesseract gives us: word boxes,
   not a page.
   ========================================================================== */

const { createOcrEngine } = require('../text/ocr');
const { parseTsv: parseWordTsv, TARGET_WIDTH_PX: OCR_TARGET_WIDTH_PX } = require('../text/ocr/tesseract');
const { assemble } = require('../text/ocr/assemble');

/** Tesseract TSV -> the page shape the indexer stores (text + items + lines). */
function parseTsv(tsv, pageWidth, pageHeight) {
  const words = parseWordTsv(tsv, pageWidth, pageHeight, { minConfidence: 30 });
  const assembled = assemble(words);
  return { ...assembled, words };
}

/**
 * @param {Object} opts
 * @param {(page:Object, scale:number)=>Promise<Buffer>} opts.renderPage  injected
 * @param {string} [opts.tmpDir]        legacy option: a userData-derived path
 * @param {string} [opts.languages]     'eng', or a comma-separated list
 */
function createOcr({
  renderPage = null,
  tmpDir = null,
  languages = 'eng',
  binCandidates = null,
  quality = 'balanced'
} = {}) {
  const userDataPath = tmpDir ? require('node:path').dirname(tmpDir) : require('node:os').tmpdir();
  const languageList = String(languages || 'eng')
    .split(',')
    .map((code) => String(code || '').trim())
    .filter(Boolean);

  const engine = createOcrEngine({
    userDataPath,
    quality,
    languages: languageList,
    ...(binCandidates ? { binCandidates } : {})
  });

  /** Detection is memoized by the engine; this maps its shape onto the one the
   *  AI panel status line already reads (`bin` carries the engine description). */
  async function probe() {
    const status = await engine.probe();
    return {
      available: Boolean(status.available),
      bin: status.engine ? (status.version || status.engine) : null,
      engine: status.engine,
      version: status.version,
      reason: status.reason
    };
  }

  /**
   * Render one page and OCR it.
   *
   * `renderPage(page, scale)` is injected by the caller so this module never has
   * to know how pdf.js is configured; without it, OCR reports unavailable.
   */
  async function recognizePage(page, pageNumber, { width, height } = {}) {
    if (!renderPage) return null;
    const availability = await engine.probe();
    if (!availability.available) return null;
    const preset = require('../text/contracts').qualityPreset(quality);
    const baseWidth = Math.max(1, width || 1);
    const scale = Math.min(preset.maxWidthPx / baseWidth, Math.max(1, preset.targetWidthPx / baseWidth));
    const png = await renderPage(page, scale);
    if (!png) return null;
    const result = await engine.recognize(png, {
      width: Math.round(baseWidth * scale),
      height: Math.round(Math.max(1, height || 1) * scale),
      quality: preset.name
    });
    if (!result || !result.text) return null;
    return { ...result, engine: result.engine, confidence: result.conf };
  }

  return { probe, recognizePage, parseTsv, engine };
}

module.exports = { createOcr, parseTsv, TARGET_WIDTH_PX: OCR_TARGET_WIDTH_PX };
