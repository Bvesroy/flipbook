/**
 * main/cli/index.js
 *
 * The `flipbook` command.
 *
 * One process, one flag grammar, one output contract:
 *
 *   flipbook [global flags] <command> [subcommand] [arguments] [flags]
 *
 * Global flags: --json, --local, --url, --token, --user-data, --mode, --no-color, --quiet, --help, --version
 *
 * Exit codes are stable, because a shell script is the second most common client
 * after an agent:
 *
 *   0  success
 *   1  internal error
 *   2  bad usage (unknown command, bad flag, unparsable --args)
 *   3  not found (no such book, folder, operation, task)
 *   4  permission denied (capability, path, or missing token)
 *   5  conflict (stale revision, duplicate, already undone)
 *   6  confirmation required (re-run with --confirm <token>)
 *   7  unavailable (service down, transport unreachable)
 *   8  timeout
 *   9  limit exceeded (batch too large, rate limited)
 *
 * Commands never re-implement an operation: they name one from the gateway
 * registry and print the answer. `flipbook op <name>` is the escape hatch that
 * proves it: every tool is reachable with no command-specific code.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { openClient, CliError, candidateConnectionFiles } = require('./client');
const { renderData, prettyJson, COLORS } = require('./output');

const VERSION = require('../../package.json').version;

const EXIT_CODES = {
  OK: 0,
  INTERNAL: 1,
  INVALID_ARGUMENT: 2,
  NOT_FOUND: 3,
  PERMISSION_DENIED: 4,
  PATH_NOT_ALLOWED: 4,
  UNAUTHORIZED: 4,
  CONFLICT: 5,
  CONFIRMATION_REQUIRED: 6,
  CONFIRMATION_INVALID: 6,
  UNAVAILABLE: 7,
  TIMEOUT: 8,
  LIMIT_EXCEEDED: 9
};

const USAGE = `flipbook ${VERSION} — drive a FlipBook library from a terminal or an agent

USAGE
  flipbook [global flags] <command> [subcommand] [arguments] [flags]

GLOBAL FLAGS
  --json                print the raw { ok, data, meta } envelope
  --local               work on this machine's library without the app running
  --mode <mode>         permission mode for --local: read-only | read-write | full
  --url <url>           MCP URL of a running instance (default: discovered)
  --token <token>       bearer token (default: discovered)
  --user-data <dir>     library directory to read for --local or discovery
  --confirm <token>     confirmation token for a destructive command
  --quiet               suppress progress and hints
  --no-color            plain text
  --help, -h            this text, or a command's help
  --version, -V         print the version

READING
  status                permission mode, library totals, task and event counters
  doctor                check the connection, token, permissions and allowed roots
  tools [pattern]       the operation catalog
  resources             the resource catalog
  help <tool>           argument-level help for one operation
  search <words…>       search documents, journals and papers
  explain <words…>      how a query will be compiled, without running it

LIBRARY
  books list            list books                  --folder --sort --limit --offset
  books get <id>        one book in full            --pages
  books import <path>   import a file               --folder
  books move <id>       move a book                 --folder
  books rename <id>     rename a book               --title
  books delete <id>     delete (confirmed, undoable) --confirm
  folders               folder tree with counts
  tags                  tags with counts

COURSES AND READING
  courses list          courses                     --limit
  courses get <id>      one course with its books
  journals list         journals                    --limit
  journals search <w…>  search journal entries
  pdf info <id>         page count, index state, text availability
  pdf pages <id>        page list                   --from --to
  pdf text <id>         page text                   --page | --from --to
  pdf search <id> <w…>  search inside one document
  annotate <id>         add a highlight or note     --page --text --note

DISCOVERY
  papers search <w…>    search arXiv/OpenAlex       --limit
  papers get <id>       paper details
  papers import <id>    import a paper into the library

WORK
  import <path>         shorthand for books import
  tasks list            background tasks            --status
  tasks get <id>        one task
  tasks wait <id>       block until it finishes     --timeout
  tasks cancel <id>     cancel it                   --confirm
  index                 rebuild the search index (returns a task id)

EVENTS AND AUDIT
  events                events after a sequence      --since --types --follow
  ops list              operation history            --tool --status
  ops get <id>          one operation with its inverse
  ops undo <id>         undo a reversible operation  --confirm

AGENTS AND BATCHES
  sessions list         agent sessions
  sessions create       open a session               --agent --profile
  sessions revoke <id>  revoke a session             --confirm
  batch <file|->        run a JSON array of steps

PROGRAMMATIC
  op <name> [--args '{…}']   call any operation directly; --args-file <path> also works

EXAMPLES
  flipbook status
  flipbook search "surface tension" --type pdf --limit 5
  flipbook books import ~/Papers/paper.pdf --folder 12
  flipbook search tension --json | jq '.data.items[].title'
  flipbook events --since 120 --follow
  flipbook op create_folder --args '{"name":"Physics"}'
  flipbook --local --mode read-write tasks list
`;

// ---------------------------------------------------------------- argument --
/**
 * A deliberately small parser: `--flag`, `--flag=value`, `--flag value`,
 * `--no-flag`, `-h`. Anything after `--` is positional even if it starts with a
 * dash, so a search for "--foo" is possible.
 */
/** Every flag any command reads. A name outside this set is a typo. */
const KNOWN_FLAGS = new Set([
  // globals
  'url', 'token', 'user-data', 'mode', 'confirm', 'json', 'local', 'help', 'version',
  'quiet', 'verbose', 'no-color', 'color', 'agent', 'label',
  // query and output
  'limit', 'offset', 'sort', 'order', 'page', 'pages', 'pattern', 'from', 'to', 'since',
  'status', 'type', 'types', 'sources', 'source', 'capability', 'follow', 'timeout', 'wait',
  // library and workspaces
  'folder', 'course', 'tag', 'author', 'title', 'file', 'text', 'note', 'profile', 'tool',
  'args', 'args-file', 'dry-run', 'stop-on-error', 'all', 'if-match', 'expected-revision'
]);

function parseArgv(argv, spec = {}) {
  const valueFlags = new Set(spec.value || []);
  const boolFlags = new Set(spec.bool || []);
  const flags = {};
  const positionals = [];
  const unknown = [];
  let literal = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (literal) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      literal = true;
      continue;
    }
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (token === '-V') {
      flags.version = true;
      continue;
    }
    if (token.startsWith('--no-') && !token.includes('=')) {
      flags[token.slice(5)] = false;
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
      if (!KNOWN_FLAGS.has(name) && !valueFlags.has(name) && !boolFlags.has(name)) unknown.push(name);
      if (eq !== -1) {
        flags[name] = token.slice(eq + 1);
        continue;
      }
      const wantsValue = valueFlags.has(name) || (!boolFlags.has(name) && i + 1 < argv.length && !argv[i + 1].startsWith('-'));
      if (wantsValue && i + 1 < argv.length) {
        flags[name] = argv[i + 1];
        i += 1;
        continue;
      }
      flags[name] = true;
      continue;
    }
    positionals.push(token);
  }
  return { flags, positionals, unknown };
}

function num(value, fallback = undefined) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(value) {
  return value === true || value === 'true' || value === '1' || value === 'yes';
}

function list(value) {
  if (value === undefined || value === true) return undefined;
  return String(value)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function parseJsonArg(raw, label) {
  if (raw === undefined) return {};
  if (raw === true) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    throw new Error('not an object');
  } catch (err) {
    throw new CliError('INVALID_ARGUMENT', `${label} must be a JSON object: ${err.message}`, { received: raw });
  }
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (_) {
    return '';
  }
}

// ------------------------------------------------------------------ output --
function emit(ctx, data, options = {}) {
  if (ctx.json) {
    process.stdout.write(`${JSON.stringify({ ok: true, data: data === undefined ? null : data, meta: options.meta || {} })}\n`);
    return;
  }
  process.stdout.write(renderData(data, options));
}

function emitError(ctx, error) {
  const code = error.code || 'INTERNAL';
  if (ctx.json) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        error: { code, message: error.message, hint: error.hint || null, retryable: ['UNAVAILABLE', 'TIMEOUT'].includes(code), details: error.details || null },
        meta: {}
      })}\n`
    );
    return;
  }
  process.stderr.write(`${COLORS.red(code)}  ${error.message}\n`);
  if (error.hint) process.stderr.write(`${COLORS.dim(error.hint)}\n`);
  if (error.details && ctx.verbose) process.stderr.write(`${COLORS.dim(JSON.stringify(error.details, null, 2))}\n`);
}

function hint(ctx, message) {
  if (!ctx.quiet) process.stderr.write(`${COLORS.dim(message)}\n`);
}

/**
 * Ask the server for a confirmation token.
 *
 * The token is minted by the same permission layer that guards every other
 * surface and is bound to the exact arguments, so the CLI does not invent one:
 * it makes the call without a token, and turns the refusal into a usable
 * instruction that names the real token.
 */
async function withConfirmation(client, ctx, tool, args, token, what) {
  if (token) return { ...args, confirm_token: token };
  try {
    await client.call(tool, args);
  } catch (err) {
    if (err.code === 'CONFIRMATION_REQUIRED') {
      const issued = (err.details && (err.details.confirmationToken || err.details.confirmToken)) || null;
      throw new CliError('CONFIRMATION_REQUIRED', `${what} needs confirmation.`, { confirmationToken: issued, expiresAt: err.details && err.details.expiresAt }, issued ? `Re-run with --confirm ${issued}` : err.hint);
    }
    throw err;
  }
  // The call succeeded without a token: nothing to confirm.
  return args;
}

// ---------------------------------------------------------------- commands --
/**
 * Each command receives { client, flags, args, ctx } and returns data to print.
 * Returning `{ __render: ..., __kind: ... }` is unnecessary: the renderer
 * recognises the common shapes.
 */
const COMMANDS = {
  // ------------------------------------------------------------- metadata --
  status: {
    summary: 'Permission mode, library totals and counters',
    flags: {},
    async run({ client }) {
      return client.call('get_app_status', {});
    }
  },

  tools: {
    summary: 'The operation catalog',
    flags: { value: ['pattern', 'capability', 'limit', 'offset'] },
    async run({ client, flags, args }) {
      const tools = await client.tools();
      const pattern = (flags.pattern || args[0] || '').toLowerCase();
      let filtered = tools;
      if (pattern) {
        filtered = filtered.filter(
          (tool) =>
            tool.name.toLowerCase().includes(pattern) ||
            String(tool.title || '').toLowerCase().includes(pattern) ||
            String(tool.description || '').toLowerCase().includes(pattern)
        );
      }
      if (flags.capability) filtered = filtered.filter((tool) => tool.capability === flags.capability);
      const sorted = filtered.sort((a, b) => a.name.localeCompare(b.name));
      const limit = num(flags.limit);
      const offset = num(flags.offset, 0) || 0;
      if (limit == null) return sorted;
      return sorted.slice(offset, offset + limit);
    }
  },

  resources: {
    summary: 'The resource catalog',
    flags: {},
    async run({ client }) {
      return client.resources();
    }
  },

  help: {
    summary: 'Argument-level help for one operation',
    flags: {},
    async run({ client, args }) {
      const name = args[0];
      if (!name) return { commands: Object.entries(COMMANDS).map(([key, command]) => ({ command: key, summary: command.summary })) };
      const tools = await client.tools();
      const tool = tools.find((entry) => entry.name === name);
      if (!tool) throw new CliError('NOT_FOUND', `No operation named ${name}.`, null, 'Run `flipbook tools` to see them all.');
      return tool;
    }
  },

  doctor: {
    summary: 'Check the connection, token, permissions and allowed roots',
    flags: {},
    async run({ client, ctx }) {
      const out = { client: client.kind, ok: true, checks: [] };
      const record = (name, ok, detail) => {
        out.checks.push({ name, ok, detail });
        if (!ok) out.ok = false;
      };
      try {
        const health = await client.health();
        record('connection', true, client.kind === 'local' ? `local library at ${client.userData}` : `${client.rest} (tools: ${health.tools})`);
      } catch (err) {
        record('connection', false, err.message);
        return out;
      }
      try {
        const status = await client.status();
        const mode = (status.permissions && status.permissions.mode) || status.mode;
        record('permissions', true, `mode ${mode} · ${(status.permissions && status.permissions.granted ? status.permissions.granted.length : 0)} capabilities`);
        record('library', Boolean(status.library), status.library ? `${status.library.books} books, ${status.library.pages} pages` : 'no library yet');
        record('services', true, Object.entries(status.services || {}).map(([key, on]) => `${key}:${on ? 'on' : 'off'}`).join(' '));
      } catch (err) {
        record('status', false, err.message);
      }
      try {
        const roots = await client.call('list_allowed_roots', {});
        record('filesystem', roots.roots.length > 0, roots.roots.map((root) => `${root.path}${root.writable ? '' : ' (read-only)'}`).join(', '));
      } catch (err) {
        record('filesystem', false, err.message);
      }
      if (client.kind !== 'local') {
        const files = candidateConnectionFiles({});
        record('discovery', true, `${files.filter((file) => fs.existsSync(file)).length} connection file(s) found`);
      }
      return out;
    }
  },

  // ---------------------------------------------------------------- search --
  search: {
    summary: 'Search documents, journals and papers',
    flags: { value: ['limit', 'offset', 'type', 'folder', 'course', 'tag', 'sort', 'order', 'sources', 'mode', 'author', 'from', 'to'] },
    async run({ client, flags, args }) {
      const filters = {};
      if (flags.type) filters.file_types = list(flags.type);
      if (flags.folder) filters.folder_ids = list(flags.folder).map(Number);
      if (flags.course) filters.course_ids = list(flags.course).map(Number);
      if (flags.tag) filters.tags = list(flags.tag);
      if (flags.author) filters.author = String(flags.author);
      if (flags.from || flags.to) filters.modified = { from: flags.from, to: flags.to };
      return client.call('query_library', {
        query: args.join(' '),
        filters,
        sources: list(flags.sources),
        mode: flags.mode || 'auto',
        sort: flags.sort || 'relevance',
        order: flags.order || 'desc',
        limit: num(flags.limit, 25),
        offset: num(flags.offset, 0)
      });
    }
  },

  explain: {
    summary: 'How a query will be compiled, without running it',
    flags: { value: ['type', 'folder', 'tag'] },
    async run({ client, flags, args }) {
      const filters = {};
      if (flags.type) filters.file_types = list(flags.type);
      if (flags.folder) filters.folder_ids = list(flags.folder).map(Number);
      if (flags.tag) filters.tags = list(flags.tag);
      return client.call('explain_query', { query: args.join(' '), filters });
    }
  },

  facets: {
    summary: 'Folders, tags, courses and formats you can filter on',
    flags: {},
    async run({ client }) {
      return client.call('list_query_facets', {});
    }
  },

  // --------------------------------------------------------------- library --
  books: {
    summary: 'List, inspect, import, move, rename or delete books',
    flags: { value: ['folder', 'sort', 'order', 'limit', 'offset', 'title', 'author', 'confirm'] },
    async run({ client, flags, args, ctx }) {
      const sub = args[0] || 'list';
      const id = num(args[1]);
      if (sub === 'list') {
        return client.call('list_books', {
          folder_id: num(flags.folder),
          sort: flags.sort || 'created_at',
          order: flags.order || 'desc',
          limit: num(flags.limit, 50),
          offset: num(flags.offset, 0)
        });
      }
      if (sub === 'get') {
        if (!id) throw new CliError('INVALID_ARGUMENT', 'Which book? Pass an id: flipbook books get <id>.');
        return client.call('get_book_details', { book_id: id });
      }
      if (sub === 'import') {
        const target = args[1];
        if (!target) throw new CliError('INVALID_ARGUMENT', 'Which file? Pass a path: flipbook books import <path>.');
        return client.call('import_file', { path: path.resolve(target), folder_id: num(flags.folder), title: flags.title || undefined, author: flags.author || undefined });
      }
      if (sub === 'move') {
        if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook books move <id> --folder <folderId>');
        const folderId = num(flags.folder);
        if (folderId === undefined) throw new CliError('INVALID_ARGUMENT', 'Pass --folder <folderId> (use 0 for no folder).');
        // 0 means "no folder", which the operation spells null.
        return client.call('move_book', { book_id: id, folder_id: folderId === 0 ? null : folderId });
      }
      if (sub === 'rename') {
        if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook books rename <id> --title "New title"');
        if (!flags.title) throw new CliError('INVALID_ARGUMENT', 'Pass --title.');
        return client.call('rename_book', { book_id: id, title: flags.title });
      }
      if (sub === 'delete') {
        if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook books delete <id> --confirm <token>');
        return client.call('delete_book', await withConfirmation(client, ctx, 'delete_book', { book_id: id }, flags.confirm, `Deleting book ${id}`));
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: books ${sub}.`, null, 'Try list, get, import, move, rename, delete.');
    }
  },

  import: {
    summary: 'Import a file into the library',
    flags: { value: ['folder', 'title', 'author'] },
    async run({ client, flags, args }) {
      const target = args[0];
      if (!target) throw new CliError('INVALID_ARGUMENT', 'Pass a path: flipbook import <path>.');
      return client.call('import_file', { path: path.resolve(target), folder_id: num(flags.folder), title: flags.title || undefined, author: flags.author || undefined });
    }
  },

  folders: {
    summary: 'Folder tree with book counts',
    flags: {},
    async run({ client }) {
      const facets = await client.call('list_query_facets', {});
      return { facets: { folders: facets.facets.folders } };
    }
  },

  tags: {
    summary: 'Tags with counts',
    flags: {},
    async run({ client }) {
      const facets = await client.call('list_query_facets', {});
      return { facets: { tags: facets.facets.tags } };
    }
  },

  // -------------------------------------------------------------- courses --
  courses: {
    summary: 'List courses or show one course with its books',
    flags: { value: ['limit'] },
    async run({ client, args, flags }) {
      const sub = args[0] || 'list';
      if (sub === 'list') return client.call('list_courses', { limit: num(flags.limit, 50) });
      if (sub === 'get') {
        const id = num(args[1]);
        if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook courses get <id>');
        return client.call('get_course_details', { course_id: id }).catch(async () => {
          const list = await client.call('list_courses', { limit: 500 });
          const found = (list.courses || []).find((course) => Number(course.id) === id);
          if (!found) throw new CliError('NOT_FOUND', `No course with id ${id}.`);
          return found;
        });
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: courses ${sub}.`);
    }
  },

  // ------------------------------------------------------------- journals --
  journals: {
    summary: 'List journal entries or search them',
    flags: { value: ['limit', 'offset'] },
    async run({ client, args, flags }) {
      const sub = args[0] || 'list';
      if (sub === 'list') return client.call('list_journals', { limit: num(flags.limit, 25), offset: num(flags.offset, 0) });
      if (sub === 'search') {
        const query = args.slice(1).join(' ');
        if (!query) throw new CliError('INVALID_ARGUMENT', 'flipbook journals search <words…>');
        return client.call('search_journals', { query, limit: num(flags.limit, 25) });
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: journals ${sub}.`);
    }
  },

  // ------------------------------------------------------------------ pdf --
  pdf: {
    summary: 'Inspect one document: metadata, pages, text, in-document search',
    flags: { value: ['page', 'from', 'to', 'limit'] },
    async run({ client, args, flags }) {
      const sub = args[0];
      const id = num(args[1]);
      if (!sub || !id) throw new CliError('INVALID_ARGUMENT', 'flipbook pdf <info|pages|text|search> <bookId>');
      if (sub === 'info') return client.call('get_pdf_metadata', { book_id: id });
      if (sub === 'pages') return client.call('get_pdf_pages', { book_id: id, from_page: num(flags.from), to_page: num(flags.to), limit: num(flags.limit, 50) });
      if (sub === 'text') {
        if (flags.page) return client.call('extract_pdf_text', { book_id: id, pages: [num(flags.page)] });
        if (flags.from || flags.to) {
          const from = num(flags.from, 1);
          const to = num(flags.to, from);
          const pages = [];
          for (let page = from; page <= to; page += 1) pages.push(page);
          return client.call('extract_pdf_text', { book_id: id, pages });
        }
        return client.call('extract_pdf_text', { book_id: id, pages: [1] });
      }
      if (sub === 'search') {
        const query = args.slice(2).join(' ');
        if (!query) throw new CliError('INVALID_ARGUMENT', 'flipbook pdf search <bookId> <words…>');
        return client.call('search_pdf', { book_id: id, query, limit: num(flags.limit, 20) });
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: pdf ${sub}.`);
    }
  },

  annotate: {
    summary: 'Add a highlight or note to a page',
    flags: { value: ['page', 'text', 'note', 'color'] },
    async run({ client, args, flags }) {
      const id = num(args[0]);
      if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook annotate <bookId> --page <n> --text "…"');
      if (!flags.page) throw new CliError('INVALID_ARGUMENT', 'Pass --page.');
      return client.call('add_annotation', {
        book_id: id,
        page: num(flags.page),
        text: flags.text || undefined,
        note: flags.note || undefined,
        color: flags.color || undefined
      });
    }
  },

  // ------------------------------------------------------------ discovery --
  papers: {
    summary: 'Search, inspect or import research papers',
    flags: { value: ['limit', 'source'] },
    async run({ client, args, flags }) {
      const sub = args[0];
      if (sub === 'search') {
        const query = args.slice(1).join(' ');
        if (!query) throw new CliError('INVALID_ARGUMENT', 'flipbook papers search <words…>');
        return client.call('search_papers', { query, limit: num(flags.limit, 10), source: flags.source || undefined });
      }
      if (sub === 'get') {
        const id = args[1];
        if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook papers get <paperId>');
        return client.call('get_paper_details', { paper_id: id });
      }
      if (sub === 'import') {
        const id = args[1];
        if (!id) throw new CliError('INVALID_ARGUMENT', 'flipbook papers import <paperId>');
        return client.call('import_paper', { paper_id: id });
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: papers ${sub}.`, null, 'Try search, get, import.');
    }
  },

  // ----------------------------------------------------------------- work --
  tasks: {
    summary: 'List, inspect, wait for or cancel background tasks',
    flags: { value: ['status', 'type', 'limit', 'offset', 'timeout', 'confirm'] },
    async run({ client, args, flags, ctx }) {
      const sub = args[0] || 'list';
      if (sub === 'list') return client.call('list_tasks', { status: flags.status || undefined, type: flags.type || undefined, limit: num(flags.limit, 20), offset: num(flags.offset, 0) });
      const id = args[1];
      if (!id) throw new CliError('INVALID_ARGUMENT', `flipbook tasks ${sub} <taskId>`);
      if (sub === 'get') return client.call('get_task', { task_id: id });
      if (sub === 'wait') {
        if (!ctx.quiet) hint(ctx, 'waiting…');
        return client.call('wait_for_task', { task_id: id, timeout_ms: num(flags.timeout, 60000) });
      }
      if (sub === 'cancel') {
        return client.call('cancel_task', await withConfirmation(client, ctx, 'cancel_task', { task_id: id }, flags.confirm, `Cancelling ${id}`));
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: tasks ${sub}.`);
    }
  },

  index: {
    summary: 'Rebuild the search index (returns a task id)',
    flags: { value: ['limit'] },
    async run({ client, flags }) {
      return client.call('index_library', { limit: num(flags.limit, 200) });
    }
  },

  // --------------------------------------------------------------- events --
  events: {
    summary: 'Read the event stream, optionally following it',
    flags: { value: ['since', 'types', 'limit'], bool: ['follow'] },
    async run({ client, flags, ctx }) {
      const since = num(flags.since, 0);
      const types = list(flags.types);
      if (!bool(flags.follow)) return client.call('list_events', { since, types, limit: num(flags.limit, 50) });
      const stream = await client.follow({ since, types }, (event) => {
        if (ctx.json) process.stdout.write(`${JSON.stringify(event)}\n`);
        else process.stdout.write(`${COLORS.dim(String(event.seq).padStart(6))}  ${String(event.type).padEnd(26)}  ${event.ts.slice(11, 19)}  ${event.payload ? JSON.stringify(event.payload).slice(0, 120) : ''}\n`);
      });
      if (!ctx.quiet) hint(ctx, 'following — Ctrl-C to stop');
      const stop = () => {
        stream.stop();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      await stream.pump();
      return undefined;
    }
  },

  // ------------------------------------------------------------------ ops --
  ops: {
    summary: 'Operation history: list, inspect, undo',
    flags: { value: ['tool', 'status', 'limit', 'offset', 'confirm'] },
    async run({ client, args, flags, ctx }) {
      const sub = args[0] || 'list';
      if (sub === 'list') {
        return client.call('get_operation_logs', { tool: flags.tool || undefined, status: flags.status || undefined, limit: num(flags.limit, 20), offset: num(flags.offset, 0) });
      }
      const id = args[1];
      if (!id) throw new CliError('INVALID_ARGUMENT', `flipbook ops ${sub} <operationId>`);
      if (sub === 'get') return client.call('get_operation', { operation_id: id });
      if (sub === 'undo') {
        return client.call('undo_operation', await withConfirmation(client, ctx, 'undo_operation', { operation_id: id }, flags.confirm, `Undoing ${id}`));
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: ops ${sub}.`);
    }
  },

  // -------------------------------------------------------------- sessions --
  sessions: {
    summary: 'Agent sessions: list, create, revoke',
    flags: { value: ['agent', 'profile', 'label', 'limit', 'confirm'] },
    async run({ client, args, flags, ctx }) {
      const sub = args[0] || 'list';
      if (sub === 'list') return client.call('list_sessions', {});
      if (sub === 'create') {
        return client.call('create_session', {
          agent_name: flags.agent || 'flipbook-cli',
          label: flags.label || undefined,
          profile: flags.profile || undefined
        });
      }
      const id = args[1];
      if (!id) throw new CliError('INVALID_ARGUMENT', `flipbook sessions ${sub} <sessionId>`);
      if (sub === 'get') return client.call('get_session', { session_id: id });
      if (sub === 'revoke') {
        return client.call('revoke_session', await withConfirmation(client, ctx, 'revoke_session', { session_id: id }, flags.confirm, `Revoking ${id}`));
      }
      throw new CliError('INVALID_ARGUMENT', `Unknown subcommand: sessions ${sub}.`);
    }
  },

  // ----------------------------------------------------------------- batch --
  batch: {
    summary: 'Run a JSON array of steps',
    flags: { value: ['file', 'stop-on-error'] },
    async run({ client, args, flags }) {
      const source = flags.file || (args[0] && args[0] !== '-' ? args[0] : null);
      const raw = source ? fs.readFileSync(path.resolve(source), 'utf8') : readStdin();
      if (!raw.trim()) throw new CliError('INVALID_ARGUMENT', 'Read nothing: pass a JSON file or pipe steps on stdin.');
      let steps = null;
      try {
        const parsed = JSON.parse(raw);
        steps = Array.isArray(parsed) ? parsed : parsed.steps;
      } catch (err) {
        throw new CliError('INVALID_ARGUMENT', `That is not valid JSON: ${err.message}`);
      }
      if (!Array.isArray(steps) || !steps.length) throw new CliError('INVALID_ARGUMENT', 'A batch needs a non-empty array of steps.');
      return client.call('run_batch', { steps, stop_on_error: flags['stop-on-error'] !== 'false' });
    }
  },

  // ------------------------------------------------------------------- op --
  op: {
    summary: 'Call any operation directly',
    flags: { value: ['args', 'args-file'] },
    async run({ client, args, flags }) {
      const name = args[0];
      if (!name) throw new CliError('INVALID_ARGUMENT', 'flipbook op <name> [--args \'{…}\']');
      let payload = {};
      if (flags['args-file']) {
        const raw = fs.readFileSync(path.resolve(flags['args-file']), 'utf8');
        payload = parseJsonArg(raw, '--args-file');
      } else if (flags.args) {
        payload = parseJsonArg(flags.args, '--args');
      }
      return client.call(name, payload);
    }
  }
};

// -------------------------------------------------------------------- main --
/**
 * @param {string[]} argv  process.argv.slice(2)
 * @param {object} [options]  { stdout, stderr } for tests
 * @returns {Promise<number>} exit code
 */
async function run(argv = process.argv.slice(2), options = {}) {
  const { flags, positionals, unknown } = parseArgv(argv, {
    value: ['url', 'token', 'user-data', 'mode', 'confirm'],
    bool: ['json', 'local', 'help', 'version', 'quiet', 'verbose', 'no-color']
  });

  // A silently ignored flag is worse than a refusal: the caller believes it
  // asked for something and gets the default instead.
  if (unknown.length) {
    process.stderr.write(`${COLORS.red('INVALID_ARGUMENT')}  Unknown flag${unknown.length > 1 ? 's' : ''}: ${unknown.map((name) => `--${name}`).join(', ')}\n${COLORS.dim('Run `flipbook --help` for the flags this command takes.')}\n`);
    return 2;
  }

  if (flags.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return 0;
  }

  const ctx = {
    json: bool(flags.json),
    quiet: bool(flags.quiet),
    verbose: bool(flags.verbose),
    local: bool(flags.local),
    mode: flags.mode || null,
    confirm: flags.confirm || null
  };

  const name = positionals[0];
  const command = COMMANDS[name];
  if (!command) {
    process.stderr.write(`${COLORS.red('INVALID_ARGUMENT')}  Unknown command: ${name}\n${COLORS.dim('Run `flipbook --help`.')}\n`);
    return 2;
  }

  let client = null;
  try {
    client = await openClient({
      local: ctx.local,
      url: flags.url || null,
      token: flags.token || null,
      userData: flags['user-data'] || null,
      mode: ctx.mode,
      log: ctx.verbose ? (message) => process.stderr.write(`${COLORS.dim(message)}\n`) : () => {}
    });
    if (ctx.local && ctx.mode && !ctx.quiet && !ctx.json) hint(ctx, `working locally in ${client.userData} (mode ${ctx.mode || 'full'})`);
    // The command gets the flags it declared, plus the globals it needs.
    const data = await command.run({ client, flags, args: positionals.slice(1), ctx });
    if (data !== undefined) emit(ctx, data);
    return 0;
  } catch (err) {
    emitError(ctx, err);
    return EXIT_CODES[err.code] != null ? EXIT_CODES[err.code] : 1;
  } finally {
    if (client && typeof client.close === 'function') {
      try {
        client.close();
      } catch (_) {}
    }
  }
}

module.exports = { run, COMMANDS, parseArgv, EXIT_CODES, USAGE, VERSION };
