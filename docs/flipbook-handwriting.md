# Feature 1 — Handwriting Text

A page-anchored handwriting/text annotation engine: click the page, type, and the
words appear in a real handwritten face at a size that behaves like print. The
records are ordinary Flipbook annotations, so they survive reopen, zoom, undo and
PDF export like everything else.

---

## 1. Font library

15 families, 16 faces, 2,670 KiB, shipped offline inside the app bundle. Every
family was fetched from the upstream Google Fonts repository, verified as a real
sfnt file, and had its `name` table parsed to confirm the family name that the
catalog reports — none of the metadata is hand-written.

| Family | Category | Faces | Licence |
| --- | --- | --- | --- |
| Architects Daughter | technical | 1 | OFL-1.1 |
| Caveat | natural | 1 (variable) | OFL-1.1 |
| Caveat Brush | marker | 1 | OFL-1.1 |
| Dancing Script | cursive | 1 (variable) | OFL-1.1 |
| Gloria Hallelujah | messy | 1 | OFL-1.1 |
| Gochi Hand | decorative | 1 | OFL-1.1 |
| Homemade Apple | cursive | 1 | Apache-2.0 |
| Indie Flower | messy | 1 | OFL-1.1 |
| Just Another Hand | quick | 1 | Apache-2.0 |
| Kalam | notebook | 2 (400, 700) | OFL-1.1 |
| Nothing You Could Do | natural | 1 | OFL-1.1 |
| Patrick Hand | notebook | 1 | OFL-1.1 |
| Permanent Marker | marker | 1 | Apache-2.0 |
| Reenie Beanie | quick | 1 | OFL-1.1 |
| Shadows Into Light | natural | 1 | OFL-1.1 |

Sources: `raw.githubusercontent.com/google/fonts/main/<family>/…` and
`fonts.gstatic.com` for the one family whose repository copy is not a valid TTF.
Each family's licence text sits beside its binary (`…/<slug>/OFL.txt`,
`LICENSE.txt`), and the catalog records the licence id, the file, its SHA-256 and
its byte size. Both licences permit redistribution, including inside a closed
application, provided the notice travels with the font.

The fetch tool is repeatable: `python3 tools/fetch-handwriting-fonts.py`. It
verifies the sfnt magic, repairs one upstream file whose `glyf` table ends on a
`loca` boundary (Reenie Beanie — the repair appends an empty glyph header, grows
the `glyf` entry, recomputes the table checksum and `head.checkSumAdjustment`,
and is flagged in the catalog as `repaired: true`), then regenerates
`renderer/assets/fonts/handwriting/catalog.json` and
`renderer/annotate/handwriting-fonts.js`.

Eight categories: `natural`, `cursive`, `notebook`, `marker`, `messy`, `quick`,
`technical`, `decorative`.

---

## 2. Tool and manipulation

**Creating.** `✍ Write` (`H`) is a primary tool. A click on the page drops a
box, hands the tool back to Select, and opens an inline editor with the existing
text selected. `window.flipbook.annotations.write(page, x, y)` does the same
programmatically.

**Editing.** The editor is a `textarea` overlay, not a contenteditable span: keys
go straight into the browser's text widget. Writes to the record are debounced
(380 ms) and the ornamented projection is left alone while the caret is in the
box, so typing never rebuilds spans. Leaving the box — blur **or** a click on the
page — flushes the pending text and pushes exactly one undo entry for the whole
session.

**Objects.** Drag, eight resize handles, rotate knob, context menu, and keyboard
nudging. Resize changes the box and never the type size. Every mutation flows
through `engine.updateHandwriting(id, patch)`, which clamps each field:

| Property | Range |
| --- | --- |
| `fontSize` | 4 – 240 (page-relative units) |
| `weight` | 100 – 900 |
| `lineSpacing` | 0.6 – 4 |
| `letterSpacing` | −0.2 – 0.6 em |
| `opacity` | 0 – 1 |
| `rotation` | 0 – 360, 2 decimals |
| `variation` | 0 – 1 |
| geometry | page-clamped in normalised space |

Plus align (left/centre/right/justify), colour, lock, hide, duplicate (rescattered
seed), delete, multi-line wrapping, and layer ordering on the shared `text` layer.

**Two rendering modes.**

- **Exact** — one text run per line, `ctx.letterSpacing` on the canvas, so the
  output is typographically identical to the font.
- **Natural** — per-glyph transforms derived from the record's stored seed, plus
  a per-line baseline offset and rotation, and optional ink-texture opacity
  jitter. Deterministic: the same seed always produces the same hand, so
  reopening, zooming and exporting never re-roll the appearance. The seed is
  written at creation time and preserved by `normalizeHandwriting`.

---

## 3. Font picker

A panel (`renderer/annotate/font-picker.js`) with search across family and
category, category chips, recents, favourites, a live preview of the sample text
in the highlighted face, and size / weight / line spacing / tracking / colour /
alignment / mode controls. Applying is one undo entry; cancelling restores the
snapshot taken when the panel opened. Last-used family, size, weight and mode are
persisted and inherited by the next object.

---

## 4. Storage

Handwriting is `type: 'handwriting'` on the `text` layer, stored in the existing
annotation sidecar through `window.flipbook.annotations.save` →
`annotations:save` → `main/annotations.js`. No new sidecar, no new envelope.

Geometry and typography live in normalised page space (`[0, 1]`):

```json
{
  "id": "hw_m4x1p8_ab12cd",
  "type": "handwriting",
  "page": 3,
  "x": 0.14, "y": 0.22, "width": 0.42, "height": 0.09,
  "rotation": 0,
  "color": "#1b1b1f",
  "opacity": 1,
  "data": {
    "text": "Meeting notes, Tuesday",
    "fontSlug": "caveat",
    "fontSize": 22,
    "weight": 400,
    "lineSpacing": 1.25,
    "letterSpacing": 0,
    "align": "left",
    "mode": "natural",
    "variation": 0.7,
    "inkTexture": true,
    "seed": 4187320951
  }
}
```

Font size is expressed against a 1000 pt reference page (`hwScaleForPixels`), so
one record renders identically at 60 % and 300 % zoom and in the exported PDF.

---

## 5. Rendering

**On screen** (`handwriting-layer.js` + `handwriting.css`): one DOM node per
object, positioned in normalised space, with `--hw-*` custom properties carrying
font, size, weight, line height, tracking, colour, opacity and alignment. The ink
is rebuilt only when the style key or the text actually changes; while the caret
is in a box the textarea is the live view. Faces load through `FontFace` against
`file://` URLs (offline, CSP-clean) with a cache, and a `loadingdone` listener
repaints every object so the first paint in the fallback face is replaced once
the TTF is parsed.

**On canvas** (`renderer.js` → `renderHandwriting`): same wrapping function
(`hwWrapText`) and the same baseline formula as the DOM projection, clipped to the
box, rotated about the centre; exact mode uses `ctx.letterSpacing`, natural mode
replays `hwVariation` per glyph.

**In PDF** (`main/export-pdf.js`): each face is embedded once, lazily, as a
subset TrueType via `@pdf-lib/fontkit`, keyed by slug and weight. A family that
cannot be embedded degrades to Helvetica with a warning rather than aborting the
export, and the response reports `drawn`, `embedded` and `warnings`. Natural mode
is replayed glyph by glyph with the stored seed, so the PDF matches the screen.
Export is wired end to end: File ▸ Export Annotated PDF… (`Cmd/Ctrl+Shift+A`) →
`menu:exportAnnotatedPdf` → `annotations.exportPdf` → save dialog →
`annotations:exportPdf` IPC.

---

## 6. Files

New:

```
tools/fetch-handwriting-fonts.py
renderer/assets/fonts/handwriting/catalog.json
renderer/assets/fonts/handwriting/<slug>/*.ttf + licence text   (15 families)
renderer/annotate/handwriting-fonts.js     787 lines  offline loader + settings
renderer/annotate/handwriting-layer.js     860 lines  DOM projection, drag/resize/rotate, editor
renderer/annotate/font-picker.js           609 lines  picker panel
renderer/annotate/handwriting.css          857 lines  styles, dark mode, reduced motion
main/export-pdf.js                         645 lines  PDF painters + font book
test/handwriting-model.test.js             model + catalog + determinism
test/handwriting-export.test.js            PDF embedding, hostile records
test/handwriting-ui.test.js                live Electron: tool, editing, geometry, reload, export
```

Modified:

```
renderer/annotate/model.js       handwriting record, seed/variation maths, wrapping
renderer/annotate/renderer.js    canvas painter, layer mapping
renderer/annotate/engine.js      mutation path, undo, picker session, tool dispatch
renderer/annotate/toolbar.js     ✍ Write tool, CAP subgroup
renderer/annotate/shortcuts.js   tool_handwriting → h
renderer/annotate/phase3.js      shortcut → tool mapping
renderer/annotate.js             public API: write/fonts/updateHandwriting/exportPdf
renderer/index.html              stylesheet + three scripts
renderer/app.js                  exportAnnotatedPdf menu action
main/ipc.js                      annotations:exportPdf handler + save dialog
main.js                          File menu item
preload.js                       annotations.exportPdf bridge
package.json                     @pdf-lib/fontkit, test:handwriting script
```

---

## 7. Tests

```
npm test                961 tests   940 pass   2 fail (pre-existing seams)   19 skipped
npm run test:handwriting  15 checks  15 pass
```

The two `npm test` failures are `test/integration-seams.test.js` — SQLite schema
invariants about `book_id` foreign keys and duplicate activity stores in
`main/store.js`, `main/explorer/`, `main/cloud/`, `main/ingest/`. They touch no
handwriting code and were failing before this feature.

Coverage worth naming:

- all 15 shipped families embed into a PDF with zero warnings; subset stays under
  200 KB; re-exporting identical records is byte-identical; a different seed is
  not.
- an unknown family warns once and still exports.
- a mixed batch of hostile records (wrong page, hidden, null, empty) draws
  exactly the expected count.
- 300 objects paint in under 4 s and a single text change stays under 60 ms; 25
  keystrokes cost under 400 ms because the projection is not rebuilt per key.
- the shipped TTFs load and apply under the page's CSP, checked with
  `document.fonts.check`.

Four real bugs surfaced while writing the UI test and were fixed rather than
worked around:

1. the font-load repaint cleared the wrong cache key, so wrapping kept using the
   fallback face's advances after the TTF arrived;
2. switching exact↔natural while the editor was open did not rebuild the ink;
3. a text change from outside the editor (API, undo) never repainted;
4. the editing session's undo entry was only pushed when a blur event reached the
   layer — clicking away left the edit uncommitted and the caret in the box.

---

## 8. Known limits

- Natural mode is a per-glyph transform of one static face, not a multi-glyph
  handwriting engine: repeated letters keep the face's single design, merely
  nudged. That is deliberate — it is deterministic and cheap — but it is not
  indistinguishable from a human hand.
- Two faces are variable and are used at their default instance; weight applies
  only where the family ships a real face (Kalam 400/700).
- Text is wrapped by measured advances; a very long unbreakable token will
  overflow its box rather than shrink the type.
