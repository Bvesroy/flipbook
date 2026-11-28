const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

const SUPPORTED_BOOK_EXTENSIONS = new Set([
  '.pdf',
  '.epub',
  '.mobi',
  '.azw',
  '.azw3',
  '.fb2',
  '.djvu',
  '.cbz',
  '.cbr',
  '.txt',
  '.md',
  '.html',
  '.htm',
  '.rtf',
  '.docx'
]);

const TEXT_READ_LIMIT_BYTES = 2 * 1024 * 1024;
const HEADER_READ_LIMIT_BYTES = 256 * 1024;
const LINES_PER_PAGE = 45;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

/**
 * Returns true if `filePath` has a supported book file extension (case-insensitive).
 */
function isSupportedBookFile(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_BOOK_EXTENSIONS.has(ext);
}

/**
 * Returns the normalized format string (e.g. 'pdf', 'epub', 'mobi', 'txt', 'html')
 * for a supported book file path, or null if unsupported.
 */
function detectBookFormat(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (!SUPPORTED_BOOK_EXTENSIONS.has(ext)) return null;
  if (ext === '.htm') return 'html';
  return ext.slice(1);
}

/**
 * Walks `dir` for supported book files.
 * Skips hidden dotfiles and dot-directories unless `all` is true.
 */
function walkBooks(dir, { recursive = true, all = false } = {}) {
  const results = [];
  if (typeof dir !== 'string' || !dir) return results;

  function visit(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!all && entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const stat = fs.statSync(fullPath);
          isDir = stat.isDirectory();
          isFile = stat.isFile();
        } catch (_) {
          continue;
        }
      }
      if (isDir) {
        if (recursive) visit(fullPath);
      } else if (isFile && isSupportedBookFile(fullPath)) {
        results.push(fullPath);
      }
    }
  }

  visit(dir);
  return results;
}

function readPrefixUtf8(filePath, maxBytes) {
  const stat = fs.statSync(filePath);
  const len = Math.min(stat.size, maxBytes);
  if (len <= 0) return '';
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function decodeXmlEntities(text) {
  if (!text) return '';
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function extractEpubMetadata(filePath, fallbackTitle) {
  const zip = new AdmZip(filePath);
  const containerEntry = zip.getEntry('META-INF/container.xml');
  if (!containerEntry) return { title: fallbackTitle, author: null, pageCount: 1 };
  const containerXml = containerEntry.getData().toString('utf8');
  const rootfileMatch = /<rootfile[^>]*full-path=["']([^"']+)["']/i.exec(containerXml);
  if (!rootfileMatch) return { title: fallbackTitle, author: null, pageCount: 1 };

  const opfEntry = zip.getEntry(rootfileMatch[1]);
  if (!opfEntry) return { title: fallbackTitle, author: null, pageCount: 1 };
  const opfXml = opfEntry.getData().toString('utf8');

  const titleMatch = /<dc:title[^>]*>([^<]+)<\/dc:title>/i.exec(opfXml);
  const authorMatch = /<dc:creator[^>]*>([^<]+)<\/dc:creator>/i.exec(opfXml);
  const spineMatches = opfXml.match(/<itemref\b/gi);

  const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : fallbackTitle;
  const author = authorMatch ? decodeXmlEntities(authorMatch[1]) : null;
  const pageCount = spineMatches && spineMatches.length > 0 ? spineMatches.length : 1;

  return {
    title: title || fallbackTitle,
    author: author || null,
    pageCount
  };
}

function extractDocxMetadata(filePath, fallbackTitle) {
  const zip = new AdmZip(filePath);
  const coreEntry = zip.getEntry('docProps/core.xml');
  if (!coreEntry) return { title: fallbackTitle, author: null, pageCount: 1 };
  const coreXml = coreEntry.getData().toString('utf8');
  const titleMatch = /<dc:title[^>]*>([^<]+)<\/dc:title>/i.exec(coreXml);
  const authorMatch = /<dc:creator[^>]*>([^<]+)<\/dc:creator>/i.exec(coreXml);
  return {
    title: (titleMatch && decodeXmlEntities(titleMatch[1])) || fallbackTitle,
    author: (authorMatch && decodeXmlEntities(authorMatch[1])) || null,
    pageCount: 1
  };
}

function extractCbzMetadata(filePath, fallbackTitle) {
  const zip = new AdmZip(filePath);
  let imageCount = 0;
  for (const entry of zip.getEntries()) {
    if (!entry.isDirectory && !entry.entryName.startsWith('__MACOSX/') && IMAGE_EXT_RE.test(entry.entryName)) {
      imageCount += 1;
    }
  }
  return {
    title: fallbackTitle,
    author: null,
    pageCount: Math.max(1, imageCount)
  };
}

function extractHtmlMetadata(filePath, fallbackTitle) {
  const text = readPrefixUtf8(filePath, TEXT_READ_LIMIT_BYTES);
  const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(text);
  const authorMatch = /<meta[^>]*name=["']author["'][^>]*content=["']([^"']+)["']/i.exec(text)
    || /<meta[^>]*content=["']([^"']+)["'][^>]*name=["']author["']/i.exec(text);
  const lines = text ? text.split(/\r?\n/).length : 1;
  return {
    title: (titleMatch && decodeXmlEntities(titleMatch[1])) || fallbackTitle,
    author: (authorMatch && decodeXmlEntities(authorMatch[1])) || null,
    pageCount: Math.max(1, Math.ceil(lines / LINES_PER_PAGE))
  };
}

function extractMarkdownMetadata(filePath, fallbackTitle) {
  const text = readPrefixUtf8(filePath, TEXT_READ_LIMIT_BYTES);
  let title = null;
  let author = null;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (fmMatch) {
    const fm = fmMatch[1];
    const fmTitle = /^title:\s*["']?(.+?)["']?\s*$/m.exec(fm);
    const fmAuthor = /^author:\s*["']?(.+?)["']?\s*$/m.exec(fm);
    if (fmTitle) title = fmTitle[1].trim();
    if (fmAuthor) author = fmAuthor[1].trim();
  }

  if (!title) {
    const h1Match = /^#\s+(.+)$/m.exec(text);
    if (h1Match) title = h1Match[1].trim();
  }

  const lines = text ? text.split(/\r?\n/).length : 1;
  return {
    title: title || fallbackTitle,
    author: author || null,
    pageCount: Math.max(1, Math.ceil(lines / LINES_PER_PAGE))
  };
}

function extractTextMetadata(filePath, fallbackTitle) {
  const text = readPrefixUtf8(filePath, TEXT_READ_LIMIT_BYTES);
  const lines = text ? text.split(/\r?\n/).length : 1;
  return {
    title: fallbackTitle,
    author: null,
    pageCount: Math.max(1, Math.ceil(lines / LINES_PER_PAGE))
  };
}

function extractFb2Metadata(filePath, fallbackTitle) {
  const text = readPrefixUtf8(filePath, HEADER_READ_LIMIT_BYTES);
  const titleMatch = /<book-title[^>]*>([^<]+)<\/book-title>/i.exec(text);
  const firstMatch = /<author[^>]*>[\s\S]*?<first-name[^>]*>([^<]+)<\/first-name>/i.exec(text);
  const lastMatch = /<author[^>]*>[\s\S]*?<last-name[^>]*>([^<]+)<\/last-name>/i.exec(text);
  const authorParts = [firstMatch && firstMatch[1], lastMatch && lastMatch[1]]
    .filter(Boolean)
    .map((part) => decodeXmlEntities(part));
  return {
    title: (titleMatch && decodeXmlEntities(titleMatch[1])) || fallbackTitle,
    author: authorParts.length ? authorParts.join(' ') : null,
    pageCount: 1
  };
}

/**
 * Safely extracts `{ title, author, pageCount }` for non-PDF book formats.
 * Never throws on binary, corrupt, or unreadable files.
 */
function extractBasicBookMetadata(filePath, format) {
  const ext = typeof filePath === 'string' ? path.extname(filePath) : '';
  const fallbackTitle = typeof filePath === 'string' && filePath
    ? (path.basename(filePath, ext) || path.basename(filePath) || 'Untitled')
    : 'Untitled';
  const normalizedFormat = (format || detectBookFormat(filePath) || '').toLowerCase();

  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { title: fallbackTitle, author: null, pageCount: 1 };
    }
    switch (normalizedFormat) {
      case 'epub':
        return extractEpubMetadata(filePath, fallbackTitle);
      case 'docx':
        return extractDocxMetadata(filePath, fallbackTitle);
      case 'cbz':
        return extractCbzMetadata(filePath, fallbackTitle);
      case 'html':
      case 'htm':
        return extractHtmlMetadata(filePath, fallbackTitle);
      case 'md':
        return extractMarkdownMetadata(filePath, fallbackTitle);
      case 'txt':
        return extractTextMetadata(filePath, fallbackTitle);
      case 'fb2':
        return extractFb2Metadata(filePath, fallbackTitle);
      default:
        return { title: fallbackTitle, author: null, pageCount: 1 };
    }
  } catch (_) {
    return { title: fallbackTitle, author: null, pageCount: 1 };
  }
}

module.exports = {
  SUPPORTED_BOOK_EXTENSIONS,
  isSupportedBookFile,
  detectBookFormat,
  walkBooks,
  extractBasicBookMetadata
};
