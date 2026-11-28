# FlipBook Batch 3 — Architecture

**Status:** Interface-level design. The two Cluster 1 code artifacts I could verify on disk are
`main/learn/batch3/contracts.js` and `main/learn/batch3/schema.js`; the remaining engines,
`service.js`, `ipc.js`, the preload bridge and `renderer/learn/batch3/` were **not present** at the
time of writing and are marked PLANNED below. Every statement about existing code cites a file I
read. No performance number, coverage figure or completed behaviour is asserted.

**Evidence basis:** `docs/learn-batch3/00-MASTER-PLAN.md`, `docs/learn-batch3/API.md`,
`LEARN_SECTION_IMPLEMENTATION_REPORT.md` §§2–5, and the source files named in each section.

---

## 1. Context and constraints

Batch 3 adds ten advanced learning features (F21–F30 in the master plan §3) on top of the shipped
Learn section. The constraints are binding, not preferences:

1. **Additive only.** "Batch 1 and 2 behaviour is immutable. No existing table is altered or
   dropped" (master plan §1.1). The base schema is `main/store.js:6-492`; `migrate()` at
   `main/store.js:834-1026` performs the only permitted `ALTER TABLE books/folders/categories`
   changes, and `createStore()` at `main/store.js:1028-1042` sets `journal_mode = WAL`,
   `foreign_keys = ON` (`:1033-1034`) then calls `migrate()` and `db.exec(SCHEMA)`. Batch 3 does
   not add another `ALTER` and does not touch this function.
2. **Books are referenced, never copied.** "New rows reference `books.id`; no new table stores a
   PDF path, title or page image" (master plan §1.2). `main/learn/batch3/schema.js:22-26` restates
   this and implements it with `book_id INTEGER REFERENCES books(id) ON DELETE CASCADE`.
3. **The existing 41 `learn:*` channels are immutable.** They are enumerated in
   `LEARN_SECTION_IMPLEMENTATION_REPORT.md` §6; `main/learn/ipc.js` is a live subsystem and a second
   `ipcMain.handle` on an occupied channel throws at startup. Batch 3 uses only the `learn3:*`
   namespace (API.md §1; master plan §3).
4. **Dirty working tree is operator work.** The only shared files the coordinator may edit are
   `main/ipc.js`, `preload.js`, `renderer/index.html`, `renderer/app.js`, `renderer/library.js`,
   `renderer/store.js`, `renderer/learn/learn-view.js`, `package.json` (master plan §4). Subagents
   create new files only. Nothing in this document authorises a revert.
5. **Grounding is mandatory** (master plan §1.4). `main/learn/batch3/contracts.js:685-737`
   enforces it with `assertGrounded` and `assertNoFabrication`.
6. **Honest assessment** (master plan §1.5): reading time is never understanding; unverifiable
   answers are labelled, not scored.
7. **Existing application invariants survive.** `AGENTS.md` requires
   `renderer/leon-vasari-effects.{css,js}` to stay linked, PanelUI and the settings ecosystem to
   pass their suites, and `renderer/tabs/document-pane.js` (St.PageFlip) to remain free of outer
   click interceptors. Batch 3 adds no click interceptor and no new npm dependency.

### Engine contract (locked)

Every engine exports a factory
`createXxxEngine({ db, contracts, grounding, now = () => new Date(), ai = null })`; mutating
methods return `{ok, ...}` or a typed error; generated artifacts carry `sources`; assessment
results carry `verified` and `confidence`; writes stay inside `learn3_*` tables or `userData/learn3`
(master plan §6; API.md §3.1 `createLearn3Service({ db, contracts, grounding, userData, ai = null, now })`).
`ai = null` means offline deterministic mode, not failure (API.md §1.3).

---

## 2. Component topology

```mermaid
flowchart TB
  subgraph RENDERER["Renderer — sandbox, no Node, no SQLite"]
    LR["Existing Learn surfaces<br/>renderer/learn/*.js<br/>(report §7)"]
    NEWUI["New surfaces PLANNED<br/>renderer/learn/batch3/<br/>dashboard · course · concept · tutor ·<br/>visualizer · exam · roadmap"]
    IQ["Existing quiz UI<br/>renderer/intelligence/quiz.js"]
    PRE["preload.js bridge (coordinator-owned)<br/>flipbook.learn → existing 41 channels<br/>flipbook.learn3 → NEW namespace"]
  end

  subgraph MAIN["Main process"]
    IPC["main/ipc.js (coordinator-owned)<br/>registers Learn + learn3:*"]
    L3IPC["main/learn/batch3/ipc.js — PLANNED"]
    L3SVC["main/learn/batch3/service.js — PLANNED<br/>sole composition root"]
    ENG["Engines PLANNED<br/>course-builder · adaptive · tutor · mastery ·<br/>recall · spaced · exam · visualizer ·<br/>formula · roadmap · analytics"]
    CORE["main/learn/batch3/contracts.js — VERIFIED<br/>enums, validators, sourceRef,<br/>assertGrounded / assertNoFabrication"]
    GROUND["main/learn/batch3/grounding.js — PLANNED<br/>sourceRef adapter over existing indexes"]
    STORE3["main/learn/batch3/store.js — PLANNED<br/>persistence over learn3_* only"]
    SCHEMA3["main/learn/batch3/schema.js — VERIFIED<br/>ensureBatch3Schema(db) → {version, applied}"]
    LEGACY["main/learn/{index,service,ipc,store,transfer}.js<br/>Batch 2 — READ-ONLY from Batch 3"]
  end

  subgraph REUSE["Reused Batch 1/2 engines — not reimplemented"]
    SEARCH["main/search/**<br/>createSearchService, createSearchEngine,<br/>semantic vectors, extractDocument"]
    AI["main/ai/**<br/>buildEvidence, finalizeAnswer,<br/>buildMultiSources, createAiService"]
    KINTEL["main/kintel/**<br/>createKintelService / createKintelStore<br/>ki_concepts, ki_mastery, ki_edges"]
    KNOW["main/knowledge/**<br/>createKnowledgeService, pathways(),<br/>knowledge_concepts / _pathways / _steps"]
    INTEL["main/intelligence/**<br/>quiz.js engine, intelligence_quiz_*"]
    GRAPH["main/graph/**<br/>createGraphService, getGraphService"]
    NOTE["main/journal/** + main/workspace/store.js<br/>notebook notes, refs, events"]
    LDR["main/ldr/context/index.js<br/>createContextBuilder / buildContext"]
    DOC["main/doc-extractor.js + main/text/**<br/>sanitizeText, extraction, reader text"]
    OFFLINE["main/offline.js + main/scheduler.js<br/>offline copies, generic task scheduling"]
  end

  subgraph SQLITE["Single shared database — store.getDb()"]
    NEW3["NEW learn3_* tables (22)<br/>meta, courses, modules, chapters, concepts,<br/>concept_prereqs, concept_sources, questions,<br/>assessments, attempts, mastery, decks, cards,<br/>reviews, exams, exam_questions, formulas,<br/>visualizations, roadmap_nodes/edges, events, settings"]
    BASE["base: books, book_page_texts,<br/>book_search_fts (main/store.js:6-492)"]
    IDX["sx_doc, sx_chunk, sx_chunk_fts,<br/>sx_term, sx_cooc (main/search/schema.js:28-124)"]
    KIDB["ki_concepts, ki_mastery, ki_edges,<br/>ki_feedback, ki_events (main/kintel/schema.js:32-140)"]
    KBDB["knowledge_concepts, knowledge_pathways,<br/>knowledge_pathway_steps (main/knowledge/schema.js:124-158)"]
    IQDB["intelligence_quiz_sessions/_questions/<br/>_answers/_gaps (main/intelligence/schema.js:25-81)"]
    LDB["learn_* (Batch 2)<br/>main/learn/schema.js:29-125"]
  end

  LR --> PRE
  NEWUI --> PRE
  IQ --> PRE
  PRE <--> IPC
  IPC --> L3IPC
  IPC --> LEGACY
  L3IPC --> L3SVC
  L3SVC --> ENG
  L3SVC --> CORE
  ENG --> CORE
  ENG --> GROUND
  ENG --> STORE3
  STORE3 --> SCHEMA3
  GROUND --> SEARCH
  GROUND --> AI
  GROUND --> DOC
  STORE3 --> NEW3
  NEW3 -.FK by id/slug.-> BASE
  NEW3 -.FK by slug.-> KIDB
  NEW3 -.FK by pathway id.-> KBDB
  NEW3 -.FK by question id.-> IQDB
  NEW3 -.FK by course id.-> LDB
  SEARCH --> IDX
  KINTEL --> KIDB
  KNOW --> KBDB
  INTEL --> IQDB
  ENG -.read-only reuse.-> KINTEL
  ENG -.read-only reuse.-> KNOW
  ENG -.read-only reuse.-> INTEL
  ENG -.read-only reuse.-> GRAPH
  ENG -.read-only reuse.-> LDR
  ENG -.read-only reuse.-> NOTE
  ENG -.read-only reuse.-> OFFLINE
  AI --> SEARCH
  AI --> DOC
```

Dependency direction is one-way: renderer → preload → IPC → service → engines → grounding/store.
Engines never import Electron, `preload.js` or a renderer module. Only `service.js` composes other
modules; lower layers receive dependencies by injection. This keeps the whole subsystem inert when
the coordinator's registration lines are removed — the same rollback property documented for the
LDR bridge (`docs/ldr/architecture.md`) and the Batch 2 Learn subsystem (report §2).

---

## 3. Reuse vs new tables

**Rule:** Batch 3 reuses canonical records and indexes; `learn3_*` rows hold only *new learning
state* — versioned courses, adaptive estimates, per-card FSRS state, exam sessions, attempts and
derived statistics. A concept is stored as a `concept_key` referencing `ki_concepts.slug`; a book is
stored as `book_id` referencing `books.id`; a course may reference `knowledge_pathways.id`; a
question may reference `intelligence_quiz_questions.id`. No label, PDF path, page image, passage
text or canonical concept row is copied into `learn3_*`.

This is not a proposal: it is already encoded in the locked schema
(`main/learn/batch3/schema.js:14-26`).

| Feature | Existing record/engine reused (verified) | New `learn3_*` state | Reference key |
|---|---|---|---|
| F21 course builder | `learn_courses` (Batch 2, `main/learn/schema.js:84-99`); `knowledge_pathways` + `knowledge_pathway_steps` (`main/knowledge/schema.js:137-158`); `createPathwayGenerator` / `persist` (`main/knowledge/pathway.js:461,611`) | `learn3_courses` (version, `user_edited`, objective), `learn3_modules`, `learn3_chapters` (`schema.js:42-92`) | `course_id → learn_courses.id`, `pathway_id → knowledge_pathways.id` (`schema.js:44-45`) |
| F22 adaptive | `ki_concepts` (`main/kintel/schema.js:32-49`), `ki_mastery` (`:121-127`), `knowledge_concepts` (`main/knowledge/schema.js:124-133`) | `learn3_concepts` confidence/difficulty/prereqs, `learn3_concept_prereqs` (`schema.js:94-123`) | `concept_key → ki_concepts.slug` (`schema.js:95`) |
| F23 Socratic tutor | `main/search/**` + `main/ai/evidence.js:209` `buildEvidence` + `main/ai/citations.js:59` `finalizeAnswer` + `createAiService.ask` (`main/ai/service.js:260`) | No tutor-conversation table in the locked schema; tutor state is passed through the service and `learn3_events` | `sources_json` source refs only |
| F24 mastery | `ki_mastery` reader state + `MASTERY_STATES` (`main/kintel/contracts.js:52`); `LEARNING_TO_MASTERY` (`main/learn/batch3/contracts.js:129-137`) | `learn3_mastery` derived counters/streak/ease (`schema.js:196-213`) | `concept_key → learn3_concepts.concept_key` |
| F25 recall | `intelligence_quiz_gaps` (`main/intelligence/schema.js:74-81`); `quiz.js` `answerQuestion` (`:549`) | `learn3_questions`, `learn3_assessments`, `learn3_attempts` (`schema.js:140-194`) | `quiz_question_id → intelligence_quiz_questions.id` (`schema.js:143`) |
| F26 spaced repetition | No FSRS implementation exists in the tree I read; `main/scheduler.js:84` is a generic task scheduler, **not** spaced repetition | `learn3_decks`, `learn3_cards`, `learn3_reviews` with `stability`, `difficulty`, `fsrs_state_json`, `scheduled_at` (`schema.js:215-258`) | `concept_key`, `card_id` |
| F27 exam | `intelligence_quiz_sessions/_questions/_answers` (`main/intelligence/schema.js:25-71`) and the `quiz.js` engine | `learn3_exams`, `learn3_exam_questions` (`schema.js:260-287`) | `question_id → learn3_questions.id` |
| F28 visualizer | `main/graph/index.js:187` `snapshot`, `:310` `expand`; `main/knowledge/service.js:405` `map` | `learn3_visualizations` config only (`schema.js:307-318`) | `concept_key` |
| F29 formula | `sx_chunk` passages (`main/search/schema.js:58-66`) as evidence; `main/ai/citations.js` for verification | `learn3_formulas` LaTeX, variables, units, assumptions, derivation, sources (`schema.js:289-305`) | `concept_key` |
| F30 roadmap | `ki_edges` (`main/kintel/schema.js:54-69`), `knowledge_pathway_steps` (`main/knowledge/schema.js:148-158`) | `learn3_roadmap_nodes`, `learn3_roadmap_edges` (course-local layout only, `schema.js:320-346`) | `concept_key`, `parent_id` |

The locked vocabulary is in `main/learn/batch3/contracts.js`: `SCHEMA_KEYS` at `:143-166` maps
logical names to physical `learn3_*` tables, so engines must not hard-code table names;
`LEARNING_STATES` at `:105-107`, `MASTERY_STATES` inherited from kintel at `:67`, and the explicit
fine→coarse map `LEARNING_TO_MASTERY` at `:129-137` are the only sanctioned state vocabulary.

---

## 4. Data flow

```mermaid
flowchart LR
  A["Grounded search hits<br/>grounding.search()"] --> B["Course generation<br/>course-builder.js"]
  B --> C["Versioned course<br/>learn3_courses / _modules / _chapters"]
  C --> D["Concepts<br/>learn3_concepts by ki_concepts.slug"]
  D --> E["Questions / cards<br/>learn3_questions, learn3_cards"]
  E --> F["Attempts / reviews<br/>learn3_attempts, learn3_reviews"]
  F --> G["Mastery<br/>learn3_mastery derived stats<br/>ki_mastery reader state (never written by Batch 3)"]
  G --> H["Scheduler<br/>spaced.js → next review"]
  H --> I["Dashboard / roadmap / exam<br/>renderer/learn/batch3/*"]
  G --> I
```

Step by step:

1. **Grounding first.** `grounding.search()` wraps the existing indexed passage search
   (`main/search/engine.js:314`, results with `snippet` at `:663-669`). Each hit is mapped to the
   shared `SourceRef { bookId, chapter, page, passageId, quote }` (API.md §1.2). If no passage is
   found, generation skips the item and emits `no-source` rather than composing a plausible answer
   (API.md §1.3).
2. **Course → modules → chapters.** Generated rows are written as version 1 with
   `status = 'draft'`; `user_edited` starts at 0 (`schema.js:51,69`). The existing pathway steps stay
   in `knowledge_pathway_steps`; Batch 3 keeps only its own version/order/objective.
3. **Concepts.** Identity is the kintel slug; `learn3_concepts` stores difficulty, confidence and
   course-local prerequisites. Canonical label, provenance and review status remain in
   `ki_concepts` (`main/kintel/schema.js:32-47`).
4. **Questions and cards.** A question may reuse an existing quiz question by id; otherwise it
   carries `sources_json` and `verified = 0` until verification (`schema.js:140-156`).
5. **Attempts.** `learn3_attempts` records `correctness`, `verified`, `confidence_before`,
   `confidence_after`, `time_spent` (`schema.js:178-191`). `time_spent` is an exposure measure and
   is never converted into mastery (§6).
6. **Mastery and scheduling.** `learn3_mastery` holds derived statistics; `learn3_reviews` holds
   per-card FSRS state. The scheduler reads both and writes the next `scheduled_at`.

### Where edits and manual overrides enter

| Entry point | Effect | Locked enforcement |
|---|---|---|
| Course/module `user_edited` flag (`schema.js:51,70`) | A regenerated version must not overwrite an edited row | `contracts.js` normalisers and the owning engine must preserve the flag; coordinator acceptance gate |
| `user_created` on questions (`schema.js:152`) | User-authored question is never replaced by generated content | `schema.js` CHECK column; engine rule |
| `ki_feedback` append-only (`main/kintel/schema.js:73-81`) | Reader decisions accumulate; later actions do not erase earlier ones | schema comment `:71-72`; `FEEDBACK_ACTIONS` (`main/kintel/contracts.js:47-49`) |
| `knowledge_identity_overrides` (`main/knowledge/schema.js:160-167`) | Existing reader corrections to inferred identity remain authoritative | store rejects anything outside three actions |
| `ki_mastery` (`main/kintel/schema.js:119-127`) | Reader's coarse mastery state; absence means `unexplored` | Batch 3 reads, never writes |
| Batch 2 `learn_progress` (`main/learn/schema.js:111-124`) | Manual completion wins: `max(manual, reader)` (report §4) | existing `store.js` behaviour; untouched |
| `learn3_settings` (`schema.js:359-363`) | Batch 3 settings; no other subsystem's settings key is reused | isolated key-value table |

---

## 5. Socratic tutor sequence

```mermaid
sequenceDiagram
  participant U as Learner (renderer)
  participant P as preload / ipc.js
  participant S as service.js (PLANNED)
  participant T as tutor.js (PLANNED)
  participant G as grounding.js (PLANNED)
  participant X as search + ai evidence (existing)
  participant A as AI provider / null (injected)
  participant C as ai/citations.js finalizeAnswer (existing)

  U->>P: learn3:tutor.message(utterance, conceptKey?)
  P->>S: invoke (structured-cloneable args)
  S->>T: message(input)
  T->>G: search(utterance, scope)
  G->>X: createSearchService.search / engine.search over sx_chunk
  X-->>G: ranked passages (bookId, page, text)
  G-->>T: SourceRef[] (no passage -> NO_SOURCE, no fabrication)
  alt grounded passages exist
    T->>X: buildEvidence(index, search, {question, topK}) (main/ai/evidence.js:209)
    X-->>T: {sources, scope, intent, mode}
    T->>T: buildMessages(question, sources, history) (main/ai/evidence.js:416)
    alt ai available
      T->>A: createAiService.ask / provider completion (main/ai/service.js:260)
      A-->>T: candidate prose (may contain [S#] markers)
    else ai === null or provider unavailable
      T->>T: deterministic Socratic prompts from retrieved passages only
      Note over T: Offline mode is a first-class path (API.md §1.3);<br/>no provider is required to answer from indexed text
    end
    T->>C: finalizeAnswer({text, sources}) (main/ai/citations.js:59)
    C-->>T: {text, citations, insufficient, usedSourceIds, unverifiedQuotes, warnings}
    alt insufficient === true
      T-->>S: honest miss + INSUFFICIENT_EVIDENCE_SENTENCE (contracts.js:86)
    else cited
      T-->>S: text + citations whose page/span came from retrieval, not the model
    end
  else no passages
    T-->>S: NO_SOURCE event + explicit "no source" (API.md §1.3)
  end
  S-->>P: envelope
  P-->>U: grounded response with clickable source refs, or honest miss
```

The CitationManager (`main/ai/citations.js:4-19`) is the reason a page number cannot be invented:
model-authored `[p. 42]` is stripped at `:66`, unknown `[S9]` is removed at `:67-77`, and an answer
with no surviving citations is withheld at `:115-126`. Batch 3 must call that gate; it must not
reimplement citation parsing.

---

## 6. Failure and degradation

| Condition | Behaviour | Evidence / owner |
|---|---|---|
| **AI absent** (`ai = null`, no provider configured) | Deterministic mode: courses/questions/tutor still generated from indexed passages; no provider call, no new dependency. An explicitly required live call returns `AI_UNAVAILABLE`. | API.md §1.3 error code `:76`; master plan §6 `ai = null`; `main/ai/service.js:109` `getSettings()` / `:448-454` consent gates |
| **Extraction incomplete** | `extractDocument` reports `unavailable` and `blankPages` (`main/search/extract.js:413-423`); `SUPPORTED_FORMATS` at `:428-432`. A source with no passage is skipped and counted; it is never paraphrased from a filename. Doc text is untrusted and sanitized (`main/doc-extractor.js:7-8,24`). | grounding.js / course-builder.js owners |
| **Unverifiable answer** | `verified = false`, `unverifiable = true`, `confidence = 0`, no score (API.md §1.2 `Assessment`); `finalizeAnswer` withholds the answer when citations empty (`main/ai/citations.js:115-126`); `assertNoFabrication` refuses to present it as fact (`main/learn/batch3/contracts.js:726-737`). | tutor / exam / formula owners |
| **Offline** | No network is required for local retrieval; `main/offline.js:285` `createOfflineDownloader`, `:255` `offlineUsage`, `:135` `checkIntegrity` cover locally cached copies. No remote-only source is silently treated as local. | `main/offline.js` |
| **Missing schema on first launch** | `ensureBatch3Schema(db)` is idempotent (`main/learn/batch3/schema.js:399-407`) and follows the house style of `ensureLearnSchema` (`main/learn/schema.js:134-142`). | database-expert (landed) |
| **Renderer module missing** | Batch 2 precedent: render an "unavailable" panel rather than an empty page (report §14). | coordinator / frontend owner |
| **Concurrent windows** | Batch 2 precedent: broadcast `learn:changed` and re-fetch, never optimistic DOM patch (report §6, §14). Batch 3 uses a separate `learn3:*` broadcast (API.md §2.13). | coordinator |
| **Generic task load** | `main/scheduler.js` can throttle unrelated background work (`:383 schedule`, `:475 cancel`, `:534 setNetworkState`); it is not the spaced-repetition scheduler. | spaced.js owner |

---

## 7. Vocabulary boundaries (open item)

Three mastery vocabularies coexist, and conflating them would be a correctness bug:

- `main/kintel/contracts.js:52` — `MASTERY_STATES = ['unexplored','partial','covered','advanced']`;
  absence of a `ki_mastery` row means `unexplored` (`main/kintel/schema.js:119-120`).
- `main/learn/batch3/contracts.js:105-107` — finer `LEARNING_STATES` and the explicit
  `LEARNING_TO_MASTERY` projection at `:129-137`.
- `docs/learn-batch3/API.md:87` — `ConceptStatus = unseen|learning|review|mastered`, which differs
  from both of the above; API.md also lists `TutorMode` and `VisualizationKind` values that differ
  from `contracts.js:115,121`.

**Resolution:** `main/learn/batch3/contracts.js` is authoritative for Batch 3 vocabulary (it is
the locked code artifact). The coordinator and api-designer must reconcile API.md §1.2 with it
before Phase 3 acceptance; until then, no automatic equivalence between `ConceptStatus` and
`MASTERY_STATES` is claimed by this architecture.

---

## 8. Invariants, verification, rollback

- Every generated artifact passes `assertGrounded`; every answer presented as fact passes
  `assertNoFabrication` (`main/learn/batch3/contracts.js:685-737`).
- No Batch 3 module writes `books`, `learn_*`, `ki_*`, `knowledge_*`, `intelligence_quiz_*`, `sx_*`
  or `library_state`; those are reads only. The sole write set is the 22 `learn3_*` tables listed
  in `main/learn/batch3/schema.js:366-389` plus `userData/learn3`.
- The version marker is `learn3.schema` in `learn3_meta` (`schema.js:33-40,399-407`), isolated from
  `learn.schema` in `learn_meta` (`main/learn/schema.js:25-26,137-141`), from the Batch 1/2 keys in
  `library_state` (`main/kintel/schema.js:20-22,147-151`), and from `PRAGMA user_version`
  (`main/store.js:834-1042`).
- Rollback: remove the coordinator's `learn3:*` registration lines in `main/ipc.js` and
  `preload.js` and the renderer include; drop the 22 `learn3_*` tables in a maintenance step if a
  full uninstall is wanted. No Batch 1/2 row or behaviour is touched by that sequence.
- Baseline regression rule (master plan §2): compare against
  `.tmp-agent/batch3-baseline-tests.log`; the five known failures are pre-existing
  (report §12.5). A new failure, or a worsened pre-existing count, is a Batch 3 regression.

---

## 9. Module status at time of writing

| Path | Status | Evidence |
|---|---|---|
| `main/learn/batch3/contracts.js` | VERIFIED on disk | read: enums, validators, `assertGrounded`, `assertNoFabrication` |
| `main/learn/batch3/schema.js` | VERIFIED on disk | read: 22 tables, `ensureBatch3Schema`, FK targets |
| `main/learn/batch3/{store,grounding,course-builder,adaptive,tutor,mastery,recall,spaced,exam,visualizer,formula,roadmap,analytics,service,ipc}.js` | PLANNED | directory listing at writing time showed only `contracts.js` and `schema.js` |
| `renderer/learn/batch3/*` | PLANNED | directory absent at writing time |
| `learn3:*` registration in `main/ipc.js` / `preload.js` | ABSENT | grep for `learn3:` returned no matches |

Status labels describe what I read, not what other agents may have delivered minutes later.
Reconcile against the tree, not this table, before integration.

---

## 10. Sources

- `docs/learn-batch3/00-MASTER-PLAN.md` §§1, 2, 3, 4, 6.
- `docs/learn-batch3/API.md` §§1.2, 1.3, 3.1, 4.
- `LEARN_SECTION_IMPLEMENTATION_REPORT.md` §§2–3, 4, 5, 6, 7, 11, 12.5, 14.
- `main/learn/index.js:3-16`, `main/learn/contracts.js:16-120`, `main/learn/schema.js:25-142`.
- `main/learn/batch3/contracts.js:52-166,685-737`; `main/learn/batch3/schema.js:1-409`.
- `main/store.js:6-70,834-1042`.
- `main/kintel/schema.js:32-140`, `main/kintel/contracts.js:16-87`, `main/kintel/store.js:15-418`.
- `main/knowledge/schema.js:124-167`, `main/knowledge/pathway.js:461,611`, `main/knowledge/service.js:126-848`.
- `main/intelligence/schema.js:21-88`, `main/intelligence/quiz.js:276-661`, `main/intelligence/service.js:35-493`.
- `main/search/index.js:22-46`, `main/search/schema.js:28-124`, `main/search/engine.js:239-692`,
  `main/search/service.js:56-685`, `main/search/semantic.js:312-325`, `main/search/extract.js:413-446`.
- `main/ai/evidence.js:209-422`, `main/ai/citations.js:4-166`, `main/ai/multi.js:76-428`,
  `main/ai/service.js:33-547`, `main/ai/contracts.js:86`.
- `main/graph/index.js:65-550`, `main/graph/runtime.js:17-32`, `main/ldr/context/index.js:254-327`.
- `main/doc-extractor.js:7-8,16-18,250-257`, `main/offline.js:135-735`, `main/scheduler.js:84-603`.
- `renderer/intelligence/quiz.js` (present, 27 KB; internals not read).
- `AGENTS.md` invariants §§1–4.
