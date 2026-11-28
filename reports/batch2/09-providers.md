# Provider Reuse & Compatibility — `main/research-lab/llm.js` (Batch 2)

Read-only verification. No source edits.

## Verdict

Reuses the existing `main/ai/providers` manager and the shipped Ollama / OpenAI-compatible / OpenCode adapters; adds no provider, key path, network stack, or new paid API dependency. Several behavioral compatibility risks are documented below.

## Reuse evidence

- Sole import is `require('./contracts')` (`llm.js:28`); no `fetch`, Keychain, or provider SDK — matches the header claim (`llm.js:5-8`).
- Wired at `main/research-lab/index.js:66`: `createLabModel({ providers: deps.ai && deps.ai.providers, log })` — the live manager object, not a new one.
- `managerFrom` recognizes the manager by its `resolve` method (`llm.js:388-397`; manager returns `resolve` at `main/ai/providers/index.js:181`).
- `resolveProvider` calls `manager.resolve()` / `manager.resolve(providerId)` (`llm.js:479-482`) — the manager API (`index.js:57`).

## Local-provider support, no new paid dependency

- Manager builds Ollama (`index.js:66-74`), OpenCode CLI/HTTP (`index.js:75-86`), and OpenAI-compatible adapters (`index.js:87-99`); a keyless local OpenAI target is explicitly supported (`index.js:95-98`).
- Only `node:crypto` is used by the local contract (`main/research-lab/contracts.js:16`). No npm/SDK import in `llm.js`; no credential access beyond the reused manager.

## Compatibility risks (file:line)

1. **Adapter cached across settings changes** — `llm.js:459,473-492` caches the adapter for the model's life, contradicting the manager's per-call/next-request contract (`index.js:8-11,107-110`). Switching Ollama→OpenAI-compatible mid-run keeps the old adapter until a new `createLabModel` is built. Medium.
2. **`temperatureOverride` ignored by local adapters** — lab sends `temperatureOverride: 0.1` (`llm.js:505`); Ollama (`ollama.js:33,40`) and OpenCode (`opencode.js:255`) omit that parameter and use their own defaults; only OpenAI honors it (`openai.js:63`). JSON-repair determinism is not uniform. Medium.
3. **`maxTokensOverride` ignored by OpenCode** — lab sends `maxTokensOverride: reserve` (`llm.js:506,597`); OpenCode (`opencode.js:255`) drops it, while Ollama (`ollama.js:40`) and OpenAI (`openai.js:64`) honor it. The cap is enforced only in-app (`llm.js:573-574,615-618`), so a long OpenCode reply can overshoot after the pre-call check. Medium.
4. **Error-code vocabulary mismatch** — `errorWithCode` preserves provider codes verbatim (`llm.js:426-431`), but AI uses snake_case (`not_configured`, `provider_unreachable`; `main/ai/contracts.js:67-70`) while lab `FAILURE` is hyphenated (`no-provider`, `network`; `main/research-lab/contracts.js:170-180`). Callers branching on `FAILURE.*` will not match provider failures. Medium.
5. **Arity-based call-shape detection is brittle** — `live.call.length >= 2` (`llm.js:510-512`) is correct today only because all three `chat` methods are single-destructure declarations (`openai.js:48`, `ollama.js:33`, `opencode.js:255`). Any wrapper or added second parameter silently misroutes arguments. Low.
6. **Sync `available()` vs async resolution** — `configured` is set from a sync `detectManager` probe (`llm.js:460,675`); a Promise-returning getter is rejected (`llm.js:389`) until the first `run()` resolves (`llm.js:492`). Current wiring passes a plain object (`index.js:66`), so unaffected in-app. Low.

Note: OpenCode returns `usage: null` (`opencode.js:216,252`) and Ollama usage can be partial (`ollama.js:76-79`), so token counts for local providers fall back to the lab's estimate (`llm.js:615-617`) rather than provider telemetry.
