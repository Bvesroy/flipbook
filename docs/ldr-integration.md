# Local Deep Research bridge — integration contract

This document is the interface lock for the swarm integration of the feature set of
[LearningCircuit/local-deep-research](https://github.com/LearningCircuit/local-deep-research)
(LDR) into FlipBook. Every agent codes against `main/ldr/contracts.js` and this file.

## Rule

Nothing existing is removed, renamed or disabled. LDR capabilities are **additive**:
a new `main/ldr/` runtime, a new `renderer/ldr/` panel, a new `ldr:*` IPC namespace,
new `test/ldr-*.test.js` suites and new `docs/ldr/` documents. The only edits to
shared files are three small registration lines owned by the orchestrator:
`main/ipc.js`, `preload.js`, `renderer/index.html`.

## Status of the two products

FlipBook already implements (do not rebuild these): the academic discovery engine,
the ten-agent Deep Research team, PDF Finder, the knowledge graph, the knowledge
evolution engine, the librarian, journal quality, reading intelligence, cloud sync,
backup, settings, export PDF and the deep-research dashboard.

LDR features FlipBook does **not** yet have, and which this integration adds:

| LDR feature | New module |
| --- | --- |
| Wikipedia, SearXNG, Brave, Google, Tavily, Wayback, GitHub, Guardian, Wikinews, Elasticsearch | `main/ldr/engines/` |
| Meta search across engines | `main/ldr/engines/meta.js` |
| Quick Summary, Detailed Research, Report Generation, Document Analysis, adaptive LangGraph-style strategy | `main/ldr/strategies/` |
| Chat mode (multi-turn, accumulated context, streaming) | `main/ldr/chat/` |
| News & research subscriptions / automated digests | `main/ldr/subscriptions/` |
| Egress scopes (Adaptive / Public / Private / Strict) | `main/ldr/egress.js` |
| Local LLM providers (Ollama, LM Studio, llama.cpp, OpenAI/Anthropic-compatible) | `main/ldr/providers/` |
| Analytics dashboard (cost, usage, latency, source health) | `main/ldr/analytics/` |
| REST API + MCP server (opt-in, local only) | `main/ldr/api/`, `main/ldr/mcp/` |
| Adaptive rate limiting / circuit breakers | `main/ldr/ratelimit.js`, `main/ldr/resilience/` |
| Encrypted-at-rest option for the LDR store | `main/ldr/secure-store.js` |
| Benchmarks of engine/strategy combinations | `main/ldr/evals/` |

## Module contracts

### Store — `main/ldr/store.js`

```js
createLdrStore({ dir, fsModule, now }) -> {
  read(name, fallback),   // name -> JSON value; fallback when absent/corrupt
  write(name, value),     // atomic: tmp + fsync + rename
  status(),               // { dir, collections, bytes }
  remove(name)
}
```

Persisted collections: `runs`, `chats`, `subscriptions`, `digests`, `analytics`,
`config`, `egress`, `provider-config`. All writes go through `write()`.

### HTTP — `main/ldr/http.js`

```js
createHttpClient({ fetchImpl, log }) -> {
  getJson(url, { headers, timeoutMs, signal }),
  getText(url, opts),
  robotsAllowed(url, { userAgent }),   // RFC 9309 subset, cached per origin
  fetchWithRetry(url, opts)            // full-jitter backoff, redirect re-check
}
```

Every URL passes `contracts.assertPublicUrl` before **each** redirect hop. No
private addresses, no credentials, no non-http(s) scheme. Honour `robots.txt`.
`main/ldr/ratelimit.js` provides `createRateLimiter({ minIntervalMs, jitter })`
with `take(key)` and `onStatus(key, status)`.

### Egress — `main/ldr/egress.js`

```js
createEgressGuard({ store }) -> {
  get(), set(scope),
  authorize({ engine, engineKind, inference })  // -> { allowed, reason, descriptor }
}
```

Uses `contracts.resolveEgress`. `strict` and `private` refuse cloud inference and
public engines. `unprotected` requires `LDR_ALLOW_UNPROTECTED_EGRESS=1` in the
environment. The guard is a best-effort rail, never advertised as an air gap.

### Engine — `main/ldr/engines/<id>.js`

```js
module.exports = {
  id: 'wikipedia', label: 'Wikipedia', kind: 'web', public: true,
  requiresKey: false,
  async search(query, ctx) -> [
    { title, url, snippet, source: id, publishedAt?, score? }
  ]
}
```

`ctx` = `{ http, rateLimiter, config, log, signal, limit, egress }`. Engines never
throw across IPC — they return `[]` and set `ctx.log` on failure. Engines that need
a key read it from `ctx.config` (the main process owns credentials).

`main/ldr/engines/index.js` exports `listEngines()`, `getEngine(id)` and
`searchMany({ query, engines, limit, ctx })` with per-engine isolation.

### Strategy — `main/ldr/strategies/<id>.js`

```js
module.exports = {
  id: 'quick-summary', label: 'Quick Summary', description: '...',
  async run(query, ctx) -> {
    summary, findings: [{ title, url, snippet, source }],
    sources: [...], sections?: [...], report?: 'markdown', stats: {...}
  }
}
```

`ctx` = `{ query, book, engines, http, llm, emit, egress, config, log, signal,
limit }`. `emit(type, payload)` sends `EVENTS.run` progress to the renderer.
Strategies must fence untrusted text in prompts and never let model output create
a URL, a host or a tool call. `adaptive-agent` chooses engines per query and
stops on diminishing returns.

### LLM provider — `main/ldr/providers/index.js`

```js
createProviderRegistry({ config, fetchImpl }) -> {
  list(), resolve(id), complete({ provider, model, messages, maxTokens, signal })
}
```

Providers: `ollama`, `lmstudio`, `llamacpp`, `openai-compatible`,
`anthropic-compatible`. Use only Node built-ins. A missing provider returns a
descriptive `unavailable` error; strategies still work deterministically without
a model.

### Service — `main/ldr/service.js`

```js
createLdrService({ store, dir, broadcast, log, fetchImpl }) -> {
  status(), health(),
  listEngines(), search(params),
  listStrategies(), run(params), cancelRun(id), listRuns(), getRun(id),
  chatStart(params), chatSend(params), chatList(), chatGet(id), chatCancel(id),
  subscriptionsCreate/List/Update/Remove/Run, listDigests(),
  analytics(), egressGet(), egressSet(scope), configGet(), configSet(patch),
  listProviders(), apiStart/apiStop/apiStatus(), mcpStart/mcpStop/mcpStatus(),
  dispose()
}
```

Methods return the canonical envelope from `contracts.ok()` / `contracts.fail()`.
Long operations are async and report through `broadcast(EVENTS.run, {...})`.

### IPC — `main/ldr/ipc.js`

`registerLdrIpc({ ipcMain, service, broadcast, log })` registers exactly the
channels in `contracts.CHANNELS`. Follow `main/research/ipc.js`: a `guard()` wrapper
turns throws into `{ ok:false, error, code }`; the renderer can never send a result
back to be stored — only ids, queries and settings.

### Renderer — `renderer/ldr/ldr.js`

Registers a drawer panel `ldr` through the same host API `renderer/deep-research.js`
uses (`window.Spaces.registerPanel`-style — inspect the real file). Reads
`window.flipbook.ldr`. Never computes scores or verifies results itself. Tabs:
Engines, Research, Chat, Subscriptions, Analytics, Settings. Status is word + dot,
never colour alone; empty states are sentences, not spinners.

## Test commands

```
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test-concurrency=1 --test-force-exit --test test/ldr-*.test.js
npm test            # full regression — must stay green
```

## Non-negotiables

- No new npm dependencies. Node 20+ built-ins + `electron` only.
- No new renderer `nodeIntegration`; everything privileged goes through preload.
- Do not touch `main/ipc.js`, `preload.js`, `renderer/index.html`, `main/research/**`,
  `main/ai/**`, `renderer/deep-research.js`, `renderer/learn/**`, `main/learn/**`,
  or any file already modified in the working tree.
- Every engine and strategy must degrade to an honest empty/failed result, never a
  fabricated paper, URL, score or progress value.
