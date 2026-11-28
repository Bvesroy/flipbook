# Batch 4 — Technical Research Notes

Grounding for the implementation choices in Features 31–40. All claims are tied
to the installed stack or to official specifications. No new runtime dependency
was introduced.

## 1. Metadata extraction & reconciliation (F31)

- **Embedded PDF metadata** is the most reliable local source: `pdfjs-dist`
  `getMetadata().Info` exposes Title/Author/Subject/Keywords/Creator/Producer.
  Kernel `main/bookintel/text.js:61` reads it and degrades to `{ reason }` on a
  corrupt or encrypted file.
- **External lookup** uses Open Library, Crossref, OpenAlex, arXiv and Europe
  PMC via bounded `fetch` (AbortController, response cap, full-jitter retry).
  Source reliability is ranked in `contracts.js:63` (`embedded 0.95`,
  `api:crossref 0.92`, `api:openalex 0.88`, `filename 0.35`).
- **Reconciliation** is a weighted mean (`C.confidence`) per field, recorded as
  provenance rows in `bi_metadata_sources`, with manual edits protected via
  `user_overrides_json` (`store.js:77`). Conflicts are surfaced, not silently
  resolved.

## 2. OCR fallback (F31/F34/F36)

OCR is only triggered when a page yields near-zero text from pdf.js. The repo
already ships optional OCR adapters in `main/text/ocr/` (Tesseract via
`execFile`, Apple Vision via a Swift bridge). Batch 4 does **not** hard-import
them: `figures.js`/`scanner.js` mark pages as `ocr-needed` with low confidence
and only fill `ocr_text` when an adapter is injected through `services`.

## 3. Structure recovery (F34)

Heuristics use multiple independent signals: numbering patterns
(`1`, `1.2`, roman numerals), all-caps, short line length, surrounding blank
lines, larger font when typography is available, and repeated-header/footer
suppression (a line seen on ≥40% of pages is not a chapter). A TOC with dotted
leaders is parsed when present; explicit page numbers then override inferred
ones. A scanned book with >70% empty pages returns a conservative empty tree
rather than inventing chapters. This is why "every large heading is a chapter"
is rejected.

## 4. Passage indexing & retrieval (F35)

- Lexical ranking uses an in-file BM25 (`k1=1.2`, `b=0.75`) — no new dependency.
- FTS5 (`unicode61 remove_diacritics 2`) is created in a try/catch; when absent,
  a parameterized LIKE path in `queries.js` is used.
- Concept expansion uses a domain-independent synonym ring set merged with the
  existing `main/search/semantic.js` concepts. Dense vector embeddings are
  **optional** via an injected `services.embeddings`; the default is lexical +
  concept, consistent with the repo's existing decision to avoid 80–300 MB
  ONNX models.
- Results are mirrored into the universal `sx_chunk` index so the existing
  search surface serves them — no second disconnected search engine.

## 5. Figure & table intelligence (F36)

Caption cue parsing (`Figure 3.1:`, `Table 2:`) plus keyword classification from
nearby text. Tables are recovered from whitespace-aligned columns; missing
cells are `null` and flagged uncertain — values are never fabricated. Image
extraction is opt-in and writes only to an app-owned directory; when no image
is rendered, `image_path` stays `null` and a neutral placeholder is shown.
Vision models are not assumed; an injected adapter can supply `ocr_text`.

## 6. Equation extraction (F37)

Conservative transcription to LaTeX preserves original glyphs; `v` vs `ν` and
`=` vs `≈` are never conflated. MathML is produced by a small structural
converter when the LaTeX parses; otherwise `null`. SymPy is an optional
adapter. `main/learn/batch3/formula.js` remains the Batch 3 Formula Explorer;
the new index feeds it, it does not replace it.

## 7. Citation intelligence (F38)

Bibliography parsing recognizes author/year/title/venue/DOI/arXiv and flags
incomplete references. Resolvers (Crossref, OpenAlex, arXiv, Europe PMC,
Semantic Scholar subject to terms) are optional adapters: without one, a match
stays `verified: 0` / `inferred`. Network calls are opt-in, time-limited and
cached. The existing Research Lab Citation Network Explorer remains the graph
surface; `network()` emits its `{ nodes, edges }` shape.

## 8. Reading analytics & privacy (F39)

Events are local `bi_reading_events` rows. `configure({enabled:false})` disables
recording and there is no upload path at all. Duration is labelled "time
spent", never mastery. Visualizations (calendar, subject, book, chapter,
timeline, journey) are computed from bounded SQL over date-filtered rows.

## 9. Comparison (F40)

`contradictionScore` is high only for mutually exclusive claims about the same
subject under the same assumptions. Notation changes (`F=ma` vs vector form),
edition/date differences and contextual differences are explicitly downgraded.
Every item carries a `{ bookId, nodeId, page, quote }` source reference.

## 10. Sources

- SQLite FTS5: https://www.sqlite.org/fts5.html
- pdf.js: https://mozilla.github.io/pdf.js/api/
- OpenAlex: https://help.openalex.org / https://api.openalex.org
- Crossref: https://www.crossref.org/documentation/retrieve-metadata/rest-api/
- arXiv API: https://info.arxiv.org/help/api/index.html
- MathML: https://www.w3.org/Math/
- Tesseract: https://github.com/tesseract-ocr/tesseract
