# Flipbook AI

A context-aware assistant for the PDF you are reading. It answers from the
document's own passages, cites the page each claim came from, and highlights the
supporting text **temporarily** — while the answer is on screen and not one
moment longer.

Three properties define it:

1. **The model never sees the PDF.** It sees a handful of labelled excerpts
   (`[S1]`, `[S2]`, …). Retrieval, geometry and citation validation happen on the
   main process, before and after the model runs.
2. **A citation's page number cannot be invented.** Page numbers travel only
   through evidence. A model-written `[p. 42]` is stripped, and a citation to a
   source that was not retrieved is dropped and counted.
3. **A highlight is not an annotation.** Marks live in DOM nodes attached to the
   rendered page. They are removed when the answer changes, when the panel
   closes, when the book closes, or on request. Nothing is written to the PDF or
   to the annotation sidecar.

## Pipeline

```
open book ──► fingerprint ──► index (cached by content hash)
                                │
question ──► resolve scope ──► retrieve ──► prompt ──► provider ──► validate ──► render
(page/section/selection)        BM25+vector   excerpts    stream      citations   chips
                                + phrase                             + quotes
```

| Stage | Module | What it owns |
|---|---|---|
| Product audit + contracts | `main/ai/contracts.js` | `INDEX_VERSION`, limits, provider kinds, error codes, the insufficient-evidence sentence |
| Extraction | `main/ai/extract.js` | pdf.js page text, item geometry, line clustering, column order, section detection |
| OCR fallback | `main/ai/ocr.js` | tesseract TSV → the same text + geometry shape, or an honest `available: false` |
| Chunking | `main/ai/chunk.js` | paragraph → sentence → hard cut, ≤ 2 pages per chunk, section tracking |
| Index cache | `main/ai/indexer.js` | fingerprint, `.partial` resume, embed (degradable), atomic publish, pruning |
| Retrieval | `main/ai/search.js` | BM25 + cosine + phrase bonus, per-page diversity, page/section scoping |
| Evidence | `main/ai/evidence.js` | scope resolution, `[S#]` sources, quote windows, rects, prompt rules |
| Citations | `main/ai/citations.js` | strip model page markers, validate `[S#]`, audit quotations, withhold when unsupported |
| Providers | `main/ai/providers/*` | OpenAI-compatible SSE, Ollama NDJSON, agentic CLI (OpenCode/Kilo/Antigravity) + HTTP, retries, redaction |
| Conversation | `main/ai/conversation.js` | docId-bound turns, streaming events, cancellation, history |
| Service | `main/ai/service.js` | the single object `main/ipc.js` talks to |
| Panel | `renderer/ai.js` | conversation, citations, context chips, consent, shortcuts |
| Highlights | `renderer/ai-highlight.js` | per-source overlay marks, first-display animation, focus/scroll, clear |
| Selectable text | `renderer/ai-text.js` | pdf.js text layer at unit scale, selection → "Ask AI" |

## Geometry: why a highlight lands where it should

Each page carries `items[i] = [start, end, x, y, w, h, dir]`: an offset range into
the page's text and the **normalized** box those characters occupy. Because text
and geometry are produced by the same pass, a quote sliced out of the text can
always be turned back into boxes.

* Items are projected through the page viewport first, so rotation, page size and
  crop box are already resolved — a landscape scan or a 90° page needs no special
  case.
* Lines are clustered by baseline; lines are clustered into columns with
  full-measure lines treated as block boundaries, so a two-column page is read
  column by column instead of row by row.
* A span crossing lines yields one rect per line, which is what makes a
  multi-line quote look like a highlighter rather than a block.

The renderer draws those rects as CSS percentages inside the page element. Zoom,
device pixel ratio and scrolling therefore need no re-measure: the browser's own
layout does the arithmetic.

## Temporary by construction

`renderer/ai-highlight.js` mounts `<div class="ai-hl-layer">` children on the page
node. `apply()` **replaces** the set; `clear()` removes it. The lifecycle hooks:

| Event | What happens |
|---|---|
| New answer | previous marks removed, new evidence applied |
| Citation clicked | page navigated, mark scrolled into view and pulsed |
| "Clear highlights" | every mark removed |
| Panel closed / `Esc` | every mark removed, text layers disabled |
| Book closed | marks and layers removed before the page nodes are |
| PDF on disk | never written to; asserted byte-identical in `test/ai-pipeline.test.js` |

Sources whose text could not be located (`precise: false`) are shown as a citation
with a note and are **not** highlighted. That is the honest answer for a scan
without OCR, or a page whose text is a vector outline.

## Providers

| Provider | Transport | Notes |
|---|---|---|
| Ollama | HTTP NDJSON `/api/chat`, `/api/embed` | local; the only provider that also embeds without a key |
| OpenAI-compatible | HTTP SSE `/chat/completions`, `/embeddings` | OpenAI, OpenRouter, Groq, LM Studio, llama.cpp, vLLM, LocalAI |
| CLI agent (OpenCode, Kilo, Antigravity) | CLI (`run --format default`, or `-p` for Antigravity) or HTTP (`/session`, `/session/{id}/message`) | the argument shape is chosen from the binary's own name, because the three CLIs do not share a command line; `Settings → Flipbook AI → CLI binary` pins which one runs, and empty means detect `opencode`, then `kilo`, then `agy`. CLI failures surface the CLI's own last line, so “Insufficient balance” appears instead of “exited with status 1”. |
| Custom | HTTP, OpenAI dialect | any other endpoint |

Switching provider or model takes effect on the next question: the provider
manager builds an adapter per request from a config-keyed cache, so no restart is
needed. API keys live in the login Keychain under `com.flipbook.ai.<providerId>`
and are never returned to the renderer, logged, or written to settings.

Failure is classified, not generic: `no_credential`, `not_configured`,
`provider_unreachable`, `provider_timeout`, `rate_limited`, `bad_response`,
`document_unavailable`, `not_indexed`, `conversation_mismatch`, `aborted`. Each
maps to a message that says what to do next — "Ollama is not reachable at
http://127.0.0.1:11434. Start it with `ollama serve`" rather than "fetch failed".

## Privacy

* The PDF, its path, its title and the library never leave the machine.
* Only the retrieved excerpts (bounded by `maxContextChars`, 12 000 by default)
  are sent, and only to a provider the reader has approved in Settings.
* Local providers need no consent because nothing crosses the network.
* The assistant refuses to answer from outside knowledge unless the reader turns
  that on explicitly; otherwise an unsupported answer is withheld with
  *"I couldn't find sufficient evidence for this answer in the current document."*

## Index cache

`<userData>/ai-index/<docId>.json`, where `docId` is a 32-hex hash of size,
mtime, and the first and last 256 KiB of the file. Editing the file invalidates
its index; reopening an unchanged book reuses it. A build appends each page to
`.partial.jsonl`, so closing the window mid-index resumes at the next page rather
than starting over. Embedding is optional and degradable: without an embedding
model the index is keyword-only and the panel says so instead of implying semantic
search ran.

## Reading contexts

| Mode | Scope used |
|---|---|
| Whole document | full index; overview questions switch to even coverage across chunks |
| Page | the current page and the next one |
| Selection | the selection, located by text (never by a trusted page hint), becomes `S1` |
| Section | the matched heading and its pages |
| Follow-up | the pages the previous answer cited are boosted |

## Tests

| File | What it proves |
|---|---|
| `test/ai.test.js` | 30 assertions over geometry, chunking, retrieval, evidence, citation validation, settings, fingerprint, OCR TSV |
| `test/ai-conversation.test.js` | turn lifecycle, supersession, cancellation, history, withheld answers |
| `test/ai-pipeline.test.js` | real PDF → index → real HTTP SSE provider → cited answer, prompt size, byte-identical file |
| `test/ai-ui.test.js` | live renderer: panel open/close, shortcut, highlight geometry and lifecycle, real text layer and selection |

Run them with:

```sh
npm test            # unit + pipeline (Electron as Node)
npm run test:ai     # panel + highlights in a real window
npm run check:ai    # the whole reader workflow, 21 checks, on a throwaway library
```

`npm run check:ai` (`tools/ai-check.js`) is the workflow proof: it seeds a
temporary library, serves a local OpenAI-compatible endpoint over real HTTP, and
then asks a real document a question in the real renderer. It asserts indexing
progress, streamed deltas, citation page numbers, per-source highlight colours,
citation-click navigation, "Clear highlights", replacement-not-accumulation,
the selection context menu, the withheld-answer sentence, panel and book close
cleanup, conversation isolation, and the PDF's SHA-256 before and after. It
leaves the reader's own library untouched.

## Limits, stated plainly

* Scanned pages are only searchable and highlightable when `tesseract` is
  installed; without it the panel says OCR is unavailable rather than guessing.
* Inline images and figures are not described. Text is the evidence.
* A document longer than tens of thousands of pages would need a shard-aware
  indexer; the current one keys one index per file.
* Semantic ranking needs an embedding model; keyword ranking always works.
