# ADR-003: Local-first processing & integration with prior batches

- Status: Accepted
- Date: 2026-11-26

## Context

The operator requires local-first processing, no cloud dependency by default,
and reuse (not duplication) of Batches 1–3: knowledge graph, universal search,
Research Lab citation network, Batch 3 Formula Explorer, Learn and reading
analytics.

## Decision

- All extraction is local using installed pdf.js/SQLite. OCR, embeddings, vision
  and external metadata resolvers are optional injected adapters, never hard
  imports. Network calls are opt-in, time-limited and cached.
- Reading analytics are local-only; there is no upload code path. Disabling
  analytics is a single setting. Duration is "time spent", never mastery.
- Book DNA emits a generic `{nodes,edges}` graph consumed by the existing graph
  renderer. Passage search mirrors hits into the existing `sx_chunk` universal
  index. Citations emit the Research Lab's `{nodes,edges}` shape. Equations are
  consumed by the Batch 3 Formula Explorer through the same tables. Comparison
  reuses the existing compare-core conventions and can be saved to notebooks.
- One IPC namespace (`bookintel:*`) and one renderer shell (`window.BookIntel`)
  are the only new surfaces; shared files are edited only by the integration
  agent.

## Consequences

- No second search engine, graph or notebook system is introduced.
- Offline use is fully functional; online enrichment only improves confidence.
- Cost: integration points must be kept in sync when prior batches change; the
  contract documents each one.
