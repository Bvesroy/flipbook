# FlipBook architecture audit — agent interoperability layer

**Scope.** Everything an external agent can reach in FlipBook: the Electron
process, its preload bridge, the renderer, the service objects under `main/`,
the SQLite schema, and the IPC channel surface. Written before any agent code was
added, and checked against the code after it.

**Rule the audit produced.** The agent layer is a *fourth client* of the same
services the window uses — alongside the renderer's IPC, `main/mcp/` and the
headless CLI. It is never a second implementation of library behaviour.

---

## 1. Process model

| Layer | Files | What it owns |
|---|---|---|
| Main | `main.js`, `main/ipc.js` (3.6k lines) | window lifecycle, all services, IPC registration |
| Preload | `preload.js` (1.5k lines) | the renderer's entire contract: `window.api.*` |
| Renderer | `renderer/` | views only; no filesystem, no database |
| Services | `main/store.js` (4.2k), `main/books.js`, `main/learn/*`, `main/journal/*`, `main/text/*`, `main/annotations.js`, … | every mutation |
| MCP (pre-existing) | `main/mcp/*`, `tools/*` | 36 tools over the same services |

`main.js` builds one service graph and passes the same objects to
`registerIpc`, to `createMcpService`, and to the updater. There is exactly one
`better-sqlite3` handle per database, owned by `createStore`.

**Consequence for agents.** A gateway that opened its own database would create a
second writer, and two writers cannot both be authoritative. The agent layer
therefore receives the live service objects. In the app that is
`main.js → createMcpService({services})`; in a headless process it is
`main/agent/host.js → createHeadlessHost()` building the same objects. Same code
either way, only the construction site differs.

## 2. Persistence

SQLite, schema owned by `main/store.js`.

- Core: `books`, `folders`, `categories`/`tags`, `book_tags`, `learn_courses`,
  `learn_course_books`, `book_annotations`, `reading_progress`, `recent_files`,
  `library_events`, `operation_log`, `settings`.
- Text sidecars: `book_page_texts` (extracted page text), `book_search_fts`
  (metadata FTS5), `book_page_texts_fts` (page-text FTS5).
- Agent-owned, additive only: `agent_idempotency`, `agent_file_hashes`,
  `search_index_status`. No column of any pre-existing table was altered.

Writes go through `store` inside `store.transaction(...)` where a mutation touches
more than one row. The agent layer calls the same store methods, so it inherits
that transaction discipline rather than reimplementing it.

## 3. IPC surface

`main/ipc.js` registers ~200 `ipcMain.handle` channels. They are the renderer's
contract and were left untouched: no channel renamed, no payload shape changed,
no handler removed. The agent layer adds no IPC channel that the renderer
depends on; `main/mcp/ipc.js` exposes MCP status/settings to the settings view
through the preload bridge that already exists.

## 4. What was already there, and what it lacked

The pre-existing MCP layer (`main/mcp/`) had: permissions with confirmation
tokens, an operation log with rollback, config, HTTP + STDIO transports, and 36
tools across library, courses, PDF, journal, discovery and system.

Gaps that the agent layer had to close, each because a real agent fails without
it:

| Gap | Why it blocks an agent | Closed by |
|---|---|---|
| No query language | "list every book and grep in context" does not scale past a few hundred books | `main/agent/query-engine.js` |
| No page-text search | content lives inside PDFs; metadata search returns nothing useful | `book_page_texts_fts` + `search_page_text` |
| No index | search silently returns nothing until the UI opens each book | `main/agent/indexer.js` |
| No tasks | indexing 5,000 pages inside one tool call times out | `main/agent/task-engine.js` |
| No events | an agent cannot react to an import finishing | `main/agent/event-bus.js` |
| No sessions | one token = one identity, no per-agent ceiling or audit | `main/agent/sessions.js` |
| No REST/OpenAPI | not every client speaks MCP | `main/api/rest.js`, `main/api/openapi.js` |
| No CLI | shell users and scripts had no path | `main/cli/*`, `bin/flipbook` |
| No filesystem abstraction | agents guessed paths and escaped roots | `main/agent/fs-service.js` |
| Batch/undo ergonomics | every mutation one call, recovery manual | `operation-engine.js` `batch`, `undo_operation` |

## 5. Layering decision

```
        MCP (stdio, HTTP)   REST /v1     CLI (flipbook)    SDK (typed)
                \              |             |               /
                 \             |             |              /
                  +-------- createToolRegistry (one catalog) --------+
                                     |
                          capability, session, confirmation,
                          idempotency, oplog, rollback
                                     |
                          operation engine (transactions)
                                     |
   query engine | indexer | fs service | task engine | event bus | sessions
                                     |
                     the app's own services (store, text, learn, …)
```

Every door calls `registry.invoke(name, args, {sessionId})`. There is no path
that reaches a service without passing the capability check, and no tool that
exists on one surface and not another: the REST route table and the OpenAPI
document are both *generated* from the registry, so drift is impossible by
construction.

## 6. What was deliberately not done

- No service rewritten. `main/store.js`, `main/ipc.js` and `preload.js` keep their
  public shapes; the diff to them is additive.
- No renderer change. No UI redesign was in scope and none happened.
- No feature removed. All 36 original tool names still exist with their original
  semantics; the catalog grew to 67.
- No new database. The agent tables are additive and created lazily, so an
  existing library upgrades in place.
- No second HTTP port required. REST is mounted on the MCP server's own socket
  through a route hook, so one token and one port reach both.
