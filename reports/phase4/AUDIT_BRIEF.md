# PHASE 4 AUDIT BRIEF — Flipbook Journal final polish

Working tree (THE ONLY TREE): `/Users/bves/Developer/Projects/flipbook` (git branch `master`, uncommitted Phase 2/3 work present).
Never edit `/Users/bves/flipbook` — that is a stale copy with no journal implementation.

## Mission
Phase 4 is a final quality gate for the Journal feature built in Phases 1-3. You are ONE specialist in a 12-agent parallel audit. This wave is READ-ONLY: do not modify product code or tests. Produce a precise, evidence-backed audit report. A later fix wave will assign code ownership.

## Product shape (verified)
- Journal is a document type inside the Flipbook Electron reader, not a separate app. It opens in a tab and turns with the protected `St.PageFlip` engine in `renderer/tabs/document-pane.js`.
- Main: `main/journal/{schema,store,service,ipc,assets,history,ai-assistant,knowledge-graph,research,daily}.js`.
- Renderer: `renderer/journal/{view,studio,sidebar,document,page-renderer,model,view-modes,nav,editor-blocks,canvas-tools,multimedia,ai-panel,graph-view,research-view,organize-view,daily-view,window-policy}.js` plus `journal.css` (2260 lines).
- Journal modes: Library, Studio, Daily, Research, Knowledge Graph, Organize. Reader modes: book, single, double, scroll, grid; speeds: slow/normal/quick/instant.
- Entry: `window.Store.navigate('journal')` -> `JournalView.load()/paint(content)`; `JournalView.setMode(id)` mounts a mode panel; `JournalView.open(id,page)` opens a reader tab.
- Tests: `test/journal-*.test.js` (11 suites). Core baseline is 65/65 passing. Electron UI test `test/journal-ui.test.js` and `test/journal-window.test.js` need the Electron binary, not ELECTRON_RUN_AS_NODE.
- Baseline commands:
  - core: `ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test-concurrency=1 --test-force-exit --test test/journal-ai-assistant.test.js test/journal-knowledge-graph.test.js test/journal-model.test.js test/journal-phase2-ui.test.js test/journal-research-daily.test.js test/journal-store.test.js test/journal-studio-e2e.test.js test/journal-window-policy.test.js`
  - UI: `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test-concurrency=1 --test-force-exit --test test/journal-ui.test.js test/journal-window.test.js`

## Non-negotiable invariants (from AGENTS.md)
1. `renderer/leon-vasari-effects.css` / `.js` are permanent. Never delete, overwrite, un-link or disable them.
2. `renderer/panelui-components.css` / `renderer/panelui.js` animations stay verified.
3. Settings ecosystem 10 invariant checks stay passing.
4. The St.PageFlip 3D page-curl engine in `renderer/tabs/document-pane.js` must remain intact: no replacement, simplification or redesign of its mechanics. Journals reuse it.
5. Do not remove existing functionality to simplify anything. Additive fixes only.
6. No destructive migration, no deletion of user data, no file moves. Backups first.
7. No new runtime dependency without strong evidence; the app is Electron 31 + CommonJS.

## Disk/space caution
Earlier the volume was 100% full and journal tests hit ENOSPC. ~1 GiB is free now. Keep test temp dirs small; delete only dirs you create. Do not run `npm install`.

## Audit requirements
- Inspect actual code and, where relevant, run the real app/tests. Do not infer from docs alone; docs are Phase 1 and stale.
- Every finding: id, severity P0/P1/P2/P3, title, file:line citations, concrete evidence (command output, measurement, screenshot path, DOM/selector), user impact, proposed minimal fix, files that would change, regression risk.
- Distinguish VERIFIED (reproduced) from SUSPECTED. Do not claim performance numbers you did not measure.
- Check both light and dark appearance; reduced-motion; 1024x700, 1440x900, 1920x1080 if relevant.
- Output report to `reports/phase4/audits/<your-role>.md` using the standard contract output header, then the ranked findings, then a short 'what is already good' section and 'top 5 fixes I would apply'.
- Do not edit product files. Writing your own report under reports/phase4/audits/ is the only permitted write. Do not git commit.

## Visual evidence
- Existing baseline screenshots are in `shots/` (old, not Journal). The orchestrator is building `tools/journal-shoot.js` and will publish `reports/phase4/screens/before/`. If it exists by the time you run, use it; otherwise drive the app yourself with an isolated userData dir.
- A real screenshot run must use `app.setName('flipbook')` and an isolated temp userData; do not touch the operator's real journal data.

## Ownership preview (fix wave)
Shared files such as `renderer/journal/journal.css` will have ONE owner in the fix wave. In your report, tag each proposed fix with its target file so the orchestrator can assign disjoint ownership.