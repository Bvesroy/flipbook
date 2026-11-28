# Feature 41 — Unlimited Multi-PDF Tab Workspace

**Status: contract-locked, implementation pending (2026-11-26).** The binding
specification is [`docs/batch5/CONTRACT.md`](../CONTRACT.md), in particular §0
(invariants), §2–§4 (module, renderer and IPC contracts), §5 (data sharing),
§7 (tests) and §9 feature 41 (acceptance). At the time of writing the only Batch 5
files on disk are the two coordinator-owned helpers
`main/batch5/contract.js` and `renderer/batch5/contract.js`; there is no
`main/batch5/workspace-tabs/`, `renderer/batch5/workspace-tabs/` or
`test/batch5/workspace-tabs/` directory yet. Everything attributed to Batch 5 in
this manual is therefore a **specification**, not an observed feature.

## How to read the status labels

| Label | Meaning |
| --- | --- |
| **Present** | Observed in pre-existing code; a `path:line` citation is given. This layer must be extended, not replaced (CONTRACT §9:224). |
| **Contract** | Authoritative in `docs/batch5/CONTRACT.md`; required but not yet on disk. |
| **Pending** | Needed to satisfy acceptance, but no implementation or exact name is observable yet. Names may change when the core/ui agents land their files. |

## 1. What the workspace is

Flipbook is a workspace whose tabs happen to be PDFs, not a viewer with a list
beside it. A tab's identity (`tab.id`) is separate from the document it shows
(`tab.bookId`), so the same PDF can be open twice at two different pages, zooms
and scroll offsets (`renderer/tabs/tab-model.js:9-11`,
`renderer/tabs/tab-model.js:131-137`). Reading presentation belongs to the tab,
not the document (`renderer/tabs/tab-model.js:110-113`).

The pre-existing layer already provides the model, the strip, the manager, a
refcounted document registry and session persistence (`docs/tabs.md:27-50`).
Feature 41 adds the Batch 5 service/IPC surface and the durable `b5_` tables that
let other features reach tab state through documented ops (CONTRACT §2, §5). It
does **not** rewrite `renderer/tabs/tab-model.js` (CONTRACT §0.1:9-10, §9:224).

## 2. Controls

Every control below is either **Present** in the shipped tab layer or **Pending**
in Batch 5. "Present" means the mechanism exists in the cited file; it does not
mean the Batch 5 op is wired.

| Control | Status | Mechanism / citation |
| --- | --- | --- |
| New tab | Present | `⌘T`; New Tab surface (docs/tabs.md:175). `TabModel.addTab` (renderer/tabs/tab-model.js:324-339). |
| Select tab | Present | Click; `⌘1…9` where 9 is always last; `⌘⌥←`/`⌘⌥→`, `⌃⇥`/`⌃⇧⇥` (docs/tabs.md:178-179). `setActive` (tab-model.js:352-358), `bySlot` (594-599), `cycle` (584-591). |
| Rename | Present | Double-click the strip: Enter commits, Escape cancels, empty clears back to the filename (docs/tabs.md:154-155). `rename` (tab-model.js:360-365), title clamped to 120 chars (tab-model.js:23, 94-99). |
| Colour | Present | Tab menu; nine named colours plus any `#rrggbb` (docs/tabs.md:90-96). `setColor` (tab-model.js:367-378), `normalizeColor` (79-86). Colour is an accent, never a surface. |
| Icon | Present | Closed vocabulary `books bookmark heart sparkles tag flask doc folder note clock` (tab-model.js:27); `setIcon` (380-388). |
| Group | Present | Create from the tab menu or drag a tab onto a group chip (docs/tabs.md:163-165). `createGroupIn`/`assignGroup`/`renameGroup`/`setGroupColor` (tab-model.js:478-544). Members stay contiguous (233-260); a pinned tab cannot be in a group (195-197, 390-397). |
| Collapse / expand group | Present | Chip click folds members to one chip; members stay in the model and are only hidden from the strip (`layout`, tab-model.js:295-313). Collapsing the active group moves activation to the first reachable tab (`setGroupCollapsed`, 499-512). |
| Pin | Present | Tab menu; pinned tabs sort to the front and leave their group (docs/tabs.md:98-100, 156; tab-model.js:390-397). |
| Drag-reorder | Present | Tab and chip drag (docs/tabs.md:152, 165). `moveTab`/`moveRelative` (tab-model.js:435-450), `moveGroup` (514-528). |
| Close one | Present | `⌘W`, middle-click or tab menu (docs/tabs.md:156, 176). `removeTab` (tab-model.js:341-350). |
| Close others / close to right | Present | Tab menu. `closeOthers` (tab-model.js:452-459) and `closeToRight` (461-474); pinned tabs are never swept up. |
| Close group | Present | Delete group with `closeTabs: true` closes its members (tab-model.js:546-565). |
| Close all | **Pending** | No single close-all operation is observable in `tab-model.js`; Batch 5 must define one and decide whether pinned tabs survive. |
| Reopen closed tab | Present | `⌘⇧T`; bounded stack of 12 (`MAX_RECENT`, tab-model.js:22, 569-580). Reopened tabs get a fresh `tab.id` (tab-model.js:204). |
| Duplicate tab | Present | Tab menu. `duplicate` (tab-model.js:414-433); copy is never pinned. |
| Restore after restart | Present (base layer) | `main/session.js` owns `workspace.json` with atomic write + one-generation `workspace.prev.json` backup (docs/tabs.md:118-126). `TabModel.toStorage`/`normalize` (tab-model.js:178-227, 615-625). Batch 5 DB-backed restore and restore precedence are **Pending**. |
| Unsaved indicator | Partial | Workspace-level `closedCleanly` + `savedAt` exist (tab-model.js:119-127, 615-625; docs/tabs.md:141-143). A **per-tab dirty flag is Pending** — no such field exists in the observed tab record. |
| Unsaved-change guard | **Pending** | Must be built on the per-tab dirty flag above; no guard is observable in `tab-model.js`. |
| Lazy loading / suspended | Partial | `status` exists as `idle | loading | ready | error | missing` (tab-model.js:144) and one parse is refcounted per `bookId` (docs/tabs.md:56-58). The `suspended` state named in the feature brief is **not** in that vocabulary and is Pending. |
| Split view | Present (separate feature) | `⌘\`; two panes, one focused (docs/tabs.md:167-169, 180). Feature 42 owns this behaviour (CONTRACT §1.1:49). |
| Save workspace | Present | `⌥⌘S`; labelled snapshots under `workspace-snapshots/` (docs/tabs.md:143, 181). |

## 3. Shortcuts

These are the shipped accelerators (docs/tabs.md:171-185). Batch 5 must not
introduce a conflicting binding; any new shortcuts are **Pending**.

| Shortcut | Action |
| --- | --- |
| `⌘T` | New tab |
| `⌘W` | Close tab (the window when no tabs are open) |
| `⌘⇧T` | Reopen the last closed tab |
| `⌘1…9` | Select tab by position; 9 is always the last tab |
| `⌘⌥←` / `⌘⌥→`, `⌃⇥` / `⌃⇧⇥` | Previous / next tab |
| `⌘\` | Split view with the next tab |
| `⌥⌘S` | Save workspace |

Duplicate delivery from menu and renderer is collapsed inside 140 ms
(docs/tabs.md:198).

## 4. Grouping examples

Group names and colours below are user-chosen labels; the colour names and icon
names are drawn from the closed vocabularies in `renderer/tabs/tab-model.js:27,35-45`.
Pinned tabs are deliberately shown on the pinned shelf *outside* groups, because
the model clears `groupId` when a tab is pinned (tab-model.js:195-197, 394).

### Astrophysics — group "Astrophysics" (purple, icon `sparkles`)

| Tab | Colour / icon | Why it is here |
| --- | --- | --- |
| Planck 2018 results | blue / `doc` | Primary reference; unpinned so it joins the group. |
| Star formation lecture notes | teal / `books` | Course material read alongside the paper. |
| Gaia DR3 overview | yellow / `doc` | Dataset companion. |
| **Reading list** *(pinned shelf)* | grey / `bookmark` | Always visible; pinning removes it from the group. |

Workflow: open the three group tabs, select them with Command-click, then
"Move to group → Astrophysics". Collapse the chip when switching to the pinned
list; activation follows the first reachable tab (tab-model.js:499-512).

### Rocket Propulsion — group "Propulsion" (red, icon `flask`)

| Tab | Colour / icon | Why it is here |
| --- | --- | --- |
| Sutton — Rocket Propulsion Elements | red / `doc` | Core textbook. |
| Nozzle design derivation | orange / `note` | Working notes at its own page/zoom. |
| CEA manual | yellow / `doc` | Quick reference. |
| **Propellant table** *(pinned shelf)* | teal / `tag` | Pinned for constant access. |

Workflow: keep the textbook and derivation in the group, duplicate the textbook
for a second page (`duplicate`, tab-model.js:414-433), and pin the propellant
table so group collapse never hides it.

### Mathematics — group "Mathematics" (green, icon `flask`)

| Tab | Colour / icon | Why it is here |
| --- | --- | --- |
| Measure theory | green / `doc` | Theory track. |
| Numerical methods | blue / `doc` | Computation track. |
| Problem set drafts | purple / `note` | Margin notes and hand-written work. |

Workflow: two tabs on the same PDF can sit at different pages; use `⌘1…9` to
jump between tracks without losing either position (docs/tabs.md:111-112, 178).

### Robotics — group "Robotics" (teal, icon `folder`)

| Tab | Colour / icon | Why it is here |
| --- | --- | --- |
| Murray — A Mathematical Introduction to Robotic Manipulation | teal / `doc` | Kinematics reference. |
| Control notes | pink / `note` | Annotated derivations. |
| Sensor fusion survey | purple / `doc` | Literature. |

Workflow: group members are contiguous by construction (tab-model.js:233-260),
so dragging one member moves the block; use `moveGroup` (tab-model.js:514-528)
to reorder whole blocks rather than individual tabs.

### Research Papers — group "Papers" (blue, icon `books`)

| Tab | Colour / icon | Why it is here |
| --- | --- | --- |
| arXiv preprint A | blue / `doc` | Source paper. |
| arXiv preprint B | purple / `doc` | Related work. |
| Review notes | yellow / `note` | Synthesis. |
| **Library search** *(pinned shelf)* | grey / `clock` | Reopened from the recent stack with `⌘⇧T`. |

Workflow: the recent stack is bounded to 12 (tab-model.js:22, 572), so closed
papers eventually age out; keep important ones as tabs rather than relying on
recent. Cross-document linking belongs to feature 46 and is reached only through
its documented ops (CONTRACT §5:178), not by importing its modules.

## 5. Where the state lives

- **Pure model**: `renderer/tabs/tab-model.js` — tabs, groups, order, colours,
  layout, recents, storage shape. No DOM, timers or IPC (tab-model.js:1-7).
- **Session file**: `main/session.js` — `workspace.json` and
  `workspace.prev.json` (docs/tabs.md:118-126).
- **Batch 5 tables (Pending)**: `b5_tab` / `b5_tab_group`, created idempotently
  by `migrate(db)` with `CREATE TABLE IF NOT EXISTS` only (CONTRACT §2:83, 91-99).
  See [DATA-DICTIONARY.md](DATA-DICTIONARY.md).
- **Bridge**: `window.batch5.call(op, payload)` with the full channel string
  (CONTRACT §4:148-158). See [OPS.md](OPS.md).

## 6. Limits, stated plainly

1. No Batch 5 implementation exists on disk at this writing; every Batch 5
   behaviour here is a requirement, not a verified feature.
2. "Unlimited tabs" is a product goal, not a measured capacity. A resource
   policy that makes it practical (suspend/resume, bounded recents) is specified
   in [STATE-AND-RESOURCES.md](STATE-AND-RESOURCES.md) but is Pending.
3. `suspended` is not a status in the observed model (tab-model.js:144);
   per-tab dirty tracking, the unsaved-change guard and close-all are Pending.
4. The brief names `b5_tab`; the contract example names `b5_tabs`
   (CONTRACT §2:93-95). The final table name is the core agent's decision and
   is unresolved — see [DATA-DICTIONARY.md](DATA-DICTIONARY.md).
5. No tests were run for this manual. The only verification performed was
   reading the contract, the coordinator helpers and the existing tab layer.

## 7. Document map

| Document | Contents |
| --- | --- |
| [DATA-DICTIONARY.md](DATA-DICTIONARY.md) | `b5_tab` / `b5_tab_group` columns, types, JSON shapes, mapping to the existing workspace shape. |
| [OPS.md](OPS.md) | Every `batch5:workspace-tabs:*` channel, transport, payloads, return shapes. |
| [STATE-AND-RESOURCES.md](STATE-AND-RESOURCES.md) | Tab lifecycle state machine (active / loading / suspended) and resource policy. |
| [MIGRATION-ROLLBACK.md](MIGRATION-ROLLBACK.md) | Additive migration, activation and rollback. |
| [ACCESSIBILITY.md](ACCESSIBILITY.md) | Accessibility requirements and what still needs a real-window check. |
| [ACCEPTANCE.md](ACCEPTANCE.md) | CONTRACT §9 feature 41 criteria mapped to evidence and status. |
| [REPORT.md](REPORT.md) | Documents produced and residual uncertainty. |
