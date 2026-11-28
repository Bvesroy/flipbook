# ADR-0003 — Evidence-backed federation graph with lazy expansion

- **Status:** Accepted (Cluster 1 design lock, 2026-11-25)
- **Owner:** architecture-designer
- **Related:** `docs/discovery/ARCHITECTURE.md` §§5, 8, 11; INTERFACE.md §§6, 7; OWNERSHIP.md:62–63
- **Evidence aliases:** `AD:n` = `reports/flipbook-discovery-swarm-1795584574/reports/ARCHITECTURE-AUDIT-DISCOVERY.md:n`; `AP:n` = `.../ARCHITECTURE-AUDIT-PRESERVATION.md:n`

## Context

FlipBook already has a knowledge graph: `main/graph/{build,constants,db,index,runtime,schema,ipc}.js` with tables `graph_nodes`, `graph_edges`, `graph_layout`, `graph_state`, `graph_builds`; 11 node kinds and 13 edge kinds (directed/inferred); 16 IPC channels; a custom Canvas 2D renderer in `renderer/graph/{model,layout,canvas,view}.js` with globals `window.KnowledgeGraph` / `window.FlipbookGraph` (`AP:19`). A separate evolution graph exposes `window.KnowledgeEvolutionGraph` (`AP:19`). The research catalogue also exposes `graph.*` and citation data (`AD:15,26`). There is no graph library and no dedicated `graph-*.test.js` (`AP:19`). The interface lock defines new node/edge shapes and a hard invariant: every edge must be backed by metadata in `UnifiedDocument.raw` or extracted text evidence; no fabricated edges (`INTERFACE.md:6`).

## Decision

1. Build a **separate federation graph** in new `main/discovery-unified/store/` tables (`OWNERSHIP.md:62–63`). Existing `graph_*` tables are vocabulary references only and are never written; existing globals are never shadowed (`AP:19`).
2. Node `{id,kind,label,source,evidence,props}` and edge `{id,source,target,type,weight,evidence}` follow `INTERFACE.md:6` exactly; types restricted to `cites|related|authored|published_at|part_of|same_as|derived_from`.
3. Evidence rule: each candidate edge must resolve to a field path in `UnifiedDocument.raw` (`INTERFACE.md:1` `identifiers`, `references`, `relations`) or to a bounded text span from extracted content. Candidates without a resolvable locator are **rejected**, not assigned a low weight. `weight` is derived from declared relation type and evidence count, never invented; the renderer displays the evidence string on demand.
4. `discovery:graph-build`, `discovery:graph-expand`, `discovery:graph-filter` (`INTERFACE.md:7`) implement lazy growth: build candidates for the current result set only; expand one neighbourhood per request under `perf/` budgets (`OWNERSHIP.md:41`); renderer v2 never materializes a whole catalogue.
5. Rendering reuses the in-repo Canvas 2D idiom (`AP:19`) inside the `graph`/`hybrid` synchronized views (`INTERFACE.md:8`), with no new library (`OWNERSHIP.md:99`) and no outer click interceptor over page-turn (`AP:13`).
6. All handlers honour `{ok,data?,error?,warnings?}` and never throw (`INTERFACE.md:7`).

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Write into `main/graph` tables | Would mutate a live feature's DB and IPC surface (`AP:19`), breaking rollback and ownership (`OWNERSHIP.md:8`). |
| Allow inferred edges without evidence | Contradicts `INTERFACE.md:6`; would turn a missing citation into a fabricated claim. |
| Eagerly build a whole-catalogue graph | No budget bound and conflicts with virtualization/lazy expansion plan (`ARCHITECTURE.md` §11). |
| Add a graph visualization dependency | No graph library in repo; Canvas 2D already works (`AP:19`); no new deps rule (`OWNERSHIP.md:99`). |

## Consequences

- Evidence is inspectable per edge; unverified relations are absent rather than hidden.
- Federation graphs are eventually consistent with source metadata; `raw` is preserved (`INTERFACE.md:1`) so evidence locators survive re-indexing.
- Follow-up owners: database-expert (`OWNERSHIP.md:62`) for store tables, frontend-specialist (`OWNERSHIP.md:68`) for Canvas views, test-engineer (`OWNERSHIP.md:49`) for regression coverage of the two protected graph globals.
