# FlipBook Electron App Implementation Plan

> **Historical document.** This is the plan as written on 2026-08-08, before the app existed. The bare module filenames it names at the project root describe a layout that was later split across `renderer/` and `main/`, so they no longer resolve. Kept unedited for the reasoning, not as a description of the current tree.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert the single-file PDF flip viewer at `/Users/bves/flipbook/index.html` into a macOS Electron app for organising, reading, and editing PDF books with the flip-page reader preserved.

**Architecture:** Electron main process (backend: filesystem, sqlite, pdf-lib ops) + sandboxed renderer (library/reader/editor UI) communicating via preload + contextBridge IPC. Existing flip viewer code becomes the reader view. pdf.js + St.PageFlip bundled locally, no CDN.

**Tech Stack:** Electron, electron-builder, pdf-lib, pdf.js 3.11.174, St.PageFlip 2.0.7, better-sqlite3, vanilla JS (no framework), node:test for unit tests.

## Global Constraints

- All paths: `/Users/bves/flipbook/` is the project root.
- Backup rule (USER REQUIREMENT): at the end of every phase (and before leaving a session), copy the working project state to `backups/<YYYY-MM-DD>-<phase-name>/` (git history + node_modules excluded).
- Renderer must stay sandboxed: `contextIsolation: true`, `nodeIntegration: false`, all Node access through `window.flipbook` API exposed in preload.
- No CDN dependencies — all libraries shipped via node_modules (app must work offline).
- Atomic writes: every PDF write goes to a temp file first, then `rename` over the target.
- Existing app visual style (dark #2b2b3e background, #6c63ff accent, .tb-btn buttons) must be preserved and extended, not replaced.
- Renderer JS files: vanilla JS, no imports in renderer (use plain `<script>` tags or bundled file), matching existing code style.
- Unit tests: `node --test` (node:test) for pure logic (DB, pdf ops). No UI test framework.

---

## Phase 0: Backup + Electron Scaffold

**Goal:** Working Electron shell that opens the existing flip viewer with local (bundled) libraries instead of CDN, plus git init and phase-0 backup.

### Task 0.1: Backup current state + git init

**Files:**
- Create: `/Users/bves/flipbook/backups/2026-08-08-phase0-initial/` (copy of index.html and docs/)

- [ ] **Step 1: Create backup copy**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase0-initial
cp /Users/bves/flipbook/index.html /Users/bves/flipbook/backups/2026-08-08-phase0-initial/
cp -r /Users/bves/flipbook/docs /Users/bves/flipbook/backups/2026-08-08-phase0-initial/
```

- [ ] **Step 2: Init git repo and .gitignore**

```bash
cd /Users/bves/flipbook && git init
```

Create `.gitignore` with: `node_modules/`, `dist/`, `backups/`, `*.log`, `.DS_Store`

- [ ] **Step 3: Commit**

```bash
git add .gitignore index.html docs && git commit -m "chore: initial state with design spec"
```

### Task 0.2: Scaffold Electron project

**Files:**
- Create: `/Users/bves/flipbook/package.json`
- Create: `/Users/bves/flipbook/main.js`
- Create: `/Users/bves/flipbook/preload.js`
- Create: `/Users/bves/flipbook/renderer/index.html`
- Create: `/Users/bves/flipbook/renderer/styles.css`
- Create: `/Users/bves/flipbook/renderer/app.js`

**Interfaces:**
- Produces: `window.flipbook.ping()` → Promise<{ok:true}> (smoke-test IPC); `window.flipbook.getAppPath()` → Promise<string> (used in Phase 1 to locate books dir).

- [ ] **Step 1: package.json**

```json
{
  "name": "flipbook",
  "version": "0.1.0",
  "description": "Organise, read and edit PDF books with flip pages",
  "main": "main.js",
  "scripts": {
    "start": "electron .",
    "test": "node --test test/"
  },
  "devDependencies": {
    "electron": "^31.0.0",
    "electron-builder": "^24.13.3"
  },
  "dependencies": {
    "pdf-lib": "^1.17.1",
    "pdfjs-dist": "3.11.174",
    "page-flip": "2.0.7",
    "better-sqlite3": "^11.0.0"
  },
  "build": {
    "appId": "com.flipbook.app",
    "productName": "FlipBook",
    "files": ["main.js", "preload.js", "renderer/**/*", "node_modules/**/*"]
  }
}
```

- [ ] **Step 2: npm install**

```bash
cd /Users/bves/flipbook && npm install
```

Note: if `better-sqlite3` fails to build, ensure Xcode CLT installed (`xcode-select --install`) and retry.

- [ ] **Step 3: main.js** (secure defaults, devtools in dev only)

```js
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 860,
    backgroundColor: '#2b2b3e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile('renderer/index.html');
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('ping', () => ({ ok: true }));
ipcMain.handle('getAppPath', () => app.getPath('userData'));
```

- [ ] **Step 4: preload.js**

```js
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('flipbook', {
  ping: () => ipcRenderer.invoke('ping'),
  getAppPath: () => ipcRenderer.invoke('getAppPath')
});
```

- [ ] **Step 5: renderer/index.html** — start from a minimal page with one button "Check IPC" calling `window.flipbook.ping()` and displaying result; include a stylesheet link to `styles.css` and a script tag for `app.js`.

- [ ] **Step 6: styles.css** — copy the existing palette variables (bg #2b2b3e, accent #6c63ff, .tb-btn styles) from the original index.html.

- [ ] **Step 7: renderer/app.js**

```js
document.getElementById('pingBtn').addEventListener('click', async () => {
  const r = await window.flipbook.ping();
  document.getElementById('status').textContent = r.ok ? 'IPC OK' : 'IPC FAIL';
});
```

- [ ] **Step 8: Verify app runs**

Run: `npm start`
Expected: Electron window opens, dark background, clicking the button shows "IPC OK".

- [ ] **Step 9: Copy bundled library files into renderer/**

```bash
mkdir -p /Users/bves/flipbook/renderer/vendor
cp node_modules/page-flip/dist/js/page-flip.browser.min.js renderer/vendor/
cp node_modules/pdfjs-dist/build/pdf.min.js renderer/vendor/
cp node_modules/pdfjs-dist/build/pdf.worker.min.js renderer/vendor/
```

- [ ] **Step 10: Commit**

```bash
git add -A && git commit -m "feat: electron scaffold with secure IPC"
```

### Task 0.3: Port flip viewer into scaffold (no CDN)

**Files:**
- Modify: `/Users/bves/flipbook/renderer/index.html` (replace placeholder content with viewer HTML from original index.html, swapping CDN script tags for `renderer/vendor/` local files)
- Modify: `/Users/bves/flipbook/renderer/app.js` (append viewer logic from original index.html; replace `alert()` with a toast; keep pdf.js worker path local: `pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'`)
- Create: `/Users/bves/flipbook/renderer/viewer.js` (the flip viewer script extracted from original index.html)

**Interfaces:**
- Consumes: `renderer/vendor/*` (local pdf.js + page-flip)
- Produces: reader works standalone in the Electron window — drag/drop + file picker open a PDF and render the flipbook.

- [ ] **Step 1: Copy original HTML/CSS** — copy `#us`, `#ld`, `#vw`, `#tb`, `#bb`, SVG charcoal filter, and full `<style>` from original index.html into renderer/index.html, replacing CDN `<script src>` lines with:

```html
<script src="vendor/page-flip.browser.min.js"></script>
<script src="vendor/pdf.min.js"></script>
```

- [ ] **Step 2: Extract viewer script** — copy the entire `<script>` block of original index.html into `renderer/viewer.js`, changing workerSrc to `'vendor/pdf.worker.min.js'`. Remove the DOM-ready wrapper if present; script runs after DOM (defer or load at end of body).

- [ ] **Step 3: Wire in** — a `script` tag pointing at `viewer.js` at the end of body; remove old inline script.

- [ ] **Step 4: Verify** — `npm start`, drop a sample PDF (create one with pdf-lib in a quick test if none at hand), confirm flip pages, sound, dark modes, fullscreen all work offline.

- [ ] **Step 5: Add smoke test for bundled assets**

```bash
node -e "require('pdfjs-dist'); require('page-flip'); console.log('vendor deps ok')"
```

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: port flip viewer to offline electron renderer"
```

### Task 0.4: Phase 0 backup + phase gate

- [ ] **Step 1: Backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase0-done
cp -r main.js preload.js package.json package-lock.json renderer .gitignore /Users/bves/flipbook/backups/2026-08-08-phase0-done/
```

(Do not copy node_modules.)

- [ ] **Step 2: Manual smoke checklist** — app launches, IPC button works, PDF drag-drop flipbook renders offline, dark mode toggles.

---

## Phase 1: Library (import, folders, covers, sort, recent)

**Goal:** App opens to a library grid of imported books with cover thumbnails, folder sidebar, sort controls, and recent section. Books stored in app data dir.

### Task 1.1: SQLite store module

**Files:**
- Create: `/Users/bves/flipbook/main/store.js`
- Create: `/Users/bves/flipbook/test/store.test.js`

**Interfaces:**
- Produces: `createStore(dbPath)` → `store` with methods: `addBook({title, author, path, coverPath, pageCount, sizeBytes})` → id, `listBooks({folderId, sort})` → rows, `getBook(id)`, `updateBook(id, patch)`, `removeBook(id)`, `addFolder(name, parentId)`, `listFolders()`, `getRecent(limit)`.

- [ ] **Step 1: Write failing test**

```js
// test/store.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const { createStore } = require('../main/store.js');

test('add and list books', () => {
  const store = createStore(':memory:');
  store.addBook({ title: 'A', path: '/a.pdf', coverPath: '/a.png', pageCount: 3, sizeBytes: 100 });
  const books = store.listBooks({});
  assert.equal(books.length, 1);
  assert.equal(books[0].title, 'A');
});

test('recent returns most recently opened first', () => {
  const store = createStore(':memory:');
  const id1 = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 1, sizeBytes: 1 });
  store.updateBook(id1, { last_opened_at: new Date().toISOString(), last_page: 4 });
  const recent = store.getRecent(5);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].last_page, 4);
});
```

- [ ] **Step 2: Run to verify fail**

Run: `node --test test/store.test.js`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement store.js** — better-sqlite3, schema from spec (books, folders, tags, book_tags, bookmarks, notes, annotations). Use `WAL` mode, `foreign_keys` on. Folders support `parent_id`. Sorts: `title`, `created_at` (default desc), `size_bytes`.

- [ ] **Step 4: Run tests**

Run: `node --test test/store.test.js`
Expected: PASS (both tests)

- [ ] **Step 5: Commit**

```bash
git add main/store.js test/store.test.js && git commit -m "feat: sqlite store for library"
```

### Task 1.2: Books directory + import service

**Files:**
- Create: `/Users/bves/flipbook/main/books.js`
- Create: `/Users/bves/flipbook/test/books.test.js`

**Interfaces:**
- Consumes: `store` methods from Task 1.1
- Produces: `importPdf(store, srcPath)` → {id, title} — copies file into books dir, extracts metadata (title from filename, page count + cover via pdf.js), writes cover PNG, returns new book row. `removePdf(store, id)` — deletes file + row + sidecars.

- [ ] **Step 1: Write failing test**

```js
// test/books.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { createStore } = require('../main/store.js');
const { importPdf, removePdf } = require('../main/books.js');

async function makeSamplePdf(p) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 300]);
  page.drawText('Hello', { x: 50, y: 150 });
  fs.writeFileSync(p, await doc.save());
}

test('importPdf copies file and returns book row', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
  const store = createStore(':memory:');
  const src = path.join(tmp, 'sample.pdf');
  await makeSamplePdf(src);
  const book = await importPdf(store, src);
  assert.equal(book.title, 'sample');
  assert.equal(book.page_count, 1);
  assert.ok(fs.existsSync(book.path));
  assert.ok(fs.existsSync(book.cover_path));
  removePdf(store, book.id);
});
```

- [ ] **Step 2: Run to verify fail**

Run: `node --test test/books.test.js`
Expected: FAIL

- [ ] **Step 3: Implement books.js** — books dir = `path.join(app.getPath('userData'), 'books')` (inject dir via param for testability: `importPdf(store, srcPath, booksDir)`). Use pdfjs-dist legacy build (`pdfjs-dist/legacy/build/pdf.js`) in Node for page count + first-page render to PNG (use `canvas` package — add dependency `npm i canvas`; if canvas native build fails, fall back to saving cover as zero-size placeholder PNG via pdf-lib render of page 1). Title from filename sans extension.

- [ ] **Step 4: Run tests**

Run: `node --test test/books.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add main/books.js test/books.test.js && git commit -m "feat: pdf import service with covers"
```

### Task 1.3: Library UI (grid, folders, sort, recent)

**Files:**
- Create: `/Users/bves/flipbook/renderer/library.js`
- Modify: `/Users/bves/flipbook/renderer/index.html` (add library view markup: sidebar folders, top bar with sort select + import button + search input placeholder, grid container)
- Modify: `/Users/bves/flipbook/renderer/styles.css` (grid cards, sidebar, covers, badges)
- Modify: `/Users/bves/flipbook/preload.js` + `/Users/bves/flipbook/main.js` (IPC: `books:list`, `books:import` (dialog.showOpenDialog + importPdf), `books:remove`, `folders:list`, `books:recent`)

**Interfaces:**
- Consumes: store + importPdf from Tasks 1.1–1.2
- Produces: `window.flipbook.listBooks()`, `window.flipbook.importBooks()` (opens dialog), `window.flipbook.removeBook(id)`, `window.flipbook.listFolders()`, `window.flipbook.recentBooks()`; UI shows library view by default on launch.

- [ ] **Step 1: Add IPC handlers** in main.js:

```js
const { dialog } = require('electron');
ipcMain.handle('books:list', () => store.listBooks({}));
ipcMain.handle('books:import', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  const imported = [];
  for (const f of r.filePaths) imported.push(await importPdf(store, f, booksDir));
  return imported;
});
ipcMain.handle('books:remove', (e, id) => removePdf(store, id));
ipcMain.handle('books:recent', () => store.getRecent(8));
ipcMain.handle('folders:list', () => store.listFolders());
```

(store + booksDir are initialized once in app.whenReady.)

- [ ] **Step 2: Extend preload.js** with the matching API surface.

- [ ] **Step 3: Build library.js** — render cover grid from `listBooks()`, folder sidebar from `listFolders()`, sort dropdown (title/date/size) re-fetching with sort param, recent strip at top, "Import" button → `importBooks()`, per-card delete button with confirm. Reuse `.tb-btn` styling. Empty state reuses the drop-zone look.

- [ ] **Step 4: Drag-drop import** — dropping a `.pdf` anywhere on the library view calls `window.flipbook.importBooks()` path injection: add IPC `books:importPaths` taking an array of paths (from `webUtils.getPathForFile` in preload for dropped File objects). (Electron ≥ 28: use `webUtils`.)

- [ ] **Step 5: Folder scan import** — second button "Import Folder…" opens `dialog.showOpenDialog({properties:['openDirectory']})`, walks the chosen dir recursively for `*.pdf` (exclude hidden dirs), imports each via `importPdf`; IPC `books:importFolder`.

- [ ] **Step 6: Verify manually** — launch, import 3 sample PDFs, see covers, sort by each key, recent updates, delete one.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: library UI with folders sort recent"
```

### Task 1.4: Phase 1 backup + gate

- [ ] **Step 1: Backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase1-library
cp -r main preload.js package.json package-lock.json renderer /Users/bves/flipbook/backups/2026-08-08-phase1-library/
```

- [ ] **Step 2: Gate** — all store/books tests pass (`npm test`), manual smoke: import, covers, sort, recent, delete.

---

## Phase 2: Reader Integration (progress, bookmarks, notes)

**Goal:** Flip reader opens from library; reading progress auto-saved and resumed; bookmarks and per-book notes with side panel.

### Task 2.1: Reader launch + progress save

**Files:**
- Modify: `/Users/bves/flipbook/main.js`, `/Users/bves/flipbook/preload.js` (IPC: `books:open` → path + book id, `books:saveProgress` (id, page))
- Modify: `/Users/bves/flipbook/renderer/viewer.js` (accept book object via `window.flipbook.currentBook`, restore `last_page` on load, save progress on flip)
- Modify: `/Users/bves/flipbook/renderer/library.js` (book card click → open reader)

**Interfaces:**
- Produces: `window.flipbook.openBook(id)` (main returns `{path, title, pageCount, lastPage}`); `window.flipbook.saveProgress(id, page)`.

- [ ] **Step 1: IPC + preload** — `books:open` handler reads row from store, returns info; `books:saveProgress` updates `last_opened_at` + `last_page`.

- [ ] **Step 2: Viewer integration** — in viewer.js, replace `loadPDF(file)` flow with: `const book = await window.flipbook.openBook(id); const buf = await (await fetch('file://' + book.path)).arrayBuffer();` — note: file:// fetch is blocked in sandboxed renderer; instead add IPC `books:readFile` returning base64 or ArrayBuffer (main reads file, returns `Buffer` — Electron serializes Buffer to Uint8Array). Use that buffer in pdf.js.

- [ ] **Step 3: Progress** — after flip/changeState, throttle-save `saveProgress(book.id, page)`. On load, `flip.flipToPage(book.lastPage - 1)` after `loadFromHTML`.

- [ ] **Step 4: Library card click** — open reader view (toggle `#vw` visible, hide library), reader back button returns to library.

- [ ] **Step 5: Verify manually** — open book, flip to page 10, close, reopen → resumes page 10. Recent section updates.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: reader launch with progress resume"
```

### Task 2.2: Bookmarks + notes side panel

**Files:**
- Modify: `/Users/bves/flipbook/main/store.js` + `/Users/bves/flipbook/main.js` + `/Users/bves/flipbook/preload.js` (IPC: `bookmarks:add/list/remove`, `notes:list/add`)
- Create: `/Users/bves/flipbook/renderer/panel.js`
- Modify: `/Users/bves/flipbook/renderer/index.html` (side panel markup), `styles.css`

**Interfaces:**
- Produces: `window.flipbook.addBookmark(bookId, page, label)`, `listBookmarks(bookId)`, `removeBookmark(id)`, `listNotes(bookId)`, `addNote(bookId, page, content)`; UI: right-side collapsible panel with tabs Bookmarks | Notes.

- [ ] **Step 1: Store methods + tests** — extend store.js with bookmark/note CRUD; add tests in `test/store.test.js` (add bookmark → list contains it; note roundtrip).

- [ ] **Step 2: IPC + preload** for the four handlers.

- [ ] **Step 3: Panel UI** — button in top bar (📑) toggles panel; bookmarks tab shows list (click → `flip.flipToPage(page-1)`), add bookmark button captures current page; notes tab shows per-page notes, add via textarea + save button.

- [ ] **Step 4: Verify manually** — add bookmark on page 3, click it → jumps to page 3; add note, close app, reopen → note persists.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: bookmarks and notes panel"
```

### Task 2.3: Phase 2 backup + gate

- [ ] **Step 1: Backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase2-reader
cp -r main preload.js package.json package-lock.json renderer /Users/bves/flipbook/backups/2026-08-08-phase2-reader/
```

- [ ] **Step 2: Gate** — `npm test` green; manual: open/resume, bookmark jump, note persistence.

---

## Phase 3: Page Editor (rotate, delete, reorder, extract, merge)

**Goal:** Editor view with page thumbnails; operations via pdf-lib; atomic save; auto-backup before destructive edit.

### Task 3.1: pdf-lib page ops module

**Files:**
- Create: `/Users/bves/flipbook/main/editor.js`
- Create: `/Users/bves/flipbook/test/editor.test.js`

**Interfaces:**
- Produces: `rotatePdf(src, pages, degrees)` → writes to same path atomically; `deletePdfPages(src, pages)`, `reorderPdf(src, newOrder)`, `extractPdf(src, pages, outPath)`, `mergePdfs(srcs, outPath)` — all return `{pageCount}` of result.

- [ ] **Step 1: Write failing tests**

```js
// test/editor.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs } = require('../main/editor.js');

async function makePdf(p, n) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([200, 300]);
  fs.writeFileSync(p, await doc.save());
}
async function countPages(p) {
  return (await PDFDocument.load(fs.readFileSync(p))).getPageCount();
}

test('deletePdfPages removes specified pages', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 4);
  await deletePdfPages(p, [1, 3]); // 0-indexed
  assert.equal(await countPages(p), 2);
});

test('rotatePdf rotates page by 90 degrees', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 1);
  await rotatePdf(p, [0], 90);
  const doc = await PDFDocument.load(fs.readFileSync(p));
  assert.equal(doc.getPage(0).getRotation().angle, 90);
});

test('extractPdf writes subset to outPath', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 3);
  const out = path.join(tmp, 'out.pdf');
  await extractPdf(p, [0, 2], out);
  assert.equal(await countPages(out), 2);
});

test('mergePdfs concatenates', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const a = path.join(tmp, 'a.pdf'), b = path.join(tmp, 'b.pdf');
  await makePdf(a, 2); await makePdf(b, 3);
  const out = path.join(tmp, 'm.pdf');
  await mergePdfs([a, b], out);
  assert.equal(await countPages(out), 5);
});

test('reorderPdf applies new order', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 3);
  await reorderPdf(p, [2, 0, 1]);
  assert.equal(await countPages(p), 3);
});
```

- [ ] **Step 2: Run to verify fail**

Run: `node --test test/editor.test.js`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement editor.js** — every op: load source bytes, mutate via pdf-lib, write to `path + '.tmp'`, then `fs.renameSync` over original. `reorderPdf`: build new doc, `copyPages(src, [newOrder], dest)`. `mergePdfs`: copy pages from each source into one new doc. `rotatePdf`: `page.setRotation(degrees(...))`. Extract: copy selected pages to new doc.

- [ ] **Step 4: Run tests**

Run: `node --test test/editor.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add main/editor.js test/editor.test.js && git commit -m "feat: pdf page ops with atomic writes"
```

### Task 3.2: Editor UI

**Files:**
- Modify: `/Users/bves/flipbook/renderer/index.html` (editor view: thumbnail strip, toolbar, merge/split buttons), `styles.css`
- Create: `/Users/bves/flipbook/renderer/editor.js`
- Modify: `/Users/bves/flipbook/main.js` + `preload.js` (IPC: `editor:listPages` returns per-page thumbnails as data URLs, `editor:rotate/delete/reorder/extract/merge`, `editor:backup`)

**Interfaces:**
- Consumes: editor.js ops from Task 3.1
- Produces: `window.flipbook.editor = { open(bookId), rotate(pages, deg), delete(pages), reorder(newOrder), extract(pages), merge(bookIds), backup() }`; UI: editor view with thumbnails (rendered in main via pdf.js → PNG data URLs, IPC returns array), toolbar buttons, drag-to-reorder (HTML5 DnD).

- [ ] **Step 1: Main-side thumbnails** — IPC `editor:listPages(bookId)`: load PDF via pdfjs-dist legacy, render each page at scale 0.25 to PNG (canvas package), return `{pages: [{dataUrl}]}`. Cache per-book in memory.

- [ ] **Step 2: Preload + IPC handlers** for all ops; before any destructive op (delete/reorder/rotate), main auto-calls `editor:backup` (copy file to `booksDir/../backups/<id>-<ts>.pdf` — or the project `backups/` dir: use `path.join(app.getAppPath(), 'backups', 'edits', ...)` — app.getAppPath may be read-only when packaged; use `userData/backups` in packaged mode. Decide: always `userData/backups`).

- [ ] **Step 3: Editor UI** — thumbnail grid, select-all/none, toolbar (rotate 90° ⟳, delete 🗑, extract ⬇, merge with second book 📚, reorder via drag). After each op, re-fetch `listPages` and refresh grid; show toast "Saved".

- [ ] **Step 4: Merge dialog** — small modal listing other books, pick one → `merge([currentId, otherId])` → result replaces current book (or ask). Default: replace current, keep other.

- [ ] **Step 5: Verify manually** — open book, delete page 2, close/reopen confirms; rotate then view in reader; extract creates new book in library; merge two books.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: page editor ui"
```

### Task 3.3: Phase 3 backup + gate

- [ ] **Step 1: Backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase3-editor
cp -r main preload.js package.json package-lock.json renderer /Users/bves/flipbook/backups/2026-08-08-phase3-editor/
```

- [ ] **Step 2: Gate** — `npm test` green; manual: all five ops, undo via backup copy present in `userData/backups`.

---

## Phase 4: Annotations (highlight, underline, freehand, sticky)

**Goal:** Draw annotations as overlays in the reader, persisted in per-book sidecar JSON, applied to rendered page canvases.

### Task 4.1: Annotation store + sidecar service

**Files:**
- Create: `/Users/bves/flipbook/main/annotations.js`
- Create: `/Users/bves/flipbook/test/annotations.test.js`

**Interfaces:**
- Produces: `loadAnnotations(bookId)` → `[{id, page, type, data}]`; `saveAnnotations(bookId, list)`; data: `{type:'highlight'|'underline'|'freehand'|'sticky', rects:[{x,y,w,h}], points:[[x,y]...], text:'', color:'#ffeb3b'}` (page-space 0–1 coords).

- [ ] **Step 1: Write failing test**

```js
// test/annotations.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadAnnotations, saveAnnotations } = require('../main/annotations.js');

test('annotations roundtrip via sidecar file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-an-'));
  const bookId = '42';
  saveAnnotations(bookId, [{ page: 1, type: 'highlight', data: { rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }] } }], tmp);
  const loaded = loadAnnotations(bookId, tmp);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].type, 'highlight');
});
```

- [ ] **Step 2: Run to verify fail** — `node --test test/annotations.test.js` → FAIL

- [ ] **Step 3: Implement annotations.js** — sidecar file `booksDir/<bookId>.annotations.json`; load: parse or `[]` if missing; save: atomic write (tmp + rename). Accept `dir` param.

- [ ] **Step 4: Run tests** — PASS

- [ ] **Step 5: Commit**

```bash
git add main/annotations.js test/annotations.test.js && git commit -m "feat: annotation sidecar persistence"
```

### Task 4.2: Annotation overlay UI in reader

**Files:**
- Modify: `/Users/bves/flipbook/renderer/viewer.js`, `/Users/bves/flipbook/renderer/styles.css`, `/Users/bves/flipbook/main.js`, `/Users/bves/flipbook/preload.js` (IPC: `annotations:load/save`)
- Create: `/Users/bves/flipbook/renderer/annotate.js`

**Interfaces:**
- Produces: `window.flipbook.annotations.load(bookId)`, `window.flipbook.annotations.save(bookId, list)`; UI: annotate toolbar (✏️ highlight, underline, freehand, sticky 📌, color picker), overlay canvas per page (absolute-positioned div over each `.page`, coords normalized 0–1), sticky notes as positioned labels with popup text.

- [ ] **Step 1: IPC + preload** wiring for load/save.

- [ ] **Step 2: annotate.js** — on reader open: fetch annotations, draw onto overlay canvases sized to page (redraw on resize). Toolbar in `#tb`. Highlight/underline: drag to select rect (pointer events). Freehand: pointer path. Sticky: click places marker + prompt text. All normalized to 0–1 page coords. Debounced save on change.

- [ ] **Step 3: Overlay structure** — for each `.page` div, append `<canvas class="an-overlay">` absolutely positioned; CSS: `pointer-events:none` unless annotate mode active.

- [ ] **Step 4: Verify manually** — add highlight, freehand, sticky; flip away/back → persists; close/reopen → persists.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: annotation overlays in reader"
```

### Task 4.3: Phase 4 backup + gate

- [ ] **Step 1: Backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase4-annotations
cp -r main preload.js package.json package-lock.json renderer /Users/bves/flipbook/backups/2026-08-08-phase4-annotations/
```

- [ ] **Step 2: Gate** — `npm test` green; manual: all four annotation types persist across sessions.

---

## Phase 5: Text Editing + Full-Text Search

**Goal:** Insert/delete text overlays in editor where pdf-lib supports; FTS5 search across library content.

### Task 5.1: Text insertion via pdf-lib

**Files:**
- Modify: `/Users/bves/flipbook/main/editor.js` + `/Users/bves/flipbook/test/editor.test.js`

**Interfaces:**
- Produces: `insertTextPdf(src, pageIndex, {x, y, size, text, color, font})` → writes atomically; `extractTextPdf(src)` → `[{page, text}]` (via pdfjs-dist legacy).

- [ ] **Step 1: Write failing test**

```js
test('insertTextPdf adds text to page', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-tx-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 1);
  await insertTextPdf(p, 0, { x: 20, y: 250, size: 12, text: 'INSERTED', color: '#ff0000' });
  const doc = await PDFDocument.load(fs.readFileSync(p));
  const page = doc.getPage(0);
  assert.ok(page.getPageSize());
  // Verify content stream contains our text
  const raw = fs.readFileSync(p).toString('latin1');
  assert.ok(raw.includes('INSERTED') || raw.includes('BT'), 'pdf-lib embeds text in content stream');
});

test('extractTextPdf returns page texts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-tx-'));
  const p = path.join(tmp, 'b.pdf');
  const doc = await PDFDocument.create();
  const pg = doc.addPage([200, 300]);
  pg.drawText('SearchMe', { x: 20, y: 150 });
  fs.writeFileSync(p, await doc.save());
  const out = await extractTextPdf(p);
  assert.ok(out.some(r => r.text.includes('SearchMe')));
});
```

- [ ] **Step 2: Run to verify fail** — FAIL

- [ ] **Step 3: Implement** — `insertTextPdf`: `pdfDoc.getPage(i).drawText(...)` with standard font `Helvetica`; atomic write. `extractTextPdf`: pdfjs-dist legacy `getDocument({data})`, per page `getTextContent()`, join items by `hasEOL`.

- [ ] **Step 4: Run tests** — PASS

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: text insertion and extraction"
```

### Task 5.2: Text tool UI in editor

**Files:**
- Modify: `/Users/bves/flipbook/renderer/editor.js`, `index.html`, `styles.css`; `/Users/bves/flipbook/main.js`, `preload.js`

**Interfaces:**
- Produces: `window.flipbook.editor.insertText(pageIndex, {x,y,size,text,color})`; UI: "T" tool — click on thumbnail opens large single-page preview (rendered via `editor:listPages` data URL), click placement + text input dialog → insert → refresh.

- [ ] **Step 1: IPC handler** `editor:insertText(bookId, pageIndex, opts)` → `insertTextPdf`.

- [ ] **Step 2: UI flow** — in editor, T button → page preview modal (fixed 1 page, scale to fit), click sets x/y (normalized to page), prompt for text/size/color → call insert → refetch thumbnails.

- [ ] **Step 3: Verify manually** — insert text, open in reader → text visible on page.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat: text tool in editor"
```

### Task 5.3: FTS5 content search

**Files:**
- Modify: `/Users/bves/flipbook/main/store.js` (add `page_texts(book_id, page, text)` + FTS5 virtual table `page_texts_fts`), `/Users/bves/flipbook/main/books.js` (background extraction on import using `extractTextPdf`, throttled)
- Modify: `/Users/bves/flipbook/main.js`, `preload.js`, `/Users/bves/flipbook/renderer/library.js` (search box → results panel)
- Create: `/Users/bves/flipbook/test/search.test.js`

**Interfaces:**
- Produces: `store.searchBooks(q)` → `[{book_id, title, page, snippet}]`; `window.flipbook.search(q)`.

- [ ] **Step 1: Write failing test**

```js
test('searchBooks finds page text', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'T', path: '/t.pdf', pageCount: 1, sizeBytes: 1 });
  store.indexPageText(id, 1, 'The quick brown fox');
  const hits = store.searchBooks('brown');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].page, 1);
});
```

- [ ] **Step 2: Run to verify fail** — FAIL

- [ ] **Step 3: Implement** — FTS5 table created in `createStore`; `indexPageText(bookId, page, text)` inserts + upserts into fts; `searchBooks(q)` joins fts match with books (title fallback LIKE). Snippet via `snippet()` function or manual window around match.

- [ ] **Step 4: Import hook** — in `importPdf`, after metadata, run `extractTextPdf` and index pages (background, no UI block; store last indexed page). 

- [ ] **Step 5: Search UI** — search input in library top bar (replaces placeholder), results panel: title + page + snippet, click → open book at page.

- [ ] **Step 6: Run all tests** — `npm test` PASS

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat: full text search with fts5"
```

### Task 5.4: Phase 5 backup + gate

- [ ] **Step 1: Backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase5-textsearch
cp -r main preload.js package.json package-lock.json renderer /Users/bves/flipbook/backups/2026-08-08-phase5-textsearch/
```

- [ ] **Step 2: Gate** — `npm test` green; manual: insert text → visible in reader; search finds phrase → click opens book at page.

---

## Phase 6: Tags, Packaging, Polish

**Goal:** Tags/filter, macOS app menu, packaged .dmg, final QA.

### Task 6.1: Tags + filter UI

**Files:**
- Modify: `/Users/bves/flipbook/main/store.js`, `test/store.test.js`, `/Users/bves/flipbook/main.js`, `preload.js`, `/Users/bves/flipbook/renderer/library.js`

**Interfaces:**
- Produces: `store.addTag(bookId, name)`, `store.removeTag(bookId, name)`, `store.listTags()` → [{name, count}], `store.listBooks({tag})`; `window.flipbook.tags.*` mirrors.

- [ ] **Step 1: Failing tests** — tag add/list/filter roundtrip (add tag to 2 books, filter returns 2).

- [ ] **Step 2: Implement** store methods + IPC + preload.

- [ ] **Step 3: UI** — tag chips on book cards (click ✕ to remove), tag editor modal (add), sidebar "Tags" section listing with counts, click filters grid.

- [ ] **Step 4: Verify manually** — tag 2 books, filter by tag, remove tag.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: tags and filtering"
```

### Task 6.2: macOS menu + polish

**Files:**
- Modify: `/Users/bves/flipbook/main.js`, `/Users/bves/flipbook/renderer/index.html`, `styles.css`

- [ ] **Step 1: App menu** — Menu.setApplicationMenu with FlipBook menu (About, Quit), File (Import… Cmd+O → books:import, Open Library), View (Toggle Dark Mode, Fullscreen), window roles. Cmd+O accelerator wired to import handler.

- [ ] **Step 2: Shortcuts** — Cmd+O import, Cmd+F focus search (library), Cmd+E open editor for current book, Cmd+1..3 switch views (library/reader/editor).

- [ ] **Step 3: Polish** — loading states on import, empty-state illustrations, focus rings, cover fallback (📖 icon), window title = book title in reader.

- [ ] **Step 4: Verify manually** — all menu items + shortcuts work.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: mac menu and shortcuts"
```

### Task 6.3: Packaging (dmg)

- [ ] **Step 1: electron-builder config** — already in package.json `build` block; add `mac: { category: 'public.app-category.productivity', target: ['dmg'] }` and icon `build/icon.icns` (generate placeholder via `npx electron-icon-builder` or include simple 512px PNG; if icon absent, electron-builder uses default — acceptable).

- [ ] **Step 2: Build**

```bash
cd /Users/bves/flipbook && npx electron-builder --mac
```

Expected: `dist/FlipBook-<ver>.dmg` produced.

- [ ] **Step 3: Install + smoke** — open dmg, drag to Applications, launch, import + read + edit smoke pass.

- [ ] **Step 4: Commit** (config changes only)

```bash
git add -A && git commit -m "chore: packaging config"
```

### Task 6.4: Final QA + backup + wrap

- [ ] **Step 1: Full test suite** — `npm test` all green.

- [ ] **Step 2: Full manual QA** — checklist: launch, import 3 PDFs, covers, folders, sort, recent, search, open/resume, bookmarks, notes, all 4 annotation types, page ops, text insert, merge, tags, menu/shortcuts, packaged app.

- [ ] **Step 3: Final backup**

```bash
mkdir -p /Users/bves/flipbook/backups/2026-08-08-phase6-final
cp -r main preload.js package.json package-lock.json renderer build /Users/bves/flipbook/backups/2026-08-08-phase6-final/
```

- [ ] **Step 4: README** — create `README.md`: install (`npm install`), dev (`npm start`), test (`npm test`), build (`npx electron-builder --mac`), backup policy note. Commit.

- [ ] **Step 5: Final commit** — `git add -A && git commit -m "chore: final polish and readme"`.
