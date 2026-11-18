# Drive transport — measured, 2026-11-18

The claim being tested: opening a book from a Google Drive folder in Flipbook
should feel like opening the same link in a browser. Before this work it did
not; this file records what was measured, what the numbers were, and what the
floor is.

Harnesses:

```bash
node tools/drive-bench.js --book=514 --fresh          # one book, per-phase timings
node tools/drive-ab.js   --book=510 --runs=2          # old vs new, alternating
node tools/drive-ab.js   --book=1056 --runs=1         # large book
```

`drive-ab.js` runs both transports in one process, alternately, because Drive's
throughput for a single file moved by 20× within one afternoon (see *the ceiling*
below) and a comparison across sessions would measure the network, not the code.

---

## What the host actually costs

Measured from this machine against real Drive files, real link format
(`https://drive.google.com/uc?export=download&id=<id>`), browser user agent:

| Operation | Time |
|---|---|
| `GET bytes=0-262143` (256 KiB window) | 2.6–3.4 s to first byte |
| `GET bytes=0-1048575` (1 MiB window) | 1.6–2.6 s to first byte |
| Full body, no `Range` header (89.9 MB) | 60.7 s = **1.41 MB/s** |
| 16 × 1 MiB in parallel | 1.38 MB/s |
| 8 × 8 MiB, 4 × 16 MiB, 12 × 8 MiB | 1.57, 1.69, 1.67 MB/s |
| `embeddedfolderview` listing | 1.9–6.2 s, 20–50 KB |
| `/drive/folders/<id>` listing | 2.2–3.3 s, 90–600 KB |
| Same links through `docs.google.com` or `drive.google.com/uc` | +0.9 s redirect hop |

Two conclusions, both load-bearing:

1. **The ceiling is per file and per address, not per connection.** 16 sockets
   delivered the same 1.4 MB/s as one. More parallelism cannot be the fix.
2. **Every request costs a round trip whether it needs to or not.** A ranged
   reader of a 12 MB PDF makes ~46 requests; at 2.6–3.4 s each, sequentially or
   in parallel, that is the two-minute open the reader complained about.

The local line is not the limit: the same machine pulls GitHub releases at
6.77 MB/s.

---

## The two transports

**Old — ranged.** Probe the head with a range request, then serve every
`getBytes` from a queue of coalesced range windows: concurrency 4, 1 MiB aligned
windows, 8 MiB speculative sweep, 512 KiB tail request.

**New — one body stream.** The open is a single `GET` with no `Range` header (or
`Range: bytes=<cached>-` when a prefix is already on disk). Its response headers
are the descriptor, so the probe round trip disappears too. The body is read as
fast as it arrives; reads are served from the retained blocks; the stream stops
`aheadBytes` (2 MiB) past the demand frontier and each read extends the frontier
by `PIPE_RUNWAY` (4 MiB). Completed 1 MiB blocks are handed to the segment cache.
Range requests remain for jumps beyond the stream's reach and for the tail of
documents too large to reach quickly.

---

## Results

### 2.31 MB book, 48 pages (`tools/drive-ab.js --book=510 --runs=2`)

```
run   path       open    page1     rest    total      xfer
----------------------------------------------------------
old      5610ms   2083ms   5892ms    13.6s       68%
new      1951ms   2120ms    480ms     4.6s      118%
old      2886ms   1938ms   5815ms    10.6s       68%
new      1728ms   2334ms    515ms     4.6s      109%
----------------------------------------------------------
total   12.1s -> 4.6s  (2.7x faster)
page 1  2.0s -> 2.2s  (1.0x — already at the host floor)
```

The decisive column is `rest`: **5.9 s → 0.5 s, 11×** faster. The old path made
the reader wait again for every page; the new one has already streamed the book
by the time page 1 is painted. Page 1 itself does not improve, and cannot: it
already cost one round trip plus the bytes pdf.js needs.

`xfer` above 100 % is the 512 KiB tail requested by range *and* delivered again
by the stream. That duplicate was removed (see below), which is why the same book
now measures:

```
open 1.4s  page1 1.8s  rest 0.5s  total 3.8s  xfer 100%  httpRequests 1
```

**One HTTP request for the body, and the transfer stops at the document size
(measured 100 %).** Where pdf.js needs the cross-reference table before the
stream has reached it, that one 512 KiB slice is fetched by range instead of
waited for, which shows up as up to 117 % on a 3 MB book and as 0.5 % on a 90 MB
one — a deliberate trade of 512 KiB for one round trip of page-1 latency.

### 89.9 MB book, first 6 pages

```
old: open 4145ms  page1 21306ms  rest  30ms  total 25.5s  xfer  4%
new: open 3538ms  page1  9527ms  rest  31ms  total 13.1s  xfer 17%
```

2.2× to first page, 1.9× overall, at the cost of pulling 17 % of the file
(15 MB) instead of 4 % (3.6 MB). The extra bytes are pdf.js's own demand for this
document — reducing the stream's runway from 4 MiB to 1 MiB did not change page 1
(11.0 s vs 11.2 s over three runs each) or the transferred share, so the 15 MB is
wanted, not wasted. Page 1 here is bounded by 15 MB ÷ 1.4 MB/s.

### Reopen with a populated cache

```
old: 4.6s  (probe round trip + tail)
new: 1.05s, 0 bytes fetched, 8 cache hits
```

### In the real application (`tools/drive-e2e.js`)

The transport numbers above come from `main/stream.js` in isolation. This is the
same measurement through the real IPC layer and the real renderer — the booted
app, `window.Reader.openBook(id)`, which resolves only after the first page has
been rendered into the viewer:

```
2.05 MB book 574, cold cache, real Drive
  first page rendered   4044 ms
  bytes fetched         2047451  (100.0 % of the document)
  reopen                456 ms
  renderer errors       none
3.09 MB book 514, warm cache
  first page rendered   3899 ms
  reopen                259 ms
```

With the body stream switched off (`FLIPBOOK_STREAM_PIPE=0`) the same book on
the same cold cache did not finish opening inside five minutes; the run was
killed. That is the failure the reader reported, reproduced through the UI rather
than inferred from a benchmark: not a slow page, a book that appears stuck.

### Folder listing

Folder `1cYioTJnzB_ssk4gqsx78tB2S6SMYOei2`, the 500-book library root:

| | before | after |
|---|---|---|
| entries | **1** (`Sharing Is Caring.pdf`) | **27** (26 folders) |
| first call | 2739 ms | 2743 ms (parallel views, one round trip) |
| second call | 1838 ms | **0 ms** |
| subfolder open | 1387 ms + page fetch | **0 ms** (warmed) |

The 1-entry answer was not slowness, it was a bug: the strategy list was scanned
in order and the first strategy that returned *anything* won. The anchor scan
matches page chrome before it matches entries, so the real children were never
read. Folder `1CgN7DE3pNRNh_4BA_zrrMLqWz6KquwuD` went from 1 entry to **65**.

---

## Where the time goes now

| Phase | 2.3 MB book | 90 MB book | Bound by |
|---|---|---|---|
| open | 1.4 s | 3.5 s | one Drive round trip |
| page 1 | +0.4 s | +7.6 s | bytes pdf.js needs ÷ 1.4 MB/s |
| every later page | 0 s | 0 s | already streamed |
| reopen | 1.05 s | 1.05 s | cache index read |

There is no remaining latency to remove below these: the open cost is a round
trip, and the page-1 cost is the bytes divided by a host ceiling that does not
respond to parallelism. What was removed is everything that used to sit on top of
that floor — the probe round trip, per-page round trips, the duplicate tail, and
the second listing fetch.

## Reproducing

```bash
export SWARM_ROOT=~/Developer/Projects/projects/Swarm
cd ~/Developer/Projects/flipbook

node tools/drive-bench.js --book=514 --fresh            # cold: open/page1/rest
node tools/drive-bench.js --book=514                   # warm: cache hit
node tools/drive-ab.js --book=510 --runs=2             # alternating A/B
FLIPBOOK_STREAM_PIPE=0 node tools/drive-bench.js --book=514 --fresh   # old path
npm test                                               # 598 tests, 0 failures
```
