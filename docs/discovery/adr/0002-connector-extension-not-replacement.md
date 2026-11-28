# ADR-0002 — Extend connectors with new files and additive adapters; never replace the registry

- **Status:** Accepted (Cluster 1 design lock, 2026-11-25)
- **Owner:** architecture-designer
- **Related:** `docs/discovery/ARCHITECTURE.md` §§4, 9–10; INTERFACE.md §§2, 9; OWNERSHIP.md:11–13, 33, 99
- **Evidence aliases:** `AD:n` = `reports/flipbook-discovery-swarm-1795584574/reports/ARCHITECTURE-AUDIT-DISCOVERY.md:n`; `AP:n` = `.../ARCHITECTURE-AUDIT-PRESERVATION.md:n`

## Context

The research connector registry at `main/research/sources/index.js:115` has 26 connectors; its `run(capability, ctx, params, {only, limit, concurrency})` returns `{records, requested, results, failed}` and uses `pool`/`hydrate` (`AD:25`). There are 28 source files (`AD:15`), a shared connector contract with declared capabilities and failure vocabulary (`AD:25`), 15 s HTTP with two jittered retries (`AD:36`), and a cache with 10 min–7 d TTL plus negative cache (`AD:36`). The hub separately hard-codes its book sources (`AD:23`); LDR owns 15 engine descriptors with its own retry, robots cache and breaker (`AD:17,36`). The interface lock permits new source files in `main/research/sources/` but forbids editing `index.js` (`INTERFACE.md:11–13`).

## Decision

1. New sources are **new files** (e.g. `googlebooks.js`, `wikisource.js`) implementing the locked connector contract (`INTERFACE.md:2`): `id`, `name`, `category`, `capabilities`, `requiresAuth`, `authEnv`, `rateLimit`, `timeoutMs`, `enabledByDefault`, `availabilityNote`, `search`, `health`, `normalize`. They honour `signal`, throw `ConnectorError` with a code, never fabricate results, and report `availability` honestly (`INTERFACE.md:2`).
2. Registration is an **additive adapter** in `main/discovery-unified/connectors/` (`OWNERSHIP.md:33`) that calls the existing registry `run` (`AD:25`) and folds extra sources into the same fan-out alongside adapter A (hub, `AD:23`), C (local FTS, `AD:16`) and D (LDR engines, `AD:17`). `main/research/sources/index.js` is **not edited** (`INTERFACE.md:13`).
3. Existing capability honesty is preserved: unsupported verbs are declared unsupported, never returned as empty results (`main/research/sources/common.js:1–35`, read locally; `AD:25`). LDR descriptors stay in `main/ldr/engines/` (`AD:17`).
4. `canonical` mapping uses the existing normalizer's identifier shape (`AD:32`) and preserves `raw` untouched (`INTERFACE.md:1`). Legal gating follows `INTERFACE.md:9`; availability is derived, not stored (`AP:34`).

## Alternatives rejected

| Alternative | Why rejected |
|---|---|
| Edit `main/research/sources/index.js` to add sources | Explicitly forbidden by the interface lock (`INTERFACE.md:11–13`) and makes rollback touch a live research feature (`AD:26`). |
| Fork the whole registry into `discovery-unified` | Duplicates 26 connectors, the 28-file contract, pool/hydrate and retry logic (`AD:15,25,36`) with no new capability. |
| Convert hub hard-coded book sources into new connector files | Replaces working hub behaviour (`AD:23`) and breaks the hub regression baseline (`AD:45`); add an adapter instead. |
| Route LDR engines through the research registry | Different engines, store and egress policy (`AD:17`, `AP:33`); would collapse two independent failure domains. |

## Consequences

- New sources are opt-in and independently disableable; the original registry, hub, local index, and LDR remain byte-identical.
- Failure of any one adapter is reported as `status:'unavailable'|'failed'` and `done.partial=true` (`INTERFACE.md:3`), never as zero results.
- A source that cannot prove legal access exposes only `previewUrl`/`sourceUrl` (`INTERFACE.md:1,9`); see `docs/discovery/ARCHITECTURE.md` §10 for unverified licensing.
- Follow-up owners: api-integrator (`OWNERSHIP.md:33`) for adapters; dependency-manager / open-source-scout (`OWNERSHIP.md:56–57`) for licence and ToS verification before any source is enabled by default.
