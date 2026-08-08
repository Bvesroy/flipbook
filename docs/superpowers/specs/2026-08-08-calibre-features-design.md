# Calibre Features Design

**Project:** FlipBook — macOS Electron app for organising, reading, and editing books with flip pages.

**Goal:** FlipBook gains (1) import of books from a calibre library (reading its `metadata.db` read-only), and (2) EPUB reading. EPUBs are paginated on first open into a derived PDF (via the app's own hidden Chromium `printToPDF`), cached, and read through the existing pdf.js reader — so progress, bookmarks, notes, annotations, and full-text search all work unchanged.

**Status:** Merged from two approved specs (calibre-features-design + epub-support-design, 2026-08-08).

## Context

- FlipBook is an Electron app (main process + sandboxed renderer, `contextIsolation: true`, `nodeIntegration: false`; all Node access through `window.flipbook` exposed in preload).
- Existing stack: Electron, pdf-lib, pdf.js 3.11.174, St.PageFlip 2.0.7, better-sqlite3, vanilla JS (no framework), `node --test` for unit tests.
- Existing modules: `main/store.js` (SQLite: books, folders, tags, bookmarks, notes), `main/books.js` (importPdf/removePdf, copies into `userData/books`), `main/annotations.js` (per-book sidecar JSON), `main/editor.js` (pdf-lib page ops), `renderer/viewer.js` (flip reader), `renderer/library.js`, `renderer/panel.js`, `renderer/toast.js` (shared `window.showToast`), `renderer/annotate.js`.
- User's calibre library at `/Users/bves/Calibre Library` is a standard calibre folder: `metadata.db` (SQLite), books in `Author/Title (id)/Title - Author.format` layout. Currently contains 1 book (EPUB).
- Calibre CLI (`ebook-convert`, `calibredb`) is NOT installed and is not a dependency. `metadata.db` is read directly (read-only).
- FlipBook is PDF-only today. This phase adds EPUB support.
- Another agent concurrently executes the base flipbook plan (Phases 0–6). This design is Phase 7: new files plus small additive hooks. It does not depend on Phase 5.3 (FTS) or Phase 6 (tags UI) being complete.

## Architecture

- `main/calibre.js` — calibre library reader (read-only SQLite queries, file locating, cover extraction). Pure Node, testable with a fake library built in a temp dir.
- `main/epub.js` — EPUB import (`importEpub`) + pagination engine (`ensurePaginated`): unzip → OPF/spine → combined HTML → hidden BrowserWindow → `printToPDF` → cached derived PDF.
- `main/store.js` — additive: reuse existing `format` column (`'pdf'`|`'epub'`), add `paginated_path`, `paginated_at`, `series_index` columns + migration; additive `ensureTag`/`tagBook`/`listBookTags` helpers.
- `main/books.js` — additive: `importEpub` alongside `importPdf`; `removeBook` cleans derived PDFs for EPUBs.
- `renderer/library.js` + `index.html` + `styles.css` — EPUB badge, calibre import picker modal, import filters include `.epub`.
- `main.js` + `preload.js` — IPC: `calibre:open`, `calibre:list`, `calibre:import`; `openBook` dispatches EPUB → `ensurePaginated` → derived PDF path.

## Calibre Import Service (`main/calibre.js`)

- `openCalibreLibrary(libPath)` → opens `metadata.db` with better-sqlite3 `readonly: true`; throws if missing/invalid. Never writes to the calibre library.
- `listCalibreBooks(db)` → `[{id, title, author, series, seriesIndex, tags[], formats[]}]`, joined from `books`, `authors`, `books_authors_link`, `books_series_link`, `series`, `tags`, `books_tags_link`, `data` tables. Sorted by title.
- `getCalibreCover(db, bookId)` → cover image bytes (from `cover.jpg` in the book folder) or null.
- `locateCalibreFiles(db, bookId)` → full path for each format file (EPUB/PDF) in the calibre library folder layout.
- Import flow (IPC `calibre:import`): renderer opens picker modal → user selects a calibre library path (default `~/Calibre Library`) → list + covers shown → user picks books → main copies each EPUB (or PDF) into `userData/books`, runs `importEpub`/`importPdf`, maps metadata, returns imported rows.
- Metadata mapping (user decision): calibre `series` → FlipBook tag `Series: <name>`; calibre tags → FlipBook tags verbatim. `series_index` stored on the book row (for future sorting). Import is one-shot copy; no re-sync button (YAGNI).

## EPUB Import + Pagination (`main/epub.js`)

- **New dependency:** `adm-zip` (pure-JS, no native build).
- `importEpub(store, srcPath, booksDir)`:
  1. Copy `.epub` into `booksDir` under the existing `<ts>-<uuid8>-<name>.epub` scheme, atomically.
  2. Extract cover: parse container/OPF, find `cover-image` (or first image in the spine), decode to PNG → `cover_path`; fallback to placeholder on failure.
  3. `store.addBook({ title, path, coverPath, pageCount: null, sizeBytes, format: 'epub' })`.
  4. On malformed-EPUB failure: unlink partial writes, rethrow (IPC surface → toast, no crash).
- `ensurePaginated(book, booksDir) → { path, pageCount }`:
  - If `book.paginated_path` exists and `paginated_at >= mtime(.epub)` → reuse cache.
  - Otherwise: unzip via adm-zip → `META-INF/container.xml` → OPF → manifest/spine (reading order), title, cover `meta name="cover"`; build a **single combined HTML document** from spine XHTML in order, resolving relative image/CSS/font URLs; open a **hidden sandboxed BrowserWindow** (`show:false`, `contextIsolation:true`, `nodeIntegration:false`, no network), `loadURL` the combined HTML, wait for `did-finish-load` + settle, then `webContents.printToPDF({ pageSize: 'custom', pageWidth, pageHeight, printBackground: true, margins: 0 })`; atomically write derived PDF (temp + rename) to `booksDir`; update store `paginated_path`, `paginated_at = now`, `pageCount` (via pdf-lib); destroy hidden window.
  - Page shape: **landscape book spread** ≈ 8.8in × 6.25in (→ 844×600 CSS px @ 96dpi).
  - Concurrency: single-flight map keyed by book id in main process.
  - On error: destroy window, return failure (reader toasts), no partial state.
- `openBook` IPC: `format === 'epub'` → `ensurePaginated` first → return `{ path: derived, format, title, pageCount, lastPage }`; else existing PDF shape.

## EPUB Reader Experience

- Reader (pdf.js) unchanged — it receives the derived PDF path via existing `books:readFile`. Flip, progress resume, bookmarks, notes, annotations all work off page numbers.
- Reader shows "Preparing EPUB…" indeterminate state while pagination runs; errors via `window.showToast`.
- **Page Editor gated OFF** for `format === 'epub'` (no rotate/delete/reorder/extract/merge); EPUBs never merge targets.
- Search (other agent's Phase 5.3, extended): index derived-PDF text per derived page; hits match reader pages. EPUBs without pagination have no indexed text (acceptable).

## Library UI

- "Import from Calibre…" button in library top bar → modal: calibre library path (default `~/Calibre Library`), Load → book list (title, author, format badges, cover thumbnails), checkboxes, Import Selected. Toasts via `window.showToast`.
- EPUB cards: `EPUB` badge; page count shown once paginated, else `EPUB` label.
- Import dialog filters include PDF + EPUB; drag-drop accepts `.epub`; folder-scan imports both.

## Data Model / Migration (`main/store.js`)

- `books` table already has `format TEXT NOT NULL DEFAULT 'pdf'` (added by the base plan) — reuse it as the type discriminator (`'pdf'` | `'epub'`); do NOT add a `type` column. Gains: `paginated_path TEXT NULL`, `paginated_at TEXT NULL`, `series_index REAL NULL`.
- `createStore` migration: `PRAGMA table_info(books)` → add missing columns via `ALTER TABLE` (existing DBs get upgraded; fresh DBs get full schema).
- `addBook`, `listBooks`, `getBook`, `updateBook`, `getRecent` surface new columns; `removeBook` cleans derived PDF + sidecars for EPUB.

## Testing

- `test/calibre.test.js` — fake calibre library in tmp (sqlite db + book folder with EPUB + `cover.jpg`) → open/list/cover/files/import flow assertions.
- `test/epub.test.js` — minimal hand-built EPUB zip (container.xml + OPF + 2 XHTML chapters + 1 image) → parse spine order, metadata, cover; `importEpub` copies + returns row; malformed EPUB → cleanup + throw.
- `test/store.test.js` — `format`/`paginated_path`/`paginated_at`/`series_index` defaults + roundtrip; migration from old schema (create db without columns, reopen via createStore, columns exist).
- Pagination cache logic testable with mocked `printToPDF` stage (inject a fake printer function).
- `node --test test/*.test.js`; no UI test framework.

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

- Fixed-layout EPUB (comics) polish; embedded DRM; writing/editing EPUB content; continuous reflowable view in the reader.
- EPUB annotations-specific work (works via derived PDF for free).
- Calibre write-back / sync (library is read-only).
