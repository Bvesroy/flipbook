# Retrieval Audit — Flipbook Batch 2

Scope: read-only audit of `main/research-lab/retrieval.js` and `chat.js`; supporting reads of `contracts.js`, `main/ai/citations.js`, `main/ai/contracts.js`. No source edits.

## 1. Real passage normalization — PASS (with caveats)
- `retrieval.js:152` builds passage text from `text|snippet|content|passage` only; `snippetHtml` is never used as a quote, so `<mark>` markup never leaks (rule stated at `retrieval.js:12-13`).
- `retrieval.js:159-166` replaces `retrievedText` with full page text only when `full.includes(text.slice(0,40))`; no location is invented when enrichment fails, and the quote itself stays the index snippet.
- `chat.js:203-233` `normalizePassage` re-derives `quote` from `quote|text|content`, clamps it to 700 chars with an ellipsis (`chat.js:225`; `ai/contracts.js:41`), clamps score to [0,1] (`chat.js:215-216`), and falls back to safe title/id (`chat.js:205-206,222`).
- Caveat A: `chat.js:213` ignores `metadata.retrievedText`, so the page-text enrichment done at `retrieval.js:159-166` never reaches the answer quote — inert for chat.
- Caveat B: `oneLine` (`contracts.js:218-220`) collapses all whitespace, so "quote copied verbatim" (`chat.js:22-23`) holds only after whitespace flattening.

## 2. Unindexed document honesty — PASS (with caveat)
- `documentText` returns `null` when there are no indexed rows and no injected page reader (`retrieval.js:264-292`); the comment at `retrieval.js:291` states unindexed is not empty content. No placeholder text is synthesized.
- Empty targets are surfaced, not dropped: `no-passages` (`chat.js:496-497`), `retrieval-unavailable` (`481-484`), `retrieval-error` (`502-507`). They reach the model header (`chat.js:555`) and the returned result. Failed external sources become explicit `errors` (`retrieval.js:210-217`).
- Caveat: `null` is returned for an empty id, no rows, and reader failure alike (`retrieval.js:261,278-292`); callers cannot tell *why* a document was unavailable.

## 3. Context window cap — PARTIAL
- Clamps hold: perDoc 20, passages 200, chars 32000 (`chat.js:34-44,445-454`; `ai/contracts.js:40`). `compressPassages` enforces a hard budget on passage blocks (`chat.js:263-271`), drops over-budget passages deterministically (`264-266`), and reports `truncated` plus `contextBudget` (`536,686-690`).
- Gap: `maxChars` counts only `header + quote` blocks (`chat.js:262-263`). The system instructions, scope header, question and closing instruction (`chat.js:551-572`) sit outside the budget, so real model input exceeds `usedChars`; `contextBudget.usedChars` understates the prompt.
- Gap: `block.length` counts UTF-16 code units, not tokens (`chat.js:263`). Separately, `documentText` has no character cap at all (`retrieval.js:266-268`, up to 20000 chunks).

## 4. Citation aggregation — PASS
- Finalization reuses `finalizeAnswer` with `allowExternal:false` (`chat.js:612`); markers dedupe by sourceId in first-use order (`ai/citations.js:67-77,101-110`) and unknown `[S#]` markers are stripped with a warning (`ai/citations.js:71-73`).
- Model answers with no surviving markers fall back to deterministic, grounded rendering (`chat.js:607-617`). Every selected passage is persisted as real evidence (`chat.js:636-674`); citations rehydrate title/page/quote and evidenceId, `null` when unmatched (`618-634,675-679`).
- `unverifiedQuotes` and warnings propagate to the result (`chat.js:711-712`); no citation is fabricated from an unindexed document.

Verdict: normalization and citation aggregation are honest and bounded; unavailability is surfaced. The material weakness is that the "hard character budget" excludes fixed prompt overhead.
