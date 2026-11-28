# Batch 2 / 13 — Gaps & Citation-Network Audit

Scope (read-only): `main/research-lab/gaps.js`, `main/research-lab/citation-network.js`, cross-checked against `contracts.js`, `store.js`, `index.js`. No source edits.

## 1. Gap class disclosure — PASS
- Three classes `acknowledged | inferred | speculative` (`contracts.js:114-118`, "distinction is mandatory in the UI"); each gap carries `kind` (`gaps.js:791,830,868,906,950`) and the group object is keyed by class (`gaps.js:749-753`).
- Disclosure travels with every result: top-level `disclosure` + `caveat` (`gaps.js:1074-1075`), strings at `87-96`; digest reprints disclosure first and per-class counts with "None detected." (`1135-1148`).
- Provenance is enforced centrally: any non-speculative gap without a valid cited id is demoted to `speculative` + `unverified:true` (`980-996`). `broadEnoughForAbsenceClaim` needs 3+ sources / 20+ items / 5+ years (`1003,1044`); module never claims "never" (`4-32`). No false-absence disclosure defect found.
- Minor: `modeOf()` (`177-181`) is dead code (only definition, no call sites) — harmless.

## 2. Citation vs similarity separation — PARTIAL
- `kind` string is the sole separator: real edges `cites` (`citation-network.js:255-268`) vs `semantic-similarity` (`277-280`), declared in header (`4-8`). Direction comes from record fields, never text (`249`), and similarity is weighted/`sourceApi:'local'` (`279`).
- Defect — all edges share one `edges` array (`288`) with no separate citation/similarity collections, so separation depends entirely on consumers honoring `kind`.
- Defect — `neighborhood()` sets `expandable: edges.length > 0` (`314-322`) over the *mixed* edge set: a node with only `semantic-similarity` edges is reported "expandable", implying citation neighbours that do not exist.
- Defect — library-graph edges may keep kind `cited-by` (`228-235`) while API edges are normalized to `cites` (`255-268`): two citation vocabularies coexist, so filtering on `kind==='cites'` silently drops library cited-by edges. All edges also carry `evidenceId:null` (`234,257,262,267`), so kind/sourceApi is the only provenance signal.

## 3. Cache TTL — FAIL (cache read is unreachable)
- `CACHE_TTL_MS` = 7 days (`21`), exposed via `status()` (`357`); hit check at `142` guards on `hit.payload`.
- But `getCitation()` returns a flat `{ ...payloadJson, fetchedAt }` with **no `.payload`** (`store.js:452-455`), and the store wired in is that same lab store (`index.js:37,53,89`). So `hit.payload` is always undefined (`142`) — the cache never hits, TTL is never applied, and every expansion re-queries all sources. Writes still occur (`148`). Fix: read `hit.records` (or reshape the store return to `{payload}`).
- Secondary: failures are intentionally not cached (`150-161`), good; but with no working read, "cached neighbourhood" performance claims are untrue.

## 4. Incomplete graph flagging — PASS
- `incomplete: errors.length > 0` on build (`290`); no-identifier path returns `incomplete:true` + error (`188-194`); library-graph failure adds an error (`238-240`).
- `neighborhood()` propagates stored `incomplete` (`323`) and returns `incomplete:true` when no graph is found (`311-312`). `timeline()` propagates it too (`343`).
- Minor: `timeline()` returns `incomplete:false` when no payload/nodes exist (`331`) — reports "complete" while empty.

## Verdict
Disclosure and incomplete-flag logic are sound. Two actionable defects: dead citation cache (TTL never applied) and citation/similarity separation resting on an unenforced `kind` string that leaks into `expandable`. Owners: backend-specialist/quality-gate.
