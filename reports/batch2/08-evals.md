# 08 — Evals / test-coverage audit (Batch 2 Research Lab)

Scope: read-only review of `test/lab-core.test.js` (8 tests) and
`test/lab-features.test.js` (10 tests) against the ten features in
`docs/manual/RESEARCH_LAB_MANUAL.md` and `main/research-lab/index.js:120-196`.
No tests were executed; no source files were changed.

## Baseline (what is covered)
- Contracts, schema idempotence/preservation, store round-trips, evidence integrity, additive schema + IPC seam, renderer IIFE rule: covered.
- All ten features are reachable through `createResearchLab`; agent, claim verification, gaps, citation network and exports get behavioural assertions. The remaining features get an `ok === true` smoke only (`lab-features.test.js:150-164`).
- No-evidence honesty is asserted once, for the orchestrator only (`:101-118`).
- Cancellation is asserted as a persisted status value once (`:120-135`).
- Provenance is asserted at the evidence builder only (`lab-core.test.js:153-186`).

## Critical gaps
1. **`retryAgent` is never tested.** `lab-features.test.js:120` names it in the title, but the body calls only pause/resume/cancel/reload/get (`:124-134`). A broken retry path ships green.
2. **Cancellation is status-only.** No test cancels *in-flight* work or asserts late `stage`/`results` events are suppressed after `cancel` — the documented late-chunk-resurrection failure mode. `chatCancel` (feature 9) has zero coverage.
3. **No-evidence honesty covers 1 of 10 features.** Claim verification (`:168-182`) runs only with evidence present; no assertion that zero evidence yields `insufficient-evidence` rather than `supported`. The citation network asserts only `typeof graph.incomplete === 'boolean'` (`:209`), never that empty identifiers produce an empty, `incomplete: true` graph. `reviewGenerate`, `compare`, `questionsGenerate` and `chatAsk` have no empty-retrieval case at all.
4. **Provenance invariant is untested at consumption sites.** "Quote must be a literal retrieved span; model prose never promoted" is checked only in `evidence.validate()` (`lab-core.test.js:177-178`). The ten-feature smoke asserts only `ok`, so review/compare/questions/chat outputs are never inspected for invented quotes, DOIs, authors, years or pages. The exports test (`:212-228`) asserts content presence and one DOI — an unresolved record carrying a fabricated DOI passes.
5. **Unavailable-document path is never exercised.** The harness sets `documentText: async () => null` (`lab-features.test.js:48`), but no test drives it; manual rule 2 ("unindexed documents are reported as unavailable") is unverified.
6. **IPC seam assertion can pass vacuously.** `:239-242` compares defined vs exposed channel sets; deleting a channel from *both* files keeps them equal. No count check against the documented 45 channels and no `ipcMain.handle` duplicate check (startup-throw risk).
7. **Breadth:** read/update/export/list ops (`index.js:147-196`) are unexercised; a smoke `ok` on the primary op does not cover persistence round-trips of generated artifacts.

## Verdict
Coverage is adequate for schema/store integrity and the additive-integration invariant, but the three honesty-critical guarantees this batch claims — no fabricated provenance, insufficient-evidence disclosure, and cancellation that actually stops work — are each covered at one layer only or not at all. Items 1–5 are release-blocking eval gaps.
