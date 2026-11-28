# Second Brain — User Guide

Second Brain is the personal-knowledge layer built on top of the library, notes,
highlights, research and graph you already have. It does not build a second
library or a second graph. It reads the existing services and stores your own
ideas, corrections, claims and decisions in separate `pk_*` records.

**Local-first.** All of this lives in the app's local SQLite store on this
machine. No reading activity, library metadata, note text, highlight or PK
record is sent anywhere unless you explicitly consent to an external AI
provider. Local retrieval and local graph operations stay on the device.

## Opening Second Brain

Sidebar → **Knowledge** group → **Second Brain**. The master dashboard opens
with ten tiles. Select a tile to open that feature; the dashboard's tile counts
and summaries are live. Every tile has a **Back to dashboard** control, and
every source chip in a tile opens the underlying original.

---

## The ten tiles

### 51 · Knowledge Graph

- **What it does:** shows a personal 2D view of the existing knowledge graph —
  neighbourhoods around a node, clusters, node search, named 2D layouts, and a
  provenance-tracked history of links, confirmations and unlinks.
- **Open:** Second Brain → **Knowledge Graph**.
- **Data it uses:** the existing graph service's nodes and edges (books, papers,
  concepts, authors, topics, subtopics, subjects, collections, notes, highlights,
  venues) sourced from your library, catalogue, metadata and extracted page
  text; links you create yourself; `pk_graph_history` and `pk_graph_layouts`.
  No duplicate graph is built and no document is copied.
- **Back to the original:** select a node → **Inspect**. The provenance list
  names the supporting source; each edge shows its evidence string. A source
  chip opens the book at the page, the paper, the note, the highlight or the
  concept in its native surface.
- **Honesty controls:** every edge shows `origin` and `evidence`. `ai`,
  `derived` and `extracted` origins are displayed as **inferred**, never as
  verified fact; only a bibliographic `cites` edge counts as a fact. AI
  suggestions are labelled as suggestions. Confirmation is a separate,
  reversible action recorded in history — it never silently rewrites the
  suggestion. Confidence is shown with an explanation, not a bare score.
  Truncated results are flagged.

### 52 · Knowledge Profile

- **What it does:** a readable, editable view of main and emerging interests,
  disciplines, depth, related disciplines, progress, unexplored areas and
  themes. Each inferred entry has a **why** explanation naming the signals
  behind it.
- **Open:** Second Brain → **Knowledge Profile**.
- **Data it uses:** existing library subjects, highlights and reading/knowledge
  activity (using the knowledge module's existing activity weights), stored as
  `pk_signals`; your corrections in `pk_profile`. No sensitive personal
  attribute is inferred from reading activity.
- **Back to the original:** expand an explanation to see its named signals;
  click a signal to open the subject, highlight or book that produced it.
- **Honesty controls:** inferred entries are labelled as inferred and the
  profile caveat is displayed verbatim. An edit you make is stored as
  `origin: user` with `explicitly_edited = 1`, so a later refresh will not
  overwrite it silently. Excluded signals are marked and stop contributing.

### 53 · Idea Incubator

- **What it does:** capture ideas and move them through `captured → exploring →
  researching → validating → developing → on-hold → completed → archived`,
  with tags, applications, next steps and links to ideas or graph concepts.
- **Open:** Second Brain → **Idea Incubator** → **New idea**.
- **Data it uses:** your own `pk_ideas` and `pk_idea_links` records. Evidence and
  source links point to existing ids; they are references, not copies.
- **Back to the original:** an idea's source chips open the cited book/page,
  paper, note or concept. Evidence entries show the passage you attached.
- **Honesty controls:** a link requires evidence; AI suggestions are stored
  separately as `origin: ai` / `verdict: inferred`. A suggestion never mutates
  the original idea text. User-authored and model-generated fields are labelled
  separately.

### 54 · Evolution Timeline

- **What it does:** a timeline in six views — day, week, month, long-term,
  subject and project — with a point inspection for any event.
- **Open:** Second Brain → **Evolution Timeline**; choose the granularity.
- **Data it uses:** `pk_timeline_events` plus the existing knowledge timeline,
  deltas and snapshots and reading-session data. Page-visit counts are never
  treated as reading duration.
- **Back to the original:** each event carries a `ref`; click it to open the
  book, paper, note or concept. **Detail** shows the actor and what happened.
- **Honesty controls — the three clocks.** Every event is stamped with one of:
  `external-discovery` (when the work was published externally),
  `user-encounter` (when you first opened or recorded it), `user-authored`
  (when you wrote the note or event). The clock and actor are displayed on the
  event, so a publication date is never presented as the moment you read it.

### 55 · AI Assistant

- **What it does:** grounded question answering over your library, with source
  chips, follow-up questions and saved conversations.
- **Open:** Second Brain → **AI Assistant**; type a question.
- **Data it uses:** retrieval through the existing research-lab chat service
  over your local library. Conversation metadata and messages are stored in
  `pk_assistant_conversations` / `pk_assistant_messages`, with `provider` and
  `model` recorded on model output. External providers are used only after your
  explicit consent.
- **Back to the original:** every answer lists `sources` with a reference,
  label, page, type and exact passage. Click a source chip to open the original
  at that page.
- **Honesty controls:** if nothing in the library grounds an answer, the answer
  says so and `sources` is empty — the app never fabricates a citation. With no
  configured provider the request fails as `no-provider`; it is not answered
  locally. The provider/model, the recommendation caveat and AI labelling are
  shown with the answer.

### 56 · Recall & Memory

- **What it does:** resurfaces knowledge you have not revisited, with the
  reason it is being shown, and lets you save, dismiss or snooze each item.
- **Open:** Second Brain → **Recall & Memory**.
- **Data it uses:** existing intelligence snapshots and topics, knowledge
  timeline (for "not revisited") and reading last-seen data, plus your own
  `pk_recall` decisions and frequency settings.
- **Back to the original:** each item's chip opens the referenced concept,
  book, highlight or note.
- **Honesty controls:** an item appears only with a relevance reason and the
  recall caveat; it is a prompt to revisit, not a claim of fact. `show_count`
  is visible. A dismissed item is not suggested again; a snoozed item returns
  only after the date you chose.

### 57 · Research Projects

- **What it does:** research workspaces with questions, document/concept
  references, tasks, milestones, progress and a project report.
- **Open:** Second Brain → **Research Projects**.
- **Data it uses:** your `pk_projects` / `pk_project_refs` records and existing
  research-lab project and note APIs. References are ids only — a document can
  belong to many projects without being copied into any of them.
- **Back to the original:** each reference in the project or report opens the
  existing book, paper, concept or note.
- **Honesty controls:** the report states which items are references, shows
  progress derived from tasks/milestones, and carries its caveat. No project
  action edits the underlying document.

### 58 · Evidence & Confidence

- **What it does:** records claims with supporting passages, assigns a verdict,
  delegates verification to the existing research-lab verifier, and traces a
  claim back to its sources.
- **Open:** Second Brain → **Evidence & Confidence**.
- **Data it uses:** your `pk_claims` / `pk_evidence` rows and the existing
  research-lab verification and evidence-collection services.
- **Back to the original:** **Trace** walks claim → evidence rows → source and
  shows the exact quote, page, publication date and author; the source chip
  opens the original.
- **Honesty controls:** verdicts are labels — `directly-supported`,
  `supported-by-multiple`, `partially-supported`, `contradicted`, `inferred`,
  `unverified`, `insufficient-evidence` — not arbitrary numbers. A quote is a
  literal retrieved passage. Model-produced rows carry `provider` and `model`;
  an explanation is given for how a score/verdict was derived instead of a
  bare percentage. A claim with no exact passage is refused.

### 59 · Knowledge Gaps

- **What it does:** a gap graph with prerequisite paths and recommendations.
- **Open:** Second Brain → **Knowledge Gaps**.
- **Data it uses:** `pk_gaps` plus the existing knowledge gaps/pathways, kintel
  gap detection/recommendation and intelligence insights.
- **Back to the original:** each gap's `refs` open the books or concepts that
  point at the gap; prerequisite paths open their nodes.
- **Honesty controls:** `library-gap` (no document in your library) is kept
  distinct from `knowledge-gap` (present but not studied). The gap caveat is
  displayed verbatim: absence in the library is not evidence of ignorance.

### 60 · Cross-disciplinary Connections

- **What it does:** a map of connections between subjects with an explicit
  shared principle, source references, applications and an explanation view.
- **Open:** Second Brain → **Cross-disciplinary Connections**.
- **Data it uses:** `pk_connections` plus existing kintel connections and
  serendipity discovery, graph expand/inspect/clusters and knowledge clusters.
- **Back to the original:** each reference opens the book, paper, concept or
  note that grounds the connection; **Explain** shows the principle and
  evidence.
- **Honesty controls:** a connection is stored only when it has an explicit
  shared principle and at least one source reference; otherwise it is marked
  `verdict: inferred`. Model output records `provider` and `model`, and
  confidence comes with an explanation rather than a naked score.

---

## Common workflows

### Capture an idea

Open **Idea Incubator → New idea**, give it a title, then attach the source
reference and the exact text where prompted. When the surface you are reading
exposes a **Capture to Second Brain** / **Save as idea** action, use it: it
pre-fills the description, evidence and source link for you. If that action is
not present on a surface, paste the text into the New idea form and add the
source id manually — no capture is lost.

- **PDF selection:** select the text in the document pane, use the selection
  action to send it to Second Brain, or paste it into New idea with
  `book:<id>` and the page number. The page stays available as the evidence
  reference.
- **Book annotation / sticky note:** open the annotation, use its capture
  action, or paste the note text with the note/highlight id and the book/page.
- **Journal entry:** open the entry, capture it, or paste the passage with the
  entry's note reference.
- **Research report:** open the report, capture the passage, or paste it with
  the report/paper reference. Keep the exact wording; do not paraphrase into
  evidence.
- **Graph node:** in Knowledge Graph → **Inspect** the node, capture it, or
  create an idea with the canonical node id (`concept:…`, `book:…`, `paper:…`)
  as its source link.
- **Search result:** on the result row, use the capture action, or paste the
  snippet with the result's document id. The snippet is a lead, not a quote —
  open the original and copy the exact passage before using it as evidence.

### Correct the interest profile and exclude an activity

1. Second Brain → **Knowledge Profile**.
2. Expand a **why** explanation to see the signals behind an inferred interest.
3. Edit the value; add a rationale. The entry is saved as `origin: user` with
   `explicitly_edited = 1`, and later refreshes preserve the correction.
4. To exclude an activity, open **Signals**, find the signal or subject and set
   **Excluded**. It stops contributing to inference. Set it back to false to
   reverse the decision.

### Dismiss or snooze a recall

Second Brain → **Recall & Memory** → choose the item → **Dismiss** (do not
suggest again) or **Snooze** and pick a date/time (returns only after then).
**Save** keeps it for later. Your decision is persisted, not just hidden for
the session. The frequency of prompts is controlled in Recall settings.

### Verify a claim and trace evidence

Second Brain → **Evidence & Confidence** → select a claim → **Verify**. The
verifier delegates to the existing research-lab verifier and returns a verdict
plus rationale and supporting/contradicting passages. Use **Trace** to walk
claim → evidence → source, then open the source chip and compare the stored
quote, page, publication date and author with the original. Treat
`inferred`/`unverified`/`insufficient-evidence` as exactly that — the labels
are not promotions to fact.

### Export graph, notes and ideas

Second Brain → **Export** in the shell (or Settings → Personal Knowledge) →
choose JSON export. It writes a JSON document to an app-owned path. The export
covers PK records: ideas, profile entries, timeline events, projects, claims and
evidence, recall decisions, gaps, connections, graph history and named layouts.
Original notes, highlights and books are not copied into PK, so keep using
their own surfaces' export for those; the PK export references them by id.

### Delete PK data safely

Settings → Personal Knowledge → **Clear data** (or the equivalent control in
the Second Brain shell), then pick a scope: all, or only ideas, profile,
assistant, recall, evidence, connections, timeline, projects, gaps or
graph-history. The operation deletes `pk_*` rows only. Books, papers, notes,
highlights, annotations and research documents are untouched; there is no
`DROP TABLE`/`DROP COLUMN` and no deletion from the library tables. The action
is recorded in the privacy audit log. Export first if you may want the data
back — deletion of a PK scope is not undone by a refresh.

### External AI consent

External AI providers are off until you explicitly approve them in the AI
provider settings. Local providers need no consent. With no approved provider,
AI-backed actions return `no-provider` and produce no answer; the app does not
invent one locally. Revoking consent stops further external use. Until you
grant it, nothing you read or store in Second Brain leaves the machine.

---

This guide describes the Batch 6 contract surface. It was written from the
binding interface documents (`CONTRACT.md`, `IPC-CONTRACT.md`,
`RENDERER-CONTRACT.md`, `REUSE-MAP.md`); no application tests were run by the
docs agent.
