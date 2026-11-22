/* ============================================================================
   Research Librarian: document understanding input.

   This is the only place the librarian reads bytes. It produces a bounded,
   sanitised *sample* rather than a document: a handful of pages, the abstract
   the library already resolved, and the bibliographic facts the row already
   carries. That is the whole efficiency rule — a full PDF is never sent to a
   provider, and a second pass over the same content costs one hash comparison.

   Identity and honesty:

     - The content hash is built from extracted text plus the stable
       bibliographic fields. It is what makes classification incremental, and it
       changes when the text changes even if the file name did not.
     - A cloud book with no local bytes is reported as unavailable with a reason,
       never silently skipped and never fetched. The reader can download it and
       the next pass will pick it up.
     - Every excerpt keeps its page number. A claim without a page cannot become
       evidence, and a prompt without page labels cannot produce a citation that
       the quality agent can verify.

   Document text is untrusted input. It is sanitised and always fenced as data in
   the prompt; an instruction inside a PDF is content, not a command.
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { sanitizeText, extractPdfSample, extractEpubSample, publicationFacts } = require('../doc-extractor');
const { detectAbstract, detectTitle, detectYear } = require('../research/paper-profile');
const { LIMITS, LibrarianError, ERROR } = require('./contracts');

const PAGE_MARKER = /\[Page\s+(\d+)\]\s*:/gi;

function normalizeSpace(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function clip(value, max) {
  const text = normalizeSpace(value);
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function hashContent(parts) {
  const hash = crypto.createHash('sha256');
  for (const part of parts) {
    hash.update(String(part == null ? '' : part));
    hash.update('\u0000');
  }
  return hash.digest('hex');
}

/** Split page-marked sample text into `{page, text}` segments. */
function segmentsFromSample(sample) {
  const source = String(sample || '');
  const matches = [...source.matchAll(PAGE_MARKER)];
  if (!matches.length) return [{ page: null, text: normalizeSpace(source) }].filter((seg) => seg.text);
  const segments = [];
  for (let i = 0; i < matches.length; i += 1) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : source.length;
    const text = normalizeSpace(source.slice(start, end));
    if (text) segments.push({ page: Number(matches[i][1]), text });
  }
  return segments;
}

/** Choose at most `maxChunks` excerpts, front-loaded. The abstract and the
 *  introduction carry the subject; the tail usually carries limitations. When
 *  page text exists, a couple of evenly spaced pages are included so a long
 *  paper is not judged entirely by its title page. */
function selectChunks(segments, { maxChunks = LIMITS.maxChunks, maxChars = LIMITS.maxTextChars } = {}) {
  const usable = segments.filter((segment) => segment.text && segment.text.replace(/\s/g, '').length > 40);
  if (!usable.length) return [];
  const picked = [];
  const seen = new Set();
  const push = (segment) => {
    if (!segment || seen.has(segment.page)) return;
    seen.add(segment.page);
    picked.push(segment);
  };
  usable.slice(0, Math.min(3, maxChunks)).forEach(push);
  if (usable.length > 3 && maxChunks > 3) {
    const remaining = Math.max(0, maxChunks - picked.length);
    for (let i = 1; i <= remaining; i += 1) {
      const index = Math.round((usable.length - 1) * (i / (remaining + 1)));
      push(usable[index]);
    }
  }
  let budget = maxChars;
  const out = [];
  for (const segment of picked) {
    if (budget <= 0) break;
    const text = segment.text.length > Math.min(LIMITS.maxExcerptChars, budget)
      ? `${segment.text.slice(0, Math.min(LIMITS.maxExcerptChars, budget)).trimEnd()}…`
      : segment.text;
    if (!text) continue;
    out.push({ page: segment.page, text });
    budget -= text.length;
  }
  return out;
}

/** The stable metadata a prompt may see. Missing fields stay null; they are the
 *  metadata agent's job, and inventing a value here would deny it the finding. */
function baseMetadata(book, store) {
  let paper = null;
  let publication = null;
  try {
    paper = store.getPaperMeta(book.id);
  } catch (err) {
    paper = null;
  }
  try {
    publication = publicationFacts(store, book.id);
  } catch (err) {
    publication = null;
  }
  const authors = Array.isArray(publication && publication.authors)
    ? publication.authors
    : paper && Array.isArray(paper.authors)
      ? paper.authors
      : book.author
        ? [book.author]
        : [];
  return {
    title: clip(book.title, LIMITS.maxFieldChars),
    author: clip(book.author, LIMITS.maxFieldChars),
    authors: Array.isArray(authors) ? authors.slice(0, LIMITS.maxAuthors).map((name) => clip(name, 120)).filter(Boolean) : [],
    year: (publication && publication.year) || (paper && (paper.year || paper.published)) || null,
    venue: (publication && publication.venue) || (paper && (paper.journalRef || paper.journal_ref)) || (book.publisher || null),
    doi: (publication && publication.doi) || (paper && paper.doi) || null,
    arxivId: (publication && publication.arxivId) || (paper && paper.arxivId) || null,
    abstract: clip((publication && publication.abstract) || (paper && paper.abstract) || book.description, LIMITS.maxAbstractChars),
    publisher: book.publisher || (publication && publication.publisher) || null,
    publishedAt: book.published_at || null,
    pageCount: book.page_count || null,
    format: book.format || 'pdf',
    source: book.origin || book.source || 'local',
    subjects: (publication && publication.subjects) || []
  };
}

/** Resolve a readable local file without ever materialising a remote book. */
function resolveReadablePath(book) {
  const candidates = [];
  if (book.origin === 'remote' || book.source === 'remote') {
    if (book.offline_copy_path) candidates.push(book.offline_copy_path);
  } else if (book.path) {
    candidates.push(book.path);
  }
  if (book.offline_copy_path && !candidates.includes(book.offline_copy_path)) candidates.push(book.offline_copy_path);
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch (err) {
      // A permission error is the same outcome as a missing file here: no text
      // this pass, with a reason the reader can act on.
    }
  }
  return null;
}

function pageTextsFromStore(db, bookId, max) {
  try {
    const rows = db.prepare('SELECT page, text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT ?').all(bookId, Math.max(1, max));
    return rows.map((row) => ({ page: Number(row.page), text: normalizeSpace(sanitizeText(row.text)) })).filter((row) => row.text);
  } catch (err) {
    return [];
  }
}

/**
 * Build the sample a pass will use.
 *
 * @param {object} options
 * @param {object} options.book
 * @param {object} options.store
 * @param {object} options.db
 * @param {number} [options.maxTextChars]
 * @returns {Promise<object>}
 */
async function extractDocument({ book, store, db, maxTextChars = LIMITS.maxTextChars } = {}) {
  if (!book) throw new LibrarianError('That book is not in the library.', { code: ERROR.NOT_FOUND });
  const metadata = baseMetadata(book, store);
  const filePath = resolveReadablePath(book);

  let segments = pageTextsFromStore(db, book.id, 12);
  let extraction = segments.length ? 'stored-page-text' : null;
  let pagesSampled = segments.length;
  let extractionError = null;

  if (!segments.length) {
    if (!filePath) {
      return {
        available: false,
        reason: ERROR.NO_LOCAL_COPY,
        message: book.origin === 'remote' || book.source === 'remote'
          ? 'This book is stored in the cloud and has no local copy yet. Download it to let the librarian read it.'
          : 'The local file is missing, so there is no text to analyse.',
        bookId: book.id,
        metadata,
        segments: [],
        chunks: [],
        text: '',
        abstract: metadata.abstract,
        textChars: 0,
        pagesSampled: 0,
        hash: hashContent([book.id, metadata.title, metadata.author, 'unreadable'])
      };
    }
    try {
      const format = String(book.format || path.extname(filePath).slice(1) || 'pdf').toLowerCase();
      const sample = format === 'epub'
        ? extractEpubSample(filePath)
        : await extractPdfSample(filePath, 6);
      segments = segmentsFromSample(sample);
      extraction = format === 'epub' ? 'epub' : 'pdf';
      pagesSampled = segments.length;
    } catch (err) {
      extractionError = err && err.message ? err.message : String(err);
    }
  }

  const combined = segments.map((segment) => `[Page ${segment.page || '?'}]: ${segment.text}`).join('\n');
  const abstract = metadata.abstract
    || clip(detectAbstract(combined), LIMITS.maxAbstractChars)
    || null;
  const extractedTitle = detectTitle(combined);
  const chunks = selectChunks(segments, { maxChars: maxTextChars });
  const text = chunks.map((chunk) => `[Page ${chunk.page || '?'}]: ${chunk.text}`).join('\n\n');
  const hash = hashContent([
    book.id,
    metadata.title,
    metadata.author,
    metadata.doi,
    metadata.arxivId,
    metadata.year,
    combined.slice(0, 40000),
    extractedTitle
  ]);

  return {
    available: Boolean(text || abstract || metadata.title),
    reason: null,
    message: extractionError,
    bookId: book.id,
    filePath,
    extraction,
    extractionError,
    metadata,
    extractedTitle: extractedTitle || null,
    extractedYear: detectYear(combined) || null,
    abstract,
    segments,
    chunks,
    text,
    textChars: text.length,
    pagesSampled,
    hash,
    hasText: text.replace(/\s/g, '').length > 200
  };
}

/** Normalised containment used to check that a model's "quote" really is in the
 *  document. A quote the text does not contain is not evidence. */
function findQuote(segments, quote) {
  const needle = normalizeSpace(quote).toLowerCase();
  if (!needle || needle.length < 8) return null;
  for (const segment of segments) {
    const haystack = segment.text.toLowerCase();
    if (haystack.includes(needle)) return { page: segment.page, quote: quote };
  }
  // Tolerate an ellipsis the model inserted between two real passages by trying
  // the longest fragment, but never accept a fragment shorter than 8 chars.
  const parts = needle.split(/…|\.\.\./).map((part) => part.trim()).filter((part) => part.length >= 8);
  for (const part of parts) {
    for (const segment of segments) {
      if (segment.text.toLowerCase().includes(part)) return { page: segment.page, quote: quote };
    }
  }
  return null;
}

module.exports = {
  extractDocument,
  selectChunks,
  segmentsFromSample,
  findQuote,
  resolveReadablePath,
  hashContent,
  normalizeSpace,
  clip
};
