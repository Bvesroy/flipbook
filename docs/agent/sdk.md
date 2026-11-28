# Typed SDK

`main/agent/sdk.js` (+ `sdk.d.ts`) is the client an agent host embeds when it can
run Node and would rather not hand-roll HTTP. Every method is a named wrapper
over `call(name, args)`; `call` is the same registry entry MCP and REST invoke,
so a convenience method cannot do anything the operation would not do.

```js
const { createFlipbookClient } = require('./main/agent/sdk');

const flipbook = createFlipbookClient({
  url: 'http://127.0.0.1:7333/mcp',
  token: process.env.FLIPBOOK_TOKEN
});

const hits = await flipbook.search('tension AND (surface OR interface)', { limit: 10 });
for (const hit of hits.items) console.log(hit.title, hit.score, hit.matchedIn);
```

Local mode, for a script that should not depend on a running window:

```js
const { createLocalFlipbookClient } = require('./main/agent/sdk');
const flipbook = createLocalFlipbookClient();   // uses the default data directory
await flipbook.close();
```

Local mode requires the Electron runtime (`better-sqlite3`). Launch it as
`ELECTRON_RUN_AS_NODE=1 …/Electron your-script.js`, or just use the CLI.

## Shape of a call

`createFlipbookClient` unwraps the envelope: a successful call returns `data`, a
failed call throws `FlipbookError` with `code`, `message`, `hint`, `details`,
`retryable`.

```js
try {
  await flipbook.getBook(999);
} catch (err) {
  if (err.code === 'NOT_FOUND') { /* … */ }
  if (err.retryable) { /* UNAVAILABLE, TIMEOUT, LIMIT_EXCEEDED */ }
}
```

## Methods

### Discovery

| Method | Operation |
|---|---|
| `tools()` · `resources()` | the catalog |
| `status()` · `health()` | permissions in force, transport, library totals, index coverage |
| `can(capability)` | `{ allowed, mode }` — read your ceiling before you act |

### Search

| Method | Operation |
|---|---|
| `search(query, { fileTypes, folderIds, courseIds, tags, author, favorites, created, modified, sources, mode, sort, order, limit, offset })` | `query_library` |
| `facets()` | `list_query_facets` |
| `explain(query, filters)` | `explain_query` |
| `pageText(bookId, page)` | `extract_pdf_text` |

### Library

`listBooks`, `getBook`, `createFolder`, `moveBook`, `renameBook`,
`deleteBook(id, token)`, `organize`, `importFile(path, { folderId, title,
author })`, `exportBook`, `duplicates`.

### Files and roots

`roots()`, `listFiles(dir, { depth, limit })`, `statFile(path)`, `hashFile(path)`.
There is no delete method: deletion happens through the library operation that
records an inverse.

### Courses, journals, discovery, documents

`listCourses`, `getCourse`, `createCourse`, `listJournals`, `searchJournals`,
`createJournal`, `searchPapers`, `getPaper`, `downloadPaper`, `pdfMetadata`,
`pdfPages`, `pdfText(bookId, pages)`, `searchPdf`, `annotate(bookId, annotation)`.

### Work

```js
const task = await flipbook.indexLibrary({ limit: 100 });
const done = await flipbook.waitForTask(task.taskId, 60000);
console.log(done.status, done.result);
```

`tasks()`, `task(id)`, `waitForTask(id, ms)`, `cancelTask(id, token)`,
`indexLibrary`, `indexStatus(bookId?)`.

### Events

```js
const info = await flipbook.streamInfo();          // catalog + current seq
const { events } = await flipbook.events({ since: 0, types: ['file.import.*'] });
const next = events.length ? events[events.length - 1].seq : 0;
// later, replay exactly what was missed:
const missed = await flipbook.events({ since: next });
```

`followEvents({ since, types }, handler)` keeps an SSE connection open and calls
`handler(event)` per event; the connection resumes from the last id it saw.

### Operations and sessions

`preview(op, args)` (dry run), `batch(steps, { stopOnError, dryRun })`,
`operation(id)`, `undo(id, token)`, `operations({ limit, tool, status })`,
`log()`, `createSession`, `getSession`, `listSessions`, `updateSession`,
`revokeSession`.

## Destructive calls

```js
let token;
try {
  await flipbook.deleteBook(id);
} catch (err) {
  if (err.code !== 'CONFIRMATION_REQUIRED') throw err;
  token = err.details.confirmationToken;
}
await flipbook.deleteBook(id, token);
```

The token is bound to that book id, expires, and works once.

## Retries that are safe

- Idempotent reads and searches: retry freely.
- Writes: pass `idempotency_key` in the args of `call`, and a retry with the same
  key returns the first result instead of applying twice. The same key with
  different arguments is refused with `CONFLICT`.
- Tasks: retry `waitForTask`; never re-`indexLibrary` to "check progress".

## Type declarations

`sdk.d.ts` declares `FlipbookClient`, `FlipbookError`, `Hit`, `QueryResult`,
`TaskRecord`, `EventRecord`, `Session`, `OperationRecord`, `BatchResult`,
`GatewayStatus` and the `Capability` union — so a TypeScript host can
`import type { FlipbookClient } from './main/agent/sdk'`.
