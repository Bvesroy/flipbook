/* ============================================================================
   Library Explorer — organisation, batch actions and recovery.

   This is the only module in the feature that changes anything: a title, a
   collection, a tag, a directory, the Trash. Everything it changes, it can
   explain afterwards, and everything destructive is routed through the macOS
   Trash so a mistake stays recoverable.

   Two guards are enforced here rather than in the UI, because a renderer can
   be wrong and the main process is the last place that can say no:

     * A cloud document's bytes are never renamed, moved or deleted. The row is
       a handle on someone else's storage; the most this module will do is
       change library metadata (favourite, tags, reading state).

     * A file is never removed from the Trash record. `trash()` keeps the row —
       with its bookmarks, notes, annotations and reading position — marked
       `deleted_at`, so restoring the file restores the document rather than a
       blank entry named after it.

   That second promise is why this module does not reuse `deleteEntry` from
   `library-files.js`: that path is the permanent "delete" a user asks for from
   Finder, and it deliberately drops the row. The Explorer's Trash is a
   different promise and it says so.
   ========================================================================== */

const nodeFs = require('node:fs');
const nodeOs = require('node:os');
const nodePath = require('node:path');
const { validateRule, deriveDocType, docUid } = require('./contracts');
const { compileRule } = require('./query-service');

function createOrganizeService({
  store,
  booksDir,
  indexService,
  fs = nodeFs,
  path = nodePath,
  os = nodeOs,
  now = () => new Date(),
  trash = null,
  trashDirs = null
} = {}) {
  if (!store || !store._db) throw new Error('createOrganizeService needs a store');
  const db = store._db;

  const trashFunction = typeof trash === 'function'
    ? trash
    : async (target) => {
      // Electron's `shell.trashItem` is injected by the IPC layer. Without it
      // there is no safe default: this service must never fall back to unlink.
      throw new Error('No Trash implementation is available in this process.');
    };

  const directories = Array.isArray(trashDirs) && trashDirs.length
    ? trashDirs
    : [path.join(os.homedir(), '.Trash')];

  const statements = new Map();
  function stmt(sql) {
    const hit = statements.get(sql);
    if (hit) return hit;
    const prepared = db.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  }

  const selectBook = () => stmt('SELECT * FROM books WHERE id = ?');
  const selectFolder = () => stmt('SELECT * FROM folders WHERE id = ?');
  const setDocUidEvent = () =>
    stmt('INSERT INTO explorer_events (at, kind, book_id, doc_uid, path, detail) VALUES (@at, @kind, @book_id, @doc_uid, @path, @detail)');
  const insertTrash = () =>
    stmt(`INSERT INTO explorer_trash (book_id, doc_uid, title, original_path, trash_path, size_bytes, trashed_at, detail)
          VALUES (@book_id, @doc_uid, @title, @original_path, @trash_path, @size_bytes, @trashed_at, @detail)`);
  const updateTrashRestored = () =>
    stmt('UPDATE explorer_trash SET restored_at = ? WHERE id = ?');

  function event(kind, row, detail) {
    if (indexService && typeof indexService.event === 'function') {
      indexService.event(kind, {
        bookId: row ? row.id : null,
        docUid: row ? docUid(row) : null,
        path: row ? row.path : null,
        detail
      });
      return;
    }
    setDocUidEvent().run({
      at: now().toISOString().replace('T', ' ').slice(0, 19),
      kind,
      book_id: row ? row.id : null,
      doc_uid: row ? docUid(row) : null,
      path: row ? row.path : null,
      detail: detail == null ? null : typeof detail === 'string' ? detail : JSON.stringify(detail)
    });
  }

  /**
   * `reading_state` is one of the columns the Explorer added, so the store's
   * column map — which predates it — cannot write it. One prepared statement
   * here keeps that fact in one place instead of scattering raw SQL through the
   * batch switch.
   */
  function setReadingState(id, state) {
    stmt('UPDATE books SET reading_state = ? WHERE id = ?').run(state, id);
  }

  function isCloudRow(row) {
    return Boolean(row) && (row.origin === 'remote' || row.source === 'remote');
  }

  function rowsFor(ids) {
    const out = [];
    const refused = [];
    for (const raw of Array.isArray(ids) ? ids : [ids]) {
      const id = Number(raw);
      if (!Number.isFinite(id)) {
        refused.push({ id: raw, reason: 'That is not a document id.' });
        continue;
      }
      const row = selectBook().get(id);
      if (!row) refused.push({ id, reason: 'That document is no longer in the library.' });
      else if (row.deleted_at) refused.push({ id, reason: 'That document is already in the Trash.' });
      else out.push(row);
    }
    return { rows: out, refused };
  }

  // --------------------------------- moving ---------------------------------

  /** Move documents between collections. Metadata only; no file is touched. */
  async function move({ ids, folderId = null } = {}) {
    const { rows, refused } = rowsFor(ids);
    let target = null;
    if (folderId != null) {
      // `listFolders()` only returns collections. A folder *link* is a real row
      // with a real path, and moving a document into it is a filesystem move,
      // not a collection assignment — so it gets an accurate refusal instead of
      // "does not exist".
      target = store.listFolders().find((folder) => folder.id === Number(folderId))
        || selectFolder().get(Number(folderId));
      if (!target) throw new Error('That collection does not exist.');
      if (target.kind && target.kind !== 'collection') {
        throw new Error('That folder is a file location, not a collection. Move the file instead.');
      }
    }
    for (const row of rows) {
      store.setBookFolders(row.id, folderId == null ? null : Number(folderId));
      event('move-collection', row, { folderId: folderId == null ? null : Number(folderId) });
    }
    return { ok: true, moved: rows.map((row) => row.id), refused };
  }

  /**
   * Move a file to a directory on this Mac.
   *
   * `fs.renameSync` fails with EXDEV across volumes, which is exactly the case
   * of dragging a document from an internal disk to an external one. The
   * fallback copies, verifies the byte count, and only then unlinks — so a
   * failure leaves the original in place rather than half-copied.
   */
  async function moveToDirectory({ ids, directory } = {}) {
    if (!directory) throw new Error('A destination folder is required.');
    const target = path.resolve(String(directory));
    let stat = null;
    try {
      stat = fs.statSync(target);
    } catch (err) {
      throw Object.assign(new Error(`The destination folder is not available: ${err.message}`), { code: err.code });
    }
    if (!stat.isDirectory()) throw new Error('The destination is not a folder.');

    const { rows, refused } = rowsFor(ids);
    const moved = [];

    for (const row of rows) {
      if (isCloudRow(row)) {
        refused.push({ id: row.id, reason: 'A cloud document is never moved on disk. Its bytes belong to the provider.' });
        continue;
      }
      if (!row.path) {
        refused.push({ id: row.id, reason: 'This document has no file path to move.' });
        continue;
      }
      let source = null;
      try {
        source = fs.statSync(row.path);
      } catch (err) {
        refused.push({ id: row.id, reason: `The file is not available: ${err.message}` });
        continue;
      }
      if (!source.isFile()) {
        refused.push({ id: row.id, reason: 'The path is not a file.' });
        continue;
      }

      const destination = path.join(target, path.basename(row.path));
      if (path.resolve(destination) === path.resolve(row.path)) {
        refused.push({ id: row.id, reason: 'The file is already in that folder.' });
        continue;
      }
      if (fs.existsSync(destination)) {
        refused.push({ id: row.id, reason: `“${path.basename(destination)}” already exists in that folder.` });
        continue;
      }

      try {
        try {
          fs.renameSync(row.path, destination);
        } catch (err) {
          if (err.code !== 'EXDEV') throw err;
          fs.copyFileSync(row.path, destination);
          const copied = fs.statSync(destination);
          if (copied.size !== source.size) {
            try { fs.unlinkSync(destination); } catch (_) {}
            throw new Error('The copy was incomplete, so the original was kept.');
          }
          fs.unlinkSync(row.path);
        }
      } catch (err) {
        refused.push({ id: row.id, reason: err.message });
        continue;
      }

      // The row follows the file. `indexed_at` is cleared so the next scan
      // confirms the new location instead of trusting a stale fingerprint.
      store.updateBook(row.id, { path: destination, modifiedAt: now().toISOString() });
      stmt('UPDATE books SET indexed_at = NULL, content_key = NULL WHERE id = ?').run(row.id);
      event('move-file', { ...row, path: destination }, { from: row.path });
      moved.push({ id: row.id, path: destination });
    }

    return { ok: true, moved, refused };
  }

  /** Rename the document's title. The file on disk keeps its name. */
  async function rename({ id, title } = {}) {
    const row = selectBook().get(Number(id));
    if (!row) throw new Error('That document is no longer in the library.');
    const clean = String(title || '').trim();
    if (!clean) throw new Error('A document needs a name.');
    if (clean === row.title) return { ok: true, book: row, unchanged: true };
    const book = store.updateBook(row.id, { title: clean, modifiedAt: now().toISOString() });
    event('rename', row, { from: row.title, to: clean });
    return { ok: true, book };
  }

  /**
   * Rename the file itself, keeping the extension.
   *
   * The extension is preserved because the format is what the reader uses to
   * decide how to open the document; renaming `paper.pdf` to `paper` would
   * quietly produce a file Flipbook can no longer open.
   */
  async function renameFile({ id, name } = {}) {
    const row = selectBook().get(Number(id));
    if (!row) throw new Error('That document is no longer in the library.');
    if (isCloudRow(row)) throw new Error('A cloud document is never renamed on disk.');
    if (!row.path) throw new Error('This document has no file to rename.');

    const clean = String(name || '').trim();
    if (!clean) throw new Error('A file needs a name.');
    if (/[\\/]/.test(clean)) throw new Error('A file name cannot contain a path separator.');

    const ext = path.extname(row.path);
    const base = clean.toLowerCase().endsWith(ext.toLowerCase()) ? clean : clean + ext;
    const destination = path.join(path.dirname(row.path), base);
    if (destination === row.path) return { ok: true, book: row, unchanged: true };
    if (fs.existsSync(destination)) throw new Error(`“${base}” already exists in that folder.`);

    fs.renameSync(row.path, destination);
    store.updateBook(row.id, { path: destination, modifiedAt: now().toISOString() });
    stmt('UPDATE books SET indexed_at = NULL, content_key = NULL WHERE id = ?').run(row.id);
    event('rename-file', { ...row, path: destination }, { from: path.basename(row.path), to: base });
    return { ok: true, book: store.getBook(row.id) };
  }

  // ------------------------------- batch work -------------------------------

  const BATCH_OPS = new Set([
    'favorite', 'unfavorite', 'addTag', 'removeTag', 'assignCategory', 'removeCategory',
    'markRead', 'markUnread', 'archive', 'restoreReading', 'addNote'
  ]);

  /**
   * Batch operations.
   *
   * Every op is a metadata change, so a cloud document is allowed here: marking
   * a cloud paper as finished is a fact about the reader, not a request to
   * touch the provider's storage.
   */
  async function batch({ ids, op, value = null } = {}) {
    if (!BATCH_OPS.has(op)) throw new Error(`Unknown batch operation: ${op}`);
    const { rows, refused } = rowsFor(ids);
    const changed = [];

    for (const row of rows) {
      switch (op) {
        case 'favorite':
        case 'unfavorite': {
          const want = op === 'favorite';
          if (Boolean(row.is_favorite) === want) break;
          store.updateBook(row.id, { isFavorite: want ? 1 : 0 });
          changed.push(row.id);
          break;
        }
        case 'addTag':
        case 'removeTag': {
          const tag = String(value || '').trim();
          if (!tag) throw new Error('A tag name is required.');
          const current = store.listBookTags(row.id);
          const next = op === 'addTag'
            ? [...new Set([...current, tag])]
            : current.filter((name) => name.toLowerCase() !== tag.toLowerCase());
          store.setBookTags(row.id, next);
          changed.push(row.id);
          break;
        }
        case 'assignCategory':
        case 'removeCategory': {
          const categoryId = Number(value);
          if (!Number.isFinite(categoryId)) throw new Error('A category is required.');
          const current = store.getBookCategories(row.id).map((category) => category.id);
          const next = op === 'assignCategory'
            ? [...new Set([...current, categoryId])]
            : current.filter((id2) => id2 !== categoryId);
          store.assignBookCategories(row.id, next);
          changed.push(row.id);
          break;
        }
        case 'markRead': {
          const total = Number(row.page_count) || 0;
          if (total) store.saveProgress(row.id, total);
          setReadingState(row.id, 'completed');
          changed.push(row.id);
          break;
        }
        case 'markUnread': {
          // An explicit state, not a wiped position: the reader asked to see
          // this as unread, and may well want their place back afterwards.
          setReadingState(row.id, 'unread');
          changed.push(row.id);
          break;
        }
        case 'archive': {
          setReadingState(row.id, 'archived');
          changed.push(row.id);
          break;
        }
        case 'restoreReading': {
          setReadingState(row.id, null);
          changed.push(row.id);
          break;
        }
        case 'addNote': {
          const text = String(value || '').trim();
          if (!text) throw new Error('A note needs text.');
          store.addNote(row.id, Number(row.last_page) || 1, text);
          changed.push(row.id);
          break;
        }
        default:
          break;
      }
      event(`batch:${op}`, row, { value });
    }

    return { ok: true, op, changed, refused };
  }

  // --------------------------------- trash ----------------------------------

  /**
   * Find where the platform put a file it just trashed.
   *
   * `shell.trashItem` does not return the destination, and macOS renames a
   * collision to "name 2.pdf". The newest matching entry after the call started
   * is the only reliable answer, so it is searched for rather than assumed. If
   * nothing is found the receipt records a null path and `restore` says plainly
   * that it cannot locate the file, which is better than a restore that
   * silently moves the wrong one.
   */
  function locateInTrash(basename, startedAt) {
    for (const dir of directories) {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (_) {
        continue;
      }
      let best = null;
      const stem = path.parse(basename).name;
      for (const entry of entries) {
        // The platform may keep the name or append " 2" on a collision. Sorting
        // the whole directory by name rather than taking the first forty entries
        // keeps a busy Trash from hiding the file that was just moved into it.
        if (entry.name !== basename && !entry.name.startsWith(`${stem} `)) continue;
        const candidate = path.join(dir, entry.name);
        if (path.extname(entry.name) !== path.extname(basename)) continue;
        let stat = null;
        try {
          stat = fs.statSync(candidate);
        } catch (_) {
          continue;
        }
        if (!stat.isFile()) continue;
        if (stat.mtimeMs + 1000 < startedAt) continue;
        if (!best || stat.mtimeMs > best.mtimeMs) best = { path: candidate, mtimeMs: stat.mtimeMs };
      }
      if (best) return best.path;
    }
    return null;
  }

  async function trashDocuments({ ids } = {}) {
    const { rows, refused } = rowsFor(ids);
    const trashed = [];

    for (const row of rows) {
      if (isCloudRow(row)) {
        refused.push({ id: row.id, reason: 'A cloud document is never deleted from this Mac. Discard its offline copy instead.' });
        continue;
      }
      if (!row.path) {
        refused.push({ id: row.id, reason: 'This document has no file to move to the Trash.' });
        continue;
      }
      if (!fs.existsSync(row.path)) {
        refused.push({ id: row.id, reason: 'The file is not where the library expects it, so there is nothing to trash.' });
        continue;
      }

      const started = Date.now();
      try {
        await trashFunction(row.path);
      } catch (err) {
        refused.push({ id: row.id, reason: `The file could not be moved to the Trash: ${err.message}` });
        continue;
      }

      const trashPath = locateInTrash(path.basename(row.path), started);
      let size = null;
      try {
        size = fs.statSync(row.path).size;
      } catch (_) {
        size = row.size_bytes == null ? null : Number(row.size_bytes);
      }

      // The row stays. Only its state changes. This is what makes restore a
      // restore rather than a re-import.
      stmt("UPDATE books SET deleted_at = ?, storage_status = 'missing', path = ? WHERE id = ?")
        .run(now().toISOString(), row.path, row.id);

      const info = insertTrash().run({
        book_id: row.id,
        doc_uid: docUid(row),
        title: row.title,
        original_path: row.path,
        trash_path: trashPath,
        size_bytes: size,
        trashed_at: now().toISOString(),
        detail: trashPath ? null : 'The platform did not expose the trashed path.'
      });

      event('trash', row, { trashPath });
      trashed.push({
        id: row.id,
        title: row.title,
        trashId: Number(info.lastInsertRowid),
        trashPath,
        restorable: Boolean(trashPath)
      });
    }

    return { ok: true, trashed, refused };
  }

  function trashList() {
    return stmt(`
      SELECT * FROM explorer_trash WHERE restored_at IS NULL ORDER BY trashed_at DESC, id DESC
    `).all().map((row) => {
      let restorable = false;
      if (row.trash_path) {
        try {
          restorable = fs.statSync(row.trash_path).isFile();
        } catch (_) {
          restorable = false;
        }
      }
      return {
        trashId: row.id,
        bookId: row.book_id,
        docUid: row.doc_uid,
        title: row.title,
        originalPath: row.original_path,
        trashPath: row.trash_path,
        sizeBytes: row.size_bytes,
        trashedAt: row.trashed_at,
        restorable,
        detail: row.detail
      };
    });
  }

  async function restore({ trashId } = {}) {
    const receipt = stmt('SELECT * FROM explorer_trash WHERE id = ?').get(Number(trashId));
    if (!receipt) throw new Error('That Trash entry no longer exists.');
    if (receipt.restored_at) throw new Error('That document was already restored.');
    if (!receipt.trash_path) {
      throw new Error('The file could not be located in the Trash, so it cannot be restored automatically.');
    }

    let stat = null;
    try {
      stat = fs.statSync(receipt.trash_path);
    } catch (err) {
      throw new Error(`The file is no longer in the Trash: ${err.message}`);
    }
    if (!stat.isFile()) throw new Error('The Trash entry is not a file.');

    const destination = receipt.original_path;
    if (fs.existsSync(destination)) {
      throw new Error(`“${path.basename(destination)}” already exists at the original location.`);
    }

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try {
      fs.renameSync(receipt.trash_path, destination);
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      fs.copyFileSync(receipt.trash_path, destination);
      const copied = fs.statSync(destination);
      if (copied.size !== stat.size) {
        try { fs.unlinkSync(destination); } catch (_) {}
        throw new Error('The copy was incomplete, so the file was left in the Trash.');
      }
      fs.unlinkSync(receipt.trash_path);
    }

    stmt("UPDATE books SET deleted_at = NULL, storage_status = 'unknown', path = ?, indexed_at = NULL, content_key = NULL WHERE id = ?")
      .run(destination, receipt.book_id);
    updateTrashRestored().run(now().toISOString(), receipt.id);

    const row = selectBook().get(receipt.book_id);
    event('restore', row, { from: receipt.trash_path, to: destination });
    return { ok: true, book: row, path: destination };
  }

  // --------------------------- smart collections ---------------------------

  function normaliseRule(rule) {
    const checked = validateRule(rule);
    if (!checked.ok) throw new Error(checked.reason);
    // Compiling proves the rule can actually answer a query before it is
    // stored. A saved collection that throws when opened is worse than one
    // that refuses to save.
    compileRule(checked.rule);
    return checked.rule;
  }

  function listSmartCollections() {
    return stmt(`
      SELECT * FROM explorer_smart_collections ORDER BY sort_order ASC, name COLLATE NOCASE ASC
    `).all().map((row) => ({
      id: row.id,
      name: row.name,
      icon: row.icon,
      color: row.color,
      rule: (() => {
        try { return JSON.parse(row.rule_json); } catch (_) { return null; }
      })(),
      sortOrder: row.sort_order,
      isSeed: Boolean(row.is_seed)
    }));
  }

  function createSmartCollection({ name, rule, icon = null, color = null, sortOrder = 0 } = {}) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('A collection needs a name.');
    const normalised = normaliseRule(rule);
    const clash = stmt('SELECT id FROM explorer_smart_collections WHERE name = ? COLLATE NOCASE').get(clean);
    if (clash) throw new Error(`A collection called “${clean}” already exists.`);
    const info = stmt(`
      INSERT INTO explorer_smart_collections (name, icon, color, rule_json, sort_order, is_seed)
      VALUES (?, ?, ?, ?, ?, 0)
    `).run(clean, icon, color, JSON.stringify(normalised), Number(sortOrder) || 0);
    return { ok: true, collection: listSmartCollections().find((row) => row.id === Number(info.lastInsertRowid)) };
  }

  function updateSmartCollection(id, patch = {}) {
    const row = stmt('SELECT * FROM explorer_smart_collections WHERE id = ?').get(Number(id));
    if (!row) throw new Error('That collection no longer exists.');
    const next = {
      name: patch.name == null ? row.name : String(patch.name).trim(),
      icon: patch.icon === undefined ? row.icon : patch.icon,
      color: patch.color === undefined ? row.color : patch.color,
      rule_json: patch.rule === undefined ? row.rule_json : JSON.stringify(normaliseRule(patch.rule)),
      sort_order: patch.sortOrder == null ? row.sort_order : Number(patch.sortOrder) || 0
    };
    if (!next.name) throw new Error('A collection needs a name.');
    stmt(`
      UPDATE explorer_smart_collections
         SET name = @name, icon = @icon, color = @color, rule_json = @rule_json,
             sort_order = @sort_order, updated_at = datetime('now')
       WHERE id = @id
    `).run({ ...next, id: Number(id) });
    return { ok: true, collection: listSmartCollections().find((entry) => entry.id === Number(id)) };
  }

  function deleteSmartCollection(id) {
    const info = stmt('DELETE FROM explorer_smart_collections WHERE id = ?').run(Number(id));
    return { ok: info.changes > 0 };
  }

  function createFolder({ name, parentId = null } = {}) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('A collection needs a name.');
    const id = store.addFolder(clean, parentId == null ? null : Number(parentId));
    return { ok: true, folder: { id, name: clean, parentId: parentId == null ? null : Number(parentId) } };
  }

  async function detectDuplicates() {
    if (!indexService || typeof indexService.duplicates !== 'function') {
      throw new Error('Duplicate detection needs the index service.');
    }
    return indexService.duplicates();
  }

  return {
    move,
    moveToDirectory,
    rename,
    renameFile,
    batch,
    trash: trashDocuments,
    trashList,
    restore,
    smartCollections: listSmartCollections,
    createSmartCollection,
    updateSmartCollection,
    deleteSmartCollection,
    createFolder,
    detectDuplicates,
    // Exposed so the IPC layer can pre-compute a doc type after a metadata
    // change without reaching for the contracts module twice.
    deriveDocType,
    db
  };
}

module.exports = { createOrganizeService };
