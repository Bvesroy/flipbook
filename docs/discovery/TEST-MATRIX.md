# Test matrix

Runner: `npm test` (Electron-as-node). Updated 2026-11-26 after the continuation swarm.

| Run | Tests | Pass | Fail | Skipped |
|---|---:|---:|---:|---:|
| Baseline before first discovery swarm | 1797 | 1755 | 9 | 33 |
| Baseline before this continuation | 1845 | 1801 | 11 | 33 |
| Final after continuation | 1976 | 1940 | 2 | 34 |

The 11 baseline failures from this continuation's start are all resolved:
cloud-core provider rename (1), integration-seams `research_sessions` FK (1),
intelligence-analytics `getBookPageTexts` (1), nav-system shortcut registry (3
subtests in 2 suites), research-feature07 (5). The additive-migration seam issue
found during verification was also fixed.

The two current failures belong to uncommitted work from a **concurrent sibling
session** in `main/batch5/` (bookmark foreign-key seam and the `batch5:call`
IPC channel). No discovery-engine test fails. Earlier in this session the
sibling session also introduced bookintel/kintel/research-lab failures; those
were resolved by that session and are no longer present.
Re-run `npm test` after that session settles before treating these as blockers.

## Focused suites (all green)

| Suite | Result |
|---|---|
| `test/discovery-*.test.js` | 108 tests / 106 pass / 0 fail / 2 Electron-UI skips |
| `test/discovery-feature07` (no `--test-force-exit`) | 7 / 7 pass |
| research + knowledge + discovery-graph regression | 121 / 119 pass / 0 fail |
| `test/discovery-a11y.test.js` | 3 / 3 pass |
| `test/cloud-core`, `test/intelligence-analytics` | pass after store fix |
| `test/nav-system.test.js` | 91 / 91 pass after shortcut fix |

## New/updated tests in this run

| File | Covers |
|---|---|
| `test/discovery-a11y.test.js` | canvas tabindex, real keyboard selection, hidden node text mirror, focus CSS, bundle sync |
| `test/research-feature07.test.js` | corrected the collection fixture to use the real `collection_items` table and an explicit id |

## Live renderer verification (not part of `npm test`)

`test/discovery-live-ui.test.js` boots a real Electron `BrowserWindow` with the
real preload and IPC handlers. It is intentionally skipped under `npm test`
because that runner sets `ELECTRON_RUN_AS_NODE=1`. Run it explicitly with:

```
npm run test:unified:live
```

It asserts that the sidebar item mounts the Unified Discovery view, that the
search input/source filter/graph canvas/text mirror exist in the live DOM, that
a real federated query streams status events through `unified:event`, and that
a window screenshot is produced. The test quits the app in an `after()` hook so
it does not hang.

## Quality gate

`tools/quality_gate.py` verdict: **BLOCKED** — tests FAIL (12 external failures),
build PASS, security PASS (0 blockers / 0 criticals), artifact BLOCKED (no release
artifact supplied). Evidence: `reports/flipbook-discovery-swarm-1795642719/metrics/`.

## Regression discipline

- `--test-force-exit` hides test bodies in some files (feature07 ran only 4 of 7).
  Run the complete file without that flag when validating a fix.
- Native SQLite requires Electron-as-node; plain `node --test` fails with a
  NODE_MODULE_VERSION error.
- Renderer source is canonical; rebuild with `node tools/build-fde-bundle.js`
  after touching `renderer/discovery-v2/**` and hash-check the bundle.
- Static seam scan must report `offContractKeys === []` and `migrations === []`.
  Current off-contract prefixes and unkeyed ids come from the concurrent session.
