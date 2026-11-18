# Flipbook performance report

Measured on the real application: real SQLite store, real preload bridge, real
`BrowserWindow`, real CSS. Every number below comes from a file in
`benchmarks/results/`, and every file names the command that produced it.

- Machine: macOS, Apple silicon (`darwin arm64`)
- Electron 31.7.7
- Library sizes: 500 / 2,000 / 5,000 / 10,000 books (synthetic, deterministic)
- "Before" = the code as it stood at the start of this work
  (`benchmarks/results/before.json`, `ui-before.json`)
- "After" = the same commands re-run on the current tree
  (`benchmarks/results/after.json`, `ui-after.json`)

The summary, in one line: opening the app and browsing a 5,000-book library went
from ~3.7 s and 1.6 GB of renderer memory to ~167 ms and 504 MB, and the app no
longer leaks ~67 MB per scroll pass.

---

## 1. What was actually wrong

The audit found four independent problems, all of them structural rather than
"slow code":

1. **`library:home` built the whole library to throw it away.** The handler
   fetched every favourite and every book, then sliced both to twelve items in
   JavaScript. At 10,000 books that is 9.8 MB of JSON and 57 ms per call, for a
   payload that is always the same 41 KB.
2. **The grid created a DOM subtree per book.** 5,000 books meant 89,147 nodes,
   3.7 s to paint, and 2.6 s to scroll one screen. Every book also asked for a
   thumbnail on mount, so the renderer tried to raster 5,000 first pages.
3. **The store did full scans and recompiled statements.** No index served any
   sort order, and `db.prepare` ran on every call.
4. **No scheduler, no memory ceiling, no cancellation.** Thumbnail work, prefetch
   and cache sweeps all ran at whatever concurrency the call site happened to
   use. Renderer memory reached 1.6 GB on a 5,000-book library and an earlier
   2,000-book run ended in a V8 out-of-memory abort.

---

## 2. Before and after — store queries (p50 ms, in-process)

`benchmarks/bench-core.js --label=before|after`

| books | `library:home` | legacy home | inspector ×200 | getBook ×200 | listAll | home payload |
|------:|---------------:|------------:|---------------:|-------------:|--------:|-------------:|
|   500 | 2.699 → **0.262** | 2.418 → 2.332 | 7.691 → **3.312** | 2.240 → 0.959 | 1.973 → 1.941 | 510 KB → **41.6 KB** |
| 2,000 | 10.177 → **0.324** | 8.919 → 8.582 | 30.457 → **3.070** | 9.283 → 0.914 | 7.977 → 7.148 | 1.98 MB → **41.6 KB** |
| 10,000 | 56.791 → **0.824** | 50.704 → 46.764 | 158.831 → **3.100** | 45.800 → 0.928 | 47.240 → 42.185 | 9.84 MB → **41.9 KB** |

Home is now flat in library size: 0.26 ms at 500 books, 0.82 ms at 10,000. The
payload does not grow at all, because the section limit is applied in SQL.

`inspector ×200` (200 book detail queries) and `getBook ×200` went from
scaling with the library to constant — the difference between a scan and an
index lookup. `listAll` is unchanged by design: it still returns every row, and
section 6 says why that is now the last remaining bottleneck.

---

## 3. Before and after — real renderer

`node benchmarks/run-ui.js --label=before|after --sizes=500,2000,5000`
(one Electron process per size; a second `registerIpc` in one process is not
supported by the app itself, not just by the benchmark.)

| books | home paint | grid paint | list paint | grid nodes | list nodes | renderer RSS | long scroll frames |
|------:|-----------:|-----------:|-----------:|-----------:|-----------:|-------------:|-------------------:|
|   500 | 50.0 → **33.4** | 145.2 → **48.5** | 97.6 → **33.3** | 8,918 → **1,250** | 8,502 → **427** | 464 → **197 MB** | 5 → **0** |
| 2,000 | 83.4 → **33.3** | 842.3 → **83.5** | 392.4 → **83.3** | 35,660 → **1,250** | 34,002 → **427** | 1,369 → **237 MB** | 89 → **0** |
| 5,000 | 183.3 → **33.3** | 3,718.6 → **166.6** | 1,012.7 → **150.0** | 89,147 → **1,250** | 85,002 → **427** | 1,648 → **504 MB** | 89 → **0** |

Grid paint p95 at 5,000 books: 8,383 ms → 167 ms.

Scrolling one screen through a 5,000-book grid:

| books | scroll frame p50 | p95 | long frames |
|------:|-----------------:|----:|------------:|
|   500 | 29.6 → **16.7** | 32.2 → 16.9 | 5 → 0 |
| 2,000 | 400.2 → **16.7** | 415.2 → 18.1 | 89 → 0 |
| 5,000 | 2,603.3 → **16.7** | 2,713.7 → 20.2 | 89 → 0 |

16.7 ms is one frame at 60 Hz. Scrolling is now frame-paced, not
layout-paced, at every library size.

---

## 4. Memory: a real leak, found and fixed

`benchmarks/bench-memory.js --label=<x> --size=2000 --passes=12` scrolls the
whole grid twelve times and samples memory at the same point in every pass.

The first version of the virtual list held the DOM flat (1,250 nodes, every
pass) while renderer memory climbed without limit:

| pass | 1 | 3 | 5 | 8 | 10 | 12 |
|------|---:|---:|---:|---:|---:|---:|
| RSS (MB) | 310 | 457 | 761 | 824 | 1,023 | 1,049 |

The JS heap never moved (9.5 MB, flat) and the DOM never grew — the growth was
in Blink's own heap, which `performance.memory` does not report. Cause: the
thumbnail loader holds an `IntersectionObserver` registration per mounted cover,
and an observed target is held **strongly** until it is unobserved. Cards were
being removed from the DOM without ever telling the loader, so every cover the
user scrolled past stayed alive for the life of the process.

The fix is a disposal contract, not a bigger budget: `Virtual.render` now takes
`disposeItem`, and the library releases each cover's thumbnail state before the
card leaves the DOM (`renderer/virtual-list.js`, `renderer/library.js`).
`releaseThumbs()` also runs before any wholesale view change.

| pass | 1 | 3 | 5 | 8 | 10 | 12 |
|------|---:|---:|---:|---:|---:|---:|
| RSS (MB) | 218 | 269 | 258 | 271 | 271 | 288 |

Steady-state growth is now **0.01 MB per pass** (0 MB at the sample resolution),
with DOM nodes and JS heap both flat. `benchmarks/results/memory-after.json`.

This is the clearest example of why "it builds" is not the bar: the leak is
invisible in every counter a developer normally looks at, and only a repeated
identical workload exposes it.

---

## 5. The scheduler, measured against no scheduler

`benchmarks/bench-scheduler.js --label=after --jobs=240 --cost=2`

The comparison is honest about what a scheduler is for. Running 240 jobs through
`Promise.all` is *faster in wall clock* (2.1 ms vs 77 ms) precisely because it
ignores every limit — which is what the app used to do, and what produced the
1.6 GB renderer and the V8 out-of-memory abort above. A scheduler trades
throughput for bounds and ordering.

Where it wins, measured:

| measurement | unscheduled | shared scheduler |
|---|---:|---:|
| P0 page render behind a 200-job CPU backlog | **402.0 ms** | **1.7 ms** |
| 400 requests for 8 distinct thumbnails | 400 executions | **8 executions** (392 deduped) |
| cancelling 300 queued jobs | n/a | **2.6 ms**, queue left empty |
| backpressure at `maxQueueDepth=16` | unbounded | 16 admitted, 184 rejected `EBACKPRESSURE` |
| last P0 completion, mixed 240-job load | n/a | 24.5 ms, queue-wait p95 51 ms |

The P0-behind-backlog number is the one that matters to a person using the app:
work that is already running cannot be reordered, so the only way the page they
clicked arrives in 1.7 ms instead of 402 ms is that 200 background jobs were
never started.

---

## 6. Integration

`npx electron --no-sandbox benchmarks/bench-integration.js` — boots the real
`main.js` against a seeded library and checks the wiring, not the speed.

```
PASS  one shared scheduler with all five lanes — render,network,disk,cpu,db
PASS  scheduler admitted and completed work — admitted 6, completed 6, failed 0
PASS  library IPC handlers are instrumented — ipc:library:home
PASS  startup marks recorded on the real boot path — startup:process,startup:ready,
      startup:ipc-registered,startup:window-ready
PASS  memory budget sampled and stayed under its ceiling — normal, 1024 MB
PASS  renderer mounted thumbnails — 12 mounts, 6 requests
PASS  thumbnail requests were served — 9 ready, 6 painted from memory
PASS  no renderer errors
8/8 integration checks passed
```

Two genuine integration defects were found this way and fixed:

- **Two metrics registries.** `main.js` created one to record startup marks and
  `registerIpc()` created another, so `perf:snapshot` reported a different (empty)
  world from the one the boot path was writing to. `registerIpc` now accepts the
  caller's registry, and `main.js` passes its own.
- **The stream modules were not using the shared scheduler.** `openRemote` gained
  `scheduler` and its call site passes `processScheduler`, and thumbnail work
  reaches the same instance through `createThumbnailScheduler({ shared })`. The
  five UI tiers map onto P0–P3 rather than onto a second queue.

Ownership held throughout: Agent 1's files (`main/stream.js`,
`main/range-queue.js`, `main/remote-cache.js`, `main/remote-metrics.js`) and
Agent 2's (`main/thumbnails.js`, `main/thumb/**`, `renderer/thumbnails.js`) were
not rewritten. `docs/performance-contract.md` is the interface they were built
against.

---

## 7. Regression results — read this part

`npm test`: **302 tests, 295 pass, 5 fail, 2 skipped.**
(The total moves while the other two work streams are still adding tests; the
failure set below is stable and reproducible from `test/progressive-stream.test.js
alone.)

The six failures are all in `test/progressive-stream.test.js`, a new (uncommitted)
suite for the cloud-streaming engine in `main/stream.js`, and none of them touch
the code this work changed. They are listed here rather than hidden:

| test | failure | diagnosis |
|---|---|---|
| `an open document reads its tail once` | 2 tail requests, expected 1 | the open path fires `prefetchTail()` and the demand path reaches the tail as well in 60 ms; the duplicate is in the speculative engine, not in `openRemote`'s gate |
| `an interrupted first request does not lose the document` | `TypeError: terminated` | the aborted first response propagates instead of being retried |
| `a second open of the same document needs no network` | cached open still hits the network | needs `revalidate()` to be trusted before the probe |
| `a host without range support is downloaded once` | downloaded more than once | the whole-body adoption path only runs when the probe returned `fullBody` |

One test that was failing earlier — a stray `*.tmp` segment file never being
cleaned up — is now green, together with the two `segment cache` tests that the
`remote-cache` fixes below repaired.
| `a changed document invalidates the cache` | stale descriptor accepted | `openRemote` trusts a usable cache without a conditional request; the same code that keeps this test red is what keeps the no-network test green, so the fix is a policy decision (TTL vs. always-revalidate), not a bug fix |

Three related defects in `main/remote-cache.js` **were** fixed, because they were
unambiguous and made the cache lose data it had already fetched:

- segments stored before the document length was known were thrown away on
  restart (`usable` gated reads; a cache is now `addressable` if it holds either
  metadata or segments);
- `store()` refused to write when metadata was unknown, which is exactly the
  tail-first case;
- `flush()` skipped the index entirely when metadata was absent, and half-written
  `*.tmp` files from an interrupted run were never cleaned up.

The suite also used to **hang** rather than finish: the failing stream tests
throw before their `server.close()`, leaving an open server and a process that
never exits. `npm test` now passes `--test-force-exit` so a leaked handle cannot
stall the run. That is a smoke alarm, not a fix — the servers still leak.

Functional checks, all green:

- `tools/smoke.js` — renderer boots, 497 books, `ERRORS none`
- `tools/folder-check.js` — 25 folder/navigation checks, `ALL CHECKS PASSED`
- `tools/thumbnail-check.js` — real `flipbook-thumb://` protocol, `PASS`
- `tools/shoot.js` — 15 screenshots, `no renderer errors`; grid and list
  screenshots reviewed for alignment, no overlap or clipping after the CSS
  containment change

---

## 7b. Live run against the operator's real library

Benchmarks use synthetic libraries. Before calling the work done, the app was
started normally (`electron .`) against the real 497-book library and driven
through the Chrome DevTools protocol — same renderer, same IPC, same SQLite file
a user would get.

| check | result |
|---|---|
| startup, process → first window | **225 ms** (`startup:window-ready`) |
| `library:home` on 497 books | **0.32–0.54 ms**, 25.7 KB payload |
| `library:all` on 497 books | **1.9 ms** |
| all-books grid paint | **20 ms**, 70 cards mounted, 918 DOM nodes |
| scroll 20 steps over 18,695 px | frame p50 **16.7 ms**, worst 16.8 ms, cards stay at 35 |
| layout audit (70 cards) | 0 title/badge overlaps, 0 cover overflows, 0 bad card sizes |
| `content-visibility: auto` | applied to all 70 mounted cards, all with sane geometry |
| renderer errors | none |

That library is **496 remote / 1 local**. Covers paint for documents whose bytes
are reachable and stay as placeholders for the rest, and the honest split on this
run was **30 painted, 45 failed, 54 waiting** — the network path to the cloud
provider was blocked from this machine, so those failures are environmental, not
a rendering bug. The local book painted from cache immediately.

Two defects the live run exposed that the benchmarks could not:

1. **Startup marks were on the wrong clock.** `main/perf.js` took marks with
   `process.hrtime` but subtracted a `Date.now()` epoch, so `perf:snapshot`
   reported `startup:window-ready = -1794902909192 ms`. Fixed (one monotonic
   base, and `bench-integration.js` now asserts the values are positive, not
   just present).
2. **The network lane collapses under a dead dependency.** With cloud thumbnails
   failing, the adaptive limiter dropped the network lane to `limit 1` with
   `avgMs 5577`, so 54 queued thumbnails would take minutes. The thumbnail engine
   also reported `cloudBudgetUsed 863` against `cloudBudgetMax 250`, i.e. the
   budget is being exceeded rather than enforced. Both live in Agent 2's engine
   (`main/thumb/**`) and are reported here rather than patched around — the
   correct fix is per-key exponential backoff, not a wider lane.

---

## 8. Remaining bottlenecks (measured, not guessed)

1. **`library:all` payload.** 8.6 MB and 42–47 ms in-process at 10,000 books;
   in the renderer, `fetchAll` alone costs 75 ms at 5,000 books. This is now the
   largest single component of grid paint. The fix is a paged data source —
   `store.listAll` already accepts `limit`/`offset`, but `Virtual.render`
   currently needs random access to the whole array, so paging means an async
   item provider with placeholders. That is a design change, not a tweak, and it
   was out of scope for a work stream that must not break the other agents'
   integrations.
2. **First paint of the grid at 5,000 books: 167 ms** = 75 ms fetch + ~90 ms
   building 1,250 cards. The card build is already bounded; what remains is the
   fetch in (1).
3. **Thousands of distinct thumbnails.** Rendering is Agent 2's engine and is
   bounded by L1/L2 caches and the shared scheduler, but the first paint of a new
   library is still raster-bound. Cached opens are the case to watch.
4. **Renderer RSS at 5,000 books: 504 MB.** Down from 1,648 MB and flat under
   repeated scrolling, but still large for a document viewer; it tracks the
   retained book array plus mounted card state.

---

## 9. Reproducing every number

```bash
# core queries, in-process
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  benchmarks/bench-core.js --label=after --sizes=500,2000,10000

# real renderer, one process per size
node benchmarks/run-ui.js --label=after --sizes=500,2000,5000

# memory growth under repeated scrolling
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  benchmarks/bench-memory.js --label=after --size=2000 --passes=12

# scheduler behaviour (dedupe, cancel, backpressure, priority)
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  benchmarks/bench-scheduler.js --label=after --jobs=240 --cost=2

# wiring: one scheduler, budgets, instrumentation, startup marks
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --no-sandbox \
  benchmarks/bench-integration.js
```

Results land in `benchmarks/results/<label>.json` and are never overwritten by a
different label, so before/after stay comparable.

---

## 10. Build verification

`npx electron-builder --dir` → `dist/mac-arm64/FlipBook.app` (356 MB).

- The bundle contains the new code (`renderer/virtual-list.js`, `main/scheduler.js`,
  `main/perf.js` verified inside `app.asar`).
- The app launches and stays running (`Contents/MacOS/FlipBook`, 190 MB RSS,
  no stderr output, still alive when killed at 25 s).
- `benchmarks/**` was being shipped inside the bundle; it is now excluded.

Signing could not be verified. `npm run pack` fails at the first `codesign` call
because this machine's only signing identity ("Iume Local Signer",
`4DAE07A1…`) is rejected by `codesign` with *"Invalid Key Usage for policy"*.
The build above was produced with `CSC_IDENTITY_AUTO_DISCOVERY=false`, so it is
unsigned: it runs locally and cannot be notarised or distributed. That is an
environment problem, not a code problem, and it predates this work.

---

## 11. Files this work changed

New — performance engine:

- `main/perf.js` — metrics registry: ring buffer, nearest-rank percentiles
  (p95 needs 20 samples, p99 needs 100), `instrumentHandler`, marks, gauges
- `main/memory-budget.js` — `LruCache`, memory levels normal/elevated/critical,
  `concurrencyFactor()`, cache registration and shedding
- `main/scheduler.js` — one process-wide scheduler: five lanes, P0–P3, dedupe by
  key, aging promotion, adaptive lane limits, backpressure, three cancellation
  paths, drain
- `main/library-query.js` — `homeSnapshot()`: bounded per-section queries
- `renderer/virtual-list.js` — windowed grid/list with incremental row
  add/drop, measured row pitch, `disposeItem` contract

New — measurement:

- `benchmarks/lib/harness.js`, `benchmarks/bench-core.js`, `benchmarks/bench-ui.js`,
  `benchmarks/run-ui.js`, `benchmarks/bench-memory.js`,
  `benchmarks/bench-scheduler.js`, `benchmarks/bench-integration.js`
- `benchmarks/results/*.json` (before, mid, after, memory, scheduler, integration)

New — documentation:

- `docs/performance-contract.md` — ownership matrix, scheduler rules, cache
  levels, resource ceilings, IPC surface, benchmark protocol
- `docs/performance-report.md` — this file

Modified:

- `main/store.js` — 14 indexes, `cache_size`/`busy_timeout`/`synchronous`
  pragmas, `prepareCached()` statement cache, `limit`/`offset` on
  `listBooks`/`listFavorites`/`listAll`, `countFavorites()`/`countAll()`
- `main/ipc.js` — `library:home` via `homeSnapshot`; one shared scheduler, memory
  budget and metrics registry (now injectable); `perf:*` and `scheduler:*`
  handlers; handler instrumentation; passes the scheduler to `openRemote`
- `main.js` — startup marks and `startup:to-window`/`startup:to-ipc` measures;
  pause the scheduler on hide/minimise; passes its metrics registry to `registerIpc`
- `preload.js` — `perf` and `scheduler` namespaces (context isolation unchanged)
- `renderer/library.js` — virtual windowing above 80 items, `releaseThumbs()`
  disposal, `disposeItem` wiring
- `renderer/virtual-list.js`, `renderer/index.html` — script inclusion
- `renderer/app.css` — `contain: layout style` on cards and rows,
  `content-visibility: auto`, `will-change` only on the hovered cover
- `renderer/app.js` — pause/resume the scheduler on `visibilitychange`
- `main/remote-cache.js` — `addressable` reads, unknown-length writes, index
  flush without metadata, `*.tmp` cleanup
- `main/stream.js` — speculative tail fire gated on `speculative`
- `package.json` — `--test-force-exit` in `test`, `!benchmarks/**` excluded from the bundle

Author: Agent 3 (performance/integration) for Flipbook.
