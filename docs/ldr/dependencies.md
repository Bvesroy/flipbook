# LDR integration — dependency and licence audit

## Verdict

**PASS.** The LDR bridge adds zero npm dependencies. `package.json` and
`package-lock.json` are untouched except for the two new `test:ldr` scripts.
Every runtime `require()` in `main/ldr/**` resolves to a Node built-in or a
relative module inside the LDR tree. `renderer/ldr/**` imports nothing and
reaches privileged code only through `window.flipbook.ldr`.

## Built-ins used

| Built-in | Example |
| --- | --- |
| `node:crypto` | `main/ldr/contracts.js`, `secure-store.js`, `store.js`, `api/server.js` |
| `node:fs` / `node:path` | `main/ldr/store.js` |
| `node:os` | `main/ldr/service.js` |
| `node:http` | `main/ldr/api/server.js` |

## Controlled dynamic requires

- `engines/index.js` — `` require(`./${id}.js`) `` guarded by `contracts.ENGINES`.
- `strategies/index.js` — `` require(`./${id}.js`) `` guarded by `contracts.STRATEGIES`.
- `service.js` `tryRequire()` — all call sites pass internal literal paths.
- `service.js` — `require('../../package.json')` for the version string only.
- `mcp/server.js` — `import('stream')` in a JSDoc comment, not runtime.

No IPC, config or API-supplied value is ever interpolated into a require path.

## Native reimplementations (no upstream code vendored)

| LDR upstream | Native replacement |
| --- | --- |
| SQLCipher | `main/ldr/secure-store.js` — AES-256-GCM + scrypt; application-layer, not a hardware boundary |
| LangGraph | `strategies/adaptive-agent.js` + `prompts/index.js` |
| LangChain retrievers | `engines/local-docs.js` over an injected library accessor |
| LLM SDKs | `providers/index.js` — five fetch wire adapters + labelled deterministic fallback |
| requests/httpx | `http.js` — guarded fetch, manual redirects, RFC 9309 robots subset, full-jitter retries |
| FastAPI / MCP SDK | `api/server.js` (`node:http`) and `mcp/server.js` (JSON-RPC over stdio) |
| SQLite store | `store.js` — atomic JSON collections, 5 MiB cap |

## Third-party data sources

Queried, never vendored: Wikipedia and Wikinews (Wikimedia CC BY-SA 4.0 + Terms
of Use; descriptive User-Agent sent), The Guardian (proprietary Open Platform
terms — "Source: theguardian.com" attribution required), GitHub REST (API ToS;
each repo's own licence governs its contents), Brave Search and SearXNG (API /
instance terms; no stealth or robots evasion), Wayback Machine (archive.org
terms; stored only as a pointer URL), and user-configured LLM endpoints.

OpenAlex, DOAJ, arXiv, PubMed and Crossref are **not** called by the LDR tree;
those belong to the pre-existing PDF Finder and are already attributed in
`NOTICE`.

## Supply-chain checklist

1. No new dependency without owner approval and a reason a built-in cannot serve.
2. Pin versions; never use `latest`, `*` or a git/URL specifier.
3. Commit the regenerated lockfile in the same change; do not hand-edit it.
4. Review install scripts; `package.json` `allowScripts` currently lists only
   `electron@31.7.7`.
5. Keep the allowlists ahead of every dynamic require.
6. Keys stay in config/main process, are redacted from logs, configGet, status
   and health envelopes, and never cross preload.
7. Renderer stays dependency-free; no CDN scripts.
8. Re-run this audit on every LDR-related change.

Licence references: https://spdx.org/licenses/ ·
https://creativecommons.org/licenses/by-sa/4.0/ ·
https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use ·
https://www.rfc-editor.org/rfc/rfc9309
