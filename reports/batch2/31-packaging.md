# Batch 2 / 31 — packaging audit (`npm run install:app`)

Read-only audit. Install script was NOT run; no source files edited.

## Verdict

**No blockers.** A plain `npm run install:app` (`package.json:22`) performs all five requested actions.

## Checks

| Asked-for behavior | Verdict | Evidence |
|---|---|---|
| Include `main/research-lab` + `renderer/research-lab` in app.asar | PASS | `package.json:94-95` packs `**/*` from app root (`.` at `:90`); no exclusion in `:96-112` matches either tree. Both trees exist (`main/research-lab/index.js`, `renderer/research-lab/lab-entry.js`). Loaded at runtime: `renderer/index.html:64,1079-1087`, `main/ipc.js:149`. No `.npmignore`/`electron-builder.yml` override exists. |
| Ad-hoc sign | PASS | `tools/install-app.sh:85` disables identity discovery; `:90` `codesign --force --deep --sign - "$BUILT"`; `:91` `codesign --verify --deep --strict`. |
| Smoke test | PASS | `tools/install-app.sh:103-127`: launches packed binary with throwaway `FLIPBOOK_USER_DATA` (honored at `main.js:31-33`), polls CDP `/json/list` for `"title": "Flipbook"` (title at `renderer/index.html:7`), then kills/cleans up; fails closed at `:117-123`. |
| Replace `/Applications/FlipBook.app` | PASS | `tools/install-app.sh:141-149`: quit app, move old to `.old`, `cp -R` built bundle, strip quarantine, delete `.old`. |
| Open it | PASS | `tools/install-app.sh:152` `open -a "$TARGET"`. |

## Non-blocking observations

- Smoke test asserts only the window title; a 404 on `lab-*.js` would not fail the gate. Inclusion is still guaranteed by the `**/*` glob above.
- `:82-84` `--fast` reuses a prebuilt bundle, but the default run has `FAST=0` and always rebuilds; `:97` byte-verifies whatever bundle is used.
- `:23` hardcodes `dist/mac-arm64/FlipBook.app`; correct here (`uname -m` = arm64), would fail on Intel.
- Ad-hoc signature is local-only and not notarizable (documented at `:14-18`).
- Prerequisites present: `node_modules/.bin/electron-builder`, Electron binary, `@electron/asar`, `dist/mac-arm64/FlipBook.app`.
