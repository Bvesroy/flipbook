# Knowledge Evolution

Feature 07 turns the evidence Flipbook already stores into one evolving knowledge
network: documents, catalogue papers, subjects, concepts, authors, collections,
notes, highlights, citations and reading activity. It then answers seven
questions over that network — what the map looks like, how it changed, which
groups of research belong together, which foundations the collection is thin on,
what order to approach a target subject, what the activity implies, and what to
read next.

It owns `main/knowledge/**`, `renderer/knowledge/**`, the `knowledge_*` tables
and the `knowledge:*` IPC namespace. It does not own a second database, a second
document index, a second HTTP client or a second reading tracker.

---

## 1. The shared data model

One document keeps one identity everywhere:

| Thing | Node id | Source of truth |
| --- | --- | --- |
| Owned document | `book:<books.id>` | `books` |
| Catalogue-only paper | `paper:<research_papers.canonical_key>` | `research_papers` |
| Curated subject | `subject:<subject-id>` | `main/knowledge/taxonomy.js` |
| Extracted concept | `concept:<slug>` | phrases from the document's own text |
| Author | `author:<slug>` | `books.author`, `research_papers.authors` |
| Collection | `collection:<folders.id>` | `folders`, `book_categories` |
| Note | `note:<notes.id>` | `notes`, `research_notes` |
| Highlight | `highlight:<book-id>h<n>` | the app's highlight sidecar |

When a book's DOI or arXiv id matches a catalogue row, the catalogue row is
folded into the book instead of being emitted twice. That is the same rule the
Knowledge Graph section uses, which is why the two can be read side by side.
Catalogue papers the reader does not own keep their own node and carry
`payload.origin: 'catalogue'`.

Nothing in this module writes to a library table. Writes go to `knowledge_*` and
to two keys in `library_state` (`knowledge.schema`, `knowledge.revision`).

---

## 2. What each claim means

The engine separates facts from inferences structurally, not by wording:

| Edge | Kind of claim | Drawn as |
| --- | --- | --- |
| `cites`, `cited-by` | bibliographic fact from a source | solid |
| `authored-by`, `member-of`, `annotated-with` | fact in the library | solid |
| `prerequisite` | authored in the curated subject map | solid |
| `mentions` | this document's metadata or text mentioned this subject | solid |
| `related` | a user-confirmed link, or a catalogue similarity | solid if user, dashed if derived |
| `co-mentioned` | a statistic: two concepts appear together in N documents | dashed |

`co-mentioned` edges never assert a relationship. They are the reason to look,
and they carry the document count that produced them. Background vocabulary is
excluded from them: a phrase that appears in more than 40% of the library says
nothing about which documents belong together.

Every edge records `origin` (`library`, `metadata`, `extracted`, `user`,
`citation`, `ai`, `taxonomy`, `derived`), `confidence` and `evidence`.
`confidence` is a rendering hint, never a scientific measurement, and the UI says
so.

### The taxonomy

`main/knowledge/taxonomy.js` is an authored curriculum map: ~90 subjects with
aliases and prerequisite edges. It is the only source allowed to assert a
prerequisite. Matching is whole-phrase after folding case, diacritics and
punctuation, so "AI" does not match inside "said" and "control" does not silently
become "control theory". An unmatched topic returns `null`; the module never
guesses a nearby field.

---

## 3. Surfaces

### Map

`knowledge:map` returns the current graph, or a reconstruction at an instant
(`asOf`). Layout is deterministic: clusters get centres on a ring ordered by
size, members are placed with a golden-angle spiral inside them. The same library
draws the same picture; a visible change is a change in data, not a new seed.
The map draws at most 1,400 nodes and says when it is truncating; search reaches
the rest.

### Timeline

`knowledge:timeline` returns continuous months. A month is `basis:
'reconstructed'` when the builder could rebuild it from dated rows, `'snapshot'`
when only a checkpoint exists, and `'empty'` when no dated evidence falls in it.

- Newness is relative: a subject is new when it is present this month and absent
  from the previous month *that had evidence*. A month with no evidence can never
  make the next month look like an emergence.
- `knowledge:timeline:delta` compares two recorded checkpoints and reports added
  and removed nodes, edges, subjects and documents with the counts.
- History is reconstructed from `books.created_at`, `paper_meta.published`,
  `research_papers.first_seen_at`, `notes.created_at`, `annotations.created_at`,
  `bookmarks.created_at`, `reading_history.recorded_at`, `page_visits.visited_at`,
  `document_links.created_at` and `research_edges.created_at`. A row with no date
  appears in the live map and in no historical point, and the UI says so.

Checkpoints are content-addressed: `knowledge_graphs.id` is the sha256 of the
canonical graph payload. An unchanged rebuild writes one row at most; the
snapshot table is a list of pointers. `trimSnapshots` keeps the newest
checkpoints plus one per month.

### Clusters

Deterministic weighted label propagation over the research subgraph (documents,
papers, subjects, concepts). Notes, highlights, authors and collections are
attached afterwards as satellites to the cluster of their document — they never
form clusters of their own. Clusters are stored per graph with their members,
cohesion and an edit history. `knowledge:cluster:edit` supports rename, merge,
split, assign, remove and create; every operation writes an audit row. A reader's
edit survives a recompute of the same graph; a new graph recomputes its basis,
and the UI says which is which.

### Foundations (gap analysis)

`knowledge:gaps` reports, from the personal collection only:

- **foundations** — curated prerequisites of well-represented subjects that have
  no document, or exactly one;
- **thinCoverage** — subjects started with a single document;
- **adjacent** — subjects not present that share at least two prerequisites with
  present subjects.

Every item carries a `why` that names counts and the covered subject, plus the
documents behind it. The payload's `caveat` is displayed verbatim:
absence in this library is not evidence about the field or about the reader.

### Pathways

`knowledge:pathway` resolves a topic through the taxonomy, orders its
prerequisites foundations-first, and maps each step to the documents that
mention it. Steps are `covered` (≥2 documents), `partial` (1) or `missing` (0).
The target is always last; dropping steps to honour `maxSteps` sets `truncated`.
Missing papers and missing concepts are separate lists. External suggestions are
opt-in and only requested for missing steps, through the existing research
service — never from a second client.

### Profile (research identity)

`knowledge:identity` describes activity on this machine: subjects ordered by
sustained engagement, diversity entropy, emerging and declining subjects, most
connected concepts, reading depth, interdisciplinary pairs and a monthly
timeline. Weighting encodes one judgement: an open is worth almost nothing on its
own; page visits, revisits, active minutes, annotations, notes and highlights are
what move a weight. Corrections are explicit rows (`pin`, `hide`, `rename`) and
`knowledge:identity:reset` clears them without touching inferred data.

### Discovery

`knowledge:discover` calls the existing research service (`research.search`), so
sources, keys, caching, rate limits and copyright constraints stay in one place.
This module adds:

- **verification** — an item is kept only with a title and at least one of DOI,
  arXiv id or landing URL; `verified.fields` names what the source returned;
- **deduplication** — by canonical key, DOI and normalized title;
- **library linkage** — items already owned are marked `inLibrary` with the
  `book:<id>` to open instead of being recommended again;
- **explanation** — `why` and `matched` name the subject, concept and term
  overlap that produced the ranking.

No citation, DOI or author is generated. A source that failed is listed with its
error so an empty result is not mistaken for a quiet field.

---

## 4. Rebuild policy

`knowledge:status` reports `stale` using a cheap revision fingerprint: counts and
newest timestamps across the evidence tables plus cluster edits and overrides.
`stale` is measured *before* the request repairs the cached view, so it answers
"was the map you were shown out of date?". A library with no map yet is
`ready: false`, not stale: nothing has been built, so nothing is out of date.
Opening the panel reuses the last checkpoint when the fingerprint matches;
`knowledge:refresh` forces a rebuild. A rebuild:

1. collects evidence (`sources.collect`);
2. builds the graph (`build.buildGraph`);
3. stores the payload content-addressed and records a checkpoint;
4. upserts the concept registry;
5. re-homes the reader's edited clusters onto the new graph, then recomputes the
   automatic ones (a cluster edited by hand is authoritative, and the automatic
   cluster with the same members is dropped so the group is listed once);
6. returns counts and whether anything changed.

The graph build is pure and bounded: 20,000 documents, 40,000 nodes and 120,000
edges per request, with per-list caps on notes, highlights, activity and
recommendations.

---

## 5. Integration contract

Read-only, defensive, and no second pipeline:

- **Library Explorer / cloud** — documents are `books` rows; `origin: 'cloud'`
  comes from `books.origin/remote_provider`. No file paths leave the main process.
- **Knowledge Graph (Feature 02)** — same node id scheme. This module does not
  query `graph_nodes`/`graph_edges`; it reconciles through shared ids and can
  consume `graph.snapshot()` when a caller supplies it.
- **AI Research Librarian (Feature 04)** — accepted `librarian_edges` are read
  when the table exists; rejected edges are ignored.
- **Reading Tracker (Feature 05)** — if a `reading_sessions` table exists, its
  active minutes are folded into activity; otherwise timed reading is absent
  rather than estimated.
- **Analytics (Feature 06)** — `knowledge:evolution` returns monthly aggregates;
  the dashboard calls it instead of running a second history pipeline.
- **Research Discovery** — `research.search` is the only network path used, and
  only by `knowledge:discover`.

---

## 6. Failure behaviour

- The service is constructed inside a `try`; a failure leaves the rest of the
  app running and the section reports "unavailable".
- Every IPC handler is wrapped: a throw becomes `{ ok: false, error, code }`.
- Optional tables that do not exist contribute nothing; they are reported in
  `status.features` so the UI can explain what is missing.
- Empty states state a reason. A library with no documents returns `ok: true`
  with empty arrays and `confidence: 'low'`, never fabricated insight.

---

## 7. Tests

| File | Covers |
| --- | --- |
| `test/knowledge-build.test.js` | evidence collection, deterministic graph, as-of filtering, provenance |
| `test/knowledge-timeline.test.js` | snapshots, reconstruction, delta, series, content-addressed storage |
| `test/knowledge-clusters.test.js` | determinism, separation, satellites, cohesion, labels |
| `test/knowledge-gaps.test.js` | foundations, thin coverage, adjacency, caveats |
| `test/knowledge-pathway.test.js` | ordering, real documents, missing steps, persistence |
| `test/knowledge-identity.test.js` | engagement weighting, trends, corrections |
| `test/knowledge-discovery.test.js` | verification, dedupe, explanation, failure |
| `test/knowledge-service.test.js` | end-to-end on a real temporary database |
| `test/knowledge-ui.test.js` | the surface mounts and reads through the bridge |

Run the knowledge suite:

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test --test-force-exit --test test/knowledge-*.test.js
```
