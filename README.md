<div align="center">
  <img src="docs/assets/logo.svg" width="104" alt="Flipbook icon">
  <h1>Flipbook</h1>
  <p><em>Organise, read and edit PDF books with flip pages.</em></p>
  <p><code>v0.1.0</code> · macOS · Electron · JavaScript · MIT</p>
</div>

---

Somewhere on this Mac there is a folder — `Papers`, `Books`, `Downloads (2)` — with 516 PDFs in it, eleven of which you have actually read. Flipbook is for that folder. 🗂️

It keeps PDFs and EPUBs in one library with real covers, opens them in a reader that turns pages like a book instead of a scroll box, and — because PDFs never behave — rotates, deletes, reorders, extracts, merges and re-typesets pages without leaving the app. It remembers your page, because scrolling back to page 214 by hand is a hobby nobody asked for. 📖

Two documents side by side in one window, with independent zoom and a draggable divider, is the feature that turns "I'll compare these later" into "I compared them". 🔍

It is a personal tool that grew opinions. There is no account, no sync, no telemetry and no cloud library — your books stay in `~/Library/Application Support/flipbook`, where you can back them up like an adult.

**[Download the app](#get-it)** · **[What it actually does](#what-it-actually-does)** · **[Build it yourself](#install-and-run)**

## Get it

Grab `FlipBook-0.1.0-arm64.dmg` from the [latest release](https://github.com/Bvesroy/flipbook/releases/latest), drag `FlipBook.app` into `Applications`, and open it. Apple Silicon only; an Intel build would be a rebuild away and has not been attempted.

The build is **not signed and not notarised** — paying Apple $99/year to prove I wrote my own PDF reader is a lifestyle choice this project declined. On first launch macOS will insist the app is damaged or from an unidentified developer. It is neither. Right-click → **Open**, or:

```bash
xattr -dr com.apple.quarantine /Applications/FlipBook.app
```

If you would rather trust source over a binary, `npm start` runs the working tree, which is the thing the tests actually cover.

## What it actually does

The library stores every book in a local SQLite database — titles, authors, covers, page counts, collections, favourite flags, reading history. No account, no sync, no network. Books are copied into the app's own books directory on import, so the original files stay where you left them.

Reading supports single-page and two-page spreads, page-turn animation, zoom (including two-finger pinch), and three paper treatments — light, sepia, dark. Progress is saved per book, so reopening resumes where you stopped. Bookmarks and notes attach to a page number. A page overview shows a thumbnail of every page for jumping anywhere in a long book.

<img src="docs/assets/reader-open.png" alt="A PDF open in the reader with the reading panel">

**Stream from a link.** A PDF on a share link — Google Drive, OneDrive, Dropbox, or any direct https URL — can be opened without importing it. The file is fetched over HTTP Range requests where the host supports them, and held in memory for the session.

A public Google Drive *folder* link or public MEGA *folder*/*file* link can be added directly: Drive subfolders and MEGA shared nodes are listed, decrypted client-side using the share key (`main/mega/`), and navigated inside Flipbook.

**Make Available Offline.** Any remote book can be downloaded to local disk cache (`.flipbook/offline/`) with one click from the context menu or inspector. Downloaded copies are verified against size and remote ETags, and read seamlessly from disk with zero network required.

**Research Discovery.** Open a PDF and Flipbook looks for the literature around it: work that resembles it, the papers it came from, the papers that cite it, and anything published since. It asks 21 open sources — arXiv, Crossref, OpenCitations, Europe PMC, PubMed, DOAJ, Unpaywall, Zenodo, HAL, OSF, OpenAIRE, OpenAlex, Semantic Scholar, CORE, NASA ADS, IEEE and the book archives — and sorts what comes back into similar, newer, foundational, citing, alternative, emerging and interdisciplinary work. Every card prints the reasons it was chosen. Citations come from OpenCitations and Crossref and are called citations; similarity is Flipbook's own inference from shared text and is called similarity. The percentage on a card is labelled *Flipbook's estimated relevance scores, not scientific measurements*, because that is what it is. Five sidebar surfaces (**Discover**, **Explore**, **Reading Queue**, **Research Topics**, **Recent Discoveries**) plus a compact **Related** tab in the reader. Nothing runs in the foreground while you read, and notifications are in-app only and off until you turn them on. Details in [`docs/research-discovery.md`](docs/research-discovery.md).

**Deep Research.** *Start Deep Research* on the open paper launches a team of ten agents — paper analysis, semantic discovery, citation network, arXiv, academic databases, archive catalogues, web pages, technical deep-dive, research gaps and verification — and they run at the same time under a scheduler with a real concurrency ceiling, per-host pacing, timeouts and cancellation. Agents submit into one shared, append-only workspace, so the first value wins and a conflicting one is recorded with the agent that proposed it instead of overwriting it. When a subtopic, a named technique or a stated gap has no searched direction, the orchestrator spawns another agent for it. Research continues while a round still adds verified papers and stops on diminishing returns, a round ceiling, a paper ceiling or the time budget — and says which. A paper enters the collection only when an identifier resolves at the source that issues it, or two independent sources agree on it; everything else is listed under *Not included* with the reason. The right-drawer dashboard shows every agent's live task and findings, the counters behind them, and the collection with confidence bands, provenance and the reasons that carried the most weight. Sessions survive closing the panel, navigating away and quitting the app. Details in [`docs/deep-research.md`](docs/deep-research.md).

**PDF Finder.** Select the papers you are missing and let the finder look for open-access copies: it reads each book's DOI, arXiv id, PMID/PMCID, ISBN and title, asks Unpaywall, Semantic Scholar, OpenAlex, Europe PMC, CORE, arXiv, open repositories and the publisher's own landing page in priority order, proves the answer is really a PDF, and adds the file to the book it belongs to — same row, same bookmarks, same reading position. Batch Downloads runs the whole selection with bounded concurrency, per-domain pacing and a per-item failure reason (`No open PDF found`, `Authentication required`, `Rate limited`, …) that survives a restart. It never solves a CAPTCHA, signs in for you or evades a paywall. Details in [`docs/pdf-finder.md`](docs/pdf-finder.md); the discovery architecture is adapted from [ZotFetch](https://github.com/fdossi/zotfetch) (MIT), attributed in [`NOTICE`](NOTICE).

**Folder Links & Live Directory Browsing.** Point Flipbook at any local directory on this Mac (`⌘⇧D`). Flipbook tracks the folder in place using macOS security-scoped bookmarks, resolves real filesystem contents dynamically on demand, and supports unlimited recursive subfolder nesting with responsive breadcrumb navigation and Finder integration.

**Agent Access (MCP).** The whole library is programmable. Flipbook runs an MCP server on loopback (`127.0.0.1:7333/mcp`) next to a REST mirror (`/v1`) and a stdio bridge, so Claude Code, Codex, OpenCode, Cursor or any other MCP client can list books, import a PDF from an approved folder, read page 300, search a phrase, highlight it, fill a course, write a journal page, check SQLite integrity, export the library and undo what it did — **without a screenshot, a mouse coordinate, an OCR pass or a window being open**. Sixty-six tools and nine read-only resources, described with JSON schemas and structured errors so an agent can act on a failure instead of guessing. Read-only by default; writes need a capability the window grants; `delete_book`, `undo_operation`, `cancel_task` and `revoke_session` need a single-use confirmation token bound to the exact arguments; every path is resolved through `realpath` and confined to allowed roots; every call lands in an audit trail with the inverse needed to undo it. Details in [`docs/mcp-agent-access.md`](docs/mcp-agent-access.md).

**Online-Only Status Indicators.** Files requiring an internet connection display a small green status indicator directly at the end of their filename across all views (shelf, grid, list, inspector, and search results).

**Unified Discovery.** Consolidated single-bar search (`main/discovery-unified/`, `renderer/discovery-v2/`) queries 8 sources—including Anna's Archive / OpenLibrary, SearXNG, Wayback Machine, Wikinews, and Wikipedia—and routes results into workspace views alongside the Explore surface.

**PDF Cover Rendering.** Cover generation (`main/thumb/transport.js`, `main/thumb/engine.js`) installs `DOMMatrix`, `DOMPoint`, `ImageData`, `CanvasRenderingContext2D`, and `Path2D` from the active `canvas` build before `pdfjs-dist` loads so PDFs using tiling patterns (watermarks, boxed tables, scanned exam papers) render covers instead of falling back to placeholders.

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

**Split view.** `⌘⇧\` (or the `▥` button in the reader toolbar) opens the comparison workspace: two documents in one window, each with its own page, zoom, scroll, search and annotations. The divider is draggable, presets cover 50/50 through 30/70, and scroll sync can match the page number, the fraction of each document, or nothing at all. `Compare` reports shared phrases and one-sided paragraphs from extracted text — and says so when a document has no extractable text. Notes keep the citation; the arrangement survives a restart. See [`docs/split-view.md`](docs/split-view.md).

<img src="docs/assets/split-view.png" alt="Two PDFs side by side in the split-view workspace, each with its own page and zoom controls">

<img src="docs/assets/split-compare.png" alt="The Compare drawer listing metadata for both documents, with the panels still visible to its left">

**Edit.** Open a book in the editor to rotate, delete, reorder, extract or merge pages, or to insert and pull text. Each operation backs the book up first and writes through a temporary file, so a failure cannot leave you with a half-written PDF. Merging replaces the current book, so the backup is what you fall back to if you change your mind.

**Folder Links.** Link any directory (`⌘⇧D`) to browse real files and nested subfolders directly inside Flipbook. Security-scoped bookmarks keep folders accessible across restarts. Breadcrumb trails, back/forward history (`⌘[` / `⌘]`), Finder revelation, and relocation dialogs keep navigation fluid.

**Offline Copies.** Remote books can be made available offline with one click from the context menu or inspector. Cached in `.flipbook/offline/`, verified by size/ETag, and read directly from local storage with zero network latency.

## Tests

Flipbook is tested with Node's built-in test runner across 213 `node:test` files in `test/` — covering the store, folder resolution and navigation, storage state machines, PDF editor operations, EPUB parsing, remote streaming, MEGA shared folders, offline caching, thumbnail tiling-pattern rendering, library queries, the AI pipeline, the PDF finder, unified discovery, and research discovery's ranking, citation, graph, queue and cache engines. The new feature suites (`test/thumbnails-tiling-pattern.test.js`, `test/mega-shared-folder.test.js`, `test/unified-discovery-consolidated.test.js`) pass **18 pass, 0 fail, 1 skipped** (live MEGA network test). Note that running the full `npm test` glob includes network-dependent tests and a few pre-existing suite failures recorded in [`reports/swarm/SUMMARY.md`](reports/swarm/SUMMARY.md).

```bash
npm test
```

MCP: `npm run test:mcp` covers every tool and both transports (18 tests).

The window-dependent suites drive a real `BrowserWindow`, so they are run separately: `npm run test:ui` (reader), `npm run test:ai` (AI panel), `npm run test:discovery` (discovery surfaces and settings), `npm run test:workspace` (the split view, two real PDFs in one window), `npm run test:tabs` (the tab strip), and `npm run test:discovery:live` (a real document through the real academic sources — needs the network).

### The packaged app is not the working tree

`FlipBook.app` is a snapshot: electron-builder copies the tree into `app.asar`
at build time and nothing links it back. Editing `main/` or `renderer/` changes
what `npm start` shows and nothing else — the app in `/Applications` keeps
running whatever existed the last time it was packaged.

One command closes that gap:

```bash
npm run install:app            # pack, ad-hoc sign, smoke test, replace /Applications/FlipBook.app
npm run install:app -- --dry   # pack and verify only, /Applications untouched
npm run install:app -- --fast  # reuse an already packed dist/mac-arm64/FlipBook.app
npm run install:app -- --ensure # build only when the installed app is stale, then open it

npm run install:launcher       # once: a Dock icon that always opens the current build
```

`install:launcher` writes a small wrapper app (`/Applications/FlipBook Launcher.app`)
and adds it to the Dock as **FlipBook**. Every click asks `tools/app-current.js`
whether the installed bundle still matches the checkout; it opens the app
unchanged when it does, and runs the pack/verify/install above only when it does
not. An edit made by any agent therefore reaches the app on the next launch
instead of waiting for someone to remember `install:app`.

It refuses to install a bundle that does not match the tree: every packed file
is compared byte for byte, then the bundle is launched against a throwaway
profile and must expose a rendered Flipbook page before it replaces anything.
Signing discovery is off (`CSC_IDENTITY_AUTO_DISCOVERY=false`) because the only
identity on this machine is invalid for the codesigning policy; the bundle is
ad-hoc signed instead, which is fine locally and not shippable.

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
  mega/              public MEGA folder/file listing and share-key decryption
  thumb/             cover rendering engine and canvas/DOMMatrix render globals
  discovery-unified/ consolidated multi-source search connectors and integration
  library-files.js   file-level operations, trashing, and relocations
renderer/
  index.html         single window
  tokens.css         design tokens — type, space, colour, radius, motion
  library.js         library views, collections, search
  viewer.js          reader chrome: page-flip surface, toolbar, bookmarks, find
  tabs/              tab model, document registry, per-tab pane, tab bar, tab manager
  split-model.js     split-view layout model — sizes, placement, sync, persistence
  compare-core.js    document comparison over extracted text
  pane.js            one document surface inside the split view
  workspace.js       split view shell — tabs, panels, splitters, comparison, notes
  editor.js          page management UI
  annotate.js        annotation layer
  folder.js          folder navigation, breadcrumbs, nesting, context menus
  status-indicator.js green online-only badge across views
  offline.js         offline download progress and caching UI
  remove-sheet.js    macOS confirmation sheets for file/folder removal
  discovery-v2/      unified discovery UI, graph panel, and workspace views
  *.css, *.js        components, settings, inspector, panels, toasts
  vendor/            pdf.js 3.11, page-flip 2.0 (vendored, not bundled)
test/                node:test suites (213 test files)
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
| `Research/PDF Finder/` | PDFs the finder downloaded, plus `.part` files for interrupted transfers |
| macOS Keychain | finder API credentials and the institutional proxy, under `com.flipbook.pdf-finder` |
| sidecar `.json` | annotation layers, stored next to the book |

Streamed books are the exception: by default they stream in memory without touching disk, unless explicitly saved for offline reading via "Make Available Offline".

Deleting the app does not delete this directory. Back it up if the library matters to you.

## Limitations

Stated plainly, because they are real:

- **macOS only in practice.** Nothing prevents a Linux or Windows build, but it has not been attempted or tested.
- **Released unsigned.** `electron-builder` produces the dmg and zip in `dist/` and the release carries them with SHA-256 sums, but nothing is signed or notarised, so macOS complains on first launch. See [Get it](#get-it).
- **EPUB support is partial.** EPUB files are parsed and paginated into a combined HTML document for reading; EPUB-specific layout and CSS quirks are not fully handled.
- **Streamed books can be cached offline.** Opening a share link streams into memory; right-clicking or inspecting allows downloading to `.flipbook/offline/` for permanent offline access.
- **Streaming needs Range support for large files.** A host that returns the whole body on every request is fetched once and capped at 512 MB.
- **No sync, no cloud library, no export.** The library is local to one machine.
- **Single window.** Nothing is multiplexed across windows.
- **`npm test` runs headless, the windowed suites do not.** The default runner is the real Electron binary in `ELECTRON_RUN_AS_NODE` mode; anything that opens a `BrowserWindow` has its own script.
- **Screenshots in `shots/`** are generated by `npx electron tools/shoot.js` and `npm run test:folder`, and gitignored; they are visual QA output. The images in `docs/assets/` are downscaled captures from that harness.
- **Versions are pre-1.0.** The schema, the IPC surface and the database file have all changed during development. There are no migrations promised between releases.
- **No CI.** The suite runs locally (see [Tests](#tests)); a GitHub Actions workflow was tried, hit the native-module ABI mismatch between `npm ci` and the Electron runtime, and was removed rather than left red.

## Development notes

The design system lives in `renderer/tokens.css`, which defines the type, space, colour, radius and motion custom properties that the components read. Most styling goes through those tokens, but not all of it does: `styles.css` and `app.css` still contain raw hex values (46 and 7 respectively at the time of writing), mostly for `#fff` and print/paper edge cases. New colours belong in `tokens.css`.

Visual changes can be checked without clicking through the app:

```bash
npx electron tools/shoot.js                 # writes shots/*.png
SHOT_THEME=dark SHOT_W=1200 npx electron tools/shoot.js
```

## Releases

| Version | Date | Packages | Notes |
| --- | --- | --- | --- |
| [v0.1.0](https://github.com/Bvesroy/flipbook/releases/tag/v0.1.0) | 2026-11-19 | `FlipBook-0.1.0-arm64.dmg` (134 MB), `FlipBook-0.1.0-arm64-mac.zip` (129 MB), `SHA256SUMS.txt` | First packaged build: library, reader, page editing, split-view comparison, research discovery, PDF finder, Anna's Archive |

`SHA256SUMS.txt` ships as a release asset. Releases are built with `CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg zip`, unsigned on purpose.

## License

MIT — see [`LICENSE`](LICENSE). Copy it, fork it, ship it in a product, just keep the copyright notice. The "all rights reserved" paragraph that used to live here was accurate for exactly as long as it took to add a licence file.

Code adapted from third-party projects is listed in [`NOTICE`](NOTICE), with its original licence text. The PDF Finder's discovery architecture is adapted from ZotFetch (MIT, © Fabio Dossi).
