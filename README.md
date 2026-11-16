<div align="center">
  <img src="docs/assets/logo.svg" width="104" alt="Flipbook icon">
  <h1>Flipbook</h1>
  <p><em>Organise, read and edit PDF books with flip pages.</em></p>
  <p><code>v0.1.0</code> · macOS · Electron · JavaScript</p>
</div>

---

Flipbook is a desktop reading application for a personal PDF and EPUB library. You point it at files, it keeps them in one place with covers and metadata, and it opens them in a page-turning reader that behaves like a physical book rather than a scroll box. It also edits: pages can be rotated, deleted, reordered, extracted or merged without leaving the app.

It is built for the case where you have a folder of books, a computer, and no patience for a web reader that forgets where you were.

<img src="docs/assets/library-home.png" alt="The Flipbook library showing continue-reading and recently-added shelves">

## What it actually does

The library stores every book in a local SQLite database — titles, authors, covers, page counts, collections, favourite flags, reading history. No account, no sync, no network. Books are copied into the app's own books directory on import, so the original files stay where you left them.

Reading supports single-page and two-page spreads, page-turn animation, zoom (including two-finger pinch), and three paper treatments — light, sepia, dark. Progress is saved per book, so reopening resumes where you stopped. Bookmarks and notes attach to a page number. A page overview shows a thumbnail of every page for jumping anywhere in a long book.

<img src="docs/assets/reader-open.png" alt="A PDF open in the reader with the reading panel">

**Stream from a link.** A PDF on a share link — Google Drive, OneDrive, Dropbox, or any direct https URL — can be opened without importing it. The file is fetched over HTTP Range requests where the host supports them, and held in memory for the session.

A public Google Drive *folder* link can be added as a whole: every PDF and subfolder it contains is listed from the folder's embedded view, so you can navigate the remote directory directly inside Flipbook.

**Make Available Offline.** Any remote book can be downloaded to local disk cache (`.flipbook/offline/`) with one click from the context menu or inspector. Downloaded copies are verified against size and remote ETags, and read seamlessly from disk with zero network required.

**Folder Links & Live Directory Browsing.** Point Flipbook at any local directory on this Mac (`⌘⇧D`). Flipbook tracks the folder in place using macOS security-scoped bookmarks, resolves real filesystem contents dynamically on demand, and supports unlimited recursive subfolder nesting with responsive breadcrumb navigation and Finder integration.

**Online-Only Status Indicators.** Files requiring an internet connection display a small green status indicator directly at the end of their filename across all views (shelf, grid, list, inspector, and search results).

Editing is real page manipulation on the PDF, written atomically so a failed operation doesn't leave a half-written file: rotate, delete, reorder, extract a subset, merge two documents, insert text, and pull text out of a page.

## Requirements

- macOS (the window chrome uses `titleBarStyle: hiddenInset` and vibrancy; other platforms are untested)
- Node.js 20+
- Xcode Command Line Tools — `better-sqlite3` and `canvas` are native modules and compile on install

## Install and run

```bash
git clone https://github.com/Bvesroy/flipbook.git
cd flipbook
npm install
npm start
```

`npm start` launches the Electron app.

## Usage

**Import.** Click import, or drag PDFs or EPUBs onto the library window. Flipbook copies each file into its own books directory and renders a cover from the first page. The originals are untouched — removing a book from the library does not delete your file.

**Browse.** Switch between grid, compact and list views. Search matches titles, authors and file paths. Collections group books into folders, favourites pin them to the top, and the recently-opened list is what you actually use most days.

**Read.** Double-click a book to open the reader. Arrow keys or clicks on the page edges turn pages; `⌘+`/`⌘−` zoom, and a two-finger pinch works on a trackpad. The reading panel lists bookmarks and notes for the open book — `⌘⇧B` marks your place. Progress saves as you go, so closing and reopening returns you to the page you left.

**Display.** Three paper treatments (light, sepia, dark), single-page or two-page spreads, and a zoom level are all in settings, and they persist per app rather than per book. The moon button in the reader toolbar toggles light and dark paper without opening settings.

**Navigate.** The grid button in the reader toolbar opens a page overview: a thumbnail of every page in the book, with the current page marked. Click any thumbnail to jump there. Escape closes it.

<img src="docs/assets/reader-page-overview.png" alt="Page overview showing a thumbnail grid of every page">

**Edit.** Open a book in the editor to rotate, delete, reorder, extract or merge pages, or to insert and pull text. Each operation backs the book up first and writes through a temporary file, so a failure cannot leave you with a half-written PDF. Merging replaces the current book, so the backup is what you fall back to if you change your mind.

**Folder Links.** Link any directory (`⌘⇧D`) to browse real files and nested subfolders directly inside Flipbook. Security-scoped bookmarks keep folders accessible across restarts. Breadcrumb trails, back/forward history (`⌘[` / `⌘]`), Finder revelation, and relocation dialogs keep navigation fluid.

**Offline Copies.** Remote books can be made available offline with one click from the context menu or inspector. Cached in `.flipbook/offline/`, verified by size/ETag, and read directly from local storage with zero network latency.

## Tests

Flipbook is tested with Node's built-in test runner — 201 tests across 4 suites covering the store, folder resolution and navigation, storage state machines, PDF editor operations, EPUB parsing, remote streaming, offline caching, and library queries. Current result on this machine: **199 pass, 0 fail, 2 skipped**. The skipped tests are window-dependent UI tests that run under the dedicated UI test runners.

```bash
npm test
```

**`npm test` will fail on a recent Node.js** with `NODE_MODULE_VERSION` mismatch: `better-sqlite3` is compiled against Electron's ABI, not your system Node's. That is expected, and it's why the real test command is:

```bash
npm run test:electron
```

which runs the same suite through the bundled Electron binary with `ELECTRON_RUN_AS_NODE=1`, i.e. against the ABI the native modules were actually built for. Use this one on a development machine.

Folder links, nested navigation, breadcrumb jumping, and missing/error states are tested headlessly against a real Electron instance:

```bash
npm run test:folder
```

The reader UI — opening the page overview, jumping by thumbnail, toggling paper — is tested against a real Electron window:

```bash
npm run test:ui
```

## Project layout

```
main.js              Electron entry point, window creation, menu
preload.js           contextBridge surface — the only main↔renderer path
main/
  ipc.js             registers every IPC handler
  store.js           SQLite schema and queries
  books.js           import, cover rendering, metadata extraction
  editor.js          pdf-lib page operations, atomic writes
  annotations.js     annotation sidecar files
  epub.js            container.xml/OPF parsing, chapter concatenation
  stream.js          share-link streaming over HTTP Range, never touches disk
  folders.js         folder resolution, directory crawling, security bookmarks
  storage.js         unified file/folder storage projections and state machine
  offline.js         local cache management for remote files
  library-files.js   file-level operations, trashing, and relocations
renderer/
  index.html         single window
  tokens.css         design tokens — type, space, colour, radius, motion
  library.js         library views, collections, search
  viewer.js          PDF rendering, page-flip binding, zoom
  editor.js          page management UI
  annotate.js        annotation layer
  folder.js          folder navigation, breadcrumbs, nesting, context menus
  status-indicator.js green online-only badge across views
  offline.js         offline download progress and caching UI
  remove-sheet.js    macOS confirmation sheets for file/folder removal
  *.css, *.js        components, settings, inspector, panels, toasts
  vendor/            pdf.js 3.11, page-flip 2.0 (vendored, not bundled)
test/                node:test suites (201 tests across 4 suites)
tools/shoot.js       visual QA harness — drives the real renderer, writes screenshots
tools/folder-check.js visual & interaction test runner for folder links & nesting
docs/assets/         icon and diagrams
docs/flipbook-feature-contract.md feature contract, folder models, and offline specs
```

The renderer runs with `contextIsolation: true` and `nodeIntegration: false`. Everything privileged goes through `preload.js`.

## Architecture

<img src="docs/assets/architecture.svg" alt="Flipbook process architecture">

Three processes' worth of separation: the sandboxed renderer owns the DOM and nothing else, `preload.js` exposes a narrow `window.flipbook` API, and the main process holds the database, the filesystem and the PDF/EPUB parsers. Conceptual diagram, drawn from source — not a generated dependency graph.

## Data

Everything lives under the Electron user-data directory (`~/Library/Application Support/flipbook` on macOS):

| Path | Contents |
| --- | --- |
| `flipbook.db` | SQLite: books, folders, tags, bookmarks, notes, annotations, reading history |
| `books/` | imported PDF/EPUB copies and rendered covers |
| `offline/` | downloaded offline copies of remote files (`.flipbook/offline/`) |
| sidecar `.json` | annotation layers, stored next to the book |

Streamed books are the exception: by default they stream in memory without touching disk, unless explicitly saved for offline reading via "Make Available Offline".

Deleting the app does not delete this directory. Back it up if the library matters to you.

## Limitations

Stated plainly, because they are real:

- **macOS only in practice.** Nothing prevents a Linux or Windows build, but it has not been attempted or tested.
- **Not sandboxed for distribution.** No code signing, notarization or packaging config beyond a minimal `build` block in `package.json`. `electron-builder` is a devDependency and no release has been produced.
- **EPUB support is partial.** EPUB files are parsed and paginated into a combined HTML document for reading; EPUB-specific layout and CSS quirks are not fully handled.
- **Streamed books can be cached offline.** Opening a share link streams into memory; right-clicking or inspecting allows downloading to `.flipbook/offline/` for permanent offline access.
- **Streaming needs Range support for large files.** A host that returns the whole body on every request is fetched once and capped at 512 MB.
- **No sync, no cloud library, no export.** The library is local to one machine.
- **Single window.** Nothing is multiplexed across windows.
- **`npm test` is not the entry point** — use `npm run test:electron`, as above.
- **Screenshots in `shots/`** are generated by `npx electron tools/shoot.js` and `npm run test:folder`, and gitignored; they are visual QA output. The images in `docs/assets/` are downscaled captures from that harness.
- **Versions are pre-1.0.** The schema, the IPC surface and the database file have all changed during development. There are no migrations promised between releases.

## Development notes

The design system lives in `renderer/tokens.css`, which defines the type, space, colour, radius and motion custom properties that the components read. Most styling goes through those tokens, but not all of it does: `styles.css` and `app.css` still contain raw hex values (46 and 7 respectively at the time of writing), mostly for `#fff` and print/paper edge cases. New colours belong in `tokens.css`.

Visual changes can be checked without clicking through the app:

```bash
npx electron tools/shoot.js                 # writes shots/*.png
SHOT_THEME=dark SHOT_W=1200 npx electron tools/shoot.js
```

## License

No license file is present in this repository. All rights reserved by default — the code is public to read, not to reuse. If you want a different arrangement, open an issue.
