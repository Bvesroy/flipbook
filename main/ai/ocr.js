/* ============================================================================
   OCR fallback for scanned pages.

   A scan is a page with pictures of words instead of words. Nothing in the text
   layer can be highlighted there, so a page whose extractor pass produced
   almost no text is rendered to a bitmap and read again by an OCR engine that
   reports *where* each word is:

     tesseract page.png stdout tsv

   TSV is the reason tesseract is the engine used here rather than a native
   Vision call: it returns a word, a confidence and a bounding box per row, so an
   OCR'd page can carry the same `items` geometry a born-digital page has, and
   the highlighter needs no special case.

   When no engine is installed the module reports `available: false`. The caller
   then refuses to highlight instead of guessing, which is the required behaviour
   for a scan we cannot read.
   ========================================================================== */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { normalizeRect, unionRect } = require('./geometry');

const CANDIDATE_BINS = [
  '/opt/homebrew/bin/tesseract',
  '/usr/local/bin/tesseract',
  '/usr/bin/tesseract',
  'tesseract'
];

/** Wide enough for body text at a normal size, small enough that a 20-page scan
 *  does not become a gigabyte of PNG. */
const TARGET_WIDTH_PX = 2000;
const MAX_WIDTH_PX = 3000;

function run(bin, args, { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({
        code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || '')
      });
    });
  });
}

/**
 * Parse tesseract's TSV.
 *
 * Columns are fixed by the engine: level, page, block, par, line, word, left,
 * top, width, height, conf, text. Rows at level 5 are words; everything else is
 * a container we group by.
 */
function parseTsv(tsv, pageWidth, pageHeight) {
  const lines = String(tsv || '').split(/\r?\n/);
  const words = [];
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split('\t');
    if (row.length < 12) continue;
    if (row[0] !== '5') continue;
    const text = row.slice(11).join('\t').trim();
    if (!text) continue;
    const conf = Number(row[10]);
    if (Number.isFinite(conf) && conf < 30) continue; // engine's own low-confidence noise
    const left = Number(row[6]);
    const top = Number(row[7]);
    const width = Number(row[8]);
    const height = Number(row[9]);
    if (![left, top, width, height].every(Number.isFinite)) continue;
    if (width <= 0 || height <= 0) continue;
    const rect = normalizeRect({ x: left, y: top, w: width, h: height }, pageWidth, pageHeight);
    if (!rect) continue;
    words.push({
      text,
      rect,
      block: Number(row[2]) || 0,
      par: Number(row[3]) || 0,
      line: Number(row[4]) || 0,
      conf: Number.isFinite(conf) ? conf : 0
    });
  }
  if (!words.length) return { text: '', items: [], lines: [] };

  // Reading order: block, paragraph, line, then position.
  words.sort((a, b) =>
    a.block - b.block || a.par - b.par || a.line - b.line || a.rect.y - b.rect.y || a.rect.x - b.rect.x);

  let text = '';
  const items = [];
  const lineTuples = [];
  let currentKey = null;
  let currentLine = null;

  const flushLine = () => {
    if (!currentLine) return;
    const r = currentLine.rect;
    // OCR reports boxes, not font sizes. The box height is the only size signal
    // there is, so it is used as a proportional one (all in normalized page
    // units) rather than left at zero, which would make every short line look
    // like a heading to the section detector.
    const sizeProxy = Math.max(1, Math.round(r.h * 1000));
    lineTuples.push([currentLine.start, currentLine.end, r.x, r.y, r.w, r.h, 0, 0, sizeProxy]);
    currentLine = null;
  };

  for (const word of words) {
    const key = `${word.block}:${word.par}:${word.line}`;
    if (key !== currentKey) {
      flushLine();
      currentKey = key;
      if (text.length) text += '\n';
      currentLine = { start: text.length, end: text.length, rect: word.rect };
    } else {
      text += ' ';
    }
    const start = text.length;
    text += word.text;
    items.push([start, text.length, word.rect.x, word.rect.y, word.rect.w, word.rect.h, 0]);
    if (currentLine) {
      currentLine.rect = unionRect(currentLine.rect, word.rect);
      currentLine.end = text.length;
    }
  }
  flushLine();
  // No trim: `items` and `lines` record offsets into this exact string.
  return { text, items, lines: lineTuples };
}

function createOcr({
  binCandidates = CANDIDATE_BINS,
  languages = 'eng',
  renderPage = null,
  tmpDir = null,
  timeout = 60000
} = {}) {
  let probeResult = null;
  let probePromise = null;

  /** Detection is memoized as the *promise*, not as the result, so two callers
   *  that ask at the same moment (the panel's status line and the first
   *  document's descriptor, typically) cannot see a half-finished probe. */
  function probe() {
    if (!probePromise) {
      probePromise = (async () => {
        for (const bin of binCandidates) {
          const res = await run(bin, ['--version'], { timeout: 5000 });
          if (res.code === 0) {
            probeResult = { available: true, bin, version: res.stdout.split('\n')[0].trim() };
            return probeResult;
          }
        }
        probeResult = { available: false, bin: null, version: null };
        return probeResult;
      })();
    }
    return probePromise;
  }

  /**
   * Render a page to PNG and OCR it.
   *
   * `renderPage(page, scale)` is injected by the indexer so this module never
   * has to know how pdf.js is configured; without it, OCR reports unavailable.
   */
  async function recognizePage(page, pageNumber, { width, height }) {
    const availability = await probe();
    if (!availability.available || !renderPage) return null;

    const scale = Math.min(MAX_WIDTH_PX / Math.max(1, width), Math.max(1, TARGET_WIDTH_PX / Math.max(1, width)));
    const png = await renderPage(page, scale);
    if (!png) return null;

    const dir = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-ocr-'));
    const file = path.join(dir, `page-${pageNumber}.png`);
    try {
      fs.writeFileSync(file, png);
      const res = await run(availability.bin, [file, 'stdout', 'tsv', '-l', languages], { timeout });
      if (res.code !== 0) return null;
      const parsed = parseTsv(res.stdout, width * scale, height * scale);
      if (!parsed.text) return null;
      return { ...parsed, engine: 'tesseract', confidence: 0 };
    } finally {
      try { fs.unlinkSync(file); } catch (err) { /* temp file already gone */ }
      if (!tmpDir) {
        try { fs.rmdirSync(dir); } catch (err) { /* not empty or already gone */ }
      }
    }
  }

  return { probe, recognizePage, parseTsv };
}

module.exports = { createOcr, parseTsv, TARGET_WIDTH_PX };
