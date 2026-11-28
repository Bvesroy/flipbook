/**
 * main/mcp/resources.js
 *
 * Read-only resources: the parts of Flipbook an agent should be able to *look
 * at* without calling a tool. They are all bounded snapshots — a resource is a
 * convenience view, not a replacement for paginated tools — and every one of
 * them is gated on the read capability for the domain it exposes.
 */

'use strict';

const { ResourceTemplate } = require('@modelcontextprotocol/sdk/server/mcp.js');

const { CAPABILITIES } = require('./permissions');
const { normalizeError } = require('./errors');

const { jsonSafe, clampLimit } = require('./envelope');

function registerResources(registry, ctx) {
  const { store } = ctx.services;
  const list = (value, max = 300) => (Array.isArray(value) ? value.slice(0, max) : []);

  const define = (name, uri, title, description, capability, handler) => {
    registry.resource({ name, uri, title, description, capability, handler });
  };

  define(
    'library-inventory',
    'flipbook://library/inventory',
    'Library inventory',
    'Counts, shelf sizes and the most recent books.',
    CAPABILITIES.LIBRARY_READ,
    async () => {
      const totals = store.totals ? store.totals() : {};
      return {
        totals: {
          books: Number(totals.books) || 0,
          pages: Number(totals.pages) || 0,
          bytes: Number(totals.bytes) || 0
        },
        shelves: store.shelfCounts ? store.shelfCounts() : null,
        inProgress: list(store.listInProgress ? store.listInProgress(20) : []).map(miniBook),
        recent: list(store.getRecent ? store.getRecent(20) : []).map(miniBook),
        favorites: Number(store.countFavorites ? store.countFavorites() : 0) || 0,
        uncategorized: Number(store.countUncategorizedBooks ? store.countUncategorizedBooks() : 0) || 0
      };
    }
  );

  define(
    'library-folders',
    'flipbook://library/folders',
    'Folder hierarchy',
    'Every collection folder with its parent and book count.',
    CAPABILITIES.LIBRARY_READ,
    async () => ({
      folders: list(store.listFoldersWithCounts ? store.listFoldersWithCounts() : []).map((folder) => ({
        id: Number(folder.id),
        name: folder.name,
        parentId: folder.parent_id == null ? null : Number(folder.parent_id),
        kind: folder.kind || null,
        count: Number(folder.count) || 0
      })),
      categories: list(store.listCategoryTree ? store.listCategoryTree({ includeCounts: true }) : []).map((category) => ({
        id: Number(category.id),
        name: category.name,
        parentId: category.parent_id == null ? null : Number(category.parent_id),
        count: Number(category.count) || 0
      }))
    })
  );

  define(
    'learn-courses',
    'flipbook://learn/courses',
    'Course structures',
    'Every course with its ordered books and completion.',
    CAPABILITIES.COURSE_READ,
    async () => {
      const learn = ctx.services.learn;
      if (!learn) return { available: false, reason: 'The learn service did not start.' };
      const courses = list(learn.store.listCourses(), 200);
      return {
        available: true,
        courses: courses.map((course) => ({
          id: Number(course.id),
          title: course.title,
          categoryId: course.categoryId == null ? null : Number(course.categoryId),
          bookCount: course.bookCount == null ? null : Number(course.bookCount),
          progress: course.progress || null,
          updatedAt: course.updatedAt || null
        }))
      };
    }
  );

  define(
    'reading-progress',
    'flipbook://reading/progress',
    'Reading progress',
    'Books currently in progress, their resume points and recent reading history.',
    CAPABILITIES.LIBRARY_READ,
    async () => ({
      inProgress: list(store.listInProgress ? store.listInProgress(50) : []).map((row) => ({
        id: Number(row.id),
        title: row.title,
        pageCount: row.page_count == null ? null : Number(row.page_count),
        lastPage: row.last_page == null ? null : Number(row.last_page),
        lastOpenedAt: row.last_opened_at || null,
        percent: Math.round((store.progressFor ? store.progressFor(row) : 0) * 1000) / 10
      })),
      history: list(store.listReadingHistory ? store.listReadingHistory(null, 100) : []).map((row) => ({
        bookId: Number(row.book_id),
        page: Number(row.page),
        recordedAt: row.recorded_at
      }))
    })
  );

  define(
    'journals-index',
    'flipbook://journals/entries',
    'Journal entries',
    'Every journal with page count and last edit time.',
    CAPABILITIES.JOURNAL_READ,
    async () => {
      const journal = ctx.services.journal;
      if (!journal) return { available: false, reason: 'The journal service did not start.' };
      return {
        available: true,
        stats: journal.stats(),
        journals: list(journal.list({}), 300).map((entry) => ({
          id: entry.id,
          title: entry.title,
          pageCount: entry.pageCount == null ? null : Number(entry.pageCount),
          lastPage: entry.lastPage == null ? null : Number(entry.lastPage),
          updatedAt: entry.updatedAt || null
        }))
      };
    }
  );

  define(
    'discovery-indexes',
    'flipbook://discovery/indexes',
    'Discovery indexes',
    'Saved searches, search history and cached research catalogue counts.',
    CAPABILITIES.DISCOVERY_SEARCH,
    async () => {
      const hub = ctx.services.discovery;
      const out = { available: Boolean(hub), savedSearches: [], history: [], catalogue: null };
      if (hub) {
        try {
          out.savedSearches = list(hub.savedSearches ? hub.savedSearches() : [], 100);
        } catch (_) {
          out.savedSearches = [];
        }
        try {
          out.history = list(hub.searchHistory ? hub.searchHistory() : [], 100);
        } catch (_) {
          out.history = [];
        }
      }
      try {
        const db = store.getDb();
        const row = db.prepare('SELECT COUNT(*) AS n FROM research_papers').get();
        out.catalogue = { papers: Number(row && row.n) || 0 };
      } catch (_) {
        out.catalogue = null;
      }
      return out;
    }
  );

  define(
    'app-configuration',
    'flipbook://app/configuration',
    'Application configuration',
    'The MCP configuration in force: transport, permissions, roots and limits. Secrets are never included.',
    CAPABILITIES.SYSTEM_READ,
    async () => {
      const config = ctx.config.get();
      return {
        version: config.version,
        enabled: config.enabled,
        transport: {
          http: { enabled: config.transport.http.enabled, host: config.transport.http.host, port: config.transport.http.port },
          stdio: { enabled: config.transport.stdio.enabled, launcher: 'tools/flipbook-mcp-stdio.js' }
        },
        permissions: { mode: config.permissions.mode, grants: config.permissions.grants, granted: [...ctx.permissions.granted()].sort() },
        roots: config.roots,
        limits: config.limits,
        confirmations: config.confirmations
      };
    }
  );

  define(
    'system-health',
    'flipbook://system/health',
    'System health',
    'Process memory, database integrity, service availability and the operation-log summary.',
    CAPABILITIES.SYSTEM_READ,
    async () => {
      const db = store.getDb();
      let integrity = 'unavailable';
      try {
        const row = db.prepare('PRAGMA quick_check').get();
        integrity = row ? Object.values(row)[0] : 'unknown';
      } catch (err) {
        integrity = `unavailable: ${err.message}`;
      }
      const memory = process.memoryUsage();
      return {
        integrity,
        process: {
          pid: process.pid,
          uptimeSeconds: Math.round(process.uptime()),
          rssMb: Math.round(memory.rss / (1024 * 1024)),
          heapUsedMb: Math.round(memory.heapUsed / (1024 * 1024))
        },
        services: {
          library: true,
          courses: Boolean(ctx.services.learn),
          journals: Boolean(ctx.services.journal),
          text: Boolean(ctx.services.text),
          discovery: Boolean(ctx.services.discovery),
          cloud: Boolean(ctx.services.cloud)
        },
        operationLog: ctx.oplog.summary()
      };
    }
  );

  // ------------------------------------------------------- pdf metadata (templated) --

  // One book's metadata is addressable as a URI rather than only as a tool call.
  // The read function is registered on the registry itself so the tool surface,
  // the REST gateway and the MCP template all answer from the same code.
  const pdfMetadata = async ({ bookId, uri = null } = {}) => {
    try {
      ctx.permissions.require(CAPABILITIES.PDF_READ, 'resource:pdf-metadata');
      const id = Number(bookId);
      if (!Number.isInteger(id) || id <= 0) throw new Error('bookId must be a positive integer');
      const row = store.getBook(id);
      if (!row) throw new Error(`No book with id ${id}.`);
      // Reading a resource must not require the document to be open: the text
      // engine refuses indexState for a book nobody has opened yet, and that is
      // a fact about the book, not a failure of the resource.
      let index = null;
      if (ctx.services.text) {
        try {
          index = ctx.services.text.indexState(row.id);
        } catch (_) {
          index = null;
        }
      }
      const body = {
        ok: true,
        data: {
          bookId: row.id,
          title: row.title,
          author: row.author || null,
          pageCount: row.page_count == null ? null : Number(row.page_count),
          format: row.format || 'pdf',
          lastOpenedAt: row.last_opened_at || null,
          index
        }
      };
      return {
        contents: [
          {
            uri: uri || `flipbook://pdf/${row.id}/metadata`,
            mimeType: 'application/json',
            text: JSON.stringify(jsonSafe(body))
          }
        ]
      };
    } catch (err) {
      const normalized = normalizeError(err, { tool: 'resource:pdf-metadata' });
      return {
        contents: [
          {
            uri: uri || (bookId ? `flipbook://pdf/${bookId}/metadata` : 'flipbook://pdf/unknown/metadata'),
            mimeType: 'application/json',
            text: JSON.stringify({ ok: false, error: normalized.toJSON() })
          }
        ],
        isError: true
      };
    }
  };

  registry.registered.set('resource:pdf-metadata', {
    name: 'pdf-metadata',
    uri: 'flipbook://pdf/{bookId}/metadata',
    capability: CAPABILITIES.PDF_READ,
    title: 'PDF metadata',
    description: 'Metadata and text availability for one book, by id.',
    mimeType: 'application/json',
    read: (extra = {}) => pdfMetadata({ bookId: extra.bookId ?? extra.book_id, uri: extra.uri })
  });

  // A registry built for the REST gateway has no MCP server behind it; the
  // template is only meaningful where a server exists to announce it.
  if (registry.server && typeof registry.server.registerResource === 'function') {
    const template = new ResourceTemplate('flipbook://pdf/{bookId}/metadata', { list: undefined });
    registry.server.registerResource(
      'pdf-metadata',
      template,
      {
        title: 'PDF metadata',
        description: 'Metadata and text availability for one book, by id.',
        mimeType: 'application/json'
      },
      async (uri, variables) => pdfMetadata({ bookId: variables && variables.bookId, uri: uri.href })
    );
  }
}

function miniBook(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    title: row.title,
    author: row.author || null,
    pageCount: row.page_count == null ? null : Number(row.page_count),
    lastPage: row.last_page == null ? null : Number(row.last_page),
    lastOpenedAt: row.last_opened_at || null
  };
}

module.exports = { registerResources, clampLimit };
