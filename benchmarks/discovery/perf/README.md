# Unified discovery performance baseline

Plain-Node benchmark for the unified discovery ranking and graph code. It uses
only Node built-ins and existing Flipbook modules; Electron is not required and
no npm dependency was added.

## Run

From the repository root:

```sh
node benchmarks/discovery/perf/bench.js
```

The run takes about **1.1 s** on the machine below. It overwrites
`benchmarks/discovery/perf/results.json` with fresh measurements on every run;
there is no cached or hard-coded result. Inputs use a seeded RNG (mulberry32),
so repeated runs on the same machine and Node version are comparable.

Each stage is warmed up once, then measured 3 times. Reported values are
nearest-rank percentiles of those **raw millisecond samples** (samples are kept
in `results.json`).

## Baseline (measured, not estimated)

Machine: Apple M4, 10 cores, 16 GiB RAM, darwin 27.0.0, Node 26.11.1.
Generated at `2026-11-25T22:05:47Z`. Times are p50 / p95 / max in ms.

### BM25 — 5,000 synthetic documents, 492,000 tokens, 93 unique terms

| stage | p50 | p95 | max | real output |
| --- | ---: | ---: | ---: | --- |
| `tokenize` corpus | 34.07 | 37.50 | 37.50 | 5,000 docs / 492,000 tokens |
| `buildCorpusStats` | 12.83 | 13.58 | 13.58 | avg doc length 98.4 |
| rank all docs, 4 queries | 57.19 | 57.87 | 57.87 | top hit `doc:2040`, score 12.8952 |

The ranking stage scores and sorts **all 5,000 documents for each of 4 queries**
(20,000 scores), so per-query cost is ~14 ms of that p50. Tokenize and corpus
statistics are one-off indexing costs; ranking is on the query path.

### Graph — 5,000 nodes, 12,000 edges

| stage | p50 | p95 | max | real output |
| --- | ---: | ---: | ---: | --- |
| `buildIndex` | 6.03 | 7.14 | 7.14 | 5,000 nodes / 12,000 edges |
| `bfs` (bounded to all nodes) | 1.87 | 1.90 | 1.90 | 5,000 visited, max distance 8 |
| `dfs` | 1.91 | 3.08 | 3.08 | 5,000 visited, truncated |
| `pagerank` (6 iterations) | 8.59 | 8.68 | 8.68 | 5,000 scored |
| `louvainCommunities` (4 passes) | 79.96 | 87.13 | 87.13 | 305 groups, modularity 0.521452 |
| `betweennessCentrality` (80 nodes) | 0.57 | 0.58 | 0.58 | 80 scored |
| `shortestPath` | 0.26 | 0.27 | 0.27 | length 6 |
| `jaccardSimilarity` | 0.003 | 0.005 | 0.005 | score 0 |
| `nodeSimilarity` (4,000 pairs) | 1.52 | 2.05 | 2.05 | 10 results, top 0.142857 |
| `linkPrediction` (4,000 pairs) | 1.62 | 1.98 | 1.98 | 10 candidates, top 0.142857 |

`louvainCommunities` is the clear hot spot at ~80 ms p50 because it runs on the
full graph; the betweenness and pair-wise stages are deliberately bounded
(`maxNodes: 80`, `maxPairs: 4000`), which is why they stay under ~2 ms. Any UI
calling the full-graph algorithms should run them off the interaction path, or
feed a level-of-detail sample instead. These are Node timings only: no renderer
frame rate or UI responsiveness is claimed here.

### Projection — counts only, 80% viewport culling

`simulateGraphLoad(5000, 12000, 0.8)` exercises the real algorithms on a seeded
graph and returns **counts, never timings**: 1,000 visible nodes / 629 visible
edges (4,000 nodes and 11,371 edges culled), 4 progressive batches of 250, a
300-node LOD sample, and real algorithm outputs (e.g. 251 BFS visits in the
viewport model, 244 LOD communities). The viewport model assumes the first
`visibleNodes` sorted ids stay on screen. This is a work budget, not a predicted
frame time and not a speedup.

## `main/discovery-unified/perf/profile.js`

Pure CommonJS helpers, importable from any Node context:

```js
const { measure, bench, simulateGraphLoad } = require('./main/discovery-unified/perf/profile');

// Injectable clock: two ticks per call, deterministic with a stepped fake clock.
let t = 0;
const { ms, value } = measure(() => 42, () => (t += 5)); // { ms: 5, value: 42 }

// {label, iterations, warmup, n, min, p50, p95, max, mean, samples}
const stats = bench('rank', () => rank(), { iterations: 3, warmup: 1 });

const work = simulateGraphLoad(5000, 12000, 0.8, { batchSize: 250 });
```

`measure(fn, now)` defaults to `process.hrtime.bigint()` converted to ms; a
supplied `now()` must return finite milliseconds. `bench(label, fn, opts)`
accepts an optional `opts.now` for fully reproducible sample values. Work is
never inferred from a projection: only the benchmark stages produce timings.

## What to compare

Rerun on the same machine before and after a change and compare like-for-like
p50 and p95 rows. A single noisy run is not a regression; the JSON keeps all
three samples so a spike can be inspected. There is no "before" variant in this
directory, so the table above is a **first baseline**, not a measured speedup.
