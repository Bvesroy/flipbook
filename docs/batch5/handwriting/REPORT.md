# REPORT — Feature 49 (handwriting) docs, Batch 5 parallel swarm

Date: 2026-11-26. Role: DOCS. Owner: docs-writer. Bound by `docs/batch5/CONTRACT.md` (read in full). Exclusive write scope: `docs/batch5/handwriting/**` only. No code edits, no other paths, no destructive git operations.

## Files created (exact paths)

| Path | Contents |
| --- | --- |
| `docs/batch5/handwriting/README.md` | 528-line feature manual: mental model, font gallery + verified license/attribution table (`§2.3`, lines 100–136), annotation roles, typography controls, placement/overlay guarantee, data dictionary, op reference (`§7`, lines 347–383), keyboard/a11y, migration/rollback, acceptance matrix (`§10`), limits (`§11`), source index (`§12`). Written against the binding contract plus the shipped `renderer/annotate/` subsystem. |
| `docs/batch5/handwriting/REPORT.md` | This report. |

No other file in the flipbook repo was written.

## Public API / op names recorded

- `batch5:handwriting:list`, `batch5:handwriting:upsert` — the two contract-defined feature ops (`CONTRACT.md:181-182`; `README.md:353-356`).
- `batch5:handwriting:remove` — registered in the landing UI (`renderer/batch5/handwriting/index.js:22`) but **not** in the contract table; flagged in `README.md:372-375`. Reconcile with the core owner before treating it as authoritative.
- Transport: `batch5:call`, `batch5:event`, `window.batch5.call/onEvent/ready` (`CONTRACT.md:146-160`).
- Module shape: `main/batch5/handwriting/index.js` exports `{ name, version: 1, migrate, createService, registerIpc }` (`CONTRACT.md:77-86`; observed at `main/batch5/handwriting/index.js:8-13`); renderer IIFE registers `window.Batch5['handwriting']` with `init`/`destroy` (`CONTRACT.md:114-127`; `renderer/batch5/handwriting/index.js:1135-1136`).
- Reference only (pre-existing, not Batch 5 work): `window.flipbook.annotations` `handwriting()/write()/fonts()/updateHandwriting()/exportPdf()` (`README.md:377-383`).
- Table: `b5_handwriting` (`main/batch5/handwriting/model.js:53`; `CONTRACT.md:96`).

## Key design decisions

1. **Contract-first, verified-state honesty.** README tags claims CONTRACT / PENDING and presents no Batch-5 behaviour as shipped at authoring time (`README.md:5-19`).
2. **License table verified, not inferred.** `README.md:100-136` records 15 families — 12 SIL OFL 1.1, 3 Apache-2.0 (Homemade Apple, Just Another Hand, Permanent Marker) — taken from generated-catalog license ids (`renderer/annotate/handwriting-fonts.js`, generated) and on-disk license files under `renderer/assets/fonts/handwriting/`. Feature 49 bundles no font binary; system stacks introduce no obligation (`README.md:138-146`; `CONTRACT.md:250-253`). Reenie Beanie's `repaired: true` provenance is recorded at `README.md:148-151`.
3. **Shipped subsystem as reference, not rewrite.** `renderer/annotate/handwriting-fonts.js` is generated (`do not edit`, `:2`); cited as reference source, never as work done. No pre-existing file edited (`CONTRACT.md §0.1, §1.3`).
4. **Payload schema not invented.** Exact `b5_handwriting` columns / JSON shape left PENDING because the contract does not define them (`README.md:279-298`).
5. **Roles, not objects.** "Callout"/"margin note"/"diagram label" documented as styling of the single `type:'handwriting'` object; one-click presets marked PENDING (`README.md:155-183`, `A7` at `:485`).

## Tests executed

None by the docs role; none claimed. Read-only inspection only: `docs/batch5/CONTRACT.md`, `docs/batch5/handwriting/README.md`, and glob/grep over `main/batch5/handwriting/`, `renderer/batch5/handwriting/`, `test/batch5/handwriting/`. Verbatim observation: the Batch-5 modules now exist on disk — `main/.../{index,model,fonts}.js`, `renderer/.../{index,fonts}.js` + `handwriting.css`, `test/.../{catalog,contract,model,service}.test.js` (+ `helpers.js`, `probe.js`); `batch5:handwriting:remove` appears in renderer/test only, not the contract. No test suite was run.

## Limitations and uncertainty

- **Status delta:** README was authored when the Batch-5 core/UI/test modules did not exist and marks them PENDING (`README.md:9-12, 349-356, 487`). Those modules now exist; README's PENDING markers are stale and need reconciliation by the docs owner/coordinator. This report does not edit README (not in scope).
- **Op mismatch:** `:remove` is implemented but not contract-defined (`README.md:372-375`).
- **Catalog scope:** `main/batch5/handwriting/fonts.js` curates 10 styles (8 bundled + 2 system stacks), a subset of the 15-family reference catalog — reconcile.
- **License claims** are limited to catalog ids, on-disk license files and `docs/flipbook-handwriting.md`; no license inferred and no independent provenance check performed in this task.
- README keyboard/a11y and Batch-5 acceptance statuses are target design, not verified renderer behaviour. Op parameter/return shapes are not fixed by the contract beyond "plain value / throw on invalid input" (`CONTRACT.md:105-106`); left as VERIFY.
