# Flipbook Batch 4 — Shared Agent Contract (Interface Lock v1)

This document is the binding interface contract for every subagent in the Batch 4
swarm. Read it fully before writing code. It exists so 44 agents can work in
parallel without stepping on each other or inventing incompatible interfaces.

## 0. Absolute invariants

- Repository: `/Users/bves/Developer/Projects/flipbook` (Electron, CommonJS, `main`/`renderer`).
- Current branch: `feat/learn-section`. **There are uncommitted user changes in the
  working tree. Do NOT run `git reset`, `git checkout`, `git stash`, `git clean`,
  `git commit`, `git merge`, or any destructive git command. Do NOT install npm
  packages. Do NOT edit `package.json` or `package-lock.json`.**
- Never delete, rename, rewrite, disable or downgrade an existing file. Additive
  changes only. Do not touch the page-turn engine (`renderer/tabs/document-pane.js`),
  `renderer/leon-vasari-effects.*`, `renderer/panelui*`, settings, search, knowledge,
  research, learn, graph, reading, or any existing subsystem.
- No new runtime dependencies. Use only what is installed: `better-sqlite3`,
  `pdfjs-dist`, `pdf-lib`, `canvas`, `zod`, `adm-zip`, Node built-ins. Optional
  capabilities (OCR, embeddings, vision, remote metadata APIs) MUST be adapters
  with graceful degradation — never a hard import that breaks startup.
- All new files are additive. Own only the paths listed in your assignment.
- Database: additive `CREATE TABLE IF NOT EXISTS` only. Never `DROP`, `ALTER` an
  existing table, or modify an existing row. Never write to `books` rows.
- Everything is local-first. Network calls are opt-in, time-limited, and never
  block the UI. Never upload reading history or file contents by default.

## 1. Module layout (all new code lives under these two trees)

```
main/bookintel/            renderer/bookintel/
  contracts.js  (kernel)     bookintel-view.js  (kernel)
  schema.js     (kernel)     bookintel.css      (kernel)
  store.js      (kernel)     <feature>.js       (one per UI agent)
  jobs.js       (kernel)     <feature>.css      (optional, one per UI agent)
  text.js       (kernel)
  index.js      (kernel)
  validators.js             feature backend modules:
  telemetry.js              scanner.js, metadata.js, relations.js, dna.js,
  queries.js                structure.js, passages.js, figures.js, equations.js,
  sanitize.js               citations.js, analytics.js, compare.js, backup.js
  <feature>.js
  ipc.js         (integration agent only)
```

Shared files owned by exactly one integration agent (`orchestrator`):
`main/ipc.js`, `preload.js`, `renderer/index.html`, `renderer/app.js`,
`renderer/app.css`, `main/bookintel/ipc.js`.
No other agent may edit those files.

## 2. Kernel API (already implemented — import, do not redefine)

### `main/bookintel/contracts.js`
```js
const C = require('./contracts');
C.CH          // frozen channel-name map (see file)
C.EVENTS      // frozen broadcast event-name map
C.RELIABILITY // source -> weight 0..1
C.CONFIDENCE  // { extract:0.7, inferred:0.45, api:0.85, user:1, embedded:0.95 }
C.ok(data, meta)            // -> { ok:true, data, meta:{...} }
C.fail(code, message, meta) // -> { ok:false, error:{code,message,retryable}, meta }
C.codes                     // frozen error-code map
C.confidence(*weights)      // weighted mean, clamped 0..1
C.clamp01(n)
C.nowIso()
C.stableId(...parts)        // deterministic sha256-based id
C.KINDS                     // document/figure/equation/citation/passage enums
```
Every IPC handler returns an `ok`/`fail` envelope. Read it in the renderer as
`res.ok ? res.data : throw new Error(res.error.message)`.

### `main/bookintel/store.js`
```js
const store = require('./store').createBookIntelStore({ db, now });
store.db                         // the better-sqlite3 handle (shared with the app)
store.stmt(sql)                  // cached prepared statement
store.tx(fn)                     // wrapped in a transaction
store.nowIso()
store.getDocument(bookId)        // bi_documents row or null
store.upsertDocument({...})      // insert-or-update by book_id, preserves user_overrides_json
store.addSource({documentId, field, value, source, reliability, confidence, observedAt})
store.getSources(documentId, field?)
store.addEvidence({entityType, entityId, quote, sourceLocation, explanation, confidence})
store.getEvidence(entityType, entityId)
store.logEvent({bookId, nodeId, conceptKey, eventType, page, durationMs, source})
store.getSetting(key, fallback) / store.setSetting(key, value)
store.touchCache(key, value, ttlMs) / store.readCache(key)
```
`store.db` is the same connection used by the rest of Flipbook. Feature modules
may prepare their own statements against it but MUST use `CREATE TABLE IF NOT
EXISTS` in their own `ensure*Schema(db)` called from their factory.

### `main/bookintel/jobs.js`
```js
const jobs = require('./jobs').createJobQueue({ store, broadcast, concurrency: 2 });
jobs.register(type, async (ctx) => { ... });   // ctx = {jobId, documentId, payload, progress(done,total,message), shouldCancel(), signal}
const job = await jobs.enqueue(type, { documentId, payload, idempotencyKey });
await jobs.pause(id); await jobs.resume(id); await jobs.cancel(id);
jobs.list({status, type, limit}); jobs.get(id); jobs.stats();
await jobs.start(); jobs.stop();
```
Handlers must call `ctx.progress()` periodically (helps cancellation and UI) and
check `ctx.shouldCancel()` inside loops. Max 3 retries with exponential backoff.

### `main/bookintel/text.js`
```js
const text = require('./text').createTextExtractor({});
await text.fingerprint(filePath)            // { sha256, sizeBytes, mtimeMs }
await text.metadata(filePath)               // { title, author, subject, keywords, creator, producer, pageCount, raw }
await text.pages(filePath, { from, to, onProgress, shouldCancel }) // [{ page, text, charCount }]
await text.pageText(filePath, pageNumber)
text.chunkPages(pages, { maxChars })        // passage-sized chunks with page + offset
text.normalize(s)                            // lowercase, collapse whitespace, unicode nfkc
```
All methods are safe: a failure returns an empty/partial result and records a
reason; they never throw for a malformed PDF.

## 3. Database tables (owned by kernel `schema.js`; columns are exact)

`bi_documents(id, book_id UNIQUE, fingerprint, doc_type, language, scan_status,
scan_confidence, metadata_json, original_metadata_json, user_overrides_json,
version, scanned_at, updated_at)`

`bi_metadata_sources(id, document_id, field, value, source, reliability,
confidence, observed_at)`

`bi_relations(id, document_a, document_b, relation_type, confidence, evidence_json,
status, created_at, updated_at, UNIQUE(document_a,document_b,relation_type))`

`bi_book_dna(id, document_id UNIQUE, extracted_json, interpreted_json, corrections_json,
confidence, model_version, updated_at)`

`bi_structure_nodes(id, document_id, parent_id, kind, title, page_start, page_end,
order_index, level, confidence, evidence_json, summary, concepts_json)`

`bi_passages(id, document_id, node_id, page, kind, text, concepts_json, embedding BLOB,
confidence, UNIQUE(document_id,node_id,page,kind,text_hash))`

`bi_passages_fts` (FTS5 over text; created in try/catch, fallback to LIKE)

`bi_figures(id, document_id, page, node_id, kind, image_path, caption, nearby_text,
ocr_text, table_json, concepts_json, confidence)`

`bi_equations(id, document_id, page, node_id, kind, name, latex, mathml, plain,
variables_json, constants_json, units_json, assumptions_json, context_text,
confidence, UNIQUE(document_id,page,plain))`

`bi_citations(id, source_document_id, page, raw_text, target_type, target_title,
authors_json, year, doi, url, venue, external_id, verified, match_confidence,
resolved_json)`

`bi_citation_edges(id, citing_document_id, citation_id, context_page)`

`bi_reading_events(id, book_id, node_id, concept_key, event_type, page, duration_ms,
source, occurred_at)`

`bi_comparisons(id, kind, document_a, document_b, node_a, node_b, result_json,
saved_to_notebook, created_at, updated_at)`

`bi_jobs(id, type, document_id, status, progress, total, message, payload_json,
result_json, error, retry_count, idempotency_key, created_at, updated_at)`

`bi_cache(key PRIMARY KEY, value_json, expires_at)`,
`bi_settings(key PRIMARY KEY, value_json)`,
`bi_meta(key PRIMARY KEY, value_json)`,
`bi_evidence(id, entity_type, entity_id, quote, source_location, explanation, confidence)`.

## 4. Backend feature module contract

Every backend feature module MUST export a factory named `create<Name>Service`:

```js
'use strict';
const C = require('./contracts');
function createScannerService({ store, jobs, text, events = () => {} } = {}) {
  if (!store) throw new Error('scanner needs store');
  ... ensureSchema(store.db) ...
  return {
    name: 'scanner',
    scan(bookId, opts) {...},        // enqueue background job, returns job id
    scanBatch(bookIds, opts) {...},  // batch
    status(jobId) {...},
    get(bookId) {...},
    correct(bookId, patch) {...},    // user edits stored in user_overrides_json
    history(bookId) {...},
    // ... feature-specific methods
  };
}
module.exports = { createScannerService };
```

Rules:
- Long work goes through `jobs` (background, cancellable, resumable, idempotent).
- Pure functions (parsers, rankers, heuristics) exported separately for testing.
- Every inferred fact carries `confidence` (0..1) and an evidence record.
- Never overwrite `user_overrides_json` or `original_metadata_json`.
- Distinguish `extracted` facts from `interpreted` facts in every profile.
- All returned objects are JSON-serializable (no Buffers; base64 or file paths).
- Do not attempt to register IPC channels: the integration agent does that.

## 5. Renderer feature module contract

Each UI agent owns `renderer/bookintel/<feature>.js` (+ optional `.css`). The
kernel shell provides `window.BookIntel`:

```js
window.BookIntel.registerPanel({
  id: 'scanner', title: 'Book Scanner', order: 1, icon: 'scan',
  render(container, ctx) { ... },        // ctx = { api, books, refresh, toast }
  activate() {}, deactivate() {}
});
window.BookIntel.api          // preload bridge (see below), or null in tests
window.BookIntel.escapeHtml(s)
window.BookIntel.el(tag, attrs, children)
window.BookIntel.formatPct(n)
```

A panel renders into a container element. Use `ctx.api` for data. Never reach into
other panels' DOM. Prefix ALL CSS classes with `bi-` and scope them under
`.bookintel`. Support dark/light through CSS variables already in
`renderer/tokens.css`. Keyboard accessible, ARIA labels, no inline styles except
dynamic values (widths for charts). Test files may stub `window.BookIntel`.

## 6. IPC surface (integration agent only)

Channels are listed in `contracts.js CH`. Handler signature:
`ipcMain.handle(C.CH.X, async (event, ...args) => envelope)`.
The integration agent registers every channel in `main/bookintel/ipc.js` via
`registerBookIntelIpc({ ipcMain, store, jobs, services, broadcast })` and adds one
call in `main/ipc.js`. Preload exposes `window.flipbook.bookIntel` as a flat map
of invoke functions. Renderer calls `window.flipbook.bookIntel.<method>(...)`.

## 7. Test contract

Tests use Node's built-in runner via Electron:
`ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/<file>.test.js`.
Each test creates a temp dir, opens `new Database(':memory:')`, creates the kernel
schema via `ensureBookIntelSchema(db)`, then tests the module's pure functions and
store/service behaviour with fixtures generated in the test (never real user
files). Every agent that writes tests must also register a `npm run test:*` script
ONLY if the integration agent has been told the exact name — otherwise write the
test file and report the command in your output. Do not edit package.json.

## 8. Output format (required in every agent's final message)

```
## Task Contract Output: [batch4-<id>] - <name>
- Assigned Agent: <name>
- Status: PASS | FAIL | BLOCKED | INCOMPLETE
- Summary: 2-3 sentences.
### Evidence
- Files created (exact paths):
- Key functions / exports:
- Verification command + result:
- Citations: path:line
### Boundaries
- Modified only: [paths]
- Confirmed no shared/out-of-boundary files touched.
```

Honesty rule: report FAIL/BLOCKED honestly if you could not complete something.
Never claim a file was created or a test passed when it was not.
