/**
 * main/mcp/tools/system.js
 *
 * Health, inventory and recovery. These tools answer "what state is this app in",
 * "what does it have on disk", and "undo what the last agent did" — all from
 * measurements the app already takes, never from a rendered screen.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { z } = require('zod');

const { CAPABILITIES } = require('../permissions');
const { McpError, CODES, notFound, invalid } = require('../errors');
const { clampLimit, paginate } = require('../envelope');

function registerSystemTools(registry, ctx) {
  const { store, userData } = ctx.services;
  const startedAt = Date.now();

  registry.tool({
    name: 'get_app_status',
    title: 'Get app status',
    description:
      'Version, platform, uptime, permissions in force, which optional services started, and library totals. The first call an agent should make.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {},
    handler: async () => {
      const config = ctx.config.get();
      const totals = store.totals ? store.totals() : { books: 0, bytes: 0, pages: 0 };
      const services = ctx.services;
      const availability = {
        library: Boolean(services.store),
        courses: Boolean(services.learn),
        journals: Boolean(services.journal),
        text: Boolean(services.text),
        reading: Boolean(services.reading),
        discovery: Boolean(services.discovery),
        arxiv: Boolean(services.research),
        annas: Boolean(services.acquisition),
        finder: Boolean(services.finder),
        cloud: Boolean(services.cloud),
        intelligence: Boolean(services.intelligence),
        explorer: Boolean(services.explorer)
      };
      return {
        app: {
          name: 'FlipBook',
          version: services.version || null,
          electron: services.versions ? services.versions.electron : null,
          node: services.versions ? services.versions.node : null,
          platform: process.platform,
          arch: process.arch,
          packaged: Boolean(services.packaged)
        },
        mcp: {
          serverVersion: services.mcpServerVersion || null,
          transport: {
            http: ctx.transportInfo ? ctx.transportInfo() : null
          },
          permissions: {
            mode: config.permissions.mode,
            granted: [...ctx.permissions.granted()].sort(),
            destructiveToolsNeedConfirmation: true
          },
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
          // A resource is anything declared with a URI. Keying off the name
          // prefix counted all nine resources as tools, because `list()` hands
          // back bare names.
          toolsRegistered: ctx.registry ? ctx.registry.list().filter((entry) => !entry.uri).length : null,
          resourcesRegistered: ctx.registry ? ctx.registry.list().filter((entry) => Boolean(entry.uri)).length : null
        },
        library: {
          books: Number(totals.books) || 0,
          pages: Number(totals.pages) || 0,
          bytes: Number(totals.bytes) || 0,
          folders: (store.listFoldersWithCounts ? store.listFoldersWithCounts() : []).length,
          tags: (store.listAllTags ? store.listAllTags() : []).length,
          categories: (store.listCategories ? store.listCategories() : []).length
        },
        courses: services.learn ? { total: (services.learn.store.listCourses() || []).length } : { available: false },
        journals: services.journal ? services.journal.stats() : { available: false },
        services: availability,
        paths: {
          userData,
          booksDir: services.booksDir || null
        },
        operationLog: ctx.oplog.summary()
      };
    }
  });

  registry.tool({
    name: 'get_database_status',
    title: 'Get database status',
    description:
      'SQLite health for the library: file size, journal mode, integrity check, row counts per table and search-index coverage. Read-only.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: { integrity: z.boolean().optional().describe('Run PRAGMA quick_check (default true).') },
    handler: async (args) => {
      const db = store.getDb();
      const file = ctx.services.databasePath || null;
      const out = {
        path: file,
        exists: Boolean(file && fs.existsSync(file)),
        bytes: file && fs.existsSync(file) ? fs.statSync(file).size : null,
        walBytes: file && fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : null,
        journalMode: safeGet(db, 'PRAGMA journal_mode'),
        pageSize: safeGet(db, 'PRAGMA page_size'),
        pageCount: safeGet(db, 'PRAGMA page_count'),
        foreignKeys: safeGet(db, 'PRAGMA foreign_keys'),
        integrity: null,
        tables: {},
        searchIndex: null
      };
      if (args.integrity !== false) {
        try {
          const row = db.prepare('PRAGMA quick_check').get();
          out.integrity = row ? Object.values(row)[0] : 'unknown';
        } catch (err) {
          out.integrity = `unavailable: ${err.message}`;
        }
      }
      const tables = [
        'books',
        'folders',
        'tags',
        'book_tags',
        'bookmarks',
        'notes',
        'annotations',
        'reading_history',
        'categories',
        'book_categories',
        'learn_courses',
        'learn_course_books',
        'mcp_operation_log'
      ];
      for (const table of tables) {
        try {
          const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
          out.tables[table] = Number(row && row.n) || 0;
        } catch (_) {
          out.tables[table] = null;
        }
      }
      if (store.getSearchIndexStatus) {
        try {
          out.searchIndex = {
            pending: (store.listPendingIndexBooks ? store.listPendingIndexBooks(1000) : []).length,
            totalBooks: out.tables.books
          };
        } catch (_) {
          out.searchIndex = null;
        }
      }
      return out;
    }
  });

  registry.tool({
    name: 'get_sync_status',
    title: 'Get sync status',
    description: 'Cloud account and sync state, plus offline-copy coverage for books that stream from a link.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {},
    handler: async () => {
      const cloud = ctx.services.cloud;
      const db = store.getDb();
      let offline = { available: false };
      try {
        const row = db
          .prepare("SELECT COUNT(*) AS n, IFNULL(SUM(offline_copy_bytes), 0) AS bytes FROM books WHERE offline_state != 'none'")
          .get();
        offline = { available: true, copies: Number(row && row.n) || 0, bytes: Number(row && row.bytes) || 0 };
      } catch (_) {
        offline = { available: false };
      }
      let remote = null;
      try {
        const row = db.prepare("SELECT COUNT(*) AS n FROM books WHERE remote_url IS NOT NULL").get();
        remote = { linkedBooks: Number(row && row.n) || 0 };
      } catch (_) {
        remote = null;
      }
      if (!cloud) {
        return {
          cloud: { available: false, reason: 'No cloud service is running in this process.' },
          offline,
          remote
        };
      }
      const status = typeof cloud.status === 'function' ? await cloud.status() : null;
      let sync = null;
      try {
        sync = typeof cloud.syncStatus === 'function' ? cloud.syncStatus() : null;
      } catch (err) {
        sync = { error: err.message };
      }
      return { cloud: { available: true, status }, sync, offline, remote };
    }
  });

  registry.tool({
    name: 'get_storage_usage',
    title: 'Get storage usage',
    description: 'Disk used by the library, caches, journals and offline copies, plus free space on the volume.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: { deep: z.boolean().optional().describe('Walk every cache directory instead of sampling the top level.') },
    handler: async (args) => {
      const diagnostics = ctx.services.diagnostics;
      const totals = store.totals ? store.totals() : { books: 0, bytes: 0, pages: 0 };
      const out = {
        library: { books: Number(totals.books) || 0, bytes: Number(totals.bytes) || 0 },
        directories: {},
        disk: null,
        diagnostics: null
      };
      const dirs = {
        userData,
        books: ctx.services.booksDir || null,
        journals: path.join(userData, 'journals'),
        thumbnails: path.join(userData, 'thumbnails'),
        offline: path.join(userData, 'offline'),
        mcp: path.join(userData, 'mcp')
      };
      for (const [key, dir] of Object.entries(dirs)) {
        if (!dir) continue;
        out.directories[key] = dirUsage(dir, { deep: Boolean(args.deep) });
      }
      if (diagnostics) {
        try {
          const sample = await diagnostics.sample({ includeStorage: true, deepScan: Boolean(args.deep) });
          out.diagnostics = { measuredAt: sample.measuredAt, storage: sample.storage || null, system: sample.system || null };
          out.disk = sample.storage && sample.storage.diskBytes ? { totalBytes: sample.storage.diskBytes, freeBytes: sample.storage.freeBytes } : null;
        } catch (err) {
          out.diagnostics = { available: false, reason: err.message };
        }
      }
      return out;
    }
  });

  registry.tool({
    name: 'export_library',
    title: 'Export the library',
    description:
      'Write a complete, machine-readable snapshot of the library (books, folders, tags, categories, bookmarks, notes, reading history) to a JSON file inside the app’s export directory.',
    capability: CAPABILITIES.SYSTEM_EXPORT,
    inputSchema: {
      scope: z.enum(['all', 'metadata']).optional().describe('metadata omits reading history and notes.'),
      filename: z
        .string()
        .max(120)
        .regex(/^[A-Za-z0-9._-]+$/, 'filename may only contain letters, digits, dot, dash and underscore')
        .optional()
    },
    handler: async (args) => {
      const data = store.exportAllData();
      const scope = args.scope || 'all';
      const payload = scope === 'metadata'
        ? { ...data, readingHistory: [], notes: [], annotations: [] }
        : data;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const requested = args.filename ? String(args.filename).replace(/\.json$/i, '') : `library-${stamp}`;
      const name = `${requested}.json`;
      const candidates = [...ctx.config.get().roots.exportRoots, path.join(userData, 'mcp', 'exports')];
      const dir = candidates[0];
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      const text = JSON.stringify({ exportedAt: new Date().toISOString(), scope, data: payload }, null, 2);
      fs.writeFileSync(file, text, 'utf8');
      return {
        file,
        scope,
        bytes: Buffer.byteLength(text, 'utf8'),
        sha256: crypto.createHash('sha256').update(text).digest('hex'),
        counts: Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, Array.isArray(value) ? value.length : null]))
      };
    }
  });

  registry.tool({
    name: 'get_operation_logs',
    title: 'Get operation logs',
    description: 'The audit trail of every MCP call: what ran, with which arguments, whether it succeeded, and whether it can be rolled back.',
    capability: CAPABILITIES.SYSTEM_READ,
    idempotent: true,
    inputSchema: {
      tool: z.string().max(80).optional(),
      status: z.enum(['ok', 'error', 'running', 'rolled-back']).optional(),
      only_failed: z.boolean().optional(),
      limit: z.coerce.number().int().min(1).optional(),
      offset: z.coerce.number().int().min(0).optional(),
      cursor: z.string().optional()
    },
    handler: async (args) => {
      const limit = clampLimit(args.limit, { fallback: 50, max: 200 });
      const offset = args.offset || 0;
      const result = ctx.oplog.list({
        limit,
        offset,
        tool: args.tool || null,
        status: args.status || null,
        ok: args.only_failed ? false : null
      });
      const page = paginate(result.rows, { limit, offset, cursor: args.cursor, total: result.total });
      return { operations: page.items, page: page.page, summary: ctx.oplog.summary() };
    }
  });

}

function safeGet(db, pragma) {
  try {
    const row = db.prepare(pragma).get();
    return row ? Object.values(row)[0] : null;
  } catch (_) {
    return null;
  }
}

function dirUsage(dir, { deep = false } = {}) {
  const out = { path: dir, exists: false, bytes: 0, files: 0, truncated: false };
  try {
    const stat = fs.statSync(dir);
    if (!stat.isDirectory()) {
      out.exists = true;
      out.bytes = stat.size;
      out.files = 1;
      return out;
    }
    out.exists = true;
  } catch (_) {
    return out;
  }
  const budget = deep ? 200000 : 5000;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      try {
        out.bytes += fs.statSync(full).size;
        out.files += 1;
      } catch (_) {
        /* a file that vanished mid-walk is not a measurement */
      }
      if (out.files > budget) {
        out.truncated = true;
        return out;
      }
    }
  }
  return out;
}

module.exports = { registerSystemTools };
