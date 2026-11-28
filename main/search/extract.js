/* ============================================================================
   main/search/extract.js — Universal content extraction.

   One entry point, `extractDocument()`, that knows how to read the text out of
   every format Flipbook can hold, and returns it in the only shape the index
   needs: page-aware passages.

     pdf        page by page through the existing text engine (pdfjs in the
                reader, the same extractor headless), with an OCR fallback for
                scanned pages
     epub       spine order, one passage group per spine item
     docx       word/document.xml, paragraphs preserved
     html       scripts and styles dropped, block tags become breaks
     txt/md     read directly; Markdown headings become `heading` passages
     rtf        control words stripped
     csv/tsv    row text
     images     OCR only
     notes      text already in the database, never re-extracted
     cloud      reported as `unavailable` rather than silently empty

   Every extractor is capped by a character budget so a 900-page scan cannot
   stall the indexing queue, and every passage keeps its page number so a result
   can open the reader at the right place.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

/** Passage size in characters. 900 reads as one screen in the palette. */
const CHUNK_CHARS = 900;
const MIN_CHUNK_CHARS = 60;
const DEFAULT_MAX_CHARS = 4_000_000;
const DEFAULT_MAX_PAGES = 4000;

const TEXT_FORMATS = new Set(['txt', 'text', 'md', 'markdown', 'mdx', 'rst', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'xml', 'srt', 'vtt']);
const IMAGE_FORMATS = new Set(['png', 'jpg', 'jpeg', 'tif', 'tiff', 'bmp', 'webp', 'gif', 'heic']);

function normaliseFormat(format, filePath) {
  const fromName = (format || '').toLowerCase().replace(/^\./, '');
  if (fromName) return fromName;
  const ext = path.extname(String(filePath || '')).toLowerCase().replace(/^\./, '');
  return ext || 'unknown';
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

/** Control characters out, whitespace collapsed, nothing else touched. */
function cleanText(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\u00ad/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHtml(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article|figcaption)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  );
}

/**
 * Split a block of text into passages, keeping sentence boundaries where it can
 * and never crossing a page.
 */
function chunkText(text, { page = null, kind = 'body', startOrd = 0 } = {}) {
  const clean = cleanText(text);
  if (!clean) return [];
  const out = [];
  let ord = startOrd;

  // Paragraph-first packing: a 900-character window that ends on a paragraph
  // break produces snippets that start on a sentence rather than mid-clause.
  const paragraphs = clean.split(/\n{2,}/);
  let buffer = '';
  let bufferKind = kind;

  const flush = () => {
    const body = buffer.trim();
    buffer = '';
    if (body.length < MIN_CHUNK_CHARS) {
      if (body) out.push({ page, ord: ord++, kind: bufferKind, text: body });
      bufferKind = kind;
      return;
    }
    if (body.length <= CHUNK_CHARS * 1.6) {
      out.push({ page, ord: ord++, kind: bufferKind, text: body });
      bufferKind = kind;
      return;
    }
    // Long paragraph: cut on sentence ends.
    const sentences = body.match(/[^.!?。！？\n]+[.!?。！？]?/g) || [body];
    let piece = '';
    for (const sentence of sentences) {
      if ((piece + sentence).length > CHUNK_CHARS && piece) {
        out.push({ page, ord: ord++, kind: bufferKind, text: piece.trim() });
        piece = '';
      }
      piece += sentence;
      if (piece.length > CHUNK_CHARS * 2) {
        out.push({ page, ord: ord++, kind: bufferKind, text: piece.trim() });
        piece = '';
      }
    }
    if (piece.trim()) out.push({ page, ord: ord++, kind: bufferKind, text: piece.trim() });
    bufferKind = kind;
  };

  for (const raw of paragraphs) {
    const para = raw.trim();
    if (!para) continue;
    const heading = isHeading(para);
    if (heading) {
      flush();
      out.push({ page, ord: ord++, kind: 'heading', text: para.slice(0, 200) });
      continue;
    }
    if (kind === 'body') bufferKind = 'body';
    if (buffer.length + para.length + 2 > CHUNK_CHARS) flush();
    buffer += (buffer ? '\n\n' : '') + para;
    if (buffer.length >= CHUNK_CHARS) flush();
  }
  flush();
  return out;
}

/** A line that reads like a section title. */
function isHeading(line) {
  if (line.length > 120 || line.includes('\n\n')) return false;
  if (/^#{1,6}\s+\S/.test(line)) return true;
  if (/^(chapter|section|part)\s+[0-9ivxlc]+/i.test(line) && line.length < 90) return true;
  if (/^\d+(\.\d+)*\s+[A-Z]/.test(line) && line.length < 90) return true;
  const words = line.split(/\s+/);
  if (words.length <= 12 && !/[.!?;:,]$/.test(line)) {
    const upper = line.replace(/[^A-Za-z]/g, '');
    if (upper && upper === upper.toUpperCase() && upper.length > 3) return true;
  }
  return false;
}

function headingsFrom(chunks) {
  return chunks
    .filter((c) => c.kind === 'heading')
    .map((c) => c.text.replace(/^#{1,6}\s*/, ''))
    .join('\n');
}

// ---------------------------------------------------------------------------
// Format extractors
// ---------------------------------------------------------------------------

async function extractPdf(filePath, { maxPages = DEFAULT_MAX_PAGES, ocr = null, onPage = null } = {}) {
  const { extractTextPdf } = require('../editor');
  const rows = await extractTextPdf(filePath, maxPages);
  const chunks = [];
  let blankPages = 0;
  let ord = 0;
  let pageNo = 0;

  for (const row of rows) {
    pageNo = row.page;
    let text = row.text || '';
    if (text.trim().length < 24) {
      blankPages += 1;
      if (ocr) {
        // Scanned page: hand it to the OCR bridge, which is the reader's own
        // engine and therefore produces the same strings the reader selects.
        try {
          const recognised = await ocr(pageNo);
          if (recognised && recognised.trim()) {
            const made = chunkText(recognised, { page: pageNo, kind: 'ocr', startOrd: ord });
            ord += made.length;
            chunks.push(...made);
            if (onPage) onPage(pageNo, made.length);
            continue;
          }
        } catch (_) { /* OCR failure is not an extraction failure */ }
      }
    }
    const made = chunkText(text, { page: pageNo, kind: 'body', startOrd: ord });
    ord += made.length;
    chunks.push(...made);
    if (onPage) onPage(pageNo, made.length);
  }

  return {
    chunks,
    pages: rows.length ? Math.max(...rows.map((r) => r.page)) : 0,
    blankPages,
    meta: { scanned: blankPages > 0 && blankPages >= rows.length * 0.8 }
  };
}

function extractEpub(filePath, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const { parseEpub } = require('../epub');
  const parsed = parseEpub(filePath);
  const chunks = [];
  let ord = 0;
  let used = 0;

  (parsed.spine || []).forEach((item, index) => {
    if (used >= maxChars) return;
    const text = stripHtml(item.html || '');
    if (!text.trim()) return;
    used += text.length;
    const made = chunkText(text, { page: index + 1, kind: 'body', startOrd: ord });
    ord += made.length;
    chunks.push(...made);
  });

  return {
    chunks,
    pages: (parsed.spine || []).length,
    title: parsed.title || null,
    author: (parsed.creator || parsed.author || null),
    meta: { language: parsed.language || null }
  };
}

function extractDocx(filePath, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const AdmZip = require('adm-zip');
  const zip = new AdmZip(filePath);
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('Not a DOCX: word/document.xml missing');
  const xml = entry.getData().toString('utf8');
  if (xml.length > maxChars * 6) {
    // Body budget: XML overhead is roughly 6× the visible characters.
  }
  const text = decodeEntities(
    xml
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n\n')
      .replace(/<[^>]+>/g, '')
  ).slice(0, maxChars);

  const chunks = chunkText(text, { page: null, kind: 'body' });
  let core = {};
  try {
    const coreEntry = zip.getEntry('docProps/core.xml');
    if (coreEntry) {
      const coreXml = coreEntry.getData().toString('utf8');
      const grab = (tag) => {
        const m = new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i').exec(coreXml);
        return m ? decodeEntities(m[1]).trim() : null;
      };
      core = { title: grab('dc:title'), author: grab('dc:creator'), subject: grab('dc:subject') };
    }
  } catch (_) { /* core.xml is optional */ }

  return {
    chunks,
    pages: 0,
    title: core.title || null,
    author: core.author || null,
    meta: { subject: core.subject || null }
  };
}

function extractHtml(filePath, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = fs.readFileSync(filePath, 'utf8').slice(0, maxChars * 4);
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const text = stripHtml(raw).slice(0, maxChars);
  return {
    chunks: chunkText(text, { page: null, kind: 'body' }),
    pages: 0,
    title: titleMatch ? decodeEntities(titleMatch[1]).trim() : null,
    meta: {}
  };
}

function extractPlain(filePath, format, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const raw = fs.readFileSync(filePath, 'utf8').slice(0, maxChars);
  if (format === 'rtf') {
    const text = raw
      .replace(/\\'([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\[a-z]+-?\d* ?/gi, ' ')
      .replace(/[{}]/g, ' ')
      .replace(/\\\*/g, ' ');
    return { chunks: chunkText(cleanText(text), { page: null }), pages: 0, meta: {} };
  }
  // Markdown: headings already parse as `heading` passages through isHeading().
  return { chunks: chunkText(raw, { page: null, kind: 'body' }), pages: 0, meta: {} };
}

async function extractImage(filePath, { ocrText = null } = {}) {
  if (!ocrText) {
    return { chunks: [], pages: 0, meta: { needsOcr: true }, unavailable: 'ocr-unavailable' };
  }
  const text = await ocrText(filePath);
  return {
    chunks: chunkText(text || '', { page: 1, kind: 'ocr' }),
    pages: 1,
    meta: { ocr: true }
  };
}

function fileSignature(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return { mtime: stat.mtimeMs, size: stat.size };
  } catch (_) {
    return { mtime: null, size: null };
  }
}

/**
 * Extract a document.
 *
 * @param {object} source
 * @param {string} source.path        absolute file path (null for DB-backed rows)
 * @param {string} [source.format]
 * @param {string} [source.kind]      book|note|highlight|annotation|journal|folder
 * @param {string} [source.text]      already-known text for database rows
 * @param {Function} [source.ocrPage] async (pageNumber) => string
 * @param {Function} [source.ocrText] async (filePath) => string
 * @returns {Promise<{chunks:Array, pages:number, title:string|null, author:string|null,
 *                    meta:object, chars:number, unavailable?:string}>}
 */
async function extractDocument(source = {}, options = {}) {
  const format = normaliseFormat(source.format, source.path);
  const maxChars = options.maxChars || DEFAULT_MAX_CHARS;
  const maxPages = options.maxPages || DEFAULT_MAX_PAGES;

  // Database-backed resources: the text is already in hand.
  if (source.text != null || source.kind && source.kind !== 'book') {
    const text = String(source.text == null ? '' : source.text).slice(0, maxChars);
    return {
      chunks: chunkText(text, { page: source.page == null ? null : Number(source.page), kind: source.kind === 'highlight' ? 'annotation' : 'body' }),
      pages: source.page ? 1 : 0,
      title: source.title || null,
      author: source.author || null,
      meta: {},
      chars: text.length
    };
  }

  if (!source.path) return { chunks: [], pages: 0, meta: {}, unavailable: 'no-path' };

  if (source.availability === 'cloud' && !fs.existsSync(source.path)) {
    return { chunks: [], pages: 0, meta: {}, unavailable: 'cloud-not-downloaded' };
  }
  if (!fs.existsSync(source.path)) {
    return { chunks: [], pages: 0, meta: {}, unavailable: 'missing' };
  }

  let result;
  if (format === 'pdf') {
    result = await extractPdf(source.path, { maxPages, ocr: source.ocrPage || null });
  } else if (format === 'epub') {
    result = extractEpub(source.path, { maxChars });
  } else if (format === 'docx' || format === 'docm') {
    result = extractDocx(source.path, { maxChars });
  } else if (format === 'doc') {
    // Legacy binary .doc has no reliable pure-JS reader; try the OLE text run
    // and fall back to reporting it as unavailable rather than indexing noise.
    try {
      const raw = fs.readFileSync(source.path);
      const candidate = raw.toString('latin1').replace(/[^\x09\x0a\x0d\x20-\x7e]+/g, ' ');
      const readable = /[A-Za-z]{4,}\s+[A-Za-z]{4,}\s+[A-Za-z]{4,}/.test(candidate);
      result = readable
        ? { chunks: chunkText(candidate.slice(0, maxChars), { page: null }), pages: 0, meta: { bestEffort: true } }
        : { chunks: [], pages: 0, meta: {}, unavailable: 'unsupported-format' };
    } catch (_) {
      result = { chunks: [], pages: 0, meta: {}, unavailable: 'unsupported-format' };
    }
  } else if (format === 'html' || format === 'htm' || format === 'xhtml') {
    result = extractHtml(source.path, { maxChars });
  } else if (IMAGE_FORMATS.has(format)) {
    result = await extractImage(source.path, { ocrText: source.ocrText || null });
  } else if (TEXT_FORMATS.has(format) || format === 'rtf') {
    result = extractPlain(source.path, format, { maxChars });
  } else {
    // Unknown extension: sniff. A UTF-8 file with many printable characters is
    // text; anything else is reported, not guessed at.
    try {
      const head = fs.readFileSync(source.path, { encoding: 'utf8', flag: 'r' }).slice(0, 8192);
      const printable = head.replace(/[^\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]/g, '').length;
      if (head.length && printable / head.length > 0.92) {
        result = extractPlain(source.path, format, { maxChars });
      } else {
        result = { chunks: [], pages: 0, meta: {}, unavailable: 'unsupported-format' };
      }
    } catch (_) {
      result = { chunks: [], pages: 0, meta: {}, unavailable: 'unsupported-format' };
    }
  }

  const chars = result.chunks.reduce((sum, c) => sum + c.text.length, 0);
  return {
    chunks: result.chunks,
    pages: result.pages || 0,
    title: result.title || null,
    author: result.author || null,
    meta: result.meta || {},
    blankPages: result.blankPages || 0,
    chars,
    unavailable: result.unavailable || null,
    headings: headingsFrom(result.chunks || [])
  };
}

/** Formats the engine can extract text from, for the diagnostics panel. */
const SUPPORTED_FORMATS = [
  'pdf', 'epub', 'docx', 'doc', 'html', 'htm', 'xhtml', 'txt', 'md', 'markdown',
  'rst', 'rtf', 'csv', 'tsv', 'json', 'yaml', 'yml', 'xml', 'log', 'srt', 'vtt',
  'png', 'jpg', 'jpeg', 'tif', 'tiff', 'bmp', 'webp'
];

module.exports = {
  extractDocument,
  chunkText,
  cleanText,
  stripHtml,
  isHeading,
  normaliseFormat,
  fileSignature,
  SUPPORTED_FORMATS,
  CHUNK_CHARS,
  TEXT_FORMATS,
  IMAGE_FORMATS
};
