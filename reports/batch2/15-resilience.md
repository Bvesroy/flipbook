# Batch 2 — Resilience / graceful degradation (read-only verification)

Scope: `main/research-lab/index.js` + 19 modules, wiring in `main/ipc.js:1560-1594`, bridge `preload.js:1854`, renderer `renderer/research-lab/`. Method: static read only; no tests or fault injection run, no source edits. Date 2026-11-26.

## Verified degradations
- **Per-module isolation:** `safe()` wraps every factory; a throw or null result is recorded in `status().unavailable` and that feature's calls return `{ok:false,code:'unavailable'}` via `missing()`/`call()` — one broken module cannot abort assembly (`index.js:40-49,94-113,120-134`).
- **App-open isolation:** whole-lab construction and `registerIpc` sit in try/catch; failure nulls the lab with a console error and never blocks `createWindow()` (`main/ipc.js:1560-1594`, `main.js:323`). Quit-time disposal is guarded (`main.js:332-336`).
- **No provider:** `resolveProvider()` failure → `offlineResult()` returns schema-shaped deterministic data flagged `offline:true` (`llm.js:474-498,531-547,560-567`); provider/network failure returns a typed error envelope, not a throw (`llm.js:600-610`); budgets return `budgetFailure` (`llm.js:523-529,573-574`).
- **No sources:** missing research client → empty records plus error entry (`retrieval.js:192-196`); library/graph/knowledge failures catch into `{passages:[],errors:[…]}` (`retrieval.js:183-187,310-311,334-335`); `sourceStatus()` catches and returns `[]` (`retrieval.js:340-370`).
- **Deterministic fallbacks:** orchestrator (`orchestrator.js:232-259,576-577,622-628,639`), gaps (`gaps.js:532-612,650`), comparison (`comparison.js:275,721`), claim verification (`claim-verification.js:580-616,725`), questions (`questions.js:618-666`), chat (`chat.js:607-616`), exports fall back to Markdown (`exports.js:657-731`).
- **Envelope discipline:** every channel wrapped in try/catch → `{ok,code,message}` (`main/research-lab/ipc.js:76-88`); renderer `call()` normalises and catches rejected invokes (`renderer/research-lab/lab-core.js:33-53`); `lab-entry.js:77-101` paints an explicit "unavailable" view.

## Risks
1. **MED** — `status()` is not failure-isolated: `store.stats()` (`index.js:132`) and `model.status()`/`retrieval.sourceStatus()` (`:130-131`) run without per-field guards. If any throws, `lab:status` returns only an error and loses `unavailable`/`features` diagnostics — the panel degrades exactly when needed. Recommend per-field `Promise.resolve().then(...).catch(...)`.
2. **MED** — full-lab failure registers **no** `lab:*` handlers (`main/ipc.js:1590-1594`) while preload still exposes the bridge (`preload.js:1854-1855`). Renderer sees `bridge()` truthy (`lab-entry.js:93`) → mounts LabView → every call rejects with "No handler registered" as toasts instead of the `unavailable()` page. App still opens; UX degradation only. Recommend a fallback `lab:status` handler or a `labAvailable` flag.
3. **LOW** — partial IPC registration: `registerLabIpc` registers ~49 handlers sequentially (`ipc.js:76-153`); a mid-loop `ipcMain.handle` throw (duplicate channel) leaves earlier handlers bound while the outer catch nulls `researchLab` (`main/ipc.js:1590`). State inconsistency on re-init.
4. **LOW** — `safe()` guards synchronous construction only (`index.js:40-49`). Async work from a factory is internally guarded today (`orchestrator.js:1409,1553,1644`; `gaps.js:548-601`), but a future module scheduling unguarded async work would emit unhandled rejections outside `unavailable[]`.
5. **INFO** — `createResearchLab` hard-throws without a DB (`index.js:35`) and `createLabStore` (`:37`) is outside `safe()`. Acceptable because `main/ipc.js:1590` catches, but a schema failure takes down all 10 features rather than just persistence.

## Verdict
Graceful degradation holds: providers, sources and individual modules each have defined fallbacks, and no failure path reaches `createWindow()`. Accept with risks 1-2 as follow-ups. Verification is static; read-only scope precluded fault-injection or runtime confirmation.
