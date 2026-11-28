# Data dictionary — `b5_tab` and `b5_tab_group`

**Status: proposed schema, implementation pending.** No `b5_*` table has been
created on disk yet. The schema below is derived from the binding rules in
`docs/batch5/CONTRACT.md` §2:83-99 and from the shapes actually written by
`renderer/tabs/tab-model.js`. The core agent owns the final `migrate(db)`; where
this document proposes a column, it is marked **proposed** and must be
reconciled with that file when it lands.

## 1. Naming note (unresolved)

The feature brief names the table `b5_tab` (singular); CONTRACT §2:93-95 gives
`b5_tabs` (plural) as its example. Both are consistent with the required
`b5_` prefix and feature namespacing. This document uses `b5_tab` as the
canonical name per the brief and flags `b5_tabs` as the contract's example;
**do not assume either name is final** until `migrate(db)` is observed.

## 2. Rules that constrain every new table

From CONTRACT §2:89-99:

- `migrate(db)` receives the existing better-sqlite3 handle (`store._db`), must
  be idempotent, and must issue `CREATE TABLE IF NOT EXISTS` only. It must not
  `ALTER` any pre-existing table.
- Every new table has `id INTEGER PRIMARY KEY AUTOINCREMENT`,
  `created_at TEXT NOT NULL DEFAULT (datetime('now'))` and `updated_at TEXT`.
- Where a table points at an existing record it carries
  `book_id INTEGER REFERENCES books(id) ON DELETE SET NULL`.
- Complex values are stored as TEXT JSON with a documented schema.
- No I/O at require time; helpers come from `main/batch5/contract.js`
  (`ok`, `fail`, `asId`, `asString`, `asJson`, `clamp`, `uid`, `now`,
  `parsePageRef`, `jsonColumn`, `channel`) — that file is coordinator-owned and
  must not be duplicated or edited (CONTRACT §2:108-110).

SQLite column types below are **storage classes / intended discipline**, not
runtime enforcement: TEXT-affinity columns accept other values in SQLite. The
service layer is expected to normalise with the shared helpers
(`main/batch5/contract.js:24-65`) before any insert or update.

## 3. `b5_tab` (contract example: `b5_tabs`)

One row per tab instance, not per document. Two tabs on the same PDF produce two
rows with different `id` and the same `book_id` (tab-model.js:9-11, 131-137).

| Column | SQLite type | Null / default | Meaning | Source |
| --- | --- | --- | --- | --- |
| `id` | INTEGER | PK, AUTOINCREMENT | Local row key. Not the tab identity exposed to the renderer. | CONTRACT §2:96 |
| `created_at` | TEXT | NOT NULL DEFAULT `(datetime('now'))` | Creation timestamp (SQLite UTC `YYYY-MM-DD HH:MM:SS`). | CONTRACT §2:97 |
| `updated_at` | TEXT | nullable | Last mutation; application writes `now()` from `main/batch5/contract.js:73-75` (ISO-8601). | CONTRACT §2:97 |
| `book_id` | INTEGER | nullable, `REFERENCES books(id) ON DELETE SET NULL` | Library document. `NULL` is a real state: a New Tab with no document (tab-model.js:131-133). | CONTRACT §2:98; tab-model.js:137 |
| `tab_key` | TEXT | NOT NULL | **Proposed.** Stable external `tab.id` (`tab_<…>`) from `TabModel.createTab` (tab-model.js:63-67, 136). Keeps renderer identity independent of the integer PK. |
| `workspace_key` | TEXT | nullable | **Proposed.** Session/space scope so multiple workspaces do not collide. No value is defined by the contract. |
| `title` | TEXT | nullable | Custom name; `NULL` means "use the document's title" (docs/tabs.md:76; `normalizeTitle`, tab-model.js:94-99). Max 120 chars (tab-model.js:23). |
| `color` | TEXT | nullable | One of `red orange yellow green blue purple pink teal grey` or `#rrggbb` (tab-model.js:35-57, 79-92). |
| `icon` | TEXT | nullable | One of `books bookmark heart sparkles tag flask doc folder note clock`, else `NULL` (tab-model.js:27, 29-33). |
| `group_key` | TEXT | nullable | **Proposed.** Corresponds to `tab.groupId`; a pinned tab must have `NULL` here (tab-model.js:195-197, 394). If a FK to `b5_tab_group` is used instead, it must be `ON DELETE SET NULL`. |
| `pinned` | INTEGER | NOT NULL DEFAULT `0` | Boolean 0/1. Pinned tabs sort to the front and are not in a group (tab-model.js:390-397). |
| `position` | INTEGER | NOT NULL DEFAULT `0` | **Proposed.** Flat visual order, the persisted form of `ws.tabs` (tab-model.js:13-16). |
| `view_json` | TEXT | NOT NULL DEFAULT `'{}'` | JSON; shape below. Mirrors `TabModel.cleanView` (tab-model.js:101-115). Use `jsonColumn('view_json')` from `main/batch5/contract.js:105-107` if convenient. |
| `status` | TEXT | NOT NULL DEFAULT `'idle'` | Lifecycle state. Observed vocabulary `idle | loading | ready | error | missing` (tab-model.js:144); `suspended` is **Pending** (see STATE-AND-RESOURCES.md). |
| `error` | TEXT | nullable | Reason text for `error` / `missing` (tab-model.js:145). |
| `active` | INTEGER | NOT NULL DEFAULT `0` | **Proposed.** Boolean 0/1 mirror of `ws.activeTabId === tab.id` (tab-model.js:124, 220-225). Exactly one row per workspace should be 1. |
| `dirty` | INTEGER | NOT NULL DEFAULT `0` | **Proposed.** Boolean 0/1 per-tab unsaved indicator. **No such field exists in `tab-model.js`**; acceptance requires it (CONTRACT §9:221-222). |
| `last_active_at` | TEXT | nullable | ISO-8601, from `tab.lastActiveAt` (tab-model.js:147, 356). |

### `view_json` shape

```json
{
  "page": 1,
  "zoom": 100,
  "scrollTop": 0,
  "scrollLeft": 0,
  "viewMode": "book",
  "flipSpeed": "normal"
}
```

Bounds are the observed model constants: `page` 1–100000 and rounded
(tab-model.js:106), `zoom` 60–200 and rounded (tab-model.js:20-21, 107),
`scrollTop` / `scrollLeft` ≥ 0 (tab-model.js:108-109), `viewMode` ∈
`book | single | double | scroll | grid`, `flipSpeed` ∈
`slow | normal | quick | instant` (tab-model.js:103-104, 112-113). A row created
without a view should store an object produced by `cleanView({})`, not an empty
object, even if the column default is `'{}'`.

### Location reference (shared across Batch 5)

`openAt` and every cross-feature location use the plain object in CONTRACT §5:184-187:

```json
{
  "bookId": 42,
  "page": 7,
  "chapter": "Introduction",
  "section": "2.1",
  "quote": "verbatim stored passage",
  "rect": { "x": 0.12, "y": 0.34, "w": 0.5, "h": 0.08 },
  "note": "optional note"
}
```

Rect coordinates are **normalized 0..1 relative to the original PDF page** so
they survive zoom and resize (CONTRACT §5:186-187); never store current-zoom
pixels. `parsePageRef` in `main/batch5/contract.js:77-103` clamps `x/y/w/h` to
0..1, caps `w` at `1-x` and `h` at `1-y`, caps `page` at 1..1000000, `quote` and
`note` at 20000 chars, and drops the whole `rect` if any component is absent.

## 4. `b5_tab_group`

One row per group; no `book_id` column because a group does not point at a book
(CONTRACT §2:98 applies only where it does).

| Column | SQLite type | Null / default | Meaning | Source |
| --- | --- | --- | --- | --- |
| `id` | INTEGER | PK, AUTOINCREMENT | Local row key. | CONTRACT §2:96 |
| `created_at` | TEXT | NOT NULL DEFAULT `(datetime('now'))` | Creation timestamp. | CONTRACT §2:97 |
| `updated_at` | TEXT | nullable | Last mutation. | CONTRACT §2:97 |
| `group_key` | TEXT | NOT NULL | **Proposed.** External `group.id` (`grp_<…>`), minted by `TabModel.createGroup` (tab-model.js:61-67, 151-159). |
| `workspace_key` | TEXT | nullable | **Proposed.** Same scope as `b5_tab.workspace_key`. |
| `name` | TEXT | NOT NULL DEFAULT `'New Group'` | Display name; `createGroup` falls back to `'New Group'` (tab-model.js:154). |
| `color` | TEXT | NOT NULL DEFAULT `'blue'` | Named colour or `#rrggbb`; `createGroup` defaults to `blue` (tab-model.js:155). |
| `collapsed` | INTEGER | NOT NULL DEFAULT `0` | Boolean 0/1. Collapse hides members in `layout()` but keeps them in the model (tab-model.js:295-313, 499-512). |
| `position` | INTEGER | NOT NULL DEFAULT `0` | **Proposed.** Group order; `moveGroup` reorders both groups and the tab block (tab-model.js:514-528). |

## 5. JSON in the existing session file (for mapping)

`TabModel.toStorage` (tab-model.js:615-625) writes this shape to the file owned
by `main/session.js` (docs/tabs.md:118-126). Batch 5 must read it without
changing it; the mapping between it and the `b5_` tables is a **Pending**
service decision.

```json
{
  "version": 1,
  "savedAt": "2026-11-26T00:00:00.000Z",
  "closedCleanly": true,
  "activeTabId": "tab_...",
  "groups": [
    { "id": "grp_...", "name": "Papers", "color": "blue", "collapsed": false, "createdAt": "..." }
  ],
  "tabs": [
    {
      "id": "tab_...",
      "bookId": "42",
      "title": null,
      "color": "blue",
      "icon": "doc",
      "groupId": null,
      "pinned": false,
      "view": { "page": 1, "zoom": 100, "scrollTop": 0, "scrollLeft": 0, "viewMode": "book", "flipSpeed": "normal" },
      "status": "idle",
      "error": null,
      "createdAt": "...",
      "lastActiveAt": "..."
    }
  ],
  "recent": [
    { "tab": { "...": "tab shape with a fresh id" }, "closedAt": "...", "index": 0 }
  ]
}
```

Notes for the mapping:

- `bookId` is a **string** in `createTab` (tab-model.js:137) but `parsePageRef`
  normalises it through `asId` to a number (`main/batch5/contract.js:82`).
  Decide and document one direction; do not let the two disagree.
- `recent` is bounded to 12 (`MAX_RECENT`, tab-model.js:22, 199-211, 569-574).
  Persisting recents into `b5_` tables is **Pending**.
- `signature(ws)` (tab-model.js:603-613) intentionally excludes timestamps so
  an unchanged workspace is not rewritten (docs/tabs.md:134-139). The Batch 5
  writer should preserve that property.
- `normalize(input)` degrades corrupt input to an empty workspace rather than
  throwing (tab-model.js:172-177, 178-227); Batch 5 reads should behave the
  same way.

## 6. Column-to-field quick map

| TabModel field | `b5_tab` column | Status |
| --- | --- | --- |
| `tab.id` | `tab_key` | Proposed |
| `tab.bookId` | `book_id` | Contract rule + observed field |
| `tab.title` | `title` | Observed field |
| `tab.color` | `color` | Observed field |
| `tab.icon` | `icon` | Observed field |
| `tab.groupId` | `group_key` | Proposed |
| `tab.pinned` | `pinned` | Observed field |
| `tab.view` | `view_json` | Observed field |
| `tab.status` | `status` | Observed field (`suspended` pending) |
| `tab.error` | `error` | Observed field |
| `tab.lastActiveAt` | `last_active_at` | Observed field |
| `ws.activeTabId === tab.id` | `active` | Proposed |
| — (no field) | `dirty` | Pending — acceptance requires it |
| flat `ws.tabs` index | `position` | Proposed |

## 7. Verification checklist for the core agent

- [ ] `migrate(db)` is idempotent and uses `CREATE TABLE IF NOT EXISTS` only.
- [ ] No pre-existing table is `ALTER`ed (CONTRACT §2:92).
- [ ] Final table names recorded here (resolve `b5_tab` vs `b5_tabs`).
- [ ] `view_json` round-trips through `cleanView` bounds.
- [ ] `book_id ON DELETE SET NULL` behaves as documented.
- [ ] `dirty` and `suspended` exist if acceptance is claimed as met.
