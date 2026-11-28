# Batch 2 — AI Research & Intelligence Laboratory: delivery

All ten requested features are implemented as an **additive** upgrade. Batch 1
navigation, book collections, PDF reader, page-turn engine, import/export,
cloud integrations, settings, search, knowledge graph and recommendations are
untouched. No pre-existing module was rewritten.

## 1. Architecture changes

A new main-process subsystem `main/research-lab/` sits above the services Batch
1 already owns. It adds no second index, provider manager, HTTP stack or
database connection:

| Existing service | Reused for |
|---|---|
| `main/search` | library passage retrieval with page/section locations, indexed document text |
| `main/research` + `main/research/sources/*` | OpenAlex, Crossref, Semantic Scholar, arXiv, Europe PMC and 20 further connectors |
| `main/graph`, `main/knowledge` | graph neighbourhoods, subject clusters, coverage gaps |
| `main/ai` (`providers`, `citations`) | local Ollama / OpenAI-compatible / OpenCode model calls and citation finalisation |

A new `lab:*` IPC namespace (45 channels) is the only renderer surface. A new
`window.flipbook.lab` preload bridge exposes it; the renderer cannot reach a
store, model, provider, credential or source client.

Swarm execution is real: `main/research-lab/orchestrator.js` runs specialist
agents concurrently under a semaphore, shares one evidence pool, persists
every state change, and supports pause/resume/cancel/retry. Structured evidence
is exchanged between agents; model prose is stored as `analysis` and can never
be promoted to a quote or a citation.

No fabricated provenance: evidence is created only from retrieved text or a
source record, quotes must be literal retrieved spans, and empty retrieval
yields an explicit insufficient-evidence report.

## 2. Files

**New (main):** `main/research-lab/{contracts,schema,store,llm,prompts,retrieval,evidence,orchestrator,literature-review,gaps,comparison,claim-verification,citation-network,questions,chat,notebook,exports,ipc,index}.js`

**New (renderer):** `renderer/research-lab/{lab.css,lab-core,lab-view,lab-agents,lab-evidence,lab-compare,lab-graph,lab-chat,lab-notebook,lab-entry}.js`

**New (tests):** `test/lab-core.test.js`, `test/lab-features.test.js`

**New (docs):** `docs/architecture/RESEARCH_LAB_INTERFACES.md`,
`docs/api/RESEARCH_LAB_IPC.md`, `docs/manual/RESEARCH_LAB_MANUAL.md`,
`docs/agent/BATCH2_RESEARCH_LAB_DELIVERY.md`

**Modified (wiring only):**
- `main/ipc.js` — top-level require, additive guarded construction, service returned to MCP, shutdown getter.
- `main.js` — dispose Research Lab controllers on quit.
- `preload.js` — `lab` namespace with literal channel strings and two event subscriptions.
- `renderer/index.html` — one CSS link and nine script tags, before `app.js`; Leon Vasari links/loads remain last.
- `renderer/app.js`, `renderer/library.js` — one `research-lab` view branch each.
- `package.json` — `test:lab` script.

No component was removed or reordered destructively.

## 3. New dependencies

None. PDF/DOCX export uses the existing `pdf-lib` / `adm-zip` where available and
otherwise returns a clearly-flagged markdown fallback rather than a broken
file. All analysis is deterministic local code; a model is optional.

## 4. Database migrations

`main/research-lab/schema.js` adds nine tables by `CREATE TABLE IF NOT EXISTS`
only: `lab_sessions`, `lab_agents`, `lab_evidence`, `lab_projects`, `lab_notes`,
`lab_reports`, `lab_versions`, `lab_citations`, `lab_events`. A version marker
`research-lab.schema` is written to the existing `library_state` table (the
same convention used by Graph and Knowledge Evolution); `PRAGMA user_version`
is never touched. No existing table is altered, renamed or dropped. An older
build opening the same library simply ignores these tables.

## 5. Test results

- `npm run test:lab` — **18/18 pass** (contracts, schema safety, store CRUD,
  evidence integrity, autonomous agent, insufficient-evidence honesty,
  cancellation/persistence, all feature factories, claim verdicts, gap kinds,
  citation/similarity separation, exports, additive integration invariants).
- `npm run test:leon-vasari` — **5/5 pass**.
- `npm run test:panelui` — **13/13 pass**.
- Full `npm test` — the Batch 2 tests pass; 6 failures remain in **unrelated**
  concurrently-added work streams (`bookintel-performance.test.js` telemetry
  buffer; `integration-seams.test.js` checks for `kintel:*`, `bookintel`,
  `batch5/workspace-tabs` and `learn/batch3/ipc.js`). None of the failures names
  a `lab:` channel or a Research Lab module. The settings suite has one
  pre-existing batch5 failure (`handwriting: style is not defined`).

## 6. Known limitations

- Offline model fallback produces deterministic, prompt-derived structure. It
  is useful for indexing and triage, not a substitute for a configured model.
- Citation edges exist only where an upstream source actually returned a
  citation record. Without verified identifiers the citation graph is empty
  and marked `incomplete`, never populated with guesses.
- Chapter/section names come from the search index's heading metadata; a
  document without indexed headings reports page numbers only.
- PDF/DOCX report exports are minimal but valid; rich typography is out of
  scope. Unsupported formats return a flagged markdown fallback.
- Research-gap classes are explicitly separated into acknowledged, inferred
  and speculative, and every result carries a coverage disclosure.
- The Research Lab UI panels are functional and token-driven; a full visual
  polish pass against a live library was not performed in this batch.

## 7. Features still requiring external API access

Local analysis works entirely offline for every feature. The following become
richer when network access and source keys are configured in the existing
Settings → Research / Flipbook AI panes:

- external literature discovery and bibliography metadata (OpenAlex, Crossref,
  Semantic Scholar, arXiv, Europe PMC, CORE, DOAJ, OpenCitations and others);
- backward/forward citation expansion;
- external evidence for claim verification and literature reviews;
- model-backed decomposition, synthesis and question phrasing (Ollama,
  OpenAI-compatible local endpoints, or OpenCode CLI are preferred; no new
  paid API dependency was added).

## 8. Integrity checksums (SHA-256)

Representative modules:

```
main/research-lab/contracts.js        af94fbebec35211717719f43788a40717fc29ea41f4234b2b4426d03bcd911fa
main/research-lab/schema.js           2caec4bb106a167e3cd05c94cc19a3827fe955012ea784d099e07d98ded9bfb4
main/research-lab/store.js            5614b134f6ee39889f1e13d5b6b3e2677b6293f221f5ddb462e119041a41c316
main/research-lab/orchestrator.js     0aa0de62ff8b2c9a7d022784cbc2b42720f48dc3a001262127412dfb48d1890a
main/research-lab/evidence.js         9ab21853eda0f912e21a5af37765ca3dd54a6d7c278d4a157948504dea518386
main/research-lab/retrieval.js        4b00bf998ba36e95ad0f56cba6c35f62d8adbbffcc3b11e49584817ce912bd3c
main/research-lab/citation-network.js 14a318924c27a9f2b2a0e02b5722f3f8534e90d0f9bae23c29c6a0d92a7db815
main/research-lab/ipc.js              79d317bee4d76676b2f7d33aade27c62bb493d425b525593bef0b4b07976fbef
renderer/research-lab/lab-entry.js    1636c115a0fe313e49fd6df932582b2519f0e445c7b4a29d1274e0e7851679d4
test/lab-core.test.js                 e571cdcf1d3e512e11dd2a1a5b34d2379a606d2cb76cf53c5e3608f8c0e4480a
test/lab-features.test.js             3a00f63e3f121c740feea9d557883dc2afab90526e6fc3e1fbfb2cd39a28aa3e
```
