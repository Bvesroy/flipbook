# Report — Feature 48 bookmarks docs role

**Scope:** docs-only, exclusive write path `docs/batch5/bookmarks/**`
([`CONTRACT.md:36,49`](../CONTRACT.md)). No source file was edited; no destructive
git operation was run. Written against binding contract v1.0 with feature-48
code absent at authoring time, so all implementation-facing content is marked
CONTRACT / PRESENT / MANUAL / PENDING / VERIFY (legend at
[`README.md:10-18`](README.md)).

## Files created (exact paths)

- `docs/batch5/bookmarks/README.md` — 587-line feature manual: scope &
  legacy coexistence (§1), every capability (§2), organization schemes (§3),
  cross-document navigation + normalized anchors (§4), data dictionary (§5),
  op reference (§6), a11y/shortcuts (§7), migration/rollback (§8), §9 acceptance
  matrix, pending items, source appendix.
- `docs/batch5/bookmarks/DATA-DICTIONARY.md` — 289-line proposed schema for
  `b5_bookmark` + `b5_bookmark_folder`, JSON shapes (`anchor`, `target`, `tags`,
  `visits_json`), assembled row examples, legacy mapping, core-agent checklist.
- `docs/batch5/bookmarks/REPORT.md` — this file.

## Public API / op names

- Contract-guaranteed ops (names fixed, shapes VERIFY):
  `batch5:bookmarks:list`, `:upsert`, `:navigate`
  ([`CONTRACT.md:180`](../CONTRACT.md); [`README.md:408-420`](README.md)).
- Proposed, PENDING/VERIFY — reject `Unknown batch5 op` until core registers:
  `:remove`, `:folders`, `:folderUpsert`, `:folderRemove`, `:setTags`, `:search`,
  `:recent`, `:history`, `:restore` ([`README.md:422-436`](README.md)).
- Cross-feature ops consumed: `batch5:workspace-tabs:openAt`,
  `batch5:split-view:state` / `:setLayout`, `batch5:cross-links:neighbors`,
  `batch5:reading-trails:upsert` ([`README.md:438-452`](README.md)).
- Module shape: `main/batch5/bookmarks/index.js` exports `name`, `version`,
  `migrate(db)`, `createService(ctx)`, `registerIpc` ([`CONTRACT.md:77-87`](../CONTRACT.md));
  renderer is IIFE at `window.Batch5['bookmarks']` via `window.batch5.call`
  ([`CONTRACT.md:114-160`](../CONTRACT.md)).

## Key design decisions

- **Legacy coexistence, not replacement.** Feature 48 is a parallel `b5_`-prefixed
  subsystem; the live `bookmarks` table (`id`, `book_id ... ON DELETE CASCADE`,
  `UNIQUE (book_id, page)` at `main/store.js:122-129`), its store methods
  (`main/store.js:1923-1961`), IPC (`main/ipc.js:2434-2439`) and preload bridge
  (`preload.js:790-802`) stay untouched ([`README.md:65-105`](README.md)).
- `migrate(db)` is idempotent `CREATE TABLE IF NOT EXISTS` only; no `ALTER` of
  legacy tables; new rows write only to `b5_bookmark` /
  `b5_bookmark_folder`, with `book_id ... ON DELETE SET NULL`
  ([`CONTRACT.md:83,91-99`](../CONTRACT.md);
  [`DATA-DICTIONARY.md:27-49`](DATA-DICTIONARY.md)).
- No automatic import/backfill/sync between tables; any importer must be
  additive, idempotent, opt-in and never overwrite a legacy row
  ([`README.md:98-103`](README.md)).
- Batch 5 additive-only invariant and sacred page-turn/effects untouched
  ([`CONTRACT.md:9-15`](../CONTRACT.md)); shared helpers reused, never duplicated
  (`main/batch5/contract.js:24-127`, `renderer/batch5/contract.js:8-139`).
- `b5_bookmark_folder` is a manual proposal — contract names only `b5_bookmark`
  ([`CONTRACT.md:95`](../CONTRACT.md); [`DATA-DICTIONARY.md:17-25`](DATA-DICTIONARY.md)).

## Tests executed (verbatim results)

None. Docs role only — no test files owned ([`CONTRACT.md:29-32`](../CONTRACT.md)).
No application tests were run. Verification was read-only: contract, coordinator
helpers, legacy store/IPC/preload/panel code and existing batch-5 docs
([`README.md:565-566`](README.md)). Implementation tests belong to the test agent
at `test/batch5/bookmarks/**`.

## Limitations / uncertainty

- No `main/batch5/bookmarks/**`, `renderer/batch5/bookmarks/**` or
  `test/batch5/bookmarks/**` existed at authoring time — every PENDING/VERIFY
  row is unverified, not a delivery claim ([`README.md:543-544`](README.md)).
- Contract fixes op names and module shape, not parameter/return schemas; all
  JSON shapes here are the manual's spec for the core agent, to be reconciled
  with shipped code ([`README.md:545-548`](README.md)).
- Folders, tags, search, recent, history, restore and remove need unregistered
  ops or a view-only renderer over `list`+`upsert`; organization schemes and
  palette are conventions, not contract requirements ([`README.md:549-554`](README.md)).
- `⌘⇧B` is already the legacy "Add bookmark" chord; a Batch 5 binding must
  differ and clear reserved accelerators (`renderer/index.html:420`,
  `renderer/annotate/shortcuts.js:97`; [`README.md:555-556`](README.md)).
- Backup coverage for `b5_bookmark` unverified — exporter observed covering the
  legacy table only (`main/backup-service.js:359,476`; [`README.md:557-558`](README.md)).
