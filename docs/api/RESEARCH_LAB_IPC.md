# Research Lab IPC contract (`lab:*`)

## Status and authority

**This page is the authoritative *planned* contract.** `main/research-lab/ipc.js` did not exist at the time this page was written (verified: directory contained only `chat.js`, `contracts.js`, `schema.js`, `store.js`); the coordinator is writing it in parallel.

Authoritative sources, in order:

1. `docs/architecture/RESEARCH_LAB_INTERFACES.md` — the Batch 2 interface lock. §Renderer bridge (lines 106–130) fixes the complete method surface; line 83 names the one explicitly locked channel, `lab:event`.
2. `main/research-lab/contracts.js` — envelope helpers (`ok`, `fail`), code registries (`FAILURE`, `EVENT`), feature names (`FEATURES`).
3. `main/research-lab/chat.js`, `main/knowledge/ipc.js` — implemented request/response and guard conventions.

Naming derivation rule: each locked bridge method `window.flipbook.lab.<method>` maps to channel `lab:<method>`. Channel strings below are therefore **derived planned names**, not inspected registrations. When `main/research-lab/ipc.js` lands it becomes authoritative for exact strings; if it uses a colon-grouped house variant (e.g. `lab:review:generate`), reconcile the **Channel** column against the **Bridge method** column, which is locked. Do not add a channel that has no bridge method.

## Envelope

Every bridge method returns a promise resolving to one of:

```js
{ ok: true, data }                 // data = plain object/array, structured-cloneable
{ ok: false, code, message }       // message is a single line
```

`contracts.ok(data, extra)` → `{ ok: true, data, ...extra }`; `contracts.fail(message, code = FAILURE.INTERNAL, extra)` → `{ ok: false, code, message, ...extra }` (`contracts.js:270-276`). A handler must never throw across the bridge: a thrown error is caught and converted to `{ ok: false, code: err.code || 'internal', message: err.message }` (guard pattern: `main/knowledge/ipc.js:48-63`). Renderer code checks `ok` before reading `data`.

All `data` values survive IPC structured cloning: no class instances, functions or DB handles (interface lock rule 4).

## Error-code registry

Codes are the `FAILURE` values (`contracts.js:170-180`):

| Code | Meaning |
| --- | --- |
| `cancelled` | Run or conversation stopped by a cancel request. |
| `timeout` | Budget `timeMs` exceeded. |
| `no-provider` | No model configured; not a fatal error if local evidence exists. |
| `rate-limited` | Provider throttled; retry with full jitter at the module layer. |
| `network` | Retrieval/HTTP failure. |
| `invalid-output` | Model output failed schema validation. |
| `budget` | A `CEILINGS` value exhausted. |
| `no-evidence` | No real evidence found; never invent sources. |
| `internal` | Fallback for unmapped errors. |

`lab:event` `type` uses the `EVENT` values: `session`, `stage`, `agent`, `evidence`, `progress`, `log`, `done`, `error` (`contracts.js:182-191`).

Code-shortcuts used in the tables: **R** = `{ internal }`; **X** = `{ invalid-output, internal }`; **C** = `{ cancelled, invalid-output, internal, no-provider, budget, network }` (grounded in `chat.js:419-435,743-766`); **K** = the full run set `{ cancelled, timeout, no-provider, rate-limited, network, invalid-output, budget, no-evidence, internal }`.

## Request conventions

`params` is always a plain object. Bounds are ceilings a caller may lower, never raise: `agents 12, concurrency 6, evidence 400, externalResults 120, passages 200, llmCalls 40, tokens 160000, timeMs 900000, reportChars 120000` (`CEILINGS`, `contracts.js:144-155`); defaults are in `DEFAULTS` (`contracts.js:157-168`). A session `params` is `{ question, mode, documentIds, sources, projectId, maxAgents, signal? }` (lock line 82); mode is one of `quick, detailed, deep, literature, technical, comparative`.

## Channel reference

`data` shapes marked **result** follow the lock: every result object includes `id`, `createdAt`, and `evidence: [evidenceId]`; every generated section carries `citations: [evidenceId]` (lock lines 103–104). `session` is the orchestrator session object; `get` returns `{ ...session, agents, evidence, events }` (lock lines 73–79).

### Session run channels — features `agent` and `swarm`

| Channel | Bridge method | Request (positional) | `data` on success | Errors |
| --- | --- | --- | --- | --- |
| `lab:status` | `status()` | — | `{ available, sessions, active }` | R |
| `lab:start` | `start(params)` | `params` session object | `session` (work continues in background) | K |
| `lab:get` | `get(sessionId)` | `sessionId` | `{ ...session, agents, evidence, events }` | R |
| `lab:list` | `list(params)` | `params` (filters) | `session[]` | R |
| `lab:pause` | `pause(id)` | session `id` | `session` (`status: 'paused'`) | R, cancelled |
| `lab:resume` | `resume(id)` | session `id` | `session` | R |
| `lab:cancel` | `cancel(id)` | session `id` | `session` (`status: 'cancelled'`) | R, cancelled |
| `lab:retryAgent` | `retryAgent(sessionId, agentId)` | `sessionId`, `agentId` | `agent` | K |
| `lab:remove` | `remove(id)` | session `id` | `{ deleted }` | R |

`agent` and `swarm` share this channel set: both are run through the same orchestrator; the session mode and `maxAgents` determine single-agent vs multi-agent execution. No separate agent/swarm channels exist in the lock.

### `review`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:reviewGenerate` | `reviewGenerate(params)` | `params` | `result` (literature review) | K |
| `lab:reviewList` | `reviewList()` | — | `result[]` | R |
| `lab:reviewGet` | `reviewGet(id)` | `id` | `result` | R |
| `lab:reviewExport` | `reviewExport(id, format)` | review `id`, `format` | `{ content, mimeType, filename, binary? }` | X |

### `gaps`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:gapsAnalyze` | `gapsAnalyze(params)` | `params` | `result` with `gaps: [{ kind, ... }]`; `kind ∈ { acknowledged, inferred, speculative }` | K |
| `lab:gapsList` | `gapsList()` | — | `result[]` | R |
| `lab:gapsGet` | `gapsGet(id)` | `id` | `result` | R |

### `compare`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:compare` | `compare(params)` | `params` | `result` (comparison) | K |
| `lab:compareGet` | `compareGet(id)` | `id` | `result` | R |
| `lab:compareList` | `compareList()` | — | `result[]` | R |

### `verify`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:verify` | `verify(params)` | `params` | `result` with verdicts ∈ `{ supported, partially-supported, contradicted, context-dependent, insufficient-evidence }` | K |
| `lab:verifyGet` | `verifyGet(id)` | `id` | `result` | R |
| `lab:verifyList` | `verifyList()` | — | `result[]` | R |

### `citations`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:citationsBuild` | `citationsBuild(params)` | `params` | `result` (citation network) | K |
| `lab:citationsNeighborhood` | `citationsNeighborhood(params)` | `params` with node id | `{ nodes, edges }` | R |
| `lab:citationsTimeline` | `citationsTimeline(params)` | `params` | timeline result | R |
| `lab:citationsGet` | `citationsGet(id)` | `id` | `result` | R |

### `questions`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:questionsGenerate` | `questionsGenerate(params)` | `params` | `result` with question `level` ∈ `{ foundational, intermediate, advanced, experimental, engineering, theoretical, interdisciplinary }` | K |
| `lab:questionsSave` | `questionsSave(params)` | `params` | saved `result` | X |
| `lab:questionsList` | `questionsList()` | — | `result[]` | R |
| `lab:questionsGet` | `questionsGet(id)` | `id` | `result` | R |

### `chat`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:chatNew` | `chatNew(params)` | `params` (scope, title, projectId) | `{ id, conversationId, createdAt, kind: 'chat', scope, turns: [], messages: [], evidence: [] }` (`chat.js:399-408`) | X |
| `lab:chatAsk` | `chatAsk(params)` | `{ conversationId, question, signal? }` (`chat.js:415-416`) | `{ id, turnId, conversationId, createdAt, question, text, analysis, passages, citations, evidence, unavailable, stages, offline, truncated, insufficient, cancelled: false }` (`chat.js:694-717`) | C |
| `lab:chatHistory` | `chatHistory(id)` | conversation `id` | `{ id, conversationId, createdAt, updatedAt, scope, messages, turns, evidence }` (`chat.js:780-793`) | R |
| `lab:chatCancel` | `chatCancel(id)` | conversation `id` | `{ cancelled, conversationId }` (`chat.js:798-803`) | R |
| `lab:chatList` | `chatList()` | — | conversation summaries (`chat.js:806+`) | R |

### `notebook`

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:noteCreate` | `noteCreate(params)` | `params` | note `result` | X |
| `lab:noteUpdate` | `noteUpdate(id, patch)` | note `id`, `patch` | updated note | X |
| `lab:noteList` | `noteList(params)` | `params` | note[] | R |
| `lab:projectCreate` | `projectCreate(params)` | `params` | project `result` | X |
| `lab:projectList` | `projectList()` | — | project[] | R |
| `lab:reportCreate` | `reportCreate(params)` | `params` | report `result` | X |
| `lab:reportUpdate` | `reportUpdate(id, patch)` | report `id`, `patch` | updated report | X |
| `lab:reportList` | `reportList(params)` | `params` | report[] | R |
| `lab:reportExport` | `reportExport(id, format)` | report `id`, `format` | `{ content, mimeType, filename, binary? }` (`exports.render`, lock line 101) | X |

`format` is one of `markdown, pdf, docx, bibtex, ris` (`EXPORT_FORMAT_LIST`, `contracts.js:139-142`).

### Cross-cutting

| Channel | Bridge method | Request | `data` | Errors |
| --- | --- | --- | --- | --- |
| `lab:openDocument` | `openDocument(documentId, location)` | `documentId`, `location` | navigation ack (shape not fixed by the lock) | R |

### `lab:event` — main → renderer broadcast

Not an `invoke` channel. Only the main-process seam sends it; the renderer subscribes through `window.flipbook.lab.onEvent(handler)` (bridge method `onEvent`). Payload (lock line 83):

```js
{ sessionId, type, payload }
```

`type` is one of the `EVENT` values listed above. `type: 'progress'` carries a stage name and real counters — no simulated percentage; `type: 'error'` carries the failure `code` and `message`. Events are also persisted via `store.appendEvent`, so a late subscriber can reconstruct state with `lab:get`.

## Cancellation conventions

- Internal async work accepts an `AbortSignal`-like object as `options.signal`: `{ aborted: boolean, addEventListener?, removeEventListener? }`; implementations check `signal.aborted` between unit operations (lock rule 5). This object is **not** sent over IPC (its methods are not structured-cloneable) — it is wired in the main process by the seam.
- Renderer cancellation uses channels: `lab:cancel(sessionId)` for a session, `lab:chatCancel(conversationId)` for a chat turn. A cancelled turn resolves normally as `{ ok: false, code: 'cancelled', message: 'Generation stopped.', ..., cancelled: true }` (`chat.js:743-766`), not as a rejected promise.
- A second `lab:chatAsk` on the same conversation supersedes and cancels the first (`chat.js:438-439`).
- Cooperative cancel preserves work already emitted as events/evidence; after a cancel the client must render partial results, not a blank state.

## Seam invariant

- Exactly **one** `ipcMain.handle` registration per `lab:*` channel, all in `main/research-lab/ipc.js`. Registering a second handler on an occupied channel throws at runtime and breaks startup; this is why the `lab:` namespace is exclusive (cf. `main/knowledge/ipc.js:15-18`).
- `main/research-lab/ipc.js` is the only privileged boundary. Renderer modules use `window.flipbook.lab` and never call `ipcRenderer` directly (lock lines 106–110). It validates nothing about business data: the renderer passes identifiers; the main-process service re-resolves and re-verifies them.
- `lab:event` is the single broadcast channel. Lower layers report through an injected `broadcast` callback (`createLabOrchestrator({ ..., broadcast, ... })`); only the seam sends it to `webContents`.
- Activation is additive and reversible: removing the central registrations (`ipc.js`, `preload.js`, `index.html`, `app.js`) leaves the subsystem inert with no schema change.

## Feature → channel map

| # | Feature (`FEATURES`) | Channels |
| --- | --- | --- |
| 1 | `agent` | `lab:status`, `lab:start`, `lab:get`, `lab:list`, `lab:pause`, `lab:resume`, `lab:cancel`, `lab:retryAgent`, `lab:remove`; progress via `lab:event` |
| 2 | `swarm` | same run channels as `agent`; progress via `lab:event` |
| 3 | `review` | `lab:reviewGenerate`, `lab:reviewList`, `lab:reviewGet`, `lab:reviewExport` |
| 4 | `gaps` | `lab:gapsAnalyze`, `lab:gapsList`, `lab:gapsGet` |
| 5 | `compare` | `lab:compare`, `lab:compareGet`, `lab:compareList` |
| 6 | `verify` | `lab:verify`, `lab:verifyGet`, `lab:verifyList` |
| 7 | `citations` | `lab:citationsBuild`, `lab:citationsNeighborhood`, `lab:citationsTimeline`, `lab:citationsGet` |
| 8 | `questions` | `lab:questionsGenerate`, `lab:questionsSave`, `lab:questionsList`, `lab:questionsGet` |
| 9 | `chat` | `lab:chatNew`, `lab:chatAsk`, `lab:chatHistory`, `lab:chatCancel`, `lab:chatList` |
| 10 | `notebook` | `lab:noteCreate`, `lab:noteUpdate`, `lab:noteList`, `lab:projectCreate`, `lab:projectList`, `lab:reportCreate`, `lab:reportUpdate`, `lab:reportList`, `lab:reportExport` |

Cross-cutting: `lab:openDocument` (navigation), `lab:event` (broadcast). Total: 45 invoke channels (`status/start/get/list/pause/resume/cancel/retryAgent/remove` + `4 review` + `3 gaps` + `3 compare` + `3 verify` + `4 citations` + `4 questions` + `5 chat` + `9 notebook` + `openDocument`) plus 1 broadcast channel.
