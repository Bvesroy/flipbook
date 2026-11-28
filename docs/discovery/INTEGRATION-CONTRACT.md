# FDE Renderer ↔ Main Integration Contract

**Status:** binding interface lock for the two implementation owners (frontend = `renderer/discovery-v2/**`, backend = `main/discovery-unified/**`). Authority is the existing code cited below. This document adds no new channels, dependencies, or script tags.

## 1. Exact renderer bridge

`window.flipbook.unifiedDiscovery` is created in `preload.js:966-995`. It is an **object of plain async methods**, not an `ipcRenderer.invoke` facade — there is no `.invoke` member. The canonical method/channel mapping is the frozen `CHANNELS` table in `main/discovery-unified/ipc-contract.js:27-41`:

`search`, `cancel`, `sources`, `status`, `import`, `recommendations`, `feedback`, `graphBuild`, `graphExpand`, `graphFilter`, `settingsGet`, `settingsSet`, `history`, plus `subscribe(handler)` for the `unified:event` push channel. `bridge.channels` and `bridge.events` mirror these names — never hardcode a different spelling. Main registers all 13 handlers in one loop at `integration.js:321-375` via the single additive call in `main/ipc.js:3868-3900`. A second `ipcMain.handle` on an occupied channel throws at startup.

**Envelope:** every method and every pushed chunk returns `{ok:true, channel, data, warnings:[]}` or `{ok:false, channel, error:{code,message,details?}, warnings:[]}` (`ipc-contract.js:579-604`). `warnings` is a bounded string array. Unwrap rules implemented in `core/bootstrap.js:104-165`: `ok === false` is a hard failure; warnings are appended to `state.warnings`; `data`/`value` are the payload. `search` is a one-shot invoke that returns `{streaming:true, eventChannel:'unified:event'}` — results arrive only as pushes (`integration.js:154-179,343-369`).

**Schema vs handler authority:** `RULES` (`ipc-contract.js:286-401`) validates params; the frozen schemas now match handler shapes: `graphExpand` takes `{graphId,graph,nodeId,depth,...}`, `graphFilter` takes `{graphId,graph,filters,...}`, `settingsGet` takes `{keys,key}`, `settingsSet` takes `{patch,key,value,revision}`. The renderer supplies both schema fields and handler fields so either layer remains compatible.

## 2. Action → bridge translation, pushes, graph state

All FDE actions in `core/bootstrap.js` now use `call(name, params)`, which prefers `ipc[name](params)` and falls back to `ipc.invoke(channels[name], params)`. The legacy `discovery:*` strings are gone. Mapping:

| Action | Bridge method | Notable params |
|---|---|---|
| `search` | `search` | query object + generated `searchId` |
| `cancel` | `cancel` | `{searchId}` |
| `importDocument` | `import` | `{id,source,format,targetFolderId,searchId}` — never the whole card |
| `bookmark`/`addToCollection`/`addToReadingList`/`feedback` | `feedback` | `{documentId,kind,searchId,source,score,note}` |
| `findSimilar` | `recommendations` | `{documentId,limit,strategy,excludeIds}` |
| `exploreConnections` | `graphBuild` | `{searchId,documentIds,roots,maxNodes,maxDepth,includeCitations,evidenceRequired}` |
| `expandConcept` | `graphExpand` | `{graphId,graph,nodeId,depth,maxNodes}` |
| `filterGraph` / `graph:filter` | `graphFilter` | `{graphId,graph,filters,maxNodes}` |
| `history` | `history` | `{action:'list',limit,offset,query}` |
| `getSettings`/`setSettings` | `settingsGet`/`settingsSet` | `{keys}` / `{patch}` (+ handler aliases) |

`download` remains a legacy-only action: `unified:*` has no download channel. It keeps the availability gate and must not invent one.

**Push events.** `subscribe(handler)` returns an unsubscribe function. `adapter.js` subscribes once at load; `ingest()` unwraps each `{ok,data}` envelope, writes `status`/`results`/`dedupe`/`ranked`/`done` into state, and — newly — handles the `error` event type. On `results`: append with fingerprint dedupe. On `ranked`: replace results. On `done`: `status = partial ? 'partial' : 'complete'` with a real summary. A `terminal` flag prevents late chunks after cancel/failure from resurrecting a completed state; `searchId` is captured from the first `status` chunk so `cancel` targets the live run.

**Graph state.** `graphBuild` resolves to `{nodes,edges}` — never a fabricated view model. `applyGraph()` merges nodes/edges by identity into `state.graph`, emits a `graph` bus event, and is reused by expand/filter so the graph grows additively. Every edge carries named evidence; unevidenced edges are rejected by `graph/builder.js`. No node or edge is synthesized by the renderer.

## 3. Views and visualization supply

`FDE.mount(host, bridges)` returns `{destroy,on,off,setState,attachViews,ingest,actions,state,views}` (`bootstrap.js`). `adapter.js:activate()` now calls `attachAdvancedViews()` after mount: it creates `createGraphView`, `createHybridView`, and `createViewSwitcher`, supplies them with the live `state`/`actions`/settings bridge, attaches graph+hybrid via `attachViews()`, and inserts the switcher as the first child of the host. The switcher persists only through the settings bridge (`discovery.v2.view`) — no `localStorage`. All eight visualization descriptors remain reachable through `FDE.createVisualization` (`visualizations/index.js:9-18,42-52`). Selection is synchronized by the single `state.subscribe` in `bootstrap.js`, which pushes `(results, graph)` to every attached view.

## 4. Error / cancellation / progressive rendering

- Never block the result stream on graph work: `graphBuild`, `recommendations`, `history`, `settings` are separate post-processing calls.
- `search` returns immediately with `{streaming:true}`; render progressively as chunks arrive.
- Cancellation is cooperative (`AbortController` per invoke, aborted on sender destroy). After cancel keep emitted results visible, set `status='cancelled'`, ignore late `results`/`ranked`/`done`.
- Failures are classified once in main; the renderer shows `error.code`/`message` verbatim and never fabricates scores or percentages. `partial:true` at `done` means some source failed — show real counts from `progress`.
- Warnings from legal/import paths must be displayed, never dropped.

## 5. Preservation constraints

Strictly additive. No new npm dependencies, no new IPC channels, no new settings store, no `localStorage` writes by FDE. No edits to the legacy discovery hub, `main/discovery/**`, `main/research/**`, `renderer/graph/**`, or `renderer/tabs/document-pane.js`. No changes to `renderer/index.html` script tags — `discovery-v2/fde-bundle.js` and `adapter.js` are already linked. Never remove Leon Vasari effects, PanelUI, settings invariants, or the St.PageFlip page-turn (`AGENTS.md` invariants 1–4). After editing any `renderer/discovery-v2/**` source, regenerate `renderer/discovery-v2/fde-bundle.js` with `node tools/build-fde-bundle.js`; never hand-edit the bundle.

## 6. Acceptance

`search` fires on the injected bridge; `state.graph` is non-null after `graphBuild`; all three views and eight visualization modes are reachable; warnings survive; cancel leaves a non-spinning partial result; and `test:leon-vasari`, `test:panelui`, `test:settings`, `test:discovery` stay green.
