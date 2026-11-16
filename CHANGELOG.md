# Changelog

Notable changes to Flipbook. Entries are grouped by the phase of work that produced them, drawn from the actual commit history. This project is pre-1.0: the format and feature set still move.

## Unreleased

### Visual Indicators
- Universal online-only indicator: small green circular indicator positioned directly at the end of filenames for files requiring an internet connection.
- Works consistently across Grid view, List view, Compact view, Detail view, Continue Reading, Folder contents, Search results, and Inspector panel.
- Hover tooltip: "Online only — Internet connection required", with ARIA `role="status"` and accessible labels.
- Native macOS design with light and dark mode tokens (`--indicator-online`), flex/inline layout alignment, and seamless real-time status transitions.

### Offline Availability
- Make Available Offline: download cloud books to `.flipbook/offline/` with background streaming, abort signals, and progress reporting.
- SHA-256 and byte-count integrity validation prior to publication; automatic cleanup of partial `.part` files on failure or quit.
- Reader automatically reads the verified offline copy via buffer path without network dependency, identical to local files.
- Cache management: inspect offline usage, remove individual offline copies, or enforce cache quotas.

### Folder Browsing
- Browse local directories and Google Drive cloud folders in place without copying files into the library.
- History navigation with back/forward controls and deep breadcrumb trails (`/`).
- Distinguishes empty folders, permission denied errors, and missing/moved folders with dedicated recovery options (Locate / Try Again).

### File Management & Deletion Safety
- Strict separation between removing library references and moving local files to the macOS Trash (`library:remove` vs `library:delete`).
- Cloud originals are protected: destructive operations are refused, offering offline cache removal instead.
- Rollback safety on failure: if any file fails to move to Trash, the operation stops and the library entry is preserved.

### Streaming
- Open a PDF from a share link without importing it: Google Drive, OneDrive, Dropbox and direct https URLs are normalised to their raw bytes.
- Add a public Google Drive folder as a whole: its PDFs are listed from the embedded folder view and added one at a time, so a single bad file does not fail the batch.
- Byte-range reads where the host supports them, held in memory for the session; nothing is written to the library or to disk.
- Hosts that ignore Range fall back to a single full fetch, capped at 512 MB.

### Reader
- Page overview: a thumbnail of every page, used to jump anywhere in the book.
- One-click paper toggle in the reader toolbar, so light and dark paper no longer require opening settings.
- Two-finger pinch to zoom, driven from trackpad wheel-as-pinch events without feeding back into its own resize.
- Fullscreen edge-reveal chrome, so reading surface is unbroken until you reach for the controls.
- Smoother page turns; paginated path avoids re-rendering on gesture.
- Three paper treatments — light, sepia, dark.

### Library
- Redesigned library and reader around a "paper and ink" design system, with all values in `renderer/tokens.css`.
- Collections, favourites, grid/compact/list views, sort by title, author, page count and recency.
- Search across title, author and path, case-insensitive, ranked with title matches first, `LIKE` metacharacters treated literally.

### EPUB
- `container.xml`/OPF parser: title, spine order and cover extraction.
- Chapters combined into a single HTML document for paginated reading.

### Editing
- Page editor UI: rotate, delete, reorder, extract, merge, insert text, extract text.
- All PDF mutations write atomically via a temp file, verified by tests.

### Annotations and notes
- Annotation overlay layer in the reader, redraw and debounce handling, sidecar persistence.
- Bookmarks and free-text notes attached to page numbers.

### Storage
- SQLite library store via `better-sqlite3`, with schema migrations that keep existing books working when new columns are null.
- Calibre-style metadata columns: series index, publisher, publication date, description, genre.

### Fixes
- Covers now render by passing `Uint8Array` to pdf.js.
- Reorder now persists through the editor IPC path.
- `books:readFile` restricted to known book ids.
- Full-page sticky layer no longer blocks annotation drawing.
- Progress flushes on window close.

## 0.1.0 — initial

- Offline Electron renderer with the PDF viewer ported from the browser build.
- PDF import service with first-page cover rendering and metadata extraction.
- Initial test suite on `node:test`, including the `test:electron` script for native-module ABI compatibility.

## Tags

- `pre-redesign-checkpoint` — snapshot taken before the paper-and-ink redesign, useful for comparing the previous visual system.
