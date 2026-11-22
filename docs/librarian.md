# Research Librarian

An autonomous, local-first librarian for a Flipbook library. It reads a bounded
sample of each document, proposes a subject, concepts, tags, metadata, related
documents and readings, and keeps every proposal reviewable until a person
accepts it.

Three properties define it:

1. **The model never sees the PDF.** It sees metadata, an abstract and a small
   set of page-labelled excerpts. Extraction, evidence verification, hashing and
   persistence happen in the main process.
2. **A proposal is not a fact.** Every inference carries a confidence score, an
   explanation, the evidence it used, the provider, the model, the prompt version
   and a timestamp. Nothing is applied to the library until it is accepted,
   edited or rejected.
3. **It always has an answer.** If no provider is configured, consented,
   reachable or within budget, deterministic local analysis produces a usable
   classification at a capped confidence instead of an empty row.

## Pipeline

```
import ──► queue ──► extract ──┬── classify ──┬── quality ──┬── relationships ──┬── recommendations
                               └── metadata ──┘             └── duplicates ─────┘
                                                                    │
                                                          interests ◄┘ (periodic)
```

| Stage | Module | What it owns |
|---|---|---|
| Contracts | `main/librarian/contracts.js` | lifecycle, decision kinds, edge vocabulary, confidence bands, limits, error codes |
| Schema | `main/librarian/schema.js` | `librarian_*` tables, created idempotently from `store.getDb()` |
| Settings | `main/librarian/settings.js` | one normalised JSON blob in `library_state` |
| Extraction | `main/librarian/extract.js` | readable path resolution, page-labelled sample, abstract, content hash, quote verification |
| Local analysis | `main/librarian/heuristic.js` | deterministic subject, concepts, metadata diff; always runs |
| Prompts | `main/librarian/prompts.js` | one JSON contract per agent, evidence required |
| Validators | `main/librarian/validate.js` | shape, bounds, identifier normalisation, evidence verification |
| Gateway | `main/librarian/gateway.js` | role routing, consent gate, timeout, retry, fallback, cache, ledger |
| Cache | `main/librarian/cache.js` | prompt-version + content-hash keyed answers |
| Usage | `main/librarian/usage.js` | tokens, latency, cost, daily budget |
| Agents | `main/librarian/agents/*` | classification, metadata, relationship, recommendation, quality, interest |
| Duplicates | `main/librarian/dedupe.js` | identifier-first duplicate proposals |
| Pipeline | `main/librarian/pipeline.js` | background queue, stage ordering, persistence, cancellation |
| Graph bridge | `main/librarian/graph-bridge.js` | optional projection into the knowledge-graph engine |
| Service | `main/librarian/service.js` | review workflow, categories, edges, recommendations, interests |
| IPC | `main/librarian/ipc.js` | `librarian:*` channels with `{ ok, data }` envelopes |
| Interface | `renderer/librarian.js`, `librarian.css` | review workspace overlay |

## Providers

The librarian does not name a vendor. Three *roles* resolve to provider ids from
Flipbook AI settings:

| Role | Default | Used for |
|---|---|---|
| `fast` | active provider | classification, metadata, relationship judgement, recommendation rerank |
| `deep` | active provider | quality audit of a weak proposal, interest narrative |
| `embed` | the embedding provider | document vectors, semantic relationships |

A provider is anything `main/ai/providers` can build: an OpenAI-compatible
endpoint, Ollama, or the CLI agent adapter. That covers:

- **Liquid AI** — point a custom OpenAI-compatible provider at the hosted
  endpoint and its model id. It is then selectable as the fast or deep model.
- **Google Gemini Flash** — any Gemini OpenAI-compatible gateway works the same
  way. A model id containing `gemini-*-flash` is priced in the default table.
- **Local models** — Ollama (chat and embeddings) needs no key and no consent.
- **Small dedicated embedding models** — set the embedding provider/model in
  Settings → Flipbook AI; the librarian follows it (for example
  `nomic-embed-text`, `text-embedding-3-small`, or a local sentence-transformer
  server).

`auto` follows the active provider. Both `fastModel` and `deepModel` can override
the provider default, so a Gemini Flash model can do routine classification while
a larger model is reserved for audits.

### Fallback and privacy

Candidates are tried in preference order. A retryable failure (timeout, 429, 5xx,
unreachable) moves to the next provider; a configuration error skips it with a
reason.

A remote provider needs **two** independent permissions:

1. Flipbook AI's per-provider consent (`ai_assistant.consent`), and
2. the librarian's `useRemoteProviders` switch.

Local endpoints need neither. Prompts and API keys are never logged.

## Confidence and human control

A document's confidence blends the model's own subject confidence, its
concept-level confidence and the fraction of concepts backed by a verbatim quote
the extractor could find. Local heuristics are capped at `0.62`, so a fallback
never reads as certainty.

Bands: high ≥ 0.80, medium ≥ 0.55, low below. The review threshold is
configurable.

Each decision row stores:

```
confidence  explanation  evidence[]  provider  model  prompt_version  created_at
```

Evidence entries are `{quote, page, concept?}`. A quote that is not in the
sampled text is marked unverified and its concept is discounted — it is never
silently dropped, because the weakness itself is information.

The review actions are:

| Action | Effect |
|---|---|
| Accept | marks the decision accepted and applies its safe effect |
| Edit | merges a correction, marks the decision edited with confidence 1 |
| Reject | keeps the row for audit, applies nothing |
| Reclassify | replaces the subject directly, supersedes pending classification |
| Merge categories | moves assignments and children, deletes the source category |
| Create connection | a user-confirmed edge, confidence 1, source `user` |

Safe effects: tags become `book_tags`; categories become `categories` +
`book_categories`; metadata accepts `title`, `author`, `publisher`,
`published_at` and `description`. DOI, arXiv id, venue and volume stay in the
decision and document metadata. No path, remote provider identity, annotation
sidecar or PDF byte is ever written.

Two auto-apply switches exist for tags and categories. Both are **off** by
default.

## Data model

All tables are prefixed `librarian_` and created by the librarian itself.

| Table | Purpose |
|---|---|
| `librarian_documents` | one row per book: status, stage, summary, subject, concepts, keywords, metadata, embedding, confidence, review flag, provenance |
| `librarian_decisions` | reviewable proposals; superseded, never deleted |
| `librarian_edges` | relationship ledger with confidence, evidence, source and status |
| `librarian_recommendations` | recommendations with their reason and status (`new`/`saved`/`dismissed`) |
| `librarian_interests` | weighted subjects, trend, evidence |
| `librarian_usage` | one row per model attempt, including cache hits and failures |
| `librarian_cache` | validated answers keyed by prompt version + task + provider + model + content hash |
| `librarian_runs` | pipeline runs for the Activity surface |
| `librarian_events` | accepted, rejected, analyzed, skipped, reclassified history |

Node keys for edges: `book:<id>`, `concept:<slug>`, `author:<name>`,
`paper:<canonical key>`.

Relationships use the knowledge graph's vocabulary: `same-subject`,
`shared-concept`, `citation`, `same-author`, `similar-methodology`,
`related-research`, `shared-keyword`, `prerequisite`, `user-link`, `ai-link`.
Confirmed edges are projected through `main/graph/runtime.js` when that feature
is present. The projection is optional; the librarian ledger stands alone.

## Efficiency

- A full PDF is never sent. The default budget is 14 000 characters of excerpts
  plus metadata; the limit is configurable.
- Extraction and analysis are incremental: a SHA-256 content hash covers text,
  metadata and stable identifiers. An unchanged document reuses its embedding.
- Provider answers are cached against prompt version + content hash + provider +
  model. A cache hit costs nothing and is recorded as a hit, not as a call.
- Embeddings are reused; relationships compare vectors before asking a model, and
  a model is only shown the top few candidates.
- Concurrency is bounded (default 2) and the queue is persisted through document
  status, so a restart resumes interrupted work instead of losing it.
- A daily token budget and a daily cost budget are enforced before the call.
  Local heuristics continue when a budget is spent.

## Failure behaviour

| Situation | Result |
|---|---|
| No provider configured | local analysis, confidence ≤ 0.62, reason attached |
| Remote provider without consent | skipped; local provider or heuristic used |
| Provider timeout / 429 / 5xx | retried once, then next provider |
| No embedding provider | document stored without a vector; lexical relationships only |
| Cloud book with no local copy | `skipped` with an actionable message; retried when downloaded |
| Missing local file | `skipped`; retry by running analysis explicitly |
| Extraction fails | `failed` with the reason; not retried by the periodic scan after 5 attempts |
| Process killed mid-pass | `running` rows are reset to `pending` on the next start |

## IPC

Namespace `librarian:*`. Every handler returns `{ ok: true, data }` or
`{ ok: false, code, message }`.

```
status overview settings:get settings:update providers
books:list books:get books:analyze books:analyze-all books:cancel books:cancel-all
decisions:list decisions:decide books:reclassify categories:merge
edges:list edges:decide edges:create graph:around graph:pending graph:project
recommendations:list recommendations:status
interests:list interests:recompute usage events disclosure
```

Events: `librarian:book`, `librarian:progress`, `librarian:queue`,
`librarian:settings`, `librarian:edge`, `librarian:interests`,
`librarian:recommendations`.

The renderer cannot submit a classification to be stored. It sends an id and an
action; the service re-reads the proposal and applies the action against its own
row.

## Interface

`renderer/librarian.js` mounts a workspace overlay from the sidebar entry. Tabs:
Overview, Review, Connections, Recommendations, Interests, Activity, Settings.
`Cmd/Ctrl+Shift+L` opens the review queue directly.

The overlay shows the confidence band, explanation, verbatim evidence with page
numbers, model and timestamp for every proposal, plus the disclosure that an
inference is not a verified scientific fact. It uses only tokens from
`tokens.css`, so light, dark, accent colour and Increase Contrast continue to
work.

## Tests

```
npm run test:librarian
npm run test:librarian:ui
```

The main suite runs without a network or a model and covers schema idempotence
and cascade, settings clamping, evidence verification, identifier rejection,
usage and budget accounting, gateway fallback/consent/timeout/budget, IPC
payload passing, a full pass on a real generated PDF with byte-identical output,
accept/edit/reject, reclassify, category merging, custom edges, duplicate rules,
and engagement-weighted interest trends.

The UI suite boots the real renderer and IPC, seeds proposals through the same
repository the pipeline writes, and checks the route, every surface, the
confidence band, evidence with a page number, accept removing the card, a saved
setting surviving the round trip, and a clean renderer console.

## Acceptance criteria mapping

| Criterion | Where it is met |
|---|---|
| Test on actual papers | the pass is exercised on generated PDFs in the suite; `analyze` runs on any imported PDF |
| Classification accuracy | model + deterministic agreement check; low agreement lowers confidence and flags review |
| Metadata extraction | validated fields, identifier normalisation, diff-only proposals |
| Relationship quality | cosine/lexical candidate floor, evidence discount, never presented as a citation unless stated |
| Fallback providers | gateway tries each eligible provider in order |
| Failure handling | per-stage degradation, persisted status, restatements on restart |
| Results persist and update the shared graph | `librarian_*` tables; accepted edges project into `main/graph/runtime.js` when available |
