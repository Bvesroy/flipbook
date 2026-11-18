# Tabs

Flipbook reads many documents in one window. Each document gets a tab; a tab owns
the page it is on, its zoom, its scroll position, its name and its colour. The
window is not a document viewer with a list beside it — the window is a workspace
whose tabs happen to be PDFs.

This document describes how that works, where the state lives, and what each
layer is allowed to know.

---

## 1. The problem this replaced

Before tabs, the reader was a single-document surface. Opening a second book meant
losing the first: `Reader.openBook` tore the current document down, threw away its
page, and mounted the next one. There was no way to compare two papers, no way to
keep a reference open while reading something else, and no way to come back to a
half-read book except through the library.

The fix is not a list of open files next to the reader. It is a workspace:
document identity lives in tabs, the reader is a window onto whichever tab is
active, and the reading state belongs to the tab, not to the viewer.

---

## 2. Layers

```
┌────────────────────────────────────────────────────────────┐
│ TabBar (renderer/tabs/tab-bar.js)                          │
│   paints the strip, group chips, drag, menus, rename        │
├────────────────────────────────────────────────────────────┤
│ TabManager (renderer/tabs/tab-manager.js)                  │
│   the only owner of "which tab is active" and "what is on   │
│   screen"; persistence, reopen, split, spaces, menu sync    │
├────────────────────────────────────────────────────────────┤
│ TabModel (renderer/tabs/tab-model.js)                      │
│   pure data: tabs, groups, order, colours, layout, recents  │
├────────────────────────────────────────────────────────────┤
│ DocumentRegistry (renderer/tabs/document-registry.js)      │
│   refcounted, shared pdf.js documents, parse queue          │
├────────────────────────────────────────────────────────────┤
│ DocumentPane (renderer/tabs/document-pane.js)              │
│   one page-flip rendering engine, no document identity      │
├────────────────────────────────────────────────────────────┤
│ viewer.js                                                   │
│   reader chrome bound to a pane; two panes for Split View   │
└────────────────────────────────────────────────────────────┘
```

Rules that hold across all of them:

- **A tab is not a document.** `tab.id` is minted per tab; `tab.bookId` is the
  library id. The same PDF can be open twice, each tab at its own page.
- **One parsed document per book.** `DocumentRegistry` refcounts by `bookId`, so
  two tabs on one PDF share one parse and one network stream, and closing the
  first tab does not close the second.
- **Order is derived, not stored twice.** `ws.tabs` is the flat visual order.
  `TabModel.layout()` inserts group chips and hides collapsed members, so the
  strip cannot disagree with the model about what is on screen.
- **Nothing outside `TabManager` mounts a document.** The library, the menus and
  the keyboard all call into it.

---

## 3. Data

```js
workspace = {
  version: 1,
  activeTabId: 'tab_…',
  groups: [{ id, name, color, collapsed }],
  tabs: [{
    id, bookId,            // identity vs document
    title: null,           // custom name; null = use the document's title
    color: null,           // 'red' | … | 'grey' | '#rrggbb'
    icon: null,            // one glyph from a closed vocabulary, or nothing
    groupId: null,
    pinned: false,
    view: { page, zoom, scrollTop, scrollLeft },
    status: 'idle' | 'loading' | 'ready' | 'error',
    error: null
  }],
  recent: [{ tab, closedAt, index }],   // Closed-tab stack, bounded to 12
  savedAt, closedCleanly
}
```

Nine palette colours (`red orange yellow green blue purple pink teal grey`) plus
any hex value. `TabModel.ICONS` is the whole icon vocabulary (`books bookmark
heart sparkles tag flask doc folder note clock`); anything else normalises to
`null` rather than rendering a gap. A custom glyph takes the leading slot, and a
pinned tab keeps the pin there instead. A colour is an accent, never a surface: a 2 px edge mark and a tint
on the group chip. Every tab keeps the same background weight whatever its colour,
which is what keeps nine of them legible in both light and dark paper.

Pinned tabs sort to the front and are not in a group — a tab cannot be in two
places in the strip. Group members stay contiguous at the position of the first
member, so dragging one member moves the block rather than shredding it.

---

## 4. What a tab remembers

Page, zoom and both scroll offsets are captured whenever the active tab changes,
when a pane scrolls (debounced), when the window loses focus and when it closes.
Restoring a tab therefore returns to the spread the reader was looking at, not
just the document.

This is deliberately per tab, not per document: two tabs on the same PDF can hold
different places, which is the entire point of opening it twice.

---

## 5. Persistence

`main/session.js` owns the file (`workspace.json` in the app's user data), and two
guards keep a crash from destroying the session:

- **Atomic writes.** Write to a temp file, `fsync`, then rename. A reader never
  sees a half-written session.
- **One-generation backup.** Before the primary file is replaced, the previous
  good copy is rotated to `workspace.prev.json`. If the primary fails to parse on
  next launch, the backup answers, and the workspace reports that it was
  recovered.

Two shapes are accepted by the store: a flat tab workspace, and the multi-space
document (`workspaces[].tabState`) written by the spaces layer. Accepting both
means the store never needs to know which layer is above it.

When it is written:

| Moment | Mode |
| --- | --- |
| Any workspace edit | debounced 600 ms, skipped when the signature is unchanged |
| Window closing (`pagehide`/`beforeunload`) | synchronous IPC, `closedCleanly: true` |
| Window hidden | debounced, `closedCleanly: false` |
| Window losing focus | capture + debounced save |

A session left with `closedCleanly: false` is a crash, and the next launch says so
instead of silently restoring. `Save Workspace` takes a labelled snapshot under
`workspace-snapshots/`; `Restore Last Session` re-reads the file.

A tab whose book no longer exists restores as an error tab that explains itself,
rather than an empty frame.

---

## 6. Interaction

**The strip.** Tabs flex between 92 px and 210 px, then the strip scrolls
horizontally (wheel over the strip scrolls it). Click activates; middle-click
closes; double-click renames inline (Enter commits, Escape cancels, empty clears
back to the filename); right-click opens the tab menu. Command- or Shift-click
multi-selects, and colour and close act on the selection.

**Menus.** A tab's own menu carries rename, colour, icon, pin, duplicate, move
to a group, split view, and the three closes plus reopen. Right-clicking the
empty part of the strip offers the commands that have no tab to live on: new tab,
reopen closed tab, save workspace.

**Groups.** Create a group from the tab menu or by dragging a tab onto another
group's chip. A chip carries the group's name, colour and member count, and folds
the group to a single chip. Chips are draggable, so group order is strip order.

**Split View.** The tab menu pairs a tab with the next open one, or the Window
menu does it for the active tab. Two panes, one focused pane; the toolbar,
bookmarks, notes and find all follow the focused pane.

**Keyboard.**

| Shortcut | Action |
| --- | --- |
| `⌘T` | New tab (the New Tab surface: open a PDF, browse, or a recent book) |
| `⌘W` | Close tab (the window, when no tabs are open) |
| `⌘⇧T` | Reopen the last closed tab |
| `⌘1…9` | Select tab by position; 9 is always the last tab |
| `⌘⌥←` / `⌘⌥→`, `⌃⇥` / `⌃⇧⇥` | Previous / next tab |
| `⌘\` | Split view with the next tab |
| `⌥⌘S` | Save workspace |

Library views moved to `⌃1…⌃6`, the way Safari splits document and window
shortcuts. The whole tab list also appears in the Window menu with the same
accelerators, rebuilt from what the renderer reports.

---

## 7. Failure modes, and what they do instead

| Situation | Behaviour |
| --- | --- |
| The PDF cannot be parsed | That tab shows an error state with a reason; other tabs are unaffected. The failed parse is not cached, so a retry starts over. |
| A cloud book's stream drops | The tab keeps its place; the registry reopens the stream on demand. |
| The session file is corrupt | The backup answers, and the window says the workspace was recovered. |
| A restored book is gone | The tab restores in an error state naming the book, not a blank page. |
| Two tabs on one document | One parse, two view states. Closing one leaves the other readable. |
| A shortcut arrives twice (menu + renderer) | `once()` collapses duplicate delivery inside 140 ms. |

---

## 8. Tests

- `test/tabs-model.test.js` — 23 assertions over the pure model: identity vs
  document, name fallback, normalising a corrupt workspace, pinning, group
  contiguity, collapse, close-neighbour rules, pinned tabs surviving "close
  others", group reordering, duplicate, recents, slot selection, storage
  round-trip and signature stability. No window, ~100 ms.
- `test/session.test.js` — 9 assertions over the store: round-trip, atomic writes
  with no `.tmp` left behind, backup recovery from a truncated primary, refusal of
  non-workspace files and of an oversized session, snapshots, clear, and the empty
  workspace.
- `test/tabs-ui.test.js` — 11 live-renderer subtests over three real PDFs: two
  documents open in one window with one mounted viewer, click-to-switch, per-tab
  reading position, no duplicate tab for an already-open book, rename without
  touching the file, palette colour visible on the strip, group chip and folding,
  middle-click close with `⌘⇧T` reopen, pinning out of a group, split view open and
  close, and a full reload that restores tabs, order, name, colour and page.

Run them with:

```sh
npm test          # the model and store suites, with the rest of the unit tests
npm run test:tabs # the live tab strip
```

---

## 9. Where to change things

| Want to change | File |
| --- | --- |
| Tab order, groups, colours, close rules | `renderer/tabs/tab-model.js` |
| Anything about *when* something opens, saves or restores | `renderer/tabs/tab-manager.js` |
| Strip appearance, drag, menus | `renderer/tabs/tab-bar.js`, `renderer/tabs/tabs.css` |
| How a page is rendered | `renderer/tabs/document-pane.js` |
| Sharing / releasing parsed documents | `renderer/tabs/document-registry.js` |
| Reader chrome, toolbar binding, split panes | `renderer/viewer.js` |
| The session file and its recovery | `main/session.js` |
| Menu items and their accelerators | `main.js`, `renderer/app.js` |
