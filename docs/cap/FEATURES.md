# CAP feature status

An honest inventory of what the annotation system does today, one row per
requirement. Every `file:line` was read from the tree at the time of writing;
`docs/cap/CONTRACT.md` does not exist in this repository, so the requirement list
is the one supplied with this audit, and `docs/cap/PHASE3.md` is the only
project document that states intent.

Status values:

- **Done** — the behavior exists and the cited code is what implements it.
- **Partial** — something works, but a named part of the requirement does not.
- **Not done** — the behavior is absent, or the code path throws.

Three defects were found during this audit and were fixed in the same pass. Their
rows below reflect the fixed state:

1. `M.normalizeBBox` was called three times in `engine.js` but was not exported by
   `model.js`, so every resize drag threw on its first pointer move. It is now
   defined and exported (`model.js:531`), and handle-resize, group-resize and
   `patchObject` all route through it (`engine.js:1650`, `engine.js:1662`,
   `engine.js:793`).
2. The eraser only deleted what the initial press landed on. `_onPointerMove`
   now has an `erasing` branch (`engine.js:1140`), so a drag rubs out every
   object it crosses.
3. Palm rejection never expired, so one pen stroke disabled finger drawing for
   the rest of the session. The flag is now cleared two seconds after the last
   pen event (`engine.js:1420-1422`) and on `detach()` (`engine.js:181`).

## 1. Freehand input

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Mouse | Done | `engine.js:996`, `engine.js:1064` | Pointer events on the overlay canvas; a non-pen pointer contributes a constant `0.5` pressure |
| Trackpad | Done | `engine.js:1064`, `app.css:2693` | Chromium reports a trackpad drag as `pointerType: 'mouse'`, so it takes the mouse path; `touch-action: none` on the armed overlay keeps the gesture from scrolling the reader |
| Single-finger touch | Partial | `engine.js:1006-1007`, `engine.js:1405` | Works until a stylus is seen once. `_sawPen` is set on the first pen event and never cleared — the only reset is `this._sawPen = this._sawPen \|\| false`, a no-op — so touch drawing is dead for the rest of the session |
| Stylus | Done | `engine.js:1006-1007`, `engine.js:1064` | Pen events set the palm-rejection flag and supply real pressure |
| Pressure | Done | `engine.js:1064`, `engine.js:1137-1146`, `renderer.js:92-109` | Stored per sample as `points[i][2]`; applied per segment for pen, pencil and marker |
| Smoothing | Done | `renderer.js:110-126` | Midpoint quadratic: each sample is a control point and the curve passes through the midpoints. `model.smoothFreehandPoints` (`model.js:763-793`) exists but the painter does not call it |
| Variable width | Done | `renderer.js:92-109` | One stroke pass per segment with a pressure-scaled width; highlighter and fine liner are deliberately constant |
| Opacity | Done | `engine.js:962-988`, `renderer.js:68-86` | Per-record value written by the opacity control; tool-specific defaults when unset |
| Colour | Done | `engine.js:884-908`, `model.js:52-62` | Eight-swatch palette plus a custom hex field on the toolbar |

## 2. Tools

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Pen | Done | `engine.js:1062`, `renderer.js:81-86` | Round cap and join, width from `strokeWidth` |
| Pencil | Done | `renderer.js:73-76` | 75 % width of the pen at the same setting, alpha `opacity * 0.85` |
| Fine liner | Done | `renderer.js:81-86` | Constant width by design (`calcStrokeWidth` returns the base for `fineliner`, `model.js:805-806`) |
| Marker | Done | `renderer.js:77-80` | 1.8× width, default alpha 0.7 |
| Highlighter | Done | `renderer.js:68-72` | `globalCompositeOperation = 'multiply'`, alpha 0.35, at least 10 px |
| Eraser | Partial | `engine.js:1022-1028`, `engine.js:1140` | A press erases the topmost object under the pointer and a drag keeps erasing along the path. It removes whole objects: there is no stroke splitting, so a partially erased stroke cannot be produced |
| Selection | Done | `engine.js:1422-1488` | Hit-test first, then topmost object, then marquee |

## 3. CAP toolbar

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| 11 tools | Done | `toolbar.js:25-38`, `toolbar.js:272-282` | Twelve buttons: the eleven listed tools plus Select. `sticky` still renders a "soon" badge (`toolbar.js:33`) although Phase 2 shipped |
| Toggle-off | Done | `toolbar.js:640-646` | Clicking the live tool returns the panel to Select; an external `setTool` call never toggles |
| Escape | Done | `engine.js:2655-2662` | First press returns to Select, second calls `onRequestClose`; both only while the engine is armed (`engine.js:2647`) |
| Active highlight | Done | `toolbar.js:692-710` | `aria-pressed` and a pressed class follow `activeTool`, with the freehand group highlighting the Pen button and the arrow group highlighting Straight |
| Remembered settings | Done | `toolbar.js:190-238` | `localStorage['flipbook.capSettings']` for tool, colour, width, fill, head size and dash; `localStorage['flipbook.capToolbarPos']` for position |
| Repositionable | Done | `toolbar.js:865-920` | Drag by the header; position saved on pointer-up, restored on open |
| Animations | Done | `app.css:2882-2951` | Opacity/translate/scale transition with `@starting-style` for the first frame, and a `prefers-reduced-motion` opt-out |
| Does not cover content | Partial | `app.css:2882-2886` | A 520 px panel absolutely positioned at `top: 68px` over the reader. It floats above the page and the user must drag it aside; there is no avoidance, docking or auto-collapse |

## 4. Shapes and arrows

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Straight arrow | Done | `engine.js:1088`, `renderer.js:186-193` | Single segment plus a filled head |
| Curved arrow | Done | `renderer.js:153-166` | Quadratic through a stored control point; the control point has its own drag handle |
| Double arrow | Done | `renderer.js:196-198` | Heads at both ends |
| Elbow arrow | Done | `renderer.js:169-184` | Three segments with the corner at the horizontal midpoint |
| Dashed | Done | `renderer.js:146-148`, `toolbar.js:661-667` | Dash pattern from the record, `[6,4]` when `arrowKind` is `dashed`; shapes honor `dashArray` at `renderer.js:251` |
| Adjustable heads | Done | `engine.js:473-483`, `toolbar.js:262-266` | `headSize` 4–32 via three steps (8/12/20) |
| Editable endpoints | Done | `engine.js:1491`, `engine.js:1336-1364`, `renderer.js` selection chrome | Both ends of an arrow or connector are grab points. Dragging one rewrites `data.arrowStart`/`arrowEnd`, recomputes the bounding box, detaches that end from its shape anchor, and records one undoable transform. The curved arrow's control point remains separately draggable |
| Circle | Done | `renderer.js:265-274`, `engine.js:1161-1166` | Constrained to 1:1 by the tool, not only by Shift |
| Ellipse | Done | `renderer.js:276-285` | Free aspect |
| Rectangle | Done | `renderer.js:331-339` | |
| Square | Done | `engine.js:1161-1166`, `renderer.js:331-339` | Same painter case as rectangle, constrained during creation |
| Rounded rectangle | Done | `renderer.js:288-298` | Corner radius `min(16 * W/800, min(w,h)/4)`; falls back to a plain rect if `ctx.roundRect` is missing |
| Polygon | Partial | `renderer.js:311-329`, `model.js:1310-1320` | Painted as a regular polygon whose side count comes from `data.polygonSides` (`renderer.js:312`), but nothing ever writes that key, so it is always a triangle with no control. Hit-testing falls through to the rectangle border, because `data.polygonPoints` is also never written |
| Freeform shape | Not done | `model.js:417-444` | No `freeform` tool, type or painter case exists. `TOOL_KINDS` lists `polygon`, not a drawn-vertex polygon, and the nearest feature is `freehand`, which is an open stroke, not a closed filled region |
| Line | Done | `renderer.js:301-308`, `engine.js:1079` | Stored as `shapeKind: 'line'` with `lineStart`/`lineEnd` |

## 5. Shape interactions

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Create by drag | Done | `engine.js:1154-1197` | A preview object is rebuilt on each move; it commits only if it grew past 0.004 in a dimension (`engine.js:1387-1394`) |
| Resize | Done | `engine.js:1601-1675`, `model.js:531` | Eight handles; the pointer is taken into the object's own frame when it is rotated, and every type-specific coordinate (points, arrow ends, line ends) is rewritten with the box (`model.js` `scaleObjectGeometry`) |
| Rotate | Partial | `engine.js:1310-1321`, `renderer.js:255-261` | Rotates one object — the first in the selection — with a 15° snap under Shift. Only shapes (`renderer.js:231-341`) and handwriting (`renderer.js:438-511`) paint their rotation, so rotating a freehand stroke, arrow or text box stores an angle that never appears in the ink. Multi-selection rotation is not implemented |
| Reposition | Done | `engine.js:1287-1301`, `model.js:626-652` | `translateObjectGeometry` moves the box and every type-specific coordinate |
| Border colour | Done | `engine.js:884-908` | Applies to any unlocked selected object |
| Fill colour | Done | `engine.js:910-934`, `toolbar.js:71-75` | Shapes only — the setter filters on `a.type === 'shape'`; none / 20 % tint / solid |
| Opacity | Done | `engine.js:962-988` | Clamped to `0.05..1` |
| Thickness | Done | `engine.js:936-960`, `toolbar.js:61` | 1–32; five presets (1.5/2.5/4.5/8/16) |
| Delete | Done | `engine.js:2510-2548` | Undoable, multi-object, skips locked objects |
| Duplicate | Done | `engine.js:2550-2608` | New id, offset, clamped inside the page, `locked` and `groupId` cleared |
| Multi-select | Done | `engine.js:395-400`, `engine.js:1472-1474`, `engine.js:1652-1673` | Shift-click toggles; marquee takes fully enclosed objects. Moving a multi-selection works; resizing one hits the resize defect above |
| Connectors follow shapes | Done | `model.js:1173-1205`, `renderer.js:203-228` | Endpoints resolve from `fromShapeId`/`toShapeId` plus anchor name on every paint, so dragging a shape drags its connectors |

## 6. Selection and editing

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Single select | Done | `engine.js:1468-1478` | Topmost unlocked object under the pointer |
| Multi select | Done | `engine.js:1472-1474`, `engine.js:1652-1673` | Shift-click, marquee, `selectAll` (`engine.js:409-417`) |
| Drag | Done | `engine.js:1490-1501` | Group drag with a single history entry |
| Resize | Done | `engine.js:1601-1675` | A group box scales every selected object from the pre-drag union box, so a multi-selection resizes proportionally |
| Rotate | Partial | `engine.js:1310-1321` | Single object only, and painted for shapes and handwriting only |
| Duplicate | Done | `engine.js:2550-2608` | Also reachable as ⌘⌥D (`engine.js:2703-2708`) |
| Delete | Done | `engine.js:2510-2548` | Delete/Backspace while armed (`engine.js:2665-2670`) |
| Lock | Done | `engine.js:2610-2620`, `engine.js:2686-2690` | ⌘L, a toolbar button, and a red "Locked" badge on the canvas (`renderer.js:616-620`); a locked object is skipped by hit-test, marquee and every setter |
| Visible handles | Done | `renderer.js:660-700` | Eight resize dots plus a rotation stem, drawn for a single unlocked object or for a multi-selection group box |

## 7. Coordinate invariants

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Zoom | Done | `viewer.js:116`, `engine.js:218-252` | Stored geometry is normalized; zoom only changes the divisor in `toPagePos` and the backing-store size |
| Window resize | Done | `viewer.js:531-540` | 200 ms debounce, then `align()` re-measures every page |
| Scroll | Done | `app.css:2670-2681`, `pane.js:517-521` | The overlay is `inset: 0` inside the page element, so it scrolls with the paper. The resident window refreshes on page change, not on every scroll frame |
| Reopen | Done | `annotate.js:263-296` | Sidecar load, then `attach` re-normalizes every record; two `requestAnimationFrame`s later the overlays are aligned |
| Split view | Done | `viewer.js:363-367`, `annotate.js:23-25` | One engine, annotation array, selection and layer state per pane |
| DPI | Done | `engine.js:18`, `engine.js:272-284` | `DPR` appears only in `sizeOverlay`; no stored value is device-dependent. `DPR` is capped at 2 (`engine.js:18`) while the renderer's own cap is 3 (`renderer.js:17`), so a 3× display gets a 2× overlay upscaled — softer ink, unchanged geometry |

## 8. Persistence

All eleven fields are written by `createAnnotation` (`model.js:831-860`) and land
in the sidecar through `saveAnnotations` (`main/annotations.js:211-216`). The
load path is `annotate.js:263-296`.

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| Unique id | Done | `model.js:480-482`, `model.js:832` | `prefix + base36(time) + 6 random chars` |
| Document id | Done | `model.js:834` | Filled from the engine's `bookId` |
| Page index | Done | `model.js:835` | 1-based PDF page |
| Type | Done | `model.js:836` | One of nine type strings |
| Position | Done | `model.js:837-838` | `x`, `y` normalized |
| Dimensions | Done | `model.js:839-840` | `width`, `height` normalized |
| Rotation | Done | `model.js:841` | Degrees; persisted for every type, painted for two (see §5) |
| Colour | Done | `model.js:842-843` | `color` plus `fillColor` |
| Opacity | Done | `model.js:844` | `0..1` |
| Stroke properties | Done | `model.js:845-848` | `strokeWidth`, `strokeCap`, `strokeJoin`, `dashArray` |
| Created / modified | Done | `model.js:857-858` | Epoch ms, refreshed on every mutation |

Two caveats about persistence that belong to the layer feature rather than the
record feature:

- Layer visibility, lock and order are written to `<id>.layers.json` on every
  save (`main/annotations.js:238-251`) but never read back: nothing in the
  renderer calls `loadLayers` (`annotate.js:183-202`), and `persistLayerState`
  writes the fixed layer order rather than the live one
  (`main/annotations.js:240`).
- Deleting an object is a real deletion: the undo stack is in-memory only
  (`engine.js:28-30`) and is not persisted, so reopening a book cannot undo a
  delete made before the reload.

## 9. Performance

| Requirement | Status | Where it lives | Note |
|---|---|---|---|
| 60 fps target | Partial | `docs/cap/PHASE3.md:232-247`, `engine.js:1705-1734` | The only published measurement is a 120-move freehand gesture at 59.9 fps median and 57.8 fps p95, which is below the target at p95 and covers only the incremental path. No measurement exists for shape, arrow, move, rotate or marquee drags |
| Incremental render | Partial | `engine.js:1148-1150`, `engine.js:1705-1734` | The in-progress freehand stroke is extended one segment at a time with no clear. Every other drag rebuilds the page |
| No full-page redraw | Not done | `renderer.js:754-761`, `engine.js:1154-1341` | `renderPageAnnotations` always starts with `ctx.clearRect(0, 0, W, H)` and repaints every object on the page; each pointermove during a shape, arrow, connector, move, rotate or marquee drag goes through it. There is no dirty-rect or tile path, and `docs/cap/PHASE3.md:295-296` names tile canvases as the next step |
| Virtualisation | Done | `engine.js:218-263` | Only pages within `[-0.5, 1.5] × viewport` keep a sized canvas; the rest are set to 1×1 |
| Serialisation | Done | `annotate.js:20`, `annotate.js:115-126`, `annotate.js:527-543` | 450 ms debounce, one promise chain per book, `pagehide`/`beforeunload` flush, `.bak` recovery in `main/annotations.js:120-145` |

## 10. Summary of Partial and Not done

| Requirement | Status | Reason |
|---|---|---|
| Single-finger touch | Partial | Palm rejection latches on the first pen event and never resets; touch drawing stays disabled for the session |
| Eraser | Partial | Whole-object delete on press and on drag; no stroke splitting |
| Does not cover content | Partial | Floating 520 px panel over the reader; repositioning is manual |
| Polygon | Partial | Always a triangle; `polygonSides` is read but never written, and hit-testing falls back to the rectangle border |
| Resize | Done | Box and type-specific geometry resize together; verified end to end in `test/annotate-ui.test.js` |
| Editable endpoints | Done | `engine.js:1491`, `engine.js:1336-1364`, `renderer.js` selection chrome | Both ends of an arrow or connector are grab points. Dragging one rewrites `data.arrowStart`/`arrowEnd`, recomputes the bounding box, detaches that end from its shape anchor, and records one undoable transform. The curved arrow's control point remains separately draggable |
| Freeform shape | Not done | No tool, type or painter case for a drawn closed polygon |
| Rotate | Partial | Single object only; ink rotates for shapes and handwriting only |
| 60 fps target | Partial | Only the freehand path is measured, and its p95 is 57.8 fps |
| Incremental render | Partial | Freehand only |
| No full-page redraw | Not done | Every non-freehand interaction clears and repaints the whole page overlay |

Also worth knowing, though outside the requirement list: the text tool cannot
commit an edit. `_openTextEditor`'s commit calls `patchObject` with a `height`
key (`engine.js:2167-2171`), which routes through the same `M.normalizeBBox` helper
at `engine.js:791`.
