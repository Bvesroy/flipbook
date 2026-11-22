# Page-turn restoration

The reader's page turn was rebuilt in this tree to use the same engine, the same
page geometry and the same settings as the original offline reader, without
touching anything else in the app.

## What the original was

| | |
|---|---|
| Reference implementation | `renderer/viewer.js` at `879568c` (fullscreen chrome, "smoother page turns") and `3011d29` (paper-and-ink redesign) |
| Engine | `St.PageFlip`, **page-flip 2.0.7**, vendored at `renderer/vendor/page-flip.browser.js` (unchanged, md5 `d437997444137c3d1ee879f2bd321b44`) |
| Renderer | the library's `HTMLRender`: soft leaves are a `clip-path` polygon plus a 2D matrix and gradient `.stf__outerShadow` / `.stf__innerShadow`; hard leaves are a `rotateY` with `.stf__hardShadow` |
| Book surface | `#book` at ~90vw / 1100px max, `.stf__item { will-change: transform }`, no `backface-visibility` |

Original constructor settings, verbatim:

```js
flip = new St.PageFlip(el, {
  width: bw, height: bh,        // one page's box, not the spread's
  size: 'stretch',
  drawShadow: true,
  flippingTime: 500,
  startPage: 0,
  showCover: false,
  swipeDistance: 20,
  clickEvent: true,
  disableFlipByClick: false,
  mobileScrollSupport: true,
  usePortrait: false,
  maxShadowOpacity: 0.7,
  minFlipWidth: 40
});
```

## What had degraded

When the engine moved out of `viewer.js` into `renderer/tabs/document-pane.js`
(`e30498f`, tabbed documents), `createFlip()` was left with different values.
Three of them change what the animation *is*, not just how it is timed:

1. `showCover: true` in book mode. page-flip treats the first leaf as a book
   **cover**: a rigid `rotateY` that shows `.stf__hardShadow`, never a soft bend.
   The first turn of every document was a flat card flip instead of a page
   curling over.
2. `usePortrait: true` everywhere. With `size: 'stretch'`, the engine can decide
   the spread no longer fits and silently fall back to a single-page portrait
   layout mid-session, so a narrow window or a zoom change replaced the spread
   with a different turning surface.
3. `maxShadowOpacity: 0.75`, tuned for the flat cover — heavier than the shadow
   the soft-leaf gradient was built against, which flattened the fold.
4. `flippingTime: 600` (and `600` in `renderer/journal/model.js`) against the
   original `500`.

## What was restored

`renderer/tabs/document-pane.js`, `createFlip()`

```js
const spread = this.viewMode !== 'single';
...
showCover: false,
usePortrait: !spread,
maxShadowOpacity: 0.7,
```

`size`, `drawShadow`, `swipeDistance`, `clickEvent`, `disableFlipByClick`,
`mobileScrollSupport`, `minFlipWidth` were already identical to the original and
are unchanged. `width` / `height` stay `pageW` / `pageH` so the engine derives
the spread (two page boxes) from one page's aspect; handing it the block width
would halve every page's height.

Single mode is the one deliberate exception: it is a one-page layout, so it is
the one mode that asks the engine for `usePortrait: true`. Book and double modes
pass `false`, which is the original.

`renderer/tabs/document-pane.js` — speed preference

```js
get flippingTime() {
  const Model = window.JournalModel;
  if (Model && Model.flipTime) return Model.flipTime(this.flipSpeed);
  return { slow: 900, normal: 500, quick: 360, instant: 160 }[this.flipSpeed] || 500;
}
```

`renderer/journal/model.js` — `FLIP_TIME` normal `600 → 500`, so the reader's
"normal" setting is the original turn. `slow`, `quick` and `instant` are
untouched and still scale around it.

`renderer/app.css`

```diff
- .reader .stf__item {
-   will-change: transform;
-   backface-visibility: hidden;
- }
+ .reader .stf__item {
+   will-change: transform;
+ }
```

`backface-visibility: hidden` was added with the redesign. The engine already
sets `backface-visibility` where it wants it (hard leaves); the blanket rule hid
a hard leaf's back face for the second half of its turn. The compositor hint is
kept.

**Not changed:** the engine, the vendored library, PDF rendering, page element
creation, gesture wiring, the document registry, tabs, split view, annotations,
highlighting, handwriting, drawing, themes, or any other feature.

## How it is verified

`test/pageturn-ui.test.js` (Electron, real renderer, real engine, `pdf-lib`
generates a 10-page A5 PDF at run time):

```bash
npm run test:pageturn     # 8/8
```

| Subtest | What it pins |
|---|---|
| the engine keeps the original reader contract | every setting above, read back from `flip.getSettings()` |
| a spread is two full pages at the document aspect | `landscape`, page width = half block width, page aspect = PDF aspect |
| a turn bends a soft leaf and draws both shadows | per-frame sampling: `soft` density, `stf__outerShadow` + `stf__innerShadow` drawn, **no** `stf__hardShadow`, gradient values, non-`none` matrix, `polygon(...)` clip, and shadows cleared at rest |
| the very first leaf turns as a soft page | the first turn bends (no cover rotation) |
| dragging folds the leaf continuously and springs back when released early | `user_fold` while dragging, `read` after, short drag keeps the spread, long drag completes it |
| single mode is a one-page portrait surface | `portrait`, `usePortrait: true`, page = block |
| two panes turn independently | two engines, separate indices |
| closing a pane stops the engine and removes its surface | `flip === null`, no `.stf__block` left in the closed pane, the other pane untouched |

Sampling is per frame (`requestAnimationFrame`, keeps the frame with the most
drawable state) rather than one snapshot, so the assertions do not depend on
where a 500 ms turn happens to be when the probe lands.

Visual record: `shots/pageturn-mid.png` (git-ignored), captured mid-turn by the
suite: the leaf bows around a near-vertical fold with a dark band along the fold
fading across the page.

Regression suites run unchanged on this tree:

| Suite | Result |
|---|---|
| `npm run test:pageturn` | 8/8 pass |
| `npm run test:tabs` | 13/13 pass |
| `npm run test:workspace` | 10/10 pass |
| `npm run test:reading` | 3/3 pass |
| `npm test` (unit/model) | 951 pass, failures pre-existing (see below) |

`npm test` reports 36 failures that are unrelated and predate this work:
`seam: no dead duplicate of a live module sits in the repository root` (an
untracked root `index.html` exists in the working tree), and 35 UI files that
cannot spawn Electron under `ELECTRON_RUN_AS_NODE`
(`spawn ... Electron ENOENT`). `npm run test:ui` (`test/reader-ui.test.js`)
fails its overview subtests because the test opens a book through
`Library.openBook`, which now routes into the tab layer and leaves the reader
hidden; that is the tabs refactor in this working tree, not the page turn.

## Differences that remain, and why

- **Chapter cut and drag sensitivity are the app's, not the library's default.**
  `swipeDistance: 20` and `minFlipWidth: 40` come from the original and are
  unchanged. Touch drags still need `mobileScrollSupport` so a vertical swipe
  scrolls instead of folding.
- **Width and height clamps.** The original relied on the library defaults
  (`minWidth` 100, `maxWidth` 2000). The pane sets `minWidth: pageW` and
  `maxWidth: max(2000, pageW * 4)` so a spread fills a wide window instead of
  being capped at 2000 px. Measured geometry is identical to the original
  configuration at 1200×800 (page 575×744, block 1150×744), and it no longer
  collapses to portrait at 560 px.
- **The animation time is a reader preference** (`slow|normal|quick|instant`),
  defaulting to the original 500 ms. The original had a fixed 500 ms.
- **Soft leaves are still the library's `HTMLRender`.** No custom physics,
  easing, curvature or shadow code was added, so the fold, the momentum, the
  spring-back and the settle all come from page-flip's own `FoldCalculation` /
  `FlipCalculation`, exactly as in the reference build.
