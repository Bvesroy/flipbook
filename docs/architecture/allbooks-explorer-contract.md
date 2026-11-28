# Contract: All Books Explorer — additive upgrade

**Phase 1 — interface lock. Read-only analysis; no source files were changed by this contract.**
All paths below are relative to the live tree `/Users/bves/Developer/Projects/flipbook` (**never** `/Users/bves/flipbook`). This document is binding for Phase 2 implementers: a lane may edit only the paths it owns. Where a lane needs a change outside its lane, it must stop and report rather than widen its scope.

## 1. Invariants (apply to every lane)

- Never delete, unlink, rewrite or disable `renderer/leon-vasari-effects.css`, `renderer/leon-vasari-effects.js`, their `<link>`/`<script>` tags, `renderer/panelui-components.css`, `renderer/panelui.js`, the settings ecosystem/tests, or `renderer/tabs/document-pane.js` (St.PageFlip page turn must stay unblocked — no outer click interceptors).
- No existing feature, menu key, IPC channel, preload bridge entry or layout mode is removed or renamed. No file moves or deletes. All changes are additive edits plus new files.
- No new IPC channels for the explorer UI (Owner B). The only new channels in this upgrade are the three category channels owned by A.
- Preload remains the only privileged renderer path. Do not widen `nodeIntegration`.
- Duplicate `ipcMain.handle` registration throws at startup: grep each new channel before adding it. Note `librarian:categories:merge` already exists (`main/librarian/ipc.js:32`, bridge `preload.js:1416`) — it is **untouched and distinct** from the new `categories:merge`.

## 2. Ownership matrix (disjoint write paths)

| Lane | Owns (write) | Must not touch |
|---|---|---|
| A — backend | `main/store.js`, `main/ipc.js`, `preload.js` | renderer files, tests, docs |
| B — explorer | **new** `renderer/allbooks-explorer.js`, **new** `renderer/allbooks-explorer.css` | every existing renderer file, store/ipc/preload |
| C — hooks | `renderer/index.html`, `renderer/app.js`, `renderer/library.js` | B's module internals, store/ipc/preload |
| D — concepts | `main/search/semantic.js` | any other search/store file |
| E — tests | **new** `test/allbooks-explorer.test.js` | production files, other tests |
| F — docs | **new** `docs/allbooks-explorer.md` | all other docs |

Phase 1 artifact is this file only. Owners A–F land in Phase 2; C must account for B's two new files being present when the button ships.

## 3. Locked shared interfaces

### 3.1 Sort keys (A → renderer)
Canonical `data-sort` values added to `#sortMenu` (`renderer/index.html:750-759`) by C: `published_at`, `subcategory`, `reading_progress`, `most_opened`, `interest`. Alias `year` maps to `published_at`; do not add a separate menu entry for it. `renderer/app.js:1052-1146` delegated `[data-sort]` handler and `renderer/store.js:103-116` are already generic — **no change** there.

Semantics (all enforced in SQL, not by post-sorting):

| Key | Expression source | Null rule |
|---|---|---|
| `published_at` / `year` | `substr(books.published_at,1,4)` (TEXT ISO date) | NULL/empty last |
| `subcategory` | `books.subcategory COLLATE NOCASE` | NULL/empty last |
| `reading_progress` | `CAST(last_page AS REAL)/NULLIF(page_count,0)` when both present | NULL (no progress data) last |
| `most_opened` | `(SELECT COUNT(*) ... reading_history WHERE book_id=books.id)`, wrapped in `NULLIF(...,0)` | never-opened last |
| `interest` | `SELECT SUM(ri.weight)` over `research_interests ri` where `ri.domain` matches a book category name, title or description (case-insensitive `LIKE`), via `EXISTS` so no row multiplication | no match → NULL last |

- Every new key: `(expr IS NULL)` first in `ORDER BY`, then `expr COLLATE NOCASE ${dir}` where `dir` is `DESC` only for explicit `order:'desc'` (default ASC for new keys), then `books.title COLLATE NOCASE ASC` as the deterministic tie-break.
- Implementation point: `listAll({sort,order,limit,offset})` at `main/store.js:2783`. `getOrderBy` (`:644`) may gain **only** pure-column cases (`published_at`, `subcategory`); correlated subqueries (`reading_progress`, `most_opened`, `interest`) must stay inside `listAll` so favorites/home callers of `getOrderBy` are unaffected. Keep `limitSql(limit, offset)` in every branch. Existing sorts (`created_at`, `title`, `category`, …) are byte-for-byte unchanged in behavior.
- Columns confirmed present: `books.published_at` (`:25`), `books.subcategory` (`:46`), `books.last_page`/`page_count` (`:13-18`), `reading_history` (`:145`), `research_interests(domain,weight)` (`:298-304`).

### 3.2 Category gaps (A)
- New store method `mergeCategories(sourceId, targetId)`: one transaction; reject `sourceId === targetId`, missing ids, and target-descendant-of-source (cycle guard); `INSERT OR IGNORE` each `book_categories` link from source to target, delete source links, re-parent children (`categories.parent_id`), delete the source category row. Return `{movedBooks, movedChildren}`. No file/path changes. Existing CRUD (`main/store.js:2080-2331`) untouched.
- New IPC handlers in the existing category block (`main/ipc.js:1312-1323`), each registered exactly once:
  - `categories:merge` → `store.mergeCategories(sourceId, targetId)`
  - `categories:addBook` → additive single link `(categoryId, bookId)`; never replaces the set
  - `categories:removeBook` → removes one link `(categoryId, bookId)` only
  - `categories:assign` keeps its current replace-set semantics (`main/store.js:2531`).
- New preload bridge entries beside `preload.js:576-587`: `categories.merge(sourceId,targetId)`, `categories.addBook(categoryId,bookId)`, `categories.removeBook(categoryId,bookId)`, each `ipcRenderer.invoke` with the same channel/argument order.
- Fix `preload.js:735`: `libraryFavorites: (opts) => ipcRenderer.invoke('library:favorites', opts || {})`. `renderer/app.js:44` already passes `{sort, order}`; the dropped opts are the bug. Do not change other bridge entries.

### 3.3 Explorer module (B → C)
`window.AllBooksExplorer = { mount(host), destroy(), refresh() }` from `renderer/allbooks-explorer.js`; styles in `renderer/allbooks-explorer.css`. Dependency-free IIFE/UMD with **zero require-time DOM** (create nodes only inside `mount`). `mount(host)` is idempotent (calls `destroy()` first), mounts into `host` (the `#content` element or a child created by C), and stores its own root node. `destroy()` removes only nodes it created and releases only the graph session it owns. `refresh()` re-reads the current dataset/mode and is a no-op when unmounted.

Four local modes, switched by `data-ab-mode`: `hierarchy`, `graph`, `visual`, `discovery`. Do **not** mutate `renderer/explorer/contracts.js` (registry ids `grid/list/folders/categories/graph/timeline/insights` are read-only), and do not rely on the unreachable `insights` mode.

- **Hierarchy**: `window.flipbook.categories.tree({includeCounts:true})` and `categories.path(id)`; recursive tree with counts + breadcrumbs; drag/drop calls only `categories.addBook` / `categories.removeBook`; render real book links; no direct SQL.
- **Graph**: `window.KnowledgeGraph.mount(el, {scope:'library', embedded:true})` (`renderer/graph/view.js:1257-1278`). The engine has one module-level session; explorer calls `destroy()` on teardown and must not coexist with another graph surface. Zoom/pan/search/filters come from the existing engine; book clicks use its `openNode` → `TabManager.openBook` path. No new navigation code, no second graph implementation, no WebGL/Three.js.
- **Visual Grid**: `window.Library.bookCard`, `booksForLayout`, `thumbInto` (`renderer/library.js:1340-1364`) for cards; grouped by category sections with expand/collapse; lazy thumbnails via `IntersectionObserver`.
- **Discovery**: `window.flipbook.intelligence.recommendations` (`preload.js:1245`) guarded by `typeof`; render why/source/explainability; dismiss is local UI state only (no new persistence).
- **Cross-cutting**: one search box preferring `window.flipbook.searchUniversal(query, {}, {})` (`preload.js:733`) with fallback to the existing `search:query` bridge; apply **both** `sx-mark` and `search-highlight` classes to matched spans (class mismatch today). Bulk selection uses the existing bridged batch API (`preload.js:130` `explorer.batch({ids, op, value})`). Reports (uncategorized, duplicates, missing metadata) derive from `library:all` plus the existing bridged duplicates/detect API — **no new IPC**. Respect `prefers-reduced-motion`; lazy-render offscreen sections and thumbnails.

### 3.4 Hooks (C)
- Add exactly one toolbar button next to `#sortBtn` (`renderer/index.html:331-333`): `<button class="iconbtn" id="allbooksExploreBtn" ... aria-expanded="false" aria-controls="content">Explore</button>`. Also add one `<link>` for `renderer/allbooks-explorer.css` and one `<script>` for `renderer/allbooks-explorer.js` (Owner B's files); preserve all existing tags verbatim.
- `renderer/app.js`: click toggles the explorer. When opening, mount into `#content` and suppress the normal list paint **only while active**; when closing, call `window.AllBooksExplorer.destroy()` then re-run existing `loadView()` to restore grid/list. Do not alter `loadView()` internals. Guarded (`typeof window.AllBooksExplorer !== 'undefined'`) refresh calls may be added to existing post-mutation render hooks (`renderer/app.js:774-794`) when the explorer is active.
- `renderer/library.js:973-1066` layout dispatch stays intact. **Do not** register `data-layout="graph"` in this phase: the existing dispatch only produces grid/list branches, so the explorer panel is the sole graph host. Optional registration is explicitly declined as unsafe.
- Uncategorized book cards, cover tilt (`leon-vasari-effects.js`) and page-flip stay functional at all times.

### 3.5 Concepts (D)
In `main/search/semantic.js`, add new entries to `CONCEPTS` (`:48`) for `propulsion`, `rocket`, `propellant`, `combustion`, `nozzle`, `orbital` — terms must include rocket propulsion, solid rocket motor, propellant, combustion, nozzle, orbital mechanics, thrust, specific impulse, trajectory. Add matching `LINKS` (`:~110-138`) from `engineering`/`physics`/`spacecraft`. Keep every existing ring id, term and weight unchanged; do not alter matcher or scoring code. "solid propulsion" must expand through these rings to recalling related books.

## 4. Tests (E) and docs (F)
- New `test/allbooks-explorer.test.js` only. Source-contract assertions: five menu keys in `#sortMenu`; the three new `ipcMain.handle` channels and preload entries; `window.AllBooksExplorer` export surface (mount/destroy/refresh), the `Explore` button id, and absence of duplicate channel registrations. Use bounded lookahead from unique anchors, never bare global regexes; guard not-yet-landed files with `existsSync` + skip so partial trees stay green.
- Real store tests with `createStore(':memory:')` under the Electron-as-node runner (better-sqlite3 is built against Electron's ABI): each new sort key (direction + NULL-last + title tie-break + limit/offset), non-regression of existing sorts, `mergeCategories` happy path, cycle/self/missing-id rejection, and link/child reassignment with no file changes.
- New `docs/allbooks-explorer.md`: user guide for the four modes, menu keys, drag/drop semantics, and rollback notes.

## 5. Acceptance gates
1. `npm test` failure count does not increase over the pre-change baseline (recorded 2026-11-25: 1797 tests / 9 failures / 33 skipped).
2. 100% of tests in `test/allbooks-explorer.test.js` pass (skips only where the target file is genuinely absent at authoring time).
3. Zero original features removed: invariant files byte-identical; all pre-existing IPC channels and sort keys intact.
4. `node --check` on every new/changed JS file; grep proves each new channel registered exactly once.
5. App relaunched after renderer edits; Explore toggle, mode switch, graph book click and close→grid restore verified in the running app.

## 6. Rollback
Remove the one button + two tags (C), the three preload bridge lines and three IPC registrations (A); the new renderer module, CSS, sort branches, concept rings, tests and docs are inert or independently removable. No schema migration and no data loss.
