# Advanced Sticky Notes & Research Comments (Batch 5 · feature 44)

**Status at authoring time: CONTRACT-BACKED / IMPLEMENTATION PENDING.**
This manual is written against the binding [`Batch 5 contract`](../CONTRACT.md).
The feature's `main/batch5/sticky-notes/**`, `renderer/batch5/sticky-notes/**`
and `test/batch5/sticky-notes/**` modules were not present when this document
was authored (parallel swarm). Everything below is either fixed by the contract
or explicitly marked as a design decision of this manual; nothing is presented
as an inspected, working implementation. See [`REPORT.md`](REPORT.md) and the
status legend.

| Tag | Meaning |
| --- | --- |
| **CONTRACT** | Fixed by `docs/batch5/CONTRACT.md` (binding, cited by line). |
| **MANUAL** | Specified here as the target design; not pinned by the contract. Verify against the implementation when it lands. |
| **PENDING** | Capability is required by contract §9 but no implementation existed at authoring time. |

## Contents

1. [Scope and relationship to existing sticky notes](#1-scope-and-relationship-to-existing-sticky-notes)
2. [Note feature reference](#2-note-feature-reference)
3. [The three origin classes and the never-overwrite rule](#3-the-three-origin-classes-and-the-never-overwrite-rule)
4. [Normalized anchoring](#4-normalized-anchoring)
5. [`b5_note` data dictionary](#5-b5_note-data-dictionary)
6. [Op reference](#6-op-reference)
7. [Keyboard and accessibility](#7-keyboard-and-accessibility)
8. [Migration and rollback](#8-migration-and-rollback)
9. [Acceptance matrix — CONTRACT §9 feature 44](#9-acceptance-matrix--contract-9-feature-44)
10. [Pending items, stated plainly](#10-pending-items-stated-plainly)

---

## 1. Scope and relationship to existing sticky notes

Batch 5 feature 44 is a **new, additive subsystem**. It stores notes in a new
`b5_note` table (named in the contract at [`CONTRACT.md:94`](../CONTRACT.md))
through a namespaced IPC surface. It does **not** replace, rewrite or migrate the
Phase 2 sticky notes stored as `type: 'sticky'` annotations in the per-book
sidecar (`docs/annotations/sticky-notes.md:1-7`). Both may coexist.

- **CONTRACT** — migration is `CREATE TABLE IF NOT EXISTS` only; no pre-existing
  table may be `ALTER`ed and no pre-existing code may be edited
  ([`CONTRACT.md:83`](../CONTRACT.md), [`CONTRACT.md:9`](../CONTRACT.md)).
- **CONTRACT** — all DOM is scoped under `data-b5="sticky-notes"`, CSS class
  prefix `b5-`, and every listener is removed in `destroy()`
  ([`CONTRACT.md:133-139`](../CONTRACT.md)).
- **MANUAL** — this feature's UI is a research-comment layer with structured
  content (rich text, checklists, tags, links), not a clone of the Phase 2
  sidecar note card. Do not point these docs at `renderer/annotate/**` behavior
  as if it were this feature.

## 2. Note feature reference

The capabilities below are the acceptance list in
[`CONTRACT.md:233-235`](../CONTRACT.md). Behavior marked **MANUAL** is the
intended target design and must be verified against the shipped renderer.

### 2.1 Pastel colors

**CONTRACT** — pastel colors are a required capability. **MANUAL** — a note's
color is stored as a palette id (not a raw RGB value) in `b5_note.color`; the
palette is defined once in the renderer and validated in the core upsert so an
out-of-palette value is rejected, not silently coerced. Proposal: eight paper
tones consistent with the established Phase 2 palette (cream, beige, lavender,
blue, sage, rose, peach, grey — `docs/annotations/sticky-notes.md:85-103`),
rendered with a solid paper fill and a legible ink foreground. **PENDING.**

### 2.2 Drag and resize

**MANUAL** — pointer drag moves a note by updating its normalized anchor
`rect.x/rect.y`; eight edge/corner handles resize by updating `rect.w/rect.h`.
Coordinates are written on pointer-up (one model write per gesture), not per
pointer move; during the gesture the element is transformed directly for 1:1
tracking. Bounds are clamped to the original page: `w <= 1 - x`, `h <= 1 - y`
(the same clamp the shared `parsePageRef` applies at
[`main/batch5/contract.js:90-101`](../../../main/batch5/contract.js)). A minimum
readable size is enforced. **PENDING.**

### 2.3 Rich text

**MANUAL** — the note body is a structured document (`body` JSON column), not
an HTML string. Supported content blocks: `paragraph`, `heading`, `bulletList`,
`orderedList`, `blockquote`, `hardBreak`. Supported inline marks: `bold`,
`italic`, `underline`, `strike`, `code`, `link`. The exact JSON shape is in
[§5.2](#52-body--rich-text-json). The renderer must escape all text via
`Batch5Util.esc`/`escapeHtml` and must never inject untrusted text through
`innerHTML` ([`CONTRACT.md:136-144`](../CONTRACT.md)). **PENDING.**

### 2.4 Checklists

**MANUAL** — a note may carry a checklist independent of its rich-text body
(`checklist` JSON column: an ordered array of `{id, text, checked}` items).
Toggling an item is an upsert of that one note; checking items never alters the
body text and never reorders other items. Shape in
[§5.3](#53-checklist--json). **PENDING.**

### 2.5 Tags

**MANUAL** — free-form labels stored in the `tags` JSON column as an array of
`{id, label}` objects. Labels are trimmed and de-duplicated case-insensitively;
tag ids are stable so renaming a label does not break filters. Tags are
document-scoped unless the service documents a library scope (not pinned by the
contract — **VERIFY**). Shape in [§5.4](#54-tags--json). **PENDING.**

### 2.6 Categories

**MANUAL** — a single optional `category` id groups notes into a user-defined
category, distinct from the many-to-many `tags`. Categories are a renderer/
service vocabulary; the contract fixes only that the capability must exist.
No category CRUD op is defined in the contract, so category management is
**PENDING / VERIFY** (likely persisted in-app until a namespaced op is added).

### 2.7 Hide / show and minimize

**MANUAL** — two independent presentation flags in `flags`: `hidden` removes
the note from the page overlay but keeps it listable in search; `minimized`
collapses the card to a compact header/dot without changing its body, color,
anchoring or id. Neither flag mutates text or geometry, so toggling back is
exact. All-notes visibility is a renderer-level state, not a per-note flag
(mirroring the Phase 2 model at `docs/annotations/sticky-notes.md:179-190`).
**PENDING.**

### 2.8 Search

**MANUAL** — search runs across body text, checklist items, tag labels,
category and link labels; it is case-insensitive and debounced (~120 ms in the
Phase 2 precedent). Search is a view filter: it never deletes, reorders or
rewrites stored notes. `batch5:sticky-notes:list` is the data source; if the
service offers a server-side query parameter it is not pinned by the contract —
**VERIFY**. **PENDING.**

### 2.9 Three link types

**CONTRACT** — the capability list names "passage/concept/book links".
**MANUAL** — `links` JSON column holds typed link records:

| `type` | Target | Navigation |
| --- | --- | --- |
| `passage` | `{bookId, page, quote?, rect?}` | Open the source at that location via `batch5:workspace-tabs:openAt` (`CONTRACT.md:173`). |
| `concept` | `{conceptId, title}` | Resolve through the knowledge-graph / related-concepts surface (cross-feature op not pinned by contract — **VERIFY**). |
| `book` | `{bookId, title?}` | Open the book via `batch5:workspace-tabs:openAt` with no page, or bookmarks navigation. |

Each link stores only a reference, never a copy of the target text except an
optional verbatim `quote` (source-grounding rule:
[`CONTRACT.md:189-199`](../CONTRACT.md)). Shape in [§5.5](#55-links--json).
**PENDING.**

### 2.10 Convert to journal

**MANUAL** — "convert to journal" promotes a note's content into a journal
entry. The operation is additive: the source note is retained (or marked
`convertedToJournal` in `flags`) rather than deleted, and the journal subsystem
is the existing one (`main/journal/**`, `renderer/journal/**` —
`docs/settings/SETTINGS_FILE_OWNERSHIP.md:43,131`). No conversion op is defined
in the contract, so the exact IPC path and target shape are **PENDING / VERIFY**.
It must not modify existing journal rows or page-turn settings.

## 3. The three origin classes and the never-overwrite rule

**CONTRACT** — three visual classes: **private / research / AI**, and "AI never
overwrites user text" ([`CONTRACT.md:233-235`](../CONTRACT.md)).

**MANUAL** — `b5_note.origin` is one of `private`, `research`, `ai`, and the
renderer gives each a distinct, always-visible treatment:

| Origin | Meaning | Visual distinction (MANUAL — verify) |
| --- | --- | --- |
| `private` | Authored by the user in this app. | Neutral paper card, solid border, no badge. |
| `research` | Captured from a research/reading workflow (e.g. selection capture, cross-link suggestion). | Teal accent border + small "R" chip; still paper-toned. |
| `ai` | Produced by the AI assistant / research helper. | Violet accent border + "AI" chip; any AI prose is labelled "AI-generated — not a book quotation" per [`CONTRACT.md:192-195`](../CONTRACT.md). |

Never-overwrite rule (binding intent, enforcement shape **MANUAL**):

1. An `ai`-origin note's generated text lives in an AI-owned field (`ai.text`
   in `meta`, see [§5.6](#56-meta--json)), **not** in the user-owned `body`.
2. Once a user edits `body` or `checklist`, `meta.userEdited` becomes `true`.
   Subsequent AI writes must not change `body`, `checklist`, `tags`, `category`
   or `flags` on that note.
3. AI may enrich an AI-origin note with `links`/`meta` suggestions. Promoting a
   suggestion into `body` requires an explicit user "Accept" action; it is a
   user edit from that point on.
4. An upsert that would replace user text on a `userEdited` note must be
   rejected with a validation error rather than silently ignored.
5. The rule applies to every writer, including cross-feature callers of
   `batch5:sticky-notes:upsert`; there is no "force" flag in the contract.

## 4. Normalized anchoring

**CONTRACT** — location references are plain objects
`{ bookId, page, chapter, section, quote, rect: {x,y,w,h}, note }`, and page
coordinates are **normalized 0..1 relative to the original PDF page** so they
survive zoom and resize. Pixel coordinates from the current zoom must never be
stored ([`CONTRACT.md:184-187`](../CONTRACT.md)). The shared normalizer
clamps `x/y/w/h` to `[0,1]`, clamps `w <= 1 - x`, `h <= 1 - y`, drops a partial
rect entirely, rounds `page` to a one-based integer and caps free text at
20 000 chars ([`main/batch5/contract.js:77-103`](../../../main/batch5/contract.js)).

A note therefore anchors through a stored `anchor` object, with these rules
(**MANUAL** where not fixed by the contract):

- `rect` is optional. A note anchored to a passage carries `quote` and/or
  `rect`; a page-level note carries only `bookId` + `page`.
- `bookId` is a database id via `asId` (non-negative integer or `null`);
  `book_id` on the row is the FK with `ON DELETE SET NULL`
  ([`CONTRACT.md:96-99`](../CONTRACT.md)). A note whose book is deleted keeps
  its content but loses its page anchor.
- Screen hit-testing converts the normalized rect to pixels at draw time using
  the *current* viewport; the stored value is unchanged by zoom, scroll,
  split-view ratio or window resize.
- Every consumer that writes a rect must call the shared `parsePageRef`
  ([`CONTRACT.md:108-110`](../CONTRACT.md)) or reproduce its clamp exactly;
  do not hand-roll coordinate math.

## 5. `b5_note` data dictionary

**CONTRACT** — new tables are prefixed `b5_`, carry
`id INTEGER PRIMARY KEY AUTOINCREMENT`,
`created_at TEXT NOT NULL DEFAULT (datetime('now'))`, `updated_at TEXT`, and a
`book_id INTEGER REFERENCES books(id) ON DELETE SET NULL`; complex values are
stored as TEXT JSON with a documented schema
([`CONTRACT.md:92-99`](../CONTRACT.md)). This section is that documented schema.
**The column names and JSON shapes below are MANUAL** (this manual defines the
target contract for the core agent); where the contract does not pin a value,
verify against the implementation when it lands.

### 5.1 Columns

| Column | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | yes | Note id. |
| `created_at` | TEXT (`datetime('now')`) | yes | Creation timestamp. |
| `updated_at` | TEXT | no | Last write timestamp. |
| `book_id` | INTEGER FK → `books(id) ON DELETE SET NULL` | no | Owning book; null after book deletion. |
| `page` | INTEGER | no | One-based page of the original PDF. |
| `origin` | TEXT | yes | `private` \| `research` \| `ai` (§3). |
| `color` | TEXT | yes | Palette id from §2.1. |
| `anchor` | TEXT JSON | no | Normalized `[§4](#4-normalized-anchoring)` location ref. |
| `body` | TEXT JSON | no | Rich-text document `[§5.2](#52-body--rich-text-json)`. |
| `checklist` | TEXT JSON | no | Checklist `[§5.3](#53-checklist--json)`. |
| `tags` | TEXT JSON | no | Tags `[§5.4](#54-tags--json)`. |
| `category` | TEXT | no | Single category id. |
| `links` | TEXT JSON | no | Typed links `[§5.5](#55-links--json)`. |
| `flags` | TEXT JSON | no | `hidden`, `minimized`, `locked`, `convertedToJournal`. |
| `meta` | TEXT JSON | no | Origin metadata incl. AI suggestion and `userEdited` `[§5.6](#56-meta--json)`. |

Defaults for JSON columns follow `jsonColumn(name)` in the shared contract:
`TEXT NOT NULL DEFAULT '{}'` ([`main/batch5/contract.js:105-107`](../../../main/batch5/contract.js)).
Array-valued columns (`checklist`, `tags`, `links`) should default to `'[]'`
and readers must treat `'{}'` as empty as well (**MANUAL** — defensive read).

### 5.2 `body` — rich text JSON

```json
{
  "type": "doc",
  "version": 1,
  "content": [
    {
      "type": "paragraph",
      "content": [
        { "type": "text", "text": "Revisit " },
        { "type": "text", "text": "Bayes' rule", "marks": [{ "type": "bold" }, { "type": "link", "attrs": { "href": "b5://concept/bayes" } }] },
        { "type": "text", "text": " on p. 7." }
      ]
    },
    { "type": "heading", "attrs": { "level": 2 }, "content": [{ "type": "text", "text": "Open questions" }] },
    {
      "type": "bulletList",
      "content": [
        { "type": "listItem", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "What is the prior?" }] }] }
      ]
    },
    { "type": "blockquote", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "verbatim passage" }] }] },
    { "type": "hardBreak" }
  ]
}
```

- Block types: `paragraph`, `heading` (`attrs.level`), `bulletList`,
  `orderedList`, `listItem`, `blockquote`, `hardBreak`.
- Inline types: `text` with optional `marks`.
- Marks: `bold`, `italic`, `underline`, `strike`, `code`, `link`
  (`attrs.href`). Link hrefs must pass the app's safe-URL rules
  ([`CONTRACT.md:189-199`](../CONTRACT.md)); a blockquote must contain a
  verbatim stored `quote`, never AI prose (**CONTRACT**).

### 5.3 `checklist` — JSON

```json
{
  "version": 1,
  "items": [
    { "id": "ck_l0_ab12cd", "text": "Read the appendix", "checked": true },
    { "id": "ck_l1_ef34gh", "text": "Cross-check the citation", "checked": false }
  ]
}
```

- `id` is stable and unique within the note; `text` is plain text (no marks).
- `checked` is a boolean; order is array order. Toggling must not change ids or
  other items.

### 5.4 `tags` — JSON

```json
{
  "version": 1,
  "tags": [
    { "id": "tag_method", "label": "method" },
    { "id": "tag_to-reread", "label": "to reread" }
  ]
}
```

- `label` is trimmed and de-duplicated case-insensitively; `id` is a stable
  slug so filters survive a label rename.
- Consumers should tolerate a legacy plain string array
  (`["method","to reread"]`) and normalize it on read (**MANUAL**).

### 5.5 `links` — JSON

```json
{
  "version": 1,
  "links": [
    {
      "id": "lnk_01",
      "type": "passage",
      "label": "p. 7, second paragraph",
      "target": { "bookId": 12, "page": 7, "quote": "…verbatim…", "rect": { "x": 0.12, "y": 0.31, "w": 0.4, "h": 0.06 } }
    },
    { "id": "lnk_02", "type": "concept", "label": "Bayes' rule", "target": { "conceptId": "kg_bayes", "title": "Bayes' rule" } },
    { "id": "lnk_03", "type": "book", "label": "The Design of Experiments", "target": { "bookId": 12, "title": "The Design of Experiments" } }
  ]
}
```

- `type` is exactly one of `passage`, `concept`, `book`.
- `target.rect` uses the normalized 0..1 original-page rect from §4.
- `quote` is verbatim source text, never AI prose (**CONTRACT** §6).

### 5.6 `meta` — JSON

```json
{
  "version": 1,
  "userEdited": false,
  "ai": { "model": "assistant", "text": "AI-generated suggestion — not a quotation", "confidence": 0.82 },
  "convertedToJournal": { "entryId": "je_123", "at": "2026-11-26T10:00:00.000Z" }
}
```

- `userEdited` gates the never-overwrite rule (§3).
- `ai.text` is where AI prose lives; it must not be rendered inside a
  blockquote or attributed as a book quotation (**CONTRACT** §6).

### 5.7 Row example (assembled)

```json
{
  "id": 41,
  "book_id": 12,
  "page": 7,
  "origin": "research",
  "color": "lavender",
  "anchor": { "bookId": 12, "page": 7, "quote": "…", "rect": { "x": 0.31, "y": 0.44, "w": 0.28, "h": 0.21 } },
  "body": { "type": "doc", "version": 1, "content": [] },
  "checklist": { "version": 1, "items": [] },
  "tags": { "version": 1, "tags": [] },
  "category": "reading",
  "links": { "version": 1, "links": [] },
  "flags": { "hidden": false, "minimized": false, "locked": false },
  "meta": { "version": 1, "userEdited": false },
  "created_at": "2026-11-26 10:00:00",
  "updated_at": "2026-11-26 10:05:00"
}
```

## 6. Op reference

Transport (**CONTRACT** — [`CONTRACT.md:146-160`](../CONTRACT.md)): the renderer
calls `window.batch5.call(op, payload)`, which invokes `batch5:call`. The main
registry validates `op` against a whitelist built from registered feature
modules; unknown ops reject with `Unknown batch5 op`. `window.batch5.onEvent`
subscribes to `batch5:event`; `window.batch5.ready()` reports readiness.

| Op | Purpose | Notes |
| --- | --- | --- |
| `batch5:sticky-notes:list` | List notes (optionally filtered). | **CONTRACT** op name at [`CONTRACT.md:176`](../CONTRACT.md). Parameter shape **VERIFY**. |
| `batch5:sticky-notes:upsert` | Create or update a note, including the never-overwrite merge (§3). | **CONTRACT** op name. Return shape: plain value on success; throw on invalid input; benign failure may use an envelope ([`CONTRACT.md:105-106`](../CONTRACT.md)). |
| `batch5:sticky-notes:remove` | Delete a note by id. | **CONTRACT** op name. Idempotency of repeated removal **VERIFY**. |

Cross-feature ops consumed by this feature (**CONTRACT** names at
[`CONTRACT.md:170-183`](../CONTRACT.md)):

| Op | Used for |
| --- | --- |
| `batch5:workspace-tabs:openAt` `{bookId, page, quote, pane}` | Navigate a `passage` or `book` link. |
| `batch5:cross-links:suggest` / `:link` / `:neighbors` | Attach related-passage links with user confirmation (never auto-merge unrelated passages — [`CONTRACT.md:244-247`](../CONTRACT.md)). |
| `batch5:ai-assistant:ask` `{scope, question, mode, selectionRef}` | Generate AI-origin notes/suggestions with citations. |
| `batch5:bookmarks:list` / `:upsert` / `:navigate` | Optional bookmark interop; not pinned for notes. |

Rules for callers:

- Treat every `call` as potentially rejected (app closing, modal error) and
  degrade quietly with an in-memory fallback where sensible
  ([`CONTRACT.md:162-163`](../CONTRACT.md)).
- Only the three `batch5:sticky-notes:*` channels above may be registered by
  this feature; a second `ipcMain.handle` on an occupied channel throws at
  runtime ([`CONTRACT.md:107`](../CONTRACT.md)).
- Use `window.Batch5Util` (`el`, `esc`, `on`, `off`, `debounce`, `throttle`,
  `escapeHtml`, `clamp`, `uid`, `deepClone`) rather than duplicating helpers
  ([`CONTRACT.md:141-144`](../CONTRACT.md)).
- `init(ctx)` must be safe to call twice and must not throw when the reader is
  closed; `destroy()` removes all created DOM/listeners
  ([`CONTRACT.md:131-139`](../CONTRACT.md)).

## 7. Keyboard and accessibility

**CONTRACT** — scoped DOM, escaped untrusted text, no global IDs
([`CONTRACT.md:133-139`](../CONTRACT.md)). The bindings below are **MANUAL**
target behavior, pending renderer verification:

| Action | Binding | Accessibility note |
| --- | --- | --- |
| Focus a note / editor | `Tab` | Visible focus ring; `aria-label` names origin + page. |
| Commit and blur | `Escape` or `⌘/Ctrl+Enter` | Announce "saved" via a live region. |
| Toggle checklist item | `Space` on focused item | `role="checkbox"` + `aria-checked`. |
| Nudge a note | Arrow keys when the note header is focused | Clamped to the page; step in normalized units. |
| Minimize / restore | `M` | `aria-expanded` reflects state. |
| Hide / show | `H` | Hidden notes remain reachable in search. |
| Duplicate | `⌘/Ctrl+D` | New id, same origin; AI duplicates keep `userEdited` state. |
| Delete | `Delete` / `Backspace` when focused | Undoable if the host exposes undo. |

Additional requirements (**MANUAL**): all controls operable without a pointer;
resize handles have accessible names and a minimum target size; respect
`prefers-reduced-motion: reduce` (collapse/minimize/locate animations become
instant); do not restyle the page-turn or PanelUI selectors protected by
[`CONTRACT.md:12`](../CONTRACT.md) and the repository `AGENTS.md`.

## 8. Migration and rollback

**CONTRACT** — `migrate(db)` is idempotent `CREATE TABLE IF NOT EXISTS` only;
it must not `ALTER` any pre-existing table ([`CONTRACT.md:83,91-93`](../CONTRACT.md)).
No existing file may be edited except the coordinator's four seam files
([`CONTRACT.md:1-5,64-68`](../CONTRACT.md)).

- **Migration:** on startup the core module creates `b5_note` if absent. No
  Phase 2 sidecar row, annotation, book or journal row is touched. Re-running
  migration is a no-op. **PENDING** — verify idempotency against the shipped
  `migrate`.
- **Additive activation:** the feature becomes live through registration lines
  owned by the coordinator (`main/batch5/index.js`,
  `renderer/batch5/bootstrap.js`, preload/IPC seam). This follows the repo's
  established reversible-subsystem precedent
  (`docs/ldr/architecture.md:94-99`).
- **Rollback:** remove only those registration lines. `b5_note` rows and the
  feature directories remain inert on disk; no existing data is lost and no
  schema of a pre-existing table is changed. Do **not** delete or rename files
  belonging to other features, and perform no destructive git operations
  ([`CONTRACT.md:16-18`](../CONTRACT.md)).
- **Data safety:** a note whose book is deleted keeps its content (`book_id`
  becomes `NULL` via `ON DELETE SET NULL`); its `anchor` is then stale and the
  renderer must not attempt to navigate it.

## 9. Acceptance matrix — CONTRACT §9 feature 44

Source: [`CONTRACT.md:233-235`](../CONTRACT.md). At authoring time **all
implementation rows are PENDING** (no batch-5 sticky-notes source existed).
"Documented" points to the section of this manual that specifies the behavior.

| # | Criterion (verbatim from §9) | Documented | Status |
| --- | --- | --- | --- |
| 1 | pastel colors | §2.1 | PENDING — palette + validation verify |
| 2 | drag/resize | §2.2 | PENDING — normalized rect gestures verify |
| 3 | rich text | §2.3, §5.2 | PENDING — block/mark schema verify |
| 4 | checklists | §2.4, §5.3 | PENDING — item schema verify |
| 5 | tags | §2.5, §5.4 | PENDING — normalization verify |
| 6 | categories | §2.6 | PENDING — no contract op for CRUD |
| 7 | hide/show | §2.7 | PENDING — `flags.hidden` verify |
| 8 | minimize | §2.7 | PENDING — `flags.minimized` verify |
| 9 | search | §2.8 | PENDING — debounce/scope verify |
| 10 | passage/concept/book links | §2.9, §5.5 | PENDING — three `type` values verify |
| 11 | convert to journal | §2.10 | PENDING — no contract op; additive only |
| 12 | three visual classes (private/research/AI) | §3, §5.1 `origin` | PENDING — class + styling verify |
| 13 | AI never overwrites user text | §3 (never-overwrite rule), §5.6 `meta.userEdited` | PENDING — enforcement in upsert verify |
| 14 | `b5_note` table + namespaced ops | §5, §6 | PENDING — migration + 3 IPC channels verify |
| 15 | normalized anchoring (no zoom pixels) | §4 | PENDING — `parsePageRef` reuse verify |
| 16 | scoped DOM / escaped text / clean destroy | §6, §7 | PENDING — renderer contract verify |

## 10. Pending items, stated plainly

- No `main/batch5/sticky-notes/**`, `renderer/batch5/sticky-notes/**` or
  `test/batch5/sticky-notes/**` files existed at authoring time. Every
  **PENDING** row above is unverified, not a claim of delivery.
- The contract fixes op **names** but not their parameter/return schemas; the
  JSON shapes in §5 are this manual's specification for the core agent and
  must be confirmed against the implementation.
- There is no contract-defined op for category CRUD or journal conversion;
  their IPC paths are unresolved (**VERIFY**).
- Visual tokens for the three origin classes (§3) are a design proposal, not a
  contract requirement.
- Phase 2 sticky notes (`docs/annotations/sticky-notes.md`) are a separate,
  working subsystem and are not covered by this acceptance matrix.
