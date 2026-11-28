# Batch 6 — Personal Knowledge Intelligence: Binding Interface Contract

This document is the **interface lock** for Batch 6 (Features 51–60). Every agent
writes against it. Anything not defined here is not invented by an individual
agent; emit a follow-up to the orchestrator instead.

The batch is an **orchestration layer over the existing Batches 1–5 services**:
`main/graph`, `main/knowledge`, `main/kintel`, `main/intelligence`,
`main/research-lab`, `main/ai`, `main/reading`, `main/search`. It does **not**
create a second graph, a second vector store, a second RAG pipeline or a second
document table.

---

## 0. Non-negotiable invariants

1. Additive only. No `DROP TABLE`, no `DROP COLUMN`, no `PRAGMA user_version`,
   no destructive `DELETE FROM books/research_papers`. Version marker lives in
   `library_state` under key `pk.schema`.
2. One SQLite handle: `db = store.getDb()` from `main/store.js`. Never open a
   second database.
3. Graph node keys use only the canonical prefixes already in use:
   `book:`, `paper:`, `concept:`, `author:`, `topic:`, `subtopic:`, `subject:`,
   `collection:`, `note:`, `highlight:`, `venue:`. PK-internal ids use the `pk:`
   prefix (e.g. `pk:idea:<hash>`) which is not a graph node key.
4. Any table whose name ends in `_links` or `_edges` MUST declare `kind TEXT`,
   `strength REAL` and `evidence TEXT`.
5. Any table storing model output MUST declare `provider TEXT` and `model TEXT`.
6. Any column named `book_id` is `TEXT REFERENCES books(id) ON DELETE CASCADE`
   and nullable.
7. Every IPC channel exposed in `preload.js` has exactly one handler in a main
   file reachable from `main.js`. Namespaces are literal (`pk:`). No channel is
   registered by two files.
8. No engine throws across IPC. All public engine methods return
   `{ ok: true, ...data }` or `{ ok: false, code, message }`.
9. An inferred relationship is **never** rendered as a verified fact. Every
   relationship carries `origin` and `evidence`; `origin === 'ai'` means
   suggestion. User confirmation is stored separately and is reversible.
10. Absence in the library is not evidence of ignorance. Every gap and
    recommendation payload carries a `caveat` string, displayed verbatim.
11. No sensitive personal attribute is ever inferred from reading activity.
    The profile contains only interests/disciplines/depth/progress themes.
12. User content and AI output are stored in separate columns/tables and shown
    with distinct labels.

---

## 1. Common helpers — `main/pk/contracts.js`

Exports (pure, no I/O):

```js
module.exports = {
  FEATURES, NODE_KINDS, RELATIONSHIP_KINDS, ORIGINS, VERDICTS, EVIDENCE_CLASSES,
  IDEA_STATUSES, IDEA_PRIORITIES, TIMELINE_KINDS, TIMELINE_ACTORS, PROJECT_STATUSES,
  RECALL_STATES, GAP_KINDS, CAVEATS, LIMITS, DEFAULTS, CHANNELS,
  fold, slugify, pkId, hashOf, stableStringify, clamp01, timestamp, dayKey, monthKey,
  ok, fail, safeJson, toJson, sanitizeText, boundedList, originIsInferred, confidenceLabel
};
```

- `FEATURES`: `{ GRAPH:'graph', PROFILE:'profile', IDEAS:'ideas', TIMELINE:'timeline',
  ASSISTANT:'assistant', RECALL:'recall', PROJECTS:'projects', EVIDENCE:'evidence',
  GAPS:'gaps', CONNECTIONS:'connections', DASHBOARD:'dashboard' }`.
- `RELATIONSHIP_KINDS`: array of `{ id, directed, fact, label, reverse }` with ids
  `explains, depends-on, contradicts, extends, cites, applies-to, similar-to,
  derived-from, discovered-through, related-to`. Only `cites` is `fact:true` and
  only when `origin` is a bibliographic source.
- `ORIGINS`: `[library, catalogue, metadata, extracted, user, citation, ai, reading, taxonomy, derived, research-lab]`.
- `VERDICTS`: `[directly-supported, supported-by-multiple, partially-supported,
  contradicted, inferred, unverified, insufficient-evidence]` (labels, not numbers).
- `IDEA_STATUSES`: `[captured, exploring, researching, validating, developing,
  on-hold, completed, archived]`.
- `RECALL_STATES`: `[suggested, saved, dismissed, snoozed]`.
- `CAVEATS`: `graph`, `profile`, `gap`, `recommendation`, `evidence`, `connection`,
  `recall`, `privacy` — exact strings shown verbatim by the UI.
- `pkId(kind, seed)` → `pk:${kind}:${12-hex sha256}`.
- `boundedList(value, limit)` clamps arrays with a finite ceiling.
- `originIsInferred(origin)` → true for `ai`/`derived`/`extracted`.
- `confidenceLabel(score)` → `{ level:'high'|'medium'|'low', score, explanation }`;
  never a bare number, always with how it was derived.

---

## 2. Additive schema — `main/pk/schema.js`

`ensurePkSchema(db)` — validates the handle, `db.exec(DDL)`, stamps
`library_state['pk.schema'] = '1'`, returns `{ version: 1, fresh }`. Idempotent.

Tables (all `pk_` prefixed, all additive):

| Table | Purpose | Required columns |
|---|---|---|
| `pk_state` | key/value UI + user settings | key PK, value TEXT, updated_at TEXT |
| `pk_ideas` | Idea incubator records | id PK, title, description, tags, status, priority, evidence, source_links, applications, next_steps, origin, book_id (FK nullable), node_ref, created_at, updated_at |
| `pk_idea_links` | Idea↔idea / idea↔concept links | id PK, from_id, to_id, kind TEXT, strength REAL, evidence TEXT, origin, created_at, UNIQUE(from_id,to_id,kind) |
| `pk_profile` | Editable profile entries | key PK, value, rationale, origin, evidence, explicitly_edited INT, updated_at |
| `pk_signals` | Permitted activity signals | id PK, kind, subject, weight REAL, source, observed_at, excluded INT |
| `pk_timeline_events` | Knowledge evolution events | id PK, ts, kind, subject, ref, book_id (FK nullable), actor, label, detail, created_at |
| `pk_projects` | Research workspace projects | id PK, title, description, status, questions, refs, tasks, milestones, progress REAL, created_at, updated_at |
| `pk_project_refs` | Document/concept ↔ project (no duplication) | id PK, project_id, ref_id, ref_kind, created_at |
| `pk_claims` | Evidence-bearing claims | id PK, text, verdict, classification, status, source_ids, quote, page, published_at, author, evidence_kind, rationale, provider TEXT, model TEXT, created_at, updated_at |
| `pk_evidence` | Grounding passages per claim | id PK, claim_id, source_ref, source_type, quote, page, published_at, author, kind, url, created_at |
| `pk_recall` | Recall suggestions and user decisions | id PK, ref, ref_kind, reason, score REAL, state, snoozed_until, shown_count INT, created_at, updated_at |
| `pk_gaps` | Gap / opportunity records | id PK, subject, kind, reason, priority REAL, refs, caveat, created_at |
| `pk_connections` | Cross-disciplinary connections | id PK, from_subject, to_subject, principle, evidence, references, applications, score REAL, verdict, provider TEXT, model TEXT, created_at |
| `pk_assistant_conversations` | Conversation metadata | id PK, title, created_at, updated_at |
| `pk_assistant_messages` | Messages with source references | id PK, conversation_id, role, content, sources, provider TEXT, model TEXT, created_at |
| `pk_graph_history` | Provenance-tracked graph changes | id PK, ts, action, node_id, edge_id, detail, origin, actor |
| `pk_graph_layouts` | Named 2D layouts | id PK, name, positions, created_at |
| `pk_jobs` | Background work queue | id PK, kind, state, payload, result, created_at, updated_at |
| `pk_audit` | Privacy-relevant user actions | id PK, ts, actor, action, ref, detail |

Indexes on every foreign-looking id, `kind`, `state`, and `ts` columns. No
table is named `documents`, `papers`, `items`, `files` or any reading-activity
name from the audit's `ACTIVITY_TABLE` regex.

---

## 3. Data store — `main/pk/store.js`

`createPkStore({ db })` calls `ensurePkSchema(db)` once and returns:

```js
{
  db,
  getState(key, fallback), setState(key, value), statePrefix(prefix),
  list(table, { where, order, limit }), get(table, id), insert(table, row),
  update(table, id, patch), remove(table, id),
  count(table), all(table),
  ideas: { list, get, save, remove, connect, connectionsFor },
  profile: { get, set, list, signals, addSignal, setExcluded },
  timeline: { list, add, point },
  projects: { list, get, save, remove, link, refsFor },
  claims: { list, get, save, evidenceFor, trace },
  recall: { list, save, decide, settings },
  gaps: { list, save, clear },
  connections: { list, save, clear },
  assistant: { conversations, messages, saveConversation, appendMessage, clearConversation },
  graphHistory: { list, add },
  layouts: { list, save },
  jobs: { enqueue, next, complete, fail, status },
  audit: { add, list }
}
```

`insert`/`update` whitelist column names against a per-table column map; a
renderer-supplied object can never inject SQL. JSON fields are stored with
`toJson` and read with `safeJson`.

---

## 4. Engine interface — `main/pk/engine/<name>.js`

Every engine exports exactly `{ create<Name>Engine }` and its factory accepts
the same context:

```js
const ctx = {
  db, store, contracts, settings, log,
  services: { graph, knowledge, kintel, intelligence, researchLab, ai, reading, search, lab },
  emit: (type, payload) => void
};
```

Every engine returns an object whose methods all follow the `{ ok }` convention
and are bounded by `LIMITS`. Engines may read any existing service; they write
**only** their own `pk_*` tables.

| Engine file | Factory | Required methods |
|---|---|---|
| `engine/graph.js` | `createGraphEngine` | `snapshot`, `expand`, `inspect`, `search`, `link`, `suggest`, `confirm`, `unlink`, `history`, `clusters`, `saveLayout`, `layouts` |
| `engine/profile.js` | `createProfileEngine` | `get`, `refresh`, `edit`, `exclude`, `signals`, `timeline` |
| `engine/ideas.js` | `createIdeasEngine` | `list`, `get`, `save`, `remove`, `connect`, `suggest` |
| `engine/timeline.js` | `createTimelineEngine` | `get`, `point`, `record`, `range` |
| `engine/assistant.js` | `createAssistantEngine` | `ask`, `history`, `conversations`, `clear` |
| `engine/recall.js` | `createRecallEngine` | `list`, `dismiss`, `snooze`, `save`, `settings`, `evaluate` |
| `engine/projects.js` | `createProjectsEngine` | `list`, `get`, `save`, `remove`, `link`, `unlink`, `report` |
| `engine/evidence.js` | `createEvidenceEngine` | `record`, `claims`, `trace`, `verify`, `classify` |
| `engine/gaps.js` | `createGapsEngine` | `list`, `refresh`, `prerequisites`, `recommendations` |
| `engine/connections.js` | `createConnectionsEngine` | `list`, `refresh`, `explain`, `projects` |
| `engine/dashboard.js` | `createDashboardEngine` | `get` — aggregates the ten engines, never re-implements them |
| `engine/privacy.js` | `createPrivacyEngine` | `settings`, `update`, `export`, `clear`, `audit` |
| `engine/background.js` | `createBackgroundEngine` | `enqueue`, `drain`, `status`, `stop` |
| `engine/telemetry.js` | `createTelemetryEngine` | `record`, `report` |
| `prompts.js` | `PROMPTS` object | `assistant`, `connection`, `gap`, `profile`, `evidence` — all require citation and refuse fabrication |

### Method contracts (most important ones)

- `graph.snapshot(params)` delegates to `services.graph.snapshot(params)`,
  adds `caveats.graph` and `provenanceLegend`, and returns the same shape plus
  `{ ok:true, view:'personal', ... }`. It never builds its own nodes.
- `graph.link/suggest/confirm/unlink` delegate to the existing graph service so
  rows land in `graph_edges`; each also appends a `pk_graph_history` row naming
  the actor, origin and evidence.
- `profile.get()` returns
  `{ ok:true, profile:{ mainInterests, emergingInterests, disciplines, depth,
  relatedDisciplines, progress, unexplored, themes, explanations, lastUpdated },
  caveat, editable:true }`.
  `why` explains each inferred interest using named signals. No field may be a
  sensitive attribute. `profile.edit` marks `explicitly_edited=1`.
- `ideas.save` accepts only whitelisted fields, normalises status to
  `IDEA_STATUSES`, and never mutates the original text on AI suggestion.
- `timeline.get({granularity, subject, project, from, to})` returns events with
  `actor` and `timeBasis` — one of `external-discovery`, `user-encounter`,
  `user-authored` — so an external publication date is never confused with the
  moment the user saw it.
- `assistant.ask({question, conversationId})` retrieves through
  `services.researchLab` / `services.ai` and returns
  `{ ok:true, answer, sources:[{ref,label,page,type,passage}], followUps,
  conversationId, caveat }`. If no grounded source exists, answer says so and
  `sources` is empty. `provider`/`model` are recorded on each message.
- `recall.list()` returns only items with a relevance reason and a `caveat`;
  `dismiss`/`snooze` persist the decision; frequency comes from user settings.
- `projects.save` stores references only; `pk_project_refs` points at existing
  document/concept ids. A document can belong to many projects without copies.
- `evidence.record` stores the exact passage, page, publication date and author
  from a source; `classification` is one of `VERDICTS`; `verify` delegates to
  research-lab claim verification; `trace` walks claim→evidence→source.
- `gaps.list()` distinguishes `library-gap` from `knowledge-gap` and always
  includes `CAVEATS.gap`.
- `connections.list()` returns only connections with an explicit shared
  principle and at least one source reference; unverified ones are labelled
  `verdict:'inferred'`.

---

## 5. Service facade — `main/pk/service.js` (orchestrator-owned)

`createPkService({ store, db, log, emit, services })` constructs all engines and
exposes one flat method surface named after the channels in §7. Methods are thin
delegations; no business logic lives here. `status()` reports feature
availability and table counts. `dispose()` stops background work.

`main/pk/index.js` exports `{ createPkService, registerPkIpc, CHANNELS }`.

---

## 6. Renderer — `renderer/pk/`

Each view module exports `mount<Name>(root, api)` returning `{ destroy, refresh }`.
`api` is `window.flipbook.pk`.

| File | Mount | Responsibility |
|---|---|---|
| `pk-core.js` | `mountCore` | shared DOM helpers, state, navigation callbacks, 2D canvas graph renderer |
| `dashboard.js` | `mountDashboard` | master dashboard: 10 live tiles wired to underlying objects |
| `graph-view.js` | `mountGraphView` | interactive 2D graph, search, neighbourhoods, layouts |
| `profile-view.js` | `mountProfileView` | interests, why-inferred, corrections, exclusions |
| `ideas-view.js` | `mountIdeasView` | idea capture + incubator board |
| `timeline-view.js` | `mountTimelineView` | daily/weekly/monthly/long-term/subject/project |
| `assistant-view.js` | `mountAssistantView` | conversational Q&A with source chips |
| `recall-view.js` | `mountRecallView` | forgotten knowledge, snooze/dismiss |
| `projects-view.js` | `mountProjectsView` | research workspaces |
| `evidence-view.js` | `mountEvidenceView` | claim/evidence/provenance viewer |
| `gaps-view.js` | `mountGapsView` | gap graph + prerequisite paths |
| `connections-view.js` | `mountConnectionsView` | cross-disciplinary map |
| `i18n.js` | `t`, `formatDate` | locale strings |
| `a11y.js` | `announce`, `trapFocus` | keyboard + screen reader support |

`pk.css` is the only stylesheet. It must use existing design tokens from
`renderer/tokens.css` and `renderer/app.css`, and must not modify or override
`leon-vasari-effects.css`, `panelui-components.css`, or the page-flip engine.

Only the orchestrator edits `renderer/index.html`, `renderer/app.js`,
`preload.js`, `main/ipc.js`, `main.js` and `package.json`.

---

## 7. IPC — `main/pk/ipc.js` and `preload.js`

Namespace `pk:`. `CHANNELS` is a literal map; `guard(fn)` converts throws into
`{ ok:false, code, message }`.

```
pk:status                 pk:dashboard
pk:graph:snapshot         pk:graph:expand       pk:graph:inspect
pk:graph:search           pk:graph:link         pk:graph:suggest
pk:graph:confirm          pk:graph:unlink       pk:graph:history
pk:graph:clusters         pk:graph:layout       pk:graph:layout:save
pk:profile:get            pk:profile:refresh    pk:profile:edit
pk:profile:exclude        pk:profile:signals
pk:ideas:list             pk:ideas:get          pk:ideas:save
pk:ideas:remove           pk:ideas:connect      pk:ideas:suggest
pk:timeline:get           pk:timeline:point
pk:assistant:ask          pk:assistant:history  pk:assistant:conversations
pk:assistant:clear
pk:recall:list            pk:recall:dismiss     pk:recall:snooze
pk:recall:save            pk:recall:settings
pk:projects:list          pk:projects:get       pk:projects:save
pk:projects:remove        pk:projects:link      pk:projects:report
pk:evidence:record        pk:evidence:claims    pk:evidence:trace
pk:evidence:verify
pk:gaps:list              pk:gaps:refresh       pk:connections:list
pk:connections:refresh    pk:connections:explain
pk:privacy:settings       pk:privacy:update     pk:privacy:export
pk:privacy:clear          pk:privacy:audit
pk:jobs:status
```

`main/pk/ipc.js` is required from `main/ipc.js` so reachability holds. Every
channel above is also a literal `ipcRenderer.invoke('pk:…')` in `preload.js`.
Broadcast channel: `pk:event` via `webContents.send` (not a handled channel).

---

## 8. Tests — `test/pk-*.test.js`

Each test family owns disjoint files:

| File | Coverage |
|---|---|
| `pk-contracts.test.js` | constants, helpers, caveats, id scheme |
| `pk-schema.test.js` | additive idempotent schema, version marker, FK shape |
| `pk-store.test.js` | CRUD, whitelisting, JSON round trip |
| `pk-graph.test.js` | relationship accuracy, provenance, no duplicate graph |
| `pk-profile.test.js` | signal weighting, de-overfit, exclusions |
| `pk-ideas.test.js` | persistence, statuses, AI suggestion non-mutation |
| `pk-timeline.test.js` | three time bases, granularities |
| `pk-assistant.test.js` | source grounding, follow-ups, no fabrication |
| `pk-recall.test.js` | relevance, dismiss/snooze, no repetition |
| `pk-projects.test.js` | multi-project links without duplication |
| `pk-evidence.test.js` | provenance chain, verdicts, no arbitrary certainty |
| `pk-gaps.test.js` | library-gap vs knowledge-gap, caveat |
| `pk-connections.test.js` | evidence-gated cross-disciplinary relevance |
| `pk-integration.test.js` | dashboard, IPC symmetry, reachability, regression seams |
| `pk-performance.test.js` | bounded queries at 20k nodes / 120k edges |
| `pk-privacy.test.js` | consent gating, local-first, export, deletion |

Run with:
`ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/pk-<name>.test.js`

---

## 9. Ownership matrix (45 concurrent agents)

Shared integration files are **orchestrator-only**: `main/ipc.js`, `main.js`,
`preload.js`, `package.json`, `renderer/index.html`, `renderer/app.js`,
`renderer/nav/*`, `test/integration-seams.test.js`, `tools/integration-audit.js`.

All other files are strictly disjoint; see `PLAN.md` §4 for the full assignment.
