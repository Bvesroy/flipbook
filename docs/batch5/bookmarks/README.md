# Advanced Bookmarks & Reading Navigation — Feature 48 (Batch 5) Feature Manual

**Status at authoring time: CONTRACT-BACKED / IMPLEMENTATION PENDING.** This manual
is written against the binding [`Batch 5 contract`](../CONTRACT.md) v1.0. A
directory check at authoring time found **no** `main/batch5/bookmarks/**`,
`renderer/batch5/bookmarks/**` or `test/batch5/bookmarks/**` files; the feature is
being built in parallel by the core, UI and test agents. Everything below is
either fixed by the contract, observed in pre-existing code, or explicitly
marked as a design target of this manual. Nothing here is a claim of inspected,
running feature-48 code. See [`REPORT.md`](REPORT.md).

| Marker | Meaning |
| --- | --- |
| **CONTRACT** | Stated verbatim (or directly implied) by `docs/batch5/CONTRACT.md`; cited by line. |
| **PRESENT** | Observed in pre-existing code; cited by `path:line`. This layer is **not** to be replaced. |
| **MANUAL** | A concrete design specified here for the implementing agents; verify against the shipped module. |
| **PENDING** | Required by CONTRACT §9-48 but no implementation existed at authoring time. |
| **VERIFY** | The contract fixes the name but not the shape; confirm against the implementation. |

## Contents

1. [Scope, ownership and coexistence with the legacy table](#1-scope-ownership-and-coexistence-with-the-legacy-table)
2. [Feature reference — every bookmark capability](#2-feature-reference--every-bookmark-capability)
3. [Organization schemes: subject, course, project, topic](#3-organization-schemes-subject-course-project-topic)
4. [Cross-document navigation and normalized anchors](#4-cross-document-navigation-and-normalized-anchors)
5. [Data dictionary (`b5_bookmark`, `b5_bookmark_folder`)](#5-data-dictionary-b5_bookmark-b5_bookmark_folder)
6. [Op reference](#6-op-reference)
7. [Keyboard and accessibility](#7-keyboard-and-accessibility)
8. [Migration and rollback](#8-migration-and-rollback)
9. [Acceptance matrix — CONTRACT §9 feature 48](#9-acceptance-matrix--contract-9-feature-48)
10. [Pending items, stated plainly](#10-pending-items-stated-plainly)

---

## 1. Scope, ownership and coexistence with the legacy table

### 1.1 What this feature owns

- Feature key `bookmarks`; the docs role owns only `docs/batch5/bookmarks/**`
  (**CONTRACT** — [`CONTRACT.md:36`](../CONTRACT.md),
  [`CONTRACT.md:49`](../CONTRACT.md)). This manual changes no source file.
- Batch 5 is **additive only**: no pre-existing file may be deleted, renamed,
  simplified or rewritten except the four coordinator-owned seam files
  (**CONTRACT** — [`CONTRACT.md:9-11`](../CONTRACT.md),
  [`CONTRACT.md:64-68`](../CONTRACT.md)).
- Page-turn, paper, Leon Vasari effects and PanelUI selectors are sacred and
  must not be restyled (**CONTRACT** — [`CONTRACT.md:12-15`](../CONTRACT.md);
  repository `AGENTS.md`). A bookmark overlay must not wrap or intercept the
  page-flip surface in `renderer/tabs/document-pane.js`.
- The core module is `main/batch5/bookmarks/index.js`, exporting exactly
  `name`, `version`, `migrate(db)`, `createService(ctx)` and `registerIpc(...)`
  (**CONTRACT** — [`CONTRACT.md:77-87`](../CONTRACT.md)). The renderer is a
  self-contained IIFE mounted as `window.Batch5['bookmarks']`
  (**CONTRACT** — [`CONTRACT.md:114-126`](../CONTRACT.md)).

Expected file layout once the sibling agents land (all **PENDING**):

| Path | Owner | Purpose |
| --- | --- | --- |
| `main/batch5/bookmarks/index.js` (+ helper modules) | core | `migrate`, service, `batch5:bookmarks:*` handlers |
| `renderer/batch5/bookmarks/*.js`, `bookmarks.css` | ui | Scoped IIFE under `data-b5="bookmarks"` |
| `test/batch5/bookmarks/*.test.js` | test | `node:test` suites (happy path, invalid input, idempotency, preservation) |
| `docs/batch5/bookmarks/**` | docs | This manual, [`DATA-DICTIONARY.md`](DATA-DICTIONARY.md), [`REPORT.md`](REPORT.md) |

### 1.2 The legacy bookmarks layer is present and stays

Flipbook already ships a working, per-page bookmark feature. Feature 48 is a
**parallel subsystem**, not a replacement and not a migration of it.

| Aspect | Legacy layer (PRESENT) | Batch 5 feature 48 |
| --- | --- | --- |
| Storage | `bookmarks` table: `id`, `book_id NOT NULL REFERENCES books(id) ON DELETE CASCADE`, `page`, `label`, `created_at`, plus `UNIQUE (book_id, page)` (`main/store.js:122-129`) | New `b5_bookmark` table (**CONTRACT** names it at [`CONTRACT.md:95`](../CONTRACT.md)); folder table `b5_bookmark_folder` (**MANUAL**, see §5) |
| One per page? | Yes — the unique index enforces one bookmark per `(book_id, page)`; `addBookmark` returns the existing id on a repeat (`main/store.js:1926-1928`) | **MANUAL / VERIFY** — no such unique constraint is required by the contract; multiple named marks on one page are a design goal |
| Identity | Integer `id`; page-based dedupe | Integer `id` plus stable external key (**MANUAL**) |
| Deleting a book | Row is `CASCADE`-deleted (`main/store.js:124`) | `book_id ... ON DELETE SET NULL` (**CONTRACT** — [`CONTRACT.md:98`](../CONTRACT.md)); the bookmark row survives with a stale anchor |
| Store methods | `addBookmark`, `getBookmarkByPage`, `listBookmarks`, `removeBookmark`, `removeBookmarkByPage`, `toggleBookmark` (`main/store.js:1923-1961`); invalid page throws `Valid page number is required` (`main/store.js:1925,1953`; tested in `test/layout-sorting-bookmarks.test.js:269-288`) | **CONTRACT** exposes only `list` / `upsert` / `navigate` at [`CONTRACT.md:180`](../CONTRACT.md); richer CRUD is **PENDING / VERIFY** (§6) |
| IPC | `bookmarks:add`, `:list`, `:remove`, `:removeByPage`, `:toggle`, `:getForPage` (`main/ipc.js:2434-2439`) | `batch5:bookmarks:*` only (**CONTRACT** — [`CONTRACT.md:103-107`](../CONTRACT.md)); never register an unprefixed channel |
| Renderer bridge | `window.flipbook.addBookmark/listBookmarks/removeBookmark/toggleBookmark/getBookmarkForPage` and `window.flipbook.bookmarks.*` (`preload.js:790-802`); side panel in `renderer/panel.js:16-75`, toolbar toggle in `renderer/viewer.js:1032-1161` | `window.batch5.call(op, payload)` (**CONTRACT** — [`CONTRACT.md:148-158`](../CONTRACT.md)) |
| Shortcut | `⌘⇧B` = "Add bookmark" (`renderer/index.html:420`; reserved in `renderer/annotate/shortcuts.js:97`) | Any binding must avoid a duplicate; see §7 |

Coexistence rules (**CONTRACT** where cited, **MANUAL** otherwise):

1. `migrate(db)` must issue `CREATE TABLE IF NOT EXISTS` only and must not
   `ALTER` the legacy `bookmarks` table (**CONTRACT** —
   [`CONTRACT.md:83,91-93`](../CONTRACT.md)).
2. No legacy method, IPC channel, preload bridge or panel file is edited. The
   legacy API keeps working exactly as before.
3. Feature 48 writes only to `b5_bookmark` / `b5_bookmark_folder`. It must not
   insert into, delete from or reinterpret rows in the legacy table.
4. No automatic import, backfill or "sync" between the two tables is defined by
   the contract (**PENDING / VERIFY**). An importer, if one is added, must be
   additive, idempotent and opt-in; it must never overwrite a legacy row or a
   user label. Do not present legacy marks as Batch 5 marks until such an
   importer is confirmed.
5. Other features that need bookmarks must use the documented Batch 5 ops, not
   import this module (**CONTRACT** — [`CONTRACT.md:166-168`](../CONTRACT.md)).
   The pre-existing research surface already calls
   `window.flipbook.bookmarks.toggle` (`renderer/research.js:561-564`); that is
   the legacy path and must keep resolving to the legacy handler.
6. Backup/export already includes legacy bookmarks
   (`main/backup-service.js:359,476`; UI copy at `renderer/backup-ui.js:57`).
   Whether `b5_bookmark` rows are included in a backup is **PENDING / VERIFY** —
   do not claim backup coverage for the new table without inspecting the
   exporter.

## 2. Feature reference — every bookmark capability

The acceptance list is CONTRACT §9 feature 48
([`CONTRACT.md:247-249`](../CONTRACT.md)): *named/colored/folders/tags/notes/
search/recent/history/restore-last-position/chapter/equation/figure/reference*,
organized by subject/course/project/topic, with cross-document navigation. Each
capability below is mapped to a storage column and an op; **all are PENDING**
until the sibling agents land their modules.

### 2.1 Named bookmarks

**CONTRACT** — "named" is required. **MANUAL** — the user-visible name is
`label` in `b5_bookmark`; unlike the legacy table it is not constrained to one
per page. An empty name falls back to a generated `Page N` title, matching the
legacy default (`main/store.js:1928`). Names are normalized with `asString`
(collapses whitespace, trims, caps length) from
[`main/batch5/contract.js:41-46`](../../../main/batch5/contract.js). **PENDING.**

### 2.2 Colored bookmarks

**CONTRACT** — "colored" is required. **MANUAL** — `color` stores a palette id
or a validated `#rrggbb`. Reuse the established tab colour vocabulary
(`red orange yellow green blue purple pink teal grey`,
`renderer/tabs/tab-model.js:35-57`) so the choice does not invent a second
palette; an out-of-vocabulary value is rejected rather than silently coerced,
consistent with the drawing-studio and sticky-notes manuals. Colour is an
accent, never the sole carrier of meaning (§7). **PENDING — palette is a design
proposal, VERIFY against implementation.**

### 2.3 Folders

**CONTRACT** — "folders" is required; the contract names only `b5_bookmark`,
not a folder table. **MANUAL** — one row per folder in `b5_bookmark_folder`,
with a nullable self-parent for nesting and a `kind` discriminator for the four
organization schemes in §3. A bookmark's `folder_id` is nullable and
`ON DELETE SET NULL`: deleting a folder unfiles its bookmarks rather than
deleting them. Only one folder per bookmark is stored; multiple schemes are
represented by tags (§2.4). **PENDING — table name and shape VERIFY against
`migrate(db)`.**

### 2.4 Tags

**CONTRACT** — "tags" is required. **MANUAL** — `tags` is a TEXT JSON object
`{ "version": 1, "tags": [ { "id", "label" } ] }` (full shape in
[`DATA-DICTIONARY.md`](DATA-DICTIONARY.md)). Labels are trimmed and
de-duplicated case-insensitively; ids are stable so a rename does not break a
filter. Tags are the many-to-many axis used for subject/course/project/topic
schemes that a single folder cannot express. **PENDING.**

### 2.5 Notes

**CONTRACT** — "notes" is required. **MANUAL** — `note` is plain text capped
at 20 000 chars by the same rule `parsePageRef` applies to free text
([`main/batch5/contract.js:86-88`](../../../main/batch5/contract.js)); it is
escaped on render and is distinct from feature 44's rich-text `b5_note` and
from the legacy `notes` table (`main/store.js:130-136`). Do not route a
bookmark note through either. **PENDING.**

### 2.6 Search

**CONTRACT** — "search" is required. **MANUAL** — search is a **view filter**
over the `list` result, matching name, tags, note, chapter/section and any
verbatim `quote`; it is case-insensitive and debounced (~120 ms follows the
existing note precedent). It never deletes, reorders or rewrites stored rows.
No `batch5:bookmarks:search` op is guaranteed by the contract — a server-side
query parameter is **PENDING / VERIFY**. **PENDING.**

### 2.7 Recent

**CONTRACT** — "recent" is required. **MANUAL** — `last_visited_at` on the
bookmark row orders a bounded recent list; it is written only by the
`navigate` op, never by a plain `upsert`, so editing a bookmark does not make
it look recently visited. A library-wide "recently used bookmarks" view reads
the same column across rows. **PENDING — no recent op is defined by the
contract.**

### 2.8 History

**CONTRACT** — "history" is required. **MANUAL** — `visits_json` holds a
bounded, append-only array of visit records
(`{ at, from, to }`) for that bookmark; it is the per-bookmark history. A
library-wide navigation history may need a separate `b5_bookmark_visit` table;
that table is **PENDING / VERIFY** and is not guaranteed by the contract. This
feature's history is separate from reading history, which is PRESENT in
`reading_history` (`main/store.js:1082-1099`, methods at
`main/store.js:1898-1920`) and must not be written by feature 48.
**PENDING.**

### 2.9 Restore last position

**CONTRACT** — "restore-last-position" is required.
**PRESENT** — the app already reconstructs a resume point: `resumePoint(bookId)`
returns the most recent `reading_history` page, then `books.last_page`, then
page 1, with a `from` field of `history | last_page | default`
(`main/store.js:1911-1920`; bridge `window.flipbook.resumePoint` at
`preload.js:745`). **MANUAL** — feature 48 must not build a second position
store: its `navigate` result is a location reference that the caller feeds to
`batch5:workspace-tabs:openAt` ([`CONTRACT.md:173`](../CONTRACT.md)). Whether
the service calls `resumePoint` itself or only returns a stored location is
**PENDING / VERIFY**. **PENDING** for the Batch 5 op.

### 2.10 Chapter marks

**CONTRACT** — "chapter" is required. **MANUAL** — `kind = 'chapter'` and the
`anchor.chapter` / `anchor.section` fields of the shared location reference
([`CONTRACT.md:184-187`](../CONTRACT.md)). A chapter mark may omit `rect`; it
anchors through `bookId` + `page` + chapter label. Chapter labels are free text,
capped by `asString(..., 500)` (`main/batch5/contract.js:84-85`).
**PENDING.**

### 2.11 Equation marks

**CONTRACT** — "equation" is required. **MANUAL** — `kind = 'equation'` with a
normalized `anchor.rect` around the equation and an optional verbatim `quote`
of the formula. The rect is 0..1 on the original PDF page, so it survives zoom
and resize (§4). **PENDING.**

### 2.12 Figure marks

**CONTRACT** — "figure" is required. **MANUAL** — `kind = 'figure'`, same
normalized-rect anchoring as an equation mark, with `label` used as the figure
caption when the user supplies one. **PENDING.**

### 2.13 Reference marks

**CONTRACT** — "reference" is required. **MANUAL** — `kind = 'reference'` marks
a citation or bibliography entry. It may carry a `target` object for
cross-document navigation (§4) and a verbatim `quote`; any quote must be stored
source text, never AI prose (**CONTRACT** §6 —
[`CONTRACT.md:189-199`](../CONTRACT.md)). **PENDING.**

### 2.14 Capability-to-storage summary

| Capability | Column / JSON | Contract-backed? |
| --- | --- | --- |
| named | `label` | Name required; column MANUAL |
| colored | `color` | Capability required; vocabulary MANUAL |
| folders | `b5_bookmark_folder`, `folder_id` | Capability required; table MANUAL |
| tags | `tags` JSON | Capability required; shape MANUAL |
| notes | `note` | Capability required; plain-text cap from shared helper |
| search | view filter over `list` | Capability required; no search op guaranteed |
| recent | `last_visited_at` | Capability required; no recent op guaranteed |
| history | `visits_json` (+ optional visit table) | Capability required; shape MANUAL |
| restore last position | `navigate` result → `workspace-tabs:openAt`; reuse `resumePoint` | Capability required; op names CONTRACT |
| chapter | `kind`, `anchor.chapter/section` | Capability required; enum MANUAL |
| equation | `kind`, `anchor.rect`, `quote` | Capability required; enum MANUAL |
| figure | `kind`, `anchor.rect` | Capability required; enum MANUAL |
| reference | `kind`, `target`, `quote` | Capability required; enum MANUAL |

## 3. Organization schemes: subject, course, project, topic

**CONTRACT** — organizing bookmarks by *subject / course / project / topic* is
required ([`CONTRACT.md:248-249`](../CONTRACT.md)). **MANUAL** — the contract
does not prescribe how; this manual maps the four schemes onto folders and
tags:

- **Folders** are a single, hierarchical home for a bookmark (`folder_id`,
  with `b5_bookmark_folder.parent_id` for nesting). Use a folder when a mark
  belongs in exactly one place in a tree.
- **Tags** are many-to-many. Use a tag when a mark crosses schemes — the same
  equation can be tagged `subject:math`, `course:stat-mech` and
  `topic:partition-functions`.
- `folder.kind` records which scheme a folder implements
  (`subject | course | project | topic | custom`); tags are free-form but the
  same prefixes are recommended. Nothing in the core should enforce the prefix
  — it is a convention, not a constraint.

### 3.1 By subject

Example: a physics reading library.

```
Subject: Astrophysics (folder)
  ├─ Planck 2018 results — chapter mark "Cosmological parameters"
  ├─ Star formation — figure mark "IMF slope"
  └─ tags: subject:astro, topic:cmb
Subject: Mathematics (folder)
  ├─ Measure theory — equation mark "Radon–Nikodym derivative"
  └─ tags: subject:math, topic:measure-theory
```

### 3.2 By course

Example: a semester's material, possibly spanning several PDFs.

```
Course: STAT 510 — Asymptotics (folder)
  ├─ Lecture 4 — chapter "Delta method"
  ├─ homework.pdf — reference mark "Problem 3 solution"
  └─ tags: course:stat510, topic:delta-method, to-reread
```

### 3.3 By project

Example: a writing or research project.

```
Project: Literature review (folder)
  ├─ paper A — reference mark "key claim"
  ├─ paper B — figure mark "comparison plot"
  └─ tags: project:lit-review, status:to-cite
```

### 3.4 By topic

Example: a cross-book concept axis best expressed as tags.

```
tags: topic:bayes, topic:priors
  ├─ book 1 p. 7 — equation mark "posterior update"
  └─ book 2 p. 112 — reference mark "prior elicitation"
```

Switching the active scheme is a renderer view choice over the same rows; it
must not rewrite `folder_id` or tags. **PENDING** — folder CRUD and scheme
switching need ops beyond the three contract-guaranteed ones (§6).

## 4. Cross-document navigation and normalized anchors

**CONTRACT** — the `navigate` op is one of the three bookmark ops
([`CONTRACT.md:180`](../CONTRACT.md)), and every cross-feature location is the
plain object below ([`CONTRACT.md:184-187`](../CONTRACT.md)):

```json
{
  "bookId": 42,
  "page": 7,
  "chapter": "Introduction",
  "section": "2.1",
  "quote": "verbatim stored passage",
  "rect": { "x": 0.12, "y": 0.34, "w": 0.5, "h": 0.08 },
  "note": "optional note"
}
```

Rules:

1. **Normalized coordinates.** `rect.x/y/w/h` are 0..1 relative to the
   **original PDF page**, so a mark survives zoom, resize, split panes and
   window changes. Never store current-zoom pixels (**CONTRACT** —
   [`CONTRACT.md:186-187`](../CONTRACT.md)).
2. **Reuse the shared normalizer.** `parsePageRef` in
   [`main/batch5/contract.js:77-103`](../../../main/batch5/contract.js) clamps
   `x/y/w/h` to `[0,1]`, caps `w <= 1 - x` and `h <= 1 - y`, drops the whole
   rect if any component is absent, rounds `page` to a one-based integer capped
   at 1 000 000 and caps `quote` / `note` at 20 000 chars. Do not hand-roll
   coordinate math.
3. **Cross-document target.** "Cross-document" means the navigation target's
   `bookId` differs from the bookmark's own `book_id`. **MANUAL** — store that
   target in the bookmark's `target` JSON object (§5) and navigate through
   `batch5:workspace-tabs:openAt` with `{ bookId, page, quote, pane }`
   (**CONTRACT** — [`CONTRACT.md:173`](../CONTRACT.md)). The source bookmark
   row is never mutated by navigation except for `last_visited_at` and
   `visits_json` (§2.7, §2.8).
4. **Pane and focus.** `pane` on `openAt` selects the destination pane; the
   feature must not assume a single-pane reader. Feature 42 owns split layout
   state through `batch5:split-view:state` / `:setLayout`
   ([`CONTRACT.md:174`](../CONTRACT.md)); feature 48 reads nothing from its
   files directly.
5. **Failure behaviour.** **CONTRACT** — every `call` may be rejected (app
   closing, modal error); degrade quietly with an in-memory fallback where
   sensible ([`CONTRACT.md:162-163`](../CONTRACT.md)). A stale `book_id` after
   `ON DELETE SET NULL` has no valid document: do not attempt navigation and
   show an honest "source document removed" state.
6. **Source grounding.** A `quote` carried into a mark or a cross-link must be
   a verbatim stored passage; inference text must never be attributed as a book
   quotation (**CONTRACT** — [`CONTRACT.md:189-199`](../CONTRACT.md)).

## 5. Data dictionary (`b5_bookmark`, `b5_bookmark_folder`)

Full column tables, JSON schemas, row examples and the legacy-column map are in
[`DATA-DICTIONARY.md`](DATA-DICTIONARY.md). Summary:

- **CONTRACT** — every new table carries `id INTEGER PRIMARY KEY AUTOINCREMENT`,
  `created_at TEXT NOT NULL DEFAULT (datetime('now'))`, `updated_at TEXT`, and
  where it points at a book, `book_id INTEGER REFERENCES books(id) ON DELETE
  SET NULL`; complex values are TEXT JSON with a documented schema
  ([`CONTRACT.md:92-99`](../CONTRACT.md)). `migrate(db)` is idempotent
  `CREATE TABLE IF NOT EXISTS` only and must not `ALTER` any pre-existing table
  ([`CONTRACT.md:83,91-93`](../CONTRACT.md)).
- **`b5_bookmark`** — name is CONTRACT ([`CONTRACT.md:95`](../CONTRACT.md));
  columns are **MANUAL**. One row per bookmark, with `book_id` (nullable FK),
  `page`, `label`, `color`, `kind`, `folder_id`, `anchor` JSON, `target` JSON,
  `tags` JSON, `note`, `visits_json`, `last_visited_at` and `visit_count`.
- **`b5_bookmark_folder`** — table name and columns are **MANUAL** (the contract
  names `b5_bookmark` only). One row per folder, with a nullable self-parent,
  `kind` for subject/course/project/topic, `name`, `color` and `position`.
- **Location refs** use the contract object in §4; `anchor` stores that object.
- **Legacy `bookmarks`** is untouched. Note the deliberate difference: legacy
  `book_id` is `NOT NULL ... ON DELETE CASCADE` (`main/store.js:124`) while the
  Batch 5 FK is nullable `ON DELETE SET NULL` — a deleted book preserves the
  Batch 5 mark with a stale anchor, so the renderer must refuse to navigate it.

## 6. Op reference

Transport (**CONTRACT** — [`CONTRACT.md:146-160`](../CONTRACT.md)): the renderer
calls `window.batch5.call(op, payload)` → `ipcRenderer.invoke('batch5:call', op,
payload)`. The main registry validates `op` against a whitelist built from
registered feature modules; unknown ops reject with `Unknown batch5 op`.
`window.batch5.onEvent` subscribes to `batch5:event`; `window.batch5.ready()`
reports readiness.

### 6.1 Contract-guaranteed ops

| Op | Purpose | Notes |
| --- | --- | --- |
| `batch5:bookmarks:list` | List bookmarks. | Name fixed at [`CONTRACT.md:180`](../CONTRACT.md). Payload/filter shape **VERIFY**; expect at least an optional `bookId`, `folderId`, `tag` or `kind` filter, but only the name is binding. |
| `batch5:bookmarks:upsert` | Create or update a bookmark. | Name fixed. Throw on invalid input; return a plain value on success ([`CONTRACT.md:105-106`](../CONTRACT.md)). Merge semantics are **VERIFY**. |
| `batch5:bookmarks:navigate` | Resolve a bookmark to a navigation target. | Name fixed. Returns a location ref consumable by `workspace-tabs:openAt` (**MANUAL**); exact return shape **VERIFY**. |

Only these three `batch5:bookmarks:*` channels are guaranteed. Registering a
second `ipcMain.handle` on an occupied channel throws at runtime and breaks
startup (**CONTRACT** — [`CONTRACT.md:107`](../CONTRACT.md)).
Legacy `bookmarks:*` channels (`main/ipc.js:2434-2439`) are a **different
namespace** and must not be re-registered by this feature.

### 6.2 Proposed ops — PENDING / VERIFY

The following are **MANUAL proposals**, not contract guarantees. Each rejects
with `Unknown batch5 op` unless the core agent registers it. They are the ops
the acceptance list in §2 implies; without them the corresponding capability
must be implemented as a renderer view over `list` + `upsert`.

| Op (proposed) | Purpose | Covers |
| --- | --- | --- |
| `batch5:bookmarks:remove` | Delete one bookmark by id (or neutral `{removed:false}` for an absent id). | CRUD completeness |
| `batch5:bookmarks:folders` / `:folderUpsert` / `:folderRemove` | Folder list and CRUD. | §2.3, §3 |
| `batch5:bookmarks:setTags` | Replace tags on one bookmark. | §2.4 |
| `batch5:bookmarks:search` | Server-side query over name/tags/note/quote. | §2.6 |
| `batch5:bookmarks:recent` | Bounded recently-visited list. | §2.7 |
| `batch5:bookmarks:history` / `:restore` | Visit history and position restore. | §2.8, §2.9 |

### 6.3 Cross-feature ops consumed

| Op | Used for | Source |
| --- | --- | --- |
| `batch5:workspace-tabs:openAt` `{bookId, page, quote, pane}` | Open/focus the destination of `navigate`, including a different document. | [`CONTRACT.md:173`](../CONTRACT.md) |
| `batch5:split-view:state` / `:setLayout` | Read/choose the destination pane; never mutate another feature's files. | [`CONTRACT.md:174`](../CONTRACT.md) |
| `batch5:cross-links:neighbors` | Related bookmarks/passages with user confirmation; never auto-merge unrelated marks. | [`CONTRACT.md:178`](../CONTRACT.md) |
| `batch5:reading-trails:upsert` | Add a bookmark location to a trail. | [`CONTRACT.md:182`](../CONTRACT.md) |

Caller rules (**CONTRACT** — [`CONTRACT.md:162-163,166-168`](../CONTRACT.md)):
treat every call as potentially rejected; use `window.Batch5Util` helpers
(`el`, `esc`/`escapeHtml`, `on`, `off`, `debounce`, `throttle`, `clamp`, `uid`,
`deepClone`, `featureRoot` — `renderer/batch5/contract.js:8-139`) rather than
duplicating them; `init(ctx)` must be idempotent and must not throw when the
reader is closed, and `destroy()` must remove all created DOM/listeners.

## 7. Keyboard and accessibility

**CONTRACT** — DOM is scoped under `data-b5="bookmarks"` with a `b5-` CSS class
prefix; untrusted text is escaped (no `innerHTML` with untrusted input, no
`eval`); listeners on `window`/`document` are removed in `destroy()`
([`CONTRACT.md:131-139`](../CONTRACT.md)). The bindings below are **MANUAL**
targets, pending renderer verification.

| Action | Proposed binding | Accessibility note |
| --- | --- | --- |
| Toggle bookmark at current page | **do not reuse `⌘⇧B`** | PRESENT: `⌘⇧B` is the legacy "Add bookmark" shortcut (`renderer/index.html:420`, `renderer/annotate/shortcuts.js:97`). Rebinding it would double-fire or steal a working action. Pick a new chord and **VERIFY** it against the app's reserved accelerator list. |
| Focus the bookmark tree | `Tab` | `role="tree"` with a named `aria-label`; visible focus ring. |
| Move between folders/marks | `↑` / `↓`; `→` expand, `←` collapse | `role="group"` + `aria-expanded`; roving `tabindex`. |
| Open selected bookmark | `Enter` | Announce destination ("Page 7 of Title") via a polite live region. |
| Create bookmark from current page | (new chord, **PENDING**) | Announce saved name/page; never overwrite an existing name silently. |
| Rename | `F2` or `Enter` on focused mark | Input has an accessible label; `Escape` cancels, `Enter` commits. |
| Recolor / retag | Context menu, keyboard-reachable | State is not colour-only: swatches carry `aria-label`/`title` and a text tag. |
| Search | `⌘/Ctrl+F` inside the panel, scoped to the panel | **VERIFY** no clash with the app's global find; debounce input. |
| Delete | `Delete` / `Backspace` when focused | Announce deletion; undoable if the host exposes undo. |

Additional **MANUAL** requirements: every control operable without a pointer;
`aria-live="polite"` status region for save/open/delete/search results;
sufficient contrast for folder/mark labels and colour chips (WCAG 2.2 AA);
target size at least 24×24 CSS px; respect `prefers-reduced-motion: reduce`
by making reveal/highlight animations instant; do not restyle page-turn,
paper, Leon Vasari or PanelUI selectors protected by
[`CONTRACT.md:12`](../CONTRACT.md) and `AGENTS.md`.

## 8. Migration and rollback

**CONTRACT** — `migrate(db)` is idempotent `CREATE TABLE IF NOT EXISTS` only; it
must not `ALTER` any pre-existing table ([`CONTRACT.md:83,91-93`](../CONTRACT.md)).
No existing file may be edited except the coordinator's seam files
([`CONTRACT.md:1-5,64-68`](../CONTRACT.md)).

- **Migration:** on startup the core module creates `b5_bookmark` and (if
  adopted) `b5_bookmark_folder` when absent. The legacy `bookmarks` table, its
  unique index, its store methods and its IPC handlers are left byte-identical.
  Re-running migration is a no-op. **PENDING** — confirm idempotency against
  the shipped `migrate`.
- **Additive activation:** the feature becomes live through registration lines
  owned by the coordinator (`main/batch5/index.js`,
  `renderer/batch5/bootstrap.js`, preload/IPC seam). This is the repo's
  established reversible-subsystem precedent (`docs/ldr/architecture.md:94-99`).
- **Rollback:** remove only those registration lines. The `batch5:bookmarks:*`
  ops become unregistered and the IIFE is never mounted — the subsystem is
  inert. The tables remain on disk with user data intact. Dropping them is a
  separate, explicit, user-approved data operation, **not** part of a code
  rollback. Do not delete or rename other features' files and perform no
  destructive git operations (`checkout`, `reset`, `revert`, `clean`, stash or
  branch switching — [`CONTRACT.md:16-18`](../CONTRACT.md)).
- **Data safety:** deleting a book nulls `b5_bookmark.book_id`
  (`ON DELETE SET NULL`, [`CONTRACT.md:98`](../CONTRACT.md)); the row keeps its
  content but its anchor is stale and must not be navigated. Deleting a folder
  nulls `folder_id`, so a bookmark is unfiled, not destroyed.
- **Legacy divergence:** legacy and Batch 5 bookmarks coexist with different
  delete semantics (`CASCADE` vs `SET NULL`). Do not write a "cleanup" job that
  reconciles them; that would violate additive-only and risk data loss.

## 9. Acceptance matrix — CONTRACT §9 feature 48

Source: [`CONTRACT.md:247-249`](../CONTRACT.md). At authoring time **every
implementation row is PENDING** (no batch-5 bookmarks source existed and no
tests were run). "Documented" points to the section specifying the behaviour.

| # | §9 criterion (verbatim where named) | Documented | Status |
| --- | --- | --- | --- |
| 1 | named | §2.1, §5 `label` | PENDING — column + normalization VERIFY |
| 2 | colored | §2.2, §5 `color` | PENDING — palette VERIFY |
| 3 | folders | §2.3, §5 `b5_bookmark_folder` | PENDING — table name/shape VERIFY |
| 4 | tags | §2.4, §5 `tags` JSON | PENDING — shape VERIFY |
| 5 | notes | §2.5, §5 `note` | PENDING — plain-text cap VERIFY |
| 6 | search | §2.6, §6.2 | PENDING — no search op guaranteed |
| 7 | recent | §2.7, §5 `last_visited_at` | PENDING — no recent op guaranteed |
| 8 | history | §2.8, §5 `visits_json` | PENDING — optional visit table VERIFY |
| 9 | restore-last-position | §2.9, §4, `navigate` → `openAt` | PENDING — reuse PRESENT `resumePoint`; op VERIFY |
| 10 | chapter | §2.10, §5 `kind` / `anchor` | PENDING — enum VERIFY |
| 11 | equation | §2.11, §5 `kind` / `anchor.rect` | PENDING — enum VERIFY |
| 12 | figure | §2.12, §5 `kind` / `anchor.rect` | PENDING — enum VERIFY |
| 13 | reference | §2.13, §5 `kind` / `target` | PENDING — enum VERIFY |
| 14 | organize by subject/course/project/topic | §3, `folder.kind` + tags | PENDING — scheme is MANUAL |
| 15 | cross-document navigation | §4, `navigate` + `openAt` | PENDING — op names CONTRACT, shapes VERIFY |
| 16 | data dictionary + namespaced ops | §5, §6, [`DATA-DICTIONARY.md`](DATA-DICTIONARY.md) | PENDING — migration + 3 IPC channels VERIFY |
| 17 | normalized anchors (no zoom pixels) | §4, shared `parsePageRef` | PENDING — reuse VERIFY |
| 18 | scoped DOM / escaped text / clean destroy | §7, §6.3 | PENDING — renderer contract VERIFY |
| 19 | coexistence with legacy table | §1.2, §8 | PENDING — no edits to legacy layer VERIFY |

## 10. Pending items, stated plainly

- No `main/batch5/bookmarks/**`, `renderer/batch5/bookmarks/**` or
  `test/batch5/bookmarks/**` files existed at authoring time. Every **PENDING**
  row above is unverified, not a claim of delivery.
- The contract fixes op **names** and the module shape but not parameter or
  return schemas. All JSON shapes in §5 and
  [`DATA-DICTIONARY.md`](DATA-DICTIONARY.md) are this manual's specification for
  the core agent and must be confirmed against the implementation.
- Only `list` / `upsert` / `navigate` are contract-guaranteed. Folders, tags,
  search, recent, history, restore and remove need further ops or a
  view-only renderer implementation; the proposed ops in §6.2 are not
  guaranteed to exist.
- `b5_bookmark_folder` is a manual table proposal; the contract names only
  `b5_bookmark`. The final name comes from `migrate(db)`.
- The four organization schemes and the colour palette are design
  conventions, not contract requirements.
- `⌘⇧B` is already bound to the legacy "Add bookmark" action; a Batch 5
  shortcut must use a different chord and be checked against the app's
  reserved accelerators.
- Backup/export coverage for `b5_bookmark` is unverified; the existing backup
  exporter covers the legacy `bookmarks` table only as observed at
  `main/backup-service.js:359,476`.
- No application tests were run for this manual. Verification performed was
  reading the contract, the coordinator helpers, the legacy store/IPC/preload
  code, the bookmark panel renderer and the existing batch-5 docs.

## Appendix — source references

| Topic | Reference |
| --- | --- |
| Invariants / no destructive git | `docs/batch5/CONTRACT.md:7-24` |
| Ownership matrix | `docs/batch5/CONTRACT.md:25-40` |
| Core / renderer / IPC contracts | `docs/batch5/CONTRACT.md:77-163` |
| Data-sharing ops + normalized coordinates | `docs/batch5/CONTRACT.md:166-187` |
| Source-grounding rule | `docs/batch5/CONTRACT.md:189-199` |
| Testing / evidence contracts | `docs/batch5/CONTRACT.md:201-217` |
| Feature 48 criteria | `docs/batch5/CONTRACT.md:247-249` |
| Shared main helpers | `main/batch5/contract.js:24-127` |
| Shared renderer helpers | `renderer/batch5/contract.js:8-139` |
| Legacy bookmark schema + index | `main/store.js:122-129` |
| Legacy bookmark methods | `main/store.js:1923-1961` |
| Legacy bookmark IPC + bridge | `main/ipc.js:2434-2439`; `preload.js:790-802` |
| Legacy bookmark panel + shortcut | `renderer/panel.js:16-75`; `renderer/index.html:420`; `renderer/annotate/shortcuts.js:97` |
| Resume point + reading history | `main/store.js:1082-1099,1898-1920`; `preload.js:744-745` |
| Backup coverage (legacy) | `main/backup-service.js:359,476`; `renderer/backup-ui.js:57` |
| Tab colour vocabulary | `renderer/tabs/tab-model.js:27,35-57` |
