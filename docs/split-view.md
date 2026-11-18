# Split view and document comparison

One window, two (or more) documents, each with its own page, zoom, search and
annotations. This document describes how the surface works and where its claims
stop.

## What it is

The workspace is a full-window surface above the reader. It has its own tab
strip and a grid of panels. Each **document** owns exactly one pane engine
(`renderer/pane.js`); panels are slots that a pane is mounted into. That single
decision is what makes the state rules mechanical rather than defensive:

- moving a tab between panels moves the pane's DOM node, so page, zoom, scroll,
  search query and loaded annotations cannot reset — nothing is torn down;
- a document can never render twice, because there is one pane per tab;
- closing a panel hides the slot but keeps the tab and its pane alive, so
  "leave split view without losing either document" is a layout change.

Two documents is what the UI ships. The layout model is pane-count agnostic
(`MAX_PANES = 4`) so three- and four-panel layouts are a matter of controls, not
a second code path.

## Opening it

| Entry point | How |
| --- | --- |
| Reader toolbar | the `▥` button next to the reading controls |
| Keyboard | `⌘⇧\` in the reader, or in the workspace to toggle split view |
| Tab context menu | right-click any workspace tab |
| Drag | drag a tab onto a panel to move it, or onto a window edge to open a new panel |
| Empty panel | **Open the other panel…**, or **+** on the tab strip |

`Esc` closes the workspace and returns to the reader on the page it was on.

## Layouts

Vertical (left/right) and horizontal (top/bottom), with a draggable divider.
Presets: 50/50, 60/40, 40/60, 70/30, 30/70, plus custom ratios from dragging.
Panels can be swapped (`⌘⇧X`), maximized and restored (`⌘⇧M`), closed, or
replaced with another document. Sizes are stored as fractions that always sum
to one, no panel is allowed below a readable floor (12% of the window), and
restore from maximize is lossless.

## Scroll synchronisation

Four modes, switchable at any time and effective immediately:

- **Independent** — the panels never talk.
- **Synchronized** — the same *page number*. Honest for two revisions of one
  document; misleading when the documents are different lengths, which the
  comparison panel says in words.
- **Proportional** — the same *fraction of the document*: page 1 is the start,
  the last page is the end. Two documents of different lengths stay aligned by
  position rather than by page number.
- **Manual** — pin a fraction (`⌘⇧P`) and both panels hold it.

Sync is symmetric: whichever panel you scroll is the driver for that gesture,
so a reader can correct either side. A short suppression window stops the
panels chasing each other's rounding.

## Comparison panel

`Compare` opens a drawer with:

- **Metadata** — title, author, format, page count, file size, publication date
  and publisher, each marked *same*, *differs* or *missing*.
- **Length and position** — page counts and a progress bar per document.
- **Selected text** — whatever is selected in either panel, with *Copy with
  citation* (passage, title, page) and *Save as note*.
- **Search both** — one query, results attributed to document and page,
  clickable to jump.
- **Shared phrases** — verbatim word sequences (5–9 words) found on a page of
  both documents, longest first.
- **Changed paragraphs** — paragraphs present on one side and not the other.

### What the comparison does not claim

Everything is computed from **extracted text**. A PDF can carry text in any
order, or none at all. So:

- a scanned document has no extractable text, and the panel says so instead of
  reporting that the documents are identical;
- reflowing a paragraph can make it look changed; text inside images is never
  read;
- a phrase that wraps a page break is not reported — a false negative, never a
  false claim;
- nothing claims a *semantic* change. The report lists shared phrases and
  one-sided paragraphs, which is what the extraction supports.

Those caveats travel inside the report (`report.caveats`) and are printed in the
drawer, so a surface cannot display a result without them.

## Notes

The notes drawer writes real notes to the document's own note store, keeping the
citation line (`— Title, p. N`). Passages can be dragged from a panel into the
composer. Cross-document references (document A page N ↔ document B page M) are
kept per workspace and are one click from reopening both pages.

## Persistence

Layout, orientation, panel sizes, assigned documents, active panel, per-document
page, zoom, scroll fraction and search query, and sync mode are written to
`localStorage` under `flipbook.workspace.v1`, debounced. A session that ended
inside the workspace restores it on the next launch; a session that ended in the
library stays there. Unreadable or stale saved state is rejected whole rather
than half-applied, and a tab whose book no longer exists is dropped from its
panel rather than rendering an empty frame.

## Files

| File | Role |
| --- | --- |
| `renderer/split-model.js` | pure layout model: sizes, presets, document placement, sync targets, serialisation |
| `renderer/compare-core.js` | pure comparison over extracted page text |
| `renderer/pane.js` | one document surface: virtualised pages, text layer, search, annotations, selection bar |
| `renderer/workspace.js` | the shell: tabs, grid, splitters, drawers, keyboard, persistence |
| `renderer/workspace.css` | the surface, built from the app's design tokens |
| `test/workspace-model.test.js` | 34 model assertions, no window needed |
| `test/workspace-ui.test.js` | 9 live-renderer subtests over two real PDFs |
