# Local Deep Research in FlipBook

This is the FlipBook bridge for the feature set of
[LearningCircuit/local-deep-research](https://github.com/LearningCircuit/local-deep-research)
(LDR). It is additive: it changes no existing research, reading or library
feature. Open the **LDR** drawer panel from the sidebar.

## What it adds

| Capability | Where |
| --- | --- |
| Wikipedia, SearXNG, Brave, Google, Tavily, Wayback, GitHub, Guardian, Wikinews, Elasticsearch | Engines tab |
| Meta search across engines with real agreement counts | Engines tab |
| Quick Summary, Detailed Research, Report Generation, Document Analysis, Adaptive Agent | Research tab |
| Multi-turn Chat Mode with accumulated context | Chat tab |
| News & research subscriptions with scheduled digests | Subscriptions tab |
| Egress scopes (Adaptive / Public / Private / Strict) | Settings tab |
| Ollama, LM Studio, llama.cpp and OpenAI/Anthropic-compatible providers | Settings tab |
| Usage and cost analytics | Analytics tab |
| Local REST API and MCP server (opt-in) | Settings tab |
| Adaptive rate limiting and circuit breakers | internal |

See [`feature-map.md`](feature-map.md) for the full mapping against upstream LDR,
and [`architecture.md`](architecture.md) for the design.

## Using it

1. **Research** is the default tab. Pick a strategy, type a question, choose an
   egress scope and press *Start research*. You do not need a document or a
   model: every strategy works deterministically and labels its output as such.
2. **Chat** keeps context across turns. Messages stream into the panel; there is
   no separate conversation window.
3. **Subscriptions** create topic digests. `daily`, `weekly` and `custom`
   frequencies are supported. Nothing is emailed or delivered externally —
   digests appear in the panel only. `Run due` processes subscriptions whose
   next run time has passed.
4. **Engines** runs a raw search with no LLM cost. Keyed engines need a key in
   Settings → LDR; without one they return an honest empty result.
5. **Analytics** shows measured runs, tokens, latency and source use. A warning
   is shown where metrics are missing; missing data is never guessed.
6. **Settings** holds the egress scope, provider configuration and the API/MCP
   switches. Both servers are **off by default** and bind to loopback only.

## Egress scopes

| Scope | Search sources | Inference |
| --- | --- | --- |
| Adaptive *(default)* | Follows the primary engine: public engines behave like Public only, local documents like Private only | Local when the run is private |
| Public only | Public web and academic engines; private collections excluded | Your configured providers |
| Private only | Local documents only | Local providers only |
| Strict | A single engine, no expansion | Cloud models normally fail |
| Unprotected | Everything — disabled unless `LDR_ALLOW_UNPROTECTED_EGRESS=1` | Anything |

Egress is a best-effort guard rail, not an air gap. All result URLs are
validated and private/loopback destinations are refused on the public path.

## Data and credentials

- LDR state lives in `userData/ldr/*.json`: runs, chats, subscriptions, digests,
  analytics, config and egress. Every write is atomic (temp + fsync + rename).
- API keys stay in the main process. The renderer only sees ids, queries and
  redacted settings; no provider, client or key crosses preload.
- An optional AES-256-GCM application-layer store is available
  (`main/ldr/secure-store.js`). It is not hardware-backed encryption.
- To remove the feature, delete `userData/ldr/`; no library rows are touched.

## REST API and MCP server

Both are opt-in in Settings. The REST API binds to `127.0.0.1`, requires a
bearer token (generated on first start and printed once to the log), and mirrors
LDR's endpoints: `/api/v1/search`, `/quick_summary`, `/detailed_research`,
`/generate_report`, `/analyze_documents`, `/engines`, `/strategies`, `/runs`,
`/analytics`, `/digests`. The MCP server speaks JSON-RPC 2.0 over stdio and is
intended for local use only; it has no network listener.

## Limitations

Stated plainly:

- No model is required. Without one, strategies produce deterministic,
  explicitly labelled summaries; they do not pretend to be model output.
- Key-less engines fail honestly with `[]` and a log line. No key is invented.
- Digests are not background timers. `Run due` processes them when the app is
  open and the panel asks.
- Egress is an in-process rail. It is not a network firewall.
- No scientific relevance percentages are published. The `agreement` field in
  meta search is the count of engines that actually returned the same URL.
- No upstream LDR code, LangGraph, SQLCipher or Python runtime is bundled; the
  features are reimplemented natively in Node.
