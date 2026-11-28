# Batch 2 — source-registry reuse & non-fabrication audit (12-sources)

Scope: `main/research-lab/retrieval.js` and `main/research-lab/citation-network.js`. The same-named files `main/discovery-unified/graph/retrieval.js` and `renderer/discovery-v2/visualizations/modes/citation-network.js` belong to other features and do not touch `main/research/sources/*`.

## Verdict
PASS on the core claim. Both modules are pure adapters: no HTTP client and no `require()` of any `main/research/sources/*` connector. Every record and edge originates from an injected service backed by the existing registry. No fabricated records or `cites` edges found.

## Reuse evidence
- Wiring: `main/ipc.js:1567` injects `research: discovery`; `main/ipc.js:733` builds it via `createResearchService` → `createSourceRegistry` (`main/research/service.js:32,149`) → 27 connectors in `main/research/sources/index.js:115-144`; the registry is exposed at `main/research/service.js:1461`.
- `retrieval.js:18` requires only `./contracts`; `retrieval.js:192-255` `searchExternal` delegates to `research.search` → `main/research/service.js:1150-1189` `registry.run('search')`. `retrieval.js:340-370` `sourceStatus` uses `research.sources.capabilities/list`.
- `citation-network.js:16-19` requires only `./contracts`; `citation-network.js:99-112` resolves `research._internals.registry` (or `research.sources.list()`), and `:115-134` dispatches only through `reg.run()` / `source[capability]`. No local fetch.
- Hardcoded IDs at `citation-network.js:197-202` are names/capabilities only; all four exist in the registry (`sources/openalex.js:81`, `sources/semanticscholar.js:59`, `sources/opencitations.js:54`, `sources/europepmc.js:39`). No connector logic is duplicated.

## Non-fabrication evidence
- Failed or unavailable sources become `errors`, never generated records: `retrieval.js:134-135,183-187,210-217`; `citation-network.js:117,126-128,150-161`.
- Passage text is taken only from returned hit text; enrichment requires page text to contain the hit's first 40 chars (`retrieval.js:152-166`); an unindexed document returns `null`, not empty content (`:291-292`).
- Citation direction is read from record fields (`citation-network.js:249-269`); library-graph edges are filtered to `cites`/`cited-by` (`:228`).
- Textual similarity is labelled `kind:'semantic-similarity'`, `sourceApi:'local'` and never emitted as `cites` (`citation-network.js:272-282`).

## Risks
1. MED `citation-network.js:197-202` — source IDs/capabilities duplicated from the registry; a rename or capability change silently drops edges (sparsity, not fabrication). Prefer `registry.sourcesByCapability`.
2. MED `citation-network.js:120` — `reg.run` passes `{}` as ctx, so `select()`/`isEnabled()` (`sources/index.js:173-195`) see no settings or secrets; keyed sources may be excluded.
3. MED `citation-network.js:259-269` — relation-based edges derive endpoints from `seedKey` and raw `citing`/`cited` strings with no identifier validation; nonstandard relation vocabulary loses edges and unnormalised endpoints can split nodes.
4. LOW `citation-network.js:103-110` — fallback `research.sources.list()` yields descriptors without `references`/`citations`, so `callSource` throws `unsupported` (`:126-128`): honest empty+errors, but the network is silently unavailable without `_internals.registry`.
5. LOW placeholder IDs/labels may be mistaken for real identifiers downstream: `retrieval.js:167,231,325,357-358`; `citation-network.js:62`.
6. LOW dead import `safeJson` at `retrieval.js:18` (unused).

No source files were modified.
