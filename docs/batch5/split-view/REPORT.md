# Feature 42 — Advanced Split-Screen Reading: UX Specification & Review

Scope note: this is a UX/documentation deliverable written against the binding interface lock `docs/batch5/CONTRACT.md:1-5`. Observation of pre-Batch-5 code (`renderer/split-model.js`, `renderer/reader/multi-pane.js`, `renderer/workspace.js`, `renderer/workspace.css`, `test/*.test.js`) is reported as *precedent*, not as proof that the Batch 5 feature exists. At review time `main/batch5/split-view/**`, `renderer/batch5/split-view/**` and `test/batch5/split-view/**` did not exist; all Batch 5-specific verification is marked PENDING.

---

## 1. UX specification

### 1.1 Source of truth and invariants

- CONTRACT §9 feature 42 requires: horizontal/vertical split, adjustable ratio, independent + synchronized scroll, linked pages, drag tab into pane, layout restore, extensible to N panes, and **must not affect single-pane page-turn** (`docs/batch5/CONTRACT.md:225-227`).
- Contract ops for this feature are `batch5:split-view:state` / `batch5:split-view:setLayout` (`docs/batch5/CONTRACT.md:174-175`); opening a document at a location uses `batch5:workspace-tabs:openAt` with `{ bookId, page, quote, pane }` (`docs/batch5/CONTRACT.md:173`).
- Renderer modules are self-contained IIFEs mounted under `[data-b5="split-view"]` with the `b5-` class prefix (`docs/batch5/CONTRACT.md:112-144`); calls degrade quietly (`docs/batch5/CONTRACT.md:162-163`).
- Absolute invariants: additive only, no edits to pre-existing files (`docs/batch5/CONTRACT.md:9-11`); page-turn assets are sacred and must not be restyled (`docs/batch5/CONTRACT.md:12-15`). The split UI must be a shell around the existing pane engine, never a rewrite of `renderer/tabs/document-pane.js`.

### 1.2 Split geometry: horizontal and vertical

- Orientation is a two-value enum, `['vertical','horizontal']`, defaulting to `vertical` (`renderer/split-model.js:46`, `:184`); the existing UI exposes it as a labelled segmented control "Side by side" / "Stacked" (`renderer/workspace.js:113-131`, CSS at `renderer/workspace.css:218-221`). Reuse the words *side by side* and *stacked* in user-facing copy; reserve *vertical split* / *horizontal split* for tooltips and docs.
- `setOrientation` changes only the axis; panes and documents are untouched (`renderer/split-model.js:393-398`), verified by `test/split-model.test.js:108-114`.
- Dropping a tab on **left/right** requests a vertical split; **top/bottom** requests a horizontal one (`renderer/split-model.js:260-266`). `growthPlan` asks for a rebuild instead of silently pretending a horizontal split is vertical (`:262-264`).
- Pane count is 2 by default with a ceiling of 4 (`renderer/split-model.js:22-27`), and the same structure handles 3 and 4 panes without a second code path (`:9-11`). `createLayout` clamps count to 1..MAX_PANES (`:178`); `test/split-model.test.js:195-203` proves the ceiling.

**Specification:** entering split view expands to exactly two panes at 50/50; each added pane divides the largest existing pane, never shrinks all panes uniformly. Orientation changes preserve document placement, ratio and focus. The single-pane reader is the untouched default; no split hooks, listeners or CSS are active until split view opens.

### 1.3 Divider affordances

- The divider is a real control: `role="separator"`, `aria-orientation` matching the split axis, `tabIndex = 0`, `title="Drag to resize"` (`renderer/workspace.js:463-471`). Pointer drag computes a fraction of the grid rect and calls `Model.resize` (`:547-591`), which enforces a 12% floor and keeps the sum at exactly 1 (`renderer/split-model.js:25`, `:63-115`; test at `test/split-model.test.js:187-193`).
- Visual affordance: a hairline bar at `opacity: 0.35` that turns accent-coloured at hover/focus-visible, with `col-resize` / `row-resize` cursors and a 2px focus outline (`renderer/workspace.css:282-320`).
- **Defect to carry into the Batch 5 UI:** the grid gap is `7px` (`renderer/workspace.js:517-520`) and the visible bar is inset `3px` inside it (`renderer/workspace.css:289-297`), so the *interactive* target is ~7px wide — far under the WCAG 2.2 minimum (see §3).
- Keyboard affordance already exists: Arrow keys move the divider 2%, Shift+Arrow 5%, `Home` resets to equal (`renderer/workspace.js:593-605`).
- While a pane is maximized the dividers are hidden (`renderer/workspace.css:324-331`) and pointer resize is refused (`renderer/workspace.js:574-575`). Restore puts the exact saved ratios back (`renderer/split-model.js:340-363`; test at `test/split-model.test.js:88-96`).

**Specification:** a divider shows a visible hairline at rest, a thicker accent bar on hover/focus/drag, correct resize cursor, a `grabbing` cursor and disabled text selection during drag (`renderer/workspace.css:253-261`), and announces its new percentage on keyboard adjustment. The hit area must be widened transparently to ≥24 CSS px while the hairline stays 1px visually. A divider must never collapse a pane below 12% (`renderer/split-model.js:25`).

### 1.4 Independent vs synchronized scrolling — states and indicators

Four modes are defined (`renderer/split-model.js:38-44`); the contract requires at least the first two (`docs/batch5/CONTRACT.md:225-227`):

| Mode | Label | Meaning | Target resolution (`renderer/split-model.js:154-169`) |
|------|-------|---------|--------------------------------------------------------|
| `independent` | Independent scrolling | Nothing follows; each pane keeps its own page and scroll | `null` (`:155`) |
| `synchronized` | Synchronized page | Follower goes to the **same page number**, clamped to its own length | `{kind:'page'}` (`:167-168`) |
| `proportional` | Proportional progress | Follower goes to the same **fraction of its document**; pages are not assumed equivalent | `{kind:'progress'}` (`:160-165`) |
| `manual` | Manual pin | All panes sit at a pinned fraction chosen by the reader | `{kind:'progress', value: manualProgress}` (`:156-159`) |

- The distinction is deliberate: a 40-page paper on page 20 and a 400-page book on page 200 are both "halfway" (`renderer/split-model.js:119-125`). Propagation is driver→followers once, with a 180 ms suppression window so panes never chase each other's rounding (`renderer/workspace.js:737-767`).
- Selecting `manual` captures the focused pane's progress as the pin (`renderer/workspace.js:769-778`); `⌘⇧P` pins or re-applies it (`:1654-1660`).
- The compare drawer states the rule in words when documents differ in length: "synchronized mode matches page numbers, proportional mode matches document progress" (`renderer/workspace.js:1206-1209`).

**Required visual indicators (not optional chrome):**
1. The select always displays the current mode label (`renderer/sync-model` labels at `renderer/split-model.js:39-44`; select at `renderer/workspace.js:161-168`).
2. Each pane header carries a small mode badge: an unlinked glyph for *independent*, a linked glyph for *synchronized* / *proportional*, a pin glyph for *manual*. In synchronized/proportional mode the follower pane also shows the followed page or percentage.
3. Mode changes produce a toast (`renderer/workspace.js:169-174`) *and* a live-region announcement (§3).
4. Disabled state is honest: sync and swap are disabled when fewer than two panes exist (`renderer/workspace.js:439-443`), not merely inert.

**Copy rule:** never say "scroll locked" for `synchronized` — it locks the **page**, not pixel scroll. Say "Following page numbers" / "Following document progress" / "Pinned at 42%" / "Scrolling independently".

### 1.5 Linked page navigation

- A linked navigation target is a plain location object `{ bookId, page, chapter, section, quote, rect, note }` with **normalized 0..1 page coordinates** (`docs/batch5/CONTRACT.md:184-187`); never store zoom-dependent pixels.
- Cross-pane jumps go through `batch5:workspace-tabs:openAt` with an explicit `pane` (`:173`), and `batch5:cross-links:navigate` neighbours are documented at `:178`.
- Precedent: a shared-phrase result reveals the passage in **both** panes (`renderer/workspace.js:1329-1332`); a reference row calls `jumpToRef` for both documents (`:1523-1529`, `:1574-1581`); a note row reveals its page in its own pane (`:1563-1565`); a both-documents search hit reveals in the matching pane (`:1376-1378`).
- `normalizeProgress` / `pageFromProgress` provide the honest mapping for unequal documents (`renderer/split-model.js:126-139`; tests at `test/split-model.test.js:116-123`).

**Specification:** activating any cross-document result navigates the *target pane* and focuses it, without disturbing the other pane's page, zoom or search. While a sync mode is active, a manual jump in a follower is treated as a one-off move, not a mode change; the link indicator stays unchanged. A navigation that lands outside the document clamps to the last page and says so.

### 1.6 Tab drag into pane

- Tab buttons are `draggable`, carry the tab id as `text/plain`, and on drag start reveal four edge zones plus per-slot drop scopes (`renderer/workspace.js:369-380`, `:206-215`, `:1019-1021`).
- Dropping on an edge calls `splitWithTab` (`renderer/workspace.js:1034-1043`); dropping on a slot calls `assignDocument` (`:1055-1066`); empty slots are themselves drop targets with `is-drop` feedback (`:491-515`).
- `splitWithTab` never duplicates a document: a tab already on screen is **moved**, with the displaced document taking the vacated panel (`renderer/split-model.js:274-290`; test at `test/split-model.test.js:62-69`). `validateLayout` independently removes a second copy of the same tab id (`:200-209`; test at `:182-185`), because two copies would mean two pdf.js documents.
- At the 4-pane ceiling the honest outcome is replacement on the dropped-on side, not a fifth pane (`renderer/split-model.js:302-309`).
- Closing a pane keeps its document open as a tab (`renderer/split-model.js:365-383`; test at `test/split-model.test.js:98-106`).

**Specification:** drag shows a visible drop scope on every valid target and a hot edge zone for each axis; release moves or assigns and focuses the target pane; a duplicate drop focuses the existing pane instead of spawning a second view. Every drag action has a non-drag equivalent (§3).

### 1.7 Preset layouts

Five presets are locked in the model (`renderer/split-model.js:30-36`): `equal` 50/50, `60-40`, `40-60`, `70-30`, `30-70`, all guaranteed to sum to 1 (test at `test/split-model.test.js:30-37`). The UI adds a `Custom` option that appears whenever the ratio does not match a preset to within 0.005 (`renderer/workspace.js:133-148`, `:427-438`). With more than two panes a preset sizes the first two and gives the remainder an equal share of the leftover (`renderer/split-model.js:411-419`). Keyboard shortcuts `⌘⇧1`…`⌘⇧5` map to the five presets in order (`renderer/workspace.js:1669-1675`).

**Specification:** presets are the primary ratio control; the divider is the fallback for anything finer. Selecting a preset clears maximize and saved sizes (`renderer/split-model.js:418-421`). The select reflects whichever state is true — a preset name or `Custom` — after every drag, restore and swap.

### 1.8 Compare-editions and compare-paper workflows

Two workflows share one side drawer (`renderer/workspace.js:177-181`, `:1070-1123`):

- **Compare editions** — same work, two versions: open both in the two panes; choose *Synchronized page* so page numbers stay aligned (`renderer/workspace.js:1206-1209`), use *Swap panels* (`⌘⇧X`, `:150-155`, `:1642-1647`) to put the older edition on the left, then run *Shared phrases* / *Changed paragraphs* (`renderer/workspace.js:1287`, `:1315-1362`). Results reveal the passage in both panes (`:1329-1332`, `:1349-1356`). Caveats from the comparison report are rendered verbatim (`:1305-1313`) — the UI never upgrades "similar" into "identical".
- **Compare paper** — two different sources on the same question: open both, choose *Proportional progress* for unequal lengths, select a passage in each pane and use *Compare on the floating bar* to keep both quotes with page citations (`renderer/workspace.js:709-724`, `:1223-1274`), then *Copy with citation* (`:1425-1431`) or *Save as note* (`:1433-1447`). *Link both documents at their current pages* stores a cross-document reference (`:1495-1515`).
- Both workflows also get metadata comparison, length/position bars and a "search both documents" input (`renderer/workspace.js:1176-1221`, `:1290-1303`, `:1386-1403`).

**Specification:** the drawer is progressive disclosure — it opens only on request, starts with an honest empty state ("Comparison needs two documents", `:1156-1171`), and closes with `Escape` before Escape closes the workspace (`:1603-1608`). A comparison never mutates either document and never claims more than text extraction supports.

### 1.9 Restoration after restart

- The serialized workspace is versioned and small: `version`, `open`, `layout`, up to 12 `tabs`, and per-tab `paneStates` with `page`, `zoom`, `scroll`, `query` (`renderer/split-model.js:431-456`). Zoom is clamped to 40..400 and scroll to 0..1 (`:442-447`).
- `deserialize` rejects a wrong version or bad shape rather than half-applying it (`:458-462`; tests at `test/split-model.test.js:160-168`), and frees panels whose document has gone (`:481-483`; test at `:170-180`).
- Precedent writes are debounced 350 ms (`renderer/workspace.js:27`, `:222-234`), with the "was open" flag refreshed on `beforeunload` and `visibilitychange` (`:1817-1822`), and boot restore only when the previous session ended inside the workspace (`:1783-1813`, `:1860-1893`). The Electron e2e test checks same panes, sizes, orientation, sync mode, tabs, pages and re-rendered canvases after restart (`test/workspace-ui.test.js:463-519`).

**Specification:** after restart the reader returns to the exact pane arrangement, orientation, ratio, sync mode and per-pane page/zoom/scroll. If a document is no longer available, keep the tab, free its panel and announce why (`renderer/workspace.js:645-658`). A corrupt or older snapshot degrades to "no saved workspace" with no error dialog.

### 1.10 Known integration risks (must be resolved by the implementing agents)

1. **Two competing persistence keys.** `renderer/workspace.js:25` uses `flipbook.workspace.v1` while `renderer/reader/multi-pane.js:27` uses `flipbook.multiPane`, each with its own writer (`:222-234` and `:101-110`). The Batch 5 service must choose one authority and document the other as legacy; two writers will diverge on restart.
2. **`multi-pane.js` ignores presets.** Its comment promises "applies a SplitModel preset" (`renderer/reader/multi-pane.js:15-17`), but `applyLayout()` computes equal flex widths from the pane count only (`:78-99`). Do not treat this module as an implementation of preset ratios.
3. **No Batch 5 files existed at review time.** The renderer must consume `batch5:split-view:state` / `:setLayout` through `window.batch5` (`docs/batch5/CONTRACT.md:146-163`), not reach into `window.Workspace` internals (`renderer/workspace.js:1826-1858`) except as a feature-detected read-only source during migration.

---

## 2. Cognitive-load review — what earns a place on the reading surface

Principle: **the reading surface shows documents and the controls that change their arrangement. Everything analytical lives in the drawer; everything destructive lives in a menu.**

### 2.1 Persistent top-bar controls (in DOM order, `renderer/workspace.js:196-197`)

| Control | Why it earns its place | Burden / decision |
|--------|------------------------|-------------------|
| Tab strip (`ws__tabs`) | The only way to see which documents are loaded and which pane shows what; `aria-selected` encodes "shown in a panel" (`renderer/workspace.js:332-350`) | Keep. Cap at 12 tabs (`renderer/workspace.js:28`) so the strip never becomes a second task. |
| Add document (`+`) | Empty panes must be fillable without a drag (`:98-103`, `:491-498`) | Keep as icon-only with `aria-label`. |
| Split toggle (`▥`, `⌘⇧\`) | Primary entry/exit; active state is visible (`:107-111`, `:443`, `:1635-1641`) | Keep. It is the one control that must be visible at all times. |
| Orientation segmented (side by side / stacked) | Required horizontal/vertical split; two icon buttons fit in one group (`:113-131`) | Keep. Icon-only is acceptable because `aria-label` and tooltip carry the words. |
| Preset select (`wsPreset`) | Five locked ratios plus `Custom` in one compact control (`:133-148`) | Keep. Do **not** add a numeric ratio field — the divider is that control. |
| Swap panels (`⇄`, `⌘⇧X`) | Compare-editions workflow needs left/right inversion without re-dragging (`:150-155`) | Keep; disable at <2 panes (`:442`). |
| Sync select (`wsSync`) + link glyph | The only place all four scroll states are named; required "clear visual indicator" (`:157-175`) | Keep. Max width 148px, shrinking to 104px at ≤1180px (`renderer/workspace.css:203-205`, `:223-231`). |
| Compare drawer (`⇋`) | Entry to both required workflows (`:177-181`) | Keep, but it opens a drawer, never a modal that replaces the pages. |
| Notes drawer (`✎`) | Useful for annotation capture (`:183-187`) | **Questionable for feature 42.** Notes belong to features 44/50. Recommendation: fold "save passage as note" into the compare drawer's selection field (`:1245-1248`) and omit this button from the split toolbar; if kept, it must be visibly secondary. |
| Close split (`×`, `Esc`, `⌘⇧W`) | Required, unambiguous exit that preserves both documents (`:189-194`) | Keep. |

### 2.2 Within the panes

- **Divider(s):** required, one per boundary (`renderer/workspace.js:463-472`). No extra grip, label or numeric bubble at rest; feedback appears on hover/focus/drag only.
- **Pane header badge:** mode indicator only (§1.4). No document title duplication — the tab strip already carries titles, and slot `aria-label` carries "Panel N: Title" for assistive tech (`renderer/workspace.js:455-460`).
- **Empty-slot picker ("Choose a document…"):** keep; it prevents a dead pane (`renderer/workspace.js:491-515`).
- **Per-pane maximize / close actions:** keep, but expose on pane hover/focus only via the pane's existing hooks (`:693-707`); never a second full toolbar per pane.
- **Navigation arrows:** the existing reader hides `#navPrev` / `#navNext` in split view (`renderer/tabs/tabs.css:523-527`), with page navigation moving to the focused pane's own controls. Preserve that; do not reintroduce global arrows.

### 2.3 Drawer-only controls (do not put on the reading surface)

Metadata, length/position, selected-text comparison, the three compare actions, "search both documents", phrase/changed-paragraph/both-search result rows, "link both documents", note composer, reference list — all live in the side drawer (`renderer/workspace.js:1075-1403`, `:1449-1572`). They are invited in by user intent, not pushed at the reader.

### 2.4 Explicit no-clutter rules

1. **One control per user intent.** Ratio has two representations (preset select and divider) because they serve different granularities; do not add a third.
2. **Progressive disclosure.** Comparison and notes are behind drawer buttons; the tab context menu holds placement actions (`:952-1015`); drag zones appear only during a drag (`:369-380`).
3. **Disable rather than decorate.** A control that cannot act is disabled with a reason in its tooltip (`renderer/workspace.js:439-443`); there is no dead switch.
4. **Collapse labels before commands at narrow widths.** The existing breakpoint hides tool labels at ≤1180px (`renderer/workspace.css:223-231`); keep icons and `aria-label`s intact.
5. **No duplicated state.** Page, zoom and progress appear in the pane engine and in saved state only — not as extra chrome on every divider or tab.
6. **No simulated progress, no decorative badges.** Status badges must encode a real mode from `SYNC_MODES` (`renderer/split-model.js:38-44`).
7. **Keyboard surface is not a visual surface.** The full shortcut map (`renderer/workspace.js:1585-1690`) is discoverable via tooltips and a help entry, not printed on the pages.
8. **Never restyle page-turn selectors** (`docs/batch5/CONTRACT.md:12-15`); split chrome gets its own `b5-` classes under `[data-b5="split-view"]`.

---

## 3. WCAG 2.2 AA review

Scope: the split workspace controls and their announcements. Each finding states the criterion, the evidence, the impact and a concrete fix. Items marked PENDING need the Batch 5 renderer to exist before they can be verified.

### 3.1 F1 — Divider target size (SC 2.5.8 Target Size (Minimum), AA) — **HIGH**

- Evidence: the grid gap is `7px` (`renderer/workspace.js:517-520`); the separator element occupies that track and its visible bar is inset `3px` on each side (`renderer/workspace.css:289-297`); the separator has no padding or enlarged hit box (`:282-287`).
- Impact: a ~7px-wide pointer target fails the 24×24 CSS px minimum and is unusable with tremor or on a trackpad. The spacing exception does not apply — adjacent pane edges are immediately either side of the target.
- Fix: keep the 7px visual gap but expand the interactive area to ≥24px with a transparent `::before` (e.g. `inset-block: 0; inset-inline: -9px;`) or `padding: 0 9px` with `background-clip`, so the visible hairline stays 1px while the hit area spans 24px. Verify hit-box geometry with `getBoundingClientRect()` in a DOM test. Keyboard resizing already exists (`renderer/workspace.js:593-605`) but does not exempt SC 2.5.8.

### 3.2 F2 — Missing live announcements (SC 4.1.3 Status Messages, AA) — **HIGH**

- Evidence: all state messages go through `say()` → `toast()` (`renderer/workspace.js:728-730`); examples include sync-mode changes (`:169-174`), pin progress (`:777`), restore failure (`:655`), compare prerequisites (`:1129`) and save confirmations (`:1430-1445`). No `aria-live` region is created by this module; other panels in the repo do create one (e.g. `renderer/ldr/ldr.js:1741-1742`, `renderer/knowledge/knowledge.js:290`).
- Impact: a screen-reader user gets no announcement when the sync mode changes, when a divider is resized by keyboard, when a pane is maximized/restored, or when a restored document is unavailable.
- Fix: mount one polite, atomic live region inside `[data-b5="split-view"]` (`role="status"` `aria-live="polite"` `aria-atomic="true"`) and route every `say()` through it in addition to the visual toast. Announce: `"Synchronized page — following page numbers"`, `"Left panel 60 percent, right panel 40 percent"`, `"Panel maximized"`, `"Split restored: two documents, independent scrolling"`, `"That document is no longer available — the panel is free"`. Do not announce every pointer-move frame; announce on `pointerup` and on each keyboard step. **PENDING** until the Batch 5 renderer exists.

### 3.3 F3 — Tab context menu has no keyboard invocation (SC 2.1.1 Keyboard, A; SC 2.5.8 indirectly) — **HIGH**

- Evidence: the menu is opened only by `contextmenu` on the tab button (`renderer/workspace.js:365-368`); the menu items themselves are proper `role="menuitem"` buttons (`:952-969`) and include the only non-drag equivalents of "Put on the left/right/top/bottom" (`:992-1001`).
- Impact: keyboard users can focus a tab but cannot reach placement actions; the drag-only path (`renderDropTargets`, `:1019-1066`) has no keyboard equivalent at that point.
- Fix: add `Shift+F10` and the `Menu` key handlers to tab buttons (and optionally `Enter` on a dedicated "tab options" button), open the menu anchored to the button rect, move focus to the first item, support Arrow/Enter/Escape, and return focus to the tab on close. Screen-reader users then have a full equivalent for drag-into-pane. **PENDING** for the Batch 5 UI.

### 3.4 F4 — Focus order — **MEDIUM (specify now, verify when UI lands)**

Required DOM/tab order: tab strip → add document → split toggle → orientation group → preset select → swap → sync select → compare → notes (if kept) → close → pane 1 → divider 1 → pane 2 → … → drawer → dialog when open. The existing DOM already follows this order (`renderer/workspace.js:196-218`, `:446-489`). Rules:
- Focus never lands in a hidden pane or hidden drawer; `hidden` elements are skipped by the browser (`:202-204`, `:484`).
- Opening the picker moves focus to its search input (`renderer/workspace.js:879-884`, `:923`); closing it returns focus to the invoking control. The dialog is `role="dialog" aria-modal="true"` with an `aria-label` (`:865-868`).
- Maximize hides the non-maximized slots and their dividers (`renderer/workspace.css:324-331`); focus must not remain in a hidden slot — move it to the maximized pane, and back to the remembered pane on restore.
- Closing a pane moves focus to the next visible pane, never to `body`.
- `Escape` closes in this order: picker → tab menu → drawer → pane search → maximize → workspace (`renderer/workspace.js:1589-1623`). Preserve that cascade and never let the reader behind the workspace act on the same keystroke (`:1590-1592`).
- The root uses `role="application"` (`renderer/workspace.js:85-89`). Because that suppresses screen-reader navigation keys, verify there is always an escape route (`Escape`, close button) and consider narrowing the role to a labelled region if the pane engine does not truly own all keys.

### 3.5 F5 — Keyboard equivalents — **MEDIUM**

Already present in the precedent UI and required to be preserved or reimplemented:

| Action | Equivalent | Evidence |
|--------|-----------|----------|
| Toggle split | `⌘⇧\` | `renderer/workspace.js:1635-1641` |
| Swap panels | `⌘⇧X` | `:1642-1647` |
| Maximize / restore focused pane | `⌘⇧M` | `:1648-1653` |
| Pin / re-apply manual progress | `⌘⇧P` | `:1654-1660`, `:769-786` |
| Focus next / previous pane | `⌘⇧←` / `⌘⇧→` | `:1661-1668` |
| Apply preset 1–5 | `⌘⇧1`…`⌘⇧5` | `:1669-1675` |
| Search in focused pane | `⌘F` | `:1676-1684` |
| Close workspace | `Esc` / `⌘⇧W` | `:1589-1623`, `:1685-1689` |
| Resize divider | Arrows ±2%, Shift+Arrows ±5%, `Home` = equal | `:593-605` |
| Choose a document for a pane | Empty-slot button opens focus-trapped picker | `:491-498`, `:860-934` |
| Compare / notes drawer | Focusable toolbar buttons | `:177-187` |
| **Tab placement actions** | **MISSING — see F3** | `:365-368` |

- `Ctrl` is accepted as well as `Cmd` (`renderer/workspace.js:1587`), so the map works for non-mac keyboard users.
- Single-key shortcuts correctly ignore input fields and contenteditable (`:1625-1631`).
- All controls expose visible focus: splitter 2px outline (`renderer/workspace.css:317-320`), select outline (`:194-197`). **PENDING:** confirm hover-only pane actions become visible on `:focus-within` so keyboard users see them.

### 3.6 F6 — Non-text contrast and orientation semantics — **MEDIUM / measure**

- The divider's resting bar is `var(--border-strong)` at `opacity: 0.35` (`renderer/workspace.css:289-296`). Against the pane background this is unlikely to reach the 3:1 non-text contrast required by SC 1.4.11 for a user-interface component boundary. **Fix:** measure the composited colour against `var(--bg-content)`; if below 3:1, raise resting opacity (≥0.7) or use a token already rated ≥3:1. Hover/focus uses `var(--accent)` at opacity 1 (`:311-315`).
- `aria-orientation` must match the current axis on every re-render (`renderer/workspace.js:465-468`), and arrow-key meaning must follow it (`:596-600`). **PENDING:** verify after an orientation change without a full grid rebuild.
- Panes are `role="group"` with `aria-label="Panel N: Title"` (`renderer/workspace.js:455-460`); empty panes say "— empty" (`:460`). Keep both forms; do not strip the label when a document title loads — update it in place (`:628-638`).
- Resize must not break reflow at 400% zoom (SC 1.4.10): the 12% floor (`renderer/split-model.js:25`) keeps a 1440px window at ~173px, but at 400% zoom a two-pane layout needs an escape — maximize (`⌘⇧M`) and single-pane collapse (`toggleSplit`, `renderer/workspace.js:790-800`) provide it. Verify that `⌘⇧M` is reachable by keyboard at 400%.

### 3.7 Verification checklist (all PENDING for Batch 5)

- Automated DOM test: separator has `tabIndex=0`, `role="separator"`, correct `aria-orientation`, hit box ≥24px in the cross axis.
- Automated DOM test: live region exists and receives the exact strings in §3.2 after mode change, keyboard resize, maximize/restore and failed restore.
- Keyboard-only walkthrough: reach and operate every control in §2.1 without a pointer; reach the tab placement menu via `Shift+F10`.
- Screen-reader walkthrough: focus order matches §3.4; no focus lands in a hidden pane; the reader behind does not react to `Escape`.
- Contrast measurement of the resting divider; 400% zoom check of pane floor and maximize exit.

---

## 4. Acceptance matrix — CONTRACT §9 feature 42

Source: `docs/batch5/CONTRACT.md:225-227` — "42 split-view: horizontal/vertical, adjustable ratio, independent + synchronized scroll, linked pages, drag tab into pane, layout restore, extensible to N panes. Must not affect single-pane page-turn."

Status legend: **MODEL EVIDENCE** = verified by reading pre-Batch-5 source/tests; **PENDING** = Batch 5 module/UI verification not possible at review time.

| # | Criterion | Concrete verification step | Layer | Status |
|---|-----------|---------------------------|-------|--------|
| 1 | Horizontal split | `setOrientation(layout,'horizontal')` → `orientation === 'horizontal'`; pane tab ids unchanged; rendered grid uses `gridTemplateRows` (`renderer/workspace.js:534-542`). E2E: click "Stacked" and assert two stacked slots (`test/workspace-ui.test.js:250-274`). | Pure model + UI | MODEL EVIDENCE (`renderer/split-model.js:393-398`; `test/split-model.test.js:108-114`; `test/workspace-ui.test.js:250-274`) / Batch 5 PENDING |
| 2 | Vertical split | Default orientation is `vertical` (`renderer/split-model.js:184`); edge drop left/right yields `vertical` (`:264`, `:274-328`); test asserts `split.orientation === 'vertical'` (`test/split-model.test.js:70-79`). | Pure model + UI | MODEL EVIDENCE / Batch 5 PENDING |
| 3 | Adjustable ratio | `resize([0.5,0.5],0,0.1) === [0.6,0.4]`; extreme drag keeps both panels ≥ `MIN_RATIO` and sum = 1 (`renderer/split-model.js:106-115`; `test/split-model.test.js:187-193`). UI: dispatch pointer events on `.ws__splitter`, assert no document dropped (`test/workspace-ui.test.js:220-248`). Keyboard: Arrow/Shift+Arrow/Home (`renderer/workspace.js:593-605`). | Pure model + UI + a11y | MODEL EVIDENCE / Batch 5 PENDING; **SC 2.5.8 fix required** (§3.1) |
| 4 | Independent scroll | `syncTarget('independent', …) === null` (`renderer/split-model.js:155`); `onPaneProgress` returns early (`renderer/workspace.js:737-741`); e2e asserts the other panel stays put (`test/workspace-ui.test.js:364-386`). | Pure model + UI | MODEL EVIDENCE / Batch 5 PENDING |
| 5 | Synchronized scroll | `syncTarget('synchronized', {page:4,…}, 20) === {kind:'page',value:4}` and a 3-page follower clamps to 3 (`renderer/split-model.js:167-168`; `test/split-model.test.js:130-136`); propagation with 180 ms suppression (`renderer/workspace.js:749-766`); e2e asserts progress alignment (`test/workspace-ui.test.js:313-363`). | Pure model + UI | MODEL EVIDENCE / Batch 5 PENDING |
| 6 | Linked pages | Location refs use normalized 0..1 rects (`docs/batch5/CONTRACT.md:184-187`); `normalizeProgress(50,100) ≈ 49/99`, `pageFromProgress(0.5,11) = 6` (`renderer/split-model.js:126-139`; `test/split-model.test.js:116-123`); click a phrase/reference result and assert both panes reveal the page (`renderer/workspace.js:1329-1332`, `:1523-1529`, `:1376-1378`). | Pure model + UI | MODEL EVIDENCE / Batch 5 PENDING |
| 7 | Drag tab into pane | `splitWithTab` moves an already-shown tab instead of duplicating (`renderer/split-model.js:274-290`; `test/split-model.test.js:62-69`); `validateLayout` dedupes (`renderer/split-model.js:200-209`; test at `:182-185`); zone/slot drop handlers (`renderer/workspace.js:1028-1066`). **Keyboard equivalent currently missing — §3.3.** | Pure model + UI + a11y | MODEL EVIDENCE / Batch 5 PENDING; **SC 2.1.1 fix required** |
| 8 | Layout restore | `serialize` → JSON → `deserialize` preserves orientation, sizes, pane tab ids, tabs and paneStates (`renderer/split-model.js:431-487`; `test/split-model.test.js:138-158`); wrong version/bad shape rejected (`:458-462`; test at `:160-168`); missing documents free their panels (`:481-483`; test at `:170-180`); e2e restart checks panes/sizes/orientation/sync/pages and re-rendered canvases (`test/workspace-ui.test.js:463-519`). | Pure model + persistence + e2e | MODEL EVIDENCE / Batch 5 PENDING; **resolve competing keys** (`renderer/workspace.js:25` vs `renderer/reader/multi-pane.js:27`) |
| 9 | Extensible to N panes | `MAX_PANES = 4`, count clamped 1..4 (`renderer/split-model.js:22-27`, `:178`); `growthPlan.addPane === false` at ceiling (`:260-266`, `:302-309`); test at `test/split-model.test.js:195-203`; `multi-pane.js` mounts stages 2 and 3 (`renderer/reader/multi-pane.js:42-69`, `:121-187`). **Note:** `multi-pane.js:78-99` applies equal widths and ignores presets — do not use it as the ratio authority. | Pure model + UI | MODEL EVIDENCE / Batch 5 PENDING |
| 10 | Must not affect single-pane page-turn | Confirm no Batch 5 edit touches `renderer/tabs/document-pane.js`, `renderer/paper/**`, `renderer/open-effect.js`, `renderer/leon-vasari-effects.css/js`, `renderer/panelui*.js/css` (`docs/batch5/CONTRACT.md:12-15`); no split listener/CSS active with one pane (`renderer/workspace.js:439-443`, `renderer/workspace.css:324-331`); run `npm run test:leon-vasari` and `npm run test:panelui` plus the single-pane flip regression suite unchanged. | Repo diff + test suites | PENDING — cannot verify a diff that does not yet exist; invariant recorded as binding |
| 11 | §2/§3 module contract | `main/batch5/split-view/index.js` exports `name/version/migrate/createService/registerIpc`, channels prefixed `batch5:split-view:` (`docs/batch5/CONTRACT.md:75-110`); renderer IIFE registers `window.Batch5['split-view']` with idempotent `init`/`destroy` (`:112-144`); tests include happy path, invalid input, idempotency/persistence and preservation assertion (`:201-210`). | Static + test | PENDING — those directories did not exist at review time |

### 4.1 Verbatim test result obtained during this review

Command: `node --test test/split-model.test.js test/workspace-model.test.js`

```
ℹ tests 37
ℹ suites 0
ℹ pass 37
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 120.743167
```

These are the two *pre-existing pure model suites*, not Batch 5 tests. They substantiate rows 1–9 at the model layer only. No Electron e2e suite was run during this review; the e2e steps cited above are the existing tests' documented coverage, not newly executed evidence. `test/workspace-ui.test.js:26` itself states those tests require the Electron runtime.

### 4.2 Honest limitations

- No Batch 5 source, UI or test files existed in `main/batch5/`, `renderer/batch5/` or `test/batch5/` at review time (only the coordinator-owned `contract.js` files). Every Batch 5 criterion is therefore **PENDING** at the integration layer.
- Contrast values for `--border-strong` against `--bg-content` were not measured; §3.6 is a requirement to measure, not a measured finding.
- Screen-reader and 400% zoom walkthroughs were not performed; §3.7 is a checklist for the implementing agent, not a claim of compliance.
- This document is a UX/documentation deliverable only. No source code was edited and no destructive git operation was performed.
