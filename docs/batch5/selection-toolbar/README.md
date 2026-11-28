# Selection Toolbar (Batch 5 — Feature 45)

A contextual toolbar that appears when a reader selects text in a PDF. It applies
text marks, captures the exact passage with its source, and routes research
actions to subsystems Flipbook already has. It does not create a second reader,
a second clipboard, or a second AI client.

**Status at authoring time:** feature 45's `main/`, `renderer/` and `test/`
modules are being built in parallel and did not exist when this manual was
written. This document is contract-backed, not a description of shipped code.
Every claim is tagged:

| Tag | Meaning |
| --- | --- |
| **[C]** | Stated by the binding contract — `docs/batch5/CONTRACT.md` (cited as `§n:line`). |
| **[E]** | Matches a subsystem verified in the current tree (cited as `file:line`). |
| **[P]** | Design intent / proposed default — **not locked by the contract**. Verify against the landed module before relying on it. |

The contract is the single source of truth. Where this manual and a task brief
disagree, the contract wins.

---

## 1. What the toolbar is, and what it is not

- It is **additive**. It writes only inside `main/batch5/selection-toolbar/`,
  `renderer/batch5/selection-toolbar/`, `test/batch5/selection-toolbar/` and this
  docs directory. **[C §0.1, §1.1]**
- It **never modifies** `renderer/tabs/document-pane.js`, `renderer/paper/**`,
  `renderer/open-effect.js`, `renderer/leon-vasari-effects.css/js` or
  `renderer/panelui*.js/css`, and never restyles their selectors. **[C §0.2]**
- It does **not** implement its own LLM, search engine, highlight renderer,
  flashcard scheduler or clipboard. Each action delegates (§3).
- It captures a selection into the `b5_selection` table via
  `batch5:selection-toolbar:capture`, and reads it back via
  `batch5:selection-toolbar:list`. **[C §5:177]**
- Selection must not break page turning. The existing text layer is
  `pointer-events: none` while selection UI is closed precisely so a drag still
  flips pages; the toolbar must preserve that behaviour. **[E `renderer/ai-text.js:8-19`]**

### Surface

A small menu anchored to the selection, scoped to a root element
`data-b5="selection-toolbar"`, CSS prefix `b5-`, stylesheet
`renderer/batch5/selection-toolbar/selection-toolbar.css`. **[C §3:133-136]**
The module registers as `window.Batch5['selection-toolbar']` with `init(ctx)`
(idempotent) and `destroy()` (removes its own listeners and DOM). **[C §3]**

---

## 2. Action catalog

Fourteen actions are named by the acceptance criterion. **[C §9:236-237]**
For each: what it does, where it delegates, and how firm that delegation is.

| # | Action | What it does | Delegates to | Status |
|---|--------|-------------|--------------|--------|
| 1 | **Highlight** | Marks the selected glyph boxes as a persistent highlighter pass, keeping the exact passage and source. | Existing highlight model + sidecar (`renderer/highlight/model.js`, `main/highlights.js`); capture recorded through `batch5:selection-toolbar:capture`. **[E]** **[C §5:177]** | Mark style exists; batch5 op names beyond `capture`/`list` are **[P]**. |
| 2 | **Underline** | Same as Highlight with style `underline` (line mark, not fill). | Existing style preset `underline` in `renderer/highlight/model.js:30-36` (`STYLES`). **[E]** | **[E]** style; wiring **[P]**. |
| 3 | **Strikethrough** | Same with style `strikethrough`. | Existing style preset `strikethrough` in `renderer/highlight/model.js:30-36`. **[E]** | **[E]** style; wiring **[P]**. |
| 4 | **Note** | Creates a research comment attached to the passage, never overwriting existing note text. | Sticky-note CRUD `batch5:sticky-notes:upsert` (§5 sticky-note CRUD). **[C §5:176]** Payload shape **[P]**. | op **[C]**; payload **[P]**. |
| 5 | **Copy** | Copies the exact selected passage to the system clipboard. | Renderer-only clipboard write; no main-process op and no data store. **[P]** — no op exists in §5. | **[P]** |
| 6 | **Library search** | Searches the user's own library for the passage / key terms. | Existing discovery/unified search + paper library (`main/discovery/**`, `renderer/paper-library.js`), read-only feature detection of existing globals. **[E]** **[C §3:140-141]** | subsystem **[E]**; op **[P]**. |
| 7 | **Related concepts** | Shows concepts linked to the passage. | Existing knowledge graph (`main/knowledge/**`, `renderer/knowledge/knowledge-graph.js`) plus `batch5:cross-links:suggest`. **[E]** **[C §5:178]** | subsystem **[E]**; op **[C]**; exact payload **[P]**. |
| 8 | **Similar explanations** | Finds other passages explaining the same idea. | Cross-link suggestions `batch5:cross-links:suggest` / `:neighbors`; no auto-merge (§9 feature 46). **[C §5:178, §9:242-243]** | op **[C]**; behaviour **[P]**. |
| 9 | **Explain** | Asks the AI assistant to explain the passage, scoped to the selection. | `batch5:ai-assistant:ask` with `{ scope: 'selection', question, mode, selectionRef }`. **[C §5:179, §9:244-245]** | op **[C]**; `mode` values **[P]**. |
| 10 | **Questions** | Generates study questions about the passage. | `batch5:ai-assistant:ask` (question mode) with `selectionRef`. **[C §5:179]** | op **[C]**; mode **[P]**. |
| 11 | **Notebook** | Sends the passage to a research-lab notebook. | Existing notebook (`main/research-lab/notebook.js`); no batch5 op defined. **[E]** **[P]** for wiring. | subsystem **[E]**; op **[P]**. |
| 12 | **Course** | Adds the passage to a course / learning path. | Existing Learn course builder (`main/learn/batch3/course-builder.js`) and/or `batch5:reading-trails:upsert`. **[E]** **[C §5:182]** | subsystem **[E]**; op **[C]**; routing **[P]**. |
| 13 | **Flashcard** | Creates a recall card from the passage. | Existing spaced-recall module (`main/learn/batch3/recall.js`); no batch5 op defined. **[E]** **[P]** for wiring. | subsystem **[E]**; op **[P]**. |
| 14 | **References** | Lists citations / references grounded in the passage. | Existing citation machinery (`main/ai/citations.js`, `main/research/citations.js`) and feature-47 citations (§6). **[E]** **[C §6:191-195]** | subsystem **[E]**; op **[P]**. |

Notes on delegation discipline:

- Every `call` through `ctx.bridge` is potentially rejected (app closing, modal
  error) and must degrade quietly with an in-memory fallback where sensible.
  **[C §4:162-163]**
- Renderer must not call `window.flipbook` methods directly except through the
  bridge; read-only use of `window.Reader` / `window.TabManager` is allowed but
  feature-detected, never mutated. **[C §3:139-141]**
- Opening a document at a captured location uses `batch5:workspace-tabs:openAt`
  with `{ bookId, page, quote, pane }`. **[C §5:173]**
- AI text is never rendered inside a blockquote and never attributed as a
  quotation unless it is a verbatim stored `quote` from a citation. **[C §6:194-195]**

---

## 3. Exact-passage and source preservation

These rules are the core of the feature. They apply to capture and to every
action in §2.

1. **Store the passage verbatim.** The `quote` field is the exact selected text,
   not a paraphrase, not a summary, not model output. `parsePageRef` keeps
   `quote` as a string sliced to 20 000 chars and preserves `chapter`, `section`
   and `note`. **[C §2:86-88, §5:184-187]` [E `main/batch5/contract.js:86-88`]**
2. **Keep the source with it.** Every captured passage carries `bookId`, `page`,
   `chapter`, `section`, `rect` and `note`; the source object is
   `{ bookId, page, chapter, section, quote, rect: {x,y,w,h}, note }`. **[C §5:184-187]**
3. **Coordinates are normalized 0..1 on the ORIGINAL PDF page** so they survive
   zoom and resize. Never store pixel coordinates from the current zoom.
   **[C §5:185-187]** `parsePageRef` clamps `x/y/w/h` to `[0,1]` and caps
   `w ≤ 1-x`, `h ≤ 1-y`. **[E `main/batch5/contract.js:90-101`]**
4. **A mark is not the PDF.** Existing highlights live beside CAP annotations in
   the app data directory, never inside the book; the original PDF is opened
   read-only. **[E `main/highlights.js:3-6`]** Feature 45 must not write into the
   source PDF.
5. **The passage is self-describing.** The existing highlight model attaches an
   `ai` payload with `documentId`, `page`, `start`, `end`, `quote`,
   `contextBefore`, `contextAfter` so a downstream action never has to re-open
   or re-derive the passage. **[E `renderer/highlight/model.js:168-177`]**
6. **No duplicated marks for one passage.** Selection identity in the existing
   model is `(page, char range)`; an overlapping selection repaints rather than
   adding a second mark. **[E `renderer/highlight/model.js:233-235`]**
7. **No fabricated page references.** Page numbers travel only through evidence
   objects; a model-written `[p. 42]` is stripped and a citation to an
   unretrieved source is dropped and counted. **[E `main/ai/citations.js:3-17`]**

---

## 4. OCR confidence policy and the "never silently select unrelated text" rule

### OCR confidence

- Low-confidence OCR text — `confidence < 0.7` — **must not silently become a
  quote**; such a capture returns `needsReview: true`. **[C §6:198-199]**
- The existing OCR adapter exposes a numeric `confidence` (`result.conf`) on
  each recognized page and an honest `available: false` when no engine is
  present. **[E `main/ai/ocr.js:83-93, 48-59`]** Tesseract words below
  `minConfidence: 30` are filtered at the TSV stage. **[E `main/ai/ocr.js:21-22`]**
- Policy for feature 45: treat `confidence` as the page/word-level value from
  that adapter. At `>= 0.7` a passage may be captured as a quote. Below `0.7`,
  store the passage but flag `needsReview: true`, keep it out of citations, and
  require explicit reader confirmation before it is used as an exact quote by
  any action in §2. **[C §6:199]** (The confirmation step is **[P]** — the
  contract mandates the flag, not a specific UI.)
- Rendered text from the PDF text layer is not OCR and is not subject to the OCR
  threshold; it already has exact glyph geometry. **[E `renderer/ai-text.js:5-13`]**

### Never silently select unrelated text

- A selection must be the exact text the reader highlighted, with its own
  source. Degrading to "nearby text", the whole page, or another book is a
  violation, not a fallback. **[C §5:184-187, §6:194-195]**
- Overlap resolution must repaint the same passage, never merge or substitute a
  different one. **[E `renderer/highlight/model.js:233-235`]** Cross-link
  suggestions must never auto-merge unrelated highlights. **[C §9:242-243]**
- If a passage cannot be established exactly — no text layer, OCR below
  threshold, ambiguous source — the toolbar must say so and expose the
  `needsReview` path, not pick a plausible passage. An ungrounded answer is
  worse than an honest miss. **[E `main/ai/citations.js:17-18`]**

---

## 5. `b5_selection` data dictionary

The table name `b5_selection` is named in the contract. **[C §2:94]** Base
columns are **mandatory** for every new `b5_` table; feature columns are the
documented shape for this feature. The exact final column set is owned by the
core agent and was not on disk at authoring time — treat feature columns as
**[P]** until the module lands.

| Column | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | **[C §2:96]** | Local record id. |
| `created_at` | `TEXT NOT NULL DEFAULT (datetime('now'))` | **[C §2:97]** | Creation timestamp. |
| `updated_at` | `TEXT` | **[C §2:97]** | Last update timestamp. |
| `book_id` | `INTEGER REFERENCES books(id) ON DELETE SET NULL` | **[C §2:98-99]** | Source book; SET NULL preserves the passage if the book is removed. |
| `page` | `INTEGER` | **[P]** | 1-based page in the original PDF. |
| `chapter` | `TEXT` | **[P]** | Chapter label, ≤ 500 chars (matches `parsePageRef`). |
| `section` | `TEXT` | **[P]** | Section label, ≤ 500 chars. |
| `quote` | `TEXT` | **[P]** | Exact selected passage, verbatim, ≤ 20 000 chars. |
| `rect_json` | `TEXT` (JSON, default `'{}'`) | **[P]** | Normalized `{x,y,w,h}` on the original page, clamped 0..1. |
| `note` | `TEXT` | **[P]** | Reader note attached to the passage, ≤ 20 000 chars. |
| `source_kind` | `TEXT` | **[P]** | Provenance of the text: text layer / OCR / inference. Never relabel inference as a book quote. **[C §6:192-195]** |
| `ocr_confidence` | `REAL` | **[P]** | Numeric confidence from the OCR adapter; `NULL` when not OCR. **[E `main/ai/ocr.js:93`]** |
| `needs_review` | `INTEGER` (0/1) | **[P]** | 1 when `ocr_confidence < 0.7` — the passage must not become a silent quote. **[C §6:199]** |
| `action_json` | `TEXT` (JSON, default `'{}'`) | **[P]** | Which toolbar actions were applied and their op results. |
| `citation_json` | `TEXT` (JSON, default `'{}'`) | **[P]** | Citations attached by a References / AI action, §6 shape. |

Storage rules:

- Complex values are TEXT JSON with a documented schema. **[C §2:99]**
- `migrate(db)` is idempotent `CREATE TABLE IF NOT EXISTS` only; it MUST NOT
  `ALTER` any pre-existing table. **[C §2:83, §2:91-92]**
- Reads/writes go through `createService(ctx)` with `ctx = { db, app, settings,
  ai, log }`; no globals, no I/O at require time. **[C §2:84, §2:100]**
- All methods are synchronous unless genuinely awaiting OCR/AI, in which case
  they return a Promise and support `{ signal }` cancellation. **[C §2:100-102]**
- Use a temp SQLite DB (`:memory:` or `os.tmpdir()`) in tests, never the user's
  real DB. **[C §7:210]**

---

## 6. Op reference

Registered channels use the prefix `batch5:selection-toolbar:` and nothing else.
**[C §2:103-104]**

| Op | Direction | Purpose | Status |
| --- | --- | --- | --- |
| `batch5:selection-toolbar:capture` | renderer → main | Capture an exact passage with source + provenance into `b5_selection`. | **[C §5:177]** |
| `batch5:selection-toolbar:list` | renderer → main | List captured passages for the current book/context. | **[C §5:177]** |

Ops consumed from other features (read-only; never re-implemented):

| Op | Used by action | Status |
| --- | --- | --- |
| `batch5:workspace-tabs:openAt` `{bookId,page,quote,pane}` | Navigate to a captured passage. | **[C §5:173]** |
| `batch5:sticky-notes:upsert` | Note. | **[C §5:176]** |
| `batch5:cross-links:suggest` / `:neighbors` | Related concepts, similar explanations. | **[C §5:178]** |
| `batch5:ai-assistant:ask` `{scope,question,mode,selectionRef}` | Explain, questions, references. | **[C §5:179]** |
| `batch5:reading-trails:upsert` | Course. | **[C §5:182]** |
| `batch5:drawing-studio:upsert` | Persistent text marks (if routed through drawing rather than the highlight sidecar). | **[C §5:175]** **[P]** routing |

Bridge shape: `window.batch5.call(op, payload)`, `onEvent(handler)`, `ready()`.
**[C §4:148-156]** Ops are whitelisted from registered feature modules; unknown
ops reject with `Unknown batch5 op`. **[C §4:158-160]**

---

## 7. Keyboard shortcuts

The contract does **not** define keyboard shortcuts for feature 45. The table
below is a **proposed** set for the landed UI module — verify before relying on
it. **[P]** Nothing here may intercept the page-turn gestures or existing
reader shortcuts. **[C §0.2]**

| Context | Proposed key | Action |
| --- | --- | --- |
| Text selected | `H` | Highlight |
| Text selected | `U` | Underline |
| Text selected | `S` | Strikethrough |
| Text selected | `N` | Note |
| Text selected | `Ctrl/Cmd+C` | Copy exact passage |
| Text selected | `E` | Explain |
| Toolbar open | `Esc` | Dismiss toolbar, restore page-turn pointer behaviour |
| Toolbar open | `Tab` / `Shift+Tab` | Move between actions |
| Toolbar open | `Enter` / `Space` | Activate focused action |

Shortcut policy **[P]**: listen on the toolbar root with delegation, not on
`window`/`document` without cleanup; `destroy()` removes every listener.
**[C §3:137-138]** Prefer visible default styling for tooltips showing the
shortcut, and never claim a shortcut that is not wired.

---

## 8. Accessibility notes

- The toolbar is a `role="menu"` with navigable items, matching the existing
  selection menu pattern (`renderer/ai-text.js:152-171`). **[E]** **[P]** for the
  batch5 module itself.
- Create DOM with `Batch5Util.el` and escape all untrusted text; never use
  `document.write`, `innerHTML` with untrusted text, or `eval`. **[C §3:135-136]**
- Keep marks readable: the existing highlight palette caps alpha near 0.55 so
  13px body text keeps a contrast ratio above 7:1. **[E `renderer/highlight/model.js:17-22`]**
- Respect reduced-motion preferences for any toolbar entrance animation; do not
  animate page-turn selectors. **[C §0.2]**
- Source labels, `needsReview` warnings and "Inference — not a book quotation"
  markers must be exposed as text, not colour alone. **[C §6:193]**
- The menu must not steal focus from the reader permanently: dismiss returns
  focus and restores `pointer-events: none` on the text layer so page turning
  still works. **[E `renderer/ai-text.js:8-19`]**

---

## 9. Migration and rollback

- **Migration** is additive: `migrate(db)` creates `b5_selection` with
  `CREATE TABLE IF NOT EXISTS` only, never alters an existing table. **[C §2:83, §2:91-92]**
- **Activation** is a fixed set of one-line registrations in shared files —
  coordinator-owned seams `main/ipc.js`, `preload.js`, `renderer/index.html`
  and/or `main/batch5/index.js`, `renderer/batch5/bootstrap.js`. Feature agents
  do not edit those seams. **[C §1.3, §1.4]**
- **Rollback** = remove those registration lines. The subsystem becomes inert:
  no `ipcMain.handle`, no bridge op, no renderer mount. No schema change and no
  edit to any pre-existing file. **[C §0.1, §2:107]**
- Rollback does **not** purge existing `b5_selection` rows. Captured passages
  are user data; a data deletion would be a destructive change and is out of
  scope. **[C §0.3]**
- Channel names must not collide: a second `ipcMain.handle` on an occupied
  channel throws at runtime, so keep the `batch5:selection-toolbar:` prefix
  exclusive. **[C §2:107]**

---

## 10. Acceptance matrix — CONTRACT §9 feature 45

All rows are **PENDING** at authoring time: the module was not on disk and no
test was run. "Verify by" states the evidence a reviewer should require before
marking PASS.

| # | Requirement (§9:236-239) | Contract backing | Verify by | Status |
| --- | --- | --- | --- | --- |
| A1 | Highlight action | §9:236; §5:177 | Unit test: capture → highlight record with exact quote + source; preservation assertion. | PENDING |
| A2 | Underline action | §9:236; highlight style **[E]** | Unit test: style `underline` record; no PDF write. | PENDING |
| A3 | Strikethrough action | §9:236; highlight style **[E]** | Unit test: style `strikethrough` record; no PDF write. | PENDING |
| A4 | Note action | §9:236; §5:176 | Integration test: `sticky-notes:upsert` call with passage ref; user text not overwritten. | PENDING |
| A5 | Copy action | §9:236 | UI test: clipboard receives verbatim passage. | PENDING |
| A6 | Library search | §9:236; §3:140-141 | Test: delegates to existing search, no isolated client. | PENDING |
| A7 | Related concepts | §9:237; §5:178 | Test: `cross-links:suggest` with source evidence. | PENDING |
| A8 | Similar explanations | §9:237; §5:178 | Test: suggestions, never auto-merge (§9:243). | PENDING |
| A9 | Explain | §9:237; §5:179 | Test: `ai-assistant:ask` scope `selection`, selected `selectionRef`. | PENDING |
| A10 | Questions | §9:237; §5:179 | Test: question mode request with `selectionRef`. | PENDING |
| A11 | Notebook | §9:237 | Test: delegation to existing notebook. | PENDING |
| A12 | Course | §9:237; §5:182 | Test: delegation to course / trail upsert. | PENDING |
| A13 | Flashcard | §9:237 | Test: delegation to spaced-recall module. | PENDING |
| A14 | References | §9:237; §6:191-195 | Test: citations shaped per §6; no fabricated quote. | PENDING |
| A15 | Preserve exact passage + source | §9:238; §5:184-187 | Test: `quote` byte-for-byte equals selection; rect within 0..1; `bookId/page/chapter/section` intact. | PENDING |
| A16 | OCR confidence guard | §9:239; §6:198-199 | Test: `confidence: 0.69` → `needsReview: true`, not a quote; `0.7` → normal capture. | PENDING |
| A17 | Never silently select unrelated text | §5:184-187; §6:194-195; §9:243 | Test: overlap repaints same passage; no fallback to whole page; ambiguous source → needsReview, not substitution. | PENDING |
| A18 | Additive only / no seams edited | §0.1, §1.3 | `git diff --unified=0`: only owned paths + coordinator seams by coordinator. | PENDING |
| A19 | Idempotent migrate / round-trip | §2:83, §7:208-209 | Test: call `migrate` twice on `:memory:` DB; upsert/list round-trip. | PENDING |
| A20 | Preservation of pre-existing exports | §7:209 | Test asserts no mutation of shared contract exports. | PENDING |

---

## 11. Limits, stated plainly

- The 14 action names come from the acceptance criterion; per-action op names
  beyond `capture`/`list` are **not** in the contract and are marked **[P]**.
- Shortcut bindings and the confirmation UI for `needsReview` are proposed, not
  specified. **[P]**
- The `b5_selection` column list beyond the mandatory base columns is a design
  proposal; the core agent owns the landed schema. **[P]**
- No implementation, test run or timing was available at authoring time. Every
  acceptance row is PENDING by design, not a claim of failure.
- Delegation to existing subsystems is by documented op / read-only global;
  feature 45 must not import or edit another feature's files. **[C §1.4, §3:139-141]**
