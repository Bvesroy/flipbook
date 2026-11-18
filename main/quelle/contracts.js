/* ============================================================================
   Quelle integration: the contract between Flipbook and the Quelle CLI.

   Everything in this file is pure data and pure functions — no child process,
   no network, no database. It is the single place that decides what a query
   *is* before any process is spawned, which Quelle exit codes mean what, and
   how a metadata field is allowed to be described to the reader.

   Two rules are encoded here rather than left to callers:

   1. A value is described as `present`, `unavailable` (the sources were
      consulted and do not have it) or `unchecked` (nobody asked). A missing
      abstract must never read like an abstract that does not exist.
   2. A query is only ever passed to the CLI as a positional argument after a
      `--` separator, and a query that begins with `-` is rejected outright:
      a title is data, never an option.
   ========================================================================== */

/** The sources Quelle 0.10.0 merges, grouped by what they describe. */
const SOURCE_GROUPS = Object.freeze({
  article: ['openalex', 'crossref', 'semantic_scholar', 'arxiv', 'unpaywall'],
  book: ['open_library', 'google_books', 'bnf', 'openalex']
});

const SOURCES = Object.freeze([...SOURCE_GROUPS.article, ...SOURCE_GROUPS.book.filter((s) => s !== 'openalex')]);

/** Quelle's `kind` values, as published by `quelle --json schema`. */
const KINDS = Object.freeze(['article', 'preprint', 'book', 'book-chapter', 'web', 'media']);

/** How a field may be described. Never collapse `unchecked` into `absent`. */
const FIELD_STATUS = Object.freeze({
  PRESENT: 'present',
  UNAVAILABLE: 'unavailable',
  UNCHECKED: 'unchecked'
});

/**
 * Quelle's documented exit codes. The mapping to an app-level code is
 * deliberate: the reader gets an actionable sentence, the log gets the truth.
 */
const EXIT_CODES = Object.freeze({
  0: { code: 'ok', message: null },
  1: { code: 'not-found', message: 'No open source has a record for that.' },
  2: { code: 'network', message: 'The metadata sources could not be reached.' },
  3: { code: 'cache', message: 'Quelle\'s local cache could not be read.' },
  4: { code: 'config', message: 'Quelle\'s configuration is invalid.' },
  64: { code: 'usage', message: 'Quelle rejected the request as malformed.' }
});

/** Fields whose absence is meaningful for a given record kind. */
const EXPECTED_FIELDS = Object.freeze({
  article: ['authors', 'year', 'venue', 'doi', 'abstract', 'citation_count', 'is_open_access'],
  preprint: ['authors', 'year', 'arxiv_id', 'abstract', 'pdf_url'],
  book: ['authors', 'year', 'publisher', 'isbn_13', 'subjects'],
  'book-chapter': ['authors', 'year', 'publisher', 'isbn_13'],
  web: ['source_url'],
  media: ['source_url']
});

/**
 * Fields Quelle can emit that Flipbook does not store in its own columns.
 * They are kept in the publication record so no fetched value is thrown away.
 */
const RECORD_FIELDS = Object.freeze([
  'title', 'authors', 'year', 'venue', 'publisher', 'doi', 'arxiv_id',
  'openalex_id', 'semantic_scholar_id', 'isbn_10', 'isbn_13', 'edition',
  'page_count', 'kind', 'subjects', 'abstract', 'citation_count',
  'is_open_access', 'pdf_url', 'local_pdf_path', 'source_url', 'topics',
  'journal_volume', 'journal_issue', 'page_range'
]);

/** Query shapes Quelle accepts, plus the two Flipbook adds a path to. */
const QUERY_TYPES = Object.freeze(['doi', 'arxiv', 'isbn10', 'isbn13', 'url', 'pdf', 'title']);

const MAX_QUERY_BYTES = 2048;

const ARXIV_NEW = /^\d{4}\.\d{4,5}(v\d+)?$/i;
const ARXIV_OLD = /^[a-z][a-z-]*(\.[A-Za-z-]+)?\/\d{7}(v\d+)?$/i;
const DOI = /^10\.\d{4,9}\/[^\s]+$/;

/** Strip the wrappers a reader is likely to paste around an identifier. */
function unwrap(raw) {
  let value = String(raw == null ? '' : raw).trim();
  // Copying a DOI from a PDF adds every kind of dash and space.
  value = value.replace(/[\u2010-\u2015]/g, '-').replace(/\u00a0/g, ' ');
  return value;
}

/** ISBN check digit, valid for both ISBN-10 and ISBN-13. */
function isbnValid(digits) {
  const clean = String(digits || '').toUpperCase().replace(/[^0-9X]/g, '');
  if (clean.length === 10) {
    if (!/^\d{9}[\dX]$/.test(clean)) return false;
    let sum = 0;
    for (let i = 0; i < 10; i += 1) {
      const ch = clean[i];
      const n = ch === 'X' ? 10 : Number(ch);
      sum += n * (10 - i);
    }
    return sum % 11 === 0;
  }
  if (clean.length === 13) {
    if (!/^\d{13}$/.test(clean)) return false;
    let sum = 0;
    for (let i = 0; i < 13; i += 1) sum += Number(clean[i]) * (i % 2 === 0 ? 1 : 3);
    return sum % 10 === 0;
  }
  return false;
}

function isbnDigits(raw) {
  return String(raw || '').toUpperCase().replace(/[^0-9X]/g, '');
}

function classifyDoi(value) {
  const stripped = value
    .replace(/^doi:\s*/i, '')
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^https?:\/\/doi\.org\//i, '');
  return DOI.test(stripped) ? stripped : null;
}

function classifyArxiv(value) {
  const stripped = value
    .replace(/^arxiv:\s*/i, '')
    .replace(/^https?:\/\/(www\.)?arxiv\.org\/(abs|pdf)\//i, '')
    .replace(/\.pdf$/i, '');
  if (!ARXIV_NEW.test(stripped) && !ARXIV_OLD.test(stripped)) return null;
  // A bare `1706.03762v2` stays versioned: verifying a version is not the same
  // claim as verifying the latest revision.
  return stripped;
}

function looksLikePath(value) {
  return /\.pdf$/i.test(value) && !/^https?:/i.test(value);
}

/**
 * Resolve what the reader handed us into a typed query.

 * Returns `{ ok: true, type, value, canonical }` or
 * `{ ok: false, code, message }`. `canonical` is what gets sent to Quelle:
 * identifiers are sent as themselves, a bare title as itself, and a local PDF
 * as its absolute path.
 */
function classifyQuery(raw) {
  const value = unwrap(raw);
  if (!value) {
    return { ok: false, code: 'empty', message: 'Nothing to look up.' };
  }
  if (value.length > MAX_QUERY_BYTES) {
    return { ok: false, code: 'too-long', message: 'That query is too long to be an identifier or a title.' };
  }
  // A leading dash would be read by the CLI's option parser as a flag. Titles
  // do not start with one; refusing is cheaper than escaping and guessing.
  if (value.startsWith('-')) {
    return { ok: false, code: 'invalid', message: 'A query cannot begin with "-".' };
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    return { ok: false, code: 'invalid', message: 'That query contains control characters.' };
  }

  if (looksLikePath(value)) {
    return { ok: true, type: 'pdf', value, canonical: value };
  }

  if (/^https?:\/\//i.test(value)) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch (_) {
      return { ok: false, code: 'invalid', message: 'That is not a valid link.' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, code: 'invalid', message: 'Only http(s) links can be resolved.' };
    }
    // A pasted DOI or arXiv link is an identifier, not a web page: resolving it
    // as one goes straight to the authoritative source instead of scraping
    // whatever HTML the publisher serves.
    const doi = classifyDoi(value);
    if (doi && /doi\.org/i.test(parsed.host)) {
      return { ok: true, type: 'doi', value: doi, canonical: doi };
    }
    const arxiv = classifyArxiv(value);
    if (arxiv && /arxiv\.org$/i.test(parsed.host.replace(/^www\./i, ''))) {
      return { ok: true, type: 'arxiv', value: arxiv, canonical: arxiv };
    }
    return { ok: true, type: 'url', value: parsed.toString(), canonical: parsed.toString() };
  }

  const doi = classifyDoi(value);
  if (doi) return { ok: true, type: 'doi', value: doi, canonical: doi };

  const arxiv = classifyArxiv(value);
  if (arxiv) return { ok: true, type: 'arxiv', value: arxiv, canonical: arxiv };

  const digits = isbnDigits(value);
  const isbnLike = /^(isbn[:\s-]*)?[0-9Xx][0-9Xx\s-]{8,}[0-9Xx]$/i.test(value);
  if (isbnLike && (digits.length === 10 || digits.length === 13)) {
    if (!isbnValid(digits)) {
      return {
        ok: false,
        code: 'invalid-isbn',
        message: `The check digit of ${digits} does not match, so that ISBN cannot exist.`
      };
    }
    return { ok: true, type: digits.length === 10 ? 'isbn10' : 'isbn13', value: digits, canonical: digits };
  }

  if (isbnLike && digits.length > 0) {
    return {
      ok: false,
      code: 'invalid-isbn',
      message: `An ISBN is 10 or 13 digits; that one has ${digits.length}.`
    };
  }

  // Free text. Quelle splits a trailing ", Author" itself, and a title is the
  // only shape where that heuristic is meaningful, so it is passed untouched.
  return { ok: true, type: 'title', value, canonical: value };
}

/** The cache key for a resolution: shape + canonical value, versioned. */
function cacheKey(query, { csl = false } = {}) {
  return `quelle:v1:${query.type}:${query.canonical}${csl ? ':csl' : ''}`;
}

/**
 * Build the field-status map for a record.
 *
 * `unavailable` means: this kind of record has this field by definition and the
 * sources answered without it. `unchecked` means: nothing about this record
 * asks the sources for it (a citation count on a book, an abstract on a web
 * page), so its absence is not evidence of anything.
 */
function fieldStatus(kind, record) {
  const expected = new Set(EXPECTED_FIELDS[kind] || []);
  const status = {};
  for (const field of RECORD_FIELDS) {
    if (!expected.has(field)) {
      status[field] = FIELD_STATUS.UNCHECKED;
      continue;
    }
    const value = record ? record[field] : null;
    const filled = Array.isArray(value) ? value.length > 0 : value !== null && value !== undefined && value !== '';
    status[field] = filled ? FIELD_STATUS.PRESENT : FIELD_STATUS.UNAVAILABLE;
  }
  return status;
}

/** True when a string carries something other than whitespace. */
function filled(value) {
  return typeof value === 'string' ? value.trim().length > 0 : value != null;
}

module.exports = {
  SOURCES,
  SOURCE_GROUPS,
  KINDS,
  FIELD_STATUS,
  EXIT_CODES,
  EXPECTED_FIELDS,
  RECORD_FIELDS,
  QUERY_TYPES,
  MAX_QUERY_BYTES,
  classifyQuery,
  cacheKey,
  fieldStatus,
  isbnValid,
  isbnDigits,
  filled
};
