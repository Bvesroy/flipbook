# REST API and OpenAPI

The REST surface is mounted on the same socket as MCP (`127.0.0.1:7333` by
default), so one token and one port reach everything. It is generated from the
operation registry, which means the route table, the OpenAPI document and the
MCP tool list cannot drift apart.

```
GET  /v1/openapi.json          OpenAPI 3.1 document (also requires auth)
```

## Authentication

Every route except `/v1/health` needs `Authorization: Bearer <token>`.

- the installation token (`<userData>/mcp/token`, also in `connection.json`)
- or a session token from `POST /v1/sessions`, which binds the request to that
  session's ceiling, rate limit and audit trail

A session token cannot do more than its session; a read-only session token gets
`403 PERMISSION_DENIED` on a write even if the installation token could.

## Envelope

```jsonc
{ "ok": true, "data": { … }, "meta": { "operationId": "op_…", "durationMs": 9, "tool": "query_library" } }
{ "ok": false, "error": { "code": "CONFLICT", "message": "…", "details": { … } }, "meta": { … } }
```

Status codes: `INVALID_ARGUMENT 400, PERMISSION_DENIED/PATH_NOT_ALLOWED 403,
NOT_FOUND 404, CONFLICT 409, LIMIT_EXCEEDED 413, UNREADABLE 422,
CONFIRMATION_* 428, UNAVAILABLE 503, TIMEOUT 504`, anything else `500`.

## Routes

| Method & path | What it does |
|---|---|
| `GET /v1/health` | open: version, tool count, whether the library is loaded |
| `GET /v1/status` | permissions in force, library totals, transport, index coverage |
| `GET /v1/tools` | the catalog: name, capability, annotations, JSON Schema |
| `POST /v1/ops/{name}` | call any tool by name with a JSON body |
| `GET /v1/resources` · `GET /v1/resources/{name}` | resources, by name or URI |
| `GET /v1/search?q=&limit=&offset=` | the query engine as a GET, for easy scripting |
| `GET /v1/library/books` | paged books |
| `GET /v1/library/books/{bookId}` | one book with metadata, folder, tags, progress |
| `GET /v1/pdf/{bookId}/pages/{page}/text` | page text by page number |
| `GET /v1/tasks` · `GET /v1/tasks/{taskId}` · `POST /v1/tasks/{taskId}/cancel` | background work |
| `GET /v1/events` · `GET /v1/events?stream=1` | history, or an SSE stream |
| `GET /v1/events/types` | the event catalog |
| `GET /v1/sessions` · `POST /v1/sessions` | list and create agent workspaces |
| `GET /v1/sessions/{id}` · `PATCH /v1/sessions/{id}` · `DELETE /v1/sessions/{id}` | read, update, revoke |
| `POST /v1/batch` | many operations, one audit trail |
| `GET /v1/operations` · `GET /v1/operations/{id}` · `POST /v1/operations/{id}/undo` | audit trail and undo |
| `GET /v1/openapi.json` | the contract |

## Examples

```bash
TOKEN=$(cat ~/.flipbook/mcp.json | jq -r .http.token)
BASE=http://127.0.0.1:7333

curl -s $BASE/v1/health

curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/search?q=surface%20tension&limit=5" | jq '.data.items[].title'

curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"book_ids":[1,2],"folder_id":3}' $BASE/v1/ops/move_book | jq '.ok'

# a page of a PDF, no PDF library on the client
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/pdf/1/pages/7/text" | jq -r '.data.pages[0].text'
```

## Streaming events

```bash
curl -N -H "Authorization: Bearer $TOKEN" "$BASE/v1/events?stream=1"
id: 41
event: task.progress
data: {"seq":41,"type":"task.progress","payload":{"progress":35},...}

```

- each frame carries `id: <seq>`; reconnect with `Last-Event-ID` (or
  `?since=`) and everything still retained is replayed
- a 15 s keep-alive comment holds the connection through proxies
- `type` is the event type, so `EventSource.addEventListener('task.progress')`
  works directly

## Batching and undo

```bash
curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"steps":[{"operation":"create_folder","args":{"name":"A"}},
                {"operation":"move_book","args":{"book_id":1,"folder_id":null}}]}' \
  $BASE/v1/batch | jq '.data.results'
```

A failing batch answers `ok:false` with `details.results` (one entry per step,
including the failed step's own `code` and `message`) and `details.applied`, so
recovery is a reverse-order `undo_operation` over the applied operation ids.

Use the OpenAPI document to generate a client:

```bash
npx openapi-typescript http://127.0.0.1:7333/v1/openapi.json -o flipbook.d.ts
```
