# Agent access (MCP)

FlipBook exposes its library, courses, PDF text, journals, discovery and system
health to any coding agent that speaks the Model Context Protocol. An agent can
import a book, read page 300, search a phrase, highlight it, reorganise a shelf,
write a journal page and export the library **without a screenshot, a mouse
coordinate, an OCR pass or a window being visible at all**.

There is one implementation of each operation. The MCP server, the REST surface
(`/v1`), the CLI and the SDK all call the same tool registry, which calls the
same services the reader uses.

---

## 1. What runs, and where

| Piece | Where | Port |
| --- | --- | --- |
| MCP over Streamable HTTP | the running app | `127.0.0.1:7333/mcp` (falls back to a free port) |
| REST + OpenAPI mirror | the same server | `127.0.0.1:7333/v1` |
| Health probe | the same server | `127.0.0.1:7333/health` |
| MCP over stdio | a bridge process per client | none — it relays to the HTTP endpoint |
| SQLite | the main process only | — |

The transport starts with the app (`app.whenReady()`), before the first window
is shown, and shuts down with it. If the port is busy the app takes an ephemeral
port and writes the real one into both connection files. A failure to start the
MCP surface never stops the reader from opening a book.

### Connection files

Written on every start, every config change and every token rotation, mode `0600`:

- `<userData>/mcp/connection.json` — authoritative
- `~/.flipbook/mcp.json` — because an agent does not know where Electron put `userData`

```json
{
  "service": "flipbook-mcp",
  "http": {
    "transport": "streamable-http",
    "url": "http://127.0.0.1:7333/mcp",
    "headers": { "Authorization": "Bearer <token>" },
    "health": "http://127.0.0.1:7333/health"
  },
  "stdio": {
    "transport": "stdio",
    "command": "/path/to/FlipBook",
    "args": ["tools/flipbook-mcp-stdio.js"],
    "env": { "ELECTRON_RUN_AS_NODE": "1", "FLIPBOOK_MCP_URL": "…", "FLIPBOOK_MCP_TOKEN": "…" }
  },
  "clients": { "claude-code": {…}, "codex": {…}, "opencode": {…}, "cursor": {…} }
}
```

The bearer token lives in `<userData>/mcp/token`. Rotate it from the app
(`mcp:rotateToken`); the old token stops working immediately and the connection
files are rewritten.

---

## 2. Connect a client

Every example below is generated for your machine in the `clients` block of
`~/.flipbook/mcp.json`. Substitute the token if you are copying by hand:

```bash
TOKEN=$(python3 -c "import json;print(json.load(open('$HOME/.flipbook/mcp.json'))['http']['headers']['Authorization'].split()[-1])")
```

### Claude Code

```bash
claude mcp add --transport http flipbook http://127.0.0.1:7333/mcp \
  --header "Authorization: Bearer $TOKEN"
claude mcp list          # flipbook — connected
```

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.flipbook]
command = "/Applications/FlipBook.app/Contents/MacOS/FlipBook"
args = ["tools/flipbook-mcp-stdio.js"]
env = { ELECTRON_RUN_AS_NODE = "1" }
```

Or, where the client supports HTTP servers:

```toml
[mcp_servers.flipbook]
url = "http://127.0.0.1:7333/mcp"
bearer_token_env_var = "FLIPBOOK_MCP_TOKEN"
```

### OpenCode

`opencode.json` (project) or `~/.config/opencode/opencode.json` (global):

```json
{
  "mcp": {
    "flipbook": {
      "type": "remote",
      "url": "http://127.0.0.1:7333/mcp",
      "headers": { "Authorization": "Bearer <token>" },
      "enabled": true
    }
  }
}
```

Local mode, if you prefer a spawned process:

```json
{ "mcp": { "flipbook": { "type": "local", "command": ["/path/to/FlipBook", "tools/flipbook-mcp-stdio.js"] } } }
```

### Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "flipbook": {
      "url": "http://127.0.0.1:7333/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

### The stdio bridge

Some clients only speak stdio. `tools/flipbook-mcp-stdio.js` is a relay, not a
second implementation: it forwards `tools/list`, `tools/call`,
`resources/list`, `resources/read` and `resources/templates/list` to the running
app and writes the answers back. One tool surface, one permission policy, one
audit trail.

```bash
ELECTRON_RUN_AS_NODE=1 /path/to/FlipBook tools/flipbook-mcp-stdio.js
```

It resolves the endpoint from `FLIPBOOK_MCP_URL` / `FLIPBOOK_MCP_TOKEN`, then
`--url` / `--token`, then `~/.flipbook/mcp.json`, then
`<FLIPBOOK_USER_DATA>/mcp/connection.json`. Nothing but MCP messages goes to
stdout; diagnostics go to stderr.

---

## 3. Verify a connection by hand

```bash
curl -s http://127.0.0.1:7333/health
# {"ok":true,"service":"flipbook-mcp","tools":66,"resources":9,"permissions":"read-only"}

curl -s -X POST http://127.0.0.1:7333/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools[].name'

curl -s -X POST http://127.0.0.1:7333/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
       "params":{"name":"get_app_status","arguments":{}}}' | jq -r '.result.content[0].text'
```

`GET /mcp` answers `405` on purpose: the endpoint is stateless and offers no
server-initiated stream. `GET /v1/openapi.json` lists the REST mirror of every
operation.

---

## 4. The tool surface

Names below are the stable contract. `tools/list` is authoritative: the app
registers 66 tools and 8 resources plus one resource template, and that catalog
grows without breaking anything here.

**Library** — `list_books`, `search_books`, `get_book_details`, `import_book`,
`create_folder`, `move_book`, `rename_book`, `delete_book`, `organize_library`

**Courses** — `list_courses`, `create_course`, `update_course`,
`add_course_book`, `reorder_course_books`

**PDF** — `open_pdf`, `get_pdf_metadata`, `extract_pdf_text`, `search_pdf`,
`get_pdf_pages`, `add_annotation`, `create_bookmark`

**Journals** — `list_journals`, `create_journal`, `update_journal`,
`search_journals`

**Discovery** — `search_papers`, `get_paper_details`, `download_paper`,
`import_paper`

**System** — `get_app_status`, `get_database_status`, `get_sync_status`,
`get_storage_usage`, `export_library`, `get_operation_logs`

**Query and audit** — `query_library`, `list_query_facets`, `explain_query`,
`search_page_text`, `get_operation`, `undo_operation`, `preview_operation`,
`run_batch`

**Long work** — `list_tasks`, `get_task`, `wait_for_task`, `cancel_task`,
`index_library`

**Events and sessions** — `list_events`, `wait_for_event`,
`get_event_stream_info`, `create_session`, `get_session`, `list_sessions`,
`update_session`, `revoke_session`

**Filesystem** — `list_allowed_roots`, `list_files`, `stat_file`, `hash_file`,
`read_text_file`, `import_file`, `export_book_file`, `create_directory`,
`move_file`, `find_duplicates`

`import_book` is the PDF-shaped entry point (dedupe by content hash, tags,
metadata from the file's own info dictionary). `import_file` is the same
importer without those extras and accepts any format the reader can open. Both
call `main/books.js:importPdf`; there is one importer, not two.

### Resources

Read-only views, each a bounded snapshot:

```
flipbook://library/inventory       counts, shelves, recent, in-progress
flipbook://library/folders         folder and category hierarchy
flipbook://learn/courses           courses with book counts
flipbook://reading/progress        resume points and reading history
flipbook://pdf/{bookId}/metadata   one book's metadata and index state
flipbook://journals/entries        every journal with page counts
flipbook://discovery/indexes       saved searches, history, catalogue size
flipbook://app/configuration       transport, permissions, roots, limits
flipbook://system/health           integrity, memory, services, audit summary
```

---

## 5. Response contract

Success:

```json
{ "ok": true, "data": { … }, "meta": { "operationId": "op_…", "durationMs": 7, "tool": "list_books", "capability": "library:read" } }
```

Failure:

```json
{ "ok": false,
  "error": { "code": "NOT_FOUND", "message": "No book with id 4242.",
             "hint": "Use list_books to see available ids.",
             "retryable": false, "details": { "bookId": 4242 } },
  "meta": { "operationId": "op_…", "durationMs": 1, "tool": "get_book_details" } }
```

Codes: `INVALID_ARGUMENT`, `NOT_FOUND`, `CONFLICT`, `PERMISSION_DENIED`,
`CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID`, `PATH_NOT_ALLOWED`,
`LIMIT_EXCEEDED`, `UNAVAILABLE`, `UNREADABLE`, `IO_ERROR`, `DB_ERROR`,
`TIMEOUT`, `INTERNAL`.

Paginated tools return `data.page = { limit, offset, count, total, hasMore,
nextCursor }`. Pass `nextCursor` back as `cursor`; the value is opaque.

---

## 6. Permissions, confirmation, rollback

**Read-only by default.** `permissions.mode` is one of `read-only`,
`read-write`, `full`. Every tool declares one capability; the wrapper checks it
before the body runs and answers `PERMISSION_DENIED` naming the exact capability
that is missing.

| Mode | Capabilities |
| --- | --- |
| `read-only` | library/course/pdf/journal/discovery read, system read |
| `read-write` | + library write/import/move, course write, pdf write, journal write, discovery download |
| `full` | + library delete, system export, system admin |

**Destructive tools need a token.** `delete_book`, `undo_operation`,
`cancel_task` and `revoke_session` are refused the first time with
`CONFIRMATION_REQUIRED` and a single-use token bound to the tool, the exact
arguments (canonical JSON), and a TTL. Re-run with the identical arguments plus
`confirm_token`. A token from different arguments is `CONFIRMATION_INVALID`. An
agent cannot grant itself the capability, either — that requires the window.

**Every call is written down** in `mcp_operation_log`: tool, capability,
arguments with credentials redacted, client name and version, session, status,
duration, error, and the inverse operations needed to undo it. Read it with
`get_operation_logs`; replay the inverse with `undo_operation`.

**Filesystem access is bounded.** `import_book`, `import_file`, `move_file`,
`export_library` and the file tools resolve every path through `realpath` and
must land inside the books directory, the journals directory, the downloads
directory, or a root the operator listed in `roots.importRoots` /
`roots.exportRoots`. `..` traversal, null bytes and symlinks that escape a root
are refused with `PATH_NOT_ALLOWED`. A path outside the roots is never answered
with "does not exist" — that would turn the tool into a filesystem oracle.

---

## 7. Concurrency

Each HTTP request gets its own MCP server and transport instance in stateless
mode, so two agents calling the same tool never share a transport, a session or
a request id. What they do share is the service layer, and that is where the
serialisation lives:

- SQLite writes go through the store's own transactions; WAL is on.
- The annotation sidecar is a whole-file rewrite, so `add_annotation` takes a
  per-book lock: twelve concurrent highlights on one book produce twelve
  annotations, not one.
- Journal page writes take a per-journal lock for the same reason.

`test/mcp-transport.test.js` proves it: 25 overlapping calls from five
simulated agents across reads and writes, then `PRAGMA integrity_check`, then a
count of the audit rows.

---

## 8. What this surface never does

- It never takes a screenshot, reads pixels, moves a mouse or sends a click.
  Pages are addressed by number; text comes back as text.
- It never drives the renderer, the DOM or a `BrowserWindow`.
- It never opens the SQLite file directly. Every read and write goes through
  `main/store.js` and friends in the main process.
- It never edits a book's PDF. Annotations live in the sidecar the reader
  already loads.
- It never runs a shell command.
- It never duplicates business logic: a tool that needs to import a book calls
  `importPdf`; a tool that needs page text calls the text engine; a tool that
  needs a course calls the Learn service.

---

## 9. Tests

```bash
npm run test:mcp
```

- `test/mcp-tools.test.js` — every tool against a real library: import, list,
  search, details, folders, move, rename, organise, delete with confirmation,
  courses, PDF text/search/pages/annotations/bookmarks, journals, system
  reports, export, audit trail, undo, read-only enforcement, path traversal,
  symlink escape, credential redaction, structured errors.
- `test/mcp-transport.test.js` — bearer auth before body parsing, `/health`,
  `/mcp` end to end, concurrent agents, concurrent sidecar writes, the stdio
  bridge process, and one full agent workflow with `PRAGMA integrity_check` at
  the end.

Both run under the app's Electron binary as Node (`ELECTRON_RUN_AS_NODE=1`) so
`better-sqlite3` loads against the right ABI.

---

## 10. Operating notes

- The HTTP transport binds loopback only. A configuration mistake cannot expose
  the library on a LAN address; the host is validated against
  `127.0.0.1`/`localhost`/`::1`.
- Remote access is an SSH tunnel or a TLS-terminating proxy in front of the
  loopback port — never a widened bind.
- `mcp:status`, `mcp:connection`, `mcp:setConfig`, `mcp:setPermissions`,
  `mcp:rotateToken`, `mcp:operations`, `mcp:start`, `mcp:stop` are the IPC
  channels the window uses. They are the only way to change policy.
- Config lives in `<userData>/mcp/config.json`, separate from the library
  database: a permission change must not be able to fail because a book write
  holds the SQLite write lock, and revoking access must stay possible while the
  library is busy.
