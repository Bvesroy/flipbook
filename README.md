<div align="center">
  <img src="docs/assets/logo.svg" width="104" alt="Flipbook icon">
  <h1>Flipbook</h1>
  <p><em>Organise, read and edit PDF books with flip pages.</em></p>
  <p><code>v0.1.0</code> · macOS · Electron · JavaScript</p>
</div>

---

Flipbook is a desktop reading application for a personal PDF and EPUB library. You point it at files, it keeps them in one place with covers and metadata, and it opens them in a page-turning reader that behaves like a physical book rather than a scroll box. It also edits: pages can be rotated, deleted, reordered, extracted or merged without leaving the app.

It is built for the case where you have a folder of books, a computer, and no patience for a web reader that forgets where you were.

## What it actually does

The library stores every book in a local SQLite database — titles, authors, covers, page counts, collections, favourite flags, reading history. No account, no sync, no network. Books are copied into the app's own books directory on import, so the original files stay where you left them.

Reading supports single-page and two-page spreads, page-turn animation, zoom (including two-finger pinch), and three paper treatments — light, sepia, dark. Progress is saved per book, so reopening resumes where you stopped. Bookmarks and notes attach to a page number.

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

## Using it

**Import.** Click import, or drag PDFs or EPUBs onto the library window. Flipbook copies each file into its own books directory and renders a cover from the first page. The originals are untouched — removing a book from the library does not delete your file.

**Browse.** Switch between grid, compact and list views. Search matches titles, authors and file paths. Collections group books into folders, favourites pin them to the top, and the recently-opened list is what you actually use most days.

**Read.** Double-click a book to open the reader. Arrow keys or clicks on the page edges turn pages; `⌘+`/`⌘−` zoom, and a two-finger pinch works on a trackpad. The reading panel lists bookmarks and notes for the open book — `⌘⇧B` marks your place. Progress saves as you go, so closing and reopening returns you to the page you left.

**Display.** Three paper treatments (light, sepia, dark), single-page or two-page spreads, and a zoom level are all in settings, and they persist per app rather than per book.

**Edit.** Open a book in the editor to rotate, delete, reorder, extract or merge pages, or to insert and pull text. Each operation backs the book up first and writes through a temporary file, so a failure cannot leave you with a half-written PDF. Merging replaces the current book, so the backup is what you fall back to if you change your mind.

## Tests

Flipbook is tested with Node's built-in test runner — 48 tests covering the store, PDF editor operations, EPUB parsing and library queries.

```bash
npm test
```

**`npm test` will fail on a recent Node.js** with `NODE_MODULE_VERSION` mismatch: `better-sqlite3` is compiled against Electron's ABI, not your system Node's. That is expected, and it's why the real test command is:

```bash
npm run test:electron
```

which runs the same suite through the bundled Electron binary with `ELECTRON_RUN_AS_NODE=1`, i.e. against the ABI the native modules were actually built for. Use this one on a development machine.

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
renderer/
  index.html         single window
  tokens.css         design tokens — type, space, colour, radius, motion
  library.js         library views, collections, search
  viewer.js          PDF rendering, page-flip binding, zoom
  editor.js          page management UI
  annotate.js        annotation layer
  *.css, *.js        components, settings, inspector, panels, toasts
  vendor/            pdf.js 3.11, page-flip 2.0 (vendored, not bundled)
test/                node:test suites
tools/shoot.js       visual QA harness — drives the real renderer, writes screenshots
docs/assets/         icon and diagrams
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
| sidecar `.json` | annotation layers, stored next to the book |

Deleting the app does not delete this directory. Back it up if the library matters to you.

## Limitations

Stated plainly, because they are real:

- **macOS only in practice.** Nothing prevents a Linux or Windows build, but it has not been attempted or tested.
- **Not sandboxed for distribution.** No code signing, notarization or packaging config beyond a minimal `build` block in `package.json`. `electron-builder` is a devDependency and no release has been produced.
- **EPUB support is partial.** EPUB files are parsed and paginated into a combined HTML document for reading; EPUB-specific layout and CSS quirks are not fully handled.
- **No sync, no cloud, no export.** The library is local to one machine.
- **Single window.** Nothing is multiplexed across windows.
- **`npm test` is not the entry point** — use `npm run test:electron`, as above.
- **Screenshots in `shots/`** are generated by `npx electron tools/shoot.js` and gitignored; they are visual QA output, not shipped documentation.

## Development notes

The design system lives entirely in `renderer/tokens.css`. Component files read from those custom properties and contain no raw hex values — if you add a colour, add a token.

Visual changes can be checked without clicking through the app:

```bash
npx electron tools/shoot.js                 # writes shots/*.png
SHOT_THEME=dark SHOT_W=1200 npx electron tools/shoot.js
```

## License

No license file is present in this repository. All rights reserved by default — the code is public to read, not to reuse. If you want a different arrangement, open an issue.
