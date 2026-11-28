# Source availability and licensing matrix

Status reflects what the connector declares at runtime; all sources can be disabled
and every result shows its origin. "Indexed" means the connector is registered in
`main/discovery-unified/connectors/`. Availability is derived, never stored.

## Scientific research (existing connectors, `main/research/sources/`)

| Source | Access | Auth | Notes |
|---|---|---|---|
| arXiv | open | no | metadata + PDF; rate-limited |
| OpenAlex | open | no | metadata + citation graph |
| Crossref | open | no | DOI metadata; polite pool recommended |
| Semantic Scholar | open | optional key | rate-limited without key |
| CORE | open | optional key | full-text where licensed |
| Europe PMC | open | no | biomedical |
| PubMed / PMC | open | no | biomedical; PMC for full text |
| DOAJ | open | no | open-access journals |
| bioRxiv / medRxiv | open | no | preprints; not peer-reviewed |
| Zenodo, OSF, HAL, BASE, OpenAIRE, OpenCitations, OpenReview, IEEE | open/mixed | varies | capability-specific; see connector `capabilities` |
| NASA ADS | open | optional key | astronomy |

## Books and libraries

| Source | Access | Auth | Notes |
|---|---|---|---|
| Open Library | open | no | metadata + cover; borrow links where offered |
| Internet Archive | open/mixed | no | availability per item |
| Project Gutenberg | open | no | public-domain ebooks |
| Google Books (new) | metadata/preview | no (low volume) | API quota applies |
| Wikisource (new) | open | no | uses MediaWiki search endpoint; text where public domain |
| Wikimedia Commons (new) | open | no | licence from `extmetadata`; links only |
| HathiTrust (new) | restricted | `HATHITRUST_API_KEY` | identifier-only; no full text; disabled until authorised |
| Anna's Archive legal interface (new) | metadata/preview | no | legally accessible metadata only; no download/auth/paywall bypass; disabled by default |
| Anna's / z-lib catalogues (existing) | metadata | optional | catalogue lookup only; no bypass |

## General knowledge

| Source | Access | Auth | Notes |
|---|---|---|---|
| Wikipedia | open | no | summaries + links |
| Wikidata SPARQL (new) | open | no | User-Agent required; short timeout; metadata only, rate-limited |

## Additional

GitHub (new, optional `GITHUB_TOKEN`), NASA NTRS (new, POST search), Unpaywall
(open-access status by DOI), plus the 15 LDR engines (Brave, Google, Guardian,
SearXNG, Tavily, Wayback, Wikinews, local docs, meta, etc.) reached through the hub's
engines pane.

## Honest limitations

- No source is assumed to have unrestricted access. Keys, rate limits and terms are
  respected; unavailable sources are reported, not silently retried forever.
- Preprints are labelled as not peer-reviewed; citation counts are capped in ranking
  so popularity cannot dominate scientific relevance.
- HathiTrust, Anna's legal interface and Wikidata are metadata/preview-only as configured.
- Full-text retrieval inside your own library uses the existing PDF/EPUB indexer,
  not an external service.
