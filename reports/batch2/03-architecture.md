# FlipBook — Batch 2 packaging architecture verification

Scope: read-only review of `main/research-lab/index.js`, `main/ipc.js` wiring and
`docs/architecture/RESEARCH_LAB_INTERFACES.md`. No source files were edited.

## Summary

Verdict: **no architectural regression**. All four requested properties hold.
Batch 2 is a parallel subsystem over the existing composition root, not a second
runtime, database or provider manager.

## Findings

1. **Additive construction under try/catch — PASS.** Every feature factory is
   constructed through `safe()` (`main/research-lab/index.js:39-50`), which catches
   load/build failure, records it in `unavailable`, logs it and returns `null`;
   callers get an honest `{ok:false, code:'unavailable'}` envelope (`:94-113`).
   The whole composition is additionally guarded at `main/ipc.js:1560-1594`,
   where failure nulls both `researchLab` and `activeResearchLab` (`:1590-1593`).
   This matches the documented degradation rule (`RESEARCH_LAB_INTERFACES.md:3-5`).

2. **No rebuild of Batch 1 services — PASS.** `createResearchLab` receives the
   live instances by injection: `db: store.getDb()`, `store`, `searchService`,
   `discovery`, `knowledge`, `graph`, `aiService` (`main/ipc.js:1562-1570`),
   exactly the reuse mandated by the contract (`RESEARCH_LAB_INTERFACES.md:15-17`).
   It opens no second DB; schema creates only `lab_*` tables on the same handle
   (`main/research-lab/schema.js:30,199-200`). All `lab:*` channels are registered
   in one place (`main/research-lab/ipc.js:12-65,76`), so no duplicate
   `ipcMain.handle` collision. Downstream Batch 6/Batch 5 compose the same
   instance (`main/ipc.js:3835,4055`), not a fresh one.

3. **Service returned for MCP — PASS.** `researchLab` is a member of the object
   returned by `registerIpc` (`main/ipc.js:4100`); `main.js:261` captures that
   object and `main.js:300-301` passes it to `createMcpService` via a spread, so
   MCP tools and IPC calls share one service instance (`:4101-4102`).

4. **Dispose wired — PASS.** `service.dispose()` releases the orchestrator and
   chat controllers (`main/research-lab/index.js:209-212`); `main.js:329-336`
   resolves it through `getActiveResearchLab` in the `before-quit` hook inside
   try/catch, so cleanup cannot break shutdown. Exported at `main/ipc.js:4125`.

## Observations (not regressions)

- No MCP tool currently calls the lab service (`main/mcp/tools/` has no lab
  module; grep for `researchLab` there and in `main/mcp/service.js` is empty).
  The handle is correctly handed over; tool exposure is a separate, optional step.
- `safe()` closes over `deps` declared later (`index.js:42` vs `:52`), but every
  call occurs at `:66+`, after initialization — no temporal-dead-zone fault.

## Actions taken

Read-only verification only; sole created file: this report.

## Follow-ups

- Owner (MCP lane): decide whether to add lab tools; no action required to keep
  the wiring correct.
