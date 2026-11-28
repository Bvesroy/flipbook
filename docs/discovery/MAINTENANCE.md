# Unified Discovery — Maintenance

## Module map (all new code is additive)

```
main/discovery-unified/
  contracts.js, constants.js          canonical schema + vocabularies (§1/§6)
  schema.json, schemas/               JSON Schema Draft 2020-12
  ipc-contract.js                     frozen CHANNELS/EVENTS + validation
  integration.js                      composition root + IPC registration
  connectors/                         registry, adapter, availability, sources/
  runtime/                            pool, cache, bus, http, ratelimit
  query/                              intent/operator parsing + synonym expansion
  ranking/                            BM25, RRF, hybrid + explanations
  service/federation.js               progressive federated search
  graph/                              evidence-backed builder + algorithms
  recommendations/                    profile + 3-category engine
  import/                             legal, verify, download/import service
  security/                           URL guard + sanitizers
  resilience/                         circuit breaker + fallbacks
  store/                              additive ud_* SQLite tables
  telemetry/, budget/, workflow/, semantic/, analytics/, perf/
renderer/discovery-v2/                 UMD/CommonJS factories; fde-bundle.js generated
tools/build-fde-bundle.js              dependency-free bundler
test/discovery-*.test.js               unit / integration / regression
```

`main/discovery/`, `main/research/`, `main/search/`, `main/ldr/` and
`renderer/discovery*.js`, `renderer/graph/`, `renderer/tabs/`, `renderer/shelf.js`
are **read-only references** — reuse via adapters, never replace.

## Adding a connector

1. Create `main/discovery-unified/connectors/sources/<id>.js` exporting
   `create<Name>Connector`. Implement the interface in `INTERFACE.md §2`: id, name,
   category, capabilities, requiresAuth, authEnv, rateLimit, timeoutMs,
   enabledByDefault, availabilityNote, `search(query, ctx)` (async generator of
   `UnifiedDocument[]`), `health(ctx)`, `normalize(payload)`.
2. Honour `ctx.signal`, apply timeouts, preserve `raw`, and set `availability` honestly.
   Never bypass auth/paywall/DRM. Add a row to `connectors/availability.js`.
3. Register the factory in `registry.js` `NEW_FACTORIES`.
4. Add tests under `test/discovery-*` with a mocked fetch; verify partial failure.

## Rebuilding the renderer bundle

The renderer runs with `nodeIntegration: false`, so the CommonJS modules are bundled:

```bash
node tools/build-fde-bundle.js
```

This regenerates `renderer/discovery-v2/fde-bundle.js` (loaded from `renderer/index.html`).
Verify with `shasum -a 256` before/after — the output is deterministic. Never edit the
bundle by hand; edit the source modules.

## IPC

Channels `unified:*` are listed in `main/discovery-unified/ipc-contract.js` `CHANNELS`.
`unified:search` returns an immediate envelope and streams `status/results/dedupe/
ranked/done` events over `unified:event` (Electron IPC cannot return an async
generator). Preload exposes `window.flipbook.unifiedDiscovery` with one invoke method
per channel plus `subscribe(handler)`. All handlers return `{ok, data|error, warnings}`.
Renderer-supplied URLs are checked against private ranges; credentials and file paths
are refused.

## Settings

Use the existing settings authority only. New view/viz preferences register through
`main/settings/descriptors/*` and the injected `settings` bridge
(`discovery.v2.<key>`, `discovery.viz.<mode>.<key>`, `discovery.view`). No new
localStorage keys and no second settings store.

## Verification checklist (from repo AGENTS.md)

- `npm run test:leon-vasari` and `:panelui` and `test:settings` must pass.
- `npm run test:pageturn:contract` and `test:pageturn` — page-flip engine frozen.
- `node tools/build-fde-bundle.js` then hash check.
- `ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
  --test-concurrency=1 --test-force-exit --test test/discovery-*.test.js`.
- Static seam scan: `node -e "console.log(require('./tools/integration-audit').audit().offContractKeys)"`
  must be `[]` (graph key prefixes must be unique).

## Rollback

Remove the three additive registration lines in `main/ipc.js`, `preload.js` and
`renderer/index.html` (plus the two discovery-v2 includes); the new directories become
inert with no schema change. The `ud_*` tables are additive and never drop existing rows.
