# Report — Batch 5 Feature 45 (selection-toolbar), Docs role

## Files created (exact paths)

- `docs/batch5/selection-toolbar/README.md` — feature manual.
- `docs/batch5/selection-toolbar/REPORT.md` — this report.

No other file was created, edited or deleted. No git operations were run.

## Public API / op names documented

- Own ops: `batch5:selection-toolbar:capture`, `batch5:selection-toolbar:list`
  (contract §5:177).
- Consumed ops: `batch5:workspace-tabs:openAt` (§5:173),
  `batch5:sticky-notes:upsert` (§5:176),
  `batch5:cross-links:suggest` / `:neighbors` (§5:178),
  `batch5:ai-assistant:ask` (§5:179),
  `batch5:reading-trails:upsert` (§5:182), and `batch5:drawing-studio:upsert`
  (§5:175, marked pending routing).
- Table: `b5_selection` (§2:94).
- Renderer registration: `window.Batch5['selection-toolbar']` with `init(ctx)` /
  `destroy()` (§3).

## What the manual covers (per brief)

1. Full action catalog — all 14 actions from §9:236-237, each with behaviour,
   delegation target and a `[C]/[E]/[P]` evidence tag.
2. Exact-passage/source preservation — 7 rules, including verbatim `quote`,
   0..1 normalized rect on the ORIGINAL page, self-describing AI passage payload,
   overlap repaints (never duplicates), and no PDF write.
3. OCR confidence policy — `confidence < 0.7` → `needsReview: true`, never a
   silent quote (§6:198-199), grounded in `main/ai/ocr.js`; plus the
   "never silently select unrelated text" rule.
4. `b5_selection` data dictionary — mandatory base columns (contract) plus
   proposed feature columns, with types and provenance.
5. Op reference — own + consumed ops, bridge shape, whitelist behaviour.
6. Keyboard shortcuts — proposed set, explicitly not contract-defined.
7. Accessibility notes — roles, escaping, contrast, reduced motion, text labels.
8. Migration/rollback — idempotent CREATE-only migrate; rollback = remove
   coordinator seam registrations; no data purge.
9. Acceptance matrix — 20 rows (A1–A20) mapping §9 feature 45 + cross-cutting
   invariants to verification evidence, all marked PENDING honestly.

## Key design decisions

- Contract is sole authority; every claim tagged contract-backed `[C]`,
  existing-subsystem `[E]`, or pending `[P]`. The task brief's phrasing never
  overrides the contract (consistent with prior swarm lessons).
- Delegation, not reimplementation: each action points at an existing Flipbook
  subsystem verified in the tree — `renderer/highlight/model.js`,
  `main/highlights.js` (marks); `main/discovery/**` (library search);
  `main/knowledge/**` (related concepts); `main/ai/citations.js` and
  `main/research/citations.js` (references); `main/research-lab/notebook.js`
  (notebook); `main/learn/batch3/{course-builder,recall}.js` (course/flashcard);
  `batch5:ai-assistant:ask` (explain/questions).
- Per-action ops not present in §5 are marked PENDING rather than invented.
- Source citations use `docs/batch5/CONTRACT.md §n:line` and `file:line` for code
  evidence; `path:line` format kept as required by §8.

## Tests executed

None. This was a documentation-only task under an exclusive docs write path; no
feature code existed to execute and the contract forbids touching other agents'
files. Verification was by reading: contract §0–§9, `main/batch5/contract.js`,
`renderer/batch5/contract.js`, `main/highlights.js`, `main/ai/ocr.js`,
`main/ai/citations.js`, `renderer/ai-text.js`, `renderer/highlight/model.js`,
and house-style docs (`docs/pdf-finder.md`, `docs/flipbook-ai.md`,
`docs/journal.md`).

## Limitations / uncertainty

- Feature 45's `main/`, `renderer/` and `test/` modules were absent at authoring
  time (parallel swarm). All acceptance rows are PENDING by design.
- `b5_selection` feature columns, shortcut bindings, `needsReview` confirmation
  UI, and per-action op payloads are proposals, clearly marked `[P]`; the
  contract only fixes the table name, mandatory base columns, the two own ops,
  the OCR guard and the preservation rules.
- No claim is made that any test ran or that any action is implemented.

## Ownership / hand-off notes

- Did not touch `docs/batch5/CONTRACT.md`, coordinator seams, or any sibling
  feature's directory.
- Hand-off: core + UI agents should reconcile the `[P]` item names against the
  landed op whitelist; quality-gate should treat the acceptance matrix as the
  docs-side checklist for feature 45.
