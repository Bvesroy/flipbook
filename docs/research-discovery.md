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
| **Discover** | Sidebar → *Discovery* → Discover | Work related to the document you last opened, grouped into categories (similar, newer, foundational, citations, alternative, emerging, interdisciplinary), each card with its reasons, its sources, and Save / Dismiss. |
| **Explore** | Sidebar → *Discovery* → Explore | Cross-source search over every configured academic source from one field, plus bridges between otherwise separate groups in what you have read. |
| **Reading Queue** | Sidebar → *Discovery* → Reading Queue | Papers you saved, with per-item note and status, and "what should I read next?". |
| **Research Topics** | Sidebar → *Discovery* → Research Topics | The topic profile derived from your library and queue, with the domains, recurring authors and venues, and a grounded suggestion. |
| **Recent Discoveries** | Sidebar → *Discovery* → Recent Discoveries | Everything discovered across sessions, the catalogue stats, and the in-app notices. |
| **Related Research** | Reader → *Related* tab (toolbar "Related Research" button) | A compact, cached-first list of the strongest related papers for the document on screen. |
| **Settings** | Settings → *Research* | Sources and keys, years, open-access preference, cache lifetime, notification toggles, analyst toggle. |

---

## 2. Sources

The registry (`main/research/sources/index.js`) holds the connectors. Most are
keyless; the ones that need a free API key take it through the Keychain and never
write it to the database.

| Backbone | Keyless | Needs a free key |
| --- | --- | --- |
| arXiv, Crossref, OpenCitations, Europe PMC, PubMed, DOAJ, Unpaywall, Zenodo, HAL, OSF, OpenAlex, Semantic Scholar (optional key) | OpenAIRE, books (Google Books / Open Library / Internet Archive / Project Gutenberg) | CORE, NASA ADS, IEEE |

Citation facts come from OpenCitations (COCI) and Crossref, both keyless, and are
hydrated against the source that knows each DOI. **A DOI that cannot be resolved
is kept as a DOI stub, never given an invented title.**

Anna's Archive is a separate, modular, opt-in acquisition source (`main/annas/`);
discovery works without it and never depends on it.

---

## 3. Ranking

`main/research/ranking.js` scores each candidate with a weighted mean over the
signals that actually had evidence — semantic/lexical overlap, topic, methodology,
citation relation, recency, author overlap, impact, domain alignment, novelty and
open access. Signals with no evidence are *absent*, not zero, so a paper with no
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
  ranking.js              multi-signal scoring and explanation
  recommendations.js      discovery passes, category bucketing, the topical floor
  citations.js            backward/forward citations, DOI hydration, factual kinds
  graph.js                citation and semantic edges, paths, bridges, clusters
  dedupe.js normalizer.js canonical papers from raw records
  text.js embed.js        local, explainable semantics
  queue.js profile.js notifications.js gaps.js analyst.js cache.js constants.js
  ipc.js                  the discovery:* bridge (guarded, URL-safe)
renderer/discovery.js     the five surfaces + the reader Related tab
renderer/discovery.css    surface and panel styling (tokens, never hard-coded)
```

The store schema (`main/store.js`) adds `research_papers`, `research_paper_sources`,
`research_edges`, `research_queue`, `research_interests`, `research_events` and
`research_notifications`, all keyed by a canonical key so a DOI and its arXiv
preprint are one work.

---

## 7. Tests

| File | Covers |
| --- | --- |
| `test/discovery-engine.test.js` | ranking, dedupe, normalizer, citation hydration, recommendation categorisation, gap caveats, graph edge kinds, queue, notifications, cache, embedder — hermetic, no network. |
| `test/discovery-ui.test.js` | the five surfaces, sidebar routing, the reader Related tab, the Research settings pane — live renderer, offline. |
| `test/discovery-live.test.js` | a real document through the real IPC and sources — opt-in via `DISCOVERY_LIVE=1`. |