# ADR-04 — Reading time is not understanding; unverifiable answers are labelled

- **Status:** Accepted
- **Date:** 2026-11-26

## Context

Feature 22 requires knowledge tracing and adaptive difficulty; Features 24, 25 and 27 require
mastery to follow demonstrated understanding. The existing Learn section already enforces one half
of this with `max(manual, reader)` progress semantics (`LEARN_SECTION_IMPLEMENTATION_REPORT.md` §4),
and `main/kintel/contracts.js:69` states that "covered means documents exist here, not that the
material has been mastered." Machine-generated questions and AI-graded free text can still produce
confident but wrong scores.

## Decision

1. Reading time, page visits and book opens are **activity signals only**. They may inform
   `Exploring`/`Learning` state and recommendation ranking, but never `Proficient` or `Mastered`.
2. Mastery advances only through an assessment record with a demonstrated correct response. The
   seven `LEARNING_STATES` are: `not_started`, `exploring`, `learning`, `practicing`,
   `needs_revision`, `proficient`, `mastered`. They map to the coarse inherited
   `MASTERY_STATES` (`unexplored|partial|covered|advanced`) via `LEARNING_TO_MASTERY` and
   `toMasteryState()`.
3. Every assessment record carries `verified` and `confidence`. Computationally checkable answers
   (numerical, formula substitution, symbolic equivalence) are checked and marked `verified`.
   Free text that cannot be reliably graded is marked `VERIFICATION.unverifiable`, is labelled in
   the UI, and contributes no automatic mastery credit.
4. Users can disable or correct automated assessments. Manual mastery adjustments **always win**:
   a user correction writes an override row and is never recomputed away by a later engine pass.
5. Repeated mistakes and concept-level performance feed Bayesian knowledge estimates and simple
   item-response difficulty estimates only when enough attempts exist; below that threshold the
   engine reports "insufficient evidence" rather than a confident posterior.
6. Revision state (`Needs revision`) is derived from missed attempts and elapsed time, not from a
   low reading-time score.

## Consequences

- A user can spend hours on a chapter and still see it at `Learning` until they answer questions.
- The UI must show the `unverifiable` badge and the raw evidence alongside any score.
- Manual corrections are durable across restarts and imports.

## Rejected alternatives

- **Time-on-page as a proxy for mastery** — explicitly forbidden by the brief and contradicted by
  the existing project's evidence vocabulary.
- **Auto-correcting user overrides to match the model** — makes the user's explicit judgement a
  temporary state and destroys trust in the tracker.

## Evidence

`main/learn/batch3/contracts.js` (`LEARNING_STATES`, `LEARNING_TO_MASTERY`, `VERIFICATION`,
`normalizeAssessmentRecord`, `normalizeMasteryRecord`); `main/learn/batch3/schema.js`
(`learn3_assessments`, `learn3_attempts`, `learn3_mastery`); `main/kintel/schema.js:71-81,119-127`;
`main/kintel/contracts.js:69`; `LEARN_SECTION_IMPLEMENTATION_REPORT.md` §4;
`docs/learn-batch3/API.md` §2.3.
