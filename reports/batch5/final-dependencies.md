# Batch 5 — final dependency / asset verification

Scope: read-only verification for the Batch 5 feature set (`renderer/batch5/**`,
`main/batch5/**`, `test/batch5/**`). No source, manifest or lockfile was modified.
Date: 2026-11-26. Branch: `feat/learn-section`.

## 1. Runtime dependencies: Batch 5 added none

`package.json` `dependencies` (current, lines 74–83):

| Package | Version | Origin |
|---|---|---|
| `@pdf-lib/fontkit` | ^1.1.1 | pre-existing |
| `adm-zip` | ^0.6.0 | pre-existing |
| `better-sqlite3` | ^11.10.0 | pre-existing |
| `canvas` | ^3.2.3 | pre-existing |
| `page-flip` | 2.0.7 | pre-existing |
| `pdf-lib` | ^1.17.1 | pre-existing |
| `pdfjs-dist` | 3.11.174 | pre-existing |
| `@modelcontextprotocol/sdk` | ^1.32.2 | **added in working tree, not by Batch 5** |
| `zod` | ^3.25.76 | **added in working tree, not by Batch 5** |

Evidence:

- `git diff -- package.json` shows exactly two dependency additions relative to
  `HEAD`: `@modelcontextprotocol/sdk` (line 75) and `zod` (line 83). Both are
  consumed by the MCP / LDR / agent subsystem — `main/mcp/tools/*.js`,
  `main/agent/gateway.js`, `tools/flipbook-mcp-stdio.js`, `test/mcp-harness.js`,
  `docs/bookintel/DEPENDENCIES.md` — whose npm scripts also appear in the same
  diff (`test:ldr`, `test:ldr:contracts`, `test:wikipedia`, `test:mcp`,
  `test:agent`, `mcp:server`, `bench:search`, `test:lab`; `package.json:60,66`).
- No Batch 5 module references either package: a scan of `renderer/batch5`,
  `main/batch5`, `test/batch5` for `@modelcontextprotocol` / `zod` returns zero
  matches. Batch 5 code requires only `better-sqlite3` (already a runtime
  dependency) and `node:` built-ins; stores take an injected `db` handle
  (`main/batch5/core.js:7-8`, `main/batch5/split-view/store.js:6-10`).
- No Batch 5 npm script was added.

**Verdict: Batch 5 introduced zero new runtime dependencies.** The manifest delta
present in the tree is attributable to the parallel MCP/Discovery work.

## 2. Handwriting font assets: license files present

`renderer/assets/fonts/handwriting/` contains 15 font families and 32 files.
Every family directory contains a license file: 12 × `OFL.txt` and 3 ×
`LICENSE.txt`. `catalog.json` also declares `license` and `licenseFile` fields
per family (e.g. `caveat` → `OFL-1.1`,
`assets/fonts/handwriting/caveat/OFL.txt`).

Five-family sample checked (file + first-line licence identity):

| Family | Font file(s) | License file | Licence |
|---|---|---|---|
| `caveat` | `Caveat[wght].ttf` | `OFL.txt` | SIL OFL 1.1 — "Copyright 2014 The Caveat Project Authors" |
| `dancing-script` | `DancingScript[wght].ttf` | `OFL.txt` | SIL OFL 1.1 — "Copyright 2016 The Dancing Script Project Authors", RFN 'Dancing Script' |
| `indie-flower` | `IndieFlower-Regular.ttf` | `OFL.txt` | SIL OFL 1.1 — "Copyright 2010 The Indie Flower Authors" |
| `kalam` | `Kalam-Regular.ttf`, `Kalam-Bold.ttf` | `OFL.txt` | SIL OFL 1.1 — "Copyright (c) 2014, Indian Type Foundry" |
| `permanent-marker` | `PermanentMarker-Regular.ttf` | `LICENSE.txt` | Apache License 2.0 (January 2004) |

Note for downstream redistribution: not all families are OFL —
`permanent-marker` (sampled) is Apache-2.0, and `homemade-apple` and
`just-another-hand` also ship `LICENSE.txt` rather than `OFL.txt`. All three
are licensed; the exact terms should be read from those files before rebundling.

**Verdict: PASS — all 15 families, including all 5 sampled, have a license file.**

## 3. better-sqlite3 ABI: Electron-only native module; plain `node` needs `node:sqlite`

The checked-in `better-sqlite3` native binary is compiled against Electron's
Node ABI (`NODE_MODULE_VERSION 125`; local plain `node` is v26 / module version
147), so `require('better-sqlite3')` under `node --test` throws
`ERR_DLOPEN_FAILED` before a DB-backed test can run
(`test/batch5/handwriting/helpers.js:156-160`). In the running app the injected
Electron DB handle is used normally.

Implications and the pattern already used by Batch 5:

- `npm test` in `package.json` runs the suite through Electron-as-node
  (`ELECTRON_RUN_AS_NODE=1 …/Electron.app/Contents/MacOS/Electron --test …`),
  which loads the real `better-sqlite3`.
- Plain `node --test` harnesses try `better-sqlite3` first, then fall back to
  Node's built-in `node:sqlite` `DatabaseSync` (Node 22+/26), adding small
  compatibility shims — e.g. `db.pragma = spec => db.exec('PRAGMA …')`. Evidence:
  `test/batch5/handwriting/helpers.js:162-174`,
  `test/batch5/bookmarks/helpers.js:12-13,145-165`,
  `test/batch5/reading-trails/helpers.js:13-16,141`,
  `test/batch5/fuzz/harness.js:449-461`,
  `test/batch5/selection-toolbar/REPORT.md:66`.
- The gate deliberately does not mutate `node_modules`; it records the ABI
  mismatch as a note (`reports/batch5/gate.js:187,267-268`).
- Core stores accept any handle exposing `exec`/`prepare`/`run`/`get`/`all`, so
  both drivers execute the same SQL and the same business rules
  (`main/batch5/core.js:7-8`, `main/batch5/bookmarks/store.js:9-10`,
  `main/batch5/workspace-tabs/store.js:10`).

**Guidance: run the canonical suite under Electron-as-node; if running individual
Batch 5 tests with plain `node`, they must use `node:sqlite` (`DatabaseSync`) as
the fallback fixture, not attempt to load the Electron-built `better-sqlite3`.**

## Verification commands used (read-only)

```bash
git diff -- package.json
grep -rnE "@modelcontextprotocol|require\('zod'\)" renderer/batch5 main/batch5 test/batch5
find renderer/assets/fonts/handwriting -maxdepth 2 -type f | grep -iE 'license|ofl'
head -6 <each of 5 sampled license files>
grep -rn "node:sqlite\|NODE_MODULE_VERSION\|better-sqlite3" test/batch5 main/batch5 reports/batch5
```
