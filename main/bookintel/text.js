'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

let pdfjs = null;
function lib() {
  if (!pdfjs) pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  return pdfjs;
}
const pdfjsDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
const CMAP_DIR = path.join(pdfjsDir, 'cmaps') + path.sep;
const STANDARD_FONTS_DIR = path.join(pdfjsDir, 'standard_fonts') + path.sep;

// Small, dependency-free PDF/text kernel used by every Batch 4 extractor.
// Every public method degrades to an empty result instead of throwing on a
// malformed or encrypted document; callers inspect `reason` when present.
function createTextExtractor({ cacheSize = 4 } = {}) {
  const docs = new Map(); // path -> { doc, mtime, at }

  async function fingerprint(filePath) {
    const stat = await fsp.stat(filePath);
    const hash = crypto.createHash('sha256');
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', resolve);
      stream.on('error', reject);
    });
    return { sha256: hash.digest('hex'), sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
  }

  async function open(filePath) {
    const key = String(filePath);
    const stat = await fsp.stat(key);
    const hit = docs.get(key);
    if (hit && hit.mtime === stat.mtimeMs && hit.size === stat.size) {
      hit.at = Date.now();
      return hit.doc;
    }
    const bytes = new Uint8Array(await fsp.readFile(key));
    const doc = await lib().getDocument({
      data: bytes.slice ? bytes.slice() : bytes,
      useWorkerFetch: false,
      isEvalSupported: false,
      disableFontFace: true,
      cMapUrl: CMAP_DIR,
      cMapPacked: true,
      standardFontDataUrl: STANDARD_FONTS_DIR
    }).promise;
    if (docs.size >= cacheSize) {
      const oldest = [...docs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) { try { await oldest[1].doc.destroy(); } catch (_) {} docs.delete(oldest[0]); }
    }
    docs.set(key, { doc, mtime: stat.mtimeMs, size: stat.size, at: Date.now() });
    return doc;
  }

  async function metadata(filePath) {
    try {
      const doc = await open(filePath);
      const info = await doc.getMetadata().catch(() => null);
      const raw = (info && info.Info) || {};
      const get = (k) => (raw[k] == null ? null : String(raw[k]).trim() || null);
      return {
        title: get('Title'), author: get('Author'), subject: get('Subject'),
        keywords: get('Keywords'), creator: get('Creator'), producer: get('Producer'),
        creationDate: get('CreationDate'), modDate: get('ModDate'),
        pageCount: doc.numPages, raw
      };
    } catch (err) {
      return { reason: err && err.message ? err.message : String(err), pageCount: 0, raw: {} };
    }
  }

  function textFromContent(content) {
    const items = (content && content.items) || [];
    const rows = [];
    for (const item of items) {
      if (!item || typeof item.str !== 'string') continue;
      const y = Math.round(Number(item.transform && item.transform[5]) || 0);
      const x = Math.round(Number(item.transform && item.transform[4]) || 0);
      const bin = rows.find((r) => Math.abs(r.y - y) <= 3);
      if (bin) { bin.parts.push({ x, str: item.str }); }
      else rows.push({ y, parts: [{ x, str: item.str }] });
    }
    rows.sort((a, b) => b.y - a.y);
    return rows.map((r) => {
      r.parts.sort((a, b) => a.x - b.x);
      let s = '';
      for (let i = 0; i < r.parts.length; i += 1) {
        const prev = r.parts[i - 1];
        const cur = r.parts[i];
        if (prev && cur.x - (prev.x + prev.str.length * 5) > 8) s += ' ';
        s += cur.str;
      }
      return s.trim();
    }).filter(Boolean).join('\n');
  }

  async function pages(filePath, opts = {}) {
    const { from = 1, to = null, onProgress = null, shouldCancel = null } = opts;
    try {
      const doc = await open(filePath);
      const start = Math.max(1, Math.floor(from) || 1);
      const end = Math.min(doc.numPages, to == null ? doc.numPages : Math.floor(to));
      const out = [];
      for (let p = start; p <= end; p += 1) {
        if (shouldCancel && shouldCancel()) return out;
        const page = await doc.getPage(p);
        let content = null;
        try { content = await page.getTextContent(); } catch (_) { /* scanned page */ }
        const text = content ? textFromContent(content) : '';
        try { page.cleanup(); } catch (_) {}
        out.push({ page: p, text, charCount: text.length });
        if (onProgress) onProgress({ page: p, pages: end, charCount: text.length });
      }
      return out;
    } catch (err) {
      return [{ page: from, text: '', charCount: 0, reason: err && err.message ? err.message : String(err) }];
    }
  }

  async function pageText(filePath, pageNumber) {
    const result = await pages(filePath, { from: pageNumber, to: pageNumber });
    return result[0] ? result[0].text : '';
  }

  function normalize(s) {
    return String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // Split page text into passage-sized chunks. Keeps page + character offset
  // so every indexed passage can navigate back to an exact source location.
  function chunkPages(pageList, { maxChars = 1200, minChars = 160 } = {}) {
    const chunks = [];
    for (const p of pageList || []) {
      const text = String(p.text || '');
      if (!text.trim()) continue;
      const paras = text.split(/\n{2,}|(?<=[.!?])\s{2,}/).map((s) => s.trim()).filter(Boolean);
      let buf = '';
      let offset = 0;
      const flush = () => {
        const t = buf.trim();
        if (t.length >= Math.min(minChars, 40)) {
          chunks.push({ page: p.page, offset, text: t, length: t.length });
          offset += text.indexOf(t, offset) >= 0 ? text.indexOf(t, offset) + t.length : t.length;
        }
        buf = '';
      };
      for (const para of paras) {
        if (buf && buf.length + para.length + 2 > maxChars) flush();
        buf += (buf ? '\n\n' : '') + para;
      }
      if (buf.trim()) flush();
    }
    return chunks;
  }

  async function close() {
    for (const [key, entry] of docs) {
      try { await entry.doc.destroy(); } catch (_) {}
      docs.delete(key);
    }
  }

  return { fingerprint, metadata, pages, pageText, normalize, chunkPages, close };
}

module.exports = { createTextExtractor };
