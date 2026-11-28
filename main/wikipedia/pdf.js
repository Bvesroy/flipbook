/* ============================================================================
   Wikipedia — article to PDF.

   Turns the plain text the MediaWiki API returns (`== Section ==` markers
   preserved) into a real PDF with pdf-lib: no headless browser, no Electron
   window, no network, no third-party renderer. The result is an ordinary PDF
   that the reader opens like any imported book.

   What it deliberately does not do: fetch or embed images (the API text carries
   none), reproduce infoboxes, tables or references markup, or invent a headline
   the article does not have. Every page carries the source URL on the first
   page and the licence in the footer, because the text is CC BY-SA.

   Text is restricted to the WinAnsi repertoire the standard PDF fonts cover,
   with the same discipline as the Local Deep Research exporter: characters
   outside it are transliterated where an ASCII form exists and replaced with
   '?' otherwise, so the PDF never silently drops a sentence.
   ========================================================================== */

'use strict';

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const PAGE = { width: 595.28, height: 841.89 }; // A4 portrait, points
const MARGIN = 56;
const FOOTER_HEIGHT = 30;
const BODY_SIZE = 10.5;
const HEADING_SIZE = { 2: 14.5, 3: 12.5, 4: 11.5 };
const MAX_LINES = 8000;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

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

function safeChar(char) {
  if (TRANSLITERATE.has(char)) return TRANSLITERATE.get(char);
  const code = char.codePointAt(0);
  if (code === 9) return ' ';
  if (code < 32 || code === 127) return '';
  if (code >= 32 && code <= 126) return char;
  if (code >= 160 && code <= 255) return char;
  if (code >= 0x0100 && code <= 0x017f) {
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

function wrap(text, font, size, width) {
  const words = toWinAnsi(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  const measure = (value) => {
    try { return font.widthOfTextAtSize(value, size); } catch (_) { return value.length * size * 0.5; }
  };
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= width || !line) {
      line = candidate;
      if (measure(line) > width && !line.includes(' ')) {
        let rest = line;
        while (rest.length) {
          let cut = rest.length;
          while (cut > 1 && measure(rest.slice(0, cut)) > width) cut -= 1;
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

function formatDate(value) {
  const date = value instanceof Date ? value : (value ? new Date(value) : new Date());
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** `== Etymology ==` → { level: 2, text: 'Etymology' }. */
function headingOf(line) {
  const match = /^(={2,6})\s*(.+?)\s*\1$/.exec(String(line || '').trim());
  if (!match) return null;
  return { level: Math.min(4, Math.max(2, match[1].length)), text: match[2] };
}

function normaliseParagraph(line) {
  return String(line == null ? '' : line).replace(/\s+/g, ' ').trim();
}

/**
 * Render one article to PDF bytes.
 *
 * @param {object} input
 * @param {string} input.title       - the article's resolved title
 * @param {string} input.url         - its canonical URL (printed on page one)
 * @param {string} input.text        - plain text with `== Section ==` lines
 * @param {string} [input.lang]      - 'en', 'fr', …
 * @param {Date}   [input.retrievedAt]
 * @param {string} [input.producer]  - footer line, defaults to Flipbook
 * @returns {Promise<Buffer>}
 */
async function articleToPdf(input = {}) {
  const title = normaliseParagraph(input.title) || 'Wikipedia article';
  const url = normaliseParagraph(input.url);
  const source = `From Wikipedia, the free encyclopedia${input.lang ? ` (${input.lang})` : ''}`;
  const retrieved = formatDate(input.retrievedAt);
  const producer = normaliseParagraph(input.producer) || 'Flipbook';
  const text = String(input.text == null ? '' : input.text);

  const document = await PDFDocument.create();
  document.setTitle(toWinAnsi(title).slice(0, 200));
  document.setSubject(toWinAnsi(url).slice(0, 200));
  document.setProducer(producer);
  document.setCreator('Flipbook');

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

  function line(value, options = {}) {
    const font = options.bold ? bold : regular;
    const size = options.size || BODY_SIZE;
    const indent = options.indent || 0;
    const leading = options.leading || Math.round(size * 1.42);
    for (const part of wrap(value, font, size, contentWidth - indent)) {
      if (y - leading < MARGIN + FOOTER_HEIGHT) newPage();
      y -= leading;
      if (part) page.drawText(part, { x: MARGIN + indent, y, size, font, color: options.color || ink });
    }
  }

  // Page one header: the article's own title, where it came from, when it was
  // taken. Nothing synthesised, nothing summarised.
  line(title, { bold: true, size: 20, leading: 26, color: ink });
  line(source, { size: 9.5, leading: 13, color: muted });
  if (retrieved) line(`Retrieved ${retrieved}`, { size: 9.5, leading: 13, color: muted });
  if (url) line(url, { size: 9, leading: 13, color: accent });
  y -= 6;
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE.width - MARGIN, y },
    thickness: 1,
    color: accent
  });
  y -= 10;

  let emitted = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    if (emitted >= MAX_LINES) break;
    const heading = headingOf(rawLine);
    if (heading) {
      const size = HEADING_SIZE[heading.level] || 11.5;
      y -= 8;
      if (y - size < MARGIN + FOOTER_HEIGHT) newPage();
      line(heading.text, { bold: true, size, leading: Math.round(size * 1.35), color: heading.level === 2 ? ink : accent });
      emitted += 1;
      continue;
    }
    const paragraph = normaliseParagraph(rawLine);
    if (!paragraph) {
      y -= 6;
      if (y < MARGIN + FOOTER_HEIGHT) newPage();
      continue;
    }
    // A bullet list inside an extract keeps its marker; everything else is prose.
    if (/^[*\u2022]\s+/.test(paragraph)) {
      line(paragraph.replace(/^[*\u2022]\s+/, '\u2022 '), { indent: 12 });
      emitted += 1;
      continue;
    }
    line(paragraph);
    emitted += 1;
  }

  // Footers are drawn after pagination so the page count is honest.
  const total = pages.length;
  pages.forEach((sheet, index) => {
    const numbering = `${index + 1} / ${total}`;
    let numberWidth = 0;
    try { numberWidth = regular.widthOfTextAtSize(numbering, 8); } catch (_) { numberWidth = 30; }
    sheet.drawText(numbering, {
      x: PAGE.width - MARGIN - numberWidth,
      y: MARGIN * 0.55,
      size: 8,
      font: regular,
      color: muted
    });
    sheet.drawText(toWinAnsi(`${producer} \u00b7 Wikipedia \u00b7 CC BY-SA 4.0`), {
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
  articleToPdf,
  toWinAnsi,
  headingOf,
  formatDate
};
