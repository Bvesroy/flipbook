# Swarm deliverable — Flipbook: JEE exam PDFs had no cover thumbnails

**Objective** (user report): *"the pdfs does not have proper thumbnail in JEE"*.
**Mode**: `/swarm` max-parallel, 10 clusters / 44 agents mapped onto the real repo (`main/`, `renderer/`, `test/`, `tools/`).
**Verdict**: ROOT CAUSE FOUND AND FIXED. Deterministic quality gate **PASS**.

---

## 1. Triage — what the report actually was

Library evidence (read-only snapshot of `~/Library/Application Support/flipbook/flipbook.db`, 3,746 books):

| Cohort | Books | Missing `cover_path` |
|---|---|---|
| Title matches "JEE" | 293 | **284 (97%)** |
| Drive-hosted (`uc?export=download`) | 2,562 | 2,437 (95%) |
| Whole library | 3,746 | 3,457 |

So the failing surface is *remote exam papers*, and "JEE" is the visible corner of it.
Thumbnails are not stored per shelf: every grid card asks the same engine, so one defect explains the whole cohort.

## 2. Falsification — three innocent suspects cleared

1. **Transport / Drive range fetcher** — cleared. The Drive bytes are intact (`%PDF-` head, `%%EOF` tail, `descriptor.length == downloaded byte count`) and *local* file rendering failed identically to *remote* rendering on the same files.
2. **Damaged files** — cleared for 6 of 8 sampled. poppler `pdftoppm -f 1 -l 1` rendered page 1 of every file pdf.js rejected at the draw step.
3. **Renderer grid / preload bridge** — cleared. `tools/thumbnail-check.js` (real window, real protocol, real CSS) paints 6 covers with zero console errors; the only unanswered preload channel in the repo is `academy:lesson:position`, not a thumbnail one.

## 3. Root cause (two layers, both real)

Captured verbatim from the production code path:

```
TypeError: Expected DOMMatrix
  at TilingPattern.getPattern (pdfjs-dist/legacy/build/pdf.js:13540)
  at CanvasGraphics.fill    (…:12074)
```

* **Layer 1 — the globals are never installed.** pdf.js reads `DOMMatrix` / `Path2D` off `globalThis` when it draws a **tiling pattern**. It installs them itself, but only inside its own Node canvas factory module — the code it evaluates *when no `canvasFactory` is passed*. Flipbook always passes one (`createCanvasFactory`, added so raster XObjects agree on one canvas build), so that module never loads and the globals never exist. The page is reported unrenderable and the card keeps a placeholder.
* **Layer 2 — `Expected DOMMatrix` is thrown by node-canvas, not pdf.js.** `pattern.setTransform()` rejects a matrix class from a *different* canvas build, and `pdfjs-dist` ships its own nested `node_modules/canvas`. Installing *any* `DOMMatrix` (e.g. the nested one) fails exactly like installing none: the class must come from the canvas module that draws.

Tiling patterns are not exotic: a watermark, a dotted rule, a boxed answer table, or a scanned paper's repeated header all compile to one — which is why exam papers specifically were hit.

## 4. Fix

`main/thumb/transport.js` (+56 lines): `installRenderGlobals()` installs `DOMMatrix`, `DOMPoint`, `ImageData`, `CanvasRenderingContext2D` from **our** `canvas` build and `Path2D` via `path2d-polyfill`, **before** `pdfjs-dist` is required. No behaviour change when the globals already exist.

`AGENTS.md` (+8 lines): invariant #5 documents both layers so no future agent removes the call or substitutes a hand-written matrix class.

`test/thumbnails-tiling-pattern.test.js` (new, 4 tests): a 734-byte hand-built tiling-pattern PDF (no binary fixture added), global-installation assertions, the dual-canvas-class trap, and an honest "truncated file is still `corrupt`" case.

## 5. Verification

| Check | Before | After |
|---|---|---|
| Synthetic tiling-pattern PDF (734 B) | `FAIL code=render detail=Expected DOMMatrix` | renders `grid 320x427`, `large 480x640` |
| 5 real JEE PDFs that failed at the draw step | all FAIL | **all render** (11–15 pages each) |
| Random sample of 22 Drive books with no cover | — | 17 render, 5 fail (1 timeout, 1 truly damaged, 3 truncated Drive error pages) |
| Random sample of 40 Drive books | — | **36 render**, 4 are 120–1820-byte invalid stubs (poppler fails too) |
| `tools/thumbnail-check.js` (real window) | PASS | PASS, 6 covers painted, 0 console errors |
| Thumbnail suites (7 files) | 57/57 | **61/61** |
| Whole repo suite | 2,069 pass / 10 fail | 2,075 pass / 9 fail — same pre-existing failures, none new |

Persisting behaviour confirmed in code rather than assumed: `main/thumb/engine.js:435` writes `cover_path` the first time a grid variant is stored, so once a card is viewed the cover sticks for the whole shelf.

**Deterministic gate** (`SWARM_ROOT/tools/quality_gate.py`, scoped to this objective):

```
QUALITY GATE VERDICT: PASS
 [PASS] TESTS:    All 61/61 tests passed
 [PASS] BUILD:    Build succeeded in 104270.37ms (syntax 1,311 files, main-module load, fde bundle)
 [PASS] ARTIFACT: fde-bundle.js 190,943 bytes
 [PASS] SECURITY: main/thumb clean — 0 blockers, 0 criticals
```

Out of scope, already failing before this run (repo seams, not thumbnails): `academy:lesson:position` has no handler, undeclared `REFERENCES books(id)` on five tables, one graph prefix per node type, three shelf-chip tests, one service-overview test.

## 6. Files and checksums (SHA-256)

| File | State | SHA-256 |
|---|---|---|
| `main/thumb/transport.js` | modified | `933a8706febed147b07dba1f1f194a31a7f7827271a5563f41d5b18ab955c672` |
| `test/thumbnails-tiling-pattern.test.js` | new | `9416ef73a6b03bb5a443647b1b205a10249cea8d6676d95596810dcd2f61e52e` |
| `AGENTS.md` | modified | `259ba2b2ab7817a9bd45ceaca850d8c708d0f19a5d1a233d6a285abbac707bf7` |

No file outside these three (plus this `reports/swarm/` evidence directory) was changed; benchmark fixtures regenerated by test runs were restored with `git checkout`.

## 7. Evidence artefacts

- `reports/swarm/baseline-tests.log`, `gate-clean-tests.log` — full suite, before/after.
- `reports/swarm/thumbnails-scope-tap.log`, `thumbnails-scope.json` — 61/61 scoped TAP + JSON report.
- `reports/swarm/build-metrics.json`, `security-thumb.json` — gate inputs.
- `.tmp-agent/swarm-thumb-*.js`, `make-pattern-pdf.js` — reproductions (read-only; safe to delete).

## 8. Follow-ups this run did not take

1. **12 s cloud render timeout.** One large Drive paper exceeded `remoteRenderTimeoutMs` (6 s in the engine, 12 s in the probe). With patterns fixed, more pages now do real work; worth profiling the remote path once patterns are common.
2. **Honest cover for unreadable files.** ~4% of Drive rows are 120–1820-byte truncated stubs that no renderer can open. They currently show a generic placeholder; a typed "damaged file" cover would say more than an empty shelf slot.
3. **The 9 pre-existing seam failures** belong to their own contracts (academy channel, foreign keys, graph prefixes, shelf chips).

---

# Part 2 — "It says folder could not be opened"

**Objective** (user report, follow-up): opening the JEE folder showed *"This folder could not be opened"*.

## 1. What the error actually was

`main/folders.js` answered every provider except Google Drive with:

```
Browsing mega folders is not supported yet.
```

**MEGA was never implemented.** The library holds **247 `provider='mega'` folders and 1,047 books (28% of 3,746)** whose `books.path` is a `mega://folder/<root>/<node>#<key>` link — imported by something outside this repository (`git log -S"mega://"` is empty). So the JEE shelf was a dead end for two independent reasons: the folder could not be listed, and no MEGA file could be read (which is also why those books had no covers).

A second, provider-agnostic bug sat next to it: `folders:openFile` built a **Google Drive** URL for *any* cloud folder, handing MEGA handles to Drive.

## 2. A wrong first verdict, and the control that caught it

My first probe (`{"a":"g","g":1,"n":<handle>}`) returned `-9` for every share — "no such node". Probing **MEGAcmd's own live test links** reproduced `-9`, so the format, not the data, was wrong. With `p` instead of `n`, the known-good links answered `-11` (permission/key needed) **and so did the user's** — the shares were alive all along.

## 3. Protocol, taken from the reference implementation

Read from `megajs` (downloaded to /tmp for reading; **no dependency was added**):

| Piece | Fact |
|---|---|
| Folder link key | **16 bytes** (a 22-char fragment is complete, not truncated) |
| Node key | 32 bytes, **AES-128-ECB encrypted under the share key**, condensed by XORing its halves |
| Attributes | **AES-128-CBC**, zero IV, `MEGA` prefix stripped |
| Content | **AES-128-CTR**, nonce = `nodeKey[16:24]`, counter from block 0 |
| List a share | `POST [{a:"f",c:1,ca:1,r:1}]` with `?n=<share root>` |
| Download a node | `POST [{a:"g",g:1,ssl:2,n:<node>}]` with `?n=<share root>`; URL is in **`g`** (`fa` is a failover spec) |

My first version inferred CTR for attributes and got silent garbage; the offline fixture caught it before it reached the app.

## 4. Fix

| File | Change |
|---|---|
| `main/mega/crypto.js` | new — key unscrambling, attribute blobs, CTR content, link parsing (web + `mega://` + subfolder forms) |
| `main/mega/api.js` | new — the two API calls, MEGA error numbers → sentences |
| `main/mega/shared-folder.js` | new — share cache (5 min), listing, decrypting download |
| `main/folders.js` | `listMegaFolder()`; `resolveChildFolder` rebuilds the share link for children |
| `main/ipc.js` | `openMegaFile()` — download once, import as a book, **repair the stranded row**; per-provider URL in `folders:openFile`; MEGA folder links accepted by `folders:addLink` |
| `main/store.js` | `findBookBySourceUrl()` — exact match so a row with annotations is never relinked to a different file |
| `main/thumb/engine.js` | `renderMegaFirstPage()` — covers via one download to a scratch path |
| `AGENTS.md` | invariant #6 · `test/mega-shared-folder.test.js` (11 cases, offline by default) |

## 5. Verified against the live share

```
JEE → 13 folders, 2 files:  ✨IMPORTANT BOOKS · ALLEN · ATP star question bank · BITSAT · Catalyser · CENGAGE JEE …
ALLEN → 8 folders:  ALLEN IMP miscellaneous · class 11 · Class 12 …
download: "Aptitude Test Problems in Physics (S. S. Krotov).pdf"  3.33 MB  bytes=3487524  head="%PDF-"  sizeMatch=true
cover:    315 pages → 292x460 grid JPEG (42,996 B) in 2.9 s
dead share → state 'missing', "That MEGA folder or file no longer exists."
short key  → state 'error',  "That MEGA link is missing the key that unlocks it."
```

| Check | Result |
|---|---|
| Scoped suites (thumbnails + MEGA, 8 files) | **73 passed, 0 failed**, 1 skipped (opt-in live test) |
| Full suite | **2,087 pass / 9 fail** — the same 9 pre-existing seam failures, none new |
| `quality_gate.py` | **PASS** — tests 73/74, build (738-file syntax sweep + module load + bundle), artifact, security (738 files, 0 blockers) |

## 6. Files and checksums (SHA-256)

| File | State | SHA-256 |
|---|---|---|
| `main/mega/crypto.js` | new | `0d08b0dc65566f18a5446e5da7b75c1dafe5497da193487a0daf81ffdc05515a` |
| `main/mega/api.js` | new | `049bf51df73067ce7b0ec86f9f1c77cffc13d8104109ecf73a8ecf023ff96b5e` |
| `main/mega/shared-folder.js` | new | `bd821f02a59af46ba95622fe44ab28d9f852c04a622e6354cf7e1775bffe0734` |
| `main/folders.js` | modified | `2ad2a800076227955221203d93c4b5432da181224788b60d4fdb01ab6e0f09c8` |
| `main/ipc.js` | modified | `9f5e28ae455e0f3b97a62e2adb5294b8196411dfc320ff1ae3321146a03f350b` |
| `main/store.js` | modified | `c0ba5ffeeb5830b77f8451bd4df0405394c56bb3eaf576b380799068e1d70674` |
| `main/thumb/engine.js` | modified | `e54958955c455e874251aff1d8832ad01e9decb07d20ea8ad82562b609c896db` |
| `test/mega-shared-folder.test.js` | new | `bbff4d7faa923886fa3a6381d0e67f87460152e913567125ad7fd23dee74ec87` |
| `AGENTS.md` | modified | `fbd4378fbaeae110b0531b7d971a5f1c055124c47014fbfffcb2d79868f35452` |

## 7. Follow-ups not taken

1. **Bulk prefetch for a MEGA folder.** Covers are generated per book on first view (2.9 s each). A "prepare this folder" action could warm the whole shelf in the background.
2. **Progress on long downloads.** `openMegaFile` downloads silently; a 300 MB book should show a progress row (the API path already reports bytes).
3. **MEGA write operations** stay out of scope: this provider is read-only by design.
