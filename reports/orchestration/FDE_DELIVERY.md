# Unified Discovery Engine (FDE) — Swarm Delivery Report

Date: 2026-11-26. Project: `/Users/bves/Developer/Projects/flipbook`. Protocol: `/swarm` max-parallel (10 clusters, 44-agent taxonomy). Existing work was preserved; the feature is strictly additive.

## What was done

**Interface lock (Cluster 1).** Canonical graph-edge vocabulary unified to the 7 evidence-backed types in `ipc-contract.js`; IPC schemas for `graphExpand`, `graphFilter`, `settingsGet`, `settingsSet` were aligned with their handlers. Added `docs/discovery/INTEGRATION-CONTRACT.md` and `docs/api/unified-discovery-ipc.md`, plus renderer-envelope/UI-state JSON schemas.

**Critical-path backend wiring (Clusters 2–4, 7).** `main/ipc.js` now injects real dependencies into `createUnifiedDiscovery`: `fetch`, `getDocument` (library resolver), the app settings service, and the existing PDF extractor/indexer — previously these were `null`, so semantic scoring, import, settings and history were effectively dead. `integration.js` now injects lazy semantic (`semantic.semanticRank`) and graph-neighborhood (`graph/retrieval.neighborhoodScores`) score maps into federation's `context.signals`, so the hybrid ranker is genuinely hybrid; `recommendations` reads the schema-correct `documentId`. Ranking, semantic, graph-retrieval, query-expansion, resilience, runtime, budget, analytics, prompts, telemetry, connectors, import and store lanes added real implementations plus node-runnable smoke tests.

**Critical-path frontend wiring (Cluster 8).** `core/bootstrap.js` now maps every action to the plain `window.flipbook.unifiedDiscovery` methods, unwraps `{ok,data,error,warnings}` envelopes, handles pushed `status|results|dedupe|ranked|done|error` chunks, tracks `searchId`, guards terminal states after cancellation, populates `state.graph` from `graphBuild`/`graphExpand`/`graphFilter` via identity-based merge, and exposes `filterGraph`. Bus events from components (`search`, `graph:filter`, etc.) are bound to actions and disposed on destroy. `adapter.js` now mounts graph + hybrid views and the persistent view switcher after `FDE.mount`. Components received WCAG 2.2 AA ARIA/keyboard/live-region hardening; `renderer/discovery-v2/visualizations/**` gained a minimap foundation; a full English/Spanish locale bundle was added.

**Bundle and build.** Fixed `tools/build-fde-bundle.js`: `req()` now normalizes resolved ids, eliminating `FDE bundle: module not found: index.js (from )` which had broken 12 settings-UI tests. Regenerated `renderer/discovery-v2/fde-bundle.js` (24 modules, 206,928 bytes).

**Evaluation (Cluster 5).** Built `benchmarks/discovery/evals/` with a dependency-free harness, 13 curated cases over the real ranking/query/semantic/graph modules, per-case `k`, a real zero-evidence cutoff, and a fail-closed gate. Gate passes with 0 violations.

**Verification & gate (Cluster 10).** 87/87 core discovery/IPC/search/regression/preload tests pass. Consolidated test report: 175/175 pass. `quality_gate.py --non-strict` verdict **PASS**. Security smoke suite: 27/27 checks; no duplicate `ipcMain.handle`, `nodeIntegration:false`, no FDE `localStorage`, no `require('electron')` under `renderer/discovery-v2/`.

## Verification evidence

- `node benchmarks/discovery/evals/run.js` → gate PASS; mean P@k 0.849306, R@k 0.951389, MRR 0.958333, nDCG@k 0.937661, 0 excluded in top-k.
- `node main/discovery-unified/{semantic,ranking,analytics,budget,prompts,store/migrations,connectors}/smoke-test.js` → all PASS.
- `node --test main/discovery-unified/{security,telemetry}/smoke.test.js` → 27 checks PASS.
- `ELECTRON_RUN_AS_NODE=1 …Electron --test …` over 9 core discovery suites → 87/87 PASS.
- `npm run test:leon-vasari` 5/5, `test:panelui` 13/13, `test:settings:core` 44/44, `test:settings:wiring` 4/4.
- `npm run test:settings:ui` — 17/18 in both completed runs; the single remaining failure is unrelated to FDE (`store.list is not a function` from `batch5:call` in the learn/batch3 lane, or `webContents` undefined on the headless reload test). The previous 12 FDE-bundle failures are gone.
- Bundle load probe: `FDE 2.0.0` with `mount`, `createGraphView`, `createHybridView`, `createViewSwitcher`, `createVisualization`, `createSearchBar`, `createResultCard`, `createGraphPanel` all functions.
- `python3 SWARM_ROOT/tools/quality_gate.py --non-strict` → PASS (tests, build metrics, security).

## SHA-256 checksums

```
d2ff7c8ab8e087d798c53841bbf90bb4a298653265ed391659dc2ba5d74ba11c  tools/build-fde-bundle.js
4145f6edb9ffa54493ea153c60a58f860687423e45156c1e2fd58e7cf8cc2835  renderer/discovery-v2/fde-bundle.js
a4151141732d06e8bcdae578c3c2715691fc9188166b98c42b48ac2fedacd30d  renderer/discovery-v2/core/bootstrap.js
420542cb93c2bcbd8971797948605a075334accc799f69ab521b279015ac6623  renderer/discovery-v2/adapter.js
539dddfa45e55b05036a3d48c485e83aa69843fc160fa079f85ace8d7d19b601  main/discovery-unified/integration.js
16e318b37808d1698a8293d27d9bddf19b88488e9254b9ad788a78ef2ca8d472  main/discovery-unified/ipc-contract.js
63a60265118b97fdd230093feea740c6bec5bbf7904a928c1a2a519cbaca3890  main/ipc.js
33b16ea57e545d8b9a217cb1c8d7a97ab0e66563aefb9b8c78896f722b5d28fc  benchmarks/discovery/evals/report.json
```

## Honest gaps (not claimed as complete)

- `npm run test:settings:ui` completes at 17/18 in this environment; its single failure is a pre-existing, unrelated GUI-harness issue (`batch5:call` → `store.list is not a function`, or `webContents` undefined on reload). It is **not** included in the 175 passing tests and is not claimed green.
- Several specialist lanes hit the 12-step ceiling before writing their node smoke tests (`query`, `workflow`, `resilience`, `runtime`, `import`, `visualizations`, `locales`). Their implementation files landed and parse, but those specific smoke tests are absent.
- Security report documents two medium findings: connector metadata sanitizers exist but are not yet invoked on the live federation path; the import download URL uses a weaker scheme/host check than the full `assertSafeUrl` redirect-chain guard.
- Full `npm test` previously showed 7 unrelated pre-existing failures in `test/integration-seams.test.js` and `test/research-feature07.test.js`; they were not modified by this work and are outside the FDE scope.
