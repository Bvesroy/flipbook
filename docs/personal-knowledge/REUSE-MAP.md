# Batch 6 — Verified reuse map (from architecture audit)

These are the **actual** live APIs from Batches 1–5, verified by source audit.
Every engine must delegate here. Do not implement a parallel version.

## Services available in `ctx.services` (from `registerIpc` return object)

`graph`, `knowledge`, `kintel`, `intelligence`, `researchLab`, `ai`, `reading`,
`search`, `workspace`, `relationships`, `journal`, `paper`, `discovery`, `ldr`,
`ingest`, `explorer`, `learn`, `text`, `settings`, `store`, `booksDir`,
`userData`, `onLibraryChanged`.

## Feature 51 — Knowledge graph → `services.graph`

- `graph.snapshot({scope,mode,limit,focus,depth,nodeKinds,edgeKinds,showAi})`
  → `{ok,scope,mode,nodes,edges,clusters,stats,truncated,rejectedEdges,build}`
- `graph.expand({id|nodeId,edgeKinds,limit})` → `{ok,node,nodes,edges,truncated}`
- `graph.inspect(id)` → `{ok,node,edges,counts,citations,inferences,userLinks,suggestions}`
- `graph.search({query,scope,limit})` → `{ok,items,query}`
- `graph.link({from,to,kind,evidence,confidence})` — user edge, origin `user`
  EXACT payload keys verified at `main/graph/db.js:518-553`: `from`, `to`,
  `kind` (one of `main/graph/constants.js` EDGE_KIND_LIST), `confidence`
  (finite, > 0), `evidence` (string >= 12 chars). Both endpoints must already
  exist in `graph_nodes`. The store sets `origin:'user'` itself.
- `graph.suggest(same payload)` — AI edge, origin `ai` set by the store
- `graph.confirm(edgeId)`, `graph.unlink(edgeId)` (external edges only)
- `graph.clusters({scope})`, `graph.layout()`, `graph.saveLayout(entries)`
- `graph.markStale(reason)`, `graph.rebuild(params)`, `graph.edges()`, `graph.nodes()`

Node ids are canonical (`book:<id>`, `paper:<id>`, `concept:<slug>`, etc.).
Edges live in `graph_edges` with `origin` + `confidence` + `evidence`.
`rejectedEdges` is how the existing service refuses unprovenanced input — reuse it.

## Feature 52 — Profile → `services.knowledge` + `services.intelligence`

- `knowledge.identity()` → profile description with caveat; `knowledge.identityEdit`,
  `knowledge.identityClear`, `knowledge.identityReset`
- `knowledge.map({...})`, `knowledge.timeline({...})`, `knowledge.evolution({...})`
- `intelligence.snapshot()`, `intelligence.timeline()`, `intelligence.topics()`,
  `intelligence.insights()`, `intelligence.recommendations()`
- Activity weights already exist in `main/knowledge/contracts.js`:
  `ACTIVITY_WEIGHTS`, `ACTIVITY_CAPS` — reuse, do not re-tune from scratch.
- Reuse `CAVEATS.profile` from `main/knowledge/contracts.js` (`IDENTITY_CAVEAT`).

## Feature 53 — Ideas → `services.knowledge` + `services.search`

- `search.search(query, filters, {limit})` for source text
- `knowledge.node(id)`, `knowledge.searchNodes(query,limit)`
- Idea rows are new `pk_ideas`; sources are existing ids. AI suggestion only
  writes to `pk_idea_links` with `origin:'ai'` and never edits the original idea.

## Feature 54 — Timeline → `services.knowledge` + `services.reading`

- `knowledge.timeline({...})`, `knowledge.timelinePoint({...})`,
  `knowledge.timelineDelta({...})`, `knowledge.snapshots({...})`
- `reading` service: sessions/page activity; never treat `page_visits` as duration
  (integration audit forbids it).
- Three time bases MUST stay distinct: `external-discovery` (publication date),
  `user-encounter` (first open/record in app), `user-authored` (note edit).

## Feature 55 — AI assistant → `services.researchLab` + `services.ai`

Grounded library-wide Q&A (preferred):
- `researchLab.chatNew(params)` → conversation id
- `researchLab.chatAsk({conversationId, question, signal})`
  → `{ok,id,turnId,conversationId,question,text,analysis,passages,citations,
      evidence,unavailable,retrievalErrors,stages,contextBudget,insufficient,
      warnings,unverifiedQuotes,modelReason,cancelled}`
- `researchLab.chatHistory(conversationId)`, `researchLab.chatList()`
- Raw passages only: `researchLab.modules.retrieval.searchLibrary(query,
  {limit,documentIds,sources,signal})` → `{passages,errors}`; passage has
  `{documentId,title,author,page,text,score,sourceId,location,metadata}`.
- Source id format: `book:<id>` — canonical, never `doc:`/`document:`.

Explicit external-AI consent (do not bypass):
- `ai.providers.needsConsent(providerId)` → boolean (false for local providers)
- `ai.providers.approve(providerId)`, `ai.providers.revoke(providerId)`
- `ai.publicSettings()` → `{allowExternalKnowledge,consent,providers,...}`
- `ai.chat.ask({bookId,conversationId,question,context,mode,allowIndexing})`
  → `{turnId,text,citations,sources,warnings,insufficient,context,searchMode,model}`

**Mapping for `assistant.ask`:** call `researchLab.chatAsk`, map `text`→`answer`,
map `passages`/`citations`→`sources[{ref,label,page,type,passage}]`, carry
`insufficient`/`unverifiedQuotes`, record provider/model from the result, and
persist to `pk_assistant_messages`. If no citation survives, say so — never
fabricate a source.

## Feature 56 — Recall → `services.intelligence`, `services.reading`

- `intelligence.snapshot()`, `intelligence.timeline()`, `intelligence.topics()`
- `knowledge.timeline({...})` for "not revisited" detection
- `reading` for last-seen timestamps (never invent a memory)
- Dismiss/snooze persist in `pk_recall`; frequency from `pk_state` user settings.

## Feature 57 — Projects → `services.researchLab`

- `researchLab.projectCreate(...)`, `researchLab.projectList()`
- `researchLab.noteCreate/noteUpdate/noteList`, `researchLab.reportCreate/reportUpdate`
- `researchLab.gapsList`, `researchLab.citationsBuild`, `researchLab.openDocument`
- `pk_project_refs` stores references to existing ids only — no document copies.

## Feature 58 — Evidence & confidence → `services.researchLab`

- `researchLab.verify({claim,limit,documentIds,sources})`
  → `{type:'claim-verification',claim,verdict,confidence:{level,score},
      reasoning,supportingPassages,contradictingPassages,evidence,scores,
      safeguards,offline,warnings,...}`
  Existing verdicts: `supported`, `partially-supported`, `contradicted`,
  `context-dependent`, `insufficient-evidence`. Map these to the seven
  `VERDICTS` classifications in CONTRACT.md §1 without inventing numbers.
- `researchLab.modules.evidence.collect(params)` → `{evidence,errors}` for raw
  grounded evidence. `quote` is only ever a literal retrieved slice.
- `researchLab.modules.model.status()` → `{configured,providerId,model,calls,tokens}`
- `createClaimVerification` exports `SCORING_RULE` — use its explanation when
  asked "how was this calculated", never a bare arbitrary score.

## Feature 59 — Gaps → `services.knowledge` + `services.kintel`

- `knowledge.gaps(params)`, `knowledge.pathway(params)`, `knowledge.pathways(params)`
- `kintel` facade methods (verified `main/kintel/service.js:115-183`):
  `detectGaps`, `setMastery`, `alternativePaths`, `validateDependencies`,
  `recommend`, `discover`, `findRelated`, `connected`, `personalTimeline`,
  `subjectHistory`, `search`, `interpret`, `suggest`, `explain`
- `intelligence.recommendations()`, `intelligence.insights().foundationalGap`
- Always attach `GAP_CAVEAT` / `CAVEATS.gap` from the knowledge module.
- Distinguish `library-gap` (no document here) from `knowledge-gap` (a concept
  referenced but never studied) — absence in library is NOT ignorance.

## Feature 60 — Cross-disciplinary → `services.kintel` + `services.graph`

- `kintel` channels: `connections.for`, `connections.related`, `connections.add`,
  `serendipity.discover`, `serendipity.feedback`
- `graph.expand`, `graph.inspect`, `graph.clusters`
- `knowledge.clusters`, `knowledge.discover`
- A suggestion is stored only with an explicit shared principle and at least
  one source reference; otherwise `verdict:'inferred'`.

## Important conventions

- IPC channels are namespaced; `pk:` is new and collides with nothing.
- `graph:` is the existing graph service. `lab:` research-lab. `ai:assist:*` AI.
  `knowledge:*`, `intelligence:*`, `kintel:*` are already taken.
- Node key prefixes: only canonical list in CONTRACT.md §0 rule 3.
- `main/ai/` has NO SQLite tables — do not create a vector DB.
- AI output columns need `provider` and `model` (integration audit rule).
