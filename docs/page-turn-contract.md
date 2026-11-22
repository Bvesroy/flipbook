# Page-Turn Engine Contract
*Revision 1 — dev/feature-expansion*

This document records exactly how the page-flip engine works in Flipbook so
that future changes can be verified against it and not accidentally break it.

---

## 1. Engine Identity

| Property | Value |
|---|---|
| Library | `StPageFlip` (page-flip npm package v2.0.7) |
| Bundled file | `renderer/vendor/page-flip.browser.js` |
| Mirror | `app/vendor/page-flip.browser.min.js` |
| Global exposed by the bundle | `window.St` → `St.PageFlip` |
| Used in | `renderer/tabs/document-pane.js` (`DocumentPane.createFlip`) |
| Also used in | `renderer/journal/view.js`, `renderer/journal/document.js` |

---

## 2. Construction Parameters (do not change these without a test pass)

```js
this.flip = new St.PageFlip(this.el, {
  width:              Math.max(200, this.pageW),
  height:             Math.max(200, this.pageH),
  size:               'stretch',       // fills the container, never clips
  drawShadow:         true,            // soft-shadow under the flipping leaf
  flippingTime:       this.flippingTime, // from flipSpeed (slow/normal/quick/instant)
  startPage:          Math.max(0, Math.round(startIndex || 0)),
  showCover:          false,           // spread opens from leaf 0, not a lone cover
  swipeDistance:      20,              // px before a swipe is recognized
  clickEvent:         true,            // corner-click turns a page
  disableFlipByClick: false,           // keep corner-click enabled
  mobileScrollSupport:true,
  usePortrait:        !spread,         // single-page mode only: portrait layout
  maxShadowOpacity:   0.7,             // shadow strength the renderer was tuned for
  minFlipWidth:       40,
  minWidth:           Math.max(120, this.pageW),
  maxWidth:           Math.max(2000, this.pageW * 4),
  minHeight:          120,
  maxHeight:          Math.max(2000, this.pageH * 4)
});
this.flip.loadFromHTML(this.pageEls);  // DOM nodes, not images
```

**Rule:** these parameters define the original Flipbook page turn. Any change
requires a reason in the commit message and a passing `test/pageturn-ui.test.js`.

---

## 3. Flip Speed Contract

| Name | Milliseconds |
|---|---|
| `'slow'` | 900 |
| `'normal'` | 500 (original) |
| `'quick'` | 360 |
| `'instant'` | 160 |

Source: `DocumentPane.flippingTime` getter and `JournalModel.flipTime()`.

The engine is rebuilt (destroyed + re-created) when the speed changes, so the
time is baked in at construction, not dynamically changed.

---

## 4. View Mode Contract

| Mode | Flip engine active? | `usePortrait` | Description |
|---|---|---|---|
| `'book'` | Yes | `false` | Full spread, two pages |
| `'single'` | Yes | `true` | One page at a time |
| `'double'` | Yes | `false` | Two-page spread, same as book |
| `'scroll'` | No | n/a | Static column, engine hidden |
| `'grid'` | No | n/a | Thumbnail grid, engine hidden |

Switching to `scroll` or `grid` hides `this.el` (`this.el.hidden = true`) and
shows `JournalViewModes.PageSurface`. Switching back rebuilds the flip engine
with `createFlip(keepIndex)` and calls `goToPage(keepIndex)`.

---

## 5. Page Navigation API

The engine exposes two methods; Flipbook wraps them in `goToPage`:

```js
goToPage(index) {   // zero-based index
  if (this.flip.flip)         this.flip.flip(index);        // older API
  else if (this.flip.turnToPage) this.flip.turnToPage(index); // newer API
}
```

The shim (added in commit `879568c`) prevents `TypeError` from callers that
used `flipToPage` (which the bundled version does not expose).

---

## 6. Spread Anchor Rule

In a two-page spread, `page-flip` reports the left leaf's index. The reader's
bookmark, progress, and URL need the page the user actually navigated to.
`anchorPage` stores that:

- Set by `goToPage` via `this.pendingAnchor`
- Consumed by the `'flip'` event handler
- Falls back to `flip.getCurrentPageIndex() + 1` for gesture turns

---

## 7. Page DOM Structure

Each page element passed to `loadFromHTML`:

```html
<div class="page" data-page="N" data-density="hard"?> <!-- hard = cover pages -->
  <canvas>                   <!-- PDF raster, off-screen blit before flip -->
  <div class="page__placeholder"> <!-- shown until canvas renders -->
  <div class="wspage__marks reader__marks"> <!-- annotation ink layer -->
  <div class="textLayer hl-textlayer" data-page="N"> <!-- selectable text -->
</div>
```

**Text layer events:** `pointerdown` and `mousedown` on the textLayer call
`e.stopPropagation()` to prevent the page-flip gesture from treating a text
drag as a page turn.

---

## 8. Engine Lifecycle

```
createFlip(startIndex)
  → new St.PageFlip(el, opts)
  → flip.loadFromHTML(pageEls)
  → wireFlipEvents()      ← registers 'flip' and 'changeState'
  → refit()               ← resizes the container to match the page aspect
  → scheduleNearbyPages() ← rasterises pages near the reader

setViewMode(mode)         ← destroys + recreates engine for book/single/double

setFlipSpeed(speed)       ← destroys + recreates engine

destroyFlip()
  → flip.destroy()        ← page-flip removes the container element from DOM
  → reattach()            ← puts this.el back inside this.host
```

---

## 9. What Must Not Change

1. `showCover: false` — the spread must open from leaf 0, not a lone cover page.
2. `maxShadowOpacity: 0.7` — the visual weight of the shadow under the leaf.
3. `drawShadow: true` — the shadow must always be drawn.
4. `size: 'stretch'` — pages fill their container.
5. `disableFlipByClick: false` — corner-click must remain a navigation gesture.
6. `loadFromHTML` must be called with the real DOM page elements, not images.
7. `reattach()` must be called after `flip.destroy()` before the next render.
8. The `goToPage` shim must remain until the bundled library exposes `flipToPage`.
9. The `anchorPage` / `pendingAnchor` logic must remain to keep bookmarks exact.

---

## 10. Regression Test File

`test/pageturn-ui.test.js` — covers the full Electron path.

A second pure-JS spec (`test/pageturn-contract.test.js`) covers the parts that
do not require a renderer and can run with Node's built-in test runner:

- flip speed constants match the contract table
- view mode list equals `['book','single','double','scroll','grid']`
- `goToPage` shim falls back correctly
- `anchorPage` logic produces correct page numbers from spread indices
- page DOM structure (class names, `data-density` on first/last) is correct
