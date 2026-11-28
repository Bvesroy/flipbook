# Op reference — `batch5:workspace-tabs:*`

**Status: two channels are contract-defined; the rest are pending.** Only
`batch5:workspace-tabs:list` and `batch5:workspace-tabs:openAt` are named in
`docs/batch5/CONTRACT.md` §5:172-173. The candidate ops in §4 below are
**proposed** to cover the remaining feature-41 acceptance criteria; their names
are not authoritative and must be reconciled with the landing `registerIpc`
implementation. Do not call a proposed op without checking that it is registered.

## 1. Transport (shared, coordinator-owned)

CONTRACT §4:148-163 exposes one bridge:

```js
window.batch5 = {
  call: (op, payload) => ipcRenderer.invoke('batch5:call', op, payload || {}),
  onEvent: (handler) => /* subscribe to 'batch5:event' */,
  ready: () => ipcRenderer.invoke('batch5:ready')
};
```

| Channel | Owner | Purpose |
| --- | --- | --- |
| `batch5:call` | Coordinator (`main/batch5/index.js`) | Dispatch. `op` is the **full** channel string, e.g. `'batch5:workspace-tabs:list'` (CONTRACT §4:158). |
| `batch5:event` | Coordinator | Event subscription via `onEvent`; used for state broadcasts (CONTRACT §4:154). Event names for this feature are **Pending**. |
| `batch5:ready` | Coordinator | Ready handshake (CONTRACT §4:155). |

The registry validates `op` against a whitelist built from registered modules;
an unknown op rejects with `Unknown batch5 op` (CONTRACT §4:159-160). Renderer
modules must treat every call as potentially rejected (app closing, modal error)
and degrade quietly with an in-memory fallback where sensible (CONTRACT §4:162-163).

## 2. Registration rules for this feature

From CONTRACT §2:89-110:

- The core module is `main/batch5/workspace-tabs/index.js` and exports
  `{ name: 'workspace-tabs', version: 1, migrate(db), createService(ctx), registerIpc({ ipcMain, service, broadcast }) }`.
- `registerIpc` registers channels with prefix `batch5:workspace-tabs:` **and
  nothing else**. Never register a channel already registered elsewhere.
- Return plain values, not `{ok}` envelopes, unless the operation is expected to
  fail benignly; **throw on invalid input** (CONTRACT §2:103-106).
- `createService(ctx)` receives `{ db, app, settings, ai, log }`, uses no globals,
  performs no I/O at require time, and is synchronous unless it genuinely awaits
  (then it returns a Promise and accepts `{ signal }` cancellation) (CONTRACT §2:100-102).
- Shared helpers (`ok`, `fail`, `asId`, `asString`, `asJson`, `clamp`, `uid`,
  `now`, `parsePageRef`, `FEATURES`, …) are available from
  `main/batch5/contract.js:113-127`; use them, do not duplicate them.

Renderer side: the UI is a self-contained IIFE exporting
`window.Batch5['workspace-tabs'] = { name, init(ctx), destroy() }` with
`ctx = { bridge, host, on }`; `init` is idempotent and must not throw when the
reader is closed (CONTRACT §3:114-131). All DOM is scoped to
`[data-b5="workspace-tabs"]` with `b5-` class prefixes, and untrusted text is
escaped with `window.Batch5Util.esc` / `escapeHtml`
(`renderer/batch5/contract.js:37-44, 114-141`).

## 3. Contract-defined ops (authoritative)

### `batch5:workspace-tabs:list`

- **Contract**: CONTRACT §5:170-172 — "Active tabs".
- **Payload**: none specified; send `{}` (the bridge defaults to `{}`, §4:152).
- **Return**: plain value (CONTRACT §2:105). The precise shape is **Pending**;
  a service should return the serializable tab workspace described in
  `DATA-DICTIONARY.md` §5 (tabs, groups, activeTabId, recent, saved,
  closedCleanly), not an `{ok}` envelope.
- **Consumers**: every feature that needs to know what is open (CONTRACT §5:170).
- **Failure**: invalid input should throw (CONTRACT §2:106); an empty workspace
  is a valid result, not an error — `createWorkspace()` starts with
  `tabs: []`, `groups: []`, `activeTabId: null` (tab-model.js:119-129).

### `batch5:workspace-tabs:openAt`

- **Contract**: CONTRACT §5:173 — "Open/focus a document at a location".
- **Payload**: `{ bookId, page, quote, pane }` (§5:173).
- **Location semantics**: `bookId`/`page`/`quote` are part of the shared location
  reference in §5:184-187; `rect` coordinates are normalized 0..1 on the
  **original** page. Use `parsePageRef` (`main/batch5/contract.js:77-103`) to
  normalize, and `asId` (`main/batch5/contract.js:34-39`) for `bookId`.
- **Return**: plain value (CONTRACT §2:105). Whether it returns the new tab key,
  the full tab record, or nothing is **Pending**.
- **Cross-feature use**: split-view and cross-link navigation reach this op by
  name only; features must not import each other's modules (CONTRACT §5:165-168).
- **Failure**: throw on invalid `bookId`/`page` (CONTRACT §2:106). A restored
  book that no longer exists should surface as a visible error tab, not a blank
  page (docs/tabs.md:146, 196) — how that is signalled over IPC is **Pending**.

## 4. Pending operational surface (proposed — not registered yet)

These are the operations needed to satisfy CONTRACT §9:221-222. **None is in the
contract; treat every name here as a proposal until verified against
`main/batch5/workspace-tabs/index.js`.**

| Proposed channel | Purpose | Acceptance clause it serves |
| --- | --- | --- |
| `batch5:workspace-tabs:state` | Full workspace snapshot including `status`, `dirty`, `active`. | list / restore / unsaved indicator |
| `batch5:workspace-tabs:create` | Add a tab (optionally `{ bookId, title, color, icon, groupId, pinned, index }`). Mirrors `TabModel.addTab` (tab-model.js:324-339). | unlimited tabs |
| `batch5:workspace-tabs:rename` | `{ id, title }`; clamp 120 chars (tab-model.js:23, 94-99). | rename |
| `batch5:workspace-tabs:setColor` | `{ ids, color }`; named palette or `#rrggbb` (tab-model.js:79-86, 367-378). | colour |
| `batch5:workspace-tabs:setIcon` | `{ ids, icon }`; closed vocabulary (tab-model.js:27, 380-388). | icon (base-layer control) |
| `batch5:workspace-tabs:setPinned` | `{ id, pinned }`; pinning clears `groupId` (tab-model.js:390-397). | pin |
| `batch5:workspace-tabs:move` | `{ id, toIndex }` / `{ id, delta }` (tab-model.js:435-450). | drag-reorder |
| `batch5:workspace-tabs:close` | `{ id }`; select the neighbour as `removeTab` does (tab-model.js:341-350). | close one |
| `batch5:workspace-tabs:closeOthers` | `{ id }`; pinned tabs survive (tab-model.js:452-459). | close others |
| `batch5:workspace-tabs:closeAll` | `{ keepPinned? }`; no equivalent exists in the observed model. | close all |
| `batch5:workspace-tabs:reopen` | Reopen from the recent stack (tab-model.js:569-580). | recent switching |
| `batch5:workspace-tabs:activate` | `{ id }`; sets `activeTabId` and `lastActiveAt` (tab-model.js:352-358). | active tab / recent switching |
| `batch5:workspace-tabs:group:list` | List groups. | group |
| `batch5:workspace-tabs:group:upsert` | Create/rename/recolor/collapse a group (tab-model.js:478-512). | group / collapse |
| `batch5:workspace-tabs:group:remove` | `{ id, closeTabs? }` (tab-model.js:546-565). | close group |
| `batch5:workspace-tabs:group:move` | `{ id, toGroupIndex }` (tab-model.js:514-528). | drag-reorder groups |
| `batch5:workspace-tabs:group:assign` | `{ ids, groupId }`; `null` dissolves (tab-model.js:530-544). | group |
| `batch5:workspace-tabs:setView` | `{ id, patch }`; `cleanView` bounds (tab-model.js:101-115, 399-404). | restore after restart |
| `batch5:workspace-tabs:setStatus` | `{ id, status, error }`; observed vocabulary plus pending `suspended` (tab-model.js:406-412). | lazy loading + suspend |
| `batch5:workspace-tabs:suspend` | `{ id }`; release parsed resources, persist `view` first. | lazy loading + suspend / resource policy |
| `batch5:workspace-tabs:resume` | `{ id }`; rehydrate on focus. | lazy loading + suspend / resource policy |
| `batch5:workspace-tabs:markDirty` | `{ id, dirty }`; per-tab unsaved flag (no field in the observed model). | unsaved indicator / unsaved-change guard |
| `batch5:workspace-tabs:guard` | `{ ids? }`; answer whether a destructive close needs confirmation. | unsaved-change guard |
| `batch5:workspace-tabs:restore` | Restore `b5_` state after restart; precedence vs `workspace.json` is unresolved. | restore after restart |

## 5. Return and error conventions

| Situation | Required behaviour | Source |
| --- | --- | --- |
| Invalid input | Throw (`fail(message, code)` from `main/batch5/contract.js:28-32` sets `err.code`, e.g. `EINVAL`). | CONTRACT §2:106; contract.js:34-45 |
| Expected benign failure | May return a plain value; envelope only if the operation is expected to fail benignly. | CONTRACT §2:105 |
| Unknown op | Reject with `Unknown batch5 op`. | CONTRACT §4:159-160 |
| Renderer call rejected | Degrade quietly, with an in-memory fallback where sensible. | CONTRACT §4:162-163 |
| Long-running call (OCR / AI) | Promise + `{ signal }` cancellation. | CONTRACT §2:102 |
| Cross-feature reference | Plain location object, normalized coordinates; no module imports. | CONTRACT §5:165-187 |

The `ok()` helper exists (`main/batch5/contract.js:24-26`) but is **not** the
default response shape for these handlers (CONTRACT §2:105). Do not assume an
`{ ok, data }` envelope without reading the landing implementation.

## 6. Verification checklist for the core/ui agents

- [ ] Every registered channel begins with `batch5:workspace-tabs:`.
- [ ] `list` and `openAt` are registered exactly once; no channel collides with
      another feature (CONTRACT §1.4:70-73, §2:107).
- [ ] Proposal names in §4 are confirmed or replaced; this table is updated.
- [ ] Renderer uses `ctx.bridge.call`, never `window.flipbook` directly
      (CONTRACT §3:139-141).
- [ ] Tests assert happy path, invalid input, idempotency/round-trip and
      preservation of pre-existing exports (CONTRACT §7:207-210).
