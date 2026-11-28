# Batch 4 — Consolidated Learnings

Decisions and discoveries worth carrying into later batches. Claims are grounded
in files that exist in this working tree; anything unverified is marked as such.

## Locked decisions

1. **One kernel, ten services, ten panels.** `main/bookintel/{contracts,schema,
   store,jobs,text,index}.js` provide shared vocabulary, additive schema, the DB
   handle, a persistent job queue and a safe PDF text extractor. Each feature is
   a `create<Name>Service` factory registered via `kernel.registerService`. IPC
   is wired once in `main/bookintel/ipc.js`; no feature registers its own channel.
2. **Additive-only schema.** Every `bi_*` table is `CREATE TABLE IF NOT EXISTS`;
   no existing table is altered or dropped, no `books` row is written. A failure
   in one extractor is caught at construction time so the app still opens.
3. **Local-first by default.** Analytics events stay in `bi_reading_events`; no
   upload path exists. `analytics.enabled` and `privacy.localOnly` settings gate
   behaviour; telemetry redacts paths/emails/tokens.
4. **No new runtime dependencies.** BM25, concept expansion, LaTeX→MathML and
   table parsing are implemented in-file; OCR/embeddings/vision/resolvers are
   optional injected adapters, never hard imports.
5. **Disjoint ownership prevents merge collisions.** Each of the 44 swarm agents
   was assigned an exact file whitelist; shared files (`main/ipc.js`, `preload.js`,
   `renderer/index.html`, `renderer/app.js`) were owned by the integration agent
   only.

## Discovered repo facts (reusable)

- `better-sqlite3` in this checkout is built against Electron's ABI
  (`NODE_MODULE_VERSION 125`). Plain `node` v26 (ABI 147) fails with
  `ERR_DLOPEN_FAILED`. **Use `ELECTRON_RUN_AS_NODE=1
  ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ...` for any
  test that opens the database.** This is the single most important gotcha.
- The app's store exposes the shared DB through `store.getDb()` (`main/store.js`);
  new subsystems should reuse that handle, never open a second connection.
- `renderer/index.html` is a classic script-tag app (no bundler). Panels must be
  loaded **before** `app.js` so they are registered when a view mounts.
- Existing surfaces that must be reused, not duplicated: universal search
  (`main/search/`), knowledge graph (`renderer/graph/`), Research Lab citation
  network (`renderer/research-lab/lab-graph.js`), Batch 3 Formula Explorer
  (`main/learn/batch3/formula.js`), reading analytics (`main/reading/`), Learn
  (`main/learn/`).
- FTS5 is available in the installed SQLite build; `bi_passages_fts` is created
  in a try/catch with a LIKE fallback in `queries.js`.
- pdf.js must be loaded with `isEvalSupported:false`, `disableFontFace:true` and
  worker fetch off for untrusted PDFs (`text.js:44`).
- Telemetry redacts token-like strings ≥24 chars containing digits — test
  fixtures that look like API keys get `[redacted]`. Use short markers in tests.

## Capability gaps (honest)

- No GROBID-grade reference parsing; citations are cue-based and unverified by
  default.
- No dense-vector semantic search; retrieval is BM25 + concept rings.
- No true vision-model figure understanding; extraction is caption/text cue +
  optional OCR.
- Equation MathML covers common constructs (scripts, fractions, roots); complex
  LaTeX remains as plain text + LaTeX with low confidence.
- Metadata lookups are opt-in network calls; offline operation degrades to
  embedded + filename + text evidence.

## Integration pitfalls to avoid

- Do not register `ipcMain.handle` from a feature module — duplicate channel
  registration throws. All channels are registered in one place.
- Do not return Buffers or raw DB rows over IPC; shape to JSON with navigation
  objects `{ bookId, page, nodeId }`.
- Do not treat a large heading as a chapter without a second signal; scanned
  books must yield an empty tree, not invented chapters.
- Do not overwrite `original_metadata_json` or `user_overrides_json` during a
  rescan.
- Do not animate with layout properties; the shell uses transform/opacity only
  and honours `prefers-reduced-motion`.

## Verification checklist that worked

- `tools/bookintel-check.js` (run under Electron-as-node): 68 checks across
  module exports, schema columns, contract maps and panel registration.
- `test/bookintel-performance.test.js`: 8 tests (idempotency, concurrency cap,
  pause/resume/cancel, retries, restart recovery, bounded search, telemetry cap,
  disabled analytics).
- `test/pageturn-contract.test.js`: 16/16 pass (page-turn settings unchanged).
- `test/leon-vasari-effects.test.js`: 5/5 pass (archival invariants intact).
