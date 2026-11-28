# Unified Discovery IPC — API reference

Binding source: `main/discovery-unified/ipc-contract.js` (frozen `CHANNELS`, `EVENTS`, `ERROR_CODES`, `LIMITS`, param `RULES`). Registration: `main/discovery-unified/integration.js`. Renderer bridge: `preload.js:966-995` → `window.flipbook.unifiedDiscovery`. Every method is `ipcRenderer.invoke(channel, params)`; progressive updates arrive on the push channel `unified:event` via `subscribe(handler)`. Params marked **TO BE WIRED** describe the contract target that the current handler does not yet read.

## Envelope and limits

Success `{ ok: true, channel, data, warnings: string[] }` · Error `{ ok: false, channel, error: { code, message, details? }, warnings: [] }`. Streaming calls ack immediately with `{ ok:true, channel, data:{ streaming:true, eventChannel:'unified:event' }, warnings:[] }`, then emit event envelopes on the push channel. `warnings` is capped at 20 strings; `error.message` at 500 chars; `error.details` is sanitized (forbidden keys dropped, unsafe URLs blanked).

Error codes: `invalid_params`, `unknown_channel`, `forbidden_field`, `unsafe_url`, `cancelled`, `timeout`, `source_unavailable`, `rate_limited`, `not_found`, `license_restricted`, `evidence_required`, `internal`. `validateParams()` additionally reports path codes `required`, `type`, `too_short`, `too_long`, `range`, `enum`, `unknown_field`, `unsafe_url`, `forbidden_field`, `evidence_required`; `search` folds these into `invalid_params` with joined messages. Forbidden at any depth: credentials, tokens, file paths, proxy/TLS flags, `availability`, paywall/DRM overrides (set `FORBIDDEN_KEYS`, `ipc-contract.js:135-142`).

Limits (`ipc-contract.js:87-99`): `query` 200, `url` 2048, `id` 160, `searchId` 80, `slug` 64, `note` 2000, `anyBytes` 4096, `maxSources` 26, `maxDocuments` 100, `maxNodes` 500, `maxSettingsKeys` 100. Derived caps: `expanded` ≤8; operator arrays ≤5 / `site` ≤8; `limit` 1–50, `offset` 0–10000; `maxDepth` 0–4; graph-expand `maxNodes` 1–200, `hops` 1–2; history `limit` 1–100.

## Channels

### `unified:search` — federated search (streaming)
Params: `text` string 1–200 **required**; `expanded` string[≤8]; `intent` enum `keyword|semantic|question|entity` (default `keyword`); `operators` object `{ exact:string[≤5], exclude:string[≤5], site:domain[≤8], author:string≤100, yearFrom:int 1000–2200?, yearTo:int 1000–2200? }`; `filters` object `{ kind:enum(KINDS)?, yearFrom?, yearTo?, openAccess:bool, source:slug?, license:string≤64, availability:enum(AVAILABILITY)? }`; `scope` `all|external|library`; `sources` slug[≤26]; `sort` `relevance|date|citations|title`; `advanced` any (≤4096B); `limit` int 1–50 (20); `offset` int 0–10000 (0); `searchId` string≤80?; `force` bool.
Full `validateParams`+`sanitizeParams`; rejects private-range `site` hosts with `unsafe_url`. Returns streaming ack; emits `status/results/dedupe/ranked/done/error`.

### `unified:cancel` — abort a search
Params: `searchId` string 1–80 **required**. Returns `{ cancelled:boolean }`. Errors: `cancelled`, `invalid_params`. Handled via `federated.cancel(searchId)`; renderer-destroy also aborts.

### `unified:sources` — list connectors and honest availability
Params: `category` `all|scientific|books|general|additional` (default `all`); `refresh` bool (**TO BE WIRED** — ignored by handler). Returns connector array. No validation wrapper.

### `unified:status` — search/source/import/graph status snapshot
Params: `searchId` string≤80? (**TO BE WIRED** — unused); `scope` `all|search|sources|import|graph`. Merges `federated.status()` + `metrics.snapshot()` + `{scope}`.

### `unified:import` — import one discovered document
Params: `id` string 1–160 **required**; `source` slug **required**; `format` `pdf|epub|source_link|preview` (default `source_link`); `targetFolderId` string≤80? (**TO BE WIRED**); `searchId` string≤80? (**TO BE WIRED**). Handler requires injected `getDocument(id)` → `not_found` if absent; `license_restricted` when import throws `LICENSE_RESTRICTED`; forwards `result.warnings`. Needs injected `http/extract/indexer` — under-wired without them.

### `unified:recommendations` — related documents
Params: `documentId` string≤160?; `limit` 1–50 (10); `strategy` `semantic|coCitation|profile|hybrid` (hybrid); `excludeIds` id[≤50]. **TO BE WIRED**: handler reads `userId` (off-contract) and ignores `documentId`/`excludeIds`.

### `unified:feedback` — record relevance signal
Params: `documentId` string 1–160 **required**; `kind` `relevant|irrelevant|saved|opened|dismissed` **required**; `searchId` string≤80?; `score` number −1..1?; `note` string≤2000; `source` slug?. Persists via `store.feedback.record` when available.

### `unified:graph-build` — build evidence-backed graph
Params: `searchId` string≤80?; `documentIds` id[≤100]; `roots` `{id:string required, kind:enum(NODE_KINDS)?}`[≤25]; `maxNodes` int 1–500 (150); `maxDepth` int 0–4 (2); `includeCitations` bool (true); `evidenceRequired` const-true — cannot be disabled (`evidence_required`). **TO BE WIRED**: handler only reads `documentIds`/`documents`(off-contract)/`searchId`; ignores `roots`, `maxNodes`, `maxDepth`, `includeCitations`, `evidenceRequired`. Caches by `searchId || 'adhoc'`.

### `unified:graph-expand` — grow one neighbourhood
Params: `graphId` string 1–80 **required**; `nodeId` string 1–160 **required**; `maxNodes` int 1–200 (50); `hops` int 1–2 (1); `relationTypes` enum(`cites|related|authored|published_at|part_of|same_as|derived_from|extends`)[≤8]. **TO BE WIRED**: handler instead requires off-contract `graph` + `nodeId`, uses `depth` not `hops`, and ignores `graphId`/`maxNodes`/`relationTypes`.

### `unified:graph-filter` — filter an existing graph
Params: `graphId` string 1–80 **required**; `kinds` enum(NODE_KINDS)[≤10]; `relationTypes` enum[≤8]; `minWeight` number 0–1 (0); `sourceIds` slug[≤26]; `query` string≤200; `maxNodes` int 1–500 (150). NODE_KINDS: `topic, book, paper, author, researcher, institution, technology, discipline, collection, citation`. **TO BE WIRED**: handler requires off-contract `graph` + `filters` and ignores every schema field.

### `unified:settings-get` — read unified settings
Params: `keys` string[≤100] (default `[]`). **TO BE WIRED**: handler reads singular `key` and returns `settings.get(key)`, ignoring `keys`.

### `unified:settings-set` — write unified settings
Params: `patch` dict ≤100 keys, values any ≤4096B **required** (forbidden keys rejected); `revision` int ≥0?. **TO BE WIRED**: handler reads `key`/`value` and ignores `patch`/`revision`; returns `{saved:boolean}` and `{saved:false}` when no settings bridge is injected.

### `unified:history` — recent search history
Params: `action` `list|get|delete|clear` (list); `id` string≤160?; `limit` 1–100 (20); `offset` 0–10000; `query` string≤200. **TO BE WIRED**: handler only uses `limit`; ignores `action`/`id`/`offset`/`query` and returns `store.searchHistory.recent(limit)` (or `[]` without a store).

## `unified:event` payloads

Every event is a full envelope (`{ok:true, channel:<origin channel>, data:<event>, warnings:[]}`) or `{ok:false, error:{code,message}}`. `data.type` from `EVENTS.types` (`status|results|dedupe|ranked|done|error`); `status` values from `EVENTS.statuses` (`searching|complete|failed|unavailable|cancelled`); task/source states from `EVENTS.states` (`queued|running|cancelling|cancelled|complete|failed`). Shapes per `contracts.makeSearchEvent`:

- `status` `{type:'status', source, status, count?, ms?, error?}`
- `results` `{type:'results', source, documents: UnifiedDocument[]}`
- `dedupe` `{type:'dedupe', removed:number}`
- `ranked` `{type:'ranked', documents: UnifiedDocument[]}`
- `done` `{type:'done', total:number, elapsedMs:number, partial:boolean}`
- `error` — declared in `EVENTS.types`, delivered as an error envelope; not produced by `makeSearchEvent`.

## Worked examples

**Search + progressive events**
```js
const ud = window.flipbook.unifiedDiscovery;
const off = ud.subscribe((env) => {
  if (env.ok && env.data?.type === 'results') render(env.data.documents);
  if (env.ok && env.data?.type === 'done') console.log(env.data.total, env.data.partial);
  if (!env.ok) showError(env.error.code);           // e.g. unsafe_url
});
const ack = await ud.search({ text: 'graph indexing', scope: 'all', limit: 20 });
ack.data.streaming === true;                        // events follow; off() when done
```

**Graph build → expand**
```js
const built = await ud.graphBuild({ searchId: sid, documentIds: ids, maxNodes: 150 });
// TO BE WIRED: pass the built graph as `graph` + nodeId until graphId is honoured
const grown = await ud.graphExpand({ graph: built.data, nodeId: built.data.nodes[0].id, depth: 1 });
```

**Settings get/set**
```js
const cur = await ud.settingsGet({ keys: ['discovery.view'] }); // TO BE WIRED: handler reads `key`
await ud.settingsSet({ patch: { 'discovery.view': 'grid' }, revision: cur.data?.revision ?? null });
```

**Import**
```js
const res = await ud.import({ id: doc.id, source: doc.source, format: 'preview', targetFolderId: null });
if (!res.ok && res.error.code === 'license_restricted') showLicense();
```

**Cancellation**
```js
await ud.search({ text: 'wide query', searchId: sid });
await ud.cancel({ searchId: sid });   // {ok:true, data:{cancelled:true}}
// a status event with status:'cancelled' arrives on unified:event
```
