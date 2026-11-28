# LDR v2 — interface lock for the gap-closing swarm

Additive only. Nothing existing is removed. Existing `main/ldr/**` modules stay
as they are; new modules live in the paths below.

## Why this round exists

1. **Visibility:** the LDR panel is only registered as a right-drawer tab, which
   requires opening a PDF first. A left-sidebar entry must open LDR directly
   from the library.
2. **Genuine gaps** in the upstream feature list that were not implemented in
   round 1: LangChain/vector-store equivalent, journal quality scoring,
   WebSocket real-time updates, per-user REST databases, Markdown/PDF export,
   searchable research history, learning rate limiter, keyboard shortcuts.

## Shared rules

- CommonJS, Node 20+ built-ins only, no new npm dependencies.
- No Electron/DOM imports in `main/ldr/**`; renderer uses `window.flipbook.ldr`.
- Every public method returns `contracts.ok(value)` / `contracts.fail(err, code)`
  unless a module contract says otherwise. Never throw across IPC.
- All URLs via `contracts.assertPublicUrl`; all query text via
  `contracts.normalizeQuery`; all free text via `contracts.cleanText`.
- Never fabricate a paper, URL, score, reputation value, or progress number.
- Preserve AGENTS.md invariants: Leon Vasari effects, PanelUI, settings, page flip.

## New module contracts

### Vector store — `main/ldr/vector/index.js`
`createVectorStore({ store, embedder, now })` -> `{ upsert(collection, docs), query(collection, text, topK), list(), remove(collection), stats() }`.
A pluggable retriever: `embedder` is injected (`embed(text) -> number[]`); when
absent use a deterministic hashed bag-of-words embedding. Cosine similarity,
in-memory index persisted through the store. `docs` = `[{id,text,metadata}]`.
Results = `[{id,score,text,metadata}]` with real scores only.

### Journal quality — `main/ldr/journal-quality/index.js`
`createJournalQuality({ store, http, config, log })` ->
`{ score(issn|title), batch(records), dashboard(), sources(), refresh() }`.
Deterministic reputation from injected OpenAlex/DOAJ data plus a bundled
predatory/blacklist set; return `{issn,title,score,band,signals:[...],source}`
with `band` in `high|medium|low|unknown`. Never call an API without injected
http; unknown => `unknown` band, never a made-up number.

### WebSocket — `main/ldr/ws/server.js`
`createWsServer({ httpServer, service, token, log })` -> `{ start, stop, status }`.
Minimal RFC 6455 server over `node:http` upgrade (built-in crypto for the
handshake, no `ws` package). Broadcast `ldr:event` payloads to authenticated
clients. Token required. Loopback only.

### Per-user REST — `main/ldr/api/users.js`
`createUserRegistry({ store, cryptoModule })` ->
`{ create(username,password), authenticate(username,password), tokenFor(id), resolve(token), remove(id), list() }`.
scrypt password hashing with per-user salt, random bearer tokens, each user's
data isolated under a namespaced collection key. No password stored in plain.

### Export — `main/ldr/export/index.js`
`createExporter({ service })` -> `{ markdown(runId), pdf(runId), save(runId,format,dir) }`.
Markdown from real run findings; PDF via a minimal built-in PDF writer (no new
deps) or delegate to existing `main/export-pdf.js` when available. Never invent
content.

### Research history — `main/ldr/history/index.js`
`createHistory({ store })` -> `{ add(entry), search(query,opts), list(), get(id), remove(id), stats() }`.
Persist runs/chats/digests as a unified searchable history with real timestamps.

### Learning rate limiter — `main/ldr/ratelimit/adaptive.js`
`createAdaptiveLimiter({ store, log })` ->
`{ waitFor(host), observe(host,status,durationMs), stats(), reset(host) }`.
Learns per-host wait times from observed 429/Retry-After and latency; full
jitter; bounded. A real AIMD-style controller, not a fixed sleep.

### Shortcuts — `renderer/ldr/shortcuts.js`
Browser IIFE registering `Cmd/Ctrl+Shift+1..4` for LDR tabs, `Esc` closes.
Must not steal keys while typing. Expose `window.LDR_SHORTCUTS = { install, uninstall }`.

### Sidebar entry — `renderer/ldr/nav-entry.js`
Browser IIFE adding one left-sidebar button `data-view="ldr"` with icon and
title, wired to open the LDR drawer directly. Must not duplicate on re-run,
must work when the sidebar is not yet mounted (retry on DOMContentLoaded /
MutationObserver), and must not interfere with existing discovery nav entries.

## Exclusive ownership

One file (or one small directory) per agent. Orchestrator owns:
`main/ipc.js`, `preload.js`, `renderer/index.html`, `package.json`,
`main/ldr/service.js`, `main/ldr/ipc.js`, `main/ldr/contracts.js`.

## Verification

`npm run test:ldr` plus targeted `node --check` on every new JS file. Full suite
`npm run test:electron` must not regress beyond the 10 known pre-existing
failures.
