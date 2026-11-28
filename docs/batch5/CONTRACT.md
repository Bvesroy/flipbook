# Flipbook Batch 5 — Binding Interface Contract (v1.0)

This document is the single source of truth for every agent working on Batch 5
(features 41–50). Read it in full before writing code. Every module must be built
against this contract so 46 concurrent agents can merge without collisions.

## 0. Absolute invariants

1. **Additive only.** Never delete, rename, simplify, or rewrite existing code.
   No agent may edit any file that existed before Batch 5 except the four seam
   files listed in §1.4 (which ONLY the coordinator edits).
2. **Page-turn is sacred.** `renderer/tabs/document-pane.js`,
   `renderer/paper/**`, `renderer/open-effect.js`,
   `renderer/leon-vasari-effects.css/js` and `renderer/panelui*.js/css` must not
   be modified by any agent. New UI must not restyle their selectors.
3. **No destructive git operations.** No `git checkout`, `reset`, `revert`,
   `clean`, stash, or branch switching. The working tree contains all of
   batches 1–4 as uncommitted work and must be preserved byte-for-byte.
4. **Never fabricate.** Mark uncertain behaviour explicitly; do not claim tests
   ran that did not run.
5. **License discipline.** No new runtime dependency without an MIT/Apache-2.0/
   BSD license and an entry in `docs/batch5/dependencies.md`. Prefer stdlib and
   existing deps (`pdfjs-dist`, `zod`, `better-sqlite3`, `canvas`, `pdf-lib`).

## 1. Ownership matrix (disjoint — write ONLY inside your assigned paths)

### 1.1 Ten feature groups × four roles

For feature key `F` in the table below, the four agents own exactly:

| Role | Exclusive write path | Responsibility |
|------|----------------------|----------------|
| core | `main/batch5/F/**` | Pure model + store + service + IPC handlers (Node, CommonJS) |
| ui   | `renderer/batch5/F/**` | Renderer module(s) + CSS (browser IIFE, no build step) |
| test | `test/batch5/F/**` | `node:test` unit/integration tests for the feature |
| docs | `docs/batch5/F/**` | Feature manual, data dictionary, acceptance matrix |

Feature keys:

| F | Feature | Key |
|---|---------|-----|
| 41 | Unlimited multi-PDF tab workspace | `workspace-tabs` |
| 42 | Advanced split-screen reading | `split-view` |
| 43 | Professional drawing & annotation studio | `drawing-studio` |
| 44 | Advanced sticky notes & research comments | `sticky-notes` |
| 45 | Intelligent text selection toolbar | `selection-toolbar` |
| 46 | Cross-document highlight/annotation linking | `cross-links` |
| 47 | Source-grounded AI reading assistant | `ai-assistant` |
| 48 | Advanced bookmarks & navigation | `bookmarks` |
| 49 | Handwriting & typography tools | `handwriting` |
| 50 | Research reading trails | `reading-trails` |

### 1.2 Cross-cutting agents

| Agent | Exclusive write path |
|-------|----------------------|
| integration / orchestrator | `main/batch5/index.js`, `renderer/batch5/bootstrap.js`, `docs/batch5/INTEGRATION.md` |
| security-hardener | `reports/batch5/security.md` |
| performance-optimizer | `reports/batch5/performance.md` |
| quality-gate | `reports/batch5/quality-gate.md` |
| researcher | `docs/batch5/research/**` |
| fuzz-tester | `test/batch5/fuzz/**` |

### 1.3 Coordinator-owned (do NOT edit)

`preload.js`, `main/ipc.js`, `renderer/index.html`, `renderer/app.js`,
`package.json`, `main/batch5/contract.js`, `renderer/batch5/contract.js`,
`docs/batch5/CONTRACT.md`, `docs/batch5/dependencies.md`, `CHANGELOG.md`.

### 1.4 No shared files

Two agents must never write the same file. If you need a symbol from another
feature, call it through the public contracts in §2–§5; do not edit its files.

## 2. Main-process contract (Node / CommonJS)

Every feature core module is `main/batch5/F/index.js` and exports exactly:

```js
module.exports = {
  name: 'workspace-tabs',      // feature key
  version: 1,
  migrate(db) { /* idempotent CREATE TABLE IF NOT EXISTS only */ },
  createService(ctx) { return service; },       // ctx = { db, app, settings, ai, log }
  registerIpc({ ipcMain, service, broadcast }) { /* ipcMain.handle(...) */ }
};
```

Rules:

- `migrate(db)` receives the existing better-sqlite3 handle (`store._db`). It
  MUST be idempotent and MUST NOT `ALTER` any pre-existing table. New tables are
  prefixed `b5_` and namespaced with the feature key, e.g. `b5_tabs`,
  `b5_tab_group`, `b5_split_layout`, `b5_drawing`, `b5_note`, `b5_selection`,
  `b5_link`, `b5_citation`, `b5_bookmark`, `b5_handwriting`, `b5_trail`.
- Every new table has `id INTEGER PRIMARY KEY AUTOINCREMENT`, `created_at TEXT
  NOT NULL DEFAULT (datetime('now'))`, `updated_at TEXT`, and, where it points
  at an existing record, `book_id INTEGER REFERENCES books(id) ON DELETE SET
  NULL`. Store complex values as TEXT JSON with a documented schema.
- `createService(ctx)` returns a plain object of methods. No globals. No I/O at
  require time. All methods are synchronous unless they genuinely await (OCR,
  AI) — then they return a Promise and support `{ signal }` cancellation.
- `registerIpc` registers channels with the prefix `batch5:<feature>:` and
  nothing else. Example: `batch5:workspace-tabs:list`,
  `batch5:drawing-studio:upsert`. Return plain values (not `{ok}` envelopes)
  unless the operation is expected to fail benignly; throw on invalid input.
- Never call `ipcMain.handle` for a channel already registered elsewhere.
- `main/batch5/contract.js` (coordinator-owned) exports shared helpers you MAY
  require: `ok`, `fail`, `asId`, `asString`, `asJson`, `clamp`, `uid`, `now`,
  `parsePageRef`, `FEATURES`. Do not duplicate them; do not edit that file.

## 3. Renderer contract (browser IIFE, no bundler)

Each feature UI module is a self-contained IIFE in `renderer/batch5/F/`:

```js
(() => {
  'use strict';
  const api = {
    name: 'workspace-tabs',
    init(ctx) { /* mount listeners; ctx = { bridge, host, on } */ },
    destroy() { /* remove listeners and DOM you created */ }
  };
  window.Batch5 = window.Batch5 || {};
  window.Batch5['workspace-tabs'] = api;
})();
```

Rules:

- `init(ctx)` must be safe to call twice (idempotent) and must never throw if
  the reader is closed. `ctx.bridge` is `window.batch5` (see §4).
- All DOM you create must be scoped: root element `data-b5="F"`, CSS class
  prefix `b5-`, and stylesheet `renderer/batch5/F/F.css`. No global element ID
  collisions. Never use `document.write`, `innerHTML` with untrusted text
  (escape it), or `eval`.
- Never attach listeners to `window`, `document`, or shared app globals without
  removing them in `destroy()`. Prefer delegation from your own root element.
- Do not call `window.flipbook` methods directly except through `ctx.bridge`;
  read-only use of existing globals (`window.Reader`, `window.TabManager`) is
  allowed but must be feature-detected and never mutated.
- `renderer/batch5/contract.js` (coordinator-owned) exposes `window.Batch5Util`
  with `el`, `esc`, `on`, `off`, `debounce`, `throttle`, `escapeHtml`, `clamp`,
  `uid`, `deepClone`. Use it; do not edit it.

## 4. IPC bridge contract (coordinator edits `preload.js` once)

Exposed as `window.batch5`:

```js
batch5: {
  call: (op, payload) => ipcRenderer.invoke('batch5:call', op, payload || {}),
  onEvent: (handler) => /* subscribe to 'batch5:event' */,
  ready: () => ipcRenderer.invoke('batch5:ready')
}
```

`op` is the full channel string, e.g. `'batch5:workspace-tabs:list'`. The main
registry (`main/batch5/index.js`) validates `op` against a whitelist built from
the registered feature modules; unknown ops reject with `Unknown batch5 op`.

Renderer modules must treat every `call` as potentially rejected (app closing,
modal error) and degrade quietly with an in-memory fallback where sensible.

## 5. Data-sharing contract between features

Features communicate only through documented op names — never by importing
each other's modules.

| Need | Op |
|------|----|
| Active tabs | `batch5:workspace-tabs:list` |
| Open/focus a document at a location | `batch5:workspace-tabs:openAt` with `{ bookId, page, quote, pane }` |
| Split layout state | `batch5:split-view:state` / `:setLayout` |
| Drawing annotation CRUD | `batch5:drawing-studio:list` / `:upsert` / `:remove` |
| Sticky note CRUD | `batch5:sticky-notes:list` / `:upsert` / `:remove` |
| Selection capture | `batch5:selection-toolbar:capture` / `:list` |
| Cross-link suggestion/accept | `batch5:cross-links:suggest` / `:link` / `:neighbors` |
| AI answer with citations | `batch5:ai-assistant:ask` with `{ scope, question, mode, selectionRef }` |
| Bookmark CRUD | `batch5:bookmarks:list` / `:upsert` / `:navigate` |
| Handwriting item CRUD | `batch5:handwriting:list` / `:upsert` |
| Trail CRUD | `batch5:reading-trails:list` / `:upsert` / `:graph` |

Location references are plain objects:
`{ bookId, page, chapter, section, quote, rect: {x,y,w,h}, note }`. Page
coordinates are **normalized 0..1 relative to the original PDF page** so they
survive zoom and resize. Never store pixel coordinates from the current zoom.

## 6. Source-grounding rule (feature 47 and any AI output)

- Every factual answer carries `citations: [{ documentId, title, page, chapter,
  section, quote, confidence, source: 'book' | 'inference' }]`.
- `source: 'inference'` items are labelled "Inference — not a book quotation".
  AI text is never rendered inside a blockquote and never attributed as a
  quotation unless it is a verbatim stored `quote` from a citation.
- `batch5:ai-assistant:ask` must delegate to the existing RAG / Research Lab
  service when available (`ctx.ai`), never create an isolated LLM client.
- Low-confidence OCR text (`confidence < 0.7`) must not silently become a
  quote; return `needsReview: true`.

## 7. Testing contract

- Tests use Node's built-in `node:test` + `node:assert/strict` and run with
  `node --test test/batch5/<F>/*.test.js`. Do not require Electron.
- Pure logic must be in CommonJS modules loadable by Node. Keep DOM code behind
  a thin pure core so tests can exercise it.
- Every feature test module MUST include at least: (a) happy path, (b) invalid
  input rejection, (c) idempotency / persistence round-trip, (d) a
  preservation assertion that the module does not mutate pre-existing exports.
- Use a temp SQLite DB (`:memory:` or `os.tmpdir()`), never the user's real DB.

## 8. Evidence every agent must return

A short report containing: files created (exact paths), public API/op names,
key design decisions, tests executed with verbatim results, and any limitation
or uncertainty. Cite `path:line` for the important logic. Do NOT write your
report into another agent's directory.

## 9. Feature acceptance criteria (condensed)

- **41 workspace-tabs**: unlimited tabs; rename, color, group, pin, drag-reorder,
  restore after restart, unsaved indicator, recent switching, close one/group/all,
  unsaved-change guard, lazy loading + suspend. Extend, do not replace,
  `renderer/tabs/tab-model.js`.
- **42 split-view**: horizontal/vertical, adjustable ratio, independent +
  synchronized scroll, linked pages, drag tab into pane, layout restore,
  extensible to N panes. Must not affect single-pane page-turn.
- **43 drawing-studio**: pen/pencil/highlighter/eraser/arrow/line/circle/
  ellipse/rect/freehand/polygon/text/sticky/measure; width/color/opacity;
  undo/redo; move/resize/rotate/delete; multi-select; group/ungroup; copy/paste;
  lock; layer visibility; mouse/trackpad/stylus/touch; vector storage in
  normalized page coordinates.
- **44 sticky-notes**: pastel colors, drag/resize, rich text, checklists, tags,
  categories, hide/show, minimize, search, passage/concept/book links, convert
  to journal, three visual classes (private/research/AI); AI never overwrites user text.
- **45 selection-toolbar**: highlight/underline/strikethrough/note/copy/
  library-search/related concepts/similar explanations/explain/questions/
  notebook/course/flashcard/references; preserve exact passage + source;
  OCR confidence guard.
- **46 cross-links**: link highlights/notes across books, related-passage
  detection with evidence + user confirmation, concept views, graph view, links
  to research questions/course modules, direct navigation; never auto-merge
  unrelated highlights.
- **47 ai-assistant**: scope = selection/page/chapter/book/books/library;
  10 modes; citations with clickable navigation; reuse RAG/Research Lab; no
  fabricated quotations.
- **48 bookmarks**: named/colored/folders/tags/notes/search/recent/history/
  restore-last-position/chapter/equation/figure/reference; organize by subject/
  course/project/topic; cross-document navigation.
- **49 handwriting**: 5–10 open-licensed fonts (use system font stacks or the
  repo's existing `renderer/annotate/handwriting-fonts.js` catalog — do NOT
  bundle unlicensed font files); clear/messy, size/color, rotate/drag/resize,
  transparent, text boxes/margin notes/callouts/labels; overlay only.
- **50 reading-trails**: manual + question-generated trails, multi-book,
  chapters/pages, notes/complete/reorder, save as learning path, convert to
  course, export/share, interactive graph, branching (DAG not just list),
  integrate knowledge graph/learn/research lab/book intelligence/analytics.

Build for the operator's specification. Do not soften, stub, or mock a feature
and call it complete. If something genuinely cannot be done in scope, say so
explicitly in your report with the precise limitation.
