/* ============================================================================
   Local Deep Research bridge — PDF export renderer.

   Turns an exported run (the same markdown the markdown exporter produces)
   into a real PDF with pdf-lib: no headless browser, no Electron window, no
   network. `main/ldr/export/index.js` probes for one of its factory names and
   delegates; when pdf-lib is absent this module simply fails to load and the
   exporter keeps reporting `unavailable` instead of writing a broken file.

   Layout: A4, Helvetica/Helvetica-Bold, 56pt margins, wrapped body text,
   headings scaled by level, bullets and blockquotes preserved, page numbers in
   the footer, and a first-page header carrying the run's own metadata (never a
   synthesised title or count).

   Text is restricted to the WinAnsi repertoire the standard PDF fonts cover.
   Characters outside it are transliterated where an obvious ASCII form exists
   and replaced with '?' otherwise — the PDF never silently drops a sentence.
   ========================================================================== */

'use strict';

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const PAGE = { width: 595.28, height: 841.89 }; // A4 portrait, points
const MARGIN = 56;
const FOOTER_HEIGHT = 28;
const BODY_SIZE = 10.5;
const BODY_LEADING = 15;
const HEADING_SIZE = { 1: 18, 2: 15, 3: 13, 4: 12, 5: 11, 6: 11 };
const MAX_LINES = 6000; // hard stop against a pathological document

/** Common typographic characters mapped to something WinAnsi can draw. */
const TRANSLITERATE = new Map([
  ['\u2018', "'"], ['\u2019', "'"], ['\u201a', ','], ['\u201b', "'"],
  ['\u201c', '"'], ['\u201d', '"'], ['\u201e', '"'], ['\u201f', '"'],
  ['\u2013', '-'], ['\u2014', '--'], ['\u2212', '-'], ['\u2010', '-'], ['\u2011', '-'],
  ['\u2026', '...'], ['\u2022', '*'], ['\u00b7', '*'], ['\u00a0', ' '],
  ['\u2192', '->'], ['\u2190', '<-'], ['\u21d2', '=>'], ['\u2264', '<='], ['\u2265', '>='],
  ['\u00d7', 'x'], ['\u221a', 'sqrt'], ['\u2211', 'sum'], ['\u2208', 'in'],
  ['\u00ad', '-'], ['\u200b', ''], ['\u2009', ' '], ['\u202f', ' '], ['\u00a9', '(c)'],
  ['\u00ae', '(R)'], ['\u2122', '(TM)'], ['\u00b0', ' deg'], ['\u20ac', 'EUR '],
  ['\u00a3', 'GBP '], ['\u00a5', 'JPY ']
]);

/** One code point -> a character the standard fonts can encode. */
function safeChar(char) {
  if (TRANSLITERATE.has(char)) return TRANSLITERATE.get(char);
  const code = char.codePointAt(0);
  if (code === 9) return ' ';
  if (code < 32 || code === 127) return '';
  if (code >= 32 && code <= 126) return char;
  // Latin-1 supplement and the printable part of WinAnsi map 1:1.
  if (code >= 160 && code <= 255) return char;
  if (code >= 0x0100 && code <= 0x017f) {
    // Latin Extended-A: fold accents rather than lose the letter.
    const folded = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return folded && /^[\x20-\x7e]+$/.test(folded) ? folded : '?';
  }
  return '?';
}

function toWinAnsi(value) {
  const text = String(value == null ? '' : value);
  let out = '';
  for (const char of text) out += safeChar(char);
  return out;
}

/** Markdown-ish line classification. Cheap, order-sensitive, total. */
function classify(line) {
  const raw = String(line == null ? '' : line);
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'blank' };
  const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
  if (heading) return { kind: 'heading', level: heading[1].length, text: heading[2] };
  if (/^([-*_])\1{2,}$/.test(trimmed)) return { kind: 'rule' };
  if (/^```/.test(trimmed)) return { kind: 'fence' };
  if (/^>\s?/.test(trimmed)) return { kind: 'quote', text: trimmed.replace(/^>\s?/, '') };
  const bullet = /^([-*+])\s+(.*)$/.exec(trimmed);
  if (bullet) return { kind: 'bullet', text: bullet[2], marker: '\u00b7' };
  const numbered = /^(\d{1,3})[.)]\s+(.*)$/.exec(trimmed);
  if (numbered) return { kind: 'bullet', text: numbered[2], marker: `${numbered[1]}.` };
  return { kind: 'body', text: trimmed };
}

/** Strip inline markdown emphasis/code so the PDF shows plain prose. */
function inline(text) {
  return String(text == null ? '' : text)
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\W)\*([^*]+)\*/g, '$1$2')
    .replace(/(^|\W)_([^_]+)_/g, '$1$2')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Greedy word wrap against the font's own metrics. */
function wrap(text, font, size, width) {
  const words = toWinAnsi(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    let measured = 0;
    try { measured = font.widthOfTextAtSize(candidate, size); } catch (_) { measured = candidate.length * size * 0.5; }
    if (measured <= width || !line) {
      line = candidate;
      // A single word longer than the line: hard-split it across lines.
      if (measured > width && !line.includes(' ')) {
        let rest = line;
        while (rest.length) {
          let cut = rest.length;
          while (cut > 1) {
            const slice = rest.slice(0, cut);
            let sliceWidth = 0;
            try { sliceWidth = font.widthOfTextAtSize(slice, size); } catch (_) { sliceWidth = slice.length * size * 0.5; }
            if (sliceWidth <= width) break;
            cut -= 1;
          }
          lines.push(rest.slice(0, cut));
          rest = rest.slice(cut);
        }
        line = '';
      }
      continue;
    }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

function metaLine(run) {
  if (!run || typeof run !== 'object') return '';
  const parts = [];
  if (run.strategy) parts.push(String(run.strategy));
  if (run.state) parts.push(String(run.state));
  const created = run.createdAt || run.startedAt || run.updatedAt;
  if (created) parts.push(String(created).replace('T', ' ').replace(/\..*$/, ' UTC').slice(0, 32));
  const findings = Array.isArray(run.findings) ? run.findings.length : 0;
  if (findings) parts.push(`${findings} source${findings === 1 ? '' : 's'}`);
  return parts.join(' \u00b7 ');
}

/**
 * Render `markdown` to PDF bytes.
 *
 * @param {string} markdown - the exported document
 * @param {object} [run]    - the stored run (title + metadata only)
 * @returns {Promise<Buffer>}
 */
async function markdownToPdf(markdown, run) {
  const document = await PDFDocument.create();
  document.setTitle(toWinAnsi((run && (run.query || run.title)) || 'Research report').slice(0, 200));
  document.setProducer('FlipBook Local Deep Research');
  document.setCreator('FlipBook');

  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.1, 0.12);
  const muted = rgb(0.42, 0.45, 0.5);
  const accent = rgb(0.1, 0.35, 0.75);

  const contentWidth = PAGE.width - MARGIN * 2;
  const pages = [];
  let page = document.addPage([PAGE.width, PAGE.height]);
  pages.push(page);
  let y = PAGE.height - MARGIN;

  function newPage() {
    page = document.addPage([PAGE.width, PAGE.height]);
    pages.push(page);
    y = PAGE.height - MARGIN;
  }

  function line(text, options = {}) {
    const font = options.bold ? bold : regular;
    const size = options.size || BODY_SIZE;
    const indent = options.indent || 0;
    const leading = options.leading || Math.round(size * 1.42);
    for (const part of wrap(text, font, size, contentWidth - indent)) {
      if (y - leading < MARGIN + FOOTER_HEIGHT) newPage();
      y -= leading;
      if (part) page.drawText(part, { x: MARGIN + indent, y, size, font, color: options.color || ink });
    }
  }

  // Header block: the run's own question, never a generated headline.
  const title = inline((run && (run.query || run.title)) || 'Research report');
  line(title, { bold: true, size: 16, leading: 22, color: ink });
  const meta = metaLine(run);
  if (meta) line(meta, { size: 9, leading: 13, color: muted });
  y -= 6;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE.width - MARGIN, y },
    thickness: 1,
    color: accent
  });
  y -= 8;

  let fenced = false;
  let emitted = 0;
  for (const rawLine of String(markdown == null ? '' : markdown).split(/\r?\n/)) {
    if (emitted >= MAX_LINES) break;
    const token = classify(rawLine);
    if (token.kind === 'fence') { fenced = !fenced; continue; }

    if (fenced) {
      line(rawLine, { size: 9, leading: 12, indent: 10, color: muted });
      emitted += 1;
      continue;
    }
    if (token.kind === 'blank') {
      y -= 6;
      if (y < MARGIN + FOOTER_HEIGHT) newPage();
      continue;
    }
    if (token.kind === 'rule') {
      if (y - 8 < MARGIN + FOOTER_HEIGHT) newPage();
      y -= 8;
      page.drawLine({
        start: { x: MARGIN, y },
        end: { x: PAGE.width - MARGIN, y },
        thickness: 0.75,
        color: muted
      });
      y -= 4;
      continue;
    }
    if (token.kind === 'heading') {
      const size = HEADING_SIZE[token.level] || 11;
      y -= 4;
      line(inline(token.text), { bold: true, size, leading: Math.round(size * 1.35), color: token.level <= 2 ? ink : accent });
      emitted += 1;
      continue;
    }
    if (token.kind === 'bullet') {
      line(`${token.marker} ${inline(token.text)}`, { indent: 12 });
      emitted += 1;
      continue;
    }
    if (token.kind === 'quote') {
      line(inline(token.text), { indent: 12, color: muted });
      emitted += 1;
      continue;
    }
    line(inline(token.text));
    emitted += 1;
  }

  // Footer after pagination is final, so the numbers are honest.
  const total = pages.length;
  pages.forEach((sheet, index) => {
    const label = `${index + 1} / ${total}`;
    const width = regular.widthOfTextAtSize(label, 8);
    sheet.drawText(label, {
      x: PAGE.width - MARGIN - width,
      y: MARGIN * 0.55,
      size: 8,
      font: regular,
      color: muted
    });
    sheet.drawText('FlipBook Local Deep Research', {
      x: MARGIN,
      y: MARGIN * 0.55,
      size: 8,
      font: regular,
      color: muted
    });
  });

  const bytes = await document.save();
  return Buffer.from(bytes);
}

module.exports = {
  markdownToPdf,
  exportRunPdf: markdownToPdf,
  textToPdf: async (text, run) => markdownToPdf(text, run),
  toWinAnsi
};
