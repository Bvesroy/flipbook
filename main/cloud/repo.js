/* ============================================================================
   Cloud Explorer: schema and the only SQL that touches cloud tables.

   One connection, one transaction domain. The repo is constructed inside
   `createStore` (`store.cloud`) with that store's better-sqlite3 handle, so a
   cloud write and a library write can share a transaction and there is never a
   second connection racing WAL against the library.

   Tables, and why each exists:

     cloud_accounts   one row per authorised account. Holds the *cursor* and the
                      sync state; never holds a token (the vault does).
     cloud_items      one row per provider object, folders included. This is the
                      authoritative record of the provider's tree: `path` is the
                      original folder structure, `parent_remote_id` is the
                      parent, and nothing here is ever rewritten by an AI pass.
     cloud_sync_runs  one row per attempted sync. A run that fails writes a row
                      with its error, so "when did this last work" is a query
                      rather than a guess.
     cloud_conflicts  one row per unresolved disagreement between the provider
                      and the local copy. Nothing overwrites a cloud file on the
                      strength of a timestamp; a row here is the alternative.
     cloud_duplicates one row per pair of book ids that are the same document.
                      Computed from content hashes; the All Files view collapses
                      pairs but both underlying rows survive, because a user who
                      downloaded a Drive paper still has that local file.
     cloud_hashes     sha256 per book id, cached. Hashing a 300 MB PDF on every
                      library paint would be a bug, so the hash is computed once
                      per (path, size, mtime) and stored.

   Two columns are added to `books` (additive, guarded): cloud_item_id and
   cloud_account_id. They make a cloud document a first-class library row, so
   reading progress, tags, categories, notes, the graph and the reader all work
   on it without a special case. The provider identity columns are read-only
   from every other module's point of view; sync is the only writer.
   ========================================================================== */

const { CloudError } = require('./errors');
const { ERROR_CODES, AVAILABILITY, ACCOUNT_STATUS, SYNC_STATUS, CONFLICT_KINDS } = require('./constants');

const SCHEMA_VERSION = 1;

const DDL = `
CREATE TABLE IF NOT EXISTS cloud_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  avatar_url TEXT,
  scopes TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  write_enabled INTEGER NOT NULL DEFAULT 0,
  connected_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_sync_at TEXT,
  last_sync_status TEXT,
  last_error TEXT,
  cursor TEXT,
  cursor_updated_at TEXT,
  root_path TEXT,
  settings TEXT,
  UNIQUE (provider, external_id)
);
CREATE INDEX IF NOT EXISTS idx_cloud_accounts_provider ON cloud_accounts(provider, status);

CREATE TABLE IF NOT EXISTS cloud_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  parent_remote_id TEXT,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  is_folder INTEGER NOT NULL DEFAULT 0,
  mime_type TEXT,
  size_bytes INTEGER,
  modified_at TEXT,
  created_at TEXT,
  provider_hash TEXT,
  provider_hash_kind TEXT,
  revision TEXT,
  web_url TEXT,
  trashed INTEGER NOT NULL DEFAULT 0,
  availability TEXT NOT NULL DEFAULT 'online',
  local_path TEXT,
  local_bytes INTEGER,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  indexed_at TEXT,
  raw TEXT,
  discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (account_id, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_cloud_items_account_parent ON cloud_items(account_id, parent_remote_id);
CREATE INDEX IF NOT EXISTS idx_cloud_items_account_path ON cloud_items(account_id, path);
CREATE INDEX IF NOT EXISTS idx_cloud_items_book ON cloud_items(book_id);
CREATE INDEX IF NOT EXISTS idx_cloud_items_hash ON cloud_items(provider_hash);
CREATE INDEX IF NOT EXISTS idx_cloud_items_folder ON cloud_items(account_id, is_folder);

CREATE TABLE IF NOT EXISTS cloud_sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'incremental',
  status TEXT NOT NULL DEFAULT 'running',
  phase TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  scanned INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  unchanged INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  stop_reason TEXT,
  cursor_before TEXT,
  cursor_after TEXT
);
CREATE INDEX IF NOT EXISTS idx_cloud_runs_account ON cloud_sync_runs(account_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cloud_runs_status ON cloud_sync_runs(status);

CREATE TABLE IF NOT EXISTS cloud_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES cloud_items(id) ON DELETE CASCADE,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  detected_at TEXT NOT NULL DEFAULT (datetime('now')),
  local_value TEXT,
  remote_value TEXT,
  resolution TEXT,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cloud_conflicts_open ON cloud_conflicts(resolution, detected_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_conflicts_unique
  ON cloud_conflicts(item_id, kind) WHERE resolution IS NULL;

CREATE TABLE IF NOT EXISTS cloud_duplicates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  primary_book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  duplicate_book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  dismissed_at TEXT,
  UNIQUE (primary_book_id, duplicate_book_id)
);
CREATE INDEX IF NOT EXISTS idx_cloud_duplicates_primary ON cloud_duplicates(primary_book_id);
CREATE INDEX IF NOT EXISTS idx_cloud_duplicates_duplicate ON cloud_duplicates(duplicate_book_id);

CREATE TABLE IF NOT EXISTS cloud_hashes (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER,
  mtime_ms REAL,
  computed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cloud_hashes_hash ON cloud_hashes(sha256);

CREATE TABLE IF NOT EXISTS cloud_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER REFERENCES cloud_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  book_id INTEGER,
  item_id INTEGER,
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cloud_events_account ON cloud_events(account_id, created_at DESC);
`;

/** Columns added to `books` for cloud membership. Additive and guarded. */
function addBookColumns(db) {
  const cols = db.prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  const add = (name, type) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE books ADD COLUMN ${name} ${type}`);
  };
  add('cloud_item_id', 'INTEGER');
  add('cloud_account_id', 'INTEGER');
  // The title the indexer last derived from the provider filename. A provider
  // rename may update the title only while `title` still equals this value; a
  // title the user typed is never overwritten.
  add('cloud_auto_title', 'TEXT');
  // An index cannot be created inside the ALTER guard above; CREATE INDEX
  // IF NOT EXISTS is idempotent on its own.
  db.exec('CREATE INDEX IF NOT EXISTS idx_books_cloud_item ON books(cloud_item_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_books_cloud_account ON books(cloud_account_id)');
}

function nowIso() {
  return new Date().toISOString();
}

function safeJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.stringify(value);
  } catch (_) {
    return fallback;
  }
}

function parseJson(value, fallback = null) {
  if (typeof value !== 'string' || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function mapAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    provider: row.provider,
    externalId: row.external_id,
    email: row.email || null,
    displayName: row.display_name || null,
    avatarUrl: row.avatar_url || null,
    scopes: (row.scopes || '').split(' ').filter(Boolean),
    status: row.status,
    writeEnabled: row.write_enabled === 1,
    connectedAt: row.connected_at,
    lastSyncAt: row.last_sync_at || null,
    lastSyncStatus: row.last_sync_status || null,
    lastError: row.last_error || null,
    cursor: row.cursor || null,
    cursorUpdatedAt: row.cursor_updated_at || null,
    rootPath: row.root_path || null,
    settings: parseJson(row.settings, {}) || {}
  };
}

function mapItem(row) {
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    provider: row.provider,
    remoteId: row.remote_id,
    parentRemoteId: row.parent_remote_id || null,
    name: row.name,
    path: row.path,
    isFolder: row.is_folder === 1,
    mimeType: row.mime_type || null,
    sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
    modifiedAt: row.modified_at || null,
    createdAt: row.created_at || null,
    providerHash: row.provider_hash || null,
    providerHashKind: row.provider_hash_kind || null,
    revision: row.revision || null,
    webUrl: row.web_url || null,
    trashed: row.trashed === 1,
    availability: row.availability || AVAILABILITY.ONLINE,
    localPath: row.local_path || null,
    localBytes: row.local_bytes == null ? null : Number(row.local_bytes),
    bookId: row.book_id == null ? null : Number(row.book_id),
    indexedAt: row.indexed_at || null,
    discoveredAt: row.discovered_at || null
  };
}

function mapRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    kind: row.kind,
    status: row.status,
    phase: row.phase || null,
    startedAt: row.started_at,
    finishedAt: row.finished_at || null,
    scanned: Number(row.scanned) || 0,
    added: Number(row.added) || 0,
    updated: Number(row.updated) || 0,
    removed: Number(row.removed) || 0,
    unchanged: Number(row.unchanged) || 0,
    error: row.error || null,
    stopReason: row.stop_reason || null
  };
}

/**
 * @param {import('better-sqlite3').Database} db
 */
function createCloudRepo(db) {
  if (!db) throw new CloudError(ERROR_CODES.INTERNAL, 'The cloud repo needs the library database.');

  let ready = false;

  /** Idempotent. Safe to call on every store open. */
  function ensureSchema() {
    if (ready) return;
    db.exec(DDL);
    if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='books'").get()) {
      addBookColumns(db);
    }
    // One key in library_state rather than PRAGMA user_version, matching the
    // research/workspace modules already in this codebase.
    try {
      db.prepare(`INSERT INTO library_state (key, value) VALUES ('cloud.schema', ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(SCHEMA_VERSION));
    } catch (_) {
      // library_state is part of SCHEMA; if it is missing the store is older
      // than this table and the next open will create it.
    }
    ready = true;
  }

  ensureSchema();

  // ------------------------------- accounts --------------------------------

  const accountStatements = {
    list: db.prepare('SELECT * FROM cloud_accounts ORDER BY provider, display_name COLLATE NOCASE'),
    get: db.prepare('SELECT * FROM cloud_accounts WHERE id = ?'),
    byExternal: db.prepare('SELECT * FROM cloud_accounts WHERE provider = ? AND external_id = ?'),
    insert: db.prepare(`
      INSERT INTO cloud_accounts (provider, external_id, email, display_name, avatar_url, scopes, status, write_enabled, connected_at, root_path, settings)
      VALUES (@provider, @external_id, @email, @display_name, @avatar_url, @scopes, @status, @write_enabled, @connected_at, @root_path, @settings)
    `),
    update: db.prepare(`
      UPDATE cloud_accounts SET email = @email, display_name = @display_name, avatar_url = @avatar_url,
        scopes = @scopes, write_enabled = @write_enabled, root_path = @root_path, settings = @settings
      WHERE id = @id
    `),
    setStatus: db.prepare('UPDATE cloud_accounts SET status = ?, last_error = ? WHERE id = ?'),
    setCursor: db.prepare('UPDATE cloud_accounts SET cursor = ?, cursor_updated_at = ? WHERE id = ?'),
    syncResult: db.prepare(`UPDATE cloud_accounts SET last_sync_at = ?, last_sync_status = ?, last_error = ? WHERE id = ?`),
    remove: db.prepare('DELETE FROM cloud_accounts WHERE id = ?')
  };

  const accounts = {
    list: () => accountStatements.list.all().map(mapAccount),
    get: (id) => mapAccount(accountStatements.get.get(id)),
    byExternal: (provider, externalId) => mapAccount(accountStatements.byExternal.get(provider, externalId)),
    /** Insert or refresh the account row after a successful authorization. */
    upsert(record) {
      const existing = accountStatements.byExternal.get(record.provider, record.externalId);
      const fields = {
        provider: record.provider,
        external_id: record.externalId,
        email: record.email || null,
        display_name: record.displayName || null,
        avatar_url: record.avatarUrl || null,
        scopes: (record.scopes || []).join(' '),
        status: record.status || ACCOUNT_STATUS.CONNECTED,
        write_enabled: record.writeEnabled ? 1 : 0,
        connected_at: nowIso(),
        root_path: record.rootPath || null,
        settings: safeJson(record.settings || {}, '{}')
      };
      if (existing) {
        accountStatements.update.run({ ...fields, id: existing.id });
        return accounts.get(existing.id);
      }
      const info = accountStatements.insert.run(fields);
      return accounts.get(Number(info.lastInsertRowid));
    },
    setStatus(id, status, error = null) {
      accountStatements.setStatus.run(status, error, id);
      return accounts.get(id);
    },
    setCursor(id, cursor) {
      accountStatements.setCursor.run(cursor == null ? null : String(cursor), nowIso(), id);
    },
    setSyncResult(id, { at = nowIso(), status, error = null } = {}) {
      accountStatements.syncResult.run(at, status || SYNC_STATUS.OK, error, id);
    },
    remove(id) {
      accountStatements.remove.run(id);
      return true;
    },
    count: () => db.prepare('SELECT COUNT(*) AS n FROM cloud_accounts').get().n
  };

  // -------------------------------- items ----------------------------------

  const itemStatements = {
    get: db.prepare('SELECT * FROM cloud_items WHERE id = ?'),
    byRemote: db.prepare('SELECT * FROM cloud_items WHERE account_id = ? AND remote_id = ?'),
    byBook: db.prepare('SELECT * FROM cloud_items WHERE book_id = ?'),
    listByAccount: db.prepare('SELECT * FROM cloud_items WHERE account_id = ? ORDER BY path COLLATE NOCASE'),
    children: db.prepare('SELECT * FROM cloud_items WHERE account_id = ? AND parent_remote_id IS ? ORDER BY is_folder DESC, name COLLATE NOCASE'),
    folders: db.prepare('SELECT * FROM cloud_items WHERE account_id = ? AND is_folder = 1 ORDER BY path COLLATE NOCASE'),
    upsert: db.prepare(`
      INSERT INTO cloud_items (
        account_id, provider, remote_id, parent_remote_id, name, path, is_folder, mime_type, size_bytes,
        modified_at, created_at, provider_hash, provider_hash_kind, revision, web_url, trashed, raw, discovered_at
      ) VALUES (
        @account_id, @provider, @remote_id, @parent_remote_id, @name, @path, @is_folder, @mime_type, @size_bytes,
        @modified_at, @created_at, @provider_hash, @provider_hash_kind, @revision, @web_url, @trashed, @raw, datetime('now')
      )
      ON CONFLICT(account_id, remote_id) DO UPDATE SET
        parent_remote_id = excluded.parent_remote_id,
        name = excluded.name,
        path = excluded.path,
        is_folder = excluded.is_folder,
        mime_type = excluded.mime_type,
        size_bytes = excluded.size_bytes,
        modified_at = excluded.modified_at,
        created_at = COALESCE(cloud_items.created_at, excluded.created_at),
        provider_hash = COALESCE(excluded.provider_hash, cloud_items.provider_hash),
        provider_hash_kind = COALESCE(excluded.provider_hash_kind, cloud_items.provider_hash_kind),
        revision = excluded.revision,
        web_url = COALESCE(excluded.web_url, cloud_items.web_url),
        trashed = excluded.trashed,
        raw = COALESCE(excluded.raw, cloud_items.raw)
    `),
    setBook: db.prepare('UPDATE cloud_items SET book_id = ?, indexed_at = ? WHERE id = ?'),
    setAvailability: db.prepare('UPDATE cloud_items SET availability = ?, local_path = ?, local_bytes = ? WHERE id = ?'),
    markTrashed: db.prepare('UPDATE cloud_items SET trashed = 1 WHERE id = ?'),
    remove: db.prepare('DELETE FROM cloud_items WHERE id = ?'),
    removeAccountItems: db.prepare('DELETE FROM cloud_items WHERE account_id = ?'),
    countByAccount: db.prepare('SELECT COUNT(*) AS n FROM cloud_items WHERE account_id = ? AND is_folder = 0 AND trashed = 0'),
    docsWithBooks: db.prepare(`
      SELECT i.*, b.title AS book_title, b.author AS book_author, b.subject AS book_subject,
             b.category AS book_category, b.subcategory AS book_subcategory,
             b.last_opened_at AS book_last_opened, b.last_page AS book_last_page,
             b.page_count AS book_page_count, b.is_favorite AS book_favorite,
             b.offline_state AS book_offline_state
      FROM cloud_items i
      LEFT JOIN books b ON b.id = i.book_id
      WHERE i.account_id = ? AND i.is_folder = 0 AND i.trashed = 0
      ORDER BY i.path COLLATE NOCASE
    `)
  };

  const items = {
    get: (id) => mapItem(itemStatements.get.get(id)),
    byRemote: (accountId, remoteId) => mapItem(itemStatements.byRemote.get(accountId, remoteId)),
    byBook: (bookId) => mapItem(itemStatements.byBook.get(bookId)),
    listByAccount: (accountId) => itemStatements.listByAccount.all(accountId).map(mapItem),
    children: (accountId, parentRemoteId) => itemStatements.children.all(accountId, parentRemoteId || null).map(mapItem),
    folders: (accountId) => itemStatements.folders.all(accountId).map(mapItem),
    countByAccount: (accountId) => itemStatements.countByAccount.get(accountId).n,
    /** Documents joined to their library row, for the Cloud section's own list. */
    docsWithBooks(accountId) {
      return itemStatements.docsWithBooks.all(accountId).map((row) => ({
        ...mapItem(row),
        book: row.book_id == null ? null : {
          id: row.book_id,
          title: row.book_title,
          author: row.book_author,
          subject: row.book_subject,
          category: row.book_category,
          subcategory: row.book_subcategory,
          lastOpenedAt: row.book_last_opened,
          lastPage: row.book_last_page,
          pageCount: row.book_page_count,
          isFavorite: row.book_favorite === 1,
          offlineState: row.book_offline_state
        }
      }));
    },
    /**
     * Insert or update one provider item. Returns { item, created, changed }.
     * `changed` is true only when provider facts actually moved, so the indexer
     * does not rewrite a book row on every sync.
     */
    upsert(input) {
      const before = itemStatements.byRemote.get(input.accountId, input.remoteId);
      itemStatements.upsert.run({
        account_id: input.accountId,
        provider: input.provider,
        remote_id: input.remoteId,
        parent_remote_id: input.parentRemoteId || null,
        name: input.name,
        path: input.path || input.name,
        is_folder: input.isFolder ? 1 : 0,
        mime_type: input.mimeType || null,
        size_bytes: Number.isFinite(input.sizeBytes) ? input.sizeBytes : null,
        modified_at: input.modifiedAt || null,
        created_at: input.createdAt || null,
        provider_hash: input.providerHash || null,
        provider_hash_kind: input.providerHashKind || null,
        revision: input.revision || null,
        web_url: input.webUrl || null,
        trashed: input.trashed ? 1 : 0,
        raw: safeJson(input.raw, null)
      });
      const after = itemStatements.byRemote.get(input.accountId, input.remoteId);
      const changed = !before
        || before.revision !== after.revision
        || before.provider_hash !== after.provider_hash
        || before.path !== after.path
        || before.name !== after.name
        || before.trashed !== after.trashed
        || before.size_bytes !== after.size_bytes;
      // `before` carries the provider name the row had before this upsert. The
      // indexer needs it to tell an auto-derived title (safe to update on a
      // provider rename) from one the user edited (never touched).
      return { item: mapItem(after), created: !before, changed, before: before ? mapItem(before) : null };
    },
    setBook(itemId, bookId) {
      itemStatements.setBook.run(bookId, nowIso(), itemId);
    },
    setAvailability(itemId, availability, localPath = null, localBytes = null) {
      itemStatements.setAvailability.run(availability, localPath, localBytes, itemId);
    },
    markTrashed(itemId) {
      itemStatements.markTrashed.run(itemId);
    },
    remove(itemId) {
      itemStatements.remove.run(itemId);
    },
    removeAccountItems(accountId) {
      itemStatements.removeAccountItems.run(accountId);
    },
    /**
     * Folder tree for the Cloud browser.
     *
     * Built from `path`, not from `parent_remote_id`, because providers disagree
     * about parent identity: Drive and Graph give a parent id, Dropbox gives a
     * parent path, iCloud gives a relative path. The path is the one field every
     * adapter produces in the same shape, and it is the original structure the
     * feature is required to preserve.
     */
    tree(accountId) {
      const all = items.listByAccount(accountId).filter((item) => !item.trashed);
      const parentOf = (item) => {
        const index = String(item.path || '').lastIndexOf('/');
        return index <= 0 ? '' : String(item.path).slice(0, index);
      };
      const byParent = new Map();
      for (const item of all) {
        const key = parentOf(item);
        if (!byParent.has(key)) byParent.set(key, []);
        byParent.get(key).push(item);
      }
      const build = (parentPath) => (byParent.get(parentPath || '') || [])
        .sort((a, b) => (b.isFolder - a.isFolder) || a.name.localeCompare(b.name))
        .map((item) => ({
          ...item,
          children: item.isFolder ? build(item.path) : []
        }));
      return build('');
    }
  };

  // ------------------------------- sync runs -------------------------------

  const runStatements = {
    start: db.prepare(`
      INSERT INTO cloud_sync_runs (account_id, kind, status, phase, started_at, cursor_before)
      VALUES (@account_id, @kind, 'running', @phase, @started_at, @cursor_before)
    `),
    finish: db.prepare(`
      UPDATE cloud_sync_runs SET status = @status, phase = @phase, finished_at = @finished_at,
        scanned = @scanned, added = @added, updated = @updated, removed = @removed, unchanged = @unchanged,
        error = @error, stop_reason = @stop_reason, cursor_after = @cursor_after
      WHERE id = @id
    `),
    list: db.prepare('SELECT * FROM cloud_sync_runs WHERE account_id = ? ORDER BY started_at DESC LIMIT ?'),
    latest: db.prepare('SELECT * FROM cloud_sync_runs WHERE account_id = ? ORDER BY started_at DESC LIMIT 1')
  };

  const runs = {
    start({ accountId, kind = 'incremental', phase = 'listing', cursorBefore = null }) {
      const info = runStatements.start.run({
        account_id: accountId,
        kind,
        phase,
        started_at: nowIso(),
        cursor_before: cursorBefore
      });
      return Number(info.lastInsertRowid);
    },
    finish(id, result = {}) {
      runStatements.finish.run({
        id,
        status: result.status || SYNC_STATUS.OK,
        phase: result.phase || 'done',
        finished_at: nowIso(),
        scanned: result.scanned || 0,
        added: result.added || 0,
        updated: result.updated || 0,
        removed: result.removed || 0,
        unchanged: result.unchanged || 0,
        error: result.error || null,
        stop_reason: result.stopReason || null,
        cursor_after: result.cursorAfter || null
      });
      return mapRun(db.prepare('SELECT * FROM cloud_sync_runs WHERE id = ?').get(id));
    },
    list: (accountId, limit = 20) => runStatements.list.all(accountId, limit).map(mapRun),
    latest: (accountId) => mapRun(runStatements.latest.get(accountId)),
    /** A run left 'running' by a crash is closed as failed on the next open. */
    sweepInterrupted() {
      const rows = db.prepare("SELECT id FROM cloud_sync_runs WHERE status = 'running'").all();
      for (const row of rows) {
        runStatements.finish.run({
          id: row.id, status: SYNC_STATUS.FAILED, phase: 'failed', finished_at: nowIso(),
          scanned: 0, added: 0, updated: 0, removed: 0, unchanged: 0,
          error: 'Flipbook closed before this sync finished.', stop_reason: 'interrupted',
          cursor_after: null
        });
      }
      return rows.length;
    }
  };

  // ------------------------------- conflicts -------------------------------

  const conflictStatements = {
    add: db.prepare(`
      INSERT INTO cloud_conflicts (account_id, item_id, book_id, kind, detected_at, local_value, remote_value)
      VALUES (@account_id, @item_id, @book_id, @kind, @detected_at, @local_value, @remote_value)
      ON CONFLICT(item_id, kind) WHERE resolution IS NULL DO NOTHING
    `),
    open: db.prepare(`
      SELECT c.*, i.name AS item_name, i.path AS item_path, a.provider AS provider
      FROM cloud_conflicts c
      LEFT JOIN cloud_items i ON i.id = c.item_id
      LEFT JOIN cloud_accounts a ON a.id = c.account_id
      WHERE c.resolution IS NULL
      ORDER BY c.detected_at DESC
    `),
    forItem: db.prepare('SELECT * FROM cloud_conflicts WHERE item_id = ? AND resolution IS NULL'),
    resolve: db.prepare('UPDATE cloud_conflicts SET resolution = ?, resolved_at = ? WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM cloud_conflicts WHERE resolution IS NULL')
  };

  const conflicts = {
    add({ accountId, itemId, bookId = null, kind, localValue = null, remoteValue = null }) {
      if (!Object.values(CONFLICT_KINDS).includes(kind)) {
        throw new CloudError(ERROR_CODES.INTERNAL, `Unknown conflict kind: ${kind}`);
      }
      conflictStatements.add.run({
        account_id: accountId,
        item_id: itemId,
        book_id: bookId,
        kind,
        detected_at: nowIso(),
        local_value: safeJson(localValue, null),
        remote_value: safeJson(remoteValue, null)
      });
    },
    open() {
      return conflictStatements.open.all().map((row) => ({
        id: row.id,
        accountId: row.account_id,
        itemId: row.item_id,
        bookId: row.book_id,
        provider: row.provider,
        kind: row.kind,
        itemName: row.item_name,
        itemPath: row.item_path,
        detectedAt: row.detected_at,
        localValue: parseJson(row.local_value, null),
        remoteValue: parseJson(row.remote_value, null)
      }));
    },
    forItem: (itemId) => conflictStatements.forItem.all(itemId),
    resolve(id, resolution) {
      conflictStatements.resolve.run(resolution, nowIso(), id);
      return true;
    },
    count: () => conflictStatements.count.get().n
  };

  // ------------------------------- duplicates ------------------------------

  const duplicateStatements = {
    upsert: db.prepare(`
      INSERT INTO cloud_duplicates (primary_book_id, duplicate_book_id, reason, confidence, created_at)
      VALUES (@primary, @duplicate, @reason, @confidence, @created_at)
      ON CONFLICT(primary_book_id, duplicate_book_id) DO UPDATE SET
        reason = excluded.reason, confidence = excluded.confidence, dismissed_at = NULL
    `),
    list: db.prepare(`
      SELECT d.*, p.title AS primary_title, p.path AS primary_path, p.origin AS primary_origin,
             p.remote_provider AS primary_provider, p.cloud_account_id AS primary_account,
             q.title AS duplicate_title, q.path AS duplicate_path, q.origin AS duplicate_origin,
             q.remote_provider AS duplicate_provider, q.cloud_account_id AS duplicate_account
      FROM cloud_duplicates d
      JOIN books p ON p.id = d.primary_book_id
      JOIN books q ON q.id = d.duplicate_book_id
      WHERE d.dismissed_at IS NULL
      ORDER BY d.created_at DESC
    `),
    dismiss: db.prepare('UPDATE cloud_duplicates SET dismissed_at = ? WHERE id = ?'),
    clearFor: db.prepare('DELETE FROM cloud_duplicates WHERE primary_book_id = ? OR duplicate_book_id = ?')
  };

  const duplicates = {
    upsert({ primaryBookId, duplicateBookId, reason, confidence = 1 }) {
      if (primaryBookId === duplicateBookId) return;
      // Always store the smaller id as primary so a pair cannot be recorded in
      // both directions and counted twice.
      const primary = Math.min(primaryBookId, duplicateBookId);
      const duplicate = Math.max(primaryBookId, duplicateBookId);
      duplicateStatements.upsert.run({
        primary,
        duplicate,
        reason,
        confidence,
        created_at: nowIso()
      });
    },
    list() {
      return duplicateStatements.list.all().map((row) => ({
        id: row.id,
        primaryBookId: row.primary_book_id,
        duplicateBookId: row.duplicate_book_id,
        reason: row.reason,
        confidence: Number(row.confidence),
        createdAt: row.created_at,
        primary: { id: row.primary_book_id, title: row.primary_title, path: row.primary_path, origin: row.primary_origin, provider: row.primary_provider, accountId: row.primary_account },
        duplicate: { id: row.duplicate_book_id, title: row.duplicate_title, path: row.duplicate_path, origin: row.duplicate_origin, provider: row.duplicate_provider, accountId: row.duplicate_account }
      }));
    },
    /** bookId -> canonical (smallest) bookId, for any consumer that aggregates. */
    map() {
      const out = {};
      for (const row of duplicateStatements.list.all()) {
        out[row.duplicate_book_id] = row.primary_book_id;
        out[row.primary_book_id] = row.primary_book_id;
      }
      return out;
    },
    dismiss(id) {
      duplicateStatements.dismiss.run(nowIso(), id);
      return true;
    },
    clearFor(bookId) {
      duplicateStatements.clearFor.run(bookId, bookId);
    },
    count: () => db.prepare('SELECT COUNT(*) AS n FROM cloud_duplicates WHERE dismissed_at IS NULL').get().n
  };

  // --------------------------------- hashes --------------------------------

  const hashStatements = {
    get: db.prepare('SELECT * FROM cloud_hashes WHERE book_id = ?'),
    set: db.prepare(`
      INSERT INTO cloud_hashes (book_id, sha256, size_bytes, mtime_ms, computed_at)
      VALUES (@book_id, @sha256, @size_bytes, @mtime_ms, @computed_at)
      ON CONFLICT(book_id) DO UPDATE SET sha256 = excluded.sha256, size_bytes = excluded.size_bytes,
        mtime_ms = excluded.mtime_ms, computed_at = excluded.computed_at
    `),
    byHash: db.prepare('SELECT book_id FROM cloud_hashes WHERE sha256 = ?'),
    all: db.prepare('SELECT * FROM cloud_hashes')
  };

  const hashes = {
    get: (bookId) => {
      const row = hashStatements.get.get(bookId);
      return row ? { bookId: row.book_id, sha256: row.sha256, sizeBytes: row.size_bytes, mtimeMs: row.mtime_ms, computedAt: row.computed_at } : null;
    },
    set(bookId, { sha256, sizeBytes = null, mtimeMs = null }) {
      hashStatements.set.run({
        book_id: bookId, sha256, size_bytes: sizeBytes, mtime_ms: mtimeMs, computed_at: nowIso()
      });
    },
    byHash: (sha256) => hashStatements.byHash.all(sha256).map((r) => r.book_id),
    all: () => hashStatements.all.all().map((r) => ({ bookId: r.book_id, sha256: r.sha256, sizeBytes: r.size_bytes, mtimeMs: r.mtime_ms }))
  };

  // --------------------------------- events --------------------------------

  const eventStatements = {
    add: db.prepare('INSERT INTO cloud_events (account_id, kind, book_id, item_id, message, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    list: db.prepare('SELECT * FROM cloud_events WHERE account_id IS ? ORDER BY created_at DESC LIMIT ?')
  };

  const events = {
    add({ accountId = null, kind, bookId = null, itemId = null, message = null }) {
      eventStatements.add.run(accountId, kind, bookId, itemId, message, nowIso());
    },
    list(accountId = null, limit = 50) {
      return eventStatements.list.all(accountId, limit).map((row) => ({
        id: row.id, accountId: row.account_id, kind: row.kind, bookId: row.book_id,
        itemId: row.item_id, message: row.message, createdAt: row.created_at
      }));
    }
  };

  // ------------------------------ aggregate view ---------------------------

  /**
   * Cloud documents as library rows, with the facts the Cloud section needs.
   * One query, no N+1: the renderer receives everything to paint a card.
   */
  function listCloudBooks({ accountId = null, limit = 500, offset = 0 } = {}) {
    const where = ["b.origin = 'remote'", 'b.cloud_item_id IS NOT NULL', 'i.trashed = 0'];
    const params = [];
    if (accountId != null) {
      where.push('b.cloud_account_id = ?');
      params.push(accountId);
    }
    const sql = `
      SELECT b.*, i.name AS cloud_name, i.path AS cloud_path, i.is_folder AS cloud_is_folder,
             i.availability AS cloud_availability, i.provider_hash AS cloud_hash,
             i.revision AS cloud_revision, i.web_url AS cloud_web_url,
             a.provider AS account_provider, a.email AS account_email, a.display_name AS account_name
      FROM books b
      JOIN cloud_items i ON i.id = b.cloud_item_id
      JOIN cloud_accounts a ON a.id = b.cloud_account_id
      WHERE ${where.join(' AND ')}
      ORDER BY i.path COLLATE NOCASE
      LIMIT ? OFFSET ?`;
    return db.prepare(sql).all(...params, limit, offset).map((row) => ({
      ...row,
      cloud: {
        itemId: row.cloud_item_id,
        accountId: row.cloud_account_id,
        provider: row.account_provider,
        accountName: row.account_name || row.account_email,
        path: row.cloud_path,
        name: row.cloud_name,
        availability: row.cloud_availability,
        hash: row.cloud_hash,
        revision: row.cloud_revision,
        webUrl: row.cloud_web_url
      }
    }));
  }

  /** Counts for the sidebar, per provider, without loading rows. */
  function stats() {
    const perAccount = db.prepare(`
      SELECT a.id AS account_id, a.provider, a.email, a.display_name, a.status,
             COUNT(CASE WHEN i.is_folder = 0 AND i.trashed = 0 THEN 1 END) AS documents,
             COUNT(CASE WHEN i.is_folder = 1 AND i.trashed = 0 THEN 1 END) AS folders,
             COUNT(CASE WHEN i.availability = 'offline' THEN 1 END) AS offline,
             MAX(i.modified_at) AS latest_modified
      FROM cloud_accounts a
      LEFT JOIN cloud_items i ON i.account_id = a.id
      GROUP BY a.id
      ORDER BY a.provider, a.display_name COLLATE NOCASE
    `).all();
    return {
      accounts: perAccount.length,
      documents: perAccount.reduce((sum, row) => sum + Number(row.documents || 0), 0),
      folders: perAccount.reduce((sum, row) => sum + Number(row.folders || 0), 0),
      offline: perAccount.reduce((sum, row) => sum + Number(row.offline || 0), 0),
      conflicts: conflicts.count(),
      duplicates: duplicates.count(),
      perAccount: perAccount.map((row) => ({
        accountId: row.account_id,
        provider: row.provider,
        email: row.email,
        displayName: row.display_name,
        status: row.status,
        documents: Number(row.documents || 0),
        folders: Number(row.folders || 0),
        offline: Number(row.offline || 0),
        latestModified: row.latest_modified || null
      }))
    };
  }

  /**
   * Organization facets over cloud documents, from the same columns the Offline
   * Explorer groups by. Computed in SQL so a 10,000-document account does not
   * become a renderer-side sort.
   */
  function facets({ accountId = null } = {}) {
    const filter = accountId == null ? '' : 'AND b.cloud_account_id = ?';
    const params = accountId == null ? [] : [accountId];
    const base = `
      FROM books b
      JOIN cloud_items i ON i.id = b.cloud_item_id
      WHERE b.origin = 'remote' AND b.cloud_item_id IS NOT NULL AND i.trashed = 0 ${filter}`;
    const group = (expr, label) => db.prepare(`
      SELECT ${expr} AS value, COUNT(*) AS count ${base}
      GROUP BY ${expr} HAVING value IS NOT NULL AND value != '' ORDER BY count DESC, value COLLATE NOCASE LIMIT 200
    `).all(...params).map((row) => ({ value: row.value, count: Number(row.count) }));

    return {
      providers: group('b.remote_provider', 'provider'),
      subjects: group('b.subject', 'subject'),
      categories: group('b.category', 'category'),
      subtopics: group('b.subcategory', 'subtopic'),
      authors: group('b.author', 'author'),
      formats: group('b.format', 'format'),
      folders: group('i.parent_remote_id', 'folder'),
      statuses: group('b.offline_state', 'status')
    };
  }

  return {
    ensureSchema,
    accounts,
    items,
    runs,
    conflicts,
    duplicates,
    hashes,
    events,
    listCloudBooks,
    stats,
    facets,
    raw: db
  };
}

module.exports = { createCloudRepo, SCHEMA_VERSION };
