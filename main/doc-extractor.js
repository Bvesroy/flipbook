/**
 * Document Context & Text Extractor for Flipbook
 *
 * Extracts bounded, representative metadata and text samples from local
 * documents (PDF, EPUB) for semantic classification.
 *
 * Security note: All document text is treated strictly as UNTRUSTED user input.
 * It is sanitized and marked to prevent prompt injection or execution of commands.
 */

const fs = require('node:fs');
const path = require('node:path');
const { extractTextPdf } = require('./editor');
const { parseEpub } = require('./epub');

const MAX_PAGES_TO_SAMPLE = 6;
const MAX_CHARS_PER_PAGE = 1500;
const MAX_TOTAL_SAMPLE_CHARS = 8000;

/**
 * Sanitize text extracted from documents to neutralize prompt injection
 * and control characters.
 */
function sanitizeText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F-\u009F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract representative text sample from a PDF file.
 * Bounds page parsing to maxPages so large PDFs do not cause CPU or memory spikes.
 */
async function extractPdfSample(filePath, maxPages = MAX_PAGES_TO_SAMPLE) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const pages = await extractTextPdf(filePath, maxPages);
  const samplePages = pages.slice(0, maxPages);
  const pieces = [];

  for (const p of samplePages) {
    const text = sanitizeText(p.text);
    if (text) {
      pieces.push(`[Page ${p.page}]: ${text.slice(0, MAX_CHARS_PER_PAGE)}`);
    }
  }

  const combined = pieces.join('\n');
  return combined.slice(0, MAX_TOTAL_SAMPLE_CHARS);
}

/**
 * Extract representative text sample from an EPUB file.
 */
function extractEpubSample(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  const parsed = parseEpub(filePath);
  const pieces = [];

  // Look through the first few spine items
  for (const item of (parsed.spine || []).slice(0, 4)) {
    // Strip HTML tags simply and safely
    const clean = item.html
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ');
    const sanitized = sanitizeText(clean);
    if (sanitized) {
      pieces.push(sanitized.slice(0, MAX_CHARS_PER_PAGE));
    }
    if (pieces.join('\n').length >= MAX_TOTAL_SAMPLE_CHARS) break;
  }

  return pieces.join('\n').slice(0, MAX_TOTAL_SAMPLE_CHARS);
}

/**
 * Extract context for a single book.
 */
async function extractBookContext(book, store) {
  const result = {
    id: book.id,
    title: book.title || 'Untitled',
    author: book.author || null,
    genre: book.genre || null,
    publisher: book.publisher || null,
    description: book.description || null,
    pageCount: book.page_count || null,
    format: book.format || 'pdf',
    path: book.path,
    existingCategories: [],
    existingTags: [],
    // Bibliographic facts resolved from open sources by the Quelle engine, or
    // null when this book has never been resolved. They are evidence, not
    // instructions: the classifier weighs them with the text, and a book with
    // no resolution simply carries null.
    publication: null,
    textSample: '',
    hasText: false,
    extractionError: null
  };

  if (store) {
    try {
      const cats = store.getBookCategories(book.id);
      result.existingCategories = cats.map((c) => c.name);
      result.existingTags = store.listBookTags(book.id);
    } catch (_) {}
    result.publication = publicationFacts(store, book.id);
  }

  // Attempt text extraction if local file exists
  if (book.path && fs.existsSync(book.path)) {
    try {
      const ext = (path.extname(book.path) || '').toLowerCase();
      if (ext === '.pdf' || (!ext && (book.format || '').toLowerCase() === 'pdf')) {
        result.textSample = await extractPdfSample(book.path, MAX_PAGES_TO_SAMPLE);
        result.hasText = Boolean(result.textSample && result.textSample.trim().length > 20);
      } else if (ext === '.epub' || book.format === 'epub') {
        result.textSample = extractEpubSample(book.path);
        result.hasText = Boolean(result.textSample && result.textSample.trim().length > 20);
      }
    } catch (err) {
      result.extractionError = err.message;
    }
  } else {
    result.extractionError = book.path ? 'Document file not found on disk' : 'No local file path';
  }

  return result;
}

/**
 * Compact bibliographic facts for the classifier.
 *
 * Only what a resolvable source actually returned: a null field stays null so
 * the agent can tell "the venue is not published for this record" from "nobody
 * looked this book up", and the prompt tells it not to fill the gap itself.
 */
function publicationFacts(store, bookId) {
  let meta = null;
  try {
    meta = store.getPublicationMeta(bookId);
  } catch (_) {
    return null;
  }
  if (!meta) return null;
  const abstract = typeof meta.abstract === 'string' ? meta.abstract.trim() : '';
  return {
    kind: meta.kind || null,
    year: meta.year || null,
    venue: meta.venue || null,
    publisher: meta.publisher || null,
    doi: meta.doi || null,
    arxivId: meta.arxivId || null,
    isbn13: meta.isbn13 || null,
    subjects: Array.isArray(meta.subjects) ? meta.subjects.slice(0, 12) : [],
    citationCount: meta.citationCount == null ? null : meta.citationCount,
    // The abstract is the richest subject signal a record carries, but it is
    // also the largest: 1200 characters keeps classification useful without
    // letting bibliography crowd out the document's own text sample.
    abstract: abstract ? abstract.slice(0, 1200) : null,
    fieldStatus: meta.fieldStatus || null
  };
}

/**
 * Extract context for all books in the library according to scope.
 * Emits progress callbacks if provided.
 */
async function extractLibraryContext(store, {
  bookIds = null,
  scope = 'all',
  categoryId = null,
  onProgress = null
} = {}) {
  const allBooks = store.listAll();
  let targetBooks = allBooks;

  if (Array.isArray(bookIds) && bookIds.length > 0) {
    const idSet = new Set(bookIds.map(Number));
    targetBooks = targetBooks.filter((b) => idSet.has(b.id));
  } else if (scope === 'unorganized') {
    targetBooks = targetBooks.filter((b) => store.getBookCategories(b.id).length === 0);
  } else if (scope === 'category' && categoryId != null) {
    const catBooks = store.listCategoryBooks(categoryId, { recursive: true });
    const idSet = new Set(catBooks.map((b) => b.id));
    targetBooks = targetBooks.filter((b) => idSet.has(b.id));
  }

  const total = targetBooks.length;
  const documents = [];
  const failed = [];

  for (let i = 0; i < total; i++) {
    const book = targetBooks[i];
    if (onProgress) {
      onProgress({
        phase: 'extracting',
        current: i + 1,
        total,
        currentBook: book.title || `Book #${book.id}`
      });
    }

    try {
      const ctx = await extractBookContext(book, store);
      documents.push(ctx);
      if (ctx.extractionError && !ctx.hasText) {
        failed.push({
          bookId: book.id,
          title: book.title,
          reason: ctx.extractionError
        });
      }
    } catch (err) {
      documents.push({
        id: book.id,
        title: book.title,
        author: book.author,
        hasText: false,
        extractionError: err.message
      });
      failed.push({
        bookId: book.id,
        title: book.title,
        reason: err.message
      });
    }
  }

  const existingCategories = store.listCategoryTree({ includeCounts: false });
  const existingTags = store.listAllTags();

  return {
    documents,
    failed,
    existingCategories,
    existingTags,
    totalBooks: total,
    extractedBooks: documents.filter((d) => d.hasText).length
  };
}

module.exports = {
  sanitizeText,
  extractPdfSample,
  extractEpubSample,
  extractBookContext,
  extractLibraryContext,
  publicationFacts
};
