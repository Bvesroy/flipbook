# Connecting an agent to FlipBook

FlipBook exposes one operation catalog through four doors: MCP (STDIO and
Streamable HTTP), a REST API with OpenAPI 3.1, the `flipbook` CLI, and a typed
SDK. They share one registry, one permission check, one audit log.

There is no path that requires a screenshot, OCR, or a mouse coordinate. Every
operation takes ids and typed arguments and returns JSON.

---

## 1. Start the server

The gateway starts with the app. Open FlipBook once and the MCP server, the REST
API and the connection file are already running.

```
FlipBook → Settings → Agent access        (enable/disable, mode, token, roots)
```

Connection details are written to `<userData>/mcp/connection.json` and copied to
`~/.flipbook/mcp.json`, where an agent can find them without knowing where
Electron stores user data.

```jsonc
{
  "mcpServers": {
    "flipbook": { "command": "node", "args": ["/…/flipbook/tools/flipbook-mcp-stdio.js"] }
  },
  "http": { "url": "http://127.0.0.1:7333/mcp", "token": "…" },
  "rest": { "url": "http://127.0.0.1:7333/v1", "openapi": "http://127.0.0.1:7333/v1/openapi.json" }
}
```

### STDIO

One process per client; it loads the library itself.

```bash
node tools/flipbook-mcp-stdio.js
```

### Streamable HTTP

One server, many clients, bearer token required.

```
POST   http://127.0.0.1:7333/mcp      JSON-RPC
GET    http://127.0.0.1:7333/mcp      server-sent events for the same session
DELETE http://127.0.0.1:7333/mcp      close a session
GET    http://127.0.0.1:7333/v1/events?stream=1   the app's own event stream
```

Unauthenticated requests are refused with `403`; `/v1/health` is the only open
route. The token is either the installation token or a session token minted by
`create_session`.

## 2. Discover before acting

```jsonc
{"jsonrpc":"2.0","id":1,"method":"tools/list"}
{"jsonrpc":"2.0","id":2,"method":"resources/list"}
{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"flipbook://library/inventory"}}
```

Every tool declares a Zod→JSON Schema `inputSchema`, a `capability`, and
`annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`). A client can
choose what to call from the catalog alone.

## 3. The envelope

Every answer, on every door, is one of:

```jsonc
{ "ok": true,  "data": { … }, "meta": { "operationId": "op_…", "durationMs": 12, "tool": "query_library" } }
{ "ok": false, "error": { "code": "NOT_FOUND", "message": "…", "hint": "…", "retryable": false, "details": { … } },
  "meta": { "operationId": null, "durationMs": 3, "tool": "get_book_details" } }
```

`meta.operationId` is the handle for `get_operation` and `undo_operation`.
Paginated answers carry `data.page` with `limit, offset, count, total, hasMore,
nextCursor`.

## 4. Error codes and what to do with them

| Code | HTTP | Meaning | What a client should do |
|---|---|---|---|
| `INVALID_ARGUMENT` | 400 | schema or value rejected | fix the call, do not retry |
| `PERMISSION_DENIED` | 403 | capability missing for this agent/session | ask the operator, do not retry |
| `PATH_NOT_ALLOWED` | 403 | path outside the configured roots | use `list_allowed_roots` |
| `NOT_FOUND` | 404 | no such book/folder/task/event/tool | re-read the catalog or the library |
| `CONFLICT` | 409 | stale revision, reused idempotency key, or a task already working on that resource | re-read, then retry with fresh state |
| `CONFIRMATION_REQUIRED` / `_INVALID` | 428 | destructive call without a token | re-run with `confirm_token` from `error.details` |
| `LIMIT_EXCEEDED` | 413 | batch or read budget exceeded | split the work |
| `UNREADABLE` | 422 | file exists but cannot be parsed (encrypted PDF, no text layer) | try another route (OCR needs the UI) |
| `UNAVAILABLE` | 503 | optional service not started in this process | start the app, or use HTTP mode |
| `TIMEOUT` | 504 | the operation exceeded its budget | use a task (`index_library`, `wait_for_task`) |

## 5. Long work is a task, not a call

`index_library` returns a `taskId` immediately. Poll `get_task`, block on
`wait_for_task`, or subscribe to `task.progress` events. `cancel_task` stops it.

## 6. Two-step destructive calls

```jsonc
// 1. ask, and be refused with a token
{"tool":"delete_book","arguments":{"book_id":42}}
→ {"ok":false,"error":{"code":"CONFIRMATION_REQUIRED","details":{"confirmationToken":"…"}}}

// 2. the same arguments plus the token
{"tool":"delete_book","arguments":{"book_id":42,"confirm_token":"…"}}
→ {"ok":true,"data":{…}}
```

The token is HMAC-bound to tool and arguments, single-use, and expires. It
survives a process restart because a CLI confirms in a second invocation.

## 7. Verifying the connection

```bash
flipbook doctor            # config, token, transport, library, index coverage
flipbook status
curl -s localhost:7333/v1/health
```
