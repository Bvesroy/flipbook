# Batch 6 — Feature acceptance matrix (51–60)

**Evidence basis.** This matrix is written from the binding interface documents:
`docs/personal-knowledge/CONTRACT.md`, `PLAN.md`, `IPC-CONTRACT.md`,
`RENDERER-CONTRACT.md` and `REUSE-MAP.md`. It is a contract matrix, not a
verification report: the docs agent did not run the application or any test
suite. Where an engine was prescribed but not yet present on disk when the
contracts were authored, the entry below still records the prescribed file —
see `IPC-CONTRACT.md` §"Implementation status legend".

All ten engines share one context (`db`, `store`, `contracts`, `settings`, `log`,
`services`, `emit`) and may write only their own `pk_*` tables. All methods
return `{ ok: true, ... }` or `{ ok: false, code, message }`. Renderer views are
classic scripts registering as `window.PK.Views.<name>` and calling only the
shared `window.flipbook.pk` bridge.

## Matrix

| ID | Name | Main-process engine file | Renderer view file | IPC channels used | Reused Batches 1–5 services | Provenance rule | User control | Test file |
|---|---|---|---|---|---|---|---|---|
| 51 | Knowledge Graph | `main/pk/engine/graph.js` | `renderer/pk/graph-view.js` | `pk:graph:snapshot`, `:expand`, `:inspect`, `:search`, `:link`, `:suggest`, `:confirm`, `:unlink`, `:history`, `:clusters`, `:layout`, `:layout:save` | `services.graph`: `snapshot`, `expand`, `inspect`, `search`, `link`, `suggest`, `confirm`, `unlink`, `clusters`, `layout`, `saveLayout` | Every edge carries `origin` + `evidence`; `ai`/`derived`/`extracted` are inferred, never verified; only bibliographic `cites` is fact; each change appends a `pk_graph_history` row with actor, origin, evidence | Create/unlink user edges; confirm or reverse an AI suggestion; save named layouts | `test/pk-graph.test.js` |
| 52 | Knowledge Profile | `main/pk/engine/profile.js` | `renderer/pk/profile-view.js` | `pk:profile:get`, `:refresh`, `:edit`, `:exclude`, `:signals` | `services.knowledge` (`identity*`, activity weights from `main/knowledge/contracts.js`, `CAVEATS.profile`); `services.intelligence` (`snapshot`, `topics`, `insights`) | Inferred interests explained by named signals; no sensitive personal attribute inferred; user edits stored `origin:'user'`, `explicitly_edited=1`; profile caveat shown verbatim | Edit any profile entry with rationale; exclude/re-include a signal or subject; refresh preserves explicit edits | `test/pk-profile.test.js` |
| 53 | Idea Incubator | `main/pk/engine/ideas.js` | `renderer/pk/ideas-view.js` | `pk:ideas:list`, `:get`, `:save`, `:remove`, `:connect`, `:suggest` | `services.knowledge` (`node`, `searchNodes`), `services.search` (`search`) for grounding | Links require evidence; AI suggestions stored separately with `origin:'ai'` / `verdict:'inferred'`; original idea text is never mutated by a suggestion | Create/edit/archive ideas; connect to ideas or concepts with evidence; accept or ignore suggestions | `test/pk-ideas.test.js` |
| 54 | Evolution Timeline | `main/pk/engine/timeline.js` | `renderer/pk/timeline-view.js` | `pk:timeline:get`, `:point` | `services.knowledge` (`timeline`, `timelinePoint`, `timelineDelta`, `snapshots`), `services.reading` (sessions; `page_visits` never used as duration) | Every event has `actor` and a `timeBasis` of `external-discovery`, `user-encounter` or `user-authored`; clocks never conflated | Choose granularity (day/week/month/long-term/subject/project), date range, subject or project; inspect a point | `test/pk-timeline.test.js` |
| 55 | AI Assistant | `main/pk/engine/assistant.js` (+ `main/pk/prompts.js`) | `renderer/pk/assistant-view.js` | `pk:assistant:ask`, `:history`, `:conversations`, `:clear` | `services.researchLab` (`chatNew`, `chatAsk`, `chatHistory`, `chatList`, `modules.retrieval.searchLibrary`); `services.ai` (`providers.needsConsent/approve/revoke`, `publicSettings`, `chat.ask`) | Answer grounded in retrieved passages; if no citation survives, the answer says so and `sources` is `[]`; provider/model recorded on each message; no fabricated source | Ask questions; open/clear conversations; approve or revoke external-AI consent | `test/pk-assistant.test.js` |
| 56 | Recall & Memory | `main/pk/engine/recall.js` | `renderer/pk/recall-view.js` | `pk:recall:list`, `:dismiss`, `:snooze`, `:save`, `:settings` | `services.intelligence` (`snapshot`, `topics`), `services.knowledge.timeline`, `services.reading` (last-seen) | Every item has a relevance reason and the verbatim recall caveat; nothing is asserted as a fact; dismissed/snoozed items are not re-suggested for the decided window | Dismiss, snooze until a chosen date, or save an item; set prompt frequency | `test/pk-recall.test.js` |
| 57 | Research Projects | `main/pk/engine/projects.js` | `renderer/pk/projects-view.js` | `pk:projects:list`, `:get`, `:save`, `:remove`, `:link`, `:report` | `services.researchLab` (`projectCreate`, `projectList`, `noteCreate/Update/List`, `reportCreate/Update`, `gapsList`, `citationsBuild`, `openDocument`) | `pk_project_refs` stores ids only — references, no document copies; a document may belong to many projects; report carries its caveat | Create/edit/remove projects; link or unlink existing documents/concepts; inspect report and progress | `test/pk-projects.test.js` |
| 58 | Evidence & Confidence | `main/pk/engine/evidence.js` | `renderer/pk/evidence-view.js` | `pk:evidence:record`, `:claims`, `:trace`, `:verify` | `services.researchLab` (`verify`, `modules.evidence.collect`, `modules.model.status`) | Exact quote, page, publication date and author from one source; verdicts are `VERDICTS` labels, not arbitrary numbers; provider/model on model output; trace walks claim → evidence → source | Record a claim with a passage; run verification; trace to source; review verdict and rationale | `test/pk-evidence.test.js` |
| 59 | Knowledge Gaps | `main/pk/engine/gaps.js` | `renderer/pk/gaps-view.js` | `pk:gaps:list`, `:refresh` | `services.knowledge` (`gaps`, `pathway`, `pathways`), `services.kintel` (`detectGaps`, `recommend`, `alternativePaths`, `validateDependencies`), `services.intelligence`, `CAVEATS.gap` | `library-gap` distinct from `knowledge-gap`; gap caveat and `CAVEATS.gap` displayed verbatim — absence in library is not evidence of ignorance | Filter by kind/subject; refresh gaps; follow prerequisite paths and refs to originals | `test/pk-gaps.test.js` |
| 60 | Cross-disciplinary Connections | `main/pk/engine/connections.js` | `renderer/pk/connections-view.js` | `pk:connections:list`, `:refresh`, `:explain` | `services.kintel` (`connections.*`, `serendipity.*`), `services.graph` (`expand`, `inspect`, `clusters`), `services.knowledge` (`clusters`, `discover`) | Stored only with an explicit shared principle and ≥1 source reference; otherwise `verdict:'inferred'`; provider/model recorded on model output | Refresh connections; explain principle/evidence; open references | `test/pk-connections.test.js` |
| — | Master Second Brain dashboard | `main/pk/engine/dashboard.js` | `renderer/pk/dashboard.js` (shell installed by `renderer/pk/pk-core.js`) | `pk:dashboard` (+ bootstrap `pk:status`, `pk:jobs:status`) | Aggregates all ten engines through `main/pk/service.js`; no service is re-implemented | Tile counts/summaries come from the ten underlying engines; every caveat is forwarded verbatim; availability failures shown as unavailable, never as zero results | Open any tile via `PK.navigate`; refresh tiles; react to `pk:event` updates | `test/pk-integration.test.js` |

## Master dashboard composition

- Mounted by `window.PersonalKnowledge.mount(content)`; `dashboard.js` is the
  last script loaded and registers the shell.
- `createDashboardEngine().get()` calls `pk:dashboard` and assembles ten live
  tiles — graph, profile, ideas, timeline, assistant, recall, projects,
  evidence, gaps, connections — each with a live count/summary and a `navigate`
  descriptor; tile clicks are delegated to `PK.navigate(view)`.
- It performs no data fetching of its own and re-implements no engine logic. It
  reads `pk:status` for feature availability and `pk:event` broadcasts
  (`graph:changed`, `profile:edited`, `ideas:changed`, `recall:decided`, etc.)
  to refresh affected tiles; a dropped event is recovered by `refresh()`.
- Shared infrastructure: `main/pk/contracts.js`, `validation.js`, `schema.js`,
  `store.js`, `service.js`, `ipc.js`, `index.js`, `prompts.js`; cross-cutting
  engines `privacy.js` (settings/export/clear/audit), `background.js`
  (`pk:jobs:status`) and `telemetry.js` (reports only, no renderer channel).
  Privacy controls require explicit consent before any external AI call; local
  retrieval stays on the device.

## Preserved invariants

Batch 6 adds `renderer/pk/` and `pk_*` tables only. It does not modify the
page-flip engine, the Leon Vasari effects or PanelUI:

- **Page-turn effect:** St.PageFlip 3D engine in
  `renderer/tabs/document-pane.js`; must stay functional and unobstructed.
  Contract check: `npm run test:pageturn:contract`
- **Leon Vasari effects:** `renderer/leon-vasari-effects.css` and
  `renderer/leon-vasari-effects.js` stay linked from `renderer/index.html`;
  archival tokens, grain, floor shadow, cursor and parallax tilt are permanent.
  Contract check: `npm run test:leon-vasari`
- **PanelUI:** `renderer/panelui-components.css` / `renderer/panelui.js`
  components and animations unchanged. Contract check: `npm run test:panelui`

**Test status: not run by docs agent.** The three commands above are recorded
as the exact invariant checks to run; no pass/fail claim is made here.
