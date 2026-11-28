# ADR-0001 — Local Deep Research bridge as a separate `main/ldr/` subsystem

- **Status:** Accepted (design lock; integration in progress)
- **Date:** 2026-11-24
- **Interface lock:** [`docs/ldr-integration.md`](../ldr-integration.md), [`main/ldr/contracts.js`](../../main/ldr/contracts.js)
- **Owner:** architecture-designer
- **Scope:** Adds LDR capabilities to FlipBook without removing, renaming or disabling an existing feature.

## 1. Context

FlipBook already contains a mature research stack: the 21-source academic discovery engine, the ten-agent Deep Research team, PDF Finder, the knowledge graph, the knowledge evolution engine, the librarian, journal quality, reading intelligence, cloud sync, backup, settings, PDF export and the deep-research dashboard ([`README.md:46-56`](../../README.md), [`main/research/`](../../main/research/), [`main/ipc.js:89-95`](../../main/ipc.js)). Those subsystems own their database rows, IPC namespaces and renderer surfaces.

The LDR feature set ([LearningCircuit/local-deep-research](https://github.com/LearningCircuit/local-deep-research)) adds capabilities FlipBook does not have: ten extra web engines, meta search, five research strategies, multi-turn chat, subscriptions/digests, five egress scopes, local LLM providers, analytics, opt-in REST/MCP, adaptive rate limiting, encrypted-at-rest storage and engine/strategy benchmarks ([`docs/ldr-integration.md:22-37`](../ldr-integration.md)).

Constraints from the interface lock ([`docs/ldr-integration.md:7-13`](../ldr-integration.md), `:175-183`):

- Everything is additive. Only three shared files may be edited, one registration line each: [`main/ipc.js`](../../main/ipc.js), [`preload.js`](../../preload.js), [`renderer/index.html`](../../renderer/index.html).
- No new npm dependencies — Node 20+ built-ins and `electron` only.
- No renderer `nodeIntegration`; all privilege crosses through `preload.js`.
- No engine or strategy may fabricate a paper, URL, score or progress value.
- FlipBook's mandatory invariants are permanent: the Leon Vasari film-archive effects ([`AGENTS.md §1`](../../AGENTS.md), [`renderer/leon-vasari-effects.css`](../../renderer/leon-vasari-effects.css), [`renderer/leon-vasari-effects.js`](../../renderer/leon-vasari-effects.js)), PanelUI ([`renderer/panelui.js`](../../renderer/panelui.js)), settings and the St.PageFlip 3D page-turn engine in [`renderer/tabs/document-pane.js`](../../renderer/tabs/document-pane.js).

At the time of writing, no `ldr` registration exists in `main/ipc.js`, `preload.js`, `renderer/index.html` or `main.js` (verified by grep); the three lines remain the orchestrator's to land.

## 2. Decision

Add a self-contained `main/ldr/` runtime with a dedicated `renderer/ldr/` panel and an exclusive `ldr:*` IPC namespace. All LDR modules import one pure contract module, [`main/ldr/contracts.js`](../../main/ldr/contracts.js), which owns channel names (`:19-52`), events (`:54-59`), egress vocabulary (`:61-72`), strategy/engine ids (`:65-88`), the closed error code set (`:90-100`), result envelopes (`:102-115`), and the URL/query guards (`:122-192`). Nothing in `main/ldr/` imports Electron, the DOM or the network directly; side effects are injected (`store`, `broadcast`, `log`, `fetchImpl`), as already practised in [`main/ldr/runner.js:30-31`](../../main/ldr/runner.js).

The existing research engine is not modified. LDR reads book context from the library only where a strategy needs it and never writes a library or catalogue row.

## 3. Alternatives considered

| Alternative | Rejected because |
| --- | --- |
| **Embed LDR as a Python subprocess** (the model used by Quelle in [`main/ipc.js:556-577`](../../main/ipc.js)) | Adds a Python runtime, a bundled interpreter and a process boundary to an app whose stated build constraint is "no new dependencies, Node built-ins only" ([`docs/ldr-integration.md:177`](../ldr-integration.md)). A subprocess also breaks the pure, directly testable contract surface: guards, envelopes and egress decisions would be duplicated across two languages, and every IPC value would need a second serialize/validate step. Quelle is an external CLI with no JS equivalent; LDR is being reimplemented against contracts, so the subprocess buys nothing except a new failure mode. |
| **Reimplement LDR inside the renderer** | The renderer is sandboxed (`contextIsolation: true`, `nodeIntegration: false`, [`README.md:205`](../../README.md)). Credentials, filesystem writes, network egress policy and cancellation all belong in the main process. Placing them in a drawer would either require widening preload into a general bridge (violating the narrow `window.flipbook` design) or force synchronous UI work that blocks the page-flip loop. The renderer panel is therefore presentation-only: it reads `window.flipbook.ldr` and computes no scores or verification ([`docs/ldr-integration.md:159-165`](../ldr-integration.md)). |
| **Extend `main/research/` directly** | Its ten agents, 21 academic sources, per-domain pacing and append-only workspace are a working feature owned by `research:*`/`discovery:*` channels ([`main/research/ipc.js:1-25`](../../main/research/ipc.js)). LDR uses different engines, a different strategy model, a different store and a different egress policy; merging them would couple two release cycles, risk duplicate `ipcMain.handle` registration (Electron throws — see the namespace argument at [`main/research/ipc.js:19-24`](../../main/research/ipc.js)), and make rollback impossible without touching a live research feature. The separate subsystem also matches the existing precedent of one service + one IPC module per feature in [`main/ipc.js:91-121`](../../main/ipc.js). |

## 4. Component diagram

```mermaid
flowchart TB
  subgraph R["Renderer — sandboxed, contextIsolation:true"]
    PANEL["renderer/ldr/ldr.js<br/>drawer panel: Engines / Research / Chat /<br/>Subscriptions / Analytics / Settings"]
    DR["renderer/deep-research.js<br/>existing, untouched"]
  end
  subgraph P["preload.js — the only main↔renderer path"]
    BRIDGE["window.flipbook.ldr<br/>invoke('ldr:*') + on('ldr:event' / 'ldr:chat:event' / 'ldr:digest')"]
  end
  subgraph M["Electron main process — new main/ldr/ runtime"]
    IPC["main/ldr/ipc.js<br/>registerLdrIpc + guard()"]
    SVC["main/ldr/service.js<br/>createLdrService — canonical envelopes"]
    RUN["main/ldr/runner.js<br/>fixed worker pool, FIFO/priority,<br/>AbortController, one retry"]
    subgraph CORE["LDR core"]
      ENG["engines/*.js + engines/meta.js<br/>wikipedia…elasticsearch, local-docs"]
      STRAT["strategies/*.js<br/>quick-summary … adaptive-agent"]
      CHAT["chat/ · subscriptions/"]
      HTTP["http.js · ratelimit.js · resilience/"]
      LLM["providers/index.js<br/>ollama, lmstudio, llamacpp,<br/>openai/anthropic-compatible"]
      POL["egress.js · prompt-guard.js · analytics/"]
    end
    DB["store.js · secure-store.js · migrate.js<br/>JSON collections under userData"]
    OPT["api/ REST · mcp/ · evals/<br/>opt-in, loopback only"]
  end
  subgraph E["Existing FlipBook — untouched"]
    RES["main/research/** · main/discovery/**<br/>main/ipc.js · main/store.js (SQLite)"]
    FX["leon-vasari-effects.css/js · panelui.js<br/>tabs/document-pane.js (page flip)"]
  end
  NET[("Public web / local LLM endpoints")]

  PANEL --> BRIDGE --> IPC --> SVC
  SVC --> RUN --> STRAT
  SVC --> ENG
  STRAT --> ENG --> HTTP
  STRAT --> LLM
  STRAT --> POL
  SVC --> DB
  SVC --> POL
  SVC --> OPT
  SVC -. "read-only book context" .-> RES
  HTTP --> NET
  LLM --> NET
  IPC -. "broadcast ldr:* events" .-> BRIDGE
  DR -. "separate namespace; no shared handler" .-> BRIDGE
  FX --- PANEL
```

## 5. IPC boundary rules

1. **Exclusive namespace.** `registerLdrIpc` registers only the 49 channels in `contracts.CHANNELS` ([`main/ldr/contracts.js:19-52`](../../main/ldr/contracts.js)). No handler is added to `research:*`, `discovery:*` or any other existing channel; duplicate registration throws in Electron ([`main/research/ipc.js:19-24`](../../main/research/ipc.js)).
2. **No throws across the bridge.** A `guard()` wrapper converts any throw into the canonical `{ ok: false, error, code }` envelope using the closed `CODES` vocabulary ([`main/ldr/contracts.js:90-115`](../../main/ldr/contracts.js)); success is `{ ok: true, value }`. This mirrors [`main/research/ipc.js:76-80`](../../main/research/ipc.js).
3. **One-way trust.** The renderer may send ids, queries and settings only. It can never hand back a result, score, URL or run payload to be stored by main; the service re-resolves every id from its own store ([`docs/ldr-integration.md:154-156`](../ldr-integration.md)).
4. **Events are announcements, not commands.** Main→renderer messages use `EVENTS.run/chat/digest` and always carry `{ type, ...payload }` ([`main/ldr/contracts.js:54-59`](../../main/ldr/contracts.js)). Progress exists only where a task called `ctx.emit()` — no synthesized percentages ([`main/ldr/runner.js:28`](../../main/ldr/runner.js)).
5. **Bounded input at the edge.** `normalizeQuery` caps text at 500 characters and `cleanText` strips control characters ([`main/ldr/contracts.js:122-133`](../../main/ldr/contracts.js)).
6. **Credentials stay in main.** Keys are read from `ctx.config`, which the renderer can set but never read back as a secret; the same ownership rule already governs Z-Library in [`main/ipc.js:534-537`](../../main/ipc.js).
7. **Three registration lines, one owner.** The orchestrator adds the service require/registration in `main/ipc.js`, the `ldr` surface in `preload.js`, and the panel script/link in `renderer/index.html` ([`docs/ldr-integration.md:11-13`](../ldr-integration.md)). No other shared file is touched.

## 6. Data flow — one research run

1. **Invoke.** Panel calls `window.flipbook.ldr.run({ strategy, query, engines, limit, scope, bookId? })` → `ipcRenderer.invoke('ldr:run', …)` → `main/ldr/ipc.js` guard → `service.run(params)`.
2. **Validate and authorize.** Service applies `normalizeQuery`, resolves the primary engine, calls `contracts.resolveEgress(scope, engine, kind)` and `egress.authorize()` for each requested engine and the provider ([`main/ldr/contracts.js:176-192`](../../main/ldr/contracts.js), [`main/ldr/egress.js`](../../main/ldr/egress.js)). Blocked engines are dropped with a described reason, never silently substituted.
3. **Enqueue.** `makeId('run')` creates the id; `runner.submit` assigns a worker slot and priority (`document-analysis`/`detailed-research` first, [`main/ldr/runner.js:56-60`](../../main/ldr/runner.js)), creates one `AbortController`, broadcasts the transition and persists it via `store.write('runs')` (`runner.js:8-27`).
4. **Execute.** `strategy.run(query, ctx)` receives `{ engines, http, llm, emit, egress, config, signal, … }` ([`docs/ldr-integration.md:114-119`](../ldr-integration.md)). Untrusted result text is fenced by `main/ldr/prompt-guard.js` before it reaches a prompt; model output cannot create a URL, host or tool call. `engines/meta.js` fans out with `mapLimit` ([`main/ldr/contracts.js:194-207`](../../main/ldr/contracts.js)); each engine is isolated — failure returns `[]` and a log line, never a throw. `http.js` checks `robotsAllowed`, applies the per-host rate limiter and re-checks `assertPublicUrl` on every redirect hop. `providers.complete()` is optional: without a model the strategy still returns a deterministic result.
5. **Stream.** Each `ctx.emit(type, payload)` is re-broadcast on `EVENTS.run` and rendered as word + dot status or a sentence, never colour alone and never a spinner standing in for an empty result ([`docs/ldr-integration.md:164-165`](../ldr-integration.md)).
6. **Complete.** Strategy output is normalized to `{ summary, findings, sources, sections?, report?, stats }`, persisted through the atomic store, and returned as `contracts.ok(value)`. `cancelRun(id)` aborts the controller and preserves findings reported before the abort ([`main/ldr/runner.js:16-19`](../../main/ldr/runner.js)).
7. **Chat and digests** reuse the same service/runner core with accumulated context (`chat/`) or a scheduled subscription run (`subscriptions/`), reporting on `EVENTS.chat` / `EVENTS.digest`.

## 7. Security and egress model

- **URL validation is structural.** `assertPublicUrl` permits only `http:`/`https:`, rejects credentials, rejects loopback/private ranges (`localhost`, `127.*`, `::1`, `10.*`, `192.168.*`, `169.254.*`, `172.16-31.*`, `0.*`, `100.64.*`) and any host without a dot, strips fragments ([`main/ldr/contracts.js:135-164`](../../main/ldr/contracts.js)). It is re-applied before **each** redirect hop and again in the egress guard ([`main/ldr/egress.js:59-72`](../../main/ldr/egress.js), [`docs/ldr-integration.md:66-67`](../ldr-integration.md)).
- **Five scopes, enforced not suggested.** `private`, `strict`, `adaptive`, `public`, `unprotected` ([`main/ldr/contracts.js:61-63`](../../main/ldr/contracts.js)). `resolveEgress` returns a descriptor of `allowWeb`, `allowCloudInference`, `allowPrivateEngines`, `localOnly`; engine and provider layers enforce it. `private`/`strict` refuse cloud inference and public engines; `adaptive` follows the primary engine; unknown providers are classified as cloud (fail-safe) in [`main/ldr/egress.js:49-57`](../../main/ldr/egress.js). `unprotected` is inert unless `LDR_ALLOW_UNPROTECTED_EGRESS=1` is set in the environment (`egress.js:14,32`). The guard is explicitly "a best-effort rail, not an air gap" (`egress.js:7`).
- **Network hygiene.** `robots.txt` is honoured as an RFC 9309 subset cached per origin; `fetchWithRetry` uses full-jitter backoff; `ratelimit.js` supplies the per-host pacing; `resilience/` holds circuit breakers ([`docs/ldr-integration.md:55-69`](../ldr-integration.md), `:35`).
- **Prompt boundaries.** `prompt-guard.js` fences third-party text; strategies never let a model emit a fetchable URL, host or tool invocation ([`docs/ldr-integration.md:117-119`](../ldr-integration.md)).
- **Storage.** All eight collections (`runs`, `chats`, `subscriptions`, `digests`, `analytics`, `config`, `egress`, `provider-config`) go through `store.write()` — atomic tmp + fsync + rename ([`docs/ldr-integration.md:41-53`](../ldr-integration.md)). Optional encryption at rest is `main/ldr/secure-store.js`. LDR data is separate from `flipbook.db` and `books/`; no existing schema is altered.
- **Opt-in servers.** REST (`main/ldr/api/`) and MCP (`main/ldr/mcp/`) are local-only and start only through explicit `apiStart`/`mcpStart` calls; they share the same URL and egress guards as engines.
- **No new attack surface in the renderer:** no `nodeIntegration`, no raw fetch from the panel, no new preload privilege beyond the `ldr` namespace.

## 8. Preservation of existing invariants

| Invariant | How the integration preserves it |
| --- | --- |
| Leon Vasari archive effects | `renderer/leon-vasari-effects.css` and `.js` are not modified or unlinked; the one new `renderer/index.html` line is additive to the existing pair. `npm run test:leon-vasari` (`test/leon-vasari-effects.test.js`) must stay green. |
| PanelUI animations and settings ecosystem | No shared token or component file is rewritten; the new drawer uses existing PanelUI host APIs and design tokens. `npm run test:panelui` (`test/panelui-animations.test.js`) and `npm run test:settings` (`test/settings-ecosystem.test.js`) must stay green. |
| St.PageFlip 3D page curl | The LDR panel is a separate drawer registered through the same host API as [`renderer/deep-research.js`](../../renderer/deep-research.js); it adds no overlay or outer click interceptor over [`renderer/tabs/document-pane.js`](../../renderer/tabs/document-pane.js) (400 ms flipping time, 0.7 max shadow opacity, 20 px swipe distance). |
| Existing research features | No edit to `main/research/**`, `main/ai/**`, `main/learn/**`, `main/ipc.js` handlers, `renderer/deep-research.js` or `renderer/learn/**`. LDR never writes a library, catalogue or reading row. |
| Regression baseline | `npm test` (current baseline 711 pass / 0 fail / 12 skipped, [`README.md:103`](../../README.md)) plus `npm run test:electron` and the `test/ldr-*.test.js` suites must all pass. |

## 9. Rollback plan

1. Remove the three registration lines (service/require + `registerLdrIpc` in `main/ipc.js`, the `ldr` surface in `preload.js`, the panel link/script in `renderer/index.html`). **This is the kill switch.** With no handler registered, no `ldr:*` invoke can resolve, no main→renderer event is emitted and the panel is not mounted; `main/ldr/**` becomes inert dead code.
2. Verify the app opens a PDF and the existing research/discovery dashboards work; run `npm test`, `npm run test:electron`, and the Leon Vasari, PanelUI and settings suites.
3. Optional physical removal: delete `main/ldr/`, `renderer/ldr/`, `docs/ldr/`, `test/ldr-*.test.js`. The LDR store directory under userData can be deleted independently — it contains no FlipBook library data.
4. No database migration is required in either direction: LDR collections are additive JSON files, never SQLite schema changes. Restoring the three lines restores full capability.
5. Fast degradation short of full rollback: set egress scope to `private` (local engines/inference only), and leave `apiStart`/`mcpStart` uncalled so no listener opens.

## 10. LDR feature → FlipBook module map

"Already present" = FlipBook shipped it before this integration and it is **not rebuilt**. "Added by this integration" = implemented in the new `main/ldr/` runtime (modules may exist in the tree but are inert until the three registration lines land).

| LDR feature | FlipBook module / IPC namespace | Status |
| --- | --- | --- |
| Academic discovery (21 open sources, relevance/citation graph) | `main/research/**`, `main/discovery/**`; `discovery:*` in [`main/research/ipc.js`](../../main/research/ipc.js) | **Already present** — do not rebuild |
| Deep research (ten-agent team, scheduler, shared workspace) | `main/research/agents/`, `main/research/service.js`; deep-research dashboard in [`renderer/deep-research.js`](../../renderer/deep-research.js) | **Already present** — do not rebuild |
| PDF finding / open-access acquisition | `main/finder/`, `main/pdf-finder` docs; `finder:*` | **Already present** — do not rebuild |
| Knowledge graph | `main/graph/`, `graph:*` in [`main/ipc.js:93-95`](../../main/ipc.js) | **Already present** — do not rebuild |
| Knowledge evolution engine | `main/knowledge/` (lazy-required at [`main/ipc.js:676-695`](../../main/ipc.js)) | **Already present** — do not rebuild |
| Librarian, journal quality, reading intelligence | `main/librarian/`, `main/journal/`, `main/intelligence/` | **Already present** — do not rebuild |
| Cloud streaming, offline copies, backup, settings, PDF export | `main/stream.js`, `main/offline.js`, `main/backup-service.js`, `main/settings/`, `main/export-pdf.js` | **Already present** — do not rebuild |
| Wikipedia, SearXNG, Brave, Google, Tavily, Wayback, GitHub, Guardian, Wikinews, Elasticsearch, local-docs | `main/ldr/engines/` | **Added by this integration** |
| Meta search across engines | `main/ldr/engines/meta.js` | **Added by this integration** |
| Quick Summary, Detailed Research, Report Generation, Document Analysis, adaptive LangGraph-style strategy | `main/ldr/strategies/` (ids in [`contracts.js:65-72`](../../main/ldr/contracts.js)) | **Added by this integration** |
| Chat mode (multi-turn, accumulated context, streaming) | `main/ldr/chat/`; `ldr:chat:*`, `EVENTS.chat` | **Added by this integration** |
| News & research subscriptions / automated digests | `main/ldr/subscriptions/`; `ldr:subscriptions:*`, `EVENTS.digest` | **Added by this integration** |
| Egress scopes (Adaptive / Public / Private / Strict / Unprotected) | `main/ldr/egress.js` + `resolveEgress` in [`contracts.js:176-192`](../../main/ldr/contracts.js) | **Added by this integration** |
| Local LLM providers (Ollama, LM Studio, llama.cpp, OpenAI/Anthropic-compatible) | `main/ldr/providers/index.js` | **Added by this integration** |
| Analytics dashboard (cost, usage, latency, source health) | `main/ldr/analytics/`; `renderer/ldr/ldr.js` Analytics tab | **Added by this integration** |
| REST API + MCP server (opt-in, local only) | `main/ldr/api/`, `main/ldr/mcp/`; `ldr:api:*`, `ldr:mcp:*` | **Added by this integration** |
| Adaptive rate limiting / circuit breakers | `main/ldr/ratelimit.js`, `main/ldr/resilience/` | **Added by this integration** |
| Encrypted-at-rest option for the LDR store | `main/ldr/secure-store.js` | **Added by this integration** |
| Benchmarks of engine/strategy combinations | `main/ldr/evals/` | **Added by this integration** |
| Shared contract surface (channels, envelopes, guards, id vocabulary) | `main/ldr/contracts.js` | **Added by this integration** |
| Bounded run queue, cancellation, retry | `main/ldr/runner.js` | **Added by this integration** |
| Panel presentation (Engines / Research / Chat / Subscriptions / Analytics / Settings) | `renderer/ldr/ldr.js` | **Added by this integration** |

## 11. References

- [`docs/ldr-integration.md`](../ldr-integration.md) — integration contract and non-negotiables
- [`main/ldr/contracts.js`](../../main/ldr/contracts.js) — interface lock
- [`main/ldr/runner.js`](../../main/ldr/runner.js), [`main/ldr/egress.js`](../../main/ldr/egress.js) — run and policy invariants
- [`main/research/ipc.js:1-25`](../../main/research/ipc.js) — IPC namespace and guard precedent
- [`main/ipc.js:89-121`](../../main/ipc.js) — one-service/one-IPC-module registration pattern
- [`README.md:163-211`](../../README.md) — project layout and process architecture
- [`AGENTS.md`](../../AGENTS.md) — permanent effect and page-flip invariants
