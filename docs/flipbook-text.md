# Flipbook text engine (Feature 3)

One engine answers four questions for the whole application: what does this page
say, where are its words, how was that established, and can I find a phrase in
this book. The reader's selection layer, the highlighter, the find bar and the AI
assistant all read from it. There is no second extraction pipeline and no second
OCR implementation.

Code: `main/text/`. Reader bridge: `renderer/text-layer.js`. IPC: `text:*` in
`main/ipc.js`. Measured numbers: `docs/benchmarks/text-engine.md`.

## 1. Strategy: native first, OCR on demand

A PDF's own text layer is the cheapest and most accurate source of words, so it
is the default and the only source consulted unless the classifier says a page
has no usable text *and* a user action asks for text on that page.

| Situation | What runs |
|---|---|
| Open a book | one fingerprint (sha-256 over size, mtime, first and last 256 KiB) |
| Render a page | nothing from this engine |
| Select, copy, highlight, find | native extraction of that page (and its neighbours, prefetched) |
| Page classified `scanned`, user asks for text | OCR that page, then cache it |
| Search a book with scans | index every native page; report how many pages were not searchable |
| User says "OCR the scans" | OCR up to 24 pages per request, cancellable |

The engine never OCRs on a timer, on page turn, or during prefetch. `ocr: "auto"`
in the API is a permission ("you may OCR this page if it needs it"), not a default;
`ocr: "never"` is what prefetch and indexing use.

## 2. Per-page classification

Documents are not monolithic: a textbook can have a native body, scanned plates,
and a hybrid page where a figure raster carries a native caption. So classification
is per page, and it records its reasons.

`classifyPage(record, facts)` → `{kind, confidence, reasons, ocrNeeded, rotated, selectable}`.

| Kind | Rule (thresholds in `CLASSIFY`, `main/text/contracts.js`) | OCR |
|---|---|---|
| `native` | ≥ 24 characters, ≥ 260 chars per page-area unit, alpha ratio ≥ 0.35, garbage ratio ≤ 2 %, mean token ≤ 26 chars | no |
| `hybrid` | ≥ 24 characters **and** image coverage ≥ 25 % | only for the gaps (`ocrNeeded === 'regions'`) |
| `scanned` | < 24 characters **and** image coverage ≥ 5 % | yes, when asked |
| `partial` | text present but fails the native tests (stamps, watermarks, broken encodings) | yes, when asked |
| `empty` | nothing at all, native or raster | no |

`facts` come from the extractor's operator list — image coverage and operator
counts — and image analysis is skipped on pages already carrying ≥ 800 characters,
because decoding images to confirm what the text layer already proves is wasted
work.

## 3. Geometry

Everything is normalized page space, origin top-left, rotation applied once at
extraction: `x, y, w, h ∈ [0,1]`. Screen coordinates are never stored, so a
highlight, a search mark and a selection rect are correct at any zoom, DPI,
window size or display.

A page record is:

```
{ n, w, h, rot, kind, src: 'native'|'ocr', text,
  items: [[start, end, x, y, w, h, dir]],     // one per text run
  lines: [[start, end, x, y, w, h, col, dir, fontSize]],
  words: [{text, start, end, line, rect}],    // derived, not persisted
  ocr, conf, classify, sections }
```

`words` are computed from `items` on demand and memoized on a non-enumerable
property, so the on-disk record stays small and a caller cannot mutate the cache.

Text is never rewritten after extraction: `buildPageText` inserts line breaks
through a boundary table that records where each one landed, so an offset handed
to a consumer points at the same words it did at extraction time. Highlights that
drift by one character are the usual symptom of collapsing whitespace late; this
is why it is not done.

Selection API (`geometry.js`, exposed by the engine):

| Call | Returns |
|---|---|
| `select(page, start, end, mode)` | text, rects, bounds, line, scroll target, source, confidence |
| `selectAt(page, x, y)` | the character under a normalized point |
| `selectUnit(page, offset, unit)` | word / sentence / paragraph around an offset |
| `selectQuote(page, quote)` | exact location of a string, or `null` — never an approximation |
| `context(page, start, end)` | the sentence around a range, bounded |

## 4. Search index

`main/text/search.js` is a BM25-shaped index over page text, with a tokenizer that
folds case and accents and stems plurals (`readings` → `reading`). It is built lazily:

1. load `search.json` from the document's cache directory if the fingerprint matches;
2. index a bounded slice (16 pages or 700 ms) so the first query answers immediately;
3. finish the rest in the background, and let the find bar say the answer is partial.

A hit is never reported from the index alone. Candidates come from the index, then
the page's real text is searched and each match is turned into offsets and boxes by
the same selection code the reader uses. Search results and selections therefore
cannot disagree about where a phrase is.

The index is saved every 32 pages and on close, keyed by fingerprint, so reopening
a book does not rebuild it.

## 5. Cache and memory

| Layer | Bound | Eviction |
|---|---|---|
| Page records in RAM | `LIMITS.pageCacheBytes` (64 MiB) | LRU, documents in front are kept |
| Page records on disk | 512 MiB / 12 documents (`cache.prune`) | oldest mtime first, pruned at open |
| Search index | one file per document | rewritten, never appended |
| Open pdf.js documents | 2 | least recently used is closed |
| Rasters | none retained | OCR's PNG lives for one request and is unlinked in `finally` |

Page records are written per page (atomic: `.tmp` + rename) with a small
`manifest.json` per document holding the fingerprint, the page count and a cell
per page kind. A record whose shape or version does not match the contract is
refused, so an upgraded build never serves geometry from an older layout.

## 6. OCR

`Apple Vision` first — `VNRecognizeTextRequest` through a compiled Swift helper
(`main/text/ocr/vision.swift`). It is on-device, uses the Neural Engine at the
accurate level, needs no model download and reports per-word boxes. The helper is
compiled once per source hash into `userData/text-ocr/bin/`, and the same process
handles a batch of pages.

`tesseract` is the fallback for machines where Swift is unavailable; the same TSV
is parsed into the same word shape.

Quality presets:

| Preset | Raster width | Vision level | Tesseract | Min confidence |
|---|---|---|---|---|
| `fast` | 1400 px | fast | oem 1, psm 3 | 0.30 |
| `balanced` (default) | 2000 px | accurate | oem 1, psm 3 | 0.30 |
| `accurate` | 2600 px | accurate | oem 1, psm 1 (OSD, rotated scans) | 0.25 |

OCR output is assembled into the same record shape as native text, so nothing
downstream branches on provenance except to label it. Hybrid pages are merged:
OCR words whose centre falls inside a native run are discarded, the rest is
appended as a new block.

## 7. Failure honesty

| Failure | What the caller sees |
|---|---|
| File missing or moved | `text_document_unreadable`, message says there is no local copy |
| Cloud-streamed book | `text_document_unreadable` — download it first |
| Corrupt PDF | `text_document_corrupt`, no page record |
| Encrypted PDF that cannot be opened | `text_document_encrypted` |
| Page past the end | `text_page_out_of_range` |
| Scanned page, OCR not requested | page record with empty text, `kind: scanned`, `selectable: false` |
| Scanned page, OCR unavailable | `OCR_UNAVAILABLE` with the engine's reason |
| OCR produced nothing | `OCR_FAILED` with the helper's detail; the native text is kept |
| Requested quote not on the page | `null` — never the nearest match |
| Selection outside any text | `EMPTY_SELECTION` |

The invariant: no geometry is ever returned for words that were not read.

## 8. API

Main process (`createTextEngine`): `openBook`, `closeBook`, `page`, `prefetch`,
`analyze`, `summary`, `select`, `selectAt`, `selectUnit`, `selectQuote`, `context`,
`search`, `indexPages`, `buildIndex`, `indexState`, `ocrStatus`, `cancel`,
`setQuality`, `stats`, `clearCache`.

IPC (`preload.js` → `window.flipbook.text`): the same names, each answering
`{ok, data}` or `{ok:false, code, message}`; progress arrives on `text:progress`.

Renderer:

```js
await window.TextSelect.selection();   // {text, start, end, rects, source, kind}
await window.TextSelect.find('quote'); // {hits, scannedPages, partial}
window.TextSelect.step(1);             // next hit, marks drawn from geometry
await window.TextSelect.analyze();     // per-page kinds for this book
```

## 9. One pipeline

| Concern | Owner | Consumers |
|---|---|---|
| Extract words + geometry | `main/text/native.js` | `main/ai/extract.js` re-exports it |
| Tokenize / stem / stopwords | `main/text/search.js`, `main/text/geometry.js` | `main/ai/search.js` imports them |
| Fingerprint | `main/text/fingerprint.js` | `main/ai/indexer.js` imports it |
| OCR | `main/text/ocr/` | `main/ai/ocr.js` wraps it |
| Page raster for OCR | `main/text/render.js` | IPC and the benchmark |

`main/ai/geometry.js` keeps only the assistant-specific part (choosing the quote
window for a question) and re-exports the shared primitives, so an evidence
highlight and a reader selection are the same rects.

## 10. Benchmarks and tests

```sh
npm test                    # includes test/text.test.js (33 assertions)
npm run test:text:ui        # the reader bridge in a live renderer, incl. a real library PDF
npm run bench:text:fixture  # generates the scanned-page fixture
npm run bench:text          # writes benchmarks/text/results/text.json
npm run bench:text:report   # regenerates docs/benchmarks/text-engine.md
```

Numbers on this machine (Electron 31.7.7, darwin arm64), from the run recorded in
`docs/benchmarks/text-engine.md`:

| Stage | Measured |
|---|---|
| Native page, cold | 2.3 ms p50, 4.1 ms p95 |
| Native page, memory hit | 0.01 ms p50 |
| Reopen, disk cache | 0.37 ms |
| Classification | 0.05 ms p50 |
| Select word / sentence / paragraph | 0–0.01 ms p50 |
| First search (partial index) | 10 ms, 192 matches |
| Warm search | 1.3 ms p50 |
| Index build | 26 ms for 24 pages |
| OCR page, fast / balanced / accurate | 68 / 184 / 178 ms p50, 86 words |
| OCR probe, cold (compiles helper) | 1.7 s, once per install |

On native documents OCR never runs: the benchmark records `Pages OCR'd during the
run: 0`.
