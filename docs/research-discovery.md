# Research Discovery

Flipbook's Research Discovery turns a document you have open into a research
map: papers that resemble it, papers that came before it, papers that cite it,
work published since, and the gaps the collected papers themselves admit. It is
a native feature inside the reader and the sidebar — there is no separate
dashboard and no website.

The whole feature runs on one explicit rule: **a fact and an estimate are never
shown as the same thing.** "Cites this paper" is a reported citation. "Shares a
reference with this paper" is a reported citation graph. "Similar to this paper"
is Flipbook's *inference* from shared text, and the reason line under a card
names the words that produced it. Nothing in the UI calls a relevance score a
measurement: every surface and the reader panel carry the line *"Flipbook's
estimated relevance scores, not scientific measurements."* rendered from the
engine's payload, not hard-coded in the view.

---

## 1. Surfaces

| Surface | Where | What it does |
| --- | --- | --- |
| **AI Research** | Reader → AI panel → *AI Research* tab (`Cmd/Ctrl+Shift+D`) | The document's structured research profile, a discovery run over every enabled source, papers grouped into the eleven categories below, and per-paper actions (open, import, queue, collection, source, ask AI). |
| **Discover** | Sidebar → *Discovery* → Discover | Work related to the document you last opened, grouped into categories (similar, newer, foundational, citations, alternative, emerging, interdisciplinary), each card with its reasons, its sources, and Save / Dismiss. |
| **Explore** | Sidebar → *Discovery* → Explore | Cross-source search over every configured academic source from one field, plus bridges between otherwise separate groups in what you have read. |
| **Reading Queue** | Sidebar → *Discovery* → Reading Queue | Papers you saved, with per-item note and status, and "what should I read next?". |
| **Research Topics** | Sidebar → *Discovery* → Research Topics | The topic profile derived from your library and queue, with the domains, recurring authors and venues, and a grounded suggestion. |
| **Recent Discoveries** | Sidebar → *Discovery* → Recent Discoveries | Everything discovered across sessions, the catalogue stats, and the in-app notices. |
| **Related Research** | Reader → *Related* tab (toolbar "Related Research" button) | A compact, cached-first list of the strongest related papers for the document on screen. |
| **Settings** | Settings → *Research* | Sources and keys, years, open-access preference, cache lifetime, notification toggles, analyst toggle. |

---

The AI Research panel is the fuller surface. Before it searches, it builds a
**research profile** from metadata plus the PDF text the indexer already
extracted: title, abstract, authors, year, DOI, domain, core problem,
methodology, algorithms and models, datasets, key findings, limitations, future
directions, references and terminology. Each field records its provenance
(`metadata`, `pdf`, `inferred` or `missing`); a field the text does not support
is reported missing instead of guessed. No model is called for this step.

The panel groups results into eleven categories: *directly related*, *similar
methodology*, *foundational*, *citing this paper*, *cited by this paper*, *newer
developments*, *competing approaches*, *alternative methodologies*, *surveys and
reviews*, *emerging directions* and *interdisciplinary*. A citation edge is
treated as a fact; everything else is an estimate and carries its reasons.

Runs are stored per paper in `research_sessions` (status, payload, depth, keys),
so reopening a paper shows the last session without touching the network. A
second run marks papers already seen; duplicates are collapsed across category
buckets and against the previous session. Cancel aborts the run and is persisted
as `cancelled`; a failed run is persisted as `error` with its message.

## 2. Multi-Source Research Connector Engine

The source registry (`main/research/sources/index.js`) orchestrates unified access across 18 independent connectors. Each connector adheres to a standardized interface and declares its precise capabilities so downstream engines never mistake an unsupported operation for missing literature.

### 2.1 Connector Classification

| Category | Sources | Purpose & Coverage |
| --- | --- | --- |
| **Primary Academic Sources (10)** | **arXiv** (`arxiv`)<br>**OpenAlex** (`openalex`)<br>**Semantic Scholar** (`semanticscholar`)<br>**CORE** (`core`)<br>**Crossref** (`crossref`)<br>**Europe PMC** (`europepmc`)<br>**PubMed Central** (`pmc`)<br>**Zenodo** (`zenodo`)<br>**DOAJ** (`doaj`)<br>**OpenAIRE** (`openaire`) | Foundational academic indices covering STEM, biomedicine, preprints, European research outputs, and global open-access repositories. |
| **Modular Academic Sources (7)** | **BASE** (`base`)<br>**bioRxiv** (`biorxiv`)<br>**medRxiv** (`medrxiv`)<br>**HAL** (`hal`)<br>**OpenReview** (`openreview`)<br>**Internet Archive** (`archive`)<br>**Open Library** (`openlibrary`) | Specialized and domain repositories: Bielefeld Academic Search Engine, CSHL life science preprints, French national open science archives, AI/ML conference peer review (NeurIPS/ICLR), and public domain texts. |
| **Optional External Source (1)** | **Anna's Archive** (`annas`) | User-configured, metadata-only bibliographic catalog search. Strictly decoupled from downloads. |

### 2.2 Standardized Connector Interface & Capability Matrix

Every connector implements:
- `search(ctx, params)`: Topic or author keyword query returning raw record batches.
- `byIdentifier(ctx, ids)`: Direct resolution by DOI, arXiv ID, PMCID, PMID, or ISBN.
- `references(ctx, ids, limit)`: Works cited by the resolved paper.
- `citations(ctx, ids, limit)`: Works citing the resolved paper.
- `resolveDownloadUrl(ctx, record)`: Resolves verified direct PDF download address.
- `testConnection(ctx)`: Actively checks upstream responsiveness and measures latency.
- `ready(settings, secrets)`: Confirms necessary credentials or opt-in settings exist.

| Source ID | Search | By ID | Refs | Cits | Open Access | PDF Download | Full Text |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `arxiv` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `openalex` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `semanticscholar` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `core` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `crossref` | ✓ | ✓ | - | - | - | - | ✓ |
| `europepmc` | ✓ | ✓ | - | ✓ | ✓ | ✓ | ✓ |
| `pmc` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `zenodo` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `doaj` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `openaire` | ✓ | ✓ | - | - | ✓ | - | ✓ |
| `base` | ✓ | ✓ | - | - | ✓ | - | ✓ |
| `biorxiv` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `medrxiv` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `hal` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `openreview` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `archive` | ✓ | ✓ | - | - | ✓ | ✓ | ✓ |
| `openlibrary` | ✓ | ✓ | - | - | ✓ | - | ✓ |
| `annas` | ✓ | - | - | - | - | - | - |

---

## 3. Unified Data Model

The normalizer (`main/research/normalizer.js`) maps distinct repository schemas into one internal document structure, preserving the unmodified source payload under `rawMetadata`:

| Unified Attribute | Type | Description |
| --- | --- | --- |
| `id` / `internalId` | `string` | Deterministic internal SHA-256 / hash key combining source and primary identifier. |
| `sourceId` | `string` | Connector identifier that provided the record (e.g. `arxiv`, `pmc`, `openalex`). |
| `sourceRecordId` | `string` | Upstream repository record identifier or accession number. |
| `title` | `string` | Cleaned, un-marked title text with normalized whitespace. |
| `authors` | `string[]` | Ordered list of author full names (`Given Family`). |
| `abstract` | `string \| null` | Sanitized abstract text (HTML/JATS tags stripped; up to 8,000 characters). |
| `doi` | `string \| null` | Lowercase normalized DOI without URL prefixes. |
| `isbn` | `string \| null` | 10- or 13-digit normalized ISBN. |
| `publicationDate` | `string \| null` | ISO-8601 date string (`YYYY-MM-DD`). |
| `year` | `number \| null` | Canonical publication year for timeline sorting. |
| `journalOrConference` | `string \| null` | Container name, journal title, or conference venue. |
| `documentType` | `string` | Normalized kind: `paper`, `journal-article`, `preprint`, `book`, `dataset`, etc. |
| `keywords` | `string[]` | Author-supplied keywords augmented by local NLP keyword extraction. |
| `citationCount` | `number \| null` | Inbound citation count where reported by source. |
| `peerReviewStatus` | `string` | Verifiable review state: `peer-reviewed`, `preprint`, or `unknown`. |
| `peerReviewed` | `boolean \| null` | Boolean flag set only when verifiable (never guessed). |
| `openAccessStatus` | `string` | Classification: `gold`, `green`, `hybrid`, `bronze`, `open`, or `closed`. |
| `license` | `string \| null` | Spoken license URI or SPDX identifier (e.g. `cc-by-4.0`). |
| `pdfUrl` | `string \| null` | Direct legal PDF download link. |
| `fullTextUrl` | `string \| null` | Upstream article reading or full-text landing page. |
| `externalUrl` | `string \| null` | Authoritative publisher or repository landing URL. |
| `thumbnailUrl` | `string \| null` | Associated cover or thumbnail image address where available. |
| `metadataRetrievalTimestamp`| `string` | ISO timestamp when the record was retrieved by Flipbook. |
| `rawMetadata` | `object` | Complete, unmodified original upstream JSON/XML payload. |

---

## 4. Reliability & Fault-Tolerance

- **Exponential Backoff with Jitter**: Network fetches automatically retry temporary errors (502, 503, 504, socket drops) up to 2 times with randomized exponential backoff (`300ms * 2^attempt + jitter`).
- **Domain Rate Limiting**: Shared domain token bucket (`main/finder/ratelimit.js`) meters requests to `export.arxiv.org`, `api.openalex.org`, `api.semanticscholar.org`, `eutils.ncbi.nlm.nih.gov`, `api.biorxiv.org`, etc., preventing 429 throttling.
- **Fail-Soft Isolation**: Connectors run under bounded concurrency pools (`DEFAULT_CONCURRENCY = 4`). A timeout or error in one source immediately degrades only that leg of the search; the global result set resolves gracefully with error indicators.
- **Credential Protection**: Keys (CORE, NASA ADS, IEEE) are persisted in the OS Keychain via native secure storage. Keys are never logged, never exposed to renderer bundles, and never written to plain database tables.

---

## 5. Source Administration Interface

Accessible under **Settings → Research → Sources**:

1. **Enable / Disable Toggles**: Instantly switch individual sources on or off. Disabled sources are omitted from network dispatch.
2. **Key Management**: Configure free API keys for tier-3 or keyed sources (CORE, etc.) with Keychain validation.
3. **Live Connection Testing**: The "Test connection" button issues an isolated lightweight ping through `testSourceConnection()`, returning live status and roundtrip latency in milliseconds.
4. **Rate Limit Transparency**: Displays active concurrent requests, queue depth, and backoff states for every metered domain.
5. **Synchronization Tracking**: Shows the timestamp of the last successful query for each source.
6. **One-Click Reset**: Restores connector configurations to default values.

---

## 6. Anna's Archive Integration Policy

Anna's Archive operates under strict legal and technical guardrails:
- **Bibliographic Discovery Only**: Only searches book and document titles, authors, and metadata.
- **Decoupled from Downloads**: The connector deliberately has no download resolution capability (`downloadUrl: false`, `pdfUrl: null`). External links point to the catalog entry.
- **Double Opt-In**: Requires both `enableAnnas: true` and `annasMetadataOnly: true` in user settings before any request is made.
- **Zero Bot/Access Evasion**: Does not scrape restricted endpoints, does not bypass Cloudflare/Turnstile proof-of-work challenges, and does not distribute copyrighted files.

---

## 7. Ranking

`main/research/ranking.js` scores each candidate with a weighted mean over the
signals that actually had evidence — semantic/lexical overlap, topic, methodology,
citation relation, recency, author overlap, impact, domain alignment, novelty,
open access, dataset overlap and shared institution. Signals with no evidence are *absent*, not zero, so a paper with no
citation count is not punished as though it had been counted and found uncited.

The number the reader sees is a **monotone calibration** of the raw score, not a
raw × 100, and the raw score is what sorts the list and what the API returns. The
strongest three reasons are shown under each card, ordered by contribution.

Two guards stop false positives:

- **Freshness is never enough.** A paper recommended only because it is new is a
  false positive, so there is a topical floor that must be met before "newer work"
  is suggested — unless a real citation links them, which bypasses the gate.
- **Semantic edges have a floor.** A weak lexical overlap is refused rather than
  written to the graph, so the graph never shows "related" for two papers that
  merely share stop words.

---

## 4. Honesty rules

These are enforced by the code and by the tests in `test/discovery-*.test.js`:

- Relevance is always labelled *Flipbook's estimated relevance scores, not
  scientific measurements*, and the wording comes from the engine payload.
- A similarity is never called a citation, and `FACTUAL_KINDS` in the citation
  engine contains only `cites` and `cited-by`.
- A gap report carries a caveat and is scoped to the corpus it was built from; a
  corpus too small produces `insufficient-corpus`, never "nothing has been
  written on this".
- Failed and rate-limited sources are listed on the results, so a thin column
  does not read as an unexplored field.
- The topic profile's suggestion is only shown when it is grounded in interests
  that were actually recorded.

---

## 5. Privacy and performance

- The embedder is local feature hashing (`flipbook-hash-v1`, 384 dimensions). No
  model is downloaded and nothing leaves the machine to embed a paper.
- Opening a PDF never waits on discovery. `onDocumentOpen` schedules a background
  run, results are cached with stale-while-refreshing, and the reader panel paints
  cached results first and refreshes in place.
- Notifications are opt-in and appear **inside Flipbook only**; there are no
  desktop banners, emails or system notifications, and no research activity is
  sent anywhere.
- The analyst uses the AI provider you configure under *Flipbook AI*; it is off
  until you switch it on, and its answers separate what the papers say from what
  the model is guessing.
- Nothing auto-downloads whole collections, and every request goes through the
  finder's shared HTTP client, so the same per-domain rate limits and timeouts
  apply to all sources.

---

## 6. Layout

```
main/research/            service + engines
  service.js              orchestration, settings, discovery runs, IPC facade
  sources/                21 connectors + registry (common.js has the shared fetch)
  ranking.js              13-signal scoring and explanation
  recommendations.js      discovery passes, 11-group bucketing, the topical floor
  paper-profile.js        the structured profile + insight cards
  entities.js             deterministic scanners for models, datasets, institutions,
                          problem/findings/limitations/future work and references
  citations.js            backward/forward citations, DOI hydration, factual kinds
  graph.js                citation and semantic edges, paths, bridges, clusters
  dedupe.js normalizer.js canonical papers from raw records
  text.js embed.js        local, explainable semantics
  queue.js profile.js notifications.js gaps.js analyst.js cache.js constants.js
  ipc.js                  the discovery:* bridge (guarded, URL-safe)
renderer/discovery.js     the five surfaces + the reader Related tab
renderer/discovery.css    surface and panel styling (tokens, never hard-coded)
renderer/spaces/research.js  the AI Research panel (six tabs)
renderer/spaces/research.css panel styling (tokens, reduced-motion aware)
```

The store schema (`main/store.js`) adds `research_papers`, `research_paper_sources`,
`research_edges`, `research_queue`, `research_interests`, `research_events` and
`research_notifications` and `research_sessions`, all keyed by a canonical key so
a DOI and its arXiv preprint are one work. `research_sessions` stores one row per
panel run: book, anchor key, depth, status, profile, result payload, dedupe keys
and timestamps.

---

## 7. Tests

| File | Covers |
| --- | --- |
| `test/discovery-engine.test.js` | ranking, dedupe, normalizer, citation hydration, recommendation categorisation, gap caveats, graph edge kinds, queue, notifications, cache, embedder — hermetic, no network. |
| `test/discovery-ui.test.js` | the five surfaces, sidebar routing, the reader Related tab, the Research settings pane — live renderer, offline. |
| `test/research-profile.test.js` | profile extraction and provenance, algorithm/dataset/institution/reference scanners, insight gaps, dataset and institution ranking signals, the eleven-group taxonomy. |
| `test/research-panel.test.js` | the panel run: session persistence, cancel and error states, dedupe across buckets and sessions, import, profile caching. |
| `test/research-panel-ui.test.js` | the panel in the live renderer: registration, six tabs, the `discover-actions` mount point, empty states, no renderer errors. |
| `test/discovery-live.test.js` | a real document through the real IPC and sources — opt-in via `DISCOVERY_LIVE=1`. |