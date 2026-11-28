# Batch 2 — Migration / additive-schema review

**Verdict: PASS (expand-only).** `main/research-lab/schema.js` is additive; no older DB is broken.

## Verified
- DDL (`schema.js:26-170`) contains 21 `CREATE` statements and 21 `IF NOT EXISTS` — every table (`:30,48,66,97,113,124,138,151,162`) and every index (`:43,44,62,90-93,110,135,147,159,169`) is guarded.
- No `ALTER TABLE`, `DROP`, `RENAME`, or column change anywhere in `main/research-lab/`; `PRAGMA user_version` never touched (`schema.js:20`). Version lives in a `library_state` key (`schema.js:19,24`).
- Live in-memory check (Electron-as-node): `ensureSchema()` twice → all 9 tables present, sentinel row preserved, marker `1`, `user_version` still `0`.
- Older DB opens safely: `store.js` creates its own tables with `IF NOT EXISTS` (`main/store.js:152`), reads `library_state` by key/prefix (`store.js:1411,1417`), and its `sqlite_master` probes are named lookups only (`store.js:835,893,908,966,1015`) — no exact table-set check. Extra `lab_*` tables and one extra state key are ignored; full export (`store.js:3658`) still returns them as plain strings.

## Hazards (file:line)
1. `schema.js:183-188` — **content write to an existing table**: `INSERT`/`UPDATE` on `library_state`, owned by `main/store.js`, contradicts the "read-only from this module" claim at `schema.js:11-13`. Not structural DDL, but the key surfaces in `statePrefix('')` (`store.js:1417`) and export (`store.js:3658`). Failure is swallowed (`schema.js:189-192`), so a minimal DB without `library_state` still works.
2. `schema.js:180` — `db.exec(DDL)` is not wrapped in a transaction: a mid-script failure leaves partial tables; retry is safe via `IF NOT EXISTS`, but creation is not atomic.
3. `schema.js:97,124` vs `:113` — forward FK references to `lab_projects` created later; legal at CREATE time, but future teardown with `PRAGMA foreign_keys=ON` must drop children first.
4. `schema.js:186-188` — version marker only ratchets upward; future column additions cannot use `ALTER`, so they must be new `IF NOT EXISTS` tables/columns at create time. Note SQLite strips `IF NOT EXISTS` from stored `sqlite_master.sql`, so auditing that catalog instead of source gives false positives.
