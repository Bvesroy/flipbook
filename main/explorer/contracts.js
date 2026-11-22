/* ============================================================================
   Library Explorer — the contract.

   Everything in this folder and in `renderer/explorer/` is built against the
   constants and shapes in this file. It is deliberately free of Electron, of
   the filesystem and of SQL: it can be required by a unit test, by a service,
   or by a renderer contract check without starting anything.

   One rule governs the whole feature, and it is the reason this module exists
   at all: **there is no second document model.** A document in the Explorer is
   a row in `books`. The Explorer adds columns that describe how a row was
   indexed and how it is being read; it never copies a row into a parallel
   table, and every view (grid, list, folders, categories, graph, timeline)
   reads the same shape produced by `query-service.js`.
   ========================================================================== */

/** The three sections of the Explorer, in the order they are shown. */
const SCOPES = Object.freeze([
  { id: 'offline', label: 'Offline', icon: 'download', hint: 'Documents stored on this Mac' },
  { id: 'cloud', label: 'Cloud', icon: 'cloud', hint: 'Documents in connected storage' },
  { id: 'all', label: 'All Files', icon: 'books', hint: 'Everything, from every source' }
]);
const SCOPE_IDS = Object.freeze(SCOPES.map((s) => s.id));

/** The six viewing modes. They are views over one result set, not six lists. */
const VIEW_MODES = Object.freeze([
  { id: 'grid', label: 'Grid', icon: 'grid' },
  { id: 'list', label: 'List', icon: 'list' },
  { id: 'folders', label: 'Folders', icon: 'folder' },
  { id: 'categories', label: 'Categories', icon: 'tree' },
  { id: 'graph', label: 'Graph', icon: 'share' },
  { id: 'timeline', label: 'Timeline', icon: 'history' },
  { id: 'insights', label: 'Insights', icon: 'chart' }
]);
const VIEW_MODE_IDS = Object.freeze(VIEW_MODES.map((v) => v.id));

/** Sort keys the Explorer accepts. `column` is resolved by the query service. */
const SORT_KEYS = Object.freeze({
  title: { label: 'Name', column: 'title COLLATE NOCASE', defaultOrder: 'asc' },
  author: { label: 'Author', column: "author COLLATE NOCASE", defaultOrder: 'asc' },
  size: { label: 'Size', column: 'size_bytes', defaultOrder: 'desc' },
  added: { label: 'Date Added', column: 'created_at', defaultOrder: 'desc' },
  modified: { label: 'Date Modified', column: 'modified_at', defaultOrder: 'desc' },
  opened: { label: 'Last Read', column: 'last_opened_at', defaultOrder: 'desc' },
  published: { label: 'Year', column: 'published_at', defaultOrder: 'desc' },
  pages: { label: 'Pages', column: 'page_count', defaultOrder: 'desc' },
  progress: { label: 'Progress', column: 'progress', defaultOrder: 'desc' },
  type: { label: 'File Type', column: 'format COLLATE NOCASE', defaultOrder: 'asc' }
});
const SORT_KEY_IDS = Object.freeze(Object.keys(SORT_KEYS));

/** Reading states. `null` in the column means "derive it from progress". */
const READING_STATES = Object.freeze(['unread', 'started', 'in-progress', 'completed', 'paused', 'archived']);
const READING_STATE_LABELS = Object.freeze({
  unread: 'Unread',
  started: 'Started',
  'in-progress': 'In Progress',
  completed: 'Completed',
  paused: 'Paused',
  archived: 'Archived'
});

/** Sync states describe the relationship between this row and its bytes. */
const SYNC_STATES = Object.freeze(['local', 'synced', 'pending', 'conflict', 'remote-only', 'error']);
const SYNC_STATE_LABELS = Object.freeze({
  local: 'On this Mac',
  synced: 'Synced',
  pending: 'Pending',
  conflict: 'Conflict',
  'remote-only': 'Cloud only',
  error: 'Unavailable'
});

/**
 * Document kinds. These are *derived* from format plus metadata; the column
 * exists so a user can correct one, not so the importer has to guess twice.
 */
const DOC_TYPES = Object.freeze(['paper', 'book', 'note', 'document']);
const DOC_TYPE_LABELS = Object.freeze({
  paper: 'Paper',
  book: 'Book',
  note: 'Note',
  document: 'Document'
});

/** Extensions the indexer will claim as Flipbook documents. */
const SUPPORTED_EXTENSIONS = Object.freeze([
  'pdf', 'epub', 'mobi', 'azw', 'azw3', 'djvu', 'fb2',
  'md', 'markdown', 'txt', 'rtf', 'html', 'htm', 'tex', 'docx', 'doc'
]);
const SUPPORTED_EXTENSION_SET = new Set(SUPPORTED_EXTENSIONS);

/** Extensions that are books even without publication metadata. */
const BOOK_EXTENSIONS = new Set(['epub', 'mobi', 'azw', 'azw3', 'djvu', 'fb2']);
/** Extensions that are notes/documents. */
const NOTE_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'rtf', 'html', 'htm', 'tex']);

/**
 * Directories never descended into while indexing. `.git` and `node_modules`
 * are the two that actually burn time; the rest are macOS noise that would
 * otherwise add thousands of permission errors to a scan report.
 */
const SKIP_DIRECTORY_NAMES = Object.freeze([
  '.git', '.hg', '.svn', 'node_modules', '.Trash', '.cache', '.npm', '.yarn',
  'Library', '.DS_Store', '__MACOSX', '.flipbook', 'dist', 'build'
]);
const SKIP_DIRECTORY_SET = new Set(SKIP_DIRECTORY_NAMES);

/** Guard rails for a scan: a runaway walk is a hang, not a feature. */
const SCAN_LIMITS = Object.freeze({
  maxDepth: 12,
  maxFiles: 50000,
  maxMilliseconds: 120000,
  batchSize: 200
});

/**
 * Filter keys accepted by `snapshot()`. Anything not in this list is ignored by
 * the query service rather than silently turned into SQL.
 */
const FILTER_KEYS = Object.freeze([
  'categoryId', 'category', 'subcategory', 'subject', 'author', 'publisher',
  'year', 'yearFrom', 'yearTo', 'fileType', 'docType', 'tag', 'readingState',
  'syncState', 'folderId', 'dirPath', 'favorite', 'addedWithinDays',
  'openedWithinDays', 'smartCollectionId'
]);

/**
 * Smart-collection rule language.
 *
 * A rule is `{ match: 'all' | 'any', conditions: [{ field, op, value }] }`.
 * `field` is one of CONDITION_FIELDS; `op` is one of CONDITION_OPS. The query
 * service compiles rules to SQL, so a rule the user types can never be handed
 * to the database as text.
 */
const CONDITION_FIELDS = Object.freeze([
  'category', 'subcategory', 'author', 'publisher', 'tag', 'docType',
  'format', 'year', 'readingState', 'syncState', 'progress',
  'addedWithinDays', 'openedWithinDays', 'notesMin'
]);
const CONDITION_OPS = Object.freeze(['eq', 'contains', 'in', 'gte', 'lte', 'between']);

/**
 * The smart collections shipped as seeds. They are examples of the rule
 * language, not hardcoded categories: every one of them is an ordinary row in
 * `explorer_smart_collections` that the user can rename, re-rule or delete.
 */
const SEED_SMART_COLLECTIONS = Object.freeze([
  {
    name: 'Artificial Intelligence',
    icon: 'sparkles',
    color: null,
    rule: { match: 'any', conditions: [
      { field: 'category', op: 'contains', value: 'Artificial Intelligence' },
      { field: 'tag', op: 'contains', value: 'machine learning' }
    ] }
  },
  {
    name: 'Robotics',
    icon: 'gear',
    color: null,
    rule: { match: 'any', conditions: [
      { field: 'category', op: 'contains', value: 'Robotics' },
      { field: 'tag', op: 'contains', value: 'robotics' }
    ] }
  },
  {
    name: 'Aerospace Engineering',
    icon: 'compass',
    color: null,
    rule: { match: 'any', conditions: [
      { field: 'category', op: 'contains', value: 'Aerospace' },
      { field: 'tag', op: 'contains', value: 'aerospace' }
    ] }
  },
  {
    name: 'Physics',
    icon: 'flask',
    color: null,
    rule: { match: 'any', conditions: [
      { field: 'category', op: 'contains', value: 'Physics' },
      { field: 'tag', op: 'contains', value: 'physics' }
    ] }
  },
  {
    name: 'Mathematics',
    icon: 'grid',
    color: null,
    rule: { match: 'any', conditions: [
      { field: 'category', op: 'contains', value: 'Mathematics' },
      { field: 'tag', op: 'contains', value: 'mathematics' }
    ] }
  },
  {
    name: 'Unread Papers',
    icon: 'book',
    color: null,
    rule: { match: 'all', conditions: [
      { field: 'readingState', op: 'eq', value: 'unread' },
      { field: 'docType', op: 'eq', value: 'paper' }
    ] }
  },
  {
    name: 'Currently Reading',
    icon: 'bookmark',
    color: null,
    rule: { match: 'all', conditions: [
      { field: 'readingState', op: 'in', value: ['started', 'in-progress'] }
    ] }
  },
  {
    name: 'Recently Completed',
    icon: 'check',
    color: null,
    rule: { match: 'all', conditions: [
      { field: 'readingState', op: 'eq', value: 'completed' },
      { field: 'openedWithinDays', op: 'lte', value: 30 }
    ] }
  },
  {
    name: 'Most Referenced',
    icon: 'highlight',
    color: null,
    rule: { match: 'all', conditions: [
      { field: 'notesMin', op: 'gte', value: 3 }
    ] }
  }
]);

/** IPC channel names. One namespace, one owner. */
const CHANNELS = Object.freeze({
  status: 'explorer:status',
  indexRun: 'explorer:index:run',
  indexCancel: 'explorer:index:cancel',
  snapshot: 'explorer:snapshot',
  facets: 'explorer:facets',
  timeline: 'explorer:timeline',
  stats: 'explorer:stats',
  folders: 'explorer:folders',
  categories: 'explorer:categories',
  graph: 'explorer:graph',
  duplicates: 'explorer:duplicates',
  organizeMove: 'explorer:organize:move',
  organizeMoveToDirectory: 'explorer:organize:moveToDirectory',
  organizeRename: 'explorer:organize:rename',
  organizeRenameFile: 'explorer:organize:renameFile',
  organizeBatch: 'explorer:organize:batch',
  organizeTrash: 'explorer:organize:trash',
  organizeRestore: 'explorer:organize:restore',
  trashList: 'explorer:trash:list',
  collectionsList: 'explorer:collections:list',
  collectionsCreate: 'explorer:collections:create',
  collectionsUpdate: 'explorer:collections:update',
  collectionsDelete: 'explorer:collections:delete',
  collectionsResolve: 'explorer:collections:resolve',
  open: 'explorer:open',
  reveal: 'explorer:reveal'
});

/**
 * Derive the reading state of a row.
 *
 * An explicit value wins, because a user who marked a book paused meant it.
 * Otherwise the state is a fact about progress, not a stored opinion: a row
 * that was never opened is unread, even if it was imported a year ago.
 */
function deriveReadingState(row) {
  if (!row) return 'unread';
  const explicit = row.reading_state;
  if (explicit && READING_STATES.includes(explicit)) return explicit;

  const total = Number(row.page_count) || 0;
  const page = Number(row.last_page) || 0;
  if (total > 0 && page >= total) return 'completed';
  if (page > 0) return 'in-progress';
  if (row.last_opened_at) return 'started';
  return 'unread';
}

/** Progress 0..1. Kept here so every view and the SQL facets agree. */
function deriveProgress(row) {
  if (!row) return 0;
  const total = Number(row.page_count) || 0;
  if (!total) return 0;
  const page = Number(row.last_page) || 0;
  if (!page) return 0;
  return Math.max(0, Math.min(1, page / total));
}

/**
 * Derive the sync state of a row.
 *
 * This is a projection of columns that already exist (`origin`, `offline_state`,
 * `storage_status`), not a new truth. A cloud row with a verified offline copy
 * is `synced`; a cloud row without one is `remote-only`; a local row whose file
 * is gone is `error` — the one state the Explorer must never hide, because it
 * is the difference between "open it" and "find it".
 */
function deriveSyncState(row) {
  if (!row) return 'error';
  const explicit = row.sync_state;
  if (explicit && SYNC_STATES.includes(explicit)) return explicit;

  if (row.storage_status === 'missing') return 'error';
  const remote = row.origin === 'remote' || row.source === 'remote';
  if (!remote) return 'local';

  const offline = row.offline_state;
  if (offline === 'complete') return 'synced';
  if (offline === 'downloading') return 'pending';
  if (offline === 'stale') return 'conflict';
  return 'remote-only';
}

/** Derive the document kind from format and the metadata a paper carries. */
function deriveDocType(row, meta) {
  if (!row) return 'document';
  if (row.doc_type && DOC_TYPES.includes(row.doc_type)) return row.doc_type;

  const format = String(row.format || '').toLowerCase();
  if (BOOK_EXTENSIONS.has(format)) return 'book';
  if (NOTE_EXTENSIONS.has(format)) return 'note';
  if (format === 'pdf') {
    const isPaper = Boolean(
      (meta && (meta.arxiv_id || meta.doi || meta.venue || meta.citation_count)) ||
      row.genre === 'paper' ||
      (row.remote_provider === 'arxiv')
    );
    return isPaper ? 'paper' : 'document';
  }
  return 'document';
}

/**
 * Stable public identifier for a row.
 *
 * `books.id` is the identity; `doc_uid` is the same identity written down in a
 * form that survives a move, a rename and a re-index — which is exactly what a
 * saved view, a smart collection or an external tool needs to hold on to. It is
 * deterministic (`fbk-` + the row id in hex) so restoring a backup produces the
 * same ids rather than a fresh set of random ones.
 */
function docUid(row) {
  if (!row) return null;
  if (row.doc_uid) return row.doc_uid;
  const id = Number(row.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  return `fbk-${id.toString(16).padStart(8, '0')}`;
}

/** Which of the three sections a row belongs to. One answer, used everywhere. */
function scopeOf(row) {
  if (!row) return 'offline';
  return row.origin === 'remote' || row.source === 'remote' ? 'cloud' : 'offline';
}

/** Does this row belong in `scope`? `all` is the union, with no dedupe here. */
function inScope(row, scope) {
  if (scope === 'all') return true;
  return scopeOf(row) === scope;
}

/**
 * The canonical row shape every view receives.
 *
 * A view must be able to render from this alone: no view is allowed to reach
 * back into SQLite for a missing field, because that is how six views end up
 * disagreeing about the same document.
 */
function describeDocument(row, extra = {}) {
  const progress = deriveProgress(row);
  return {
    id: row.id,
    docUid: docUid(row),
    title: row.title,
    author: row.author || null,
    path: row.path || null,
    origin: row.origin || (row.source === 'remote' ? 'remote' : 'local'),
    scope: scopeOf(row),
    source: row.source || 'local',
    remoteProvider: row.remote_provider || null,
    remoteId: row.remote_id || null,
    remoteUrl: row.remote_url || null,
    format: row.format || 'pdf',
    docType: deriveDocType(row, extra.meta),
    coverPath: row.cover_path || null,
    thumbnail: extra.thumbnail || row.cover_path || null,
    sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
    pageCount: row.page_count == null ? null : Number(row.page_count),
    lastPage: row.last_page == null ? null : Number(row.last_page),
    progress,
    readingState: deriveReadingState(row),
    syncState: deriveSyncState(row),
    storageStatus: row.storage_status || 'unknown',
    offlineState: row.offline_state || 'none',
    favorite: Boolean(row.is_favorite),
    folderId: row.folder_id == null ? null : row.folder_id,
    categoryId: extra.categoryId == null ? null : extra.categoryId,
    category: row.category || null,
    subcategory: row.subcategory || null,
    subSubcategory: row.sub_subcategory || null,
    subject: row.subject || null,
    tags: Array.isArray(extra.tags) ? extra.tags : [],
    publisher: row.publisher || null,
    publishedAt: row.published_at || null,
    year: yearOf(row.published_at),
    description: row.description || null,
    genre: row.genre || null,
    addedAt: row.created_at || null,
    modifiedAt: row.modified_at || null,
    openedAt: row.last_opened_at || null,
    indexedAt: row.indexed_at || null,
    notes: extra.notes == null ? 0 : Number(extra.notes),
    annotations: extra.annotations == null ? 0 : Number(extra.annotations),
    duplicates: extra.duplicates || null
  };
}

function yearOf(value) {
  if (!value) return null;
  const match = String(value).match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  return match ? Number(match[1]) : null;
}

/** Human-readable byte size. Used by the list view and the inspector. */
function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** Is this path something the indexer should claim? */
function isSupportedFile(filePath) {
  const ext = String(filePath || '').split('.').pop().toLowerCase();
  return SUPPORTED_EXTENSION_SET.has(ext);
}

/** Validate a smart-collection rule. Returns `{ ok, reason }`. */
function validateRule(rule) {
  if (!rule || typeof rule !== 'object') return { ok: false, reason: 'A rule object is required.' };
  const match = rule.match === 'any' ? 'any' : 'all';
  if (rule.match && !['all', 'any'].includes(rule.match)) {
    return { ok: false, reason: 'match must be "all" or "any".' };
  }
  if (!Array.isArray(rule.conditions) || rule.conditions.length === 0) {
    return { ok: false, reason: 'A smart collection needs at least one condition.' };
  }
  for (const condition of rule.conditions) {
    if (!condition || typeof condition !== 'object') return { ok: false, reason: 'Each condition must be an object.' };
    if (!CONDITION_FIELDS.includes(condition.field)) {
      return { ok: false, reason: `Unknown condition field: ${condition.field}` };
    }
    if (!CONDITION_OPS.includes(condition.op)) {
      return { ok: false, reason: `Unknown condition operator: ${condition.op}` };
    }
    if (condition.value === undefined || condition.value === null || condition.value === '') {
      return { ok: false, reason: `Condition "${condition.field}" needs a value.` };
    }
    if (condition.op === 'between' && !Array.isArray(condition.value)) {
      return { ok: false, reason: 'between needs a [min, max] value.' };
    }
    if (condition.op === 'in' && !Array.isArray(condition.value)) {
      return { ok: false, reason: 'in needs a list value.' };
    }
  }
  return { ok: true, rule: { match, conditions: rule.conditions } };
}

module.exports = {
  SCOPES,
  SCOPE_IDS,
  VIEW_MODES,
  VIEW_MODE_IDS,
  SORT_KEYS,
  SORT_KEY_IDS,
  READING_STATES,
  READING_STATE_LABELS,
  SYNC_STATES,
  SYNC_STATE_LABELS,
  DOC_TYPES,
  DOC_TYPE_LABELS,
  SUPPORTED_EXTENSIONS,
  SUPPORTED_EXTENSION_SET,
  BOOK_EXTENSIONS,
  NOTE_EXTENSIONS,
  SKIP_DIRECTORY_NAMES,
  SKIP_DIRECTORY_SET,
  SCAN_LIMITS,
  FILTER_KEYS,
  CONDITION_FIELDS,
  CONDITION_OPS,
  SEED_SMART_COLLECTIONS,
  CHANNELS,
  deriveReadingState,
  deriveProgress,
  deriveSyncState,
  deriveDocType,
  docUid,
  scopeOf,
  inScope,
  describeDocument,
  yearOf,
  formatBytes,
  isSupportedFile,
  validateRule
};
