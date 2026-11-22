# Paper textures

Paper is the surface the reader sits on. This document describes how the library
that supplies it is built: what is built in, how an online texture becomes a
shelf item, how licence compliance is enforced, and what the page actually
paints.

The feature is one module — `main/paper/` in the main process, `renderer/paper*`
in the renderer — and it owns exactly two decisions: **which appearance a page
wears**, and **what a reference means**.

---

## 1. Shape

| Layer | File | Responsibility |
| --- | --- | --- |
| Constants | `main/paper/constants.js` | Paper families, style fields (kind/lo/hi/step), scopes, source list, byte and edge limits, accepted formats by magic bytes. |
| Catalogue | `main/paper/catalog.js` + `catalog/*.js` | 24 built-in papers in four families (vintage, academic, everyday, creative), each with a paint recipe and a default style. No files, no downloads. |
| Licence | `main/paper/license.js` | Classifies a licence string into an id, decides `ok`, and builds the credit line. The only place "usable" is defined. |
| Style | `main/paper/style.js` | Normalises a style patch, derives readable ink, and emits the `--fb-*` custom properties. One engine for the page, the cards and the preview. |
| Library | `main/paper/library.js` | Bytes on disk, content-addressed; import, dedupe, thumbnail, delete, usage. |
| Repository | `main/paper/repo.js` | SQLite rows: `paper_textures`, `paper_appearance`, `paper_state`, `paper_tombstone`. Creates its own schema. |
| Sources | `main/paper/sources/*.js` | Openverse, Wikimedia Commons, ambientCG, Poly Haven, Unsplash. Each adapter returns rows; the registry filters by licence. |
| HTTP | `main/paper/http.js` | One client: timeout, byte ceiling, Retry-After, TTL cache, per-host concurrency, in-flight sharing. |
| Sync | `main/paper/sync.js` | A mirror folder the reader already syncs (Dropbox, iCloud, OneDrive). Manifest merge, tombstones, no accounts. |
| Service | `main/paper/service.js` | Composition. Resolution order, apply/customise/clear, search, download, backup export/restore. |
| IPC | `main/paper/ipc.js` | 24 channels, one table, every handler returning an envelope. |
| Protocol | `main/paper/protocol.js` | `flipbook-paper://texture/<hash>` and `://thumb/<hash>`. |

The renderer never decides anything the main process can decide, and never sees
a filesystem path: a texture is a `tex:<sha256[0:16]>` reference or a
`flipbook-paper://` URL.

---

## 2. Which paper a page wears

Four layers, resolved in one place (`service.appearanceFor`):

1. a **page override** — one page in one book or journal;
2. the **owner's paper** — the whole book, or the whole journal;
3. the reader's **global default**;
4. the built-in default, `everyday-blank`.

The owner is a pair `(owner_kind, owner_id)` with `owner_kind` in
`journal | book | global`, so a journal's string id and a book's numeric id share
the same table and the same code path. Global scope is stored in `paper_state`,
not as a magic row with an empty owner.

If a referenced texture has been deleted, resolution falls back to the owner's
paper and then to the default, and reports `missing: true`. A page is never left
blank because a file went away.

---

## 3. Built-in papers

Twenty-four papers across four families, six each. A built-in is a *recipe*, not
an image: base and ink colours plus fibre, mottle, speck, tooth, vignette,
ruling, grid, margin and edge settings. That is why the whole set costs no disk,
no downloads, and scales to any page size without resampling.

The catalogue is also what a customised page is tuned against: applying style
changes to a built-in starts from that paper's own defaults.

---

## 4. What a page paints

`renderer/paper.css` builds two layers on `.page`:

- `::before` — the surface: texture image (for imported scans), wash, fibre,
  mottle, speck, weave, dimple, vignette, ruling, grid, margin band, punch dots;
- `::after` — depth and edges: gutter, body and trim shadows, deckle/torn masks,
  gilt.

Everything is a custom property emitted by `style.cssVariables()`. The panel's
swatches and the full preview apply the *same* variables to a plain element, so a
preview is a real painting rather than an approximation. Style fields:
colour, intensity, grain, brightness, contrast, opacity, edge, edge strength,
thickness, shadow.

Two invariants hold in the style engine: an ink colour is always derived to keep
at least the contrast floor against the chosen base, and **intensity never
scales the ruling** — turning grain down must not make ruled paper unreadable.

---

## 5. Online sources and licence compliance

| Source | Licence | Notes |
| --- | --- | --- |
| Openverse | mixed, per item | Filtered to CC0/PD/BY/BY-SA; NC and ND rows are refused. |
| Wikimedia Commons | mixed, per item | `extmetadata` licence; `filetype:bitmap` keeps PDFs and video out. |
| ambientCG | CC0 | Materials arrive as zips; only the colour/albedo map is extracted. |
| Poly Haven | CC0 | Asset list is cached and searched locally; downloading one uses the `files` endpoint. |
| Unsplash | Unsplash License | Needs a key; the key is stored in Keychain and is never readable by the renderer. |

Compliance is enforced twice, on purpose:

- **in the registry**, so a refused row never reaches the grid as an addable
  card (`hiddenByLicense` is reported so the UI can say how many were hidden);
- **in `library.download`**, so a result smuggled past the UI still cannot be
  written to disk.

`license.js` refuses `by-nc`, `by-nd`, `by-nc-sa`, `reserved` and `unknown`. A
missing licence field is `unknown`, which is refused — never assumed free.
Every stored texture keeps its licence, licence URL and credit line, and the
panel offers the licence text and the source page as links.

---

## 6. Downloads, dedupe, and the files on disk

Files are named by content hash (`<sha256[0:16]>.png`). Three dedupe rules, in
order of strength:

1. the same bytes are the same asset;
2. the same remote record (`source` + `source_id`) is the same asset even if the
   source re-encoded it;
3. nothing else.

A download imports into a temp file, re-hashes what actually reached the disk,
and only then renames and inserts a row — a short write cannot produce a row
that claims a file it does not have. Thumbnails are generated once, stored beside
the texture, and served through the protocol, so a grid of thirty cards decodes
thirty small images rather than thirty scans.

---

## 7. Sync

Sync is **a folder**, not an account: the reader points Flipbook at a directory
that Dropbox, iCloud or OneDrive already syncs. The mirror holds
`manifest.json`, `textures/` and `thumbs/`. A merge is per-hash and
last-writer-wins, and a deletion writes a **tombstone** with a newer timestamp so
the other machine removes the asset instead of pushing it back. Offline, the
folder is simply unavailable and the library is untouched.

---

## 8. Backup

`paper.exportForBackup()` returns rows plus a file list; `createBackup` writes
`data/paper.json`, `paper/textures/*` and `paper/thumbs/*` with checksums. On
restore, `paper.restoreForBackup()` writes the bytes back under their hashes,
re-imports rows idempotently, and remaps **book** appearances through the id map
the restore just built. Journal appearances need no remapping: their ids are
strings and survive the trip.

---

## 9. Contract for the renderer

All 24 channels return `{ ok: true, value }` or `{ ok: false, code, error }`;
none throws across IPC. Input is coerced and bounded:

| Input | Rule |
| --- | --- |
| `query` | string, cut to 120 characters |
| `page` | integer 0…1e6, else `null` |
| `bookId` | positive integer, else `null` |
| `journalId` | string ≤128, control bytes stripped |
| `scope` | `page`, `global`, or `journal` |
| `style` | plain object only; arrays and buffers refused |
| `ref` | built-in id or `tex:<16 hex>`, nothing else |
| licence/page URLs | `https:` only |

The renderer cannot choose a filesystem path (imports go through the file
picker; a dropped file is one bounded string), cannot choose a sync folder
(dialog only), and cannot read the Unsplash key back.

---

## 10. Limits that are still real

- Online search needs the network. With no network the adapters report a notice
  and the built-in library and the reader's own shelf keep working.
- Unsplash needs a key; without it the source reports `needsKey` and the others
  still answer.
- A texture is stored, not vectorised: a 6000 px scan is decoded as one image.
  Import is capped at 32 MiB and 8192 px on the long edge.
- Sync is not live. It runs when asked (and on a folder change), not on a
  filesystem watcher.
- The catalogue is hand-tuned. Adding a paper means adding a recipe in
  `catalog/`, not an image.

---

## 11. Tests

| File | What it holds |
| --- | --- |
| `test/paper-core.test.js` | Catalogue integrity, licence classification and refusal, style clamping and contrast, protocol URL parsing, HTTP retry/cache/ceiling, source result normalisation. |
| `test/paper-library.test.js` | Repository scopes, import and dedupe, delete, resolution order, missing-texture fallback, customise, backup round trip, sync merge and tombstones. |
| `test/paper-sources.test.js` | Each adapter against a recorded payload, licence gating at the registry, one-source-down behaviour, key-missing behaviour. |
| `test/paper-ipc.test.js` | Envelope on every channel, input bounds, download field whitelist, https-only links, picker-only paths. |
| `test/paper-ui.test.js` | The live renderer: the sheet opens, cards are painted, applying changes the page's variables, an import becomes a card, customising repaints, deletion falls back. |
