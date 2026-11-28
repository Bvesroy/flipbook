# Report — docs role, Feature 43 (drawing-studio), Batch 5

Final status as of 2026-11-26. Scope: `docs/batch5/drawing-studio/**` only; no
code edits, no destructive git operations.

## Files created (exact paths)

- `docs/batch5/drawing-studio/README.md` — 781-line feature manual: tool guide,
  workflows, selection/transform/group/lock/layers, input devices, normalized
  coordinates with worked example, `b5_drawing` dictionary + union + JSON
  Schema, op reference, shortcuts, a11y, migration/rollback, acceptance matrix.
- `docs/batch5/drawing-studio/REPORT.md` — this report (rewritten for final status).

No other file in the task repo was touched.

## 14 tools

Documented in manual §3 (`README.md:91`), matching the contract's 14-tool list
(`docs/batch5/CONTRACT.md:228-232`): pen, pencil, highlighter, eraser, arrow,
line, circle, ellipse, rect, freehand, polygon, text, sticky, measure. The
landed renderer's `TOOLS` array is these 14 plus a `select` mode
(`renderer/batch5/drawing-studio/core.js:22-24`). Eraser is documented as an
operator with no stored union variant.

## Ops / public API

Contract-guaranteed (`CONTRACT.md:175`, invoked via `window.batch5.call`,
`CONTRACT.md:150-158`):

- `batch5:drawing-studio:list`
- `batch5:drawing-studio:upsert`
- `batch5:drawing-studio:remove`

Five further ops (`setLock`, `setLayers`, `group`, `ungroup`, `duplicate`) are
documented as `[PENDING]` proposals in manual §9 (`README.md:603-612`), not as
shipped API. The landed renderer calls only the three CRUD ops
(`renderer/batch5/drawing-studio/index.js:200,205,231`). The landed main adapter
exports the exact §2 surface `{name, version, migrate, createService,
registerIpc}` (`main/batch5/drawing-studio/index.js:8-13`) over the shared
additive core (`main/batch5/core.js:368-395`), which registers base ops
`list/get/upsert/remove/changed` plus any feature ops present on the service
(`main/batch5/core.js:397-399`). Unknown ops reject with `Unknown batch5 op`
(`CONTRACT.md:160`).

## Key design decisions

- Contract is the sole authority; where it was silent the manual supplies a
  four-tag vocabulary — `[CONTRACT]` (cited `path:line`), `[CONTEXT]` (existing
  `renderer/annotate/*` as reference only, no changes claimed), `[DESIGN]`,
  `[PENDING]` — instead of inventing fact.
- Normalized 0..1 page coordinates (`CONTRACT.md:184-187`), grounded in
  `toPagePos`/`toScreenPos` (`renderer/annotate/model.js:484-504`). Worked
  example (`README.md:280`): rect `(120,60,760,1000)`, click `(500,400)` →
  `(0.5,0.34)`; same spot after zoom to `(48,24,1520,2000)` → `(808,704)`;
  raw-pixel storage would land at `(0.297,0.188)`.
- `b5_drawing` union uses `data.kind` with 10 variants (`README.md:390-409`);
  the landed test generator's `KINDS` matches those 10
  (`test/batch5/drawing-studio/helpers.js:72-75`). Pen vs freehand is modelled
  as two `tool` values on one `stroke` variant, with the separate-variant
  alternative flagged as a schema change.
- Rollback is coordinator removal of registration lines; no destructive git
  operation and no table/data deletion is proposed.

## Tests executed / verbatim results

None. This role ran no tests, build, or app; no counts are claimed. Landed test
files exist (`test/batch5/drawing-studio/contract.test.js`, `helpers.js`) with
`node:test` assertions covering surface, preservation, IPC namespace,
persistence round-trip, idempotent migrate, targeted remove, invalid input,
group involution and seeded generator (`contract.test.js:38-213`), but this
report records no execution result for them.

## Limitations / uncertainty

- The manual is interface-locked design, not a description of observed runtime
  behaviour. Sibling implementation landed *after* authoring: main adapter
  (`main/batch5/drawing-studio/index.js`), renderer
  (`renderer/batch5/drawing-studio/{index.js,core.js,drawing-studio.css}`), tests
  (`test/batch5/drawing-studio/{contract.test.js,helpers.js}`). Manual §8/§10
  were not re-verified against those modules beyond the citations above.
- Open items for the core/ui owners: pen-vs-freehand schema choice, eraser
  storage, measure units/scale, rotation model, layer/undo persistence, `bbox`
  column layout, whether the five proposed ops are registered, and the `P`/`D`
  pen-key conflict plus incomplete 14-tool keyboard coverage. No legacy
  `renderer/annotate/*` sidecar importer is defined or claimed.
- Acceptance matrix (`README.md:720`) lists 14 verification steps for the test
  owner; none was executed by this role.
