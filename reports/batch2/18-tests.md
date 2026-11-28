# Batch 2 — `npm run test:lab` results

Run date: 2026-11-26. Read-only verification; no tests, source, or config edited.

## Command (exact)
```
cd /Users/bves/Developer/Projects/flipbook && npm run test:lab
```
Script (`package.json:68`):
`ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test-concurrency=1 --test-force-exit --test test/lab-core.test.js test/lab-features.test.js`

## Result
- TAP v13. `# tests 18  # pass 18  # fail 0  # skipped 0  # todo 0  # cancelled 0` with `1..18`. Exit code `0`.
- All 18 subtests passed across both files (8 in `lab-core.test.js`, 10 in `lab-features.test.js`). Slowest: autonomous-agent report test, 112 ms. No flakes.

## Hermeticity: YES (one read-only filesystem dependency)
- DB: `createStore(':memory:')` — in-memory SQLite, no real appData/profile writes; each `harness()` is fresh/isolated.
- No network: retrieval (`searchLibrary`/`searchExternal`) stubbed with fixed passages/records; `searchExternal` injects a fake "Rate limited" error to exercise error paths.
- No model/provider: `model.available()` is `false`; `completeJson`/`completeText` return `{ok:false, reason:'no-provider'}`.
- No Electron UI/IPC traffic: `log`, `broadcast`, `openDocument` are stubs.
- Deterministic: pure helpers; `waitFor` polling (20 ms, 4000 ms cap) resolves in tens of ms — no external timing dependence.
- Only external dependency: `fs.readFileSync` of repo source (`schema.js`, `ipc.js`, `preload.js`, `main/ipc.js`, `renderer/index.html`, `renderer/research-lab/*.js`) for expand-only/IPC/IIFE assertions — read-only, but requires the real repo layout on disk.
- Runtime needs Electron's bundled `better-sqlite3` ABI (hence `ELECTRON_RUN_AS_NODE=1`); plain `node` cannot run these tests.
