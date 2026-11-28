# Contract: "Category" sort in All Books

**Phase 1 — interface lock. Read-only analysis; no source files were changed.**

## 1. Goal
In **All Books**, the user can select **Category** in the existing *Sort by* menu. Books are
grouped/ordered by the name of a category they belong to; uncategorized books come last in
both directions; the existing **Ascending / Descending** order control still governs the
direction of category names within each group.

## 2. Scope (renderer)
- Add exactly one line to `#sortMenu` in `renderer/index.html:746-755`, immediately **after**
  the Title button (`renderer/index.html:748`):
  ```html
  <button class="menuitem" data-sort="category">Category</button>
  ```
- **No change** to `renderer/app.js:1058-1069`: the delegated `[data-sort]` click handler already
  calls `Store.setSort(btn.dataset.sort)` with any value, then re-renders via `loadView()`.
- **No change** to `renderer/store.js:103-111` (`setSort`) or `:113-121` (`setSortOrder`):
  `sort` is persisted verbatim as `flipbook.sort` and passed through as `{sort, order}`.
- **No new IPC channel.** Reuse `library:all`.

## 3. Backend (main/store.js)
Special-case in `listAll({ sort, order, limit, offset })` at `main/store.js:2783-2787`.
Do **not** modify `getOrderBy` (`main/store.js:644-683`) or any other store method —
`getOrderBy(sort, order)` has no `category` case, and adding one there would leak the
correlated subquery into every caller of `getOrderBy` (favorites, home sections, etc.).

```js
listAll({ sort = 'created_at', order = null, limit, offset } = {}) {
  if (sort === 'category') {
    const isAsc = order == null || String(order).toLowerCase() === 'asc';
    const dir = isAsc ? 'ASC' : 'DESC';
    const sql = `SELECT books.*, (
        SELECT c.name FROM book_categories bc
        JOIN categories c ON c.id = bc.category_id
        WHERE bc.book_id = books.id
        ORDER BY c.name COLLATE NOCASE ASC LIMIT 1
      ) AS sort_category
      FROM books
      ORDER BY (sort_category IS NULL), sort_category COLLATE NOCASE ${dir},
               books.title COLLATE NOCASE ASC
      ${limitSql(limit, offset)}`;
    return prepareCached(sql).all();
  }
  const orderBy = getOrderBy(sort, order);
  const sql = `SELECT * FROM books ${orderBy} ${limitSql(limit, offset)}`;
  return prepareCached(sql).all();
},
```

- Deterministic category choice: the alphabetically first category name (`COLLATE NOCASE`,
  `LIMIT 1`) for books with multiple categories.
- `(sort_category IS NULL)` sorts `0` before `1`, so **uncategorized books are last in both
  directions** — the `dir` applies only to `sort_category` values.
- Default for `sort === 'category'` when `order` is null is **ASC** (via `isAsc` above),
  unlike the general `created_at` default; explicit `order = 'desc'` gives `DESC`.
- `books.title COLLATE NOCASE ASC` is the stable tie-break inside a category group.
- `limitSql(limit, offset)` (`main/store.js:640-642`) must remain in the query so windowing
  is honored. Schema support confirmed: `categories(id, name, …)` at `main/store.js:80-92`,
  `book_categories(book_id, category_id, …)` with both indexes at `main/store.js:114-121`.
- `SELECT books.*, … AS sort_category` adds one extra column to returned rows; this is
  additive and does not alter any existing book field.

## 4. IPC
`main/ipc.js:1244-1247`: `ipcMain.handle('library:all', …)` calls
`store.listAll(opts || {})` whenever `opts.query == null`, so `{sort:'category', order, limit, offset}`
reaches the new branch unchanged. `withThumbUrls(rows, variant)` (`main/ipc.js:~1190-1223`)
iterates the array in place to attach thumb metadata and preserves array order; it neither
re-sorts nor drops the `sort_category` column.
**No changes to `main/ipc.js` or `preload.js`.**

## 5. Tests
New `test/category-sort.test.js`, using `createStore(':memory:')`, asserting:
1. Category grouping — books with multiple categories appear under their alphabetically
   first category name; ordering within a group is by title.
2. Uncategorized books are last for both `order:'asc'` and `order:'desc'`; category-name
   direction flips with `order` while the uncategorized tail does not.
3. `limit` (and `offset`) is honored in the category sort (window applied in SQL).
4. Non-regression: `sort:'title'` and `sort:'created_at'` results are unchanged from the
   existing `getOrderBy` behavior.
Run with the repo's Electron-as-node runner (better-sqlite3 is built against Electron ABI).

## 6. Docs
Add a user-facing note in `docs/category-sort.md`: how to pick Category, which category is
used for multi-category books, uncategorized-last behavior, and that Ascending/Descending
still applies.

## 7. Invariants
Never touch `renderer/leon-vasari-effects.css/js`, their links in `renderer/index.html`,
`renderer/panelui-components.css`, `renderer/panelui.js`, the settings ecosystem/tests, or
`renderer/tabs/document-pane.js` (St.PageFlip must stay unblocked). This is an additive menu
button plus one guarded branch in `listAll`. **Relaunch the app after implementation** for the
renderer/menu change to take effect.
