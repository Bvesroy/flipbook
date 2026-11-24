# Learn Section — Implementation Report

Branch: `feat/learn-section` (based on `dev/feature-expansion`)
Repository: `/Users/bves/Developer/Projects/flipbook`

This report covers what was built, how it is wired, what was actually executed, and
what was not. Where a number appears, it came from a command run in this working
tree; the command is named in the same section.

---

## 1. Scope delivered

- A **Learn** navigation item directly below **Home**.
- A **Learn dashboard** (counts, continue-learning, courses, learning folders,
  categories, recently opened, reading progress).
- **Custom categories** that group courses, folders and books.
- **Unlimited nested learning folders**, with a tree, breadcrumbs and sub-folder chips.
- **Ordered courses**: a numbered reading path with drag reorder, keyboard reorder,
  per-book completion and optional section labels.
- **Progress tracking** that folds the reader's own page progress into course
  completion without ever lowering a manual completion.
- **Covers**: 12 built-in presets plus an uploaded image per entity.
- **Transfer**: versioned export/import bundles, plus integration into the existing
  backup/restore archive.
- **Navigation motion**: a signal rail, a Learn gradient/sheen, pointer-tracked
  highlight, directional content entrance, reduced-motion support.
- Two documents: this report and `CHANGELOG_LEARN_SECTION.md`.

Nothing in the existing reader, tabs, themes, settings, shelves, annotations,
knowledge graph or backup code was removed or disabled.

---

## 2. Architecture

```
main/learn/schema.js     additive tables, idempotent, versioned
main/learn/contracts.js  constants, validators, normalisers, bundle format
main/learn/store.js      categories, folders, courses, progress, dashboard, reorder
main/learn/transfer.js   export/import bundles, checksum, merge/replace
main/learn/service.js    the object the rest of main/ talks to
main/learn/ipc.js        41 `learn:*` channels + `learn:changed` broadcast
main/learn/index.js      createLearnService / registerLearnIpc façade

preload.js               window.flipbook.learn (same shape as the channels)
renderer/learn/*.js      dashboard, folder, course, sortable, view controller
renderer/learn/*.css     dashboard + detail surfaces, cover presets
renderer/nav/nav-motion.*  navigation animation layer
```

The renderer talks only to `window.flipbook.learn`. It never touches SQLite, never
reads the library database, and never opens a PDF itself: `Learn.openBook` routes to
`window.Library.openBook` / `window.Reader.openBook`, so the existing 3D transition,
tab model and St.PageFlip engine are reused unchanged.

---

## 3. Data model

Eight tables, all additive, all created with `CREATE TABLE IF NOT EXISTS`
(`main/learn/schema.js`, 144 lines):

| Table | Purpose |
|---|---|
| `learn_meta` | schema version (`learn.schema`) and bookkeeping |
| `learn_categories` | user categories: title, colour, icon, cover, position |
| `learn_folders` | folders, self-referencing `parent_id`, position, sort/layout |
| `learn_folder_books` | folder → book references, ordered |
| `learn_category_books` | category → book references |
| `learn_courses` | courses: title, description, cover, icon, accent |
| `learn_course_books` | course → book references with `position` and `section` |
| `learn_progress` | per (scope, scope_id, book_id) manual completion + last page |

**Books are referenced, never duplicated.** Every join table stores `book_id`
pointing at the existing `books.id`. No Learn table stores a title, a path or a copy
of a PDF. Deleting a category, folder or course deletes join rows only; the PDF rows
and files are untouched. This is asserted by a live check (§12, "deleting learn
entities keeps every book").

Folders nest arbitrarily: `learn_folders.parent_id` is nullable and cycles are
rejected in `store.js` before a write. `store.js` also computes the folder path used
by breadcrumbs and the tree.

---

## 4. Backend behaviour

`main/learn/store.js` (1122 lines) implements:

- Category CRUD, reordering, membership, cover assignment.
- Folder CRUD with parent moves, dense reordering per parent, membership, book moves
  between folders, book ordering.
- Course CRUD, reordering, book add/remove, `position` renumbering, section labels.
- `dashboardSummary()`: counts, continue-learning candidates ordered by last touch,
  recent books, per-course and per-folder progress.
- `noteBookProgress(id, page)`: called from `books:saveProgress`, records the page and
  folds it into every scope that contains the book.
- `effectiveProgress`: a book is complete when the manual flag is set **or** the page
  reaches the end; the value is `max(manual, reader)` so a reader page turn can never
  undo a manual completion.

All reorder operations renumber densely from zero in a single transaction, so what
the UI shows is what the table holds:

```
positions after reorder: [0, 1, 2, 3]   (live check, §12)
```

---

## 5. Transfer and backup

`main/learn/transfer.js` (601 lines):

- Bundle format `FLIPBOOK_LEARN`, version `1.0.0`, with a SHA-256 checksum over the
  canonical payload.
- Scoped export (`all`, one category, one folder, one course).
- Import modes `merge` and `replace`.
- Books are matched by a **stable content key** (`bookKey()`: size + first-page hash +
  title fallback), so an import into a library with different row ids still resolves
  to the right book, and never creates a book.
- Unknown or unresolvable books are reported as `skipped`, not invented.

`main/backup-service.js` writes the same bundle as `data/learn.json` into the backup
archive and adds it to the archive checksum list; restore imports it in step 15,
after the library rows exist. A Learn failure during backup is reported as a warning
and does not fail the backup.

Verified live: export produced `{categories:1, folders:2, courses:1}`, validated, a
tampered bundle was rejected, and re-importing the same bundle produced
`created: {categories:0, folders:0, courses:0}` with all entities reused.

---

## 6. IPC surface

41 handlers in `main/learn/ipc.js`:

```
learn:dashboard
learn:categories:{list,create,update,delete,reorder,books,addBooks,removeBook}
learn:folders:{list,get,create,update,delete,reorder,books,addBooks,removeBook,moveBook,reorderBooks}
learn:courses:{list,get,create,update,delete,reorder,addBooks,removeBook,setSection,reorderBooks}
learn:progress:{get,summary,setBookCompleted}
learn:touch
learn:covers:pick, learn:coversDir
learn:exportData, learn:exportFile, learn:importFile, learn:importData, learn:validateData
```

Every mutation broadcasts `learn:changed`; `preload.js` exposes
`flipbook.learn.onChanged(handler)` returning an unsubscribe function. The renderer
uses this to re-render the surface that is open — it never patches the DOM
optimistically, so the screen cannot disagree with `learn_course_books.position`.

`learn:covers:pick` returns `{canceled:false, path, bytes}` or `{canceled:true}`;
cover files live under `userData/learn/covers` so a course never depends on a path
outside the app's own data directory.

---

## 7. Renderer module

| File | Lines | Responsibility |
|---|---|---|
| `learn-core.js` | 372 | element helpers, icons, toast, cover painting, meters, modal, book picker, preset picker |
| `learn-sortable.js` | 229 | pointer drag + FLIP reorder, Alt+Arrow keyboard reorder, folder drop targets |
| `learn-dashboard.js` | 517 | dashboard, section heads, entity cards, book tiles, empty states |
| `learn-folders.js` | 388 | folder tree, breadcrumbs, sub-folder chips, grid/list layouts |
| `learn-courses.js` | 319 | numbered course rows, completion toggle, sections, course form |
| `learn-view.js` | 952 | view controller, surface fetch, all mutation actions, dialogs |

Dragging is hand-written: pointer events, a FLIP transform for the lifted row, and a
drop indicator drawn with `::before`/`::after` on the target row. The keyboard path
(Alt + Arrow on a focused row) calls the same `courses.reorderBooks` /
`folders.reorderBooks` action, so both inputs persist the same order. No animation
library is installed or required.

Cover painting always targets an inner canvas element, never the card itself
(`learn-core.js#coverInto`), because `.lcover` is absolutely positioned — painting the
card would remove its height from the layout.

---

## 8. Navigation and motion

`renderer/nav/nav-motion.css` (251 lines) and `renderer/nav/nav-motion.js` (239 lines):

- **One rail element** marks the active row. It is moved with
  `translate3d(...) scaleY(...)` only. The plate is a fixed 16 px tall in CSS and is
  resized by scale, so navigation never animates a layout property.
  Verified live: `translate3d(0px, 337.5px, 0px) scaleY(1)`, rail height 16 px,
  vertically centred on the active row (±2 px), after both a single navigation and
  five rapid ones.
- **Learn row treatment**: gradient wash, inset ring, one-shot sheen on hover
  (`transform: translate3d(...)`), no looping animation.
- **Pointer highlight**: `--pointer-x/--pointer-y` and a 2–3° tilt written inside a
  single `requestAnimationFrame`, only for `(hover: hover) and (pointer: fine)`.
- **Directional entrance**: `content.dataset.navDir = 'down' | 'up'` drives
  `nav-sheet-down` / `nav-sheet-up` keyframes, then the attribute is removed after
  420 ms so an unrelated repaint does not replay a slide.
- **Reduced motion**: every transition and animation above is cut to 1 ms under
  `prefers-reduced-motion: reduce`, and `moveRail` skips the animation entirely.
  Verified live with emulated `prefers-reduced-motion: reduce`: the rail still lands
  on the active row (`translate3d(0px, 331.5px, 0px)` on Learn, then
  `translate3d(0px, 298.5px, 0px)` after navigating Home).
- **No startup delay**: the rail is positioned synchronously during `attach()`, and
  the module never blocks the first paint.

### The 100% CPU bug found during this work

The first version of `nav-motion.js` used a `MutationObserver` on the nav root to
notice when `app.js` changed the active row. The observer also saw the rail's own
`classList.add('is-live')` write and the `aria-current` attribute it sets, so every
pass scheduled another pass. The renderer pinned a core at ~100% and the window
painted blank.

Measured: 101.7% / 104.2% CPU with the observer, 0.0% without it; instrumentation
showed six `attributes:class` mutations on `DIV.nav-rail` inside one millisecond.

Fix: the observer was removed. `app.js#renderSidebar` — which already runs after
every navigation, history move and restore — now calls `window.NavMotion.sync()`, and
a delegated `click` listener covers the one case where the active class changes after
the click handler. CPU after the fix: 0.0% idle, blank window gone.

---

## 9. Visual design

- Warm paper/ink palette in light, near-black in dark, one accent per surface.
- Scientific/educational vocabulary: preset covers named `orbit`, `nebula`, `quantum`,
  `circuit`, `blueprint`, `atlas`, `manuscript`, `graphite`, `solar`, `ember`, `tide`,
  `forest`, each a two-stop gradient plate with a glyph badge.
- Dashboard rhythm: eyebrow → display heading → stat row → continue-learning →
  sections; detail pages read as documents (breadcrumb, title block, ordered list).
- Cover plates are fixed-height (138 px card, 246 px book, 90 px continue, 99 px
  detail); grid columns for book tiles are fixed at 164 px so the 2:3 ratio holds.
- Verified by rendering both themes at 1440×900 and reviewing the screenshots
  (§12). Findings that were fixed as a result: clipped cards, a collapsed cover
  canvas, and a wrapped page count in course rows.

---

## 10. Accessibility and keyboard

- The Learn nav item is a real `<button>` with a label and a `title`; it is reachable
  by Tab and activates with Enter.
- Course rows expose a drag handle with an `aria-label` naming the book and the
  keyboard alternative; Alt+Arrow reorders the focused row and persists.
- Cards are buttons with visible `:focus-visible` rings.
- The active row sets `aria-current="page"`; the rail itself is `aria-hidden`.
- Reduced motion is honoured everywhere (see §8).
- Progress is never conveyed by colour alone: every meter has a text label
  (`0/4 complete · 20%`).

---

## 11. Preservation of existing behaviour

- `renderer/leon-vasari-effects.{css,js}` and `renderer/panelui*` are untouched.
- `renderer/tabs/document-pane.js` and the St.PageFlip engine are untouched; Learn
  opens books through the existing reader path.
- The reader, tabs, themes, settings, shelves, annotations, knowledge and journal
  code paths were not modified except for the Learn wiring points listed below.
- Touched existing files, and why:
  - `main/ipc.js` — construct the Learn service, register its IPC, fold
    `books:saveProgress` into `noteBookProgress`, pass `learn` to backup/restore.
  - `main/backup-service.js` — write `data/learn.json`, import it on restore.
  - `preload.js` — expose `flipbook.learn`.
  - `renderer/index.html` — three stylesheets, one nav item, seven scripts.
  - `renderer/app.js` — Learn branch in `loadView`, empty `visibleBooks` for Learn,
    `NavMotion.sync()` at the end of `renderSidebar`.
  - `renderer/library.js` — Learn branch in `render`, `updateChrome`, `syncNavBar`.
  - `renderer/store.js` — `learnSurface` + three ids in state, snapshot and navigate.
  - `renderer/icons.js` — twelve new icons.

---

## 12. Verification actually executed

Everything below was run in this working tree. Nothing is claimed that was not run.

### 12.1 Unit tests

```
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test test/learn-store.test.js        →  # pass 7  # fail 0
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test test/learn-transfer.test.js     →  # pass 4  # fail 0
```

11 tests, 0 failures. Coverage: schema idempotence, category/folder/course CRUD,
nested folders, dense reorder, progress MAX semantics, dashboard summary, bundle
export, checksum rejection of a tampered bundle, merge-without-duplicates, library
rows unchanged after import.

### 12.2 Live UI harness (CDP against the running app)

A script drove the real Electron renderer over the DevTools protocol (evaluate +
real screenshot + real pointer drag):

```
41/41 passed
```

Highlights, as printed by the harness:

| Check | Result |
|---|---|
| learn namespace present, nav item directly below Home, distinct background, icon rendered | pass |
| dashboard rendered, 7 sections, continue-learning present | pass |
| nav rail live and active row is Learn | pass |
| category created, nested folder created, course created | pass |
| library has books to reference (4 books) | pass |
| course positions dense from zero | `[0,1,2,3]` |
| folder/course reference the same books, library rows unchanged | `520 rows` before and after |
| course page opens, one row per book, numbered, draggable | pass |
| reorder persists exact order | pass |
| manual completion counts once | pass |
| course percent is the mean of its books | pass |
| pointer drag reorders the list | `[1078,1082,1084,1087] → [1082,1084,1087,1078]` |
| pointer drag persists the new order | pass |
| folder page opens, tree lists nested folders, sub-folder chip, books shown, layout/sort persist | pass |
| category page opens and lists its course | pass |
| transfer dialog opens, export contains entities, export validates, tampered export rejected | pass |
| re-import creates no duplicates | `created 0/0/0, reused 1/2/1` |
| deleting learn entities keeps every book | `520 books` |

### 12.3 Cold-restart persistence

The app was killed and relaunched on the same profile, then re-queried:

```
order persisted after restart: true
positions dense after restart: true
course page renders persisted order: true (1082,1084,1087,1078)
```

### 12.4 Layout measurements

```
course card height 242 = cover 138 + body 103
cover canvas width 249 = card width
course rows uniform (48/48/48/47 px), sub-line single-line, no wrapped metadata
nav rail height fixed 16 px, transform-only, centred on active row (≤2 px)
```

### 12.5 Regression suite

All 144 `test/*.test.js` files were run:

```
SUMMARY pass=139 fail=5
FAILED: cloud-core, integration-seams, intelligence-analytics, research-feature07, settings-wiring
```

The same five tests fail on the untouched baseline worktree (`/tmp/fb-base`,
`dev/feature-expansion` at `71bf7a0`):

```
cloud-core              # pass 41  # fail 1
integration-seams       # pass 12  # fail 1
intelligence-analytics  # pass 11  # fail 1
research-feature07      # pass 2   # fail 5
settings-wiring         # pass 3   # fail 1
```

Same tests, same counts, without any Learn code present. They are pre-existing
failures in this branch, not regressions introduced here.

### 12.6 Known pre-existing runtime exception

The renderer logs, on startup and independently of Learn:

```
TypeError: Cannot read properties of null (reading 'ui')
  at Object.active (renderer/settings/core/profiles.js:197)
  at Object.getActiveProfile (renderer/settings/profiles-ui.js:21)
  at drawSidebar (renderer/settings/ui.js:118)
```

It reproduces on the untouched baseline worktree and is left alone: it belongs to the
settings refactor in progress on this branch, not to this work.

---

## 13. Performance

- Idle renderer after the fix: **0.0% CPU** (measured with `ps` on the Electron
  renderer helper, three times, minutes apart).
- Navigation animation touches only `transform` and `opacity`; no width, height,
  top/left, margin or layout-animating property is animated.
- Pointer highlighting is throttled to one `requestAnimationFrame` per frame and
  writes only custom properties.
- The rail is a single element for the whole sidebar, not one per row.
- Learn surfaces fetch exactly what they render (dashboard summary, one folder, one
  course, one category) and re-fetch after a mutation instead of patching.

---

## 14. Failure modes handled

- Missing Learn module in the renderer: `library.js` renders an "Learn is unavailable"
  panel instead of an empty page.
- A bundle with a bad checksum, a wrong format or a newer version is rejected with a
  message; the current data is not touched.
- A book referenced by an imported bundle that cannot be resolved is skipped and
  counted, never created.
- Deleting a folder that has children re-parents them (they are not destroyed).
- Keeping a course open in two windows: the `learn:changed` broadcast re-fetches both.
- Cover upload cancellation (`{canceled:true}`) leaves the existing cover in place.

---

## 15. Commit plan

Commits are made on `feat/learn-section` in this order, each limited to Learn or
navigation files:

1. `feat(learn): add learn store, schema, contracts, transfer, service and ipc`
2. `feat(learn): expose learn bridge in preload and back it up with the library`
3. `feat(learn): add learn dashboard, folders, courses and shell wiring`
4. `feat(nav): add gpu-only navigation motion with reduced-motion support`
5. `docs(learn): add implementation report and changelog`

Commit hashes are recorded in §18 after the commits exist.

---

## 16. Deliberate non-goals

- No changes to the reading engine, page-turn animation or document tabs.
- No migration of existing shelves or collections into Learn; Learn is additive.
- No cloud sync for Learn; the bundle is the interchange format.
- No new npm dependency. The sortable, the rail and the covers are hand-written
  against existing design tokens.

---

## 17. How to exercise it

```
cd /Users/bves/Developer/Projects/flipbook
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron .
```

- Sidebar → **Learn** (below Home).
- **New course** → title, optional cover → **Add books** from the library →
  drag rows or focus a row and press Alt+↑/↓ → the order is persisted.
- **New folder** inside a folder to nest; drop a book card onto the folder tree to
  file it.
- **New category** to group a course, folder or book.
- **Backup** (Transfer) → export a bundle, then import it back: it reports
  created/reused/skipped counts and duplicates nothing.

---

## 18. Commits

All five commits are on `feat/learn-section`, on top of `71bf7a0`.

| # | Commit | Hash | Files |
|---|---|---|---|
| 1 | learn backend | `7e4a1d6` | `main/learn/*`, `test/learn-store.test.js`, `test/learn-transfer.test.js` |
| 2 | learn bridge + backup | `a3a2384` | `preload.js`, `main/ipc.js`, `main/backup-service.js` |
| 3 | learn UI + shell | `06ed4ce` | `renderer/learn/*`, `renderer/index.html`, `renderer/app.js`, `renderer/library.js`, `renderer/store.js`, `renderer/icons.js` |
| 4 | navigation motion | `78ae4f1` | `renderer/nav/nav-motion.css`, `renderer/nav/nav-motion.js` |
| 5 | documentation (this commit) | — | `LEARN_SECTION_IMPLEMENTATION_REPORT.md`, `CHANGELOG_LEARN_SECTION.md` |

### Clean-tree check

The commit set was checked out into a separate worktree (`git worktree add --detach
/tmp/fb-learn-verify HEAD`), which contains no untracked work from other features:

- `test/learn-store.test.js` → `# pass 7 # fail 0`
- `test/learn-transfer.test.js` → `# pass 4 # fail 0`
- `node --check` clean on every committed JS file
- the app launches from that tree on a **fresh** database (`--user-data-dir=/tmp/fb-fresh`),
  creates the `learn_*` schema on first launch, renders the empty-state dashboard,
  creates a folder with a child and a course, and renders the course page.

### Unrelated work left untouched

The working tree also contains in-progress work that is not part of this deliverable
(Local Deep Research, the MCP surface, the settings refactor). It remains uncommitted;
the Learn commits above contain only Learn and navigation hunks, extracted hunk by
hunk from the three files where the two efforts share a diff (`main/ipc.js`,
`preload.js`, `renderer/index.html`).
