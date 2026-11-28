# ADR-001: Kernel architecture & additive schema

- Status: Accepted
- Date: 2026-11-26
- Features: 31–40 (Batch 4)

## Context

Flipbook is a mature Electron app with ten prior batches of features sharing one
SQLite database. Batch 4 adds ten document-intelligence features that must not
disturb any existing table, record or interaction — especially the original
page-turn animation.

## Decision

Introduce one kernel (`main/bookintel/{contracts,schema,store,jobs,text,index}.js`)
that owns the shared vocabulary, an additive `bi_*` schema, a single store over
the app's existing DB handle, a persistent job queue and a safe PDF text
extractor. Every feature is a `create<Name>Service` factory registered by name;
no feature opens a second connection or registers its own IPC channel.

All tables use `CREATE TABLE IF NOT EXISTS`. Existing rows are never altered or
deleted; `books` is read-only to Batch 4. User-edited and original metadata are
preserved in dedicated columns (`user_overrides_json`, `original_metadata_json`).

## Consequences

- A new extractor cannot corrupt an existing library: schema creation is
  idempotent and every service construction is guarded at the call site.
- Rollback is a drop of `bi_*` tables only; the app behaves exactly as before.
- Feature modules are independently testable with an in-memory database.
- Cost: a shared kernel must be stable; this contract is that stability lock.
