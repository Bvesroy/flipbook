# Changelog — Learn section

All changes below are additive. Nothing in the reader, page-turn engine, tabs,
themes, settings, shelves, annotations, knowledge graph or journal was removed,
renamed or disabled.

## New: Learn section

- **Learn navigation entry**, placed directly below Home, with its own icon.
- **Learn dashboard**: courses, learning folders, books finished, library totals,
  continue-learning, my courses, my folders, categories, recently opened, reading
  progress.
- **Categories** (custom): create, rename, recolour, set icon and cover, add courses,
  folders and books, delete without touching books.
- **Learning folders**: unlimited nesting, folder tree, breadcrumbs, sub-folder
  chips, grid/list layouts, custom or automatic ordering.
- **Courses**: an ordered reading path with numbered rows, optional section labels,
  per-book completion, resume, drag reorder and Alt+Arrow keyboard reorder.
- **Progress**: reader page progress is folded into Learn automatically; a manual
  completion is never undone by a later page turn (MAX semantics); each surface shows
  `completed / total · percent`.
- **Covers**: 12 built-in presets plus uploaded images, stored under
  `userData/learn/covers`.

## New: main process

- `main/learn/schema.js` — 8 additive tables (`learn_meta`, `learn_categories`,
  `learn_folders`, `learn_folder_books`, `learn_category_books`, `learn_courses`,
  `learn_course_books`, `learn_progress`), idempotent and versioned
  (`learn.schema`).
- `main/learn/store.js` — CRUD, dense reordering, folder nesting, course sequencing,
  progress folding, dashboard summary.
- `main/learn/contracts.js` — `FLIPBOOK_LEARN` bundle format, version `1.0.0`,
  validators, normalisers, stable book keys.
- `main/learn/transfer.js` — scoped export, checksummed bundles, merge and replace
  imports that resolve books by content key and never create one.
- `main/learn/service.js`, `main/learn/ipc.js`, `main/learn/index.js` — service,
  41 `learn:*` channels, `learn:changed` broadcast.
- `main/ipc.js` — constructs the Learn service, registers its IPC, records reader
  progress through `noteBookProgress`, passes Learn to backup and restore.
- `main/backup-service.js` — writes `data/learn.json` into backups (with its
  checksum) and imports it during restore step 15.

## New: preload

- `flipbook.learn` — dashboard, categories, folders, courses, progress, touch,
  covers, export/import/validate and `onChanged`.

## New: renderer

- `renderer/learn/learn-core.js` — element helpers, icons, toasts, cover painting,
  meters, modal, library picker, cover preset picker.
- `renderer/learn/learn-dashboard.js` — dashboard surfaces.
- `renderer/learn/learn-folders.js` — folder tree and contents.
- `renderer/learn/learn-courses.js` — course page and course form.
- `renderer/learn/learn-sortable.js` — pointer drag reorder with FLIP, keyboard
  reorder, folder drop targets.
- `renderer/learn/learn-view.js` — view controller and every mutation action.
- `renderer/learn/learn.css`, `renderer/learn/learn-detail.css` — dashboard and
  detail styling for both themes, with the 12 cover presets.
- `renderer/store.js` — `learnSurface`, `learnFolderId`, `learnCourseId`,
  `learnCategoryId` in state, snapshot and navigation.
- `renderer/app.js` — Learn branch in `loadView`, no library slice for Learn.
- `renderer/library.js` — Learn rendering, chrome titles, nav bar sync.
- `renderer/index.html` — Learn stylesheets, nav item and module scripts.
- `renderer/icons.js` — `graduation`, `atom`, `orbit`, `layers`, `grip`, `image`,
  `upload`, `chart`, `cpu`, `brain`, `math`, `rocket`.

## New: navigation motion

- `renderer/nav/nav-motion.css`, `renderer/nav/nav-motion.js`.
- Single rail element marking the active row, moved with `translate3d` + `scaleY`
  only (no layout property is animated).
- Learn nav row gradient, inset ring and one-shot hover sheen.
- Pointer-tracked radial highlight and a 2–3° tilt, written inside one
  `requestAnimationFrame`, fine pointers only.
- Directional content entrance (`nav-sheet-down` / `nav-sheet-up`) driven by a
  one-frame `data-nav-dir`, cleared after 420 ms.
- `prefers-reduced-motion: reduce` cuts every transition and animation and skips the
  rail animation entirely.

## Fixed during this work

- Renderer pinned at ~100% CPU with a blank window: a `MutationObserver` in
  `nav-motion.js` was reacting to the rail's own class and `aria-current` writes and
  scheduling itself forever. The observer was removed; `app.js#renderSidebar` now
  drives `NavMotion.sync()`. Idle renderer CPU is 0.0%.
- Dashboard cards rendered ~105 px tall with the cover clipped over the title: the
  cover's paint was being applied to the card's own cover box, which made it
  absolutely positioned and removed its height from the layout. Covers now paint
  onto an inner canvas, and card covers have a fixed height.
- Course row metadata wrapped to a second line on long author names; the author line
  now truncates and the page count keeps its width.

## Tests added

- `test/learn-store.test.js` — 7 tests.
- `test/learn-transfer.test.js` — 4 tests.

## Verification

- Unit: 11/11 pass.
- Live UI over CDP: 41/41 checks pass, plus a cold-restart ordering check.
- Full suite: 139/144 pass; the 5 failures reproduce unchanged on the baseline
  branch without any Learn code.
- Pre-existing `renderer/settings/core/profiles.js:197` `null.ui` exception observed,
  reproduced on the baseline, not addressed here.
