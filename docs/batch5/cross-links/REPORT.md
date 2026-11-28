# Report — docs role, Feature 46 (cross-links), Batch 5

## Summary

Docs-role report for Feature 46, written to §8 of `docs/batch5/CONTRACT.md` (v1.0).
Tight scope: this file is the only artifact created. No feature manual was authored
and no code was edited. Every statement below is drawn from files I actually read
this session; nothing was run and nothing is claimed from a running build.

## Files created (exact paths)

- `docs/batch5/cross-links/REPORT.md` — this report. The directory did not exist
  before this write (`ls docs/batch5/cross-links` → "No such file or directory").

No other file created or modified. Write scope was `docs/batch5/cross-links/**`
only (`CONTRACT.md:36`); no destructive git operations.

## Files surveyed (read-only, this session)

- `docs/batch5/CONTRACT.md` — binding authority; §1.1 roles (:35-36), §2 tables
  (:93-95), §4 `Unknown batch5 op` (:160), §5 cross-link ops (:178), §6 grounding
  (:189-199), §8 evidence rule (:212-217), §9.46 acceptance (:240-243).
- `main/batch5/cross-links/index.js` (14 lines) — thin coordinator adapter.
- `main/batch5/cross-links/model.js` (264 lines) — pure lexical similarity model.
- `main/batch5/cross-links/store.js` (320 lines) — dedicated `b5_` persistence.
- `renderer/batch5/cross-links/index.js` (header + confirmation/decision regions)
  — scoped browser IIFE, bridge ops, fail-safe status normalization.
- `main/batch5/core.js` — generic service/store (:17-28, :191-214), cross-link
  aliases (:271-290), IPC registration (:376-393), op registry (:401-415).
- Directory listings: `main/batch5/cross-links/`, `renderer/batch5/cross-links/`,
  `test/batch5/cross-links/` (empty), `docs/batch5/` (no cross-links dir).
- `docs/batch5/drawing-studio/REPORT.md` — sibling format reference only.

## Public API / op names

Contract-guaranteed (`CONTRACT.md:178`): `batch5:cross-links:suggest`,
`batch5:cross-links:link`, `batch5:cross-links:neighbors`.
Registered additionally by core: `batch5:cross-links:graph` (`core.js:408`).
Adapter registers base ops via `core.makeAdapter` (`cross-links/index.js:11-13`,
`core.js:376-393`); unknown ops reject with `Unknown batch5 op` (`CONTRACT.md:160`).
Renderer surface: `window.Batch5['cross-links'] = { name, init(ctx), destroy() }`
(`renderer/.../index.js:6`); it calls `suggest`, `link`, and read-only
`batch5:workspace-tabs:openAt` (`:9-12`, `:27-29`).

## Confirmation model

- No auto-merge: related-passage detection is evidence + user confirmation only
  (`CONTRACT.md:240-243`). Suggestions are produced with `status:'proposed'` and
  `needsConfirmation:true` (`core.js:279-280`).
- Renderer renders every proposed link dashed with "Needs confirmation", never
  solid (`renderer/.../index.js:15-16`, `:503`, `:691-696`). Unknown status
  normalizes to `proposed`, never `confirmed` (`:191-197`); a failing bridge call
  falls back to the existing local status (`:396-403`).
- Only explicit actions change state: Confirm / Reject / Restore-as-proposal
  buttons (`:530-548`) send an explicit `status` decision through `link`
  (`:390-403`); core's `link` default is `confirmed` only when no status is
  supplied (`core.js:282`). Store records `status`, `confirmed_at`,
  `confirmed_by`, `reject_reason` (`store.js:40-54`).

## Evidence policy

- Score is `0.7*cosine(TF) + 0.3*Jaccard(term sets)` over stopword-filtered tokens
  (`model.js:185-221`, `:212`); deterministic and hand-recomputable (`:1-17`).
- Evidence is literal slices of both inputs plus offsets and weights, so a claim
  can be checked against the source text (`model.js:163-183`, `:197-210`).
- Evidence gate requires BOTH `score >= threshold` (default `0.2`) AND distinct
  matched terms `>= minEvidence` (default `2`); failures are `score-below-threshold`
  / `insufficient-evidence` (`model.js:39-49`, `:223-242`). Optional `ctx.ai`
  embedding scores (`cosineVectors`, `:137-156`) can never bypass this lexical
  gate (`:14-16`).
- Renderer surfaces matched terms as "Matching terms", marks candidates
  "suggestive, not confirmed", and shows an explicit empty-evidence message
  (`renderer/.../index.js:503-525`). Any AI-produced text stays under §6
  citation/inference rules (`CONTRACT.md:189-199`).

## Tests executed / verbatim results

None. This is a documentation-only role; docs owns no test path
(`CONTRACT.md:35`). `test/batch5/cross-links/` was observed empty. No `node --test`,
build, or app run was performed — no result is claimed.

## Limitations / uncertainty

- No feature manual, data dictionary, or acceptance matrix was authored here —
  only this report was in scope.
- All findings are source-read, not runtime-verified. `cross-links.css` was not
  inspected beyond confirming its presence.
- Coordination item: `cross-links/index.js:11-13` delegates entirely to
  `core.js`, whose `createService` uses the generic JSON store (`core.js:191-214`,
  table `b5_link` at `:23`). I found no call site in that adapter path to the
  dedicated `model.js` gate or the richer `store.js` schema (`store.js:18-59`);
  core's `suggest` uses a simpler `overlap()` scorer with a `0.34` floor
  (`core.js:272-280`). Whether the two paths are intended to converge is for the
  core agent to confirm — I do not assert a defect.
- `neighbors`/`graph` are registered (`core.js:408`) but not called by this
  renderer; graph rendering uses local in-memory state (`renderer/.../index.js:614`).

## Follow-ups (owners)

- **core (feature 46)**: confirm the adapter-vs-`model.js`/`store.js` wiring and
  the `suggest` scorer/threshold; confirm `neighbors`/`graph` payload shapes.
- **test (feature 46)**: execute happy path, invalid input, idempotency, and
  preservation assertions per `CONTRACT.md:207-210` on a temp DB; no results exist
  yet.
- **docs (later, if asked)**: author the feature manual from the settled core
  contract, then replace every source-derived claim here with runtime evidence.
