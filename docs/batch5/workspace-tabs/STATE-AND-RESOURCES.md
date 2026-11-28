# Tab lifecycle and resource policy

**Status: two-axis model derived from observed code; `suspended` and the
unsaved-change guard are pending.** The pre-existing model stores activation and
lifecycle on **different axes**: "active" is `ws.activeTabId`, not a status
value (`renderer/tabs/tab-model.js:124, 220-225`); lifecycle lives in
`tab.status`, whose observed vocabulary is
`idle | loading | ready | error | missing` (tab-model.js:131-149, 144).
Feature 41's brief adds `suspended`; that value is **not** in the observed
vocabulary and must be introduced by the Batch 5 layer (CONTRACT §9:221-222).

## 1. State machine

```mermaid
stateDiagram-v2
    [*] --> idle: addTab / createTab
    idle --> loading: setStatus('loading') on focus
    loading --> ready: parse complete
    loading --> error: parse failure
    ready --> suspended: suspend (PENDING) — persist view, release parse
    suspended --> loading: resume / re-focus (PENDING)
    suspended --> error: book vanished (PENDING)
    ready --> idle: close or reset
    error --> loading: explicit retry (no auto-retry loop)
    missing --> loading: book restored (PENDING)
    loading --> missing: bookId not found (PENDING)
    idle --> [*]: removeTab
    error --> [*]: removeTab
    missing --> [*]: removeTab
    suspended --> [*]: removeTab (PENDING)
```

Activation is orthogonal: any lifecycle state may be the active tab, but the
active tab is normally resumed first. Collapsing a group moves activation to the
first *reachable* tab (`setGroupCollapsed`, tab-model.js:499-512) and
`reachableTabs` excludes members of collapsed groups (tab-model.js:289-293).

## 2. State vocabulary

| State | Status | Meaning | Setter / evidence |
| --- | --- | --- | --- |
| `active` | Present (axis) | `ws.activeTabId === tab.id`. Stored once, never duplicated on the tab record. | `createWorkspace` (tab-model.js:119-129), `setActive` (352-358), `normalize` (220-225). |
| `idle` | Present | Tab exists but no document is mounted; the New Tab surface shows. `bookId: null` is valid here. | `createTab` default (tab-model.js:131-149, 144), docs/tabs.md:74-76. |
| `loading` | Present | Document parse in flight. | `setStatus` (tab-model.js:406-412). |
| `ready` | Present | Parsed and renderable. | Observed vocabulary (tab-model.js:144). |
| `error` | Present | Parse failed; reason in `tab.error`. The failed parse is not cached, so retry starts over. | tab-model.js:145; docs/tabs.md:193. |
| `missing` | Present | Restored book no longer exists; shows an explanatory error tab, not a blank page. | tab-model.js:144; docs/tabs.md:146, 196. |
| `suspended` | **Pending** | Tab kept in the strip with its view persisted but parsed resources released. Not in the observed vocabulary. | Feature brief, CONTRACT §9:221-222. |
| `dirty` | **Pending** | Per-tab unsaved indicator. No such field in `tab-model.js`. | CONTRACT §9:221-222. |

## 3. Transition rules

1. **Create** — `addTab` inserts at the requested index; a pinned tab goes in
   the front block and a grouped tab lands next to its group's members
   (tab-model.js:324-339). New tab status defaults to `idle`.
2. **Focus** — `setActive` updates `activeTabId` and `lastActiveAt`
   (tab-model.js:352-358). Batch 5 should trigger `idle → loading → ready` (or
   `suspended → loading → ready`) here; that wiring is **Pending**.
3. **Parse failure** — `loading → error`; store the reason in `error`. Other
   tabs are unaffected and the failure is not cached (docs/tabs.md:193).
4. **Suspend (Pending)** — persist `view` first (`setView` / cleanView bounds,
   tab-model.js:101-115, 399-404), then release the parsed document. Never
   discard the reading position: page, zoom and both scroll offsets are the tab's
   state (docs/tabs.md:104-112).
5. **Resume (Pending)** — re-focus a suspended tab; go through `loading`, not
   straight to `ready`, so a missing book can surface as `missing`.
6. **Close** — `removeTab` splices the tab and reassigns activation to the
   neighbour (tab-model.js:341-350). A grouped close with `closeTabs: true`
   takes the whole group (tab-model.js:546-565). A `dirty` tab must be guarded
   before removal (**Pending**).
7. **Reopen** — `pushRecent` snapshots the tab with a fresh id and bounds the
   stack to 12 (`MAX_RECENT`, tab-model.js:22, 569-580); reopening never restores
   the old id (tab-model.js:204).

## 4. Resource policy

"Unlimited tabs" is a product goal; the base layer already avoids duplicating
the expensive part:

- **One parse per book.** `DocumentRegistry` refcounts by `bookId`, so two tabs
  on one PDF share a parse and a network stream, and closing one does not close
  the other (docs/tabs.md:56-58, 197).
- **Bounded recents.** 12 entries maximum (tab-model.js:22, 199-211, 572).
- **Clamped view state.** `page` 1–100000, `zoom` 60–200, scroll offsets ≥ 0,
  title 120 chars (tab-model.js:20-23, 94-115).
- **Derived order.** `ws.tabs` is the only flat order; `layout()` inserts group
  chips and hides collapsed members (tab-model.js:13-16, 295-313).
- **Write suppression.** `signature(ws)` excludes timestamps so an unchanged
  workspace is not written again (tab-model.js:603-613; docs/tabs.md:134-139).
- **Crash safety.** `main/session.js` writes atomically with a one-generation
  backup (docs/tabs.md:118-126); `closedCleanly: false` marks a crash and is
  reported on next launch (docs/tabs.md:141-143).

**Pending policy decisions** (no numbers exist in the contract — do not invent
one in code or docs):

- LRU threshold and max simultaneously parsed documents.
- Whether `suspended` is persisted in `b5_tab.status` or derived on restore.
- Whether a background tab may stay `ready` when its pane is not visible.
- Precedence between the `b5_` tables and `workspace.json` on restore.
- Whether the unsaved-change guard blocks close, or closes and preserves a
  snapshot.

## 5. Unsaved indicator and guard (Pending)

The only observable unsaved signal is workspace-level: `savedAt` and
`closedCleanly` in `createWorkspace` / `toStorage` (tab-model.js:119-129, 615-625)
and the crash message described in docs/tabs.md:141-143. There is no per-tab
`dirty` flag and no guard in `renderer/tabs/tab-model.js`. Acceptance requires
both (CONTRACT §9:221-222), so the Batch 5 service must add them and the UI must
present a confirmation before a destructive close. Until that lands, claim this
criterion as **not met**.

## 6. Verification checklist

- [ ] `status` round-trips through `setStatus` for every vocabulary value.
- [ ] `suspended` tabs keep their `view` state across suspend/resume.
- [ ] Refcount semantics unchanged: two tabs, one parse (docs/tabs.md:197).
- [ ] Recent stack never exceeds 12 (tab-model.js:22).
- [ ] Collapsed group's active tab moves to a reachable tab (tab-model.js:499-512).
- [ ] Dirty tab close prompts and preserves work (Pending test to be authored
      under `test/batch5/workspace-tabs/` per CONTRACT §7).
