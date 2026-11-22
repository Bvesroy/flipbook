# Journals

A journal is a **document type in Flipbook**, not a second application. It opens
in a tab, turns with the same page-flip engine a PDF uses, appears in split view
beside a PDF, is navigated by the same contents/thumbnail panel, is searched by
the same find bar, keeps its position in the same workspace file, and is backed
up by the same archive. The renderer learns nothing about journals below the
document-source boundary.

This document is the audit that produced that shape, the reuse map that keeps it
honest, and the limits that are still real.

---

## 1. What the existing code already provided

The audit began with the reader's own seams, because the cheapest integration is
the one the code was already shaped for.

| Existing surface | Where | Why it decided the design |
| --- | --- | --- |
| Document source contract | `renderer/tabs/document-pane.js` | The pane consumes exactly five members: `numPages`, `getPage(n)`, `page.getViewport({scale})`, `page.render({canvasContext, viewport})`, `page.getTextContent()`. Anything that answers those is a document to the reader. |
| Document registry | `renderer/tabs/document-registry.js` | One parsed document per book, reference counted, parsed through a bounded queue. A journal joins this map under a `journal:<id>` key; refcount, queue and disposal are unchanged. |
| Tab model + strip | `renderer/tabs/tab-model.js`, `tab-bar.js`, `tab-manager.js` | Tabs are pure data keyed by `bookId: string`, with icon, colour, group, view state and status. A journal id is a string, so grouping, renaming, colouring, splitting and restoring work without modification. |
| Page-flip engine | `renderer/tabs/document-pane.js` (`St.PageFlip`) | Book/single/double/scroll/grid modes, spine shadow, zoom, scroll and page-turn timing all live here. Journals never get a second page-turner. |
| Presentation surfaces | `renderer/journal/view-modes.js` | Scroll and grid are *not* page turns, so they paint on a second surface beside the flip book, through the pane's own `paintPageInto`. The surface never asks what kind of document it is showing. |
| Navigation panel | `renderer/journal/nav.js` | Contents, page thumbnails and recents in one panel, document-kind agnostic. A PDF gets the same panel; its contents appear as soon as one exists. |
| Session file | `main/session.js`, `workspace.json` | One atomic workspace file, one tab restore path. Journal tabs restore exactly like book tabs because a tab is a tab. |
| Annotations | `renderer/annotate.js`, `renderer/annotate/*`, `main/annotations.js` | Per-pane engines keyed by book id, stored as sidecars. Ink over a journal page uses this unchanged; it records *marks on a page*, not pixels. |
| Highlight / text layer | `renderer/highlight/*`, `renderer/text-layer.js` | Both read `getTextContent()`. Because the journal adapter returns a pdf.js-shaped item list, selection and highlighting work on journals with no new code. |
| Search, bookmarks, notes, progress | `main/store.js`, `main/ipc.js`, `renderer/viewer.js` | Bookmarks, notes, reading progress and history are keyed by book id, so a journal's marks live in the same tables as a PDF's. |
| Backup / restore | `main/backup-service.js` | One archive format, one manifest, one checksum list. Journals are added as documents. |
| Theme, type, motion tokens | `renderer/tokens.css`, `renderer/journal/journal.css` | The section uses the application's vocabulary rather than a palette of its own. |

**The decisive finding**: the pane's document contract is five members wide.
Journal support is therefore *a second document source*, not a second reader.

---

## 2. What is journal-specific, and where it lives

Only three things had no existing home. Each one is additive.

### 2.1 The document schema — `main/journal/schema.js`

The single definition of what a journal is, mirrored by the renderer's
`renderer/journal/model.js`. Page geometry is **normalised 0..1** against the
page box, so one page is valid at every zoom, thumbnail size and print
resolution; page size comes from `format` (A4/A5/Letter/Square/Wide, in points,
the same units pdf.js uses).

A page carries:

- `background` (+ its own `paper` copy, so a kraft cover sits inside a ruled
  journal);
- `text` — blocks with a style (`title`, `subtitle`, `heading`, `body`, `list`,
  `quote`, `caption`, `date`), an optional explicit box, and alignment;
- `strokes` — normalised point lists with tool (`pen`, `pencil`, `marker`,
  `brush`), colour, width and opacity;
- `stickers`/decorations — stamp, sticker, washi tape, divider, header, footer,
  page numbers, margin rule;
- `direction` — reading direction, additive, defaulting to `ltr`.

Every number is clamped and unknown fields are dropped: a journal is user data
that outlives a release, so a corrupt file degrades to a usable document instead
of throwing.

### 2.2 Storage — `main/journal/store.js`

One JSON file per journal under `<userData>/journals/<id>.json` plus an index the
list view reads without opening every document. Writes are atomic (temp file +
rename), so a crash mid-save leaves the previous version intact; a save must not
block on a database lock held by the library indexer, and "export this journal"
is a file copy. The index is repaired from the directory on read, so a journal
copied in from another machine appears without a migration.

Bookmarks, contents and recents live in the document; `addRecentPage` writes only
the index entry on a page turn, because rewriting a whole journal for a
navigation event would be a stall proportional to its size.

### 2.3 The adapter — `renderer/journal/document.js`, `page-renderer.js`

`document.js` presents a journal through the pdf.js document surface, including
the bottom-left page space, `viewport.transform`, and text items with
`transform`/`width`/`height`/`fontName`. That is what makes text-layer alignment
and highlight geometry identical for journals and PDFs.

`page-renderer.js` is the painter: paper, grain, ruling, margin, ink, text,
stickers, furniture, bound-edge shadow — in the order a printed page is made.
It is a painter, not a reader: no window, no state, no timers, so the same call
produces the reader's page, a thumbnail and a grid cell.

`model.js` is the shared vocabulary: paper presets, text styles, view modes,
flip timing, spread pairing, contents, page labels.

### 2.4 Presentation: per tab, and remembered per document

A journal presents itself in five ways — `book` (two pages, turning), `single`
(one page, turning), `double`, `scroll` and `grid` — and turns at five speeds.
None of that is journal-only machinery:

- the mode and speed are fields on the **tab's view state**, so two open journals
  can be in different modes, and a PDF in the same window is unaffected;
- `viewer.js` writes them back to the journal document (`viewMode`, `flipSpeed`)
  the moment they change, so closing the tab, quitting and reopening restores
  both, and `tab-manager.js` seeds a fresh tab from the document when it has no
  explicit view to apply;
- changing either rebuilds the page-flip instance, because page-flip reads
  `flippingTime`, `showCover` and portrait layout at construction. Rebuilding is
  the honest way to change a setting it will not re-read.

The navigation panel (`⌘⇧O`, or the list button in the reader's action row) is
the second half of that: Contents, Pages and Recent, one panel, the same panel a
PDF gets. Journals gain contents by deriving them from `title`/`heading` blocks,
which is why an unpaginated notebook still has a table of contents.

---

## 3. Reuse map: the ten required capabilities

| Required | Reused component | Journal-specific code |
| --- | --- | --- |
| Page turning, realistic flips | `DocumentPane` + `St.PageFlip` | none — the pane draws whatever the source returns |
| PDF-reader navigation patterns | `reader` chrome, `JournalNav`, find bar, page input | contents derived from headings when none is authored |
| Unlimited multi-tab workspace | `tab-model.js`, `tab-bar.js`, `tab-manager.js` | `TabManager.openJournal()` adds a tab with a `journal:` book id |
| Tab rename / group / colour | `tab-model.js` (closed icon + colour vocabularies) | default icon `note`, colour inherited/overridable |
| Split view | `viewer.js` `mountTab`, `split-model.js` | none |
| Keyboard shortcuts | `viewer.js` `onKeyDown` | none |
| Zoom / scroll / page nav | `DocumentPane` zoom, scroll and view modes | none |
| Annotation & drawing | `renderer/annotate/*` per-pane engines, sidecars | journal pages also accept baked-in strokes from the painter |
| Theme / transitions / animation | `tokens.css`, `DocumentPane` flip timing (`JournalModel.flipTime`) | paper palettes |
| Cloud storage / sync | `main/cloud/*`, storage descriptions | journal files are local documents; see limits |
| **Journal: independent document** | one file per journal | `store.js` |
| **Journal: book-like turning** | page-flip engine | page geometry in points |
| **Journal: LTR / RTL** | `direction` on the document, `JournalModel.physicalOrder`/`spreadOf` | spread mirroring, unchanged logical page numbers |
| **Journal: section switching keeps workspace** | `session.js` `workspace.json` | none |
| **Journal: multiple journals + PDFs open at once** | registry + tabs + split view | none |

Nothing above is a copy. Every entry names a file that existed before the
feature and is used as it was.

---

## 4. Data model

```
books / tabs / session            a journal appears as a document handle:
                                   { id: "journal:<journalId>", kind: "journal",
                                     direction, format, paper, pageCount, lastPage }
<userData>/journals/<id>.json     the document: pages, text, strokes, stickers,
                                   bookmarks, toc, recents, lastPage, direction
<userData>/journals/index.json    list summaries (title, pageCount, paper, updatedAt)
annotations sidecars              ink and highlights, keyed by the book id
backup archive                    journals/<id>.json + manifest count
```

Two invariants:

1. **Logical page numbers never change.** A right-to-left journal mirrors which
   page sits in which slot; bookmarks, ink and last-page progress keep their
   numbers.
2. **A journal always has at least one page.** Deleting the last page empties it
   instead, because a book with no pages has no spine to open on.

---

## 5. Interfaces

### Main → renderer (`preload.js` → `window.flipbook.journal`)

`list`, `stats`, `get`, `open`, `create`, `welcome`, `update`, `updatePage`,
`rename`, `duplicate`, `remove`, `markOpened`, `recentPage`,
`bookmark.set|remove|toggle`, `search`, `toc`, `onChanged`.

`journal:open` returns the same `{ book, journal }` handle shape `books:open`
returns; that equality is the whole integration.

### Renderer

```js
JournalDocument.create(journal)   // pdf.js-shaped document
  .numPages, .getPage(n), .search(q), .toc(), .pageText(i), .kind === 'journal'

JournalModel                      // vocabulary and geometry
  paperFor, pageModel, formatOf, tocOf, pageLabel,
  physicalOrder, spreadOf, flipTime, blankPage

JournalPageRenderer.draw(ctx, { page, index, width, height })

JournalView                       // the library section
  load, paint, sheet, create, open, editor
```

---

## 6. Files

| File | Status | Role |
| --- | --- | --- |
| `main/journal/schema.js` | new | document schema, book projection, direction |
| `main/journal/store.js` | new | atomic file store + index |
| `main/journal/service.js` | new | reader-facing projection, welcome journal |
| `main/journal/ipc.js` | new | `journal:*` handlers |
| `main/journal/index.js` | new | module surface |
| `renderer/journal/model.js` | new | shared vocabulary and geometry |
| `renderer/journal/page-renderer.js` | new | page painter |
| `renderer/journal/document.js` | new | pdf.js-shaped adapter |
| `renderer/journal/view-modes.js` | new | scroll and grid surfaces |
| `renderer/journal/nav.js` | new | contents / pages / recents panel |
| `renderer/journal/view.js` | new | the Journals section + page editor || `renderer/journal/journal.css` | new | section, sheet, editor |
| `renderer/tabs/document-registry.js` | extended | `journal:` source branch |
| `renderer/tabs/tab-manager.js` | extended | `openJournal`, `reloadDocument` |
| `renderer/tabs/document-pane.js` | extended | journal fields, contents, search |
| `renderer/viewer.js` | extended | `openJournal`, journal bookmarks/notes/progress |
| `renderer/library.js`, `app.js`, `index.html` | extended | section route, sidebar item, scripts |
| `main/backup-service.js` | extended | journals in the archive |
| `main.js` | extended | File ▸ New Journal (⌘⇧J) |
| `preload.js` | extended | `window.flipbook.journal` bridge |

---

## 7. Limits, stated plainly

- **Journals are not in the library grid.** They are listed in their own section
  and open in the same tabs. They are not library rows, so library-wide filters,
  AI organisation and the knowledge graph do not index them yet. Adding them
  means projecting journals into the library query, not copying their pages into
  `books`.
- **Journals are local.** The cloud indexer walks imported files; a journal is
  not one. Backup and restore do include them.
- **RTL mirrors presentation, not the binding.** Spread order and the direction
  a spread is read in are honoured; the page-flip animation still turns pages in
  the engine's single physical direction.
- **Text editing is line-based.** The editor maps one line to one block, with
  `#`, `##`, `>` and `—` selecting title, heading, quote and caption. Rich text
  boxes, tables and inline images are not implemented.
- **Ink is drawn, not edited.** Strokes created by the painter render; drawing
  live ink on a journal page goes through the existing annotation engine, which
  stores marks in the annotation sidecar rather than in the journal file.
- **No export to PDF yet.** The painter is resolution-independent, so a print
  path is a rendering task, not a modelling one.

## 8. What the tests hold

`test/journal-model.test.js` covers the schema, the book handle, the paper
palette, spread pairing and the pdf.js adapter's viewport maths;
`test/journal-store.test.js` covers the file store, the index and its repair;
`test/journal-ui.test.js` drives a real window:

| Test | The claim it makes |
| --- | --- |
| opens as a tab and turns | a journal is a document: a tab, a page, a flip surface, and next/prev moves the page number |
| every viewing mode presents the same document | five modes, one document, no mode-specific copies |
| page-turn speed is adjustable | the speed setting reaches the engine and the tab keeps it |
| the navigation panel lists contents, pages and recents | one panel, three sections, a current-page mark |
| search finds text and jumps to the page | the typed word lands on the canvas that holds it |
| a journal and a PDF share one window | split view does not care what kind of document it is splitting |
| closing and reopening restores page and mode | presentation is remembered per document, not per session |
| the shelf lists journals and opens one | section → card → tab, with the first page painted on the card |
| text typed in the editor is what the page then reads | `#`, `##`, `>` and `—` markers round-trip into stored block styles |
