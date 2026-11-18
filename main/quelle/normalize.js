/* ============================================================================
   Normalisation: Quelle's Source dict -> the record Flipbook stores.

   Quelle hands back a flat dict of snake_case fields plus an `x_vcoeur` block.
   That dict is external input: it comes over HTTP from APIs whose operators can
   change a field's type whenever they like, so everything is coerced and length
   bounded here rather than trusted downstream.

   This layer also owns the two claims the UI is allowed to make:

   - **Provenance.** Quelle reports which sources contributed
     (`resolved_from_chain`) but not which source supplied which field. The
     record therefore carries source-level provenance only, and says so —
     inventing per-field attribution would be fiction.
   - **Conflicts.** A freshly resolved record is compared with what the library
     already believes. Disagreements are reported, never silently merged in.
   ========================================================================== */

const {
  KINDS,
  FIELD_STATUS,
  RECORD_FIELDS,
  fieldStatus,
  filled
} = require('./contracts');

const MAX_TEXT = 20000;      // an abstract, generously
const MAX_SHORT = 512;       // a title, a venue, a publisher
const MAX_AUTHORS = 200;

function text(value, max = MAX_SHORT) {
  if (value == null) return null;
  const str = String(value)
    // Control characters would end up in SQLite, in the BibTeX file and in the
    // DOM; they are never part of a real bibliographic value.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (!str) return null;
  return str.length > max ? str.slice(0, max) : str;
}

function intOrNull(value, { min = -Infinity, max = Infinity } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < min || rounded > max) return null;
  return rounded;
}

function boolOrNull(value) {
  if (value === true || value === false) return value;
  return null;
}

function strList(value, { max = 64, maxEach = 200 } = {}) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    const clean = text(item, maxEach);
    if (clean && !out.includes(clean)) out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The source chain, as source names only.
 *
 * `resolved_from_chain` arrives from an HTTP API and has been seen to carry
 * stray scalars. A provenance list is a list of source names; anything else in
 * it is noise that would otherwise be displayed to the reader as a source.
 */
function sourceNames(value) {
  return strList(Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [], { max: 12, maxEach: 40 });
}

function authors(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of value) {
    const name = text(typeof entry === 'string' ? entry : entry && entry.name, 200);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      orcid: text(entry && entry.orcid, 200),
      affiliation: text(entry && entry.affiliation, 300)
    });
    if (out.length >= MAX_AUTHORS) break;
  }
  return out;
}

/** A record's authors as one line, which is the shape `books.author` uses. */
function authorLine(list) {
  return list.length ? list.map((a) => a.name).join(', ') : null;
}

/**
 * Fold a string to a comparison key: accents stripped, punctuation dropped,
 * whitespace collapsed, lowercase. Used only to decide whether two spellings
 * are the same claim, never to display anything.
 */
function fold(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Token-overlap similarity in [0, 1]; order-insensitive, punctuation-blind. */
function similarity(a, b) {
  const left = new Set(fold(a).split(' ').filter(Boolean));
  const right = new Set(fold(b).split(' ').filter(Boolean));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / Math.max(left.size, right.size);
}

/** A stable identity for "this is the same publication", where one exists. */
function identityKeys(record) {
  const keys = [];
  if (record.doi) keys.push(`doi:${record.doi.toLowerCase()}`);
  if (record.isbn13) keys.push(`isbn13:${record.isbn13}`);
  if (record.isbn10) keys.push(`isbn10:${record.isbn10}`);
  if (record.arxivId) keys.push(`arxiv:${record.arxivId.toLowerCase()}`);
  return keys;
}

/**
 * Turn one Quelle payload into a PublicationRecord.
 *
 * `payload` may be a Source (with `x_vcoeur`) or a CSL-JSON item; `form`
 * says which. A record with no title is refused: every downstream surface
 * (library row, citation, BibTeX) needs one, and Quelle guarantees the field,
 * so an empty title means the payload is not what we think it is.
 */
function normalizeSource(payload, { query = null, retrievedAt = null, cached = false, stale = false, form = 'source' } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    const err = new Error('Quelle returned a payload that is not a publication.');
    err.code = 'parse';
    throw err;
  }

  if (form === 'csl') {
    return normalizeCsl(payload, { query, retrievedAt, cached, stale });
  }

  const title = text(payload.title, MAX_SHORT);
  if (!title) {
    const err = new Error('Quelle returned a publication with no title.');
    err.code = 'parse';
    throw err;
  }

  const authorList = authors(payload.authors);
  const kind = KINDS.includes(payload.kind) ? payload.kind : null;
  const record = {
    title,
    authors: authorList,
    authorLine: authorLine(authorList),
    year: intOrNull(payload.year, { min: 1, max: 2200 }),
    venue: text(payload.venue),
    publisher: text(payload.publisher),
    doi: normalizeDoi(payload.doi),
    arxivId: text(payload.arxiv_id, 64),
    openalexId: text(payload.openalex_id, 200),
    semanticScholarId: text(payload.semantic_scholar_id, 200),
    isbn10: normalizeIsbn(payload.isbn_10, 10),
    isbn13: normalizeIsbn(payload.isbn_13, 13),
    edition: text(payload.edition, 80),
    pageCount: intOrNull(payload.page_count, { min: 1, max: 200000 }),
    kind,
    subjects: strList(payload.subjects),
    abstract: text(payload.abstract, MAX_TEXT),
    citationCount: intOrNull(payload.citation_count, { min: 0 }),
    isOpenAccess: boolOrNull(payload.is_open_access),
    pdfUrl: text(payload.pdf_url, 2048),
    localPdfPath: text(payload.local_pdf_path, 4096),
    sourceUrl: text(payload.source_url, 2048),
    topics: strList(payload.topics),
    journalVolume: text(payload.journal_volume, 40),
    journalIssue: text(payload.journal_issue, 40),
    pageRange: text(payload.page_range, 80),
    chain: sourceNames(payload.resolved_from_chain),
    citationKey: text(payload.citation_key, 80),
    citekey: text(payload.x_vcoeur && payload.x_vcoeur.citekey, 80),
    vaultKind: text(payload.x_vcoeur && payload.x_vcoeur.vault_kind, 40),
    query: query ? { type: query.type, value: query.value } : null,
    retrievedAt: retrievedAt || new Date().toISOString(),
    cached: Boolean(cached),
    stale: Boolean(stale),
    form: 'source'
  };

  // A citation key is how BibTeX refers to the record; Quelle always mints one,
  // but a stored record must never depend on it existing to be usable.
  if (!record.citekey) record.citekey = record.citationKey || null;

  record.fieldStatus = fieldStatus(record.kind, record);
  // A source answering "this is not open access" is an answer about the copy,
  // not a gap: the field is recorded as unavailable even though `pdf_url` is not
  // one of the fields an article is normally expected to carry. Without this the
  // UI would render a considered "no" as "nobody checked", which is the one
  // distinction this layer exists to keep.
  if (record.isOpenAccess === false || record.isOpenAccess === true) {
    record.fieldStatus.pdf_url = record.pdfUrl ? FIELD_STATUS.PRESENT : FIELD_STATUS.UNAVAILABLE;
  }
  record.identity = identityKeys(record);
  record.provenance = provenanceFor(record);
  return record;
}

/** A CSL-JSON item carries less; map what exists and leave the rest unchecked. */
function normalizeCsl(item, { query, retrievedAt, cached, stale }) {
  const title = text(item.title, MAX_SHORT);
  if (!title) {
    const err = new Error('Quelle returned a citation item with no title.');
    err.code = 'parse';
    throw err;
  }
  const authorList = authors((Array.isArray(item.author) ? item.author : []).map((a) => ({
    // CSL stores `family`/`given` separately; the library and every citation
    // surface read a display name, so it is assembled given-first.
    name: [a && a.given, a && a.family].filter(Boolean).join(' ') || (a && a.literal) || ''
  })));
  const issued = item.issued && Array.isArray(item.issued['date-parts']) ? item.issued['date-parts'][0] : null;
  const record = {
    title,
    authors: authorList,
    authorLine: authorLine(authorList),
    year: issued && issued.length ? intOrNull(issued[0], { min: 1, max: 2200 }) : null,
    venue: text(item['container-title']),
    publisher: text(item.publisher),
    doi: normalizeDoi(item.DOI),
    arxivId: null,
    isbn10: null,
    isbn13: normalizeIsbn(item.ISBN, 13) || normalizeIsbn(item.ISBN, 10),
    kind: cslKind(item.type),
    subjects: strList(item.subject),
    abstract: text(item.abstract, MAX_TEXT),
    pdfUrl: text(item.URL, 2048),
    sourceUrl: text(item.URL, 2048),
    journalVolume: text(item.volume, 40),
    journalIssue: text(item.issue, 40),
    pageRange: text(item.page, 80),
    chain: [],
    citationKey: text(item.id, 80),
    citekey: text(item.id, 80),
    vaultKind: null,
    query: query ? { type: query.type, value: query.value } : null,
    retrievedAt: retrievedAt || new Date().toISOString(),
    cached: Boolean(cached),
    stale: Boolean(stale),
    form: 'csl'
  };
  record.fieldStatus = fieldStatus(record.kind, record);
  record.identity = identityKeys(record);
  record.provenance = {
    // A CSL item is a rendering, not a source chain: say exactly that.
    attribution: 'source-level',
    sources: [],
    note: 'CSL-JSON export from Quelle; per-field source attribution is not part of the CSL item.'
  };
  return record;
}

function cslKind(type) {
  const value = String(type || '');
  if (value === 'book') return 'book';
  if (value === 'chapter') return 'book-chapter';
  if (value === 'article-journal' || value === 'article-magazine' || value === 'paper-conference') return 'article';
  if (value === 'article') return 'preprint';
  if (value === 'webpage') return 'web';
  if (value === 'motion_picture') return 'media';
  return null;
}

function normalizeDoi(value) {
  const raw = text(value, 300);
  if (!raw) return null;
  const cleaned = raw
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
    .toLowerCase();
  // A DOI becomes an identity key and an outbound link, so a value that is not
  // shaped like one is dropped rather than stored and matched on. The prefix
  // rule is the registrant pattern; everything after the slash is opaque.
  return /^10\.\d{4,9}\/\S+$/.test(cleaned) ? cleaned : null;
}

function normalizeIsbn(value, length) {
  const digits = String(value == null ? '' : value).toUpperCase().replace(/[^0-9X]/g, '');
  return digits.length === length ? digits : null;
}

/**
 * Source-level provenance.
 *
 * Flipbook reports the chain Quelle reports and nothing finer, because Quelle
 * 0.10.0 does not expose per-field attribution. Keeping the note next to the
 * data means a future UI cannot accidentally imply more.
 */
function provenanceFor(record) {
  const sources = Array.isArray(record.chain) ? record.chain.slice() : [];
  return {
    attribution: 'source-level',
    sources,
    note: sources.length > 1
      ? `Merged by Quelle from ${sources.join(' → ')}; Quelle reports the chain, not which source set each field.`
      : sources.length === 1
        ? `Resolved from ${sources[0]}.`
        : 'Quelle reported no source chain for this record.'
  };
}

// ---------------------------------------------------------------- conflicts --

const CONFLICT_FIELDS = [
  { key: 'title', label: 'Title', compare: (a, b) => similarity(a, b) >= 0.6 },
  { key: 'author', label: 'Authors', compare: (a, b) => authorsOverlap(a, b) },
  { key: 'year', label: 'Year', compare: (a, b) => String(a).slice(0, 4) === String(b).slice(0, 4) },
  { key: 'publisher', label: 'Publisher', compare: (a, b) => similarity(a, b) >= 0.5 },
  { key: 'venue', label: 'Venue', compare: (a, b) => similarity(a, b) >= 0.5 }
];

function authorsOverlap(a, b) {
  const left = String(a || '').split(/[,;]/).map(fold).filter(Boolean);
  const right = String(b || '').split(/[,;]/).map(fold).filter(Boolean);
  if (!left.length || !right.length) return true;
  let shared = 0;
  for (const name of left) {
    if (right.some((other) => similarity(name, other) >= 0.5)) shared += 1;
  }
  return shared > 0;
}

/**
 * Compare a resolved record with what the library already holds for that book.
 *
 * Only fields both sides actually have can conflict: a missing value is a gap,
 * not a disagreement. The caller decides what to do — this function never
 * writes.
 */
function detectConflicts(existing, record) {
  const conflicts = [];
  if (!existing || !record) return conflicts;
  const pairs = [
    { key: 'title', existing: existing.title, incoming: record.title },
    { key: 'author', existing: existing.author, incoming: record.authorLine },
    { key: 'year', existing: existing.published_at ? String(existing.published_at).slice(0, 4) : null, incoming: record.year ? String(record.year) : null },
    { key: 'publisher', existing: existing.publisher, incoming: record.publisher },
    { key: 'venue', existing: existing.genre || existing.subject, incoming: record.venue }
  ];
  for (const pair of pairs) {
    const spec = CONFLICT_FIELDS.find((c) => c.key === pair.key);
    if (!spec) continue;
    if (!filled(pair.existing) || !filled(pair.incoming)) continue;
    if (spec.compare(pair.existing, pair.incoming)) continue;
    conflicts.push({
      field: pair.key,
      label: spec.label,
      existing: String(pair.existing),
      incoming: String(pair.incoming),
      // The reader decides; the app never quietly prefers one side.
      resolution: 'unresolved'
    });
  }
  return conflicts;
}

// -------------------------------------------------------------------- merge --

/**
 * The book columns a record can improve.
 *
 * Only the columns the library already means are written: title, author,
 * publisher, publication date and the description blurb. Scholarly fields
 * (venue, citation count, subjects, identifiers) live in `publication_meta`
 * instead of being forced into columns with a different meaning.
 *
 * `fill` never overwrites a value the library already has: a curated title or a
 * hand-corrected author outranks an automated match. `overwrite` is only used
 * when the reader asks for a refresh, and even then a field the sources could
 * not supply leaves the stored value alone. `page_count` is never taken from
 * metadata: the PDF itself is the authority on how many pages it has.
 */
function bookPatch(record, { existing = null, mode = 'fill' } = {}) {
  const patch = {};
  const current = existing || {};
  const propose = (key, column, value) => {
    if (!filled(value)) return;
    const existingValue = current[column];
    if (mode !== 'overwrite' && filled(existingValue)) return;
    patch[key] = value;
  };

  propose('title', 'title', record.title);
  propose('author', 'author', record.authorLine);
  propose('publishedAt', 'published_at', record.year ? `${record.year}-01-01` : null);
  propose('publisher', 'publisher', record.publisher);
  propose('description', 'description', record.abstract);
  return patch;
}

module.exports = {
  normalizeSource,
  normalizeCsl,
  normalizeDoi,
  normalizeIsbn,
  detectConflicts,
  bookPatch,
  identityKeys,
  similarity,
  fold,
  text,
  authors,
  authorLine,
  RECORD_FIELDS
};
