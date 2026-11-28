# LDR feature → FlipBook mapping

Status key: **Already present** = pre-existing FlipBook feature, untouched by
this integration. **Added** = implemented in the LDR bridge. **Partial** =
implemented with a stated limitation. **N/A** = not meaningful in a local
desktop app.

## Research modes and strategies

| Upstream LDR feature | Status | Module / path |
| --- | --- | --- |
| Quick Summary | Added | `main/ldr/strategies/quick-summary.js` |
| Detailed Research | Added | `main/ldr/strategies/detailed-research.js` |
| Report Generation | Added | `main/ldr/strategies/report-generation.js` |
| Document Analysis | Added | `main/ldr/strategies/document-analysis.js` |
| LangGraph Agent strategy | Added (bounded loop, not literal LangGraph) | `main/ldr/strategies/adaptive-agent.js` |
| Chat Mode (multi-turn, accumulated context) | Added | `main/ldr/chat/index.js` |
| Deep Research (10-agent team) | Already present | `main/research/agents/`, `renderer/deep-research.js` |
| Research Discovery (21 sources) | Already present | `main/discovery/`, `renderer/discovery.js` |

## Search sources

| Upstream LDR feature | Status | Module / path |
| --- | --- | --- |
| Wikipedia | Added | `main/ldr/engines/wikipedia.js` |
| SearXNG | Added | `main/ldr/engines/searxng.js` |
| Brave Search | Added (key) | `main/ldr/engines/brave.js` |
| Google (SerpAPI / PSE) | Added (key) | `main/ldr/engines/google.js` |
| Tavily | Added (key) | `main/ldr/engines/tavily.js` |
| Wayback Machine | Added | `main/ldr/engines/wayback.js` |
| GitHub | Added | `main/ldr/engines/github.js` |
| The Guardian | Added | `main/ldr/engines/guardian.js` |
| Wikinews | Added | `main/ldr/engines/wikinews.js` |
| Elasticsearch | Added (opt-in, private host) | `main/ldr/engines/elasticsearch.js` |
| arXiv | Added | `main/ldr/engines/arxiv.js` |
| PubMed | Added | `main/ldr/engines/pubmed.js` |
| Semantic Scholar | Added (optional key) | `main/ldr/engines/semantic-scholar.js` |
| Local documents | Added | `main/ldr/engines/local-docs.js` |
| Meta search | Added | `main/ldr/engines/meta.js` |
| OpenAlex, Crossref, CORE, DOAJ, etc. | Already present | `main/research/sources/`, `main/finder/` |
| PDF Finder / open-access download | Already present | `main/finder/` |
| LangChain retrievers | N/A (no LangChain runtime; local-docs is the equivalent) | `main/ldr/engines/local-docs.js` |

## Privacy, security and egress

| Upstream LDR feature | Status | Module / path |
| --- | --- | --- |
| Egress scopes (Adaptive/Public/Private/Strict) | Added | `main/ldr/egress.js` |
| Unprotected scope | Added (env opt-in) | `main/ldr/egress.js` |
| SSRF / redirect / robots.txt guards | Added | `main/ldr/http.js`, `main/ldr/contracts.js` |
| Prompt-injection fencing | Added | `main/ldr/prompt-guard.js` |
| Application-layer encryption at rest | Added (optional, not SQLCipher) | `main/ldr/secure-store.js` |
| Per-user SQLCipher database | N/A (single-user desktop app) | — |
| No telemetry / analytics phone-home | Already present | README, architecture |
| Adaptive rate limiting / circuit breaker | Added | `main/ldr/ratelimit.js` |

## Knowledge and analytics

| Upstream LDR feature | Status | Module / path |
| --- | --- | --- |
| Build/search your own knowledge base | Already present | `main/knowledge/`, `main/librarian/`, `main/graph/` |
| Knowledge graph / clusters / timeline | Already present | `main/knowledge/`, `main/graph/` |
| Journal quality system | Already present | `main/journal/` |
| Reading intelligence | Already present | `main/intelligence/` |
| Analytics dashboard | Added | `main/ldr/analytics/` |
| Benchmarking | Added (`ldr:evals:*`, panel in the Analytics tab) | `main/ldr/evals/`, `renderer/ldr/ldr.js` |
| Research history | Added | `main/ldr/store.js` (`runs` collection) |

## Delivery and subscriptions

| Upstream LDR feature | Status | Module / path |
| --- | --- | --- |
| News & research subscriptions | Added | `main/ldr/subscriptions/` |
| Automated research digests | Added | `main/ldr/subscriptions/` |
| Customizable delivery | Partial — digests appear in-app; no email | `main/ldr/subscriptions/` |
| Export as PDF | Added for research runs (`ldr:export:pdf`, `ldr:export:save`) | `main/ldr/export/pdf.js` — pre-existing `main/export-pdf.js` untouched |
| Export as Markdown | Added (report strings; `ldr:export:save` writes the file) | `main/ldr/strategies/report-generation.js`, `main/ldr/export/` |
| In-app notifications | Already present | `renderer/discovery.js`, `main/research/notifications.js` |

## Interfaces

| Upstream LDR feature | Status | Module / path |
| --- | --- | --- |
| REST API | Added (loopback, token) | `main/ldr/api/server.js` |
| MCP server | Added (stdio, local only) | `main/ldr/mcp/server.js` |
| Python API | N/A (Node/Electron app) | — |
| WebSocket real-time updates | Already present (Electron IPC broadcast) | `main/ipc.js`, `preload.js` |
| Keyboard shortcuts | Already present | `main/settings/descriptors/shortcuts.js` |
| Local models (Ollama, LM Studio, llama.cpp) | Added | `main/ldr/providers/index.js` |
| Cloud models (OpenAI, Anthropic, compatible) | Added | `main/ldr/providers/index.js` |

## Counts

- Added by this integration: 28 features
- Already present in FlipBook: 13 features
- Not applicable / partial: 3 features

Every path above exists in this checkout. Where a capability is deliberately
narrower than upstream (no email delivery, no SQLCipher, bounded loop instead of
LangGraph), the limitation is stated in [`README.md`](README.md).
