/**
 * main/mcp/tools/journal.js
 *
 * Journals are files, not rows: each one is a JSON document under
 * <userData>/journals. These tools read and edit through the journal service, so
 * a page an agent writes is a page the reader will draw, and the index the app
 * keeps beside the files stays correct.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { notFound, invalid } = require('../errors');
const { clampText, createLockMap } = require('./util');
const { clampLimit } = require('../envelope');

const TEXT_STYLES = ['title', 'subtitle', 'heading', 'body', 'caption'];

function registerJournalTools(registry, ctx) {
  const journal = ctx.services.journal;
  // Journal pages are whole-file rewrites. Two agents appending to the same page
  // must not overwrite each other, so every page write takes the journal's lock.
  const journalLock = createLockMap();
  if (!journal) {
    ctx.log('[mcp] journals unavailable: the journal service did not start');
    return;
  }

  const requireJournal = (id) => {
    const doc = journal.get(id);
    if (!doc) throw notFound(`No journal with id ${id}.`, { journalId: id }, 'Use list_journals to see available ids.');
    return doc;
  };

  registry.tool({
    name: 'list_journals',
    title: 'List journals',
    description: 'Every journal on disk with its page count, last edited time and a short preview of page one.',
    capability: CAPABILITIES.JOURNAL_READ,
    idempotent: true,
    inputSchema: {
      query: z.string().max(200).optional().describe('Filter by title.'),
      limit: z.coerce.number().int().min(1).optional(),
      offset: z.coerce.number().int().min(0).optional()
    },
    handler: async (args) => {
      const all = journal.list({ query: args.query || '' }) || [];
      const limit = clampLimit(args.limit, { fallback: 50, max: 200 });
      const offset = args.offset || 0;
      const slice = all.slice(offset, offset + limit);
      return {
        journals: slice.map(shapeSummary),
        page: {
          limit,
          offset,
          count: slice.length,
          total: all.length,
          hasMore: offset + slice.length < all.length,
          nextCursor: null
        },
        stats: journal.stats()
      };
    }
  });

  registry.tool({
    name: 'create_journal',
    title: 'Create a journal',
    description: 'Create a journal document with blank pages, a paper style and an optional title page.',
    capability: CAPABILITIES.JOURNAL_WRITE,
    inputSchema: {
      title: z.string().min(1).max(200),
      subtitle: z.string().max(300).optional(),
      author: z.string().max(200).optional(),
      page_count: z.coerce.number().int().min(1).max(400).optional(),
      paper: z.enum(['ruled', 'dotted', 'grid', 'aged', 'plain']).optional(),
      format_preset: z.enum(['a4', 'a5', 'letter', 'square']).optional(),
      title_page_text: z.string().max(4000).optional().describe('Text for page one, written in the body style.')
    },
    handler: async (args, scoped) => {
      // The service returns { book, journal }: the journal record is what a tool
      // shapes, the book record is what the reader opens.
      const { journal: doc } = journal.create({
        title: args.title,
        subtitle: args.subtitle || null,
        author: args.author || null,
        pageCount: args.page_count || 24,
        paper: args.paper ? { type: args.paper } : undefined,
        format: args.format_preset ? { preset: args.format_preset } : undefined
      });
      scoped.capture({ kind: 'journal.delete', payload: { journalId: doc.id } });
      if (args.title_page_text) {
        journal.updatePage(doc.id, 1, {
          text: [{ style: 'body', text: args.title_page_text, y: 0.2, align: 'left' }]
        });
      }
      return { journal: shapeJournal(journal.get(doc.id), ctx) };
    }
  });

  registry.tool({
    name: 'update_journal',
    title: 'Update a journal',
    description:
      'Rename a journal, set its reading position, add bookmarks, or write text onto a page. Text is appended as a paragraph with the style you choose.',
    capability: CAPABILITIES.JOURNAL_WRITE,
    inputSchema: {
      journal_id: z.string().min(1).max(120),
      title: z.string().min(1).max(200).optional(),
      subtitle: z.string().max(300).nullable().optional(),
      last_page: z.coerce.number().int().min(1).optional(),
      bookmark: z
        .object({ page: z.coerce.number().int().min(1), label: z.string().max(200).optional() })
        .optional(),
      write_text: z
        .object({
          page: z.coerce.number().int().min(1),
          text: z.string().min(1).max(20000),
          style: z.enum(TEXT_STYLES).optional(),
          y: z.coerce.number().min(0).max(1).optional(),
          align: z.enum(['left', 'center', 'right']).optional()
        })
        .optional()
    },
    handler: async (args, scoped) => {
      const doc = requireJournal(args.journal_id);
      const applied = [];

      if (args.title !== undefined || args.subtitle !== undefined) {
        const previous = { title: doc.title, subtitle: doc.subtitle };
        journal.update(doc.id, {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.subtitle !== undefined ? { subtitle: args.subtitle } : {})
        });
        scoped.capture({ kind: 'journal.restore-fields', payload: { journalId: doc.id, fields: previous } });
        applied.push('metadata');
      }

      if (args.last_page !== undefined) {
        const previousPage = doc.lastPage;
        journal.markOpened(doc.id, args.last_page);
        scoped.capture({ kind: 'journal.set-last-page', payload: { journalId: doc.id, page: previousPage } });
        applied.push('reading-position');
      }

      if (args.bookmark) {
        const existed = (doc.bookmarks || []).some((mark) => mark.page === args.bookmark.page);
        journal.setBookmark(doc.id, args.bookmark.page, args.bookmark.label || null);
        if (!existed) {
          scoped.capture({
            kind: 'journal.remove-bookmark',
            payload: { journalId: doc.id, page: args.bookmark.page }
          });
        }
        applied.push('bookmark');
      }

      if (args.write_text) {
        const write = args.write_text;
        const before = await journalLock.withLock(doc.id, async () => {
          const current = requireJournal(args.journal_id);
          if (write.page > current.pageCount) {
            throw invalid(`Journal has ${current.pageCount} pages; page ${write.page} does not exist.`);
          }
          const previous = current.pages[write.page - 1].text || [];
          journal.updatePage(doc.id, write.page, {
            text: [
              ...previous,
              {
                style: write.style || 'body',
                text: write.text,
                ...(write.y !== undefined ? { y: write.y } : {}),
                ...(write.align ? { align: write.align } : {})
              }
            ]
          });
          return previous;
        });
        scoped.capture({ kind: 'journal.set-page-text', payload: { journalId: doc.id, page: write.page, text: before } });
        applied.push('page-text');
      }

      if (!applied.length) throw invalid('Nothing to update: supply a field, a bookmark, or write_text.');
      return { journal: shapeJournal(journal.get(doc.id), ctx), applied };
    }
  });

  registry.tool({
    name: 'search_journals',
    title: 'Search journals',
    description: 'Search the text of one journal or of every journal on disk, returning page and excerpt for each hit.',
    capability: CAPABILITIES.JOURNAL_READ,
    idempotent: true,
    inputSchema: {
      query: z.string().min(1).max(300),
      journal_id: z.string().min(1).max(120).optional().describe('Search only this journal.'),
      limit: z.coerce.number().int().min(1).optional()
    },
    handler: async (args) => {
      const limit = clampLimit(args.limit, { fallback: 50, max: 200 });
      const targets = args.journal_id ? [requireJournal(args.journal_id)] : journal.list({}) || [];
      const results = [];
      for (const doc of targets) {
        const hits = journal.search(doc.id, args.query, { limit });
        for (const hit of hits) {
          results.push({
            journalId: doc.id,
            title: doc.title,
            page: hit.page,
            excerpt: clampText(hit.excerpt || '', 400).text,
            offsetInPage: hit.index,
            matchAt: hit.at
          });
          if (results.length >= limit) break;
        }
        if (results.length >= limit) break;
      }
      return { query: args.query, scannedJournals: targets.length, total: results.length, results };
    }
  });

  // ------------------------------------------------------ rollback handlers --

  ctx.onRollback('journal.delete', ({ journalId }) => {
    if (!journal.get(journalId)) return { skipped: true, reason: 'journal already gone' };
    journal.remove(journalId);
    return { removedJournalId: journalId };
  });

  ctx.onRollback('journal.restore-fields', ({ journalId, fields }) => {
    journal.update(journalId, fields);
    return { journalId, restored: fields };
  });

  ctx.onRollback('journal.set-last-page', ({ journalId, page }) => {
    if (page) journal.markOpened(journalId, page);
    return { journalId, lastPage: page };
  });

  ctx.onRollback('journal.remove-bookmark', ({ journalId, page }) => {
    journal.removeBookmark(journalId, page);
    return { journalId, removedPage: page };
  });

  ctx.onRollback('journal.set-page-text', ({ journalId, page, text }) => {
    journal.updatePage(journalId, page, { text: text || [] });
    return { journalId, page, restoredParagraphs: (text || []).length };
  });
}

function shapeSummary(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    title: entry.title || 'Untitled Journal',
    subtitle: entry.subtitle || null,
    author: entry.author || null,
    pageCount: entry.pageCount != null ? Number(entry.pageCount) : null,
    lastPage: entry.lastPage != null ? Number(entry.lastPage) : null,
    paper: entry.paper || null,
    format: entry.format || null,
    createdAt: entry.createdAt || null,
    updatedAt: entry.updatedAt || null,
    lastOpenedAt: entry.lastOpenedAt || null
  };
}

function shapeJournal(doc, ctx) {
  if (!doc) return null;
  const firstPageText = (doc.pages && doc.pages[0] && doc.pages[0].text) || [];
  const out = {
    ...shapeSummary(doc),
    direction: doc.direction || null,
    preview: clampText(firstPageText.map((block) => block.text).join(' '), 240).text,
    bookmarks: Array.isArray(doc.bookmarks) ? doc.bookmarks : [],
    toc: Array.isArray(doc.toc) ? doc.toc : [],
    pages: (doc.pages || []).map((page) => ({
      number: page.number,
      background: page.background,
      paragraphs: (page.text || []).map((block) => ({ style: block.style, text: block.text, y: block.y })),
      strokes: (page.strokes || []).length,
      stickers: (page.stickers || []).length
    }))
  };
  return out;
}

module.exports = { registerJournalTools };
