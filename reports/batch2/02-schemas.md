# Batch 2 — Research Lab IPC schema audit

Read-only audit, 2026-11-26. Sources: `main/research-lab/ipc.js`, `preload.js` (lab bridge), `docs/api/RESEARCH_LAB_IPC.md`; cross-checked `main/ipc.js` and `docs/architecture/RESEARCH_LAB_INTERFACES.md`. Verdict: **MISMATCH — docs stale; main↔preload in lockstep.**

## Verified counts
- `ipc.js:11-66` declares 45 `CHANNELS`; `ipc.js:90-153` registers 45 `handle()` calls — one per key, zero duplicates, zero unhandled keys. No other `ipcMain.handle('lab:…')` exists in the repo.
- `preload.js:1855-1908` exposes 45 `invoke` lab methods; every string equals its `ipc.js` constant (45/45, both directions). `lab:retry-agent` (`ipc.js:19`, `preload.js:1862`) is the sole hyphenated name and matches.
- Envelope is centralized at `ipc.js:76-88`: success `{ok:true,data}` (`undefined→null`, :80), failure `{ok:false,code,message}` (:82-86). No handler bypasses it.

## Mismatches
1. **34 of 45 documented channel strings are stale** (camelCase vs shipped colon-grouped). Examples: `lab:reviewGenerate` (`docs/api/RESEARCH_LAB_IPC.md:76`) vs `lab:review:generate` (`ipc.js:22`, `preload.js:1865`); `lab:gapsAnalyze` (:85) vs `lab:gaps:analyze` (:27/:1870); `lab:chatNew` (:127) vs `lab:chat:new` (:49/:1892); `lab:noteCreate` (:137) vs `lab:note:create` (:55/:1898); `lab:retryAgent` (:67) vs `lab:retry-agent` (:19/:1862). Full stale set spans review/gaps/compare-get+list/verify-get+list/citations/questions/chat/notebook. The Feature→channel map repeats them (`:183-193`). The doc anticipated this at `:13` and says the Bridge method column is authoritative — that column is correct. Only 11 names match (8 session channels, `lab:compare`, `lab:verify`, `lab:openDocument`).
2. **Failure-code fallback mismatch**: doc specifies `code: err.code || 'internal'` (`docs/api/RESEARCH_LAB_IPC.md:24`, registry `:32-42`); `ipc.js:84` emits `err.code || 'lab_error'`, absent from the FAILURE registry. Every unmapped throw yields an undocumented code.
3. **Second broadcast channel undocumented**: doc asserts `lab:event` is the sole broadcast (`:155,:176,:194`); `main/ipc.js:1581` sends `lab:open-document`, consumed by `preload.js:1916-1921` (`onOpenDocument`). That method is also absent from the locked bridge surface (`docs/architecture/RESEARCH_LAB_INTERFACES.md:111-127`). Benign navigation ack, but breaks the single-broadcast claim.
4. **Stale authority header**: `:5` says `ipc.js` did not exist; it now exists and is declared authoritative at `:13,:174-175`.
5. **Passthrough caveat** (`ipc.js:79`): a service result already carrying an `ok` key is returned verbatim, skipping the `data` wrapper; documented shape assumes `ok` is reserved. No observed result collides today.

## Actions
None — read-only; report created only at `reports/batch2/02-schemas.md`.

## Follow-ups
- Docs owner: reconcile Channel column (`docs/api/RESEARCH_LAB_IPC.md:60-153,183-193`) to colon strings; fix code fallback (`:24`); document `lab:open-document`; refresh `:5`.
- Implementation owner: consider reserving `ok` in the passthrough (`ipc.js:79`).
