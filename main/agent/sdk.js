/**
 * main/agent/sdk.js
 *
 * The typed client an agent host embeds instead of hand-rolling HTTP.
 *
 *   const { createFlipbookClient } = require('flipbook/main/agent/sdk');
 *   const flipbook = createFlipbookClient({ url, token });
 *   const hits = await flipbook.search('surface tension', { fileTypes: ['pdf'] });
 *   await flipbook.moveBook(hits.items[0].id, 12);
 *
 * Every method is a thin, named wrapper over `call(name, args)`, and `call` is
 * the same registry entry MCP and REST invoke — so a convenience method can
 * never do something the operation would not do.
 *
 * Three properties matter more than the method list:
 *
 *   • results are unwrapped ({ ok, data, meta } in, `data` out) and failures
 *     throw a FlipbookError carrying `code`, `details` and `hint`;
 *   • a preflight (`status()`) exposes the permission mode, so an agent can read
 *     what it may do before it tries;
 *   • nothing here holds a connection open: long work returns a task id.
 */

'use strict';

const { createHttpClient, CliError } = require('../cli/client');

class FlipbookError extends Error {
  constructor({ code, message, hint = null, details = null, retryable = false }) {
    super(message);
    this.name = 'FlipbookError';
    this.code = code || 'INTERNAL';
    this.hint = hint;
    this.details = details;
    this.retryable = Boolean(retryable);
  }
}

const RETRYABLE = new Set(['UNAVAILABLE', 'TIMEOUT', 'LIMIT_EXCEEDED']);

function wrap(err) {
  if (err instanceof FlipbookError) return err;
  if (err instanceof CliError) {
    return new FlipbookError({ code: err.code, message: err.message, hint: err.hint, details: err.details, retryable: RETRYABLE.has(err.code) });
  }
  return new FlipbookError({ code: 'INTERNAL', message: (err && err.message) || String(err), details: null });
}

/**
 * @param {object} options
 * @param {string} options.url         the MCP URL, e.g. http://127.0.0.1:7333/mcp
 * @param {string} options.token       installation token, or a session token
 * @param {number} [options.timeoutMs]
 */
function createFlipbookClient({ url, token, timeoutMs = 120000 } = {}) {
  if (!url) throw new FlipbookError({ code: 'INVALID_ARGUMENT', message: 'createFlipbookClient needs a url.' });
  if (!token) throw new FlipbookError({ code: 'INVALID_ARGUMENT', message: 'createFlipbookClient needs a token. Read it from ~/.flipbook/mcp.json.' });

  const http = createHttpClient({ url, token, timeoutMs });

  /** Call any operation. */
  async function call(name, args = {}) {
    try {
      return await http.call(name, args);
    } catch (err) {
      throw wrap(err);
    }
  }

  const api = {
    FlipbookError,
    call,

    // ------------------------------------------------------------- discovery --
    // The catalog is a transport-level read, not an operation: it must not
    // appear in the audit log or cost an operation id.
    async tools() {
      try {
        return await http.tools();
      } catch (err) {
        throw wrap(err);
      }
    },
    async resources() {
      try {
        return await http.resources();
      } catch (err) {
        throw wrap(err);
      }
    },
    async status() {
      try {
        return await http.status();
      } catch (err) {
        throw wrap(err);
      }
    },
    async health() {
      try {
        return await http.health();
      } catch (err) {
        throw wrap(err);
      }
    },
    async can(capability) {
      const status = await api.status();
      const granted = (status.permissions && status.permissions.granted) || [];
      return { capability, allowed: granted.includes(capability), mode: status.permissions && status.permissions.mode };
    },

    // ---------------------------------------------------------------- search --
    search(query, options = {}) {
      const filters = {};
      if (options.fileTypes) filters.file_types = options.fileTypes;
      if (options.folderIds) filters.folder_ids = options.folderIds;
      if (options.courseIds) filters.course_ids = options.courseIds;
      if (options.tags) filters.tags = options.tags;
      if (options.author) filters.author = options.author;
      if (options.favorites) filters.favorites = true;
      if (options.created) filters.created = options.created;
      if (options.modified) filters.modified = options.modified;
      return call('query_library', {
        query: query || '',
        filters,
        sources: options.sources,
        mode: options.mode || 'auto',
        sort: options.sort || 'relevance',
        order: options.order || 'desc',
        limit: options.limit || 25,
        offset: options.offset || 0,
        include_page_text: options.includePageText !== false
      });
    },
    facets: () => call('list_query_facets', {}),
    explain: (query, filters = {}) => call('explain_query', { query, filters }),
    pageText: (bookId, page) => call('extract_pdf_text', { book_id: bookId, pages: [page] }),

    // --------------------------------------------------------------- library --
    listBooks: (options = {}) => call('list_books', { folder_id: options.folderId, sort: options.sort, order: options.order, limit: options.limit || 50, offset: options.offset || 0 }),
    getBook: (bookId) => call('get_book_details', { book_id: bookId }),
    createFolder: (name, options = {}) => call('create_folder', { name, parent_id: options.parentId }),
    moveBook: (bookId, folderId) => call('move_book', { book_id: bookId, folder_id: folderId }),
    renameBook: (bookId, title) => call('rename_book', { book_id: bookId, title }),
    deleteBook: (bookId, confirmationToken) => call('delete_book', { book_id: bookId, confirm_token: confirmationToken }),
    organize: (options = {}) => call('organize_library', options),

    // ------------------------------------------------------------ filesystem --
    roots: () => call('list_allowed_roots', {}),
    listFiles: (directory, options = {}) => call('list_files', { directory, depth: options.depth, limit: options.limit }),
    statFile: (path) => call('stat_file', { path }),
    hashFile: (path) => call('hash_file', { path }),
    importFile: (path, options = {}) => call('import_file', { path, folder_id: options.folderId, title: options.title, author: options.author }),
    exportBook: (bookId, destination) => call('export_book_file', { book_id: bookId, destination }),
    duplicates: (options = {}) => call('find_duplicates', options),

    // ----------------------------------------------------- courses/journals --
    listCourses: (options = {}) => call('list_courses', { limit: options.limit || 50 }),
    getCourse: (courseId) => call('get_course_details', { course_id: courseId }),
    createCourse: (options) => call('create_course', options),
    listJournals: (options = {}) => call('list_journals', { limit: options.limit || 25, offset: options.offset || 0 }),
    searchJournals: (query, options = {}) => call('search_journals', { query, limit: options.limit || 25 }),
    createJournal: (options) => call('create_journal', options),

    // ------------------------------------------------------------ discovery ---
    searchPapers: (query, options = {}) => call('search_papers', { query, limit: options.limit || 10, source: options.source }),
    getPaper: (paperId) => call('get_paper_details', { paper_id: paperId }),
    downloadPaper: (paperId) => call('download_paper', { paper_id: paperId }),

    // ------------------------------------------------------------------ pdf --
    pdfMetadata: (bookId) => call('get_pdf_metadata', { book_id: bookId }),
    pdfPages: (bookId, options = {}) => call('get_pdf_pages', { book_id: bookId, from_page: options.from, to_page: options.to, limit: options.limit }),
    pdfText: (bookId, pages) => call('extract_pdf_text', { book_id: bookId, pages }),
    searchPdf: (bookId, query, options = {}) => call('search_pdf', { book_id: bookId, query, limit: options.limit || 20 }),
    annotate: (bookId, annotation) => call('add_annotation', { book_id: bookId, ...annotation }),

    // ----------------------------------------------------------------- work --
    tasks: (options = {}) => call('list_tasks', options),
    task: (taskId) => call('get_task', { task_id: taskId }),
    waitForTask: (taskId, timeoutMs = 30000) => call('wait_for_task', { task_id: taskId, timeout_ms: timeoutMs }),
    cancelTask: (taskId, confirmationToken) => call('cancel_task', { task_id: taskId, confirm_token: confirmationToken }),
    indexLibrary: (options = {}) => call('index_library', { limit: options.limit, max_pages_per_book: options.maxPagesPerBook, metadata_only: options.metadataOnly }),
    indexStatus: (bookId) => call('get_index_status', bookId ? { book_id: bookId } : {}),

    // --------------------------------------------------------------- events --
    events: (options = {}) => call('list_events', { since: options.since || 0, limit: options.limit || 200, types: options.types }),
    streamInfo: () => call('get_event_stream_info', {}),
    async waitForEvent(type, options = {}) {
      try {
        return await http.call('__events__', {}).catch(() => null);
      } catch (_) {
        return null;
      }
    },
    /** Server-sent events, resuming from `since`. Returns { stop, pump }. */
    async followEvents(options = {}, onEvent = () => {}) {
      try {
        return await http.follow({ since: options.since || 0, types: options.types || null }, onEvent);
      } catch (err) {
        throw wrap(err);
      }
    },

    // ------------------------------------------------------------- sessions --
    createSession: (options) => call('create_session', options),
    getSession: (sessionId) => call('get_session', { session_id: sessionId }),
    listSessions: () => call('list_sessions', {}),
    updateSession: (sessionId, patch) => call('update_session', { session_id: sessionId, ...patch }),
    revokeSession: (sessionId, confirmationToken) => call('revoke_session', { session_id: sessionId, confirm_token: confirmationToken }),

    // ----------------------------------------------------------- operations --
    operations: (options = {}) => http.operations({ limit: options.limit || 50, offset: options.offset || 0, tool: options.tool, status: options.status }).catch((err) => {
      throw wrap(err);
    }),
    operation: (operationId) => call('get_operation', { operation_id: operationId }),
    undo: (operationId, confirmationToken) => call('undo_operation', { operation_id: operationId, confirm_token: confirmationToken }),
    preview: (operation, args = {}) => call('preview_operation', { operation, arguments: args }),
    batch: (steps, options = {}) => call('run_batch', { steps, stop_on_error: options.stopOnError !== false, dry_run: options.dryRun === true }),
    log: (options = {}) => call('get_operation_logs', options)
  };

  // `tools()` is the one method that cannot be expressed as a tool call: the
  // catalog comes from the transport, not from an operation.
  api.tools = async () => {
    try {
      return await http.tools();
    } catch (err) {
      throw wrap(err);
    }
  };

  // `waitForEvent` uses the operation rather than a special transport call, so
  // it is subject to the same permission check as everything else.
  api.waitForEvent = async (type, options = {}) => {
    const result = await call('wait_for_event', { type, timeout_ms: options.timeoutMs || 30000, task_id: options.taskId, session_id: options.sessionId });
    return result && result.found ? result.event : null;
  };

  return api;
}

/**
 * A client bound to a headless library in this process.
 *
 * Only useful where the app's native modules load (Electron's node), which is
 * exactly what the CLI's `--local` mode and the test suite use.
 */
function createLocalFlipbookClient({ userData = null, mode = 'full', log = () => {} } = {}) {
  const { createLocalClient } = require('../cli/client');
  const local = createLocalClient({ userData, mode, log });
  const call = async (name, args = {}) => {
    try {
      return await local.call(name, args);
    } catch (err) {
      throw wrap(err);
    }
  };
  return {
    FlipbookError,
    kind: 'local',
    userData: local.userData,
    close: () => local.close(),
    call,
    tools: () => local.tools(),
    resources: () => local.resources(),
    status: () => local.status(),
    health: () => local.health(),
    search: (query, options = {}) => call('query_library', { query: query || '', limit: options.limit || 25, filters: options.filters || {} }),
    getBook: (bookId) => call('get_book_details', { book_id: bookId }),
    importFile: (path, options = {}) => call('import_file', { path, folder_id: options.folderId }),
    indexLibrary: (options = {}) => call('index_library', options),
    operations: (options = {}) => local.operations(options)
  };
}

module.exports = { createFlipbookClient, createLocalFlipbookClient, FlipbookError };
