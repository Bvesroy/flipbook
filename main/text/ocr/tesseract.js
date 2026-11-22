/* ============================================================================
   Tesseract fallback.

   Apple Vision is preferred on macOS, but it is not guaranteed: the Swift helper
   has to compile, and a machine without the Xcode command line tools cannot do
   that. Tesseract is the honest second choice — it reports a word, a confidence
   and a box per row of TSV, which is enough to build the same page record Vision
   produces.

   The quality presets in contracts.js drive real flags here (`--oem`, `--psm`,
   and the render scale, which the caller applies before we see the image). The
   accurate preset pays for tesseract's orientation-and-script detection because
   a rotated scan is the case it exists for.
   ========================================================================== */

const { qualityPreset } = require('../contracts');

const CANDIDATE_BINS = [
  '/opt/homebrew/bin/tesseract',
  '/usr/local/bin/tesseract',
  '/usr/bin/tesseract',
  'tesseract'
];

/**
 * Parse tesseract's TSV into normalized words.
 *
 * Columns are fixed by the engine: level, page, block, par, line, word, left,
 * top, width, height, conf, text. Rows at level 5 are words; everything else is
 * a container we group by.
 */
function parseTsv(tsv, pageWidth, pageHeight, { minConfidence = 30 } = {}) {
  const rows = String(tsv || '').split(/\r?\n/);
  const words = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i].split('\t');
    if (row.length < 12) continue;
    if (row[0] !== '5') continue;
    const text = row.slice(11).join('\t').trim();
    if (!text) continue;
    const conf = Number(row[10]);
    if (Number.isFinite(conf) && conf < minConfidence) continue;
    const left = Number(row[6]);
    const top = Number(row[7]);
    const width = Number(row[8]);
    const height = Number(row[9]);
    if (![left, top, width, height].every(Number.isFinite)) continue;
    if (width <= 0 || height <= 0 || !(pageWidth > 0) || !(pageHeight > 0)) continue;
    const x = Math.max(0, Math.min(1, left / pageWidth));
    const y = Math.max(0, Math.min(1, top / pageHeight));
    const w = Math.max(0.0001, Math.min(1 - x, width / pageWidth));
    const h = Math.max(0.0001, Math.min(1 - y, height / pageHeight));
    if (!(w > 0) || !(h > 0)) continue;
    words.push({
      t: text,
      x,
      y,
      w,
      h,
      c: Number.isFinite(conf) ? conf / 100 : 0,
      block: Number(row[2]) || 0,
      par: Number(row[3]) || 0,
      line: Number(row[4]) || 0
    });
  }
  return words;
}

/** Language codes Flipbook's UI offers, mapped to tesseract's three-letter form.
 *  Unknown codes pass through: tesseract accepts `eng+deu` style values and will
 *  fail loudly if a pack is missing, which the caller reports. */
const LANG_MAP = {
  en: 'eng', de: 'deu', fr: 'fra', es: 'spa', it: 'ita', pt: 'por',
  nl: 'nld', ru: 'rus', uk: 'ukr', pl: 'pol', tr: 'tur', ar: 'ara',
  hi: 'hin', ja: 'jpn', ko: 'kor', zh: 'chi_sim', 'zh-hans': 'chi_sim', 'zh-hant': 'chi_tra'
};

function tesseractLanguages(languages) {
  const list = Array.isArray(languages) ? languages : String(languages || 'en').split(',');
  const out = [];
  for (const raw of list) {
    const key = String(raw || '').trim().toLowerCase();
    if (!key) continue;
    out.push(LANG_MAP[key] || key);
  }
  return out.length ? [...new Set(out)].join('+') : 'eng';
}

const TARGET_WIDTH_PX = 2000;

module.exports = { parseTsv, CANDIDATE_BINS, tesseractLanguages, qualityPreset, LANG_MAP, TARGET_WIDTH_PX };
