# 32 — Build & packaging audit (FlipBook Batch 2)

Read-only check of `package.json` scripts/build config, `tools/install-app.sh`, `test/lab-*.test.js`. No build run; no source edits.

## Findings / risks
1. **HIGH — `npm run dist` is expected to abort on this host at signing.** `dist` is bare `electron-builder` with no signing override (package.json:24). `tools/install-app.sh:14-18` records that the only local identity is invalid for codesigning policy, so electron-builder's sign step fails "no identity found" and aborts mid-build; the working pack path (:85) explicitly sets `CSC_IDENTITY_AUTO_DISCOVERY=false` and ad-hoc signs (:90-91). Fix the `dist` script or declare `install:app --dry` the supported pack command.
2. **MED — builder `files` filter ships ~32 MB of QA PNGs.** `**/*` (package.json:95) excludes `test/tools/docs/backups/dist` (:96-112) but not `build/**`; `build/` holds ~32 MB of screenshots while only `build/icon.icns` is needed (:88). Suggest `!build/*.png`, `!build/swarm/**`, keeping the icon.
3. **MED — `install:app` hardcodes an arm64 bundle path.** `BUILT=$ROOT/dist/mac-arm64/FlipBook.app` (tools/install-app.sh:23); `--fast` (:82-87) reports "pack failed" for any other arch/target even though `build.mac.target` is only `dir` (package.json:114-118).
4. **LOW — `test:lab` uses `--test-force-exit`** (package.json:68), suppressing leaked-handle detection (open SQLite handles/timers) in the lab suites.
5. **LOW — tautological lab assertion.** `assert.deepEqual(C.MODE_LIST.slice().sort(), C.MODE_LIST.slice().sort())` (test/lab-core.test.js:26) compares two sorted copies of the same array; duplicate/invalid vocabulary entries still pass, so the "stable and disjoint" claim is untested.

## Correctness confirmed
- `install:app` → `bash tools/install-app.sh` (package.json:22): pack `--dir` (:85), byte-for-byte bundle verification (:97), window smoke test (:103-127), serialized lock (:62-79), /Applications replacement (:141-149); `tools/app-current.js` exists.
- `test:lab` (package.json:68) uses Electron-as-node, the ABI path required by better-sqlite3; both test files and every required `main/research-lab/*.js` module exist (lab-core:9-15; lab-features:9-17).
- Filter keeps `main.js`, `preload.js`, `bin/`, `LICENSE`; excludes root `*.md`, tests, tools, docs and `dist/**` (package.json:94-112).

## Compliance / follow-ups
- Read-only: no source files touched, build not executed; only this report created.
- Owner (orchestrator): decide the signing env fix for `dist` and PNG exclusions in `files` before packaging; route the tautological assertion to the lab-test owner.
