# Changelog — Learn Batch 3 (Advanced Learning System)

All changes are additive. The reader, page-turn engine, tabs, themes, settings,
shelves, annotations, knowledge graph, Research Lab and the existing 41
`learn:*` channels are unchanged.

## New: ten learning features

1. **AI Course Builder** — grounded course generation from an existing Learn
   course, with versions, manual edits, module/chapter ordering and `NO_SOURCE`
   refusal when the library cannot support an objective.
2. **Adaptive Learning Engine** — Bayesian knowledge tracing, cautious
   IRT-style estimates, weak/strong/revision/advanced classifications and
   reading-time-independent mastery.
3. **Socratic AI Tutor** — Socratic, Instructor and Examiner modes, grounded
   replies with book/page references, honest no-evidence replies, optional
   AI rephrasing with offline deterministic fallback.
4. **Concept Mastery Tracker** — seven learning states, verified-attempt gates,
   manual overrides, revision history, heatmap and prerequisite graph.
5. **Active Recall Generator** — extractive flashcards and eight further
   question types, all linked to book, chapter, page and verbatim quote;
   editable decks and checksummed export.
6. **Spaced Repetition Engine** — deterministic FSRS-style scheduler with
   per-card state, `sm2`/`fixed` alternatives, configurable retention and
   limits, queue/calendar/overdue/statistics.
7. **Intelligent Examination Engine** — configurable exams, computational
   grading where possible, explicit `unverifiable` labelling for free text,
   detailed solutions and analytics.
8. **Interactive Concept Visualizer** — nine equation-driven SVG simulations
   with live parameters, no external libraries or CDN.
9. **Mathematical Formula Explorer** — formula library, LaTeX rendering,
   safe pure-JS evaluator, dimensional analysis, assumptions and verified
   source pages.
10. **Learning Dependency & Roadmap System** — seeded dependency graph,
    required/optional edges, cycle rejection, milestones and live progress.

## New: main process

- `main/learn/batch3/contracts.js` — interface lock reusing the base evidence
  vocabulary from `knowledge`/`kintel`; 66 exports.
- `main/learn/batch3/schema.js` — 22 additive `learn3_*` tables, isolated
  version marker `learn3.schema`, idempotent `ensureBatch3Schema`.
- `main/learn/batch3/grounding.js` — read-only adapter over `book_page_texts`,
  FTS and `ki_concepts`.
- `main/learn/batch3/store.js` — safe JSON/persistence helpers with an
  allowlist and unresolved-FK neutralisation.
- `main/learn/batch3/{course-builder,adaptive,tutor,mastery,recall,spaced,exam,
  visualizer,formula,roadmap}.js` — ten feature engines.
- `main/learn/batch3/{service,ipc,index}.js` — façade, 72 `learn3:*` channels
  and barrel.
- `main/ipc.js` — additive require, guarded service construction, IPC
  registration and MCP service handle.

## New: preload and renderer

- `preload.js` — `window.flipbook.learn3` with all 72 methods, error
  normalisation and `onChanged`.
- `renderer/learn/batch3/learn3.js` and `learn3.css` — nine workspaces inside
  the existing Learn section, both themes, feature-detected bridge.
- `renderer/learn/learn-view.js` — one `batch3` surface branch and one
  "Advanced learning →" button; no other Learn behaviour changed.
- `renderer/index.html` — one stylesheet link and one script tag, loaded
  before `app.js`.

## Tests

- `test/learn-batch3-core.test.js` — 15 engine acceptance tests.
- `test/learn-batch3-preservation.test.js` — 8 integration/preservation tests.
- Full `test/*.test.js` regression run: see `docs/learn-batch3/IMPLEMENTATION_REPORT.md`.

## Known limitations

- No KaTeX/MathJax, SymPy, Three.js, Plotly or D3 dependency was added.
  Diagrams are computed SVG; formula evaluation is a safe numeric subset with
  limited symbolic canonicalisation, not a CAS.
- AI is optional: with no provider configured, every feature uses deterministic
  grounded generation. The tutor only rephrases already-grounded material.
- A course must reference an existing Batch 2 Learn course; Batch 3 never
  creates books or copies documents.
