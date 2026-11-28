# Final regressions — Batch 5

Date: 2026-11-26
Repo: `/Users/bves/Developer/Projects/flipbook`
Runner: test-engineer (read-only on app data; only this report file created).

## Summary

| # | Command | Exit code | Tests | Pass | Fail | Duration (ms) |
|---|---------|-----------|-------|------|------|---------------|
| 1 | `node --test test/pageturn-contract.test.js` | 0 | 16 | 16 | 0 | 92.353542 |
| 2 | `node --test test/split-model.test.js test/workspace-model.test.js` | 0 | 37 | 37 | 0 | 107.587208 |
| 3 | `npm run test:leon-vasari` | 0 | 5 | 5 | 0 | 71.226791 |
| 4 | `npm run test:panelui` | 0 | 13 | 13 | 0 | 70.140792 |

All four commands exited 0. Total: 71 tests declared, 71 pass, 0 fail (note: Node TAP counts include parent suites, so 16 + 37 + 5 + 13 = 71 reported `tests`, of which the leon-vasari parent suite is also an `ok`).

Not run by mandate: `test:pageturn` (writes shots), `test:highlight` (uses real appData).

---

## 1. `node --test test/pageturn-contract.test.js`

Exit code: 0. Verbatim stdout/stderr:

```
✔ flip speed constants match contract (0.422792ms)
✔ view modes are exactly the five canonical values (0.57175ms)
✔ scroll and grid modes do not use the flip engine (0.068ms)
✔ usePortrait is true only in single-page mode (0.050542ms)
✔ showCover is false — spread opens from leaf 0, not a lone hard cover (0.040209ms)
✔ goToPage shim tries flip() then turnToPage() then noops gracefully (0.091666ms)
✔ anchorPage returns the page the reader asked for across a spread (0.055208ms)
✔ pendingAnchor is consumed once by the flip event (0.036ms)
✔ first and last pages get data-density=hard, middle pages do not (0.075917ms)
✔ each page element has the correct class names and data attributes (0.0775ms)
✔ textLayer events stop propagation to protect flip gesture from text drags (0.070208ms)
✔ page dimensions are floored at safe minimums (0.04675ms)
✔ maxShadowOpacity is 0.7 (0.033875ms)
✔ swipeDistance threshold is 20px (0.023625ms)
✔ renderPageAtIndex skips already-rendered or in-progress pages (0.033708ms)
✔ reattach restores the pane element to its host after flip.destroy() (0.060791ms)
ℹ tests 16
ℹ suites 0
ℹ pass 16
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 92.353542
```

## 2. `node --test test/split-model.test.js test/workspace-model.test.js`

Exit code: 0. Verbatim stdout/stderr:

```
✔ the layout model reports a version and its limits (0.695375ms)
✔ clampSizes keeps the sum at one and respects the floor (0.415292ms)
✔ every preset produces the split it advertises (0.236834ms)
✔ a created layout holds both documents in separate panels (0.06875ms)
✔ assigning a document moves it instead of copying it (0.085125ms)
✔ an empty panel can be found and filled (0.081625ms)
✔ splitting a tab that is already shown moves it instead of duplicating (0.106208ms)
✔ dropping a new tab on an edge adds a panel, up to the ceiling (0.07975ms)
✔ swapping panels carries their widths with the documents (0.079292ms)
✔ maximize and restore are lossless (0.111833ms)
✔ closing a panel frees its slot but keeps the document (0.106ms)
✔ orientation changes without disturbing the documents (0.323166ms)
✔ scroll progress normalises to the document, not the page number (0.057084ms)
✔ sync modes cycle and produce a target the other panel can follow (0.08375ms)
✔ a saved layout round-trips through serialize and deserialize (0.199459ms)
✔ a corrupt saved layout is rejected rather than half-applied (0.044ms)
✔ a restored layout drops panels whose document is gone (0.0355ms)
✔ the same document cannot occupy two panels (0.034916ms)
✔ resizing the divider keeps both panels above the floor (0.047083ms)
✔ a third and fourth panel are planned but never beyond the ceiling (0.046083ms)
✔ a new state has exactly one usable workspace (1.879083ms)
✔ opening a document adds one tab and shows it in the focused pane (0.333375ms)
✔ the same document is never opened twice in one workspace (0.104958ms)
✔ forceNew permits a deliberate second view of one document (0.166167ms)
✔ a tab moved between workspaces keeps its reading position (0.267084ms)
✔ moving a document that is already open in the target focuses it instead of duplicating (0.436583ms)
✔ closing a tab removes it from the pane but keeps the pane (0.094083ms)
✔ splitting adds an empty pane and collapsing keeps the focused document (0.176333ms)
✔ splitting with a document that is already on screen does nothing (0.10675ms)
✔ duplicating a workspace copies tabs, groups and layout with fresh ids (0.376042ms)
✔ the last workspace cannot be deleted, and deleting the active one activates a neighbour (0.107709ms)
✔ switching workspaces records recency and never touches tab data (0.121625ms)
✔ unload candidates exclude visible, active and recently used tabs (4.853125ms)
✔ serialize/normalize round-trips workspaces and their panels (0.303166ms)
✔ a Phase-1/2 session is lifted into one workspace instead of being discarded (0.081167ms)
✔ corrupt input degrades to an empty workspace rather than throwing (0.116458ms)
✔ overview rows span every workspace and flag what is on screen (0.117458ms)
ℹ tests 37
ℹ suites 0
ℹ pass 37
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 107.587208
```

## 3. `npm run test:leon-vasari`

Exit code: 0. Verbatim stdout/stderr:

```

> flipbook@0.1.0 test:leon-vasari
> ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/leon-vasari-effects.test.js

TAP version 13
# Subtest: Leon Vasari Archival Effects suite: Invariants & Protection
    # Subtest: CSS definitions exist and contain core Leon Vasari classes
    ok 1 - CSS definitions exist and contain core Leon Vasari classes
      ---
      duration_ms: 0.693875
      ...
    # Subtest: JS runtime exists and initializes DOM overlays
    ok 2 - JS runtime exists and initializes DOM overlays
      ---
      duration_ms: 0.338084
      ...
    # Subtest: HTML link references exist in index.html
    ok 3 - HTML link references exist in index.html
      ---
      duration_ms: 0.593083
      ...
    # Subtest: Architectural protection document exists
    ok 4 - Architectural protection document exists
      ---
      duration_ms: 0.090833
      ...
    1..4
ok 1 - Leon Vasari Archival Effects suite: Invariants & Protection
  ---
  duration_ms: 2.22125
  ...
1..1
# tests 5
# suites 0
# pass 5
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 71.226791
```

## 4. `npm run test:panelui`

Exit code: 0. Verbatim stdout/stderr:

```

> flipbook@0.1.0 test:panelui
> ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/panelui-animations.test.js

TAP version 13
# Subtest: 1. PanelUI Spring Physics: Valid Reanimated Spring Constants
ok 1 - 1. PanelUI Spring Physics: Valid Reanimated Spring Constants
  ---
  duration_ms: 0.437583
  ...
# Subtest: 2. Token Completeness: PanelUI spring curves & duration tokens in tokens.css
ok 2 - 2. Token Completeness: PanelUI spring curves & duration tokens in tokens.css
  ---
  duration_ms: 0.267917
  ...
# Subtest: 3. PanelUI Components Stylesheet: Class coverage & physical transitions
ok 3 - 3. PanelUI Components Stylesheet: Class coverage & physical transitions
  ---
  duration_ms: 0.743292
  ...
# Subtest: 4. HTML Integration: Stylesheet and script included in index.html
ok 4 - 4. HTML Integration: Stylesheet and script included in index.html
  ---
  duration_ms: 0.1345
  ...
# Subtest: 5. 3D Page Curl Dynamics: Dynamic Shadow Falloff & Spine Crease
ok 5 - 5. 3D Page Curl Dynamics: Dynamic Shadow Falloff & Spine Crease
  ---
  duration_ms: 0.146125
  ...
# Subtest: 6. Book Cover Opening & Closing Choreography: 3D Shared-Axis Transitions
ok 6 - 6. Book Cover Opening & Closing Choreography: 3D Shared-Axis Transitions
  ---
  duration_ms: 1.290333
  ...
# Subtest: 7. Fullscreen Chrome Autohide & Momentum Peek
ok 7 - 7. Fullscreen Chrome Autohide & Momentum Peek
  ---
  duration_ms: 0.198583
  ...
# Subtest: 8. Page Scrub & Thumbnail Filmstrip Preview: Inertial Scrubbing
ok 8 - 8. Page Scrub & Thumbnail Filmstrip Preview: Inertial Scrubbing
  ---
  duration_ms: 0.211416
  ...
# Subtest: 9. Horizontal Sliding Page Transition Engine: Fluid Slide Navigation & Spring Physics
ok 9 - 9. Horizontal Sliding Page Transition Engine: Fluid Slide Navigation & Spring Physics
  ---
  duration_ms: 0.144541
  ...
# Subtest: 10. Document Tabs & Strip: FLIP reordering, collapse exit & audio/AI wave badge
ok 10 - 10. Document Tabs & Strip: FLIP reordering, collapse exit & audio/AI wave badge
  ---
  duration_ms: 0.199667
  ...
# Subtest: 11. Library Grid & Book Shelves: Stagger entrance, 3D tilt sheen & trash paper-toss
ok 11 - 11. Library Grid & Book Shelves: Stagger entrance, 3D tilt sheen & trash paper-toss
  ---
  duration_ms: 1.216083
  ...
# Subtest: 12. AI Drawer & Research Inspector: Edge push, streaming shimmer & accordion grid interpolation
ok 12 - 12. AI Drawer & Research Inspector: Edge push, streaming shimmer & accordion grid interpolation
  ---
  duration_ms: 0.173583
  ...
# Subtest: 13. Settings, Controls & Modals: Slider expansion, category slide & segmented sliding pill
ok 13 - 13. Settings, Controls & Modals: Slider expansion, category slide & segmented sliding pill
  ---
  duration_ms: 0.177625
  ...
1..13
# tests 13
# suites 0
# pass 13
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 70.140792
```
