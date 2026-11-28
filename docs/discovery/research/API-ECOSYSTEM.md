# Book & document API ecosystem — Phase 1 research

Research date: 2026-11-26. Method: official developer documentation plus a live
in-process probe of the shipped adapters (`docs/discovery/SOURCE-LIVE-RESULTS.md`).
**An endpoint being reachable is not a licence grant.** Every row below separates
metadata, preview and download; a download is only listed where the source
publically permits it and the adapter actually implements a legal path.

## Legend

- **M** — bibliographic metadata
- **P** — preview / source link (reader, landing page, borrow link)
- **D** — permitted file download implemented in this app
- **gate** — credential or configured endpoint required
- **link-out** — no in-app acquisition, a legal external link is emitted

## A. Book and library catalogues

| Source | API family | Auth / limit | Access in this app | Notes |
|---|---|---|---|---|
| Open Library | `/search.json`, `/works/*.json`, `/isbn/{isbn}.json`, Books API `jscmd=data` | none; polite rate limits | M + P | Existing connector `openlibrary`. Covers API; `preview` field must be read honestly. Code AGPL-3.0, API is public. |
| Internet Archive | Advanced Search + metadata API | none; per-item access varies | M + P (+ D only for public-domain items with a legal direct link) | Existing connector `archive`. Availability is derived per item, never stored as a mutable claim. |
| Project Gutenberg | Gutenberg search/catalogue + direct public-domain files | none | M + D (public domain) | Existing connector `gutenberg`. Public domain status is the gate. |
| Standard Ebooks | OPDS feeds | none | M + link-out | No dedicated adapter; OPDS is a possible future connector. Verify each work's licence. |
| Google Books | `www.googleapis.com/books/v1/volumes`, `filter=free-ebooks\|partial\|full`, `accessInfo.publicDomain`, `saleInfo.saleability` | optional key; unkeyed quota low | M + P | New direct connector exists but is disabled by default and was HTTP 429 in the probe. Legacy `books` connector owns the unaliased id. |
| HathiTrust | Bib API (identifier lookup) | `HATHITRUST_API_KEY` | M only, gate | New connector; reports `unavailable` without a key, never fetches full text. |
| Anna's Archive | No public documented API for general use | n/a | M only, opt-in | New `annas-legal` connector is disabled unless a legal metadata interface is configured. No download path. Auth/paywall/DRM bypass is never implemented. |
| Z-Library | No public general API | optional credential | M only, opt-in | Legacy `zlib` catalogue lookup, opt-in. No bypass. |
| Wikisource | MediaWiki `action=query&list=search` | none | M + P | New connector; live probe returned 20 real results. Per-work licence must be checked on the linked page. |
| Wikimedia Commons | MediaWiki API + `extmetadata` | none | M + P | New connector; live probe returned 20 real results with per-file licence metadata. Links only, never downloads. |
| DOAB / OAPEN | OAI-PMH and catalogue search | none | M + P (link-out) | No dedicated adapter in the federation layer; open-access books should be added as new connectors, not scraped. |
| DOAJ | `doaj.org/search/articles` API | none | M + P | Existing connector; failed in this harness, not yet live-verified here. |
| WorldCat | OCLC API | credential | M only, gate | Not integrated; requires an institutional key. Link-out is the honest fallback. |
| Europeana | Record/Search API | API key | M + P, gate | Not integrated; key required. |
| National Digital Library of India | No stable public API confirmed | unverified | none | Do not integrate without a documented interface. |

## B. Academic and open-access repositories

| Source | API family | Auth / limit | Access in this app | Notes |
|---|---|---|---|---|
| arXiv | Atom search API | none; rate-limited | M + D (author PDF) | Existing connector; live probe returned 18 real records. |
| OpenAlex | Works API | none; polite pool recommended | M + citation graph | Existing connector. |
| Crossref | Works API / DOI content negotiation | none; polite pool | M | Existing connector; live probe returned 20 real records. |
| Semantic Scholar | Graph/REST API | optional key | M | Existing connector; 429 without a key from this network. |
| CORE | Search/discover API | optional key | M + licensed full text | Existing connector; capability-specific. |
| Europe PMC / PubMed / PMC | REST + OA service | none | M + licensed full text | Existing connectors. |
| DOAJ | Journal/article API | none | M + P | Existing connector. |
| bioRxiv / medRxiv | preprint APIs | none | M + D | Existing connectors; labelled not peer-reviewed. |
| Zenodo, OSF, HAL, BASE, OpenAIRE, OpenCitations, OpenReview, IEEE | per-source REST/OAI | varies | capability-specific | Existing connectors; see each `capabilities` declaration. |
| NASA ADS | API | optional key | M | Existing connector. |
| NASA NTRS | POST search | none | M + link-out | New connector; live probe returned 10 real citations, `preview`/`download` false. |
| Unpaywall | DOI lookup | email required for polite pool | OA status | Existing connector; informs the legal gate. |

## C. General knowledge / graph

| Source | API | Access | Notes |
|---|---|---|---|
| Wikipedia | MediaWiki API | M + P | Existing connector and LDR engine. |
| Wikidata | SPARQL / wbsearchentities | M only, rate-limited | New connector; probe timed out at 9 s — reported as unavailable, not as "no matches". Structured data is CC0. |
| GitHub | Search API | M + P | New connector; live probe returned 20 real repositories. Optional `GITHUB_TOKEN` only raises quota. |

## Honest conclusions

1. The ecosystem already covered by the 27 legacy connectors plus 8 new adapters is
   broad; adding a new API should be a new connector file, never a change to
   `main/research/sources/index.js`.
2. Only public-domain / explicitly open-access sources expose a legal file path in
   this app: Gutenberg, arXiv author PDFs, PMC where licensed, and per-item Internet
   Archive links. Everything else is metadata or link-out.
3. No source in this research provides a legal bulk-download API that would justify
   bypassing its access controls. Where no authorized API exists (WorldCat, Europeana,
   NDLI, Standard Ebooks), metadata/link-out or no integration is the honest result.
