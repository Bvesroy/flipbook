# Open-source project evaluation (Phase 1B)

Research date: 2026-11-26. Stars, last push, archived flag, primary language and
license were read from `api.github.com/repos/<slug>` at research time. `NOASSERTION`
license fields were resolved by fetching the repository's raw license file; where
that was not done the value is marked *unverified*. These are point-in-time
observations, not permanent facts.

The governing constraint is repository-level: **no new heavyweight dependencies,
no `npm install`, no second disconnected library.** A project is therefore ranked
by what can be reused *as an idea or an HTTP contract*, not by whether its whole
application can be vendored.

## Named candidates from the operator's brief

| Project | Stars | Last push | Licensed | Language | Assessment | Decision |
|---|---:|---|---|---|---|---|
| `kovidgoyal/calibre` | 26,521 | 2026-11-25 | GPL-3.0 | Python | Mature ebook manager; CLI (`ebook-meta`, `calibredb`) and internal OPDS, no documented public REST API; ~334 MB repo | Skip as library. Reference only for metadata field vocabulary and optional CLI probing. |
| `janeczku/calibre-web` | 18,619 | 2026-11-22 | GPL-3.0 | Fluent (GitHub primary) / Python codebase | Heavy Flask app; OPDS client+server, metadata enrichment | Skip as library. Protocol reference for a future user-configured OPDS endpoint. |
| `Librum-Reader/Librum` | 5,318 | 2026-04-26 | GPL-3.0 | C++/Qt/QML | Reader client, no reusable service API; ~7 months stale | Skip. |
| `Readarr/Readarr` | 3,455 | 2025-06-27 | GPL-3.0 | C# | **Archived**; acquisition-oriented (torrent/nzb), conflicts with the legal-import invariant | Skip. |
| `internetarchive/openlibrary` | 6,986 | 2026-11-25 | AGPL-3.0 | Python | Public, well-documented REST API; ISBN/works/editions/covers/search | **Reuse the API**, not the code. Adapter belongs in `connectors/sources/`. |

## Search, indexing and ranking

| Project | Stars | Last push | Licensed | Language | Decision |
|---|---:|---|---|---|---|
| `lucaong/minisearch` | 6,211 | 2025-09-16 | MIT | TypeScript | Skip — `main/search/` already provides SQLite FTS5 BM25/fuzzy. |
| `krisk/Fuse` | 20,537 | 2026-11-24 | Apache-2.0 | JavaScript | Zero-dependency fuzzy matching is a plausible duplicate-title helper, but FTS5 fuzzy already covers it. Reference only. |
| `nextapps-de/flexsearch` | 13,823 | 2026-06-28 | Apache-2.0 | JavaScript | Skip — duplicates the existing index. |
| `oramasearch/orama` | 10,621 | 2026-10-18 | Apache-2.0 (resolved from `LICENSE.md`) | TypeScript | Full-text + vector + hybrid; ~135 MB repo. Skip — too heavy and duplicated. |
| `olivernn/lunr.js` | 9,200 | 2024-07-31 | MIT | JavaScript | Stale. Skip. |
| `microsoft/recommenders` | 22,012 | 2026-11-05 | MIT | Python | Algorithm reference for content-based/diversity ranking; not a JS dependency. Study only. |

## Graph visualisation

| Project | Stars | Last push | Licensed | Language | Decision |
|---|---:|---|---|---|---|
| `cytoscape/cytoscape.js` | 11,308 | 2026-11-10 | MIT | JavaScript | Capable, but `docs/discovery/ARCHITECTURE.md §3.2` explicitly keeps the renderer library-free and uses the in-repo Canvas 2D model. Skip. |
| `jacomyal/sigma.js` | 12,251 | 2026-11-10 | MIT | TypeScript | Same reason. Skip. |
| `d3/d3` | 114,016 | 2026-11-23 | ISC | JavaScript | Same reason; would add weight and duplicate the custom layout. Skip. |
| `xyflow/xyflow` (React Flow) | 39,158 | 2026-11-23 | MIT | TypeScript | React-only; Flipbook renderer is plain JS/Electron. Skip. |
| `visjs/vis-network` | 3,646 | 2026-11-25 | Apache-2.0 | JavaScript | ~1.8 GB repo. Skip. |
| `vasturiano/3d-force-graph` | 6,595 | 2026-11-05 | MIT | HTML/JS | WebGL/Three.js — explicitly out of contract. Skip. |

## EPUB / PDF / metadata / OPDS

| Project | Stars | Last push | Licensed | Language | Decision |
|---|---:|---|---|---|---|
| `mozilla/pdf.js` | 54,188 | 2026-11-25 | Apache-2.0 | JavaScript | **Already vendored** as `pdfjs-dist@3.11.174`. Reuse, do not add. |
| `stuk/jszip` | 10,401 | 2026-09-09 | Dual MIT OR GPLv3 (from `LICENSE.markdown`) | JavaScript | EPUB is a ZIP; but `adm-zip@0.6.0` is already a dependency. Reuse existing. |
| `futurepress/epub.js` | 6,967 | 2026-03-24 | BSD-style (from `license`, full text not read — *unverified detail*) | JavaScript | Would be an in-browser EPUB preview only. Skip under no-new-deps rule; note for a future opt-in preview. |
| `exiftool/exiftool` | 5,314 | 2026-11-16 | GPL-3.0 | Perl | External CLI for PDF/EPUB metadata; probe-only, never bundle. Skip by default. |
| `xlcnd/isbnlib` | 281 | 2024-08-01 | LGPL-3.0-or-later (from `COPYRIGHT.txt`) | Python | Useful ISBN-10↔13/checksum reference, not a JS dependency. Study only. |
| `Kareadita/Kavita` | 12,188 | 2026-11-25 | GPL-3.0 | C# | Heavy .NET OPDS server. Optional external endpoint reference only. |
| `gotson/komga` | 6,881 | 2026-11-24 | MIT | Kotlin | OPDS reference only. |
| `booklore-app/booklore` | 1,368 | 2026-11-13 | AGPL-3.0 | Java | Self-hosted library. Skip. |
| `koreader/koreader` | 31,325 | 2026-11-25 | AGPL-3.0 | Lua | Reader with OPDS client. Skip as library. |
| `JeremiahM37/librarr` | 310 | 2026-11-25 | MIT | Go | Acquisition-oriented (Torznab); conflicts with the legal-import invariant. Skip. |
| `metalogico/issued` | 108 | 2026-11-21 | MIT | Python | Minor OPDS server; no reuse value here. Skip. |

## Summary

29 projects were evaluated. The clear pattern is that the repository already has
the right primitives (SQLite FTS5, pdf.js, adm-zip, a Canvas 2D graph, a connector
registry). Reusing external **API contracts** yields value; vendoring external
**applications** would violate the architecture and add heavy dependencies.
