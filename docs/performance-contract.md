# Performance contract — cloud streaming and instant PDF opening

This document is the interface lock for the progressive cloud reader. Anything
that streams a cloud document goes through the pieces described here; anything
that does not use them is either a local file or a complete offline download,
and neither is allowed to touch these paths.

Measured numbers live in `docs/benchmarks/`. The local harness is
`tools/bench-cloud-stream.js`; the real-host harness is `tools/drive-bench.js`,
`tools/drive-ab.js` runs the two transports alternately against Google Drive so a
comparison cannot be blamed on the line, and `tools/drive-e2e.js` measures the
booted application through its own renderer.

**A range request against a cloud host costs a round trip, and a round trip is
expensive.** Measured on Google Drive from this machine: 2.6–3.4 s to first byte
for a 256 KiB window, ~2 s for 1 MiB, and a per-file ceiling of ~1.4–1.7 MB/s
that parallel connections do not raise. Forty-six serial windows for a 12 MB PDF
is therefore about two minutes however the windows are scheduled. That is why
the primary transport is a single continuous response body, and range requests
are the exception rather than the mechanism.

---

## 1. The five layers

| Layer | File | Owns |
|---|---|---|
| Body stream | `main/drive-pipe.js` (`BodyStream`, `openBodyStream`) | one continuous response for the whole file, demand-driven read-ahead, blocks for the cache |
| Range queue | `main/range-queue.js` | window coalescing, priority, duplicate suppression, retry, concurrency admission |
| Segment cache | `main/remote-cache.js` | persistent byte segments on disk, revision keying, atomic writes |
| Streamed document | `main/stream.js` (`RemoteDocument`) | read order (memory → stream → disk → network), speculative sweep, full-fetch fallback |
| Call sites | `main/ipc.js`, `preload.js`, `renderer/viewer.js` | book lifecycle, priorities, progress, teardown |

One pipe or queue per open document, one cache per book, one metrics object per
open. Bytes come from the stream when it is running and from the queue when they
are already cached or beyond the stream's reach.

### Why a stream and not more parallel ranges

Parallelism was measured directly against Drive at 1, 2, 4, 8, 12 and 16
connections for the same file: 0.18, 0.42, 0.69, 0.92, 1.67, 1.38 MB/s. The
ceiling is per file and per address, not per connection, so extra sockets buy
nothing and each one pays the round-trip tax. One response body costs that tax
once and then delivers bytes at the ceiling until the file ends, which is what a
browser does when it opens the same link.

---

## 2. `createRangeQueue(options)`

```js
const queue = createRangeQueue({
  fetchRange: async (start, endInclusive, { signal, priority }) => Buffer,
  concurrency: 4,          // windows on the wire at once
  coalesceWindowMs: 6,     // how long to gather adjacent requests
  maxGap: 96 * 1024,       // merge two windows if the gap is at most this
  maxSpan: 4 * 1024 * 1024,// never build a single request larger than this
  maxRetries: 3,           // 5xx / 429 / transport errors only
  retryDelayMs: 140,       // exponential, with jitter
  scheduler: processScheduler | null,
  log: (msg) => {}
});
```

### Methods

- `request(start, endInclusive, { priority, signal, label })` → `Promise<Buffer>`
  Inclusive `end`, matching HTTP. Resolves with exactly the requested bytes,
  fewer only when the server itself returned a short body.
- `prefetch(start, endInclusive, { priority })` → resolves when the bytes are in
  the queue's hands; failures are swallowed.
- `close()` — rejects anything still waiting, cancels in-flight fetches.
- `flush()` — dispatch pending coalesced work immediately.
- `stats` → `{ batches, coalescedBatches, bytesRequested, bytesFetched, retries,
  aborted, deduplicated, coalescedWindows }`
- `size`, `pendingWaiters`, `inFlight`, `liveWindows`

### Priorities

```js
PRIORITY = { visible: 0, adjacent: 1, normal: 2, prefetch: 3, background: 4 }
```

Lower runs first. `visible` is the page on screen, `adjacent` the facing page and
the tail, `prefetch` the sweep, `background` anything else. A batch that has
waited long enough is promoted, so a sweep cannot starve behind a continuous
stream of reads.

### Guarantees call sites may rely on

1. **No duplicate bytes.** A request that overlaps a window already on the wire
   waits for it and fetches only the uncovered remainder. This holds both at
   enqueue time and at dispatch time (a queue flush can put two overlapping
   windows on the wire in the same tick).
2. **Adjacent windows merge.** Two reads that arrive within `coalesceWindowMs`
   and are closer than `maxGap` become one request.
3. **Retry only on transport and server faults.** A 404 or 403 fails
   immediately; a dropped socket or a 503 is retried with backoff.
4. **Shared concurrency.** When `scheduler` is supplied, each window is admitted
   through its `network` lane, so range traffic competes with thumbnails and
   text extraction for one budget, honours network degradation, and stops when
   the window is hidden. Without a scheduler the queue bounds itself.

### Scheduler coordination (Agent 3's shared loading scheduler)

`main/scheduler.js` owns process-wide concurrency. The range queue is a client of
it, not a parallel system:

- lane: `network`
- priority mapping: `visible → P0`, `adjacent`/`normal → P1`, `prefetch → P2`,
  `background → P3`
- the queue keeps its own `concurrency` as an upper bound, so a document cannot
  take every network slot even if the lane allows it

---

## 3. `createRemoteCache({ dir, maxBytes })`

Segments are files of the form `seg-<start>-<end>.bin` inside one directory per
book, with a `meta.json` index. Writes are `tmp` + `rename`; the index is written
only after the segment files it names exist.

- `open(bookKey)` → `Promise<SegmentCache>`, `openSync(bookKey)` → `SegmentCache`
- `SegmentCache.setMeta({ length, etag, lastModified, url, supportsRange, fileName })`
  — **changing the revision drops every segment**, because bytes from another
  revision are not merely stale, they are wrong.
- `SegmentCache.store(start, buffer)` — fire-and-forget is fine; `flush()` waits
  for pending writes.
- `SegmentCache.plan(start, end)` → `{ hits, holes }`, half-open ranges
- `SegmentCache.read(start, end)` → `Buffer | null`, `null` if any part is absent
- `SegmentCache.flush()`, `clear()`, `segments`, `dir`, `hits`, `misses`
- `remoteCache.books()`, `usage()`, `prune()`, `clear(bookKey?)`

Compaction merges adjacent segments up to 4 MB, so a fully read document is a
handful of files rather than fifty.

### What this cache is not

It is **not** an offline copy. It never sets `offline_state`, it never appears in
the offline list, and it is pruned without asking. Offline copies stay in
`main/offline.js` and remain the only mechanism that marks a book readable
without a network. A partially cached document must always be reported as
*partially cached*, never as *available offline*.

---

## 4. `openRemote(url, options)` and `RemoteDocument`

```js
const { doc, descriptor, cached } = await openRemote(url, {
  cache,          // SegmentCache | null
  metrics,        // createStreamMetrics() | null
  scheduler,      // shared scheduler | null
  signal,         // AbortSignal
  onProgress,     // ({ received, total, percent }) => void
  probeFirst: true,
  forceProbe: false,   // ignore cached metadata on purpose (revision check)
  speculative: true    // set false for predictable traffic in tests
});
```

### Open path

- **Cache hit** — the descriptor comes from the cache index and **no network call
  happens**. Revalidation is separate and caller-driven (`revalidate`).
- **Cache miss, stream available** (the default) — the open *is* the stream. One
  `GET` with no `Range` header (or `Range: bytes=<cached>-` when a prefix is
  already on disk) returns the descriptor from its own response headers: status,
  `content-length`, `content-range`, `etag`, `last-modified`, and range support
  from a 206 or `accept-ranges: bytes`. A non-200/206, an HTML interstitial, or a
  response with no length falls back to the ranged path below. This removes the
  probe round trip as well as every subsequent per-window round trip.
- **Cache miss, stream unavailable** — one ranged `GET bytes=0-131071` returns
  length, ETag, range support, PDF version and linearisation from the same
  response. The head bytes are written to the cache so page 1 does not fetch them
  twice.
- **Non-range host** — the probe reads the whole body if it fits in the head
  window and `RemoteDocument` adopts it: one transfer, not two.
- A `text/html` response is followed through Drive's interstitial to the real
  file (depth < 3) before failing.

### Read path

`doc.getBytes(start, endExclusive)` reads, in order:

1. memory chunks,
2. the body stream, if the bytes are within its reach,
3. cached segments,
4. the network, for the complement only.

A window that straddles two locally held spans fetches neither part twice.
`doc.pipeBytes` reports how much of the file the stream holds.

### The body stream (`main/drive-pipe.js`)

```js
const pipe = await openBodyStream(url, { start, aheadBytes, retainBytes, onBlock, signal });
pipe.read(start, endExclusive) -> { bytes, complete } | null
pipe.nudge(offset)             // extend permission forward to `offset`
pipe.stats()                   // { received, cursor, demand, blocks, active }
pipe.close()
```

- **One response, read as fast as it arrives.** Received bytes are kept in 1 MiB
  aligned blocks behind the cursor, so any read inside the retained window is a
  subarray, not a request.
- **Read-ahead is bounded, not greedy.** The stream stops calling `read()` once
  it is `aheadBytes` (2 MiB default) past the requested frontier. A reader raises
  that frontier by `PIPE_RUNWAY` (4 MiB) per read, so a document being read keeps
  roughly six seconds of runway at Drive's ceiling, while a document that was
  merely opened for a cover thumbnail stops after a couple of megabytes.
- **Retention.** Blocks behind the cursor are dropped after `retainBytes`
  (64 MiB), so a long book does not grow without bound; evicted bytes are still
  in the segment cache.
- **Cache hand-off.** Completed 1 MiB blocks are handed to `onBlock`, which
  writes them to the segment cache. A reopened book resumes the stream at the
  first missing block instead of starting again.
- **Close is immediate.** `close()` aborts the response, which is what stops a
  transfer when the reader leaves a book.

### Speculation (`speculative: true`, the default)

- **Tail first.** The last 512 KiB is requested at `adjacent` priority right
  after open, because pdf.js needs the cross-reference table before it can render
  anything. When the stream is running and the document is small enough to
  arrive inside the time that request would spend waiting (twice the stream's
  wait window, 16 MiB), the tail is taken from the stream instead — otherwise
  that slice would be downloaded twice.
- **Sweep.** After the first read, a background loop pulls aligned 1 MiB windows
  forward from the reader's frontier, 8 in flight, never more than 8 MiB ahead of
  demand, at `prefetch` priority. It stops when the document closes.
  Two details matter and were measured: windows are aligned to their own size
  (an aligned window either contains a 256 KiB read or does not touch it), and a
  window never starts below the demand frontier, so no byte is fetched twice.
- **Direction.** `doc.setDirection(±1)` steers read-ahead for the next spread.

With speculation on, the same 11.7 MB document reaches its first page in 0.38 s
instead of 1.94 s and transfers 104 % of the file rather than 100 %. That 4 % is
the probe head and the tail, both of which pdf.js needs anyway.

### Stats

`doc.stats()` → `{ length, supportsRange, bytesFetched, residentBytes, cacheBytes,
cacheHits, cacheMisses, linearized, sweepCursor, demandEnd, queue }`

---

## 5. IPC surface

| Channel | Payload | Notes |
|---|---|---|
| `stream:open` | `id` | returns `{ length, supportsRange, fileName, contentType, linearized, cached, revision }`; re-attaching to an already-open book returns the same summary |
| `stream:readRange` | `id, begin, end` | inclusive `end`, as pdf.js asks |
| `stream:stats` | `id` | adds `metrics` snapshot |
| `stream:setDirection` | `id, direction` | advisory, `-1` or `1` |
| `stream:prefetch` | `id, [{ start, end }]` | up to 8 windows, advisory |
| `stream:revalidate` | `id` | conditional request; clears the cache when the revision changed |
| `stream:cacheInfo` / `stream:clearCache` | — / `id?` | disk usage, per-book clearing |
| `stream:progress` | event | `{ id, received, total, percent }`, throttled by the sender |

Session-only state: a live document handle (`remoteDocs`), a metrics object, and
a cache handle. On close the handle is closed, the cache index is flushed, the
metrics object is dropped. Nothing marks the book offline.

---

## 6. Budgets and targets

| Target | Budget | How it is measured |
|---|---|---|
| Cached open | < 150 ms, 0 bytes | `open` column with a populated cache |
| Cached first page | < 150 ms, 0 bytes | `re-page1` column, second open |
| First page, 12 MB, 40 ms RTT | < 800 ms | `page1` column, `large-plain` |
| First page, 150 ms RTT | < 3 s | `large-high-latency` |
| First page, 1 MB/s | < 8 s | `large-throttled-1mbps` |
| Bytes for a full read | < 105 % of file size, 117 % maximum | `page1 xfer / doc` |
| Full download before first page | never | asserted by tests |
| Page turn, already swept | < 150 ms | `all pages` column |
| First page, real Drive, 2 MB book | < 5 s (host floor ≈ round trip + bytes ÷ 1.4 MB/s) | `tools/drive-bench.js --book=…`, `tools/drive-e2e.js` |
| Whole book, real Drive | ≤ document size + 2 % | same, `shareOfDocument` |
| Folder listing, cached | < 10 ms | `tools/drive-bench.js` / `driveFolderInfo` |

A target missed by more than 20 % is a regression, not noise. Re-run
`tools/bench-cloud-stream.js` and compare against `docs/benchmarks/progressive.json`;
re-run `tools/drive-ab.js` for a real-host number and compare against
`docs/benchmarks/drive-transport.md`.

Budgets are stated against the host, not the network in the abstract. A Drive
first page cannot be faster than the bytes it needs divided by the host ceiling
plus one round trip, and on this machine that floor is about 0.4 s for a 2 MB
book. Chasing the number below the floor means fetching fewer bytes, which is
what the stream, the tail shortcut and the segment cache are for.

---

## 6a. Folder listings

A Drive folder is listed from two public views, fetched **in parallel**, and both
are parsed with every strategy, keeping the richest result:

| Source | Size | Carries |
|---|---|---|
| `embeddedfolderview?id=…#list` | ~20–50 KB | the children, as `id="entry-…"` blocks |
| `/drive/folders/<id>` | ~90–600 KB | the folder's real `<title>`, and for small folders an initial-data payload with the same children |

Three rules, each learned from a measured failure:

1. **Never stop at the first parser that answers.** The anchor scan matches page
   chrome before entries, so taking the first non-empty answer turned a
   28-entry folder into a 1-entry folder. Score every strategy, keep the largest
   set, then union across both views by id.
2. **Never fetch the views in sequence.** Together they cost the slower one;
   in sequence they cost both, and the slower one is the useless one
   (measured: 2.4 s + 2.1 s on a folder whose shell page had zero entries).
3. **Cache the answer.** A listing costs one round trip and no bytes, so a 60 s
   in-memory cache (`DRIVE_LISTING_TTL_MS`) plus the on-disk listing cache in
   `main/folders.js` makes re-entering a folder free; `clearDriveListingCache()`
   drops it. After a listing lands, up to 8 subfolders are resolved in the
   background at concurrency 3, so entering one is a cache hit instead of a
   two-second wait.

---

## 7. Rules for call sites

1. Never read bytes with `fetch` outside `RemoteDocument`. One transport, one
   place for retries and dedup.
2. Never treat a cached document as offline-available.
3. Never block the viewer on a full transfer. If a page needs bytes that are not
   local, request them and show the page when they arrive.
4. Pass the reader's direction on every page turn; it costs one IPC call and
   keeps speculation pointed the right way.
5. Close the document when the book closes — that is what stops the sweep.
6. Do not duplicate the thumbnail path. A cached cover is drawn by
   `main/thumbnails.js` and the library, before `stream:open` is even called.
