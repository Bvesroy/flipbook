# Batch 2 — `npm test` regression snapshot (read-only)

- Run: `npm test` in `/Users/bves/Developer/Projects/flipbook` (Electron `ELECTRON_RUN_AS_NODE`, `--test test/*.test.js`, concurrency 1), 2026-11-26. Exit 1. No source edits, no fixes applied.
- TAP totals: `tests 1964`, `pass 1916`, `fail 14`, `suites 35`, `skipped 34`, `cancelled 0`, `todo 0`. Per-file `1..N` plans precede the final `#` summary; use the `#` totals.

## Failing tests (14)

| TAP # | Test name | File |
|---|---|---|
| 732 | seam: a required book reference is a foreign key | test/integration-seams.test.js |
| 736 | seam: every channel preload exposes is answered by main | test/integration-seams.test.js |
| 962 | course builder grounds a course in an existing Learn course | test/learn-batch3-core.test.js |
| 963 | course builder refuses an objective with no indexed support | test/learn-batch3-core.test.js |
| 964 | adaptive engine does not derive mastery from reading time | test/learn-batch3-core.test.js |
| 965 | mastery requires verified attempts and manual overrides win | test/learn-batch3-core.test.js |
| 968 | spaced repetition is deterministic and per-card | test/learn-batch3-core.test.js |
| 969 | examination labels unverifiable answers and hides answers before submission | test/learn-batch3-core.test.js |
| 970 | visualizer renders real computed geometry and escapes injected text | test/learn-batch3-core.test.js |
| 971 | formula explorer evaluates numerically and refuses assumption violations | test/learn-batch3-core.test.js |
| 973 | IPC errors preserve their code and mutations broadcast learn3:changed | test/learn-batch3-preservation.test.js |
| 974 | preload exposes a learn3 bridge without touching the learn bridge | test/learn-batch3-preservation.test.js |
| 977 | additive schema never modifies an existing table | test/learn-batch3-preservation.test.js |
| 1258 | connections save/list/clear roundtrip | test/pk-store.test.js |

## `lab:` / `research-lab` check

- **No.** None of the 14 failing test names — nor any of their failure messages — mentions `lab:` or `research-lab`.
- The 50 `lab:` / `Research Lab (Batch 2)` string hits in the log are all inside the `actual:` preload-source dump captured as *evidence* for failing test #974; that test failed on `bridge group recall`, not on Research Lab behavior.
- Research-lab suites (`test/lab-core.test.js`, `test/lab-features.test.js`, `test/research-*.test.js`) produced no failures in this run.

Raw TAP log: `/private/var/folders/_5/qk9tkd653n9dnvt9mbvf3r500000gn/T/opencode/batch2-npm-test.log` (temp, 12336 lines).
