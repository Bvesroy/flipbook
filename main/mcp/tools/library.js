/**
 * main/mcp/tools/library.js
 *
 * The library surface: find books, inspect one, import, organise folders,
 * rename, move, delete, and reorganise.
 *
 * Every tool calls the same store methods the renderer reaches over IPC. No SQL
 * for anything a service already does; the only statements here are two counts,
 * because the store exposes sizes but not windowed totals per folder.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { htmlToText } = require('./util');
const { McpError, CODES, notFound, invalid } = require('../errors');
const { paginate, clampLimit } = require('../envelope');

const COMMON_BOOK_FIELDS = [
  'id',
  'title',
  'author',
  'format',
  'page_count',
  'size_bytes',
  'folder_id',
  'last_page',
  'last_opened_at',
  'created_at',
  'modified_at',
  'is_favorite',
  'shelf',
  'origin',
  'source',
  'path',
  'cover_path',
  'offline_state'
];

/** The stable book shape an agent codes against, independent of column names. */
function shapeBook(row, extra = null) {
  if (!row) return null;
  const book = {
    id: Number(row.id),
    title: row.title || '',
    author: row.author || null,
    format: row.format || 'pdf',
    pageCount: numberOrNull(row.page_count),
    sizeBytes: numberOrNull(row.size_bytes),
    folderId: numberOrNull(row.folder_id),
    lastPage: numberOrNull(row.last_page),
    lastOpenedAt: row.last_opened_at || null,
    createdAt: row.created_at || null,
    modifiedAt: row.modified_at || null,
    isFavorite: Boolean(row.is_favorite),
    shelf: row.shelf || null,
    origin: row.origin || 'local',
    source: row.source || null,
    isCloud: Boolean(row.remote_url || row.origin === 'remote'),
    filePath: row.path || null,
    coverPath: row.cover_path || null,
    offlineState: row.offline_state || 'none'
  };
  if (extra) Object.assign(book, extra);
  return book;
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const pageArgs = {
  limit: z.coerce.number().int().min(1).optional().describe('Maximum rows to return (default 50, ceiling from config).'),
  offset: z.coerce.number().int().min(0).optional().describe('Rows to skip. Ignored when cursor is supplied.'),
  cursor: z.string().optional().describe('Opaque cursor from a previous page.nextCursor.')
};

function registerLibraryTools(registry, ctx) {
  const { services, log } = ctx;
  const store = services.store;

  const requireBook = (id) => {
    const row = store.getBook(id);
    if (!row) throw notFound(`No book with id ${id}.`, { bookId: id }, 'Use list_books or search_books to find the id.');
    return row;
  };

  const countBooks = (folderId = null) => {
    const db = store.getDb();
    const row =
      folderId == null
        ? db.prepare('SELECT COUNT(*) AS n FROM books').get()
        : db.prepare('SELECT COUNT(*) AS n FROM books WHERE folder_id = ?').get(folderId);
    return Number(row && row.n) || 0;
  };

  // ------------------------------------------------------------------ read --

  registry.tool({
    name: 'list_books',
    title: 'List books',
    description:
      'Page through the library or one folder. Returns stable book objects with page counts, progress and folder membership.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      folder_id: z.coerce.number().int().positive().optional().describe('Only books in this folder.'),
      sort: z
        .enum(['created_at', 'title', 'author', 'modified_at', 'last_opened_at', 'size_bytes', 'page_count'])
        .optional(),
      order: z.enum(['asc', 'desc']).optional(),
      ...pageArgs
    },
    handler: async (args) => {
      const folderId = args.folder_id ?? null;
      if (folderId != null && !store.getFolder(folderId)) {
        throw notFound(`No folder with id ${folderId}.`, { folderId });
      }
      const limit = clampLimit(args.limit, { fallback: 50, max: ctx.config.get().limits.maxPageSize });
      const offset = args.offset || 0;
      const rows = store.listBooks({
        folderId,
        sort: args.sort || 'title',
        order: args.order || 'asc',
        limit,
        offset
      });
      const total = countBooks(folderId);
      const page = paginate(rows, { limit, offset, cursor: args.cursor, total });
      return {
        books: page.items.map((row) => shapeBook(row)),
        page: page.page,
        folderId
      };
    }
  });

  registry.tool({
    name: 'search_books',
    title: 'Search books',
    description:
      'Full-text search over titles, authors, descriptions, tags, categories and indexed page text. Supports field directives like author:feynman.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      query: z.string().min(1).max(400).describe('Search text. Empty filters-only searches are allowed via filters.'),
      filters: z
        .object({
          author: z.string().optional(),
          tag: z.string().optional(),
          category: z.string().optional(),
          subject: z.string().optional(),
          title: z.string().optional()
        })
        .optional(),
      limit: z.coerce.number().int().min(1).optional(),
      offset: z.coerce.number().int().min(0).optional(),
      cursor: z.string().optional()
    },
    handler: async (args) => {
      const limit = clampLimit(args.limit, { fallback: 25, max: 200 });
      const res = store.searchUniversal(args.query || '', args.filters || {}, { limit: limit + (args.offset || 0) });
      const page = paginate(res.results, { limit, offset: args.offset || 0, cursor: args.cursor, total: res.total });
      return {
        query: res.query,
        tookMs: res.tookMs,
        results: page.items.map((hit) => ({
          book: shapeBook(hit.book, {
            tags: hit.book.tags || [],
            categories: hit.book.categories || [],
            categoryPath: hit.book.categoryPath || null
          }),
          score: hit.score,
          matchedFields: hit.matchedFields || [],
          snippet: hit.snippet ? htmlToText(hit.snippet) : null,
          matchedPage: hit.matchedPage || null
        })),
        page: page.page
      };
    }
  });

  registry.tool({
    name: 'get_book_details',
    title: 'Get book details',
    description:
      'Everything Flipbook knows about one book: metadata, folder and category membership, tags, bookmarks, notes, reading progress and file state.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      include: z
        .array(z.enum(['tags', 'categories', 'bookmarks', 'notes', 'progress', 'file', 'annotations']))
        .optional()
        .describe('Sections to include. Defaults to every section.')
    },
    handler: async (args) => {
      const row = requireBook(args.book_id);
      const include = new Set(args.include || ['tags', 'categories', 'bookmarks', 'notes', 'progress', 'file', 'annotations']);
      const out = { book: shapeBook(row), folder: null, folders: [] };

      if (row.folder_id != null) out.folders = store.folderTrail(row.folder_id).map((folder) => ({
        id: folder.id,
        name: folder.name
      }));
      out.folder = out.folders.length ? out.folders[out.folders.length - 1] : null;

      if (include.has('tags')) {
        out.tags = store.listBookTagDetails(row.id).map((tag) => ({ id: tag.id, name: tag.name }));
      }
      if (include.has('categories')) {
        out.categories = store.getBookCategories(row.id).map((category) => ({
          id: category.id,
          name: category.name,
          path: store.getCategoryPath(category.id)
        }));
      }
      if (include.has('bookmarks')) {
        out.bookmarks = store.listBookmarks(row.id).map((mark) => ({
          id: mark.id,
          page: mark.page,
          label: mark.label,
          createdAt: mark.created_at
        }));
      }
      if (include.has('notes')) {
        out.notes = store.listNotes(row.id).map((note) => ({
          id: note.id,
          page: note.page,
          content: note.content,
          createdAt: note.created_at
        }));
      }
      if (include.has('progress')) {
        out.progress = {
          pageCount: numberOrNull(row.page_count),
          lastPage: numberOrNull(row.last_page),
          percent: Math.round(store.progressFor(row) * 1000) / 10,
          resumePoint: store.resumePoint ? store.resumePoint(row.id) : null,
          history: (store.listReadingHistory(row.id, 10) || []).map((entry) => ({
            page: entry.page,
            recordedAt: entry.recorded_at
          }))
        };
      }
      if (include.has('file')) {
        const filePath = row.path || null;
        out.file = {
          path: filePath,
          exists: Boolean(filePath && fs.existsSync(filePath)),
          bytes: filePath && fs.existsSync(filePath) ? fs.statSync(filePath).size : null,
          insideBooksDir: Boolean(filePath && services.booksDir && filePath.startsWith(services.booksDir + path.sep))
        };
      }
      return out;
    }
  });

  // ---------------------------------------------------------------- mutate --

  registry.tool({
    name: 'import_book',
    title: 'Import a book',
    description:
      'Import a PDF from an approved directory into the Flipbook library. Copies the file into the library, never moves or modifies the original.',
    capability: CAPABILITIES.LIBRARY_IMPORT,
    inputSchema: {
      path: z.string().min(1).describe('Absolute path to a PDF. Must sit inside an approved directory.'),
      folder_id: z.coerce.number().int().positive().optional(),
      title: z.string().max(400).optional(),
      author: z.string().max(400).optional(),
      tags: z.array(z.string().min(1).max(80)).max(40).optional(),
      duplicate_ok: z.boolean().optional().describe('Import even if a book already points at this file.')
    },
    handler: async (args, scoped) => {
      const source = ctx.permissions.resolvePath(args.path, { mustExist: true });
      const stat = fs.statSync(source);
      if (!stat.isFile()) throw invalid(`${source} is not a file.`);
      if (!/\.pdf$/i.test(source)) throw invalid('Only PDF files can be imported through MCP.', { path: source });
      const limitBytes = ctx.config.get().limits.maxImportBytes;
      if (stat.size > limitBytes) {
        throw new McpError(CODES.LIMIT_EXCEEDED, `That file is ${stat.size} bytes, above the ${limitBytes} byte import limit.`, {
          details: { bytes: stat.size, limitBytes }
        });
      }
      if (args.folder_id != null && !store.getFolder(args.folder_id)) {
        throw notFound(`No folder with id ${args.folder_id}.`);
      }

      // Duplicate detection hashes the file rather than trusting size and path:
      // the library's copy has a different path from the file the agent named.
      const { importPdf, findSameFile } = require('../../books');
      const existing = await findSameFile(store, source);
      if (existing && !args.duplicate_ok) {
        return {
          imported: false,
          reason: 'already-in-library',
          book: shapeBook(existing),
          note: 'That exact file is already in the library. Pass duplicate_ok: true to add a second copy.'
        };
      }

      const book = await importPdf(store, source, services.booksDir);
      if (args.folder_id != null) store.setBookFolders(book.id, args.folder_id);

      // Fill in what the file itself knows before falling back to the filename.
      // An agent asking for details should see the document's own title, not the
      // name the file happened to arrive with.
      const patch = {};
      if (!args.title || !args.author) {
        try {
          const { PDFDocument } = require('pdf-lib');
          const bytes = fs.readFileSync(source);
          const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
          const metaTitle = (pdf.getTitle() || '').trim();
          const metaAuthor = (pdf.getAuthor() || '').trim();
          if (!args.title && metaTitle && metaTitle.length <= 400) patch.title = metaTitle;
          if (!args.author && metaAuthor && metaAuthor.length <= 400) patch.author = metaAuthor;
        } catch (_) {
          /* an unreadable info dictionary is not an import failure */
        }
      }
      if (args.title) patch.title = args.title;
      if (args.author) patch.author = args.author;
      if (Object.keys(patch).length) store.updateBook(book.id, patch);
      if (Array.isArray(args.tags) && args.tags.length) store.setBookTags(book.id, args.tags);

      scoped.capture({ kind: 'book.delete-row', payload: { bookId: book.id } });
      if (ctx.services.onLibraryChanged) ctx.services.onLibraryChanged('mcp:import');
      return { imported: true, book: shapeBook(store.getBook(book.id)) };
    }
  });

  registry.tool({
    name: 'create_folder',
    title: 'Create a folder',
    description: 'Create a library collection folder, optionally inside another folder.',
    capability: CAPABILITIES.LIBRARY_WRITE,
    inputSchema: {
      name: z.string().min(1).max(200),
      parent_id: z.coerce.number().int().positive().nullable().optional()
    },
    handler: async (args, scoped) => {
      if (args.parent_id != null && !store.getFolder(args.parent_id)) {
        throw notFound(`No folder with id ${args.parent_id}.`);
      }
      const id = store.addFolder(args.name.trim(), args.parent_id ?? null);
      scoped.capture({ kind: 'folder.delete', payload: { folderId: id } });
      return { folder: shapeFolder(store.getFolder(id)) };
    }
  });

  registry.tool({
    name: 'move_book',
    title: 'Move a book',
    description: 'Move a book into a folder, or out of every folder when folder_id is null.',
    capability: CAPABILITIES.LIBRARY_MOVE,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      folder_id: z.coerce.number().int().positive().nullable()
    },
    handler: async (args, scoped) => {
      const row = requireBook(args.book_id);
      const target = args.folder_id ?? null;
      if (target != null && !store.getFolder(target)) throw notFound(`No folder with id ${target}.`);
      const previous = numberOrNull(row.folder_id);
      store.setBookFolders(row.id, target);
      scoped.capture({ kind: 'book.set-folder', payload: { bookId: row.id, folderId: previous } });
      return { book: shapeBook(store.getBook(row.id)), movedFrom: previous, movedTo: target };
    }
  });

  registry.tool({
    name: 'rename_book',
    title: 'Rename a book',
    description: 'Change a book’s title (and optionally author) in the library record. The file on disk is untouched.',
    capability: CAPABILITIES.LIBRARY_WRITE,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      title: z.string().min(1).max(400).optional(),
      author: z.string().max(400).nullable().optional()
    },
    handler: async (args, scoped) => {
      if (args.title === undefined && args.author === undefined) {
        throw invalid('Supply title, author, or both.');
      }
      const row = requireBook(args.book_id);
      const previous = { title: row.title, author: row.author };
      const patch = {};
      if (args.title !== undefined) patch.title = args.title;
      if (args.author !== undefined) patch.author = args.author;
      store.updateBook(row.id, patch);
      scoped.capture({ kind: 'book.restore-fields', payload: { bookId: row.id, fields: previous } });
      return { book: shapeBook(store.getBook(row.id)), previous };
    }
  });

  registry.tool({
    name: 'delete_book',
    title: 'Delete a book',
    description:
      'Remove a book from the library. Destructive: requires a confirmation token from a first call without one. purging moves the file to the Trash; without it only the library entry goes.',
    capability: CAPABILITIES.LIBRARY_DELETE,
    destructive: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      purge_file: z.boolean().optional().describe('Also move the PDF to the system Trash.'),
      confirm_token: z.string().optional().describe('Token returned by the unconfirmed first call.')
    },
    handler: async (args, scoped) => {
      const row = requireBook(args.book_id);
      const snapshot = { ...row };
      const bookmarks = store.listBookmarks(row.id);
      const notes = store.listNotes(row.id);

      if (args.purge_file) {
        const { deleteEntry } = require('../../library-files');
        const trash = async (target) => {
          if (ctx.services.trashItem) return ctx.services.trashItem(target);
          const { shell } = require('electron');
          return shell.trashItem(target);
        };
        const result = await deleteEntry({ store, booksDir: services.booksDir, row, trash });
        if (ctx.services.onLibraryChanged) ctx.services.onLibraryChanged('mcp:delete');
        return {
          deleted: true,
          purged: true,
          bookId: row.id,
          title: row.title,
          trashed: result.trashed || [],
          warnings: result.warnings || [],
          rollback: 'The PDF is in the system Trash; restore it there to recover the file.'
        };
      }

      store.removeBook(row.id);
      store.forgetBookRelations(row.id);
      scoped.capture({ kind: 'book.restore-removed', payload: { book: snapshot, bookmarks, notes } });
      if (ctx.services.onLibraryChanged) ctx.services.onLibraryChanged('mcp:delete');
      return {
        deleted: true,
        purged: false,
        bookId: row.id,
        title: row.title,
        note: 'The library entry is gone; the PDF is still on disk. undo_operation can restore the entry.'
      };
    }
  });

  registry.tool({
    name: 'organize_library',
    title: 'Organize the library',
    description:
      'Group books into collections by a field (author, year, format, tag, folder). Deterministic and reversible; run with dry_run first to see the plan.',
    capability: CAPABILITIES.LIBRARY_WRITE,
    inputSchema: {
      group_by: z.enum(['author', 'year', 'format', 'tag', 'shelf']),
      target: z.enum(['folders', 'categories']).optional().describe('Defaults to folders.'),
      parent_id: z.coerce.number().int().positive().nullable().optional().describe('Where new folders go.'),
      book_ids: z.array(z.coerce.number().int().positive()).max(500).optional().describe('Limit the run to these books.'),
      min_group_size: z.coerce.number().int().min(1).max(1000).optional(),
      dry_run: z.boolean().optional()
    },
    handler: async (args, scoped) => {
      const books = args.book_ids && args.book_ids.length
        ? args.book_ids.map((id) => requireBook(id))
        : store.listBooks({ sort: 'title' });
      const minSize = args.min_group_size || 1;
      const buckets = new Map();
      for (const row of books) {
        const key = groupKeyFor(row, args.group_by, store);
        if (!key) continue;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(row.id);
      }
      const plan = [...buckets.entries()]
        .filter(([, ids]) => ids.length >= minSize)
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, ids]) => ({ group: name, bookIds: ids, count: ids.length }));

      if (args.dry_run) return { dryRun: true, groupBy: args.group_by, target: args.target || 'folders', groups: plan, booksConsidered: books.length };

      const target = args.target || 'folders';
      const applied = [];
      for (const group of plan) {
        if (target === 'categories') {
          const existing = store.listCategories().find((c) => c.name.toLowerCase() === group.group.toLowerCase());
          const categoryId = existing ? existing.id : store.addCategory({ name: group.group }).id;
          if (!existing) scoped.capture({ kind: 'category.delete', payload: { categoryId } });
          for (const bookId of group.bookIds) {
            const before = store.getBookCategories(bookId).map((c) => c.id);
            store.assignBookCategories(bookId, [...new Set([...before, categoryId])]);
            scoped.capture({ kind: 'book.set-categories', payload: { bookId, categoryIds: before } });
          }
          applied.push({ group: group.group, categoryId, books: group.count });
        } else {
          const folderId = store.addFolder(group.group, args.parent_id ?? null);
          scoped.capture({ kind: 'folder.delete', payload: { folderId } });
          for (const bookId of group.bookIds) {
            const before = numberOrNull((store.getBook(bookId) || {}).folder_id);
            store.setBookFolders(bookId, folderId);
            scoped.capture({ kind: 'book.set-folder', payload: { bookId, folderId: before } });
          }
          applied.push({ group: group.group, folderId, books: group.count });
        }
      }
      if (ctx.services.onLibraryChanged) ctx.services.onLibraryChanged('mcp:organize');
      log(`[mcp] organize_library: ${applied.length} groups over ${books.length} books`);
      return { applied: true, groupBy: args.group_by, target, groups: applied, booksConsidered: books.length };
    }
  });

  // ------------------------------------------------------ rollback handlers --

  ctx.onRollback('book.delete-row', ({ bookId }) => {
    const row = store.getBook(bookId);
    if (!row) return { skipped: true, reason: 'book already gone' };
    store.removeBook(bookId);
    store.forgetBookRelations(bookId);
    return { removedBookId: bookId };
  });

  ctx.onRollback('book.restore-removed', ({ book, bookmarks = [], notes = [] }) => {
    const id = store.insertFullBook(book);
    for (const mark of bookmarks) {
      store.insertBookmarkExplicit(id, mark.page, mark.label, mark.created_at);
    }
    for (const note of notes) {
      store.insertNoteExplicit(id, note.page, note.content, note.created_at);
    }
    return { restoredBookId: id, bookmarks: bookmarks.length, notes: notes.length, note: 'A new id was assigned; sidecar annotations keyed by the old id stay on disk.' };
  });

  ctx.onRollback('book.restore-fields', ({ bookId, fields }) => {
    store.updateBook(bookId, fields);
    return { bookId, restored: fields };
  });

  ctx.onRollback('book.set-folder', ({ bookId, folderId }) => {
    store.setBookFolders(bookId, folderId ?? null);
    return { bookId, folderId: folderId ?? null };
  });

  ctx.onRollback('folder.delete', ({ folderId }) => {
    const row = store.getFolder(folderId);
    if (!row) return { skipped: true, reason: 'folder already gone' };
    const books = store.listBooks({ folderId }).map((book) => book.id);
    store.deleteFolder(folderId);
    return { removedFolderId: folderId, booksUnfiled: books.length };
  });

  ctx.onRollback('category.delete', ({ categoryId }) => {
    const row = store.getCategory(categoryId);
    if (!row) return { skipped: true, reason: 'category already gone' };
    store.deleteCategory(categoryId);
    return { removedCategoryId: categoryId };
  });

  ctx.onRollback('book.set-categories', ({ bookId, categoryIds }) => {
    store.assignBookCategories(bookId, categoryIds || []);
    return { bookId, categoryIds: categoryIds || [] };
  });
}

function shapeFolder(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    parentId: numberOrNull(row.parent_id),
    kind: row.kind || null,
    path: row.path || null,
    addedAt: row.added_at || null
  };
}

function groupKeyFor(row, groupBy, store) {
  switch (groupBy) {
    case 'author': {
      const author = String(row.author || '').trim();
      return author || 'Unknown author';
    }
    case 'year': {
      const match = /(1[5-9]\d{2}|20\d{2})/.exec(String(row.published_at || row.title || ''));
      return match ? match[1] : 'Undated';
    }
    case 'format':
      return String(row.format || 'pdf').toUpperCase();
    case 'shelf':
      return row.shelf ? String(row.shelf) : null;
    case 'tag': {
      const tags = store.listBookTagDetails(row.id);
      return tags.length ? String(tags[0].name) : null;
    }
    default:
      return null;
  }
}

module.exports = { registerLibraryTools, shapeBook, shapeFolder, COMMON_BOOK_FIELDS };
