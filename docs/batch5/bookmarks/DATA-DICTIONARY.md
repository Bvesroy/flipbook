# Data dictionary — `b5_bookmark` and `b5_bookmark_folder`

**Status: proposed schema, implementation pending.** No `b5_*` table for
feature 48 had been created at authoring time. This schema is derived from the
binding rules in [`docs/batch5/CONTRACT.md:92-99`](../CONTRACT.md), from the
location-reference contract at [`CONTRACT.md:184-187`](../CONTRACT.md), and from
the legacy `bookmarks` table actually present in `main/store.js:122-129`. The
core agent owns the final `migrate(db)`; every **MANUAL** column below must be
reconciled with that file when it lands.

| Marker | Meaning |
| --- | --- |
| **CONTRACT** | Fixed or directly required by `docs/batch5/CONTRACT.md`; cited by line. |
| **MANUAL** | Proposed by this manual for the core agent; verify on implementation. |
| **PENDING** | Required by feature 48 acceptance but not observed at authoring time. |

## 1. Naming note (unresolved)

The contract names **`b5_bookmark`** in its table-list example
([`CONTRACT.md:95`](../CONTRACT.md)) and requires all new tables to be `b5_`-prefixed
and feature-namespaced ([`CONTRACT.md:92`](../CONTRACT.md)). It does **not** name a
folder table. This document uses `b5_bookmark_folder` as the canonical folder
table name per the feature brief; **do not assume it is final** until
`migrate(db)` is observed. The legacy `bookmarks` table name is unchanged and
must not be reused for Batch 5 data.

## 2. Rules that constrain every new table

From [`CONTRACT.md:89-99`](../CONTRACT.md):

- `migrate(db)` receives the existing better-sqlite3 handle (`store._db`), must
  be idempotent, and must issue `CREATE TABLE IF NOT EXISTS` only. It must not
  `ALTER` any pre-existing table — in particular, not the legacy `bookmarks`
  table or its `UNIQUE (book_id, page)` index (`main/store.js:129`).
- Every new table has `id INTEGER PRIMARY KEY AUTOINCREMENT`,
  `created_at TEXT NOT NULL DEFAULT (datetime('now'))` and `updated_at TEXT`.
- Where a table points at an existing record it carries
  `book_id INTEGER REFERENCES books(id) ON DELETE SET NULL`.
- Complex values are stored as TEXT JSON with a documented schema (§4–§6).
- No I/O at require time. Helpers come from
  [`main/batch5/contract.js:113-127`](../../../main/batch5/contract.js)
  (`ok`, `fail`, `asId`, `asString`, `asJson`, `clamp`, `uid`, `now`,
  `parsePageRef`, `jsonColumn`, `channel`, `FEATURES`); that file is
  coordinator-owned and must not be duplicated or edited.

SQLite column types below are **storage classes / intended discipline**, not
runtime enforcement: TEXT-affinity columns accept other values in SQLite. The
service must normalize inputs with the shared helpers before insert/update.

## 3. Columns

### 3.1 `b5_bookmark`

One row per bookmark. Unlike the legacy table there is no required
`UNIQUE (book_id, page)` constraint: several named marks may exist on one page.

| Column | SQLite type | Null / default | Meaning | Source |
| --- | --- | --- | --- | --- |
| `id` | INTEGER | PK, AUTOINCREMENT | Local row key. | CONTRACT §2:96 |
| `created_at` | TEXT | NOT NULL DEFAULT `(datetime('now'))` | Creation timestamp (SQLite UTC `YYYY-MM-DD HH:MM:SS`). | CONTRACT §2:97 |
| `updated_at` | TEXT | nullable | Last mutation; application writes `now()` (ISO-8601) from `main/batch5/contract.js:73-75`. | CONTRACT §2:97 |
| `book_id` | INTEGER | nullable, `REFERENCES books(id) ON DELETE SET NULL` | Document the mark belongs to. `NULL` after the book is deleted; the content survives but the anchor is stale. | CONTRACT §2:98 |
| `key` | TEXT | NOT NULL | **MANUAL.** Stable external bookmark key (`bm_<…>`) from `uid('bm')`, so a renderer id is independent of the integer PK. | MANUAL |
| `label` | TEXT | nullable | **MANUAL.** User-visible name. `NULL`/empty → generated `Page N` (same fallback as `main/store.js:1928`). Normalized with `asString` (whitespace collapsed, trimmed, length-capped) at `main/batch5/contract.js:41-46`. | MANUAL + shared helper |
| `color` | TEXT | nullable | **MANUAL.** Palette id (`red orange yellow green blue purple pink teal grey`, from `renderer/tabs/tab-model.js:35-57`) or a validated `#rrggbb`. Reject out-of-vocabulary values. | MANUAL |
| `kind` | TEXT | NOT NULL DEFAULT `'page'` | **MANUAL.** Closed enum `page \| chapter \| equation \| figure \| reference` — the five mark types in feature 48. Unknown values must be rejected on upsert. | MANUAL |
| `folder_id` | INTEGER | nullable, `REFERENCES b5_bookmark_folder(id) ON DELETE SET NULL` | **MANUAL.** Filed folder; `NULL` means unfiled. Deleting a folder unfiles the mark rather than deleting it. | MANUAL |
| `page` | INTEGER | nullable | **MANUAL.** One-based page of the **original** PDF. `parsePageRef` rounds and clamps to `1..1000000` (`main/batch5/contract.js:83`). | MANUAL + shared helper |
| `anchor` | TEXT JSON | NOT NULL DEFAULT `'{}'` | **MANUAL.** Normalized location reference (§4). Use `jsonColumn('anchor')` if convenient. | MANUAL |
| `target` | TEXT JSON | NOT NULL DEFAULT `'{}'` | **MANUAL.** Cross-document navigation target (§5), used when the destination `bookId` differs from `book_id`. | MANUAL |
| `tags` | TEXT JSON | NOT NULL DEFAULT `'{}'` | **MANUAL.** `{version, tags:[{id,label}]}` (§6). | MANUAL |
| `note` | TEXT | nullable | **MANUAL.** Plain-text user note, capped at 20 000 chars by the same rule `parsePageRef` applies to free text (`main/batch5/contract.js:86-88`). Distinct from feature 44 `b5_note` and the legacy `notes` table. | MANUAL |
| `visits_json` | TEXT JSON | NOT NULL DEFAULT `'[]'` | **MANUAL.** Bounded, append-only array of visit records (§7); per-bookmark history. Readers must tolerate `'{}'` as empty. | MANUAL |
| `last_visited_at` | TEXT | nullable | **MANUAL.** ISO-8601 timestamp of the most recent `navigate`; drives "recent". Written by navigate only, never by a content-only upsert. | MANUAL |
| `visit_count` | INTEGER | NOT NULL DEFAULT `0` | **MANUAL.** Monotonic count of navigations; never decremented by rollback of a view. | MANUAL |

Indexes proposed (**MANUAL**, verify on implementation):
`CREATE INDEX IF NOT EXISTS idx_b5_bookmark_book_page ON b5_bookmark(book_id, page)`;
`idx_b5_bookmark_folder ON b5_bookmark(folder_id)`;
`idx_b5_bookmark_recent ON b5_bookmark(last_visited_at DESC)`. Do not create a
unique `(book_id, page)` index — that would reproduce the legacy one-mark-per-page
limitation.

### 3.2 `b5_bookmark_folder`

One row per folder; supports the subject/course/project/topic schemes in the
feature manual §3. There is deliberately **no `book_id` column**: a folder does
not point at a book, so the CONTRACT §2:98 rule does not apply.

| Column | SQLite type | Null / default | Meaning | Source |
| --- | --- | --- | --- | --- |
| `id` | INTEGER | PK, AUTOINCREMENT | Local row key. | CONTRACT §2:96 |
| `created_at` | TEXT | NOT NULL DEFAULT `(datetime('now'))` | Creation timestamp. | CONTRACT §2:97 |
| `updated_at` | TEXT | nullable | Last mutation. | CONTRACT §2:97 |
| `key` | TEXT | NOT NULL | **MANUAL.** Stable external folder key (`bf_<…>`) from `uid('bf')`. | MANUAL |
| `parent_id` | INTEGER | nullable, `REFERENCES b5_bookmark_folder(id) ON DELETE SET NULL` | **MANUAL.** Self-parent for nesting; `NULL` is a top-level folder. Deleting a parent keeps children and promotes them to top level. A cycle must be rejected by the service. | MANUAL |
| `name` | TEXT | NOT NULL DEFAULT `'New Folder'` | **MANUAL.** Display name, `asString`-normalized. | MANUAL |
| `kind` | TEXT | NOT NULL DEFAULT `'custom'` | **MANUAL.** Closed enum `subject \| course \| project \| topic \| custom` — the four required organization schemes plus a fallback. | MANUAL |
| `color` | TEXT | nullable | **MANUAL.** Same palette/`#rrggbb` rule as `b5_bookmark.color`. | MANUAL |
| `position` | INTEGER | NOT NULL DEFAULT `0` | **MANUAL.** Sibling order within the same `parent_id`. | MANUAL |

## 4. `anchor` — location reference JSON

`anchor` stores the shared location object from
[`CONTRACT.md:184-187`](../CONTRACT.md) verbatim after normalization by
`parsePageRef` ([`main/batch5/contract.js:77-103`](../../../main/batch5/contract.js)):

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

Normalization rules (**CONTRACT** / shared helper):

- `bookId` → `asId` (non-negative integer or `null`); `page` → integer `1..1000000`;
  `chapter` / `section` → `asString(..., 500)`; `quote` / `note` → plain text
  capped at 20 000 chars.
- `rect.x/y/w/h` are clamped to `[0,1]`, with `w <= 1 - x` and `h <= 1 - y`.
  A rect missing any component is dropped entirely rather than completed with
  zeros.
- Coordinates are **normalized 0..1 relative to the original PDF page**, never
  current-zoom pixels, so the mark survives zoom, resize and split panes
  ([`CONTRACT.md:186-187`](../CONTRACT.md)).
- A chapter mark may carry no `rect`; an equation or figure mark should carry
  one; a reference mark may carry a `quote` only. `quote` must be verbatim
  stored text, never AI prose (**CONTRACT** §6 —
  [`CONTRACT.md:189-199`](../CONTRACT.md)).

## 5. `target` — cross-document navigation JSON

**MANUAL** shape; the core must preserve it explicitly because `parsePageRef`
drops unknown fields:

```json
{
  "bookId": 43,
  "page": 112,
  "chapter": "Bayesian inference",
  "section": "3.2",
  "quote": "verbatim stored passage",
  "rect": { "x": 0.2, "y": 0.5, "w": 0.3, "h": 0.06 },
  "note": "see also",
  "pane": "right"
}
```

- All fields except `pane` are the location-reference fields in §4 and follow
  the same normalization/clamping.
- `pane` is **MANUAL** and maps to the `pane` argument of
  `batch5:workspace-tabs:openAt` ([`CONTRACT.md:173`](../CONTRACT.md)); accept
  only values the split-view feature understands — **VERIFY** its vocabulary.
- "Cross-document" means `target.bookId !== book_id`. A same-document jump may
  use `anchor` directly and leave `target` empty.
- Navigation writes `last_visited_at`, increments `visit_count` and appends to
  `visits_json`; it never changes `anchor`, `target`, `label` or `note`.

## 6. `tags` JSON

```json
{
  "version": 1,
  "tags": [
    { "id": "subject_math", "label": "subject:math" },
    { "id": "topic_bayes", "label": "topic:bayes" },
    { "id": "to-reread", "label": "to reread" }
  ]
}
```

- `label` is trimmed and de-duplicated case-insensitively; `id` is a stable
  slug so a rename does not break a filter.
- Readers must tolerate a legacy plain string array (`["math", "bayes"]`)
  and normalize it on read (**MANUAL** defensive read).
- Tags are the many-to-many axis for the four organization schemes; `folder_id`
  is the single hierarchical home.

## 7. `visits_json` JSON

```json
[
  { "at": "2026-11-26T10:00:00.000Z", "from": 42, "to": 43, "page": 112 },
  { "at": "2026-11-26T09:31:00.000Z", "from": null, "to": 42, "page": 7 }
]
```

- Ordered newest-first; bounded by a documented cap (**MANUAL** proposal: 50
  entries) so the column cannot grow without limit.
- `from` / `to` are book ids (nullable), `page` is the destination page, `at` is
  ISO-8601. The record is an audit of navigations, not reading progress.
- A library-wide navigation history may need a separate `b5_bookmark_visit`
  table; it is **PENDING / VERIFY** and is not guaranteed by the contract.
- Do not confuse this with reading history `reading_history`, which is PRESENT
  (`main/store.js:1082-1099`, methods `main/store.js:1898-1920`) and is owned by
  the reading subsystem.

## 8. Assembled row examples

`b5_bookmark` — a cross-document figure mark:

```json
{
  "id": 41,
  "book_id": 42,
  "key": "bm_l0_9f3a",
  "label": "Comparison plot",
  "color": "blue",
  "kind": "figure",
  "folder_id": 7,
  "page": 7,
  "anchor": {
    "bookId": 42, "page": 7, "chapter": "Results", "section": "2.1",
    "quote": "", "rect": { "x": 0.31, "y": 0.44, "w": 0.28, "h": 0.21 }, "note": null
  },
  "target": {
    "bookId": 43, "page": 112, "chapter": "Discussion", "section": "3.2",
    "quote": "verbatim stored passage",
    "rect": { "x": 0.2, "y": 0.5, "w": 0.3, "h": 0.06 },
    "note": "see also", "pane": "right"
  },
  "tags": { "version": 1, "tags": [{ "id": "project_lit-review", "label": "project:lit-review" }] },
  "note": "Reuse in the review section.",
  "visits_json": [{ "at": "2026-11-26T10:00:00.000Z", "from": 42, "to": 43, "page": 112 }],
  "last_visited_at": "2026-11-26T10:00:00.000Z",
  "visit_count": 1,
  "created_at": "2026-11-26 09:58:00",
  "updated_at": "2026-11-26 10:00:00"
}
```

`b5_bookmark_folder` — a course folder:

```json
{
  "id": 7,
  "key": "bf_l0_2c81",
  "parent_id": null,
  "name": "STAT 510 — Asymptotics",
  "kind": "course",
  "color": "purple",
  "position": 0,
  "created_at": "2026-11-26 09:55:00",
  "updated_at": null
}
```

## 9. Mapping to the legacy `bookmarks` table

| Legacy (`main/store.js:122-129`) | Batch 5 | Note |
| --- | --- | --- |
| `id` | `b5_bookmark.id` / `key` | New rows get their own ids; do not reinterpret legacy ids. |
| `book_id NOT NULL ... ON DELETE CASCADE` | `book_id nullable ... ON DELETE SET NULL` | Deliberate divergence: the mark survives its book. |
| `page` | `b5_bookmark.page` + `anchor.page` | Keep them consistent on upsert. |
| `label` | `b5_bookmark.label` | Legacy labels are single-line names; new names are not unique per page. |
| `created_at` | `b5_bookmark.created_at` | Same SQLite default. |
| `UNIQUE (book_id, page)` | *(no equivalent)* | One named mark per page is a legacy limitation, not a Batch 5 rule. |
| — | `kind`, `color`, `folder_id`, `anchor`, `target`, `tags`, `note`, `visits_json`, `last_visited_at`, `visit_count` | New capabilities; no legacy counterpart. |

No importer/backfill is defined by the contract. If one is added it must be
additive, opt-in and idempotent: create `b5_bookmark` rows from legacy rows
without deleting or editing the legacy rows, and never overwrite a user label.
Until such an importer is confirmed, do not present legacy marks as Batch 5
marks (**PENDING / VERIFY**).

## 10. Verification checklist for the core agent

- [ ] `migrate(db)` is idempotent and uses `CREATE TABLE IF NOT EXISTS` only.
- [ ] No pre-existing table is `ALTER`ed; legacy `bookmarks` and its unique
      index are untouched.
- [ ] Final table names recorded here (`b5_bookmark`; resolve
      `b5_bookmark_folder`).
- [ ] `book_id ... ON DELETE SET NULL` and `folder_id ... ON DELETE SET NULL`
      behave as documented.
- [ ] `anchor` and `target` round-trip through `parsePageRef` bounds; rect
      coordinates are normalized 0..1 on the original page.
- [ ] `kind` and `folder.kind` enums reject unknown values.
- [ ] `tags`, `visits_json` readers tolerate `'{}'` / `'[]'` and legacy plain
      string arrays.
- [ ] `visits_json` is bounded (cap documented in code) and appended only by
      `navigate`.
- [ ] Upsert/remove/list are covered by happy path, invalid input, persistence
      round-trip and a preservation assertion
      (`node --test test/batch5/bookmarks/*.test.js`).
