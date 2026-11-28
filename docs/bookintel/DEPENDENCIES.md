# Batch 4 — Dependency Decisions

**ADDED RUNTIME DEPENDENCIES: NONE.** Batch 4 uses only what Flipbook already
ships. New capabilities are delivered with existing libraries, in-file
algorithms, or optional injected adapters that are never hard imports.

## Installed stack (read from `package.json` / `package-lock.json`)

| Package | Version | Used for in Batch 4 |
|---|---|---|
| `better-sqlite3` | 11.10.0 | Shared DB, additive `bi_*` schema, FTS5, parameterized queries |
| `pdfjs-dist` | 3.11.174 | PDF text, page metadata, page rendering (via existing `main/text/`) |
| `pdf-lib` | 1.17.1 | Synthetic PDF fixtures in benchmarks/tests (no runtime use) |
| `canvas` | 3.2.3 | Optional guarded image rendering for figures |
| `zod` | 3.25.76 | Runtime input validation (`validators.js`) |
| `adm-zip`, `@pdf-lib/fontkit`, `@modelcontextprotocol/sdk`, `page-flip` | existing | Untouched by Batch 4 |

## Candidate evaluation

| Candidate | License | Integration with this Electron/Node stack | Verdict |
|---|---|---|---|
| PyMuPDF | AGPL-3.0 | Python-only, needs sidecar; AGPL obligations | REJECT — use pdfjs-dist |
| Apache Tika | Apache-2.0 | Java/JVM service; heavy sidecar | REJECT |
| GROBID | Apache-2.0 | Java service; strong reference parsing but heavy | OPTIONAL adapter only |
| OCRmyPDF | MPL-2.0 | Python CLI sidecar | REJECT — existing `main/text/ocr` |
| Tesseract | Apache-2.0 | CLI, already wrapped in `main/text/ocr/tesseract.js` | ADOPT (already present) |
| PaddleOCR | Apache-2.0 | Python; weakest maintenance signal in this set | REJECT |
| Docling | MIT | Python sidecar | REJECT |
| Marker | Apache-2.0 | Python sidecar, large ML models | REJECT |
| Unstructured | Apache-2.0 | Python sidecar | REJECT |
| OpenAlex API | public API | HTTP, already in `main/research/sources/openalex.js` | ADOPT via metadata/citations adapters |
| Crossref API | public API | HTTP, already in `main/research/sources/crossref.js` | ADOPT via metadata/citations adapters |
| Semantic Scholar | API terms | HTTP, opt-in adapter only | OPTIONAL |
| arXiv API | public API | HTTP, already in `main/arxiv/` | ADOPT via adapter |
| Europe PMC | public API | HTTP, opt-in | OPTIONAL |
| SymPy | BSD-3-Clause | Python; CAS not needed for conservative transcription | OPTIONAL adapter |
| MathML / LaTeX parsers | W3C / MIT (KaTeX) | In-file converter; no KaTeX dependency | ADOPT in-file |
| Cytoscape.js | MIT | Browser graph lib; existing `renderer/graph/canvas.js` is Canvas 2D | REJECT — reuse existing graph |
| Sigma.js / Graphology | MIT | Browser graph libs; redundant | REJECT |
| SQLite FTS5 | public domain (SQLite) | Built into installed better-sqlite3 | ADOPT |
| Meilisearch | MIT / BSL | Separate server; local-first violated | REJECT |
| Qdrant | Apache-2.0 | Separate vector DB; heavy | REJECT — sparse concept index instead |

## Rationale

- **Local-first & Apple Silicon:** no Python/JVM sidecars, no separate servers,
  no large downloaded models. This keeps startup fast and the app self-contained.
- **Lightweight:** BM25 and concept expansion are implemented in ~200 lines;
  FTS5 comes from the already-installed SQLite build.
- **Incremental:** fingerprint gating (`text.fingerprint` + `bi_jobs.idempotency_key`)
  prevents reprocessing unchanged files.
- **Graceful degradation:** encrypted/scanned/malformed PDFs yield partial
  results with a `reason`, never a crash or data loss.

## Known capability gaps (honest)

- No GROBID-grade structured reference parsing; citations use heuristic cues.
- No dense-vector semantic search; retrieval is BM25 + concept rings.
- No true vision-model figure understanding; extraction is cue/OCR based.
- MathML conversion covers a conservative subset of LaTeX (scripts, fractions,
  roots); complex constructs remain in plain/LaTeX form with low confidence.
