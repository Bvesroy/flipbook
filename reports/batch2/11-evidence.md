# 11 — Evidence builder audit (FlipBook Batch 2 packaging)

Read-only audit of `main/research-lab/evidence.js` against `contracts.js`. Verdict: all five mechanisms exist, but seven defects break the provenance, corroboration, conflict and ranking guarantees. Findings reproduced with inline `node -e` probes; no source files changed.

## Dimension verdicts
- **Quote validation — DEFECT (fail-open).** `validate()` checks the quote against `metadata.retrievedText` only when that field is non-null (:337-343); otherwise it returns `valid: true` (:344). `validate()` is exported (:675), so callers outside `collect()` hit this; built-in builders are safe because they always set `retrievedText` (:243, :296).
- **Dedupe key — DEFECT.** The content key itself is sound (`evidenceKey`, contracts.js:292-296), but `dedupe()` trusts a caller-supplied `item.key` verbatim (:384), bypassing content identity, and corrupts corroboration counts (bugs 3-4).
- **Conflict detection — DEFECT.** Literal opposing cues are real (:416-452), but pair identity drops the conflict family (:498-500) and subject backfill absorbs cue words (:454-472).
- **Coverage — DEFECT.** The token-membership test is real (:513-540), but model-written `analysis` counts as grounded coverage (:534-535) and the stored `terms` array is ignored (:514).
- **Score/confidence — DEFECT.** Token overlap is real (:138-161), but retrieval rank saturates (:154) and confidence is inflated before and after dedupe (:197-200, :389-408).

## Bugs that surface in the packaged app
1. **HIGH — fabricated quotes validate.** Probe: `validate({sourceId:'s',quote:'MADE UP',metadata:{}})` → `{valid:true}`; the same item with `retrievedText` set is correctly rejected (:337-344). The module's "quote is a literal slice" guarantee is unenforced for metadata-less items.
2. **HIGH — uncorroborated evidence starts at +0.05.** `dedupe()` seeds corroborations with `corroborationOf(item)` (the item itself) on the first item and every winner (:389, :397-405); `confidenceFor()` adds +0.05 per entry (contracts.js:303). Probe: single item score 0.500 → confidence 0.550, whereas the builder set 0.500 at :259/:313.
3. **MED — same source counted as independent corroboration.** `mergeCorroborations()` keys on `${id}|${sourceId}` (:363) and builder ids are fresh random hashes per call (contracts.js:209-212), so two retrievals of one document add two entries. Probe: one source, two duplicate ids → confidence 0.600.
4. **MED — multiple conflicts between one pair are dropped.** `seenPairs` is keyed by the two ids only (:498-500); a pair opposing on both `magnitude` and `efficiency` reports only the first family (probe returned one record).
5. **MED — cue words masquerade as shared subject.** `subjectTokens()` backfills from the quote when title/meta/question yield fewer than two tokens (:454-464), so `significant` and `not significant` share the polarity word itself; probe reason: `about improvement, observed, significant` (:466-473).
6. **MED — retrieval rank saturates above 1.** `clamp01(retrievalScore)` (:46-49, :154) maps every BM25-style score ≥1 to 1; probe: raw scores 3 and 50 both yield final `score` 1.000, destroying rank ordering despite the "cannot dominate" comment (:145-150).
7. **LOW — coverage counts non-grounded text and misses explicit terms.** Terms appearing only in `analysis` mark a question term covered (probe: `quantum foobar` → covered) (:528-537); `coverage()` tokenizes only `question`, never the `metadata.terms` stored on each item (:514, :249/:302).

## Notes (not user-facing)
- `collect()` dedupes and slices to `limit` before validating (:650, :656-660), so an invalid winner would discard a valid duplicate; built-in builders normally produce valid items, so this is a latent ordering hazard for caller-supplied items rather than a confirmed packaged-app failure.
- `MAX_CORROBORATIONS` cap (:371), cancellation checks (:587-667) and `plainClone` depth/length caps (:81-96) behave as intended.
- Compliance: no source files modified; only this report created.
