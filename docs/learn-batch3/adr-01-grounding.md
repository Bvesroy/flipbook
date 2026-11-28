# ADR-01 — Grounding takes priority over fluency

- **Status:** Accepted
- **Date:** 2026-11-26
- **Deciders:** Batch 3 swarm (coordinator, type-system-architect, database-expert, api-designer)

## Context

The learning features generate courses, questions, tutor answers, formula explanations and visual
configurations. An uncoupled generator can produce plausible text that is not in the user's books.
The existing Batch 1/2 stack already encodes the opposite rule: `main/kintel/contracts.js:16-22`
defines claim kinds where `unverified` must be qualified, and `main/knowledge/contracts.js:122-137`
ships caveats with the data so a gap cannot drift into a claim about the user's knowledge. The
existing quiz engine is deliberately extractive (`main/intelligence/quiz.js:4-10`): every question
is built from a sentence that exists in a page and is returned with `(books.id, page)`.

## Decision

No Batch 3 artifact may be emitted without a source reference.

1. Every generated object carries `sources: SourceRef[]` with `bookId`, `chapter`, `page`,
   `passageId`, `quote`, `kind`. `contracts.assertGrounded` (`main/learn/batch3/contracts.js`)
   throws on an empty or malformed array. `assertNoFabrication` additionally requires a verified
   claim before a fact is stated.
2. Grounding is read-only over the existing substrate: `book_page_texts`, the FTS indexes in
   `main/store.js`, and `ki_concepts.evidence_json`. No new search index is created.
3. When the library has no usable passage, the feature returns `NO_SOURCE` with empty `sources`
   and says so in the UI. It does not generate a substitute from model priors.
4. Tutor, exam and formula explanations display their source references verbatim and display the
   caveat string supplied by the base contracts.
5. AI output is treated as a `suggestion`/`unverified` claim until it is tied to a passage.

## Consequences

- Features degrade honestly on small or unindexed libraries instead of appearing broken-but-fluent.
- Users can jump from any generated item back to the exact book page, reusing the existing reader
  (`window.Library.openBook`) and its page-turn engine unchanged.
- Generation is slower and sometimes refused; that refusal is a feature, not a failure.

## Rejected alternatives

- **Free-form AI generation with a citation appended afterwards** — the citation can be
  unrelated to the claim; rejected because it makes fabrication structurally possible.
- **Building a new vector index for Batch 3** — duplicates the existing semantic/FTS layer and
  violates the additive-only constraint.

## Evidence

`docs/learn-batch3/00-MASTER-PLAN.md` §1.4; `docs/learn-batch3/API.md` §1.2-1.3, §5;
`main/learn/batch3/contracts.js` (`assertGrounded`, `assertNoFabrication`, `sourceRef`);
`main/ai/citations.js:4-19,59-126`; `main/ai/evidence.js:209`; `main/intelligence/quiz.js:4-10`.
