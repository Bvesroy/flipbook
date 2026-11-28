# Report — Batch 5 / feature 44 docs (sticky-notes)

Role: docs. Bound by `docs/batch5/CONTRACT.md` (read in full; report contract at
`CONTRACT.md:212-217`). Exclusive write path: `docs/batch5/sticky-notes/**`. No code
edits, no destructive git operations.

## Files created (exact paths)

- `docs/batch5/sticky-notes/README.md` — 504-line feature manual: scope vs. Phase 2
  notes, feature reference, origin classes + never-overwrite rule, normalized
  anchoring, `b5_note` data dictionary, op reference, keyboard/accessibility,
  migration/rollback, CONTRACT §9-44 acceptance matrix, pending-items section.
- `docs/batch5/sticky-notes/REPORT.md` — this report.

No other flipbook-repo file written: `git status --short -- docs/batch5/sticky-notes`
shows only the owned, untracked directory. Standing memory/handoff files under
`/Users/bves/Developer/Projects/projects/Swarm/` are outside the task repo.

## Ops documented

| Kind | Name | Source |
| --- | --- | --- |
| Feature IPC | `batch5:sticky-notes:list`, `:upsert`, `:remove` | `CONTRACT.md:176` (names only) |
| Transport | `batch5:call`, `batch5:event`; `window.batch5.call/onEvent/ready` | `CONTRACT.md:146-160` |
| Consumed cross-feature | `batch5:workspace-tabs:openAt`, `batch5:cross-links:suggest/:link/:neighbors`, `batch5:ai-assistant:ask`, `batch5:bookmarks:list/:upsert/:navigate` | `CONTRACT.md:170-183` |
| Shared helpers (reuse, never reimplement) | `parsePageRef`, `ok`, `fail`, `asId`, `asString`, `asJson`, `clamp`, `uid`, `now`, `jsonColumn`, `channel` | `main/batch5/contract.js:78-119,121-129`; `CONTRACT.md:108-110` |
| Shared renderer | `window.Batch5Util` (`el`, `esc`, `escapeHtml`, `on`, `off`, `debounce`, `throttle`, `clamp`, `uid`, `deepClone`) | `CONTRACT.md:141-144` |
| Table | `b5_note` | `CONTRACT.md:94` |

Parameter/return shapes for the three feature ops are not pinned by the contract —
only "plain value on success; throw on invalid input; benign failure may use an
envelope" (`CONTRACT.md:105-106`); marked **VERIFY** in the manual (§6).

## Origin guard (never-overwrite)

Documented in `README.md` §3 and §5.6: `origin` ∈ {`private`, `research`, `AI`} with
distinct, always-visible treatments, and "AI never overwrites user text"
(`CONTRACT.md:233-235`; source-grounding label rule `CONTRACT.md:189-199`). Concrete
**MANUAL** enforcement: AI prose lives in `meta.ai.text` (never the user-owned
`body`); `meta.userEdited` gates all later AI writes to `body`/`checklist`/`tags`/
`category`/`flags`; promoting an AI suggestion into user text requires an explicit
user Accept; a violating upsert must be rejected, not silently ignored. Status:
**MANUAL** spec — enforcement not verified by the docs role. Implementation now on
disk shows origin validation (`main/batch5/sticky-notes/model.js:248-250`) and a
`userEdited` flag derived from text-touching writes
(`main/batch5/sticky-notes/model.js:268-291,355`); observed here, not verified.

## Key design decisions

1. **Contract-first honesty.** No batch-5 sticky-notes source existed at authoring
   time, so the manual uses a three-tag vocabulary (CONTRACT / MANUAL / PENDING) and
   marks all 16 §9-44 acceptance rows PENDING (`README.md:466-504`).
2. **Separation from Phase 2.** `b5_note` is a new additive subsystem; it does not
   replace the working `type:'sticky'` sidecar notes
   (`docs/annotations/sticky-notes.md:1-7`). Migration is `CREATE TABLE IF NOT
   EXISTS` only; no pre-existing table may be `ALTER`ed (`CONTRACT.md:83,91-93`).
3. **Defined the missing schema.** The contract requires "TEXT JSON with a
   documented schema" (`CONTRACT.md:99`) but gives no shapes; supplied exact JSON
   for rich text (§5.2), checklist (§5.3), tags (§5.4), typed `passage`/`concept`/
   `book` links (§5.5) and `meta` incl. `userEdited`/`ai` (§5.6) — all labelled
   MANUAL, with defensive legacy reads.
4. **Anchoring reused, not reimplemented.** Every rect writer must call shared
   `parsePageRef` (`main/batch5/contract.js:78-110`); coordinates are 0..1 of the
   *original* PDF page with `w <= 1 - x`, `h <= 1 - y` (`CONTRACT.md:184-187`).
5. **Rollback as inertness.** Rollback = remove the coordinator-owned registration
   lines (`CONTRACT.md:57,64-68`); rows remain but the subsystem is inert, matching
   the repo's additive-subsystem precedent (`docs/ldr/architecture.md:94-99`).

## Tests executed

None by the docs role — no code was written and no application test suite was run
(unit/integration tests belong to `test/batch5/sticky-notes/**` per
`CONTRACT.md:31-36,201-210`). Documentation-only mechanical checks, **not tests**,
verbatim:

```
lines: 504
relative links: 34  resolved: 34  unresolved: 0
```

One real defect was found and fixed during that check: three links used
`../../main/...` (resolving to `docs/main/...`) instead of `../../../main/...`;
corrected with one replace-all edit.

## Limitations / uncertainty

- Op parameter/return shapes are not fixed by the contract (`CONTRACT.md:105-106`)
  — **VERIFY**.
- No contract-defined op for category CRUD or journal conversion; their IPC paths
  are unresolved (`README.md` §2.6, §2.10).
- The MANUAL JSON schema in §5 is a target spec; the landed implementation uses a
  different record shape (e.g. `html`/`text` and `passage` at
  `main/batch5/sticky-notes/model.js:279-295,341-362`). Reconciliation is needed;
  the docs role did not rewrite the manual in this pass.
- Pastel palette ids and origin-class visual tokens are design proposals, not
  contract requirements; keyboard/accessibility bindings are target design, not
  verified renderer behavior.
- The README status legend and §9 matrix reflect authoring time, when implementation
  dirs were absent. Those dirs now exist (`main/batch5/sticky-notes/index.js,model.js`
  plus renderer and test dirs), but this report makes no delivery claim for them;
  acceptance rows stay PENDING pending owner verification.
- JSON blocks in §5 are literal valid JSON but were not parser-validated in this run
  (**VERIFY** if strict validation is required).
