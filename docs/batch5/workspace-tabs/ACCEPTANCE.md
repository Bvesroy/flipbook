# Acceptance matrix — CONTRACT §9, feature 41

The binding criterion is `docs/batch5/CONTRACT.md:221-224`:

> **41 workspace-tabs**: unlimited tabs; rename, color, group, pin, drag-reorder,
> restore after restart, unsaved indicator, recent switching, close one/group/all,
> unsaved-change guard, lazy loading + suspend. Extend, do not replace,
> `renderer/tabs/tab-model.js`.

**Overall status: NOT MET.** The Batch 5 implementation is not on disk as of
2026-11-26. "Base present" means the capability exists in the pre-existing tab
layer (with evidence); it does not mean the Batch 5 op or table is wired. Every
"Pending" row is a requirement, not a verified feature.

## 1. Criteria

| # | Criterion | Base-layer evidence | Batch 5 requirement | Status | Proof to run when implemented |
| --- | --- | --- | --- | --- | --- |
| 41.1 | Unlimited tabs | `addTab` has no tab cap; only `MAX_RECENT` = 12 bounds recents (renderer/tabs/tab-model.js:22, 324-339). One parse per book via refcount (docs/tabs.md:56-58). | A sustainable resource policy — suspend/resume and an explicit parsed-document budget. No budget number is in the contract. | **Partial** | Open N tabs, assert view state for all N; assert parsed-doc count obeys the documented policy. |
| 41.2 | Rename | `rename` + 120-char clamp, inline edit (tab-model.js:360-365, 94-99; docs/tabs.md:154-155). | Expose through a documented op and persist to `b5_tab.title`. | **Base present / Batch pending** | `node --test test/batch5/workspace-tabs/*.test.js` round-trip + renderer inline rename. |
| 41.3 | Colour | Nine named colours + `#rrggbb`, `setColor` (tab-model.js:35-57, 79-92, 367-378). | Persist to `b5_tab.color`; preserve accent-not-surface styling. | **Base present / Batch pending** | Colour round-trip; CSS selectors of sacred files unchanged. |
| 41.4 | Group | Create/rename/recolor/collapse/assign/delete group (tab-model.js:478-565); contiguous members and derived chips (233-260, 295-313). | Persist to `b5_tab_group` + `b5_tab.group_key`; document final table names. | **Base present / Batch pending** | Group CRUD round-trip; collapsed group keeps members in the model. |
| 41.5 | Pin | `setPinned`; pinned tabs sort front and leave groups (tab-model.js:390-397, 195-197). | Persist to `b5_tab.pinned`; keep the group-clearing rule. | **Base present / Batch pending** | Pin round-trip; `group_key` is NULL when pinned. |
| 41.6 | Drag-reorder | `moveTab`/`moveRelative`/`moveGroup` + strip drag (tab-model.js:435-450, 514-528; docs/tabs.md:152, 165). | Persist flat order (`position`) and group block order. | **Base present / Batch pending** | Reorder round-trip; group members stay contiguous. |
| 41.7 | Restore after restart | `main/session.js` atomic write + `workspace.prev.json` backup (docs/tabs.md:118-126); `toStorage`/`normalize` (tab-model.js:178-227, 615-625). | DB-backed restore and the precedence rule vs `workspace.json`. | **Base present / Batch pending** | Kill/relaunch; assert tabs, order, name, colour, group and page restored (docs/tabs.md:218). |
| 41.8 | Unsaved indicator | Workspace-level `closedCleanly` + `savedAt` only (tab-model.js:119-127, 615-625; docs/tabs.md:141-143). No per-tab `dirty` field. | Add `dirty` per tab and surface it in the strip. | **Partial** | Assert `dirty` flips on edit and clears on save; visible marker in both themes. |
| 41.9 | Recent switching | Bounded 12-entry stack, fresh id on reopen (tab-model.js:22, 199-211, 569-580); `⌘⇧T` (docs/tabs.md:177). | Persist recents if the design requires it; expose through a documented op. | **Base present / Batch pending** | Close >12 tabs, assert cap; `⌘⇧T` reopens the most recent. |
| 41.10 | Close one | `removeTab` + neighbour activation (tab-model.js:341-350); `⌘W` / middle-click (docs/tabs.md:156, 176). | Documented op; honour `dirty` guard. | **Base present / Batch pending** | Close one, assert activation moves to neighbour and guard fires when dirty. |
| 41.11 | Close group | `deleteGroup(id, {closeTabs:true})` (tab-model.js:546-565). | Documented op; guard dirty members. | **Base present / Batch pending** | Close group, assert all members removed and activation relocated. |
| 41.12 | Close all | No close-all function in tab-model.js (`closeOthers` keeps one, 452-459). | Define semantics for pinned tabs and dirty tabs. | **Pending** | Close all, assert empty workspace + guard behaviour. |
| 41.13 | Unsaved-change guard | None observable. `closedCleanly` is a crash flag, not a guard (docs/tabs.md:141-143). | Confirm before destructive close; preserve work on cancel. | **Pending** | Dirty tab close shows accessible confirm; cancel keeps tab and focus. |
| 41.14 | Lazy loading | `status` field and refcounted `DocumentRegistry` (tab-model.js:144; docs/tabs.md:56-58, 193). | Focus-driven `idle → loading → ready` wiring through the service. | **Partial** | Focus a tab, assert parse starts; failure does not affect other tabs. |
| 41.15 | Suspend | No `suspended` value in the observed status vocabulary (tab-model.js:144). | Add `suspended`, persist `view` before releasing resources, resume via `loading`. | **Pending** | Suspend N tabs, assert view state retained and parse released; resume restores page. |
| 41.16 | Extend, do not replace `renderer/tabs/tab-model.js` | File exists with a stable public API (tab-model.js:627-680) and is documented as the single source of truth (docs/tabs.md:38-40, 229-240). | Batch 5 must compose/wrap `window.TabModel` (e.g. `call`, `list`) and leave the file byte-identical. | **Constraint active / mechanism pending** | `git diff` shows no change to `renderer/tabs/tab-model.js`; `npm test` still green. |

## 2. Cross-cutting contract checks

| Contract clause | Requirement | Status |
| --- | --- | --- |
| §0.1:9-10 | Additive only; only coordinator edits seam files. | No feature-41 file exists yet; no pre-existing file touched by this agent. |
| §0.2:12-15 | Page-turn and Leon Vasari / PanelUI files untouched, selectors not restyled. | Constraint active; verify by diff at merge. |
| §0.3:16-18 | No destructive git operations; preserve uncommitted batches 1–4. | This agent used read-only commands only. |
| §0.4:19-20 | Never fabricate; mark uncertain behaviour. | All Batch 5 claims marked Pending; no tests claimed. |
| §0.5:21-23 | License discipline for new dependencies. | No dependency added. |
| §2:83-99 | Idempotent `migrate`, `CREATE TABLE IF NOT EXISTS` only, no `ALTER`, `b5_` prefix. | Pending implementation. |
| §2:103-110 | IPC prefix `batch5:workspace-tabs:`, plain returns, throw on invalid input, reuse shared helpers. | Pending implementation. |
| §3:114-144 | Idempotent `init`, scoped DOM, escaped text, `destroy()` cleanup. | Pending implementation. |
| §4:148-163 | Use `window.batch5.call`, tolerate rejection. | Pending implementation. |
| §7:201-210 | `node:test`, temp DB, four mandatory test categories. | Pending implementation. |

## 3. Honest summary

No feature-41 acceptance criterion can be claimed as **met** today. Thirteen of
sixteen have a real base-layer mechanism that must be preserved and extended;
three (close all, unsaved-change guard, suspend) and the per-tab dirty indicator
have no observable implementation at all. The extension mechanism itself
(41.16) is constrained by the additive-only invariant and is Pending.
