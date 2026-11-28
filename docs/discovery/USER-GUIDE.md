# Unified Discovery — User Guide

The Unified Discovery Engine is an **additive** upgrade to Flipbook. Every existing
view (3D Book View, Multi-Feature View, page-turn reader, PDF reader, Research
Discovery catalogue, Discovery Hub, Knowledge Graph) remains intact. Open Discovery
as before; the unified surface mounts into it without replacing it.

## Universal search

Type a query in the Discovery search bar. It searches all enabled sources at once,
plus your local library, and streams results as each source answers — you never wait
for the slowest source.

Supported example queries: *Sodium vapor lamps*, *Quantum field theory*,
*Autonomous robotics*, *Rocket propulsion*, *Artificial intelligence*,
*Human evolution*, *Semiconductor manufacturing*. Natural-language questions work too.

### Operators

| Operator | Example | Meaning |
|---|---|---|
| exact phrase | `"quantum computing"` | require the phrase |
| exclude | `-survey`, `author:"Jane Doe" -review` | drop matches |
| `site:` | `site:arxiv.org` | restrict to a host/domain |
| `author:` | `author:"Jane Doe"` | restrict by author |
| `year:` | `year:2020-2025` | publication-year range |
| `filetype:` | `filetype:pdf,epub` | restrict by format |

### Scope and filtering
- **Scope switch**: *All Sources* / *External sources* / *My Library*.
  Library scope searches full text inside your indexed local documents, not just titles.
- **Source selection**: enable/disable individual connectors. Disabled and unavailable
  sources are labelled honestly; no source silently fails.
- **Filters**: kind, year range, open-access, source, licence, availability.
- **Sorting**: relevance, date, citations, title.
- **Search history / recent searches / saved searches** are preserved from the hub.

## Result views

- **Standard**: thumbnail, title, authors, year, source, abstract, keywords, citation
  count, open-access badge, format, preview/download availability. Actions: Preview,
  Read online, Import, Download, Bookmark, Add to collection, Add to reading list,
  Explore connections, Find similar. Unavailable actions are disabled with a reason.
- **Graph**: an interactive, categorised knowledge graph built **only** from the
  results and their metadata (no invented relationships). Click to inspect,
  double-click to expand, drag/pin nodes, collapse/expand branches, search/filter,
  focus, navigate back/forward, multi-select, create a collection, open or import.
- **Hybrid**: results and graph side by side, kept in sync — selecting a result
  highlights its nodes; selecting a node filters results.

Use the view switcher to move between them; your choice is remembered through the
app's settings system.

## Visualisation modes

Eight new Canvas-2D modes are available from the visualisation selector in Discovery
and from a book's action menu: 3D Knowledge Network (CSS-3D layered), Radial Graph,
Hierarchical Tree, Force-Directed Network, Timeline Graph, Citation Network, Cluster
View, and Hybrid Graph + Library. Controls: zoom, pan, rotate, reset, node sizing,
edge thickness, category colours, labels, search/focus, density, depth, physics,
fullscreen. Large graphs are lazily expanded and capped at 400 visible nodes.

## Recommendations and feedback

Three sections: **Based on your interests**, **Explore related topics**, and
**Discover something new**. Feedback: like, dislike, hide/follow topic, tune
exploration diversity, reset/edit the interest profile, and inspect *why* an item
was recommended. The interest profile is stored locally through the app's settings
authority — no new localStorage keys.

## Import and legality

Import is available only for open-access resources or those you have authorised via
configured credentials. Restricted/paywalled/DRM resources return a legal preview or
original-source link instead of a download — the engine never bypasses these controls.
Imports copy (never move) files, deduplicate by DOI/ISBN/fingerprint, verify hashes and
size, extract metadata, generate a thumbnail, index full text, and attach source URL,
DOI, author, publication, cover and citation information. Import progress, cancel,
retry and storage usage are shown.

## Honest source limitations

27 existing connectors (arXiv, OpenAlex, Crossref, Semantic Scholar, CORE, Europe PMC,
PubMed/PMC, DOAJ, bioRxiv, medRxiv, Open Library, Internet Archive, Gutenberg, Wikipedia
family, Zenodo, OSF, NASA ADS, Unpaywall, Anna's/z-lib catalogues, and more) plus 8 new
connectors (Google Books, Wikisource, Wikidata SPARQL, Wikimedia Commons, GitHub, NASA
NTRS, HathiTrust, Anna's legal interface). HathiTrust is credential-gated and
identifier-only; Anna's legal connector is metadata-only; Wikidata is rate-limited and
metadata-only. See `SOURCE-AVAILABILITY.md` for the full matrix. Some sources may be
unavailable depending on network, API terms, keys or rate limits; the UI always shows
each source's real status.
