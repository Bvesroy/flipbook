# Research Lab — Batch 2 interface lock

This is the binding contract for all Batch 2 agents. It is additive: Batch 1
files are never rewritten. Read `main/research-lab/contracts.js`,
`main/research-lab/schema.js` and `main/research-lab/store.js` first.

## Rules for every agent

1. Own only the files named in your task. Never edit `main/ipc.js`, `preload.js`,
   `renderer/index.html`, `main.js`, `package.json`, or any pre-existing file.
   The coordinator wires those centrally.
2. Never fabricate a source, quote, DOI, author, page or finding. Evidence is
   created only from real retrieval results. Model-written text belongs in
   `analysis`, never in `quote`.
3. Use the existing Batch 1 subsystems; do not add a new network stack, provider
   manager, embedding engine or database. Reuse `main/search`, `main/research`,
   `main/knowledge`, `main/graph`, `main/ai`, `main/research/sources`.
4. Every public method returns a plain object or array that survives IPC
   structured cloning. No class instances, no functions, no DB handles.
5. All async work supports cancellation via an `AbortSignal`-like object
   (`{ aborted: boolean, addEventListener?, removeEventListener? }`) passed as
   `options.signal`. Check `signal.aborted` between unit operations.
6. Prefer deterministic local analysis; an LLM is optional enhancement. When a
   provider is unavailable, return real results with `offline: true`.

## Core module interfaces (implemented in Phase 1)

### `main/research-lab/llm.js`
`createLabModel({ providers, log, budget })` returns:
- `available()` → boolean
- `completeJson({ system, prompt, schema, label, signal })` → Promise
  `{ ok, data, raw, providerId, model, offline, reason? }`
- `completeText({ system, prompt, label, signal })` → Promise
  `{ ok, text, providerId, model, offline, reason? }`
- `status()` → `{ configured, providerId, model, calls, tokens }`

`schema` is the small JSON-schema subset from `main/research/agents/llm.js`
(`type`, `required`, `properties`, `items`, `enum`). Offline mode returns a
schema-shaped object derived from the supplied text; it invents no identifiers.

### `main/research-lab/prompts.js`
Exports pure functions, all of which take `(context)` and return
`{ system, prompt, schema }`:
`decompose`, `planAgents`, `synthesize`, `reviewFindings`, `reviewSection`,
`generateQuestions`, `verifyClaim`, `identifyGaps`, `comparePapers`.

### `main/research-lab/retrieval.js`
`createLabRetrieval({ search, research, knowledge, graph, store, log })` returns:
- `searchLibrary(query, opts)` → Promise `{ passages, errors }`
- `searchExternal(query, opts)` → Promise `{ records, errors }`
- `documentText(documentId, opts)` → Promise `{ text, title, pages } | null`
- `graphNeighborhood(nodeId, opts)` → `{ nodes, edges }`
- `knowledgeGaps(topic, opts)` → `{ gaps }`
- `sourceStatus()` → Promise `Array<{ id, label, ready, configured, enabled }>`

Normalized passage:
`{ documentId, title, page, chapter, text, score, source: 'library', location: { documentId, page, chapter }, metadata }`
Normalized external record:
`{ id, source, title, authors, year, doi, url, abstract, identifier, score, metadata }`

### `main/research-lab/evidence.js`
`createEvidenceBuilder({ retrieval, store, log })` returns:
- `collect({ sessionId, agentId, question, terms, documentIds, sources, limit, signal })` → Promise `{ evidence, errors }`
- `dedupe(items)` → items
- `conflicts(items)` → `[{ a, b, reason, evidence: [ids] }]`
- `validate(item)` → `{ valid, reason }`
- `coverage(items, question)` → `{ covered, missing }`
- `summarize(items)` → string

### `main/research-lab/orchestrator.js`
`createLabOrchestrator({ store, retrieval, evidence, model, broadcast, log, now })`
returns:
- `start(params)` → Promise session object (kicks off work in background)
- `get(sessionId)` → session with `{ ...session, agents, evidence, events }`
- `list(params)` → array
- `pause(sessionId)`, `resume(sessionId)`, `cancel(sessionId)` → session
- `retryAgent(sessionId, agentId)` → agent
- `remove(sessionId)` → `{ deleted }`
- `status()` → `{ available, sessions, active }`
- `dispose()` → void

`params`: `{ question, mode, documentIds, sources, projectId, maxAgents, signal? }`.
Progress is emitted through `broadcast('lab:event', { sessionId, type, payload })`
and persisted with `store.appendEvent`.

## Feature module interfaces

Each factory is `createXxx({ store, retrieval, evidence, model, orchestrator, log })`
and returns an object with the methods listed below. All methods are async
unless stated otherwise and accept `(params)` where params is a plain object.

- `literature-review.js` → `generate(params)`, `list(params)`, `get(id)`, `export(reviewId, format)`
- `gaps.js` → `analyze(params)`, `list(params)`, `get(id)`
- `comparison.js` → `compare(params)`, `get(id)`, `list(params)`
- `claim-verification.js` → `verify(params)`, `get(id)`, `list(params)`
- `citation-network.js` → `build(params)`, `neighborhood(params)`, `timeline(params)`, `get(id)`
- `questions.js` → `generate(params)`, `save(params)`, `list(params)`, `get(id)`
- `chat.js` → `newConversation(params)`, `ask(params)`, `history(id)`, `cancel(id)`, `list()`
- `notebook.js` → `createNote`, `updateNote`, `listNotes`, `createProject`, `listProjects`,
  `createReport`, `updateReport`, `listReports`, `exportReport(id, format)`, `linkEvidence`
- `exports.js` → `render(report, format)` → `{ content, mimeType, filename, binary? }`

Every result object includes `id`, `createdAt`, and an `evidence` array of
evidence ids. Every generated section carries `citations: [evidenceId]`.

## Renderer bridge (implemented centrally in preload.js)

All renderer modules use `window.flipbook.lab` (the coordinator adds it). Never
call `ipcRenderer` directly. The bridge is:

```
status()
start(params), get(sessionId), list(params), pause(id), resume(id), cancel(id),
retryAgent(sessionId, agentId), remove(id)
reviewGenerate(params), reviewList(), reviewGet(id), reviewExport(id, format)
gapsAnalyze(params), gapsList(), gapsGet(id)
compare(params), compareGet(id), compareList()
verify(params), verifyGet(id), verifyList()
citationsBuild(params), citationsNeighborhood(params), citationsTimeline(params), citationsGet(id)
questionsGenerate(params), questionsSave(params), questionsList(), questionsGet(id)
chatNew(params), chatAsk(params), chatHistory(id), chatCancel(id), chatList()
noteCreate(params), noteUpdate(id, patch), noteList(params)
projectCreate(params), projectList()
reportCreate(params), reportUpdate(id, patch), reportList(params), reportExport(id, format)
openDocument(documentId, location)
onEvent(handler)  // handler(payload) where payload = { sessionId, type, payload }
```

Every method returns a promise resolving to `{ ok: true, data }` or
`{ ok: false, code, message }`. Renderer code must check `ok` and show errors.

## Renderer registration

`window.ResearchLab` must expose `{ init, view, render, openProject, dispose }`.
`lab-entry.js` registers the section with
`window.NavRouter.register({ id: 'research-lab', view: 'research-lab', label: 'Research Lab', icon: 'flask', activate: ... })`.
It must not modify `nav/router.js` or `app.js`; the coordinator adds the view
dispatch case in `app.js`. Styles are scoped under `.rl-` and defined in
`renderer/research-lab/lab.css`; the coordinator adds the `<link>`/`<script>`
tags to `index.html`.
