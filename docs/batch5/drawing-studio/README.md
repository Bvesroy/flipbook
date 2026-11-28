# Drawing & Annotation Studio — Feature 43 (Batch 5) Feature Manual

**Status: interface-locked design manual.** This document is written against
`docs/batch5/CONTRACT.md` (v1.0), which is the single binding source of truth. At
the time this manual was authored, **no implementation existed** in
`main/batch5/drawing-studio/`, `renderer/batch5/drawing-studio/`, or
`test/batch5/drawing-studio/`. Everything describing runtime behaviour is the
contract-specified design the implementing agents must deliver — it is **not**
a report of inspected, running code. No tests were executed for this document.

Only the `docs/` role owns this path. All code paths named below are **expected
outputs of sibling agents**, not files created here.

## 0. How to read this manual

Inline markers denote the authority for each claim:

| Marker | Meaning |
|--------|---------|
| `[CONTRACT]` | Stated verbatim (or directly implied) by `docs/batch5/CONTRACT.md`; line cited. |
| `[CONTEXT]` | Describes the **existing** `renderer/annotate/*` subsystem as reference vocabulary only. Feature 43 does **not** modify these files. |
| `[DESIGN]` | A concrete schema/behaviour specified here for the implementing agents; not yet implemented. |
| `[PENDING]` | Not present or not verifiable at authoring time. Must be completed/confirmed by the owning role. |

## 1. Scope, ownership, and what this feature is not

- Feature key `drawing-studio`; docs write scope `docs/batch5/drawing-studio/**` only `[CONTRACT — CONTRACT.md:44,36]`.
- Batch 5 is **additive only**: no pre-existing file may be deleted, renamed, or rewritten except the four coordinator seam files `[CONTRACT — CONTRACT.md:9-11]`. This manual changes none of them.
- The existing `renderer/annotate/*` subsystem (the "CAP" annotation engine) is **context only**. It already defines a mature model, toolbar, shortcut map, layer stack and pointer engine `[CONTEXT — renderer/annotate/model.js:18-46,417-464; toolbar.js:25-38; shortcuts.js:33-187; layers.js:134-231]`. Feature 43 is a **new parallel subsystem** with its own `b5_drawing` table, its own `batch5:drawing-studio:*` ops and its own `b5-`-prefixed renderer. **No claim is made here that any `renderer/annotate/*` file was changed.**
- Page-turn and paper code (`renderer/tabs/document-pane.js`, `renderer/paper/**`, `renderer/open-effect.js`, `renderer/leon-vasari-effects.*`, `renderer/panelui*.js/css`) are sacred and must not be touched or restyled `[CONTRACT — CONTRACT.md:12-15]`.

Expected file layout once sibling agents land (all currently `[PENDING]`):

| Path | Owner role | Purpose |
|------|-----------|---------|
| `main/batch5/drawing-studio/index.js` | core | Feature module: `migrate`, `createService`, `registerIpc` `[CONTRACT — CONTRACT.md:77-87]` |
| `renderer/batch5/drawing-studio/*.js`, `drawing-studio.css` | ui | IIFE mounted as `window.Batch5['drawing-studio']` `[CONTRACT — CONTRACT.md:114-126]` |
| `test/batch5/drawing-studio/*.test.js` | test | `node:test` suites `[CONTRACT — CONTRACT.md:201-210]` |
| `docs/batch5/drawing-studio/**` | docs | This manual (present) |

## 2. Architecture at a glance

**Main core module** `[CONTRACT — CONTRACT.md:77-110]`:

```js
module.exports = {
  name: 'drawing-studio',
  version: 1,
  migrate(db) { /* idempotent CREATE TABLE IF NOT EXISTS only */ },
  createService(ctx) { return service; },               // ctx = { db, app, settings, ai, log }
  registerIpc({ ipcMain, service, broadcast }) { /* ipcMain.handle('batch5:drawing-studio:*') */ }
};
```

Rules that constrain every op in §9: methods are synchronous unless genuinely
async (then Promise + `{ signal }`); no I/O at require time; throw on invalid
input; return plain values, not `{ok}` envelopes, except for benign failures
`[CONTRACT — CONTRACT.md:100-106]`. Shared helpers (`ok`, `fail`, `asId`,
`asString`, `asJson`, `clamp`, `uid`, `now`, `parsePageRef`, `FEATURES`) come from
`main/batch5/contract.js` and must not be duplicated `[CONTRACT — CONTRACT.md:108-110]`.

**Renderer module** `[CONTRACT — CONTRACT.md:114-144]`:

```js
(() => {
  'use strict';
  const api = {
    name: 'drawing-studio',
    init(ctx) { /* ctx = { bridge, host, on } */ },
    destroy() { /* remove listeners + DOM you created */ }
  };
  window.Batch5 = window.Batch5 || {};
  window.Batch5['drawing-studio'] = api;
})();
```

`init()` must be idempotent and must never throw when the reader is closed. All
DOM is scoped under `data-b5="drawing-studio"`, CSS class prefix `b5-`,
stylesheet `renderer/batch5/drawing-studio/drawing-studio.css`. Use
`window.Batch5Util` (`el`, `esc`, `on`, `off`, `debounce`, `throttle`, `clamp`,
`uid`, `deepClone`, `featureRoot`) from `renderer/batch5/contract.js:8-141`
`[CONTEXT]`. Listeners on `window`/`document` must be removed in `destroy()`;
prefer delegation from the feature root.

**Bridge** `[CONTRACT — CONTRACT.md:148-163]`:
renderer calls `window.batch5.call(op, payload)` → `ipcRenderer.invoke('batch5:call', op, payload)`.
Every call may be rejected (app closing, modal error); the renderer must degrade
quietly with an in-memory fallback where sensible. Unknown ops reject with
`Unknown batch5 op`.

## 3. Tool-by-tool guide (all 14 tools)

The contract names exactly fourteen tools `[CONTRACT — CONTRACT.md:228-229]`.
The "Stored `kind`" column points to the discriminated union in §8.
Tool identifiers are `[DESIGN]`; the vocabulary is aligned with the existing
CAP engine where one exists `[CONTEXT — renderer/annotate/model.js:417-445]`.

| # | Tool | Stored `kind` | Gesture | Result |
|---|------|---------------|---------|--------|
| 1 | Pen | `stroke` (`tool:'pen'`) | press–drag–release | Pressure-sensitive freehand path; width responds to stylus pressure. |
| 2 | Pencil | `stroke` (`tool:'pencil'`) | press–drag–release | Lighter, thinner freehand path; lower default opacity. |
| 3 | Highlighter | `stroke` (`tool:'highlighter'`) | press–drag–release | Wide translucent stroke; renders beneath ink via blend order, not by mutating page text. |
| 4 | Eraser | *(operator — no new shape)* | press–drag over strokes | Removes or erases target strokes. See note below. |
| 5 | Arrow | `arrow` | drag start→end | Straight or curved connector with arrowhead at the end. |
| 6 | Line | `line` | drag start→end | Straight segment, no arrowhead; optional dash. |
| 7 | Circle | `circle` | drag bounding box | Constrained ellipse (`w === h`). |
| 8 | Ellipse | `ellipse` | drag bounding box | Free-axis ellipse. |
| 9 | Rect | `rect` | drag bounding box | Rectangle with configurable corner radius. |
| 10 | Freehand | `stroke` (`tool:'freehand'`) | press–drag–release | Smooth path independent of pen pressure model (see note). |
| 11 | Polygon | `polygon` | click vertices, double-click/Enter to close | Multi-vertex outline, open or closed. |
| 12 | Text | `text` | click to place, then type | Editable text box with page-relative font size. |
| 13 | Sticky | `sticky` | click/drag to place | Pastel note card with text. Distinct from feature 44's richer sticky notes; this is the drawing-studio shape. |
| 14 | Measure | `measure` | drag start→end | Dimensional line; distance derived from endpoints × page scale, shown as a label. |

**Notes on ambiguity, stated plainly:**

- The contract lists both `pen` and `freehand` as separate tools but does not
  define their distinction `[CONTRACT — CONTRACT.md:228-229]`. `[DESIGN]` treats
  both as the same stored `stroke` variant with a different `tool` value: `pen`
  applies the pressure curve, `freehand` uses a constant-width smoothed path.
  The core agent may instead add a distinct `freehand` union variant; that is a
  schema change and must be reflected in §8 before code lands. `[PENDING]`
- **Eraser** is an operator, not a stored shape. `[DESIGN]` default: erasing a
  stroke deletes it (one undoable command). Pixel/canvas erasure masks are
  explicitly out of scope for a vector store. If the implementation instead
  stores erasures as records, extend the union with an `erasure` variant —
  `[PENDING]`, not defined in §8.
- **Measure** scale/unit semantics are `[DESIGN]`. The contract requires only
  that the tool exist and that storage be vector + normalized
  `[CONTRACT — CONTRACT.md:228-232]`; no unit model is contractually fixed.
- Handwriting (feature 49) and sticky-note richness (feature 44) are separate
  features. `renderer/annotate/handwriting-fonts.js` is `[CONTEXT]` only.

## 4. Stroke, opacity, and color workflows

Contract requirement: width, color and opacity must be user-controllable
`[CONTRACT — CONTRACT.md:229]`.

**Appearance state** `[DESIGN]` — a per-tool style object applied at creation
and re-appliable to a selection:

```json
{
  "color": "#007aff",
  "fillColor": "transparent",
  "opacity": 1.0,
  "strokeWidth": 0.004,
  "strokeCap": "round",
  "strokeJoin": "round",
  "dashArray": []
}
```

- `strokeWidth` is a **fraction of page width** so ink scales with the page; see
  §7. This differs from the CAP engine's pixel-ish presets
  `[CONTEXT — renderer/annotate/toolbar.js:61-68]` and from
  `DEFAULT_TOOL_SETTINGS` `[CONTEXT — renderer/annotate/model.js:447-464]`.
- `opacity` is clamped to `0..1`; `color`/`fillColor` are `#rrggbb` or
  `transparent`. Custom color input must accept only well-formed hex
  `[CONTEXT — renderer/annotate/toolbar.js:135-155]`.
- Fill modes: `none | tint | solid`; tint derives from current color at 20%
  alpha `[CONTEXT — renderer/annotate/toolbar.js:70-75,139-155]`.
- **Highlighter workflow** `[DESIGN]`: wide stroke, opacity ~0.35, fill
  transparent; painted in an ink band below opaque shapes so following ink
  remains legible. Blend mode is a renderer detail, not part of the stored
  record — `[PENDING]` until the UI agent fixes it.
- **Pressure workflow** `[DESIGN]`: stylus pressure `p ∈ [0,1]` is sampled per
  point and multiplies the base width; mouse/touch report a neutral `0.5`.
  The reference implementation scales pen width as `base*(0.5+press*0.9)`
  `[CONTEXT — renderer/annotate/model.js:814-830]`.
- Applying a style change to a selection is one undoable command; changing the
  default style for future strokes is not itself an undoable document change.

## 5. Selection, transform, grouping, lock, and layers

Contract requirement: undo/redo; move/resize/rotate/delete; multi-select;
group/ungroup; copy/paste; lock; layer visibility `[CONTRACT — CONTRACT.md:229-232]`.

**Selection / multi-select** `[DESIGN]`:
- Click selects topmost hit object; Shift-click adds/removes; marquee-drag
  selects all hits inside the rectangle; "Select all on page" selects every
  unlocked, visible object on the current page.
- Hit tolerances are in **normalized page units**, so a thick stroke is equally
  grabbable at any zoom. The reference hit-tester uses ~`0.018` normalized
  tolerance `[CONTEXT — renderer/annotate/model.js:1225-1367]`.
- Locked and hidden objects are not selectable; hidden-layer objects are not
  selectable.
- The status region announces `Nothing selected`, `Drawing selected`, or
  `N selected` `[CONTEXT — renderer/annotate/toolbar.js:170-175,289]`.

**Transform** `[DESIGN]`:
- Move: drag inside selection; all selected objects translate by a normalized
  delta, and grouped siblings move with the group
  `[CONTEXT — renderer/annotate/engine.js:731-741,1529]`.
- Resize: drag a handle of the selection bounding box; type-specific geometry
  (stroke points, arrow/line endpoints) is remapped from the old box to the new
  one `[CONTEXT — renderer/annotate/model.js:595-639]`.
- Rotate: rotates geometry around the selection centre; stored as
  `data.rotationDeg` plus a rendered bbox — `[PENDING]` exact rotation model is
  a core/ui decision; the CAP engine paints only shapes rotated
  `[CONTEXT — renderer/annotate/model.js:1240-1250]`.
- Delete: removes selection; one undoable command. Copy/paste duplicates all
  selected records with fresh ids at a small normalized offset; the source is
  untouched `[CONTEXT — renderer/annotate/model.js:316-332,1083-1099]`.

**Grouping / ungrouping** `[DESIGN]`:
- Group assigns a shared `group_id` token to selected records; ungroup clears
  it. Selecting one member expands the effective selection to the whole group
  `[CONTEXT — renderer/annotate/engine.js:705-741]`.
- Group membership is metadata; it does not re-parent geometry or change the
  bbox. Ungroup leaves all records byte-identical apart from `group_id`.

**Lock** `[DESIGN]`: `locked:true` makes a record non-editable and
non-selectable until unlocked. Toggling lock changes only that flag; geometry,
style and text are preserved `[CONTEXT — renderer/annotate/engine.js:2672]`.
A lock toggle is one undoable command.

**Layers** `[DESIGN]`:
- Each record carries `layer_id`. Layer state (visibility, lock, order) is
  separate from records, so hiding a layer never destroys its content.
- Render order: layer rank, then `z_index`, then insertion order; hidden layers
  and hidden records are filtered out
  `[CONTEXT — renderer/annotate/model.js:670-686]`.
- Default layer bands and their bottom-to-top order mirror the CAP engine:
  `ink, shape, connector, note, text, ai`
  `[CONTEXT — renderer/annotate/model.js:25-46]`. Feature 43 may rename these;
  any rename is `[PENDING]` and must be reflected in the UI layer panel.
- Layer visibility toggles are local view state unless persisted through a
  `batch5:drawing-studio:*` op — see §9 (layer persistence is `[PENDING]`).

**Undo/redo** `[DESIGN]`: a command stack of `{undo, redo}` pairs with a bounded
depth; a new action clears the redo stack
`[CONTEXT — renderer/annotate/model.js:1373-1424]`. History is renderer-local
unless the core agent exposes a history op; cross-session persistence of undo
state is `[PENDING]`.

## 6. Input device notes

All pointer input uses Pointer Events so mouse, trackpad, pen and touch share
one path `[DESIGN]`. Reference behaviour lives in the CAP engine
`[CONTEXT — renderer/annotate/engine.js:1008-1009,1066,1151,1448-1449]`.

| Device | Behaviour |
|--------|-----------|
| Mouse | Left button draws/selects; pointer capture keeps a drag alive outside the page. Right-click is reserved for context menu, not drawing. |
| Trackpad | Treat as mouse; no pressure (constant `0.5`). `touch-action: none` on the drawing surface so two-finger scroll does not fight a stroke. |
| Stylus | `pointerType==='pen'` → sample `event.pressure`; only positive non-neutral pressure drives width. A seen pen suppresses subsequent synthetic touch for the session to avoid double strokes `[CONTEXT — engine.js:1008-1009,1066]`. |
| Touch | `pointerType==='touch'` → pressure `0.5`, constant width. One finger draws; page scroll/zoom gestures must not be hijacked outside the drawing surface. `pointercancel` ends the stroke cleanly. |

Additional requirements `[DESIGN]`:
- Coalesced events (`getCoalescedEvents()`) should be used where available so a
  fast stylus stroke is not visibly polygonal — `[PENDING]` verification.
- Points are converted to normalized page coordinates **at sample time**, not
  stored as client pixels (§7).
- Tool panels set `touch-action: none` on their drag handles
  `[CONTEXT — renderer/annotate/toolbar.js:868]`.
- A tool change or Escape during an active stroke must cancel it, not commit a
  partial stroke.

## 7. Normalized-coordinate model (with worked example)

**Rule** `[CONTRACT — CONTRACT.md:184-187]`: page coordinates are normalized
`0..1` relative to the **original PDF page** so they survive zoom and resize.
Never store pixel coordinates from the current zoom. Location references use
`{ bookId, page, chapter, section, quote, rect: {x,y,w,h}, note }`.

**Forward / inverse transforms** `[CONTEXT — renderer/annotate/model.js:484-504]`:

```
nx = (clientX - rect.left) / rect.width
ny = (clientY - rect.top)  / rect.height

clientX = rect.left + nx * rect.width
clientY = rect.top  + ny * rect.height
```

Both are clamped to `[0,1]` and rounded to 6 decimals on write
`[CONTEXT — renderer/annotate/model.js:470-478,487-493]`.

### Worked example — why this survives zoom and resize

Zoom state **A**: the page element's viewport bounding rect is
`left=120, top=60, width=760, height=1000` (CSS px).
The user taps at client `(500, 400)`.

```
x = (500 - 120) / 760  = 380 / 760 = 0.5
y = (400 -  60) / 1000 = 340 /1000 = 0.34
```

Stored record: `{ "bbox": { "x": 0.5, "y": 0.34, "w": 0, "h": 0 } }`
(the point is also present in the `stroke` points array).

Now the window is resized and zoom doubled. Zoom state **B**: the same page
element reports `left=48, top=24, width=1520, height=2000`. Projecting the
stored coordinate:

```
screenX = 48 + 0.5  * 1520 = 48  + 760 = 808
screenY = 24 + 0.34 * 2000 = 24  + 680 = 704
```

The ink renders at `(808, 704)` — the **same physical spot on the page**. It
also scrolls with the page automatically, because projection is always relative
to the current rect.

Counterfactual with raw pixels: a stored `(500, 400)` would be painted at
viewport `(500, 400)`, which is now
`((500-48)/1520, (400-24)/2000) ≈ (0.297, 0.188)` on the page — a different
location, and it would not follow the document when scrolled. That is the
failure mode the contract forbids.

**Width normalization.** `strokeWidth = 0.004` (fraction of page width) renders
as `0.004 × 760 = 3.04 px` at A and `0.004 × 1520 = 6.08 px` at B: the mark is
proportionally identical on the page. `[DESIGN]`

**Bounding boxes** are clamped so `x,y ∈ [0,1]`, `w,h ≥ 0`, and `x+w ≤ 1`,
`y+h ≤ 1` `[CONTEXT — renderer/annotate/model.js:530-544]`. Single-point marks
get a minimum usable extent so they remain selectable
`[CONTEXT — renderer/annotate/model.js:546-575]`.

## 8. `b5_drawing` data dictionary

### 8.1 Table `[DESIGN]`, constrained by `[CONTRACT — CONTRACT.md:94-99]`

```sql
CREATE TABLE IF NOT EXISTS b5_drawing (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id    INTEGER REFERENCES books(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  page       INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  x          REAL NOT NULL,   -- normalized 0..1
  y          REAL NOT NULL,   -- normalized 0..1
  w          REAL NOT NULL,   -- normalized extent, >= 0
  h          REAL NOT NULL,   -- normalized extent, >= 0
  group_id   TEXT,
  locked     INTEGER NOT NULL DEFAULT 0,
  hidden     INTEGER NOT NULL DEFAULT 0,
  z_index    INTEGER NOT NULL DEFAULT 0,
  layer_id   TEXT NOT NULL,
  style      TEXT NOT NULL,   -- JSON, §8.3
  data       TEXT NOT NULL    -- JSON, discriminated union, §8.4
);
```

`migrate(db)` must be idempotent `CREATE TABLE IF NOT EXISTS` only and must not
`ALTER` any pre-existing table `[CONTRACT — CONTRACT.md:84-86,91-93]`.
Complex values are stored as TEXT JSON with the schemas below
`[CONTRACT — CONTRACT.md:99]`.

Design variance permitted: the core agent may store the bbox as one TEXT JSON
column instead of four REAL columns **provided the op payload shape in §9 is
unchanged**. Any such choice must be recorded here before code lands. `[PENDING]`

### 8.2 Record envelope (JSON returned by ops)

```json
{
  "id": 42,
  "book_id": 7,
  "page": 3,
  "kind": "stroke",
  "bbox": { "x": 0.5, "y": 0.34, "w": 0.12, "h": 0.08 },
  "group_id": null,
  "locked": false,
  "hidden": false,
  "z_index": 5,
  "layer_id": "ink",
  "style": { "color": "#007aff", "fillColor": "transparent", "opacity": 1, "strokeWidth": 0.004, "strokeCap": "round", "strokeJoin": "round", "dashArray": [] },
  "data": { "tool": "pen", "points": [[0.5, 0.34, 0.62, 1710000000000]] },
  "created_at": "2026-11-26 12:00:00",
  "updated_at": null
}
```

### 8.3 `style` JSON

| Field | Type | Constraint |
|-------|------|-----------|
| `color` | string | `#rrggbb` |
| `fillColor` | string | `transparent` or `#rrggbb` |
| `opacity` | number | `0..1` inclusive |
| `strokeWidth` | number | `≥ 0`; fraction of page width |
| `strokeCap` | enum | `round \| butt \| square` |
| `strokeJoin` | enum | `round \| miter \| bevel` |
| `dashArray` | number[] | even-length pattern of non-negative numbers |

### 8.4 Shape discriminated union (`data`)

The discriminator is `data.kind`, which equals the record's `kind`. Every
variant is `[DESIGN]`. Geometry common to all variants lives in the record
`bbox`; variant-specific extras live in `data`.

| `kind` | `data` fields | Notes |
|--------|---------------|-------|
| `stroke` | `tool: 'pen'\|'pencil'\|'highlighter'\|'freehand'`; `points: Array<[x, y, pressure?, timeMs?]>` | `x,y` normalized; `pressure ∈ [0,1]`, default `0.5`; bbox derived from points. |
| `arrow` | `start:{x,y}`, `end:{x,y}`, `head:'none'\|'small'\|'medium'\|'large'`, `curved:boolean`, `control?:{x,y}`, `dashed:boolean` | Curved arrows use a quadratic control point `[CONTEXT — model.js:699-718,1275-1299]`. |
| `line` | `start:{x,y}`, `end:{x,y}`, `dashed:boolean` | No arrowhead. |
| `circle` | `constrained: true` | Geometry in bbox; `w === h` enforced. |
| `ellipse` | `rotationDeg: number` | Geometry in bbox; rotation about centre. |
| `rect` | `cornerRadius: number` | Geometry in bbox. |
| `polygon` | `points: Array<{x,y}>`, `closed: boolean` | Hit-test via ray casting `[CONTEXT — model.js:753-768,1326-1336]`. |
| `text` | `text: string`, `fontFamily: string`, `fontSize: number`, `weight: number`, `align:'left'\|'center'\|'right'`, `rotationDeg: number` | `fontSize` is page-relative, projected at render time `[CONTEXT — model.js:93-133]`. |
| `sticky` | `text: string`, `paletteId: string`, `fontSize: number` | Pastel card; distinct from feature 44's note schema. |
| `measure` | `start:{x,y}`, `end:{x,y}`, `unit:'px'\|'pt'\|'mm'\|'cm'\|'in'`, `scale: number`, `label?: string` | Distance is derived from endpoints × `scale`; not authoritative. |

There is **no** `eraser`/`erase` variant: eraser is an operator (§3). `[DESIGN]`

### 8.5 JSON Schema (draft 2020-12)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "batch5:drawing-studio:record",
  "title": "b5_drawing record (feature 43)",
  "type": "object",
  "required": ["id", "book_id", "page", "kind", "bbox", "locked", "hidden", "z_index", "layer_id", "style", "data"],
  "properties": {
    "id": { "type": "integer", "minimum": 1 },
    "book_id": { "type": ["integer", "null"], "minimum": 1 },
    "page": { "type": "integer", "minimum": 1 },
    "kind": { "$ref": "#/$defs/kind" },
    "bbox": { "$ref": "#/$defs/bbox" },
    "group_id": { "type": ["string", "null"] },
    "locked": { "type": "boolean" },
    "hidden": { "type": "boolean" },
    "z_index": { "type": "integer" },
    "layer_id": { "type": "string", "minLength": 1 },
    "style": { "$ref": "#/$defs/style" },
    "data": { "type": "object" },
    "created_at": { "type": "string" },
    "updated_at": { "type": ["string", "null"] }
  },
  "allOf": [
    { "if": { "properties": { "kind": { "const": "stroke" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/stroke" } } } },
    { "if": { "properties": { "kind": { "const": "arrow" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/arrow" } } } },
    { "if": { "properties": { "kind": { "const": "line" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/line" } } } },
    { "if": { "properties": { "kind": { "const": "circle" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/circle" } } } },
    { "if": { "properties": { "kind": { "const": "ellipse" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/ellipse" } } } },
    { "if": { "properties": { "kind": { "const": "rect" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/rect" } } } },
    { "if": { "properties": { "kind": { "const": "polygon" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/polygon" } } } },
    { "if": { "properties": { "kind": { "const": "text" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/text" } } } },
    { "if": { "properties": { "kind": { "const": "sticky" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/sticky" } } } },
    { "if": { "properties": { "kind": { "const": "measure" } }, "required": ["kind"] },
      "then": { "properties": { "data": { "$ref": "#/$defs/measure" } } } }
  ],
  "$defs": {
    "kind": { "enum": ["stroke", "arrow", "line", "circle", "ellipse", "rect", "polygon", "text", "sticky", "measure"] },
    "unit": { "type": "number", "minimum": 0, "maximum": 1 },
    "point": {
      "type": "object",
      "required": ["x", "y"],
      "properties": { "x": { "$ref": "#/$defs/unit" }, "y": { "$ref": "#/$defs/unit" } },
      "additionalProperties": false
    },
    "bbox": {
      "type": "object",
      "required": ["x", "y", "w", "h"],
      "properties": {
        "x": { "$ref": "#/$defs/unit" }, "y": { "$ref": "#/$defs/unit" },
        "w": { "$ref": "#/$defs/unit" }, "h": { "$ref": "#/$defs/unit" }
      },
      "additionalProperties": false
    },
    "style": {
      "type": "object",
      "required": ["color", "fillColor", "opacity", "strokeWidth", "strokeCap", "strokeJoin", "dashArray"],
      "properties": {
        "color": { "type": "string", "pattern": "^#[0-9a-fA-F]{6}$" },
        "fillColor": { "type": "string", "pattern": "^(transparent|#[0-9a-fA-F]{6})$" },
        "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
        "strokeWidth": { "type": "number", "minimum": 0 },
        "strokeCap": { "enum": ["round", "butt", "square"] },
        "strokeJoin": { "enum": ["round", "miter", "bevel"] },
        "dashArray": { "type": "array", "items": { "type": "number", "minimum": 0 } }
      },
      "additionalProperties": false
    },
    "stroke": {
      "type": "object",
      "required": ["tool", "points"],
      "properties": {
        "tool": { "enum": ["pen", "pencil", "highlighter", "freehand"] },
        "points": {
          "type": "array", "minItems": 1,
          "items": {
            "type": "array", "minItems": 2, "maxItems": 4,
            "items": [
              { "$ref": "#/$defs/unit" }, { "$ref": "#/$defs/unit" },
              { "type": "number", "minimum": 0, "maximum": 1 },
              { "type": "number", "minimum": 0 }
            ]
          }
        }
      },
      "additionalProperties": false
    },
    "arrow": {
      "type": "object",
      "required": ["start", "end", "head", "curved", "dashed"],
      "properties": {
        "start": { "$ref": "#/$defs/point" }, "end": { "$ref": "#/$defs/point" },
        "head": { "enum": ["none", "small", "medium", "large"] },
        "curved": { "type": "boolean" }, "control": { "$ref": "#/$defs/point" },
        "dashed": { "type": "boolean" }
      },
      "additionalProperties": false
    },
    "line": {
      "type": "object",
      "required": ["start", "end", "dashed"],
      "properties": {
        "start": { "$ref": "#/$defs/point" }, "end": { "$ref": "#/$defs/point" },
        "dashed": { "type": "boolean" }
      },
      "additionalProperties": false
    },
    "circle": {
      "type": "object", "required": ["constrained"],
      "properties": { "constrained": { "const": true } },
      "additionalProperties": false
    },
    "ellipse": {
      "type": "object", "required": ["rotationDeg"],
      "properties": { "rotationDeg": { "type": "number" } },
      "additionalProperties": false
    },
    "rect": {
      "type": "object", "required": ["cornerRadius"],
      "properties": { "cornerRadius": { "type": "number", "minimum": 0 } },
      "additionalProperties": false
    },
    "polygon": {
      "type": "object", "required": ["points", "closed"],
      "properties": {
        "points": { "type": "array", "minItems": 3, "items": { "$ref": "#/$defs/point" } },
        "closed": { "type": "boolean" }
      },
      "additionalProperties": false
    },
    "text": {
      "type": "object",
      "required": ["text", "fontFamily", "fontSize", "weight", "align", "rotationDeg"],
      "properties": {
        "text": { "type": "string" }, "fontFamily": { "type": "string" },
        "fontSize": { "type": "number", "minimum": 0 }, "weight": { "type": "integer", "minimum": 1 },
        "align": { "enum": ["left", "center", "right"] }, "rotationDeg": { "type": "number" }
      },
      "additionalProperties": false
    },
    "sticky": {
      "type": "object", "required": ["text", "paletteId", "fontSize"],
      "properties": {
        "text": { "type": "string" }, "paletteId": { "type": "string" },
        "fontSize": { "type": "number", "minimum": 0 }
      },
      "additionalProperties": false
    },
    "measure": {
      "type": "object", "required": ["start", "end", "unit", "scale"],
      "properties": {
        "start": { "$ref": "#/$defs/point" }, "end": { "$ref": "#/$defs/point" },
        "unit": { "enum": ["px", "pt", "mm", "cm", "in"] },
        "scale": { "type": "number", "minimum": 0 }, "label": { "type": "string" }
      },
      "additionalProperties": false
    }
  }
}
```

Validation rules `[DESIGN]`: reject unknown `kind`; reject out-of-range
coordinates/opacity; reject malformed hex; reject a missing discriminator;
`upsert` throws on invalid input per contract `[CONTRACT — CONTRACT.md:106]`.
Tests must cover happy path, invalid input, persistence round-trip, and a
preservation assertion `[CONTRACT — CONTRACT.md:207-210]`.

## 9. Op reference: `batch5:drawing-studio:*`

All channels use the prefix `batch5:drawing-studio:` and nothing else
`[CONTRACT — CONTRACT.md:103-107]`. They are invoked through
`window.batch5.call(op, payload)` `[CONTRACT — CONTRACT.md:150-158]`.

**Contract-guaranteed ops** `[CONTRACT — CONTRACT.md:175,184-187]`:

| Op | Payload | Result | Notes |
|----|---------|--------|-------|
| `batch5:drawing-studio:list` | `{ bookId:integer, page?:integer, layerId?:string }` | `DrawingRecord[]` | Plain array; `[]` for no matches. Read-only. `page` filters to one page. |
| `batch5:drawing-studio:upsert` | `{ record: DrawingRecord }` | saved `DrawingRecord` | No `id` (or `id:null`) → insert; existing `id` → update. Throws on invalid input. |
| `batch5:drawing-studio:remove` | `{ id: integer }` | `{ id, removed:boolean }` | `removed:false` for absent id is a benign result, not an error `[DESIGN]`. |

**Proposed ops — `[PENDING]`** (only if the core agent registers them; every
other op rejects with `Unknown batch5 op` `[CONTRACT — CONTRACT.md:160]`):

| Op (proposed) | Payload | Purpose |
|---------------|---------|---------|
| `batch5:drawing-studio:setLock` | `{ id, locked:boolean }` | Persist lock flag |
| `batch5:drawing-studio:setLayers` | `{ bookId, layers: Array<{id,visible,locked,order}> }` | Persist layer state |
| `batch5:drawing-studio:group` | `{ ids:integer[] }` | Assign shared `group_id` |
| `batch5:drawing-studio:ungroup` | `{ ids:integer[] }` | Clear `group_id` |
| `batch5:drawing-studio:duplicate` | `{ id }` | Copy at offset with fresh id |

Undo/redo, undo history and selection are expected to be **renderer-local**
(`[CONTEXT — renderer/annotate/model.js:1373-1424]`); persisting them through an
op is `[PENDING]`. Before registering any new channel, grep the repo: a
duplicate `ipcMain.handle` throws at runtime and breaks startup
`[CONTEXT — shared swarm knowledge, 2026-11-24]`.

Consumers: feature 46 cross-links and feature 50 reading-trails may reference a
drawing via the standard location object
`{ bookId, page, chapter, section, quote, rect, note }`
`[CONTRACT — CONTRACT.md:184-187]`. They must use these ops, never import this
feature's modules `[CONTRACT — CONTRACT.md:166-168]`.

## 10. Keyboard shortcut table

Contract: the renderer owns keyboard behaviour only through listeners it
removes in `destroy()` `[CONTRACT — CONTRACT.md:137-139]`. The table below is
`[DESIGN]` and deliberately aligns with the repo's established CAP defaults
`[CONTEXT — renderer/annotate/shortcuts.js:151-187; toolbar.js:87-97]`. It must
be re-checked against the app's reserved accelerator list
`[CONTEXT — shortcuts.js:74-139]` when implemented.

| Action | Proposed key (macOS shown) | Precedent / note |
|--------|---------------------------|------------------|
| Select tool | `V` | CAP `tool_select` `v` |
| Pen | `P` | Toolbar glyph label `P`; CAP keymap uses `D` — **conflict, resolve before landing** `[PENDING]` |
| Arrow | `A` | CAP `tool_arrow` `a` |
| Eraser | `E` | CAP `tool_eraser` `e` |
| Text | `T` | CAP `tool_text` `t` |
| Sticky | `N` | CAP `tool_note` `n` |
| Rect | `R` | Toolbar `R` |
| Cancel current tool | `Esc` | CAP `cancel` `escape` (intentional reader override) |
| Undo | `⌘Z` | CAP `undo` |
| Redo | `⌘⇧Z` (alt `⌘Y`) | CAP `redo` / `redo_alternate` |
| Delete selection | `⌫` / `Del` | CAP `delete` / `delete_forward` |
| Duplicate | `⌥⌘D` | CAP `duplicate` (⌘D is app Toggle Favourite) |
| Select all on page | `⌥⌘A` | CAP `select_all` (⌘A is Edit Select All) |
| Group | `⌥⌘G` | CAP `group` |
| Ungroup | `⌥⇧⌘G` | CAP `ungroup` |
| Bring forward / back | `⌥⌘]` / `⌥⌘[` | CAP arrange |
| Front / back | `⌥⌘↑` / `⌥⌘↓` | CAP arrange |
| Lock / unlock | `⌥⌘K` | CAP `toggle_lock` |
| Toggle annotations | `⌘⇧H` | CAP `toggle_annotations` |
| Layer panel | `⌥⌘L` | CAP `toggle_layers` |
| Next / previous object | `⌥→` / `⌥←` | CAP `next_annotation` / `prev_annotation` |

Tools **Pencil, Highlighter, Freehand, Line, Circle, Ellipse, Polygon, Measure**
have no dedicated bare key in this proposal — they are reached from the tool
palette/sub-bar. Full 14-tool key coverage is `[PENDING]`.

Key handling requirements `[CONTEXT — shortcuts.js:444-473]`: a single
capture-phase listener installed on `init()` and removed on `destroy()`; the
whole map inert unless the studio owns the keyboard; typing in
`input`/`textarea`/`contenteditable` defers every action except Escape;
punctuation binds from `event.code`, letters from `event.key`; a conflicting
binding must fail a test rather than ship.

## 11. Accessibility notes

Requirements `[DESIGN]`, grounded in existing toolbar patterns
`[CONTEXT — renderer/annotate/toolbar.js:401-417,692-723,826-859]`:

- Tool palette is `role="toolbar"` with an accessible name; each tool button
  has an accessible label and `aria-pressed` reflecting active state.
- Roving `tabindex`: exactly one tool is tab-reachable; Left/Right/Home/End
  move focus within the palette.
- A polite live region (`role="status"`, `aria-live="polite"`) announces
  selection count, group/ungroup, lock, and undo/redo results.
- The drawing canvas is pointer-driven; a parallel **object list** must expose
  every record for keyboard selection/editing. Keyboard-only drawing is
  `[PENDING]` and is not required by the contract.
- Never encode state by colour alone: fill mode, dash and shape type carry
  text labels; swatches have `title`/`aria-label`.
- Visible focus indicator on every control; sufficient contrast for controls
  and swatch outlines (WCAG 2.2 AA).
- Target size at least 24×24 CSS px (WCAG 2.2 AA minimum); 44×44 recommended.
- Respect `prefers-reduced-motion` for panel transitions and object animations.
- Escape cancels the active tool before closing the studio
  `[CONTEXT — shortcuts.js:141-149]`; text fields defer shortcuts except
  Escape `[CONTEXT — shortcuts.js:451-456]`.
- Untrusted text (sticky/text tool content) must be escaped; no `innerHTML`
  with untrusted input `[CONTRACT — CONTRACT.md:136-138]`.

## 12. Migration and rollback

**Migration** `[CONTRACT — CONTRACT.md:84-99]`:
- `migrate(db)` is idempotent `CREATE TABLE IF NOT EXISTS` for `b5_drawing`.
- It must not `ALTER` any pre-existing table.
- Foreign key: `book_id INTEGER REFERENCES books(id) ON DELETE SET NULL` —
  deleting a book nulls the drawing's book link rather than deleting the row.
- No automatic import/conversion of legacy `renderer/annotate/*` sidecars is
  defined by the contract. Feature 43 reads `b5_drawing` only. Any importer is
  `[PENDING]` and must be additive.

**Rollback** `[CONTRACT — CONTRACT.md:7-24]`:
1. Rollback is coordinator-owned: remove the registration lines for feature 43
   in `main/batch5/index.js`, `renderer/batch5/bootstrap.js` and the preload
   bridge. No destructive git operations: no `checkout`, `reset`, `revert`,
   `clean`, stash or branch switching.
2. With registration removed, the `batch5:drawing-studio:*` ops are unregistered
   and the renderer IIFE is never mounted — the subsystem is inert. The
   `b5_drawing` table may remain; it harms nothing and preserves user data.
3. Dropping the table is an explicit, separate, user-approved data operation —
   **not** part of a code rollback and not performed by any Batch 5 agent.
4. Pre-existing modules and the working tree's batches 1–4 uncommitted work are
   preserved byte-for-byte throughout.

## 13. Acceptance matrix — CONTRACT §9 feature 43

Every status is `[PENDING]`: no implementation existed and **no verification was
run** at authoring time. "Owner" follows the four-role ownership matrix
`[CONTRACT — CONTRACT.md:29-40]`.

| ID | §9 criterion `[CONTRACT — CONTRACT.md:228-232]` | Verification step (run when code lands) | Owner | Status |
|----|--------------------------------------------------|------------------------------------------|-------|--------|
| A1 | pen, pencil, highlighter, eraser, arrow, line, circle, ellipse, rect, freehand, polygon, text, sticky, measure | Assert all 14 tool ids appear in the UI tool registry; each creative tool produces a `b5_drawing` row whose `kind` is in the §8 union; eraser is verified as an operator. | ui + core + test | PENDING |
| A2 | width, color, opacity | Exercise style controls; assert persisted `style.strokeWidth/color/opacity` match input and clamp to `0..1`; assert highlighter is translucent. | ui + core + test | PENDING |
| A3 | undo / redo | Perform 4 commands, undo all, redo all; assert exact bbox/style/data equality at each step and redo clears on new action. | ui + test | PENDING |
| A4 | move, resize, rotate, delete | Apply each transform to each `kind`; assert bbox stays in `[0,1]`, type-specific geometry remaps, delete removes one row. | core + test | PENDING |
| A5 | multi-select | Shift-click + marquee; assert selection count and that group siblings expand. | ui + test | PENDING |
| A6 | group / ungroup | Group 3 records; assert shared `group_id`, group drag moves all; ungroup clears only `group_id`. | core + test | PENDING |
| A7 | copy / paste | Duplicate selection; assert fresh ids, offset bbox, untouched source. | core + test | PENDING |
| A8 | lock | Toggle lock; assert locked record is non-editable/non-selectable and geometry/text unchanged. | ui + core + test | PENDING |
| A9 | layer visibility | Hide a layer; assert its records vanish from render/hit-test but remain in `list`; re-show restores byte-identical records. | ui + core + test | PENDING |
| A10 | mouse, trackpad, stylus, touch | Drive each pointer type; assert pen pressure changes width, touch/mouse use `0.5`, pen suppresses synthetic touch, `pointercancel` ends cleanly. | ui + test | PENDING |
| A11 | vector storage in normalized page coordinates | At two zoom levels with different page rects, draw at a fixed page point; assert stored `x,y` are equal to 6 decimals and projection lands on the same page spot (§7 example). | core + test | PENDING |
| A12 | persistence round-trip + preservation | `upsert`→`list`→`remove` against a temp SQLite DB; assert idempotent `migrate` and zero mutation of pre-existing exports (`node --test test/batch5/drawing-studio/*.test.js`). | core + test | PENDING |
| A13 | contract op surface | Assert only `batch5:drawing-studio:*` channels registered, no duplicates; unknown op rejects with `Unknown batch5 op`. | core | PENDING |
| A14 | renderer isolation | `init()` twice is idempotent; `destroy()` removes all listeners/DOM; `data-b5="drawing-studio"` root and `b5-` classes only; no page-turn selector restyled. | ui | PENDING |

## 14. Pending / unverified items (explicit)

1. No `main/batch5/drawing-studio/`, `renderer/batch5/drawing-studio/`, or
   `test/batch5/drawing-studio/` files existed at authoring time — all runtime
   behaviour above is contract-derived design, not inspected code.
2. No tests were run for this manual; the acceptance matrix is a plan, not a
   result.
3. Tool identifiers, `b5_drawing` column layout, the ten-variant union and the
   JSON Schema are `[DESIGN]` and must be confirmed by the **core** agent before
   code lands; the pen-vs-freehand distinction and eraser storage are open
   questions (§3).
4. Measure units/scale, rotation model, blend modes and layer/undo persistence
   are `[DESIGN]`/`[PENDING]` (§3, §5, §9).
5. The five proposed ops beyond the three contract-guaranteed CRUD ops are
   `[PENDING]` registration and are not available unless the core agent adds
   them (§9).
6. Keyboard map has one known precedent conflict (`P` vs `D` for pen) and
   incomplete 14-tool coverage (§10).
7. Exact layer names, keyboard object list, and any legacy sidecar importer are
   `[PENDING]` (§5, §11, §12).

## Appendix A — Source references

| Topic | Reference |
|-------|-----------|
| Absolute invariants / no destructive git | `docs/batch5/CONTRACT.md:7-24` |
| Ownership matrix | `docs/batch5/CONTRACT.md:25-40` |
| Core module contract | `docs/batch5/CONTRACT.md:77-110` |
| Renderer IIFE contract | `docs/batch5/CONTRACT.md:114-144` |
| IPC bridge + `Unknown batch5 op` | `docs/batch5/CONTRACT.md:148-163` |
| Data-sharing ops + normalized coords | `docs/batch5/CONTRACT.md:166-187` |
| Testing contract | `docs/batch5/CONTRACT.md:201-210` |
| Evidence requirement | `docs/batch5/CONTRACT.md:212-217` |
| Feature 43 criteria | `docs/batch5/CONTRACT.md:228-232` |
| Shared renderer helpers | `renderer/batch5/contract.js:8-141` |
| CAP model / layers / tools / coords | `renderer/annotate/model.js:18-46,417-464,470-504,814-830,839-877,1225-1367,1373-1424` |
| CAP toolbar a11y / shortcuts | `renderer/annotate/toolbar.js:61-97,401-417,826-859`; `renderer/annotate/shortcuts.js:74-187,444-473` |
| CAP pointer / grouping / lock | `renderer/annotate/engine.js:705-741,1008-1066,2672` |
| CAP layer state | `renderer/annotate/layers.js:134-231` |
