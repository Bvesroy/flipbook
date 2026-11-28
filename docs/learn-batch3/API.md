# FlipBook Batch 3 — `learn3:*` IPC API reference

**Status:** Phase 1 interface lock. Binding contract for all Batch 3 engines, the coordinator-owned
service/IPC façade, the preload bridge and the renderer surfaces.

**Scope:** Defines the new `learn3:*` request/response namespace only. It is strictly additive: the
41 existing `learn:*` channels in `main/learn/ipc.js` and the `window.flipbook.learn` bridge object
are **not** changed, replaced or removed.

**Authority:** This document is the API-level source of truth. Engine factories receive their
constants, validators and discriminated unions from `main/learn/batch3/contracts.js`
(owned by `type-system-architect`); where this document names a vocabulary value, `contracts.js`
must mirror it exactly. Shapes below are JSON-over-`ipcRenderer.invoke` only — no class instances,
no functions.

---

## 1. Envelope conventions

### 1.1 Five rules

1. **Plain JSON-serialisable values.** Every handler resolves with a plain object, array, scalar or
   `null`. No `Date`, no `Map`, no class instance, no function, no `undefined`. Timestamps are ISO
   8601 strings; ids are opaque strings. Absence is `null`, never `undefined`.
2. **Mutations return the produced row/list.** A create/update returns the resulting row; a reorder
   returns the resulting ordered array; a delete returns `{ ok: true, id }`. There is no separate
   "fetch again" round trip — the value returned is the value persisted.
3. **Errors throw `{ code, message }`.** The contract-level error object is exactly
   `{ code: string, message: string }`. To survive Electron's error serialization the main handler
   throws `Object.assign(new Error(message), { code })`, and the preload `call()` helper (§3.2)
   rethrows the normalised `{ code, message }` so the renderer always sees one shape.
4. **Every generated artifact carries `sources`.** `Course`, `Question`, `Exam`, tutor reply
   (`TutorMessage` with `role: 'tutor'`), `Visualization`, `Formula` and `Roadmap` always include
   `sources: SourceRef[]` (possibly `[]`). When nothing is grounded the feature says so explicitly
   and emits `learn3:no-source`; it never invents content.
5. **Every assessment carries `verified` and `confidence`.** `MasteryRecord`, `AssessmentResult`,
   `ExamResult`, tutor replies and formula evaluations include `verified: boolean` and
   `confidence: number` (`0..1`). Invariant: `unverifiable === true` ⇒ `verified === false`,
   `confidence === 0`, and **no score/progress is assigned** from that result.

### 1.2 Shared shapes (referenced by every table below)

```js
// Ids are opaque strings; learn3_* row ids use a prefixed uuid (examples in §4).
// BookId references library `books.id` — books are referenced, never copied.
type Id      = string;
type BookId  = string | number;
type ISODate = string;   // new Date().toISOString()

// A grounded reference into an already-indexed book/document. No new index is built.
type SourceRef = {
  bookId:    BookId;
  chapter:   string | null;
  page:      number | null;
  passageId: string;
  quote:     string;
};

// Present on every assessment result.
type Assessment = {
  verified:     boolean;
  confidence:   number;        // 0..1 inclusive
  unverifiable?: boolean;       // true => verified false, confidence 0, no score
  reason?:      string;         // why unverifiable / low confidence
};

// Error thrown by any handler (normalised by preload).
type Learn3Error = { code: ErrorCode; message: string };

type ErrorCode =
  | 'VALIDATION_ERROR'   // bad/missing input, out-of-range value
  | 'NOT_FOUND'          // referenced row does not exist
  | 'NO_SOURCE'          // grounding found no usable passage; nothing was fabricated
  | 'CONFLICT'           // stale version / duplicate / illegal transition
  | 'LIMIT_EXCEEDED'     // a contracts.js ceiling was hit
  | 'AI_UNAVAILABLE'     // no provider configured and a live call was explicitly required
  | 'INTERNAL';          // catch-all

// Result of recording a mutation that has no meaningful row to return.
type Deleted = { ok: true; id: Id };
```

**Vocabulary values (must match `contracts.js`):**

| Union | Values |
|---|---|
| `ConceptStatus` | `unseen`, `learning`, `review`, `mastered` |
| `QuestionKind` | `mcq`, `cloze`, `short`, `truefalse` |
| `TutorMode` | `socratic`, `explain`, `quiz`, `revision` |
| `ReviewGrade` | `again`, `hard`, `good`, `easy` |
| `VizKind` | `concept-map`, `timeline`, `flow`, `diagram`, `chart` |
| `Depth` | `introductory`, `standard`, `deep` |
| `ExportFormat` | `json`, `markdown`, `csv` |

### 1.3 Authorship / grounding invariant

Input objects that create a question or a formula **must** carry a `sourceRef: SourceRef`. A
missing or unresolvable `sourceRef` throws `NO_SOURCE`. Generated artifacts derive every claim from
`grounding.search()` hits; if a requested book/concept yields no passages, it is skipped (and listed
in a `notify('no-source', …)` event) rather than filled in. `ai = null` in the service means
**offline deterministic mode**: generation still works from indexed passages and never requires a
provider or a new dependency.

---

## 2. Channel reference

All channels are invoked as `ipcRenderer.invoke('<channel>', ...args)` and exposed to the renderer
as `window.flipbook.learn3.<group>.<method>(...args)`. "Params" below are the **bridge** arguments
(the leading `ipcRenderer.invoke` event argument is omitted). Count: **72 channels** (see §7).

### 2.1 Dashboard & settings — 3 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:dashboard` | *(none)* | `Dashboard3` | Aggregate snapshot; no generated claims, no `sources` field. |
| `learn3:settings:get` | *(none)* | `Learn3Settings` | Never rejects; returns defaults if unset. |
| `learn3:settings:update` | `patch: Partial<Learn3Settings>` | `Learn3Settings` | Unknown keys ignored; range-checked → `VALIDATION_ERROR`. |

```js
type Dashboard3 = {
  courses:      CourseSummary[];
  concepts:     ConceptSummary[];
  dueCount:     number;
  overdueCount: number;
  reviewQueueLength: number;
  masteredCount: number;
  generatedAt:  ISODate;
  offline:      boolean;       // ai === null
};
type CourseSummary = { id: Id; title: string; moduleCount: number; chapterCount: number; progress: number; updatedAt: ISODate };
type ConceptSummary = { id: Id; label: string; status: ConceptStatus };
type Learn3Settings = {
  reviewDailyLimit: number; newPerDay: number; tutorMode: TutorMode;
  defaultDepth: Depth; defaultExportFormat: ExportFormat;
};
```

### 2.2 Courses — 13 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:courses:generate` | `input: CourseGenerateInput` | `Course` | Generated artifact: `sources` present. |
| `learn3:courses:get` | `id: Id` | `Course \| null` | Full nested course. |
| `learn3:courses:list` | `opts?: ListOpts` | `CourseSummary[]` | Filter by `bookId`/`status`; paginate via `offset`/`limit`. |
| `learn3:courses:update` | `id: Id, patch: Partial<CoursePatch>` | `Course` | Bumps `version`; records a snapshot. |
| `learn3:courses:delete` | `id: Id` | `Deleted` | Cascades modules/chapters/versions inside `learn3_*` only. |
| `learn3:courses:version` | `id: Id` | `CourseVersion[]` | Version history (metadata), newest first. |
| `learn3:courses:restore` | `id: Id, version: number` | `Course` | Restores content; appends a **new** version, never deletes history. |
| `learn3:courses:addModule` | `id: Id, input: { title: string }` | `Module` | Produced row. |
| `learn3:courses:updateModule` | `id: Id, moduleId: Id, patch: Partial<{ title: string }>` | `Module` | `NOT_FOUND` if module not in course. |
| `learn3:courses:reorderModules` | `id: Id, orderedIds: Id[]` | `Module[]` | Exact `orderedIds` set required → `VALIDATION_ERROR`. |
| `learn3:courses:addChapter` | `id: Id, moduleId: Id, input: ChapterInput` | `Chapter` | `ChapterInput.sourceRefs` required (non-empty). |
| `learn3:courses:updateChapter` | `id: Id, chapterId: Id, patch: Partial<ChapterInput>` | `Chapter` | — |
| `learn3:courses:reorderChapters` | `id: Id, moduleId: Id, orderedIds: Id[]` | `Chapter[]` | Order is within the given module. |

```js
type CourseGenerateInput = {
  bookIds:   BookId[];          // at least one; each resolved against indexed sources
  title?:    string;
  goals?:    string[];
  depth?:    Depth;             // default from settings
  maxModules?: number;          // contracts.js ceiling
};
type Course = {
  id: Id; title: string; description: string;
  bookIds: BookId[];
  modules: Module[];
  sources: SourceRef[];         // every generated artifact
  version: number;
  status: 'draft' | 'ready';
  createdAt: ISODate; updatedAt: ISODate;
};
type Module    = { id: Id; title: string; order: number; chapters: Chapter[] };
type Chapter   = { id: Id; title: string; order: number; conceptIds: Id[]; sourceRefs: SourceRef[] };
type ChapterInput = { title: string; conceptIds?: Id[]; sourceRefs: SourceRef[] };
type CoursePatch  = { title: string; description: string; status: Course['status'] };
type CourseVersion = { version: number; createdAt: ISODate; source: 'generate' | 'update' | 'restore' };
type ListOpts = { bookId?: BookId; status?: string; offset?: number; limit?: number };
```

### 2.3 Concepts — 9 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:concepts:list` | `opts?: ListOpts & { status?: ConceptStatus }` | `Concept[]` | — |
| `learn3:concepts:get` | `id: Id` | `Concept \| null` | — |
| `learn3:concepts:update` | `id: Id, patch: Partial<{ label: string; description: string; tags: string[] }>` | `Concept` | Does **not** change mastery (use `setMastery`). |
| `learn3:concepts:state` | `id: Id` | `ConceptState` | `NOT_FOUND` if absent. |
| `learn3:concepts:prereqs` | `id: Id` | `Concept[]` | Direct prerequisites only. |
| `learn3:concepts:next` | `id: Id, opts?: { limit?: number }` | `Recommendation[]` | Recommendation, not an assessment: has `confidence`, no `verified`. |
| `learn3:concepts:mastery` | `id: Id` | `MasteryRecord \| null` | Assessment: `verified` + `confidence`. |
| `learn3:concepts:setMastery` | `id: Id, assessment: MasteryInput` | `MasteryRecord` | Validates `0 <= confidence <= 1`. |
| `learn3:concepts:graph` | `opts?: { courseId?: Id; rootId?: Id }` | `ConceptGraph` | Derived from concept prereq edges. |

```js
type Concept = {
  id: Id; label: string; description: string; tags: string[];
  sourceRefs: SourceRef[]; status: ConceptStatus; mastery: MasteryRecord | null;
};
type ConceptState = { id: Id; status: ConceptStatus; mastery: MasteryRecord | null; lastReviewedAt: ISODate | null };
type MasteryInput = {
  verified: boolean; confidence: number; score?: number;
  evidenceIds?: Id[]; unverifiable?: boolean; reason?: string;
};
type MasteryRecord = Assessment & {
  score: number | null; assessedAt: ISODate; evidenceIds: Id[];
};
type Recommendation = { conceptId: Id; reason: string; score: number; confidence: number };
type ConceptGraph = {
  nodes: { id: Id; label: string; status: ConceptStatus }[];
  edges: { from: Id; to: Id; kind: 'prereq' | 'related' }[];
};
```

**State mapping (see §5).** Concept identity is the `slug` in `ki_concepts` / `knowledge_concepts`;
Batch 3 does not extract concepts again. Canonical mastery lives in `ki_mastery` and uses
`MASTERY_STATES = ['unexplored', 'partial', 'covered', 'advanced']`; `ConceptStatus` is a Batch 3
presentation overlay mapped as `unseen→unexplored`, `learning→partial`, `review→covered`,
`mastered→advanced`. `concepts:mastery` / `setMastery` delegate to `kintel.setMastery` and only a
`verified` assessment may change canonical `ki_mastery`; an `unverifiable` result updates the
overlay with `verified:false, confidence:0` and never writes `ki_mastery`.

### 2.4 Grounding — 3 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:grounding:search` | `query: string, opts?: { bookIds?: BookId[]; limit?: number }` | `GroundingHit[]` | Empty array when nothing matches — never fabricated. |
| `learn3:grounding:sources` | `ref: { bookId: BookId; chapter?: string; page?: number }` | `SourceRef[]` | Refs known to the existing index. |
| `learn3:grounding:passage` | `passageId: string, opts?: { withContext?: boolean }` | `Passage \| null` | Verbatim indexed text. |

```js
type GroundingHit = { passageId: string; bookId: BookId; chapter: string | null; page: number | null; quote: string; score: number };
type Passage = { passageId: string; bookId: BookId; chapter: string | null; page: number | null; text: string; quote: string };
```

### 2.5 Recall — 8 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:recall:generate` | `input: RecallGenerateInput` | `Question[]` | Each question: `sources`, `verified`, `confidence`. |
| `learn3:recall:list` | `opts?: { deckId?: Id; conceptId?: Id; kind?: QuestionKind }` | `Question[]` | — |
| `learn3:recall:update` | `id: Id, patch: Partial<QuestionPatch>` | `Question` | — |
| `learn3:recall:delete` | `id: Id` | `Deleted` | — |
| `learn3:recall:create` | `input: QuestionCreateInput` | `Question` | `sourceRef` mandatory → `NO_SOURCE` if absent. |
| `learn3:recall:deck:create` | `input: { title: string; description?: string; bookIds?: BookId[]; questionIds?: Id[] }` | `Deck` | — |
| `learn3:recall:deck:list` | `opts?: ListOpts` | `Deck[]` | — |
| `learn3:recall:deck:export` | `deckId: Id, opts?: { format?: ExportFormat }` | `DeckExport` | In-memory content only; no native dialog. |

```js
type RecallGenerateInput = {
  bookIds?: BookId[]; courseId?: Id; conceptIds?: Id[];
  count?: number; kinds?: QuestionKind[];
};
type QuestionCreateInput = {
  kind: QuestionKind; prompt: string; answer: string;
  choices?: string[]; explanation?: string; sourceRef: SourceRef; tags?: string[];
};
type Question = QuestionCreateInput & {
  id: Id; deckId: Id | null; sources: SourceRef[];
  verified: boolean; confidence: number; unverifiable?: boolean; reason?: string;
  createdAt: ISODate;
};
type QuestionPatch = { prompt: string; answer: string; choices: string[]; explanation: string; tags: string[] };
type Deck = {
  id: Id; title: string; description: string; questionIds: Id[]; bookIds: BookId[];
  sources: SourceRef[]; createdAt: ISODate; updatedAt: ISODate;
};
type DeckExport = { deckId: Id; format: ExportFormat; filename: string; content: string };
```

### 2.6 Review / spaced repetition — 7 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:review:queue` | `opts?: { limit?: number }` | `ReviewItem[]` | Ordered due subset (bounded by `reviewDailyLimit`). |
| `learn3:review:due` | `opts?: { before?: ISODate }` | `ReviewItem[]` | All items with `dueAt <= before ?? now`. |
| `learn3:review:submit` | `input: ReviewSubmitInput` | `AssessmentResult` | Assessment: `verified` + `confidence`. |
| `learn3:review:calendar` | `opts?: { from?: ISODate; to?: ISODate }` | `{ date: string; count: number }[]` | One entry per day in range. |
| `learn3:review:overdue` | `opts?: ListOpts` | `ReviewItem[]` | `dueAt < now`. |
| `learn3:review:stats` | `opts?: { since?: ISODate }` | `ReviewStats` | Aggregate; not an artifact. |
| `learn3:review:configure` | `patch: Partial<ReviewConfig>` | `ReviewConfig` | Range-checked. |

```js
type ReviewItem = {
  id: Id; conceptId: Id | null; questionId: Id | null;
  dueAt: ISODate; intervalDays: number; ease: number; reps: number; lapses: number;
};
type ReviewSubmitInput = { itemId: Id; grade: ReviewGrade; answer?: string; elapsedMs?: number };
type AssessmentResult = Assessment & {
  item: ReviewItem; score: number | null; nextDueAt: ISODate;
};
type ReviewConfig = { dailyLimit: number; newPerDay: number; easyBonus: number; intervalModifier: number };
type ReviewStats = {
  due: number; overdue: number; reviewedToday: number; streakDays: number;
  accuracy: number; masteryByStatus: Record<ConceptStatus, number>;
};
```

### 2.7 Exam — 5 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:exam:generate` | `input: { courseId?: Id; bookIds?: BookId[]; topics?: string[]; count?: number }` | `Exam` | Generated artifact: `sources`. |
| `learn3:exam:start` | `examId: Id, opts?: { now?: ISODate }` | `ExamAttempt` | Creates an attempt row. |
| `learn3:exam:submit` | `attemptId: Id, answers: Record<Id, string>` | `ExamResult` | Assessment: `verified` + `confidence`. |
| `learn3:exam:result` | `attemptId: Id` | `ExamResult \| null` | Idempotent read. |
| `learn3:exam:history` | `opts?: { examId?: Id } & ListOpts` | `ExamAttemptSummary[]` | Newest first. |

```js
type Exam = {
  id: Id; title: string; courseId: Id | null; questionIds: Id[];
  sources: SourceRef[]; durationMin: number; createdAt: ISODate;
};
type ExamAttempt = { id: Id; examId: Id; startedAt: ISODate; submittedAt: ISODate | null; answers: Record<Id, string> };
type ExamResult = Assessment & {
  attemptId: Id; examId: Id; score: number | null; total: number; percent: number | null;
  sources: SourceRef[];
  perQuestion: { questionId: Id; correct: boolean; verified: boolean; confidence: number }[];
};
type ExamAttemptSummary = { id: Id; examId: Id; startedAt: ISODate; submittedAt: ISODate | null; percent: number | null };
```

**Adapter note (see §5).** `exam:generate/start/submit/result/history` wrap the existing
`intelligence:quiz:*` engine: questions come from its extractive pool over `book_page_texts`, and
grading is performed by `intelligence.quiz.answerQuestion` / `gradeFreeText`. Batch 3 adds only the
`verified`/`confidence` overlay and the grounded `sources`; it never re-implements grading.

### 2.8 Tutor — 4 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:tutor:message` | `sessionId: Id, message: string, opts?: { courseId?: Id; conceptIds?: Id[] }` | `TutorMessage` | Reply is artifact **and** assessment: `sources`, `verified`, `confidence`, `unverifiable`. |
| `learn3:tutor:mode` | `sessionId: Id, mode: TutorMode` | `TutorSession` | Validates union. |
| `learn3:tutor:reset` | `sessionId: Id` | `TutorSession` | Clears message history, keeps session config. |
| `learn3:tutor:history` | `sessionId: Id, opts?: ListOpts` | `TutorMessage[]` | Chronological. |

```js
type TutorSession = { id: Id; mode: TutorMode; courseId: Id | null; conceptIds: Id[]; createdAt: ISODate; updatedAt: ISODate };
type TutorMessage = Assessment & {
  id: Id; sessionId: Id; role: 'user' | 'tutor'; text: string;
  sources: SourceRef[]; createdAt: ISODate;
};
```

### 2.9 Visualize — 4 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:visualize:list` | `opts?: { courseId?: Id; kind?: VizKind }` | `Visualization[]` | — |
| `learn3:visualize:create` | `input: VizCreateInput` | `Visualization` | Generated artifact: `sources`. |
| `learn3:visualize:update` | `id: Id, patch: Partial<{ title: string; spec: object }>` | `Visualization` | — |
| `learn3:visualize:render` | `id: Id, opts?: { format?: 'svg' \| 'html' \| 'mermaid' }` | `VizRender` | Plain string markup; no DOM in main. |

```js
type VizCreateInput = { title: string; kind: VizKind; courseId?: Id; conceptIds?: Id[]; spec: object; sources: SourceRef[] };
type Visualization = VizCreateInput & { id: Id; createdAt: ISODate; updatedAt: ISODate };
type VizRender = { id: Id; format: 'svg' | 'html' | 'mermaid'; markup: string };
```

### 2.10 Formula — 6 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:formula:list` | `opts?: { courseId?: Id; conceptId?: Id }` | `Formula[]` | — |
| `learn3:formula:get` | `id: Id` | `Formula \| null` | — |
| `learn3:formula:search` | `query: string, opts?: { limit?: number }` | `Formula[]` | Name/description match over grounded formulas. |
| `learn3:formula:evaluate` | `id: Id, bindings: Record<string, number>` | `FormulaEvaluation` | Assessment: `verified` + `confidence`. |
| `learn3:formula:create` | `input: FormulaCreateInput` | `Formula` | `sourceRef` mandatory → `NO_SOURCE` if absent. |
| `learn3:formula:save` | `id: Id, patch: Partial<{ name: string; expression: string; description: string }>` | `Formula` | Update of existing formula (`NOT_FOUND` if absent). |

```js
type FormulaCreateInput = {
  name: string; expression: string; variables: string[]; description?: string; sourceRef: SourceRef;
};
type Formula = FormulaCreateInput & {
  id: Id; sources: SourceRef[]; verified: boolean; confidence: number;
  createdAt: ISODate; updatedAt: ISODate;
};
type FormulaEvaluation = Assessment & { id: Id; value: number | null; error?: string; sources: SourceRef[] };
```

### 2.11 Roadmap — 8 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:roadmap:get` | `id: Id` | `Roadmap \| null` | — |
| `learn3:roadmap:update` | `id: Id, patch: Partial<{ title: string }>` | `Roadmap` | — |
| `learn3:roadmap:addNode` | `id: Id, input: RoadNodeInput` | `RoadNode` | `conceptId` must resolve. |
| `learn3:roadmap:addEdge` | `id: Id, input: RoadEdgeInput` | `RoadEdge` | Both endpoints must exist → `NOT_FOUND`. |
| `learn3:roadmap:move` | `id: Id, nodeId: Id, position: { x: number; y: number }` | `RoadNode` | Exact coordinates. |
| `learn3:roadmap:reorder` | `id: Id, orderedIds: Id[]` | `RoadNode[]` | Order within a rank/lane. |
| `learn3:roadmap:milestone` | `id: Id, input: { label: string; nodeIds?: Id[]; targetAt?: ISODate }` | `Milestone` | Produced row. |
| `learn3:roadmap:progress` | `id: Id` | `RoadmapProgress` | Aggregate; not an artifact. |

```js
type RoadNodeInput = { label: string; conceptId?: Id; position?: { x: number; y: number } };
type RoadEdgeInput = { from: Id; to: Id; kind?: 'prereq' | 'sequence' | 'related' };
type RoadNode = { id: Id; label: string; conceptId: Id | null; position: { x: number; y: number }; order: number; status: ConceptStatus };
type RoadEdge = { id: Id; from: Id; to: Id; kind: 'prereq' | 'sequence' | 'related' };
type Milestone = { id: Id; label: string; nodeIds: Id[]; targetAt: ISODate | null; achievedAt: ISODate | null };
type Roadmap = {
  id: Id; title: string; courseId: Id | null;
  nodes: RoadNode[]; edges: RoadEdge[]; milestones: Milestone[];
  sources: SourceRef[]; createdAt: ISODate; updatedAt: ISODate;
};
type RoadmapProgress = { total: number; completed: number; percent: number; byMilestone: { id: Id; label: string; percent: number }[] };
```

### 2.12 Analytics — 2 channels

| Channel | Params | Returns | Notes |
|---|---|---|---|
| `learn3:analytics:summary` | `opts?: { since?: ISODate; scope?: string }` | `AnalyticsSummary` | Aggregate; not an artifact. |
| `learn3:analytics:events` | `opts?: { since?: ISODate; type?: string } & ListOpts` | `AnalyticsEvent[]` | Newest first; bounded by `limit`. |

```js
type AnalyticsSummary = {
  generatedAt: ISODate; offline: boolean; eventsCount: number;
  courses: number; concepts: number; reviews: number; exams: number; tutorMessages: number;
  grounding: { indexedBooks: number; passages: number };
};
type AnalyticsEvent = { id: Id; ts: ISODate; type: string; payload: object };
```

### 2.13 Optional main → renderer broadcast (not a request/response channel)

`learn3:changed` — `{ reason: string, ...payload }`, emitted after every successful mutation via
the coordinator's `broadcast` (same discipline as `learn:changed` in `main/learn/ipc.js:24-31`).
Subscribed through `window.flipbook.learn3.onChanged(handler)`, which returns an unsubscribe
function. It is **not** counted in the 72 invoke channels and a closed window must never fail a
write. A second informational event, `learn3:no-source`, is emitted when generation skips
ungrounded content.

---

## 3. Main-process service contract & preload bridge

### 3.1 Service façade — `main/learn/batch3/service.js` (coordinator-owned)

The coordinator builds one object and passes it to `registerLearn3Ipc({ ipcMain, service3, broadcast })`.
Engine factories follow the master-plan shape
`createXxxEngine({ db, contracts, grounding, now = () => new Date(), ai = null })`; the façade
delegates each method below to the owning engine and never re-implements rules. All dates default
to `now()`, all writes stay in `learn3_*` tables or `userData/learn3`.

```js
/**
 * @typedef {object} Learn3Service
 * The object returned by createLearn3Service({ db, contracts, grounding, userData, ai = null, now,
 *   kintel, intelligence, knowledge }) — the three existing services are injected, never rebuilt (§5).
 * Every method is synchronous except generation/AI-backed calls, which may return a Promise;
 * IPC handlers `await` the result before returning it.
 */

/** @returns {Dashboard3} */
service3.dashboard();
/** @returns {Learn3Settings} */
service3.settings.get();
/** @param {Partial<Learn3Settings>} patch @returns {Learn3Settings} */
service3.settings.update(patch);

/** @param {CourseGenerateInput} input @returns {Promise<Course>} */
service3.courses.generate(input);
/** @param {Id} id @returns {Course | null} */
service3.courses.get(id);
/** @param {ListOpts} [opts] @returns {CourseSummary[]} */
service3.courses.list(opts);
/** @param {Id} id @param {Partial<CoursePatch>} patch @returns {Course} */
service3.courses.update(id, patch);
/** @param {Id} id @returns {Deleted} */
service3.courses.delete(id);
/** @param {Id} id @returns {CourseVersion[]} */
service3.courses.version(id);
/** @param {Id} id @param {number} version @returns {Course} */
service3.courses.restore(id, version);
/** @param {Id} id @param {{title:string}} input @returns {Module} */
service3.courses.addModule(id, input);
/** @param {Id} id @param {Id} moduleId @param {Partial<{title:string}>} patch @returns {Module} */
service3.courses.updateModule(id, moduleId, patch);
/** @param {Id} id @param {Id[]} orderedIds @returns {Module[]} */
service3.courses.reorderModules(id, orderedIds);
/** @param {Id} id @param {Id} moduleId @param {ChapterInput} input @returns {Chapter} */
service3.courses.addChapter(id, moduleId, input);
/** @param {Id} id @param {Id} chapterId @param {Partial<ChapterInput>} patch @returns {Chapter} */
service3.courses.updateChapter(id, chapterId, patch);
/** @param {Id} id @param {Id} moduleId @param {Id[]} orderedIds @returns {Chapter[]} */
service3.courses.reorderChapters(id, moduleId, orderedIds);

/** @param {ListOpts & {status?: ConceptStatus}} [opts] @returns {Concept[]} */
service3.concepts.list(opts);
/** @param {Id} id @returns {Concept | null} */
service3.concepts.get(id);
/** @param {Id} id @param {Partial<{label:string;description:string;tags:string[]}>} patch @returns {Concept} */
service3.concepts.update(id, patch);
/** @param {Id} id @returns {ConceptState} */
service3.concepts.state(id);
/** @param {Id} id @returns {Concept[]} */
service3.concepts.prereqs(id);
/** @param {Id} id @param {{limit?:number}} [opts] @returns {Recommendation[]} */
service3.concepts.next(id, opts);
/** @param {Id} id @returns {MasteryRecord | null} */
service3.concepts.mastery(id);
/** @param {Id} id @param {MasteryInput} assessment @returns {MasteryRecord} */
service3.concepts.setMastery(id, assessment);
/** @param {{courseId?:Id;rootId?:Id}} [opts] @returns {ConceptGraph} */
service3.concepts.graph(opts);

/** @param {string} query @param {{bookIds?:BookId[];limit?:number}} [opts] @returns {GroundingHit[]} */
service3.grounding.search(query, opts);
/** @param {{bookId:BookId;chapter?:string;page?:number}} ref @returns {SourceRef[]} */
service3.grounding.sources(ref);
/** @param {string} passageId @param {{withContext?:boolean}} [opts] @returns {Passage | null} */
service3.grounding.passage(passageId, opts);

/** @param {RecallGenerateInput} input @returns {Promise<Question[]>} */
service3.recall.generate(input);
/** @param {{deckId?:Id;conceptId?:Id;kind?:QuestionKind}} [opts] @returns {Question[]} */
service3.recall.list(opts);
/** @param {Id} id @param {Partial<QuestionPatch>} patch @returns {Question} */
service3.recall.update(id, patch);
/** @param {Id} id @returns {Deleted} */
service3.recall.delete(id);
/** @param {QuestionCreateInput} input @returns {Question} */
service3.recall.create(input);
/** @param {{title:string;description?:string;bookIds?:BookId[];questionIds?:Id[]}} input @returns {Deck} */
service3.recall.deck.create(input);
/** @param {ListOpts} [opts] @returns {Deck[]} */
service3.recall.deck.list(opts);
/** @param {Id} deckId @param {{format?:ExportFormat}} [opts] @returns {DeckExport} */
service3.recall.deck.export(deckId, opts);

/** @param {{limit?:number}} [opts] @returns {ReviewItem[]} */
service3.review.queue(opts);
/** @param {{before?:ISODate}} [opts] @returns {ReviewItem[]} */
service3.review.due(opts);
/** @param {ReviewSubmitInput} input @returns {AssessmentResult} */
service3.review.submit(input);
/** @param {{from?:ISODate;to?:ISODate}} [opts] @returns {{date:string;count:number}[]} */
service3.review.calendar(opts);
/** @param {ListOpts} [opts] @returns {ReviewItem[]} */
service3.review.overdue(opts);
/** @param {{since?:ISODate}} [opts] @returns {ReviewStats} */
service3.review.stats(opts);
/** @param {Partial<ReviewConfig>} patch @returns {ReviewConfig} */
service3.review.configure(patch);

/** @param {{courseId?:Id;bookIds?:BookId[];topics?:string[];count?:number}} input @returns {Promise<Exam>} */
service3.exam.generate(input);
/** @param {Id} examId @param {{now?:ISODate}} [opts] @returns {ExamAttempt} */
service3.exam.start(examId, opts);
/** @param {Id} attemptId @param {Record<Id,string>} answers @returns {Promise<ExamResult>} */
service3.exam.submit(attemptId, answers);
/** @param {Id} attemptId @returns {ExamResult | null} */
service3.exam.result(attemptId);
/** @param {{examId?:Id} & ListOpts} [opts] @returns {ExamAttemptSummary[]} */
service3.exam.history(opts);

/** @param {Id} sessionId @param {string} message @param {{courseId?:Id;conceptIds?:Id[]}} [opts] @returns {Promise<TutorMessage>} */
service3.tutor.message(sessionId, message, opts);
/** @param {Id} sessionId @param {TutorMode} mode @returns {TutorSession} */
service3.tutor.mode(sessionId, mode);
/** @param {Id} sessionId @returns {TutorSession} */
service3.tutor.reset(sessionId);
/** @param {Id} sessionId @param {ListOpts} [opts] @returns {TutorMessage[]} */
service3.tutor.history(sessionId, opts);

/** @param {{courseId?:Id;kind?:VizKind}} [opts] @returns {Visualization[]} */
service3.visualize.list(opts);
/** @param {VizCreateInput} input @returns {Visualization} */
service3.visualize.create(input);
/** @param {Id} id @param {Partial<{title:string;spec:object}>} patch @returns {Visualization} */
service3.visualize.update(id, patch);
/** @param {Id} id @param {{format?:'svg'|'html'|'mermaid'}} [opts] @returns {VizRender} */
service3.visualize.render(id, opts);

/** @param {{courseId?:Id;conceptId?:Id}} [opts] @returns {Formula[]} */
service3.formula.list(opts);
/** @param {Id} id @returns {Formula | null} */
service3.formula.get(id);
/** @param {string} query @param {{limit?:number}} [opts] @returns {Formula[]} */
service3.formula.search(query, opts);
/** @param {Id} id @param {Record<string,number>} bindings @returns {FormulaEvaluation} */
service3.formula.evaluate(id, bindings);
/** @param {FormulaCreateInput} input @returns {Formula} */
service3.formula.create(input);
/** @param {Id} id @param {Partial<{name:string;expression:string;description:string}>} patch @returns {Formula} */
service3.formula.save(id, patch);

/** @param {Id} id @returns {Roadmap | null} */
service3.roadmap.get(id);
/** @param {Id} id @param {Partial<{title:string}>} patch @returns {Roadmap} */
service3.roadmap.update(id, patch);
/** @param {Id} id @param {RoadNodeInput} input @returns {RoadNode} */
service3.roadmap.addNode(id, input);
/** @param {Id} id @param {RoadEdgeInput} input @returns {RoadEdge} */
service3.roadmap.addEdge(id, input);
/** @param {Id} id @param {Id} nodeId @param {{x:number;y:number}} position @returns {RoadNode} */
service3.roadmap.move(id, nodeId, position);
/** @param {Id} id @param {Id[]} orderedIds @returns {RoadNode[]} */
service3.roadmap.reorder(id, orderedIds);
/** @param {Id} id @param {{label:string;nodeIds?:Id[];targetAt?:ISODate}} input @returns {Milestone} */
service3.roadmap.milestone(id, input);
/** @param {Id} id @returns {RoadmapProgress} */
service3.roadmap.progress(id);

/** @param {{since?:ISODate;scope?:string}} [opts] @returns {AnalyticsSummary} */
service3.analytics.summary(opts);
/** @param {{since?:ISODate;type?:string} & ListOpts} [opts] @returns {AnalyticsEvent[]} */
service3.analytics.events(opts);
```

**Handler delegation rule.** `main/learn/batch3/ipc.js` registers one handler per channel from §2;
each is a thin wrapper that calls the matching `service3.*` method, `await`s it, and (for mutations)
emits `broadcast('learn3:changed', { reason, id })` best-effort. Handlers never touch the database
directly. Errors from the engine are propagated unchanged so their `code` survives.

### 3.2 Preload bridge — `preload.js` (coordinator-owned)

Add a **`learn3` key alongside `learn`** inside the existing
`contextBridge.exposeInMainWorld('flipbook', { … })` object (no overwrite of `learn`). One `call`
helper normalises errors to `{ code, message }` for every method:

```js
// Inside contextBridge.exposeInMainWorld('flipbook', { … })
const call3 = (channel, ...args) =>
  ipcRenderer.invoke(channel, ...args).catch((err) => {
    throw { code: (err && err.code) || 'INTERNAL', message: (err && err.message) || String(err) };
  });

learn3: {
  dashboard: () => call3('learn3:dashboard'),
  settings: {
    get: () => call3('learn3:settings:get'),
    update: (patch) => call3('learn3:settings:update', patch || {})
  },
  courses: {
    generate: (input) => call3('learn3:courses:generate', input || {}),
    get: (id) => call3('learn3:courses:get', id),
    list: (opts) => call3('learn3:courses:list', opts || {}),
    update: (id, patch) => call3('learn3:courses:update', id, patch || {}),
    delete: (id) => call3('learn3:courses:delete', id),
    version: (id) => call3('learn3:courses:version', id),
    restore: (id, version) => call3('learn3:courses:restore', id, version),
    addModule: (id, input) => call3('learn3:courses:addModule', id, input || {}),
    updateModule: (id, moduleId, patch) => call3('learn3:courses:updateModule', id, moduleId, patch || {}),
    reorderModules: (id, orderedIds) => call3('learn3:courses:reorderModules', id, orderedIds || []),
    addChapter: (id, moduleId, input) => call3('learn3:courses:addChapter', id, moduleId, input || {}),
    updateChapter: (id, chapterId, patch) => call3('learn3:courses:updateChapter', id, chapterId, patch || {}),
    reorderChapters: (id, moduleId, orderedIds) => call3('learn3:courses:reorderChapters', id, moduleId, orderedIds || [])
  },
  concepts: {
    list: (opts) => call3('learn3:concepts:list', opts || {}),
    get: (id) => call3('learn3:concepts:get', id),
    update: (id, patch) => call3('learn3:concepts:update', id, patch || {}),
    state: (id) => call3('learn3:concepts:state', id),
    prereqs: (id) => call3('learn3:concepts:prereqs', id),
    next: (id, opts) => call3('learn3:concepts:next', id, opts || {}),
    mastery: (id) => call3('learn3:concepts:mastery', id),
    setMastery: (id, assessment) => call3('learn3:concepts:setMastery', id, assessment || {}),
    graph: (opts) => call3('learn3:concepts:graph', opts || {})
  },
  grounding: {
    search: (query, opts) => call3('learn3:grounding:search', query, opts || {}),
    sources: (ref) => call3('learn3:grounding:sources', ref || {}),
    passage: (passageId, opts) => call3('learn3:grounding:passage', passageId, opts || {})
  },
  recall: {
    generate: (input) => call3('learn3:recall:generate', input || {}),
    list: (opts) => call3('learn3:recall:list', opts || {}),
    update: (id, patch) => call3('learn3:recall:update', id, patch || {}),
    delete: (id) => call3('learn3:recall:delete', id),
    create: (input) => call3('learn3:recall:create', input || {}),
    deck: {
      create: (input) => call3('learn3:recall:deck:create', input || {}),
      list: (opts) => call3('learn3:recall:deck:list', opts || {}),
      export: (deckId, opts) => call3('learn3:recall:deck:export', deckId, opts || {})
    }
  },
  review: {
    queue: (opts) => call3('learn3:review:queue', opts || {}),
    due: (opts) => call3('learn3:review:due', opts || {}),
    submit: (input) => call3('learn3:review:submit', input || {}),
    calendar: (opts) => call3('learn3:review:calendar', opts || {}),
    overdue: (opts) => call3('learn3:review:overdue', opts || {}),
    stats: (opts) => call3('learn3:review:stats', opts || {}),
    configure: (patch) => call3('learn3:review:configure', patch || {})
  },
  exam: {
    generate: (input) => call3('learn3:exam:generate', input || {}),
    start: (examId, opts) => call3('learn3:exam:start', examId, opts || {}),
    submit: (attemptId, answers) => call3('learn3:exam:submit', attemptId, answers || {}),
    result: (attemptId) => call3('learn3:exam:result', attemptId),
    history: (opts) => call3('learn3:exam:history', opts || {})
  },
  tutor: {
    message: (sessionId, message, opts) => call3('learn3:tutor:message', sessionId, message, opts || {}),
    mode: (sessionId, mode) => call3('learn3:tutor:mode', sessionId, mode),
    reset: (sessionId) => call3('learn3:tutor:reset', sessionId),
    history: (sessionId, opts) => call3('learn3:tutor:history', sessionId, opts || {})
  },
  visualize: {
    list: (opts) => call3('learn3:visualize:list', opts || {}),
    create: (input) => call3('learn3:visualize:create', input || {}),
    update: (id, patch) => call3('learn3:visualize:update', id, patch || {}),
    render: (id, opts) => call3('learn3:visualize:render', id, opts || {})
  },
  formula: {
    list: (opts) => call3('learn3:formula:list', opts || {}),
    get: (id) => call3('learn3:formula:get', id),
    search: (query, opts) => call3('learn3:formula:search', query, opts || {}),
    evaluate: (id, bindings) => call3('learn3:formula:evaluate', id, bindings || {}),
    create: (input) => call3('learn3:formula:create', input || {}),
    save: (id, patch) => call3('learn3:formula:save', id, patch || {})
  },
  roadmap: {
    get: (id) => call3('learn3:roadmap:get', id),
    update: (id, patch) => call3('learn3:roadmap:update', id, patch || {}),
    addNode: (id, input) => call3('learn3:roadmap:addNode', id, input || {}),
    addEdge: (id, input) => call3('learn3:roadmap:addEdge', id, input || {}),
    move: (id, nodeId, position) => call3('learn3:roadmap:move', id, nodeId, position || {}),
    reorder: (id, orderedIds) => call3('learn3:roadmap:reorder', id, orderedIds || []),
    milestone: (id, input) => call3('learn3:roadmap:milestone', id, input || {}),
    progress: (id) => call3('learn3:roadmap:progress', id)
  },
  analytics: {
    summary: (opts) => call3('learn3:analytics:summary', opts || {}),
    events: (opts) => call3('learn3:analytics:events', opts || {})
  },
  onChanged: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('learn3:changed', listener);
    return () => ipcRenderer.removeListener('learn3:changed', listener);
  }
}
```

---

## 4. Worked examples

### 4.1 Course generation — grounded, no fabrication

**Renderer request**

```js
const course = await window.flipbook.learn3.courses.generate({
  bookIds: ['bk_9f2c14', 'bk_31ad77'],
  title: 'Linear Algebra Foundations',
  goals: ['understand vector spaces', 'solve linear systems'],
  depth: 'introductory',
  maxModules: 3
});
```

**IPC invocation**

```js
ipcRenderer.invoke('learn3:courses:generate', /* the same input object */);
```

**Response** (`Course` — note `sources` on the artifact and on each chapter; book ids reference the
library and are never copied; `version` starts at 1):

```json
{
  "id": "cr_8b41e0",
  "title": "Linear Algebra Foundations",
  "description": "A grounded path through vectors, spans and systems, drawn from your indexed texts.",
  "bookIds": ["bk_9f2c14", "bk_31ad77"],
  "modules": [
    {
      "id": "md_2a11",
      "title": "Vectors and Span",
      "order": 0,
      "chapters": [
        {
          "id": "ch_7d30",
          "title": "Vectors in R^n",
          "order": 0,
          "conceptIds": ["cp_vec", "cp_span"],
          "sourceRefs": [
            {
              "bookId": "bk_9f2c14",
              "chapter": "1. Vectors",
              "page": 12,
              "passageId": "ps_9f2c14_012",
              "quote": "A vector in R^n is an ordered n-tuple of real numbers."
            }
          ]
        }
      ]
    },
    {
      "id": "md_2a12",
      "title": "Linear Systems",
      "order": 1,
      "chapters": [
        {
          "id": "ch_7d31",
          "title": "Gaussian Elimination",
          "order": 0,
          "conceptIds": ["cp_elim"],
          "sourceRefs": [
            {
              "bookId": "bk_31ad77",
              "chapter": "2. Systems",
              "page": 41,
              "passageId": "ps_31ad77_041",
              "quote": "Row reduction transforms a system into an equivalent upper-triangular form."
            }
          ]
        }
      ]
    }
  ],
  "sources": [
    {
      "bookId": "bk_9f2c14",
      "chapter": "1. Vectors",
      "page": 12,
      "passageId": "ps_9f2c14_012",
      "quote": "A vector in R^n is an ordered n-tuple of real numbers."
    },
    {
      "bookId": "bk_31ad77",
      "chapter": "2. Systems",
      "page": 41,
      "passageId": "ps_31ad77_041",
      "quote": "Row reduction transforms a system into an equivalent upper-triangular form."
    }
  ],
  "version": 1,
  "status": "draft",
  "createdAt": "2026-11-26T10:14:03.221Z",
  "updatedAt": "2026-11-26T10:14:03.221Z"
}
```

If a requested book has no indexed passages, that book is omitted, a `learn3:no-source` event is
emitted for it, and the returned `sources` contain only real refs. An entirely ungrounded request
throws `{ code: 'NO_SOURCE', message: 'No indexed passages matched the requested books' }`.

### 4.2 Tutor message — grounded reply and an unverifiable reply

**Renderer request**

```js
const reply = await window.flipbook.learn3.tutor.message(
  'ts_7c1e04',
  'Why must a square matrix have a non-zero determinant to be invertible?',
  { courseId: 'cr_8b41e0', conceptIds: ['cp_det'] }
);
```

**IPC invocation**

```js
ipcRenderer.invoke('learn3:tutor:message', 'ts_7c1e04',
  'Why must a square matrix have a non-zero determinant to be invertible?',
  { courseId: 'cr_8b41e0', conceptIds: ['cp_det'] });
```

**Response (grounded)** — a `TutorMessage` that is both an artifact (`sources`) and an assessment
(`verified`, `confidence`), with an explicit `unverifiable: false`:

```json
{
  "id": "tm_b190",
  "sessionId": "ts_7c1e04",
  "role": "tutor",
  "text": "Your text defines the inverse through the adjugate: A^-1 = adj(A)/det(A). If det(A) = 0 that expression divides by zero, so no inverse exists. In the R^n example, a zero determinant means the columns span a lower-dimensional space and the map is not one-to-one.",
  "sources": [
    {
      "bookId": "bk_9f2c14",
      "chapter": "3. Determinants",
      "page": 88,
      "passageId": "ps_9f2c14_088",
      "quote": "A is invertible if and only if det(A) is non-zero."
    },
    {
      "bookId": "bk_31ad77",
      "chapter": "2. Systems",
      "page": 44,
      "passageId": "ps_31ad77_044",
      "quote": "A zero determinant signals that the column vectors are linearly dependent."
    }
  ],
  "verified": true,
  "confidence": 0.86,
  "unverifiable": false,
  "createdAt": "2026-11-26T10:19:47.009Z"
}
```

**Response (no grounding available)** — the invariant from §1.1 rule 5 is applied: `unverifiable:
true`, `verified: false`, `confidence: 0`, no score assigned, and the reply says so instead of
inventing an answer:

```json
{
  "id": "tm_b191",
  "sessionId": "ts_7c1e04",
  "role": "tutor",
  "text": "I could not find a passage in your indexed books that answers this, so I won't guess. Try adding a source on determinants, or ask a narrower question.",
  "sources": [],
  "verified": false,
  "confidence": 0,
  "unverifiable": true,
  "reason": "no grounded passage for concept cp_det",
  "createdAt": "2026-11-26T10:20:12.418Z"
}
```

**Renderer error example** (e.g. an unknown session) — thrown by the handler, normalised by the
bridge:

```js
try {
  await window.flipbook.learn3.tutor.message('ts_missing', 'hi');
} catch (err) {
  // err === { code: 'NOT_FOUND', message: 'Tutor session ts_missing does not exist' }
}
```

---

## 5. Reuse contract

Batch 3 is an **adapter layer**. It reads Batch 1/2 evidence in place and writes only `learn3_*`
rows (plus updates made *through* the existing services that own their tables). No concept is
extracted twice, no quiz answer is graded twice, and no FTS index is rebuilt.

### 5.1 Existing systems Batch 3 binds to

| Existing system | Observed surface | Role for Batch 3 |
|---|---|---|
| `main/store.js` | `books` (:7), `book_page_texts` (:156), FTS `book_search_fts` / `book_page_texts_fts` (:501, :518), search helpers (~:3119-3148) | The **only** grounding substrate. `learn3:grounding:*` is read-only over these. |
| `main/kintel/` (Batch 1) | `ki_concepts` (:32), `ki_mastery` (:121), `ki_search_history` (:84), `ki_feedback` (:73), `ki_events` (:103); `MASTERY_STATES`/`REVIEW_STATES`/`CONFIDENCE` in `contracts.js` (:52, :44, :27); service `kintel.search`, `.concepts.list/get`, `.setMastery`, `.reviewConcept`, `.recommend`, `.detectGaps` (`service.js:115-183`); channels `kintel:concepts:*`, `kintel:gaps:mastery` (`ipc.js:22-33`) | Canonical concept identity (slug), review state and reader mastery. Concept search and mastery already exist. |
| `main/knowledge/schema.js:124-158` | `knowledge_concepts`, `knowledge_pathways`, `knowledge_pathway_steps` | Closest existing pathway/step shape — the base for `learn3:roadmap:*`. |
| `main/intelligence/` | `intelligence_quiz_sessions/questions/answers/gaps` (`schema.js:25-81`); `quiz.js` exports `createSession`, `nextQuestion`, `answerQuestion`, `getSession`, `quizHistory`, `gradeFreeText` (`quiz.js:730-741`); channels `intelligence:quiz:*` (`ipc.js:48-77`) | Question generation and grading engine. `learn3:exam:*` and part of `learn3:recall:*` wrap it. |

### 5.2 Channel → reuse mapping

| `learn3:*` channels | Delegates to (existing) | Batch 3-owned new state | Notes |
|---|---|---|---|
| `grounding:search` | `book_search_fts` + `book_page_texts_fts` via `store.js` helpers | none | Read-only; no new index is built. |
| `grounding:sources`, `grounding:passage` | `book_page_texts`, `ki_concepts.evidence_json` | none | Verbatim text only; empty array when nothing matches. |
| `concepts:list`, `concepts:get` | `kintel.concepts.list/get` (`ki_concepts` by slug) | none | Slug is the identity; **no new concept extraction**. |
| `concepts:update` | `kintel.concepts.review` for review-state changes | `learn3_*` label/description overlay only | Never overwrites canonical `ki_concepts`. |
| `concepts:mastery`, `concepts:setMastery` | `kintel.setMastery` → `ki_mastery` | `learn3_*` assessment overlay (`verified`/`confidence`) | `unverifiable` results never write `ki_mastery`; see §2.3 mapping. |
| `concepts:prereqs`, `concepts:graph` | `ki_edges` + `knowledge_pathway_steps` | optional overlay | Prereq edges reuse canonical typed edges. |
| `concepts:next` | `kintel.recommend` / `kintel.detectGaps` | none | Recommendations are not assessments. |
| `exam:generate`, `exam:start` | `intelligence.quiz` extractive pool + `createSession` | `learn3_exam` / `learn3_exam_questions` rows | Question `evidence_quote` becomes a source ref. |
| `exam:submit` | `intelligence.quiz.answerQuestion` + `gradeFreeText` | `learn3_attempts` / `learn3_exam_questions` overlay | **No new grader**; misses land in `intelligence_quiz_gaps`. |
| `exam:result`, `exam:history` | `intelligence.quiz.getSession` / `quizHistory` | `learn3_*` result rows | Idempotent reads. |
| `recall:generate`, `recall:create` | grounding + `gradeFreeText` for short/cloze answers | `learn3_questions` / `learn3_decks` rows | `sources` mandatory; no invented questions. |
| `review:submit` | `kintel.setMastery` (canonical state) | `learn3_reviews` spaced-repetition rows | SRS scheduling is new; concept state is reused. |
| `roadmap:*` | `knowledge_pathways` + `knowledge_pathway_steps` | `learn3_*` position/milestone overlay | Steps are canonical ordering; nodes reference concept slugs. |
| `dashboard`, `settings`, `analytics:*` | may project personal-scope `ki_events`; no writes to `ki_*` | `learn3_*` aggregates/settings only | Global settings registry untouched (§6.4). |
| `tutor:*`, `visualize:*`, `formula:*` | grounding plus existing AI config (`main/ai/config.js`) | all-new `learn3_*` state | No existing tutor/visualizer/formula engine to wrap. |

### 5.3 Two hard rules

1. **Adapter, not re-implementation:** no new concept extractor, no new question grader, no new FTS index. Calls go through `kintel`, `intelligence` and `store.js` helpers.
2. **Grounding survives adaptation:** every artifact still carries `sources: SourceRef[]` derived from `book_page_texts` / `ki_concepts.evidence_json`; an ungrounded generation returns `NO_SOURCE` or empty `sources` per §1.

---

## 6. Backward compatibility

1. **New namespace, no overwrite.** `learn3:*` is a separate set of `ipcMain.handle` registrations
   in `main/learn/batch3/ipc.js`, wired from `main/ipc.js` via `registerLearn3Ipc`. Electron throws
   if two handlers claim the same channel; because none of the 72 `learn3:*` names collides with the
   **41** observed `learn:*` names in `main/learn/ipc.js:33-253`, registration is conflict-free. The
   `window.flipbook.learn` bridge object is untouched.
2. **No data overwrite.** New rows live only in the additive `learn3_*` table family and
   `userData/learn3`. No Batch 1/2 table is altered or dropped; books are referenced by
   `books.id` and no learn3 row stores a PDF path, book title or page image.
3. **No new required dependency.** Uses the existing Electron `ipcMain`/`ipcRenderer`, the existing
   database handle, and the existing AI configuration (`main/ai/config.js`, providers
   `ollama`/`openai`/`opencode`/`custom`). `ai = null` gives deterministic offline generation; no
   new npm package or network call is required for any channel to work.
4. **Graceful renderer degradation.** Batch 3 UI must feature-detect the bridge. If
   `window.flipbook.learn3` is missing (older preload / pre-Batch-3 build), fall back to the existing
   Learn surface or show a neutral notice — never throw at module load:

   ```js
   const api3 = window.flipbook && window.flipbook.learn3;
   if (!api3) {
     // Advanced learning is not available in this build; keep the legacy Learn view.
     return;
   }
   const course = await api3.courses.generate(input);
   ```

   Every `learn3` method resolves to plain JSON or rejects with `{ code, message }`; callers should
   branch on `err.code === 'NO_SOURCE'` or `'AI_UNAVAILABLE'` rather than string-matching `message`.
5. **Additive settings.** `learn3:settings:*` reads/writes only learn3 keys with safe defaults; it
   never edits the global settings registry that other features consume.

---

## 7. Channel count

**72 request/response channels** are specified above:

dashboard 1 + settings 2 + courses 13 + concepts 9 + grounding 3 + recall 8 + review 7 + exam 5 +
tutor 4 + visualize 4 + formula 6 + roadmap 8 + analytics 2 = **72**.

Plus 1 optional main→renderer broadcast subscription (`learn3:changed`, §2.13) which is **not** an
invoke channel and is excluded from the count.
