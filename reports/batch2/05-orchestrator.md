# 05 — Orchestrator audit (FlipBook Batch 2 packaging)

Read-only audit of `main/research-lab/orchestrator.js` against `contracts.js`, `main/research-lab/ipc.js`, `preload.js`, `renderer/research-lab/lab-view.js`. Verdict: all six mechanisms exist, but three defects surface in the packaged app.

## Dimension verdicts
- **Concurrency bound — OK.** Real counting semaphore, `createSemaphore()` :154-189, hard-capped at `CEILINGS.concurrency` (6), instantiated with `DEFAULTS.concurrency` (4) at :1468. `executeWave` enqueues all specialists via `Promise.all` :1273. Aborted waiters rejected in `pump()` :161-165.
- **Cancellation — OK.** Local `AbortController` :111-137; `gate()` checks at every async unit :504-510; caller signal linked :1419-1431; `cancel()` aborts, releases pause waiters and preserves completed agents :1649-1679.
- **Pause/resume/retry — PARTIAL.** Gate-based pause works :1599-1625, but pause ignores the timeout clock and resume/retry lose scoped inputs (bugs 2, 3).
- **Evidence sharing — OK.** Single `run.pool` + `poolKeys` :1473-1474; `integrateEvidence()` is synchronous :773-801 so no interleaving; critic/synthesizer read the whole pool :1008, :1159.
- **No-fabrication — OK.** Model prose forced to `analysis`, never `quote` :719-723, :1170-1175; facts built only from retrieved text :898-938; zero-evidence path yields explicit insufficient report + error :1065-1068, :1357-1363.
- **Persistence — DEFECT.** Session payload drops the error array (bug 1).

## Bugs that surface in the packaged app
1. **HIGH — errors vanish after restart / in `get()`.** `addError()` appends only to `run.errors` :350-361 and calls `persist()`, which writes `run.payload` :332-348; but `run.payload.errors` is initialised `[]` for new runs :1464 and never updated — it is copied from `session.payload` only on resume :1504. `get()` therefore returns `errors: []` :1573,:1584, and `lab-view.js:317` ("Unavailable sources & errors") renders empty for any stored/hydrated session, even though `payload.counters.errors` :375 reports a nonzero count. The header's "explicit error entry … survives an app restart" is false.
2. **HIGH — scoped inputs lost on resume/retry after restart.** `start()` persists only `{mode, offline}` :1531; `documentIds/sources/maxAgents/timeMs` live in `run.input` :1451-1457 and are never written to the session payload by `persist()` :337-344. `resume()` :1632-1636 and `retryAgent()` :1691-1695 rebuild the run from `session.payload.<field>`, which is always absent → resumed run silently re-searches the *entire* library and all sources instead of the user's selection (and gets a fresh default time budget).
3. **MED — pause does not suspend the time budget.** `pause()` :1599-1614 never touches `run.timer`; `clockFor()` :1407-1417 aborts on the original deadline even while paused. The aborted run finalises as partial **DONE** (`cancelled: !run.outOfTime` is false at :1402), so a user who pauses and returns later is told "already finished" :1629-1631, with a silently partial report.

## Notes (not user-facing)
- `activeRun` :637,:1205,:1246 is a cross-run global race, but its only consumer is the unused `safeEvidenceFn()` :622-635; dead code, no packaged-app effect.
- `retryAgent()`'s aborted-controller branch :1711-1714 is unreachable after the terminal-status guard :1686-1688.
- Compliance: no source files modified; only this report created.
