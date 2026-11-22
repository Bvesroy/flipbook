# CAP Phase 3 — Layers, history, navigation and scale

Phase 3 turns the annotation canvas from a drawing surface into a document
studio: every object belongs to a layer, every change lands in a bounded
operation history, every panel has a keyboard path, and two documents can be
annotated side by side without seeing each other's state.

This document is the contract for the Phase 3 modules. It describes what is on
disk, how the pieces talk to each other, what is persisted, and what the
measured limits are.

---

## 1. Architecture at a glance

```
DocumentPane (per pane) ── pageEls ─┐
                                    ▼
                         renderer/annotate.js        ← owns one engine per pane
                                    │
                    ┌───────────────┼────────────────┐
                    ▼               ▼                ▼
              AnnotationEngine  CAPPhase3.mount   sidecars (IPC)
                    │               │
      ┌─────────────┼───────────┬───┴────────┬──────────────┐
      ▼             ▼           ▼            ▼              ▼
  model.js      layers.js   layer-panel  navigator     history.js
  (objects,     (registry,   (visibility,  (index,      (operation
   geometry,     spatial      lock, order,  page map,    history)
   selection)    index,       groups)       next/prev)
                 grouping)
```

`renderer/annotate.js` creates **one engine per pane**. `CAPPhase3.mount(engine)`
binds the panels to that engine and wraps the engine's existing callbacks —
`onSelectionChange`, `onHistoryChange`, `onNotesChanged` — so the panels refresh
without the engine knowing they exist. Nothing is replaced; everything is
composed.

### Modules

| File | Global | Responsibility |
|---|---|---|
| `renderer/annotate/history.js` | `CAPHistory` | Operation-based undo/redo, transactions, coalescing |
| `renderer/annotate/layers.js` | `CAPLayers` | Layer registry, spatial index, z-order, grouping |
| `renderer/annotate/shortcuts.js` | `CAPShortcuts` | Keymap, defaults, conflict detection, capture-phase installer |
| `renderer/annotate/navigator.js` | `CAPNavigator` | Annotation index, overview panel, next/previous navigation |
| `renderer/annotate/layer-panel.js` | `CAPLayerPanel` | Layer rows, visibility/lock/order, move-selection-to-layer |
| `renderer/annotate/phase3.js` | `CAPPhase3` | Controller: mounts panels, injects toolbar buttons, installs keymap |
| `renderer/annotate/layers.css` | — | Panel, badge, shortcut-editor and reduced-motion styles |

The engine remains `renderer/annotate/engine.js` and the model remains
`renderer/annotate/model.js`; Phase 3 did not fork either.

---

## 2. Layers

Six layers, bottom to top:

```
ai  <  text  <  note  <  connector  <  shape  <  ink
```

`ink` is last because handwriting should never be buried under a rectangle the
user drew afterwards. The PDF page is **not** a layer and is never reordered:
it is the immutable base that annotations sit on. The layer panel states this in
its footer rather than offering a control that would break the premise of the
document.

Each layer has `{ visible, locked, order }`. `visible` gates hit-testing and
rendering; `locked` gates selection and mutation but keeps the object on screen.
Both are recorded in history, so hiding a layer and undoing it restores exactly
the previous state.

`renderer/annotate/model.js#sortForRender` orders by
`layerState[layerId].order` when it is finite, then by the layer's base rank,
then by `z`. This is what makes "bring to front" survive a page re-render and a
reload.

### Spatial index

`CAPLayers.SpatialIndex` buckets objects into a 12×12 grid over the page box.
Hit-testing asks for the buckets under the cursor instead of scanning every
object. Benchmarked on 5 000 objects: mean pick 0.035 ms scanning vs 0.006 ms
indexed (≈5.8×), with the index built in one pass on load.

### Grouping

`groupable()` accepts any selection of two or more objects. Groups are a
`groupId` string on each member — no wrapper object — so grouping never changes
object geometry, z-order or persistence format. `expandSelection()` promotes a
single member to the whole group when the user clicks it. Ungrouping clears the
field.

---

## 3. History

`CAPHistory.DocumentHistory` stores **operations**, not snapshots: `add`,
`remove`, `set`, `order`, `layer`, `group`. A `set` stores the previous value of
the one field it touched, which is why undoing a colour change costs bytes
rather than a copy of the page's objects.

- **Coalescing**: consecutive `set` operations on the same object and field
  within 450 ms merge, so dragging a note does not produce 300 undo steps.
- **Transactions**: `begin()`/`commit()` group a multi-object action (align,
  distribute, group, move-to-layer) into one undo step.
- **Bounded**: depth 250 for the document history; the engine's own command
  stack keeps its separate smaller depth.
- **Scoped**: each document has its own history. Switching pages does not clear
  it; switching documents does not mix them.
- **Redo invalidation**: a new operation after an undo clears the redo stack.
- **Callback**: every mutation fires `onChange({canUndo, canRedo})`, which the
  engine forwards so toolbar buttons and Ctrl+Z state agree.

Undo is measured at 0.5 ms median for a 5 000-object document (see §8).

---

## 4. Shortcuts

`CAPShortcuts` owns a keymap persisted at `localStorage['flipbook.capShortcuts']`.
Defaults:

| Action | Key |
|---|---|
| Pen / Arrow / Shape / Note / Text / Eraser / Select | `D` `A` `S` `N` `T` `E` `V` |
| Cancel / close CAP | `Esc` |
| Undo / Redo | `⌘Z` / `⌘⇧Z` |
| Hide annotations | `⌘⇧H` |
| Layers panel | `⌘⌥L` |
| Overview | `⌘⌥N` |
| Next / previous annotation | `⌥→` / `⌥←` |
| Duplicate selection | `⌘⌥D` |
| Delete selection | `Delete` / `⌫` |
| Select all | `⌘⌥A` |

`⌘D`, `⌘A`, `⌘Z` (Edit menu), `⌘F`, `⌘N`, `⌘O`, `⌘W`, `⌘1…9` and the layout
accelerators are owned by the application. The keymap has a `RESERVED` table
listing them plus `INTENTIONAL_OVERRIDES` for the few combinations CAP
deliberately takes while armed (Escape, arrow keys) with a comment explaining
each. `conflicts()` reports any binding that would shadow an app accelerator;
the default map reports zero.

The listener is capture-phase on `document`, and inert unless `isActive()`
returns true — toolbar open, pane focused, engine armed. Editable targets keep
their keys except Escape. Associations use `event.code` for punctuation and
`event.key` for letters so an Option-modified layout cannot silently rebind a
tool.

The toolbar exposes an editor (`CAPShortcuts.openEditor()`) with per-action
recording and conflict feedback; it writes through the same keymap the listener
reads, so changes apply immediately and survive restart.

---

## 5. Navigation

`CAPNavigator` builds an index of every annotation in the document on open:
type, page, geometry, colour, label. The overview panel draws a page map (one
tick per page, capped at 400), a type filter row (all, ink, shape, arrow, note,
text, AI), a search field and a windowed list of results.

The list is virtualised: 46 px rows, six rows of overscan, so a 5 000-annotation
document opens without creating 5 000 DOM nodes. `next()`/`prev()` step through
flows in document order from the current page and viewport anchor, and jump the
reader to the target page on activation.

Search matches note text, text annotations and any `data.recognizedText` the
document carries. Flipbook has no OCR engine, so handwritten ink is searchable
only when a recogniser has written that field; the panel says so instead of
pretending a stroke search works.

---

## 6. Persistence

Two sidecars per document, both written by `main/annotations.js` through the
`annotations:*` IPC channels:

| File | Contents |
|---|---|
| `<bookId>.annotations.json` | Annotation array (unchanged format) |
| `<bookId>.layers.json` | `{ version: 1, layers: { ink: {visible, locked, order}, … } }` |

Layer state is separate so hiding a layer does not rewrite several megabytes of
strokes, and so each side can be debounced on its own cadence (annotations
700 ms, layers 700 ms, both flushed on `pagehide` and before close).

Writes are atomic: unique temp file (`pid` + counter), `fsync`, rename over the
primary, fsync of the directory, and the previous content kept as `.bak`. A
crash mid-write cannot leave a half-written file; the loader prefers the
primary and falls back to `.bak`, then to an empty document. Reads validate
shape: a non-array annotation payload or an unknown layer id is ignored rather
than crashing the reader. The books directory is created on first write, so a
fresh profile does not lose the first save.

Saves are serialised per document. Two panes showing **different** documents
write independently; two panes showing the **same** document would interleave
stale arrays, so the second pane becomes read-only with a toast. Undo history
is in-memory per document and starts empty on reopen; it does not corrupt or
truncate the stored annotations.

---

## 7. Split view

`renderer/viewer.js` opens an annotation engine per pane through
`Annotations.openPane(index, bookId, pageEls)`. Each pane therefore has its own
selection, tool, layer state, history and sticky-note surface. Focusing a pane
arms only that engine; the other keeps rendering but receives no input.

`CAPPhase3.mount()` is called per engine, so each pane gets its own layer panel
and overview state. The toolbar buttons are injected once into the shared CAP
toolbar and route to the controller of the armed pane.

Vertical checks in `tools/cap-check.js` prove the isolation on a real
two-document split: an annotation added while pane 1 is focused changes only
pane 1's array, undo in pane 1 leaves pane 0 untouched, and closing the split
returns to a single engine bound to the surviving document.

---

## 8. Measured performance

Environment: macOS, Electron (Chromium) renderer, 1440×900, software compositing
off. Harness: `tools/cap-bench.js`, results in
`benchmarks/results/annotate-2026-11-19.json`. Every number below is from that
run; none is estimated.

| Scenario | Result |
|---|---|
| Attach 300-page document (virtualised) | 14–20 ms; 2 resident overlays, 2 sized canvases |
| Restore 5 000 annotations | 20–25 ms |
| Render one page, 1 000 strokes | p50 1.6 ms, p95 2.1 ms |
| Render one page, 5 000 strokes | p50 8.4 ms, p95 82 ms (path-build spikes) |
| Hit-test 5 000 objects | scan 0.035 ms mean, index 0.006 ms mean |
| 400 sticky notes | create p50 0.9 ms; 400 mounted nodes over 4 pages |
| Undo (5 000-object doc) | p50 0.5 ms; 50 redos 27 ms total |
| Serialise 5 000 annotations | 3.8 MB, stringify 12 ms, parse 8 ms |
| Save / load 5 400 annotations | 36 ms / 13 ms, 5.78 MB sidecar |
| Split view, 2 × 2 500 annotations | align both panes 4.6 ms; 2 resident overlays each |
| Freehand gesture, 120 moves | 59.9 fps median, 57.8 fps p95, 121-point stroke committed |
| Open 300-page PDF to annotation-ready | 552 ms; 2 000 annotations restored; align 0.7 ms |

Limits worth stating: a page carrying 5 000 strokes still spikes to ~82 ms on
the first paint after a change (one canvas path per stroke). That is a redraw
of an extreme page, not an interaction cost; hit-testing and undo stay under
1 ms.

---

## 9. Verification

```
# unit + integration (Electron as Node)
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test-concurrency=1 --test-force-exit --test test/*.test.js

# real renderer, real DOM, real split view
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron tools/cap-check.js

# measurements
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron tools/cap-bench.js
```

Phase 3 tests:

- `test/annotate-history.test.js` — operation shape, coalescing, transactions,
  redo invalidation, bounded depth, layer/z-order round-trips.
- `test/annotate-layers.test.js` — registry restore from engine state,
  visibility/lock, spatial index correctness, z-order, grouping.
- `test/annotate-shortcuts.test.js` — defaults, reserved collisions, parsing
  aliases, persistence, rebinding.
- `test/annotate-navigator.test.js` — index build, filters, ordered stepping.
- `test/annotate-persistence.test.js` — atomic write, `.bak` recovery, layer
  normalisation, removal of both sidecars and their backups.

`tools/cap-check.js` adds 29 assertions against the running renderer: engine
binding, virtualisation, toolbar buttons, panel contents, layer toggle +
undo, note creation and collapse, history, keymap dispatch, sidecar round-trip,
and two-document split isolation.

---

## 10. Known limitations

1. **Same document in both panes** is read-only in the second pane. Merging two
   independent edit streams on one file is out of scope; refusing the write is
   honest, silently losing one side is not.
2. **No OCR.** Ink search depends on a recogniser having written
   `recognizedText`; there is no built-in one.
3. **Very heavy pages** (5 000+ strokes) still pay ~80 ms on first paint after a
   mutation. Splitting a stroke layer into tile canvases would fix it and is the
   next performance step.
4. **Overview map** caps at 400 pages; beyond that it shows a proportional
   sample rather than one tick per page.
5. **History is per session.** Reopening a document starts a fresh undo stack;
   stored annotations are unaffected.
6. **Two history implementations coexist.** The live undo stack is the engine's
   own closure-based command stack (depth 80, deltas not snapshots);
   `CAPHistory` adds coalescing, transactions and serialisable operations and
   is fully tested, but substituting it for the engine's stack inside
   `engine.js` is still open because that file is being rewritten concurrently.
