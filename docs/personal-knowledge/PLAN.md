# Batch 6 — Master Execution Plan (Swarm / 48 Agents)

Objective: Features 51–60 + master dashboard, additive on Batches 1–5, zero
duplication of graph / vector / RAG / annotation / document infrastructure.

Repository: `/Users/bves/Developer/Projects/flipbook`
Baseline HEAD: `940b9a158d18111ece976c2039556f26c737ab65`
Baseline suite: 1884 tests — 1846 pass, 5 fail (pre-existing `integration-seams`
failures), 33 skipped.

## §1 Audit phase — 4 parallel `explore` agents (launched)

| # | Agent | Domain |
|---|---|---|
| A1 | explore | `main/knowledge`, `main/graph`, `main/kintel` |
| A2 | explore | `main/research-lab`, `main/ai`, `main/intelligence` |
| A3 | explore | renderer wiring (`index.html`, `app.js`, nav, knowledge/graph UI) |
| A4 | explore | tests, `main/store.js`, IPC/preload conventions |

## §2 Stage 1 — Interface & schema lock — 6 agents

| # | Agent | Exclusive write paths | Deliverable |
|---|---|---|---|
| 1 | type-system-architect | `main/pk/contracts.js` | Constants, enums, pure helpers per CONTRACT.md §1 |
| 2 | tool-schema-designer | `main/pk/validation.js` | Input validation/sanitisation helpers, no I/O |
| 3 | database-expert | `main/pk/schema.js` | Additive `ensurePkSchema(db)`, DDL per §2 |
| 4 | backend-specialist | `main/pk/store.js` | `createPkStore({db})` per §3 |
| 5 | architecture-designer | `docs/personal-knowledge/ARCHITECTURE.md`, `docs/personal-knowledge/adr/*.md` | Topology, reuse map, ADRs |
| 6 | api-designer | `docs/personal-knowledge/IPC-CONTRACT.md` | Full channel table, request/response shapes |

Orchestrator-owned meanwhile: `docs/personal-knowledge/CONTRACT.md`, `PLAN.md`.

## §3 Stage 2 — Parallel implementation burst — 24 agents

### Engines (14)

| # | Agent | Exclusive file | Feature |
|---|---|---|---|
| 7 | algorithm-specialist | `main/pk/engine/graph.js` | 51 knowledge graph |
| 8 | data-analyst | `main/pk/engine/profile.js` | 52 knowledge profile |
| 9 | agentic-workflow-architect | `main/pk/engine/ideas.js` | 53 idea incubator |
| 10 | context-optimizer | `main/pk/engine/timeline.js` | 54 evolution timeline |
| 11 | ml-ai-researcher | `main/pk/engine/assistant.js` | 55 AI assistant |
| 12 | prompt-engineer | `main/pk/prompts.js` | 55/60 grounded prompts |
| 13 | async-concurrency-specialist | `main/pk/engine/recall.js` | 56 recall & memory |
| 14 | api-integrator | `main/pk/engine/projects.js` | 57 research projects |
| 15 | security-hardener | `main/pk/engine/evidence.js` | 58 evidence & confidence |
| 16 | evals-engineer | `main/pk/engine/gaps.js` | 59 knowledge gaps |
| 17 | researcher | `main/pk/engine/connections.js` | 60 cross-disciplinary |
| 18 | backend-specialist | `main/pk/engine/dashboard.js` | master dashboard aggregation |
| 19 | general | `main/pk/engine/privacy.js` | privacy / local-first controls |
| 20 | error-recovery-specialist | `main/pk/engine/background.js` | background jobs, graceful degradation |

### Renderer (10)

| # | Agent | Exclusive files |
|---|---|---|
| 21 | frontend-specialist | `renderer/pk/pk-core.js`, `renderer/pk/pk.css` |
| 22 | frontend-specialist | `renderer/pk/dashboard.js` |
| 23 | frontend-specialist | `renderer/pk/graph-view.js` |
| 24 | frontend-specialist | `renderer/pk/profile-view.js`, `renderer/pk/ideas-view.js` |
| 25 | frontend-specialist | `renderer/pk/timeline-view.js`, `renderer/pk/recall-view.js` |
| 26 | frontend-specialist | `renderer/pk/assistant-view.js` |
| 27 | frontend-specialist | `renderer/pk/projects-view.js`, `renderer/pk/evidence-view.js` |
| 28 | frontend-specialist | `renderer/pk/gaps-view.js`, `renderer/pk/connections-view.js` |
| 29 | accessibility-expert | `renderer/pk/a11y.js`, `reports/a11y/pk-audit.md` |
| 30 | localization-expert | `renderer/pk/i18n.js`, `locales/pk-en.json` |

### Cross-cutting (4)

| # | Agent | Exclusive files |
|---|---|---|
| 31 | observability-engineer | `main/pk/engine/telemetry.js`, `reports/pk-telemetry.md` |
| 32 | performance-optimizer | `benchmarks/pk/graph-bench.js`, `benchmarks/pk/README.md` |
| 33 | cost-optimizer | `main/pk/costs.js` |
| 34 | migration-specialist | `main/pk/migrations.js`, `docs/personal-knowledge/MIGRATIONS.md` |

## §4 Stage 3 — Verification, review & docs — 8 agents

| # | Agent | Exclusive files |
|---|---|---|
| 35 | test-generator | `test/pk-contracts.test.js`, `test/pk-schema.test.js`, `test/pk-store.test.js` |
| 36 | test-engineer | `test/pk-integration.test.js`, `test/pk-service.test.js` |
| 37 | fuzz-tester | `test/pk-fuzz.test.js`, `test/pk-property.test.js` |
| 38 | bug-hunter | `test/pk-edge.test.js`, `reports/pk-bughunt.md` |
| 39 | quality-gate | `reports/pk-quality-gate.md`, `metrics/pk/*.json` |
| 40 | code-reviewer | `reports/pk-code-review.md` |
| 41 | docs-writer | `docs/personal-knowledge/USER-GUIDE.md`, `docs/personal-knowledge/FEATURES.md` |
| 42 | orchestrator | `reports/orchestration/pk-final.md`, SHA-256 manifest |

Plus two bookkeeping agents: `memory-curator` (SWARM_ROOT shared knowledge) and
`triage` (`reports/triage/pk-triage.md`) = **44 implementation agents + 4 audit
explorers = 48 total**.

## §5 Orchestrator-only integration files

`main/ipc.js`, `main.js`, `preload.js`, `package.json`, `renderer/index.html`,
`renderer/app.js`, `renderer/nav/*`, `test/integration-seams.test.js`,
`tools/integration-audit.js`.

No other agent may write these. The orchestrator performs a single serial
integration after Stage 2, then Stage 3 verifies it.

## §6 Collision prevention

- Disjoint path whitelists above; no two agents share a file.
- All agents read `docs/personal-knowledge/CONTRACT.md` as the interface lock.
- Engines receive one shared `ctx`; none constructs its own store or DB handle.
- Renderer view modules use one shared `pk-core.js` and the `window.flipbook.pk`
  bridge; none opens its own IPC channel.
- Shared wiring is serialised through the orchestrator, so no git merge is
  required and no uncommitted prior-batch work is disturbed.

## §7 Acceptance gates

1. All ten features implemented against existing services.
2. Dashboard live across ten tiles with source navigation.
3. Data persists; additive `pk.schema` marker; no destructive migration.
4. Every relationship has provenance; inferred ≠ verified.
5. Assistant answers carry source references; no fabrication.
6. No duplicate graph / DB / RAG / annotation / document table.
7. Batches 1–5 intact; page-turn + Leon Vasari + PanelUI checksums unchanged.
8. Full suite: no new failures versus the 1846/5/33 baseline.
9. Integration audit: no new blockers introduced by `pk_*` files.
10. Documentation updated.
