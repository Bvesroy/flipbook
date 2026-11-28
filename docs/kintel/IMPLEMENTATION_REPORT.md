# Batch 1 — Knowledge Intelligence Foundation: implementation report

**Date:** 2026-11-26
**Branch:** `feat/learn-section` (worked in place to preserve pre-existing uncommitted work)
**Verdict:** All ten features implemented as an additive layer. Dedicated quality gate: **PASS**.

## What was built

An additive `main/kintel/` engine layer over the **existing** shared SQLite database
and the existing search, knowledge, graph and intelligence services. No feature was
removed, replaced or disabled. No second database, second search index or second
graph store was created.

| Feature | Implementation | Built on existing |
|---|---|---|
| 1. Universal hybrid search | `main/kintel/search-bridge.js` | FTS5/BM25, fuzzy, concept-ring semantic index, 11-signal ranker; per-result `why`/`breakdown` now exposed |
| 2. Natural-language search | `interpret()` in the same file | `discovery-unified/query` expansion + synonyms, `research/entities`, `search/fuzzy`, `knowledge/taxonomy` |
| 3. Personal knowledge graph | `main/kintel/contracts.js`, `store.js` (`ki_concepts`, `ki_edges`) | `graph_*`, `knowledge_*`, `workspace.document_links`; user edges are protected from rebuilds |
| 4. Automatic concept extraction | `main/kintel/extraction.js` (local, deterministic, dependency-free) | `knowledge/taxonomy`, `research/text`, verbatim-quote evidence rules from `librarian/validate.js` |
| 5. Cross-book connections | `main/kintel/connections.js` | citations, document links, metadata, shared concepts + real page refs only |
| 6. Knowledge gap detector | `main/kintel/gaps.js` | `knowledge.gaps()` + explicit mastery state; opening ≠ mastery |
| 7. Serendipity discovery | `main/kintel/serendipity.js` | reading history, taxonomy adjacency, `ki_edges`, persisted hide/not-interested feedback |
| 8. Knowledge timeline | `main/kintel/timeline.js` | real library timestamps; strictly separate personal vs curated subject-history scope |
| 9. Concept dependency engine | `main/kintel/pathways.js` | curated taxonomy prerequisites + explicit user edges; multiple paths, alternatives, DFS cycle detection |
| 10. Explainable recommendations | `main/kintel/recommendations.js` | `intelligence.recommendations()` with why/evidence/difficulty/prerequisites, never authoritative-by-default |

Supporting foundation: `schema.js` (additive DDL), `contracts.js` (caveats, limits,
claim vocabulary), `store.js` (typed accessors), `service.js` (guarded engine loader),
`ipc.js` (34 namespaced channels), `jobs.js` (resumable, cancellable, retrying jobs).

UI: `renderer/kintel/kintel.js` + `kintel.css`, an on-demand overlay reachable from the
existing Knowledge nav group via `kintel-launch.js`. All ten tabs are present, with
query-interpretation display, per-result explanations, separate timelines, connection
views, dependency maps, concept review controls, feedback actions and job progress.

## Files

**New (exclusive ownership, no collisions):** `main/kintel/*.js` (15 files),
`renderer/kintel/{kintel.js,kintel.css,kintel-launch.js}`,
`test/kintel-{foundation,timeline,ui}.test.js`,
`docs/kintel/{CONTRACT.md,IMPLEMENTATION_REPORT.md,test-report.json,build-metrics.json}`.

**Existing files edited (additive wiring only):**
- `main/ipc.js` — one `require`, one guarded service construction + one `registerKintelIpc` call.
- `preload.js` — one `kintel: {…}` bridge section.
- `renderer/index.html` — one CSS link, two script tags, one nav button.

Removing those insertions leaves the rest of Flipbook untouched; no schema row is
written until the service is constructed.

## New dependencies

**None.** No npm install, no network dependency, no spaCy/Qdrant/Meilisearch/Tantivy/
graphology/Cytoscape. The existing pdfjs-dist, better-sqlite3, FTS5 and curated in-repo
vocabularies are reused.

## Database changes

Eight additive `ki_*` tables on the single shared `<userData>/flipbook.db`, all
`CREATE TABLE IF NOT EXISTS`, version key `kintel.schema` in `library_state`:
`ki_concepts`, `ki_edges`, `ki_feedback`, `ki_search_history`, `ki_saved_searches`,
`ki_events`, `ki_mastery`, `ki_jobs`. No existing table, column or row is altered,
dropped or overwritten. `ki_edges.status` protects confirmed/user-corrected rows
from automatic rewrites; `ki_events.scope` prevents a historical date ever entering
a personal timeline; `ki_jobs` supports restart recovery.

## Tests

- **Dedicated Batch 1 suites: 32/32 pass** (`test/kintel-foundation.test.js`,
  `test/kintel-timeline.test.js`, `test/kintel-ui.test.js`) against real in-memory
  SQLite with real seeded books, notes, page text, document links and curated dates.
- **Full suite:** 1911 tests, 1871 pass, 7 fail, 33 skipped. **None of the 7 failures
  is in a `kintel-*` suite.** Five are pre-existing `integration-seams` invariants
  (`bookintel` schema, dead `learn3` IPC module, `batch5:call`, `doc`/`document`
  aliases, `bi_citation_edges`), one is a pre-existing folders test, one belongs to a
  concurrent Batch 4 `bookintel` effort in the same working tree.
- Baseline captured before work: 1856 tests / 1813 pass / 10 fail / 33 skipped.

**Quality gate (`SWARM_ROOT/tools/quality_gate.py`): PASS** — 32/32 tests, build stages
`syntax_check` 1773 ms, `engine_load` 155 ms, `artifact_package` 100 ms, artifact
74 541 B SHA-256 `773452198fa0dfa51bf9ad1cbdd2ab9fd1f4c101b371eda1a3f38315cc7af406`.

## Preservation

SHA-256 baseline of all 34 pre-existing modified files was recorded before work.
Only `main/ipc.js`, `preload.js` and `renderer/index.html` were intentionally edited,
and only by additive insertion. Fourteen other files changed during this session with
timestamps matching a separate concurrent `bookintel` Batch 4 effort; they were not
touched by this swarm. Leon Vasari CSS/JS links, PanelUI, settings, the 3D page-flip
engine and every existing navigation item remain intact (asserted by `test/kintel-ui.test.js`).

## Known limitations

- No dense transformer embeddings and no external vector DB: the offline semantic
  index (curated concept rings + co-occurrence) is reused instead, by explicit
  "smallest reliable architecture" and no-new-dependency constraints.
- Concept extraction is deterministic and vocabulary/regex based. It is explicitly
  marked `unverified` and capped at confidence 0.7; it does not claim NLP-grade
  entity resolution.
- Multilingual query support is limited to diacritic folding and the existing
  mainly-English synonym dictionary; the UI states this limitation.
- Extraction reads text supplied in the request; wiring it automatically into the
  import hook is a follow-up integration, not part of this additive layer. Jobs are
  resumable and can be enqueued, but no automatic import trigger was registered.
- Map caps (1 400 nodes / 400 visible) are inherited from the existing knowledge UI.
- Subject-history dates are only shown when a curated, precision-declared date exists.

## Remaining issues

- The seven full-suite failures above are outside Batch 1 scope and were left untouched.
- A concurrent Batch 4 `bookintel` subsystem is present in the working tree and
  causes some integration-seam failures; it was neither modified nor removed.
- Per-concept inline correction in the reader is still limited to the librarian's
  Accept/Edit/Reject flow; the new Concepts panel routes through `conceptReview`.

## SHA-256 (selected)

```
bdeebb623352e52343af0e6a4973d0e5ce1911dfcdc57288b5fdb8300b76b5b2  main/kintel/connections.js
c862e9859175c423e5e0ba1ca0768ada1e93b2e96cfc1256f23c2865d7af3b14  main/kintel/extraction.js
7d7f26167fdac990460e119d58b6986d5a549ab41b3f143c66c6bcf2cc60a095  main/kintel/gaps.js
945c658672708c50660c42e642db95aef08d9b7ea551a120a10a4082b1f2ba95  main/kintel/ipc.js
3caad0d9da0db45aaabe89144f82d99732135185a31dc439501b47797277de10  main/kintel/jobs.js
8e010470e8404bdb03f37ca1884609bac2afdc2d9cc1248138f63727e0c0328f  main/kintel/pathways.js
fa4ff90b684eca5e2486d05a3af80bd761c52bfa89eb073669785ac2060f777c  main/kintel/recommendations.js
d97387140ca1833de4fa3497e05b5b84dc7933dc57d51737044dd37ff7e088f8  main/kintel/schema.js
707f372deaff45ade8722f731688305659e862f5b1eccd7f620278986142d648  main/kintel/search-bridge.js
9daf7ec302a1cf5f6fa6f8830393ae5328aaaf3811853261623052e8ff07a843  main/kintel/serendipity.js
6e04c4cd8c41ffef31b3c928a6cfc6535c0f2b39c0de7e1826c8b727e27a684c  main/kintel/service.js
43a037f01cc287c82c8e1a30ca0e71498d18efc5ee98682935274b1d524f7b1b  main/kintel/store.js
6981fa4ba38d442632a945ddaa7484ec907a0c2a4563d520ee6f491ed72e76f6  main/kintel/timeline.js
0d123167986343be6ef9a0275e4b0724f72024d654f969ee114a49da00d50e26  renderer/kintel/kintel.js
6aeb796dd12dd38d856a436c6e75627fbd09a0245df72c5ab91b13b844c5268d  renderer/kintel/kintel.css
67b0831b9f45d45540ee90897b7e9f2594a612cf78e394f0b3fb8274c23b2a07  test/kintel-foundation.test.js
```
