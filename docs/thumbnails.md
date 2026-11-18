# Thumbnails

Genuine first-page previews for every surface that shows a document, served from
three cache layers, generated in the background at a priority the reader sets by
looking.

Measured behaviour for every target the feature was specified against is in
`docs/benchmarks/thumbnails.md`, regenerated from the JSON in
`benchmarks/thumbnails/results/`.

## Layout

```
main/thumb/
  keys.js            document identity + revision -> cache key
  transport.js       byte-range transports, canvas factory, pdf.js parameters, error classes
  render.js          page 1 -> every requested size, in one open
  memory-cache.js    L1: byte-bounded LRU
  disk-cache.js      L2: persistent images + sidecar metadata, atomic writes, pruning
  cloud-cache.js     L3: which cache entry belongs to which remote revision
  scheduler.js       adapter over the shared process scheduler (tiers, view groups)
  engine.js          the only entry point: request / serve / invalidate / warmup / stats
  protocol.js        flipbook-thumb:// scheme
  stats.js           latency ring buffers and percentiles
main/thumbnails.js   compatibility adapter for call sites that predate the engine
renderer/thumbnails.js  window.Thumbnails: mount, batching, IntersectionObserver, repaint
```

`main/thumbnails.js` holds no cache and no rendering of its own. If you find
yourself adding one there, add it to `main/thumb/` instead — a second cache is
how the libraries drift apart.

## The three layers

Lookup order is always **L1 → L3 claim → L2 → render**.

| Layer | Lives | Key | Bounded by | Survives restart |
|---|---|---|---|---|
| L1 memory | process | `key + variant` | bytes (48 MB default), LRU, sheds under memory pressure | no |
| L2 disk | `userData/thumbnails/local` | `key + variant` | bytes (256 MB default), pruned per document by last use | yes |
| L3 cloud index | `userData/thumbnails/cloud` | remote identity | entries deleted with their images | yes |

### Keys

A key is `sha1(identity + revision).slice(0, 20)`, so it changes when the
document changes and stays stable when nothing does.

- **Local identity** is the file path; **revision** is size + mtime + inode. A
  touch or a replacement produces a new key, which is why editing a document
  re-renders it instead of showing the old first page.
- **Remote identity** is provider + remote id (or the URL); **revision** is the
  explicit revision, else the ETag, else the content length.
- Variants are appended, so one document owns `list`, `grid` and `large` under
  the same key family.

### L1 — memory

`MemoryThumbnailCache` is a `Map` LRU with a byte budget. It stores the encoded
JPEG/PNG buffer plus its measured geometry, which is what makes a repaint cost
nothing: no file read, no decode, no IPC. It registers itself with
`main/memory-budget.js`, so when the process is under pressure the cache sheds
oldest-first before the machine swaps.

### L2 — disk

`DiskThumbnailCache` writes `key-variant.jpg` beside `key.meta.json`:

- write to `.tmp-*`, `fsync`, then `rename` — a crash leaves either the old entry
  or the new one, never a half image;
- on read, the file's magic bytes must agree with its extension and the sidecar's
  recorded size must match; anything else is deleted and treated as a miss
  (`counters.corrupt`), so a damaged cache costs one re-render instead of one
  broken card;
- one sidecar per document holds the page count, aspect ratio and the list of
  variants, so a card can lay itself out before the image arrives;
- pruning removes whole documents (image *and* sidecar) oldest-use first until
  the directory is inside its budget.

### L3 — cloud

`CloudThumbnailCache` keeps an index of `remote identity -> { key, etag, length,
revision, recordedAt }` and answers one of three states:

| State | Meaning | What the engine does |
|---|---|---|
| `fresh` | validators match | serve the cached image, zero network |
| `stale` | ETag/revision/length changed, or TTL expired with no validators | drop the image and re-render |
| `missing` | no index entry, or the image is gone | render |

Cloud thumbnails are a separate directory from offline copies. Removing an
offline copy never removes a preview, and clearing previews never touches a
downloaded document.

## Priority and cancellation

The renderer knows what is on screen; the engine trusts that knowledge.

| Tier | UI meaning | Scheduler priority | Lane |
|---|---|---|---|
| `VISIBLE` | in the viewport | P0 | render (local) / network (cloud) |
| `NEAR_VIEWPORT` | within 700 px | P1 | same |
| `RECENT` | recently opened | P2 | same |
| `RECENT_FOLDER` | in the folder the reader is browsing | P2 | same |
| `LIBRARY` | background sweep | P3 | same |

Work is submitted through the process-wide scheduler (`main/scheduler.js`), so
thumbnails share one queue, one set of lane limits and one memory-pressure
signal with page renders and range fetches. Deduplication is by document key: a
grid and a list asking for the same book render once, and every variant is
produced by that render.

Cancellation is per view group. `beginView()` in the renderer releases the
previous group; the engine aborts anything of that group still queued and
discards results from anything already running. That is what keeps a fast scroll
from paying for rows the reader has left.

## Placeholders and failure

A thumbnail never rejects. `request()` always resolves with either an image or a
classified placeholder:

| Code | Meaning |
|---|---|
| `missing` | the row has no readable source |
| `corrupt` | the bytes are not a PDF, or the PDF is damaged |
| `encrypted` | password protected |
| `denied` | permission refused |
| `geometry` | the page reports an unusable size |
| `timeout` | the render exceeded its budget (6 s for cloud) |
| `network` / `cloud` | the cloud copy could not be reached |
| `deferred` | deliberately not fetched now — over the cloud budget, or the source just failed (45 s backoff) |
| `cancelled` | the view went away |

The renderer keeps the caller's placeholder in place and records the reason in
`data-thumb-state` / `data-thumb-code`, so a card with no preview still looks
like a card.

## First paint

A cached cover is not requested — it is handed to the card with the library page.

`main/ipc.js` decorates every library read (`library:home`, `library:all`,
`library:search`, `books:recent`, `folders:books`) with `thumb_url`,
`thumb_width`, `thumb_height`, `thumb_aspect` and `thumb_fallback` for rows whose
preview is already on disk. `engine.peek()` answers those rows with a file
existence check and a sidecar read: it never renders, never downloads and never
queues work, so decorating a page of 160 rows costs a few hundred microseconds.

`Thumbnails.mount()` then paints a preloaded cover as a CSS layer on the host
(`--thumb-src`, `.thumb--bg`) inside the mount call: no `<img>`, no decode
promise, no IPC round trip, no opacity transition. Measured in the running app
against a 497-book library (`tools/app-verify.js`, 3 runs):

| | before preload | with preload |
|---|---|---|
| time to first cover on screen | 60 – 101 ms | **0 – 1 ms** |
| paint p50 / p95 | 91 – 131 ms | **0 ms** |

When the exact size is missing but another is cached, `peek` returns the closest
one with `fallback: true`; the card paints it immediately and asks for the real
size once it is on screen. A cover written by the pre-engine cache (`cover_path`)
is served the same way through `flipbook-thumb://legacy/<bookId>` — never as the
final answer, only as something true to look at while the engine works.

Cold cards are unchanged: they still go through the observer, the batch and the
render. The difference is that the cached majority no longer waits for any of it,
so a view is fully covered in its first frame and only the genuinely new
documents fill in afterwards.

## Renderer contract

```js
const handle = window.Thumbnails.mount(host, {
  bookId,            // or filePath, or url, or remoteId
  variant: 'grid',   // 'list' | 'grid' | 'large'
  alt: 'Book title',
  maxWidth: '160px',
  preload: { url, variant, width, height, aspectRatio, fallback }
                     // a cover already on disk: painted in the mount frame
});
handle.update({ variant: 'list' });   // re-uses the document, asks for a new size
handle.destroy();
window.Thumbnails.beginView();        // called on every full re-render
window.Thumbnails.stats();            // mounts, requests, memory paints, paint percentiles
```

`mount` paints synchronously when the document was seen before, or when the
caller passes a `preload` resolved from the library page. Otherwise it
registers with one shared `IntersectionObserver`; requests are batched per frame
and delivered per item, so a card paints the moment its own render finishes. The
aggregate `thumbnails:request` reply still exists for callers that want it.

## Tuning

| Setting | Default | Where |
|---|---|---|
| L1 bytes | 48 MB | `createThumbnailEngine({ cache: { memoryBytes } })` |
| L2 bytes | 256 MB | `cache.diskBytes` |
| Cloud TTL without validators | 7 days | `cache.cloudTtlMs` |
| Cloud renders per session | 250 | `cache.maxCloudRendersPerSession` |
| Cloud open / render timeout | 4 s / 6 s | `remoteOpenTimeoutMs`, `remoteRenderTimeoutMs` |
| Cloud failure backoff | 45 s | `cloudBackoffMs` |
| Variant widths | 112 / 320 / 480 | `VARIANTS` in `main/thumb/keys.js` |
| Startup sweep | on, local only, after 1.2 s | `FLIPBOOK_DISABLE_THUMBNAIL_WARMUP=1` disables |
| Disk cache location | `userData/thumbnails` | `createThumbnailEngine({ userData })` |
| Library-payload preload | on | `FLIPBOOK_THUMB_PRELOAD=0` disables it (measurement A/B) |
| Rows decorated per page | 160 | `withThumbUrls(rows, variant, limit)` in `main/ipc.js` |

## Verifying

```bash
npm test                 # full suite, including the engine, caches and renderer contract
npm run bench:thumbs     # regenerates benchmarks/thumbnails/results/engine.json
npm run bench:thumbs:report   # rewrites docs/benchmarks/thumbnails.md from the JSON
npm run check:thumbnails # boots the real app against a throwaway library and checks painted pixels
```

`check:thumbnails` is the one to run after touching the protocol, the preload
bridge or the CSS: it asserts that images actually paint in a real window, from
`flipbook-thumb://`, and that a layout switch paints from memory.
