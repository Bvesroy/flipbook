# Unified Discovery Engine — Additive Federation Architecture

- **Status:** Accepted design lock (Cluster 1 interface lock); implementation owned by Clusters 2–9.
- **Date:** 2026-11-25
- **Owner:** architecture-designer
- **Scope:** federate four **existing** discovery stacks without replacing, renaming, or disabling any of them.
- **Interface authority:** `contracts/INTERFACE.md` (swarm run root) — schema §1, connector §2, progressive events §3, query §4, ranking §5, graph §6, IPC §7, renderer §8, import §9.
- **Ownership authority:** `contracts/OWNERSHIP.md` — Cluster 1 at :11–17; rules at :95–101.

## 0. Evidence convention

Every statement below about existing code cites a **file:line in the two pre-implementation audits**:

| Alias | Full audit path |
|---|---|
| `AD:n` | `reports/flipbook-discovery-swarm-1795584574/reports/ARCHITECTURE-AUDIT-DISCOVERY.md:n` |
| `AP:n` | `reports/flipbook-discovery-swarm-1795584574/reports/ARCHITECTURE-AUDIT-PRESERVATION.md:n` |
| `I:§n` | `reports/flipbook-discovery-swarm-1795584574/contracts/INTERFACE.md` section n |
| `O:n` | `reports/flipbook-discovery-swarm-1795584574/contracts/OWNERSHIP.md:n` |

Audits are read-only observations dated 2026-11-25 (`AD:3`, `AP:3`). Statements about the **new** layer are design proposals derived from the interface lock, not claims about inspected source. Local metadata verified directly during design: `package.json` declares `"license": "MIT"` and `"private": true`, and a `LICENSE` file exists at repo root.

## 1. Structural fact and decision

Four unrelated stacks coexist and share a connector registry but **not** IPC, state, or storage: (A) discovery hub `main/discovery/` + `renderer/discovery-hub.js` on `discoveryHub:*`; (B) research catalogue `main/research/` + `renderer/discovery.js` on `discovery:*`; (C) universal local FTS index `main/search/` on `search:*`; (D) LDR bridge `main/ldr/` on `ldr:*` used by the hub's `engines` pane (`AD:5–11`, `AP:10`). The upgrade must federate A+B+C+D without replacing any (`AD:11`).

**Decision:** add a fifth, inert-by-default federation layer in **new directories only** — `main/discovery-unified/` and `renderer/discovery-v2/` (`I:6–13`, `O:14`, `O:68`). All new main modules are pure CommonJS with exported factories callable in plain Node (`O:98–100`). No new npm dependencies, no `npm install` (`O:99`). The existing four stacks keep their own channels, stores, renderer surfaces, and tests; the federation layer *reads* them through adapters and returns `UnifiedDocument` (`I:1`). Orchestrator-owned shared files receive only the additive registration lines it chooses to land (`O:6–9`, `AP:33`).

## 2. Topology

```mermaid
flowchart TB
  subgraph UI["Renderer — existing, read-only"]
    HUB["renderer/discovery-hub.js<br/>discoveryHub:* · 3580 lines · AD:14,28"]
    RD["renderer/discovery.js<br/>discovery:* · 1427 lines · AD:14"]
    GRAPH["renderer/graph/* Canvas 2D<br/>AP:19"]
  end

  subgraph V2["NEW renderer/discovery-v2/ — additive"]
    V2UI["mount(host) / destroy() / on(event,fn)<br/>standard · graph · hybrid · I:8"]
    VM["progressive event bridge + virtualization<br/>no scores computed here"]
  end

  subgraph MAIN["Main process — existing, read-only"]
    A["A · main/discovery/*<br/>createDiscoveryService / createHubSearch<br/>AD:21-24"]
    B["B · main/research/*<br/>registry 26 connectors · normalizer · graph<br/>recommendations · AD:15,25-26,32"]
    C["C · main/search/*<br/>SQLite FTS5 sx_* tables · AD:16,27,33"]
    D["D · main/ldr/*<br/>15 engine descriptors · retry/circuit<br/>AD:17,36"]
    E["Shared authorities<br/>settings AP:28 · main/graph AP:19<br/>ingest AP:25 · store AP:22"]
  end

  subgraph NEW["NEW main/discovery-unified/ — additive, inert until registered"]
    CON["contracts.js + schema.json + constants.js<br/>I:1-6 · O:14-15"]
    ADAPT["connectors/adapters<br/>A · B · C · D"]
    Q["query/ + semantic/ + ranking/<br/>I:4-5"]
    SVC["service/ composition root<br/>workflow · store · runtime · resilience"]
    SUP["perf · budget · analytics · telemetry · security<br/>prompts · migrations"]
    IPC["ipc-contract.js → discovery:* federation handlers<br/>I:7"]
  end

  V2UI --> VM --> IPC
  IPC --> SVC
  SVC --> CON
  SVC --> ADAPT
  ADAPT --> A
  ADAPT --> B
  ADAPT --> C
  ADAPT --> D
  SVC --> Q
  SVC --> SUP
  SVC --> E
  VM -. events .-> V2UI
  IPC -. event relay .-> VM
  HUB --- A
  RD --- B
  GRAPH --- E
  V2UI -. does not replace .-> HUB
```

The dotted lines are the only contact with existing renderer surfaces: no existing view is disabled, and the 3D Book View, Multi-Feature View, page-turn, PDF reader, and existing graph remain intact (`I:147–148`, `AP:5–19`).

## 3. Module boundaries

### 3.1 `main/discovery-unified/*`

| Module / directory (owner) | Responsibility | Boundary rule |
|---|---|---|
| `contracts.js`, `constants.js` (type-system-architect, `O:14`) | `UnifiedDocument`, connector contract, channel/constant vocabulary (`I:1–2,7`) | Pure data/functions; no I/O; append-only if pre-existing |
| `schema.json`, `schemas/` (tool-schema-designer, `O:15`) | machine-checkable shape of the schema and envelopes | Validation only; never mutates documents |
| `connectors/` (api-integrator, `O:33`) | adapters over A/B/C/D plus optional **new** source files | Never edits `main/research/sources/index.js` (`I:11–13`); each adapter honours `signal`, `timeoutMs`, rate limits (`I:2`) |
| `query/`, `semantic/` (`O:20–21`) | query expansion/intent/operators and similarity features | Produce factors; no IPC, no fetch |
| `ranking/` (`O:22`) | configured weighted score + `explanations[]`, `wC <= 0.10` (`I:5`) | Pure function of documents + config |
| `store/`, `store/migrations/` (`O:62–63`) | new federation tables, cursor/checkpoint state, saved graphs | Never writes existing `main/graph` or `sx_*` tables (`AD:16`, `AP:19`) |
| `workflow/`, `prompts/` (`O:19`) | orchestration steps and prompt templates | No credentials; injected model calls |
| `runtime/`, `resilience/`, `perf/`, `budget/` (`O:39–42`) | concurrency, cancellation, backoff, lazy expansion budgets, cost caps | No renderer imports |
| `security/`, `telemetry/`, `analytics/` (`O:55,78,23`) | URL/authorization guard, redacted events, metrics | No raw stacks, keys, or excerpts across IPC (cf. `AD:26` URL guard) |
| `service/` (`O:31`) | **only** composition root; wires adapters → query → rank → store → broadcast | Lower layers import downward only; only service broadcasts |
| `ipc-contract.js` (api-designer, `O:17`) | canonical `discovery:*` federation handlers, `{ok,data,error,warnings}` | Never throw across IPC (`I:7`); no duplicate `ipcMain.handle` (`AD:24`, shared knowledge 2026-11-24) |

### 3.2 `renderer/discovery-v2/*` (frontend-specialist, `O:68`)

- Presentation only: `mount(host)`, `destroy()`, `on(event, fn)` and three synchronized views `standard`, `graph`, `hybrid` (`I:8`).
- Consumes only `window.flipbook.discovery*` federation channels; computes **no** scores, verification, ranking, or legal/availability decisions (`I:5`, `AP:28`).
- Settings via the existing descriptor bridge (`AP:28`); **no new localStorage keys and no new settings store** (`AP:28`). Settings descriptors may be added only by the settings authority, with `unavailable: { reason }` where the engine does not consume a value (observed pattern in `main/settings/descriptors/discovery.js`).
- Virtualized lists and lazy Canvas updates; no outer click interceptors over page-turn (`AP:13`) and no override of existing graph globals `window.KnowledgeGraph` / `window.FlipbookGraph` or `window.KnowledgeEvolutionGraph` (`AP:19`).
- Reuses the existing Canvas 2D graph model/layout idioms rather than introducing a graph library — there is none in the repo (`AP:19`).

## 4. Exact data flow — federated search

1. Renderer emits `discovery:search` with the query model (`I:4`): `text`, `expanded`, `intent`, `operators`, `filters`, `scope`, `sources`, `sort`, `advanced`.
2. `ipc-contract.js` validates against `schema.json`, returns `{ok:false,...}` on invalid input without throwing (`I:7`), and calls the `service/` root with injected `signal`.
3. `query/` expands and classifies; `scope` selects adapter sets: `library` → C (`main/search/` FTS5, `AD:16,27`); `external` → B registry (`AD:25`) and D engines (`AD:17`); `all` → A hub fan-out (`AD:23`) plus B/C/D. Source lists default to all enabled (`I:4`), constrained by the existing enabled-source descriptors (`AD:14`, `AP:28`).
4. Adapter A invokes existing `createHubSearch(...).search()` (`AD:23`) — its parse→cache→pool fan-out→merge/filter/sort→intelligence pipeline (`AD:23`) is reused, including the 6-slot pool, 100-entry/15-min LRU, 9 s leg timeout and slow-leg 3 s signal (`AD:36`).
5. Adapter B invokes `main/research/sources/index.js` `run(capability, ctx, params, {only, limit, concurrency}) → {records, requested, results, failed}` (`AD:25`) with registry `pool`/`hydrate` (`AD:25`); connector contract and 15 s / 2-backoff retry remain the source's own (`AD:36`). Adapter C queries the local index and maps `sx_*` rows to the universal result shape (`AD:16,33`). Adapter D calls existing LDR engines/services with their full-jitter 429/5xx retry, robots cache and circuit breaker (`AD:17,36`).
6. Each adapter `normalize()`s into `UnifiedDocument` (`I:1`) preserving the untouched payload in `raw`; canonical-field naming follows the existing paper normalizer's id/doi/arxivId/pmid/pmcid/openalexId set (`AD:32`).
7. Ranking computes the weighted score from query, semantic, title/abstract, full-text, recency, citations (`wC <= 0.10`), source reliability, kind, interest, history (`I:5`) and attaches `explanations[]`. `discovery:*` research ranking and recommendation primitives are reused, not reimplemented (`AD:15,26`).
8. `discovery:graph-build` / `discovery:recommendations` are separate post-processing calls so the result stream is never blocked by graph work (`I:7`).

### Progressive events (`I:3`)

| Order | Event | Meaning |
|---|---|---|
| 1..n | `{type:'status', source, status:'searching'\|'complete'\|'failed'\|'unavailable'\|'cancelled', count?, ms?, error?}` | one per adapter leg; real counts only |
| interleaved | `{type:'results', source, documents:[...]}` | streamed as each adapter yields; renderer paints immediately |
| after fan-out | `{type:'dedupe', removed:number}` | count of fingerprint collisions (`I:1`) |
| before terminal | `{type:'ranked', documents:[...]}` | scored + explanations |
| terminal | `{type:'done', total, elapsedMs, partial:boolean}` | `partial=true` if any leg failed/unavailable/cancelled |

No synthesized percentage: named stages plus real reported counters, indeterminate activity marker, and elapsed time from real timestamps only (shared-knowledge 2026-11-24, ux-reviewer). Cancellation via `discovery:cancel` is cooperative and preserves results already streamed. Terminal states (`complete|failed|unavailable|cancelled`) all receive a status word. `discovery:status` reports adapter health (`health(ctx)`, `I:2`).

## 5. Graph building from evidence

Nodes/edges follow `I:6`: node `{id,kind,label,source,evidence,props}`; edge `{id,source,target,type,weight,evidence}` with types `cites|related|authored|published_at|part_of|same_as|derived_from`. **Invariant: every edge MUST cite metadata in `UnifiedDocument.raw` or extracted text; no fabricated edges** (`I:6`).

Pipeline: `discovery:graph-build` → select documents from the federation store → candidate edges from `raw` identifiers/references (`I:1` `identifiers`, `references`, `relations`) and from existing research graph/citation data (`AD:15,26`) → validate each candidate against an evidence locator (field path or text span) → reject without evidence → persist to **new** federation tables. The existing graph schema/vocabulary (11 node kinds, 13 edge kinds, directed/inferred; `AP:19`) is a naming reference, not a write target. Rendering reuses the custom Canvas 2D approach of `renderer/graph/{model,layout,canvas,view}.js` (`AP:19`) with no new library.

`discovery:graph-expand` and `discovery:graph-filter` (`I:7`) drive lazy growth: only the clicked node's neighbourhood is materialized, under the `perf/` budget (`O:40–41`). `renderer/discovery-v2/` never invents an edge or a weight; it renders the evidence string on demand. The separate knowledge-evolution graph remains uncollided (`AP:19`).

## 6. Recommendations

`discovery:recommendations` returns ranked `UnifiedDocument[]` + `explanations[]` (`I:1,5,7`) computed in main from: existing research recommendations/profile primitives (`AD:15,26`), existing search history (`AD:16`), and explicit `discovery:feedback` signals (`I:7`). No renderer-side scoring. Profile/history writes go to federation store tables; the research catalogue and `sx_history` remain owned by their original modules (`AD:16,26`).

## 7. Import

`discovery:import` returns `{ok, document, path?, imported:boolean, duplicate:boolean, warnings:[], licenseNote}` (`I:9`). Flow: adapter reads `availability` + `license`/`rights` from the normalized document (`I:1`); **download only when `availability === 'open_access'` or an authorized credential is configured**, otherwise return the legal preview/source link — never a bypass (`I:9`). Availability is derived, not stored as a mutable claim (`AP:34`). Physical ingest reuses the existing pipeline (`main/ingest/*`, PDF+HTML full text, JSON/BibTeX/RIS/CSV/MD exports; `AP:25`) and the existing hub download queue (`AD:36`); files are copied, never moved (`AP:34`), streamed and validated before rename (`AP:34`), deduped by size/hash as today (`AP:25`). Existing network services remain authoritative for their own sources (`AD:26`, `AP:25`).

## 8. The eight visualization modes

The eight modes are the eight existing Discovery Hub panes, which must stay available: `search`, `papers`, `books`, `browse`, `engines`, `wiki`, `ai`, `downloads` (`AP:10`, `renderer/index.html:144–190` as cited there). `renderer/discovery-v2/` must not remove or shadow them (`I:147–148`). Each mode is a layout over the same three synchronized views (`standard`, `graph`, `hybrid`; `I:8`):

| # | Mode | Primary federation source | v2 rendering |
|---|---|---|---|
| 1 | Search | A+B+C+D fan-out (`AD:23,25,16,17`) | virtualized result table + hybrid signal strip |
| 2 | Papers | B registry + A hub paper cards (`AD:23,25`) | cards with evidence/explanation drawer |
| 3 | Books | A book sources hard-coded today (`AD:23`) + B books connectors (`AD:15`) | book cards, legal preview only (`I:9`) |
| 4 | Browse | A browser host (`AD:21`) | isolated host frame; unchanged sandbox |
| 5 | Engines | D 15 descriptors (`AD:17`) | per-engine status/health with honest `availabilityNote` (`I:2`) |
| 6 | Wiki | existing Wikipedia service (`AP:25`) | article preview + legal import path |
| 7 | Assistant | A assistant/browse/reader modules (`AD:14,21`) | evidence-annotated answer view |
| 8 | Downloads | A queue (retry 2, 600 ms + jitter; `AD:36`) + ingest (`AP:25`) | queue state, real counters, no fake percent |

`standard`/`graph`/`hybrid` are orthogonal to all eight and stay synchronized (`I:8`); graph in any mode is lazy-expanded and evidence-backed (§5).

## 9. Reuse instead of rebuild (explicit register)

| # | Existing module (read-only) | What it already does | Evidence | Federation use |
|---|---|---|---|---|
| 1 | `main/discovery/index.js` | exports `createDiscoveryService`, `registerDiscoveryIpc`, `CHANNELS`, `createHubSearch`, `createAssistant`, `createReader`, `createBrowserHost`, normalizers | `AD:21` | adapter A entry surface |
| 2 | `main/discovery/service.js` | `createDiscoveryService` 70-method API, wired in `main/ipc.js` | `AD:22` | adapter A service binding |
| 3 | `main/discovery/search.js` | `createHubSearch.search()` parse→cache→fan-out→merge→intelligence; `runLeg` | `AD:23` | external leg, unchanged |
| 4 | `main/discovery/ipc.js` | 37 `discoveryHub:*` channels, guards and sanitizers | `AD:24` | namespace separation / pattern for new handlers |
| 5 | `main/discovery/queue.js` | retry 2, 600 ms base + jitter, per-host cap 3 | `AD:36` | import/download path |
| 6 | `main/discovery/constants.js` | 9 s leg timeout, 3 s slow-leg hint | `AD:36` | timeout budget parity |
| 7 | `main/discovery/{merging,sorting,filters,intelligence}.js` | hub merge/sort/filter/intelligence stage | `AD:14`, `AD:23` | reused behind adapter A |
| 8 | `main/discovery/{assistant,reader,browse}.js` | assistant/reader/browser-host capabilities | `AD:14`, `AD:21` | modes 4 and 7 |
| 9 | `main/research/sources/index.js` | 26-connector registry, `run`, `pool`, `hydrate` | `AD:25` | adapter B single entry point |
| 10 | `main/research/sources/common.js` | connector contract `makeSource`; 15 s HTTP, 2 backoff retries | `AD:25`, `AD:36` | contract parity + failure vocabulary |
| 11 | `main/research/normalizer.js` | canonical paper shape with DOI/PMID/PMCID/OpenAlex ids | `AD:32` | `UnifiedDocument.identifiers` mapping |
| 12 | `main/research/ranking.js` | research ranking primitive | `AD:15` | ranking factors, not reimplemented |
| 13 | `main/research/recommendations.js` | existing recommendations primitive | `AD:15`, `AD:26` | `discovery:recommendations` |
| 14 | `main/research/graph.js`, `citations.js` | graph and citation data in catalogue | `AD:15`, `AD:26` | candidate edges with evidence |
| 15 | `main/research/profile.js`, `queue.js` | user profile and research queue | `AD:15`, `AD:26` | interest/history factors |
| 16 | `main/research/cache.js` | 10 min–7 d TTL plus negative cache | `AD:36` | B adapter cache policy |
| 17 | `main/research/ipc.js` | 46 `discovery:*` channels; `assertExternalUrl` blocks localhost/private | `AD:26` | URL guard pattern, no channel collision |
| 18 | `main/search/engine.js` | universal result shape; FTS5 query engine | `AD:16`, `AD:33` | adapter C |
| 19 | `main/search/{indexer,extract,schema,query,fuzzy,rank}.js` | `sx_doc`, `sx_chunk_fts`, `sx_doc_fts`, `sx_term`, `sx_cooc`, history/settings | `AD:16` | local scope + incremental indexing hook |
| 20 | `main/search/ipc.js`, `main/search/index.js` | 23 `search:*` channels; service methods | `AD:27`, `AD:41` | adapter C binding |
| 21 | `main/ldr/{service,http,ipc,contracts,ratelimit}.js` | LDR bridge; jitter retry, robots cache, breaker | `AD:17`, `AD:36` | adapter D |
| 22 | `main/ldr/engines/*` | 15 engine descriptors (arxiv, brave, elasticsearch, github, google, guardian, pubmed, semantic-scholar, searxng, tavily, wayback, wikipedia, wikinews, local-docs, meta) | `AD:17` | engine mode 5 status |
| 23 | `main/graph/{build,schema,db,index,runtime,ipc}.js` | graph DB tables and 16 IPC channels | `AP:19` | vocabulary reference only, not a write target |
| 24 | `renderer/graph/{model,layout,canvas,view}.js` | custom Canvas 2D graph, no graph library | `AP:19` | rendering idiom for `graph`/`hybrid` |
| 25 | `main/settings/*` + `descriptors/discovery.js` | one `library_state` settings authority, 17 descriptors, engine adapter | `AP:28`, `AD:14` | all new settings via descriptor |
| 26 | `main/ingest/*` | PDF+HTML ingest, 20+ `ingest:*` channels, multi-format export | `AP:25` | import path |
| 27 | `main/store.js` | library rows, bookmarks, annotations, reading history | `AP:22` | never modified; library scope reads only |
| 28 | `renderer/discovery-hub.js` / `renderer/discovery.js` | panes, cards, downloads, public API; separate renderer surfaces | `AD:28`, `AD:14` | remain mounted; v2 mounts beside them |
| 29 | existing test suites | discovery/search/research connector coverage | `AD:45` | regression baseline for preservation |

## 10. Source availability and licensing — honest limits

- The repo's own metadata is MIT with a root `LICENSE`; the four existing stacks, the settings authority, and vendored renderer assets are governed by the project's own restrictions (`AGENTS.md:3–22` as cited at `AP:31`; `docs/settings/AGENTS.md:31–67` at `AP:32`).
- The research connector registry has **26** connectors (`AD:25`) across **28** source files (`AD:15`); LDR has **15** engine descriptors (`AD:17`). Availability is **per source and per credential**: the connector contract declares `capabilities`, `requiresAuth`, `authEnv`, `availabilityNote` (`I:2`), and the existing contract requires `needs: ['key'|'email'|[]]` and refuses to pretend unsupported verbs (`main/research/sources/common.js:1–35`, read locally; `AD:25` for the registry contract). An empty result from an unavailable source is reported as `unavailable`, never as "no matches".
- **Third-party API terms and per-source content licenses have NOT been audited in this design.** The audits inventory source files and endpoints (`AD:15,17,25`) but make no licence determination. No claim is made that any upstream catalogue permits bulk download, redistribution, or scraping. New connectors must fill `license`, `rights`, `availability`, `previewUrl`, `downloadUrl` honestly (`I:1`) and set `availabilityNote` (`I:2`); downloads follow `I:9`. License/ToS verification is delegated to open-source-scout and dependency-manager (`O:56–57`), with no new dependency added (`O:99`).
- No new third-party code is vendored by this architecture; graph rendering reuses the in-repo Canvas approach (`AP:19`) and no graph library is introduced.

## 11. Performance plan

1. **Incremental indexing:** adapter C hooks `main/search/indexer.js` (`AD:16`) for changed documents only; federation store keeps a watermark cursor, never rebuilds `sx_*` (`AD:16`). Existing FTS5 BM25/fuzzy/rank primitives stay in place (`AD:16,33`).
2. **Streaming + bounded fan-out:** stream `results` per adapter (`I:3`), reuse the 6-slot hub pool and 100-entry/15-min LRU (`AD:23,36`), respect per-connector `rateLimit` and `timeoutMs` (`I:2`), and cap concurrent legs through `runtime/` (`O:39`).
3. **Lazy graph expansion:** build only evidence candidates for the current result set; `discovery:graph-expand` materializes one neighbourhood at a time (`I:7`, §5) under `perf/` budgets (`O:41`).
4. **Virtualization:** renderer v2 renders only visible rows/cards and reuses Canvas graph layout (`AP:19`); the existing hub is 3580 lines JS + 2076 lines CSS (`AD:14`) and must not be inflated further.
5. **Caching/degradation:** reuse research TTL/negative cache (`AD:36`) and hub slow-leg handling (`AD:36`); a failed leg yields `partial:true` (`I:3`) rather than blocking `done`.
6. **Measurement:** performance-optimizer owns `main/discovery-unified/perf/` and `benchmarks/discovery/perf/` (`O:41`); gates must use measured wall time, never synthesized metrics (shared-knowledge 2026-11-17).

## 12. Preservation checklist (audit-cited)

| # | Invariant | Evidence | Check |
|---|---|---|---|
| 1 | Leon Vasari effects never removed | `AP:31` | files and `index.html` links unchanged |
| 2 | PanelUI intact; settings ecosystem 10 checks | `AP:31`, `AP:32` | no new settings store; descriptors only (`AP:28`) |
| 3 | Page-flip engine parameters frozen; no outer click interceptor | `AP:7`, `AP:13` | no v2 overlay over `document-pane.js`; tests `pageturn-*` unchanged |
| 4 | Cover Shelf (3D curved row) and opening choreography intact | `AP:6` | no edits to `shelf.js`, `open-effect.js` |
| 5 | PDF reader and `books:*`/`stream:*` IPC intact | `AP:16` | v2 uses federation channel only |
| 6 | Existing knowledge graph globals/DB untouched | `AP:19` | no writes to `graph_*` tables; no global collisions |
| 7 | Multiple feature views intact (Explorer 3 scopes × 7 views, hub 8 panes) | `AP:10` | all eight modes still launch |
| 8 | Imports copy never move; additive migrations; availability derived | `AP:34` | `I:9` legal gate enforced in main |
| 9 | No duplicate `ipcMain.handle`; namespace isolation | `AD:24`, `AP:33`, `O:6` | grep channel before registration; only federate on `discovery:*` |
| 10 | Preload remains the only privileged path; renderer computes nothing | `AD:39–41`, `AP:28`, `I:8` | no `nodeIntegration`, no score code in v2 |
| 11 | Existing tests stay green | `AD:45`, `AP:13` | regression suite in `test/discovery-regression-*.test.js` (`O:49`) |
| 12 | Rollback = remove additive registration lines | `O:6–9`, `AP:33` | all four stacks still function with v2 inert |

## 13. Risks and follow-ups

- Parallel implementation may drift from this lock: treat `I:` sections as authoritative and reconcile source drift against the contract, not vice versa (shared-knowledge 2026-11-24, Learn).
- `main/research/sources/index.js` must not gain inline registrations; new sources are new files plus an additive adapter (`I:11–13`).
- Existing discovery settings descriptors include explicit `unavailable` reasons; new controls must not become fake switches (shared-knowledge 2026-11-17).
- No source content licence or API ToS has been verified — see §10; do not treat endpoint reachability as a licence grant.
