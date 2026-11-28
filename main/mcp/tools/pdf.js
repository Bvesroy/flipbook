/**
 * main/mcp/tools/pdf.js
 *
 * Reading a document without a screen.
 *
 * Every call goes through the app's own text engine — the same extractor, OCR
 * fallback, page classification and findable-text index the reader uses — so an
 * agent and a person reading the same book see the same words in the same
 * places. Annotations are written with the renderer's own annotation factory and
 * the same sidecar files, so an agent-drawn highlight appears in the reader
 * exactly like a hand-drawn one.
 */

'use strict';

const fs = require('node:fs');
const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { McpError, CODES, notFound } = require('../errors');
const { clampText, createLockMap } = require('./util');
const { clampLimit } = require('../envelope');

const ANNOTATION_TYPES = ['highlight', 'underline', 'text', 'sticky', 'freehand', 'shape', 'arrow', 'connector'];

function registerPdfTools(registry, ctx) {
  const { store, openTextDocument } = ctx.services;
  const text = ctx.services.text;
  const booksDir = ctx.services.booksDir;
  // One writer at a time per book for anything that rewrites the sidecar file.
  const sidecarLock = createLockMap();

  const needText = () => {
    if (!text) {
      throw new McpError(CODES.UNAVAILABLE, 'The text engine is not available in this process.', {
        hint: 'Text extraction needs the main window process; start Flipbook and retry.'
      });
    }
    return text;
  };

  const open = async (bookId) => {
    if (typeof openTextDocument !== 'function') {
      throw new McpError(CODES.UNAVAILABLE, 'This build does not expose the document opener.');
    }
    return openTextDocument(bookId);
  };

  const maxTextBytes = () => ctx.config.get().limits.maxTextBytes;

  // ------------------------------------------------------------------ read --

  registry.tool({
    name: 'open_pdf',
    title: 'Open a PDF for reading',
    description:
      'Open a book’s text layer and return a session descriptor: page count, whether native text is available, page classification and a first-page preview. No window is opened.',
    capability: CAPABILITIES.PDF_READ,
    idempotent: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      preview_chars: z.coerce.number().int().min(0).max(4000).optional().describe('Characters of page 1 to return (default 600).'),
      pages: z.array(z.coerce.number().int().positive()).max(20).optional().describe('Extra pages to summarise.')
    },
    handler: async (args) => {
      const engine = needText();
      const descriptor = await open(args.book_id);
      const row = store.getBook(args.book_id);
      const previewChars = args.preview_chars === undefined ? 600 : args.preview_chars;
      const preview = [];
      for (const pageNumber of [1, ...(args.pages || [])]) {
        if (pageNumber < 1) continue;
        const record = await engine.page(args.book_id, pageNumber, { ocr: 'never' });
        preview.push({
          page: record.page,
          kind: record.kind,
          source: record.src,
          chars: (record.text || '').length,
          text: clampText(record.text || '', previewChars).text
        });
      }
      return {
        session: {
          bookId: args.book_id,
          title: row ? row.title : null,
          pageCount: descriptor.pageCount || (row ? row.page_count : null),
          nativeText: true,
          opened: true
        },
        summary: engine.summary(args.book_id),
        index: engine.indexState(args.book_id),
        preview
      };
    }
  });

  registry.tool({
    name: 'get_pdf_metadata',
    title: 'Get PDF metadata',
    description: 'Page count, page classification (native text vs scanned), file size and location, plus the library record.',
    capability: CAPABILITIES.PDF_READ,
    idempotent: true,
    inputSchema: { book_id: z.coerce.number().int().positive() },
    handler: async (args) => {
      const row = store.getBook(args.book_id);
      if (!row) throw notFound(`No book with id ${args.book_id}.`);
      const out = {
        bookId: row.id,
        title: row.title,
        author: row.author || null,
        format: row.format || 'pdf',
        pageCount: row.page_count == null ? null : Number(row.page_count),
        sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
        createdAt: row.created_at || null,
        lastOpenedAt: row.last_opened_at || null,
        lastPage: row.last_page == null ? null : Number(row.last_page),
        filePath: row.path || null,
        readable: false,
        text: null,
        index: null
      };
      try {
        const stat = row.path ? fs.statSync(row.path) : null;
        out.readable = Boolean(stat && stat.isFile());
        if (stat) out.sizeBytes = stat.size;
      } catch (_) {
        out.readable = false;
      }
      if (out.readable && text) {
        try {
          await open(args.book_id);
          out.text = text.summary(args.book_id);
          out.index = text.indexState(args.book_id);
        } catch (err) {
          out.text = { available: false, reason: err.message };
        }
      } else if (!out.readable) {
        out.text = { available: false, reason: 'There is no local file for this book, so its pages cannot be read.' };
      }
      return out;
    }
  });

  registry.tool({
    name: 'extract_pdf_text',
    title: 'Extract PDF text',
    description:
      'Return the text of specific pages (or a page range). Byte-budgeted: the response says when it was truncated.',
    capability: CAPABILITIES.PDF_READ,
    idempotent: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      pages: z.array(z.coerce.number().int().min(1)).max(200).optional().describe('Exact pages to extract.'),
      from_page: z.coerce.number().int().min(1).optional().describe('Range start when pages is omitted.'),
      to_page: z.coerce.number().int().min(1).optional().describe('Range end (inclusive).'),
      max_bytes: z.coerce.number().int().min(256).max(4194304).optional(),
      ocr: z.enum(['never', 'auto', 'always']).optional().describe('OCR policy for image-only pages. Defaults to never.')
    },
    handler: async (args) => {
      const engine = needText();
      await open(args.book_id);
      const pageCount = Number(store.getBook(args.book_id).page_count) || 0;
      const wanted = resolvePages(args, pageCount);
      const budget = args.max_bytes || maxTextBytes();
      const ocr = args.ocr || 'never';
      const pages = [];
      let used = 0;
      let truncated = false;
      for (const pageNumber of wanted) {
        if (used >= budget) {
          truncated = true;
          break;
        }
        const record = await engine.page(args.book_id, pageNumber, { ocr });
        const allowance = Math.max(0, budget - used);
        const clipped = clampText(record.text || '', allowance);
        used += clipped.bytes;
        if (clipped.truncated) truncated = true;
        pages.push({
          // The text engine names the page `n`; an agent needs the number it
          // asked for, and needs it under a name the schema promises.
          page: record.page != null ? record.page : (record.n != null ? record.n : pageNumber),
          kind: record.kind,
          source: record.src,
          chars: (record.text || '').length,
          text: clipped.text,
          truncated: clipped.truncated
        });
      }
      return {
        bookId: args.book_id,
        pageCount,
        requestedPages: wanted.length,
        returnedPages: pages.length,
        bytes: used,
        maxBytes: budget,
        truncated: truncated || pages.length < wanted.length,
        pages
      };
    }
  });

  registry.tool({
    name: 'search_pdf',
    title: 'Search inside a PDF',
    description: 'Find a phrase inside one book and return every matching page with surrounding context and rectangles.',
    capability: CAPABILITIES.PDF_READ,
    idempotent: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      query: z.string().min(1).max(300),
      limit: z.coerce.number().int().min(1).optional(),
      page: z.coerce.number().int().min(1).optional().describe('Restrict the search to a single page.')
    },
    handler: async (args) => {
      const engine = needText();
      await open(args.book_id);
      const result = await engine.search(args.book_id, args.query, {
        limit: clampLimit(args.limit, { fallback: 25, max: 100 }),
        page: args.page || null
      });
      return {
        bookId: args.book_id,
        query: result.query,
        hits: result.hits,
        tookMs: result.tookMs,
        partial: result.partial,
        building: Boolean(result.building),
        indexedPages: result.indexedPages,
        scannedPages: result.scannedPages,
        pages: result.pages.map((page) => ({
          page: page.page,
          kind: page.kind,
          source: page.source,
          count: page.count,
          matches: page.matches.map((match) => ({
            text: match.text,
            start: match.start,
            end: match.end,
            rects: match.rects,
            context: match.context
          }))
        }))
      };
    }
  });

  registry.tool({
    name: 'get_pdf_pages',
    title: 'Get PDF pages',
    description: 'Page records for a book: page number, classification, extractable text and word geometry. Windowed with limit/offset.',
    capability: CAPABILITIES.PDF_READ,
    idempotent: true,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      pages: z.array(z.coerce.number().int().min(1)).max(100).optional(),
      from_page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).optional(),
      offset: z.coerce.number().int().min(0).optional(),
      include_words: z.boolean().optional().describe('Include per-word geometry (bounded to 2000 words per page).'),
      include_text: z.boolean().optional().describe('Include page text (default true).')
    },
    handler: async (args) => {
      const engine = needText();
      await open(args.book_id);
      const pageCount = Number(store.getBook(args.book_id).page_count) || 0;
      const limit = clampLimit(args.limit, { fallback: 10, max: 100 });
      const offset = args.offset || 0;
      const wanted = args.pages && args.pages.length
        ? args.pages.slice(0, limit)
        : rangeFrom(args.from_page || 1 + offset, limit, pageCount);

      const pages = [];
      for (const pageNumber of wanted) {
        const record = await engine.page(args.book_id, pageNumber, { ocr: 'never' });
        const entry = { page: record.page != null ? record.page : (record.n != null ? record.n : pageNumber), kind: record.kind, source: record.src, chars: (record.text || '').length };
        if (args.include_text !== false) entry.text = clampText(record.text || '', maxTextBytes()).text;
        if (args.include_words) {
          entry.words = (record.words || []).slice(0, 2000).map((word) => ({
            text: word.text,
            line: word.line,
            rect: word.rect
          }));
        }
        pages.push(entry);
      }
      return { bookId: args.book_id, pageCount, pages };
    }
  });

  // ---------------------------------------------------------------- mutate --

  registry.tool({
    name: 'add_annotation',
    title: 'Annotate a page',
    description:
      'Add a highlight, underline, note, sticky note or shape to a page. Coordinates are page-relative (0..1). Written to the same sidecar the reader loads.',
    capability: CAPABILITIES.PDF_WRITE,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      page: z.coerce.number().int().min(1),
      type: z.enum(ANNOTATION_TYPES),
      x: z.coerce.number().min(0).max(1).optional(),
      y: z.coerce.number().min(0).max(1).optional(),
      width: z.coerce.number().min(0).max(1).optional(),
      height: z.coerce.number().min(0).max(1).optional(),
      color: z.string().max(40).optional(),
      fill_color: z.string().max(40).optional(),
      opacity: z.coerce.number().min(0).max(1).optional(),
      stroke_width: z.coerce.number().min(0).max(40).optional(),
      points: z.array(z.object({ x: z.coerce.number(), y: z.coerce.number() })).max(4000).optional(),
      note: z.string().max(20000).optional().describe('Note text for a sticky note.'),
      data: z.record(z.string(), z.unknown()).optional()
    },
    handler: async (args, scoped) => {
      const row = store.getBook(args.book_id);
      if (!row) throw notFound(`No book with id ${args.book_id}.`);
      const { loadAnnotations, saveAnnotations } = require('../../annotations');
      const model = require('../../../renderer/annotate/model.js');

      const annotation = model.createAnnotation({
        documentId: args.book_id,
        bookId: args.book_id,
        page: args.page,
        type: args.type,
        x: args.x,
        y: args.y,
        width: args.width,
        height: args.height,
        color: args.color,
        fillColor: args.fill_color,
        opacity: args.opacity,
        strokeWidth: args.stroke_width,
        data: {
          ...(args.data || {}),
          ...(args.points ? { points: args.points.map((point) => [Number(point.x), Number(point.y)]) } : {}),
          ...(args.note !== undefined ? { text: args.note } : {}),
          source: 'mcp'
        }
      });

      // Serialised per book: two agents annotating the same page must both
      // survive, and the sidecar is a whole-file rewrite.
      const result = await sidecarLock.withLock(args.book_id, async () => {
        const existing = loadAnnotations(args.book_id, booksDir);
        const snapshot = existing.slice();
        saveAnnotations(args.book_id, [...existing, annotation], booksDir);
        return { snapshot, total: snapshot.length + 1 };
      });
      scoped.capture({ kind: 'annotation.restore-set', payload: { bookId: args.book_id, annotations: result.snapshot } });
      return { annotation, total: result.total };
    }
  });

  registry.tool({
    name: 'create_bookmark',
    title: 'Create a bookmark',
    description: 'Bookmark a page in a book. Idempotent per page: an existing bookmark is returned instead of a duplicate.',
    capability: CAPABILITIES.PDF_WRITE,
    inputSchema: {
      book_id: z.coerce.number().int().positive(),
      page: z.coerce.number().int().min(1),
      label: z.string().max(200).optional()
    },
    handler: async (args, scoped) => {
      const row = store.getBook(args.book_id);
      if (!row) throw notFound(`No book with id ${args.book_id}.`);
      const pageCount = Number(row.page_count) || 0;
      if (pageCount && args.page > pageCount) {
        throw new McpError(CODES.INVALID_ARGUMENT, `Page ${args.page} is past the end of this ${pageCount}-page book.`);
      }
      const before = store.getBookmarkByPage(args.book_id, args.page);
      const id = store.addBookmark(args.book_id, args.page, args.label);
      if (!before) scoped.capture({ kind: 'bookmark.remove', payload: { bookmarkId: id } });
      return {
        bookmark: {
          id,
          bookId: args.book_id,
          page: args.page,
          label: args.label || null,
          created: !before
        }
      };
    }
  });

  // ------------------------------------------------------ rollback handlers --

  ctx.onRollback('annotation.restore-set', ({ bookId, annotations }) => {
    const { saveAnnotations } = require('../../annotations');
    saveAnnotations(bookId, annotations || [], booksDir);
    return { bookId, annotationsRestored: (annotations || []).length };
  });

  ctx.onRollback('bookmark.remove', ({ bookmarkId }) => {
    store.removeBookmark(bookmarkId);
    return { removedBookmarkId: bookmarkId };
  });
}

function resolvePages(args, pageCount) {
  if (Array.isArray(args.pages) && args.pages.length) {
    return [...new Set(args.pages)].filter((n) => n >= 1 && (!pageCount || n <= pageCount)).slice(0, 200);
  }
  const from = args.from_page || 1;
  const to = args.to_page || (pageCount || from);
  return rangeFrom(from, Math.max(1, to - from + 1), pageCount);
}

function rangeFrom(from, count, pageCount) {
  const out = [];
  const limit = Math.max(1, Number(count) || 1);
  for (let n = from; n < from + limit; n += 1) {
    if (pageCount && n > pageCount) break;
    if (n >= 1) out.push(n);
  }
  return out;
}

module.exports = { registerPdfTools };
