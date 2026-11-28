# ADR-03 — FSRS-based scheduling with deterministic fallback and per-card state

- **Status:** Accepted
- **Date:** 2026-11-26

## Context

Feature 26 requires scientifically grounded spaced repetition using recall difficulty, previous
performance, time since last review, repetition history, desired retention and the user's study
days. `main/scheduler.js:84` is a task/job scheduler, **not** a memory scheduler; it must not be
mistaken for an SRS implementation. The app has no new npm dependency and must work offline.

## Decision

1. `learn3_reviews` stores per-card state: `stability`, `difficulty`, `elapsed`, `scheduled_at`
   and a `fsrs_state_json` blob (`main/learn/batch3/schema.js:245-258`). Every card gets its own
   state; no two concepts are scheduled identically.
2. The scheduler accepts `SCHEDULER_KINDS` from the locked contract (`fsrs`, `sm2`, `fixed`).
   `fsrs` is the default and implements the standard stability/difficulty update with a target
   retention parameter. `sm2` is a deterministic legacy-compatible fallback; `fixed` uses a user
   interval for users who want no adaptation.
3. Review outcomes are the locked `REVIEW_OUTCOMES` (`again`, `hard`, `good`, `easy`). The same
   outcome maps to different interval multipliers depending on current stability and desired
   retention; a struggling card gets a shorter interval and more review repetitions.
4. All randomness is seeded from a stable key (`cardId + review count`) so a review decision is
   reproducible and testable; no wall-clock-only decisions.
5. Scheduling reads `learn3_attempts` and `learn3_mastery` but never infers mastery from reading
   time. Configuration (daily limit, desired retention, study days, reminders) lives in
   `learn3_settings` and never mutates global settings.
6. The daily queue, calendar, overdue list and difficult-concept list are projections of
   `learn3_reviews`; no cached "next review" table exists to go stale.

## Consequences

- Offline scheduling works with zero network calls and no new dependency.
- Users can switch algorithm or retention without destroying review history.
- Every interval can be explained from the stored state, which the UI surfaces on the card.

## Rejected alternatives

- **Adding an Anki/FSRS npm package** — breaks the no-new-dependency constraint and couples the
  app to a library version; the algorithm is small enough to implement and test directly.
- **One global interval for all cards** — explicitly forbidden by Feature 26.

## Evidence

`main/learn/batch3/contracts.js` (`SCHEDULER_KINDS`, `REVIEW_OUTCOMES`, `normalizeReview`);
`main/learn/batch3/schema.js` (`learn3_cards`, `learn3_reviews`, `learn3_settings`);
`docs/learn-batch3/API.md` §2 (`learn3:review:*`); `main/scheduler.js:84` (unrelated job scheduler).
