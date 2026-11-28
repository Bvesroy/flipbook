# FlipBook as an agent-operable platform — final report

FlipBook can now be driven entirely by an agent: no screenshots, no OCR of the
UI, no coordinate clicks. Every action is a typed operation with a name, a schema
and a JSON answer, reachable over MCP, REST, a CLI or a typed SDK — all four
routing through one registry, so they cannot disagree.

---

## 1. What exists now

### The layer

| Component | File(s) | Role |
|---|---|---|
| Gateway | `main/agent/gateway.js` | builds the engines, owns the registry, returns `{events, tasks, sessions, operations, query, files, indexer, registry, invoke, invokeBatch, readResource, listTools, listResources, status, close}` |
| Query engine | `main/agent/query-engine.js` | boolean + field + date + type + folder + course + tag grammar → SQLite FTS5 + SQL, with facets and an explainer |
| Operation engine | `main/agent/operation-engine.js` | dry run, idempotency, args-hashed keys, before/after snapshots, inverse capture, batch, history |
| Event bus | `main/agent/event-bus.js` | monotonic `seq`, prefix filters, JSONL persistence, replay-from-cursor, `waitFor` |
| Task engine | `main/agent/task-engine.js` | queue, progress, cancellation, resource locks, restart recovery |
| Sessions | `main/agent/sessions.js` | named workspaces, hashed tokens, profile ceilings, rate limits, revisions |
| Indexer | `main/agent/indexer.js` | metadata + page text into `book_search_fts` / `book_page_texts_fts`, coverage reporting, resumable |
| Filesystem | `main/agent/fs-service.js` | root-bounded verbs, symlink-proof, hash cache, import+index, **no delete** |
| Headless host | `main/agent/host.js` | the app's own service graph, built outside Electron |
| REST | `main/api/rest.js` | `/v1/*`, bearer auth (installation or session token), SSE, batching |
| OpenAPI | `main/api/openapi.js` | OpenAPI 3.1 generated from the registry |
| CLI | `main/cli/*`, `bin/flipbook` | 24 command families, `--json`, 10 documented exit codes |
| SDK | `main/agent/sdk.js`, `sdk.d.ts` | typed client, `FlipbookError`, local + HTTP modes |

### The surface

- **67 tools, 9 resources** (was 36 tools, 0 resources). All 36 original names
  survive with their original semantics; the catalog grew by query, tasks,
  events, sessions, files and operations.
- **93 OpenAPI paths**, generated — never hand-maintained.
- Tool/resource/event catalog: [tool-catalog.md](tool-catalog.md).

### Wiring into the app

`main.js` already built the service graph and called `createMcpService`. The
gateway is constructed inside that call, so the app ships the whole layer with no
new startup step and no second database handle. `main/mcp/ipc.js` exposes the MCP
settings to the existing settings view through the existing preload bridge — the
only IPC channels added anywhere are `mcp:*`, and none is required by the renderer.

---

## 2. Guarantees, and where each one is enforced

| Guarantee | Enforced in | Test |
|---|---|---|
| Every door behaves identically | one `registry.invoke` | `agent-workflow`: REST + SDK + gateway answer the same query |
| No operation without a capability | `tool-kit.js` wrapper, before the handler | `agent-workflow`: read-only session refused `create_folder` |
| A session cannot widen itself | `sessions.effectiveProfile` (global ∩ session) | `agent-engines` + `agent-workflow` |
| Destructive calls need a token | `permissions.js`, HMAC-bound, single-use, persisted | CLI exit 6, then success with `--confirm` |
| Retries cannot double-apply | `agent_idempotency` keyed by key **and** args hash | `agent-engines`: same key+args replays; same key+different args → `CONFLICT` |
| Every mutation is reversible where it can be | inverse captured at run time, replayed by `undo_operation` | `agent-workflow`: move → undo → folder restored |
| No path escapes the sandbox | `permissions.resolvePath` (realpath inside a root) | `agent-engines`: `..`, `/etc/passwd`, and a symlink out of the books dir all refused |
| No direct deletion | `fs-service` has no delete verb | `agent-engines`: `files.remove/delete/unlink/rm` are all `undefined` |
| An empty search is distinguishable from an empty library | `get_index_status` coverage | `agent-engines`, CLI workflow |
| Restart does not corrupt state | JSONL events with `seq`, tasks marked `INTERRUPTED`, sessions and tickets reloaded | `.tmp-agent/restart-check.js`: 8/8 |

---

## 3. Verification

### Test suites

| Suite | Result |
|---|---|
| `npm run test:agent` (3 files, 22 tests) | **22 / 22 pass** |
| `npm run test:mcp` (pre-existing MCP tools + transports) | **18 / 18 pass** |
| Full repo suite (`npm test`, 1,723 tests) | **1,683 pass, 9 fail, 31 skipped** |
| Restart recovery (`restart-check.js`) | **8 / 8 pass** |

The 9 full-suite failures are all in code this work did not touch, and all
reproduce on the operator's pre-existing working tree:

- `cloud-core`: provider rename vs. user title
- `integration-seams`: `research_sessions.book_id` has no foreign key
- `intelligence-analytics`: `store.getBookPageTexts` does not exist
- `research-feature07`: 5 assertions about sections, signals, graph nodes,
  equations and grouping

One seam failure **was** caused by this layer and is now fixed: the integration
audit could not see `mcp:config` / `mcp:setConfig` / `mcp:setPermissions` /
`mcp:operations` because their channel names sat on their own line. All four are
now registered inline, and the seam test passes.

### End-to-end workflow, no UI

Transcript (`bash .tmp-agent/workflow-demo.sh`), abbreviated:

```
$ flipbook import incoming/cartographer.pdf
{"ok":true,"imported":true,"bookId":1,"pagesIndexed":4,"text":"indexed"}

$ flipbook search tension --limit 5
{"ok":true,"hits":1,"first":{"title":"cartographer","fields":["pageText"],"page":4,
 "snippet":"Surface «tension» is a property of the interface, not the bulk."}}

$ flipbook explain 'surface AND NOT gargoyle'
{"ok":true,"fts5":"(\"surface\"*)","excluded":["\"gargoyle\"*"]}

$ flipbook pdf text 1 --page 4
{"ok":true,"page":4,"text":"Surface tension is a property of the interface, not the bulk"}

$ flipbook op create_folder --args '{"name":"Physics"}'
folder id: 1

$ flipbook books move 1 --folder 1
{"ok":true,"title":"cartographer","folderId":1}

$ flipbook books delete 1            # refused, exit code 6
{"ok":false,"code":"CONFIRMATION_REQUIRED"}
exit code: 6

$ flipbook books delete 1 --confirm <token>
{"ok":true,"data":{"deleted":true,"bookId":1,"title":"cartographer", "...": "..."}}
```

Import, indexing, page-level search with a snippet, query explanation, page text,
folder creation, move, audit log, refusal and confirmation — with no window open.

### Benchmarks

Fixture: 50 two-page PDFs with a real text layer, macOS arm64, Electron 3x as the
Node runtime (`.tmp-agent/bench.js`).

| Measure | Result |
|---|---|
| import + index, per book | **14.4 ms** |
| `query_library` over page text (50 books) | **2.2 ms** |
| `query_library` with filters | **0.8 ms** |
| `list_query_facets` | **0.34 ms** |
| `extract_pdf_text` (1 page) | **0.8 ms** |
| batch of 10 operations | **2.3 ms** |
| OpenAPI generation (93 paths) | **1.9 ms** |
| process RSS after 50 books | 206 MB (heap 53 MB) |

Index coverage after the run: `{books:50, indexed:50, pending:0, failed:0, unindexed:0, pageRows:50}`.

---

## 4. Defects found and fixed while verifying

Each was found by a test that asserts behaviour, not by reading code:

1. **`NOT` after a term was silently dropped.** `tension AND (surface OR interface)
   NOT gargoyle` parsed without the negation, so excluded books came back. Fixed in
   `parseAnd`: a bare `NOT` is an implied AND, only `or` and `)` end a clause.
2. **Reusing an idempotency key with different arguments returned the first
   result.** An agent asking to create "B" with a key it used for "A" was told
   success while B never existed. Now keyed on `(tool, args hash)` and refused with
   `CONFLICT`; the table gained an `args_hash` column with an in-place migration.
3. **`run_batch` reported `ok: undefined` per step and lost the failing step's
   error.** It called sibling handlers directly instead of the gateway envelope.
   Steps now go through `agent.invoke`, and the error message names the step, the
   tool and the step's own code.
4. **Page numbers were missing from `extract_pdf_text` and `get_pdf_pages`.**
   Both read `record.page` while the text engine names it `record.n`, so an agent
   got text it could not place on a page. Fixed in both, with assertions added.
5. **The CLI silently ignored unknown flags.** `flipbook books list --limt 5`
   returned the default page with exit 0. Now `--limt` exits 2, and `tools`
   actually honours `--limit`/`--offset` instead of accepting and dropping them.
6. **`books move --folder 0` failed** (`No folder with id 0`) although the CLI
   documented 0 as "no folder". 0 now maps to `null`.
7. **`sdk.tools()` made a doomed call first** (`call('__never__')` then a
   fallback), polluting the audit log. It reads the catalog directly.
8. **Four MCP IPC channels were invisible to the integration audit** (see above).

---

## 5. Known limitations

- **No OCR from the agent layer.** A scanned PDF with no text layer is honestly
  reported as `text: "unreadable"` / `UNREADABLE` rather than indexed as empty.
  OCR needs the renderer, which the layer deliberately does not start.
- **Semantic search** runs only where a provider is configured; `mode: "semantic"`
  degrades to lexical with `semantic.available: false` in the answer rather than
  silently pretending.
- **Undo is per operation, not per batch.** A partial batch is recovered by
  undoing the applied ids in reverse; there is no single "undo the batch" verb.
- **Task state is process-local** (persisted for recovery, not shared between two
  running FlipBook instances). Two instances on different data directories is fine;
  two on one directory is not supported, and never was.
- **Sessions live in one process.** A session created in the app is valid for the
  HTTP transport; a separate headless process has its own session store.
- **The CLI's local mode is macOS-shape** (it re-execs `Electron.app`); on Linux
  and Windows the path to the Electron binary has to be configured or HTTP mode
  used.
- **The full repo suite has 9 pre-existing failures** unrelated to this work (see
  §3); they are listed rather than hidden.

---

## 6. Where to go next

- Index-on-idle: start `index_library` automatically after an import burst, so a
  fresh library is searchable without the agent asking.
- Batch-level undo: one operation id covering a batch, with per-step inverses
  replayed in reverse.
- Per-tool rate limits, separate from the per-session limit.
- An OpenAPI-generated client checked into `sdk/` for languages other than Node.
