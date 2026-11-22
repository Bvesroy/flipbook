# Sticky notes (Phase 2)

Sticky notes are annotations, not a parallel note system. A note is a
`type: 'sticky'` record in the document's existing annotation array, persisted
through the same sidecar file and IPC channel as ink, shapes, arrows and
connectors. The DOM card is a projection of that record; there is no second
store to drift, and collapse never creates a second annotation.

![Sticky notes on a page, with one note collapsed to a dot](../assets/sticky-notes.png)

![Sticky notes overview panel](../assets/sticky-notes-overview.png)

## Creating a note

1. Open **CAP** in the reader toolbar.
2. Choose **Note** in the CAP toolbar.
3. Click anywhere on a PDF page.

The note is created at the click's normalized page position, selected, and
focuses its editor immediately. The tool hands back to **Select** so the next
click moves the note instead of spawning another. Text, geometry, colour and
flags are written to the sidecar on a debounced autosave; there is no Save
button.

## Files

| File | Responsibility |
| --- | --- |
| `renderer/annotate/model.js` | Palette, schema, clamping, migration, filtering. Pure and dual-environment. |
| `renderer/annotate/notes.js` | `StickyNotesLayer`: memoised DOM per note, editing, drag, resize, menu, collapse-to-dot, visibility, CAP controls. |
| `renderer/annotate/notes-panel.js` | `StickyNotesPanel`: document-wide overview, search, colour filter, sort, locate. |
| `renderer/annotate/notes.css` | Note cards, dot, handles, menu, panel, toolbar controls, dark paper, reduced motion. |
| `renderer/annotate/engine.js` | Owns the annotation array; creates/destroys the layer; `updateStickyNote`, history, visibility. |
| `renderer/annotate.js` | Per-pane engines, sidecar envelope, save queue. |
| `test/sticky-notes.test.js` | Model, migration, persistence, coordinate and palette tests (node). |
| `test/sticky-notes-ui.test.js` | Live Electron interaction, restart, visibility, panel, zoom, 200-note performance. |

`index.html` loads `notes.js` and `notes-panel.js` after `toolbar.js`;
`notes.css` loads after `app.css`. The modules also self-load both the
stylesheet and the panel script, so a missing tag degrades to a lazy load
rather than a dead feature.

## Data model

A note is an annotation with the Phase 1 joint schema plus two view flags:

```json
{
  "id": "sn_mwmvzdm2_en48o6",
  "schemaVersion": 2,
  "documentId": "book-9",
  "page": 12,
  "type": "sticky",
  "x": 0.31, "y": 0.44,
  "width": 0.28, "height": 0.21,
  "color": "#e8e3f4",
  "opacity": 1,
  "toolType": "sticky",
  "layerId": "note",
  "locked": false,
  "collapsed": true,
  "hidden": false,
  "visible": true,
  "zIndex": 4,
  "createdAt": 1795052294285,
  "updatedAt": 1795052294992,
  "data": { "text": "persist me", "fontSize": 12.5, "paletteId": "lavender" }
}
```

- **Document identity** is `documentId`, the same book id used by every other
  annotation.
- **Page attachment** is the integer `page`, one-based.
- **Position** is normalized `x/y` with `width/height`, all `[0, 1]` of the page
  box. The same coordinate system as Phase 1, so zoom, scrolling, window
  resize and split view need no note-specific maths.
- **Collapse** is `collapsed` only. Geometry, text and colour are untouched, so
  expansion restores them exactly and cannot duplicate a note.
- **Visibility** is `hidden` (individual) and the engine's `notesVisible`
  (all notes) / `annotationsVisible` (master). Hiding never deletes or moves.
- **Lock** is the shared `locked` flag; it blocks drag and resize, not text.
- **Timestamps** are `createdAt` and `updatedAt` (epoch ms); `updatedAt` drives
  "last modified" in the overview.

### Palette

Eight paper tones, defined once in `model.NOTE_COLORS`:

| id | label | value |
| --- | --- | --- |
| cream | Warm Cream | `#faf3e3` |
| beige | Soft Beige | `#f1e7d9` |
| lavender | Muted Lavender | `#e8e3f4` |
| blue | Pale Blue | `#e1ecf7` |
| sage | Sage Green | `#e4ede1` |
| rose | Dusty Rose | `#f5e3e3` |
| peach | Light Peach | `#fae7da` |
| grey | Soft Grey | `#ebebed` |

The test suite enforces sRGB chroma `<= 0.2` and lightness `>= 0.84` for every
entry, so a neon colour cannot be added without failing the build. Any colour
outside the palette (including the Phase 1 sticky yellow and the ink palette's
royal blue) is projected back onto a paper tone when a note renders.

### Migration

Phase 1 wrote sticky annotations as 0.05 × 0.04 pins with `data.text`.
`normalizeAnnotation` lifts those to at least 0.1 × 0.07, keeps the text, maps
the colour into the paper palette, and is idempotent. No sidecar rewrite step
is required; the migration happens on load and is saved by the next edit.

## Persistence

Writes go through the existing `annotations:save` IPC to
`<userData>/books/<bookId>.annotations.json`, queued per document and written
atomically (`tmp` + rename) by `main/annotations.js`. The current reader saves
an envelope:

```json
{ "schemaVersion": 2, "documentId": "book-9", "annotations": [...], "layers": {...} }
```

Note behaviour:

- Text input is debounced at **400 ms**; one focus session produces one undo
  entry (text snapshots are taken on focus and pushed on blur).
- Geometry commits once at the end of a drag/resize, not per pointer move.
- Colour, collapse, lock, hide, duplicate and delete commit immediately.
- The document save is debounced again by the reader; there is no per-keystroke
  disk write.
- `Annotations.close()` flushes pending edits before detaching.

On reopen, notes are restored from the same file, including `collapsed`,
`hidden`, `locked`, colour, text and byte-identical geometry. The UI test
asserts equality of `x/y/width/height` after a real detach/reopen.

## Collapse into dot

The signature interaction is implemented as two faces of one element:

- `.sn` is positioned by the note's stored percentages.
- `.sn__card` is the full card.
- `.sn__dot` is an 18 px circle at the wrapper's centre, in the same colour.

`collapsed` toggles `is-collapsed` on the wrapper. The card scales to `0.035`
and fades out; the dot scales in and becomes the only pointer target
(`pointer-events: auto`). No node is removed and no annotation is created, so:

- the note id never changes;
- the text, colour and geometry never change;
- expanding is exact by construction;
- the dot remains at the note's page position (its centre).

The birth animation uses `animation-fill-mode: backwards`, never `both`: a
forward fill pins the card's transform at `scale(1)` after the animation ends
and beats the collapse rule in the cascade. The UI test checks the card's
computed `transform` and `opacity`, not only the class, so this regression is
covered.

## Interactions

| Action | How |
| --- | --- |
| Edit text | Click the note; textarea is focused. Escape or ⌘/Ctrl+Enter commits and blurs. |
| Move | Drag the note header. Clamped to the page. Locked notes do not move. |
| Resize | Select a note, use any of eight handles. Minimum readable size is enforced in page-relative pixels. |
| Change colour | `···` menu → eight swatches. |
| Duplicate | `···` menu (or ⌘D with the note selected). New id, offset, expanded, unlocked. |
| Delete | `···` menu (or ⌫). Undoable. |
| Lock position | `···` menu. Text stays editable. |
| Collapse / expand | `···` menu, or click the dot to expand. |
| Hide | `···` → Hide note; restore from the overview panel's per-row eye or "Show all". |

The action menu is a fixed-position portal on `document.body`, so it is never
clipped by the page's `overflow: hidden`, and it closes on outside pointerdown,
Escape, scroll or resize. It does not steal the note's typing focus until an
item is chosen.

## Visibility model

- **Individual**: `note.hidden` — row eye in the panel, menu → Hide note.
- **All notes**: `engine.notesVisible` — CAP control and panel header eye.
- **All annotations**: `engine.annotationsVisible` — CAP control; hides every
  overlay canvas and sticky layer.
- **Per-layer**: Phase 3's layer registry sets `layerState.note.visible`; the
  notes layer re-syncs after layer changes.

All four are presentation flags. None mutates text, geometry or timestamps,
and all reset by toggling back. Hidden notes remain in the overview with a
"Hidden" chip and can be located from it.

## Overview panel

`···`-free and compact, opened from **Notes** in the CAP toolbar. It shows
every note in the current document:

- text preview (two lines), page number, colour dot, relative modified time
  and chips for Collapsed / Hidden / Locked;
- live search over note text (case-insensitive, 120 ms debounce);
- colour filter chips for the eight tones plus All;
- sort by page position or last modified;
- click a row to navigate to the page, expand the note if collapsed, scroll it
  into view and flash it;
- per-row eye to hide/show that note, header eye for all notes, footer
  Show all / Hide all.

The panel listens to the engine's note-change notification (chained, not
replaced) so toolbar toggles and edits elsewhere stay in sync. It rebuilds only
the list, never the header or controls, and the list is capped to the visible
query result.

## Animation

| Moment | Treatment |
| --- | --- |
| Create | Card scales `0.92 → 1`, opacity `0 → 1`, 180 ms ease-out. |
| Hover | Shadow lift only; no movement. |
| Selected | 2 px accent ring plus resize handles fading in. |
| Drag/resize | Elevation increases, transitions disabled for 1:1 tracking. |
| Collapse | Card scale + fade out, dot scale + fade in, 220–240 ms. |
| Expand | Reverse of the above. |
| Locate | One 900 ms ring pulse. |
| Panel | 160 ms fade/scale-in; note menu 120 ms. |

All transforms/opacity (compositor-friendly); no layout animation. Under
`prefers-reduced-motion: reduce` every duration is `0 ms` and keyframes are
disabled, in both CSS and JS `scrollIntoView` behaviour.

## Performance

- Each note keeps one memoised element and one state record; `sync()` diffs by
  id and writes only fields that changed. A colour edit does not rebuild the
  other 199 notes.
- `sync()` indexes notes by page once (`O(notes + pages)`) instead of filtering
  the whole list per page, and honours an optional page list for virtualised
  callers.
- Text writes are debounced at 400 ms; disk saves are debounced again.
- Drag/resize writes style directly during the gesture and touches the model
  and history once at the end.
- Measured in the live Electron test (200 notes on one page):
  - programmatic creation + 200 style/text updates: **~0.87–0.98 s** total;
  - full `sync()` resync afterwards: **0.3–0.5 ms**;
  - DOM nodes: **200 notes, 200 cards, 200 dots**, and a single-note update
    reuses the same node (`sameNode === true`).

## Integration

- **Storage**: the Phase 1 annotation sidecar envelope, via the same IPC. No
  note-specific file, table or document id.
- **Coordinates**: `AnnotationModel.toPagePos` / `toScreenPos`, same normalized
  space as ink and shapes.
- **Rendering**: notes are DOM (real text, crisp at any zoom); ink/shapes stay
  on the canvas. Both are projections of the same array.
- **History**: sticky mutations call `engine.updateStickyNote` /
  `engine.pushNoteHistory`, so Phase 3's undo stack covers create, text, move,
  resize, colour, collapse, lock, hide, duplicate and delete.
- **Split view**: `annotate.js` creates one engine per pane. Each engine owns
  its own `StickyNotesLayer` and overview panel. The single CAP toolbar is
  shared: the notes controls always resolve the focused pane's engine at click
  time, and only one control set is injected.
- **Layer manager**: notes live on the `note` layer (`layerId: 'note'`);
  Phase 3's visibility/lock hooks call `renderStickies()` and the layer syncs.

## Validation

```
npm test                                  # node suites, includes sticky-notes.test.js
npm run test:sticky                       # live Electron, test/sticky-notes-ui.test.js
npm run test:electron                     # existing reader UI suites
```

Results on this tree:

- `test/sticky-notes.test.js`: **13/13 pass** (schema, palette chroma, collapse
  invariance and exact restore, hide invariance, clamping, duplicate isolation,
  search/filter/sort, legacy migration, sidecar round-trip, zoom invariance,
  per-page attachment, module surface, relative time).
- `test/sticky-notes-ui.test.js`: **14/14 subtests pass** in the real renderer:
  click-to-create at the click point with focus in the editor; debounced typing
  and blur commit; colour menu; collapse → dot → expand with identical id,
  geometry, text and colour and no second note; drag; resize/lock; individual
  hide/restore; global notes and master visibility; a note on a second page;
  overview listing/search/filter/sort/locate/expand/flash; save → detach →
  reopen persistence with byte-identical geometry and collapsed state; zoom and
  page reflow invariance; document switching; 200-note performance and DOM
  reuse.
- `npm test` full suite: **767 pass, 2 fail** at the time of writing; both
  failures are in Phase 3's in-flight `annotate-shortcuts.test.js` and
  `annotate-history.test.js`, not in annotation or sticky-note coverage. The
  failures were reported to the Phase 3 owner with the assertion detail.

The two screenshots above were captured from the live renderer with the real
preload/IPC and a synthetic page: five notes in four palette colours, one
collapsed to a blue dot, the CAP toolbar open, and the overview panel listing
all five.
