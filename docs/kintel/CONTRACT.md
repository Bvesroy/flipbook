# Batch 1 — Knowledge Intelligence Foundation: interface lock

This document is the binding contract for the parallel implementation of Batch 1.
Read it before writing code. Do not edit it.

## Non-negotiable invariants

1. **Additive only.** Create new files in `main/kintel/` and `test/`. Never edit
   an existing file. Do not modify `main/store.js`, `main/ipc.js`, `preload.js`,
   `renderer/index.html`, any existing `main/*` or `renderer/*` module, or any
   existing test. The orchestrator owns those integration edits.
2. **One database.** Use only the `db` handle passed in the context. Never open
   another `better-sqlite3` connection, never create a second DB file, never
   write to `graph_*`, `knowledge_*`, `sx_*`, `ki_*` except through `store`.
3. **No new dependencies.** No npm install. No spaCy, Qdrant, graphology,
   cytoscape, Meilisearch, Tantivy, ONNX runtime. Use SQLite and the code
   already in this repository.
4. **No fabrication.** Never invent page numbers, chapter references, dates,
   scores or sources. If evidence is absent, omit the field or say so. Historical
   dates may appear only on `subject_history` events with a known source.
5. **No unverified-as-fact.** Every concept/edge/recommendation/discovery must
   carry `origin`, `confidence`, `evidence` and a `caveat` from `contracts`.
   Extracted concepts start `status: 'unverified'` and confidence <= 0.7.
6. **Graceful degradation.** If a dependency or table is missing, return a
   labelled `ok:false` result with an honest reason. Never throw to the caller.
7. **Bounded work.** Respect `contracts.LIMITS`. No unbounded scans.

## Context passed to every engine factory

```js
createXxx({ db, store, contracts, deps, emit, log })
```

- `db` — the single shared `better-sqlite3` handle (`store.getDb()`).
- `store` — `createKintelStore(db)`; see `main/kintel/store.js` for its API.
- `contracts` — `main/kintel/contracts.js` (caveats, limits, helpers).
- `deps.search` — existing search service: `.search(query, options)`,
  `.suggest(prefix, options)`, `.related(docIds, options)`, `.integrity()`.
- `deps.knowledge` — existing knowledge service: `.map()`, `.gaps()`,
  `.clusters()`, `.discover()`, `.pathway()`, `.timeline()`.
- `deps.intelligence` / `deps.intelligenceService` — existing recommendation
  service with `.recommendations()`.
- `deps.graph` — existing Feature 02 graph service.
- `deps.scheduler` — `main/scheduler.js` instance with
  `.schedule({ key, lane, priority, run, signal, timeoutMs })`.
- `deps.readStore` — the main store service (`getDb()`, book queries).
- `emit(event)` — send `{ type, ...payload }` to the renderer via `kintel:event`.
- `log(message)` — diagnostic logger.

All dependency fields may be `null`. An engine must still load and degrade.

## Engine modules and exact exports

Each file in `main/kintel/` must export exactly one named factory:

| File | Export | Required methods |
|---|---|---|
| `search-bridge.js` | `createSearchBridge` | `search`, `interpret`, `suggest`, `explain` |
| `extraction.js` | `createExtraction` | `extract`, `status`, `review` |
| `connections.js` | `createConnections` | `connected`, `findRelated` |
| `gaps.js` | `createGapsEngine` | `detect` |
| `serendipity.js` | `createSerendipity` | `discover`, `feedback` |
| `timeline.js` | `createKintelTimeline` | `personal`, `subjectHistory` |
| `pathways.js` | `createPathways` | `alternatives`, `validate` |
| `recommendations.js` | `createExplainableRecommendations` | `recommend` |
| `jobs.js` | `createKintelJobs` | `enqueue`, `runPending`, `status`, `cancel` |

The service loader (`main/kintel/service.js`) discovers these automatically and
wraps every call in a guarded seam, so an engine is never able to crash IPC.

## Return-shape conventions

- Always return a plain object with `ok: boolean`.
- Lists use `items: []`.
- Every human-facing payload includes `caveat`.
- Every ranked item includes `why: string[]` (or `explanation: string`) and
  `evidence: []`.
- Scores are real numbers from real computations, clamped to `[0,1]` via
  `contracts.clamp01`. Do not hardcode relevance scores.

## UI bridge (owned by orchestrator in `preload.js`)

```js
window.flipbook.kintel = {
  status, search, interpret, suggest, explain,
  searchHistory, clearSearchHistory, saveSearch, savedSearches, removeSavedSearch,
  conceptsList, conceptGet, conceptReview,
  extractionStatus, extractionRun,
  connectionsFor, connectionsRelated, connectionsList, connectionAdd, connectionRemove,
  gapsDetect, gapsMastery,
  serendipityDiscover, serendipityFeedback,
  timelinePersonal, timelineSubject,
  pathwaysAlternatives, pathwaysValidate, pathwayAdd,
  recommendationsFor,
  jobsEnqueue, jobsRun, jobsStatus, jobsCancel,
  onEvent(cb) // returns unsubscribe
};
```

## Tests

One test file per engine: `test/kintel-<engine>.test.js`. Use Node's built-in
test runner through Electron-as-node:

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test-concurrency=1 --test-force-exit --test test/kintel-<engine>.test.js
```

Seed a real in-memory SQLite database with `library_state` plus the minimal real
tables your engine reads. Use real values and real text, not stubbed functions.
Assert: honest empty state, evidence provenance, no fabrication, bounded output,
and graceful degradation when a dependency is missing.

## Reporting

Return a short contract-style report: status (`PASS`/`FAIL`/`INCOMPLETE`), files
modified (must be inside your ownership), test command + result, and any
follow-ups. Include SHA-256 checksums of files you created.
