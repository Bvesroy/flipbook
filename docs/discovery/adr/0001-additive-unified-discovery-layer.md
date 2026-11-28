# ADR-0001 — Additive unified discovery layer over four existing stacks

- **Status:** Accepted (Cluster 1 design lock, 2026-11-25)
- **Owner:** architecture-designer
- **Related:** `docs/discovery/ARCHITECTURE.md`; INTERFACE.md §§1–9; OWNERSHIP.md:11–17, 95–101
- **Evidence aliases:** `AD:n` = `reports/flipbook-discovery-swarm-1795584574/reports/ARCHITECTURE-AUDIT-DISCOVERY.md:n`; `AP:n` = `.../ARCHITECTURE-AUDIT-PRESERVATION.md:n`

## Context

FlipBook has four coexisting discovery stacks: hub `main/discovery/*` + `renderer/discovery-hub.js` (`discoveryHub:*`), research catalogue `main/research/*` + `renderer/discovery.js` (`discovery:*`), local FTS index `main/search/*` (`search:*`), and LDR bridge `main/ldr/*` (`ldr:*`). They share the connector registry but not IPC, state, or storage (`AD:5–11`). Each owns working surfaces, stores, and tests (`AD:14–16,21–28,45`). Preservation-critical features — 3D shelf, page-flip, PDF reader, existing Canvas graph, settings authority — are enumerated and protected (`AP:5–32`). Precedent: the LDR integration chose a parallel subsystem with one registration line per shared file (`AP:33`).

## Decision

Introduce a **new fifth layer** in two new directories only — `main/discovery-unified/` and `renderer/discovery-v2/` (`INTERFACE.md:6–13`, `OWNERSHIP.md:14,68`). It federates A+B+C+D through adapters that translate each into the canonical `UnifiedDocument` (`INTERFACE.md:1`), exposes the `discovery:*` federation IPC family (`INTERFACE.md:7`), and renders beside — never over — existing views (`INTERFACE.md:8`).

Rules:
1. All four existing stacks remain mounted, callable, and unchanged; no existing file outside orchestrator registration lines is edited (`OWNERSHIP.md:6–9`, `AP:33`).
2. New main modules are pure CommonJS with Node-testable factories (`OWNERSHIP.md:98–100`); dependency direction is downward, with `service/` the only composition root and broadcaster.
3. Renderer v2 computes no scores, no graph edges, no legal decisions (`INTERFACE.md:5–6,9`); it uses existing settings descriptors only (`AP:28`).
4. All IPC returns `{ok,data?,error?,warnings?}` and never throws (`INTERFACE.md:7`); channel names are grepped before registration to avoid duplicate `ipcMain.handle` (`AD:24`, shared knowledge 2026-11-24).
5. No new npm dependencies, no native/heavyweight libraries, no new localStorage or settings store (`OWNERSHIP.md:99`, `AP:28`, `AP:19` for the graph).

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Replace `main/discovery/` with the unified layer | Deletes a 70-method service and 37 `discoveryHub:*` channels (`AD:22,24`), breaks its tests (`AD:45`) and the eight-pane hub (`AP:10`). |
| Merge into `main/research/` | Different store, 46 `discovery:*` channels, catalogue/profile/queue ownership (`AD:8,26`); coupling two release cycles and risking channel collisions makes rollback impossible (`AP:33`). |
| Reimplement in renderer only | Renderer is sandboxed; credentials, network policy, cancellation and ranking belong in main; a general bridge would violate the narrow preload surface (`AD:39–41`, `AP:28`). |
| Rebuild graph rendering with a library | No graph library exists; existing Canvas 2D graph works (`AP:19`); adding a dependency conflicts with `OWNERSHIP.md:99`. |

## Consequences

- Positive: zero schema change to the four stacks; one-line kill switch via the orchestrator's registration; each adapter independently testable; existing regression suites remain valid (`AD:45`).
- Negative: adapter duplication of normalization maps (`AD:32` canonical shape is the reference), and federation results are eventual rather than transactional across stacks.
- Operational: until the orchestrator lands registration lines, all new modules are inert — same state as the LDR modules at writing time (`AP:33`).

## Rollback

Remove the additive registration lines in orchestrator-owned files; the four original stacks continue unchanged. Verify with grep that no other shared-file edits exist (`AP:33`, `OWNERSHIP.md:6–9`).
