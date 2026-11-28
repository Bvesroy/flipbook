# Batch 4 — Book Intelligence: Migration & Rollback Notes

Scope: the `bi_*` table family created by `main/bookintel/schema.js`. This document records
what the migration is, why it is safe to run against a live Flipbook database, how it is
backed up and restored, and exactly how to undo it. It is descriptive — no agent in this
batch is authorised to run destructive DDL (see `docs/bookintel/AGENT-CONTRACT.md:10-24`).

## 1. Strategy: additive expand-only

The migration is the **expand** phase of an expand/contract sequence, and only that phase.
Every statement in the kernel schema is `CREATE TABLE IF NOT EXISTS` or `CREATE INDEX IF
NOT EXISTS` inside a single `ensureBookIntelSchema(db)` call
(`main/bookintel/schema.js:3-9`, `main/bookintel/schema.js:10-224`). Consequences:

- **No existing table is altered, renamed or dropped.** There is no `ALTER TABLE`, no
  `DROP`, no column rename anywhere in the kernel (`main/bookintel/schema.js:3-4`). The
  agent contract makes this absolute for all of Batch 4 (`docs/bookintel/AGENT-CONTRACT.md:23-24`).
- **No existing row is rewritten.** The only pre-existing table touched at all is none:
  `bi_meta` is new. The `books` table is never read or written by the kernel or the backup
  module (`main/bookintel/backup.js:6-8`, `main/bookintel/backup.js:104`).
- **Re-running is a no-op.** `CREATE ... IF NOT EXISTS` makes schema creation idempotent;
  `schema_version` is seeded only when missing (`main/bookintel/schema.js:237-242`), so a
  restart never overwrites a persisted version.
- **One connection, no new database file.** `createBookIntelStore` calls
  `ensureBookIntelSchema` on the app's shared `better-sqlite3` handle
  (`main/bookintel/store.js:8-11`); feature modules add their own additive schema through
  that same handle (`docs/bookintel/AGENT-CONTRACT.md:89-91`).
- **Backfill / dual-write:** not applicable at introduction. There are no legacy BookIntel
  columns to backfill and no old readers to dual-write against — every `bi_*` row starts
  empty and is populated by its owning feature module.
- **Migrate callers:** done additively by the integration agent registering new IPC,
  preload and renderer entry points (`docs/bookintel/AGENT-CONTRACT.md:46-49`,
  `docs/bookintel/API-MAP.md:45-89`). Existing subsystems keep their own tables and code.
- **Contract:** deliberately deferred. BookIntel introduced no legacy structure to remove,
  so there is nothing to contract today; the contract step is documented as rollback
  (§5) rather than executed.

Schema version is `1` (`main/bookintel/schema.js:5`) and is exported as the payload
`version` (`main/bookintel/backup.js:179`). Import refuses any other version
(`main/bookintel/backup.js:61-79`).

## 2. Tables and their purpose

All names are fixed by the contract (`docs/bookintel/AGENT-CONTRACT.md:118-166`).
Definitions are in `main/bookintel/schema.js`.

| Table | Definition | Purpose |
|---|---|---|
| `bi_documents` | `schema.js:10-24` | One row per library book that has been scanned: fingerprint, document type, language, scan status/confidence, metadata, untouched original metadata, user overrides, version, timestamps. `book_id` is `UNIQUE`. |
| `bi_metadata_sources` | `schema.js:27-36` | Provenance ledger for each metadata field: value, source, reliability, confidence and observation time. Enables "where did this fact come from". |
| `bi_relations` | `schema.js:39-50` | Inter-document relations (edition, translation, volume, …) with evidence JSON, inferred/confirmed status, and a `UNIQUE(document_a, document_b, relation_type)` dedupe key. |
| `bi_book_dna` | `schema.js:52-61` | Per-document DNA profile: separate extracted, interpreted and user-corrected JSON blobs, confidence and model version. `document_id` is `UNIQUE`. |
| `bi_structure_nodes` | `schema.js:63-77` | Document outline / TOC tree: `parent_id`, kind, page range, ordering, level, evidence, summary and concept list. |
| `bi_passages` | `schema.js:80-92` | Indexed text chunks with node/page/kind, concepts, an `embedding` BLOB and confidence; deduplicated by `UNIQUE(document_id, node_id, page, kind, text_hash)`. |
| `bi_figures` | `schema.js:95-108` | Figures, diagrams and tables: image path, caption, nearby text, OCR text and table JSON. |
| `bi_equations` | `schema.js:111-128` | Extracted maths: LaTeX, MathML, plain text, variables/constants/units/assumptions and context; deduplicated by `UNIQUE(document_id, page, plain)`. |
| `bi_citations` | `schema.js:131-147` | Raw citation records with target metadata, DOI/URL/venue/external id, verification flag, match confidence and resolved JSON. |
| `bi_citation_edges` | `schema.js:150-155` | Links a citing document to a citation row with the context page. |
| `bi_reading_events` | `schema.js:157-167` | Local reading telemetry: book/node/concept, event type, page, duration, source and occurrence time. Never leaves the machine by default (`docs/bookintel/AGENT-CONTRACT.md:25-26`). |
| `bi_comparisons` | `schema.js:170-181` | Saved book/node comparison results, kind, endpoints, result JSON and notebook flag. |
| `bi_jobs` | `schema.js:183-199` | Durable background-job state: type, status, progress/total/message, payload/result/error, retry count and idempotency key (`docs/bookintel/AGENT-CONTRACT.md:93-103`). |
| `bi_cache` | `schema.js:201-205` | Keyed cache with `value_json` and `expires_at`; written by `touchCache` (`main/bookintel/store.js:144-150`). |
| `bi_settings` | `schema.js:206-209` | Keyed app/feature settings; written by `setSetting` (`main/bookintel/store.js:138-142`). |
| `bi_meta` | `schema.js:210-213` | Key/value metadata, including the `schema_version` row seeded at `schema.js:237-242`. |
| `bi_evidence` | `schema.js:214-222` | Evidence records attached to inferred facts (`entity_type`, `entity_id`, quote, location, explanation, confidence). |

`bi_passages_fts` is a **virtual** table, not a data table: see §4. The backup export list
contains exactly the 17 data tables above (`main/bookintel/backup.js:23-41`).

### Indexes

Created with `IF NOT EXISTS` alongside their tables:

| Index | Columns | Line |
|---|---|---|
| `idx_bi_doc_status` | `bi_documents(scan_status)` | `schema.js:25` |
| `idx_bi_src_doc` | `bi_metadata_sources(document_id, field)` | `schema.js:37` |
| `idx_bi_struct_doc` | `bi_structure_nodes(document_id, parent_id, order_index)` | `schema.js:78` |
| `idx_bi_pass_doc` | `bi_passages(document_id, page)` | `schema.js:93` |
| `idx_bi_fig_doc` | `bi_figures(document_id, page)` | `schema.js:109` |
| `idx_bi_eq_doc` | `bi_equations(document_id, page)` | `schema.js:129` |
| `idx_bi_cite_doc` | `bi_citations(source_document_id, page)` | `schema.js:148` |
| `idx_bi_events_time` | `bi_reading_events(occurred_at)` | `schema.js:168` |
| `idx_bi_jobs_status` | `bi_jobs(status, type)` | `schema.js:199` |
| `idx_bi_evidence_entity` | `bi_evidence(entity_type, entity_id)` | `schema.js:223` |

Additional implicit indexes come from each `PRIMARY KEY` and each `UNIQUE` constraint
(`schema.js:11-12`, `39-50`, `52-54`, `80-92`, `111-128`, `201-213`). No index is created on
a pre-existing table.

## 3. FTS5 and its fallback

Full-text search over passage text is a progressive enhancement, created inside a
`try/catch` so sqlite builds without FTS5 still start
(`main/bookintel/schema.js:226-235`):

```sql
CREATE VIRTUAL TABLE IF NOT EXISTS bi_passages_fts USING fts5(
  text, content='bi_passages', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
);
```

- When FTS5 is available, the virtual table indexes `bi_passages.text` by row id; it is
  derived state, never a source of truth.
- When creation fails, the comment at `main/bookintel/schema.js:234` points to the
  LIKE-based fallback in `queries.js`; `hasFts(db)` reports which path is active
  (`main/bookintel/schema.js:246-252`).
- Backup deliberately **excludes** `bi_passages_fts` (`main/bookintel/backup.js:20-22`).
  After a restore the schema call recreates the virtual table and SQLite repopulates it
  from the restored `bi_passages` rows, so there is nothing to export and nothing that can
  drift out of sync.

## 4. Compatibility with earlier batches

- Every table is in the new `bi_` namespace. No table or column from the library, settings,
  search, knowledge, research, Learn, graph, reading, PanelUI or Leon Vasari subsystems is
  modified (`docs/bookintel/AGENT-CONTRACT.md:14-21`).
- No runtime dependency was added; the only native store is the existing `better-sqlite3`
  connection (`docs/bookintel/AGENT-CONTRACT.md:18-21`, `main/bookintel/store.js:8-11`).
- `bi_passages_fts` uses `IF NOT EXISTS` and a guarded `CREATE VIRTUAL TABLE`, so it cannot
  collide with or break an existing FTS object in the shared database
  (`main/bookintel/schema.js:227-235`).
- The backup module whitelists table names and column names: any name outside `TABLES`
  is refused before SQL is built (`main/bookintel/backup.js:103-105`), and incoming row
  keys are filtered through `PRAGMA table_info` (`main/bookintel/backup.js:215`,
  `main/bookintel/backup.js:230`). It cannot emit SQL against a non-`bi_*` table even if a
  payload tries to supply one; such tables are reported in `unknownTables`
  (`main/bookintel/backup.js:205-215`).

## 5. Rollback story

Two independent, reversible levels.

**Level 1 — make the feature inert (preferred, zero schema change).** Remove the small set
of registration lines the integration agent adds in the orchestrator-owned files
`main/ipc.js`, `preload.js`, `renderer/index.html` and `renderer/app.js`
(`docs/bookintel/AGENT-CONTRACT.md:46-49`). No Batch 4 module is reachable without those
registrations; all tables remain in place and the app behaves exactly as before.

**Level 2 — drop only the BookIntel data.** Take a copy first with `exportData()` (§6),
then drop **only** the `bi_*` objects, including the virtual table:

```sql
DROP TABLE IF EXISTS bi_passages_fts;
DROP TABLE IF EXISTS bi_documents;
DROP TABLE IF EXISTS bi_metadata_sources;
DROP TABLE IF EXISTS bi_relations;
DROP TABLE IF EXISTS bi_book_dna;
DROP TABLE IF EXISTS bi_structure_nodes;
DROP TABLE IF EXISTS bi_passages;
DROP TABLE IF EXISTS bi_figures;
DROP TABLE IF EXISTS bi_equations;
DROP TABLE IF EXISTS bi_citations;
DROP TABLE IF EXISTS bi_citation_edges;
DROP TABLE IF EXISTS bi_reading_events;
DROP TABLE IF EXISTS bi_comparisons;
DROP TABLE IF EXISTS bi_jobs;
DROP TABLE IF EXISTS bi_cache;
DROP TABLE IF EXISTS bi_settings;
DROP TABLE IF EXISTS bi_meta;
DROP TABLE IF EXISTS bi_evidence;
```

The application still works: no pre-existing code path reads a `bi_*` table, so removing
them removes only Book Intelligence. If the feature is later re-enabled,
`ensureBookIntelSchema` recreates every table and re-seeds `schema_version`
(`main/bookintel/schema.js:7-9`, `main/bookintel/schema.js:237-243`). This is an operator
action — batch agents must not run it (`docs/bookintel/AGENT-CONTRACT.md:10-13`,
`docs/bookintel/AGENT-CONTRACT.md:23-24`).

## 6. Backup and restore

`createBookIntelBackup({ store, db, now })` returns `{ exportData, importData,
validatePayload }` (`main/bookintel/backup.js:90`, `main/bookintel/backup.js:293-295`).
`db` may be omitted when `store.db` is supplied; `now` is injectable for deterministic
`exportedAt`.

### Export

`exportData(options)` (`main/bookintel/backup.js:163-179`) returns one JSON-serialisable
object:

```json
{
  "format": "FLIPBOOK_BOOKINTEL",
  "version": 1,
  "exportedAt": "2026-11-26T00:00:00.000Z",
  "counts": { "bi_documents": 2, "bi_passages": 1, "...": 0 },
  "rows":   { "bi_documents": [ ... ], "bi_meta": [ ... ], "...": [] }
}
```

- All 17 data tables are present in `rows`, including the `bi_meta` `schema_version` row.
- Each table is read with `Statement.iterate()` (`main/bookintel/backup.js:140-148`), so
  rows are pulled through SQLite's cursor one at a time; the module never concatenates a
  giant JSON string. `options.onRow(table, row)`, `options.onTable(table, rows, count)`
  and `options.tables` let a caller drain tables one at a time or export a subset; the
  default still returns the complete object for a single IPC round trip.
- BLOB columns (currently `bi_passages.embedding`) are tagged as `{ "$blob": "<base64>" }`
  on export and decoded back to `Buffer` on import
  (`main/bookintel/backup.js:18`, `main/bookintel/backup.js:116-125`), so the payload stays
  plain JSON.

This payload is *not* a `.flipbookbackup` archive — that format and its manifest live in
`main/backup-service.js:88-597` and `main/backup-format.js:4-6`. An integration layer may
embed the payload as a JSON entry in such an archive; that wiring is outside this module.

### Import

`importData(payload)` (`main/bookintel/backup.js:188-290`) is additive and merge-only:

1. **Validate before writing** (`main/bookintel/backup.js:61-79`): payload must be an
   object with a numeric `version` equal to the running schema version (`1`), an optional
   `format` that must match `FLIPBOOK_BOOKINTEL`, and a `rows` object. A mismatch returns
   `ok:false` with a descriptive `error` and performs **zero writes**.
2. **Id-bearing tables** (`INSERT OR IGNORE`, `main/bookintel/backup.js:246`): an existing
   `id`, or an existing `UNIQUE` value such as `book_id`, causes the incoming row to be
   skipped — never replaced. Rows are written with their original ids.
3. **Keyed tables** (`bi_settings`, `bi_cache`, `bi_meta`; `ON CONFLICT(key) DO UPDATE`,
   `main/bookintel/backup.js:43-45`, `main/bookintel/backup.js:234-245`): the explicit
   upsert exception for configuration tables, so a restored setting converges to the
   exported value. Callers that must preserve local settings can delete those three keys
   from `payload.rows` before calling `importData` — import iterates only the keys present
   in `payload.rows` (`main/bookintel/backup.js:208`).
4. **Never delete, never overwrite data rows, never touch `books`**: the module emits no
   `DELETE` and no `UPDATE`; the only `DO UPDATE` clauses target the three keyed tables.
   Table and column names come from the fixed whitelist and `PRAGMA table_info`.
5. **Atomic and per-table reporting**: all writes run in one transaction
   (`main/bookintel/backup.js:265-266`). The result reports `ok`, `error`, `version`,
   `expectedVersion`, `exportedAt`, `unknownTables`, `totals` and a `tables` map with
   `{ rows, inserted, ignored, errors }` for every table in the payload
   (`main/bookintel/backup.js:186`, `main/bookintel/backup.js:253-289`). A malformed row is
   counted in `errors` and skipped; it does not abort the rest of the import.

Re-importing the same payload is idempotent for data rows: id-bearing tables report
`inserted: 0` and every row as `ignored`, and row counts do not change.

### Verification evidence

```
node -c main/bookintel/backup.js                                    -> SYNTAX OK
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  /tmp/bookintel-backup-smoke.js                                    -> ALL SMOKE ASSERTIONS PASSED
```

The in-memory smoke test created the schema in two databases, seeded 10 rows across seven
tables (including a BLOB), exported, imported into the second database, and asserted equal
per-table counts, `books` sentinel preservation, base64 BLOB round-trip, a second
idempotent import (`bi_documents inserted=0 ignored=2`), and rejection of mismatched
version, bad shape and unknown format with no writes. `hasFts` reported `true` in the test
environment.
