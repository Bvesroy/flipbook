# ADR-002: Background jobs, idempotency & restart recovery

- Status: Accepted
- Date: 2026-11-26

## Context

Extracting structure, passages, figures, equations and citations from thousands
of books can take minutes. The UI must stay responsive; work must survive a
restart; unchanged files must not be reprocessed.

## Decision

One persistent queue (`main/bookintel/jobs.js`) backed by `bi_jobs`:

- `enqueue(type, { documentId, payload, idempotencyKey })` deduplicates
  queued/running/paused/done work using `stableId(type, fingerprint, payload)`.
- Handlers receive `{ progress(done,total,message), shouldCancel(), jobId }` and
  are polled by a bounded concurrency pump (default 2).
- `pause/resume/cancel/retry` are explicit; retries are capped at 3 with
  bounded backoff; progress writes are throttled to 80 ms.
- `start()` requeues rows left in `running` state after an abrupt exit.

## Consequences

- Batch scanning is cancellable and resumable; progress reaches the UI through
  the `bookintel:event` broadcast.
- A failed extraction writes an error and never touches the source PDF.
- Cost: handlers must honour `shouldCancel()` and call `progress()`; this is
  enforced in the feature-module contract.
