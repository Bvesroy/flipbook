# Flipbook — Feature Contract

**Status:** binding interface specification for the current feature wave
**Owner:** Agent 1 (Architecture, Data Model & Integration Coordinator)
**Version:** 1.0 — derived from the code as it exists at `c5c898d`
**Audience:** Agents 2–5, and any human reviewing their output

This document is the single source of truth for how Flipbook represents a file,
where that file lives, what state it is in, and which module owns each
transition between states. It was written by reading the actual implementation
(`main/store.js`, `main/books.js`, `main/stream.js`, `main/ipc.js`,
`preload.js`, `renderer/store.js`, `renderer/library.js`, `renderer/viewer.js`,
`renderer/inspector.js`), not from a plan.

Everything below is normative unless it is explicitly marked *proposed*. Items
marked **proposed** are the ones this wave introduces; they are specified here so
all four agents build against the same contract instead of inventing four
shapes.

---

## 1. What Flipbook is today

### 1.1 Stack and process split

| Layer | Location | Responsibility |
| --- | --- | --- |
| Main process | `main.js`, `main/*.js` | Filesystem, SQLite, network, PDF/EPUB processing. Owns all truth. |
| Preload bridge | `preload.js` | `contextBridge` only. Every renderer capability is an explicit function; there is no `ipcRenderer` in the renderer. |
| Renderer | `renderer/*.js` | Views, reader, editor, inspector. No Node, no `fs`, no `fetch` to the store. |
| Store (DB) | `main/store.js` | `better-sqlite3`, WAL, foreign keys on. One table family, migrations applied at open. |

Rules already in force and not to be broken:

- `contextIsolation: true`, `nodeIntegration: false`.
- Only plain, structured-cloneable values cross IPC. Buffers are returned as
  `Uint8Array`; byte ranges are requested window by window.
- The renderer never computes library-wide aggregates by loading every row; the
  store answers those questions (`library:home`, `library:all`, `library:search`).
- Native modules (`better-sqlite3`, `canvas`) are compiled against Electron's
  ABI. Tests run through `npm run test:electron`, never plain `npm test`.

### 1.2 On-disk layout (the actual storage architecture)

```
~/Library/Application Support/FlipBook/          <- app.getPath('userData')
├── flipbook.db                                   <- SQLite: the library
├── flipbook.db-wal, -shm                         <- WAL companions
├── books/                                        <- the managed store
│   ├── <Date.now()>-<uuid8>-<original name>.pdf  <- the imported copy
│   ├── <Date.now()>-<uuid8>-<original name>.png  <- rendered cover
│   ├── <bookId>.annotations.json                 <- annotation overlay data
│   └── <bookPath>.json                           <- legacy per-book sidecar (removed on delete)
└── backups/
    └── <bookId>-<Date.now()>.pdf                 <- pre-destructive-op backup
```

Invariants:

1. **Import copies, never moves.** The user's original file is untouched; deleting
   a book from the library does not touch the original (`main/books.js`:
   `importPdf` copies, `removePdf` unlinks only the managed copy, cover, and sidecar).
2. **Managed file names are unique by construction** — timestamp plus UUID prefix
   plus the original basename, so two books named `book.pdf` can coexist.
3. **Covers live next to the book they belong to**, same stem, `.png`.
4. **Annotations are keyed by book id, not by path**, so an edited or renamed book
   keeps its annotations.
5. **Every destructive PDF operation backs up first** (`backupBook` in
   `main/ipc.js`) and writes through a temp file (`writeAtomic`).
6. **Remote books have no managed file at all.** Their `path` column holds the
   resolved URL. Nothing is written to disk for them — not a cache, not a
   thumbnail, not a sidecar.

### 1.3 Current data model

`books` is the only table that describes a file. Relevant columns:

| Column | Type | Meaning today |
| --- | --- | --- |
| `id` | INTEGER PK | Book identity. Stable. All child rows hang off it. |
| `title` | TEXT | Display title (basename at import, `titleHint` at link add). |
| `author` | TEXT | Optional metadata. |
| `path` | TEXT | **Overloaded**: a managed filesystem path for `source='local'`, a URL for `source='remote'`. |
| `cover_path` | TEXT | Managed `.png` path, or `NULL` for remote books. |
| `page_count` | INTEGER | `NULL` until known. Remote books learn it at first open. |
| `size_bytes` | INTEGER | `statSync(srcPath).size` at import; `probe().length` for remote. |
| `format` | TEXT | `'pdf'` (default) or `'epub'`. |
| `source` | TEXT | `'local'` \| `'remote'`. **This is the only state switch that exists today.** |
| `remote_url` | TEXT | Resolved fetchable URL. |
| `remote_provider` | TEXT | `gdrive` \| `gdrive-folder` \| `onedrive` \| `dropbox` \| arbitrary host. |
| `remote_id` | TEXT | Provider file id, where one exists. |
| `remote_etag` | TEXT | ETag captured at probe time. |
| `folder_id` | INTEGER FK | Collection membership (`folders` table, cascade-safe: `ON DELETE SET NULL` on delete via `deleteFolder`'s explicit UPDATE). |
| `is_favorite`, `last_opened_at`, `last_page`, `created_at` | | Reading/UX state. |
| `paginated_path`, `paginated_at` | TEXT | EPUB → combined-HTML artifact (see `main/epub.js`), not yet wired into import. |
| `series_index`, `publisher`, `published_at`, `description`, `genre` | | Calibre-derived metadata. |

Child tables: `folders`, `tags`, `book_tags`, `bookmarks`, `notes`,
`annotations`, `reading_history` — all `ON DELETE CASCADE` from `books`.

`COLUMN_MAP` in `main/store.js` is the **only** sanctioned way to write book
columns: `updateBook(id, patch)` maps camelCase → snake_case and silently drops
unknown keys. New columns must be added to `SCHEMA`, to `migrate()`, **and** to
`COLUMN_MAP`, in that order.

### 1.4 What is missing (the reason this document exists)

The model above collapses six user-visible file situations into two:

| Real situation | Represented today as | Consequence |
| --- | --- | --- |
| Local file, copied into the store | `source='local'` | Works. |
| Local file the user wants *tracked in place* | impossible | Not supported. `path` is always a managed copy. |
| Online-only book (streams from a URL) | `source='remote'` | Works in the reader; the library has no way to say "this needs the network". |
| Available offline (a local copy of a remote book exists) | impossible | Cannot be expressed. |
| Missing/inaccessible local file (user deleted `books/…pdf`, or the drive is gone) | `source='local'` with a dead path | Open fails with an opaque `ENOENT` through `readFile`. |
| Local folder as a library root | impossible | Import folder is a one-shot copy, not a tracked root. |

The `source` column answers "where did this come from". It does not answer
"can I read it right now". That second question is what the rest of this
document fixes.

---

## 2. File-state model (normative)

### 2.1 Two orthogonal facts, not one enum

A book's storage is described by **two** independent fields. Collapsing them into
a single enum is the mistake that produced the current gap: `remote` and
`offline` are not alternatives, they are different questions.

**`origin`** — where the canonical bytes live, and whether Flipbook owns them:

| `origin` | Meaning | `path` holds |
| --- | --- | --- |
| `local` | Flipbook owns a managed copy in `books/`. | Absolute managed path.
| `linked` | The file stays where the user keeps it; Flipbook tracks it. | Absolute external path.
| `remote` | The canonical bytes are on the network; nothing is owned. | Resolved fetchable URL.

**`availability`** — derived, never stored by hand:

| `availability` | Meaning | How it is determined |
| --- | --- | --- |
| `offline` | Readable from disk with no network. | `origin` is `local` or `linked`, and the file exists and is readable. Also: `origin='remote'` **with** a valid `offline_copy_path`. |
| `online-only` | Readable, but the bytes must come off the network for this session. | `origin='remote'` and no valid offline copy. |
| `missing` | Not readable: the expected local file is absent or unreadable. | `origin` is `local`/`linked` and `stat`/`access` fails. Also: `origin='remote'` with no offline copy **and** the host reports a dead link (4xx/410). |
| `unknown` | Not yet probed. | Freshly added row that has never been opened or checked. |

`availability` is a **projection**, computed on read
(`describeStorage(row)` in the new `main/storage.js`), and cached only in
memory. It must never be persisted as a truth claim: a file can disappear
between two launches, and a stored `offline` that is now `missing` is worse than
no value at all. A *last known* value may be persisted as
`storage_checked_at` + `storage_status` **for display only**, and the projection
must recompute before any read attempt.

### 2.2 The state table

Every state a book can be in, and what the UI and services must do:

| # | State | `origin` | offline copy | Open path | Library affordance |
| --- | --- | --- | --- | --- | --- |
| S1 | Local, managed | `local` | n/a | `books:readFile` | Normal. |
| S2 | Local, tracked in place | `linked` | n/a | `books:readFile` (external path) | Normal + "Linked file" detail row. |
| S3 | Online-only | `remote` | none | `stream:open` + `stream:readRange` | Cloud badge, "Needs network". |
| S4 | Downloading | `remote` | partial `.part` | Reader blocked, progress shown | Progress in inspector, cancellable. |
| S5 | Available offline | `remote` | complete, validated | `books:readFile` on the local copy | Filled cloud-slash badge, "Available offline". |
| S6 | Local file missing | `local`/`linked` | n/a | none | Warning badge, "Locate…" / "Remove". |
| S7 | Remote link dead | `remote` | none | none until re-linked | Warning badge, "Check link" / "File as missing". |

Rationale for S5 reading from the local copy: a downloaded copy is a *cache of
the same document*, not a second book. Reading it must be byte-identical to
streaming, so the reader takes exactly one path per open — never a hybrid.

### 2.3 Original vs. downloaded copy — the identity rule

This is the one question that, answered wrongly, corrupts the model:

> **A downloaded offline copy is never a separate book. It is an asset of the
> remote book that it caches. It has no `books` row, no title, no cover, no
> reading progress, and it must never appear in the library on its own.**

Formally:

- The `books` row is the identity. It is created when the user adds the book and
  destroyed only when the user removes the book.
- Every file on disk belongs to a row through `book_assets`, one row per asset,
  keyed `(book_id, kind)`. Kinds: `original`, `offline-copy`, `cover`,
  `paginated`, `backup`, `annotation-sidecar`.
- `original` exists exactly when `origin` is `local`. `offline-copy` exists
  exactly when the user has downloaded a `remote` book. They are mutually
  exclusive per book — a book cannot both own a canonical local file and cache a
  remote one; if a user "makes a remote book local", that is a state migration
  (§4.4), not a second asset.
- Deletion of the row deletes assets according to policy: `original`, `cover`,
  `paginated`, `offline-copy` are Flipbook-owned and are unlinked; `linked`
  originals are never unlinked; `backup` files are pruned by age, not by row.

### 2.4 Validation of a remote asset

An offline copy is trusted when all of the following hold. Anything else is
treated as "no offline copy" and the file is sidelined (never deleted silently):

1. `size_bytes` matches the file's actual size when a size is known.
2. When an ETag/`Last-Modified` was captured, the recheck at open time (a `HEAD`,
   cheap, with a short timeout) reports the same validator. A newer validator
   means the source changed: the copy is **stale**, and the book goes back to S3
   with a `stale` flag the UI may surface as "Update offline copy".
3. The file is not a leftover `.part` (incomplete download).

A failed validation never blocks reading — it degrades to streaming.

### 2.5 Folder data model and navigation architecture

#### 2.5.1 Schema and persistent identity

The `folders` table represents two distinct concepts without duplicating tables:
1. **Collections** — user-created manual groups of books (`kind='collection'`).
2. **Linked folders** — tracked real directories on disk or in the cloud (`kind='local'` or `kind='cloud'`).

| Column | Type | Meaning |
| --- | --- | --- |
| `id` | INTEGER PK | Stable folder identity. |
| `name` | TEXT NOT NULL | Display name (user-customisable, initialised to directory basename). |
| `parent_id` | INTEGER FK | Parent collection/folder (`ON DELETE CASCADE`). Null for root entries. |
| `kind` | TEXT NOT NULL | `'collection'` \| `'local'` \| `'cloud'`. |
| `path` | TEXT | Absolute filesystem path (local folders only). |
| `bookmark` | TEXT | Base64 macOS security-scoped bookmark blob. |
| `provider` | TEXT | Cloud provider (`'gdrive'`, null for local). |
| `remote_id` | TEXT | Cloud folder id for remote providers. |
| `added_at` | TEXT | ISO timestamp when folder was registered. |
| `last_opened_at` | TEXT | ISO timestamp updated whenever folder is opened or resolved. |

#### 2.5.2 Ground-truth resolution (never fabricated)

A database row is only a **pointer**. The truth of what lives inside a folder
comes directly from the filesystem (or cloud provider API) at resolution time:

- Contents are never cached in SQLite tables.
- If files are added or deleted in Finder, the next resolve reflects it immediately.
- System artifacts (`.DS_Store`, `.localized`, dotfiles) are automatically omitted.
- Openable books (`.pdf`, `.epub`) are flagged `readable: true`.
- Graphic scan assets (`.png`, `.jpg`, `.webp`, `.tiff`, etc.) are flagged `image: true` and rendered with real thumbnail previews.
- Non-book documents are shown with format badges and honest unreadable explanations.

#### 2.5.3 Unlimited practical folder nesting and breadcrumbs

Navigation into subfolders does not pollute SQLite with synthetic rows:
- `resolveChildFolder(rootFolder, childInfo)` resolves child subdirectories at arbitrary depth.
- **Security Boundary**: The target path is strictly constrained to `rootFolder.path`. Any relative escape (`..`) or foreign absolute path is rejected with `That folder is outside the folder you opened.`
- **Dynamic Breadcrumbs**: The breadcrumb trail is synthesized from the relative path segments between `rootFolder.path` and `targetPath`. Every breadcrumb node carries its exact filesystem path, allowing 1-click jumps to any ancestor depth.
- **Deep File Access**: `folders:openFile` accepts files located anywhere within the folder tree, resolves their full canonical path safely, and imports/opens them into the reader.

#### 2.5.4 macOS security-scoped bookmarks lifecycle

Under macOS sandboxing (e.g. Mac App Store or hardened runtime), access to user
directories (`~/Documents`, `~/Desktop`, `~/Downloads`) requires security-scoped bookmarks:
1. When registered via `folders:addFromDialog`, `securityScopedBookmarks: true` is requested on `showOpenDialog`.
2. The minted bookmark blob is base64-encoded and persisted in `folders.bookmark`.
3. Before reading a directory, `beginAccess(folder)` calls `app.startAccessingSecurityScopedResource(raw)`.
4. On completion (including on error), the scope is cleanly released via `stop()`.
5. If a folder moves or its bookmark becomes stale, `listLocalFolder` flags the state as `relocate`, prompting the user with "Locate Folder…" to re-establish access without losing settings or identity.

---

## 3. Service interfaces (normative)

These are the only sanctioned boundaries. An agent that needs a file fact must
get it through one of these; an agent that computes its own answer from `path`
or `source` is creating a second truth and will be rejected at review.

### 3.1 Main process: `main/storage.js` (new, owned by Agent 1)

The single authority on file identity, location and availability. Pure, no
Electron dependency, so it is unit-testable without a window.

```js
// --- SCHEMA ADDITIONS (migration `addIfMissing`, never destructive) ---
// books.origin            TEXT NOT NULL DEFAULT 'local'   -- 'local' | 'linked' | 'remote'
// books.storage_status    TEXT NOT NULL DEFAULT 'unknown' -- last known projection, display only
// books.storage_checked_at TEXT                            -- ISO timestamp of that probe
// books.offline_copy_path TEXT                             -- absolute path of the cached copy
// books.offline_copy_at   TEXT                             -- ISO timestamp of the download
// books.offline_copy_bytes INTEGER                         -- size of the cached copy at write time
// books.offline_validator TEXT                             -- remote etag/last-modified this copy matches
// books.offline_state     TEXT NOT NULL DEFAULT 'none'     -- 'none' | 'downloading' | 'complete' | 'stale'

// --- IDENTITY ---
bookKey(row) -> string
// Stable, human-debuggable key: `local:<id>` | `linked:<id>` | `remote:<provider>:<remoteId>`
// Used for dedupe, log correlation and cache keys. Never used as a DB key.

// --- PROJECTION ---
describeStorage(row) -> {
  origin: 'local' | 'linked' | 'remote',
  availability: 'offline' | 'online-only' | 'missing' | 'unknown',
  hasOfflineCopy: boolean,
  offlineState: 'none' | 'downloading' | 'complete' | 'stale',
  readable: boolean,       // true when availability is 'offline' or 'online-only'
  reason: string | null    // 'file-not-found' | 'permission-denied' | 'link-dead' | 'not-probed'
}
// Synchronous and cheap: reads columns, stats at most one path, never hits the
// network. Callers that need network truth use verifyStorage().

// --- VERIFICATION ---
verifyStorage(row, { signal, timeoutMs = 4000 }) -> Promise<describeStorage result>
// For remote rows: HEAD the URL and compare validators. For local rows: stat +
// access(R_OK). Updates storage_status/storage_checked_at as a side effect ONLY
// through the injected store, never directly.

// --- ASSET PATHS ---
managedPath(booksDir, kind, bookId, ext) -> string   // the only place names are built
resolveReadPath(row, describe) -> { path, via: 'local' | 'offline-copy' } | null
```

Rules for `storage.js`:

- It does not import `electron`. `booksDir` is passed in.
- It does not import `stream.js`. Network probing is injected as a function so
  tests can fake it.
- It never mutates `path`. `path` keeps the meaning it has today for existing
  rows: managed path for `local`, URL for `remote`, and now an external absolute
  path for `linked`.

### 3.2 Main process: `main/library-service.js` (new, owned by Agent 2)

> **As shipped, partly.** This wave delivered the *capability* half of this
> contract (`main/library-files.js`: remove vs delete, offline-copy presence,
> per-book capabilities) and folder registration (`main/folders.js`), which is
> what the library and its menus actually needed. The ingest half below —
> `ingestFile`, `ingestFolder`, `findDuplicate`, `relink`, and `origin='linked'`
> — is **not implemented**; importing still goes through `books.importPdf` and
> always produces `origin='local'`. Treat the signatures in this section as the
> agreed design for that work, not as an existing API.

The library-facing operations: ingesting files, resolving duplicates, deciding
what "one book" means. `main/books.js` keeps only PDF mechanics (metadata
extraction, cover rendering, atomic copy) and loses its import policy.

```js
// Ingest one file into the library.
// mode: 'copy' | 'link'  (link is refused for anything under booksDir)
ingestFile(ctx, { filePath, mode, folderId }) -> Promise<{ book, duplicateOf: number|null }>
// ctx = { store, booksDir, probeRemote? }

// Ingest a directory: non-recursive by default, recursive opt-in, .pdf/.epub.
ingestFolder(ctx, { dirPath, mode, recursive, folderId }) -> Promise<{ added: Row[], skipped: Dup[], failed: Failure[] }>

// Resolve whether these bytes are already in the library.
// Identity order: (1) same managed/linked realpath, (2) same SHA-256 content hash,
// (3) same (format, size_bytes, page_count) plus same normalised title — reported
// as a *possible* duplicate for the user to decide, never auto-merged.
findDuplicate(ctx, { filePath, hash }) -> Promise<{ kind: 'exact'|'possible'|'none', bookId }>

// Re-link a book whose file moved (S6 recovery).
relink(ctx, bookId, { filePath }) -> Promise<Row>
```

`ingestFile` contract, in order:

1. Resolve to an absolute realpath. Reject non-existent, non-file, and anything
   without a recognised extension.
2. Branch on `mode`: `copy` writes into `books/` via the existing
   `Date.now()-uuid-basename` scheme and sets `origin='local'`; `link` stat's the
   file, records size/mtime and sets `origin='linked'` with the external path.
   A `link` whose target is inside `booksDir` is rejected with
   `E_ALREADY_MANAGED` — such a file is `local`, and creating a `linked` row for
   it would give one file two identities.
3. Detect duplicates (§3.2) before writing. On `exact`, return the existing row
   and set `duplicateOf`; do not create a second row and do not copy bytes.
4. Extract metadata with the existing `extractMetadata` (page count, cover), reuse
   the placeholder cover path when rendering fails. Failure to read the PDF does
   **not** abort the import: the row is created with `page_count=NULL`.
5. Insert the row, insert `book_assets` rows for `original` and `cover`.
6. Every write is atomic or rolled back (§5).

### 3.3 Main process: `main/offline.js` (new, owned by Agent 3)

Download, cache and eviction of offline copies. This module is the *only* writer
of `offline_copy_*` columns.

```js
// Stream the remote bytes to a .part file, validate, then rename into place.
// Emits progress at most every 250 ms and on completion.
downloadOffline(ctx, bookId, { signal, onProgress }) -> Promise<Row>
// onProgress({ bookId, received, total, phase: 'download'|'verify'|'commit' })

isOfflineAvailable(ctx, bookId) -> Promise<boolean>   // validation per §2.4
removeOfflineCopy(ctx, bookId) -> Promise<Row>        // → S3
revalidateAll(ctx) -> Promise<{ checked, stale, missing }>

// Sizing / hygiene
offlineUsage(ctx) -> Promise<{ count, bytes, byBook: { bookId, bytes }[] }>
enforceCacheLimit(ctx, { maxBytes }) -> Promise<{ evicted: number[] }>
// Eviction order: never-evict (pinned) > least-recently-opened > largest.
// A book currently open in the reader is never evicted.
```

Hard rules:

- Download **never** runs on the main thread synchronously; it is a streamed
  fetch with an `AbortSignal` wired to a user cancel and to app quit.
- A `.part` file is never renamed into place unless size and validator checks
  pass. On failure it is deleted; on quit mid-download it is deleted at next
  start by `revalidateAll`.
- `size_bytes` is not overwritten by a download unless it was `NULL`.
- Removing an offline copy differs from removing the book: it deletes only the
  cached asset, never the row, never the anchors/bookmarks/progress.

### 3.4 Main process: `main/ipc.js` (extended by Agent 4)

IPC additions, following the existing `namespace:verb` convention. Existing
channels keep their signatures — several agents and the QA harness depend on
them.

```js
// library/storage (Agent 2)
'library:ingestFile'    (e, { filePath, mode, folderId }) -> { book, duplicateOf }
'library:ingestFolder'  (e, { dirPath, mode, recursive, folderId }) -> { added, skipped, failed }
'library:relink'        (e, bookId, { filePath }) -> Row
'library:storage'       (e, bookId) -> describeStorage result      // projection only
'library:verifyStorage' (e, bookId) -> describeStorage result      // may hit the network
'library:storageSummary'(e) -> { offline, onlineOnly, missing, unknown, bytes }

// offline (Agent 3)
'offline:download'   (e, bookId) -> Row      // resolves when complete
'offline:cancel'     (e, bookId) -> boolean
'offline:remove'     (e, bookId) -> Row
'offline:usage'      () -> { count, bytes, byBook }
'offline:setLimit'   (e, maxBytes) -> { ok }

// progress push (main -> renderer), one channel, batched
'storage:progress'   (e, { bookId, received, total, phase })
'storage:changed'    (e, { bookId, storage })   // after any availability transition
```

`preload.js` exposes exactly these as `window.flipbook.library.*`,
`window.flipbook.offline.*`, plus `onStorageProgress(handler)` and
`onStorageChanged(handler)` in the existing subscription style. No renderer file
may call `ipcRenderer` directly.

`books:open` gains three fields and keeps its old ones:

```js
{
  ...existing,
  origin: 'local' | 'linked' | 'remote',
  availability: 'offline' | 'online-only' | 'missing' | 'unknown',
  readVia: 'local' | 'offline-copy' | 'stream'   // what the reader must do
}
```

`readVia` is the branch the reader switches on. `source` stays for
backwards-compatibility (it is `'remote'` iff `origin === 'remote'`) but new code
must not read it.

### 3.5 Renderer: shared storage view model (owned by Agent 2)

Views must not each re-derive storage state. One function, one shape:

```js
// renderer/offline.js — the renderer's storage projection (see the note below)
window.StorageView.of(book) -> {
  origin, availability, label, detail, icon, tone,
  action: { kind: 'locate'|'download'|'open-link'|'none', label }
}
```

- `label` is short: `Local`, `Linked`, `Online only`, `Available offline`,
  `Missing`, `Downloading 42%`.
- `icon` reuses `window.Icons`; the existing `cloud` glyph covers remote. New
  glyphs (`cloud-slash`, `warning`, `arrow-down-circle`) are added to
  `renderer/icons.js` in the same 16×16 / 1.5px style — no emoji, ever.
- `tone` maps to semantic colours only. No new hues.

Consumers: `library.js` (badge on `coverEl`, detail rows), `inspector.js`
(storage section + action), `viewer.js` (open-state toast + retry).

> **As shipped:** this responsibility is carried by `renderer/offline.js`
> (`stateOf`, `labelFor`, `menuItemsFor`, `progressBar`) rather than a separate
> `storage-view.js`. The interface is the same idea — one projection consumed by
> every view — under a different file name. Do not add a second one.

---

## 4. Storage architecture and state transitions

### 4.1 Who may write what

| Fact | Sole writer | Everyone else |
| --- | --- | --- |
| `books.path` | ingest (`books.js`) / relink | read via `storage.resolveReadPath` |
| `books.origin` | ingest, `addRemoteBook` | read |
| `books.offline_*` | `offline` | read |
| `books.storage_status`, `storage_checked_at` | `storage.verifyStorage` | read |
| `books.page_count`, `cover_path` | `books.extractMetadata` path, `editor` after mutation | read |
| `book_assets` | whichever module created the asset | read |
| Annotations | `main/annotations.js` | — |
| Reading progress | `store.saveProgress` | — |

Any module that needs another's column changed asks that module. `store.updateBook`
is a mechanism, not a licence: passing `origin` from the renderer is a bug.

### 4.2 Transitions

```
                 ingestFile(mode:'copy')                ingestFile(mode:'link')
  (nothing) ──────────────────────────► S1 ──────┐   ─────────────────────► S2
                                               │                            │
                                               │  file vanishes             │ file vanishes
                                               ▼                            ▼
                          addLink ─────────► S3 ◄──────────────────────── S6
                                              │ ▲                          │ relink()
                              downloadOffline │ │ removeOfflineCopy        └──► S1/S2
                                              ▼ │
                                              S4 ──► S5
                                              │
                                              └── cancel/abort ──► S3
                          open + HEAD fails ──► S7 ── relink() ──► S3
```

Transition duties:

| Transition | Guard | On failure |
| --- | --- | --- |
| → S4 | `origin='remote'`, not already downloading, reachable | stay S3, surface error |
| S4 → S5 | size + validator match, rename succeeds | delete `.part`, stay S3 |
| S5 → S3 | user removes copy, or evicted by cache limit | keep row and progress |
| S1/S2 → S6 | detected on any read attempt or `verifyStorage` | never delete the row; offer Locate |
| S6 → S1/S2 | `relink` shows the file exists and parses | row untouched |
| S3 → S7 | HEAD returns 404/410 | offer re-link or file-as-missing |
| any → removed | explicit user action | assets unlinked per §2.3 |

An editor operation (`rotate`, `delete`, `reorder`, `merge`, `extract`) is only
legal on a book whose `resolveReadPath` is a writable local path — i.e. S1, S2,
or S5 with the copy refreshed first. Editing a book with `origin='remote'` and no
offline copy must be refused with `E_READ_ONLY_REMOTE`, not silently streamed into
a `/tmp` file.

### 4.3 Read paths

```
openBook(id)
   ├─ describeStorage(row)
   ├─ availability === 'missing'          → refuse, return storage block to renderer
   ├─ readVia === 'local'                 → fs.readFile(path)                    (S1, S2)
   ├─ readVia === 'offline-copy'          → fs.readFile(offline_copy_path)       (S5)
   └─ readVia === 'stream'                → stream:open + stream:readRange       (S3)
```

The reader (`renderer/viewer.js`) switches on `readVia` only. It keeps two
renderers — buffer-backed and range-backed — exactly as today; `offline-copy`
uses the buffer path, so a downloaded book behaves like a local one with zero
new code in the reader.

### 4.4 Two migrations worth naming

- **Make remote book local**: `downloadOffline` → validate → copy the copy into
  `books/` as `original`, set `origin='local'`, null out `remote_*` and
  `offline_*`, keep the id, progress, bookmarks and annotations. Refused while
  the book is open in the reader.
- **Make local book remote**: not supported in this wave. It requires deciding
  what to do with the managed original; recording it here so no agent invents it.

---

## 5. Error handling contract

One failure vocabulary, so toasts, logs and tests agree:

| Code | Raised by | User-facing text | Recovery |
| --- | --- | --- | --- |
| `E_FILE_NOT_FOUND` | ingest, relink, read | "That file is no longer where Flipbook last saw it." | Locate… |
| `E_PERMISSION_DENIED` | ingest, read | "Flipbook cannot read that file." | Locate… / check permissions |
| `E_UNSUPPORTED_FORMAT` | ingest | "Only PDF and EPUB can be added." | — |
| `E_ALREADY_MANAGED` | ingest(link) | "That file is already in the Flipbook library." | — |
| `E_DUPLICATE` | ingest | "This book is already in your library." (with Jump to book) | Jump |
| `E_READ_ONLY_REMOTE` | editor | "Download this book before editing pages." | Download |
| `E_LINK_DEAD` | verify, stream | "That link is no longer available." | Check link / Locate |
| `E_NO_RANGE_SUPPORT` | stream | existing message about partial downloads | — |
| `E_OFFLINE_INCOMPLETE` | open of S4 | "Still downloading — %s left." | Wait |
| `E_CANCELLED` | offline download | silent | — |

Rules:

- Main-process functions `throw` errors carrying `code` (set it explicitly:
  `err.code = 'E_DUPLICATE'`), never a bare string.
- IPC handlers translate: `{ ok: false, code, message }` for handlers that can
  fail benignly (`offline:download`), plain `throw` for programmer errors
  (bad book id). The renderer may not display a raw Node error.
- The renderer maps `code` → copy. A missing mapping falls back to `message` and
  is logged as a contract violation in dev.
- Every state change that a user can see emits `storage:changed`. Views
  re-render from `window.Store`; nothing mutates another view's DOM.
- Nothing that fails is deleted. Failed imports leave no row and no orphan file;
  failed downloads leave no `.part` after the sweep.

---

## 6. Component ownership (binding)

Each file has exactly one owner for this wave. Ownership includes the right to
change the file's internals; anyone else needing a change to it sends the owner a
request. No agent edits a file it does not own.

| Agent | Owns | May read | Must not touch |
| --- | --- | --- | --- |
| **1 — Architecture** | `docs/flipbook-feature-contract.md`, `main/storage.js`, `test/storage.test.js` | everything | all other production files |
| **2 — Library & ingestion** | `main/library-files.js`, `main/folders.js`, `renderer/folder.js`, `renderer/offline.js` | `main/books.js`, `main/store.js`, `renderer/library.js` | `main/offline.js`, `renderer/viewer.js` |
| **3 — Offline & cache** | `main/offline.js`, `test/offline.test.js` | `main/stream.js`, `main/storage.js` | `main/ipc.js`, `renderer/*` |
| **4 — IPC, bridge & reader integration** | `main/ipc.js`, `preload.js`, `renderer/viewer.js`, `renderer/inspector.js`, `test/ipc-contract.test.js` | all of the above | `main/store.js` schema changes (request from Agent 1) |
| **5 — Design & QA** | `renderer/app.css`, `renderer/styles.css`, `renderer/tokens.css`, `renderer/icons.js`, `renderer/library.js` (badge hooks only), `tools/*` | everything | any `main/*.js` |

Shared, edited only with an explicit note in the change description:

- `main/store.js` — additive only: new columns in `SCHEMA`, `migrate()`,
  `COLUMN_MAP`, new prepared statements. No behaviour change to existing methods,
  no renames, no column drops. Existing tests must pass unchanged.
- `main/books.js` — `importPdf` stays as-is (several call sites and tests depend
  on it). `books.importPdf` stays as-is (several call sites and tests depend on
  it) and is what `mode:'copy'` ingestion would call; the `linked` path does not
  exist yet.

Interface locks (agreed before any parallel work started):

1. `describeStorage(row)` return shape — §3.1.
2. `books:open` payload — §3.4.
3. `StorageView.of(book)` return shape — §3.5.
4. Error `code` strings — §5.

### 6.1 Text extraction, selection and OCR (Feature 3)

Full design: `docs/flipbook-text.md`. Measured behaviour: `docs/benchmarks/text-engine.md`.

| Concern | Owner | Everyone else |
| --- | --- | --- |
| Page text + word geometry | `main/text/native.js` | reads through `main/ai/extract.js` (thin re-export) or the engine |
| Selection, sentences, quote location | `main/text/geometry.js` | `main/ai/geometry.js` re-exports it |
| Tokenizer, stemmer, stopwords | `main/text/search.js` | `main/ai/search.js` imports it |
| Fingerprinting | `main/text/fingerprint.js` | `main/ai/indexer.js` imports it |
| OCR (Vision, tesseract fallback) | `main/text/ocr/*` | `main/ai/ocr.js` wraps it |
| Page raster for OCR | `main/text/render.js` | `main/ipc.js`, benchmarks |
| Orchestration, cache, index, IPC surface | `main/text/engine.js`, `main/ipc.js` (`text:*`), `preload.js` | renderer via `window.flipbook.text` |
| Reader bridge (find bar, marks, DOM selection → engine) | `renderer/text-layer.js` | `renderer/viewer.js` calls `TextLayer.pageRendered` / `TextSelect.*` |

Invariants:

1. **One extraction pipeline.** No module may parse a PDF for text outside
   `main/text/native.js`; AI evidence, reader selection, search and highlighting
   all agree on geometry because they read the same record.
2. **Normalized page space.** Stored geometry is `x, y, w, h ∈ [0,1]` with the
   page rotation applied. Screen coordinates, zoom and DPI never appear in a
   page record.
3. **OCR is a permission, not a default.** OCR runs only for a page whose
   classification lacks text and only on a user action (selection, search,
   explicit request). Prefetch and indexing always pass `ocr: 'never'`.
4. **No invented geometry.** A quote that is not on the page returns `null`, and
   an unread page reports `selectable: false` — never an approximated box.
5. **Bounded memory.** Page records live in an LRU under a byte budget; rasters
   are unlinked after the OCR request that produced them.
6. **Honest search.** A first search may answer from a partial index; the result
   says `partial: true` and the reader polls `text:indexState` for completion.

Error codes (`main/text/contracts.js`): `text_document_unknown`,
`text_document_unreadable`, `text_document_encrypted`, `text_document_corrupt`,
`text_page_out_of_range`, `text_empty_selection`, `text_ocr_unavailable`,
`text_ocr_failed`, `text_ocr_cancelled`, `text_index_cancelled`.

---

## 7. Integration instructions

### 7.1 Order of work (dependencies are real, not stylistic)

1. **Agent 1** — this document, `main/storage.js` with pure state projection and
   asset-path naming. No UI, no IPC.
2. **Agent 2** — library claims and capabilities (`main/library-files.js`),
   folder registration (`main/folders.js`, `renderer/folder.js`), and the
   renderer storage projection (`renderer/offline.js`), all against
   `storage.js`.
   Depends on (1).
3. **Agent 3** — `offline.js` against `storage.js`; independent of (2) and (4).
   Can run in parallel with (2).
4. **Agent 4** — IPC + bridge + reader/inspector wiring. Depends on (1), (2), (3)
   being merged. This is the only agent allowed to change `books:open`.
5. **Agent 5** — badges, states, empty/error surfaces, screenshots, QA. Depends
   on (4). Owns the visual verification: every new state must be visible in a
   screenshot before the wave is accepted.

### 7.2 Definition of done for every agent

- The code path exists, is reachable from the UI, and has a test in `test/`
  runnable under `npm run test:electron`.
- No mock data, no `TODO` in a shipped path, no stub returning a constant.
- No new dependency without a note in the change description explaining why the
  existing stack cannot do it.
- Existing tests all still pass (`npm run test:electron`), including
  `reader-ui.test.js` and `library-views.test.js`.
- The agent reports: files changed, files read, new IPC channels, new columns,
  tests added, and anything it deliberately left undone with the reason.

### 7.3 Review gate (applies to the wave, not to one agent)

A change is rejected if any of these is true:

1. It reads `book.source` where `book.origin`/`availability` is the question.
2. It writes a storage column it does not own (§4.1).
3. It creates a second `books` row for bytes the library already has.
4. It treats an offline copy as a book.
5. It displays a raw Node or HTTP error.
6. It leaves an orphan file, a `.part`, or a row with no reachable read path
   without an explicit user-visible state.
7. It changes an interface lock in §6 without updating this document first.

### 7.4 What this wave deliberately does not do

Named so no agent builds them by accident: the `linked` origin and in-place
import (S2, §3.2 — specified but unbuilt, so importing still copies); sync
across devices; a background watcher on linked folders; cloud **write** support;
EPUB streaming; and multi-file bulk re-link. Each is a later wave and each
inherits this contract rather than redefining it.

Existing `source='remote'` rows **are** migrated: `migrate()` sets
`origin='remote'` for them on open, which is what makes older cloud libraries
present correctly after this wave.

---

## Appendix A — integration status at handoff

Recorded because the wave landed in parallel and the next reader needs to know
what exists versus what was planned. Everything below is verified by running the
code, not by reading a diff.

### Landed

| Area | Module | Verified by |
| --- | --- | --- |
| State model (`origin` / `availability`) + asset naming | `main/storage.js` | `test/storage.test.js` (24 tests) |
| Schema: `origin`, `storage_*`, `offline_*`, `book_assets` | `main/store.js` | `test/storage.test.js`, existing store suite |
| Offline download, validation, eviction, `.part` hygiene | `main/offline.js` | `test/offline.test.js` |
| Removal vs delete semantics, capability gating | `main/library-files.js` | `test/removal.test.js` |
| Folder registration and browsing | `main/folders.js`, `renderer/folder.js` | `test/folders.test.js`, `tools/folder-check.js` |
| Offline UI (menu, progress, states) | `renderer/offline.js` | `test/offline-ui.test.js` (7 subtests) |
| IPC + bridge + inspector/reader wiring | `main/ipc.js`, `preload.js` | `test/offline-ui.test.js`, `test/reader-ui.test.js`, `tools/smoke.js` |

### Deviations from this document, and why they were accepted

1. **The offline cache directory.** §1.2 sketched `offline/` under userData;
   the implementation uses `<project>/.flipbook/offline` (`offlineDirFor`). This
   keeps downloaded books next to the repository for inspection and is already
   git-ignored. Accepted: the contract never required a specific parent, only
   that nothing is written for a book that was never downloaded.
2. **The IPC surface is richer than §3.4.** `library:capabilities`,
   `library:fileStates`, `library:remove`, `library:delete`,
   `library:revealInFinder`, `library:lastTrashed` and `offline:dir` exist in
   addition to the sketched channels. Accepted: §3.4 named the minimum, not the
   maximum, and each addition strengthens rule 7 in §7.3 (the main process
   refuses an action the UI should not have offered).
3. **Two state vocabularies, one state machine.** The renderer and removal code
   speak `local | remote | offline | unavailable`; `storage.js` speaks
   `origin` plus `availability`. `fileStateFor()` is now a **pure projection of
   `describeStorage()`** rather than a parallel implementation, so the vocabularies
   cannot drift. Any future state logic belongs in `storage.js`, not beside it.
4. **`source` is still written alongside `origin`.** §2.1 says new code must not
   read `source`. `addRemoteBook` still sets it because older rows and
   `stream:isRemote` depend on it; it is now written *in step with* `origin` in
   one update, never independently.

### Defects found and fixed during integration

- **Cloud books were created with `origin='local'`.** `addRemoteBook` set only
  `source`, so every streamed book presented as a missing local file: the
  library showed no cloud affordance and `books:open` could not decide a read
  path. Fixed in `main/ipc.js`; the migration backfills existing rows.
- **`test/offline-ui.test.js` searched for book id 0.** Inside a template
  literal, `${0}` is interpolated by JavaScript before the following
  `.replace('${0}', bookId)` could run, so all six subtests queried a book that
  cannot exist and reported the app as broken. Fixed by escaping the
  placeholders (`\${0}`) so they survive interpolation.

Both are exactly the class of bug §7.3 exists to catch: one wrote a storage
column through the wrong path (rule 2), the other made a passing system look
failing.

### Verification commands (and their real numbers)

```bash
npm run test:electron            # 166 pass, 0 fail, 2 skipped
                                 # the 2 skips are UI suites that need a window
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron test/offline-ui.test.js   # 7/7
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron test/reader-ui.test.js   # 4/4
timeout 120 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron tools/smoke.js  # ERRORS none
```

Caution for whoever runs the UI suites next: they share the real
`flipbook` userData, and each run adds a cloud book pointing at a fresh random
`127.0.0.1` port. Those rows accumulate and can change which book
`Store.state.books[0]` refers to. `reader-ui.test.js` opens `books[0]`, so a
dead accumulated row makes it fail for reasons that have nothing to do with the
reader. Delete `path LIKE 'http://127.0.0.1%'` rows before treating a reader
failure as a regression.

## Appendix B — current IPC surface (unchanged, for reference)

Read from `main/ipc.js` at handoff. Grouped for scanning; every name is an
exact `ipcMain.handle` channel.

**Library** — `books:list`, `books:import`, `books:importFolder`,
`books:importPaths`, `books:remove`, `books:recent`, `books:update`,
`books:toggleFavorite`, `books:open`, `books:saveProgress`,
`books:readingHistory`, `books:resumePoint`, `books:readFile`,
`library:home`, `library:all`, `library:search`, `library:favorites`,
`library:inProgress`, `library:progress`, `library:capabilities`,
`library:fileStates`, `library:remove`, `library:delete`,
`library:downloadOffline`, `library:lastTrashed`, `library:revealInFinder`.

**Folders** — `folders:list`, `folders:create`, `folders:rename`,
`folders:delete`, `folders:assign`, `folders:books`, `folders:addFromDialog`,
`folders:addLink`, `folders:listLinks`, `folders:renameLink`,
`folders:removeLink`, `folders:openLink`, `folders:resolve`,
`folders:resolveChild`, `folders:importContents`, `folders:revealInFinder`.

**Cloud streaming** — `stream:addLinks`, `stream:open`, `stream:readRange`,
`stream:stats`, `stream:close`, `stream:isRemote`.

**Offline copies** — `offline:download`, `offline:cancel`, `offline:remove`,
`offline:status`, `offline:usage`, `offline:dir`.

**Reading apparatus** — `bookmarks:add`, `bookmarks:list`,
`bookmarks:remove`, `notes:list`, `notes:add`, `annotations:load`,
`annotations:save`.

**Page editor** — `editor:open`, `editor:listPages`, `editor:backup`,
`editor:rotate`, `editor:delete`, `editor:reorder`, `editor:extract`,
`editor:merge`.

**App** — `ping`, `getAppPath`, `window:control`.

## Appendix C — renderer module map

`icons.js` (glyphs) → `store.js` (state/routing) → `ui.js` (formatting, toasts,
modals, loading) → `library.js` (home/all/collections in four layouts) →
`folder.js` (folder browsing) → `offline.js` (offline-copy state, labels and
menu items; the renderer's view of `main/storage.js`) → `inspector.js` (detail
panel) → `settings.js` → `viewer.js` (reader, streaming, page flip) →
`panel.js` (bookmarks/notes) → `editor.js` (page editor) → `annotate.js`
(overlay drawing) → `app.js` (wiring, menus, shortcuts).

Load order is fixed by `renderer/index.html`; a new script goes in that list, in
the position its dependencies require. Note that the renderer-side storage
vocabulary lives in `renderer/offline.js` — there is no separate
`storage-view.js`, and adding one would create the second state machine §3.5
exists to prevent.

