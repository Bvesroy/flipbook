# Feature 41 — migration, activation and rollback

**Status: contract-derived procedure; implementation pending.** No `b5_*` table
has been created and no seam file has been edited by this agent. Everything below
is the procedure the landing core/coordinator agents are required to follow.

## 1. Invariants that bind migration

From `docs/batch5/CONTRACT.md` §0:7-23 and §2:89-99:

1. **Additive only.** Never delete, rename, simplify or rewrite existing code.
   No agent may edit a pre-existing file except the four coordinator-owned seam
   files (§1.4 — actually listed in §1.3:66-68; §1.4:70-73 forbids shared writes).
2. **`migrate(db)` is idempotent.** `CREATE TABLE IF NOT EXISTS` only. It must
   not `ALTER` any pre-existing table.
3. **No destructive git operations.** No `checkout`, `reset`, `revert`, `clean`,
   stash or branch switching. The working tree holds batches 1–4 as uncommitted
   work and must be preserved byte-for-byte.
4. **Never fabricate.** Mark uncertain behaviour; do not claim tests ran.
5. **License discipline.** No new runtime dependency without an MIT / Apache-2.0
   / BSD license and an entry in `docs/batch5/dependencies.md`. Prefer stdlib and
   existing deps (`pdfjs-dist`, `zod`, `better-sqlite3`, `canvas`, `pdf-lib`).

The page-turn engine is sacred (§0.2:12-15): `renderer/tabs/document-pane.js`,
`renderer/paper/**`, `renderer/open-effect.js`,
`renderer/leon-vasari-effects.css/js` and `renderer/panelui*.js/css` must not be
modified, and new UI must not restyle their selectors.

## 2. Forward migration

1. `migrate(db)` is called with the existing better-sqlite3 handle (`store._db`).
2. It creates `b5_tab` (contract example: `b5_tabs`) and `b5_tab_group` with
   `CREATE TABLE IF NOT EXISTS`, using the columns in
   [DATA-DICTIONARY.md](DATA-DICTIONARY.md). No pre-existing table is touched.
3. Re-running `migrate(db)` on an already-migrated DB is a no-op. Existing rows
   are never deleted, renamed or rewritten by a re-run.
4. The existing session file (`workspace.json`, `workspace.prev.json` in user
   data, `main/session.js`; docs/tabs.md:118-126) remains the source of truth
   until a deliberate, documented handover. **Batch 5 -> session precedence is
   Pending** and must not be assumed.
5. The feature becomes active only when the coordinator registers its module in
   `main/batch5/index.js`, its bridge in `preload.js` and its UI script in
   `renderer/index.html` (CONTRACT §1.2:53-57, §1.3:64-68). Those files are
   coordinator-owned; core/ui agents must not edit them.

## 3. Compatible reading of pre-existing state

- `TabModel.normalize(input)` coerces corrupt on-disk state into a valid
  workspace and degrades to an empty workspace rather than throwing
  (renderer/tabs/tab-model.js:172-227). Batch 5 readers should behave the same
  way, not reject a whole session because one record is malformed.
- `TabModel.toStorage(ws)` defines the accepted session shape
  (tab-model.js:615-625). Do not change it.
- A tab's document (`bookId`) may be absent: `NULL` is a real state for a New Tab
  (tab-model.js:131-137). Do not turn it into `0` — `asId` treats `0` as a
  valid id and `''`/`null` as absent (`main/batch5/contract.js:34-39`);
  strict 0-vs-null-vs-missing discipline matters here.
- `book_id` references use `ON DELETE SET NULL` (CONTRACT §2:98). A deleted book
  must leave the tab row with an explanatory error state, not an orphan pointer
  (docs/tabs.md:146, 196).

## 4. Rollback

The subsystem is reversible because it is additive:

| Step | Action | Effect |
| --- | --- | --- |
| 1 | Coordinator removes the `workspace-tabs` registration lines from `main/batch5/index.js`, `preload.js` and `renderer/index.html`. | Feature goes inert; no IPC channel is registered and no UI script loads. |
| 2 | Verify with grep that no `batch5:workspace-tabs:` channel remains registered and that no `[data-b5="workspace-tabs"]` root is mounted. | Confirms inert state. |
| 3 | Leave the `b5_*` tables in place. | Harmless: no code reads them, and no pre-existing table was altered. |
| 4 | Optional, operator-approved only: back up the DB, then drop the two `b5_*` tables. | **Destructive to Batch 5 data only.** Never do this automatically; never touch the user's real DB for a test. |

Confirmation that rollback is complete: `npm run test:leon-vasari`,
`npm run test:panelui`, `npm run test:settings` and the pre-existing tab suites
(`npm test`, `npm run test:tabs` — docs/tabs.md:220-225) remain at baseline, and
`main/session.js` still writes the same `workspace.json` shape.

**Not verified:** none of these tests were run while producing this manual. The
baseline commands are recorded only as the ones the repo documents.

## 5. Test data discipline

- Use `:memory:` SQLite or `os.tmpdir()`, never the user's real DB (CONTRACT §7:210).
- Tests use `node:test` + `node:assert/strict` and run with
  `node --test test/batch5/<F>/*.test.js` (CONTRACT §7:201-205).
- Every feature test module must include happy path, invalid input rejection,
  idempotency / persistence round-trip, and a preservation assertion that the
  module does not mutate pre-existing exports (CONTRACT §7:207-210).
- `better-sqlite3` is compiled against Electron's Node ABI in this repo; the
  documented way to run the full suite is with the Electron binary as node.
  Pure modules remain checkable with `node --check`. Verify against the repo's
  actual npm scripts before claiming a run.

## 6. Rollback / migration checklist

- [ ] `migrate(db)` contains no `ALTER`, `DROP`, `UPDATE` or `DELETE`.
- [ ] Two consecutive `migrate(db)` calls produce identical schema.
- [ ] `workspace.json` byte shape unchanged after Batch 5 activation.
- [ ] No pre-existing file modified by any feature-41 agent.
- [ ] Registration lines (and only those lines) are the rollback lever.
- [ ] All Batch 5 tests use a temp DB.
