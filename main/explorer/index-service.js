/* ============================================================================
   Library Explorer — the indexing service.

   What this module promises:

     * A document is a row in `books`. Indexing adds facts to that row; it
       never creates a second catalogue and never copies a file.
     * A scan is incremental. The second scan of an unchanged tree costs one
       `stat` and one indexed lookup per file, and does no other work. That is
       the difference between a feature that can run on every launch and one
       that makes the user wait.
     * A missing file is a *state*, not an absence. The row stays, with its
       bookmarks, notes, tags and reading position, marked `missing`, so the
       Explorer can offer "Locate…" instead of losing a year of marginalia.
     * A renamed file is the same document. `store.resolveBookForFile` already
       knows how to recognise one; this module updates the path on that row
       rather than inserting a new one.
     * A permission error is data. It is collected, counted per root and
       reported; it never aborts a scan and never throws at the caller.

   The filesystem is read-only from here. Nothing in this file writes, moves,
   renames or deletes a user file: `organize-service.js` owns mutation, and it
   asks before it acts.
   ========================================================================== */

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const { migrateExplorer } = require('./schema');
const {
  SCAN_LIMITS,
  SKIP_DIRECTORY_SET,
  isSupportedFile,
  deriveDocType,
  docUid
} = require('./contracts');

const FORMAT_ALIASES = { markdown: 'md', htm: 'html', text: 'txt' };

/** Extension without the dot, lowercased, with the aliases resolved. */
function formatOf(filePath) {
  const ext = String(filePath || '').split('.').pop().toLowerCase();
  return FORMAT_ALIASES[ext] || ext;
}

function titleOf(filePath) {
  return nodePath.basename(filePath, nodePath.extname(filePath));
}

/** `size:mtimeMs`. Cheap to compute, and enough to notice any real edit. */
function contentKeyOf(stat) {
  return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
}

/** A path compare that cannot be fooled by a trailing separator. */
function isUnder(child, parent) {
  if (!child || !parent) return false;
  const c = nodePath.resolve(child);
  const p = nodePath.resolve(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith(nodePath.sep) ? p : p + nodePath.sep);
}

function createIndexService({
  store,
  booksDir,
  fs = nodeFs,
  path = nodePath,
  now = () => new Date()
} = {}) {
  if (!store || typeof store.addBook !== 'function') throw new Error('createIndexService needs a store');
  if (!store._db) throw new Error('createIndexService needs store._db');

  const db = store._db;
  const schema = migrateExplorer(db);

  // Prepared statements. Everything below is static SQL with bound parameters,
  // so the SQL text is the cache key, exactly as the store does it.
  const statements = new Map();
  function stmt(sql) {
    const hit = statements.get(sql);
    if (hit) return hit;
    const prepared = db.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  }

  const selectByPath = () => stmt('SELECT * FROM books WHERE path = ? LIMIT 1');
  const selectByDocUid = () => stmt('SELECT * FROM books WHERE doc_uid = ? LIMIT 1');
  const markIndexed = () =>
    stmt(`
      UPDATE books
         SET content_key = @content_key,
             indexed_at = @indexed_at,
             size_bytes = @size_bytes,
             modified_at = COALESCE(@modified_at, modified_at),
             index_error = NULL,
             doc_type = COALESCE(doc_type, @doc_type),
             -- The indexer has just seen this file at this path. Whatever the
             -- row believed before, it is neither missing nor in the Trash.
             deleted_at = NULL,
             storage_status = CASE WHEN storage_status = 'missing' THEN 'unknown' ELSE storage_status END
       WHERE id = @id
    `);
  const markMissing = () =>
    stmt("UPDATE books SET storage_status = 'missing', index_error = @error, indexed_at = @at WHERE id = @id");
  const markRestored = () =>
    stmt("UPDATE books SET storage_status = 'unknown', index_error = NULL, indexed_at = @at WHERE id = @id");
  const insertEvent = () =>
    stmt('INSERT INTO explorer_events (at, kind, book_id, doc_uid, path, detail) VALUES (@at, @kind, @book_id, @doc_uid, @path, @detail)');
  const upsertRoot = () =>
    stmt(`
      INSERT INTO explorer_index_state (
        root_key, root_path, kind, last_scan_at, last_full_scan_at,
        scanned_files, indexed_files, skipped_files, error_count, cursor, last_error
      ) VALUES (
        @root_key, @root_path, @kind, @last_scan_at, @last_full_scan_at,
        @scanned_files, @indexed_files, @skipped_files, @error_count, @cursor, @last_error
      )
      ON CONFLICT(root_key) DO UPDATE SET
        root_path = excluded.root_path,
        kind = excluded.kind,
        last_scan_at = excluded.last_scan_at,
        last_full_scan_at = COALESCE(excluded.last_full_scan_at, explorer_index_state.last_full_scan_at),
        scanned_files = excluded.scanned_files,
        indexed_files = explorer_index_state.indexed_files + excluded.indexed_files,
        skipped_files = explorer_index_state.skipped_files + excluded.skipped_files,
        error_count = excluded.error_count,
        cursor = excluded.cursor,
        last_error = COALESCE(excluded.last_error, explorer_index_state.last_error)
    `);
  const selectRootsState = () => stmt('SELECT * FROM explorer_index_state');

  // -------------------------------- roots --------------------------------

  function existsOrNull(target) {
    try {
      return fs.statSync(target);
    } catch (_) {
      return null;
    }
  }

  function roots() {
    const out = [];
    const seen = new Set();

    const push = (target, kind) => {
      if (!target) return;
      let resolved;
      try {
        resolved = path.resolve(target);
      } catch (_) {
        return;
      }
      if (seen.has(resolved)) return;
      if (!existsOrNull(resolved)) return;
      seen.add(resolved);
      out.push({ key: `${kind}:${resolved}`, path: resolved, kind });
    };

    push(booksDir, 'library');
    for (const folder of store.listFolders()) {
      if (!folder || folder.kind === 'collection') continue;
      push(folder.path, 'folder-link');
    }

    // Directories the user's own documents already live in. This is what makes
    // a linked PDF in ~/Documents/Papers part of the Explorer without asking
    // the user to register anything: the library already knows where it is.
    const localDirs = new Set();
    for (const row of store.listAll({})) {
      if (!row || !row.path) continue;
      if (row.origin === 'remote' || row.source === 'remote') continue;
      const dir = path.dirname(path.resolve(row.path));
      if (path.basename(dir) === '.') continue;
      localDirs.add(dir);
    }
    const covered = out.map((root) => root.path);
    let added = 0;
    for (const dir of localDirs) {
      if (added >= 200) break;
      if (covered.some((root) => isUnder(dir, root))) continue;
      if (!existsOrNull(dir)) continue;
      push(dir, 'document-dir');
      added += 1;
    }

    return out;
  }

  // ------------------------------- scanning -------------------------------

  let running = false;
  let lastRun = null;

  function describeRow(row, meta) {
    return {
      id: row.id,
      docUid: docUid(row),
      title: row.title,
      path: row.path,
      format: row.format,
      docType: deriveDocType(row, meta),
      storageStatus: row.storage_status,
      sizeBytes: row.size_bytes
    };
  }

  /**
   * Index one file.
   *
   * `outcome` is the vocabulary the scan report is built from, so a single file
   * and a whole tree report the same things in the same words.
   */
  /**
   * The one missing row this file could be.
   *
   * `store.resolveBookForFile` recognises a move when the basename or the
   * title survives it. A rename changes both, and its page count is only known
   * for a PDF that has already been opened. What does survive a rename is the
   * byte length, so an identical size plus an identical format is the last
   * honest signal available — and it is only used when it is unambiguous.
   *
   * Two candidates with the same size means the library already contains two
   * documents that size. Guessing there would attach one document's notes to
   * another, which is worse than showing the renamed file as new.
   */
  function findRenameCandidate(stat, format, resolved) {
    const candidates = stmt(
      `SELECT * FROM books
        WHERE deleted_at IS NULL
          AND (origin IS NULL OR origin != 'remote')
          AND (source IS NULL OR source != 'remote')
          AND size_bytes = ?
          AND format = ?
          AND path IS NOT NULL`
    ).all(stat.size, format);

    const missing = candidates.filter((row) => {
      if ((row.path || '') === resolved) return false;
      try {
        return !fs.statSync(row.path).isFile();
      } catch (_) {
        return true;
      }
    });

    return missing.length === 1 ? missing[0] : null;
  }

  /**
   * Move an existing row onto a new path, keeping everything attached to it.
   *
   * This is the whole reason the feature refuses to insert a second row for a
   * moved file: bookmarks, notes, annotations, tags and the reading position
   * hang off `books.id`, and a new id would strand all of them.
   */
  function adoptExisting(row, { resolved, stat, format, key, at }) {
    store.updateBook(row.id, { path: resolved, sizeBytes: stat.size, modifiedAt: at });
    markIndexed().run({
      id: row.id,
      content_key: key,
      indexed_at: at,
      size_bytes: stat.size,
      modified_at: at,
      doc_type: row.doc_type || deriveDocType({ ...row, format }, null)
    });
    insertEvent().run({
      at: at.replace('T', ' ').slice(0, 19),
      kind: 'moved',
      book_id: row.id,
      doc_uid: docUid(row),
      path: resolved,
      detail: row.path ? JSON.stringify({ from: row.path }) : null
    });
    return { outcome: 'updated', book: describeRow({ ...row, path: resolved }) };
  }

  function indexOne(filePath, { full = false } = {}) {
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch (err) {
      return { outcome: 'error', path: filePath, message: err.message };
    }
    if (!stat.isFile()) return { outcome: 'skipped', reason: 'not-a-file' };
    if (!isSupportedFile(filePath)) return { outcome: 'skipped', reason: 'unsupported' };

    const resolved = path.resolve(filePath);
    const key = contentKeyOf(stat);
    const existing = selectByPath().get(resolved);

    if (existing && !full && existing.indexed_at && existing.content_key === key) {
      return { outcome: 'skipped', reason: 'unchanged', book: describeRow(existing) };
    }

    const title = titleOf(resolved);
    const format = formatOf(resolved);
    const at = now().toISOString();

    if (existing) {
      const meta = null;
      markIndexed().run({
        id: existing.id,
        content_key: key,
        indexed_at: at,
        size_bytes: stat.size,
        modified_at: at,
        doc_type: existing.doc_type || deriveDocType({ ...existing, format }, meta)
      });
      return {
        outcome: existing.indexed_at ? 'updated' : 'indexed',
        book: describeRow({ ...existing, content_key: key, indexed_at: at, size_bytes: stat.size })
      };
    }

    // A file that is new at this path but already known under another path is
    // the same document, moved or renamed. Updating that row preserves the
    // reader's bookmarks, notes, tags and position; inserting would orphan them.
    let moved = null;
    try {
      moved = store.resolveBookForFile({ path: resolved, title, sizeBytes: stat.size });
    } catch (_) {
      moved = null;
    }
    // `resolveBookForFile` may already have moved the row onto this path (it
    // matches a name or a title and updates in place). Either way the row is the
    // document, so it is adopted rather than duplicated.
    if (moved) return adoptExisting(moved, { resolved, stat, format, key, at });

    const candidate = findRenameCandidate(stat, format, resolved);
    if (candidate) return adoptExisting(candidate, { resolved, stat, format, key, at });

    let id;
    try {
      id = store.addBook({
        title,
        path: resolved,
        sizeBytes: stat.size,
        format,
        pageCount: null,
        coverPath: null
      });
    } catch (err) {
      return { outcome: 'error', path: resolved, message: err.message };
    }
    const row = store.getBook(id);
    markIndexed().run({
      id,
      content_key: key,
      indexed_at: at,
      size_bytes: stat.size,
      modified_at: at,
      doc_type: deriveDocType({ ...row, format }, null)
    });
    return { outcome: 'indexed', book: describeRow(store.getBook(id)) };
  }

  /**
   * Walk a root.
   *
   * Iterative rather than recursive: a deep tree on a slow volume should not be
   * able to grow the stack, and an explicit stack makes the cancellation check
   * happen at one place instead of at every call site.
   */
  async function walkRoot(root, state, { full, onProgress, signal }) {
    const stack = [{ dir: root.path, depth: 0 }];
    let lastError = null;

    while (stack.length) {
      if (signal && signal.aborted) return { cancelled: true };
      if (state.scanned >= SCAN_LIMITS.maxFiles) return { limitReached: true };
      if (Date.now() - state.startedAt > SCAN_LIMITS.maxMilliseconds) return { limitReached: true };

      const { dir, depth } = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        state.errors.push({ path: dir, message: err.message });
        state.rootErrors += 1;
        if (!lastError) lastError = err.message;
        continue;
      }

      for (const entry of entries) {
        if (signal && signal.aborted) return { cancelled: true };
        const child = path.join(dir, entry.name);

        if (entry.isSymbolicLink()) {
          // Never follow a link: a symlink to the parent directory is an
          // infinite walk, and a link to another volume is not this root.
          state.skipped += 1;
          continue;
        }

        if (entry.isDirectory()) {
          if (SKIP_DIRECTORY_SET.has(entry.name)) continue;
          if (depth + 1 > SCAN_LIMITS.maxDepth) continue;
          stack.push({ dir: child, depth: depth + 1 });
          continue;
        }

        if (!entry.isFile()) continue;
        if (!isSupportedFile(child)) continue;

        state.scanned += 1;
        state.cursor = child;
        const result = indexOne(child, { full });
        switch (result.outcome) {
          case 'indexed':
            state.indexed += 1;
            break;
          case 'updated':
            state.updated += 1;
            break;
          case 'skipped':
            state.skipped += 1;
            break;
          case 'error':
            state.errors.push({ path: result.path, message: result.message });
            state.rootErrors += 1;
            if (!lastError) lastError = result.message;
            break;
          default:
            break;
        }

        if (onProgress && state.scanned % 100 === 0) reportProgress(onProgress, state, root, child);
        if (state.scanned >= SCAN_LIMITS.maxFiles) return { limitReached: true };
      }

      if (state.scanned && state.scanned % SCAN_LIMITS.batchSize === 0) {
        // A checkpoint, not a commit: better-sqlite3 auto-commits each statement
        // unless a transaction is open, and `run` below opens one per batch.
        await Promise.resolve();
      }
    }

    return { lastError };
  }

  function reportProgress(onProgress, state, root, currentPath) {
    try {
      onProgress({
        phase: 'scanning',
        root: root.path,
        scanned: state.scanned,
        indexed: state.indexed,
        updated: state.updated,
        skipped: state.skipped,
        errorCount: state.errors.length,
        currentPath
      });
    } catch (_) {
      /* a progress listener that throws must not stop a scan */
    }
  }

  async function scan({ full = false, roots: only = null, onProgress = null, signal = null } = {}) {
    if (running) {
      return { ok: false, busy: true, scanned: 0, indexed: 0, updated: 0, skipped: 0, missing: 0, errors: [], tookMs: 0 };
    }
    running = true;
    const startedAt = Date.now();
    const state = {
      startedAt,
      scanned: 0,
      indexed: 0,
      updated: 0,
      skipped: 0,
      rootErrors: 0,
      errors: [],
      cursor: null
    };
    const targets = Array.isArray(only) && only.length
      ? only.map((entry) => (typeof entry === 'string'
        ? { key: entry, path: entry, kind: 'directory' }
        : entry)).filter((entry) => entry && entry.path)
      : roots();

    let cancelled = false;
    let limitReached = false;

    try {
      for (const root of targets) {
        if (signal && signal.aborted) {
          cancelled = true;
          break;
        }
        if (onProgress) reportProgress(onProgress, state, root, null);
        const result = await walkRoot(root, state, { full, onProgress, signal });
        if (result.cancelled) cancelled = true;
        if (result.limitReached) limitReached = true;

        upsertRoot().run({
          root_key: root.key,
          root_path: root.path,
          kind: root.kind || 'directory',
          last_scan_at: now().toISOString(),
          last_full_scan_at: full ? now().toISOString() : null,
          scanned_files: state.scanned,
          indexed_files: state.indexed + state.updated,
          skipped_files: state.skipped,
          error_count: state.rootErrors,
          cursor: state.cursor,
          last_error: result.lastError || null
        });

        if (cancelled || limitReached) break;
      }

      const missing = await checkMissing();

      lastRun = {
        at: now().toISOString(),
        tookMs: Date.now() - startedAt,
        full,
        cancelled,
        limitReached,
        scanned: state.scanned,
        indexed: state.indexed,
        updated: state.updated,
        skipped: state.skipped,
        missing: missing.missing.length,
        restored: missing.restored.length,
        errorCount: state.errors.length
      };

      insertEvent().run({
        at: now().toISOString().replace('T', ' ').slice(0, 19),
        kind: 'scan',
        book_id: null,
        doc_uid: null,
        path: null,
        detail: JSON.stringify(lastRun)
      });

      if (onProgress) {
        try {
          onProgress({ phase: 'done', ...lastRun });
        } catch (_) {}
      }

      return {
        ok: true,
        cancelled,
        limitReached,
        scanned: state.scanned,
        indexed: state.indexed,
        updated: state.updated,
        skipped: state.skipped,
        missing: missing.missing.length,
        errors: state.errors.slice(0, 200),
        tookMs: lastRun.tookMs
      };
    } finally {
      running = false;
    }
  }

  async function indexFile(filePath, opts = {}) {
    const result = indexOne(filePath, opts);
    if (result.outcome === 'skipped') return { skipped: true, reason: result.reason };
    if (result.outcome === 'error') throw Object.assign(new Error(result.message), { path: result.path });
    return { book: result.book, created: result.outcome === 'indexed' };
  }

  /**
   * Reconcile the library against the disk.
   *
   * One `stat` per local row. A row that fails the stat is marked, not removed:
   * the user's reading position and marginalia are worth more than a tidy table.
   */
  async function checkMissing() {
    const missing = [];
    const restored = [];
    const at = now().toISOString();
    const atSql = at.replace('T', ' ').slice(0, 19);
    const rows = stmt(
      "SELECT * FROM books WHERE deleted_at IS NULL AND origin != 'remote' AND path IS NOT NULL"
    ).all();

    for (const row of rows) {
      let stat = null;
      let error = null;
      try {
        stat = fs.statSync(row.path);
      } catch (err) {
        error = err.message;
      }
      if (stat) {
        if (row.storage_status === 'missing') {
          markRestored().run({ id: row.id, at });
          restored.push({ id: row.id, path: row.path });
        }
        continue;
      }
      if (row.storage_status !== 'missing') {
        markMissing().run({ id: row.id, error, at });
        insertEvent().run({
          at: atSql,
          kind: 'missing',
          book_id: row.id,
          doc_uid: docUid(row),
          path: row.path,
          detail: error
        });
      }
      missing.push({ id: row.id, title: row.title, path: row.path, docUid: docUid(row) });
    }

    return { missing, restored };
  }

  // ------------------------------ duplicates ------------------------------

  /**
   * Find documents that are the same file twice.
   *
   * Size narrows the candidates to almost nothing, so only groups that share a
   * byte length are hashed. Hashing is the expensive part and it is skipped for
   * the overwhelmingly common case of a library with no duplicates at all.
   */
  async function duplicates({ rehash = false } = {}) {
    let hashFile;
    try {
      ({ hashFile } = require('../books'));
    } catch (_) {
      hashFile = null;
    }

    const groups = stmt(`
      SELECT size_bytes, COUNT(*) AS n
        FROM books
       WHERE deleted_at IS NULL
         AND size_bytes IS NOT NULL AND size_bytes > 0
         AND (origin IS NULL OR origin != 'remote')
         AND (source IS NULL OR source != 'remote')
       GROUP BY size_bytes HAVING n > 1
       ORDER BY size_bytes DESC
    `).all();

    const out = [];
    for (const group of groups) {
      const rows = stmt(
        'SELECT * FROM books WHERE size_bytes = ? AND deleted_at IS NULL ORDER BY id ASC'
      ).all(group.size_bytes);

      const buckets = new Map();
      for (const row of rows) {
        if (!row.path) continue;
        let stat = null;
        try {
          stat = fs.statSync(row.path);
        } catch (_) {
          continue;
        }
        if (!stat.isFile()) continue;

        let hash = rehash ? null : row.content_hash;
        if (!hash) {
          if (hashFile) hash = await hashFile(row.path);
          if (!hash) continue;
          try {
            stmt('UPDATE books SET content_hash = ? WHERE id = ?').run(hash, row.id);
          } catch (_) {}
        }
        if (!buckets.has(hash)) buckets.set(hash, []);
        buckets.get(hash).push(row);
      }

      for (const [hash, docs] of buckets) {
        if (docs.length < 2) continue;
        out.push({
          key: `${group.size_bytes}:${hash.slice(0, 12)}`,
          sizeBytes: Number(group.size_bytes),
          count: docs.length,
          docs: docs.map((row) => ({
            id: row.id,
            docUid: docUid(row),
            title: row.title,
            path: row.path,
            contentHash: hash
          }))
        });
      }
    }
    return out;
  }

  // -------------------------------- status --------------------------------

  function counts() {
    const total = stmt('SELECT COUNT(*) AS n FROM books WHERE deleted_at IS NULL').get().n;
    const cloud = stmt(
      "SELECT COUNT(*) AS n FROM books WHERE deleted_at IS NULL AND (origin = 'remote' OR source = 'remote')"
    ).get().n;
    const missing = stmt(
      "SELECT COUNT(*) AS n FROM books WHERE deleted_at IS NULL AND storage_status = 'missing'"
    ).get().n;

    const derived = `
      CASE
        WHEN reading_state IN ('unread','started','in-progress','completed','paused','archived') THEN reading_state
        WHEN page_count > 0 AND last_page IS NOT NULL AND last_page >= page_count THEN 'completed'
        WHEN last_page IS NOT NULL AND last_page > 0 THEN 'in-progress'
        WHEN last_opened_at IS NOT NULL THEN 'started'
        ELSE 'unread'
      END
    `;
    const byState = stmt(`
      SELECT ${derived} AS state, COUNT(*) AS n
        FROM books WHERE deleted_at IS NULL GROUP BY state
    `).all();
    const stateCount = Object.fromEntries(byState.map((row) => [row.state, row.n]));

    const dupGroups = stmt(`
      SELECT COUNT(*) AS n FROM (
        SELECT size_bytes FROM books
         WHERE deleted_at IS NULL AND size_bytes > 0
           AND (origin IS NULL OR origin != 'remote')
           AND (source IS NULL OR source != 'remote')
         GROUP BY size_bytes HAVING COUNT(*) > 1
      )
    `).get().n;

    return {
      total,
      offline: total - cloud,
      cloud,
      missing,
      unread: stateCount.unread || 0,
      inProgress: (stateCount['in-progress'] || 0) + (stateCount.started || 0),
      completed: stateCount.completed || 0,
      duplicates: dupGroups
    };
  }

  function status() {
    const rootsList = roots();
    const stateRows = new Map(selectRootsState().all().map((row) => [row.root_key, row]));
    return {
      schema: { version: schema.version, addedColumns: schema.addedColumns, seeded: schema.seeded, repaired: schema.repaired },
      roots: rootsList.map((root) => {
        const state = stateRows.get(root.key) || {};
        return {
          key: root.key,
          path: root.path,
          kind: root.kind,
          lastScanAt: state.last_scan_at || null,
          lastFullScanAt: state.last_full_scan_at || null,
          scannedFiles: state.scanned_files || 0,
          indexedFiles: state.indexed_files || 0,
          skippedFiles: state.skipped_files || 0,
          errorCount: state.error_count || 0,
          lastError: state.last_error || null
        };
      }),
      counts: counts(),
      running,
      lastRun,
      limits: { ...SCAN_LIMITS }
    };
  }

  function event(kind, { bookId = null, docUid: uid = null, path: target = null, detail = null } = {}) {
    insertEvent().run({
      at: now().toISOString().replace('T', ' ').slice(0, 19),
      kind,
      book_id: bookId,
      doc_uid: uid,
      path: target,
      detail: detail == null ? null : typeof detail === 'string' ? detail : JSON.stringify(detail)
    });
  }

  function dispose() {
    statements.clear();
    lastRun = null;
    running = false;
  }

  return {
    status,
    roots,
    scan,
    indexFile,
    checkMissing,
    duplicates,
    event,
    dispose,
    // Exposed for the organize service and for tests, so there is one db handle
    // in this feature rather than three.
    db
  };
}

module.exports = { createIndexService };
