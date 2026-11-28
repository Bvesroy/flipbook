# REPORT — Feature 41 docs (Batch 5 parallel swarm)

Date: 2026-11-26. Owner: docs-writer. Role: DOCS only. Exclusive write path:
`docs/batch5/workspace-tabs/**`. No code edits, no other paths, no git operations.

This report supersedes the earlier snapshot in this file. That snapshot stated
that no Batch 5 implementation existed on disk — true when the feature manual was
authored, but no longer true: core/UI/test files are now present (§1.2). Statements
in README.md / OPS.md / ACCEPTANCE.md that say "implementation pending" describe
the authoring-time state and are flagged as stale in §5.

## 1. Files

### 1.1 Authored by this docs role (exact paths)

| Exact path | Contents |
| --- | --- |
| `docs/batch5/workspace-tabs/README.md` | Feature manual: status legend, controls, shortcuts, five subject-group workflows, state location, limits, document map. |
| `docs/batch5/workspace-tabs/DATA-DICTIONARY.md` | Proposed `b5_tab` / `b5_tab_group` columns, SQLite types, JSON shapes, mapping to `TabModel.toStorage`, verification checklist. |
| `docs/batch5/workspace-tabs/OPS.md` | Transport, the two contract-defined ops, proposed candidate ops for remaining acceptance clauses, return/error conventions. |
| `docs/batch5/workspace-tabs/STATE-AND-RESOURCES.md` | Two-axis lifecycle, Mermaid state diagram, status vocabulary, resource policy, unsaved guard. |
| `docs/batch5/workspace-tabs/MIGRATION-ROLLBACK.md` | Additive `CREATE TABLE IF NOT EXISTS` migration, activation seams, rollback, temp-DB discipline. |
| `docs/batch5/workspace-tabs/ACCESSIBILITY.md` | Keyboard, colour/status/motion rules, untrusted-text handling, unsaved guard, real-window checklist. |
| `docs/batch5/workspace-tabs/ACCEPTANCE.md` | 16-row CONTRACT §9:221-224 matrix with base-layer evidence, Batch 5 requirement, status, proof to run. |
| `docs/batch5/workspace-tabs/REPORT.md` | This report. |

### 1.2 Observed on disk, read-only, NOT authored by docs

- Core: `main/batch5/workspace-tabs/index.js`, `service.js`, `store.js`, `model.js`.
- Renderer: `renderer/batch5/workspace-tabs/workspace-tabs.js`, `workspace-tabs.css`.
- Tests: `test/batch5/workspace-tabs/helpers.js`, `module.test.js`, `service.test.js`,
  `first-run.log` (stale — see §4).

## 2. Public API / op names (as landed)

- Module export: `{ name: 'workspace-tabs', version: 1, migrate, createService, registerIpc }`
  (`main/batch5/workspace-tabs/index.js:56`). `createService: create` adapts a real
  `db.prepare` handle to SQLite, otherwise to the in-memory adapter (`:13-17`).
- Reads registered: `list`, `state`, `listTabs`, `get`, `groupList`, `recent`,
  `snapshots`, `budget`, `workspace` (`index.js:32,37-39`).
- Edits registered: `create`, `openAt`, `update`, `rename`, `setColor`, `pin`,
  `activate`, `reorder`, `duplicate`, `setUnsaved`, `setStatus`, `close`,
  `closeGroup`, `closeAll`, `groupCreate`, `groupUpdate`, `groupAssign`,
  `groupCollapse`, `groupDelete`, `reopen`, `suspend`, `resume`, `setBudget`,
  `applyBudget`, `snapshot`, `restore`, `deleteSnapshot` (`index.js:33-36,40-52`).
  All are prefixed `batch5:workspace-tabs:`; single-arg mutators are unwrapped from
  `{ id, value|patch }` (`:42-50`).
- Contract-defined cross-feature ops: `batch5:workspace-tabs:list` and
  `batch5:workspace-tabs:openAt` (CONTRACT §5:172-173; service at `service.js:87,110-139`).
- Events: edits broadcast `batch5:workspace-tabs:<op>` via `broadcast` (`index.js:21-31`);
  service-local listeners via `on`/`off` (`service.js:375-381`).
- Renderer IIFE exports `window.Batch5['workspace-tabs'] = { init(ctx), destroy() }`
  (`renderer/batch5/workspace-tabs/workspace-tabs.js:1623-1629`); all DOM is scoped to
  `[data-b5="workspace-tabs"]` with `b5-wt-` classes (`:10-11,323`).
- Storage: `b5_tab`, `b5_tab_group`, `b5_tab_state`
  (`main/batch5/workspace-tabs/store.js:19,35,48`).

## 3. Key design decisions

1. **Contract over brief, now resolved in code.** The brief says `b5_tab`,
   CONTRACT §2:93-95 says `b5_tabs`; the landed `store.js:19` uses `b5_tab`
   (plus `b5_tab_group`, `b5_tab_state`). The docs recorded both without choosing;
   the implementation is the authority going forward.
2. **Evidence labelling.** Every claim is marked Present (observed, `path:line`),
   Contract (authoritative), or Pending (specified, not observed at authoring).
   No Batch 5 behaviour was presented as shipped by the docs role.
3. **Two-axis state model.** "Active" is a workspace pointer, not a status value;
   `suspended` was Pending in the docs. Observed code now has it: model statuses are
   `active | suspended | loading` (`model.js:18`) while the renderer normalizes
   `idle | loading | ready | error | missing` (`workspace-tabs.js:48`) — a vocabulary
   mismatch recorded in §5.
4. **Proposed ops not reconciled.** OPS.md §4 candidates (`setPinned`, `guard`,
   `markDirty`, `group:list`, `setView`, `setIcon`, …) differ from the landed set in
   §2. Flag for the docs owner to replace the proposal table with the real channel list.
5. **Resource policy concrete in code, not invented in docs.** Budget defaults
   `{ enabled: true, maxActive: 8, keepPinned: true, maxTabs: 0 }` (`model.js:21`,
   0 = unlimited); LRU suspension of least-recently-used tabs (`model.js:531-552`);
   windowed renderer strip with overscan so tab count has bounded DOM cost
   (`workspace-tabs.js:11-12,20-21`). Docs deliberately fabricated no budget number.
6. **Unsaved-change guard is block-unless-forced.** `closeTabs` returns
   `{ blocked:true, reason:'unsaved-changes', unsavedIds }` unless `force`
   (`model.js:510-525`); `close` / `closeGroup` / `closeAll` surface that shape
   (`service.js:213-266`). Snapshot/restore exists via `b5_tab_state`
   (`store.js:48,83-86`; `service.js:355-371`).
7. **Additive storage and adapter seam.** `CREATE TABLE IF NOT EXISTS` only, no
   `ALTER`, `book_id ... ON DELETE SET NULL`, transactional write-through with
   stale-row deletion (`store.js:18-59,116-153`); adapter interface lets the same
   service run against better-sqlite3 or an in-memory store (`:9-11,169-179`).

## 4. Tests executed

**None by the docs role.** No `node --test`, `npm test`, or other test command was
run by this agent, and no test result is claimed here. Verification was read-only
inspection of CONTRACT.md §8, the feature README/OPS/ACCEPTANCE, and the landed
core/renderer/test files.

`test/batch5/workspace-tabs/first-run.log:1-22` is a pre-implementation artifact
found on disk, not a result produced or re-run here: it records 1 pass / 13 fail with
"IMPLEMENTATION NOT PRESENT YET" errors (`:26-33`). It predates the core files now
present and must not be read as the current test state. The test role owns current
test execution and results.

## 5. Limitations and uncertainty

- README.md:3-11, OPS.md:3-8 and ACCEPTANCE.md:10-13 still say implementation is
  pending. They are accurate for their authoring snapshot but stale relative to the
  code now on disk; their proposed op names and table-name debate are unresolved.
- `renderer/tabs/tab-model.js` is not modified and the renderer keeps its own
  projection, reading `window.TabManager` feature-detected and writing only through
  `ctx.bridge` (`workspace-tabs.js:4-8`). Whether this satisfies CONTRACT §9:224
  ("extend, do not replace") is a merge-time judgment, not verified by docs.
- Main model status vocabulary (`active|suspended|loading`, `model.js:18`) differs
  from renderer statuses (`idle|loading|ready|error|missing`, `workspace-tabs.js:48`);
  mapping between them was not verified.
- Restore precedence between `b5_tab_state` snapshots and `main/session.js`
  `workspace.json` remains unspecified; `openAt` return shape is now a concrete
  `Model.publicTab(tab)` (`service.js:138`) but cross-feature consumers were not checked.
- `first-run.log` cannot be used as current evidence; a fresh run by the test role
  is required before any acceptance claim.
- No real-window / Electron verification was performed by the docs role; all UI
  statements derive from source reading, not observed runtime behaviour.

## 6. Acceptance status

ACCEPTANCE.md:10 records **NOT MET** as authored (pre-implementation). This docs
report does **not re-certify** acceptance: no tests were run here and no runtime
verification was performed. Observed code-level signals now exist for several
criteria — unsaved guard (`model.js:510-525`), suspend/resume and LRU budget
(`model.js:536-552,568-588`), close-all (`service.js:249-266`), snapshot restore
(`store.js:48`; `service.js:360-365`), 200-tab retention intent via `maxTabs: 0`
(`model.js:21`) — but each still needs the test role's fresh run and the merge-time
checks in ACCEPTANCE.md §2 before any criterion can be called met. Current status:
**UNVERIFIED by docs; acceptance not claimed.**
