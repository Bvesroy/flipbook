const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { createCloudRepo } = require('./cloud/repo');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  author TEXT,
  path TEXT NOT NULL,
  cover_path TEXT,
  page_count INTEGER,
  size_bytes INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  modified_at TEXT DEFAULT (datetime('now')),
  last_opened_at TEXT,
  last_page INTEGER,
  folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
  format TEXT NOT NULL DEFAULT 'pdf',
  paginated_path TEXT,
  paginated_at TEXT,
  series_index REAL,
  publisher TEXT,
  published_at TEXT,
  description TEXT,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  shelf TEXT,
  genre TEXT,
  source TEXT NOT NULL DEFAULT 'local',
  remote_url TEXT,
  remote_id TEXT,
  remote_provider TEXT,
  remote_etag TEXT,
  origin TEXT NOT NULL DEFAULT 'local',
  storage_status TEXT NOT NULL DEFAULT 'unknown',
  storage_checked_at TEXT,
  offline_copy_path TEXT,
  offline_copy_at TEXT,
  offline_copy_bytes INTEGER,
  offline_validator TEXT,
  offline_state TEXT NOT NULL DEFAULT 'none',
  offline_error TEXT,
  subject TEXT,
  category TEXT,
  subcategory TEXT,
  sub_subcategory TEXT
);
CREATE TABLE IF NOT EXISTS book_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  size_bytes INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (book_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_assets_book ON book_assets(book_id);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'collection',
  path TEXT,
  bookmark TEXT,
  provider TEXT,
  remote_id TEXT,
  added_at TEXT,
  last_opened_at TEXT
);
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT DEFAULT 'slate',
  icon TEXT DEFAULT 'tag'
);
CREATE TABLE IF NOT EXISTS book_tags (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, tag_id)
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
  color TEXT,
  icon TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_user_created INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'user',
  run_id INTEGER,
  agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
CREATE INDEX IF NOT EXISTS idx_categories_source ON categories(source);
-- One row per AI organization run. The categories it created point back here
-- through categories.run_id, so Archives can say who made a folder and when
-- instead of guessing from a name or a timestamp.
CREATE TABLE IF NOT EXISTS organize_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  agent_id TEXT,
  agent_name TEXT,
  mode TEXT NOT NULL DEFAULT 'manual',
  scope TEXT NOT NULL DEFAULT 'all',
  status TEXT NOT NULL DEFAULT 'completed',
  categories_created INTEGER NOT NULL DEFAULT 0,
  documents_assigned INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  fallback_used INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  started_at TEXT,
  finished_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS book_categories (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (book_id, category_id)
);
CREATE INDEX IF NOT EXISTS idx_book_categories_book ON book_categories(book_id);
CREATE INDEX IF NOT EXISTS idx_book_categories_category ON book_categories(category_id);
CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_book_page ON bookmarks(book_id, page);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  type TEXT NOT NULL,
  data_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS reading_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  session_started_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS library_state (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS book_page_texts (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (book_id, page)
);
CREATE INDEX IF NOT EXISTS idx_page_texts_book ON book_page_texts(book_id);

CREATE TABLE IF NOT EXISTS paper_meta (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  arxiv_id TEXT NOT NULL,
  version INTEGER,
  abs_url TEXT,
  pdf_url TEXT,
  primary_category TEXT,
  categories TEXT,
  abstract TEXT,
  journal_ref TEXT,
  doi TEXT,
  comment TEXT,
  license TEXT,
  published TEXT,
  updated TEXT,
  versions TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_paper_meta_arxiv ON paper_meta(arxiv_id);
CREATE INDEX IF NOT EXISTS idx_paper_meta_category ON paper_meta(primary_category);
CREATE TABLE IF NOT EXISTS research_cache (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_cache_expiry ON research_cache(expires_at);

-- ---------------------------------------------------------------------------
-- Research Discovery (main/research/).
--
-- A discovered paper is *not* a library book. 'books' is what the reader owns
-- and can open; 'research_papers' is the catalogue of things the discovery
-- engine has seen, including papers that were never downloaded. That split is
-- what lets a recommendation be saved, dismissed or re-ranked without touching
-- the library, and it is why a paper can be recommended long before (or
-- instead of) being imported.
--
-- One row per *paper*, not per source. The same work found on arXiv, OpenAlex
-- and Crossref is one record with several source rows, so a citation count and
-- an abstract never disagree with themselves. 'canonical_key' is the identity
-- the deduplicator produced (see main/research/dedupe.js).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS research_papers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_key TEXT NOT NULL UNIQUE,
  doi TEXT,
  arxiv_id TEXT,
  pmid TEXT,
  openalex_id TEXT,
  semantic_scholar_id TEXT,
  title TEXT NOT NULL DEFAULT '',
  title_norm TEXT NOT NULL DEFAULT '',
  authors TEXT NOT NULL DEFAULT '[]',
  abstract TEXT,
  year INTEGER,
  published TEXT,
  venue TEXT,
  publisher TEXT,
  kind TEXT,
  domains TEXT NOT NULL DEFAULT '[]',
  keywords TEXT NOT NULL DEFAULT '[]',
  concepts TEXT NOT NULL DEFAULT '[]',
  methodology TEXT,
  problems TEXT NOT NULL DEFAULT '[]',
  references_json TEXT NOT NULL DEFAULT '[]',
  citation_count INTEGER,
  influential_citation_count INTEGER,
  reference_count INTEGER,
  is_open_access INTEGER NOT NULL DEFAULT 0,
  pdf_url TEXT,
  landing_url TEXT,
  license TEXT,
  version TEXT,
  embedding TEXT,
  embedding_model TEXT,
  embedding_at TEXT,
  sources TEXT NOT NULL DEFAULT '[]',
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_papers_doi ON research_papers(doi) WHERE doi IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_research_papers_arxiv ON research_papers(arxiv_id) WHERE arxiv_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_research_papers_title ON research_papers(title_norm);
CREATE INDEX IF NOT EXISTS idx_research_papers_year ON research_papers(year);

CREATE TABLE IF NOT EXISTS research_paper_sources (
  paper_id TEXT NOT NULL REFERENCES research_papers(canonical_key) ON DELETE CASCADE ON UPDATE CASCADE,
  source_id TEXT NOT NULL,
  external_id TEXT,
  url TEXT,
  is_open_access INTEGER,
  pdf_url TEXT,
  version TEXT,
  retrieved_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (paper_id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_research_paper_sources_source ON research_paper_sources(source_id);

-- Graph edges. 'kind' is the *claim* and it is never blurred: a citation edge
-- and a semantic-similarity edge are different rows with different evidence, so
-- the UI can draw one solid and one dashed instead of implying a citation that
-- does not exist.
CREATE TABLE IF NOT EXISTS research_edges (
  from_key TEXT NOT NULL,
  to_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  strength REAL NOT NULL DEFAULT 0,
  evidence TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (from_key, to_key, kind)
);
CREATE INDEX IF NOT EXISTS idx_research_edges_to ON research_edges(to_key);
CREATE INDEX IF NOT EXISTS idx_research_edges_from ON research_edges(from_key);

-- The reading queue. Keyed by canonical_key so a paper can be queued straight
-- from a recommendation, before it has ever been persisted to research_papers.
CREATE TABLE IF NOT EXISTS research_queue (
  canonical_key TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'to-read',
  priority INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  snapshot TEXT NOT NULL DEFAULT '{}',
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_queue_status ON research_queue(status, priority DESC);

-- Declared and learned research interests. 'weight' is what the profile manager
-- adds to on every opened paper; 'origin' keeps a manual interest from being
-- eroded by decay.
CREATE TABLE IF NOT EXISTS research_interests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL UNIQUE,
  weight REAL NOT NULL DEFAULT 1,
  origin TEXT NOT NULL DEFAULT 'explicit',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Signal log: what the reader opened, saved, dismissed or searched for. This is
-- the only place personalisation learns from, and it is local.
CREATE TABLE IF NOT EXISTS research_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  canonical_key TEXT,
  domain TEXT,
  query TEXT,
  payload TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_events_kind ON research_events(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_events_key ON research_events(canonical_key);

CREATE TABLE IF NOT EXISTS research_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT,
  reason TEXT,
  domain TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_notifications_status ON research_notifications(status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_notifications_unique ON research_notifications(canonical_key, kind);

CREATE TABLE IF NOT EXISTS research_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  anchor_key TEXT,
  depth TEXT,
  status TEXT DEFAULT 'running',
  profile TEXT,
  payload TEXT,
  dedupe_keys TEXT,
  papers_count INTEGER DEFAULT 0,
  sources_count INTEGER DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_research_sessions_book ON research_sessions(book_id, created_at DESC);
-- Bibliographic metadata resolved by the Quelle integration (main/quelle/).
-- Kept apart from paper_meta, which is arXiv's own record with its own
-- required fields: a book from an ISBN has no arXiv id, and a paper resolved by
-- DOI has none. One row per book: the reader's document id never
-- changes when metadata is added.
CREATE TABLE IF NOT EXISTS publication_meta (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'quelle',
  kind TEXT,
  doi TEXT,
  arxiv_id TEXT,
  isbn_10 TEXT,
  isbn_13 TEXT,
  openalex_id TEXT,
  semantic_scholar_id TEXT,
  venue TEXT,
  publisher TEXT,
  year INTEGER,
  edition TEXT,
  page_count INTEGER,
  abstract TEXT,
  subjects TEXT,
  topics TEXT,
  citation_count INTEGER,
  is_open_access INTEGER,
  pdf_url TEXT,
  source_url TEXT,
  local_pdf_path TEXT,
  journal_volume TEXT,
  journal_issue TEXT,
  page_range TEXT,
  chain TEXT,
  citekey TEXT,
  citation_key TEXT,
  csl TEXT,
  field_status TEXT,
  provenance TEXT,
  conflicts TEXT,
  query_type TEXT,
  query_value TEXT,
  retrieved_at TEXT,
  resolved_at TEXT,
  stale INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_publication_meta_doi ON publication_meta(doi);
CREATE INDEX IF NOT EXISTS idx_publication_meta_isbn13 ON publication_meta(isbn_13);
CREATE INDEX IF NOT EXISTS idx_publication_meta_arxiv ON publication_meta(arxiv_id);
CREATE INDEX IF NOT EXISTS idx_publication_meta_citekey ON publication_meta(citekey);

-- Anna's Archive. A downloaded acquisition is a normal library book plus one row
-- of provenance here; a reference-only save keeps a row with book_id NULL, so a
-- wishlist entry never becomes a library book that cannot be opened. The account
-- secret key is deliberately absent from this schema: it lives in the macOS
-- Keychain and never enters a database file.
CREATE TABLE IF NOT EXISTS annas_saved (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER UNIQUE REFERENCES books(id) ON DELETE CASCADE,
  md5 TEXT NOT NULL,
  title TEXT,
  author TEXT,
  format TEXT,
  cover_url TEXT,
  source_url TEXT,
  downloads INTEGER,
  size_bytes INTEGER,
  year INTEGER,
  language TEXT,
  content_type TEXT,
  publisher TEXT,
  isbn TEXT,
  metadata TEXT,
  saved_kind TEXT NOT NULL DEFAULT 'reference',
  mirror TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_annas_saved_md5 ON annas_saved(md5);
CREATE INDEX IF NOT EXISTS idx_annas_saved_kind ON annas_saved(saved_kind);

CREATE TABLE IF NOT EXISTS annas_search_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query TEXT NOT NULL,
  filters TEXT,
  result_count INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_annas_history_query ON annas_search_history(query COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_annas_history_created ON annas_search_history(created_at DESC);

CREATE TABLE IF NOT EXISTS annas_downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  md5 TEXT NOT NULL,
  book_id INTEGER,
  format TEXT,
  file_path TEXT,
  bytes INTEGER,
  state TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  title TEXT,
  author TEXT,
  source_url TEXT,
  mirror TEXT,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_annas_downloads_md5 ON annas_downloads(md5, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_annas_downloads_started ON annas_downloads(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_annas_downloads_state ON annas_downloads(state);

-- One row per PDF the finder actually fetched. It is the provenance record: which
-- provider answered, through which method, from which URL, at which checksum. The
-- unique (book_id, sha256) pair is what makes "this exact file is already in the
-- library" a database fact instead of a title comparison, and the doi/arxiv/pmcid
-- columns are what let a second book for the same paper find the first one.
CREATE TABLE IF NOT EXISTS finder_downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  doi TEXT,
  arxiv_id TEXT,
  pmcid TEXT,
  provider TEXT,
  source_label TEXT,
  method TEXT,
  pdf_url TEXT,
  final_url TEXT,
  file_path TEXT,
  bytes INTEGER,
  sha256 TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  error TEXT,
  batch_id TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (book_id, sha256)
);
CREATE INDEX IF NOT EXISTS idx_finder_downloads_book ON finder_downloads(book_id);
CREATE INDEX IF NOT EXISTS idx_finder_downloads_sha ON finder_downloads(sha256);
CREATE INDEX IF NOT EXISTS idx_finder_downloads_doi ON finder_downloads(doi);
CREATE INDEX IF NOT EXISTS idx_finder_downloads_state ON finder_downloads(state);
CREATE TABLE IF NOT EXISTS search_index_status (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,  indexed_at TEXT,
  page_count_indexed INTEGER DEFAULT 0,
  file_mtime REAL,
  file_size INTEGER,
  status TEXT DEFAULT 'pending',
  error TEXT
);

CREATE VIRTUAL TABLE IF NOT EXISTS book_search_fts USING fts5(
  book_id UNINDEXED,
  title,
  filename,
  author,
  tags,
  category,
  subcategory,
  sub_subcategory,
  category_path,
  subject,
  description,
  publisher,
  genre,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE IF NOT EXISTS book_page_texts_fts USING fts5(
  book_id UNINDEXED,
  page UNINDEXED,
  text,
  tokenize='unicode61 remove_diacritics 2'
);
CREATE INDEX IF NOT EXISTS idx_books_folder ON books(folder_id);
CREATE INDEX IF NOT EXISTS idx_books_recent ON books(last_opened_at);
CREATE INDEX IF NOT EXISTS idx_history_book ON reading_history(book_id, recorded_at DESC);

-- Browsing and the home screen sort on these columns, and every sort would
-- otherwise be a full table scan plus a temp b-tree. The NOCASE index is the
-- one the title ordering actually uses.
CREATE INDEX IF NOT EXISTS idx_books_title_nocase ON books(title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_books_favorite_title ON books(is_favorite, title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_books_shelf ON books(shelf, title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_books_created_at ON books(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_books_modified_at ON books(modified_at DESC);
CREATE INDEX IF NOT EXISTS idx_books_author_nocase ON books(author COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_books_format ON books(format);
CREATE INDEX IF NOT EXISTS idx_books_origin ON books(origin);
CREATE INDEX IF NOT EXISTS idx_books_offline_state ON books(offline_state);

-- Per-book joins used by the inspector and by tag/category browsing.
CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags(tag_id, book_id);
CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_annotations_book ON annotations(book_id);
CREATE INDEX IF NOT EXISTS idx_reading_history_recorded ON reading_history(recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id);
CREATE INDEX IF NOT EXISTS idx_folders_kind_path ON folders(kind, path);
`;

// The shelves a reader can put a book on by hand. `favourites` is not one of
// them: it is the older `is_favorite` flag, which the sidebar already owns.
const SHELF_MARKS = Object.freeze(['to-read', 'reading', 'finished', 'read']);

const COLUMN_MAP = {
  title: 'title',
  author: 'author',
  path: 'path',
  cover_path: 'cover_path',
  coverPath: 'cover_path',
  page_count: 'page_count',
  pageCount: 'page_count',
  size_bytes: 'size_bytes',
  sizeBytes: 'size_bytes',
  last_opened_at: 'last_opened_at',
  last_page: 'last_page',
  folder_id: 'folder_id',
  folderId: 'folder_id',
  format: 'format',
  paginatedPath: 'paginated_path',
  paginatedAt: 'paginated_at',
  seriesIndex: 'series_index',
  isFavorite: 'is_favorite',
  shelf: 'shelf',
  source: 'source',
  remoteUrl: 'remote_url',
  remoteId: 'remote_id',
  remoteProvider: 'remote_provider',
  remoteEtag: 'remote_etag',
  publisher: 'publisher',
  publishedAt: 'published_at',
  description: 'description',
  genre: 'genre',
  subject: 'subject',
  category: 'category',
  subcategory: 'subcategory',
  sub_subcategory: 'sub_subcategory',
  subSubcategory: 'sub_subcategory',
  origin: 'origin',
  storageStatus: 'storage_status',
  storageCheckedAt: 'storage_checked_at',
  offlineCopyPath: 'offline_copy_path',
  offlineCopyAt: 'offline_copy_at',
  offlineCopyBytes: 'offline_copy_bytes',
  offlineValidator: 'offline_validator',
  offlineState: 'offline_state',
  cloudItemId: 'cloud_item_id',
  cloudAccountId: 'cloud_account_id',
  cloudAutoTitle: 'cloud_auto_title',
  cloud_item_id: 'cloud_item_id',
  cloud_account_id: 'cloud_account_id',
  modified_at: 'modified_at',
  modifiedAt: 'modified_at',
  // Why the last offline download stopped (network, disk, integrity). Additive
  // to the storage contract: it is what lets a failed download still read as
  // "Download failed" after a restart, instead of silently reverting.
  offlineError: 'offline_error'
};

const SORTS = {
  title: 'ORDER BY title COLLATE NOCASE ASC',
  created_at: 'ORDER BY created_at DESC',
  size_bytes: 'ORDER BY size_bytes DESC',
  last_opened_at: "ORDER BY (last_opened_at IS NULL), last_opened_at DESC, title COLLATE NOCASE ASC",
  modified_at: "ORDER BY (modified_at IS NULL), modified_at DESC, created_at DESC",
  author: "ORDER BY (author IS NULL OR author = ''), author COLLATE NOCASE ASC, title COLLATE NOCASE ASC",
  format: "ORDER BY format COLLATE NOCASE ASC, title COLLATE NOCASE ASC",
  page_count: 'ORDER BY page_count DESC'
};

/**
 * Prepared-statement reuse.
 *
 * `db.prepare()` compiles SQL every call. Browsing re-issues a handful of
 * shapes (one per sort), so a tiny cache keyed by SQL text removes that work
 * without changing any query. It is bounded because sort strings come from a
 * fixed switch, so in practice it holds fewer than twenty statements.
 */
const STATEMENT_CACHE_LIMIT = 64;

/**
 * `LIMIT`/`OFFSET` fragment for list queries.
 *
 * Only integers from the caller are ever interpolated, and only when they are
 * positive, so the clause cannot carry SQL. A missing limit keeps the legacy
 * behaviour of returning every row.
 */
function limitSql(limit, offset) {
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 0;
  const skip = Number.isFinite(Number(offset)) && Number(offset) > 0 ? Math.floor(Number(offset)) : 0;
  if (!cap && !skip) return '';
  if (!cap) return `LIMIT -1 OFFSET ${skip}`;
  return skip ? `LIMIT ${cap} OFFSET ${skip}` : `LIMIT ${cap}`;
}

function getOrderBy(sort = 'created_at', order = null) {
  const isAsc = order != null
    ? String(order).toLowerCase() === 'asc'
    : (sort === 'title' || sort === 'name' || sort === 'author' || sort === 'format');
  const dir = isAsc ? 'ASC' : 'DESC';

  switch (sort) {
    case 'title':
    case 'name':
      return `ORDER BY title COLLATE NOCASE ${dir}`;
    case 'created_at':
    case 'date_added':
      return `ORDER BY created_at ${dir}`;
    case 'last_opened_at':
    case 'recent':
      return `ORDER BY (last_opened_at IS NULL), last_opened_at ${dir}, title COLLATE NOCASE ASC`;
    case 'modified_at':
    case 'modified':
      return `ORDER BY (modified_at IS NULL), modified_at ${dir}, created_at ${dir}`;
    case 'author':
      return `ORDER BY (author IS NULL OR author = ''), author COLLATE NOCASE ${dir}, title COLLATE NOCASE ASC`;
    case 'format':
    case 'file_type':
    case 'type':
      return `ORDER BY format COLLATE NOCASE ${dir}, title COLLATE NOCASE ASC`;
    case 'size_bytes':
    case 'size':
      return `ORDER BY size_bytes ${dir}`;
    case 'page_count':
    case 'length':
    case 'pages':
      return `ORDER BY page_count ${dir}`;
    default:
      if (SORTS[sort]) {
        if (order != null) return `ORDER BY ${sort} ${dir}`;
        return SORTS[sort];
      }
      return `ORDER BY created_at ${dir}`;
  }
}

/** JSON.parse that never throws: a corrupt column must not break a list. */
function safeJson(text, fallback = null) {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch (_) {
    return fallback;
  }
}

/** rows from `annas_saved` -> the shape the rest of the app uses. */
function mapAnnasSaved(row) {
  return {
    id: row.id == null ? null : Number(row.id),
    bookId: row.book_id == null ? null : Number(row.book_id),
    md5: row.md5,
    title: row.title || '',
    author: row.author || '',
    format: row.format || null,
    coverUrl: row.cover_url || null,
    sourceUrl: row.source_url || null,
    downloads: row.downloads == null ? null : Number(row.downloads),
    sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
    year: row.year == null ? null : Number(row.year),
    language: row.language || null,
    contentType: row.content_type || null,
    publisher: row.publisher || null,
    isbn: row.isbn || null,
    metadata: row.metadata ? safeJson(row.metadata) : null,
    savedKind: row.saved_kind || 'reference',
    mirror: row.mirror || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

/** The subset of a library row that an acquisition card displays. */
function mapAnnasBook(row) {
  return {
    id: row.book_id,
    title: row.book_title,
    author: row.book_author,
    path: row.book_path,
    format: row.book_format,
    lastPage: row.book_last_page == null ? null : Number(row.book_last_page),
    lastOpenedAt: row.book_last_opened_at || null,
    coverPath: row.book_cover_path || null,
    isFavorite: row.book_is_favorite ? 1 : 0,
    createdAt: row.book_created_at || null
  };
}

/** rows from `annas_downloads`. */
function mapAnnasDownload(row) {
  return {
    id: row.id,
    md5: row.md5,
    bookId: row.book_id == null ? null : Number(row.book_id),
    format: row.format || null,
    filePath: row.file_path || null,
    bytes: row.bytes == null ? null : Number(row.bytes),
    state: row.state || 'pending',
    error: row.error || null,
    title: row.title || '',
    author: row.author || '',
    sourceUrl: row.source_url || null,
    mirror: row.mirror || null,
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null
  };
}

/** `publication_meta` -> the record shape main/quelle/normalize.js produced. */
function mapPublicationMeta(row) {
  if (!row) return null;
  return {
    bookId: row.book_id,
    source: row.source || 'quelle',
    kind: row.kind || null,
    doi: row.doi || null,
    arxivId: row.arxiv_id || null,
    isbn10: row.isbn_10 || null,
    isbn13: row.isbn_13 || null,
    openalexId: row.openalex_id || null,
    semanticScholarId: row.semantic_scholar_id || null,
    venue: row.venue || null,
    publisher: row.publisher || null,
    year: row.year == null ? null : Number(row.year),
    edition: row.edition || null,
    pageCount: row.page_count == null ? null : Number(row.page_count),
    abstract: row.abstract || null,
    subjects: safeJson(row.subjects, []),
    topics: safeJson(row.topics, []),
    citationCount: row.citation_count == null ? null : Number(row.citation_count),
    isOpenAccess: row.is_open_access == null ? null : Boolean(row.is_open_access),
    pdfUrl: row.pdf_url || null,
    sourceUrl: row.source_url || null,
    localPdfPath: row.local_pdf_path || null,
    journalVolume: row.journal_volume || null,
    journalIssue: row.journal_issue || null,
    pageRange: row.page_range || null,
    chain: safeJson(row.chain, []),
    citekey: row.citekey || null,
    citationKey: row.citation_key || null,
    csl: safeJson(row.csl, null),
    fieldStatus: safeJson(row.field_status, {}),
    provenance: safeJson(row.provenance, null),
    conflicts: safeJson(row.conflicts, []),
    query: row.query_type ? { type: row.query_type, value: row.query_value || null } : null,
    retrievedAt: row.retrieved_at || null,
    resolvedAt: row.resolved_at || null,
    stale: Boolean(row.stale)
  };
}

function mapPaperMeta(row) {  let categories = [];
  let versions = [];
  try {
    categories = row.categories ? JSON.parse(row.categories) : [];
  } catch (_) {
    categories = String(row.categories || '').split(',').map((c) => c.trim()).filter(Boolean);
  }
  try {
    versions = row.versions ? JSON.parse(row.versions) : [];
  } catch (_) {
    versions = [];
  }
  return {
    bookId: row.book_id,
    arxivId: row.arxiv_id,
    version: row.version == null ? null : Number(row.version),
    absUrl: row.abs_url || (row.arxiv_id ? `https://arxiv.org/abs/${row.arxiv_id}` : ''),
    pdfUrl: row.pdf_url || (row.arxiv_id ? `https://arxiv.org/pdf/${row.arxiv_id}` : ''),
    primaryCategory: row.primary_category || '',
    categories: Array.isArray(categories) ? categories : [],
    abstract: row.abstract || '',
    journalRef: row.journal_ref || '',
    doi: row.doi || '',
    comment: row.comment || '',
    license: row.license || '',
    published: row.published || null,
    updated: row.updated || null,
    versions: Array.isArray(versions) ? versions : [],
    checkedAt: row.checked_at || null
  };
}

function migrate(db) {
  const hasBooks = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'books'").all().length > 0;
  if (!hasBooks) return;
  const cols = db.prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  const addIfMissing = (name, type) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE books ADD COLUMN ${name} ${type}`);
  };
  addIfMissing('author', 'TEXT');
  addIfMissing('cover_path', 'TEXT');
  addIfMissing('size_bytes', 'INTEGER');
  addIfMissing('modified_at', 'TEXT');
  addIfMissing('last_opened_at', 'TEXT');
  addIfMissing('last_page', 'INTEGER');
  addIfMissing('folder_id', 'INTEGER REFERENCES folders(id) ON DELETE SET NULL');
  addIfMissing('paginated_path', 'TEXT');
  addIfMissing('paginated_at', 'TEXT');
  addIfMissing('series_index', 'REAL');
  addIfMissing('publisher', 'TEXT');
  addIfMissing('published_at', 'TEXT');
  addIfMissing('description', 'TEXT');
  addIfMissing('genre', 'TEXT');
  addIfMissing('is_favorite', 'INTEGER NOT NULL DEFAULT 0');
  // Cloud-streamed books: `source` is 'local' or 'remote'. Remote rows keep a
  // share URL instead of a file on disk and are never materialised locally.
  addIfMissing('source', "TEXT NOT NULL DEFAULT 'local'");
  addIfMissing('remote_url', 'TEXT');
  addIfMissing('remote_id', 'TEXT');
  addIfMissing('remote_provider', 'TEXT');
  addIfMissing('remote_etag', 'TEXT');
  // Storage model (docs/flipbook-feature-contract.md): `origin` is where the
  // canonical bytes live; the offline_* columns describe a cached copy of a
  // remote book. Existing remote rows become origin='remote'; everything else
  // stays a managed local file.
  addIfMissing('origin', "TEXT NOT NULL DEFAULT 'local'");
  addIfMissing('storage_status', "TEXT NOT NULL DEFAULT 'unknown'");
  addIfMissing('storage_checked_at', 'TEXT');
  addIfMissing('offline_copy_path', 'TEXT');
  addIfMissing('offline_copy_at', 'TEXT');
  addIfMissing('offline_copy_bytes', 'INTEGER');
  addIfMissing('offline_validator', 'TEXT');
  addIfMissing('offline_state', "TEXT NOT NULL DEFAULT 'none'");
  addIfMissing('offline_error', 'TEXT');
  addIfMissing('subject', 'TEXT');
  addIfMissing('category', 'TEXT');
  addIfMissing('subcategory', 'TEXT');
  addIfMissing('sub_subcategory', 'TEXT');
  // Reader shelves: one manual mark per book, 'to-read' | 'reading' | 'finished'
  // ('' for none). Favourites keep their own flag, and a book that has been
  // opened also reads as reading whether or not it carries the mark, so the
  // column only ever adds a list a reader asked for.
  addIfMissing('shelf', 'TEXT');
  addIfMissing('format', "TEXT DEFAULT 'pdf'");
  db.exec("UPDATE books SET origin = 'remote' WHERE source = 'remote' AND origin != 'remote'");
  db.exec("UPDATE books SET modified_at = created_at WHERE modified_at IS NULL AND created_at IS NOT NULL");

  // Folders gained a real directory identity: kind, absolute path, the
  // security-scoped bookmark needed to reopen it across launches, and the
  // provider id for cloud folders. Rows created before this change are
  // collections (a named group of books) and keep behaving exactly as before,
  // because every new column stays null and `kind` defaults to 'collection'.
  const hasFolders = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'folders'").all().length > 0;
  if (hasFolders) {
    const fcols = db.prepare('PRAGMA table_info(folders)').all().map((c) => c.name);
    const addFolderIfMissing = (name, type) => {
      if (!fcols.includes(name)) db.exec(`ALTER TABLE folders ADD COLUMN ${name} ${type}`);
    };
    addFolderIfMissing('kind', "TEXT NOT NULL DEFAULT 'collection'");
    addFolderIfMissing('path', 'TEXT');
    addFolderIfMissing('bookmark', 'TEXT');
    addFolderIfMissing('provider', 'TEXT');
    addFolderIfMissing('remote_id', 'TEXT');
    addFolderIfMissing('added_at', 'TEXT');
    addFolderIfMissing('last_opened_at', 'TEXT');
  }

  const hasTags = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tags'").all().length > 0;
  if (hasTags) {
    const tcols = db.prepare('PRAGMA table_info(tags)').all().map((c) => c.name);
    const addTagIfMissing = (name, type) => {
      if (!tcols.includes(name)) db.exec(`ALTER TABLE tags ADD COLUMN ${name} ${type}`);
    };
    addTagIfMissing('color', "TEXT DEFAULT 'slate'");
    addTagIfMissing('icon', "TEXT DEFAULT 'tag'");
  }

  const hasCategories = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'categories'").all().length > 0;
  if (hasCategories) {
    // Provenance: who created a category, and which run created it. Rows that
    // predate this column are user categories unless they were already marked
    // machine-made through is_user_created.
    const ccols = db.prepare('PRAGMA table_info(categories)').all().map((c) => c.name);
    const addCategoryIfMissing = (name, type) => {
      if (!ccols.includes(name)) db.exec(`ALTER TABLE categories ADD COLUMN ${name} ${type}`);
    };
    addCategoryIfMissing('source', "TEXT NOT NULL DEFAULT 'user'");
    addCategoryIfMissing('run_id', 'INTEGER');
    addCategoryIfMissing('agent', 'TEXT');
    db.exec("UPDATE categories SET source = 'ai' WHERE is_user_created = 0 AND source = 'user'");
  }
  if (!hasCategories) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        parent_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
        color TEXT,
        icon TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        is_user_created INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL DEFAULT 'user',
        run_id INTEGER,
        agent TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);
      CREATE INDEX IF NOT EXISTS idx_categories_source ON categories(source);
      CREATE TABLE IF NOT EXISTS organize_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT,
        agent_id TEXT,
        agent_name TEXT,
        mode TEXT NOT NULL DEFAULT 'manual',
        scope TEXT NOT NULL DEFAULT 'all',
        status TEXT NOT NULL DEFAULT 'completed',
        categories_created INTEGER NOT NULL DEFAULT 0,
        documents_assigned INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        fallback_used INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        started_at TEXT,
        finished_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS book_categories (
        book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (book_id, category_id)
      );
      CREATE INDEX IF NOT EXISTS idx_book_categories_book ON book_categories(book_id);
      CREATE INDEX IF NOT EXISTS idx_book_categories_category ON book_categories(category_id);
    `);
  }

  const hasPageTexts = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'book_page_texts'").all().length > 0;
  if (!hasPageTexts) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS book_page_texts (
        book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        page INTEGER NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (book_id, page)
      );
      CREATE INDEX IF NOT EXISTS idx_page_texts_book ON book_page_texts(book_id);

      CREATE TABLE IF NOT EXISTS search_index_status (
        book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        indexed_at TEXT,
        page_count_indexed INTEGER DEFAULT 0,
        file_mtime REAL,
        file_size INTEGER,
        status TEXT DEFAULT 'pending',
        error TEXT
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS book_search_fts USING fts5(
        book_id UNINDEXED,
        title,
        filename,
        author,
        tags,
        category,
        subcategory,
        sub_subcategory,
        category_path,
        subject,
        description,
        publisher,
        genre,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS book_page_texts_fts USING fts5(
        book_id UNINDEXED,
        page UNINDEXED,
        text,
        tokenize='unicode61 remove_diacritics 2'
      );
    `);
  }

  // Deduplicate any legacy bookmarks that violate the unique (book_id, page) index
  const hasBookmarks = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bookmarks'").all().length > 0;
  if (hasBookmarks) {
    db.exec(`
      DELETE FROM bookmarks
      WHERE id NOT IN (
        SELECT MIN(id)
        FROM bookmarks
        GROUP BY book_id, page
      );
    `);
  }
}

function createStore(dbPath) {
  if (dbPath && dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // A page cache sized for browsing a large library, and a busy timeout so a
  // concurrent reader (a backup, a second window) never fails a write.
  db.pragma('cache_size = -16000');
  db.pragma('busy_timeout = 3000');
  db.pragma('synchronous = NORMAL');
  migrate(db);
  db.exec(SCHEMA);

  // Prepared-statement cache. Every query shape in this file is static SQL with
  // bound parameters, so the key is the SQL text itself.
  const statementCache = new Map();
  function prepareCached(sql) {
    const hit = statementCache.get(sql);
    if (hit) return hit;
    const stmt = db.prepare(sql);
    if (statementCache.size >= STATEMENT_CACHE_LIMIT) statementCache.clear();
    statementCache.set(sql, stmt);
    return stmt;
  }

  const insertBook = db.prepare(`
    INSERT INTO books (title, author, path, cover_path, page_count, size_bytes, folder_id, format, paginated_path, paginated_at, series_index)
    VALUES (@title, @author, @path, @coverPath, @pageCount, @sizeBytes, @folderId, @format, @paginatedPath, @paginatedAt, @seriesIndex)
  `);
  const selectBook = db.prepare('SELECT * FROM books WHERE id = ?');
  const deleteBook = db.prepare('DELETE FROM books WHERE id = ?');
  const insertFolder = db.prepare('INSERT INTO folders (name, parent_id) VALUES (?, ?)');
  const selectFolders = db.prepare("SELECT * FROM folders WHERE kind = 'collection' ORDER BY name COLLATE NOCASE ASC");
  const selectRecent = db.prepare(`
    SELECT * FROM books
    WHERE last_opened_at IS NOT NULL
    ORDER BY last_opened_at DESC
    LIMIT ?
  `);
  const updateProgress = db.prepare('UPDATE books SET last_opened_at = ?, last_page = ? WHERE id = ?');
  const insertBookmark = db.prepare('INSERT INTO bookmarks (book_id, page, label) VALUES (?, ?, ?)');
  const selectBookmarks = db.prepare('SELECT * FROM bookmarks WHERE book_id = ? ORDER BY page ASC, id ASC');
  const selectBookmarkByPage = db.prepare('SELECT * FROM bookmarks WHERE book_id = ? AND page = ? LIMIT 1');
  const deleteBookmark = db.prepare('DELETE FROM bookmarks WHERE id = ?');
  const deleteBookmarkByPage = db.prepare('DELETE FROM bookmarks WHERE book_id = ? AND page = ?');
  const insertNote = db.prepare('INSERT INTO notes (book_id, page, content) VALUES (?, ?, ?)');
  const selectNotes = db.prepare('SELECT * FROM notes WHERE book_id = ? ORDER BY created_at DESC, id DESC');
  const deleteNote = db.prepare('DELETE FROM notes WHERE id = ?');
  const selectTagByName = db.prepare('SELECT id FROM tags WHERE name = ?');
  const insertTag = db.prepare('INSERT INTO tags (name) VALUES (?)');
  const insertBookTag = db.prepare('INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)');
  const selectBookTags = db.prepare('SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ? ORDER BY t.name COLLATE NOCASE');
  const insertHistory = db.prepare('INSERT INTO reading_history (book_id, page, session_started_at) VALUES (?, ?, ?)');  const selectHistory = db.prepare(`
    SELECT * FROM reading_history
    WHERE book_id = ?
    ORDER BY recorded_at DESC, id DESC
    LIMIT ?
  `);
  const selectHistoryLatest = db.prepare(`
    SELECT * FROM reading_history WHERE book_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1
  `);

  // Collections reuse the existing folders table, so nothing in the shape of the
  // user's data changes: a collection is a named group of books, as before.
  const selectCollectionCounts = db.prepare(`
    SELECT folder_id, COUNT(*) AS count FROM books WHERE folder_id IS NOT NULL GROUP BY folder_id
  `);
  const selectInProgress = db.prepare(`
    SELECT * FROM books
    WHERE last_opened_at IS NOT NULL
      AND (last_page IS NULL OR page_count IS NULL OR last_page < page_count)
    ORDER BY last_opened_at DESC
    LIMIT ?
  `);
  const selectFavorites = db.prepare(`
    SELECT * FROM books WHERE is_favorite = 1 ORDER BY title COLLATE NOCASE ASC
  `);
  const selectAllBySort = db.prepare('SELECT * FROM books');

  const insertFullBookStmt = db.prepare(`
    INSERT INTO books (
      title, author, path, cover_path, page_count, size_bytes,
      created_at, modified_at, last_opened_at, last_page, folder_id, format,
      paginated_path, paginated_at, series_index, publisher,
      published_at, description, is_favorite, shelf, genre,
      subject, category, subcategory, sub_subcategory, source,
      remote_url, remote_id, remote_provider, remote_etag, origin,
      storage_status, storage_checked_at, offline_copy_path,
      offline_copy_at, offline_copy_bytes, offline_validator,
      offline_state, offline_error
    ) VALUES (
      @title, @author, @path, @cover_path, @page_count, @size_bytes,
      COALESCE(@created_at, datetime('now')), COALESCE(@modified_at, datetime('now')), @last_opened_at, @last_page, @folder_id, COALESCE(@format, 'pdf'),
      @paginated_path, @paginated_at, @series_index, @publisher,
      @published_at, @description, COALESCE(@is_favorite, 0), @shelf, @genre,
      @subject, @category, @subcategory, @sub_subcategory, COALESCE(@source, 'local'),
      @remote_url, @remote_id, @remote_provider, @remote_etag, COALESCE(@origin, 'local'),
      COALESCE(@storage_status, 'unknown'), @storage_checked_at, @offline_copy_path,
      @offline_copy_at, @offline_copy_bytes, @offline_validator,
      COALESCE(@offline_state, 'none'), @offline_error
    )
  `);

  const insertFolderFullStmt = db.prepare(`
    INSERT INTO folders (name, parent_id, kind, path, bookmark, provider, remote_id, added_at, last_opened_at)
    VALUES (@name, @parent_id, COALESCE(@kind, 'collection'), @path, @bookmark, @provider, @remote_id, COALESCE(@added_at, datetime('now')), @last_opened_at)
  `);

  const insertBookmarkExplicit = db.prepare(`
    INSERT OR IGNORE INTO bookmarks (book_id, page, label, created_at)
    VALUES (?, ?, ?, COALESCE(?, datetime('now')))
  `);

  const insertNoteExplicit = db.prepare(`
    INSERT INTO notes (book_id, page, content, created_at)
    VALUES (?, ?, ?, COALESCE(?, datetime('now')))
  `);

  const insertAnnotationExplicit = db.prepare(`
    INSERT INTO annotations (book_id, page, type, data_json, created_at)
    VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))
  `);

  const insertHistoryExplicit = db.prepare(`
    INSERT INTO reading_history (book_id, page, session_started_at, recorded_at)
    VALUES (?, ?, ?, COALESCE(?, datetime('now')))
  `);

  // arXiv metadata lives beside the library row rather than in a second library:
  // one book id covers grid, list, folders, tags, search, AI organization,
  // bookmarks, reading progress, backup and restore, because a paper *is* a book.
  const upsertPaperMetaStmt = db.prepare(`
    INSERT INTO paper_meta (book_id, arxiv_id, version, abs_url, pdf_url, primary_category, categories,
                            abstract, journal_ref, doi, comment, license, published, updated, versions, checked_at)
    VALUES (@book_id, @arxiv_id, @version, @abs_url, @pdf_url, @primary_category, @categories,
            @abstract, @journal_ref, @doi, @comment, @license, @published, @updated, @versions, @checked_at)
    ON CONFLICT(book_id) DO UPDATE SET
      arxiv_id = @arxiv_id, version = @version, abs_url = @abs_url, pdf_url = @pdf_url,
      primary_category = @primary_category, categories = @categories, abstract = @abstract,
      journal_ref = @journal_ref, doi = @doi, comment = @comment, license = @license,
      published = @published, updated = @updated, versions = @versions, checked_at = @checked_at
  `);
  const selectPaperMetaStmt = db.prepare('SELECT * FROM paper_meta WHERE book_id = ?');
  const selectPaperMetaByArxivStmt = db.prepare('SELECT * FROM paper_meta WHERE arxiv_id = ?');
  const deletePaperMetaStmt = db.prepare('DELETE FROM paper_meta WHERE book_id = ?');
  const selectResearchCacheStmt = db.prepare('SELECT key, payload, expires_at FROM research_cache WHERE key = ?');
  const upsertResearchCacheStmt = db.prepare(`
    INSERT INTO research_cache (key, payload, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at,
      created_at = datetime('now')
  `);
  const deleteExpiredResearchCacheStmt = db.prepare('DELETE FROM research_cache WHERE expires_at <= ?');

  // Finder provenance. Statements are prepared once, like the rest of the store.
  const upsertFinderDownloadStmt = db.prepare(`
    INSERT INTO finder_downloads (book_id, doi, arxiv_id, pmcid, provider, source_label, method,
                                  pdf_url, final_url, file_path, bytes, sha256, state, reason, error,
                                  batch_id, started_at, finished_at)
    VALUES (@book_id, @doi, @arxiv_id, @pmcid, @provider, @source_label, @method,
            @pdf_url, @final_url, @file_path, @bytes, @sha256, @state, @reason, @error,
            @batch_id, @started_at, COALESCE(@finished_at, datetime('now')))
    ON CONFLICT(book_id, sha256) DO UPDATE SET
      doi = COALESCE(excluded.doi, finder_downloads.doi),
      arxiv_id = COALESCE(excluded.arxiv_id, finder_downloads.arxiv_id),
      pmcid = COALESCE(excluded.pmcid, finder_downloads.pmcid),
      provider = COALESCE(excluded.provider, finder_downloads.provider),
      source_label = COALESCE(excluded.source_label, finder_downloads.source_label),
      method = COALESCE(excluded.method, finder_downloads.method),
      pdf_url = COALESCE(excluded.pdf_url, finder_downloads.pdf_url),
      final_url = COALESCE(excluded.final_url, finder_downloads.final_url),
      file_path = COALESCE(excluded.file_path, finder_downloads.file_path),
      bytes = COALESCE(excluded.bytes, finder_downloads.bytes),
      state = excluded.state,
      reason = excluded.reason,
      error = excluded.error,
      batch_id = COALESCE(excluded.batch_id, finder_downloads.batch_id),
      finished_at = COALESCE(excluded.finished_at, datetime('now'))
  `);
  const selectFinderByBookStmt = db.prepare('SELECT * FROM finder_downloads WHERE book_id = ? ORDER BY created_at DESC, id DESC');
  const selectFinderByShaStmt = db.prepare('SELECT * FROM finder_downloads WHERE sha256 = ? AND sha256 IS NOT NULL LIMIT 1');
  const selectFinderByIdStmt = db.prepare('SELECT * FROM finder_downloads WHERE id = ?');
  const selectFinderByDoiStmt = db.prepare('SELECT * FROM finder_downloads WHERE doi = ? AND state = \'ok\' ORDER BY created_at DESC LIMIT 1');
  const deleteFinderByBookStmt = db.prepare('DELETE FROM finder_downloads WHERE book_id = ?');

  const upsertPublicationMetaStmt = db.prepare(`
    INSERT INTO publication_meta (book_id, source, kind, doi, arxiv_id, isbn_10, isbn_13, openalex_id,
                                  semantic_scholar_id, venue, publisher, year, edition, page_count, abstract,
                                  subjects, topics, citation_count, is_open_access, pdf_url, source_url,
                                  local_pdf_path, journal_volume, journal_issue, page_range, chain, citekey,
                                  citation_key, csl, field_status, provenance, conflicts, query_type,
                                  query_value, retrieved_at, resolved_at, stale)
    VALUES (@book_id, @source, @kind, @doi, @arxiv_id, @isbn_10, @isbn_13, @openalex_id,
            @semantic_scholar_id, @venue, @publisher, @year, @edition, @page_count, @abstract,
            @subjects, @topics, @citation_count, @is_open_access, @pdf_url, @source_url,
            @local_pdf_path, @journal_volume, @journal_issue, @page_range, @chain, @citekey,
            @citation_key, @csl, @field_status, @provenance, @conflicts, @query_type,
            @query_value, @retrieved_at, @resolved_at, @stale)
    ON CONFLICT(book_id) DO UPDATE SET
      source = @source, kind = @kind, doi = @doi, arxiv_id = @arxiv_id, isbn_10 = @isbn_10,
      isbn_13 = @isbn_13, openalex_id = @openalex_id, semantic_scholar_id = @semantic_scholar_id,
      venue = @venue, publisher = @publisher, year = @year, edition = @edition,
      page_count = @page_count, abstract = @abstract, subjects = @subjects, topics = @topics,
      citation_count = @citation_count, is_open_access = @is_open_access, pdf_url = @pdf_url,
      source_url = @source_url, local_pdf_path = @local_pdf_path, journal_volume = @journal_volume,
      journal_issue = @journal_issue, page_range = @page_range, chain = @chain, citekey = @citekey,
      citation_key = @citation_key, csl = @csl, field_status = @field_status,
      provenance = @provenance, conflicts = @conflicts, query_type = @query_type,
      query_value = @query_value, retrieved_at = @retrieved_at, resolved_at = @resolved_at,
      stale = @stale
  `);
  const selectPublicationMetaStmt = db.prepare('SELECT * FROM publication_meta WHERE book_id = ?');
  const deletePublicationMetaStmt = db.prepare('DELETE FROM publication_meta WHERE book_id = ?');

  // ------------------------- Anna's Archive statements ---------------------
  const insertAnnasSavedStmt = db.prepare(`
    INSERT INTO annas_saved (book_id, md5, title, author, format, cover_url, source_url, downloads,
                             size_bytes, year, language, content_type, publisher, isbn, metadata,
                             saved_kind, mirror, updated_at)
    VALUES (@book_id, @md5, @title, @author, @format, @cover_url, @source_url, @downloads,
            @size_bytes, @year, @language, @content_type, @publisher, @isbn, @metadata,
            @saved_kind, @mirror, datetime('now'))
  `);
  const updateAnnasSavedStmt = db.prepare(`
    UPDATE annas_saved SET
      book_id = @book_id, md5 = @md5, title = @title, author = @author, format = @format,
      cover_url = @cover_url, source_url = @source_url, downloads = @downloads,
      size_bytes = @size_bytes, year = @year, language = @language, content_type = @content_type,
      publisher = @publisher, isbn = @isbn, metadata = @metadata, saved_kind = @saved_kind,
      mirror = @mirror, updated_at = datetime('now')
    WHERE id = @id
  `);
  const selectAnnasSavedByBookStmt = db.prepare('SELECT * FROM annas_saved WHERE book_id = ?');
  const selectAnnasSavedByMd5Stmt = db.prepare('SELECT * FROM annas_saved WHERE md5 = ?');
  const updateAnnasSavedKindStmt = db.prepare("UPDATE annas_saved SET saved_kind = ?, updated_at = datetime('now') WHERE book_id = ?");
  const deleteAnnasSavedStmt = db.prepare('DELETE FROM annas_saved WHERE md5 = ?');
  const deleteAnnasSavedByIdStmt = db.prepare('DELETE FROM annas_saved WHERE id = ?');
  const insertAnnasHistoryStmt = db.prepare('INSERT INTO annas_search_history (query, filters, result_count) VALUES (?, ?, ?)');
  const insertAnnasDownloadStmt = db.prepare(`
    INSERT INTO annas_downloads (md5, book_id, format, file_path, bytes, state, error, title, author, source_url, mirror, started_at, finished_at)
    VALUES (@md5, @book_id, @format, @file_path, @bytes, @state, @error, @title, @author, @source_url, @mirror, @started_at, @finished_at)
  `);

  const cloudRepo = createCloudRepo(db);
  cloudRepo.ensureSchema();

  const store = {
    _db: db,
    cloud: createCloudRepo(db),
    transaction(fn) {
      return db.transaction(fn);
    },
    getDb() {
      return db;
    },

    addBook({ title, author = null, path, coverPath = null, pageCount = null, sizeBytes = null, folderId = null, format = 'pdf', seriesIndex = null, paginatedPath = null, paginatedAt = null, subject = null, category = null, subcategory = null, sub_subcategory = null }) {
      const info = insertBook.run({ title, author, path, coverPath, pageCount, sizeBytes, folderId, format, paginatedPath, paginatedAt, seriesIndex });
      const id = Number(info.lastInsertRowid);
      if (subject || category || subcategory || sub_subcategory) {
        store.updateBook(id, { subject, category, subcategory, sub_subcategory });
      } else {
        store.indexBookMetadata(id);
      }
      return id;
    },

    /** Ids on one shelf, for callers that only need membership. */
    listShelfIds(shelf) {
      if (SHELF_MARKS.indexOf(shelf) < 0) return [];
      return prepareCached('SELECT id FROM books WHERE shelf = ? ORDER BY title COLLATE NOCASE ASC')
        .all(shelf)
        .map((row) => row.id);
    },

    listBooks({ folderId, sort, order, limit, offset } = {}) {
      const orderBy = getOrderBy(sort, order);
      const page = limitSql(limit, offset);
      const sql = folderId == null
        ? `SELECT * FROM books ${orderBy} ${page}`
        : `SELECT * FROM books WHERE folder_id = ? ${orderBy} ${page}`;
      const stmt = prepareCached(sql);
      return folderId == null ? stmt.all() : stmt.all(folderId);
    },

    getBook(id) {
      return selectBook.get(id);
    },

    updateBook(id, patch) {
      const cols = [];
      const params = {};
      for (const [key, value] of Object.entries(patch)) {
        const col = COLUMN_MAP[key];
        if (col) {
          cols.push(`${col} = @${col}`);
          params[col] = value;
        }
      }
      if (cols.length === 0) return selectBook.get(id);
      params.id = id;
      db.prepare(`UPDATE books SET ${cols.join(', ')} WHERE id = @id`).run(params);
      store.indexBookMetadata(id);
      return selectBook.get(id);
    },

    /** Flip the favorite flag and report the value it now holds. */
    toggleFavorite(id) {
      const row = selectBook.get(id);
      if (!row) return false;
      const next = row.is_favorite ? 0 : 1;
      db.prepare('UPDATE books SET is_favorite = ? WHERE id = ?').run(next, id);
      store.indexBookMetadata(id);
      return next === 1;
    },

    // ---------- reader shelves ----------
    // A shelf is a reader's own verdict, so it is the one piece of reading
    // state the app never derives. Anything outside SHELF_MARKS clears the
    // mark, which makes the same call serve "put it here" and "take it off".

    /** Put a book on a shelf, or take it off every shelf with `null`. */
    setShelf(id, shelf) {
      const value = SHELF_MARKS.indexOf(shelf) >= 0 ? shelf : null;
      const info = db.prepare('UPDATE books SET shelf = ? WHERE id = ?').run(value, id);
      return { id, shelf: value, changed: info.changes > 0 };
    },

    /** Every book on one shelf, title-ordered, optionally windowed in SQL. */
    listByShelf(shelf, { limit, offset } = {}) {
      if (SHELF_MARKS.indexOf(shelf) < 0) return [];
      return prepareCached(
        `SELECT * FROM books WHERE shelf = ? ORDER BY title COLLATE NOCASE ASC ${limitSql(limit, offset)}`
      ).all(shelf);
    },

    /** Shelf sizes without materialising the rows, for the chip bar. */
    shelfCounts() {
      const counts = { 'to-read': 0, reading: 0, finished: 0, read: 0 };
      const rows = prepareCached(
        'SELECT shelf, COUNT(*) AS n FROM books WHERE shelf IS NOT NULL GROUP BY shelf'
      ).all();
      for (const row of rows) {
        if (Object.prototype.hasOwnProperty.call(counts, row.shelf)) counts[row.shelf] = row.n;
      }
      return counts;
    },

    removeBook(id) {
      store.removeBookFromIndex(id);
      return deleteBook.run(id).changes > 0;
    },

    /**
     * Clear everything that hung off a book row.
     *
     * The foreign keys declare ON DELETE CASCADE, but a database file written
     * by an older build may predate them, and a stray bookmark or reading
     * session would then outlive its book. Removing the dependants explicitly
     * makes the promise independent of how the file was created.
     */
    forgetBookRelations(id) {
      const tables = ['book_tags', 'book_categories', 'bookmarks', 'notes', 'annotations', 'reading_history'];
      const run = db.transaction((bookId) => {
        for (const t of tables) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
      });
      run(id);
    },

    // ---------- small key/value store ----------
    // Used for facts about the library that are not about a single column, such
    // as where the offline copy of a streamed book was cached.
    setState(key, value) {
      if (value == null || value === '') {
        db.prepare('DELETE FROM library_state WHERE key = ?').run(String(key));
        return null;
      }
      db.prepare(
        'INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(String(key), String(value));
      return String(value);
    },

    getState(key) {
      const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(String(key));
      return row ? row.value : null;
    },

    /** Every key starting with a prefix, as a plain object. */
    statePrefix(prefix) {
      const rows = db.prepare("SELECT key, value FROM library_state WHERE key LIKE ? ESCAPE '\\'").all(
        String(prefix).replace(/[%_]/g, (m) => '\\' + m) + '%'
      );
      return Object.fromEntries(rows.map((r) => [r.key, r.value]));
    },

    // ------------------------- arXiv / research --------------------------

    /** Store or refresh the arXiv metadata attached to a library book. */
    upsertPaperMeta(bookId, meta = {}) {
      const params = {
        book_id: Number(bookId),
        arxiv_id: String(meta.arxivId || meta.arxiv_id || ''),
        version: meta.version == null ? null : Number(meta.version),
        abs_url: meta.absUrl || meta.abs_url || null,
        pdf_url: meta.pdfUrl || meta.pdf_url || null,
        primary_category: meta.primaryCategory || meta.primary_category || null,
        categories: JSON.stringify(meta.categories || []),
        abstract: meta.abstract || null,
        journal_ref: meta.journalRef || meta.journal_ref || null,
        doi: meta.doi || null,
        comment: meta.comment || null,
        license: meta.license || null,
        published: meta.published || null,
        updated: meta.updated || null,
        versions: JSON.stringify(meta.versions || []),
        checked_at: meta.checkedAt || meta.checked_at || new Date().toISOString()
      };
      upsertPaperMetaStmt.run(params);
      return store.getPaperMeta(bookId);
    },

    getPaperMeta(bookId) {
      const row = selectPaperMetaStmt.get(Number(bookId));
      return row ? mapPaperMeta(row) : null;
    },

    getPaperMetaByArxiv(arxivId) {
      const row = selectPaperMetaByArxivStmt.get(String(arxivId));
      return row ? mapPaperMeta(row) : null;
    },

    removePaperMeta(bookId) {
      return deletePaperMetaStmt.run(Number(bookId)).changes > 0;
    },

    /**
     * Library books that carry arXiv metadata, newest first.
     *
     * This is the Saved Papers / Downloads / Reading list source: it is a query
     * over the normal library, not a second catalogue, so filtering by folder,
     * tag, category or a text query is exactly the library's own machinery.
     */
    listPaperBooks({ status = null, query = '', sort = 'recent', order = 'desc', limit = 200, offset = 0 } = {}) {
      const where = ["pm.arxiv_id IS NOT NULL"];
      const params = {};
      if (status === 'unread') where.push('(b.last_page IS NULL OR b.last_page <= 1)');
      else if (status === 'reading') where.push('(b.last_page IS NOT NULL AND b.last_page > 1)');
      else if (status === 'downloaded') where.push("(b.offline_copy_path IS NOT NULL OR (b.origin = 'local' AND b.remote_url IS NOT NULL))");
      else if (status === 'online') where.push("b.offline_copy_path IS NULL");
      if (query && String(query).trim()) {
        where.push('(b.title LIKE @q OR b.author LIKE @q OR pm.abstract LIKE @q OR pm.arxiv_id LIKE @q OR pm.categories LIKE @q)');
        params.q = `%${String(query).trim()}%`;
      }
      const dir = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const orders = {
        recent: `COALESCE(b.last_opened_at, b.created_at) ${dir}`,
        created: `b.created_at ${dir}`,
        title: `b.title COLLATE NOCASE ${dir}`,
        author: `(b.author IS NULL OR b.author = ''), b.author COLLATE NOCASE ${dir}`,
        published: `(pm.published IS NULL), pm.published ${dir}`,
        updated: `COALESCE(pm.updated, pm.published) ${dir}`,
        category: `(pm.primary_category IS NULL), pm.primary_category COLLATE NOCASE ${dir}`
      };
      const orderBy = orders[sort] || orders.recent;
      const sql = `
        SELECT b.*, pm.arxiv_id AS paper_arxiv_id, pm.version AS paper_version,
               pm.primary_category AS paper_primary_category, pm.categories AS paper_categories,
               pm.journal_ref AS paper_journal_ref, pm.doi AS paper_doi, pm.published AS paper_published,
               pm.updated AS paper_updated, pm.abs_url AS paper_abs_url, pm.pdf_url AS paper_pdf_url,
               pm.abstract AS paper_abstract, pm.comment AS paper_comment, pm.license AS paper_license,
               pm.versions AS paper_versions, pm.checked_at AS paper_checked_at
        FROM books b JOIN paper_meta pm ON pm.book_id = b.id
        WHERE ${where.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT @limit OFFSET @offset`;
      params.limit = Math.max(1, Math.min(1000, Number(limit) || 200));
      params.offset = Math.max(0, Number(offset) || 0);
      return db.prepare(sql).all(params).map((row) => ({
        ...row,
        paper: mapPaperMeta({
        book_id: row.id,
        arxiv_id: row.paper_arxiv_id,
        version: row.paper_version,
        primary_category: row.paper_primary_category,
        categories: row.paper_categories,
        journal_ref: row.paper_journal_ref,
        doi: row.paper_doi,
        published: row.paper_published,
        updated: row.paper_updated,
        abs_url: row.paper_abs_url,
        pdf_url: row.paper_pdf_url,
        abstract: row.paper_abstract,
        comment: row.paper_comment,
        license: row.paper_license,
          versions: row.paper_versions,
          checked_at: row.paper_checked_at
        })
      }));
    },

    countPaperBooks({ status = null, query = '' } = {}) {
      const where = ['pm.arxiv_id IS NOT NULL'];
      const params = {};
      if (status === 'downloaded') where.push("(b.offline_copy_path IS NOT NULL OR (b.origin = 'local' AND b.remote_url IS NOT NULL))");
      else if (status === 'online') where.push('b.offline_copy_path IS NULL');
      if (query && String(query).trim()) {
        where.push('(b.title LIKE @q OR b.author LIKE @q OR pm.abstract LIKE @q OR pm.arxiv_id LIKE @q OR pm.categories LIKE @q)');
        params.q = `%${String(query).trim()}%`;
      }
      const row = db.prepare(`SELECT COUNT(*) AS n FROM books b JOIN paper_meta pm ON pm.book_id = b.id WHERE ${where.join(' AND ')}`).get(params);
      return row ? row.n : 0;
    },

    // ------------------- arXiv API response cache (persistent) ---------------

    getResearchCache(key) {
      const row = selectResearchCacheStmt.get(String(key));
      if (!row) return null;
      return { key: row.key, payload: row.payload, expiresAt: Number(row.expires_at) };
    },

    setResearchCache(key, payload, expiresAt) {
      upsertResearchCacheStmt.run(String(key), String(payload), Number(expiresAt) || Date.now() + 60000);
      return true;
    },

    clearResearchCache() {
      const info = db.prepare('DELETE FROM research_cache').run();
      return info.changes;
    },

    pruneResearchCache(now = Date.now()) {
      const info = deleteExpiredResearchCacheStmt.run(Number(now));
      return info.changes;
    },

    // ---------------- Quelle: resolved bibliographic metadata -----------------

    getPublicationMeta(bookId) {
      return mapPublicationMeta(selectPublicationMetaStmt.get(Number(bookId)));
    },

    /**
     * Store (or replace) a book's resolved metadata.
     *
     * A resolved record is a snapshot, not a patch: a refresh that no longer
     * finds an abstract must clear the old one rather than leave a value the
     * sources have withdrawn. Everything the reader curated lives on `books`,
     * which this never touches.
     */
    upsertPublicationMeta(bookId, record = {}) {
      const json = (value, fallback) => JSON.stringify(value == null ? fallback : value);
      upsertPublicationMetaStmt.run({
        book_id: Number(bookId),
        source: record.source || 'quelle',
        kind: record.kind || null,
        doi: record.doi || null,
        arxiv_id: record.arxivId || null,
        isbn_10: record.isbn10 || null,
        isbn_13: record.isbn13 || null,
        openalex_id: record.openalexId || null,
        semantic_scholar_id: record.semanticScholarId || null,
        venue: record.venue || null,
        publisher: record.publisher || null,
        year: record.year == null ? null : Number(record.year),
        edition: record.edition || null,
        page_count: record.pageCount == null ? null : Number(record.pageCount),
        abstract: record.abstract || null,
        subjects: json(record.subjects, []),
        topics: json(record.topics, []),
        citation_count: record.citationCount == null ? null : Number(record.citationCount),
        is_open_access: record.isOpenAccess == null ? null : (record.isOpenAccess ? 1 : 0),
        pdf_url: record.pdfUrl || null,
        source_url: record.sourceUrl || null,
        local_pdf_path: record.localPdfPath || null,
        journal_volume: record.journalVolume || null,
        journal_issue: record.journalIssue || null,
        page_range: record.pageRange || null,
        chain: json(record.chain, []),
        citekey: record.citekey || null,
        citation_key: record.citationKey || null,
        csl: json(record.csl, null),
        field_status: json(record.fieldStatus, {}),
        provenance: json(record.provenance, null),
        conflicts: json(record.conflicts, []),
        query_type: record.query && record.query.type ? record.query.type : null,
        query_value: record.query && record.query.value ? String(record.query.value) : null,
        retrieved_at: record.retrievedAt || null,
        resolved_at: record.resolvedAt || new Date().toISOString(),
        stale: record.stale ? 1 : 0
      });
      return mapPublicationMeta(selectPublicationMetaStmt.get(Number(bookId)));
    },

    removePublicationMeta(bookId) {
      return deletePublicationMetaStmt.run(Number(bookId)).changes > 0;
    },

    /**
     * The library row that already represents an identifier, if any.
     *
     * Resolution must not create a second card for a paper the reader already
     * has, so every identifier the record carries is checked against both the
     * Source dict and arXiv's own metadata table.
     */
    findBookByPublication({ doi = null, isbn13 = null, isbn10 = null, arxivId = null } = {}) {
      const lookups = [];
      if (doi) lookups.push([ 'SELECT * FROM publication_meta WHERE doi = ?', String(doi).toLowerCase() ]);
      if (isbn13) lookups.push([ 'SELECT * FROM publication_meta WHERE isbn_13 = ?', String(isbn13) ]);
      if (isbn10) lookups.push([ 'SELECT * FROM publication_meta WHERE isbn_10 = ?', String(isbn10) ]);
      if (arxivId) lookups.push([ 'SELECT * FROM publication_meta WHERE arxiv_id = ?', String(arxivId) ]);
      for (const [sql, value] of lookups) {
        const row = db.prepare(sql).get(value);
        if (row) {
          const book = selectBook.get(row.book_id);
          if (book) return { book, meta: mapPublicationMeta(row) };
        }
      }
      if (arxivId) {
        const paper = selectPaperMetaByArxivStmt.get(String(arxivId));
        if (paper) {
          const book = selectBook.get(paper.book_id);
          if (book) return { book, meta: null, paper: mapPaperMeta(paper) };
        }
      }
      return null;
    },

    /** CiteKeys already used in this library, so Quelle can disambiguate. */
    listPublicationCitekeys() {
      const rows = db.prepare('SELECT citekey FROM publication_meta WHERE citekey IS NOT NULL').all();
      return rows.map((row) => row.citekey).filter(Boolean);
    },

    countPublicationBooks() {
      const row = db.prepare('SELECT COUNT(*) AS n FROM publication_meta').get();
      return row ? row.n : 0;
    },

    // ------------------------ Anna's Archive: saved books -------------------

    /**
     * Record (or refresh) the provenance of a saved acquisition.
     * `md5` is unique: the same file must not become two library rows, so a
     * second save of the same record is an update, never an insert.
     */
    upsertAnnasSaved(bookId, record = {}) {
      const params = {
        book_id: bookId == null || bookId === '' ? null : Number(bookId),
        md5: String(record.md5 || '').toLowerCase(),
        title: record.title || null,
        author: record.author || null,
        format: record.format || null,
        cover_url: record.coverUrl || record.cover_url || null,
        source_url: record.sourceUrl || record.source_url || null,
        downloads: record.downloads == null ? null : Number(record.downloads),
        size_bytes: record.sizeBytes == null ? null : Number(record.sizeBytes),
        year: record.year == null ? null : Number(record.year),
        language: record.language || null,
        content_type: record.contentType || record.content_type || null,
        publisher: record.publisher || null,
        isbn: record.isbn || null,
        metadata: record.metadata ? (typeof record.metadata === 'string' ? record.metadata : JSON.stringify(record.metadata)) : null,
        saved_kind: record.savedKind || record.saved_kind || 'reference',
        mirror: record.mirror || null
      };
      // Identity is the hash: the same file must never become two records, and
      // a second save of the same hash is an update. Uniqueness on book_id is
      // honoured too, because a book can be re-provenanced from a new hash.
      const byMd5 = selectAnnasSavedByMd5Stmt.get(params.md5);
      const byBook = params.book_id == null ? null : selectAnnasSavedByBookStmt.get(params.book_id);
      if (byMd5 && byBook && byMd5.id !== byBook.id) {
        // The hash and the book each already had a row. They describe the same
        // acquisition, so the book keeps its identity and the stale row goes:
        // one library book, one provenance record.
        deleteAnnasSavedByIdStmt.run(byBook.id);
        updateAnnasSavedStmt.run({ ...params, id: byMd5.id });
      } else if (byMd5) {
        updateAnnasSavedStmt.run({ ...params, id: byMd5.id, book_id: params.book_id == null ? byMd5.book_id : params.book_id });
      } else if (byBook) {
        updateAnnasSavedStmt.run({ ...params, id: byBook.id });
      } else {
        insertAnnasSavedStmt.run(params);
      }
      // A reference-only save has no library row, so it is looked up by hash.
      return params.book_id == null
        ? store.getAnnasSavedByMd5(params.md5)
        : store.getAnnasSavedByBook(params.book_id);
    },

    getAnnasSavedByBook(bookId) {
      const row = selectAnnasSavedByBookStmt.get(Number(bookId));
      return row ? mapAnnasSaved(row) : null;
    },
    getAnnasSavedByMd5(md5) {
      const row = selectAnnasSavedByMd5Stmt.get(String(md5 || '').toLowerCase());
      return row ? mapAnnasSaved(row) : null;
    },

    setAnnasSavedKind(bookId, kind) {
      return updateAnnasSavedKindStmt.run(String(kind || 'reference'), Number(bookId)).changes > 0;
    },

    removeAnnasSaved(bookIdOrMd5) {
      const value = bookIdOrMd5 == null ? '' : String(bookIdOrMd5);
      if (/^[a-f0-9]{32}$/i.test(value)) return deleteAnnasSavedStmt.run(value.toLowerCase()).changes > 0;
      const row = selectAnnasSavedByBookStmt.get(Number(value));
      if (!row) return false;
      return deleteAnnasSavedStmt.run(row.md5).changes > 0;
    },

    /** Saved acquisitions joined against the library, newest first. */
    listAnnasSaved({ kind = null, query = '', sort = 'recent', order = 'desc', limit = 200, offset = 0 } = {}) {
      const where = ['a.md5 IS NOT NULL'];
      const params = {};
      if (kind === 'download') where.push("a.saved_kind = 'download'");
      else if (kind === 'reference') where.push("a.saved_kind = 'reference'");
      if (query && String(query).trim()) {
        where.push('(a.title LIKE @q OR a.author LIKE @q OR a.md5 LIKE @q OR a.isbn LIKE @q OR a.publisher LIKE @q)');
        params.q = `%${String(query).trim()}%`;
      }
      const dir = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const orders = {
        recent: `a.created_at ${dir}`,
        title: `a.title COLLATE NOCASE ${dir}`,
        author: `(a.author IS NULL OR a.author = ''), a.author COLLATE NOCASE ${dir}`,
        downloads: `(a.downloads IS NULL), a.downloads ${dir}`
      };
      const orderBy = orders[sort] || orders.recent;
      params.limit = Math.max(1, Math.min(1000, Number(limit) || 200));
      params.offset = Math.max(0, Number(offset) || 0);
      const rows = db.prepare(`
        SELECT a.*, b.id AS book_id, b.title AS book_title, b.author AS book_author, b.path AS book_path,
               b.format AS book_format, b.last_page AS book_last_page, b.last_opened_at AS book_last_opened_at,
               b.cover_path AS book_cover_path, b.is_favorite AS book_is_favorite, b.created_at AS book_created_at
        FROM annas_saved a LEFT JOIN books b ON b.id = a.book_id
        WHERE ${where.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT @limit OFFSET @offset`).all(params);
      return rows.map((row) => ({ ...mapAnnasSaved(row), book: row.book_path ? mapAnnasBook(row) : null }));
    },

    countAnnasSaved({ kind = null, query = '' } = {}) {
      const where = ['a.md5 IS NOT NULL'];
      const params = {};
      if (kind === 'download') where.push("a.saved_kind = 'download'");
      else if (kind === 'reference') where.push("a.saved_kind = 'reference'");
      if (query && String(query).trim()) {
        where.push('(a.title LIKE @q OR a.author LIKE @q OR a.md5 LIKE @q OR a.isbn LIKE @q)');
        params.q = `%${String(query).trim()}%`;
      }
      const row = db.prepare(`SELECT COUNT(*) AS n FROM annas_saved a LEFT JOIN books b ON b.id = a.book_id WHERE ${where.join(' AND ')}`).get(params);
      return row ? row.n : 0;
    },

    // --------------------- Anna's Archive: search history -------------------

    addAnnasSearch(query, { filters = null, resultCount = null } = {}) {
      const text = String(query || '').trim();
      if (!text) return null;
      // Running the same search twice moves it to the top instead of filling
      // the list with duplicates.
      db.prepare('DELETE FROM annas_search_history WHERE query = ? COLLATE NOCASE').run(text);
      const info = insertAnnasHistoryStmt.run(text, filters ? JSON.stringify(filters) : null, resultCount == null ? null : Number(resultCount));
      db.prepare('DELETE FROM annas_search_history WHERE id NOT IN (SELECT id FROM annas_search_history ORDER BY created_at DESC, id DESC LIMIT 60)').run();
      return Number(info.lastInsertRowid);
    },

    listAnnasSearch(limit = 40) {
      const rows = db.prepare('SELECT * FROM annas_search_history ORDER BY created_at DESC, id DESC LIMIT ?').all(Math.max(1, Math.min(200, Number(limit) || 40)));
      return rows.map((row) => ({
        id: row.id,
        query: row.query,
        filters: row.filters ? safeJson(row.filters) : null,
        resultCount: row.result_count == null ? null : Number(row.result_count),
        createdAt: row.created_at
      }));
    },

    removeAnnasSearch(id) {
      return db.prepare('DELETE FROM annas_search_history WHERE id = ?').run(Number(id)).changes > 0;
    },

    clearAnnasSearch() {
      return db.prepare('DELETE FROM annas_search_history').run().changes;
    },

    // ------------------- Anna's Archive: download history -------------------

    addAnnasDownload(record = {}) {
      const info = insertAnnasDownloadStmt.run({
        md5: String(record.md5 || ''),
        book_id: record.bookId == null ? null : Number(record.bookId),
        format: record.format || null,
        file_path: record.filePath || null,
        bytes: record.bytes == null ? null : Number(record.bytes),
        state: record.state || 'pending',
        error: record.error || null,
        title: record.title || null,
        author: record.author || null,
        source_url: record.sourceUrl || null,
        mirror: record.mirror || null,
        started_at: record.startedAt || new Date().toISOString(),
        finished_at: record.finishedAt || null
      });
      return Number(info.lastInsertRowid);
    },

    updateAnnasDownload(id, patch = {}) {
      const map = {
        state: 'state', error: 'error', bytes: 'bytes', filePath: 'file_path',
        bookId: 'book_id', finishedAt: 'finished_at'
      };
      const cols = [];
      const params = { id: Number(id) };
      for (const [key, col] of Object.entries(map)) {
        if (patch[key] === undefined) continue;
        cols.push(`${col} = @${col}`);
        params[col] = patch[key];
      }
      if (!cols.length) return null;
      db.prepare(`UPDATE annas_downloads SET ${cols.join(', ')} WHERE id = @id`).run(params);
      return store.getAnnasDownload(id);
    },

    getAnnasDownload(id) {
      const row = db.prepare('SELECT * FROM annas_downloads WHERE id = ?').get(Number(id));
      return row ? mapAnnasDownload(row) : null;
    },

    findAnnasDownloadByMd5(md5, { state = null } = {}) {
      const row = state
        ? db.prepare('SELECT * FROM annas_downloads WHERE md5 = ? AND state = ? ORDER BY started_at DESC LIMIT 1').get(String(md5), String(state))
        : db.prepare('SELECT * FROM annas_downloads WHERE md5 = ? ORDER BY started_at DESC LIMIT 1').get(String(md5));
      return row ? mapAnnasDownload(row) : null;
    },

    listAnnasDownloads({ limit = 100, offset = 0, state = null } = {}) {
      const params = { limit: Math.max(1, Math.min(500, Number(limit) || 100)), offset: Math.max(0, Number(offset) || 0) };
      const sql = state
        ? 'SELECT * FROM annas_downloads WHERE state = @state ORDER BY started_at DESC, id DESC LIMIT @limit OFFSET @offset'
        : 'SELECT * FROM annas_downloads ORDER BY started_at DESC, id DESC LIMIT @limit OFFSET @offset';
      if (state) params.state = String(state);
      return db.prepare(sql).all(params).map(mapAnnasDownload);
    },

    countAnnasDownloads() {
      const row = db.prepare('SELECT COUNT(*) AS n FROM annas_downloads').get();
      return row ? row.n : 0;
    },

    listFolders() {
      return selectFolders.all();
    },

    getRecent(limit = 10) {
      return selectRecent.all(limit);
    },

    saveProgress(id, page) {
      return updateProgress.run(new Date().toISOString(), page, id).changes > 0;
    },

    /**
     * Record a reading position in the history log.
     * Skips the write when the page is unchanged from the newest entry, so the
     * log captures movement through the book rather than every save tick.
     */
    recordReading(bookId, page, sessionStartedAt = new Date().toISOString()) {
      const latest = selectHistoryLatest.get(bookId);
      if (latest && latest.page === page && latest.session_started_at === sessionStartedAt) return null;
      const info = insertHistory.run(bookId, page, sessionStartedAt);
      return Number(info.lastInsertRowid);
    },

    listReadingHistory(bookId, limit = 100) {
      return selectHistory.all(bookId, limit);
    },

    latestReading(bookId) {
      return selectHistoryLatest.get(bookId);
    },

    /**
     * Reconstruct a resume point: the most recent logged page for the book.
     * Falls back to books.last_page, then page 1.
     */
    resumePoint(bookId) {
      const latest = selectHistoryLatest.get(bookId);
      if (latest) return { page: latest.page, from: 'history', recordedAt: latest.recorded_at };
      const row = selectBook.get(bookId);
      if (row && row.last_page) return { page: row.last_page, from: 'last_page', recordedAt: row.last_opened_at };
      return { page: 1, from: 'default', recordedAt: null };
    },

    addBookmark(bookId, page, label = null) {
      const pageNum = parseInt(page, 10);
      if (isNaN(pageNum) || pageNum < 1) throw new Error('Valid page number is required');
      const existing = selectBookmarkByPage.get(bookId, pageNum);
      if (existing) return existing.id;
      return Number(insertBookmark.run(bookId, pageNum, label || `Page ${pageNum}`).lastInsertRowid);
    },

    getBookmarkByPage(bookId, page) {
      const pageNum = parseInt(page, 10);
      if (isNaN(pageNum) || pageNum < 1) return null;
      return selectBookmarkByPage.get(bookId, pageNum) || null;
    },

    listBookmarks(bookId) {
      return selectBookmarks.all(bookId);
    },

    removeBookmark(id) {
      return deleteBookmark.run(id).changes > 0;
    },

    removeBookmarkByPage(bookId, page) {
      const pageNum = parseInt(page, 10);
      if (isNaN(pageNum) || pageNum < 1) return false;
      return deleteBookmarkByPage.run(bookId, pageNum).changes > 0;
    },

    toggleBookmark(bookId, page, label = null) {
      const pageNum = parseInt(page, 10);
      if (isNaN(pageNum) || pageNum < 1) throw new Error('Valid page number is required');
      const existing = selectBookmarkByPage.get(bookId, pageNum);
      if (existing) {
        deleteBookmark.run(existing.id);
        return { action: 'removed', id: existing.id, page: pageNum };
      }
      const id = Number(insertBookmark.run(bookId, pageNum, label || `Page ${pageNum}`).lastInsertRowid);
      return { action: 'added', id, page: pageNum };
    },

    addNote(bookId, page = null, content) {
      return Number(insertNote.run(bookId, page, content).lastInsertRowid);
    },

    listNotes(bookId) {
      return selectNotes.all(bookId);
    },

    removeNote(id) {
      return deleteNote.run(id).changes > 0;
    },

    ensureTag(name, color = null, icon = null) {
      const clean = String(name || '').trim();
      if (!clean) throw new Error('Tag name cannot be empty');
      const row = selectTagByName.get(clean);
      if (row) return row.id;
      const id = Number(insertTag.run(clean).lastInsertRowid);
      if (color || icon) {
        try {
          db.prepare('UPDATE tags SET color = COALESCE(?, color), icon = COALESCE(?, icon) WHERE id = ?')
            .run(color || null, icon || null, id);
        } catch (_) {}
      }
      return id;
    },

    tagBook(bookId, tagId) {
      const ok = insertBookTag.run(bookId, tagId).changes > 0;
      store.indexBookMetadata(bookId);
      return ok;
    },

    addBookTag(bookId, tagIdOrName) {
      if (typeof tagIdOrName === 'string') {
        const tagId = this.ensureTag(tagIdOrName);
        return this.tagBook(bookId, tagId);
      }
      return this.tagBook(bookId, tagIdOrName);
    },

    untagBook(bookId, tagId) {
      return this.removeBookTag(bookId, tagId);
    },

    removeBookTag(bookId, tagIdOrName) {
      let ok = false;
      if (typeof tagIdOrName === 'string') {
        const row = selectTagByName.get(tagIdOrName.trim());
        if (!row) return false;
        ok = db.prepare('DELETE FROM book_tags WHERE book_id = ? AND tag_id = ?').run(bookId, row.id).changes > 0;
      } else {
        ok = db.prepare('DELETE FROM book_tags WHERE book_id = ? AND tag_id = ?').run(bookId, tagIdOrName).changes > 0;
      }
      store.indexBookMetadata(bookId);
      return ok;
    },

    setBookTags(bookId, tagIdsOrNames) {
      const items = Array.isArray(tagIdsOrNames) ? tagIdsOrNames : [];
      const setTx = db.transaction(() => {
        db.prepare('DELETE FROM book_tags WHERE book_id = ?').run(bookId);
        for (const item of items) {
          if (typeof item === 'number' && Number.isInteger(item)) {
            insertBookTag.run(bookId, item);
          } else {
            const clean = String(item || '').trim();
            if (clean) {
              const row = selectTagByName.get(clean);
              const tagId = row ? row.id : Number(insertTag.run(clean).lastInsertRowid);
              insertBookTag.run(bookId, tagId);
            }
          }
        }
      });
      setTx();
      store.indexBookMetadata(bookId);
      return this.listBookTags(bookId);
    },

    listBookTags(bookId) {
      return selectBookTags.all(bookId).map((r) => r.name);
    },

    getBookTags(bookId) {
      return this.listBookTagDetails(bookId);
    },

    listBookTagDetails(bookId) {
      return db.prepare(`
        SELECT
          t.id,
          t.name,
          COALESCE(t.color, 'slate') AS color,
          COALESCE(t.icon, 'tag') AS icon
        FROM book_tags bt
        JOIN tags t ON t.id = bt.tag_id
        WHERE bt.book_id = ?
        ORDER BY t.name COLLATE NOCASE
      `).all(bookId);
    },

    listTags() {
      return db.prepare(`
        SELECT
          t.id,
          t.name,
          COALESCE(t.color, 'slate') AS color,
          COALESCE(t.icon, 'tag') AS icon,
          COUNT(bt.book_id) AS bookCount
        FROM tags t
        LEFT JOIN book_tags bt ON bt.tag_id = t.id
        GROUP BY t.id, t.name, t.color, t.icon
        ORDER BY t.name COLLATE NOCASE ASC
      `).all();
    },

    listAllTags() {
      return db.prepare(`
        SELECT
          t.id,
          t.name,
          COALESCE(t.color, 'slate') AS color,
          COALESCE(t.icon, 'tag') AS icon,
          COUNT(bt.book_id) AS count
        FROM tags t
        LEFT JOIN book_tags bt ON bt.tag_id = t.id
        GROUP BY t.id, t.name, t.color, t.icon
        ORDER BY t.name COLLATE NOCASE ASC
      `).all();
    },

    createTag({ name, color, icon } = {}) {
      const clean = String(name || '').trim();
      if (!clean) throw new Error('Tag name cannot be empty');
      const existing = db.prepare('SELECT id, name, color, icon FROM tags WHERE name = ?').get(clean);
      if (existing) {
        const nextColor = color !== undefined && color !== null ? (String(color).trim() || 'slate') : (existing.color || 'slate');
        const nextIcon = icon !== undefined && icon !== null ? (String(icon).trim() || 'tag') : (existing.icon || 'tag');
        db.prepare('UPDATE tags SET color = ?, icon = ? WHERE id = ?').run(nextColor, nextIcon, existing.id);
        return { id: existing.id, name: existing.name, color: nextColor, icon: nextIcon };
      }
      const nextColor = color !== undefined && color !== null ? (String(color).trim() || 'slate') : 'slate';
      const nextIcon = icon !== undefined && icon !== null ? (String(icon).trim() || 'tag') : 'tag';
      const info = db.prepare('INSERT INTO tags (name, color, icon) VALUES (?, ?, ?)').run(clean, nextColor, nextIcon);
      return { id: Number(info.lastInsertRowid), name: clean, color: nextColor, icon: nextIcon };
    },

    updateTag(id, { name, color, icon } = {}) {
      const existing = db.prepare('SELECT id, name, color, icon FROM tags WHERE id = ?').get(id);
      if (!existing) return null;
      let nextName = existing.name;
      if (name !== undefined) {
        const clean = String(name || '').trim();
        if (!clean) throw new Error('Tag name cannot be empty');
        nextName = clean;
      }
      const nextColor = color !== undefined && color !== null ? (String(color).trim() || 'slate') : (existing.color || 'slate');
      const nextIcon = icon !== undefined && icon !== null ? (String(icon).trim() || 'tag') : (existing.icon || 'tag');
      db.prepare('UPDATE tags SET name = ?, color = ?, icon = ? WHERE id = ?').run(nextName, nextColor, nextIcon, id);
      return { id: existing.id, name: nextName, color: nextColor, icon: nextIcon };
    },

    deleteTag(tagId) {
      return db.transaction(() => {
        db.prepare('DELETE FROM book_tags WHERE tag_id = ?').run(tagId);
        return db.prepare('DELETE FROM tags WHERE id = ?').run(tagId).changes > 0;
      })();
    },

    renameTag(tagId, newName) {
      const clean = String(newName || '').trim();
      if (!clean) throw new Error('Tag name cannot be empty');
      return db.prepare('UPDATE tags SET name = ? WHERE id = ?').run(clean, tagId).changes > 0;
    },

    listTagBooks(tagIdOrName, { sort = 'created_at', order = null } = {}) {
      const orderBy = getOrderBy(sort, order);
      if (typeof tagIdOrName === 'string') {
        const row = selectTagByName.get(tagIdOrName.trim());
        if (!row) return [];
        return db.prepare(`
          SELECT b.* FROM books b
          JOIN book_tags bt ON bt.book_id = b.id
          WHERE bt.tag_id = ?
          ${orderBy}
        `).all(row.id);
      }
      return db.prepare(`
        SELECT b.* FROM books b
        JOIN book_tags bt ON bt.book_id = b.id
        WHERE bt.tag_id = ?
        ${orderBy}
      `).all(tagIdOrName);
    },

    getHomeSignalSnapshot() {
      const rawBooks = db.prepare(`
        SELECT
          id, title, author, format, page_count, last_page,
          last_opened_at, created_at, folder_id, is_favorite,
          shelf, cover_path
        FROM books
        ORDER BY id ASC
      `).all();

      const bookTags = db.prepare(`
        SELECT
          bt.book_id,
          bt.tag_id,
          t.name,
          COALESCE(t.color, 'slate') AS color,
          COALESCE(t.icon, 'tag') AS icon
        FROM book_tags bt
        JOIN tags t ON t.id = bt.tag_id
        ORDER BY bt.book_id ASC, t.name COLLATE NOCASE ASC
      `).all();

      const tagsByBook = new Map();
      for (const row of bookTags) {
        if (!tagsByBook.has(row.book_id)) tagsByBook.set(row.book_id, []);
        tagsByBook.get(row.book_id).push({
          id: row.tag_id,
          name: row.name,
          color: row.color,
          icon: row.icon
        });
      }

      const collections = db.prepare(`
        SELECT id, name, parent_id, kind
        FROM folders
        WHERE kind = 'collection'
        ORDER BY name COLLATE NOCASE ASC
      `).all();
      const collectionIdSet = new Set(collections.map((c) => c.id));

      const historyStatsRows = db.prepare(`
        SELECT
          book_id,
          COUNT(DISTINCT session_started_at) AS session_count
        FROM reading_history
        GROUP BY book_id
      `).all();
      const historyStatsByBook = new Map(historyStatsRows.map((r) => [r.book_id, r.session_count]));

      const bookCollections = [];
      const books = rawBooks.map((b) => {
        const collectionIds = [];
        if (b.folder_id != null && collectionIdSet.has(b.folder_id)) {
          collectionIds.push(b.folder_id);
          bookCollections.push({ book_id: b.id, collection_id: b.folder_id });
        }
        const sessionCount = historyStatsByBook.get(b.id) || 0;
        const openCount = sessionCount > 0 ? sessionCount : (b.last_opened_at ? 1 : 0);
        return {
          id: b.id,
          title: b.title,
          author: b.author || null,
          format: b.format || 'pdf',
          page_count: b.page_count ?? null,
          last_page: b.last_page ?? null,
          last_opened_at: b.last_opened_at || null,
          added_at: b.created_at || null,
          created_at: b.created_at || null,
          open_count: openCount,
          reading_time_ms: 0,
          favorite: Boolean(b.is_favorite),
          is_favorite: b.is_favorite ? 1 : 0,
          shelf: b.shelf || null,
          cover_path: b.cover_path || null,
          tags: tagsByBook.get(b.id) || [],
          collectionIds
        };
      });

      const recentBookmarksRow = db.prepare(`
        SELECT COUNT(*) AS n
        FROM bookmarks
        WHERE created_at >= datetime('now', '-30 days')
      `).get();
      const highlightsRow = db.prepare(`
        SELECT COUNT(*) AS n
        FROM annotations
        WHERE type = 'highlight'
      `).get();

      return {
        books,
        bookTags,
        collections,
        bookCollections,
        recentBookmarksCount: recentBookmarksRow ? recentBookmarksRow.n : 0,
        highlightsCount: highlightsRow ? highlightsRow.n : 0
      };
    },

    // ---------- organization / hierarchical categories ----------
    addCategory({ name, parentId = null, color = null, icon = null, sortOrder = 0, isUserCreated = 1, source = null, runId = null, agent = null } = {}) {
      const cleanName = String(name || '').trim();
      if (!cleanName) throw new Error('Category name cannot be empty');
      if (parentId != null) {
        const parent = this.getCategory(parentId);
        if (!parent) throw new Error(`Parent category with ID ${parentId} not found`);
      }
      const origin = source || (isUserCreated ? 'user' : 'ai');
      const info = db.prepare(`
        INSERT INTO categories (name, parent_id, color, icon, sort_order, is_user_created, source, run_id, agent, created_at)
        VALUES (@name, @parentId, @color, @icon, @sortOrder, @isUserCreated, @source, @runId, @agent, @createdAt)
      `).run({
        name: cleanName,
        parentId: parentId || null,
        color: color || null,
        icon: icon || null,
        sortOrder: Number(sortOrder) || 0,
        isUserCreated: isUserCreated ? 1 : 0,
        source: origin === 'ai' ? 'ai' : 'user',
        runId: runId == null ? null : Number(runId),
        agent: agent == null ? null : String(agent),
        createdAt: new Date().toISOString()
      });
      return this.getCategory(Number(info.lastInsertRowid));
    },

    getCategory(id) {
      return db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    },

    getCategoryByNameAndParent(name, parentId = null) {
      const cleanName = String(name || '').trim();
      if (parentId == null) {
        return db.prepare('SELECT * FROM categories WHERE parent_id IS NULL AND name = ? COLLATE NOCASE').get(cleanName);
      }
      return db.prepare('SELECT * FROM categories WHERE parent_id = ? AND name = ? COLLATE NOCASE').get(parentId, cleanName);
    },

    updateCategory(id, patch = {}) {
      const current = this.getCategory(id);
      if (!current) throw new Error(`Category with ID ${id} not found`);

      const nextParentId = patch.parentId !== undefined ? patch.parentId : (patch.parent_id !== undefined ? patch.parent_id : current.parent_id);
      if (nextParentId !== current.parent_id) {
        this._assertValidParent(id, nextParentId);
      }

      const updates = [];
      const params = { id };

      if (patch.name !== undefined) {
        const cleanName = String(patch.name || '').trim();
        if (!cleanName) throw new Error('Category name cannot be empty');
        updates.push('name = @name');
        params.name = cleanName;
      }
      if (patch.parentId !== undefined || patch.parent_id !== undefined) {
        updates.push('parent_id = @parentId');
        params.parentId = nextParentId || null;
      }
      if (patch.color !== undefined) {
        updates.push('color = @color');
        params.color = patch.color;
      }
      if (patch.icon !== undefined) {
        updates.push('icon = @icon');
        params.icon = patch.icon;
      }
      if (patch.sortOrder !== undefined || patch.sort_order !== undefined) {
        updates.push('sort_order = @sortOrder');
        params.sortOrder = Number(patch.sortOrder ?? patch.sort_order) || 0;
      }
      if (patch.isUserCreated !== undefined || patch.is_user_created !== undefined) {
        updates.push('is_user_created = @isUserCreated');
        params.isUserCreated = (patch.isUserCreated ?? patch.is_user_created) ? 1 : 0;
      }
      if (patch.source !== undefined) {
        updates.push('source = @source');
        params.source = String(patch.source) === 'ai' ? 'ai' : 'user';
      }
      if (patch.runId !== undefined || patch.run_id !== undefined) {
        const rawRun = patch.runId !== undefined ? patch.runId : patch.run_id;
        updates.push('run_id = @runId');
        params.runId = rawRun == null ? null : Number(rawRun);
      }
      if (patch.agent !== undefined) {
        updates.push('agent = @agent');
        params.agent = patch.agent == null ? null : String(patch.agent);
      }

      if (updates.length > 0) {
        db.prepare(`UPDATE categories SET ${updates.join(', ')} WHERE id = @id`).run(params);
      }
      return this.getCategory(id);
    },

    moveCategory(id, newParentId) {
      return this.updateCategory(id, { parentId: newParentId });
    },

    _assertValidParent(categoryId, proposedParentId) {
      if (proposedParentId == null) return;
      if (Number(categoryId) === Number(proposedParentId)) {
        throw new Error('A category cannot be its own parent');
      }
      const parent = this.getCategory(proposedParentId);
      if (!parent) {
        throw new Error(`Target parent category with ID ${proposedParentId} does not exist`);
      }
      let ancestor = parent;
      const seen = new Set();
      while (ancestor) {
        if (Number(ancestor.id) === Number(categoryId)) {
          throw new Error('Cannot move a category into one of its own subcategories (cycle detected)');
        }
        if (seen.has(ancestor.id)) break;
        seen.add(ancestor.id);
        ancestor = ancestor.parent_id != null ? this.getCategory(ancestor.parent_id) : null;
      }
    },

    deleteCategory(id) {
      const cat = this.getCategory(id);
      if (!cat) return false;
      const descIds = this.getCategoryDescendantIds(id);
      const placeholders = descIds.map(() => '?').join(', ');
      const affected = descIds.length
        ? db.prepare(`SELECT DISTINCT book_id FROM book_categories WHERE category_id IN (${placeholders})`).all(...descIds)
        : [];
      const deleteRecursive = (catId) => {
        const children = db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(catId);
        for (const child of children) {
          deleteRecursive(child.id);
        }
        db.prepare('DELETE FROM book_categories WHERE category_id = ?').run(catId);
        db.prepare('DELETE FROM categories WHERE id = ?').run(catId);
      };
      const runTx = db.transaction(() => {
        deleteRecursive(id);
      });
      runTx();
      for (const b of affected) store.indexBookMetadata(b.book_id);
      return true;
    },

    /**
     * Merge one category into another without touching the filesystem.
     * Book links are copied with INSERT OR IGNORE, children are re-parented,
     * then the source row is deleted. All row changes happen in one transaction.
     * Rejects a self merge, missing ids and a target inside the source subtree
     * (that would make the target its own descendant after re-parenting).
     */
    mergeCategories(sourceId, targetId) {
      if (Number(sourceId) === Number(targetId)) {
        throw new Error('Cannot merge a category into itself');
      }
      const src = this.getCategory(sourceId);
      const dst = this.getCategory(targetId);
      if (!src) throw new Error(`Source category with ID ${sourceId} not found`);
      if (!dst) throw new Error(`Target category with ID ${targetId} not found`);
      if (this.getCategoryDescendantIds(src.id).some((id) => Number(id) === Number(dst.id))) {
        throw new Error('Cannot merge a category into one of its own subcategories (cycle detected)');
      }

      const links = db.prepare('SELECT book_id FROM book_categories WHERE category_id = ?').all(src.id);
      const children = db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(src.id);
      const runTx = db.transaction(() => {
        const insertLink = db.prepare('INSERT OR IGNORE INTO book_categories (book_id, category_id) VALUES (?, ?)');
        for (const link of links) insertLink.run(link.book_id, dst.id);
        db.prepare('DELETE FROM book_categories WHERE category_id = ?').run(src.id);
        const reparent = db.prepare('UPDATE categories SET parent_id = ? WHERE id = ?');
        for (const child of children) reparent.run(dst.id, child.id);
        db.prepare('DELETE FROM categories WHERE id = ?').run(src.id);
      });
      runTx();

      for (const link of links) store.indexBookMetadata(link.book_id);
      return { ...this.getCategory(dst.id), movedBooks: links.length, movedChildren: children.length };
    },

    listCategories() {
      return db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, name COLLATE NOCASE ASC').all();
    },

    getCategoryDescendantIds(categoryId) {
      const ids = [categoryId];
      const findChildren = (pid) => {
        const rows = db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(pid);
        for (const r of rows) {
          ids.push(r.id);
          findChildren(r.id);
        }
      };
      findChildren(categoryId);
      return ids;
    },

    listCategoryTree({ includeCounts = true } = {}) {
      const all = this.listCategories();
      const directCounts = new Map();
      if (includeCounts) {
        const rows = db.prepare(`
          SELECT category_id, COUNT(DISTINCT book_id) AS count
          FROM book_categories
          GROUP BY category_id
        `).all();
        for (const r of rows) {
          directCounts.set(r.category_id, r.count);
        }
      }

      const map = new Map();
      for (const c of all) {
        map.set(c.id, {
          ...c,
          directCount: directCounts.get(c.id) || 0,
          documentCount: 0,
          children: []
        });
      }

      const roots = [];
      for (const node of map.values()) {
        if (node.parent_id == null || !map.has(node.parent_id)) {
          roots.push(node);
        } else {
          const parent = map.get(node.parent_id);
          parent.children.push(node);
        }
      }

      if (includeCounts) {
        const bookCatRows = db.prepare('SELECT category_id, book_id FROM book_categories').all();
        const booksByCategory = new Map();
        for (const row of bookCatRows) {
          if (!booksByCategory.has(row.category_id)) {
            booksByCategory.set(row.category_id, new Set());
          }
          booksByCategory.get(row.category_id).add(row.book_id);
        }

        const computeDocCount = (node) => {
          const allBookIds = new Set(booksByCategory.get(node.id) || []);
          for (const child of node.children) {
            const childBookIds = computeDocCount(child);
            for (const bId of childBookIds) allBookIds.add(bId);
          }
          node.documentCount = allBookIds.size;
          return allBookIds;
        };

        for (const root of roots) {
          computeDocCount(root);
        }
      }

      return roots;
    },

    getCategoryPath(categoryId) {
      const path = [];
      let cur = this.getCategory(categoryId);
      const seen = new Set();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        path.unshift(cur);
        cur = cur.parent_id == null ? null : this.getCategory(cur.parent_id);
      }
      return path;
    },

    /** Books with no category at all — the queue automatic organization works from. */
    listUncategorizedBooks() {
      return db.prepare(`
        SELECT b.* FROM books b
        WHERE NOT EXISTS (SELECT 1 FROM book_categories bc WHERE bc.book_id = b.id)
        ORDER BY b.created_at DESC, b.id DESC
      `).all();
    },

    countUncategorizedBooks() {
      const row = db.prepare(`
        SELECT COUNT(*) AS count FROM books b
        WHERE NOT EXISTS (SELECT 1 FROM book_categories bc WHERE bc.book_id = b.id)
      `).get();
      return row ? row.count : 0;
    },

    // ---------- AI organize runs & the archive of folders they created ----------

    /** Open a run record. Returned id is stamped onto every category it creates. */
    beginOrganizeRun({ sessionId = null, agentId = null, agentName = null, mode = 'manual', scope = 'all' } = {}) {
      const info = db.prepare(`
        INSERT INTO organize_runs (session_id, agent_id, agent_name, mode, scope, status, started_at)
        VALUES (@sessionId, @agentId, @agentName, @mode, @scope, 'running', @startedAt)
      `).run({
        sessionId,
        agentId,
        agentName,
        mode,
        scope,
        startedAt: new Date().toISOString()
      });
      return Number(info.lastInsertRowid);
    },

    /** Close a run record with what it produced, or why it failed. */
    finishOrganizeRun(runId, {
      status = 'completed',
      categoriesCreated = 0,
      documentsAssigned = 0,
      failedCount = 0,
      fallbackUsed = false,
      agentName = null,
      error = null
    } = {}) {
      if (runId == null) return null;
      db.prepare(`
        UPDATE organize_runs
        SET status = @status,
            categories_created = @categoriesCreated,
            documents_assigned = @documentsAssigned,
            failed_count = @failedCount,
            fallback_used = @fallbackUsed,
            agent_name = COALESCE(@agentName, agent_name),
            error = @error,
            finished_at = @finishedAt
        WHERE id = @id
      `).run({
        id: Number(runId),
        status,
        categoriesCreated: Number(categoriesCreated) || 0,
        documentsAssigned: Number(documentsAssigned) || 0,
        failedCount: Number(failedCount) || 0,
        fallbackUsed: fallbackUsed ? 1 : 0,
        agentName: agentName == null ? null : String(agentName),
        error: error == null ? null : String(error).slice(0, 2000),
        finishedAt: new Date().toISOString()
      });
      return this.getOrganizeRun(runId);
    },

    getOrganizeRun(runId) {
      return db.prepare(`
        SELECT id, session_id AS sessionId, agent_id AS agentId, agent_name AS agentName,
               mode, scope, status, categories_created AS categoriesCreated,
               documents_assigned AS documentsAssigned, failed_count AS failedCount,
               fallback_used AS fallbackUsed, error, started_at AS startedAt,
               finished_at AS finishedAt
        FROM organize_runs WHERE id = ?
      `).get(runId);
    },

    listOrganizeRuns(limit = 25) {
      return db.prepare(`
        SELECT id, session_id AS sessionId, agent_id AS agentId, agent_name AS agentName,
               mode, scope, status, categories_created AS categoriesCreated,
               documents_assigned AS documentsAssigned, failed_count AS failedCount,
               fallback_used AS fallbackUsed, error, started_at AS startedAt,
               finished_at AS finishedAt
        FROM organize_runs
        ORDER BY id DESC
        LIMIT ?
      `).all(Math.max(1, Number(limit) || 25));
    },

    /**
     * Every folder the AI created, flattened, with its full path and how many
     * documents sit under it. `source` is the honest answer to "did a machine
     * make this?" — user categories are never listed here.
     */
    listAiCategoryFolders() {
      const rows = db.prepare(`
        SELECT c.*,
               (SELECT COUNT(DISTINCT book_id) FROM book_categories bc WHERE bc.category_id = c.id) AS direct_count
        FROM categories c
        WHERE c.source = 'ai' OR c.is_user_created = 0
        ORDER BY c.name COLLATE NOCASE ASC
      `).all();

      const byId = new Map(rows.map((r) => [r.id, r]));
      const allCats = new Map(this.listCategories().map((c) => [c.id, c]));

      const pathFor = (row) => {
        const path = [];
        let cur = row;
        const seen = new Set();
        while (cur && !seen.has(cur.id)) {
          seen.add(cur.id);
          path.unshift(cur.name);
          cur = cur.parent_id == null ? null : (byId.get(cur.parent_id) || allCats.get(cur.parent_id) || null);
        }
        return path;
      };

      const folders = rows.map((row) => {
        const path = pathFor(row);
        const root = path[0] || row.name;
        return {
          id: row.id,
          name: row.name,
          parentId: row.parent_id,
          depth: path.length - 1,
          path,
          root,
          description: null,
          createdAt: row.created_at,
          agent: row.agent || null,
          runId: row.run_id == null ? null : row.run_id,
          directCount: row.direct_count || 0
        };
      });

      // Document totals include descendants, computed from the book_categories
      // rows rather than by summing children, so a book filed at two levels of
      // the same branch is counted once.
      const bookCatRows = db.prepare('SELECT category_id, book_id FROM book_categories').all();
      const booksByCategory = new Map();
      for (const r of bookCatRows) {
        if (!booksByCategory.has(r.category_id)) booksByCategory.set(r.category_id, new Set());
        booksByCategory.get(r.category_id).add(r.book_id);
      }
      const childrenOf = new Map();
      for (const row of this.listCategories()) {
        if (row.parent_id == null) continue;
        if (!childrenOf.has(row.parent_id)) childrenOf.set(row.parent_id, []);
        childrenOf.get(row.parent_id).push(row.id);
      }
      const totals = new Map();
      const collect = (id) => {
        if (totals.has(id)) return totals.get(id);
        const set = new Set(booksByCategory.get(id) || []);
        for (const child of childrenOf.get(id) || []) {
          for (const b of collect(child)) set.add(b);
        }
        totals.set(id, set);
        return set;
      };
      for (const folder of folders) folder.documentCount = collect(folder.id).size;

      return folders;
    },

    /**
     * The Archives payload: AI-created folders grouped category-wise, the runs
     * that made them, and the totals the UI states at the top of the view.
     */
    archiveReport({ runsLimit = 20 } = {}) {
      const folders = this.listAiCategoryFolders();
      const groupsByRoot = new Map();
      for (const folder of folders) {
        if (!groupsByRoot.has(folder.root)) {
          groupsByRoot.set(folder.root, {
            root: folder.root,
            rootId: folder.depth === 0 ? folder.id : null,
            folders: [],
            documentCount: 0,
            latestCreatedAt: null
          });
        }
        const group = groupsByRoot.get(folder.root);
        group.folders.push(folder);
        if (folder.depth === 0) group.rootId = folder.id;
        group.documentCount = Math.max(group.documentCount, folder.documentCount);
        if (!group.latestCreatedAt || String(folder.createdAt) > String(group.latestCreatedAt)) {
          group.latestCreatedAt = folder.createdAt;
        }
      }
      const groups = [...groupsByRoot.values()].sort((a, b) => a.root.localeCompare(b.root));

      const runs = this.listOrganizeRuns(runsLimit);
      const agents = new Set(folders.map((f) => f.agent).filter(Boolean));

      return {
        groups,
        runs,
        stats: {
          folderCount: folders.length,
          documentCount: folders.reduce((max, f) => Math.max(max, f.documentCount), 0),
          groupCount: groups.length,
          runCount: this.listOrganizeRuns(1000).length,
          agents: [...agents]
        }
      };
    },

    assignBookCategories(bookId, categoryIds) {
      const ids = Array.isArray(categoryIds) ? categoryIds : [];
      const runTx = db.transaction(() => {
        db.prepare('DELETE FROM book_categories WHERE book_id = ?').run(bookId);
        for (const cid of ids) {
          const num = Number(cid);
          if (num && this.getCategory(num)) {
            db.prepare('INSERT OR IGNORE INTO book_categories (book_id, category_id) VALUES (?, ?)').run(bookId, num);
          }
        }
      });
      runTx();
      store.indexBookMetadata(bookId);
      return this.getBookCategories(bookId);
    },

    addBookToCategory(bookId, categoryId) {
      if (!this.getCategory(categoryId)) throw new Error(`Category ${categoryId} not found`);
      const ok = db.prepare('INSERT OR IGNORE INTO book_categories (book_id, category_id) VALUES (?, ?)').run(bookId, categoryId).changes > 0;
      store.indexBookMetadata(bookId);
      return ok;
    },

    removeBookFromCategory(bookId, categoryId) {
      const ok = db.prepare('DELETE FROM book_categories WHERE book_id = ? AND category_id = ?').run(bookId, categoryId).changes > 0;
      store.indexBookMetadata(bookId);
      return ok;
    },

    getBookCategories(bookId) {
      return db.prepare(`
        SELECT c.*
        FROM book_categories bc
        JOIN categories c ON c.id = bc.category_id
        WHERE bc.book_id = ?
        ORDER BY c.name COLLATE NOCASE ASC
      `).all(bookId);
    },

    listCategoryBooks(categoryId, { recursive = true, sort = 'created_at', order = null } = {}) {
      const orderBy = getOrderBy(sort, order);
      if (!recursive) {
        return db.prepare(`
          SELECT b.*
          FROM books b
          JOIN book_categories bc ON bc.book_id = b.id
          WHERE bc.category_id = ?
          ${orderBy}
        `).all(categoryId);
      }
      const allIds = this.getCategoryDescendantIds(categoryId);
      if (!allIds.length) return [];
      const placeholders = allIds.map(() => '?').join(', ');
      return db.prepare(`
        SELECT DISTINCT b.*
        FROM books b
        JOIN book_categories bc ON bc.book_id = b.id
        WHERE bc.category_id IN (${placeholders})
        ${orderBy}
      `).all(...allIds);
    },

    // ---------- collections ----------
    addFolder(name, parentId = null) {
      const info = insertFolder.run(name, parentId);
      return Number(info.lastInsertRowid);
    },

    /**
     * Register a real directory as a browseable folder.
     *
     * A folder is stored once per absolute path (or per cloud folder id) so
     * adding the same directory twice focuses the existing entry instead of
     * creating a duplicate. Re-adding also refreshes the bookmark, which is
     * what keeps access alive when macOS rotates it.
     */
    addFolderLink({ name, path, bookmark = null, provider = null, remoteId = null, kind = 'local', parentId = null }) {
      const cleanName = String(name || '').trim() || 'Folder';
      const existing = provider
        ? db.prepare('SELECT * FROM folders WHERE provider = ? AND remote_id = ?').get(provider, remoteId)
        : db.prepare('SELECT * FROM folders WHERE kind = ? AND path = ?').get(kind, path);
      if (existing) {
        db.prepare('UPDATE folders SET bookmark = COALESCE(?, bookmark), name = ? WHERE id = ?')
          .run(bookmark, cleanName, existing.id);
        return { id: existing.id, created: false };
      }
      const info = db.prepare(`
        INSERT INTO folders (name, parent_id, kind, path, bookmark, provider, remote_id, added_at)
        VALUES (@name, @parentId, @kind, @path, @bookmark, @provider, @remoteId, @addedAt)
      `).run({
        name: cleanName,
        parentId,
        kind,
        path: path || null,
        bookmark: bookmark || null,
        provider: provider || null,
        remoteId: remoteId || null,
        addedAt: new Date().toISOString()
      });
      return { id: Number(info.lastInsertRowid), created: true };
    },

    getFolder(id) {
      return db.prepare('SELECT * FROM folders WHERE id = ?').get(id);
    },

    /** Root-level folders only: those with no parent to climb to. */
    listRootFolders() {
      return db.prepare("SELECT * FROM folders WHERE parent_id IS NULL AND kind != 'collection' ORDER BY name COLLATE NOCASE ASC").all();
    },

    listChildFolders(parentId) {
      if (parentId == null) return this.listRootFolders();
      return db.prepare('SELECT * FROM folders WHERE parent_id = ? ORDER BY name COLLATE NOCASE ASC').all(parentId);
    },

    findOrCreateLinkedFolder({ name, kind, path: folderPath = null, provider = null, remote_id = null, parent_id = null }) {
      let existing = null;
      if (remote_id != null) {
        existing = db.prepare('SELECT * FROM folders WHERE provider IS ? AND remote_id = ?').get(provider, remote_id);
      } else if (folderPath != null) {
        const resolvedPath = path.resolve(folderPath);
        existing = db.prepare('SELECT * FROM folders WHERE path IS NOT NULL').all()
          .find((row) => path.resolve(row.path) === resolvedPath) || null;
      }
      if (existing) return existing;

      const info = db.prepare(`
        INSERT INTO folders (name, parent_id, kind, path, provider, remote_id, added_at)
        VALUES (@name, @parentId, @kind, @path, @provider, @remoteId, @addedAt)
      `).run({
        name,
        parentId: parent_id,
        kind,
        path: folderPath == null ? null : path.resolve(folderPath),
        provider,
        remoteId: remote_id,
        addedAt: new Date().toISOString()
      });
      return db.prepare('SELECT * FROM folders WHERE id = ?').get(Number(info.lastInsertRowid));
    },

    backfillFolderMembership() {
      // Old extraction left the category as the only membership record; only unfiled books can be repaired from it.
      const folders = db.prepare("SELECT id, name FROM folders WHERE parent_id IS NULL AND kind != 'collection' ORDER BY id ASC").all();
      const categoryForName = db.prepare("SELECT id FROM categories WHERE parent_id IS NULL AND name = ? COLLATE BINARY");
      const fileUnassigned = db.prepare(`
        UPDATE books SET folder_id = @folderId
        WHERE folder_id IS NULL AND id IN (
          SELECT bc.book_id
          FROM book_categories bc
          JOIN categories c ON c.id = bc.category_id
          WHERE bc.category_id = @categoryId AND c.parent_id IS NULL AND c.name = @name COLLATE BINARY
        )
      `);
      let filed = 0;
      const report = folders.map((folder) => {
        const category = categoryForName.get(folder.name);
        const categoryId = category ? category.id : null;
        const count = category
          ? fileUnassigned.run({ folderId: folder.id, categoryId, name: folder.name }).changes
          : 0;
        filed += count;
        return { id: folder.id, name: folder.name, categoryId, filed: count };
      });
      return { folders: report, filed };
    },

    updateFolder(id, patch) {
      const allowed = { name: 'name', path: 'path', bookmark: 'bookmark', provider: 'provider', remote_id: 'remote_id', kind: 'kind', parent_id: 'parent_id' };
      const cols = [];
      const params = { id };
      for (const [k, v] of Object.entries(patch || {})) {
        if (allowed[k]) {
          cols.push(`${allowed[k]} = @${allowed[k]}`);
          params[allowed[k]] = v;
        }
      }
      if (!cols.length) return this.getFolder(id);
      db.prepare(`UPDATE folders SET ${cols.join(', ')} WHERE id = @id`).run(params);
      return this.getFolder(id);
    },

    touchFolder(id) {
      db.prepare('UPDATE folders SET last_opened_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    },

    /**
     * The chain from the root folder down to `id`, inclusive.
     * Used for breadcrumbs; guarded against a parent cycle so a corrupt row can
     * never hang the renderer.
     */
    folderTrail(id) {
      const trail = [];
      const seen = new Set();
      let cur = id == null ? null : this.getFolder(id);
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        trail.unshift(cur);
        cur = cur.parent_id == null ? null : this.getFolder(cur.parent_id);
      }
      return trail;
    },

    renameFolder(id, name) {
      return db.prepare('UPDATE folders SET name = ? WHERE id = ?').run(name, id).changes > 0;
    },

    deleteFolder(id) {
      // Books survive; they simply stop belonging to the collection.
      db.prepare('UPDATE books SET folder_id = NULL WHERE folder_id = ?').run(id);
      return db.prepare('DELETE FROM folders WHERE id = ?').run(id).changes > 0;
    },

    listFoldersWithCounts() {
      const counts = new Map(selectCollectionCounts.all().map((r) => [r.folder_id, r.count]));
      return selectFolders.all().map((f) => ({ ...f, count: counts.get(f.id) || 0 }));
    },

    setBookFolders(bookId, folderId) {
      return db.prepare('UPDATE books SET folder_id = ? WHERE id = ?').run(folderId, bookId).changes > 0;
    },

    ensureWatchedCollection({ name, path: folderPath, bookmark = null } = {}) {
      if (!folderPath || !String(folderPath).trim()) {
        throw new Error('ensureWatchedCollection requires a path');
      }
      const existing = db.prepare("SELECT * FROM folders WHERE kind = 'collection' AND path = ?").get(folderPath);
      if (existing) {
        if (bookmark != null && bookmark !== existing.bookmark) {
          db.prepare('UPDATE folders SET bookmark = ? WHERE id = ?').run(bookmark, existing.id);
          return this.getFolder(existing.id);
        }
        return existing;
      }
      const cleanName = String(name || '').trim() || path.basename(folderPath) || 'Collection';
      const info = db.prepare(`
        INSERT INTO folders (name, parent_id, kind, path, bookmark, added_at)
        VALUES (@name, NULL, 'collection', @path, @bookmark, @addedAt)
      `).run({
        name: cleanName,
        path: folderPath,
        bookmark: bookmark ?? null,
        addedAt: new Date().toISOString()
      });
      return this.getFolder(Number(info.lastInsertRowid));
    },

    listWatchedCollections() {
      return db.prepare("SELECT * FROM folders WHERE kind = 'collection' AND path IS NOT NULL AND path != '' ORDER BY name COLLATE NOCASE ASC").all();
    },

    addBookToFolder(bookId, folderId) {
      if (bookId == null || folderId == null) return false;
      return db.prepare('UPDATE books SET folder_id = ? WHERE id = ? AND folder_id IS NULL').run(folderId, bookId).changes > 0;
    },

    linkCollectionToFolder(folderId, { path: folderPath, bookmark = null } = {}) {
      if (folderId == null) return null;
      db.prepare("UPDATE folders SET path = ?, bookmark = ? WHERE id = ? AND kind = 'collection'")
        .run(folderPath || null, bookmark ?? null, folderId);
      return this.getFolder(folderId);
    },

    // ---------- home / browsing ----------
    listInProgress(limit = 12) {
      return selectInProgress.all(limit);
    },

    listFavorites({ sort = 'title', order = null, limit, offset } = {}) {
      const orderBy = getOrderBy(sort, order);
      const sql = `SELECT * FROM books WHERE is_favorite = 1 ${orderBy} ${limitSql(limit, offset)}`;
      return prepareCached(sql).all();
    },

    /** Number of favourites, without materialising the rows. */
    countFavorites() {
      const row = prepareCached('SELECT COUNT(*) AS n FROM books WHERE is_favorite = 1').get();
      return row ? row.n : 0;
    },

    countAll() {
      const row = prepareCached('SELECT COUNT(*) AS n FROM books').get();
      return row ? row.n : 0;
    },

    /**
     * Every book, optionally windowed.
     *
     * The home screen only needs a dozen rows and the grid pages through the
     * rest, so `limit`/`offset` push the window into SQL instead of building a
     * ten-thousand-row array and slicing it in JavaScript.
     */
    listAll({ sort = 'created_at', order = null, limit, offset } = {}) {
      if (sort === 'category') {
        const isAsc = order == null || String(order).toLowerCase() === 'asc';
        const dir = isAsc ? 'ASC' : 'DESC';
        const sql = `SELECT books.*, (
            SELECT c.name FROM book_categories bc
            JOIN categories c ON c.id = bc.category_id
            WHERE bc.book_id = books.id
            ORDER BY c.name COLLATE NOCASE ASC LIMIT 1
          ) AS sort_category
          FROM books
          ORDER BY (sort_category IS NULL), sort_category COLLATE NOCASE ${dir},
                   books.title COLLATE NOCASE ASC
          ${limitSql(limit, offset)}`;
        return prepareCached(sql).all();
      }
      // Explorer-only sort keys stay here: getOrderBy is shared by favorites,
      // home and category listings, which must not inherit these expressions.
      const explorerSorts = {
        published_at: {
          expr: `NULLIF(substr(books.published_at, 1, 4), '')`,
          ascByDefault: true
        },
        year: {
          expr: `NULLIF(substr(books.published_at, 1, 4), '')`,
          ascByDefault: true
        },
        subcategory: {
          expr: `NULLIF(books.subcategory, '')`,
          ascByDefault: true
        },
        reading_progress: {
          expr: `(COALESCE(books.last_page, 0) * 1.0 / NULLIF(books.page_count, 0))`,
          ascByDefault: false
        },
        most_opened: {
          expr: `(SELECT NULLIF(COUNT(*), 0) FROM reading_history WHERE book_id = books.id)`,
          ascByDefault: false
        },
        interest: {
          expr: `(SELECT SUM(ri.weight) FROM research_interests ri
                  WHERE books.title LIKE '%' || ri.domain || '%' COLLATE NOCASE
                     OR books.description LIKE '%' || ri.domain || '%' COLLATE NOCASE
                     OR EXISTS (
                       SELECT 1 FROM book_categories bc
                       JOIN categories c ON c.id = bc.category_id
                       WHERE bc.book_id = books.id
                         AND c.name LIKE '%' || ri.domain || '%' COLLATE NOCASE
                     ))`,
          ascByDefault: false
        }
      };
      const explorerSort = explorerSorts[sort];
      if (explorerSort) {
        const isAsc = order != null
          ? String(order).toLowerCase() === 'asc'
          : explorerSort.ascByDefault;
        const dir = isAsc ? 'ASC' : 'DESC';
        const sql = `SELECT books.*, ${explorerSort.expr} AS sort_value
          FROM books
          ORDER BY (sort_value IS NULL), sort_value COLLATE NOCASE ${dir},
                   books.title COLLATE NOCASE ASC
          ${limitSql(limit, offset)}`;
        return prepareCached(sql).all();
      }
      const orderBy = getOrderBy(sort, order);
      const sql = `SELECT * FROM books ${orderBy} ${limitSql(limit, offset)}`;
      return prepareCached(sql).all();
    },

    /**
     * Index a single book's metadata into SQLite FTS5 index.
     * Extracts filename, tags, categories (hierarchical), subject, author, description.
     */
    indexBookMetadata(bookId) {
      const book = selectBook.get(bookId);
      if (!book) {
        db.prepare('DELETE FROM book_search_fts WHERE book_id = ?').run(bookId);
        return;
      }
      const filename = book.path ? path.basename(book.path) : '';
      const tagsList = selectBookTags.all(bookId).map((r) => r.name);
      const tagsStr = tagsList.join(', ');

      const assignedCats = this.getBookCategories(bookId);
      let catName = book.category || '';
      let subcatName = book.subcategory || '';
      let subsubcatName = book.sub_subcategory || '';
      const pathParts = [];

      for (const cat of assignedCats) {
        const pNodes = this.getCategoryPath(cat.id);
        const nodeNames = pNodes.map((n) => n.name);
        for (const n of nodeNames) {
          if (!pathParts.includes(n)) pathParts.push(n);
        }
        if (nodeNames.length >= 1 && !catName) catName = nodeNames[0];
        if (nodeNames.length >= 2 && !subcatName) subcatName = nodeNames[1];
        if (nodeNames.length >= 3 && !subsubcatName) subsubcatName = nodeNames[2];
      }
      const categoryPathStr = pathParts.join(' > ');

      db.prepare('DELETE FROM book_search_fts WHERE book_id = ?').run(bookId);
      db.prepare(`
        INSERT INTO book_search_fts (
          book_id, title, filename, author, tags, category, subcategory, sub_subcategory, category_path, subject, description, publisher, genre
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        bookId,
        book.title || '',
        filename,
        book.author || '',
        tagsStr,
        catName,
        subcatName,
        subsubcatName,
        categoryPathStr,
        book.subject || '',
        book.description || '',
        book.publisher || '',
        book.genre || ''
      );
    },

    /**
     * Re-index all books' metadata.
     */
    indexAllMetadata() {
      const allBooks = db.prepare('SELECT id FROM books').all();
      const runTx = db.transaction(() => {
        for (const b of allBooks) {
          this.indexBookMetadata(b.id);
        }
      });
      runTx();
    },

    /**
     * Index extracted page texts (from PDF or EPUB) for full-content search.
     */
    indexBookPages(bookId, pages) {
      const runTx = db.transaction(() => {
        db.prepare('DELETE FROM book_page_texts WHERE book_id = ?').run(bookId);
        db.prepare('DELETE FROM book_page_texts_fts WHERE book_id = ?').run(bookId);

        const insertRaw = db.prepare('INSERT INTO book_page_texts (book_id, page, text) VALUES (?, ?, ?)');
        const insertFts = db.prepare('INSERT INTO book_page_texts_fts (book_id, page, text) VALUES (?, ?, ?)');

        let count = 0;
        for (const p of pages || []) {
          if (p.text && p.text.trim()) {
            insertRaw.run(bookId, p.page, p.text);
            insertFts.run(bookId, p.page, p.text);
            count++;
          }
        }

        db.prepare(`
          INSERT INTO search_index_status (book_id, indexed_at, page_count_indexed, status, error)
          VALUES (?, datetime('now'), ?, 'indexed', NULL)
          ON CONFLICT(book_id) DO UPDATE SET
            indexed_at = excluded.indexed_at,
            page_count_indexed = excluded.page_count_indexed,
            status = excluded.status,
            error = NULL
        `).run(bookId, count);
      });
      runTx();
    },

    /**
     * Verbatim page texts for a book, in page order.
     *
     * Consumers (quiz evidence, publication profiling) must quote text that was
     * really extracted from the document, so this reads the stored page rows
     * directly and never synthesises content. The limit is clamped to a
     * positive integer because SQLite's LIMIT rejects negatives and zero would
     * silently hide every passage.
     */
    getBookPageTexts(bookId, { limit } = {}) {
      const n = Number.isFinite(limit) ? Math.floor(limit) : 600;
      const safe = n > 0 ? n : 600;
      return prepareCached(
        'SELECT page, text FROM book_page_texts WHERE book_id = ? ORDER BY page ASC LIMIT ?'
      ).all(bookId, safe);
    },

    /**
     * Remove book from all search indexes and page texts.
     */
    removeBookFromIndex(bookId) {
      db.prepare('DELETE FROM book_search_fts WHERE book_id = ?').run(bookId);
      db.prepare('DELETE FROM book_page_texts WHERE book_id = ?').run(bookId);
      db.prepare('DELETE FROM book_page_texts_fts WHERE book_id = ?').run(bookId);
      db.prepare('DELETE FROM search_index_status WHERE book_id = ?').run(bookId);
    },

    getSearchIndexStatus(bookId) {
      const row = db.prepare('SELECT * FROM search_index_status WHERE book_id = ?').get(bookId);
      if (row) return row;
      const book = selectBook.get(bookId);
      if (!book) return null;
      return { book_id: bookId, status: 'pending', page_count_indexed: 0, indexed_at: null };
    },

    listPendingIndexBooks() {
      return db.prepare(`
        SELECT b.id, b.title, b.path, b.format, b.origin, b.offline_state, b.storage_status
        FROM books b
        LEFT JOIN search_index_status s ON s.book_id = b.id
        WHERE s.book_id IS NULL OR s.status = 'pending'
      `).all();
    },

    setBookCategory(bookId, { category = null, subcategory = null, subSubcategory = null, categoryPath = null } = {}) {
      let cat = category;
      let sub = subcategory;
      let subsub = subSubcategory;
      if (categoryPath && typeof categoryPath === 'string') {
        const parts = categoryPath.split('>').map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 1) cat = parts[0];
        if (parts.length >= 2) sub = parts[1];
        if (parts.length >= 3) subsub = parts[2];
      }
      this.updateBook(bookId, {
        category: cat,
        subcategory: sub,
        sub_subcategory: subsub
      });

      if (cat) {
        let root = this.listCategories().find((c) => c.name.toLowerCase() === cat.toLowerCase() && c.parent_id == null);
        if (!root) root = this.addCategory({ name: cat });
        let targetId = root.id;
        if (sub) {
          let subNode = this.listCategories().find((c) => c.name.toLowerCase() === sub.toLowerCase() && c.parent_id === root.id);
          if (!subNode) subNode = this.addCategory({ name: sub, parentId: root.id });
          targetId = subNode.id;
          if (subsub) {
            let subsubNode = this.listCategories().find((c) => c.name.toLowerCase() === subsub.toLowerCase() && c.parent_id === subNode.id);
            if (!subsubNode) subsubNode = this.addCategory({ name: subsub, parentId: subNode.id });
            targetId = subsubNode.id;
          }
        }
        this.addBookToCategory(bookId, targetId);
      }
      this.indexBookMetadata(bookId);
      return this.getBook(bookId);
    },

    /**
     * Intelligent Universal Search Engine.
     * Features:
     * - Searches across titles, filenames, authors, tags, categories, subcategories,
     *   sub-subcategories, subjects, descriptions, metadata, and extracted PDF text.
     * - Relevance-based ranking (exact title > filename > author > category/tag > content).
     * - Multi-filter faceting (subject, category, subcategory, tag, format, storage, readingStatus, recentlyOpened).
     * - Returns rich result objects with highlighted snippets, matched badges, page numbers.
     */
    searchUniversal(rawQuery = '', filters = {}, options = {}) {
      const startTime = Date.now();
      const limit = Math.max(1, Math.min(Number(options.limit) || 200, 1000));
      const raw = String(rawQuery || '').trim();

      // Extract field directives if user entered e.g. author:feynman
      let q = raw;
      const f = Object.assign({}, filters || {});

      const authorM = /(?:^|\s)author:([^\s]+|"[^"]+")/i.exec(q);
      if (authorM) {
        f.author = authorM[1].replace(/^"|"$/g, '');
        q = q.replace(authorM[0], ' ');
      }
      const tagM = /(?:^|\s)tag:([^\s]+|"[^"]+")/i.exec(q);
      if (tagM) {
        f.tag = tagM[1].replace(/^"|"$/g, '');
        q = q.replace(tagM[0], ' ');
      }
      const catM = /(?:^|\s)(?:cat|category):([^\s]+|"[^"]+")/i.exec(q);
      if (catM) {
        f.category = catM[1].replace(/^"|"$/g, '');
        q = q.replace(catM[0], ' ');
      }
      const subM = /(?:^|\s)subject:([^\s]+|"[^"]+")/i.exec(q);
      if (subM) {
        f.subject = subM[1].replace(/^"|"$/g, '');
        q = q.replace(subM[0], ' ');
      }
      const titleM = /(?:^|\s)title:([^\s]+|"[^"]+")/i.exec(q);
      if (titleM) {
        f.title = titleM[1].replace(/^"|"$/g, '');
        q = q.replace(titleM[0], ' ');
      }
      q = q.trim();

      const candidateIds = new Map();

      if (q) {
        const tokens = q.match(/[\p{L}\p{N}_]+/gu) || [];
        const ftsQuery = tokens.length ? tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ') : '';
        const phraseQuery = tokens.length > 1 ? `"${tokens.join(' ').replace(/"/g, '""')}"` : '';

        // 1. FTS5 metadata search
        if (ftsQuery) {
          try {
            const hits = db.prepare(`
              SELECT book_id, bm25(book_search_fts, 10.0, 8.0, 6.0, 5.0, 5.0, 4.0, 4.0, 4.0, 2.5, 2.0, 1.5, 1.5) AS rank
              FROM book_search_fts
              WHERE book_search_fts MATCH ?
              LIMIT 300
            `).all(ftsQuery);
            for (const h of hits) {
              candidateIds.set(h.book_id, { ftsRank: h.rank, contentMatch: null, likeMatch: false });
            }
          } catch (_) {}
        }

        // 2. FTS5 page content search
        if (ftsQuery && options.includeContent !== false) {
          try {
            const pageHits = db.prepare(`
              SELECT book_id, page, snippet(book_page_texts_fts, 2, '<mark class="search-highlight">', '</mark>', '…', 24) AS snippet, bm25(book_page_texts_fts) AS rank
              FROM book_page_texts_fts
              WHERE book_page_texts_fts MATCH ?
              ORDER BY rank ASC
              LIMIT 150
            `).all(phraseQuery || ftsQuery);
            for (const ph of pageHits) {
              const cur = candidateIds.get(ph.book_id) || { ftsRank: 0, contentMatch: null, likeMatch: false };
              if (!cur.contentMatch || ph.rank < cur.contentMatch.rank) {
                cur.contentMatch = ph;
              }
              candidateIds.set(ph.book_id, cur);
            }
          } catch (_) {}
        }

        // 3. Fallback LIKE on books, tags, and categories
        try {
          const like = `%${q.replace(/[%_]/g, (m) => '\\' + m)}%`;
          const likeHits = db.prepare(`
            SELECT id FROM books
            WHERE title LIKE @like ESCAPE '\\'
               OR IFNULL(author, '') LIKE @like ESCAPE '\\'
               OR path LIKE @like ESCAPE '\\'
               OR IFNULL(subject, '') LIKE @like ESCAPE '\\'
               OR IFNULL(category, '') LIKE @like ESCAPE '\\'
               OR IFNULL(subcategory, '') LIKE @like ESCAPE '\\'
               OR IFNULL(sub_subcategory, '') LIKE @like ESCAPE '\\'
               OR IFNULL(description, '') LIKE @like ESCAPE '\\'
               OR id IN (
                 SELECT bt.book_id FROM book_tags bt
                 JOIN tags t ON t.id = bt.tag_id
                 WHERE t.name LIKE @like ESCAPE '\\'
               )
               OR id IN (
                 SELECT bc.book_id FROM book_categories bc
                 JOIN categories c ON c.id = bc.category_id
                 WHERE c.name LIKE @like ESCAPE '\\'
               )
            LIMIT 300
          `).all({ like });
          for (const lh of likeHits) {
            const cur = candidateIds.get(lh.id) || { ftsRank: 0, contentMatch: null, likeMatch: true };
            cur.likeMatch = true;
            candidateIds.set(lh.id, cur);
          }
        } catch (_) {}
      } else {
        const all = db.prepare('SELECT id FROM books').all();
        for (const b of all) {
          candidateIds.set(b.id, { ftsRank: 0, contentMatch: null, likeMatch: false });
        }
      }

      const qLower = q.toLowerCase();
      const qTokens = qLower.split(/\s+/).filter(Boolean);
      const results = [];

      for (const [id, meta] of candidateIds.entries()) {
        const book = selectBook.get(id);
        if (!book) continue;

        const filename = book.path ? path.basename(book.path) : '';
        const tags = selectBookTags.all(id).map((r) => r.name);
        const assignedCats = this.getBookCategories(id);
        const catNodes = [];
        for (const ac of assignedCats) {
          const p = this.getCategoryPath(ac.id);
          for (const n of p) if (!catNodes.some((x) => x.id === n.id)) catNodes.push(n);
        }
        const catNames = catNodes.map((n) => n.name);
        if (book.category && !catNames.includes(book.category)) catNames.push(book.category);
        if (book.subcategory && !catNames.includes(book.subcategory)) catNames.push(book.subcategory);
        if (book.sub_subcategory && !catNames.includes(book.sub_subcategory)) catNames.push(book.sub_subcategory);
        const catPathStr = catNames.join(' > ');

        // Apply filters:
        if (f.subject) {
          const sNeed = String(f.subject).toLowerCase().trim();
          const sHave = String(book.subject || '').toLowerCase();
          if (!sHave.includes(sNeed)) continue;
        }

        if (f.category) {
          const cNeed = String(f.category).toLowerCase().trim();
          const matchesCat = catNames.some((cn) => cn.toLowerCase().includes(cNeed)) ||
            String(book.category || '').toLowerCase().includes(cNeed) ||
            catPathStr.toLowerCase().includes(cNeed);
          if (!matchesCat) continue;
        }

        if (f.subcategory) {
          const subNeed = String(f.subcategory).toLowerCase().trim();
          const matchesSub = catNames.some((cn) => cn.toLowerCase().includes(subNeed)) ||
            String(book.subcategory || '').toLowerCase().includes(subNeed);
          if (!matchesSub) continue;
        }

        if (f.subSubcategory || f.sub_subcategory) {
          const subsubNeed = String(f.subSubcategory || f.sub_subcategory).toLowerCase().trim();
          const matchesSubSub = catNames.some((cn) => cn.toLowerCase().includes(subsubNeed)) ||
            String(book.sub_subcategory || '').toLowerCase().includes(subsubNeed);
          if (!matchesSubSub) continue;
        }

        if (f.tag || f.tags) {
          const needTags = (Array.isArray(f.tags) ? f.tags : [f.tag || f.tags]).filter(Boolean).map((t) => String(t).toLowerCase().trim());
          const hasAllTags = needTags.every((nt) => tags.some((t) => t.toLowerCase() === nt || t.toLowerCase().includes(nt)));
          if (!hasAllTags) continue;
        }

        if (f.author) {
          const aNeed = String(f.author).toLowerCase().trim();
          const aHave = String(book.author || '').toLowerCase();
          if (!aHave.includes(aNeed)) continue;
        }

        if (f.title) {
          const tNeed = String(f.title).toLowerCase().trim();
          const tHave = String(book.title || '').toLowerCase();
          if (!tHave.includes(tNeed)) continue;
        }

        if (f.format || f.fileType) {
          const fmtNeed = String(f.format || f.fileType).toLowerCase().trim();
          if (fmtNeed !== 'all' && (book.format || 'pdf').toLowerCase() !== fmtNeed) continue;
        }

        if (f.storage && f.storage !== 'all') {
          const isRemote = book.origin === 'remote' || book.source === 'remote';
          const isMissing = book.storage_status === 'missing' || book.availability === 'missing';
          if (f.storage === 'missing' && !isMissing) continue;
          if (f.storage === 'local' && (isRemote || isMissing)) continue;
          if (f.storage === 'cloud' && (!isRemote || book.offline_state === 'complete' || isMissing)) continue;
          if (f.storage === 'offline' && (!isRemote || book.offline_state !== 'complete' || isMissing)) continue;
        }

        if (f.recentlyOpened && f.recentlyOpened !== 'all') {
          if (f.recentlyOpened === 'never') {
            if (book.last_opened_at) continue;
          } else {
            if (!book.last_opened_at) continue;
            const openedTime = new Date(book.last_opened_at).getTime();
            const now = Date.now();
            if (f.recentlyOpened === 'today' && now - openedTime > 24 * 3600 * 1000) continue;
            if (f.recentlyOpened === 'week' && now - openedTime > 7 * 24 * 3600 * 1000) continue;
            if (f.recentlyOpened === 'month' && now - openedTime > 30 * 24 * 3600 * 1000) continue;
          }
        }

        if (f.readingStatus && f.readingStatus !== 'all') {
          if (f.readingStatus === 'unread' && book.last_opened_at) continue;
          if (f.readingStatus === 'favorite' && !book.is_favorite) continue;
          if (f.readingStatus === 'to-read' && book.shelf !== 'to-read') continue;
          if (f.readingStatus === 'reading' && book.shelf !== 'reading') continue;
          if (f.readingStatus === 'read' && book.shelf !== 'read') continue;
          if (f.readingStatus === 'finished') {
            const isFinishedByPages = Boolean(book.page_count && book.last_page && book.last_page >= book.page_count);
            if (book.shelf !== 'finished' && !isFinishedByPages) continue;
          }
          if (f.readingStatus === 'inprogress') {
            if (!book.last_opened_at || (book.last_page && book.page_count && book.last_page >= book.page_count)) continue;
          }
        }

        // Scoring:
        let score = 0;
        const matchedFields = [];
        const titleLower = String(book.title || '').toLowerCase();
        const fnLower = filename.toLowerCase();
        const authorLower = String(book.author || '').toLowerCase();
        const descLower = String(book.description || '').toLowerCase();
        const subjectLower = String(book.subject || '').toLowerCase();

        if (q) {
          // Exact title match
          if (titleLower === qLower) {
            score += 10000;
            matchedFields.push({ type: 'title', label: 'Exact Title Match', value: book.title });
          } else if (titleLower.startsWith(qLower)) {
            score += 5000;
            matchedFields.push({ type: 'title', label: 'Title Match', value: book.title });
          } else if (titleLower.includes(qLower)) {
            score += 3000;
            matchedFields.push({ type: 'title', label: 'Title Match', value: book.title });
          } else {
            let tCount = 0;
            for (const tok of qTokens) if (titleLower.includes(tok)) tCount++;
            if (tCount > 0) {
              score += tCount * 800;
              matchedFields.push({ type: 'title', label: 'Title Match', value: book.title });
            }
          }

          // Exact filename match
          if (fnLower === qLower || fnLower === `${qLower}.pdf` || fnLower === `${qLower}.epub`) {
            score += 8000;
            matchedFields.push({ type: 'filename', label: 'Exact Filename', value: filename });
          } else if (fnLower.startsWith(qLower)) {
            score += 4000;
            matchedFields.push({ type: 'filename', label: 'Filename', value: filename });
          } else if (fnLower.includes(qLower)) {
            score += 2500;
            matchedFields.push({ type: 'filename', label: 'Filename', value: filename });
          }

          // Author match
          if (authorLower && authorLower === qLower) {
            score += 6000;
            matchedFields.push({ type: 'author', label: 'Exact Author Match', value: book.author });
          } else if (authorLower && authorLower.includes(qLower)) {
            score += 2500;
            matchedFields.push({ type: 'author', label: 'Author', value: book.author });
          } else if (authorLower) {
            let aCount = 0;
            for (const tok of qTokens) if (authorLower.includes(tok)) aCount++;
            if (aCount > 0) {
              score += aCount * 600;
              matchedFields.push({ type: 'author', label: 'Author', value: book.author });
            }
          }

          // Tag match
          for (const t of tags) {
            const tl = t.toLowerCase();
            if (tl === qLower) {
              score += 4000;
              matchedFields.push({ type: 'tag', label: 'Tag', value: t });
              break;
            } else if (tl.includes(qLower) || qTokens.some((tok) => tl.includes(tok))) {
              score += 1800;
              matchedFields.push({ type: 'tag', label: 'Tag', value: t });
              break;
            }
          }

          // Category / Subcategory match
          for (const cn of catNames) {
            const cnl = cn.toLowerCase();
            if (cnl === qLower) {
              score += 4000;
              matchedFields.push({ type: 'category', label: 'Category', value: catPathStr || cn });
              break;
            } else if (cnl.includes(qLower) || qTokens.some((tok) => cnl.includes(tok))) {
              score += 2000;
              matchedFields.push({ type: 'category', label: 'Category', value: catPathStr || cn });
              break;
            }
          }

          // Subject match
          if (subjectLower && subjectLower === qLower) {
            score += 3000;
            matchedFields.push({ type: 'subject', label: 'Subject', value: book.subject });
          } else if (subjectLower && (subjectLower.includes(qLower) || qTokens.some((tok) => subjectLower.includes(tok)))) {
            score += 1500;
            matchedFields.push({ type: 'subject', label: 'Subject', value: book.subject });
          }

          // Description match
          if (descLower && (descLower.includes(qLower) || qTokens.some((tok) => descLower.includes(tok)))) {
            score += 600;
            matchedFields.push({ type: 'description', label: 'Description' });
          }

          // Page content match (from FTS5 snippet)
          if (meta.contentMatch) {
            score += 500;
            matchedFields.push({
              type: 'content',
              label: `Page ${meta.contentMatch.page} Match`,
              page: meta.contentMatch.page,
              snippet: meta.contentMatch.snippet
            });
          }

          // BM25 ranking bonus
          if (meta.ftsRank) {
            score += Math.max(10, Math.min(2000, Math.round(-meta.ftsRank * 100)));
          }
        } else {
          if (book.is_favorite) score += 500;
          if (book.last_opened_at) score += 1000;
        }

        if (book.is_favorite) score += 20;
        if (book.last_opened_at) score += 10;

        const bestSnippet = (meta.contentMatch && meta.contentMatch.snippet) ||
          (book.description ? book.description.slice(0, 160) + (book.description.length > 160 ? '…' : '') : null);
        const bestPage = meta.contentMatch ? meta.contentMatch.page : null;

        const enrichedBook = Object.assign({}, book, {
          tags,
          categories: assignedCats,
          categoryPath: catPathStr,
          matchedFields,
          score,
          snippet: bestSnippet,
          matchedPage: bestPage
        });

        results.push({
          book: enrichedBook,
          id: book.id,
          title: book.title,
          author: book.author,
          path: book.path,
          score,
          matchedFields,
          snippet: bestSnippet,
          matchedPage: bestPage
        });
      }

      results.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return (a.title || '').localeCompare(b.title || '');
      });

      const sliced = results.slice(0, limit);
      return {
        results: sliced,
        total: results.length,
        query: raw,
        filters: f,
        tookMs: Date.now() - startTime
      };
    },

    getSearchFilterFacets() {
      const categories = this.listCategoryTree({ includeCounts: true });
      const rawCategories = db.prepare(`
        SELECT DISTINCT category FROM books WHERE category IS NOT NULL AND category != ''
      `).all().map((r) => r.category);

      const tags = this.listAllTags();

      const subjects = db.prepare(`
        SELECT DISTINCT subject FROM books WHERE subject IS NOT NULL AND subject != ''
      `).all().map((r) => r.subject);

      const formats = db.prepare(`
        SELECT DISTINCT format FROM books WHERE format IS NOT NULL AND format != ''
      `).all().map((r) => r.format);

      const allBooks = db.prepare('SELECT id, origin, source, storage_status, offline_state FROM books').all();
      const storageCounts = { local: 0, cloud: 0, offline: 0, missing: 0 };
      const statusCounts = { all: allBooks.length, unread: 0, inprogress: 0, finished: 0, favorite: 0 };

      const finishedStmt = db.prepare('SELECT id, last_opened_at, last_page, page_count, is_favorite FROM books').all();
      for (const b of finishedStmt) {
        if (b.is_favorite) statusCounts.favorite++;
        if (!b.last_opened_at) statusCounts.unread++;
        else if (b.last_page && b.page_count && b.last_page >= b.page_count) statusCounts.finished++;
        else statusCounts.inprogress++;
      }

      for (const b of allBooks) {
        const isRemote = b.origin === 'remote' || b.source === 'remote';
        if (b.storage_status === 'missing') storageCounts.missing++;
        else if (isRemote) {
          if (b.offline_state === 'complete') storageCounts.offline++;
          else storageCounts.cloud++;
        } else {
          storageCounts.local++;
        }
      }

      return {
        categories,
        rawCategories,
        tags,
        subjects,
        formats,
        storageCounts,
        statusCounts
      };
    },

    /**
     * Backward-compatible search method. Delegates to searchUniversal.
     */
    search(query = '', opts = {}) {
      const q = String(query || '').trim();
      const filters = (opts && opts.filters) || {};
      const res = this.searchUniversal(q, filters, opts);
      return res.results.map((r) => r.book);
    },

    /** Progress through a book, 0..1, from the resume point or last page. */
    progressFor(row) {
      const total = row.page_count || 0;
      if (!total) return 0;
      const latest = selectHistoryLatest.get(row.id);
      const page = latest ? latest.page : row.last_page;
      if (!page) return 0;
      return Math.max(0, Math.min(1, page / total));
    },

    totals() {
      const r = db.prepare(`
        SELECT COUNT(*) AS books, IFNULL(SUM(size_bytes), 0) AS bytes, IFNULL(SUM(page_count), 0) AS pages
        FROM books
      `).get();
      return r;
    },

    /**
     * Every local book whose stored size is exactly this many bytes.
     *
     * Used to answer "is this the same file I already have?" without a schema
     * column: size narrows the candidates to almost nothing, and the caller
     * compares content from there.
     */
    booksBySize(sizeBytes) {
      const size = Number(sizeBytes);
      if (!Number.isFinite(size) || size <= 0) return [];
      return db.prepare(
        "SELECT * FROM books WHERE size_bytes = ? AND source != 'remote' AND origin != 'remote'"
      ).all(Math.trunc(size));
    },

    /**
     * Resolve identity for a PDF file that may have been moved or renamed,
     * or find an existing book row that corresponds to this file.
     * Prevents duplicate entries and preserves bookmarks, notes, and progress.
     */
    /**
     * A book row that points at exactly this source, whatever form it takes.
     *
     * Cloud rows imported before Flipbook could read their provider carry the
     * provider's own link in `path` (a `mega://` link, say). Matching it is what
     * lets opening one of those books repair the row instead of adding a second
     * copy of the same book beside it. Deliberately an exact match: a fuzzy one
     * could relink a different file to a row a reader annotated.
     */
    findBookBySourceUrl(url) {
      const wanted = String(url || '').trim();
      if (!wanted) return null;
      const row = db
        .prepare('SELECT * FROM books WHERE path = ? OR remote_url = ? OR offline_copy_path = ? LIMIT 1')
        .get(wanted, wanted, wanted);
      return row || null;
    },

    resolveBookForFile({ path: filePath, title, sizeBytes, pageCount } = {}) {
      if (!filePath) return null;
      const pathMod = require('path');
      const fsMod = require('fs');
      const cleanPath = pathMod.resolve(filePath);

      // 1. Exact path match
      const exact = db.prepare('SELECT * FROM books WHERE path = ? LIMIT 1').get(cleanPath);
      if (exact) return exact;

      // 2. Search all local books to find if a missing/moved book matches
      const all = db.prepare("SELECT * FROM books WHERE source != 'remote' AND origin != 'remote'").all();

      // Candidate must be a book whose stored path no longer exists on disk
      const missingBooks = all.filter((b) => b.path && !fsMod.existsSync(b.path));
      const targetBase = pathMod.basename(cleanPath);
      const targetTitle = title || pathMod.basename(cleanPath, pathMod.extname(cleanPath));

      // 2a. Match by exact basename among missing books
      let match = missingBooks.find((b) => pathMod.basename(b.path) === targetBase);

      // 2b. Match by title and size
      if (!match && sizeBytes) {
        match = missingBooks.find((b) => {
          const bTitle = b.title || pathMod.basename(b.path, pathMod.extname(b.path));
          return bTitle === targetTitle && b.size_bytes === sizeBytes;
        });
      }

      // 2c. Match by page count and size
      if (!match && pageCount && sizeBytes) {
        match = missingBooks.find((b) => b.page_count === pageCount && b.size_bytes === sizeBytes);
      }

      // 2d. Match by title and page count
      if (!match && targetTitle && pageCount) {
        match = missingBooks.find((b) => {
          const bTitle = b.title || pathMod.basename(b.path, pathMod.extname(b.path));
          return bTitle === targetTitle && b.page_count === pageCount;
        });
      }

      if (match) {
        const patch = { path: cleanPath };
        if (sizeBytes) patch.sizeBytes = sizeBytes;
        if (pageCount) patch.pageCount = pageCount;
        patch.modifiedAt = new Date().toISOString();
        this.updateBook(match.id, patch);
        return this.getBook(match.id);
      }

      return null;
    },

    getDb() {
      return db;
    },

    close() {
      return db.close();
    },

    transaction(fn) {
      return db.transaction(fn);
    },

    clearAllData() {
      const run = db.transaction(() => {
        db.exec(`
          DELETE FROM reading_history;
          DELETE FROM annotations;
          DELETE FROM notes;
          DELETE FROM bookmarks;
          DELETE FROM book_tags;
          DELETE FROM books;
          DELETE FROM folders;
          DELETE FROM tags;
          DELETE FROM library_state;
        `);
      });
      run();
    },

    exportAllData() {
      return {
        books: db.prepare('SELECT * FROM books ORDER BY id ASC').all(),
        folders: db.prepare('SELECT * FROM folders ORDER BY id ASC').all(),
        tags: db.prepare('SELECT * FROM tags ORDER BY id ASC').all(),
        bookTags: db.prepare('SELECT * FROM book_tags ORDER BY book_id ASC, tag_id ASC').all(),
        bookmarks: db.prepare('SELECT * FROM bookmarks ORDER BY id ASC').all(),
        notes: db.prepare('SELECT * FROM notes ORDER BY id ASC').all(),
        annotations: db.prepare('SELECT * FROM annotations ORDER BY id ASC').all(),
        readingHistory: db.prepare('SELECT * FROM reading_history ORDER BY id ASC').all(),
        libraryState: db.prepare('SELECT * FROM library_state ORDER BY key ASC').all()
      };
    },

    insertFullBook(row) {
      const params = {
        title: row.title || 'Untitled',
        author: row.author || null,
        path: row.path,
        cover_path: row.cover_path || row.coverPath || null,
        page_count: row.page_count ?? row.pageCount ?? null,
        size_bytes: row.size_bytes ?? row.sizeBytes ?? null,
        created_at: row.created_at || null,
        modified_at: row.modified_at || null,
        last_opened_at: row.last_opened_at || null,
        last_page: row.last_page ?? null,
        folder_id: row.folder_id ?? null,
        format: row.format || 'pdf',
        paginated_path: row.paginated_path || null,
        paginated_at: row.paginated_at || null,
        series_index: row.series_index ?? null,
        publisher: row.publisher || null,
        published_at: row.published_at || null,
        description: row.description || null,
        is_favorite: row.is_favorite ?? 0,
        shelf: row.shelf ?? null,
        genre: row.genre || null,
        subject: row.subject || null,
        category: row.category || null,
        subcategory: row.subcategory || null,
        sub_subcategory: row.sub_subcategory || null,
        source: row.source || 'local',
        remote_url: row.remote_url || null,
        remote_id: row.remote_id || null,
        remote_provider: row.remote_provider || null,
        remote_etag: row.remote_etag || null,
        origin: row.origin || 'local',
        storage_status: row.storage_status || 'unknown',
        storage_checked_at: row.storage_checked_at || null,
        offline_copy_path: row.offline_copy_path || null,
        offline_copy_at: row.offline_copy_at || null,
        offline_copy_bytes: row.offline_copy_bytes ?? null,
        offline_validator: row.offline_validator || null,
        offline_state: row.offline_state || 'none',
        offline_error: row.offline_error || null
      };
      const info = insertFullBookStmt.run(params);
      return Number(info.lastInsertRowid);
    },

    insertFolderExplicit(row) {
      const params = {
        name: row.name || 'Folder',
        parent_id: row.parent_id ?? null,
        kind: row.kind || 'collection',
        path: row.path || null,
        bookmark: row.bookmark || null,
        provider: row.provider || null,
        remote_id: row.remote_id || null,
        added_at: row.added_at || null,
        last_opened_at: row.last_opened_at || null
      };
      const info = insertFolderFullStmt.run(params);
      return Number(info.lastInsertRowid);
    },

    insertBookmarkExplicit(bookId, page, label = null, createdAt = null) {
      return Number(insertBookmarkExplicit.run(bookId, page, label, createdAt).lastInsertRowid);
    },

    insertNoteExplicit(bookId, page = null, content, createdAt = null) {
      return Number(insertNoteExplicit.run(bookId, page, content, createdAt).lastInsertRowid);
    },

    insertAnnotationExplicit(bookId, page, type, dataJson = null, createdAt = null) {
      return Number(insertAnnotationExplicit.run(bookId, page, type, dataJson, createdAt).lastInsertRowid);
    },

    insertHistoryExplicit(bookId, page, sessionStartedAt, recordedAt = null) {
      return Number(insertHistoryExplicit.run(bookId, page, sessionStartedAt, recordedAt).lastInsertRowid);
    },

    // ------------------------- finder provenance -------------------------

    recordFinderDownload(entry = {}) {
      const params = {
        book_id: entry.bookId != null ? entry.bookId : null,
        doi: entry.doi || null,
        arxiv_id: entry.arxivId || null,
        pmcid: entry.pmcid || null,
        provider: entry.provider || null,
        source_label: entry.sourceLabel || null,
        method: entry.method || null,
        pdf_url: entry.pdfUrl || null,
        final_url: entry.finalUrl || null,
        file_path: entry.filePath || null,
        bytes: entry.bytes != null ? entry.bytes : null,
        sha256: entry.sha256 || null,
        state: entry.state || 'pending',
        reason: entry.reason || null,
        error: entry.error || null,
        batch_id: entry.batchId || null,
        started_at: entry.startedAt || null,
        finished_at: entry.finishedAt || null
      };
      upsertFinderDownloadStmt.run(params);
      const row = params.book_id != null
        ? selectFinderByBookStmt.get(params.book_id)
        : null;
      return row || null;
    },

    listFinderDownloads(bookId) {
      return selectFinderByBookStmt.all(bookId);
    },

    getFinderDownload(id) {
      return selectFinderByIdStmt.get(id) || null;
    },

    getFinderDownloadBySha(sha256) {
      if (!sha256) return null;
      return selectFinderByShaStmt.get(sha256) || null;
    },

    getFinderDownloadByDoi(doi) {
      if (!doi) return null;
      return selectFinderByDoiStmt.get(doi) || null;
    },

    deleteFinderDownloads(bookId) {
      return deleteFinderByBookStmt.run(bookId).changes;
    },

    // ---------------- Research Discovery: catalogue, graph, queue --------------
    //
    // These live here rather than in a separate module so there is exactly one
    // owner of the schema. Statements go through `prepareCached`, which is the
    // same cache the rest of the file uses, so calling one of these repeatedly
    // costs a map lookup rather than a fresh compile.

    /** One catalogue paper by canonical key, with its JSON columns decoded. */
    getResearchPaper(canonicalKey) {
      if (!canonicalKey) return null;
      const row = prepareCached('SELECT * FROM research_papers WHERE canonical_key = ?').get(String(canonicalKey));
      return row ? mapResearchPaperRow(row) : null;
    },

    getResearchPaperByDoi(doi) {
      if (!doi) return null;
      const row = prepareCached('SELECT * FROM research_papers WHERE doi = ?').get(String(doi).toLowerCase());
      return row ? mapResearchPaperRow(row) : null;
    },

    getResearchPaperByArxiv(arxivId) {
      if (!arxivId) return null;
      const row = prepareCached('SELECT * FROM research_papers WHERE arxiv_id = ?').get(String(arxivId).toLowerCase());
      return row ? mapResearchPaperRow(row) : null;
    },

    /**
     * Insert or update a discovered paper.
     *
     * Merge semantics, deliberately: an incoming record never erases a field the
     * store already knows. A search result with no abstract must not blank the
     * abstract a citation pass already resolved. Identifier columns are filled
     * if absent, and `first_seen_at` is written once.
     */
    upsertResearchPaper(paper) {
      if (!paper || !paper.canonicalKey) return null;
      const existing = this.getResearchPaper(paper.canonicalKey) || {};
      const merged = {
        ...existing,
        ...paper,
        doi: paper.doi || existing.doi || null,
        arxivId: paper.arxivId || existing.arxivId || null,
        pmid: paper.pmid || existing.pmid || null,
        openalexId: paper.openalexId || existing.openalexId || null,
        semanticScholarId: paper.semanticScholarId || existing.semanticScholarId || null,
        firstSeenAt: existing.firstSeenAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      prepareCached(RESEARCH_UPSERT_PAPER_SQL).run(researchPaperParams(merged));
      for (const source of Array.isArray(merged.sources) ? merged.sources : []) {
        this.upsertResearchPaperSource(merged.canonicalKey, source);
      }
      return this.getResearchPaper(merged.canonicalKey);
    },

    /** Record one (paper, source, external id) triple. Re-running is harmless. */
    upsertResearchPaperSource(canonicalKey, source) {
      if (!canonicalKey || !source || !source.id) return null;
      prepareCached(`
        INSERT INTO research_paper_sources (paper_id, source_id, external_id, url, is_open_access, pdf_url, version, retrieved_at)
        VALUES (@paper_id, @source_id, @external_id, @url, @is_open_access, @pdf_url, @version, @retrieved_at)
        ON CONFLICT(paper_id, source_id) DO UPDATE SET
          external_id = COALESCE(excluded.external_id, research_paper_sources.external_id),
          url = COALESCE(excluded.url, research_paper_sources.url),
          pdf_url = COALESCE(excluded.pdf_url, research_paper_sources.pdf_url),
          is_open_access = MAX(excluded.is_open_access, research_paper_sources.is_open_access),
          version = COALESCE(excluded.version, research_paper_sources.version),
          retrieved_at = excluded.retrieved_at
      `).run({
        paper_id: String(canonicalKey),
        source_id: String(source.id),
        external_id: source.externalId ? String(source.externalId) : null,
        url: source.url || null,
        is_open_access: source.isOpenAccess ? 1 : 0,
        pdf_url: source.pdfUrl || null,
        version: source.version ? String(source.version) : null,
        retrieved_at: new Date().toISOString()
      });
      return true;
    },

    /** Sources that have reported a paper, for the attribution strip. */
    researchPaperSources(canonicalKey) {
      return prepareCached('SELECT * FROM research_paper_sources WHERE paper_id = ?')
        .all(String(canonicalKey))
        .map((row) => ({
          id: row.source_id,
          externalId: row.external_id,
          url: row.url,
          isOpenAccess: Boolean(row.is_open_access),
          pdfUrl: row.pdf_url,
          version: row.version,
          retrievedAt: row.retrieved_at
        }));
    },

    /** Catalogue search by title, venue or year, for the Explore tab. */
    queryResearchPapers(term, limit = 50) {
      const like = `%${String(term || '').replace(/[%_\\]/g, (m) => '\\' + m)}%`;
      return prepareCached(`
        SELECT * FROM research_papers
        WHERE title LIKE ? ESCAPE '\\' OR venue LIKE ? ESCAPE '\\' OR CAST(year AS TEXT) LIKE ? ESCAPE '\\'
        ORDER BY citation_count DESC NULLS LAST, year DESC NULLS LAST
        LIMIT ?
      `).all(like, like, like, Number(limit)).map(mapResearchPaperRow);
    },

    /** Recent catalogue additions, for Recent Discoveries. */
    recentResearchPapers(limit = 40) {
      return prepareCached('SELECT * FROM research_papers ORDER BY first_seen_at DESC LIMIT ?')
        .all(Number(limit)).map(mapResearchPaperRow);
    },

    researchPaperCount() {
      const row = prepareCached('SELECT COUNT(*) AS n FROM research_papers').get();
      return row ? Number(row.n) : 0;
    },

    /** Store one directed edge. The strongest observation of an edge wins. */
    upsertResearchEdge(edge) {
      if (!edge || !edge.from || !edge.to) return null;
      prepareCached(`
        INSERT INTO research_edges (from_key, to_key, kind, strength, evidence)
        VALUES (@from_key, @to_key, @kind, @strength, @evidence)
        ON CONFLICT(from_key, to_key, kind) DO UPDATE SET
          strength = MAX(excluded.strength, research_edges.strength),
          evidence = COALESCE(excluded.evidence, research_edges.evidence)
      `).run({
        from_key: String(edge.from),
        to_key: String(edge.to),
        kind: String(edge.kind),
        strength: Number.isFinite(Number(edge.strength)) ? Number(edge.strength) : 1,
        evidence: edge.evidence || null
      });
      return true;
    },

    /** Every edge touching one key in either direction. */
    researchEdgesAround(canonicalKey, limit = 200) {
      return prepareCached(`
        SELECT * FROM research_edges WHERE from_key = ? OR to_key = ? LIMIT ?
      `).all(String(canonicalKey), String(canonicalKey), Number(limit)).map((row) => ({
        from: row.from_key,
        to: row.to_key,
        kind: row.kind,
        strength: Number(row.strength),
        evidence: row.evidence
      }));
    },

    researchEdgeCount() {
      const row = prepareCached('SELECT COUNT(*) AS n FROM research_edges').get();
      return row ? Number(row.n) : 0;
    },

    /** Reading queue, newest priority first. Status filter optional. */
    researchQueueList(status = null, limit = 200) {
      const map = (rows) => rows.map(mapResearchQueueRow);
      if (status) {
        return map(prepareCached('SELECT * FROM research_queue WHERE status = ? ORDER BY priority DESC, added_at DESC LIMIT ?')
          .all(String(status), Number(limit)));
      }
      return map(prepareCached('SELECT * FROM research_queue ORDER BY priority DESC, added_at DESC LIMIT ?')
        .all(Number(limit)));
    },

    researchQueueGet(canonicalKey) {
      const row = prepareCached('SELECT * FROM research_queue WHERE canonical_key = ?').get(String(canonicalKey));
      return row ? mapResearchQueueRow(row) : null;
    },

    /**
     * Add or update a queue entry.
     *
     * `snapshot` holds the paper's display fields at the moment it was saved, so
     * a queued paper still renders if the source that found it is offline later.
     */
    upsertResearchQueue(entry) {
      if (!entry || !entry.canonicalKey) return null;
      prepareCached(`
        INSERT INTO research_queue (canonical_key, status, priority, note, book_id, snapshot, added_at, updated_at)
        VALUES (@canonical_key, @status, @priority, @note, @book_id, @snapshot, @now, @now)
        ON CONFLICT(canonical_key) DO UPDATE SET
          status = excluded.status,
          priority = excluded.priority,
          note = COALESCE(excluded.note, research_queue.note),
          book_id = COALESCE(excluded.book_id, research_queue.book_id),
          snapshot = COALESCE(excluded.snapshot, research_queue.snapshot),
          updated_at = excluded.updated_at
      `).run({
        canonical_key: String(entry.canonicalKey),
        status: entry.status || 'to-read',
        priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : 1,
        note: entry.note || null,
        book_id: entry.bookId == null ? null : Number(entry.bookId),
        snapshot: entry.snapshot ? JSON.stringify(entry.snapshot) : null,
        now: new Date().toISOString()
      });
      return this.researchQueueGet(entry.canonicalKey);
    },

    researchQueueRemove(canonicalKey) {
      return prepareCached('DELETE FROM research_queue WHERE canonical_key = ?').run(String(canonicalKey)).changes;
    },

    /** Interests, highest weight first — the raw material of the profile. */
    researchInterests() {
      return prepareCached('SELECT * FROM research_interests ORDER BY weight DESC, updated_at DESC')
        .all().map((row) => ({
          id: Number(row.id),
          domain: row.domain,
          weight: Number(row.weight),
          origin: row.origin,
          updatedAt: row.updated_at
        }));
    },

    researchInterestGet(domain) {
      const row = prepareCached('SELECT * FROM research_interests WHERE domain = ?').get(String(domain));
      return row ? { domain: row.domain, weight: Number(row.weight), origin: row.origin } : null;
    },

    upsertResearchInterest(domain, weight, origin = 'auto') {
      if (!domain) return null;
      prepareCached(`
        INSERT INTO research_interests (domain, weight, origin, created_at, updated_at)
        VALUES (@domain, @weight, @origin, @now, @now)
        ON CONFLICT(domain) DO UPDATE SET
          weight = excluded.weight,
          origin = excluded.origin,
          updated_at = excluded.updated_at
      `).run({
        domain: String(domain),
        weight: Number.isFinite(Number(weight)) ? Number(weight) : 1,
        origin,
        now: new Date().toISOString()
      });
      return true;
    },

    /** Audit trail. One row per discovery run / user action. */
    researchLogEvent(kind, record = {}) {
      const info = prepareCached(`
        INSERT INTO research_events (kind, canonical_key, domain, query, payload, created_at)
        VALUES (@kind, @canonical_key, @domain, @query, @payload, @now)
      `).run({
        kind: String(kind),
        canonical_key: record.canonicalKey || null,
        domain: record.domain || null,
        query: record.query || null,
        payload: record.payload ? JSON.stringify(record.payload) : null,
        now: new Date().toISOString()
      });
      return Number(info.lastInsertRowid);
    },

    researchEvents(kind = null, limit = 100) {
      const rows = kind
        ? prepareCached('SELECT * FROM research_events WHERE kind = ? ORDER BY created_at DESC LIMIT ?').all(String(kind), Number(limit))
        : prepareCached('SELECT * FROM research_events ORDER BY created_at DESC LIMIT ?').all(Number(limit));
      return rows.map((row) => ({
        id: Number(row.id),
        kind: row.kind,
        canonicalKey: row.canonical_key,
        domain: row.domain,
        query: row.query,
        payload: row.payload ? safeJsonParse(row.payload) : null,
        createdAt: row.created_at
      }));
    },

    clearResearchEvents() {
      const info = prepareCached('DELETE FROM research_events').run();
      return info.changes;
    },

    deleteResearchEvent(id) {
      const info = prepareCached('DELETE FROM research_events WHERE id = ?').run(Number(id));
      return info.changes > 0;
    },

    createResearchSession({ bookId, anchorKey, depth, status, profile }) {
      const info = prepareCached(`
        INSERT INTO research_sessions (book_id, anchor_key, depth, status, profile, created_at)
        VALUES (@book_id, @anchor_key, @depth, @status, @profile, @now)
      `).run({
        book_id: Number(bookId),
        anchor_key: anchorKey || null,
        depth: depth || 'standard',
        status: status || 'running',
        profile: profile ? JSON.stringify(profile) : null,
        now: new Date().toISOString()
      });
      return Number(info.lastInsertRowid);
    },

    updateResearchSession(sessionId, updates = {}) {
      const existing = this.getResearchSession(sessionId);
      if (!existing) return null;
      const merged = { ...existing, ...updates };
      prepareCached(`
        UPDATE research_sessions
        SET status = @status,
            payload = @payload,
            dedupe_keys = @dedupe_keys,
            papers_count = @papers_count,
            sources_count = @sources_count,
            error = @error,
            completed_at = @completed_at
        WHERE id = @id
      `).run({
        id: Number(sessionId),
        status: merged.status || 'done',
        payload: merged.payload ? (typeof merged.payload === 'string' ? merged.payload : JSON.stringify(merged.payload)) : null,
        dedupe_keys: merged.dedupeKeys ? JSON.stringify(merged.dedupeKeys) : null,
        papers_count: Number(merged.papersCount || 0),
        sources_count: Number(merged.sourcesCount || 0),
        error: merged.error || null,
        completed_at: merged.completedAt || new Date().toISOString()
      });
      return this.getResearchSession(sessionId);
    },

    getResearchSession(sessionId) {
      const row = prepareCached('SELECT * FROM research_sessions WHERE id = ?').get(Number(sessionId));
      if (!row) return null;
      return {
        id: Number(row.id),
        bookId: Number(row.book_id),
        anchorKey: row.anchor_key,
        depth: row.depth,
        status: row.status,
        profile: row.profile ? safeJsonParse(row.profile) : null,
        payload: row.payload ? safeJsonParse(row.payload) : null,
        dedupeKeys: row.dedupe_keys ? safeJsonParse(row.dedupe_keys) : [],
        papersCount: Number(row.papers_count || 0),
        sourcesCount: Number(row.sources_count || 0),
        error: row.error,
        createdAt: row.created_at,
        completedAt: row.completed_at
      };
    },

    latestResearchSession({ bookId, completedOnly = false }) {
      const sql = completedOnly
        ? "SELECT * FROM research_sessions WHERE book_id = ? AND status = 'done' ORDER BY id DESC LIMIT 1"
        : "SELECT * FROM research_sessions WHERE book_id = ? ORDER BY id DESC LIMIT 1";
      const row = prepareCached(sql).get(Number(bookId));
      if (!row) return null;
      return {
        id: Number(row.id),
        bookId: Number(row.book_id),
        anchorKey: row.anchor_key,
        depth: row.depth,
        status: row.status,
        profile: row.profile ? safeJsonParse(row.profile) : null,
        payload: row.payload ? safeJsonParse(row.payload) : null,
        dedupeKeys: row.dedupe_keys ? safeJsonParse(row.dedupe_keys) : [],
        papersCount: Number(row.papers_count || 0),
        sourcesCount: Number(row.sources_count || 0),
        error: row.error,
        createdAt: row.created_at,
        completedAt: row.completed_at
      };
    },

    countResearchSessions(bookId) {
      const row = prepareCached('SELECT COUNT(*) AS count FROM research_sessions WHERE book_id = ?').get(Number(bookId));
      return row ? Number(row.count) : 0;
    },

    /**
     * Record a discovery notification.
     *
     * The UNIQUE(canonical_key, kind) constraint is what stops the same paper
     * being announced every time a background run re-finds it. Returns null when
     * the notification already exists, so the caller knows it is not new.
     */
    addResearchNotification(entry) {
      if (!entry || !entry.canonicalKey || !entry.kind) return null;
      const existing = prepareCached('SELECT id FROM research_notifications WHERE canonical_key = ? AND kind = ?')
        .get(String(entry.canonicalKey), String(entry.kind));
      if (existing) return null;
      prepareCached(`
        INSERT INTO research_notifications (canonical_key, kind, title, reason, domain, status, created_at)
        VALUES (@canonical_key, @kind, @title, @reason, @domain, 'new', @now)
      `).run({
        canonical_key: String(entry.canonicalKey),
        kind: String(entry.kind),
        title: entry.title || null,
        reason: entry.reason || null,
        domain: entry.domain || null,
        now: new Date().toISOString()
      });
      return true;
    },

    researchNotifications(status = null, limit = 100) {
      const rows = status
        ? prepareCached('SELECT * FROM research_notifications WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(String(status), Number(limit))
        : prepareCached('SELECT * FROM research_notifications ORDER BY created_at DESC LIMIT ?').all(Number(limit));
      return rows.map((row) => ({
        id: Number(row.id),
        canonicalKey: row.canonical_key,
        kind: row.kind,
        title: row.title,
        reason: row.reason,
        domain: row.domain,
        status: row.status,
        createdAt: row.created_at
      }));
    },

    researchNotificationMarkAll(status) {
      return prepareCached("UPDATE research_notifications SET status = ? WHERE status = 'new'").run(String(status)).changes;
    },

    researchNotificationMark(id, status) {
      return prepareCached('UPDATE research_notifications SET status = ? WHERE id = ?').run(String(status), Number(id)).changes;
    },

    researchNotificationsClear() {
      return prepareCached('DELETE FROM research_notifications').run().changes;
    },

    /**
     * Export workspace & research tables for backup portability.
     * Probes `sqlite_master` so absent tables never throw.
     */
    exportWorkspaceTables() {
      const tableExists = (name) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
      );
      const readTable = (name, orderBy = '') => {
        if (!tableExists(name)) return [];
        const suffix = orderBy ? ` ORDER BY ${orderBy}` : '';
        return db.prepare(`SELECT * FROM ${name}${suffix}`).all();
      };
      return {
        workspace_snapshots: readTable('workspace_snapshots', 'created_at ASC'),
        collection_folders: readTable('collection_folders', 'created_at ASC'),
        research_collections: readTable('research_collections', 'created_at ASC'),
        collection_items: readTable('collection_items', 'position ASC, created_at ASC'),
        document_links: readTable('document_links', 'created_at ASC'),
        page_visits: readTable('page_visits', 'id ASC'),
        research_notes: readTable('research_notes', 'created_at ASC'),
        research_note_refs: readTable('research_note_refs', 'id ASC'),
        workspace_events: readTable('workspace_events', 'id ASC')
      };
    },

    /**
     * Restore workspace & research tables from a backup payload, remapping
     * book IDs through `bookIdMap`.
     */
    importWorkspaceTables(payload, { bookIdMap, strategy = 'merge' } = {}) {
      const counts = {
        workspace_snapshots: 0,
        collection_folders: 0,
        research_collections: 0,
        collection_items: 0,
        document_links: 0,
        page_visits: 0,
        research_notes: 0,
        research_note_refs: 0,
        workspace_events: 0,
        total: 0
      };
      if (!payload || typeof payload !== 'object') return counts;

      const tableExists = (name) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
      );
      const tableColumns = (name) => {
        if (!tableExists(name)) return new Set();
        return new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
      };
      const resolveBookId = (rawId) => {
        if (rawId == null) return null;
        if (!bookIdMap) return Number(rawId);
        if (bookIdMap instanceof Map) {
          if (bookIdMap.has(rawId)) return bookIdMap.get(rawId);
          if (bookIdMap.has(Number(rawId))) return bookIdMap.get(Number(rawId));
          if (bookIdMap.has(String(rawId))) return bookIdMap.get(String(rawId));
          return null;
        }
        if (typeof bookIdMap === 'object') {
          if (Object.prototype.hasOwnProperty.call(bookIdMap, rawId)) return bookIdMap[rawId];
          if (Object.prototype.hasOwnProperty.call(bookIdMap, String(rawId))) return bookIdMap[String(rawId)];
          return null;
        }
        return null;
      };
      const insertRow = (table, cols, row, conflictMode = 'IGNORE') => {
        const usable = cols.filter((c) => Object.prototype.hasOwnProperty.call(row, c) && row[c] !== undefined);
        if (!usable.length) return 0;
        const sql = `INSERT OR ${conflictMode} INTO ${table} (${usable.join(', ')}) VALUES (${usable.map((c) => `@${c}`).join(', ')})`;
        const params = {};
        for (const c of usable) params[c] = row[c];
        return db.prepare(sql).run(params).changes;
      };

      const isReplace = strategy === 'replace';
      const conflictMode = isReplace ? 'REPLACE' : 'IGNORE';

      const run = db.transaction(() => {
        if (isReplace) {
          for (const t of [
            'workspace_events',
            'page_visits',
            'research_note_refs',
            'research_notes_fts',
            'research_notes',
            'document_links',
            'collection_items',
            'research_collections',
            'collection_folders',
            'workspace_snapshots'
          ]) {
            if (tableExists(t)) db.prepare(`DELETE FROM ${t}`).run();
          }
        }

        if (Array.isArray(payload.workspace_snapshots) && tableExists('workspace_snapshots')) {
          const cols = [...tableColumns('workspace_snapshots')];
          for (const row of payload.workspace_snapshots) {
            if (!row || !row.id) continue;
            counts.workspace_snapshots += insertRow('workspace_snapshots', cols, row, conflictMode);
          }
        }

        if (Array.isArray(payload.collection_folders) && tableExists('collection_folders')) {
          const cols = [...tableColumns('collection_folders')];
          for (const row of payload.collection_folders) {
            if (!row || !row.id || !row.name) continue;
            counts.collection_folders += insertRow('collection_folders', cols, row, conflictMode);
          }
        }

        if (Array.isArray(payload.research_collections) && tableExists('research_collections')) {
          const cols = [...tableColumns('research_collections')];
          for (const row of payload.research_collections) {
            if (!row || !row.id || !row.name) continue;
            counts.research_collections += insertRow('research_collections', cols, row, conflictMode);
          }
        }

        if (Array.isArray(payload.collection_items) && tableExists('collection_items')) {
          const cols = [...tableColumns('collection_items')];
          for (const row of payload.collection_items) {
            if (!row || !row.id || !row.collection_id) continue;
            const next = { ...row };
            if (next.book_id != null) {
              const mapped = resolveBookId(next.book_id);
              if (mapped == null) {
                if ((next.kind || 'book') === 'book') continue;
                next.book_id = null;
              } else {
                if ((next.kind || 'book') === 'book' && (next.ref_id == null || String(next.ref_id) === String(next.book_id))) {
                  next.ref_id = String(mapped);
                }
                next.book_id = mapped;
              }
            }
            counts.collection_items += insertRow('collection_items', cols, next, conflictMode);
          }
        }

        if (Array.isArray(payload.document_links) && tableExists('document_links')) {
          const cols = [...tableColumns('document_links')];
          for (const row of payload.document_links) {
            if (!row || !row.id) continue;
            const next = { ...row };
            if (cols.includes('from_book_id') && next.from_book_id != null) {
              const mappedFrom = resolveBookId(next.from_book_id);
              if (mappedFrom == null) continue;
              next.from_book_id = mappedFrom;
            }
            if (cols.includes('to_book_id') && next.to_book_id != null) {
              const mappedTo = resolveBookId(next.to_book_id);
              if (mappedTo == null) continue;
              next.to_book_id = mappedTo;
            }
            if (cols.includes('book_id') && next.book_id != null) {
              const mappedBook = resolveBookId(next.book_id);
              if (mappedBook == null) continue;
              next.book_id = mappedBook;
            }
            counts.document_links += insertRow('document_links', cols, next, conflictMode);
          }
        }

        if (Array.isArray(payload.page_visits) && tableExists('page_visits')) {
          const cols = [...tableColumns('page_visits')].filter((c) => isReplace || c !== 'id');
          for (const row of payload.page_visits) {
            if (!row || row.book_id == null) continue;
            const mapped = resolveBookId(row.book_id);
            if (mapped == null) continue;
            const next = { ...row, book_id: mapped };
            counts.page_visits += insertRow('page_visits', cols, next, conflictMode);
          }
        }

        if (Array.isArray(payload.research_notes) && tableExists('research_notes')) {
          const cols = [...tableColumns('research_notes')];
          const hasFts = tableExists('research_notes_fts');
          for (const row of payload.research_notes) {
            if (!row || !row.id) continue;
            const next = { ...row };
            if (next.book_id != null) {
              next.book_id = resolveBookId(next.book_id);
            }
            const changed = insertRow('research_notes', cols, next, conflictMode);
            if (changed > 0 && hasFts) {
              db.prepare('DELETE FROM research_notes_fts WHERE note_id = ?').run(next.id);
              db.prepare('INSERT INTO research_notes_fts (note_id, title, body) VALUES (?, ?, ?)')
                .run(next.id, next.title || '', next.body || '');
            }
            counts.research_notes += changed;
          }
        }

        if (Array.isArray(payload.research_note_refs) && tableExists('research_note_refs')) {
          const cols = [...tableColumns('research_note_refs')].filter((c) => isReplace || c !== 'id');
          for (const row of payload.research_note_refs) {
            if (!row || !row.note_id) continue;
            const next = { ...row };
            if (next.book_id != null) {
              const mapped = resolveBookId(next.book_id);
              if (mapped == null) continue;
              next.book_id = mapped;
            }
            counts.research_note_refs += insertRow('research_note_refs', cols, next, conflictMode);
          }
        }

        if (Array.isArray(payload.workspace_events) && tableExists('workspace_events')) {
          const cols = [...tableColumns('workspace_events')].filter((c) => isReplace || c !== 'id');
          for (const row of payload.workspace_events) {
            if (!row || !row.kind) continue;
            counts.workspace_events += insertRow('workspace_events', cols, row, conflictMode);
          }
        }
      });

      run();
      counts.total = counts.workspace_snapshots
        + counts.collection_folders
        + counts.research_collections
        + counts.collection_items
        + counts.document_links
        + counts.page_visits
        + counts.research_notes
        + counts.research_note_refs
        + counts.workspace_events;
      return counts;
    },

    /**
     * Export extended core & subsystem tables (categories, book_assets,
     * paper_meta, publication_meta, book_page_texts, b5_*, reading_*,
     * cloud_*, ki_*) for complete backup portability.
     */
    exportExtendedTables({ bookIds = null, includeSubsystems = true, includeCloudLinks = true } = {}) {
      const tableExists = (name) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
      );
      const tableColumns = (name) => {
        if (!tableExists(name)) return new Set();
        return new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
      };
      const bookIdSet = Array.isArray(bookIds) ? new Set(bookIds.map(Number)) : null;
      const readTable = (name, { redactCols = null, filterByBookId = false } = {}) => {
        if (!tableExists(name)) return [];
        const rows = db.prepare(`SELECT * FROM ${name}`).all();
        const cols = tableColumns(name);
        return rows
          .filter((r) => {
            if (!bookIdSet || !filterByBookId) return true;
            if (cols.has('book_id') && r.book_id != null) return bookIdSet.has(Number(r.book_id));
            if (cols.has('from_book_id') && cols.has('to_book_id')) {
              return bookIdSet.has(Number(r.from_book_id)) && bookIdSet.has(Number(r.to_book_id));
            }
            return true;
          })
          .map((r) => {
            if (!redactCols) return r;
            const copy = { ...r };
            for (const c of redactCols) {
              if (Object.prototype.hasOwnProperty.call(copy, c)) copy[c] = null;
            }
            return copy;
          });
      };

      const out = {
        organize_runs: readTable('organize_runs'),
        categories: readTable('categories'),
        book_categories: readTable('book_categories', { filterByBookId: true }),
        book_assets: readTable('book_assets', { filterByBookId: true }),
        book_page_texts: readTable('book_page_texts', { filterByBookId: true }),
        paper_meta: readTable('paper_meta', { filterByBookId: true }),
        publication_meta: readTable('publication_meta', { filterByBookId: true })
      };

      if (includeCloudLinks) {
        for (const t of [
          'cloud_accounts',
          'cloud_items',
          'cloud_sync_runs',
          'cloud_conflicts',
          'cloud_duplicates',
          'cloud_hashes',
          'cloud_events'
        ]) {
          out[t] = readTable(t, {
            redactCols: ['access_token', 'refresh_token', 'token_json', 'credentials', 'secret'],
            filterByBookId: t === 'cloud_items' || t === 'cloud_conflicts' || t === 'cloud_duplicates'
          });
        }
      }

      if (includeSubsystems) {
        const subsystemTables = [
          'b5_note', 'b5_note_checklist',
          'b5_bookmark_folder', 'b5_bookmark', 'b5_bookmark_visit', 'b5_bookmark_position', 'b5_bookmark_link',
          'b5_tab', 'b5_tab_group', 'b5_tab_state',
          'b5_split_layout', 'b5_split_pane',
          'b5_concept_anchor', 'b5_link',
          'b5_selection', 'b5_selection_action',
          'reading_sessions', 'reading_events', 'reading_session_pages',
          'reading_page_stats', 'reading_document_stats', 'reading_day_stats',
          'reading_annotations', 'reading_goals', 'reading_milestones', 'reading_settings',
          'ki_concepts', 'ki_edges', 'ki_feedback', 'ki_search_history',
          'ki_saved_searches', 'ki_events', 'ki_mastery', 'ki_jobs'
        ];
        for (const t of subsystemTables) {
          out[t] = readTable(t, { filterByBookId: true });
        }
      }

      return out;
    },

    /**
     * Restore extended core & subsystem tables, remapping book_id, category_id,
     * and run_id through `bookIdMap`.
     */
    importExtendedTables(payload, { bookIdMap, strategy = 'merge', includeCloudLinks = true, includeSubsystems = true } = {}) {
      const stats = { tables: {}, total: 0 };
      if (!payload || typeof payload !== 'object') return stats;

      const tableExists = (name) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
      );
      const tableColumns = (name) => {
        if (!tableExists(name)) return new Set();
        return new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
      };
      const resolveBookId = (rawId) => {
        if (rawId == null) return null;
        if (!bookIdMap) return Number(rawId);
        if (bookIdMap instanceof Map) {
          if (bookIdMap.has(rawId)) return bookIdMap.get(rawId);
          if (bookIdMap.has(Number(rawId))) return bookIdMap.get(Number(rawId));
          if (bookIdMap.has(String(rawId))) return bookIdMap.get(String(rawId));
          return null;
        }
        return null;
      };
      const insertRow = (table, cols, row, conflictMode = 'IGNORE') => {
        const usable = cols.filter((c) => Object.prototype.hasOwnProperty.call(row, c) && row[c] !== undefined);
        if (!usable.length) return { changes: 0, lastInsertRowid: 0 };
        const sql = `INSERT OR ${conflictMode} INTO ${table} (${usable.join(', ')}) VALUES (${usable.map((c) => `@${c}`).join(', ')})`;
        const params = {};
        for (const c of usable) params[c] = row[c];
        const info = db.prepare(sql).run(params);
        return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
      };

      const isReplace = strategy === 'replace';
      const conflictMode = isReplace ? 'REPLACE' : 'IGNORE';

      const run = db.transaction(() => {
        if (isReplace) {
          const toClear = [
            'book_categories', 'categories', 'organize_runs',
            'book_assets', 'book_page_texts', 'paper_meta', 'publication_meta'
          ];
          if (includeCloudLinks) {
            toClear.push(
              'cloud_events', 'cloud_hashes', 'cloud_duplicates',
              'cloud_conflicts', 'cloud_sync_runs', 'cloud_items', 'cloud_accounts'
            );
          }
          if (includeSubsystems) {
            toClear.push(
              'b5_note_checklist', 'b5_note',
              'b5_bookmark_link', 'b5_bookmark_position', 'b5_bookmark_visit', 'b5_bookmark', 'b5_bookmark_folder',
              'b5_tab_state', 'b5_tab', 'b5_tab_group',
              'b5_split_pane', 'b5_split_layout',
              'b5_link', 'b5_concept_anchor',
              'b5_selection_action', 'b5_selection',
              'reading_settings', 'reading_milestones', 'reading_goals', 'reading_annotations',
              'reading_day_stats', 'reading_document_stats', 'reading_page_stats',
              'reading_session_pages', 'reading_events', 'reading_sessions',
              'ki_jobs', 'ki_mastery', 'ki_events', 'ki_saved_searches',
              'ki_search_history', 'ki_feedback', 'ki_edges', 'ki_concepts'
            );
          }
          for (const t of toClear) {
            if (tableExists(t)) db.prepare(`DELETE FROM ${t}`).run();
          }
        }

        // 1. organize_runs
        const runIdMap = new Map();
        if (Array.isArray(payload.organize_runs) && tableExists('organize_runs')) {
          const cols = [...tableColumns('organize_runs')].filter((c) => isReplace || c !== 'id');
          let n = 0;
          for (const row of payload.organize_runs) {
            if (!row) continue;
            const res = insertRow('organize_runs', cols, row, conflictMode);
            if (res.changes > 0) {
              n += res.changes;
              if (row.id != null) runIdMap.set(Number(row.id), isReplace ? Number(row.id) : res.lastInsertRowid);
            }
          }
          stats.tables.organize_runs = n;
          stats.total += n;
        }

        // 2. categories (parent-first topological insertion)
        const catIdMap = new Map();
        if (Array.isArray(payload.categories) && tableExists('categories')) {
          const cols = [...tableColumns('categories')].filter((c) => isReplace || c !== 'id');
          const rawCats = payload.categories;
          const visited = new Set();
          let n = 0;
          const insertCat = (cat) => {
            if (!cat || visited.has(cat.id)) return;
            visited.add(cat.id);
            if (cat.parent_id != null) {
              const parent = rawCats.find((c) => c.id === cat.parent_id);
              if (parent) insertCat(parent);
            }
            const next = { ...cat };
            next.parent_id = cat.parent_id != null ? (catIdMap.get(Number(cat.parent_id)) ?? null) : null;
            if (next.run_id != null && runIdMap.has(Number(next.run_id))) {
              next.run_id = runIdMap.get(Number(next.run_id));
            }
            if (!isReplace) {
              const existing = next.parent_id == null
                ? db.prepare('SELECT id FROM categories WHERE parent_id IS NULL AND name = ? COLLATE NOCASE').get(next.name)
                : db.prepare('SELECT id FROM categories WHERE parent_id = ? AND name = ? COLLATE NOCASE').get(next.parent_id, next.name);
              if (existing) {
                catIdMap.set(Number(cat.id), existing.id);
                return;
              }
            }
            const res = insertRow('categories', cols, next, conflictMode);
            if (res.changes > 0) {
              n += res.changes;
              catIdMap.set(Number(cat.id), isReplace ? Number(cat.id) : res.lastInsertRowid);
            }
          };
          for (const c of rawCats) insertCat(c);
          stats.tables.categories = n;
          stats.total += n;
        }

        // 3. book_categories
        if (Array.isArray(payload.book_categories) && tableExists('book_categories')) {
          const cols = [...tableColumns('book_categories')];
          let n = 0;
          for (const row of payload.book_categories) {
            if (!row) continue;
            const bId = resolveBookId(row.book_id);
            const cId = catIdMap.get(Number(row.category_id));
            if (bId == null || cId == null) continue;
            n += insertRow('book_categories', cols, { ...row, book_id: bId, category_id: cId }, 'IGNORE').changes;
          }
          stats.tables.book_categories = n;
          stats.total += n;
        }

        // 4. Generic book-linked & subsystem tables
        const genericTables = [
          'book_assets', 'book_page_texts', 'paper_meta', 'publication_meta'
        ];
        if (includeCloudLinks) {
          genericTables.push(
            'cloud_accounts', 'cloud_items', 'cloud_sync_runs',
            'cloud_conflicts', 'cloud_duplicates', 'cloud_hashes', 'cloud_events'
          );
        }
        if (includeSubsystems) {
          genericTables.push(
            'b5_note', 'b5_note_checklist',
            'b5_bookmark_folder', 'b5_bookmark', 'b5_bookmark_visit', 'b5_bookmark_position', 'b5_bookmark_link',
            'b5_tab_group', 'b5_tab', 'b5_tab_state',
            'b5_split_layout', 'b5_split_pane',
            'b5_concept_anchor', 'b5_link',
            'b5_selection', 'b5_selection_action',
            'reading_sessions', 'reading_events', 'reading_session_pages',
            'reading_page_stats', 'reading_document_stats', 'reading_day_stats',
            'reading_annotations', 'reading_goals', 'reading_milestones', 'reading_settings',
            'ki_concepts', 'ki_edges', 'ki_feedback', 'ki_search_history',
            'ki_saved_searches', 'ki_events', 'ki_mastery', 'ki_jobs'
          );
        }

        for (const t of genericTables) {
          const rows = payload[t];
          if (!Array.isArray(rows) || !rows.length || !tableExists(t)) continue;
          const allCols = [...tableColumns(t)];
          const hasAutoId = allCols.includes('id') && !isReplace;
          const cols = hasAutoId ? allCols.filter((c) => c !== 'id') : allCols;
          let n = 0;
          for (const row of rows) {
            if (!row || typeof row !== 'object') continue;
            const next = { ...row };
            if (allCols.includes('book_id') && next.book_id != null) {
              const mapped = resolveBookId(next.book_id);
              if (mapped == null) continue;
              next.book_id = mapped;
            }
            if (allCols.includes('from_book_id') && next.from_book_id != null) {
              const mappedFrom = resolveBookId(next.from_book_id);
              if (mappedFrom == null) continue;
              next.from_book_id = mappedFrom;
            }
            if (allCols.includes('to_book_id') && next.to_book_id != null) {
              const mappedTo = resolveBookId(next.to_book_id);
              if (mappedTo == null) continue;
              next.to_book_id = mappedTo;
            }
            n += insertRow(t, cols, next, conflictMode).changes;
          }
          stats.tables[t] = n;
          stats.total += n;
        }
      });

      run();
      return stats;
    }
  };

  return store;
}

/**
 * The catalogue upsert, as a statement-cache key.
 *
 * Kept as a constant rather than open-coded because `upsertResearchPaper` is the
 * hottest write in the research layer and the SQL must not drift between the
 * parameter builder and the statement.
 */
const RESEARCH_UPSERT_PAPER_SQL = `
  INSERT INTO research_papers (
    canonical_key, doi, arxiv_id, pmid, openalex_id, semantic_scholar_id,
    title, title_norm, authors, abstract, year, published, venue, publisher, kind,
    domains, keywords, concepts, methodology, problems, references_json,
    citation_count, influential_citation_count, reference_count,
    is_open_access, pdf_url, landing_url, license, version, embedding, embedding_model,
    first_seen_at, updated_at
  ) VALUES (
    @canonical_key, @doi, @arxiv_id, @pmid, @openalex_id, @semantic_scholar_id,
    @title, @title_norm, @authors, @abstract, @year, @published, @venue, @publisher, @kind,
    @domains, @keywords, @concepts, @methodology, @problems, @references_json,
    @citation_count, @influential_citation_count, @reference_count,
    @is_open_access, @pdf_url, @landing_url, @license, @version, @embedding, @embedding_model,
    @first_seen_at, @updated_at
  )
  ON CONFLICT(canonical_key) DO UPDATE SET
    doi = COALESCE(excluded.doi, research_papers.doi),
    arxiv_id = COALESCE(excluded.arxiv_id, research_papers.arxiv_id),
    pmid = COALESCE(excluded.pmid, research_papers.pmid),
    openalex_id = COALESCE(excluded.openalex_id, research_papers.openalex_id),
    semantic_scholar_id = COALESCE(excluded.semantic_scholar_id, research_papers.semantic_scholar_id),
    title = excluded.title,
    title_norm = excluded.title_norm,
    authors = excluded.authors,
    abstract = COALESCE(excluded.abstract, research_papers.abstract),
    year = COALESCE(excluded.year, research_papers.year),
    published = COALESCE(excluded.published, research_papers.published),
    venue = COALESCE(excluded.venue, research_papers.venue),
    publisher = COALESCE(excluded.publisher, research_papers.publisher),
    kind = COALESCE(excluded.kind, research_papers.kind),
    domains = COALESCE(excluded.domains, research_papers.domains),
    keywords = COALESCE(excluded.keywords, research_papers.keywords),
    concepts = COALESCE(excluded.concepts, research_papers.concepts),
    methodology = COALESCE(excluded.methodology, research_papers.methodology),
    problems = COALESCE(excluded.problems, research_papers.problems),
    references_json = COALESCE(excluded.references_json, research_papers.references_json),
    citation_count = COALESCE(excluded.citation_count, research_papers.citation_count),
    influential_citation_count = COALESCE(excluded.influential_citation_count, research_papers.influential_citation_count),
    reference_count = COALESCE(excluded.reference_count, research_papers.reference_count),
    is_open_access = MAX(excluded.is_open_access, research_papers.is_open_access),
    pdf_url = COALESCE(excluded.pdf_url, research_papers.pdf_url),
    landing_url = COALESCE(excluded.landing_url, research_papers.landing_url),
    license = COALESCE(excluded.license, research_papers.license),
    version = COALESCE(excluded.version, research_papers.version),
    embedding = COALESCE(excluded.embedding, research_papers.embedding),
    embedding_model = COALESCE(excluded.embedding_model, research_papers.embedding_model),
    updated_at = excluded.updated_at
`;

/** Bind parameters for the catalogue upsert. */
function researchPaperParams(paper) {
  const json = (value) => (value == null ? null : JSON.stringify(value));
  return {
    canonical_key: String(paper.canonicalKey),
    doi: paper.doi ? String(paper.doi).toLowerCase() : null,
    arxiv_id: paper.arxivId ? String(paper.arxivId).toLowerCase() : null,
    pmid: paper.pmid ? String(paper.pmid) : null,
    openalex_id: paper.openalexId || null,
    semantic_scholar_id: paper.semanticScholarId || null,
    title: paper.title || '',
    title_norm: paper.titleNorm || normalizeTitleForStore(paper.title),
    authors: json(paper.authors || []),
    abstract: paper.abstract || null,
    year: Number.isFinite(Number(paper.year)) ? Number(paper.year) : null,
    published: paper.published || null,
    venue: paper.venue || null,
    publisher: paper.publisher || null,
    kind: paper.kind || null,
    domains: json(paper.domains || []),
    keywords: json(paper.keywords || []),
    concepts: json(paper.concepts || []),
    methodology: paper.methodology ? json(paper.methodology) : null,
    problems: json(paper.problems || []),
    references_json: json(paper.references || []),
    citation_count: Number.isFinite(Number(paper.citationCount)) ? Number(paper.citationCount) : null,
    influential_citation_count: Number.isFinite(Number(paper.influentialCitationCount)) ? Number(paper.influentialCitationCount) : null,
    reference_count: Number.isFinite(Number(paper.referenceCount)) ? Number(paper.referenceCount) : null,
    is_open_access: paper.isOpenAccess ? 1 : 0,
    pdf_url: paper.pdfUrl || null,
    landing_url: paper.landingUrl || null,
    license: paper.license || null,
    version: paper.version ? String(paper.version) : null,
    embedding: paper.embedding ? JSON.stringify({ model: paper.embedding.model, vector: paper.embedding.vector }) : null,
    embedding_model: paper.embedding ? paper.embedding.model : null,
    first_seen_at: paper.firstSeenAt || new Date().toISOString(),
    updated_at: paper.updatedAt || new Date().toISOString()
  };
}

/** Row → paper. JSON columns tolerate a NULL or a legacy plain string. */
function mapResearchPaperRow(row) {
  if (!row) return null;
  const parse = (value, fallback) => {
    if (value == null) return fallback;
    if (typeof value !== 'string') return value;
    return safeJsonParse(value, fallback);
  };
  return {
    canonicalKey: row.canonical_key,
    doi: row.doi,
    arxivId: row.arxiv_id,
    pmid: row.pmid,
    openalexId: row.openalex_id,
    semanticScholarId: row.semantic_scholar_id,
    title: row.title,
    titleNorm: row.title_norm,
    authors: parse(row.authors, []),
    abstract: row.abstract,
    year: row.year == null ? null : Number(row.year),
    published: row.published,
    venue: row.venue,
    publisher: row.publisher,
    kind: row.kind,
    domains: parse(row.domains, []),
    keywords: parse(row.keywords, []),
    concepts: parse(row.concepts, []),
    methodology: parse(row.methodology, null),
    problems: parse(row.problems, []),
    references: parse(row.references_json, []),
    citationCount: row.citation_count == null ? null : Number(row.citation_count),
    influentialCitationCount: row.influential_citation_count == null ? null : Number(row.influential_citation_count),
    referenceCount: row.reference_count == null ? null : Number(row.reference_count),
    isOpenAccess: Boolean(row.is_open_access),
    pdfUrl: row.pdf_url,
    landingUrl: row.landing_url,
    license: row.license,
    version: row.version,
    embedding: row.embedding ? parse(row.embedding, null) : null,
    embeddingModel: row.embedding_model,
    firstSeenAt: row.first_seen_at,
    updatedAt: row.updated_at,
    stored: true
  };
}

function mapResearchQueueRow(row) {
  if (!row) return null;
  return {
    canonicalKey: row.canonical_key,
    status: row.status,
    priority: Number(row.priority),
    note: row.note,
    bookId: row.book_id == null ? null : Number(row.book_id),
    snapshot: row.snapshot ? safeJsonParse(row.snapshot, null) : null,
    addedAt: row.added_at,
    updatedAt: row.updated_at
  };
}

/** Parse stored JSON without throwing on a corrupt row. */
function safeJsonParse(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch (err) {
    return fallback;
  }
}

/** Title text folded for matching; mirrors the research layer's normaliser. */
function normalizeTitleForStore(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { createStore };
