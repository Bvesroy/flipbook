# ADR-02 — Additive schema with isolated version marker and reference-only reuse

- **Status:** Accepted
- **Date:** 2026-11-26

## Context

`main/store.js:834-1026` owns base-table migrations and the app's database connection
(`:1028-1042`, `foreign_keys = ON`). Other feature modules own their own additive schemas with
isolated version markers (`learn.schema`, `intelligence.schema`, `kintel`). A shared counter would
let two modules fight over one migration sequence. Batch 3 also needs the data that Batch 1/2
already extracted (concepts, mastery, pathways, quiz questions) without copying it.

## Decision

1. `main/learn/batch3/schema.js` contains only `CREATE TABLE IF NOT EXISTS` and
   `CREATE INDEX IF NOT EXISTS`. It never ALTERs or DROPs an existing table.
2. The version marker is `learn3.schema` in `learn3_meta` (`SCHEMA_VERSION = 1`), separate from
   `learn_meta`, `library_state` and `PRAGMA user_version`. `ensureBatch3Schema(db)` is idempotent
   and returns `{ version, applied }`.
3. `learn3_*` tables hold only new state: versioned courses, adaptive posteriors, FSRS card state,
   exam sessions, mastery overrides. All 22 tables are listed in `TABLES`.
4. Identity is by reference, never by copy:
   - `learn3_concepts.concept_key TEXT PRIMARY KEY REFERENCES ki_concepts(slug) ON DELETE CASCADE`
     — no second integer id, no copied label/kind/book id.
   - `learn3_courses.pathway_id TEXT REFERENCES knowledge_pathways(id) ON DELETE SET NULL`.
   - `learn3_questions.quiz_question_id INTEGER REFERENCES intelligence_quiz_questions(id) ON DELETE SET NULL`.
   - Book references are `book_id INTEGER REFERENCES books(id) ON DELETE CASCADE`.
5. Writers must insert the canonical row first (`ki_concepts.slug`, `knowledge_pathways.id`,
   `intelligence_quiz_questions.id`) before the matching `learn3_*` row, because foreign keys are ON.
6. Only the app's own `userData/learn3` directory may hold files; no PDF path, title or page image
   is stored in a learn3 table.

## Consequences

- Older databases upgrade in place on first launch; older app builds ignore unknown tables.
- Deleting a source book or concept removes references without touching the library or leaving
  orphaned learning state.
- Feature modules share one concept vocabulary; there is no second "course concept" taxonomy.

## Rejected alternatives

- **A single `learn3_courses` table storing embedded JSON for everything** — makesFK enforcement
  impossible and creates a second truth for concept identity.
- **Reusing `learn_meta` for the version marker** — collides with the Batch 2 Learn service.

## Evidence

`main/learn/batch3/schema.js:14-26,33-40,366-407`; `main/kintel/schema.js:20-22`;
`main/store.js:1028-1042`; `docs/learn-batch3/ARCHITECTURE.md` §3;
schema smoke test: 74 idempotent statements, 22 tables, all canonical fixtures unchanged across
two `ensureBatch3Schema` runs.
