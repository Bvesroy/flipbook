# PK quality gate — write-first verification (2026-11-26)

Scope: `main/pk/`, `renderer/pk/`, full suite, targeted scripts, protected-file hashes, service load smoke.
All numbers below are taken from actual command output; temp captures live in
`/private/var/folders/_5/qk9tkd653n9dnvt9mbvf3r500000gn/T/opencode/`.

## 1. Syntax (`node --check`, every file under `main/pk/` + `renderer/pk/`)

- **37 JS files PASS**, 1 file fails: `renderer/pk/pk.css` → `ERR_UNKNOWN_FILE_EXTENSION`.
- The CSS failure is tool inapplicability (`node --check` parses JavaScript), not a code defect. CSS was not otherwise validated.
- Breakdown: 23 files in `main/pk/` (all PASS), 15 files in `renderer/pk/` (14 JS PASS + 1 CSS N/A).

## 2. Integration audit — `node tools/integration-audit.js --json` (exit 0, stderr empty, 400,576 bytes)

- `generatedAt`: `2026-11-25T22:39:55.701Z` (previous-day UTC snapshot; may predate in-flight edits).
- **Blockers: 12.** **2 mention `/pk/`**:
  - `table "IF" is declared with different shapes by 9 modules: ... main/pk/migrations.js:6, main/pk/migrations.js:35`
  - `table "library_state" is declared with different shapes by 3 modules: main/pk/migrations.js:126, main/reading/schema.js:48, main/store.js:152`
- PK IPC health: `pk` namespace has **57 channels**; **unhandled 0, duplicates 0, dead 0, unreachable 0**.
- Repo-wide IPC: `handledCount=943`, `invokedCount=900`, `unhandled=["batch5:call"]` (1, not PK), `duplicates=0`, `unresolved=1` (`main/ingest/ipc.js:193`, dynamic arg), `unreachable=44` (none PK).
- Dead files: 3, all `main/batch5/*`; `staleRootFiles=[]`.

## 3. Full suite — `npm test` (exit 1)

Summary lines (note: the `1..1785` plan is per-file; suite totals come from `#` lines):

| Metric | Baseline | Observed | Delta |
|---|---|---|---|
| tests | 1884 | **1945** | +61 |
| pass | 1846 | **1899** | +53 |
| fail | 5 | **13** | **+8** |
| skipped | 33 | **33** | 0 |
| cancelled | 0 | 0 | 0 |
| suites | — | 36 | — |

**Failures increased.** Baseline failure names were not supplied, so exact "new" attribution is not provable; 10 of the 13 failures are in newly added, untracked `test/pk-*.test.js` files, and 3 are non-PK (`integration-seams` ×2, `text.test.js` ×1), strongly indicating the +8 are PK-related.

All 13 failing tests with their recorded assertion errors:

| Test | Error |
|---|---|
| seam: a required book reference is a foreign key (`test/integration-seams.test.js`) | `a required book_id must declare REFERENCES books(id) so deleting a book cannot orphan it` |
| seam: every channel preload exposes is answered by main (`test/integration-seams.test.js`) | `a channel with no handler rejects at runtime, which surfaces as a dead button` |
| preload.js contains all 57 pk channel literals (`test/pk-integrity.test.js`) | `preload.js missing channel literal pk:status (status)` |
| main/pk/ipc.js registers each channel exactly once (`test/pk-integrity.test.js`) | `ipc.js should register pk:status exactly once` (expected 1, actual 0) |
| renderer/index.html still links legacy css/js seams (`test/pk-integrity.test.js`) | `renderer/index.html missing leon-vasari-effects.css` |
| all pk_ tables use CREATE TABLE IF NOT EXISTS (`test/pk-schema.test.js`) | `pk_state DDL lacks IF NOT EXISTS` |
| ideas save/list/get/remove/connect roundtrip (`test/pk-store.test.js`) | `ideas.save.idea.book_id is undefined` |
| claims save/evidenceFor/trace roundtrip (`test/pk-store.test.js`) | `claims.save.claim.quote is undefined` |
| gaps save/list/clear roundtrip (`test/pk-store.test.js`) | `gaps.list should include saved gap` |
| connections save/list/clear roundtrip (`test/pk-store.test.js`) | `connections.list should include saved connection` |
| assistant conversation/message/history/clear roundtrip (`test/pk-store.test.js`) | `store.assistant.history is not a function` |
| jobs enqueue/next/complete/status roundtrip (`test/pk-store.test.js`) | `jobs.enqueue.job.result is undefined` |
| a scanned page is read by OCR only when asked, and the reading is cached (`test/text.test.js`) | `'native' == 'ocr'` |

Observed causes (verified by reading code, not inferred from counts):

- `test/pk-integrity.test.js` resolves files with `findFile(basename)` that walks the whole repo including `backup/`, `backups/`, `node_modules/`. It picks `backup/v0_baseline/index.html`, `backups/2026-08-08-phase0-done/preload.js`, and `main/batch5/selection-toolbar/ipc.js`. The real `renderer/index.html` **does** contain `leon-vasari-effects.css` (line 82) and `leon-vasari-effects.js` (line 1075); the audit found 57 live `pk:` channels. These three failures are test-harness defects.
- `test/pk-schema.test.js` asserts `IF NOT EXISTS` against `sqlite_master.sql`. SQLite strips that clause from stored DDL; the source at `main/pk/schema.js:58` is `CREATE TABLE IF NOT EXISTS pk_state (...)`. This failure is also a test-harness defect.
- Remaining PK store failures are consistent with fixture/implementation vocabulary mismatch (`{text}` vs `pk_gaps.subject`, `{from,to}` vs `pk_connections.from_subject/to_subject`, `store.assistant.history` not exposed — store has `conversations/messages/saveConversation/appendMessage/clearConversation`) and with `assertPlainData` rejecting nested `undefined` fields. These are real failing tests; root-cause ownership needs the PK lane.

## 4. Targeted scripts

| Script | Exit | Result |
|---|---|---|
| `npm run test:leon-vasari` | 0 | 5 tests / 5 pass / 0 fail / 0 skipped |
| `npm run test:panelui` | 0 | 13 tests / 13 pass / 0 fail / 0 skipped |
| `npm run test:pageturn:contract` | 0 | 16 tests / 16 pass / 0 fail / 0 skipped |
| `npm run test:pageturn:ui` | 1 | `npm error Missing script: "test:pageturn:ui"` — script is not defined in `package.json` |
| `npm run test:pageturn` (fallback for the missing script; runs `test/pageturn-ui.test.js`) | 0 (npm) | TAP root `not ok 1 - page turn engine`, 2 of 8 subtests failed; see below |

Fallback detail (`test/pageturn-ui.test.js`, re-run after temp captures were wiped by a server restart):

- `not ok 1 - the engine keeps the original reader contract` — `a normal turn takes the original 500 ms`, expected `500`, actual `400` (`test/pageturn-ui.test.js:188`).
- `not ok 6 - single mode is a one-page portrait surface` — `one page at a time`, expected `'portrait'`, actual `'landscape'` (`test/pageturn-ui.test.js:286`).
- The other 6 subtests pass, including "two panes turn independently" and "closing a pane stops the engine and removes its surface". npm reports exit 0 despite the failing TAP root test; the TAP result is the reliable signal.
- Startup noise in that run (not counted as a test failure): `Error occurred in handler for 'batch5:call': TypeError: store.list is not a function` from `main/batch5/core.js:205`, and a duplicated `libgio-2.0.0.dylib` class warning.

## 5. Protected-file SHA-256 (current; session-start baseline values were not available to this subagent)

| File | SHA-256 | vs `HEAD` |
|---|---|---|
| `renderer/tabs/document-pane.js` | `f24fb054f0f6c6dcbb691cbc8aea386004dcf6361064857f152e29541daf7c38` | SAME |
| `renderer/leon-vasari-effects.css` | `b606a9931448f2e539aa577d48715f477a1737bba5362570e2c87001d06dbe08` | SAME |
| `renderer/leon-vasari-effects.js` | `5d6c21a95233a40b8154ca774fbc9eb7efcbb9624bf4540795cfd0cfd5474cc7` | SAME |
| `renderer/panelui-components.css` | `6942238e5ecf89281b60a300b92fe5610006d4e00af9027aaf16833f59b3f63c` | SAME |
| `renderer/panelui.js` | `95a823ed3687b45ed4329be45a3e9e70d436426cce8256524b961ac056125432` | SAME |
| `test/pageturn-contract.test.js` | `d740272b66a1e5da3ec78d57c215968d9b33e8e34078e61dbe26cc7d22db50ff` | SAME |
| `test/pageturn-ui.test.js` | `b67a1ee9810b2bcd6f6f2f1d27aae237d8fa1316f3235e0bced83e71a9e9addb` | SAME |
| `test/leon-vasari-effects.test.js` | `e019e05add2f7a963bb8b586e5f2ad314e3ec5099a7fd80750691581936111b8` | SAME |

All eight files match `HEAD`; no cause to fail on hash difference. No baseline hash file found in `reports/`, `metrics/` or `tools/`.

## 6. Load smoke

- Exact provided command (`getDb` throwing `Error: stub`) exited 1 with `Error: stub` at `main/pk/service.js:51` — expected.
- Temp script with in-memory `better-sqlite3` (`library_state(key,value)`), `createPkService({store:{getDb:()=>db}, services:{}})` exited **0**: `statusOk=true`, `namespace="pk"`, `version=6`, `featureCount=14`, all 14 features `true` (`graph, profile, ideas, timeline, assistant, recall, projects, evidence, gaps, connections, dashboard, privacy, background, telemetry`), `failureCount=0`, all 9 counts 0, `dashboardOk=true`, dashboard keys `[ok, generatedAt, tiles, caveats, errors]`. No crash.

## Verdict

**FAIL** — full suite regressed from 5 to 13 failures (+8), 10 of them in new PK tests; one requested npm script (`test:pageturn:ui`) is missing; two integration-audit blockers implicate `main/pk/migrations.js`. Protected files are intact, PK IPC channels are clean, all targeted existing invariant suites pass, and the PK service loads all 14 engines.

### Required fixes before handoff

1. Fix `test/pk-integrity.test.js` `findFile()` to read exact paths (`renderer/index.html`, `preload.js`, `main/pk/ipc.js`) instead of the first basename match anywhere in the repo.
2. Fix `test/pk-schema.test.js` to assert `IF NOT EXISTS` against `main/pk/schema.js` source text, not `sqlite_master.sql`.
3. Resolve PK store roundtrip failures: align fixture field names with `pk_gaps.subject` / `pk_connections.from_subject,to_subject`; either expose `store.assistant.history` or update the test to the actual API; ensure store results strip nested `undefined` values.
4. Add a `test:pageturn:ui` script (or update callers/docs to `test:pageturn`).
5. Confirm whether the `library_state` and `IF` multi-shape blockers in `main/pk/migrations.js` are benign parser artifacts or real schema drift.

### Residual risks

- Audit `generatedAt` is a previous-day UTC snapshot.
- Session-start baseline failure names were unavailable, so exact new-failure attribution is inferred from file provenance, not proven.
- CSS under `renderer/pk/` was not syntax-validated by a CSS-aware tool.
- The `test:pageturn` fallback reports npm exit 0 while its TAP root test fails (2 subtests); any CI gate keyed only on npm exit code will miss this regression.
- Temp captures in `/private/var/folders/_5/qk9tkd653n9dnvt9mbvf3r500000gn/T/opencode/` were wiped by a server restart; the page-turn UI run was re-run to recover its failure detail. All reported numbers come from the original captures or the re-run, as labelled.
