# Budget Audit — Flipbook Batch 2 (research-lab)

Scope: `main/research-lab/contracts.js`, `main/research-lab/llm.js`, callers. Read-only.

## CEILINGS / DEFAULTS (frozen)

| key | CEILINGS (contracts.js:145-155) | DEFAULTS (contracts.js:157-168) |
|---|---|---|
| agents | 12 | 6 |
| concurrency | 6 | 4 |
| evidence | 400 | 120 |
| externalResults | 120 | 60 |
| passages | 200 | 80 |
| llmCalls | 40 | 20 |
| tokens | 160000 | 80000 |
| timeMs | 900000 | 420000 |
| reportChars | 120000 | — |
| minEvidence | — | 1 |

Comment at contracts.js:144 states callers may lower, never raise, ceilings.

## Metering in llm.js

- `createLabModel` (llm.js:445) clamps tokens to [DEFAULTS.tokens, CEILINGS.tokens] and calls to [DEFAULTS.llmCalls, CEILINGS.llmCalls] (llm.js:452-453); `setBudget` re-clamps to same ceilings (llm.js:688-692).
- Calls/tokens refused pre-call: `stats.calls+1 > caps.calls` (llm.js:573, 593), `stats.tokens+reserve > caps.tokens` (llm.js:574) → `FAILURE.BUDGET` (llm.js:523-529).
- Spend recorded post-call: `stats.calls += 1` (llm.js:612), `stats.tokens += tokens` (llm.js:618); exposed via `status()`/`stats()` (llm.js:678-687). FIFO semaphore caps concurrency (llm.js:221-266, 455-457).
- **Time is not metered in llm.js.** It is a run-level `setTimeout` in `orchestrator.js:1407-1417`, clamped to 10000..CEILINGS.timeMs, which aborts the controller; `signal` is threaded into the provider call (llm.js:501-512, 597).

## No paid API required — verified

- No provider → deterministic, prompt-derived, schema-shaped offline output (llm.js:21-25, 531-547, 562-566); orchestrator records `offline` (orchestrator.js:566, 579).
- Default active provider is local Ollama with `needsKey:false` (ai/config.js:20-39); opencode also keyless (ai/config.js:50-59). Key required only when `needsKey` (ai/providers/index.js:41-51); OpenAI-compatible is opt-in (ai/config.js:40-49).
- `llm.js` adds no provider/key/network stack (llm.js:4-8); it adapts the existing manager (llm.js:377-397).

## Gaps

1. **Token cap can overshoot.** Pre-call check uses estimated `reserve` (llm.js:570-574) but post-call adds provider-reported `tokens` (llm.js:615-618) with no re-check; if usage > reserve, `stats.tokens` exceeds `caps.tokens`.
2. **Repair call skips token check.** Second attempt re-checks calls only (llm.js:592-593); llm.js:646-656 can spend tokens past the cap.
3. **No per-run token/call budget path.** `index.js:66` constructs the model without `budget`; `orchestrator.js:1451-1457` and `1535-1541` carry no tokens/calls fields. Caps stay at DEFAULTS (20/80000).
4. **`setBudget` has no caller** in `main/research-lab` (only definition at llm.js:688-692); documented lowering of caps is unreachable in this package.
5. **Time cap is model-invisible.** llm.js has no per-call deadline; a provider that ignores `signal` can exceed the run budget until the run-level abort fires (orchestrator.js:1413).
6. **Invalid budget inputs reset to defaults, not rejected.** `clampPositive` (llm.js:39-43) maps 0/negative/NaN to DEFAULTS at llm.js:452-453 — a caller asking for zero spend gets 20 calls / 80000 tokens.
