# EPUB Support — Design Spec

**Status:** Approved by user (2026-08-08)
**Applies to:** /Users/bves/flipbook Electron app (FlipBook)
**Rendered format for EPUB:** paginate-on-open, converted to a **derived PDF** via the app's own Chromium, cached — per user decisions below.

---

## Goal

Let FlipBook import, organise, read, search, and annotate **EPUB** (EPUB 2/3 reflowable) ebooks alongside PDFs, reusing the existing PDF reader pipeline. EPUB is reflowable, so it is paginated into fixed pages at open time; the result is cached for fast reopens.

## User decisions (from brainstorming)

1. **Rendering:** *Paginate on open (hybrid)* — EPUB is turned into fixed pages when first opened, not kept continuously reflowable at read time.
2. **Persistence:** *Cache the paginated result* on open, so reopening is instant; re-paginate only when the `.epub` changes.
3. **Feature coverage:** EPUB books get **progress resume, bookmarks, notes, full-text search, and annotations** (all reused from PDF paths), but **no page-editor** (rotate/delete/reorder/extract/merge are not offered for EPUBS — reflowable source does not map cleanly to page edits).
4. **Library presentation:** EPUBs appear in the **same cover grid**, with an **`EPUB` badge** on the card.
5. **Page count:** shown **after first open/pagination** (cards show a neutral `EPUB` label until then).
6. **Implementation approach:** **A — derived PDF via the bundled Chromium** (`webContents.printToPDF`), read back through the existing pdf.js pipeline.
7. **Page shape:** **landscape book spread** (≈4:3, e.g. 844×600 CSS px at 96dpi, print size ~ 8.8×6.25in) to match the flip reader's two-page book feel. Regenerable later if the choice changes.

## Architecture

EPUB support extends the existing main-process service + sandboxed renderer design. Nothing is reflowable at read time; EPUB books resolve to a derived PDF that the reader consumes exactly like an imported PDF.

```
epub file ──import──▶ store row (type='epub', cover, pageCount=null)
                         │
                    first open
                         ▼
            main/epub.js ensurePaginated()
       unzip → OPF/spine → combined HTML → hidden BrowserWindow
                         → printToPDF ──▶ cached derived .pdf
                         → store.paginated_path, paginated_at, pageCount
                         └──▶ openBook returns derived pdf path
                                   │
                                   ▼
reader (pdf.js) = same as PDF flip; progress/bookmarks/notes/annotations
editor          = gated OFF for type='epub'
search          = index derived-PDF text (page numbers match reader)
```

## Data model (`main/store.js`)

- books table gains:
  - `type` TEXT NOT NULL DEFAULT 'pdf' — `'pdf'` or `'epub'`.
  - `paginated_path` TEXT NULL — absolute path to the cached derived PDF (EPUB only).
  - `paginated_at` TEXT NULL — ISO timestamp of last successful pagination (EPUB only).
- Existing `addBook`, `listBooks`, `getBook`, `updateBook`, `getRecent` surface these columns in returned rows. `removeBook` cleans up the derived PDF too (see below).

## Import (`main/books.js` + extension)

- Detect format by path extension: `.pdf` → existing `importPdf`; `.epub` → new `importEpub(store, srcPath, booksDir)`.
- `importEpub`:
  1. Resolve books dir; copy `.epub` into `booksDir` under the same `<ts>-<uuid8>-<name>.epub` scheme, atomically.
  2. Extract cover: parse container/OPF, find `cover-image` (or first image in the spine), decode to PNG → `cover_path`; fallback to existing placeholder cover on failure.
  3. `store.addBook({ title, path, coverPath, pageCount: null, sizeBytes, type: 'epub' })`.
  4. On any malformed-EPUB failure: unlink partial writes, rethrow (IPC surface → toast, no crash).
- `removeBook` for `type='epub'` also unlinks the cached derived PDF (`paginated_path`) and its sidecar, matching current `removePdf` cleanup.

## Pagination engine (`main/epub.js`, new)

- **New dependency:** `adm-zip` (pure-JS, no native build) for unzipping.
- `ensurePaginated(book, booksDir) → { path, pageCount }`:
  - If `book.paginated_path` exists **and** `Date(book.paginated_at) >= mtime(.epub)` → reuse cache; return it.
  - Otherwise paginate:
    1. `adm-zip` the `.epub`.
    2. Read `META-INF/container.xml` → locate the OPF.
    3. Parse OPF: `manifest` (id → href/media-type), `spine itemrefs` (reading order), metadata (title, language, cover `meta name="cover"`), and the nav/TOC for structure.
    4. Build a **single combined HTML document** from the spine XHTML files in reading order, resolving relative image/CSS/font URLs to the extracted (or virtual) epub paths. Escape/isolate to the epub's own content only.
    5. Open a **hidden `BrowserWindow`** (sandboxed, `show:false`), `loadURL` the combined HTML (or serve from a temp dir so relative resources load), wait for `did-finish-load` (plus a small reflow settle), then `webContents.printToPDF({ pageSize: 'custom', pageWidth, pageHeight, printBackground: true, margins: { top/bottom/left/right: 0 } })`.
       - Page size: **landscape spread**, e.g. print size ≈ `8.8in × 6.25in` (→ 844×600 CSS px @ 96dpi).
    6. Atomically write the derived PDF (temp + rename) to `booksDir` (e.g. `<bookid>.pdf` or a digest-named file).
    7. Update store: `paginated_path`, `paginated_at = now`, `pageCount = derivedDoc.getPageCount()` (via pdf-lib, already a dependency).
    8. Destroy the hidden window. On any error: destroy the window, return failure (reader shows a toast); do not leave partial state.
- **Concurrency:** guard against two `ensurePaginated` calls for the same book racing (single-flight map keyed by book id within the main process).
- `openBook` IPC (in `main.js`): if `book.type === 'epub'`, call `ensurePaginated` first, then return `{ path: derived, type, title, pageCount, lastPage }`; else return the existing PDF shape.

## Reader (`renderer/viewer.js`)

- Unchanged read path: it receives a PDF path (derived for EPUB) and loads it via existing `books:readFile` + pdf.js. Flip, progress resume, bookmarks, notes, and annotations all work identically off page numbers.
- `openBook` may take a moment for EPUB (pagination) → reader shows a "Preparing EPUB…" indeterminate state until the promise resolves; errors surface via `window.showToast`.

## Editor gating (`renderer/editor.js` / `renderer/library.js`)

- The **Page Editor** entry point (button/command) is hidden/disabled when the current book `type === 'epub'`. No page-edit IPC is invoked for EPUB books.
- EPUB books are never offered in merge as a target either.

## Search (`main/store.js` FTS5 + `main/books.js` hook — extends Task 5.3)

- During pagination, run pdf.js `extractTextPdf` on the **derived PDF** and index per *derived page* via `indexPageText(bookId, page, text)`.
- Search hits therefore return **derived page numbers**, which match the reader exactly (click → open book at that page).
- EPUB books without a pagination yet have no indexed text — acceptable; search only finds paginated EPUBs.

## Annotations

- Reuse the existing overlay-canvas implementation unchanged; they draw on the pdf.js pages of the derived PDF (page-number-keyed, 0–1 coords). No new annotation code.

## Library UX (`renderer/library.js`, `renderer/index.html`, `styles.css`)

- Card shows an **`EPUB` badge** when `type === 'epub'`; page count text shows the number once `pageCount` is set, else the label `EPUB`.
- Import dialog filters include both PDF and EPUB; drag-drop accepts `.epub`; folder-scan imports both.

## Error handling

- Malformed/corrupt EPUB at import → toast, partial files unlinked, no state kept.
- Pagination failure (unzip, OPF parse, printToPDF) → toast "Couldn't prepare EPUB", hidden window destroyed, no partial cache write; book remains importable/retryable on next open.
- Unsandboxable/relative-resource edge cases fall back to a text-only representation rather than failing the whole book.
- Reader open for a broken EPUB shows the failure toast rather than crashing the app.

## Security / sandbox

- All EPUB parsing/zip/printing happens in the **main process**; the renderer only ever receives a derived PDF path or bytes via the existing IPC bridge. The hidden BrowserWindow that renders the spine is sandboxed (`contextIsolation: true`, `nodeIntegration: false`), loads only local `file://`/`data:` content derived from the user's chosen ebook, and allows no network (block remote resources by default to protect reader privacy).
- No new renderer privileges.

## Dependencies

- Add `adm-zip` (pure JS). Everything else reused: `pdf-lib`, `pdfjs-dist` (legacy, for extraction + cover), Electron Chromium (for `printToPDF`).

## Performance / cache

- First open of an EPUB paginates (typically a fraction of a second to a few seconds for large books); subsequent opens are instant from cache.
- Prune: deleting a book removes its derived PDF. No unbounded cache growth beyond imported titles.

## Testing

Unit tests (`node:test`, `test/*.test.js`):
- **Container/OPF parser:** build a minimal in-test EPUB (a zip via `adm-zip`) → assert spine order, manifest idref mapping, title, cover detection.
- **Cover extraction:** EPUB with a cover image → cover PNG written; EPUB with none → placeholder.
- **Store `type` column:** add/list/get roundtrips `type`, `paginated_path`, `paginated_at`; `removeBook` unlinks derived PDF.
- **Cache invalidation:** `ensurePaginated` returns cached path when fresh, re-paginates when `paginated_at` older than the `.epub` mtime (mock the printToPDF stage).
- **Search indexing:** paginate a fixture → `extractTextPdf` → `searchBooks` returns derived page numbers.

Manual QA checklist (user machine, GUI):
- Import PDF + EPUB; both appear; EPUB shows badge + "EPUB" label; PDF shows count.
- Open EPUB → "Preparing EPUB…" → flips as landscape spreads; progress resumes across reopens (instant, cached).
- Bookmark, note, highlight/underline/freehand/sticky on EPUB pages → persist across close/reopen.
- Search finds EPUB text → click opens at the matching page.
- Editor button absent for EPUB; present for PDF.
- Import a corrupt `.epub` → toast, no crash, nothing stale left in library.

## Out of scope (explicit)

- Fixed-layout EPUB (comics) polish; embedded DRM; writing/editing EPUB content; continuous reflowable view in the reader.
- These may be future phases; this spec targets reflowable EPUB reading/search/annotation parity reusing the PDF pipeline.