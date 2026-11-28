/**
 * main/mcp/tools/query.js
 *
 * The query surface: one search across the library, journal pages and the
 * research catalogue, with boolean operators, structured filters and
 * provenance on every hit.
 *
 * `query_library` is the tool to reach for instead of paging `list_books`. It
 * answers "which documents are about particle physics, published after 2015,
 * not in the thesis folder, in any course" in one call and returns why each
 * document matched.
 */

'use strict';

const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { requireService } = require('../tool-kit');

const range = z
  .object({ from: z.string().max(40).optional(), to: z.string().max(40).optional() })
  .describe('ISO date or date-time bounds, inclusive.');

const filtersShape = {
  folder_ids: z.array(z.coerce.number().int().positive()).max(100).optional().describe('Include these folders and their subfolders.'),
  exclude_folder_ids: z.array(z.coerce.number().int().positive()).max(100).optional(),
  course_ids: z.array(z.coerce.number().int().positive()).max(100).optional(),
  exclude_course_ids: z.array(z.coerce.number().int().positive()).max(100).optional(),
  category_ids: z.array(z.coerce.number().int().positive()).max(100).optional(),
  tags: z.array(z.string().min(1).max(80)).max(50).optional(),
  tags_any: z.boolean().optional().describe('true (default) matches any listed tag, false requires all.'),
  file_types: z.array(z.string().min(1).max(12)).max(20).optional().describe('pdf, epub, cbz, djvu, …'),
  author: z.string().max(200).optional(),
  shelf: z.string().max(40).optional(),
  origin: z.enum(['local', 'remote', 'cloud']).optional(),
  offline_state: z.string().max(20).optional(),
  favorites: z.boolean().optional(),
  min_pages: z.coerce.number().int().min(0).optional(),
  max_pages: z.coerce.number().int().min(0).optional(),
  created: range.optional(),
  modified: range.optional(),
  opened: range.optional(),
  published: range.optional()
};

function toEngineFilters(args) {
  const source = args.filters || {};
  const out = {
    folderIds: source.folder_ids || null,
    excludeFolderIds: source.exclude_folder_ids || null,
    courseIds: source.course_ids || null,
    excludeCourseIds: source.exclude_course_ids || null,
    categoryIds: source.category_ids || null,
    tags: source.tags || null,
    tagsAny: source.tags_any !== false,
    fileTypes: source.file_types || null,
    author: source.author || null,
    shelf: source.shelf || null,
    origin: source.origin || null,
    offlineState: source.offline_state || null,
    favorites: source.favorites === true,
    minPages: source.min_pages,
    maxPages: source.max_pages,
    createdRange: source.created || null,
    modifiedRange: source.modified || null,
    openedRange: source.opened || null,
    publishedRange: source.published || null
  };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined || out[key] === null) delete out[key];
  }
  return out;
}

function registerQueryTools(registry, ctx) {
  registry.tool({
    name: 'query_library',
    title: 'Query the library',
    description:
      'One search over documents, journal pages and the research catalogue. Text supports boolean operators and phrases ("a AND b OR NOT c", tension:"surface tension"); filters are applied in SQL. Returns ranked hits with the fields that matched, a snippet and the page number, plus the query plan.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      query: z.string().max(600).optional().describe('Search text. Empty means "filter only".'),
      filters: z.object(filtersShape).optional(),
      sources: z.array(z.enum(['library', 'journals', 'research'])).optional().describe('Defaults to all three.'),
      mode: z.enum(['auto', 'fulltext', 'semantic']).optional().describe('semantic falls back to fulltext when no embeddings exist.'),
      include_page_text: z.boolean().optional().describe('Search indexed page text as well as metadata (default true).'),
      sort: z.enum(['relevance', 'title', 'author', 'created_at', 'modified_at', 'last_opened_at', 'size_bytes', 'page_count', 'published_at']).optional(),
      order: z.enum(['asc', 'desc']).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).optional()
    },
    handler: async (args) => {
      const query = requireService({ query: ctx.agent && ctx.agent.query }, 'query', 'query_library');
      const result = query.search({
        query: args.query || '',
        filters: toEngineFilters(args),
        sources: args.sources,
        mode: args.mode || 'auto',
        includePageText: args.include_page_text !== false,
        sort: args.sort || 'relevance',
        order: args.order || 'desc',
        limit: args.limit || 25,
        offset: args.offset || 0
      });
      return result;
    }
  });

  registry.tool({
    name: 'list_query_facets',
    title: 'List query facets',
    description:
      'Every value an agent can filter on — folders with counts, tags, courses, formats, shelves and publication years — so a follow-up query never has to guess an id.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {},
    handler: async () => {
      const query = requireService({ query: ctx.agent && ctx.agent.query }, 'query', 'list_query_facets');
      return { facets: query.facets(), semantic: query.semanticAvailability() };
    }
  });

  registry.tool({
    name: 'explain_query',
    title: 'Explain a query',
    description:
      'Parse a query string without running it: shows the boolean tree, the FTS5 expression SQLite will receive, the clauses that will be excluded, and which verifiable field filters were recognised. Use it when a search returns something unexpected.',
    capability: CAPABILITIES.LIBRARY_READ,
    idempotent: true,
    inputSchema: {
      query: z.string().max(600),
      filters: z.object(filtersShape).optional()
    },
    handler: async (args) => {
      const query = requireService({ query: ctx.agent && ctx.agent.query }, 'query', 'explain_query');
      const ast = query.parseExpression(args.query || '');
      const compiled = query.toFts(ast);
      const conditions = query.buildConditions(toEngineFilters(args));
      return {
        query: args.query,
        tree: ast,
        fts5: compiled.match,
        excluded: compiled.exclude,
        filters: {
          recognized: conditions.notes,
          sqlWhere: conditions.where,
          bindCount: conditions.params.length
        },
        index: { metadata: 'book_search_fts', pageText: 'book_page_texts_fts' }
      };
    }
  });

  registry.tool({
    name: 'search_page_text',
    title: 'Search page text',
    description:
      'Search only the indexed page text of every document and return the page and snippet for each match. Cheaper than query_library when the question is "where does this phrase appear".',
    capability: CAPABILITIES.PDF_READ,
    idempotent: true,
    inputSchema: {
      query: z.string().min(1).max(400),
      limit: z.coerce.number().int().min(1).max(200).optional()
    },
    handler: async (args) => {
      const query = requireService({ query: ctx.agent && ctx.agent.query }, 'query', 'search_page_text');
      const compiled = query.toFts(query.parseExpression(args.query));
      if (!compiled.match) return { query: args.query, hits: [], note: 'That query contains no searchable term.' };
      const hits = query.searchPageText(compiled.match, { limit: args.limit || 50 });
      const store = ctx.services.store;
      const books = new Map();
      for (const hit of new Set(hits.map((entry) => entry.bookId))) {
        const row = store.getBook(hit);
        if (row) books.set(hit, { id: Number(row.id), title: row.title, format: row.format });
      }
      return {
        query: args.query,
        fts5: compiled.match,
        hits: hits.map((hit) => ({ ...hit, book: books.get(hit.bookId) || null }))
      };
    }
  });
}

module.exports = { registerQueryTools, toEngineFilters };
