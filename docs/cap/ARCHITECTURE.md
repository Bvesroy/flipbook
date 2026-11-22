# CAP architecture

The annotation system is four layers plus two hosts. Every layer has one job,
and the data that crosses a layer boundary is always the same shape: a plain
annotation record whose geometry is normalized page space.

## 0. Source documents

`docs/cap/CONTRACT.md` is referenced by the phase plan but **is not present in
this tree**. `git log --all -- docs/cap/CONTRACT.md` is empty and `git ls-files
docs/cap` returns nothing, so the contract has never been committed here. This
document is therefore derived from the code plus the two documents that do
exist:

- `docs/cap/PHASE3.md` — the Phase 3 contract (layers, history, shortcuts,
  navigation, persistence, measured limits).
- `docs/annotations/sticky-notes.md` — the Phase 2 sticky-note contract.

Where this file states an invariant, the enforcing line is cited so the
statement can be checked rather than trusted. Section 7 reconstructs the
"what a future phase must not break" list that CONTRACT.md section 8 was meant
to hold.

## 1. Module map

```
renderer/viewer.js                    host: panes, zoom, scroll, split view
        │  window.Annotations.openPane(index, bookId, pageEls)
        ▼
renderer/annotate.js                  per-pane bridge: engines, IPC, debounce
        │
        ├── renderer/annotate/model.js      pure geometry + schema        (no DOM)
        ├── renderer/annotate/renderer.js   Canvas2D painter              (no state)
        ├── renderer/annotate/engine.js     interaction state machine     (one per pane)
        └── renderer/annotate/toolbar.js    UI, one instance, re-bound to the focused engine
```

| File | Global | Depends on | Responsibility |
|---|---|---|---|
| `model.js` | `window.AnnotationModel` | nothing | Schema, normalization, geometry, hit-testing, undo stack class |
| `renderer.js` | `window.AnnotationRenderer` | `model.js` | Painting one page's objects onto one canvas |
| `engine.js` | `window.AnnotationEngine` | `model.js`, `renderer.js` | Pointer/keyboard state, selection, per-page canvases, mutation + history |
| `toolbar.js` | `window.CapToolbar` | `model.js` | Eleven tools, sub-bars, appearance, object actions, position persistence |
| `annotate.js` | `window.Annotations` | all of the above, `window.CAPPhase3` | One engine per reader pane, load/save, the public API |
| `main/annotations.js` | — (main process) | `node:fs` | Atomic sidecar read/write, `.bak` recovery, layer file |
| `main/ipc.js` | — (main process) | `annotations.js` | The `annotations:*` IPC handlers |

The dependency direction is one-way. `model.js` never touches the DOM or a
canvas and loads under plain Node, which is why the geometry contract is
testable without Electron. `renderer.js` reads annotations and writes pixels; it
holds no state between calls. `engine.js` is the only file that mutates
annotation records during interaction.

`model.js` exports under both `module.exports` and `window.AnnotationModel`
(`model.js:1412-1490`); `renderer.js` and `engine.js` follow the same pattern
(`renderer.js:824-846`, `engine.js:2772-2782`). `annotate.js` is renderer-only
and has no Node path.

### One engine per pane

`annotate.js` keeps `panes: Map<paneIndex, record>` where a record is
`{ engine, bookId, pageEls, dirty, saveTimer }` (`annotate.js:23-25`,
`annotate.js:57-64`). `viewer.js` calls `openPane(index, bookId, pageEls)` on
document mount (`viewer.js:365-366`), `closePane(index)` before a pane's page
elements are destroyed (`viewer.js:243`), and `focusPane(index)` when focus
moves (`viewer.js:266`).

Split view therefore holds two engines, two annotation arrays, two selections,
two layer states and two undo stacks. A single toolbar exists for the whole
window; `focusPane` re-points it at the newly focused engine
(`annotate.js:229-239`).

## 2. Coordinate system, end to end

Every stored coordinate is a fraction of the page box. There is no pixel value
anywhere in an annotation record.

```
pointer event (clientX, clientY)          CSS pixels, viewport-relative
        │  page.getBoundingClientRect()
        ▼
   rect (left, top, width, height)         CSS pixels, page element
        │  M.toPagePos(cx, cy, rect)       model.js:487
        ▼
   normalized [0,1]                        stored in the record, 6 dp
        │  renderer multiplies by canvas W/H (device pixels)
        ▼
   painted ink on the overlay canvas       engine.js:272 sizes it, ×DPR
```

`toPagePos` is `((clientX - rect.left) / rect.width, (clientY - rect.top) /
rect.height)`, clamped to `[0,1]` and rounded to six decimals
(`model.js:487-495`). `toScreenPos` is its exact inverse (`model.js:498-503`).

The device-pixel step happens once, at paint time, inside `renderer.js`:
`renderFreehand` draws with `pts[i][0] * W` (`renderer.js:55-128`), and the
canvas backing store is sized `Math.round(rect.width * DPR)` by
`engine.sizeOverlay` (`engine.js:272-284`) with `DPR` clamped to `[1,2]`
(`engine.js:18`). Nothing is written back.

### Why zoom, scroll, split view and DPI cannot move stored art

| Transformation | What changes | Why the record does not | Enforced at |
|---|---|---|---|
| Zoom | `rect.width`, `rect.height` | Only the divisor in `toPagePos` changes; the stored fraction is untouched | `viewer.js:116` calls `Annotations.align()` after every zoom; `engine.align()` re-measures and repaints |
| Window resize | `rect` | Same divisor; the backing store is re-sized, coordinates are not | `viewer.js:537` (200 ms debounce) |
| Scroll | nothing on the page element | The overlay is `position:absolute; inset:0` **inside** the page element, so it scrolls with the paper (`app.css:2670-2681`) | `app.css:2670` |
| Split view | pane width | Each pane owns its own `pageEls` and its own engine; the same fraction of a narrower page is a narrower stroke | `annotate.js:263-296` |
| DPI / display change | `DPR`, backing-store pixels | `DPR` appears only in `sizeOverlay` and in the rotate-stem offset | `engine.js:18`, `renderer.js:22` |

The one non-obvious consequence: at a DPR above 2 the overlay is rasterized at
2× and then upscaled by the compositor, so ink is slightly soft on a 3× display.
The stored geometry is unaffected. `renderer.js` computes its own `DPR` capped
at 3 (`renderer.js:17`) but uses it for one constant only — the 26 CSS-pixel
rotation stem (`renderer.js:22`, `renderer.js:684`) — so handle chrome keeps its
physical size while ink scales with the page.

Screen-space tolerances are converted into page space at the point of use
rather than stored: `_pointerTolerance(pageIndex, px = 10)` returns
`max(0.004, px / rect.width)` (`engine.js:1503-1507`). A 10-pixel grab radius is
therefore a different fraction of the page at every zoom, which is the intended
behavior.

Angles need the inverse correction. Page space is anisotropic when the page is
not square, so rotation uses `_pageAspect(i) = rect.height / rect.width`
(`engine.js:522-526`) to make a screen-space angle come out circular:

```js
const aspect = this._pageAspect(pageIndex);
const angleRad = Math.atan2((pos.y - cy) * aspect, pos.x - cx);   // engine.js:1315-1316
```

## 3. Render path

### 3.1 Full paint

`engine.renderPage(i)` (`engine.js:286-323`) is the only entry point that paints
committed objects:

1. Select annotations whose `page` equals `pageNumByIdx[i]` (`engine.js:295`).
2. Sort them with `M.sortForRender(onPage, this.layerState)` — layer order band,
   then `zIndex`, then insertion order, dropping hidden objects and hidden
   layers (`model.js:654-670`).
3. Append the in-flight `shapePreview`, if any (`engine.js:313-314`).
4. Call `R.renderPageAnnotations(canvas, list, options)`
   (`renderer.js:754-839`), which does `ctx.clearRect(0, 0, W, H)`
   (`renderer.js:760`) and then one paint call per type.

Because `renderPageAnnotations` never re-sorts, the engine's layer banding is
what the painter honors — `renderer.js:767-768` states this explicitly.

### 3.2 What each pointer event paints

| Phase | `dragState` | Paint work | Cost |
|---|---|---|---|
| Freehand press | `drawing` | none | — |
| Freehand move | `drawing` | One `moveTo`/`lineTo`/`stroke` appended to the existing canvas buffer, no clear | O(1) segments |
| Shape / arrow / connector move | `creating_*` | Full repaint of the active page, preview object included | O(objects on page) |
| Move / rotate / curve move | `moving`, `rotating`, `editing_curve` | Full repaint of the active page | O(objects on page) |
| Resize move | `resizing` | Full repaint of the active page (throws before painting — see §7) | — |
| Marquee move | `marquee` | Full repaint of the active page | O(objects on page) |
| Any release | → `null` | Full repaint of the active page, then of every resident page | O(resident pages) |

The incremental path is `_drawLiveFreehand` (`engine.js:1705-1734`), called from
the freehand branch of `_onPointerMove` with the comment "Incremental blit:
extend the stroke without repainting the page" (`engine.js:1148-1150`). It draws
exactly the last segment (`p1 → p2`) and returns; it never clears.

Two consequences worth stating plainly, because a reader of the code will meet
them:

- The live stroke is a chain of straight segments with constant width, while the
  committed stroke is midpoint-quadratic with pressure-driven width
  (`renderer.js:92-118`). The stroke therefore thickens or thins at commit.
- Commit repaints the active page twice in the same tick — once from
  `_commitAdd` (`engine.js:2503`) and once from the `renderAll()` at the end of
  `_onPointerUp` (`engine.js:1406`).

Everything that is not a freehand drag repaints the whole page overlay per
pointer event. There is no dirty-rectangle repaint and no tile splitting;
`PHASE3.md` §10 item 3 names tile canvases as the next performance step.

### 3.3 Paint order inside one page

`sortForRender` (`model.js:654-670`) produces the list in this order:

1. Layer band, by `layerState[layerId].order` when finite, else by the static
   rank of `LAYER_ORDER = ['ink','shape','connector','note','text','ai']`
   (`model.js:34`, `model.js:655-660`). The PDF page is not in this list; it is
   the base the overlay sits on.
2. `zIndex` ascending (`model.js:668`).
3. Insertion index, so a stable result for equal `zIndex` (`model.js:668`).

### 3.4 The resident-page window

No page keeps a bitmap unless it is near the viewport. `engine.align()`
(`engine.js:218-252`):

1. Reads every page's `getBoundingClientRect()` first, then uses the boxes —
   one layout pass, no read/write interleaving (`engine.js:229-237`).
2. Keeps page `i` when `box.bottom >= -0.5 * viewportH` and
   `box.top <= 1.5 * viewportH` (`engine.js:236`).
3. Releases every other page by setting its canvas to 1×1
   (`_releaseOverlay`, `engine.js:255-263`), which frees the backing store while
   leaving the element in place.
4. Sizes and paints the kept set (`engine.js:248-251`).

`renderPage` refuses to paint a page whose canvas is still 1×1 and which is
outside `resident` (`engine.js:286-293`), so a stray invalidate cannot resurrect
a thousand bitmaps. `visiblePages()` (`engine.js:265-270`) exposes the live set
for diagnostics.

`renderAll()` (`engine.js:325-333`) iterates only the resident set, then syncs
the two DOM projections (sticky notes, handwriting).

`align()` is called after zoom (`viewer.js:116`), full-screen change
(`viewer.js:558-559`), window resize (`viewer.js:537`), pane
flip and pane state change (`viewer.js:192`, `viewer.js:197`), pane focus, and
twice on `requestAnimationFrame` after a document attaches
(`annotate.js:285-287`). Pane state is emitted on page change, not on every
scroll frame (`pane.js:517-521`), so continuous sub-page scrolling does not
re-run `align()`; the art does not need it, because the overlay scrolls with the
page element.

## 4. The `dragState` machine

One field, `this.dragState` (`engine.js:64`), drives every gesture. Legal values
are the ten in that comment; `null` means idle.

| State | Entered at | Driven by | Exits to `null` at |
|---|---|---|---|
| `erasing` | `engine.js:1024` | nothing — no move branch exists | `engine.js:1402` |
| `drawing` | `engine.js:1063` | `_onPointerMove` freehand branch → `_drawLiveFreehand` | `engine.js:1402` |
| `creating_shape` | `engine.js:1080` | builds `shapePreview` from `transformOrigin` | `engine.js:1402` |
| `creating_arrow` | `engine.js:1089` | builds `shapePreview`, computes the curved control point | `engine.js:1402` |
| `creating_connector` | `engine.js:1098` | `findClosestAnchor` on both ends, 0.05 threshold | `engine.js:1402` |
| `moving` | `engine.js:1492` | `translateObjectGeometry` per selected object | `engine.js:1402` |
| `resizing` | `engine.js:1441` | `_handleResizeMove`, `activeHandle` set here | `engine.js:1402` |
| `rotating` | `engine.js:1438` | writes `obj.rotation` on the first selected object | `engine.js:1402` |
| `editing_curve` | `engine.js:1439` | writes `data.controlPoint` | `engine.js:1402` |
| `marquee` | `engine.js:1486` | grows `this.marquee`, painted by `renderPage` | `engine.js:1402` |

Transitions in:

- `_onPointerDown` (`engine.js:996-1123`) dispatches on `this.tool`. It returns
  early unless `this.active` is true (`engine.js:997`), on a non-primary button
  (`engine.js:1003`), and on touch after a pen has been seen
  (`engine.js:1006-1007`).
- `_handleSelectPointerDown` (`engine.js:1422-1488`) owns the five select-mode
  states. Order of precedence: transform handles first
  (`_hitTestHandles`, `engine.js:1522-1574`), then an already-selected object,
  then the topmost hit object back-to-front, then an empty-space marquee.
- `_beginMove` (`engine.js:1490-1501`) records `transformOrigin.before`, a deep
  copy of every selected object, which is the undo snapshot.

Transitions out:

- `_onPointerUp` (`engine.js:1344-1407`) commits by state: freehand builds the
  record from `computeBoundsFromPoints` and calls `_commitAdd`
  (`engine.js:1356-1384`); the three `creating_*` states commit the preview only
  if it grew past 0.004 in a dimension (`engine.js:1387-1395`); `marquee`
  finalizes the selection (`engine.js:1396-1398`); the four transform states
  call `_finalizeTransform` (`engine.js:1399-1401`), which pushes one history
  entry and only if a field actually changed (`engine.js:1675-1698`).
- `_onPointerCancel` (`engine.js:1409-1416`) drops every in-flight field and
  repaints; it commits nothing.
- `setActive(false)` clears `dragState` and every in-flight field
  (`engine.js:445-460`).

`erasing` is the one state with no move handling: `_onPointerMove` has no branch
for it (`engine.js:1126-1341`), so the eraser removes at most one object per
press and a drag erases nothing further.

## 5. Persistence

### 5.1 Call path

```
engine mutation
   → this._markDirty()                         engine.js:2720
   → options.onDirty(paneIndex)                annotate.js:37
   → markDirty(paneIndex)                      annotate.js:137-148
        dirty = true, TabManager.markUnsaved(true)
        clearTimeout(saveTimer)
        saveTimer = setTimeout(flush, 450)     annotate.js:20, 144-147
   → flushPane(paneIndex)                      annotate.js:150-175
   → enqueueSave(bookId, envelope)             annotate.js:115-126
   → window.flipbook.annotations.save(...)     preload.js:660
   → ipcMain 'annotations:save'                main/ipc.js:1821-1826
   → saveAnnotations(bookId, payload, booksDir) main/annotations.js:211
        writeJsonAtomic(<id>.annotations.json)
        persistLayerState(...) → <id>.layers.json
```

### 5.2 Debounce and the per-book queue

`SAVE_DEBOUNCE_MS = 450` (`annotate.js:20`). `PHASE3.md` §6 says 700 ms for both
sidecars; the code is 450 ms and there is a single timer, not one per sidecar.
The code is the operative number.

`enqueueSave` keeps `saveQueues: Map<bookId, Promise>` and chains each write
behind the previous one for the same book, swallowing the predecessor's
rejection so one failed write cannot wedge the queue (`annotate.js:115-126`).
Two panes on two different books write in parallel; two panes on one book
serialize.

On failure the record is marked dirty again, the tab is marked unsaved, a toast
is shown, and the error is logged (`annotate.js:166-174`). Nothing is silently
dropped.

### 5.3 Flush on teardown

`pagehide` and `beforeunload` both call `flushNow` (`annotate.js:527-543`),
which cancels each pending timer and fires the IPC call without awaiting it —
an unload cannot await a round-trip, but firing it beats losing a stroke made
inside the debounce window. It sets `dirty = false` optimistically and catches
throws, because nothing further can be done during teardown.

`Annotations.close()`, `closePane()` and `exit()` await `flushAll()` instead
(`annotate.js:177-182`, `annotate.js:495-505`).

### 5.4 On-disk files

`main/annotations.js` writes two files per book in the books directory, both
atomically (`main/annotations.js:77-115`):

| File | Shape | Written by |
|---|---|---|
| `<id>.annotations.json` | Bare array of annotation records, `JSON.stringify(…, null, 2)` | `saveAnnotations`, `main/annotations.js:211-216` |
| `<id>.layers.json` | `{ "version": 1, "order": [...], "layers": { … } }` | `persistLayerState`, `main/annotations.js:238-251` |

Atomic write sequence: unique temp name `"<file>.tmp.<pid>-<n>"`
(`main/annotations.js:45-49`), `open`/`write`/`fsync`, rename the existing
primary to `.bak`, rename the temp over the primary, `fsync` the directory
(`main/annotations.js:77-115`). A throw unlinks the temp, so a crash cannot leave
a readable partial document.

Read path (`readJsonWithRecovery`, `main/annotations.js:120-145`): primary, then
`.bak`; a file above 32 MiB is skipped without being read
(`main/annotations.js:39`); a corrupt file is left on disk unchanged and the
backup gets its turn.

`writeQueues` in the main process (`main/annotations.js:155-171`) serializes
writes per resolved path, so two renderer flushes for one book cannot interleave
their renames.

Book ids become file names and are reduced to `[A-Za-z0-9._-]`, trimmed to 128
characters, with leading dots stripped; an empty or dot-only token throws
(`main/annotations.js:183-191`).

### 5.5 What is not restored

The renderer loads annotations only: `annotations:load` returns the array
(`main/ipc.js:1820`), `annotate.js` unwraps it, and `applyLayers` is called with
whatever `layers` key the payload had — always `null` for an array
(`annotate.js:183-202`, `annotate.js:281-285`). Nothing in the renderer calls
`window.flipbook.annotations.loadLayers`; only `tools/cap-check.js:253` does.
Layer visibility, lock and order are written on every save and never read back.
`<id>.layers.json` is a durable record with no consumer on the load path.

## 6. The public surfaces

| Surface | Where | Notes |
|---|---|---|
| `window.Annotations` | `annotate.js:243` | lifecycle, tools, object ops, handwriting, persistence |
| `window.AnnotationModel` | `model.js:1412` | pure functions; the only thing tests need |
| `window.AnnotationRenderer` | `renderer.js:824` | paint functions, exported for tests and export |
| `window.AnnotationEngine` | `engine.js:2772` | constructor |
| `window.CapToolbar` | `toolbar.js:962` | constructor |

`Annotations` exposes no method that writes an annotation record itself. The
mutation paths are `engine.*` methods, each of which ends in `_markDirty()` and
a history entry.

## 7. What a future phase must not break

CONTRACT.md section 8 cannot be read (see §0). This list is the equivalent,
built from the invariants the current code actually enforces and from the
limitations `PHASE3.md` §10 already documents as deliberate.

1. **Stored geometry stays normalized.** Any new field that carries a position
   or a size is a fraction of the page box in `[0,1]`, never a pixel value and
   never a device-pixel value. Enforced by `toPagePos` (`model.js:487`) being the
   only ingress and `sizeOverlay` (`engine.js:272`) being the only place `DPR`
   is applied.
2. **`model.js` stays DOM-free.** It loads under plain Node and dual-exports
   (`model.js:1412-1490`). Adding a `document` or `canvas` reference there
   breaks every test in `test/annotate-*.test.js` and the PDF exporter.
3. **The painter stays stateless.** `renderPageAnnotations` reads the list it is
   given and writes pixels; it does not sort, cache, or mutate
   (`renderer.js:754-839`). Layer order and visibility decisions belong to
   `sortForRender` (`model.js:654`) so paint order survives a reload.
4. **The PDF page is never a layer and never modified.** `LAYER_ORDER` contains
   only annotation layers (`model.js:34`); annotations are stored beside the
   book, never inside it. The flattening path writes a *copy*
   (`main/ipc.js:1867-1892`).
5. **One engine per pane.** Adding a module-global annotation array, selection,
   or layer state re-introduces cross-document bleed that split view is built to
   prevent (`annotate.js:23-25`, `viewer.js:363-367`).
6. **The engine only listens while armed.** `_onPointerDown` returns unless
   `this.active` (`engine.js:997`) and `_handleKeyDown` returns unless
   `this.active` (`engine.js:2644-2647`). Removing those guards breaks page
   turning and steals application shortcuts.
7. **Every mutation goes through one commit path.** `_commitAdd`
   (`engine.js:2481`), `_commitPatch` (`engine.js:842`),
   `_pushSnapshotHistory` (`engine.js:855`), and the colour/width/opacity
   setters. A direct `annotations.push` skips history, the dirty flag and the
   page repaint.
8. **Off-screen pages keep no bitmap.** `align()` and `_releaseOverlay`
   (`engine.js:218-263`) are the only thing standing between a 1 000-page book
   and a 1 000-canvas memory profile.
9. **Writes stay atomic and serialized per book.** The temp-file-plus-rename
   protocol and the `.bak` fallback (`main/annotations.js:77-145`) are the
   recovery path for an unexpected termination; the per-book promise chain
   (`annotate.js:115-126`) is what keeps two panes from interleaving renames.
10. **`normalizeAnnotation` accepts anything.** A bare array, a legacy
    `highlight` with `data.rects`, a freehand with no bounding box, a record
    missing `type` — all load (`model.js:867-969`). A stricter loader would make
    old sidecars unreadable.
11. **The `data` object is per type and additive.** New keys must be ignorable by
    an older build; nothing may depend on a key that a previous version would
    have dropped.
12. **Debounce and flush stay in place.** Removing `markDirty`'s timer or the
    `pagehide` handler (`annotate.js:137`, `annotate.js:527-543`) turns every
    pointer move into an IPC write.
