# Batch 3 — Advanced Learning System: User Manual

All ten features live inside the existing **Learn** section. Nothing in the
reader, page-turn engine, tabs, settings, shelves, knowledge graph or Research
Lab was removed or replaced.

## Opening the workspace

1. Launch FlipBook.
2. Click **Learn** in the sidebar (directly below Home).
3. Click **Advanced learning →** at the top of the Learn dashboard.

If the bridge is unavailable (an older build), the button renders a neutral
notice instead of an error. The original Learn surface stays fully usable.

## 1. AI Course Builder

A course is generated from an **existing Learn course** and the books it
contains. The generator reads indexed page text, existing concepts and existing
prerequisite edges; it never invents a chapter or a citation.

- Choose a base Learn course.
- Write a learning objective, pick a level and the maximum number of modules.
- Click **Generate grounded course**.

If no indexed passage supports the objective, generation returns `NO_SOURCE`
and writes nothing. After generation you can edit modules, chapters, objectives
and ordering; each edit creates a new version you can restore from the service.

## 2. Adaptive Learning Engine

The engine maintains a Bayesian knowledge estimate per concept and withholds
an IRT-style difficulty estimate until at least eight attempts exist. Reading
time is recorded but never counted as understanding.

- **Concepts** shows learning state, confidence and evidence.
- **Concept workspace** lets you adjust mastery manually; a manual adjustment
  is an anchor that later automated updates do not overwrite.

## 3. Socratic AI Tutor

Three modes: **Socratic** (asks one guiding question), **Instructor**
(step-by-step grounded explanation) and **Examiner** (asks and evaluates).
Every reply carries book/page source buttons; clicking one opens the existing
reader at that book. With no indexed evidence the tutor says so plainly rather
than answering from memory.

## 4. Concept Mastery Tracker

Seven states: not started → exploring → learning → practicing →
needs revision → proficient → mastered. `proficient` and `mastered` require
verified correct attempts (5 and 10 respectively). The tracker also shows
prerequisites, related concepts, supporting books, revision history and a
recommended next action.

## 5. Active Recall Generator

Generates flashcards, definition/short-answer, conceptual, compare-and-contrast,
application, multiple-choice and true/false questions. Every question is built
from a verbatim indexed passage and links to its book, chapter, page and quote.
Unsupported types are skipped and reported, never fabricated. Questions can be
edited, deleted, added manually and exported as a deck bundle.

## 6. Spaced Repetition Engine

A per-card FSRS-style scheduler: `R(t) = (1 + t/(9S))^-1` and
`I = 9S(1/r − 1)`, with deterministic jitter, `sm2` and `fixed` alternatives,
desired retention, daily limits and study-day configuration. The daily queue,
overdue list, calendar and statistics are projections of stored review state.

## 7. Intelligent Examination Engine

Exams are assembled from grounded questions with configurable duration,
difficulty, topic weighting, randomization and negative marking. Multiple
choice, true/false, numerical and formula answers are checked computationally.
Free-text answers are labelled **unverifiable** and earn no confident score.
Detailed solutions and source references are shown after submission.

## 8. Interactive Concept Visualizer

Nine parameter-driven simulations computed from real equations: orbital conic,
projectile motion, wave propagation, functions/derivatives, integrals, dipole
field lines, PV thermodynamic cycle, molecular bond angles and feedback control.
Change a parameter and the SVG is recomputed. No external visualization library
or CDN is used; diagrams are self-contained and escape all user text.

## 9. Mathematical Formula Explorer

Search, inspect and evaluate formulas. Each entry shows LaTeX, variables,
units, assumptions, derivation steps, applications, related equations and
supporting pages. The evaluator is a small pure-JS parser — no `eval`, no
SymPy — and performs dimensional checks plus domain/assumption validation.
Curated formulas are marked unverified until tied to an indexed source.

## 10. Learning Dependency & Roadmap System

Each course has a seeded dependency graph: subject → modules → chapters →
concepts, with required/optional edges, milestones and a live progress
computation. Cycles are rejected; nodes can be moved, reordered and
re-parented. The roadmap recomputes "ready" nodes whenever mastery changes.

## Privacy and preservation

- All durable state is in additive `learn3_*` SQLite tables.
- Books are referenced by `books.id`; no PDF path or page copy is stored.
- The existing `learn:*` IPC namespace and `flipbook.learn` bridge are untouched.
- Batch 3 uses a new `learn3:*` namespace (72 channels) and `flipbook.learn3`.
