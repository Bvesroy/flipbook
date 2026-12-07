# Research Reading Trails (Batch 5 · feature 50)

**Status at authoring time: CONTRACT-BACKED / IMPLEMENTATION PENDING.**
This manual is written against the binding [`Batch 5 contract`](../CONTRACT.md)
(read in full before authoring). The feature's `main/batch5/reading-trails/**`,
`renderer/batch5/reading-trails/**` and `test/batch5/reading-trails/**`
directories did not exist at authoring time (a directory scan of
`main/batch5/` found only `contract.js`, `workspace-tabs/**`, `split-view/model.js`
and `cross-links/model.js`). Everything below is either fixed by the contract or
explicitly marked as a design decision of this manual; nothing is presented as an
inspected, working implementation. See `REPORT.md`.

| Tag | Meaning |
| --- | --- |
| **CONTRACT** | Fixed by `docs/batch5/CONTRACT.md` (binding, cited by line). |
| **MANUAL** | Specified here as the target design; not pinned by the contract. Verify against the implementation when it lands. |
| **PENDING** | Capability required by contract §9 (or by this manual) but no implementation existed at authoring time. |
| **VERIFY** | Depends on another subsystem's channel/shape that this contract does not pin. |

## Contents

1. [What a trail is](#1-what-a-trail-is)
2. [The branching DAG model](#2-the-branching-dag-model)
3. [Manual creation](#3-manual-creation)
4. [Question-generated suggestions](#4-question-generated-suggestions)
5. [Multi-book, chapter and page linking](#5-multi-book-chapter-and-page-linking)
6. [Notes, completion and reordering](#6-notes-completion-and-reordering)
7. [Save as learning path; convert to course](#7-save-as-learning-path-convert-to-course)
8. [Share and export](#8-share-and-export)
9. [Interactive graph](#9-interactive-graph)
10. [Integrations](#10-integrations)
11. [Data dictionary: `b5_trail`, `b5_trail_step`, `b5_trail_edge`](#11-data-dictionary)
12. [Op reference](#12-op-reference)
13. [Accessibility notes](#13-accessibility-notes)
14. [Migration and rollback](#14-migration-and-rollback)
15. [Acceptance matrix — CONTRACT §9 feature 50](#15-acceptance-matrix--contract-9-feature-50)
16. [Pending items, stated plainly](#16-pending-items-stated-plainly)
17. [Sources read (no changes made)](#17-sources-read-no-changes-made)

---

## 1. What a trail is

A **research reading trail** is a user-authored, branching route through
passages of one or more books. It answers "what should I read next, and why does
that follow from what I just read?" — not "where was I?" (bookmarks/reading
history), not "what did the library infer?" (knowledge graph), and not "what is
the assessed curriculum?" (Learn courses).

- **CONTRACT** — the feature is additive: no pre-existing code may be edited and
  every new table is `b5_`-prefixed ([`CONTRACT.md:1-5,92-95`](../CONTRACT.md)).
  `b5_trail` is one of the contract's named new tables
  ([`CONTRACT.md:95`](../CONTRACT.md)).
- **CONTRACT** — `batch5:reading-trails:list` / `:upsert` / `:graph` are the three
  pinned op names ([`CONTRACT.md:182`](../CONTRACT.md)).
- **CONTRACT** — page-turn machinery and PanelUI must not be modified or
  restyled ([`CONTRACT.md:12-14`](../CONTRACT.md); repository `AGENTS.md`
  invariants 1–4).
- **MANUAL** — a trail is made of **steps** (nodes) and **edges** (directed
  transitions). It is a DAG, not a flat list (§2). A trail may be linear, but
  linearity is a special case, not the storage model.
- **MANUAL** — a trail is *not* a copy of the books it references. Steps store
  references plus an optional verbatim `quote`; prose from AI or inference is
  never passed off as a book quotation ([`CONTRACT.md:189-199`](../CONTRACT.md)).

Boundaries with neighbouring surfaces:

| Surface | Relationship to a trail |
| --- | --- |
| Bookmarks (feature 48) | A step may reference a bookmark, but a bookmark is a navigation point, not a route. |
| Knowledge graph | Graph edges are library-wide claims with origins and confidence ([`main/graph/constants.js:39-72`](../../../main/graph/constants.js)). Trail edges are a user's reading order. Never write trail edges into `graph_*`. |
| Learn courses | A trail can be *converted* into a course (§7); the trail is never rewritten by that conversion. |
| Kintel pathways | Curated prerequisite chains can seed a trail ([`main/kintel/pathways.js:97-185`](../../../main/kintel/pathways.js)), with the same caveat that the order comes from a curated map, not from the documents. |
| Research Lab questions | Questions can generate trail steps with real evidence ids (§4). |
| Reading analytics | Reading status/time is read-only context for a step; trails never write `reading_*` tables (§10). |

## 2. The branching DAG model

**CONTRACT** requires "branching (DAG not just list)"
([`CONTRACT.md:254-257`](../CONTRACT.md)). **MANUAL** specifies the model.

### 2.1 Nodes (steps)

`b5_trail_step.kind` is exactly one of:

| `kind` | Meaning | Carries a location? |
| --- | --- | --- |
| `passage` | A specific passage/quote on a page. | yes |
| `chapter` | A chapter (may carry a page range). | yes |
| `book` | A book-level waypoint. | `bookId` only |
| `question` | A Research Lab / assistant question to investigate. | optional |
| `note` | User commentary or synthesis between readings. | no |
| `milestone` | End-of-branch checkpoint; excluded from the progress denominator. | no |

Every step has a stable `id`, a display `label`, a sibling `position`, a `note`,
a `completed` flag, a `required` flag and an `origin`
(`manual` | `question` | `ai` | `imported`).

### 2.2 Edges

`b5_trail_edge.kind` is exactly one of:

| `kind` | Direction semantics | Completion semantics (MANUAL) |
| --- | --- | --- |
| `next` | Default continuation to the next step. | Target is required unless `required = 0`. |
| `branch` | One of several alternative routes from the same parent. | Completing any one child of a branch group satisfies the group. |
| `optional` | Enrichment; may be skipped. | Excluded from the progress denominator. |
| `remedial` | Detour to supporting material, then merge back via a `next`/`optional` edge. | Treated as optional for progress; never blocking. |

A "merge" is not a separate kind: two edges simply converge on one target node.
This keeps the graph a DAG while allowing fork → join routes.

### 2.3 DAG invariants

Enforced in the core upsert (MANUAL), mirroring the existing Learn roadmap
engine, which rejects self-edges and any edge whose addition would create a
cycle via a DFS `hasPath` check
([`main/learn/batch3/roadmap.js:217-244`](../../../main/learn/batch3/roadmap.js)):

1. `from_step_id !== to_step_id` — self-edges reject with `SELF_EDGE`.
2. Adding `from → to` must not create a path `to → … → from`; otherwise reject
   with `CYCLE_DETECTED`.
3. Both endpoints must belong to the same `trail_id` (the roadmap engine makes
   the equivalent ownership check at
   [`main/learn/batch3/roadmap.js:154-161`](../../../main/learn/batch3/roadmap.js)).
4. Duplicate `(trail_id, from_step_id, to_step_id, kind)` is a no-op, matching
   the knowledge graph's `UNIQUE (from_id, to_id, kind)`
   ([`main/graph/schema.js:52-65`](../../../main/graph/schema.js)).
5. Deleting a step detaches its incident edges. Children become alternative
   roots; the core never silently rewires them, consistent with the cross-links
   rule that unrelated items are never auto-merged
   ([`CONTRACT.md:244-247`](../CONTRACT.md)).
6. Suggested edges carry `origin: 'suggestion'`, a confidence below 1 and an
   `evidence` record; a user accepts them explicitly before they affect
   progress.

Progress (MANUAL) = completed required steps ÷ required steps, where `optional`
edges and `milestone` steps are excluded. This follows the existing roadmap
progress rule that navigation/landmark nodes do not count as work items
([`main/learn/batch3/roadmap.js:391-460`](../../../main/learn/batch3/roadmap.js)).

### 2.4 Worked example — astrophysics, extended with branches

The prompt's spine is *Astrophysics → Nuclear Fusion → Stellar Evolution →
Supernovae → Neutron Stars → Gravitational Waves*. Below it is extended into a
multi-book DAG with a remedial detour, an alternative route and an optional
enrichment that merges back.

```mermaid
flowchart LR
  S1["S1 Astrophysics<br/>Book A · ch.1 · p.1-12"] -->|next| S2["S2 Nuclear Fusion<br/>Book A · ch.4 · p.55-70"]
  S1 -->|remedial| B1["B1 Thermodynamics primer<br/>Book B · ch.2 · p.18-24"]
  B1 -->|optional| S2
  S2 -->|next| S3["S3 Stellar Evolution<br/>Book A · ch.7 · p.120-140"]
  S3 -->|next| S4["S4 Supernovae<br/>Book B · ch.9 · p.210-232"]
  S3 -->|branch| B2["B2 Binary star systems<br/>Book C · ch.3 · p.40-55"]
  S4 -->|next| S5["S5 Neutron Stars<br/>Book B · ch.11 · p.260-280"]
  S4 -->|optional| B3["B3 Nucleosynthesis<br/>Book C · ch.12 · p.190-205"]
  B3 -->|optional| S5
  S5 -->|next| S6["S6 Gravitational Waves<br/>Book C · ch.15 · p.240-268"]
  B2 -->|branch| S6
  S5 -->|branch| B4["B4 GW150914 paper<br/>Book C · p.300"]
  B4 -->|branch| S6
  S6 -->|next| S7["S7 Synthesis / open questions · note"]
```

Edge table (MANUAL — illustrative data, not recorded implementation):

| From | To | Kind | Why |
| --- | --- | --- | --- |
| S1 | S2 | `next` | Spine. |
| S1 | B1 | `remedial` | Read thermodynamics first if fusion feels opaque. |
| B1 | S2 | `optional` | Rejoin the spine; not counted in progress. |
| S2 | S3 | `next` | Spine. |
| S3 | S4 | `next` | Spine. |
| S3 | B2 | `branch` | Alternative route via binary systems. |
| S4 | S5 | `next` | Spine. |
| S4 | B3 | `optional` | Nucleosynthesis enrichment. |
| B3 | S5 | `optional` | Rejoin. |
| S5 | S6 | `next` | Spine. |
| B2 | S6 | `branch` | Alternative route rejoins at gravitational waves. |
| S5 | B4 | `branch` | Primary-paper alternative. |
| B4 | S6 | `branch` | Rejoin. |
| S6 | S7 | `next` | Synthesis checkpoint. |

The gravitational-wave node is also where question-generated suggestions are
most concrete: the Research Lab's question generator has a worked seed list for
the subject "gravitational wave" — *detection sensitivity*, *signal processing*,
*compact binaries*, *space detectors*, *gravitational wave astronomy*,
*numerical relativity* — used **only as retrieval queries**, never asserted as
facts ([`main/research-lab/questions.js:58-72`](../../../main/research-lab/questions.js)).
A suggestion generated there can become a `question` step after the user
accepts it (§4).

## 3. Manual creation

MANUAL target flow; every step is **PENDING** until the renderer lands.

1. **Create.** New trail → title (bounded string via `asString`,
   [`main/batch5/contract.js:41-46`](../../../main/batch5/contract.js)) → optional
   description/subject. A new trail starts with zero steps and `origin: 'manual'`.
2. **Add a step.** Use a book/chapter/page picker or capture the current
   selection. The picker draws from the open tabs
   (`batch5:workspace-tabs:list`, [`CONTRACT.md:172`](../CONTRACT.md)) and the
   bookmark list (`batch5:bookmarks:list`, [`CONTRACT.md:180`](../CONTRACT.md)).
   Selection capture is `batch5:selection-toolbar:capture` / `:list`
   ([`CONTRACT.md:178`](../CONTRACT.md)); parameter shape **VERIFY**.
3. **Edit a step.** Set `label`, `kind`, location, `note`, `required`, color
   chip (renderer-only) and completion. Text is escaped with `Batch5Util.esc` /
   `escapeHtml` ([`CONTRACT.md:141-144`](../CONTRACT.md)).
4. **Connect.** Choose "connect", pick source and target, choose an edge kind
   from §2.2. The core applies the DAG checks in §2.3 and reports `SELF_EDGE` or
   `CYCLE_DETECTED` inline rather than silently dropping the edge.
5. **Navigate.** Activating a step calls
   `batch5:workspace-tabs:openAt {bookId, page, quote, pane}`
   ([`CONTRACT.md:173`](../CONTRACT.md)); a missing book degrades quietly
   ([`CONTRACT.md:162-163`](../CONTRACT.md)).
6. **Delete.** Removing a step detaches edges (§2.3 rule 5); the UI offers an
   explicit "reconnect" action but never auto-merges.

No implementation of this flow existed at authoring time. **PENDING.**

## 4. Question-generated suggestions

CONTRACT requires "question-generated trails" and reuse of the existing RAG /
Research Lab service ([`CONTRACT.md:254-257`](../CONTRACT.md),
[`CONTRACT.md:196-198`](../CONTRACT.md)). MANUAL specifies the path:

1. The user supplies a subject/question and a scope
   (`selection | page | chapter | book | books | library`). The pinned AI op is
   `batch5:ai-assistant:ask {scope, question, mode, selectionRef}`
   ([`CONTRACT.md:179`](../CONTRACT.md)); it must delegate to `ctx.ai`, never an
   isolated LLM client ([`CONTRACT.md:196-198`](../CONTRACT.md)).
2. Question material comes from the Research Lab generator
   ([`main/research-lab/questions.js:749-1008`](../../../main/research-lab/questions.js)).
   Its seven levels are *foundational, intermediate, advanced, experimental,
   engineering, theoretical, interdisciplinary*
   ([`main/research-lab/questions.js:552-567`](../../../main/research-lab/questions.js));
   reasoning text is assembled from retrieved passages, and a model result is
   filtered through an allowlist of real evidence ids
   ([`main/research-lab/questions.js:808-847`](../../../main/research-lab/questions.js)).
3. Each accepted question becomes a `question` step with:
   `origin: 'question'`, `meta.questionLevel`, `meta.evidenceIds`, a `citations`
   array in the §6 citation shape, and `meta.generationStrategy`
   (deterministic-local vs model, plus the retrieval queries used — compare
   [`main/research-lab/questions.js:853-871`](../../../main/research-lab/questions.js)).
4. **Suggestions are never auto-inserted.** Each step and each proposed edge
   needs a user Accept. A proposed prerequisite edge passes the DAG guard (§2.3)
   before it is persisted.
5. **Source-grounding.** Every citation carries
   `{ documentId, title, page, chapter, section, quote, confidence, source }`
   with `source: 'book' | 'inference'` ([`CONTRACT.md:190-195`](../CONTRACT.md)).
   An `inference` item is labelled "Inference — not a book quotation"; AI prose
   is never rendered inside a blockquote. Low-confidence OCR
   (`confidence < 0.7`) must not become a quote and returns `needsReview: true`
   ([`CONTRACT.md:198-199`](../CONTRACT.md)).
6. When retrieval returns nothing, the suggestion says so rather than naming an
   invented source — the same rule the Research Lab states explicitly
   ([`main/research-lab/questions.js:54-56`](../../../main/research-lab/questions.js)).

The exact Batch 5 op for "suggest" is **not pinned** by the contract (only
`:list`/`:upsert`/`:graph` are, [`CONTRACT.md:182`](../CONTRACT.md)). A
`batch5:reading-trails:suggest` channel is proposed in §12 and is **PENDING /
VERIFY**.

## 5. Multi-book, chapter and page linking

**CONTRACT** — every location reference is a plain object
`{ bookId, page, chapter, section, quote, rect: {x,y,w,h}, note }`, and page
coordinates are **normalized 0..1 relative to the original PDF page** so they
survive zoom and resize; pixel coordinates from the current zoom must never be
stored ([`CONTRACT.md:184-187`](../CONTRACT.md)). The shared normalizer clamps
`x/y/w/h` into `[0,1]`, enforces `w ≤ 1 − x` and `h ≤ 1 − y`, drops a partial
rect, rounds `page` to a one-based integer and caps free text at 20 000 chars
([`main/batch5/contract.js:77-103`](../../../main/batch5/contract.js)).

MANUAL mapping:

| Trail need | Stored in `location` | Navigation |
| --- | --- | --- |
| Book | `bookId` (FK column `book_id` too) | `openAt {bookId}` |
| Chapter | `chapter` string; optional `meta.pageStart` / `pageEnd` | `openAt {bookId, page}` using `pageStart` |
| Page | one-based `page` | `openAt {bookId, page}` |
| Passage | `quote` and/or `rect` | `openAt {bookId, page, quote}` |
| Section | `section` | Context label only |
| Comment | `location.note` is the contract field; the trail's own `note` column takes precedence in the UI | Display only |

Page ranges mirror the Learn course builder's chapter fields
([`main/learn/batch3/course-builder.js:375-384`](../../../main/learn/batch3/course-builder.js)).
A trail has **no single `book_id`**: it is multi-book by definition, so the FK
lives on `b5_trail_step` ([`CONTRACT.md:96-99`](../CONTRACT.md)).

Book deletion: `ON DELETE SET NULL` keeps the step's label, note and edges, but
`book_id` becomes NULL and `location` is stale; the renderer must not attempt
navigation for that step. This is the same data-safety rule used for anchored
notes in the sibling feature manual
([`docs/batch5/sticky-notes/README.md:462-464`](../sticky-notes/README.md)).

Cross-book links from cross-links/cross-references may be attached with user
confirmation via `batch5:cross-links:suggest` / `:link` / `:neighbors`
([`CONTRACT.md:178`](../CONTRACT.md), [`CONTRACT.md:244-247`](../CONTRACT.md)).
Store references, not copies of target text.

## 6. Notes, completion and reordering

- **Notes (MANUAL, PENDING).** `b5_trail_step.note` is bounded plain text.
  Linked sticky notes are created through `batch5:sticky-notes:upsert`
  ([`CONTRACT.md:176`](../CONTRACT.md)); the trail stores only a reference id in
  `meta.noteRefs` (**VERIFY** — no parameter schema pinned). AI-generated text
  lives in `meta.ai`, never in `note`, and respects "AI never overwrites user
  text" ([`CONTRACT.md:233-235`](../CONTRACT.md), sibling manual §3).
- **Completion (MANUAL, PENDING).** Toggling sets `completed` (0/1) and
  `completed_at`. Completion never reorders steps or mutates locations. A
  branch group is satisfied by any one completed child (§2.2); optional steps
  never block. Status is *not* derived from reading time — reading analytics is
  separate context (§10).
- **Reorder (MANUAL, PENDING).** Within one parent, reordering densely renumbers
  the siblings' `position` from zero. This mirrors the existing Learn patterns:
  `reorderModules` deduplicates ids then renumbers remaining rows
  ([`main/learn/batch3/course-builder.js:763-789`](../../../main/learn/batch3/course-builder.js))
  and `reorder` validates ownership/duplicates before renumbering
  ([`main/learn/batch3/roadmap.js:583-607`](../../../main/learn/batch3/roadmap.js)).
  Moving a step to a different parent is an **edge edit**, not a position edit;
  reordering must leave edges, anchors and notes untouched.

## 7. Save as learning path; convert to course

### 7.1 Save as learning path

**MANUAL, PENDING.** "Save as learning path" creates a second `b5_trail` row
with `type: 'learning-path'`, `source_trail_id` pointing at the original and a
full copy of its steps and edges. It is a snapshot, not a rename: the source
trail is unchanged. Reuse and expose alternatives in the spirit of the Kintel
pathway engine, which returns multiple valid sequences and reports cycles
rather than dropping them
([`main/kintel/pathways.js:97-185`](../../../main/kintel/pathways.js)). No contract
op is pinned for this action; `:saveAsPath` is proposed in §12.

### 7.2 Convert to course

**MANUAL, PENDING / VERIFY.** Conversion delegates to the existing Learn course
builder; it must not issue DDL or direct INSERTs into `learn3_*` tables.

Proposed mapping:

| Trail | Learn |
| --- | --- |
| trail | course shell / course metadata |
| `next` spine | modules in order |
| `branch` group | alternative modules or optional chapters |
| step (`passage`/`chapter`/`book`) | chapter with grounded `sources` and `pageStart`/`pageEnd` |
| `question` step | concept with `concept_key` and evidence-backed `sources` |
| step `note` | chapter description (user text, kept verbatim) |

Grounding rules come from the course builder: every artifact is checked with
`contracts.assertGrounded` before its write
([`main/learn/batch3/course-builder.js:441-605`](../../../main/learn/batch3/course-builder.js));
an ungrounded concept is never persisted
([`main/learn/batch3/course-builder.js:398-405`](../../../main/learn/batch3/course-builder.js));
and the plan is read-only and complete before a single transaction starts
([`main/learn/batch3/course-builder.js:1-12`](../../../main/learn/batch3/course-builder.js)).

**Important limitation (VERIFY).** `createCourseBuilderEngine.plan()` requires
an existing `courseId` present in `learn_courses`
([`main/learn/batch3/course-builder.js:283-297`](../../../main/learn/batch3/course-builder.js))
and refuses to generate when no indexed passage supports the objective
([`main/learn/batch3/course-builder.js:322-325`](../../../main/learn/batch3/course-builder.js)).
Conversion therefore needs either a host course id or a prior additive course
shell, and steps without a book/quote cannot become grounded concepts. The
Batch 5 contract pins no conversion op; the exact route is unresolved.

Conversion is additive: the trail is never edited, no existing course is
overwritten, and a failed conversion leaves the trail intact.

## 8. Share and export

**MANUAL, PENDING / VERIFY** — no export/share op or format is pinned by the
contract. Proposed surface:

| Format | Content | Use |
| --- | --- | --- |
| JSON | Full DAG: trail, steps, edges, locations, citations, completion, meta versioned with `version: 1`. | Lossless re-import / archival. |
| Markdown | Topologically ordered outline; branches indented and labelled with edge kind. | Human-readable study guide. |
| CSV | One row per step: id, kind, label, book, chapter, page, completed, required, note. | Spreadsheet review. |

Rules:

- Export includes an option to exclude private notes; sharing is a file export
  plus the in-app saved learning path (§7.1). **No network upload** and **no new
  runtime dependency** ([`CONTRACT.md:21-23`](../CONTRACT.md)).
- Quote provenance travels with the export; AI/inference text keeps its label
  ([`CONTRACT.md:190-199`](../CONTRACT.md)).
- CSV cells must be escaped and neutralised against spreadsheet formula
  injection (a leading `= + - @` prefixed with `'`), following the existing LDR
  analytics exporter ([`main/ldr/analytics/index.js:385-393`](../../../main/ldr/analytics/index.js)).
- JSON export re-import validates the DAG (§2.3) and rejects cycles rather than
  drawing them.

## 9. Interactive graph

**CONTRACT** — renderer modules are scoped IIFEs mounted under
`data-b5="reading-trails"`, CSS prefix `b5-`, stylesheet
`renderer/batch5/reading-trails/reading-trails.css`; text is escaped, no
`innerHTML` with untrusted text, no `eval`, and all listeners are removed in
`destroy()` ([`CONTRACT.md:112-144`](../CONTRACT.md)). `init(ctx)` is idempotent
and must not throw when the reader is closed ([`CONTRACT.md:131`](../CONTRACT.md)).

MANUAL target behavior (**PENDING**):

- Nodes are steps; edges are typed directed arrows. `next` is solid, `branch`
  dashed, `optional` dotted, `remedial` a distinct dash pattern **plus a text
  label** — never colour alone (§13).
- Pan/zoom; click a node to select and open its location via `openAt`; select an
  edge to change its kind or remove it; drag a node to update `meta.layout` only
  (never `position`, which is sibling order).
- A read-only adjacency list is the keyboard/screen-reader equivalent of the
  canvas (§13).
- Layout persistence is stored in step `meta.layout` (MANUAL), analogous to the
  knowledge graph's `graph_layout` table
  ([`main/graph/schema.js:71-78`](../../../main/graph/schema.js)) but without
  touching that table.
- The existing knowledge graph renderer exposes `window.KnowledgeGraph` /
  `window.FlipbookGraph` over `renderer/graph/{model,layout,canvas,view}.js`
  ([`docs/discovery/adr/0003-evidence-backed-graph.md:10`](../../discovery/adr/0003-evidence-backed-graph.md)).
  Trail UI may feature-detect and **read** such globals but must never mutate
  them ([`CONTRACT.md:141`](../CONTRACT.md)); features must not import another
  feature's module ([`CONTRACT.md:73`](../CONTRACT.md)).

## 10. Integrations

All five integrations below are **documented consumption of existing surfaces**.
This docs lane changed none of the cited subsystem files, and the Batch 5
contract pins only the three `batch5:reading-trails:*` ops plus the shared batch5
ops in [`CONTRACT.md:170-183`](../CONTRACT.md). Non-batch5 channel names are
marked **VERIFY** and must be confirmed against the shipped IPC map.

### 10.1 Knowledge Graph

- Read node labels/ids for a step's book or concept; store the resolved id in
  step `meta.conceptId` (**VERIFY** channel: graph IPC or read-only global).
- Trail edges are **not** graph edges. The graph keeps edge `origin` separate
  from `kind` ([`main/graph/constants.js:26-28,64-72`](../../../main/graph/constants.js))
  and requires evidence above an inference floor
  ([`main/graph/constants.js:74-108`](../../../main/graph/constants.js)). If a trail
  link is ever projected into the graph it must carry `origin: 'user'` or
  `'integration'` plus real evidence; no fabricated edges
  ([`docs/discovery/adr/0003-evidence-backed-graph.md:10`](../../discovery/adr/0003-evidence-backed-graph.md)).
- **No writes to `graph_*` tables** — the discovery layer states this invariant
  explicitly ([`docs/discovery/ARCHITECTURE.md:223`](../../discovery/ARCHITECTURE.md)).
  The graph's `reading` mode already covers notes/highlights
  ([`main/graph/constants.js:136-141`](../../../main/graph/constants.js)); trails
  remain a separate overlay.

### 10.2 Learn

- Convert to course (§7.2) via the existing course builder
  ([`main/learn/batch3/course-builder.js`](../../../main/learn/batch3/course-builder.js)).
- Reuse the roadmap DAG guard and readiness computation
  ([`main/learn/batch3/roadmap.js:217-244,391-460`](../../../main/learn/batch3/roadmap.js)).
- Curated alternative sequences and their caveat come from Kintel pathways
  ([`main/kintel/pathways.js:97-185`](../../../main/kintel/pathways.js)).
- Learn-specific IPC channel names are outside this contract — **VERIFY**.

### 10.3 Research Lab

- Question-generated suggestions use `batch5:ai-assistant:ask` (pinned,
  [`CONTRACT.md:179`](../CONTRACT.md)) with `ctx.ai` delegation and citations
  ([`CONTRACT.md:190-199`](../CONTRACT.md)).
- Generator internals: seven levels, retrieval-query seeds, real-evidence-id
  allowlist, honest "no literature retrieved" wording
  ([`main/research-lab/questions.js:54-72,552-567,808-847`](../../../main/research-lab/questions.js)).
- Batch 2's question notes are `lab_notes` rows of type `question`
  ([`main/research-lab/questions.js:1-23,907-972`](../../../main/research-lab/questions.js));
  a trail stores a reference id, not a duplicate row. No `lab_*` write from the
  trail feature. Research Lab's own IPC map is documented separately
  ([`docs/api/RESEARCH_LAB_IPC.md`](../../api/RESEARCH_LAB_IPC.md)) — **VERIFY**.

### 10.4 Book Intelligence

- Resolve chapter/page anchors and enrich labels with the existing structure
  and passage surfaces: `bookintel:structure:search`,
  `bookintel:passages:search`, `bookintel:structure:get` / `:rebuild`
  ([`main/bookintel/contracts.js:20-23`](../../../main/bookintel/contracts.js),
  [`docs/bookintel/API-MAP.md:18-23,62-65`](../../bookintel/API-MAP.md)).
- `bookintel:analytics:journey` gives per-book reading context
  ([`main/bookintel/contracts.js:36`](../../../main/bookintel/contracts.js),
  [`docs/bookintel/API-MAP.md:78`](../../bookintel/API-MAP.md)).
- Book Intelligence handlers return `{ ok, data, meta }` envelopes
  ([`main/bookintel/contracts.js:135-142`](../../../main/bookintel/contracts.js)),
  unlike Batch 5's plain values — callers must unwrap.
- Treat its reliability/confidence ladder as provenance, not as trail
  authority: `user` 1.0 down to `inferred` 0.45
  ([`main/bookintel/contracts.js:63-87`](../../../main/bookintel/contracts.js)).
  An inferred relation never becomes a user-authored trail edge without
  confirmation.

### 10.5 Reading Analytics

- Read-only context: `reading:summary`, `reading:document:state`,
  `reading:stats`, `reading:daily`, `reading:sessions`
  ([`main/reading/ipc.js:73-80`](../../../main/reading/ipc.js),
  [`docs/reading-intelligence.md:19-29`](../../reading-intelligence.md)). One shared
  read API is intentional so dashboards and features see identical numbers
  ([`main/reading/ipc.js:1-11`](../../../main/reading/ipc.js)).
- Authority is `reading_sessions` / `reading_day_stats` / `reading_page_stats`;
  `reading_history` and `page_visits` are navigation logs and are never read as
  reading time ([`docs/reading-intelligence.md:19-34`](../../reading-intelligence.md)).
  A trail must never write those tables or infer completion from dwell time.
- If trail activity is ever counted in an analytics dashboard, missing metric
  values must be excluded and the dashboard warns that figures under-report —
  never present a partial total as complete
  ([`main/ldr/analytics/index.js:12-16,35-37`](../../../main/ldr/analytics/index.js)).

## 11. Data dictionary

**CONTRACT** — new tables are `b5_`-prefixed and carry
`id INTEGER PRIMARY KEY AUTOINCREMENT`,
`created_at TEXT NOT NULL DEFAULT (datetime('now'))`, `updated_at TEXT`, and
`book_id INTEGER REFERENCES books(id) ON DELETE SET NULL` where they point at a
book; complex values are TEXT JSON with a documented schema
([`CONTRACT.md:92-99`](../CONTRACT.md)). The shared helper renders JSON columns
as `TEXT NOT NULL DEFAULT '{}'`
([`main/batch5/contract.js:105-107`](../../../main/batch5/contract.js)).
`b5_trail` is named in the contract; **`b5_trail_step` and `b5_trail_edge` are
MANUAL extensions** requested by this manual, not contract-pinned names. All
column names and JSON shapes below are **MANUAL** target design.

### 11.1 `b5_trail`

| Column | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | yes | Trail id. |
| `created_at` | TEXT (`datetime('now')`) | yes | Creation timestamp. |
| `updated_at` | TEXT | no | Last write timestamp. |
| `title` | TEXT | yes | Display title (`asString`, ≤ 200). |
| `description` | TEXT | no | Plain-text description. |
| `type` | TEXT | yes | `trail` \| `learning-path` (§7.1). |
| `origin` | TEXT | yes | `manual` \| `question` \| `ai` \| `imported`. |
| `subject` | TEXT | no | Subject used for question generation. |
| `source_trail_id` | INTEGER | no | Source trail for a saved learning path. |
| `root_step_id` | INTEGER | no | Preferred entry step (in-degree-zero hint). |
| `scope` | TEXT JSON | no | `{ level, bookIds }` used at generation time. |
| `settings` | TEXT JSON | no | `{ showOptional, theme, graphLayout }`. |
| `flags` | TEXT JSON | no | `{ archived, shared, convertedToCourse, needsReview }`. |
| `meta` | TEXT JSON | no | `{ version, generatedBy, generationStrategy, citations, caveat }`. |

No `book_id` column: a trail is multi-book; the FK lives on `b5_trail_step`.

### 11.2 `b5_trail_step`

| Column | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | yes | Step id. |
| `created_at` | TEXT (`datetime('now')`) | yes | Creation timestamp. |
| `updated_at` | TEXT | no | Last write timestamp. |
| `trail_id` | INTEGER FK → `b5_trail(id) ON DELETE CASCADE` | yes | Owning trail. |
| `book_id` | INTEGER FK → `books(id) ON DELETE SET NULL` | no | Referenced book; null after deletion. |
| `position` | INTEGER | yes | Sibling order among steps with the same parent; default 0. |
| `kind` | TEXT | yes | `passage` \| `chapter` \| `book` \| `question` \| `note` \| `milestone`. |
| `label` | TEXT | yes | Display label. |
| `location` | TEXT JSON | no | Normalized `parsePageRef` object (§5). |
| `note` | TEXT | no | User's trail note (AI prose never written here). |
| `completed` | INTEGER | yes | 0/1. |
| `completed_at` | TEXT | no | Completion timestamp. |
| `required` | INTEGER | yes | 0/1; optional steps excluded from progress. |
| `origin` | TEXT | yes | `manual` \| `question` \| `ai` \| `imported`. |
| `citations` | TEXT JSON | no | §6 citation array. |
| `meta` | TEXT JSON | no | `{ layout, questionLevel, evidenceIds, needsReview, noteRefs, conceptId, ai }`. |

`location` shape (all fields produced by
[`parsePageRef`](../../../main/batch5/contract.js)):

```json
{
  "bookId": 12,
  "page": 7,
  "chapter": "4. Stellar Structure",
  "section": "4.2 Nuclear burning",
  "quote": "…verbatim…",
  "rect": { "x": 0.12, "y": 0.31, "w": 0.4, "h": 0.06 },
  "note": null
}
```

`citations` shape (CONTRACT §6):

```json
[
  {
    "documentId": "doc_12",
    "title": "An Introduction to Modern Astrophysics",
    "page": 55,
    "chapter": "Nuclear Fusion",
    "section": "4.2",
    "quote": "…verbatim stored quote…",
    "confidence": 0.91,
    "source": "book"
  },
  {
    "documentId": null,
    "title": "Inference",
    "page": null,
    "chapter": null,
    "section": null,
    "quote": "Inference — not a book quotation",
    "confidence": 0.4,
    "source": "inference"
  }
]
```

### 11.3 `b5_trail_edge`

| Column | Type | Required | Meaning |
| --- | --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | yes | Edge id. |
| `created_at` | TEXT (`datetime('now')`) | yes | Creation timestamp. |
| `updated_at` | TEXT | no | Last write timestamp. |
| `trail_id` | INTEGER FK → `b5_trail(id) ON DELETE CASCADE` | yes | Owning trail. |
| `from_step_id` | INTEGER FK → `b5_trail_step(id) ON DELETE CASCADE` | yes | Source step. |
| `to_step_id` | INTEGER FK → `b5_trail_step(id) ON DELETE CASCADE` | yes | Target step. |
| `kind` | TEXT | yes | `next` \| `branch` \| `optional` \| `remedial`. |
| `origin` | TEXT | yes | `user` \| `suggestion` \| `imported`. |
| `label` | TEXT | no | Optional edge caption. |
| `confidence` | REAL | yes | 1 for user edges; < 1 for suggestions; default 1. |
| `evidence` | TEXT JSON | no | `{ source, reason, quote }` for suggestions. |

`UNIQUE (trail_id, from_step_id, to_step_id, kind)` — mirrors the graph's
uniqueness rule ([`main/graph/schema.js:52-65`](../../../main/graph/schema.js)).

### 11.4 Assembled example rows (illustrative, not recorded data)

```json
{
  "trail": { "id": 7, "title": "From stars to gravitational waves", "type": "trail", "origin": "manual", "subject": "astrophysics", "flags": { "archived": false, "shared": false, "convertedToCourse": false, "needsReview": false } },
  "steps": [
    { "id": 101, "trail_id": 7, "book_id": 12, "position": 0, "kind": "passage", "label": "S1 Astrophysics", "location": { "bookId": 12, "page": 1, "quote": null, "rect": null }, "completed": 1, "required": 1, "origin": "manual", "meta": { "layout": { "x": 0, "y": 0 } } },
    { "id": 102, "trail_id": 7, "book_id": 12, "position": 1, "kind": "chapter", "label": "S2 Nuclear Fusion", "location": { "bookId": 12, "page": 55, "chapter": "Nuclear Fusion" }, "completed": 0, "required": 1, "origin": "manual", "meta": { "layout": { "x": 220, "y": 0 } } },
    { "id": 103, "trail_id": 7, "book_id": 13, "position": 2, "kind": "book", "label": "B1 Thermodynamics primer", "completed": 0, "required": 0, "origin": "suggestion", "meta": { "needsReview": true } },
    { "id": 104, "trail_id": 7, "book_id": 14, "position": 3, "kind": "question", "label": "How do compact binaries emit gravitational waves?", "completed": 0, "required": 1, "origin": "question", "meta": { "questionLevel": "advanced", "evidenceIds": ["ev_91"] }, "citations": [] }
  ],
  "edges": [
    { "trail_id": 7, "from_step_id": 101, "to_step_id": 102, "kind": "next", "origin": "user", "confidence": 1 },
    { "trail_id": 7, "from_step_id": 101, "to_step_id": 103, "kind": "remedial", "origin": "user", "confidence": 1 },
    { "trail_id": 7, "from_step_id": 103, "to_step_id": 102, "kind": "optional", "origin": "user", "confidence": 1 },
    { "trail_id": 7, "from_step_id": 102, "to_step_id": 104, "kind": "branch", "origin": "suggestion", "confidence": 0.6, "evidence": { "source": "research-lab", "reason": "retrieved evidence mentions compact binaries" } }
  ]
}
```

**Note:** the example abbreviates optional JSON columns; real rows contain all
columns from §11.2 and §11.3. It is illustrative JSON, not a claim about
persisted data.

## 12. Op reference

Transport (**CONTRACT** — [`CONTRACT.md:146-160`](../CONTRACT.md)): the renderer
calls `window.batch5.call(op, payload)`, which invokes `batch5:call`. The main
registry validates `op` against a whitelist built from registered feature
modules; unknown ops reject with `Unknown batch5 op`. `window.batch5.onEvent`
subscribes to `batch5:event`; `window.batch5.ready()` reports readiness.

### 12.1 Pinned trail ops

| Op | Purpose | Notes |
| --- | --- | --- |
| `batch5:reading-trails:list` | List trails (optionally filtered). | **CONTRACT** name at [`CONTRACT.md:182`](../CONTRACT.md). Parameter/return shapes **VERIFY**. |
| `batch5:reading-trails:upsert` | Create or update a trail, steps and edges. | **CONTRACT** name. Plain value on success; throw on invalid input; benign failure may use an envelope ([`CONTRACT.md:105-106`](../CONTRACT.md)). |
| `batch5:reading-trails:graph` | Return the assembled DAG (nodes, edges, progress). | **CONTRACT** name. Exact payload **VERIFY**. |

Only these three names are pinned. Any other channel with the
`batch5:reading-trails:` prefix must be implemented by the core agent and
included in the registry to be callable.

### 12.2 Proposed (NOT pinned — PENDING / VERIFY)

| Op | Purpose |
| --- | --- |
| `batch5:reading-trails:get` / `:remove` | Fetch one trail / delete a trail and its steps/edges. |
| `:addStep` / `:updateStep` / `:removeStep` | Step CRUD. |
| `:reorderSteps` | Dense sibling renumbering (§6). |
| `:addEdge` / `:updateEdge` / `:removeEdge` | Edge CRUD with DAG guard. |
| `:complete` | Toggle a step's completion. |
| `:suggest` / `:acceptSuggestion` | Question/AI suggestions and explicit acceptance (§4). |
| `:saveAsPath` | Snapshot as a learning path (§7.1). |
| `:convertToCourse` | Additive Learn conversion (§7.2). |
| `:export` | JSON/Markdown/CSV export (§8). |

### 12.3 Cross-feature ops consumed (CONTRACT names)

| Op | Used for |
| --- | --- |
| `batch5:workspace-tabs:list` / `:openAt {bookId, page, quote, pane}` | Pick a book and navigate a step ([`CONTRACT.md:172-173`](../CONTRACT.md)). |
| `batch5:bookmarks:list` / `:upsert` / `:navigate` | Bookmark picker / navigation ([`CONTRACT.md:180`](../CONTRACT.md)). |
| `batch5:selection-toolbar:capture` / `:list` | Capture a passage as a step ([`CONTRACT.md:178`](../CONTRACT.md)). |
| `batch5:cross-links:suggest` / `:link` / `:neighbors` | Confirm cross-book links ([`CONTRACT.md:178`](../CONTRACT.md)). |
| `batch5:sticky-notes:list` / `:upsert` / `:remove` | Attach a step note by reference ([`CONTRACT.md:176`](../CONTRACT.md)). |
| `batch5:ai-assistant:ask {scope, question, mode, selectionRef}` | Question-generated suggestions with citations ([`CONTRACT.md:179`](../CONTRACT.md)). |

### 12.4 Caller rules

- Treat every `call` as potentially rejected (app closing, modal error) and
  degrade quietly with an in-memory fallback where sensible
  ([`CONTRACT.md:162-163`](../CONTRACT.md)).
- Register only this feature's namespaced channels; a second `ipcMain.handle`
  on an occupied channel throws at runtime ([`CONTRACT.md:107`](../CONTRACT.md)).
- Use `window.Batch5Util` helpers instead of duplicating them
  ([`CONTRACT.md:141-144`](../CONTRACT.md)).
- `init(ctx)` is idempotent and safe when the reader is closed; `destroy()`
  removes all created DOM and listeners ([`CONTRACT.md:131-139`](../CONTRACT.md)).

## 13. Accessibility notes

Scoped DOM, escaped untrusted text and no global IDs are **CONTRACT**
requirements ([`CONTRACT.md:133-139`](../CONTRACT.md)). The bindings below are
**MANUAL** targets, **PENDING** until renderer verification:

| Action | Binding | Accessibility note |
| --- | --- | --- |
| Focus a step | `Tab` in topological order | Visible focus ring; `aria-label` names position, kind, title and completion. |
| Mark active step | Navigation | `aria-current="step"` on the active node. |
| Toggle completion | `Space` on the focused step | `role="checkbox"` + `aria-checked`; announce via a live region. |
| Reorder | `Alt+ArrowUp` / `Alt+ArrowDown`, or "Move up"/"Move down"/"Move before…" buttons | Full keyboard alternative to drag; announce new position. |
| Connect / edit edge | `C` on a focused step, then choose target and kind | Edge list is a focusable table; no pointer-only gesture. |
| Delete step / edge | `Delete` / `Backspace` when focused | Confirm for a step with incident edges; announce detachment. |
| Pan / zoom graph | Arrow keys / `+`, `-`, `0` (reset) | Provide the same operations as buttons; never pointer-only. |

Additional requirements (MANUAL):

- Every edge kind is distinguished by **line style + text label + accessible
  name**, never by colour alone; check contrast with the paper/ink palette.
- The interactive graph has an equivalent, focusable adjacency list (step rows
  with edge-kind chips and edit/remove buttons). SVG edges are not themselves
  focus targets.
- Respect `prefers-reduced-motion: reduce`: layout tweening becomes instant
  (§9).
- No keyboard trap; Escape closes an edge picker and restores focus to the
  originating step.
- Do not restyle the protected page-turn or PanelUI selectors
  ([`CONTRACT.md:12`](../CONTRACT.md); repository `AGENTS.md` invariants 1–4).

## 14. Migration and rollback

**CONTRACT** — `migrate(db)` is idempotent `CREATE TABLE IF NOT EXISTS` only and
must not `ALTER` any pre-existing table ([`CONTRACT.md:83,91-93`](../CONTRACT.md)).
No existing file may be edited except the coordinator's four seam files
([`CONTRACT.md:1-5,64-68`](../CONTRACT.md)).

- **Migration (MANUAL, PENDING).** Create `b5_trail`, then `b5_trail_step`, then
  `b5_trail_edge` (foreign-key order), with `CREATE INDEX IF NOT EXISTS` for
  `trail_id` and edge endpoints. Re-running migration is a no-op. No
  `PRAGMA user_version`; if a version marker is needed, use a `library_state` key
  such as `b5.reading-trails.schema`, following the graph schema's precedent
  ([`main/graph/schema.js:100-124`](../../../main/graph/schema.js)).
- **Additive activation.** The feature becomes live through registration lines
  owned by the coordinator (`main/batch5/index.js`,
  `renderer/batch5/bootstrap.js`, preload/IPC seam). This matches the repo's
  reversible-subsystem precedent
  ([`docs/ldr/architecture.md:94-99`](../../ldr/architecture.md)).
- **Rollback.** Remove only those registration lines. The `b5_*` rows and
  feature directories remain inert on disk; no existing data is lost and no
  pre-existing schema is changed. Do **not** delete or rename files belonging to
  other features, and perform no destructive git operations
  ([`CONTRACT.md:16-18`](../CONTRACT.md)). An optional explicit cleanup may drop
  only the three `b5_trail*` tables — never `graph_*`, `learn3_*`, `lab_*` or
  `reading_*`.
- **Data safety.** Deleting a book nulls `b5_trail_step.book_id`
  (`ON DELETE SET NULL`); the step label/note and edges survive, but its
  `location` is stale and must not be navigated. Deleting a trail cascades to
  its steps and edges (new tables only).
- **Cross-subsystem writes.** Conversion to course must go through Learn's
  public service/IPC (§7.2); it must not issue DDL or direct writes into Learn,
  Book Intelligence, Research Lab or Reading tables.

## 15. Acceptance matrix — CONTRACT §9 feature 50

Source: [`CONTRACT.md:254-257`](../CONTRACT.md). At authoring time **all
implementation rows are PENDING** (no batch-5 reading-trails source existed).
"Documented" points to the section of this manual that specifies the behavior.

| # | Criterion (from §9) | Documented | Status |
| --- | --- | --- | --- |
| 1 | manual trails | §3 | PENDING — create/edit/connect flow verify |
| 2 | question-generated trails | §4 | PENDING — `ctx.ai` delegation + seven levels + citations verify |
| 3 | multi-book | §5, §11.1 | PENDING — `book_id` on steps only; no single trail book |
| 4 | chapters / pages | §5, §11.2 `location` | PENDING — `parsePageRef` reuse; normalized rects |
| 5 | notes / complete / reorder | §6 | PENDING — never-overwrite + dense renumber verify |
| 6 | save as learning path | §7.1 | PENDING — no pinned op |
| 7 | convert to course | §7.2 | PENDING — base `courseId` requirement unresolved |
| 8 | export / share | §8 | PENDING — no pinned op or format |
| 9 | interactive graph | §9 | PENDING — scoped DOM, typed edges, adjacency equivalent |
| 10 | branching (DAG not just list) | §2 | PENDING — self-edge/cycle/ownership guards |
| 11 | integrate KG / Learn / Research Lab / Book Intelligence / analytics | §10 | PENDING — read-only surfaces; no `graph_*` writes |
| 12 | `b5_trail` table + namespaced ops | §11.1, §12.1 | CONTRACT table/op names fixed; implementation PENDING |
| 13 | `b5_trail_step`, `b5_trail_edge` dictionaries | §11.2, §11.3 | MANUAL extension; PENDING |
| 14 | scoped DOM / escaped text / clean destroy | §9, §12.4, §13 | PENDING — renderer contract verify |
| 15 | idempotent migration / rollback | §14 | PENDING — DDL not observed |

## 16. Pending items, stated plainly

- No `main/batch5/reading-trails/**`, `renderer/batch5/reading-trails/**` or
  `test/batch5/reading-trails/**` files existed at authoring time. Every
  **PENDING** row above is unverified, not a claim of delivery.
- The contract pins the table `b5_trail` and three op names only. The step/edge
  tables, all JSON shapes, all additional ops, export formats and visual tokens
  are this manual's specification for the implementing agents and must be
  confirmed against the shipped code.
- Conversion to course is blocked on a host `courseId` in `learn_courses`
  ([`main/learn/batch3/course-builder.js:283-297`](../../../main/learn/batch3/course-builder.js));
  the Batch 5 contract defines no conversion op. Unresolved — **VERIFY**.
- Exact IPC channels for Knowledge Graph, Learn, Research Lab, Book
  Intelligence and Reading Analytics are outside this contract and are marked
  **VERIFY**; no channel name in §10 should be treated as installed by this
  feature.
- The worked astrophysics DAG and its rows are illustrative examples, not
  recorded user data.
- This docs lane **did not modify** any file outside
  `docs/batch5/reading-trails/**`. All cited subsystem files were read only for
  grounding.

## 17. Sources read (no changes made)

| File | What this manual took from it |
| --- | --- |
| [`docs/batch5/CONTRACT.md`](../CONTRACT.md) | Binding ownership, additive-only invariant, table naming, op names, location-reference rule, source-grounding rule, renderer/IPC contracts, feature-50 acceptance list (lines 1–261). |
| [`main/batch5/contract.js`](../../../main/batch5/contract.js) | `asId`/`asString`/`asJson`/`clamp`/`uid`/`now`, `parsePageRef` normalization, `jsonColumn`, `FEATURES` including `reading-trails` (lines 9–127). |
| [`main/graph/constants.js`](../../../main/graph/constants.js) | Node/edge kinds, edge origins and confidence floors, `reading` graph mode (lines 18–180). |
| [`main/graph/schema.js`](../../../main/graph/schema.js) | `graph_edges` uniqueness/evidence columns, `graph_layout`, version marker in `library_state` (lines 34–124). |
| [`docs/discovery/adr/0003-evidence-backed-graph.md`](../../discovery/adr/0003-evidence-backed-graph.md) | Existing graph globals and the no-fabricated-edges invariant (line 10). |
| [`docs/discovery/ARCHITECTURE.md`](../../discovery/ARCHITECTURE.md) | "Existing knowledge graph globals/DB untouched" invariant (line 223). |
| [`main/learn/batch3/course-builder.js`](../../../main/learn/batch3/course-builder.js) | Grounded generation, `assertGrounded`, chapter page ranges, dense reorder, required existing `courseId` (lines 283–325, 375–384, 441–605, 763–789). |
| [`main/learn/batch3/roadmap.js`](../../../main/learn/batch3/roadmap.js) | DFS `hasPath`/`assertNoCycle`, node ownership check, progress rule, reorder validation (lines 154–161, 217–244, 391–460, 583–607). |
| [`main/kintel/pathways.js`](../../../main/kintel/pathways.js) | Multiple alternative prerequisite paths, cycle reporting, caveat (lines 97–185). |
| [`main/research-lab/questions.js`](../../../main/research-lab/questions.js) | Seven question levels, gravitational-wave query seeds, real-evidence-id filtering, `lab_notes` question rows, honest no-literature wording (lines 54–72, 552–567, 808–847, 907–972). |
| [`main/bookintel/contracts.js`](../../../main/bookintel/contracts.js) | Structure/passage/analytics journey channels, reliability ladder, `{ok,data,meta}` envelopes (lines 7–48, 63–87, 135–142). |
| [`docs/bookintel/API-MAP.md`](../../bookintel/API-MAP.md) | Service factories and preload method names for structure, passages and analytics (lines 18–23, 62–65, 78). |
| [`main/ldr/analytics/index.js`](../../../main/ldr/analytics/index.js) | Incomplete-metrics honesty and CSV formula-injection guard (lines 12–16, 35–37, 385–393). |
| [`main/reading/ipc.js`](../../../main/reading/ipc.js) | `reading:*` read surface and plain-value mutation convention (lines 1–11, 73–80). |
| [`docs/reading-intelligence.md`](../../reading-intelligence.md) | Analytics authority, read-only consumption rule, navigation logs vs reading time (lines 19–34). |
| [`docs/batch5/sticky-notes/README.md`](../sticky-notes/README.md) | Sibling house style, normalized anchoring and book-deletion data-safety precedent (lines 1–10, 187–213, 441–464). |
| [`docs/ldr/architecture.md`](../../ldr/architecture.md) | Reversible additive-subsystem activation precedent (lines 94–99). |
