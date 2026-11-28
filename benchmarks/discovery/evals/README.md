# FDE Retrieval Evaluation Harness

Dependency-free, deterministic evaluation of the **real** Unified Discovery Engine modules. No Electron, no network, no clocks in the ranking path.

## Run

```bash
node benchmarks/discovery/evals/run.js
```

Writes `report.json` and prints per-case metrics plus a fail-closed gate verdict. Exit code is 0 only when the gate passes.

## Modules exercised

- `main/discovery-unified/ranking` — BM25, `hybridRank`, `DEFAULT_WEIGHTS`
- `main/discovery-unified/ranking/rrf` — `fuseRankings`
- `main/discovery-unified/query/expansion` — `expandQuery`
- `main/discovery-unified/semantic` — local-hash embedder, cosine, `semanticText`
- `main/discovery-unified/graph/retrieval` — `neighborhoodScores`

## Metrics

For each case, with `k` from `cases.json` (default 10):

- **Precision@k** — relevant docs in the top-k / k.
- **Recall@k** — relevant docs retrieved / relevant docs available.
- **MRR** — reciprocal rank of the first relevant document.
- **nDCG@k** — binary-relevance discounted cumulative gain, normalized by the ideal ordering.
- **excludedInTopK** — items that must *not* be returned but appeared in the top-k.

A case with `expectedIds: []` is a negative/no-match case: the four IR metrics are intentionally `null` (not applicable), and the only assertion is that the zero-evidence cutoff returns no excluded document. `harness.assertGate` rejects `null` where a number was expected, so missing metrics cannot pass silently.

## Zero-evidence cutoff

A hybrid result is returned only when there is real lexical evidence (BM25 score > 0.8), semantic cosine > 0.12, or graph-neighborhood score > 0.12. Metadata-only factors (recency, citation count, source reliability) never justify a hit. `hybridRank` deliberately does not copy its internal `factors` map onto results, so evidence is checked against the injected score maps rather than a nonexistent result field.

## Current measured baseline

From the committed `cases.json` (13 cases, 12 scored, 1 no-match):

| Metric | Value |
|---|---|
| Mean Precision@k | 0.849306 |
| Mean Recall@k | 0.951389 |
| Mean MRR | 0.958333 |
| Mean nDCG@k | 0.937661 |
| Excluded in top-k | 0 |
| Gate | PASS (0 violations) |

These are measured outputs, not targets. Re-run after any ranking, query, semantic, or graph change; a regression that violates a threshold fails the gate.

## Threshold policy

Thresholds live in `THRESHOLDS` in `run.js`. Per-case `k` is deliberately small for single-relevant-document cases: `precision@k = hits/k`, so a perfect rank-1 result at k=10 would score only 0.10. Set `k` to the number of judged-relevant documents wherever that is the intent of the case.
