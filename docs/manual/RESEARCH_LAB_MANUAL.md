# Research Lab — User Manual

Research Lab is a workspace of ten research features built on the library you already have. It reads your indexed documents and the configured research sources, and it stores its own sessions, evidence, notes, projects and reports alongside the library. It does not create a second index, a second database or a second network stack.

Four rules govern every feature in this manual:

1. **No fabricated sources.** A `quote` is written only when that exact text was retrieved from a document or a source record. Text a model writes is stored as `analysis`, never as `quote`. Titles, authors, years, DOIs and page numbers are never invented.
2. **Unindexed documents are reported as unavailable.** If a document has no index, its text cannot be retrieved and the feature says so; it does not guess what the document says.
3. **Gaps are labelled.** A research gap is shown as *acknowledged* (stated by a source), *inferred* (derived from coverage patterns) or *speculative* (unverified opportunity). These classes are never collapsed into one list of "gaps".
4. **An AI answer is never evidence.** Model output can propose a query, a phrasing, a summary or an analysis. It cannot become a source, a citation, a quote or the support for a verification verdict.

This manual follows the Research Lab interface lock in `docs/architecture/RESEARCH_LAB_INTERFACES.md`. That lock defines the vocabulary, the renderer bridge and the hard ceilings used below.

---

## 1. Getting started

Open **Research Lab** from the navigation. It is a registered view (`research-lab`, label "Research Lab"), with its own scoped styles. All renderers talk to it through `window.flipbook.lab`; every call returns `{ ok: true, data }` or `{ ok: false, code, message }`, and the UI shows the error when `ok` is false.

### Modes

A research session starts with a question and a mode. Modes set how broad the run is:

| Mode | Use |
| --- | --- |
| `quick` | A short answer from the nearest available evidence. |
| `detailed` | The default; a balanced pass over library and configured sources. |
| `deep` | More agents, more retrieval and more time, within the hard ceilings. |
| `literature` | Emphasises published literature and bibliographic metadata. |
| `technical` | Emphasises methods, architectures and datasets. |
| `comparative` | Emphasises side-by-side comparison across papers. |

### Stages and status

A session advances through these stages: **Understanding the objective → Decomposing the question → Discovering sources → Retrieving documents → Extracting evidence → Comparing findings → Identifying gaps → Synthesizing report → Complete**. Session status is `queued`, `running`, `paused`, `cancelled`, `done` or `error`; an agent status is `queued`, `running`, `waiting`, `done`, `failed` or `cancelled`. Progress rises only when the engine reports a step.

### Evidence vocabulary

| Kind | Meaning |
| --- | --- |
| `passage` | Exact text retrieved from an indexed document. |
| `metadata` | Bibliographic metadata verified at a source. |
| `abstract` | A source-supplied abstract; not a quote. |
| `claim` | An analysis statement derived from evidence. |
| `observation` | A recorded observation. |

Each result carries an `id`, a creation time and an `evidence` array of evidence ids; each generated section carries `citations` (evidence ids). Source type is `library`, `external`, `notebook` or `graph`. Confidence is reported as `high`, `medium` or `low` with a numeric score.

### Hard ceilings

A caller may lower these; none may be raised past them: 12 agents, concurrency 6, 400 evidence items, 120 external results, 200 passages, 40 model calls, 160 000 tokens, 15 minutes and 120 000 report characters. Defaults are 6 agents, concurrency 4, 120 evidence, 60 external results, 80 passages, 20 model calls, 80 000 tokens and 7 minutes. A run that finds nothing from any source reports that explicitly instead of inventing a result.

---

## 2. Autonomous research agent

**What it does.** Takes one research question and runs it end to end: understand the objective, decompose it, discover sources, retrieve documents, extract evidence, compare findings, identify gaps and synthesize a report. It is a session, not a conversation; you start it, watch progress and read the delivered result.

**In the UI.** Enter the question in the New session field, choose a mode, optionally select documents and sources, set the project and agent limit, then **Start**. The session list shows status, stage and progress; the session detail shows agents, evidence and events. Use **Pause**, **Resume**, **Cancel**, **Retry agent** and **Remove**. Events are streamed while the session runs.

**Evidence it requires.** A question, a mode and at least one usable source: indexed library documents (`documentIds`), enabled external sources (`sources`), or both. An attached project is optional. Library passages come from the existing index; external records come from the configured research sources.

**What it will not do.** Invent a source, an identifier or a quotation; count model-written text as evidence; report progress that no engine step produced; exceed the ceilings; or claim a completed result when no evidence was found. Without a configured provider the run still returns real results with `offline: true`.

---

## 3. Multi-agent swarm

**What it does.** The same research session staffed by multiple specialist agents: physics, chemistry, engineering, academic, critic, synthesizer and general. Agents share a workspace, submit findings with provenance, and their duplicate submissions collapse to one evidence row by content-based identity. Conflicting values are recorded as conflicts instead of silently overwriting one another.

**In the UI.** Start a session with more than one agent, or raise the agent limit up to the ceiling of 12 (concurrency ceiling 6). The agent cards show role, task, status, progress and findings count, with **Inspect**, **Stop** (cancel) and **Retry** where meaningful. Pause stops new work starting while running work finishes; cancel aborts in-flight work. Neither loses findings already submitted.

**Evidence it requires.** The same inputs as the autonomous agent, plus distinct agent tasks derived from the question. Findings must be backed by retrieved evidence; corroboration comes from independent sources, not from several agents restating the same row.

**What it will not do.** Spawn more agents or run more concurrently than the ceilings; present a duplicate as independent corroboration; fabricate a finding to fill an empty agent card; or hide a failed agent — failures and cancellations are shown as partial states, not as a failed session.

---

## 4. Literature review generator

**What it does.** Generates an editable literature review from the evidence collected for a session. The report is assembled from the standard sections — executive summary, objectives, methodology, background, historical development, theories, findings, agreement, conflicts, comparison, limitations, gaps, conclusions and bibliography — and every generated section carries citations by evidence id.

**In the UI.** Open a session that has collected evidence, then **Generate review** (`reviewGenerate`). Previous reviews are listed and can be reopened (`reviewGet`) and exported (`reviewExport`). The generated text is stored as plain text plus a structured payload, so edits are preserved and version history is kept.

**Evidence it requires.** Collected evidence with real citations: indexed passages for library content and verified bibliographic metadata for external papers. A section without supporting evidence is withheld or marked, not filled with plausible prose.

**What it will not do.** Write an uncited section as if it were sourced, invent a bibliography entry, quote a source it did not retrieve, or turn a model summary into a citation.

---

## 5. Research gap discovery

**What it does.** Finds gaps in the collected coverage and classifies each one. **Acknowledged** means a source stated the limitation or future direction itself (quoted). **Inferred** means Flipbook derived it from a pattern in what the sources cover. **Speculative** means an unverified opportunity. The class is part of the result and is shown in the UI.

**In the UI.** From a session or a topic, run **Analyze gaps** (`gapsAnalyze`). Results are listed (`gapsList`) and reopened (`gapsGet`). Each gap shows its kind, the evidence behind it and, for an acknowledged gap, the source statement.

**Evidence it requires.** Quoted statements of limitations or future directions from retrieved sources for acknowledged gaps; coverage patterns across retrieved passages and the knowledge graph for inferred gaps. A speculative gap is explicitly marked as unverified.

**What it will not do.** Present an inferred or speculative gap as something a source said; manufacture a limitation for a document it could not read; or drop the kind label and merge all three classes into one list.

---

## 6. Paper comparison

**What it does.** Compares two or more papers across the axes supported by their evidence, producing a structured comparison with citations to the passages and metadata behind each point.

**In the UI.** Select the papers to compare (or give their identifiers) in a session or from the library, then **Compare** (`compare`). Saved comparisons are reopened with `compareGet` and listed with `compareList`.

**Evidence it requires.** Resolved papers: verified bibliographic metadata, or indexed passages from owned documents. Comparison points must trace to those records by evidence id.

**What it will not do.** Compare a paper it could not resolve, invent an attribute (a dataset, result or publication year) not present in the evidence, or present an unindexed document's contents as known.

---

## 7. Claim verification

**What it does.** Tests a claim against source-grounded evidence and returns one of five verdicts: **supported**, **partially-supported**, **contradicted**, **context-dependent** or **insufficient-evidence**. The verdict is tied to the evidence ids that justify it.

**In the UI.** Enter the claim and the scope (session, documents or sources), then **Verify** (`verify`). Results are listed (`verifyList`) and reopened (`verifyGet`) with the supporting and contradicting evidence and the reason for the verdict.

**Evidence it requires.** Retrieved passages, verified metadata and source-supplied abstracts. A lookup that fails during an outage is recorded; it is not converted into a verdict. When the evidence does not settle the claim, the verdict is `insufficient-evidence`.

**What it will not do.** Treat an AI answer, a model-written `analysis` field or an unverified suggestion as evidence; mark a claim supported on model say-so; invent a source to raise confidence; or hide a failed lookup by reporting a stronger verdict.

---

## 8. Citation network explorer

**What it does.** Builds a citation network from real citation edges, explores the neighbourhood of a node, and renders a timeline. Confirmed citation edges and shared-vocabulary relationships are kept distinct.

**In the UI.** Build a network for a paper, identifier or session (`citationsBuild`), open a node's neighbourhood (`citationsNeighborhood`), view the year-ordered timeline (`citationsTimeline`), and reopen a saved network (`citationsGet`). Nodes link back to their documents or source records where available.

**Evidence it requires.** Verified identifiers and the citation metadata returned by the configured citation sources, plus existing library and graph data. An edge is stored only when a source reported it.

**What it will not do.** Invent a DOI, a title, a year or a citation edge; treat "shares vocabulary with this paper" as a real citation; or show an edge whose identifier could not be resolved as verified.

---

## 9. Research question generator

**What it does.** Proposes research questions at a chosen level: foundational, intermediate, advanced, experimental, engineering, theoretical or interdisciplinary. Questions can be saved to a project and revisited.

**In the UI.** Give a topic or a session, choose a level, then **Generate questions** (`questionsGenerate`). Save the ones you want (`questionsSave`); saved sets are listed (`questionsList`) and reopened (`questionsGet`).

**Evidence it requires.** The topic, the collected evidence and the coverage record, so a suggested question can be tied to what the sources actually leave open. A question is a suggestion, not a finding.

**What it will not do.** Invent a citation to justify a question, assert that a question is unanswered when the coverage was never checked, or present a generated question as sourced evidence.

---

## 10. Multi-document research chat

**What it does.** A question-and-answer conversation grounded in several documents at once. Each turn retrieves passages from the selected indexed documents and answers from those passages, with citations by evidence id. Conversations are kept separate and have a history.

**In the UI.** Start a conversation (`chatNew`) with the documents in scope, ask a turn (`chatAsk`), read prior turns (`chatHistory`), cancel a running turn (`chatCancel`), and switch between conversations (`chatList`). A turn can be interrupted while it is running.

**Evidence it requires.** Indexed documents in the conversation's scope; an unindexed document contributes nothing and is reported as unavailable. Answers are grounded in retrieved passages only. Outside knowledge is not used unless the reader explicitly enables it in settings.

**What it will not do.** Cite a document that was not retrieved or indexed, invent a page number, answer from general knowledge when grounding is required, or treat its own earlier answer as evidence for a later one. When the retrieved passages do not support an answer, it says so instead of guessing.

---

## 11. Research notebook and intelligence reports

**What it does.** A place to keep research notes and finished reports. Notes are Markdown, can be tagged, link to books, graph nodes and evidence ids, and are versioned on edit. Projects group questions, notes and reports. Reports stay editable: the generated document is stored as plain text plus a structured payload, with version history.

**In the UI.** Create a project (`projectCreate`) and select it. Create notes (`noteCreate`), edit them (`noteUpdate`) and list them (`noteList`); link evidence from a session or result into a note (`linkEvidence`). Create a report from a session or generated review (`reportCreate`), edit it (`reportUpdate`), list it (`reportList`) and export it (`reportExport`).

**Evidence it requires.** Only what you link. A note or report may contain your own writing; any linked citation must resolve to real evidence. Reports generated from a session inherit that session's evidence ids.

**What it will not do.** Fabricate a linked source or identifier, silently discard an earlier version of a note or report, or relabel your own commentary as verified evidence.

---

## 12. Configuring local providers

Research Lab reuses the existing **Flipbook AI** settings; it has no separate provider manager. Open **Settings → Flipbook AI** and choose the active provider. Switching provider or model takes effect on the next request; no restart is needed. API keys are stored in the login Keychain under `com.flipbook.ai.<providerId>` and are never returned to the renderer, logged or written into settings.

| Provider | Settings to check | Notes |
| --- | --- | --- |
| **Ollama (local)** | Kind `ollama`; base URL `http://127.0.0.1:11434`; model (default `llama3.2`); embedding model (default `nomic-embed-text`). | Local, no key. Start it with `ollama serve` if it is not reachable. It is the only provider that also embeds without a key. |
| **OpenAI-compatible** | Kind `openai`; base URL (default `https://api.openai.com/v1`); model (default `gpt-4o-mini`); embedding model; API key in Keychain. | Also covers OpenRouter, Groq, LM Studio, llama.cpp, vLLM and LocalAI — point the base URL at the compatible endpoint. Needs consent for off-machine content. |
| **CLI agent (OpenCode)** | Kind `opencode`; transport `auto` (or `cli`/`http`); CLI binary field; optional HTTP base URL (default `http://127.0.0.1:4096`). | Leave the CLI binary empty to detect `opencode`, then `kilo`, then `agy`; set it explicitly to pin one. Argument shape is chosen from the binary's name, because the CLIs do not share a command line. CLI failures show the CLI's own last line. |
| **Custom endpoint** | Kind `openai`; base URL and model; API key. | Any other OpenAI-dialect HTTP endpoint. |

Local endpoints (`localhost`, `127.0.0.1`, `::1`, `0.0.0.0`, `host.docker.internal` and `*.local`) are treated as local and need no consent. Non-local providers require the reader's approval before excerpts are sent. Only retrieved passages are sent to a provider; the PDF, its path, its title and the library do not leave the machine.

**A provider is optional.** Research Lab prefers deterministic local analysis and uses a model only as an enhancement. With no provider available, real retrieval and analysis still run and results are marked `offline: true`; identifiers are not invented in offline mode.

---

## 13. Exports

Reports and generated reviews can be exported. The exporter returns content, a MIME type, a filename and a binary flag where the format needs it.

| Format | Use |
| --- | --- |
| **Markdown** | Editable text with citations by evidence id; the default working format. |
| **PDF** | Fixed-layout document for sharing or printing. |
| **DOCX** | Editable Word document. |
| **BibTeX** | Bibliography entries built from verified bibliographic metadata. |
| **RIS** | The equivalent reference-manager exchange format. |

Bibliographic exports carry only verified fields. A record that could not be resolved is not written into BibTeX or RIS with an invented DOI, author or year. Exports do not add evidence to the library; they render what the report already cites.

---

## 14. Troubleshooting

### Unavailable sources and documents

- Check **source status** (`status()` / `sourceStatus()`). Each source reports `ready`, `configured` and `enabled`. A source that is not configured or not enabled contributes nothing and is reported as such.
- Search calls return an `errors` array alongside their results. Read it: a failed source is listed, not silently replaced.
- A document that has not been indexed cannot be read. Index it first (or open it so the existing AI indexer can build its index). Research Lab reports an unindexed document as unavailable rather than guessing its contents.
- If a session ends with `no-evidence`, that is the engine reporting that nothing usable was retrieved from any source. Add documents, enable sources, or broaden the question — do not expect a filled-in answer.
- If the run was `offline: true`, a provider was unavailable; the retrieval results are still real. Configure a provider under Settings → Flipbook AI if you want model-assisted synthesis.
- A citation lookup that fails during an outage stays unresolved. It is not evidence that the paper is fake, and it is not promoted to a verified record.

### Cancellation

- Every long-running call accepts an abort signal, and the UI exposes **Cancel** for sessions and chat turns. Cancellation stops work between unit operations rather than leaving a fetch or model call orphaned.
- Cancelling preserves findings already submitted. A cancelled session or agent is a partial state with status `cancelled`, not a failed or completed run.
- **Pause** stops new work from starting and lets running work finish; **Resume** continues. **Retry agent** reruns a single failed or cancelled agent.
- If a cancelled run looks incomplete, inspect its evidence list: what is there is real, and what is missing was never retrieved.

### App restarts

- Sessions, agents, evidence, events, notes, projects, reports and citation caches live in the app's library database in `lab_*` tables. Closing the panel, navigating away or quitting the app does not delete them; reopening the view lists previous sessions and reports.
- The tables are additive (`IF NOT EXISTS`) and an older build opening the same library simply ignores them. Note and report edits keep a version history in `lab_versions`.
- If the app was quit while a session was `running`, reopen it and cancel or retry the interrupted work; do not treat an interrupted progress value as a completed result.
- Provider configuration is stored in the existing Flipbook AI settings; API keys are in the Keychain. Restarting the app does not change either. Re-check the provider status under Settings → Flipbook AI if a run reports `no-provider`.
