# Cloud Explorer and Unified Library

Feature 03 of the Flipbook knowledge system. A cloud document explorer that sits
inside the Library Explorer next to the Offline section, a unified **All Files**
view, a cloud knowledge graph and a combined graph that reuse the one graph
engine in the app, and a sync engine that treats “do not download everything” as
a hard rule.

This document is the architecture and the operating contract. It was written
after the implementation, from `main/cloud/**`, `renderer/cloud/**` and the tests,
and it names the things this feature deliberately does not do.

---

## 1. Shape

```
Library Explorer shell (Feature 01)
├── Offline      locally stored documents            (Feature 01)
├── Cloud        this feature: authorised accounts
└── All Files    this feature: offline + cloud + imports, deduped
```

Both sections are registered with the shell:

```js
window.ExplorerShell.registerSection('cloud', { mount, destroy })
window.ExplorerShell.registerSection('all',   { mount, destroy })
```

and each mounts into the shell's section body, taking its filters, mode and
query from the shell context and painting its own toolbar, rail and content.

```
main/cloud/
  constants.js        closed vocabularies: providers, phases, conflicts, errors
  errors.js           CloudError with a stable code that survives IPC
  transport.js        one HTTP path: retry, Retry-After, size ceilings, redaction
  config.js           public OAuth client ids + loopback ports (no secrets)
  credentials.js      safeStorage-encrypted token vault (0600, atomic writes)
  oauth.js            authorization code + PKCE, loopback redirect, refresh
  providers/
    base.js           adapter contract, canonical item, path assignment
    google-drive.js   Drive v3 + changes.list
    dropbox.js        files/list_folder + continue, id-based identity
    onedrive.js       Graph delta, manual redirect for downloads, upload sessions
    icloud.js         macOS local folder source (there is no iCloud API)
  repo.js             cloud_* tables + the queries the UI needs
  indexer.js          provider item -> books row (one direction only)
  dedupe.js           SHA-256 identity + provider hashes + probable matches
  downloads.js        on-demand downloads, offline pins, explicit uploads
  sync.js             per-account runs, cursor discipline, background sweep
  graph-data.js       cloud/unified relationships for the shared graph engine
  index.js            service composition and the renderer-shaped API
  ipc.js              cloud:* channels, envelope replies
  bridge.js           canonical preload bridge factory (tested)
renderer/cloud/
  cloud-view.js       Cloud section
  all-files.js        All Files section
  cloud.css           both surfaces
```

---

## 2. Accounts and authentication

Only accounts the user connects are ever read. Four providers are supported:

| Provider | Mechanism | Incremental | Write |
| --- | --- | --- | --- |
| Google Drive | OAuth 2.0 + PKCE, public client | `changes.list` start-page tokens | optional `drive` scope |
| Dropbox | OAuth 2.0 + PKCE, app key, offline access | `list_folder/continue` cursor | optional `files.content.write` |
| OneDrive | OAuth 2.0 + PKCE, Microsoft identity platform | Graph `/delta` | optional `Files.ReadWrite` |
| iCloud Drive | no API: the macOS folder, read locally | full reconciliation | writes into the folder |

### Setup

OAuth client **ids** are not secrets: these are desktop public clients using
PKCE, and no client secret exists anywhere in this feature. Provide one of:

- `FLIPBOOK_GOOGLE_CLIENT_ID`, `FLIPBOOK_DROPBOX_APP_KEY`,
  `FLIPBOOK_ONEDRIVE_CLIENT_ID`, or
- paste the id into **Cloud → Add account → Set up**, which stores it in
  `userData/cloud/config.json` (0600).

Register the exact redirect URI shown in the setup sheet:

```
Google Drive  http://127.0.0.1:53682/oauth/callback
Dropbox       http://127.0.0.1:53683/oauth/callback
OneDrive      http://127.0.0.1:53684/oauth/callback
```

The loopback ports are fixed because two of the three providers require the
redirect URI to be registered exactly. The OAuth server binds `127.0.0.1`
only, validates `state` in constant time, uses S256 PKCE, has a five-minute
deadline, and allows one in-flight authorization per provider.

### iCloud Drive

There is no public iCloud Drive API. The adapter is a local folder source over
`~/Library/Mobile Documents/com~apple~CloudDocs` (override with
`FLIPBOOK_ICLOUD_ROOT`), reading the same tree Finder shows. Consequences are
surfaced in the UI rather than hidden:

- `capabilities.delta` is false, so the run row says “full scan”.
- A file that iCloud has not downloaded is represented by macOS as
  `.name.ext.icloud`. The adapter indexes its metadata but refuses to hand the
  placeholder bytes to the reader; opening it fails with `no-bytes` and tells
  the user to download it in Finder.

---

## 3. Data model

Cloud membership is additive on `books`:

| Column | Meaning |
| --- | --- |
| `cloud_item_id` | the `cloud_items` row this book was indexed from |
| `cloud_account_id` | the account that owns it |
| `cloud_auto_title` | the last title the indexer derived; a user edit is preserved |

`books.origin = 'remote'` and `books.source = 'remote'` are used for cloud
documents, exactly like share-link books, so the reader, reading history,
annotations, tags, categories, search and the graph work unchanged.
`books.path` is a synthetic `cloud://<provider>/<encoded id>` locator, **not** a
filesystem path; `books.remote_url` stays null because cloud bytes are fetched
through an authenticated adapter, never through the public share-link path.

New tables (created idempotently by `main/cloud/repo.js`, one connection with
the library, versioned in `library_state['cloud.schema']`):

| Table | Purpose |
| --- | --- |
| `cloud_accounts` | one row per authorised account; cursor, status, write flag. No tokens. |
| `cloud_items` | every provider object including folders; original `path`, `parent_remote_id`, revision, provider hash, availability, book link. |
| `cloud_sync_runs` | one row per attempt, including failures and the stop reason. |
| `cloud_conflicts` | unresolved disagreements; nothing is overwritten on a timestamp. |
| `cloud_duplicates` | pairs of book ids proven to be the same document. |
| `cloud_hashes` | SHA-256 per book, cached against size + mtime. |
| `cloud_events` | connect/disconnect/sync/download/conflict audit trail. |

Original folder structures live in `cloud_items.path` and are never flattened.
`repo.items.tree()` builds the tree from paths because providers disagree about
parent identity (Drive: parent id, Dropbox: parent path, iCloud: relative path).

---

## 4. Sync semantics

One account at a time, one run row per attempt, a five-minute budget, page and
item ceilings, and cancellation.

- **Cursor discipline.** The cursor advances only when the provider's listing
  finished. A run stopped by its time or page budget leaves the cursor where it
  was, so the next run repeats the unseen remainder instead of skipping it. A
  partial run is reported as `partial` with “continues next time”, never as a
  failure and never as success.
- **Deletions.** A provider deletion marks the `cloud_items` row trashed, marks
  the book `storage_status = 'missing'`, and opens a `remote-deleted` conflict.
  The book row, its notes, reading position and categories survive. Nothing in
  this feature deletes a provider file.
- **Auth failures** mark the account `expired` and stop automatic sync for it.
  Retrying an expired refresh token on a timer is how a user gets rate-limited
  by their own provider.
- **Retry.** Transport retries only idempotent requests, on 408/425/429/5xx and
  network failures, with exponential backoff and full jitter, honouring
  `Retry-After` in both RFC forms. A 401 is never retried.
- **Background sync** runs a stale-check every 15 minutes (configurable), skips
  accounts with a run in flight, and survives a crash: a `running` row left by a
  previous quit is closed as failed on the next start.

---

## 5. On-demand downloads

No prefetch. A cloud document's bytes arrive for three reasons only: the reader
is about to open it, the user pinned it for offline, or the user explicitly
uploaded a copy to resolve a conflict.

- Files are written to `userData/cloud/offline/`, through a `.part` file,
  verified (length, PDF/EPUB magic), then renamed. Ceiling: 2 GiB, with 64 MiB
  disk headroom checked first.
- Progress is emitted at most every 250 ms and survives as the book row's
  `offline_state` / `offline_error`, so a failed download still reads “Download
  failed” after a restart.
- Opening a cloud book anywhere in the app is made safe by one wrapper around
  `Reader.openBook`: it asks the main process to prepare the book (which
  downloads through the authenticated adapter), then calls the original opener,
  which now finds a validated offline copy. Local books are untouched by the
  wrapper.
- Removing an offline copy deletes only a file this feature owns, and never
  touches the provider.

---

## 6. Duplicate identity

“The same document twice” has three meanings, and the All Files view only
collapses the two that are facts:

1. **Byte-identical** — same SHA-256. Collapsed, with every source listed.
2. **Same provider object** — prevented by `UNIQUE(account_id, remote_id)` and
   recorded from provider-native hashes where the same algorithm applies.
3. **Looks the same** — title + author + exact size, no hash. Shown as
   “possible duplicate” for review; never merged.

The hashing pass is affordable because it only hashes files whose **size**
collides with another file. Provider hashes carry their algorithm
(`md5`, `sha256`, `sha1`, `dropbox-content-hash`, `quickxor`) and are never
compared across algorithms.

All Files exposes `sources` / `duplicateSources` with one entry per copy
(`kind`, `provider`, `bookId`, `availability`, `path`), so a consumer can see
that a paper is both on disk and in Drive, and open either one.

---

## 7. Graphs

- **Cloud Knowledge Graph** — the shared engine mounted with `scope: 'cloud'`.
- **Unified Knowledge Graph** — the shared engine mounted with `scope: 'all'`.

This feature does not render a second graph. It contributes relationships the
`books` table alone cannot express, through the engine's documented merge shape:

```js
{ from: 'book:12', to: 'book:88', kind: 'author' | 'topic' | 'shared-reference',
  origin: 'integration', confidence: 0.6…1, evidence: { … } }
```

- `author` — both documents name the same author (confidence 1).
- `topic` — same subject (0.9), subtopic (0.85) or category (0.7), with the
  field and value as evidence.
- `shared-reference` — proven duplicate (bytes), or co-membership of the same
  provider folder (0.6, capped per folder).

Node ids are `book:<id>`, matching the scheme used by the librarian and
knowledge-evolution features. Source (local / Drive / Dropbox / OneDrive /
iCloud) travels in node metadata, so a node can be styled by origin without
weakening an edge.

A document that exists on disk and in an account is **one node**, matching the
collapsed All Files row: the canonical row is the node, and the node carries
`sources` (one entry per copy) plus `duplicateCount`. The Cloud graph alone has
no local row to collapse into, so there the cloud copy remains its own node.
This is asserted in `test/cloud-core.test.js`.

---

## 8. Security

- **Credentials.** Access and refresh tokens live only in
  `userData/cloud/credentials.enc.json`, encrypted with Electron
  `safeStorage` — the macOS Keychain-backed key. The directory is 0700, the file
  0600, writes go through a temp file plus `fsync` plus rename. If secure storage
  is unavailable the vault refuses to store and the UI explains why; there is no
  plaintext fallback.
- **Tokens never cross IPC.** The renderer receives account metadata only.
  `status()` is asserted by test to contain no token field. The preload bridge
  has no generic `invoke`.
- **No token in a log or error.** Transport logging goes through `redactUrl`
  (query strings dropped wholesale, because signed download URLs live there) and
  `redactHeaders`. Provider error bodies are parsed for a message; tokens are
  never echoed.
- **Redirect hygiene.** OneDrive answers a download with a 302 to a
  pre-authenticated URL on another host; the adapter requests the redirect
  manually and fetches the target with no `Authorization` header.
- **Least privilege.** Read scopes by default; write scopes require an explicit
  “Allow uploads” action that re-runs authorization.
- **Deletion semantics.** Flipbook never hard-deletes a provider file. When
  removal is implemented it uses the provider's trash/recycle-bin operation, and
  only after explicit user action. The UI in this feature has no delete-cloud
  action at all.
- **AI and organisation are local.** Categories, tags and graph edges are
  Flipbook metadata. No organisation pass renames, moves or restructures a cloud
  file, and `path`/`remote_*`/`cloud_*` identity columns are written only by the
  indexer.

---

## 9. Failures and what the UI says

Every failure is a `CloudError` with a stable code: `not-configured`,
`auth-required`, `auth-denied`, `auth-state-mismatch`, `token-refresh-failed`,
`provider-unsupported`, `rate-limited`, `not-found`, `permission-denied`,
`network`, `quota`, `conflict`, `unsupported-file`, `no-bytes`, `cancelled`,
`internal`.

The section shows the provider's own message when there is one, offers the
action that can fix it (Reconnect, Retry, Register, Download in Finder), and
never turns a partial sync into “failed”.

---

## 10. Testing

```
npm run test:cloud           # core: transport, vault, OAuth, repo, indexer,
                             # dedupe, sync, graph, IPC, bridge, service
npm run test:cloud:providers # all four adapters against real HTTP + a real folder
npm run test:cloud:contracts # preload/HTML/main wiring
npm run test:cloud:ui        # live renderer: both sections, sources, graph mount
npm run test:cloud:all       # all of the above
```

- `test/cloud-core.test.js` — 42 tests. HTTP behaviour is exercised against real
  local servers, not a patched global; OAuth is a full loopback round-trip.
- `test/cloud-providers.test.js` — 10 tests. Each adapter's production host is
  rewritten to a loopback server, so the real wire handling is under test:
  Drive's start token and `changes.list` removals, Dropbox's `list_folder`
  cursor and tagged 409s, OneDrive's `nextLink`/`deltaLink` and its
  token-free download redirect, and iCloud's local walk (placeholders, ignored
  names, symlinks, manifest deletions). Two real bugs were found this way: the
  provider-error discriminator was reduced to an HTTP number (so a Drive rate
  limit was not classified), and a redirect stream's body was never released,
  which terminated the OneDrive download on the reused socket.
- `test/cloud-contracts.test.js` — static guarantees that keep the feature
  discoverable: preload methods, script order, main-process start, cloud repo on
  the shared connection, no second graph renderer.
- `test/cloud-ui.test.js` — boots the app in Electron, drives
  `window.flipbookCloud` through the real IPC and SQLite, mounts both sections,
  and asserts the empty state, a real indexed cloud row, and the merged All Files
  row with two source badges.

No test uses “mock cloud files”: provider wire formats are exercised over real
HTTP, and the UI test writes real rows through the real service. A test that
requires live credentials is not part of the default suite; connecting an
account is a manual acceptance step because the OAuth client belongs to the
person registering it.

### Manual acceptance, with a real account

1. Register a public client for the provider and paste its id in
   **Cloud → Add account → Set up**.
2. Connect the account, approve the scopes in the browser.
3. The first sync indexes the account; the Cloud section lists its documents
   with the provider's original folder paths.
4. Open one document: Flipbook downloads it on demand, shows progress, and the
   reader opens it. No other file is downloaded.
5. Pin a document for offline use, quit, disable networking, reopen it.
6. Let a pinned document change in the provider, then sync: a conflict appears
   and no file is overwritten.
7. Put the same PDF on disk and in the account, then **Find duplicates**: one
   All Files row with two source badges.

---

## 11. Known limits

- **Live OAuth cannot be automated in CI.** The feature implements the real
  flows and exercises them against a real loopback + token exchange, but the
  client registration belongs to the operator.
- **iCloud has no delta feed and no download trigger.** Placeholder files must
  be made available by Finder/macOS once; Flipbook says so instead of shipping a
  corrupt book.
- **Google Docs/Sheets/Slides and shortcuts are not indexed.** They are not
  PDF/EPUB documents with bytes this app can read; shortcuts would require
  following to a file that may have separate permissions.
- **Cross-provider byte dedupe needs the bytes.** Provider hashes cannot be
  compared across algorithms, so a Drive copy and a Dropbox copy are merged only
  after both have a local hash (download or offline pin). Until then they are
  listed as “possible duplicates”, never silently merged.
- **Writes are upload-create only.** Flipbook can add a new file to an
  authorised folder (never overwrite); editing a cloud document in place is not
  part of this feature.
