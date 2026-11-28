# Batch 4 — Exact API Map (Interface Lock v1)

Read `AGENT-CONTRACT.md` first. This file fixes every exported name and method so
the integration agent can wire modules it has never opened. Do not rename.

## Backend modules (`main/bookintel/<name>.js`)

All export `{ create<Pascal>Service }`. Every factory takes
`({ store, jobs, text, events, services } = {})` (use only what you need; never
require another feature module directly — receive it via `services`).

| File | Factory | Required methods |
|---|---|---|
| `scanner.js` | `createScannerService` | `scan(bookId, opts)`, `scanBatch(bookIds, opts)`, `get(bookId)`, `status(jobId)`, `correct(bookId, patch)`, `history(bookId)`, `reconcile(bookId)` |
| `metadata.js` | `createMetadataService` | `embedded(filePath)`, `lookup({doi,isbn,title,author})`, `reconcile(bookId, observations)`, `sources(bookId)`, `apply(bookId, fields)`, `parseFilename(name)`, `extractIdentifiers(text)` |
| `relations.js` | `createRelationsService` | `infer(bookIds)`, `list(bookId)`, `chronology(bookId)`, `set(a,b,type,status)`, `confirm(id)`, `reject(id)`, `groups()` |
| `dna.js` | `createDnaService` | `build(bookId)`, `get(bookId)`, `correct(bookId,patch)`, `explore(bookId)`, `graph(bookId)` |
| `structure.js` | `createStructureService` | `rebuild(bookId)`, `tree(bookId)`, `navigate(bookId,nodeId)`, `search(bookId,query)`, `summary(bookId,nodeId)`, `detect(pages)` |
| `passages.js` | `createPassagesService` | `index(bookId)`, `search(query, filters)`, `get(passageId)`, `related(passageId)` |
| `figures.js` | `createFiguresService` | `extract(bookId)`, `list(filters)`, `search(query)`, `compare(a,b)`, `get(id)` |
| `equations.js` | `createEquationsService` | `extract(bookId)`, `list(filters)`, `search(query)`, `get(id)`, `related(id)` |
| `citations.js` | `createCitationsService` | `extract(bookId)`, `list(bookId)`, `resolve(id)`, `network(bookIds)`, `shared()`, `influential()`, `inLibrary(id)` |
| `analytics.js` | `createAnalyticsService` | `record(input)`, `overview(filters)`, `heatmap(filters)`, `journey(bookId)`, `configure(patch)`, `unfinished()`, `subjectDistribution()` |
| `compare.js` | `createCompareService` | `run({a,b,mode,nodeA,nodeB})`, `save(result)`, `list()`, `get(id)` |
| `backup.js` | `createBookIntelBackup` | `exportData()`, `importData(payload)` |
| `telemetry.js` | `createBookIntelTelemetry` | `instrument(jobs)`, `snapshot()`, `log(level,message,meta)` |
| `queries.js` | `createBookIntelQueries` | `searchPassages(query,filters)`, `searchFallback(query,filters)`, `topConcepts(bookId)`, `pageContext(bookId,page)` |
| `sanitize.js` | plain functions | `sanitizeText`, `safeJson`, `stripDangerous`, `redactPaths`, `limit` |
| `validators.js` | plain functions | `validateScanInput`, `validateCorrection`, `validateSearchQuery`, `validateRelation`, `validateComparison` |

`events` is a callback `(name, payload) => void`. Every method returns a plain
JSON-serializable value (or a Promise of one). Methods that kick off work return
`{ jobId }` immediately and write results to the tables in the background.

## Renderer panels (`renderer/bookintel/<name>.js`)

Each file calls `window.BookIntel.registerPanel({ id, title, order, icon, render, activate, deactivate })`.
Panel ids (and order): `scanner`(1), `relations`(2), `dna`(3), `structure`(4),
`passages`(5), `figures`(6), `equations`(7), `citations`(8), `analytics`(9),
`compare`(10). Optional matching `renderer/bookintel/<name>.css`.

Inside a panel, data comes from `ctx.api` / `window.flipbook.bookIntel`. Use the
exact method names in the preload map below. Never call IPC channels directly.

## Preload bridge: `window.flipbook.bookIntel`

Implement every key below as `(...args) => ipcRenderer.invoke(C.CH.X, ...args)`:

```
status()                         -> bookintel:status
scan(bookId, opts)               -> SCAN
scanBatch(bookIds, opts)         -> SCAN_BATCH
metadataGet(bookId)              -> METADATA_GET
metadataCorrect(bookId, patch)   -> METADATA_CORRECT
metadataHistory(bookId)          -> METADATA_HISTORY
relationsList(bookId)            -> RELATIONS_LIST
relationsInfer(bookIds)          -> RELATIONS_INFER
relationsSet(a,b,type,status)    -> RELATIONS_SET
dnaGet(bookId)                   -> DNA_GET
dnaRebuild(bookId)               -> DNA_REBUILD
dnaCorrect(bookId, patch)        -> DNA_CORRECT
structureGet(bookId)             -> STRUCTURE_GET
structureRebuild(bookId)         -> STRUCTURE_REBUILD
structureSearch(bookId, q)       -> STRUCTURE_SEARCH
passagesSearch(q, filters)       -> PASSAGES_SEARCH
passagesIndex(bookId)            -> PASSAGES_INDEX
figuresList(filters)             -> FIGURES_LIST
figuresSearch(q)                 -> FIGURES_SEARCH
figuresCompare(a,b)              -> FIGURES_COMPARE
equationsList(filters)           -> EQUATIONS_LIST
equationsSearch(q)               -> EQUATIONS_SEARCH
equationsRelated(id)             -> EQUATIONS_RELATED
citationsList(bookId)            -> CITATIONS_LIST
citationsResolve(id)             -> CITATIONS_RESOLVE
citationsNetwork(ids)            -> CITATIONS_NETWORK
analyticsOverview(filters)       -> ANALYTICS_OVERVIEW
analyticsHeatmap(filters)        -> ANALYTICS_HEATMAP
analyticsJourney(bookId)         -> ANALYTICS_JOURNEY
analyticsConfigure(patch)        -> ANALYTICS_CONFIGURE
compareRun(input)                -> COMPARE_RUN
compareSave(result)              -> COMPARE_SAVE
compareList()                    -> COMPARE_LIST
jobsList(filters)                -> JOBS_LIST
jobsPause(id) / jobsResume(id) / jobsCancel(id) / jobsRetry(id)
settingsGet(key) / settingsSet(key, value)
```

Also add `onEvent(cb)` using `ipcRenderer.on('bookintel:event', handler)` and a
matching `removeListener`.

## IPC channel -> service method (`main/bookintel/ipc.js`)

Every handler wraps in `C.ok` / `C.fail` and catches errors. Example:
`ipcMain.handle(C.CH.DNA_GET, async (_e, bookId) => {
  try { return C.ok(services.dna.get(Number(bookId))); }
  catch (err) { return C.fail(C.codes.INTERNAL, err.message, { channel: C.CH.DNA_GET }); }
});`
Use the service keys: `scanner, metadata, relations, dna, structure, passages,
figures, equations, citations, analytics, compare, backup, telemetry, queries`.

## Files owned by the orchestrator agent only

`main/bookintel/ipc.js`, `main/ipc.js`, `preload.js`, `renderer/index.html`,
`renderer/app.js`, `renderer/app.css`. All other agents must not open them for
writing.
