# Batch 2 — Concurrency & Cancellation Audit (research-lab)

Scope: `main/research-lab/{orchestrator,retrieval,chat,llm}.js`, read-only. Bounds verified: orchestrator counting semaphore = 4 default / 6 hard cap (`contracts.js:147,159`; `orchestrator.js:154-155`), applied to agents and the critic/synthesizer barriers (`:1255,1371,1392`). `llm.js:222-225` builds its own FIFO semaphore from caller options with **no `CEILINGS` cap** (`:455-456`) — a caller can raise in-flight provider calls without bound.

## Findings

1. **HIGH — deadlock: abort while paused never wakes the gate.** `gate()` (`orchestrator.js:504-510`) awaits a promise parked in `run.pauseWaiters`; only `releasePause()` (`:512-518`) wakes it. Callers of `releasePause`: `resume` (`:1622`), `cancel` (`:1668`), `remove` (`:1729`), `dispose` (`:1758`). The timeout abort (`:1413`) and external-signal abort (`:1421`) call `controller.abort()` only. A paused session whose time budget expires, or whose caller signal aborts, therefore stays parked forever: `runSession` never unwinds, `finalize` never runs, and `status()` keeps counting it active (`:1743`). Fix: call `releasePause(run)` in both abort paths, or race the pause promise against `signal.abort`.

2. **MED — listener/reference leak on completion.** `run.unlink` is installed at `:1507` by `linkExternalSignal` (`:1419-1431`, attaches to the caller's `AbortSignal`) but detached ONLY in `remove` (`:1731`) and `dispose` (`:1760`). `finalize` (`:1281-1323`) and `cancel` (`:1649-1679`) never invoke it, so every finished/cancelled session leaves a listener on a possibly long-lived external signal, retaining the whole run graph. The returned cleanup is already idempotent; call it in `finalize`.

3. **MED — queued agents cancel only when a slot frees.** `createSemaphore` (`:154-189`) checks `waiter.signal.aborted` only inside `pump()` (`:162-165`), which runs on acquire/release; queued waiters register no abort listener. Unlike `llm.js:241-255` (splices the waiter and rejects on abort), a cancelled queued agent's `acquire()` stays pending and `waiting()` reports stale entries until some holder releases. Fix: mirror the llm.js `onAbort` splice/reject.

4. **MED — abort is cosmetic for external search.** `withAbort` (`retrieval.js:41-58`) uses `Promise.race`, which does not cancel the losing promise. `searchExternal` (`:199-209`) never forwards `opts.signal` into `research.search(params)`, so aborted network work continues in the background and only its result is discarded. `documentText` (`:260-290`) has no signal checks at all. Fix: pass the signal into the service and/or gate before dispatch.

5. **MED — chat cancel does not reach in-flight calls when an external signal is supplied.** `chat.js:487-488` prefers the caller's `signal` over the internal controller for retrieval, and `:582` does the same for the model call. `cancel()` (`:796-801`) aborts only the internal controller, so those downstream operations are never signalled; the ask notices only at stage-boundary checks (`:469,480,490,503,518,577,584,594,606`). Fix: composite/relay signal so internal cancel reaches forwarded calls. (Ask-side cleanup itself is correct: `finally` detaches `unlink` at `:767-771`.)

6. **LOW — timer retained after finalize/cancel.** `clockFor` (`:1407-1417`) uses an `unref()`'d `setTimeout`; neither `finalize` nor `cancel` calls `clearTimeout`. Harmless (guarded by `run.finalised` at `:1410`) but retains a timer + run closure per session until budget expiry.

## Actions taken
Read-only audit; no source edits. Only this report file was created.

## Follow-ups
- Orchestrator owner: findings 1–3 and 6 — `releasePause` on every abort path, `unlink` in `finalize`, abort listener in semaphore, clear timer.
- Retrieval/chat owner: findings 4–5 — forward signals into services; relay internal cancel into forwarded signals.
- Hand-off to `test-generator`: paused-timeout deadlock watchdog test and queued-agent cancel test.
