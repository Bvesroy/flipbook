# Calibre Features Design

**Project:** FlipBook — macOS Electron app for organising, reading, and editing books with flip pages.

**Goal:** FlipBook gains (1) import of books from a calibre library (reading its `metadata.db` read-only), and (2) native EPUB reading with flip-page rendering. EPUB readers get progress resume, bookmarks, and notes. Annotations (highlight/underline/freehand/sticky) remain PDF-only in this phase.

**Date:** 2026-08-08

## Context

- FlipBook is an Electron app (main process + sandboxed renderer, `contextIsolation: true`, `nodeIntegration: false`; all Node access through `window.flipbook` exposed in preload).
- Existing stack: Electron, pdf-lib, pdf.js 3.11.174, St.PageFlip 2.0.7, better-sqlite3, vanilla JS (no framework), `node --test` for unit tests.
- Existing modules: `main/store.js` (SQLite: books, folders, tags, bookmarks, notes), `main/books.js` (importPdf/removePdf, copies into `userData/books`), `main/annotations.js` (per-book sidecar JSON), `main/editor.js` (pdf-lib page ops), `renderer/viewer.js` (flip reader), `renderer/library.js`, `renderer/panel.js`, `renderer/toast.js` (shared `window.showToast`), `renderer/annotate.js`.
- User's calibre library at `/Users/bves/Calibre Library` is a standard calibre folder: `metadata.db` (SQLite), books in `Author/Title (id)/Title - Author.format` layout. Currently contains 1 book (EPUB).
- Calibre CLI (`ebook-convert`, `calibredb`) is NOT installed and is not a dependency of this design. `metadata.db` is read directly (read-only).
- FlipBook is PDF-only today. This phase adds EPUB support.
- Another agent is concurrently executing the base flipbook plan (Phases 0–6). This design is Phase 7: it builds on completed phases (store, importPdf, reader, annotations, text ops) and adds new files plus small additive hooks only. It does not depend on Phase 5.3 (FTS) or Phase 6 (tags UI) being complete.

## Architecture

- `main/calibre.js` — calibre library reader (read-only SQLite queries, file locating, cover extraction). Pure Node, testable with a fake library built in a temp dir.
- `main/epub.js` — EPUB parser (unzip, spine order, chapters as XHTML, resources, metadata) + `importEpub()` file copy into `userData/books`.
- `main/books.js` — additive: `importEpub` alongside `importPdf`; EPUB book rows.
- `main/store.js` — additive: `books.format` column ('pdf' | 'epub'); `series_index` column on books; `books:open` returns format.
- `renderer/epub.js` — EPUB reader view: chapters split into reflowed pages, fed to the existing flip engine.
- IPC + preload additions; library UI additions ("Import from Calibre…" button + picker modal).

## Calibre Import Service (`main/calibre.js`)

- `openCalibreLibrary(libPath)` → opens `metadata.db` with better-sqlite3 in `readonly: true` mode; throws if missing/invalid. Never writes to the calibre library.
- `listCalibreBooks(db)` → `[{id, title, author, series, seriesIndex, tags[], formats[]}]`, joined from `books`, `authors`, `books_authors_link`, `books_series_link`, `series`, `tags`, `books_tags_link`, `data` tables. Sorted by title.
- `getCalibreCover(db, bookId)` → returns cover image bytes (from `cover.jpg` in the book folder; calibre stores covers there) or null.
- `locateCalibreFiles(db, bookId)` → full path for each format file (EPUB/PDF) within the calibre library folder layout.
- Import flow (IPC `calibre:import`): renderer opens picker modal → user selects a calibre library path (default `~/Calibre Library`) → list + covers shown → user picks books → main copies each EPUB (or PDF) into `userData/books`, runs `importEpub`/`importPdf`, maps metadata, returns imported rows.
- Metadata mapping (user decision): calibre `series` → FlipBook tag `Series: <name>`; calibre tags → FlipBook tags verbatim. `series_index` stored on the book row (for future sorting). Import is one-shot copy; no re-sync button (YAGNI).

## EPUB Reader

- `parseEpub(path)` → `{title, author, chapters: [{id, html, resources}]}`. Unzip the EPUB (OEBPS container), read `container.xml` → OPF → manifest/spine for chapter order; chapter XHTML parsed; referenced images/fonts/CSS collected as resources.
- EPUB parsing library: pure-JS zip handling. `yauzl` or `adm-zip` (choose one at implementation; must work offline via node_modules, no CDN).
- Pagination: renderer takes each chapter's HTML, measures content height at current font size / container width, and splits into page divs (reflow-style). The existing St.PageFlip flip mechanics work unchanged on the resulting `.page` divs.
- Reading path: `window.flipbook.openBook(id)` returns `{path, title, format, lastPage}`; renderer dispatches: PDF → existing `viewer.js` flow, EPUB → `epub.js` flow. Page content read via existing `books:readFile` IPC pattern.
- Progress = current page index, saved via existing `books:saveProgress`.
- EPUB feature parity (user decision): progress resume, bookmarks (existing panel), notes (existing panel). Annotations remain PDF-only this phase.

## Store Changes

- `books` table gains `format TEXT NOT NULL DEFAULT 'pdf'` and `series_index REAL` (nullable).
- `importEpub` creates rows with `format='epub'`; `importPdf` rows default to `'pdf'`.
- Existing migrations: store.js uses CREATE TABLE IF NOT EXISTS — add `ALTER TABLE` migration for existing DBs (check pragma table_info; add columns if missing).

## Library UI

- "Import from Calibre…" button in the library top bar.
- Modal: calibre library path input (default `~/Calibre Library`), "Load" → book list (title, author, format badges, cover thumbnails), checkboxes, "Import Selected" button. Toasts via shared `window.showToast`.
- EPUB book cards show an EPUB badge; clicking opens the EPUB reader.

## Testing

- `test/calibre.test.js` — build a fake calibre library in a temp dir (sqlite db via better-sqlite3 + book folder with EPUB file + `cover.jpg`) → `openCalibreLibrary`, `listCalibreBooks`, `getCalibreCover`, `locateCalibreFiles`, full import flow (file copied, row created, tags mapped).
- `test/epub.test.js` — build a minimal hand-crafted EPUB zip (container.xml + OPF + 2 XHTML chapters + 1 image) → `parseEpub` returns chapters in spine order with HTML + resources; `importEpub` copies file and returns row.
- Extend `test/store.test.js` — format/series_index defaults and roundtrip.
- `node --test test/*.test.js` (the fixed test script pattern); no UI test framework.

## Global Constraints (inherited from base plan)

- Project root: `/Users/bves/flipbook/`.
- Renderer stays sandboxed; all Node access via `window.flipbook`.
- No CDN dependencies; offline-capable.
- Atomic writes (tmp + rename) for any file write.
- Existing visual style (dark `#2b2b3e`, accent `#6c63ff`, `.tb-btn`) preserved and extended.
- Renderer JS: vanilla JS, no imports (plain `<script>` tags).
- Backup rule: at end of phase, copy working state to `backups/<YYYY-MM-DD>-<phase-name>/` (no git history, no node_modules).
- Shared `renderer/toast.js` (`window.showToast`) is the only toast helper — do not reintroduce per-module copies.

## Out of Scope (this phase)

- EPUB text extraction / FTS indexing of EPUBs (Phase 5.3 is a separate plan; can be extended later).
- Annotations on EPUB pages.
- Calibre write-back / sync (library is read-only).
- EPUB editing (page editor remains PDF-only).
