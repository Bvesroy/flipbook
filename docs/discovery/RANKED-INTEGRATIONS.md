# Ranked integration recommendations

Ranking criteria: legal clarity of the API, implementation cost, reuse of what
already exists, and honest availability. "Already implemented" means the code is
in `main/discovery-unified/` today; it is listed so the ranking reflects the
actual system rather than a wish list.

| # | Integration | Rank | Cost | Legal posture | State / action |
|---|---|---:|---|---|---|
| 1 | **Open Library REST API** (`/search.json`, `/isbn/{isbn}.json`, Books API `jscmd=data`, covers) | 1 | 1–2/5 | Public bibliographic API; code AGPL-3.0 but no code is vendored. `preview` field is the honest availability gate. | Existing connector `openlibrary`. Live probe failed in this harness — re-verify with the full service context before claiming it works. |
| 2 | **arXiv Atom API** | 1 | 1/5 | Public API; author-hosted PDFs are legal | Existing connector; **live-verified** with 18 real records for "rocket propulsion". |
| 3 | **Crossref Works API** | 1 | 1/5 | Public DOI metadata | Existing connector; **live-verified** with 20 real records. |
| 4 | **Wikisource MediaWiki search** | 2 | 1/5 | Texts are per-work licensed; emit source link only | New connector; **live-verified** with 20 real records. Do not download text without checking the work's licence. |
| 5 | **Wikimedia Commons API + `extmetadata`** | 2 | 1/5 | Per-file licence from `extmetadata`; link only | New connector; **live-verified** with 20 real records. |
| 6 | **GitHub Search API** | 2 | 1/5 | Public repo metadata; per-repo code licence | New connector; **live-verified** with 20 real repositories. Token only raises quota. |
| 7 | **NASA NTRS POST search** | 3 | 2/5 | Public citation metadata; links only | New connector; **live-verified** with 10 real citations. No preview/download emitted. |
| 8 | **Google Books Volumes API** | 3 | 1–2/5 | Metadata + preview; `saleInfo`/`accessInfo` must be mapped, never treated as a download grant | New direct connector disabled by default; live probe HTTP 429 (quota). Legacy connector exists. Enable deliberately with a key. |
| 9 | **HathiTrust Bib API** | 4 | 2/5 | Credential-gated, identifier-only, no full text | Connector implemented but reports `unavailable` without `HATHITRUST_API_KEY`. Correct behaviour, not a defect. |
| 10 | **Anna's Archive legal metadata interface** | 4 | 2/5 | Metadata only, opt-in, no bypass | Connector disabled unless explicitly configured. Keep disabled by default. |
| 11 | **Wikidata SPARQL** | 4 | 2/5 | CC0 data, rate-limited endpoint | Connector implemented; probe timed out. Report `unavailable`, never "no matches". |
| 12 | **DOAB / OAPEN / Standard Ebooks OPDS** | 5 | 2–3/5 | Open-access catalogues with explicit licences | **Gap.** Add new connectors behind the existing interface; do not scrape. Use OPDS feeds where offered. |
| 13 | **WorldCat / Europeana / NDLI** | 5 | 3/5 | API keys / no documented stable API | **Gap.** Link-out only until an authorized API is available. |
| 14 | **Real sentence-embedding provider** | 6 | 3/5 | Depends on provider | Optional seam already exists in `semantic/embeddings.js`; current embedder is deterministic local hashing. No heavy model bundled by design. |

## Explicitly rejected

- Vendoring Calibre, calibre-web, Librum, Readarr, Kavita, Komga, KOReader, Orama,
  Minisearch, FlexSearch, Cytoscape.js, Sigma.js, D3, React Flow, vis-network,
  3D-force-graph, epub.js, isbnlib or exiftool. Reasons are per-project in
  `oss/GITHUB-REPOS.md`; the consistent ones are heavyweight dependencies, licensing
  incompatibility, an existing in-repo primitive, or an explicit architecture rule.
- Any acquisition path that bypasses authentication, paywall, DRM or CAPTCHA.

## What "supported" means in this repository

A source is shown as supported only when its adapter is registered and returns real
records. A source with metadata only is labelled `preview`/`metadata` and shows a
source link. A gated source is labelled `unavailable` until a credential is
configured. The live evidence is in `docs/discovery/SOURCE-LIVE-RESULTS.md`.
