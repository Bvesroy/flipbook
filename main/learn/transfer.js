/* ============================================================================
   Learn transfer.

   Versioned, self-describing bundles for Learn data. One shape serves all four
   exports the product asks for:

       scope 'all'    — every category, folder, course and progress row
       scope 'folders'— folder hierarchy only
       scope 'courses'— courses only
       scope 'folder' — one folder, its sub-folders, their books and positions
       scope 'course' — one course, its book order and its progress

   Books are referenced by a content key, never by row id: a bundle restored on
   a library that re-imported the same PDFs still resolves. Anything that cannot
   be resolved is reported, never silently invented.

   Import is non-destructive by default: an existing folder or course with the
   same name in the same place is reused, not overwritten. `mode: 'replace'`
   only replaces Learn rows, never a `books` row or a file on disk.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const C = require('./contracts');

const MAX_EMBEDDED_COVER_BYTES = 3 * 1024 * 1024;

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function normalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function dataUrlFor(filePath) {
  if (!filePath) return null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > MAX_EMBEDDED_COVER_BYTES) return null;
    const base = path.basename(filePath).toLowerCase();
    const mime = base.endsWith('.png')
      ? 'image/png'
      : base.endsWith('.webp')
        ? 'image/webp'
        : base.endsWith('.gif')
          ? 'image/gif'
          : 'image/jpeg';
    return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
  } catch (_) {
    return null;
  }
}

function createLearnTransfer({ learn, coversDir = null, appVersion = '0.1.0', now = () => new Date() } = {}) {
  if (!learn) throw new Error('createLearnTransfer needs a learn store');

  function bookRef(book) {
    if (!book) return null;
    return {
      key: C.bookKey(book),
      id: Number(book.id),
      title: book.title || '',
      author: book.author || null,
      pageCount: book.page_count == null ? null : Number(book.page_count),
      path: book.path || null,
      format: book.format || 'pdf'
    };
  }

  function coverFor(row) {
    if (row.cover_kind === 'custom' && row.cover_path) {
      const embedded = dataUrlFor(row.cover_path);
      if (embedded) return { kind: 'custom', dataUrl: embedded, preset: row.cover_preset || null };
    }
    return { kind: 'preset', preset: row.cover_preset || null };
  }

  function folderRecord(folder) {
    return {
      key: `folder_${folder.id}`,
      parentKey: folder.parentId ? `folder_${folder.parentId}` : null,
      categoryKey: folder.categoryId ? `category_${folder.categoryId}` : null,
      name: folder.name,
      description: folder.description,
      icon: folder.icon,
      color: folder.color,
      layout: folder.layout,
      sortMode: folder.sortMode,
      sortOrder: folder.sortOrder,
      cover: coverFor({
        cover_kind: folder.coverKind,
        cover_path: folder.coverPath,
        cover_preset: folder.coverPreset
      }),
      books: learn.folderBooks(folder.id).map((entry, index) => ({
        position: index,
        book: bookRef(learn.bookRow(entry.bookId))
      }))
    };
  }

  function courseRecord(course) {
    const detail = learn.getCourse(course.id);
    return {
      key: `course_${course.id}`,
      categoryKey: course.categoryId ? `category_${course.categoryId}` : null,
      title: course.title,
      description: course.description,
      icon: course.icon,
      color: course.color,
      sortOrder: course.sortOrder,
      cover: coverFor({
        cover_kind: course.coverKind,
        cover_path: course.coverPath,
        cover_preset: course.coverPreset
      }),
      books: (detail.books || []).map((entry) => ({
        position: entry.position,
        section: entry.section,
        book: bookRef(learn.bookRow(entry.bookId)),
        completed: !!entry.completed,
        percent: entry.percent || 0,
        lastPage: entry.lastPage || null
      }))
    };
  }

  function progressRecords(folders, courses) {
    const rows = [];
    for (const folder of folders) {
      for (const entry of learn.folderBooks(folder.id)) {
        const row = learn.getBookProgress('folder', folder.id, entry.bookId);
        if (!row) continue;
        rows.push({
          scopeType: 'folder',
          scopeKey: `folder_${folder.id}`,
          book: bookRef(learn.bookRow(entry.bookId)),
          completed: row.completed,
          percent: row.percent,
          lastPage: row.lastPage
        });
      }
    }
    for (const course of courses) {
      for (const entry of learn.courseBooks(course.id)) {
        const row = learn.getBookProgress('course', course.id, entry.bookId);
        if (!row) continue;
        rows.push({
          scopeType: 'course',
          scopeKey: `course_${course.id}`,
          book: bookRef(learn.bookRow(entry.bookId)),
          completed: row.completed,
          percent: row.percent,
          lastPage: row.lastPage
        });
      }
    }
    return rows;
  }

  function baseBundle(scope) {
    const categories = learn.listCategories();
    const folders = learn.listFolders();
    const courses = learn.listCourses();
    const data = {
      categories: categories.map((c) => ({
        key: `category_${c.id}`,
        name: c.name,
        description: c.description,
        icon: c.icon,
        color: c.color,
        sortOrder: c.sortOrder
      })),
      folders: folders.map(folderRecord),
      folderBooks: [],
      courses: courses.map(courseRecord),
      progress: progressRecords(folders, courses)
    };
    const bundle = {
      format: C.BUNDLE_FORMAT,
      version: C.BUNDLE_VERSION,
      exportedAt: now().toISOString(),
      appVersion,
      scope,
      data
    };
    bundle.checksum = digest(data);
    return bundle;
  }

  function exportAll() {
    return baseBundle('all');
  }

  function exportFolders() {
    const bundle = baseBundle('folders');
    bundle.data.courses = [];
    bundle.data.progress = bundle.data.progress.filter((p) => p.scopeType === 'folder');
    return bundle;
  }

  function exportCourses() {
    const bundle = baseBundle('courses');
    bundle.data.folders = [];
    bundle.data.progress = bundle.data.progress.filter((p) => p.scopeType === 'course');
    return bundle;
  }

  function exportFolder(folderId) {
    const root = learn.getFolder(folderId);
    if (!root) throw new Error('folder not found');
    const folders = learn.listFolders();
    const keep = new Set([Number(folderId)]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const folder of folders) {
        if (folder.parentId && keep.has(folder.parentId) && !keep.has(folder.id)) {
          keep.add(folder.id);
          grew = true;
        }
      }
    }
    const bundle = baseBundle('folder');
    bundle.rootKey = `folder_${folderId}`;
    bundle.data.folders = bundle.data.folders.filter((f) => keep.has(Number(f.key.split('_')[1])));
    bundle.data.courses = [];
    bundle.data.progress = bundle.data.progress.filter(
      (p) => p.scopeType === 'folder' && keep.has(Number(p.scopeKey.split('_')[1]))
    );
    // Categories are kept only as labels for the folders in the bundle.
    const usedCategories = new Set(bundle.data.folders.map((f) => f.categoryKey).filter(Boolean));
    bundle.data.categories = bundle.data.categories.filter((c) => usedCategories.has(c.key));
    bundle.checksum = digest(bundle.data);
    return bundle;
  }

  function exportCourse(courseId) {
    const course = learn.getCourse(courseId);
    if (!course) throw new Error('course not found');
    const bundle = baseBundle('course');
    bundle.rootKey = `course_${courseId}`;
    bundle.data.folders = [];
    bundle.data.courses = bundle.data.courses.filter((c) => c.key === `course_${courseId}`);
    bundle.data.progress = bundle.data.progress.filter((p) => p.scopeKey === `course_${courseId}`);
    if (course.categoryId) {
      bundle.data.categories = bundle.data.categories.filter((c) => c.key === `category_${course.categoryId}`);
    } else {
      bundle.data.categories = [];
    }
    bundle.checksum = digest(bundle.data);
    return bundle;
  }

  // ----------------------------------------------------------------- import --

  function validateBundle(bundle) {
    if (!bundle || typeof bundle !== 'object') throw new Error('The file is not a Learn bundle');
    if (bundle.format !== C.BUNDLE_FORMAT) throw new Error('The file is not a Flipbook Learn export');
    const version = String(bundle.version || '0.0.0');
    const major = Number(version.split('.')[0]);
    const supported = Number(C.BUNDLE_VERSION.split('.')[0]);
    if (!Number.isFinite(major) || major > supported) {
      throw new Error(`This bundle was written by a newer version of Flipbook (${version}). Update Flipbook to import it.`);
    }
    if (!bundle.data || typeof bundle.data !== 'object') throw new Error('The bundle has no data');
    if (bundle.checksum && digest(bundle.data) !== bundle.checksum) {
      throw new Error('The bundle is damaged: its checksum does not match its contents');
    }
    for (const key of ['categories', 'folders', 'courses', 'progress']) {
      if (bundle.data[key] != null && !Array.isArray(bundle.data[key])) {
        throw new Error(`The bundle's ${key} section is malformed`);
      }
    }
    return true;
  }

  /** Resolve a serialized book reference to a row in this library. */
  function makeResolver({ resolveBookKey = null } = {}) {
    const cache = new Map();
    return function resolve(ref) {
      if (!ref || !ref.key) return null;
      if (cache.has(ref.key)) return cache.get(ref.key);
      let id = null;
      if (typeof resolveBookKey === 'function') {
        const mapped = resolveBookKey(ref.key);
        if (mapped != null && learn.bookRow(mapped)) id = Number(mapped);
      }
      if (id == null) {
        const exact = learn.db
          .prepare(`SELECT id, title, path, page_count FROM books WHERE path = ? AND title = ? LIMIT 1`)
          .get(ref.path || null, ref.title || '');
        if (exact) id = Number(exact.id);
      }
      if (id == null) {
        const wanted = normalizeTitle(ref.title);
        const same = learn.db
          .prepare('SELECT id, title, author, page_count FROM books')
          .all()
          .filter((row) => normalizeTitle(row.title) === wanted);
        if (same.length === 1) id = Number(same[0].id);
        else if (same.length > 1) {
          const byAuthor = same.find(
            (row) => normalizeTitle(row.author) === normalizeTitle(ref.author) && normalizeTitle(ref.author)
          );
          if (byAuthor) id = Number(byAuthor.id);
        }
      }
      cache.set(ref.key, id);
      return id;
    };
  }

  function writeCover(cover, label) {
    if (!cover || cover.kind !== 'custom' || !cover.dataUrl) return { path: null, preset: cover ? cover.preset : null };
    const match = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(cover.dataUrl);
    if (!match) return { path: null, preset: cover.preset || null };
    if (!coversDir) return { path: null, preset: cover.preset || null };
    try {
      fs.mkdirSync(coversDir, { recursive: true });
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
      const file = path.join(coversDir, `${crypto.randomUUID()}.${ext}`);
      fs.writeFileSync(file, Buffer.from(match[2], 'base64'));
      return { path: file, preset: cover.preset || null };
    } catch (err) {
      return { path: null, preset: cover.preset || null, warning: `cover for ${label} could not be written: ${err.message}` };
    }
  }

  function importBundle(bundle, options = {}) {
    validateBundle(bundle);
    const mode = options.mode === 'replace' ? 'replace' : 'merge';
    const resolve = makeResolver(options);
    const report = {
      ok: true,
      mode,
      scope: bundle.scope || 'all',
      created: { categories: 0, folders: 0, courses: 0 },
      reused: { categories: 0, folders: 0, courses: 0 },
      booksLinked: 0,
      booksMissing: [],
      progressApplied: 0,
      warnings: []
    };
    const data = bundle.data;
    const categoryMap = new Map();
    const folderMap = new Map();
    const courseMap = new Map();
    const at = now().toISOString();

    const findCategoryByName = (name) =>
      learn.listCategories().find((c) => normalizeTitle(c.name) === normalizeTitle(name)) || null;
    const findFolder = (name, parentId) =>
      learn.listFolders().find(
        (f) => normalizeTitle(f.name) === normalizeTitle(name) && (f.parentId || null) === (parentId || null)
      ) || null;
    const findCourse = (title, categoryId) =>
      learn.listCourses().find(
        (c) => normalizeTitle(c.title) === normalizeTitle(title) && (c.categoryId || null) === (categoryId || null)
      ) || null;

    if (mode === 'replace') {
      // Only Learn rows are cleared. Library books, files and every other
      // feature's data are untouched.
      learn.db.prepare('DELETE FROM learn_progress').run();
      learn.db.prepare('DELETE FROM learn_course_books').run();
      learn.db.prepare('DELETE FROM learn_courses').run();
      learn.db.prepare('DELETE FROM learn_folder_books').run();
      learn.db.prepare('DELETE FROM learn_folders').run();
      learn.db.prepare('DELETE FROM learn_category_books').run();
      learn.db.prepare('DELETE FROM learn_categories').run();
    }

    // 1. Categories
    for (const category of data.categories || []) {
      const name = C.text(category.name, { max: 120, required: true, field: 'category name' });
      const existing = findCategoryByName(name);
      if (existing) {
        categoryMap.set(category.key || name, existing.id);
        report.reused.categories += 1;
        continue;
      }
      try {
        const created = learn.createCategory({
          name,
          description: category.description,
          icon: category.icon,
          color: category.color,
          sortOrder: category.sortOrder
        });
        categoryMap.set(category.key || name, created.id);
        report.created.categories += 1;
      } catch (err) {
        report.warnings.push(`category "${name}" was skipped: ${err.message}`);
      }
    }

    // 2. Folders, parents first so a child always has somewhere to land.
    const folderRecords = (data.folders || []).slice();
    const ordered = [];
    const placed = new Set();
    let guard = 0;
    while (folderRecords.length && guard < folderRecords.length * folderRecords.length + 5) {
      guard += 1;
      for (const record of folderRecords) {
        if (placed.has(record.key)) continue;
        if (record.parentKey && !placed.has(record.parentKey)) continue;
        ordered.push(record);
        placed.add(record.key);
      }
      if (ordered.length === 0) {
        for (const record of folderRecords) {
          if (!placed.has(record.key)) {
            ordered.push({ ...record, parentKey: null });
            placed.add(record.key);
          }
        }
      }
    }

    for (const record of ordered) {
      const parentId = record.parentKey ? folderMap.get(record.parentKey) || null : null;
      const categoryId =
        record.categoryKey && categoryMap.has(record.categoryKey) ? categoryMap.get(record.categoryKey) : null;
      const existing = findFolder(record.name, parentId);
      if (existing) {
        folderMap.set(record.key, existing.id);
        report.reused.folders += 1;
      } else {
        try {
          const cover = writeCover(record.cover, record.name);
          if (cover.warning) report.warnings.push(cover.warning);
          const created = learn.createFolder({
            name: record.name,
            parentId,
            categoryId,
            description: record.description,
            icon: record.icon,
            color: record.color,
            coverPath: cover.path,
            coverPreset: cover.preset,
            coverKind: cover.path ? 'custom' : 'preset',
            layout: record.layout,
            sortMode: record.sortMode
          });
          folderMap.set(record.key, created.id);
          report.created.folders += 1;
        } catch (err) {
          report.warnings.push(`folder "${record.name}" was skipped: ${err.message}`);
        }
      }
    }

    // 3. Folder membership, in the exported order.
    for (const record of data.folders || []) {
      const folderId = folderMap.get(record.key);
      if (!folderId) continue;
      const ids = [];
      for (const entry of record.books || []) {
        const id = resolve(entry.book);
        if (id == null) {
          report.booksMissing.push({ scope: 'folder', title: entry.book && entry.book.title, reason: 'not in library' });
          continue;
        }
        if (ids.includes(id)) continue;
        ids.push(id);
        const position = entry.position == null ? ids.length - 1 : Number(entry.position);
        learn.db
          .prepare('INSERT OR IGNORE INTO learn_folder_books (folder_id, book_id, position, added_at) VALUES (?, ?, ?, ?)')
          .run(folderId, id, Number.isFinite(position) ? position : ids.length - 1, at);
        report.booksLinked += 1;
      }
      learn.reorderFolderBooks(folderId, ids);
    }

    // 4. Courses
    for (const record of data.courses || []) {
      const title = C.text(record.title, { max: 200, required: true, field: 'course title' });
      const categoryId =
        record.categoryKey && categoryMap.has(record.categoryKey) ? categoryMap.get(record.categoryKey) : null;
      const existing = findCourse(title, categoryId);
      let courseId;
      if (existing) {
        courseId = existing.id;
        report.reused.courses += 1;
      } else {
        try {
          const cover = writeCover(record.cover, title);
          if (cover.warning) report.warnings.push(cover.warning);
          const created = learn.createCourse({
            title,
            description: record.description,
            icon: record.icon,
            color: record.color,
            categoryId,
            coverPath: cover.path,
            coverPreset: cover.preset,
            coverKind: cover.path ? 'custom' : 'preset'
          });
          courseId = created.id;
          report.created.courses += 1;
        } catch (err) {
          report.warnings.push(`course "${title}" was skipped: ${err.message}`);
          continue;
        }
      }
      courseMap.set(record.key, courseId);
      const entries = (record.books || []).slice().sort((a, b) => (a.position || 0) - (b.position || 0));
      const ids = [];
      for (const entry of entries) {
        const id = resolve(entry.book);
        if (id == null) {
          report.booksMissing.push({ scope: 'course', title: entry.book && entry.book.title, reason: 'not in library' });
          continue;
        }
        if (ids.includes(id)) continue;
        ids.push(id);
        const position = entry.position == null ? ids.length - 1 : Number(entry.position);
        learn.db
          .prepare(
            `INSERT OR IGNORE INTO learn_course_books (course_id, book_id, section, position, added_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(courseId, id, entry.section || null, Number.isFinite(position) ? position : ids.length - 1, at);
        if (entry.completed) {
          learn.setBookCompleted('course', courseId, id, true);
          report.progressApplied += 1;
        }
        report.booksLinked += 1;
      }
      learn.reorderCourseBooks(courseId, ids);
    }

    // 5. Progress rows for folders/courses that matched.
    for (const progress of data.progress || []) {
      if (!progress || !progress.book) continue;
      const scopeId =
        progress.scopeType === 'folder' ? folderMap.get(progress.scopeKey) : courseMap.get(progress.scopeKey);
      if (!scopeId) continue;
      const id = resolve(progress.book);
      if (id == null) continue;
      learn.setBookCompleted(progress.scopeType, scopeId, id, !!progress.completed);
      report.progressApplied += 1;
    }

    return report;
  }

  /**
   * Backup flavour: the archive's own stable ids replace the content keys, so a
   * restore can map them through the ids it just created. The checksum is
   * recomputed because the payload changed.
   */
  function exportForBackup(bookStableIdMap, scope = 'all') {
    const bundle =
      scope === 'folders' ? exportFolders() : scope === 'courses' ? exportCourses() : exportAll();
    const remap = (records) => {
      for (const record of records) {
        for (const entry of record.books || []) {
          if (!entry.book) continue;
          const stable = bookStableIdMap.get(Number(entry.book.id));
          if (stable) entry.book.key = stable;
        }
      }
    };
    remap(bundle.data.folders || []);
    remap(bundle.data.courses || []);
    for (const progress of bundle.data.progress || []) {
      if (!progress.book) continue;
      const stable = bookStableIdMap.get(Number(progress.book.id));
      if (stable) progress.book.key = stable;
    }
    bundle.checksum = digest(bundle.data);
    return bundle;
  }

  return {
    exportAll,
    exportForBackup,
    exportFolders,
    exportCourses,
    exportFolder,
    exportCourse,
    importBundle,
    validateBundle,
    makeResolver
  };
}

module.exports = { createLearnTransfer, normalizeTitle, digest };
