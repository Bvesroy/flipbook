# Research Ingest: from a found paper to the next thing you read

Deep Research answers *which papers exist, and are they real*. This module
answers the two questions that come after: **can I actually read them**, and
**in what order should I read them**.

It is a pipeline, not a search box. One session starts from the open paper,
takes the verified collection the research agents produced, locates legitimate
full-text copies, downloads and verifies them, imports them into the library and
a dedicated collection, and writes a staged reading order with an explanation
for every position. The reader then works through a queue that remembers where
they stopped.

```
  open paper ──▶ Deep Research session (verified collection)
                        │
                        ▼
   ┌──────────────────────────────────────────────────────────────────────┐
   │ locator      enumerate legitimate copies and versions, ranked        │
   │ download     bounded parallel retrieve, retry, resume, dedupe        │
   │ verify       magic bytes, EOF, SHA-256, structure, page count        │
   │ import       library row + collection membership, one copy, one id   │
   │ order        five stages, per-paper rationale, optional model pass   │
   │ queue        unread → reading → completed, position survives restart │
   │ intel        cross-paper answers with paper + page citations         │
   │ export       manifest, BibTeX, RIS, CSV, Markdown report, roadmap    │
   └──────────────────────────────────────────────────────────────────────┘
```

---

## 1. Where the pieces live

| File | Owns | Never does |
| --- | --- | --- |
| `main/ingest/contracts.js` | status/stage/reason vocabulary, limits, defaults, clamping | touches the network or the database |
| `main/ingest/schema.js` | additive DDL for five tables | alters an existing table |
| `main/ingest/settings.js` | the session settings, clamped and persisted | starts work |
| `main/ingest/locator.js` | candidate and version enumeration from verified metadata | downloads anything |
| `main/ingest/download-manager.js` | bounded pool, retry, resume, budget, dedupe | decides what a valid PDF is |
| `main/ingest/verify.js` | what the bytes on disk actually are | trusts a file extension |
| `main/ingest/library.js` | library row + collection membership | duplicates a file already in the library |
| `main/ingest/reading-order.js` | stage assignment and rationale | invents a paper or a citation |
| `main/ingest/queue-store.js` | queue, documents, attempts, insights, sessions | parses a PDF |
| `main/ingest/intelligence.js` | grounded cross-paper answers and deterministic matrices | answers without the collection |
| `main/ingest/export.js` | manifest, BibTeX, RIS, CSV, Markdown, roadmap | writes the file itself |
| `main/ingest/session-store.js` | atomic JSON persistence and restart recovery | becomes a log of the UI |
| `main/ingest/service.js` | the pipeline and its lifecycle | reaches into the DOM |
| `main/ingest/ipc.js` | `ingest:*` channels | returns a provider or a key |
| `renderer/reading/*.js` | pipeline view, reading queue, collection intelligence | computes progress or invents order |

## 2. Reuse, not a second network stack

The specification names Crawlee, Playwright, Firecrawl, Crawl4AI, Scrapy,
BeautifulSoup and Trafilatura. None of them is installed, and adding a browser
automation stack to an Electron app that already ships a hardened fetcher would
add a second, unaudited path to the network for no gain.

What Flipbook already has, and what this module therefore uses:

| Need | Existing component | Why it is the right one |
| --- | --- | --- |
| DOI / arXiv / PMID normalisation | `main/finder/identifiers.js` | one identity rule for the whole app |
| Open-access discovery (Unpaywall, OpenAlex, CORE, Europe PMC, arXiv, repositories, institutional proxies) | `main/finder/sources/*` | already credentialled, paced and priority-banded |
| Landing-page extraction (`citation_pdf_url`) | `main/finder/resolvers/*` | already refuses challenge pages |
| SSRF guard, redirect policy, byte ceilings | `main/finder/http.js` + `security.js` | resolves DNS per hop, refuses private addresses |
| Download with resume, signature check, atomic rename | `main/finder/download.js` | `.part` + validator + `%PDF-` on first chunk |
| Register a file as a book, dedupe by hash and by DOI | `main/finder/library.js` | preserves reading position, notes and tags |
| Full-text extraction and indexing | `main/ai/indexer.js`, `main/text/*` | what the reader and the assistant already use |
| Grounded multi-document answers | `main/ai/multi.js` | numbered sources with document + page markers |
| Collections | `main/workspace/store.js` | membership rows, no second copy of a file |
| Session persistence discipline | `main/research/agents/session-store.js` | temp file, fsync, rename, backup |

The one consequence worth stating plainly: **the ingest layer performs no
network request of its own.** It hands a verified record to the finder, and the
finder applies the same rules it applies to a drag-and-dropped DOI. Locating is
therefore a ranking and provenance problem, not a crawler.

If a future build wants a headless browser for a JavaScript-only publisher, it
arrives behind `main/ingest/locator.js` as another candidate producer with a
tier — the rest of the pipeline does not change.

## 3. Source priority

Candidates are ordered by tier, highest first, exactly as the specification
ranks legal access:

| Tier | Source | Note |
| --- | --- | --- |
| 100 | Publisher open access | an OA article at the publisher is the version of record |
| 95 | arXiv | preprint; the version is recorded, never hidden |
| 80 | Institutional repository | the author's accepted manuscript |
| 70 | Author-hosted copy | personal or lab page |
| 60 | Open-access aggregator | CORE, OpenAlex, Unpaywall locations |
| 55 | PubMed Central / Europe PMC | biomedical full text |
| 40 | HTML full text | readable, no PDF; imported as a document reference |
| 20 | Catalogue metadata | record and source link only |

A paywall is not a bug to route around. When every copy is closed, the document
is imported as `metadata-only` with its DOI and source link, and the reason is
written down. No authentication control, paywall, CAPTCHA or robots rule is
bypassed by this module — there is no code here that could.

## 4. The download manager

`main/ingest/download-manager.js` is a bounded worker pool over the finder's
single-document path.

| Guarantee | How |
| --- | --- |
| Real parallelism, real ceiling | `maxConcurrentDownloads` workers (default 3, ceiling 6); the active count is the pool's in-flight count |
| Retry | at most `maxAttemptsPerDocument` (default 2), exponential backoff with full jitter, only for retryable reasons (`network`, `timeout`, `blocked`) |
| Resume | the finder's `.part` sidecar keeps `ETag`/`Last-Modified`; a retry sends `Range` + `If-Range` |
| Dedupe before spending bytes | canonical key against the session, then DOI/arXiv against the library, then SHA-256 against the session |
| Storage budget | `storageLimitBytes` is checked before each download and after each completion; the session stops importing, it does not fill the disk |
| Pause / resume / cancel | a pause gate stops new items starting; running transfers finish; cancel aborts through the item's `AbortSignal` |
| A complete log | every attempt is a row in `ingest_attempts`: source, URL, method, outcome, reason, HTTP status, bytes |
| No silent overwrite | a filename collision is resolved by the finder's integrity check; an existing valid file is reused, never replaced |

## 5. Verification: a `.pdf` extension proves nothing

`main/ingest/verify.js` decides what a file is, in this order:

1. the file exists and is not a directory;
2. it has bytes, and not more than the configured ceiling;
3. `%PDF-` appears in the first 1024 bytes;
4. `%%EOF` appears in the last 2 KB (a truncated transfer fails here even when
   the server reported the right length);
5. the SHA-256 of the bytes on disk matches the hash the downloader recorded;
6. the document opens with `pdf-lib` and reports a page count;
7. encryption is recorded (`encrypted: true`) rather than treated as a failure —
   Flipbook can still open a reader-locked PDF, and the UI says so.

Verdicts: `verified`, `not-pdf`, `truncated`, `corrupt`, `mismatch`, `oversize`,
`missing-file`, `unchecked`. Only `verified` reaches `status: imported`.

## 6. Import: one work, one row, one file

`main/ingest/library.js` is the only place that writes library state, and it
writes it exactly the way the finder does:

* a document already in the library (same DOI, same arXiv id, same SHA-256) is
  **reused**, and the session records `bookId` and `duplicate: true`;
* otherwise the finder creates the row, downloads, verifies and registers;
* collection membership is a row in `collection_items` — no second copy of the
  file, no second id, so the reader's bookmarks and reading position are the
  ones they already had;
* filenames are the finder's sanitised title-based names; the original source
  URL, the final PDF URL and the SHA-256 are kept in `ingest_documents`.

A session creates one collection named after the run, e.g.
`AI Discovery: Neural Network Optimization`, with the category buckets the
discovery engine produced (`Foundational Research`, `Directly Related Papers`,
`Recent Developments`, `Alternative Approaches`, `Literature Reviews`,
`Future Research`) recorded on each document. The reader may choose an existing
collection instead, or none.

## 7. Reading order: five stages, one explanation each

`main/ingest/reading-order.js` does not sort by date or by score. It computes
signals first, assigns a stage from those signals second, and asks a model only
to refine the order and write the prose — never to add a paper.

**Signals (deterministic, from stored metadata and edges):**

| Signal | Source | Used for |
| --- | --- | --- |
| is the open paper | session anchor | Stage 2 start |
| citation edge (cites / cited-by) | discovery graph | dependency direction |
| category bucket | discovery collection | stage prior |
| publication year relative to the anchor | metadata | history, `newer` |
| shared named method / dataset | `main/research/text.js` classification | methodological prerequisite |
| shared citations | discovery edges | foundational grouping |
| complexity proxy | abstract length, term density, venue type | intra-stage order |
| verified full text present | this module | queue eligibility |

**Stage rules (stated, so they can be argued with):**

* **Foundations** — earlier than the anchor *and* cited by it, or a work whose
  category is `foundational`, or a review of the area that predates the anchor.
  Methodological prerequisites outrank chronology inside this stage.
* **Core** — the anchor first, then papers with a real citation edge to it or a
  `similar` bucket with a strong shared-method signal.
* **Advanced** — published after the anchor and building on it (cited-by, or a
  `newer` bucket with shared method).
* **Critical** — competing approaches: a `method` bucket with a *different*
  named method, or an edge classified `contradicts`, or a paper whose stated
  limitations overlap the anchor's contribution.
* **Future** — stated gaps from the discovery session, surveys of open problems,
  and papers that name a question without answering it.

**Per-paper fields, all required:** `why` (why this position), `prerequisites`
(what to understand first), `focus` (concepts to watch for), `connectsToPrevious`
(how it links to the paper before it), `lookForNext` (what it sets up).

The result carries `method: 'model' | 'heuristic'` and a `disclosure` string.
The UI shows it. A heuristic order is labelled as Flipbook's estimate; a model
order names the model.

## 8. The Research Reading Queue

`ingest_queue` is the reader's own state, separate from the catalogue queue in
discovery (which holds papers that may never be downloaded).

* Statuses: `unread`, `reading`, `completed`, `skipped`. Only the reader changes
  them; nothing marks a paper read on their behalf.
* `position` is the reader's order. A drag rewrites positions; nothing else.
* `last_page` and `page_count` drive the progress bar and `Continue Reading`.
* `note` is a free-text note per paper, exported in Markdown.
* `Continue Reading` returns the first `reading` item, else the next `unread`
  item in position order, with the page to open.
* Everything survives a restart: the queue is SQLite, and the session file
  (`userData/research/ingest.json`) holds the pipeline state.

## 9. Cross-paper intelligence

Two layers, kept apart on purpose:

**Deterministic matrices** — methodology, datasets, venues, years, conflicts in
stated limitations — are extracted from stored metadata and indexed text. They
cannot invent a method or a dataset, because they are assembled from fields, not
generated.

**Grounded answers** — questions go to the existing multi-document assistant
with the imported books as the document set. Every claim carries a source marker
that resolves to a document and a page; the answer is post-processed into
`evidence`, `hypotheses` and `caveats`, and a sentence that asserts something
without naming a paper is demoted to a hypothesis. With no provider configured,
the panel says so and returns the deterministic matrices instead of a fabricated
answer.

The questions the UI offers are the ones this can actually answer: strongest
evidence, similar methodology, evolution over time, contradictions, unresolved
problems, what to read next.

## 10. Export

`main/ingest/export.js` produces, from one collection:

| Format | Contents |
| --- | --- |
| Manifest (JSON) | schema version, session, settings, every document with DOI, arXiv id, source URL, final URL, SHA-256, bytes, page count, verification, stage, queue status, note |
| BibTeX | one entry per paper, only fields that exist, LaTeX-escaped |
| RIS | `TY`/`TI`/`AU`/`PY`/`DO`/`UR`/`AB`, one record per paper |
| CSV | RFC 4180 quoting; header row; one row per paper |
| Markdown report | the collection, the stages, the rationale for each position, the citations, the rejects with reasons |
| Reading roadmap | stages, order, per-paper checklist and notes |

Nothing is exported that the session did not record; a missing DOI produces no
`doi` field rather than an empty one.

## 11. Settings

Stored under `library_state` key `research.ingest`, clamped to `LIMITS`:

`maxDiscover`, `maxImport`, `maxConcurrentDownloads`, `maxAttemptsPerDocument`,
`preferredSources`, `openAccessOnly`, `autoImport`, `autoReadingOrder`,
`dedupe`, `createCollection`, `collectionMode`, `destinationCollectionId`,
`htmlFullText`, `storageLimitBytes`, `requestTimeoutMs`, `maxFileBytes`,
`researchDepth`, `perDocumentPassages`.

Manual review is the default: `autoImport: false` means the pipeline stops after
locating and verification-plan and asks the reader to approve the list. Turning
it on is a deliberate act, and the panel says which mode is active.

## 12. Reliability

* Every stage is resumable: `ingest_documents` rows carry their own status, so a
  restart continues from the first document that is not terminal.
* A failure is a document state, never a session failure. A session with zero
  readable PDFs still delivers its metadata collection and its reasons.
* The session file is written atomically (temp, fsync, rename) with one backup
  generation; a corrupt file is reported and replaced.
* No stage silently overwrites a file, a row or a note. A differing value is a
  recorded conflict or a new attempt, never a clobber.

## 13. Limitations, stated plainly

* **Locating is metadata-driven.** Candidate URLs come from what the verified
  discovery record and the finder's own sources report. This module does not
  crawl the open web looking for a PDF, by design: a crawler that guesses
  addresses is how a legitimate feature becomes a source of bad downloads.
* **No paywall work.** Closed access yields `metadata-only` and a source link.
* **HTML full text is a document reference.** Flipbook's reader is a PDF reader;
  an HTML-only source is recorded, linked and exported, not rendered as pages.
* **The complexity proxy is a proxy.** Stage placement from abstract length and
  term density is a heuristic and is labelled as such.
* **The model is optional.** Without a configured provider the ordering,
  matrices and report are all deterministic, and the UI says which one produced
  what it shows.
* **Nothing here revives a rejected paper.** Only records the research session
  verified or corroborated are considered for import.

## 14. Tests

```
npm test                     # the engine suite, including ingest
npm run test:ingest          # the ingest pipeline end to end, fake finder
```

| File | Covers |
| --- | --- |
| `test/ingest.test.js` | settings clamping, schema idempotence, locator tier order and version detection, verification verdicts on crafted files, pool concurrency ceiling and retry/backoff, dedupe, storage budget, reading-order stage rules and rationale completeness, queue transitions and reorder, export formats, restart recovery |
| `test/ingest-ui.test.js` | the reading queue panel renders real stages, statuses are word + dot, Continue Reading opens the right book, and the pipeline view shows per-document states |
