# Contract: folder PDF extraction (REAL tree port, v1)

**Status:** Stage 1 interface lock for the `/swarms` folder-extraction port. Binding interface: signatures and semantics below. This tree is `/Users/bves/Developer/Projects/flipbook`. The previous implementation in `/Users/bves/flipbook` (stale copy) is the reference only and MUST NOT be edited by this port. Modules named below may not exist yet; do not treat not-yet-existing implementations as inspected fact.

## 1. Goal

Every PDF in every registered folder (local + cloud, recursive) becomes a REAL library row — visible in All Books, Explorer/Finder and in a category named after the folder — without deleting the folder link, the source file, or any existing book. Extraction is additive and idempotent: re-running reuses rows and re-categorizes them.

**Tree difference that must be ported correctly:** this tree has NO derived-book merge. There is no `folders:allBooks` channel and no `listFolderDerivedBooks` method (grep-verified); `main/folder-books.js` does not exist. All Books reads only real rows through `window.flipbook.libraryAll(...)` in `renderer/app.js:161`. The stale contract's clause "do not change the derived-books merge in `loadView`" does NOT apply here; do not invent a fallback merge. The successful outcome is that extraction alone makes those real rows appear.

## 2. Pure engine: `main/folder-extract.js`

Export exactly:

```js
extractFolderBooks({ store, importLocal = null, importRemote = null, resolve = null, limits = {}, categorizeByFolder = true, now = Date.now })
  -> Promise<report>
```

Report (all fields always present):

```js
{
  folders: [{ id, name, kind, discovered, imported, reused, failed, truncated, categoryId }],
  imported: [book, ...],   // new real rows
  reused:   [book, ...],   // deduped / already-present rows; still categorized
  failed:   [{ folderId, folderName, name, path, message }],
  totals:   { folders, discovered, imported, reused, failed, categorized },
  truncated: false
}
```

Behavior:

1. Iterate `store.listRootFolders()` (`main/store.js:2638`) only. NEVER call removeLink/deleteLink; never delete or move a source file.
2. Local: recursively enumerate `.pdf` files; skip dotfiles; dedupe by canonical realpath (`fs.realpathSync`, lowercase key on darwin/win32) within the run and against paths already in `store.listAll()` (`main/store.js:2731`); guard symlink cycles by tracking visited realpaths and refusing to descend into an ancestor. For each new file `await importLocal(absPath)`; result `{ book, reason, reused }` → imported/reused/failed (a `reason` with no book is a failure with `message = reason`).
3. Cloud: `await resolve(folder)`; only listings with `state === 'ok'` are processed. Walk `files` where `readable === true` and recurse into `folders`. Dedupe by `provider:remoteId` and normalized remote URL against existing rows. For each `await importRemote({ url, provider, remoteId, titleHint })`; a thrown error → failed. Recursion caveat: `resolveFolder(folder)` in `main/folders.js:371-385` reads `folder.provider` and `folder.remote_id`, while child entries from the listing (`main/folders.js:328-352`) carry `remoteId` (camelCase). Pass a synthetic folder carrying both `remote_id` and `remoteId` plus `provider`/`name` when resolving children.
4. Categorization (default on): for each named folder, `store.getCategoryByNameAndParent(name, null)` (`main/store.js:2110`) or `store.addCategory({ name, source: 'user' })` (`:2080`); for every imported OR reused row call `store.addBookToCategory(book.id, categoryId)` (`:2547`, additive `INSERT OR IGNORE`). Count each successful add in `totals.categorized`; set `categoryId` (null when disabled/failed).
5. Caps (overridable via `limits`): `maxDepth 8`, `maxFoldersPerLevel 100`, `maxFilesPerFolder 1000`, `maxBooks 2000`, `budgetMs 15000`. Measure time only via injected `now`. **A cap stops enumeration (`collectHalt`), it must NOT abort processing of tasks already collected (`halt` stays false for draining).** Set `truncated: true` whenever any cap or budget stops discovery.
6. Deterministic output: sort discovered files and report arrays by lowercase title/path (bytewise compare).
7. Purity: Node built-ins only; no Electron imports, no `require('./ipc')`, no global timers; all side effects injected.

## 3. IPC: `main/ipc.js`

Require at top near the other `main/` requires (adjacent to `main/folders.js` at `:76`):

```js
const { extractFolderBooks } = require('./folder-extract');
```

Add exactly one handler **immediately after `folders:importContents`** (which ends at `:1897`):

```js
ipcMain.handle('folders:extractAll', async () => {
  const report = await extractFolderBooks({
    store,
    importLocal: importOne,
    importRemote: addRemoteBook,
    resolve: resolveFolder
  });
  if (report.imported.length) {
    scheduleAutoOrganize('folder-extract');
    indexBooksSoon(report.imported);
  }
  return report;
});
```

In-scope anchors: `importOne` `:945`, `scheduleAutoOrganize` `:530`, `indexBooksSoon` `:224`, `addRemoteBook` `:1976`, `resolveFolder` imported `:76`. Grep `folders:extractAll` before registering — a duplicate `ipcMain.handle` throws at startup.

## 4. Preload: `preload.js`

Inside the `folders: { ... }` bridge (`:163-183`, beside `importContents` at `:174`):

```js
extractAll: () => ipcRenderer.invoke('folders:extractAll'),
```

## 5. Renderer

- `renderer/index.html`: in the Folders navgroup header (`:249-257`), beside `#addFolderBtn` (`:252`), add `<button class="iconbtn iconbtn--xs" id="extractFolderBooksBtn" title="Extract every PDF from your folders into the library" aria-label="Extract folder books into library" data-icon="download">Extract all</button>`. Reuse existing navgroup/iconbtn classes; no new stylesheet required.
- `renderer/app.js`: wire the button next to the existing `#addFolderBtn` handler (`:902-908`) with an `extractFolderBooksBtn` click listener. Guard `window.flipbook.folders.extractAll` availability; on click `const report = await window.flipbook.folders.extractAll()`; toast `Imported ${report.totals.imported} books`, `${report.totals.reused} already in library`, `${report.totals.failed} could not be imported`, and "Some folders were truncated" when `report.truncated`; then call `refresh()` (`:168`) so Explorer/Finder, categories, All Books and sidebar counts repaint. No derived-books code to preserve (see §1).

## 6. Tests and docs (other agents)

- `test/folder-extract.test.js` — engine: real temp dirs, injected import/resolve stubs, cap + `collectHalt` drain behavior, dedupe/reuse/categorization.
- `test/folder-extract-ui.test.js` — source contracts for ipc/preload/index/app; assert the locked interface, not current disk state; skip only when a module is absent.
- `docs/folder-extraction.md` — user-facing behavior and how to run it.

## 7. Invariants

- NEVER touch `renderer/leon-vasari-effects.css`, `leon-vasari-effects.js`, their links in `index.html`, PanelUI files, the settings ecosystem, or `renderer/tabs/document-pane.js` (`AGENTS.md:1-22`).
- Do not delete/rename folder links or source PDFs; no destructive cleanup of any kind.
- The stale `/Users/bves/flipbook` tree is out of scope for the port: read-only reference, zero writes.

## 8. Known discrepancy (do not paper over)

DB reports 529 books but the user sees 512 in All Books. Port agents must NOT invent a 512 cap or filter to "explain" it. Investigate separately with read-only queries; extraction must not bake in that number.

## 9. Verified anchors (read-only at write time; lines may drift)

`main/store.js`: `addCategory` `:2080`, `getCategoryByNameAndParent` `:2110`, `addBookToCategory` `:2547`, `listRootFolders` `:2638`, `listAll` `:2731`. `main/ipc.js`: `resolveFolder` import `:76`, `indexBooksSoon` `:224`, `scheduleAutoOrganize` `:530`, `importOne` `:945`, `folders:importContents` `:1859-1897`, `addRemoteBook` `:1976`. `main/folders.js:328-385` (cloud listing + `resolveFolder`). `preload.js:163-183`. `renderer/index.html:249-257`. `renderer/app.js:161` (`libraryAll`), `:168` (`refresh`), `:902-908` (folder button wiring).

**Scope:** this file is the sole artifact of Stage 1. Drift between parallel implementations and this document is reconciled against this contract.

## Exhaustive extraction (v2)

This section supersedes §2 item 5 (caps) and §5 (UI reporting). Everything else in §§1–9 stays binding. It is a contract for the next implementation pass, not a description of code already on disk.

### Goal
- EVERY readable PDF in every registered folder and every nested subfolder must be imported into All Books. No cap may silently omit a PDF. `truncated` must be `false` for a completed run unless a filesystem/provider error actually prevented listing.
- A cap is a failure of extraction, not a normal outcome: if a PDF is omitted because a cap fired, the run must say so explicitly (see `limitsHit`) so the person can re-run with higher limits.

### New limits (all overridable via `limits`)
| Key | v2 value | Old value |
|---|---|---|
| `maxDepth` | 24 | 8 |
| `maxFoldersPerLevel` | 1000 | 100 |
| `maxFilesPerFolder` | 10000 | 1000 |
| `maxBooks` | 50000 | 2000 |
| `budgetMs` | 3600000 (1 hour) | 15000 (code already raised to 600000) |

### Budget and cap semantics
- `budgetMs` applies ONLY to enumeration. `processTasks` always processes every task already collected; a discovery stop must never abort or discard collected imports.
- If a budget or cap is hit, report `truncated: true` AND include `limitsHit` in `report.totals`, describing which cap fired, e.g.:
  `totals: { ..., truncated: true, limitsHit: ['maxDepth', 'maxFoldersPerLevel:1000'] }`.
  `limitsHit` is an array of strings and is `[]` on a clean run. The UI uses it to tell the person which limit to raise.
- A filesystem/provider listing error is reported in `failed`, never as a silent truncation.

### Idempotency and categorization
- Re-running never duplicates rows. Remote PDFs dedupe by `provider + remoteId` and by normalized URL; local PDFs dedupe by canonical realpath (`fs.realpathSync`, case-folded on darwin/win32). Existing rows are re-emitted as `reused` and re-categorized.
- Categorization remains additive per folder name (`INSERT OR IGNORE`). Existing categories and links are preserved; extraction never removes or replaces them.

### UI ("Extract all") flow
- Report `imported`, `reused`, `failed`, and `truncated` honestly from `report.totals`/`report.truncated`; when `limitsHit` is non-empty, name the fired limits in the toast.
- Refresh All Books (and Explorer/Finder, categories, sidebar counts) after any import via `refresh()`. No derived-books code to preserve (see §1).

### Verification required
- Engine test: deep nesting beyond the old `maxDepth` 8 (e.g. 10+ levels) imports all PDFs and is not truncated under v2 limits.
- Engine test: a wide folder beyond the old `maxFoldersPerLevel` 100 (e.g. 150+ subfolders) imports all PDFs and is not truncated under v2 limits.
- Engine test: a forced cap hit yields `truncated: true` and a `limitsHit` entry naming the cap, while all already-collected tasks still process.

### Observed baseline (last extraction report, read-only facts)
- 4 Drive folders; 755 discovered, 751 imported, 4 reused, 0 failed; `truncated: true` only for "The Data Scientist's Toolbox - Moad HANI" (608 discovered).
- Earlier failure cause: a 15s budget aborted `processTasks`; fixed to 600s and processing all collected tasks remains the invariant.
- Residual risk that motivates v2: old caps (`maxDepth 8`, `maxFoldersPerLevel 100`, `maxFilesPerFolder 1000`, `maxBooks 2000`) mark truncation and can omit PDFs in deep/wide Drive trees.
