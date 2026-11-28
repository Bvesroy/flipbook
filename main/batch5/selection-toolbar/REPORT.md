# Batch 5 / Feature 45 — Selection Toolbar backend (CORE)

## Files created (all under `main/batch5/selection-toolbar/`)

| File | Purpose |
|------|---------|
| `model.js` | Pure `capture(input)`; verbatim quote, source-ref normalization, OCR confidence guard |
| `store.js` | Injected-db CRUD + `migrate(db)` for `b5_selection` and `b5_selection_action` |
| `service.js` | `createService(ctx)`: capture/list/get/remove, search, concepts, similar explanations, 14-action registry + apply |
| `ipc.js` | `registerIpc` for the nine `batch5:selection-toolbar:*` channels |
| `index.js` | Exact CONTRACT §2 export shape |
| `selection.test.js` | 8 `node:test` cases |
| `REPORT.md` | This report |

No files outside this directory were touched. No pre-existing module was modified.

## Public API / ops

- `index.js` exports `{ name:'selection-toolbar', version:1, migrate, createService, registerIpc }`.
- `migrate(db)` — idempotent `CREATE TABLE IF NOT EXISTS`:
  - `b5_selection(id TEXT PRIMARY KEY, book_id INTEGER, page INTEGER, chapter TEXT, section TEXT, quote TEXT NOT NULL, rect_json TEXT, method TEXT, confidence REAL, needs_review INTEGER, exact_quote INTEGER, source_json TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))` + index `(book_id, page)`.
  - `b5_selection_action(id INTEGER PRIMARY KEY AUTOINCREMENT, selection_id ... ON DELETE CASCADE, action, payload_json, result_json, created_at)` + index `(selection_id)`.
- `createService(ctx)` methods: `capture(input,{signal})`, `list(filters)`, `get(id)`, `remove(id)`, `searchLibrary(quote,{limit,filters,signal})`, `relatedConcepts(id,{limit,signal})`, `similarExplanations(id,{limit,signal})`, `actionRegistry()`, `applyAction(id,action,payload,{signal})`, `listActions(id)`.
- IPC ops: `batch5:selection-toolbar:{capture,list,get,search,related,similar,actions,apply,remove}`. Mutations broadcast `...:captured` / `...:removed`.
- Action registry (14): highlight, underline, strikethrough, note, copy, searchLibrary, relatedConcepts, similarExplanations, explain, questions, notebook, course, flashcard, references.
- Every long-running op accepts `{ signal }` and aborts with code `ECANCELLED`.

## Key design decisions

- Quote is validated manually (non-empty, <=20000 chars) and preserved exactly — `contract.asString()` collapses whitespace and would destroy newlines. All other source fields go through `contract.parsePageRef()` so rects stay normalized 0..1 on the original page.
- OCR guard: `confidence < 0.7`, missing, or non-finite ⇒ `needsReview: true` and `exactQuote: false`; native text and OCR >= 0.7 are exact. Out-of-range finite values (outside 0..1) are rejected as `EINVAL`.
- All external capability (search, concepts, AI, annotation/notebook/course) is feature-detected on `ctx` and called with envelope tolerance (`{ok,data}` or raw). No AI/OCR/search client is constructed. Unavailable services return `{ok:false,reason:'service unavailable'}`.
- Every `applyAction` call is recorded in `b5_selection_action` before its result is returned; local `copy`/`references` need no external service.

## Tests — verbatim result

Command (run verbatim from repo root):

```
node --test main/batch5/selection-toolbar/*.test.js
```

Output:

```
✔ exact quote round-trip preserves unicode, newlines and tabs (7.449375ms)
✔ OCR confidence guard: 0.69 needs review, 0.7 accepted, missing flagged (0.398708ms)
✔ source ref rect normalization clamps to the original page (0.077875ms)
✔ action registry has exactly the 14 documented actions (4.455083ms)
✔ invalid quotes are rejected (0.214708ms)
✔ persistence round-trip, filters, removal and action recording (4.343791ms)
✔ ctx delegation: search envelope, related concepts and similar explanations (4.2155ms)
✔ module exports are not mutated and the IPC surface is namespaced (0.147917ms)
ℹ tests 8
ℹ suites 0
ℹ pass 8
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 117.3095
```

## Limitations / uncertainties

- The repo's `better-sqlite3` native binary is compiled for Electron's Node ABI (`NODE_MODULE_VERSION 125`) and cannot load under the plain Node used by `node --test` (requires 147). Tests prefer `better-sqlite3` and fall back to Node's built-in `node:sqlite` `DatabaseSync`; both expose the `exec`/`prepare`/`run`/`get`/`all` surface the store uses. In the running app the injected Electron db is used normally.
- `ctx` is coordinator-composed and no batch5 integration module exists yet. Capability names are resolved defensively (`search`/`searchService`/`searchEngine`, `knowledge`/`concepts`, `ai`/`assistant`, etc.); if the coordinator wires different names, the corresponding ops honestly report `service unavailable` rather than fabricating data.
- `relatedConcepts` uses the ctx concept service with a local dependency-free tokenizer for input terms; it does not embed a model. `similarExplanations` is library phrase search with same-book hits removed — it is not a semantic embedding comparison.
- The renderer/UI, preload bridge, IPC registration in shared files and feature docs belong to other agents per the ownership matrix and were not touched.
