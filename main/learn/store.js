/* ============================================================================
   Learn store.

   The rules behind every Learn surface. The renderer never writes SQL and never
   computes a percentage: whatever the dashboard, a folder and a course show,
   they all read from these functions.

   Two invariants the rest of the app depends on:

   1. Learn references books, it does not own them. Every write here touches a
      Learn table only; `books` rows are read for titles, pages and progress.
      `removeBookFromFolder` removes a join row, never a file.

   2. Ordering is explicit. Course and folder positions are integers written by
      `reorderCourseBooks` / `reorderFolderBooks` from the array the user
      dropped, renumbered densely from 0 so a saved order survives a restart
      exactly as it was arranged.
   ========================================================================== */

'use strict';

const C = require('./contracts');
const { ensureLearnSchema } = require('./schema');

const MAX_COVERS_ID = 0;

function createLearnStore({ db, now = () => new Date(), coversDir = null } = {}) {
  if (!db) throw new Error('createLearnStore needs a database');
  ensureLearnSchema(db);

  const statements = new Map();
  function stmt(sql) {
    const hit = statements.get(sql);
    if (hit) return hit;
    const prepared = db.prepare(sql);
    statements.set(sql, prepared);
    return prepared;
  }
  const tx = (fn) => db.transaction(fn)();
  const iso = () => now().toISOString();

  function hasTable(name) {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  }
  const hasReadingStats = hasTable('reading_document_stats');

  // ------------------------------------------------------------------ books --

  const BOOK_COLUMNS = `id, title, author, cover_path, page_count, last_page, last_opened_at,
                        format, origin, created_at, path`;

  function bookRow(bookId) {
    return stmt(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).get(Number(bookId)) || null;
  }

  function requireBook(bookId) {
    const row = bookRow(bookId);
    if (!row) throw new Error(`book ${bookId} does not exist in the library`);
    return row;
  }

  function booksByIds(ids) {
    if (!ids.length) return new Map();
    const placeholders = ids.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id IN (${placeholders})`)
      .all(...ids.map(Number));
    return new Map(rows.map((r) => [Number(r.id), r]));
  }

  /** Reading-service progress, when that module has recorded any. */
  function documentStats(bookIds) {
    if (!hasReadingStats || !bookIds.length) return new Map();
    const placeholders = bookIds.map(() => '?').join(',');
    try {
      const rows = db
        .prepare(
          `SELECT book_id, status, progress_page, progress_percent
             FROM reading_document_stats WHERE book_id IN (${placeholders})`
        )
        .all(...bookIds.map(Number));
      return new Map(rows.map((r) => [Number(r.book_id), r]));
    } catch (_) {
      return new Map();
    }
  }

  /**
   * Effective progress for one book in one scope.
   *
   * A manual completion wins. Otherwise the furthest of (a) the scope's own
   * remembered page, (b) the library's resume page, and (c) the reading
   * service's recorded page is used, so the number never moves backwards when
   * the same book is read from a different surface.
   */
  function effectiveProgress({ progressRow, book, readingRow }) {
    if (progressRow && progressRow.completed) return { percent: 1, completed: true, lastPage: progressRow.last_page };
    const pages = Number((book && book.page_count) || (progressRow && progressRow.page_count) || 0);
    const candidates = [
      progressRow && progressRow.last_page,
      book && book.last_page,
      readingRow && readingRow.progress_page
    ]
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v > 0);
    const lastPage = candidates.length ? Math.max(...candidates) : null;
    let percent = Number((progressRow && progressRow.percent) || 0);
    if (readingRow && readingRow.status === 'completed') percent = 1;
    if (pages > 0 && lastPage != null) percent = Math.max(percent, Math.min(1, lastPage / pages));
    if (pages > 1 && lastPage != null && lastPage >= pages) percent = 1;
    return { percent: Math.max(0, Math.min(1, percent)), completed: percent >= 0.999, lastPage };
  }

  // ------------------------------------------------------------- categories --

  function listCategories() {
    const rows = db
      .prepare(
        `SELECT c.*,
                (SELECT COUNT(*) FROM learn_category_books cb WHERE cb.category_id = c.id) AS book_count,
                (SELECT COUNT(*) FROM learn_folders f WHERE f.category_id = c.id) AS folder_count
           FROM learn_categories c
          ORDER BY c.sort_order ASC, c.id ASC`
      )
      .all();
    return rows.map((r) => {
      const mapped = C.mapCategory(r);
      mapped.courses = Number(
        db.prepare('SELECT COUNT(*) AS n FROM learn_courses WHERE category_id = ?').get(r.id).n
      );
      return mapped;
    });
  }

  function getCategory(categoryId) {
    const row = db.prepare('SELECT * FROM learn_categories WHERE id = ?').get(Number(categoryId));
    return row ? C.mapCategory(row) : null;
  }

  function createCategory(input) {
    const value = C.normalizeCategory(input);
    return tx(() => {
      const order =
        value.sortOrder ||
        Number(db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM learn_categories').get().n);
      const at = iso();
      const info = db
        .prepare(
          `INSERT INTO learn_categories (name, description, icon, color, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(value.name, value.description, value.icon, value.color, order, at, at);
      return getCategory(info.lastInsertRowid);
    });
  }

  function updateCategory(categoryId, patch = {}) {
    const current = getCategory(categoryId);
    if (!current) throw new Error('category not found');
    const merged = C.normalizeCategory({
      name: patch.name != null ? patch.name : current.name,
      description: patch.description !== undefined ? patch.description : current.description,
      icon: patch.icon !== undefined ? patch.icon : current.icon,
      color: patch.color !== undefined ? patch.color : current.color,
      sortOrder: patch.sortOrder !== undefined ? patch.sortOrder : current.sortOrder
    });
    db.prepare(
      `UPDATE learn_categories SET name = ?, description = ?, icon = ?, color = ?, sort_order = ?, updated_at = ?
        WHERE id = ?`
    ).run(merged.name, merged.description, merged.icon, merged.color, merged.sortOrder, iso(), Number(categoryId));
    return getCategory(categoryId);
  }

  /**
   * Delete a category. Its folders and courses are unlinked (category_id goes
   * null); its books stay in the library and stay in their other scopes.
   */
  function deleteCategory(categoryId) {
    const current = getCategory(categoryId);
    if (!current) throw new Error('category not found');
    return tx(() => {
      db.prepare('DELETE FROM learn_categories WHERE id = ?').run(Number(categoryId));
      return { ok: true, deleted: current.name, booksKept: current.bookCount || 0 };
    });
  }

  function reorderCategories(orderedIds) {
    if (!Array.isArray(orderedIds)) throw new Error('orderedIds must be an array');
    return tx(() => {
      const update = db.prepare('UPDATE learn_categories SET sort_order = ?, updated_at = ? WHERE id = ?');
      const at = iso();
      orderedIds.forEach((raw, index) => update.run(index, at, C.id(raw, 'category id')));
      return listCategories();
    });
  }

  function categoryBooks(categoryId) {
    const rows = db
      .prepare(
        `SELECT cb.book_id, cb.position, cb.added_at, b.*
           FROM learn_category_books cb JOIN books b ON b.id = cb.book_id
          WHERE cb.category_id = ?
          ORDER BY cb.position ASC, cb.added_at ASC`
      )
      .all(Number(categoryId));
    return decorateBooks(rows, 'category', Number(categoryId));
  }

  function addBooksToCategory(categoryId, bookIds = []) {
    requireCategory(categoryId);
    const ids = normalizeIds(bookIds);
    return tx(() => {
      const next = Number(
        db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM learn_category_books WHERE category_id = ?').get(
          Number(categoryId)
        ).n
      );
      const insert = db.prepare(
        'INSERT OR IGNORE INTO learn_category_books (category_id, book_id, position, added_at) VALUES (?, ?, ?, ?)'
      );
      let added = 0;
      const at = iso();
      ids.forEach((bookId, index) => {
        requireBook(bookId);
        const info = insert.run(Number(categoryId), bookId, next + index, at);
        added += info.changes;
      });
      return { ok: true, added, skipped: ids.length - added };
    });
  }

  function removeBookFromCategory(categoryId, bookId) {
    ensureProgressScope('category', categoryId, bookId);
    const info = db
      .prepare('DELETE FROM learn_category_books WHERE category_id = ? AND book_id = ?')
      .run(Number(categoryId), Number(bookId));
    return { ok: true, removed: info.changes > 0 };
  }

  function requireCategory(categoryId) {
    const row = db.prepare('SELECT id FROM learn_categories WHERE id = ?').get(Number(categoryId));
    if (!row) throw new Error('category not found');
  }

  // ---------------------------------------------------------------- folders --

  function listFolders() {
    const rows = db
      .prepare(
        `SELECT f.*,
                (SELECT COUNT(*) FROM learn_folder_books fb WHERE fb.folder_id = f.id) AS direct_book_count,
                (SELECT COUNT(*) FROM learn_folders c WHERE c.parent_id = f.id) AS child_count
           FROM learn_folders f
          ORDER BY f.sort_order ASC, f.name COLLATE NOCASE ASC, f.id ASC`
      )
      .all();
    const byId = new Map();
    for (const row of rows) {
      const mapped = C.mapFolder(row);
      mapped.childCount = Number(row.child_count) || 0;
      mapped.bookCount = mapped.directBookCount;
      mapped.totalBooks = mapped.bookCount;
      byId.set(mapped.id, mapped);
    }
    // Depth and rolled-up totals, computed from the tree rather than stored.
    const depthOf = (folder, seen = new Set()) => {
      if (!folder.parentId || seen.has(folder.id)) return 0;
      const parent = byId.get(folder.parentId);
      if (!parent) return 0;
      seen.add(folder.id);
      return 1 + depthOf(parent, seen);
    };
    for (const folder of byId.values()) folder.depth = depthOf(folder);
    const totalOf = (folder) => {
      let total = folder.bookCount;
      for (const child of byId.values()) if (child.parentId === folder.id) total += totalOf(child);
      return total;
    };
    for (const folder of byId.values()) folder.totalBooks = totalOf(folder);
    return [...byId.values()];
  }

  function getFolder(folderId) {
    const row = db
      .prepare(
        `SELECT f.*, (SELECT COUNT(*) FROM learn_folder_books fb WHERE fb.folder_id = f.id) AS direct_book_count
           FROM learn_folders f WHERE f.id = ?`
      )
      .get(Number(folderId));
    return row ? C.mapFolder(row) : null;
  }

  /** Ancestor chain, root first, excluding the folder itself. */
  function folderPath(folderId) {
    const chain = [];
    let current = getFolder(folderId);
    const seen = new Set();
    while (current && current.parentId && !seen.has(current.id)) {
      seen.add(current.id);
      const parent = getFolder(current.parentId);
      if (!parent) break;
      chain.unshift(parent);
      current = parent;
    }
    return chain;
  }

  function createFolder(input) {
    const value = C.normalizeFolder(input);
    if (value.parentId != null) requireFolder(value.parentId);
    if (value.categoryId != null) requireCategory(value.categoryId);
    const at = iso();
    const order = Number(
      db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM learn_folders WHERE parent_id IS ?'
        )
        .get(value.parentId).n
    );
    const info = db
      .prepare(
        `INSERT INTO learn_folders
           (name, parent_id, category_id, description, icon, color, cover_path, cover_kind, cover_preset,
            sort_order, layout, sort_mode, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        value.name,
        value.parentId,
        value.categoryId,
        value.description,
        value.icon,
        value.color,
        value.coverPath,
        value.coverKind,
        value.coverPreset,
        order,
        value.layout,
        value.sortMode,
        at,
        at
      );
    return getFolder(info.lastInsertRowid);
  }

  function updateFolder(folderId, patch = {}) {
    const current = getFolder(folderId);
    if (!current) throw new Error('folder not found');
    const merged = C.normalizeFolder({
      name: patch.name !== undefined ? patch.name : current.name,
      parentId: patch.parentId !== undefined ? patch.parentId : current.parentId,
      categoryId: patch.categoryId !== undefined ? patch.categoryId : current.categoryId,
      description: patch.description !== undefined ? patch.description : current.description,
      icon: patch.icon !== undefined ? patch.icon : current.icon,
      color: patch.color !== undefined ? patch.color : current.color,
      coverPath: patch.coverPath !== undefined ? patch.coverPath : current.coverPath,
      coverKind: patch.coverKind !== undefined ? patch.coverKind : current.coverKind,
      coverPreset: patch.coverPreset !== undefined ? patch.coverPreset : current.coverPreset,
      layout: patch.layout !== undefined ? patch.layout : current.layout,
      sortMode: patch.sortMode !== undefined ? patch.sortMode : current.sortMode
    });
    if (merged.parentId != null) requireFolder(merged.parentId);
    if (merged.parentId === Number(folderId)) throw new Error('a folder cannot be its own parent');
    if (merged.parentId != null && isDescendant(merged.parentId, folderId)) {
      throw new Error('a folder cannot be moved inside one of its own sub-folders');
    }
    db.prepare(
      `UPDATE learn_folders SET name = ?, parent_id = ?, category_id = ?, description = ?, icon = ?, color = ?,
              cover_path = ?, cover_kind = ?, cover_preset = ?, layout = ?, sort_mode = ?, updated_at = ?
        WHERE id = ?`
    ).run(
      merged.name,
      merged.parentId,
      merged.categoryId,
      merged.description,
      merged.icon,
      merged.color,
      merged.coverPath,
      merged.coverKind,
      merged.coverPreset,
      merged.layout,
      merged.sortMode,
      iso(),
      Number(folderId)
    );
    return getFolder(folderId);
  }

  function isDescendant(candidateId, ancestorId) {
    let current = Number(candidateId);
    const seen = new Set();
    while (current != null && !seen.has(current)) {
      if (current === Number(ancestorId)) return true;
      seen.add(current);
      const row = db.prepare('SELECT parent_id FROM learn_folders WHERE id = ?').get(current);
      current = row && row.parent_id != null ? Number(row.parent_id) : null;
    }
    return false;
  }

  function requireFolder(folderId) {
    const row = db.prepare('SELECT id FROM learn_folders WHERE id = ?').get(Number(folderId));
    if (!row) throw new Error('folder not found');
  }

  /**
   * Delete a folder and its sub-folders. Source books are untouched: only
   * membership rows disappear. The return value reports exactly that so the UI
   * can say it out loud.
   */
  function deleteFolder(folderId) {
    const folder = getFolder(folderId);
    if (!folder) throw new Error('folder not found');
    const descendants = [];
    const walk = (id) => {
      for (const child of listFolders()) {
        if (child.parentId === id) {
          descendants.push(child);
          walk(child.id);
        }
      }
    };
    walk(Number(folderId));
    const all = [folder, ...descendants];
    return tx(() => {
      let unlinked = 0;
      for (const item of all) {
        unlinked += db.prepare('SELECT COUNT(*) AS n FROM learn_folder_books WHERE folder_id = ?').get(item.id).n;
      }
      db.prepare('DELETE FROM learn_folders WHERE id = ?').run(Number(folderId));
      return {
        ok: true,
        deleted: folder.name,
        deletedFolders: all.length,
        unlinkedBooks: unlinked,
        booksKept: unlinked
      };
    });
  }

  function reorderFolders(orderedIds, parentId = null) {
    if (!Array.isArray(orderedIds)) throw new Error('orderedIds must be an array');
    const at = iso();
    return tx(() => {
      const update = db.prepare('UPDATE learn_folders SET sort_order = ?, parent_id = ?, updated_at = ? WHERE id = ?');
      orderedIds.forEach((raw, index) => update.run(index, parentId == null ? null : Number(parentId), at, C.id(raw)));
      return listFolders();
    });
  }

  function folderBooks(folderId, { sortMode = null, recursive = false } = {}) {
    const folder = getFolder(folderId);
    if (!folder) throw new Error('folder not found');
    const ids = recursive ? descendantFolderIds(folderId) : [Number(folderId)];
    const placeholders = ids.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT fb.folder_id, fb.position, fb.added_at, b.*
           FROM learn_folder_books fb JOIN books b ON b.id = fb.book_id
          WHERE fb.folder_id IN (${placeholders})`
      )
      .all(...ids);
    const decorated = decorateBooks(rows, 'folder', Number(folderId));
    const mode = sortMode || folder.sortMode || 'custom';
    return sortBooks(decorated, mode);
  }

  function descendantFolderIds(folderId) {
    const out = [Number(folderId)];
    const folders = listFolders();
    const walk = (id) => {
      for (const f of folders) {
        if (f.parentId === id) {
          out.push(f.id);
          walk(f.id);
        }
      }
    };
    walk(Number(folderId));
    return out;
  }

  function addBooksToFolder(folderId, bookIds = []) {
    requireFolder(folderId);
    const ids = normalizeIds(bookIds);
    const at = iso();
    return tx(() => {
      const next = Number(
        db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM learn_folder_books WHERE folder_id = ?').get(
          Number(folderId)
        ).n
      );
      const insert = db.prepare(
        'INSERT OR IGNORE INTO learn_folder_books (folder_id, book_id, position, added_at) VALUES (?, ?, ?, ?)'
      );
      let added = 0;
      ids.forEach((bookId, index) => {
        requireBook(bookId);
        added += insert.run(Number(folderId), bookId, next + index, at).changes;
      });
      return { ok: true, added, skipped: ids.length - added };
    });
  }

  function removeBookFromFolder(folderId, bookId) {
    const info = db
      .prepare('DELETE FROM learn_folder_books WHERE folder_id = ? AND book_id = ?')
      .run(Number(folderId), Number(bookId));
    return { ok: true, removed: info.changes > 0 };
  }

  /** Move a book between folders: add to the target and drop the source row. */
  function moveBookBetweenFolders(bookId, fromFolderId, toFolderId) {
    requireBook(bookId);
    requireFolder(toFolderId);
    return tx(() => {
      if (fromFolderId != null && Number(fromFolderId) !== Number(toFolderId)) {
        db.prepare('DELETE FROM learn_folder_books WHERE folder_id = ? AND book_id = ?').run(
          Number(fromFolderId),
          Number(bookId)
        );
      }
      addBooksToFolder(toFolderId, [bookId]);
      return { ok: true };
    });
  }

  function reorderFolderBooks(folderId, orderedBookIds) {
    requireFolder(folderId);
    const ids = normalizeIds(orderedBookIds);
    return tx(() => {
      const update = db.prepare(
        'UPDATE learn_folder_books SET position = ? WHERE folder_id = ? AND book_id = ?'
      );
      ids.forEach((bookId, index) => update.run(index, Number(folderId), bookId));
      // Any row not named by the caller keeps a dense position after the ordered
      // block, so a partial drag can never leave two books at the same place.
      const rest = db
        .prepare(
          ids.length
            ? `SELECT book_id FROM learn_folder_books WHERE folder_id = ? AND book_id NOT IN (${ids
                .map(() => '?')
                .join(',')}) ORDER BY position ASC`
            : 'SELECT book_id FROM learn_folder_books WHERE folder_id = ? ORDER BY position ASC'
        )
        .all(Number(folderId), ...ids);
      rest.forEach((row, index) => update.run(ids.length + index, Number(folderId), row.book_id));
      return { ok: true, count: ids.length };
    });
  }

  // ---------------------------------------------------------------- courses --

  function listCourses() {
    const rows = db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM learn_course_books cb WHERE cb.course_id = c.id) AS direct_book_count
           FROM learn_courses c ORDER BY c.sort_order ASC, c.id ASC`
      )
      .all();
    return rows.map((row) => {
      const mapped = C.mapCourse(row);
      mapped.bookCount = mapped.directBookCount;
      mapped.progress = progressFor('course', mapped.id);
      return mapped;
    });
  }

  function getCourse(courseId) {
    const row = db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM learn_course_books cb WHERE cb.course_id = c.id) AS direct_book_count
           FROM learn_courses c WHERE c.id = ?`
      )
      .get(Number(courseId));
    if (!row) return null;
    const course = C.mapCourse(row);
    course.books = courseBooks(courseId);
    course.progress = progressFor('course', Number(courseId));
    return course;
  }

  function requireCourse(courseId) {
    const row = db.prepare('SELECT id FROM learn_courses WHERE id = ?').get(Number(courseId));
    if (!row) throw new Error('course not found');
  }

  function createCourse(input) {
    const value = C.normalizeCourse(input);
    if (value.categoryId != null) requireCategory(value.categoryId);
    const at = iso();
    const order = Number(
      db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM learn_courses').get().n
    );
    const info = db
      .prepare(
        `INSERT INTO learn_courses
           (title, description, icon, color, category_id, cover_path, cover_kind, cover_preset,
            sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        value.title,
        value.description,
        value.icon,
        value.color,
        value.categoryId,
        value.coverPath,
        value.coverKind,
        value.coverPreset,
        order,
        at,
        at
      );
    return getCourse(info.lastInsertRowid);
  }

  function updateCourse(courseId, patch = {}) {
    const current = getCourse(courseId);
    if (!current) throw new Error('course not found');
    const merged = C.normalizeCourse({
      title: patch.title !== undefined ? patch.title : current.title,
      description: patch.description !== undefined ? patch.description : current.description,
      icon: patch.icon !== undefined ? patch.icon : current.icon,
      color: patch.color !== undefined ? patch.color : current.color,
      categoryId: patch.categoryId !== undefined ? patch.categoryId : current.categoryId,
      coverPath: patch.coverPath !== undefined ? patch.coverPath : current.coverPath,
      coverKind: patch.coverKind !== undefined ? patch.coverKind : current.coverKind,
      coverPreset: patch.coverPreset !== undefined ? patch.coverPreset : current.coverPreset
    });
    if (merged.categoryId != null) requireCategory(merged.categoryId);
    db.prepare(
      `UPDATE learn_courses SET title = ?, description = ?, icon = ?, color = ?, category_id = ?,
              cover_path = ?, cover_kind = ?, cover_preset = ?, updated_at = ? WHERE id = ?`
    ).run(
      merged.title,
      merged.description,
      merged.icon,
      merged.color,
      merged.categoryId,
      merged.coverPath,
      merged.coverKind,
      merged.coverPreset,
      iso(),
      Number(courseId)
    );
    return getCourse(courseId);
  }

  function deleteCourse(courseId) {
    const course = getCourse(courseId);
    if (!course) throw new Error('course not found');
    db.prepare('DELETE FROM learn_courses WHERE id = ?').run(Number(courseId));
    return { ok: true, deleted: course.title, booksKept: course.bookCount || 0 };
  }

  function courseBooks(courseId) {
    const rows = db
      .prepare(
        `SELECT cb.course_id, cb.book_id, cb.section, cb.position, cb.added_at,
                p.completed, p.completed_at, p.percent, p.last_page AS progress_page,
                b.id AS book_id, b.title AS book_title, b.author AS book_author, b.cover_path AS book_cover_path,
                b.page_count AS book_page_count, b.last_page AS book_last_page,
                b.last_opened_at AS book_last_opened_at, b.format AS book_format,
                b.origin AS book_origin, b.created_at AS book_created_at
           FROM learn_course_books cb
           JOIN books b ON b.id = cb.book_id
           LEFT JOIN learn_progress p
                  ON p.scope_type = 'course' AND p.scope_id = cb.course_id AND p.book_id = cb.book_id
          WHERE cb.course_id = ?
          ORDER BY cb.position ASC, cb.added_at ASC`
      )
      .all(Number(courseId));
    const stats = documentStats(rows.map((r) => Number(r.book_id)));
    return rows.map((row) => {
      const mapped = C.mapCourseBook(row);
      const book = bookRow(mapped.bookId);
      const effective = effectiveProgress({
        progressRow: { completed: row.completed, last_page: row.progress_page, page_count: row.book_page_count, percent: row.percent },
        book,
        readingRow: stats.get(mapped.bookId)
      });
      mapped.completed = effective.completed;
      mapped.percent = effective.percent;
      mapped.lastPage = effective.lastPage;
      return mapped;
    });
  }

  function addBooksToCourse(courseId, bookIds = [], { section = null } = {}) {
    requireCourse(courseId);
    const ids = normalizeIds(bookIds);
    const sectionValue = C.normalizeSection(section);
    const at = iso();
    return tx(() => {
      const next = Number(
        db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM learn_course_books WHERE course_id = ?').get(
          Number(courseId)
        ).n
      );
      const insert = db.prepare(
        `INSERT OR IGNORE INTO learn_course_books (course_id, book_id, section, position, added_at)
         VALUES (?, ?, ?, ?, ?)`
      );
      let added = 0;
      ids.forEach((bookId, index) => {
        requireBook(bookId);
        added += insert.run(Number(courseId), bookId, sectionValue, next + index, at).changes;
      });
      return { ok: true, added, skipped: ids.length - added };
    });
  }

  function removeBookFromCourse(courseId, bookId) {
    const info = db
      .prepare('DELETE FROM learn_course_books WHERE course_id = ? AND book_id = ?')
      .run(Number(courseId), Number(bookId));
    db.prepare("DELETE FROM learn_progress WHERE scope_type = 'course' AND scope_id = ? AND book_id = ?").run(
      Number(courseId),
      Number(bookId)
    );
    return { ok: true, removed: info.changes > 0 };
  }

  function setCourseBookSection(courseId, bookId, section) {
    const value = C.normalizeSection(section);
    db.prepare('UPDATE learn_course_books SET section = ? WHERE course_id = ? AND book_id = ?').run(
      value,
      Number(courseId),
      Number(bookId)
    );
    return getCourse(courseId);
  }

  /**
   * Persist the order the user dropped. Positions are renumbered densely from
   * zero so the saved sequence is exactly the visible sequence next launch.
   */
  function reorderCourseBooks(courseId, orderedBookIds) {
    requireCourse(courseId);
    const ids = normalizeIds(orderedBookIds);
    return tx(() => {
      const update = db.prepare(
        'UPDATE learn_course_books SET position = ? WHERE course_id = ? AND book_id = ?'
      );
      ids.forEach((bookId, index) => update.run(index, Number(courseId), bookId));
      const remaining = db
        .prepare(
          ids.length
            ? `SELECT book_id FROM learn_course_books WHERE course_id = ? AND book_id NOT IN (${ids
                .map(() => '?')
                .join(',')}) ORDER BY position ASC`
            : 'SELECT book_id FROM learn_course_books WHERE course_id = ? ORDER BY position ASC'
        )
        .all(Number(courseId), ...ids);
      remaining.forEach((row, index) => update.run(ids.length + index, Number(courseId), row.book_id));
      return { ok: true, order: ids };
    });
  }

  function reorderCourses(orderedIds) {
    if (!Array.isArray(orderedIds)) throw new Error('orderedIds must be an array');
    return tx(() => {
      const update = db.prepare('UPDATE learn_courses SET sort_order = ?, updated_at = ? WHERE id = ?');
      const at = iso();
      orderedIds.forEach((raw, index) => update.run(index, at, C.id(raw)));
      return listCourses();
    });
  }

  // --------------------------------------------------------------- progress --

  function ensureProgressScope(scopeType, scopeId, bookId) {
    const at = iso();
    db.prepare(
      `INSERT OR IGNORE INTO learn_progress (scope_type, scope_id, book_id, completed, percent, updated_at)
       VALUES (?, ?, ?, 0, 0, ?)`
    ).run(String(scopeType), Number(scopeId), Number(bookId), at);
  }

  /** Aggregate progress for a course, folder or category. */
  function progressFor(scopeType, scopeId) {
    let books = [];
    if (scopeType === 'course') {
      const course = db.prepare('SELECT id FROM learn_courses WHERE id = ?').get(Number(scopeId));
      if (!course) return { total: 0, completed: 0, inProgress: 0, remaining: 0, percent: 0, lastBookId: null };
      books = courseBooks(scopeId);
    } else if (scopeType === 'folder') {
      books = folderBooks(scopeId, { recursive: true });
    } else if (scopeType === 'category') {
      books = categoryBooks(scopeId);
    }
    const total = books.length;
    let completed = 0;
    let inProgress = 0;
    let sum = 0;
    let lastBookId = null;
    let lastOpen = null;
    for (const entry of books) {
      const percent = entry.percent || 0;
      sum += percent;
      if (entry.completed) completed += 1;
      else if (percent > 0) inProgress += 1;
      const opened = entry.book ? entry.book.lastOpenedAt : entry.lastOpenedAt;
      if (opened && (!lastOpen || opened > lastOpen)) {
        lastOpen = opened;
        lastBookId = entry.book ? entry.book.id : entry.bookId;
      }
    }
    return {
      total,
      completed,
      inProgress,
      remaining: Math.max(0, total - completed),
      percent: total ? sum / total : 0,
      lastBookId,
      lastOpenedAt: lastOpen
    };
  }

  function setBookCompleted(scopeType, scopeId, bookId, completed = true) {
    if (!C.SCOPE_TYPES.includes(scopeType)) throw new Error('unknown progress scope');
    requireBook(bookId);
    const at = iso();
    return tx(() => {
      ensureProgressScope(scopeType, scopeId, bookId);
      const book = bookRow(bookId);
      const pages = Number(book.page_count) || null;
      if (completed) {
        db.prepare(
          `UPDATE learn_progress SET completed = 1, completed_at = ?, percent = 1,
                  last_page = COALESCE(last_page, ?), page_count = ?, updated_at = ?
            WHERE scope_type = ? AND scope_id = ? AND book_id = ?`
        ).run(at, pages || book.last_page || null, pages, at, scopeType, Number(scopeId), Number(bookId));
      } else {
        db.prepare(
          `UPDATE learn_progress SET completed = 0, completed_at = NULL, percent = ?,
                  updated_at = ?
            WHERE scope_type = ? AND scope_id = ? AND book_id = ?`
        ).run(0, at, scopeType, Number(scopeId), Number(bookId));
      }
      return { ok: true };
    });
  }

  function getBookProgress(scopeType, scopeId, bookId) {
    const row = db
      .prepare('SELECT * FROM learn_progress WHERE scope_type = ? AND scope_id = ? AND book_id = ?')
      .get(String(scopeType), Number(scopeId), Number(bookId));
    return row ? C.mapProgress(row) : null;
  }

  /**
   * Called after the reader saves a page. Every Learn scope holding this book
   * gets its remembered page moved forward; a completed book is left completed.
   */
  function noteBookProgress(bookId, page = null) {
    const book = bookRow(bookId);
    if (!book) return { updated: 0 };
    const at = iso();
    const pages = Number(book.page_count) || null;
    const targetPage = Number(page) || null;
    // Scopes are derived from membership, not from existing progress rows: the
    // first page a reader turns inside a course has to create that row.
    const scopes = db
      .prepare(
        `SELECT scope_type, scope_id FROM learn_progress WHERE book_id = ?
         UNION
         SELECT 'course', course_id FROM learn_course_books WHERE book_id = ?
         UNION
         SELECT 'folder', folder_id FROM learn_folder_books WHERE book_id = ?
         UNION
         SELECT 'category', category_id FROM learn_category_books WHERE book_id = ?`
      )
      .all(Number(bookId), Number(bookId), Number(bookId), Number(bookId));
    if (!scopes.length) return { updated: 0 };
    const percent = pages && targetPage ? Math.min(1, targetPage / pages) : null;
    let updated = 0;
    return tx(() => {
      const upsert = db.prepare(
        `INSERT INTO learn_progress (scope_type, scope_id, book_id, completed, percent, last_page, page_count, updated_at)
         VALUES (?, ?, ?, 0, COALESCE(?, 0), ?, ?, ?)
         ON CONFLICT (scope_type, scope_id, book_id) DO UPDATE SET
           last_page = MAX(COALESCE(learn_progress.last_page, 0), COALESCE(excluded.last_page, 0)),
           percent = CASE WHEN learn_progress.completed = 1 THEN 1
                          ELSE MAX(learn_progress.percent, excluded.percent) END,
           page_count = COALESCE(excluded.page_count, learn_progress.page_count),
           updated_at = excluded.updated_at`
      );
      for (const scope of scopes) {
        updated += upsert.run(
          scope.scope_type,
          Number(scope.scope_id),
          Number(bookId),
          percent,
          targetPage,
          pages,
          at
        ).changes;
      }
      return { updated };
    });
  }

  // -------------------------------------------------------------- dashboard --

  function decorateBooks(rows, scopeType, scopeId) {
    const stats = documentStats(rows.map((r) => Number(r.id)));
    const progressRows = new Map(
      db
        .prepare(
          `SELECT * FROM learn_progress WHERE scope_type = ? AND scope_id = ?`
        )
        .all(String(scopeType), Number(scopeId))
        .map((row) => [Number(row.book_id), row])
    );
    return rows.map((row) => {
      const book = C.mapBook(row);
      const effective = effectiveProgress({
        progressRow: progressRows.get(Number(row.id)),
        book: row,
        readingRow: stats.get(Number(row.id))
      });
      return {
        book,
        bookId: book.id,
        position: Number(row.position) || 0,
        addedAt: row.added_at || null,
        percent: effective.percent,
        completed: effective.completed,
        lastPage: effective.lastPage
      };
    });
  }

  function sortBooks(list, mode) {
    const copy = list.slice();
    if (mode === 'title') {
      copy.sort((a, b) => String(a.book.title).localeCompare(String(b.book.title), undefined, { sensitivity: 'base' }));
    } else if (mode === 'date') {
      copy.sort((a, b) => String(b.book.createdAt || '').localeCompare(String(a.book.createdAt || '')));
    } else if (mode === 'progress') {
      copy.sort((a, b) => (b.percent || 0) - (a.percent || 0));
    } else {
      copy.sort((a, b) => a.position - b.position);
    }
    return copy;
  }

  function recentBooks(limit = 8) {
    return db
      .prepare(
        `SELECT id, title, author, cover_path, page_count, last_page, last_opened_at, created_at, format, origin
           FROM books WHERE COALESCE(last_opened_at, '') != '' ORDER BY last_opened_at DESC LIMIT ?`
      )
      .all(Number(limit))
      .map(C.mapBook);
  }

  function addedBooks(limit = 8) {
    return db
      .prepare(
        `SELECT id, title, author, cover_path, page_count, last_page, last_opened_at, created_at, format, origin
           FROM books ORDER BY created_at DESC, id DESC LIMIT ?`
      )
      .all(Number(limit))
      .map(C.mapBook);
  }

  function dashboardSummary() {
    const categories = listCategories();
    const folders = listFolders();
    const courses = listCourses();

    const continueItems = [];
    for (const course of courses) {
      if (course.progress.total === 0) continue;
      if (course.progress.completed === course.progress.total) continue;
      if (!course.progress.lastOpenedAt && course.progress.percent === 0) continue;
      continueItems.push({
        type: 'course',
        id: course.id,
        title: course.title,
        icon: course.icon,
        color: course.color,
        coverPath: course.coverPath,
        coverPreset: course.coverPreset,
        progress: course.progress,
        lastOpenedAt: course.progress.lastOpenedAt
      });
    }
    for (const folder of folders) {
      const progress = progressFor('folder', folder.id);
      if (progress.total === 0) continue;
      if (progress.completed === progress.total) continue;
      if (!progress.lastOpenedAt && progress.percent === 0) continue;
      continueItems.push({
        type: 'folder',
        id: folder.id,
        title: folder.name,
        icon: folder.icon,
        color: folder.color,
        coverPath: folder.coverPath,
        coverPreset: folder.coverPreset,
        progress,
        lastOpenedAt: progress.lastOpenedAt
      });
    }
    continueItems.sort((a, b) => String(b.lastOpenedAt || '').localeCompare(String(a.lastOpenedAt || '')));

    const totals = db
      .prepare(
        `SELECT COUNT(*) AS books,
                SUM(CASE WHEN last_opened_at IS NOT NULL THEN 1 ELSE 0 END) AS started
           FROM books`
      )
      .get();
    const courseTotals = courses.reduce(
      (acc, c) => {
        acc.books += c.progress.total;
        acc.completed += c.progress.completed;
        return acc;
      },
      { books: 0, completed: 0 }
    );

    return {
      categories,
      folders,
      courses,
      continueLearning: continueItems.slice(0, 6),
      recentlyAdded: addedBooks(8),
      recentlyRead: recentBooks(8),
      stats: {
        books: Number(totals.books) || 0,
        booksStarted: Number(totals.started) || 0,
        courses: courses.length,
        folders: folders.length,
        categories: categories.length,
        courseBooks: courseTotals.books,
        courseBooksCompleted: courseTotals.completed,
        overallPercent: courseTotals.books ? courseTotals.completed / courseTotals.books : 0
      }
    };
  }

  function touch(scopeType, scopeId) {
    const at = iso();
    if (scopeType === 'course') {
      db.prepare('UPDATE learn_courses SET last_opened_at = ?, updated_at = ? WHERE id = ?').run(at, at, Number(scopeId));
    } else if (scopeType === 'folder') {
      db.prepare('UPDATE learn_folders SET last_opened_at = ?, updated_at = ? WHERE id = ?').run(at, at, Number(scopeId));
    }
    return { ok: true };
  }

  function normalizeIds(values) {
    const list = Array.isArray(values) ? values : [values];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      const bookId = C.id(raw, 'book id');
      if (seen.has(bookId)) continue;
      seen.add(bookId);
      out.push(bookId);
    }
    return out;
  }

  return {
    db,
    coversDir,
    // categories
    listCategories,
    getCategory,
    createCategory,
    updateCategory,
    deleteCategory,
    reorderCategories,
    categoryBooks,
    addBooksToCategory,
    removeBookFromCategory,
    // folders
    listFolders,
    getFolder,
    folderPath,
    createFolder,
    updateFolder,
    deleteFolder,
    reorderFolders,
    folderBooks,
    addBooksToFolder,
    removeBookFromFolder,
    moveBookBetweenFolders,
    reorderFolderBooks,
    // courses
    listCourses,
    getCourse,
    createCourse,
    updateCourse,
    deleteCourse,
    courseBooks,
    addBooksToCourse,
    removeBookFromCourse,
    setCourseBookSection,
    reorderCourseBooks,
    reorderCourses,
    // progress
    progressFor,
    setBookCompleted,
    getBookProgress,
    noteBookProgress,
    touch,
    // reads
    bookRow,
    booksByIds,
    dashboardSummary,
    MAX_COVERS_ID
  };
}

module.exports = { createLearnStore };
