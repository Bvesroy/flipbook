# Flipbook UI Redesign — Phase 1 Repository Audit

**Branch:** `redesign/phase-1-audit`  
**Base:** `master`  
**Audit date:** 2026-12-08  
**Scope:** Static, read-only repository inspection. No production source files changed.

## Executive summary

Flipbook is a substantial Electron desktop application, not a simple PDF viewer. The repository contains a modular HTML/CSS/JavaScript renderer, Electron main/preload layers, local persistence, document workflows, discovery/research systems, knowledge tools, reader and journal environments.

The redesign must be additive. It must not replace the product with a simplified mock, remove navigation destinations, turn working workflows into placeholders, or rewrite domain logic just to simplify the UI.

## Repository architecture observed

- Electron app; package declares Electron `^31.0.0`.
- Main entry: `main.js`; preload bridge: `preload.js`.
- Renderer entry: `renderer/index.html`.
- Renderer tree: 453 paths; main-process tree: 836 paths.
- Test directory: 214 entries, including focused regression suites.
- PDF rendering uses pdf.js; page-turn dependency is `page-flip@2.0.7`.
- Local persistence includes SQLite through `better-sqlite3`.
- Existing package scripts cover reader, page-turn, settings, discovery, journal, cloud, workspace, tabs, import/export and other subsystems.

## 1. Protected visual identity: Leon Vasari effects

Root `AGENTS.md` makes these permanent architectural invariants and explicitly prohibits deleting, unlinking, overwriting or disabling:

- `renderer/leon-vasari-effects.css`
- `renderer/leon-vasari-effects.js`

The system includes:
- Archival paper/film grain (`.paper-grain`).
- `--lv-*` archival palette/tokens: paper, sheet, ink, muted text, cobalt, rules, floor and cover shadows.
- 3D cover parallax/tilt via `--tilt-x` and `--tilt-y`.
- Cursor-following specular sheen.
- Radial shelf/floor depth shadow (`.floor-shadow`).
- Tactile cursor with ring, dot and contextual label (`.v-cursor`).

Both files are linked from `renderer/index.html`. `npm run test:leon-vasari` checks tokens, effects, runtime setup, HTML links and the protection document.

**Redesign rule:** retain the recognizable archival aesthetic and all its effects. Enhancements must be backward-compatible and offer optional user controls where appropriate. Do not flatten the entire product into a generic interface or silently remove grain, cursor, parallax or shelf depth. Preserve original defaults.

## 2. Protected PanelUI system

Protected files:
- `renderer/panelui-components.css`
- `renderer/panelui.js`

Observed capabilities include tactile press feedback, spring-like segmented controls, page-curl shadows, spine crease, book opening/closing choreography, fullscreen chrome reveal, page-scrub thumbnail previews and horizontal page transitions.

`npm run test:panelui` checks these visual/runtime contracts. Preserve tested class hooks and behaviour or supply compatible adapters.

## 3. Original 3D page-turn engine — highest-priority invariant

Primary implementation: `renderer/tabs/document-pane.js`.

Observed contracts:
- Uses `St.PageFlip` from the existing page-flip dependency.
- `showCover: false` is required for the original opening spread.
- Five canonical modes: `book`, `single`, `double`, `scroll`, `grid`.
- Flip speeds: slow 900 ms, normal 500 ms, quick 360 ms, instant 160 ms.
- Book/single/double use the flip engine; scroll/grid are alternate modes.
- Page DOM, text/highlight layers, spread anchoring and event propagation have explicit contracts.
- Reader gestures must reach the page-flip engine; overlays and outer handlers must not intercept them.
- Engine lifecycle, resize, split-pane behaviour and shadow state are coupled to the reader.

Relevant regression suites:
- `test/pageturn-contract.test.js`
- `test/pageturn-ui.test.js`
- `test/batch5/split-view/page-turn-guard.test.js`
- `test/batch5/fuzz/pageturn-constants.test.js`
- `test/panelui-animations.test.js`

**Redesign rule:** freeze the page-turn engine, physics, timing defaults, spread behaviour, gesture handling, page DOM contract and choreography during general UI redesign. Never replace it with CSS transforms, approximate it, or intercept its gestures. New controls may expose supported options, but must preserve original defaults and the original effect.

## 4. Existing product surfaces discovered

The current shell and renderer already expose a large product surface. These capabilities must remain accessible:

### Library and organization
Home, All Books, collections, categories, tags, folders, Currently Reading, Favorites, Archives, analytics, reading history, gallery, compact grid, list, detailed list, shelf, sort/filter, inspector, visual explorer, import and backup management.

### Reader and document tools
Unlimited reader tabs, tab strip, new-tab surface, recently read, five reader modes, page overview, scrubber/thumbnail preview, bookmarks, notes, related research, in-document search, split view, multi-pane, annotations, highlights, underline, freehand, sticky notes, drawing/diagram tools, reading appearance, paper choices, zoom/text size, flip speed, fullscreen, reader AI and journal documents on the shared page-flip surface.

### Discovery and research
Unified Discovery, Explore/recommendations, research export/downloads, Wikipedia, arXiv, PubMed, Semantic Scholar, SearXNG, web browsing, Anna's Archive, LibGen, Z-Library, Local Deep Research, research assistants, discovery graph, source filters, paper intelligence, Deep Research, Research Lab and publication lookup.

### Knowledge and learning
Knowledge Graph, Knowledge Evolution, Knowledge Intelligence, Second Brain/Personal Knowledge, Learn, courses/reading paths, Book Intelligence, Academy/Corsoe, research spaces, graph and canvas modules.

### Journal and workspace
Journal navigation/editor/daily view/scrapbook/multimedia/research, journal graph and AI panel, workspace tabs, split view, sticky notes, handwriting, cross-links and saved workspace models.

### System capabilities
Settings ecosystem, profiles, appearance, history, transfer, shortcuts, diagnostics, cloud providers/remote links, offline availability, downloads, import/export, backup/restore, persistence, accessibility and native window behaviour.

This is an initial inventory from navigation, source tree, package scripts and tests. A complete action-to-module-to-IPC-to-test matrix remains required.

## 5. Existing shell and design foundation

The current shell already includes a collapsible sidebar, grouped navigation, collections, main content workspace, navigation history/breadcrumbs, right inspector, separate reader surface, reader tabs, contextual panels and multiple library layouts. Design tokens already exist in `renderer/tokens.css`.

The redesign should evolve this shell, not introduce a second parallel application shell. Before markup changes, inventory IDs, data attributes, event delegation, CSS selectors, global APIs and IPC contracts.

## 6. Main redesign risks

1. **CSS cascade:** `renderer/index.html` loads many feature stylesheets. Global selectors can break reader, journal, discovery, archive and archival styles.
2. **DOM contracts:** tests and runtime modules depend on existing IDs/classes/data attributes.
3. **Reader gestures:** overlays, drag handlers and outer pointer listeners can intercept St.PageFlip gestures.
4. **Navigation discoverability:** consolidate the very large sidebar with expandable groups, customization and command search; do not delete destinations.
5. **Settings compatibility:** new appearance controls must use the existing settings registry/persistence/transfer ecosystem.
6. **State/persistence:** do not fork state or bypass existing stores/services.
7. **Performance:** avoid global animation layers, excessive observers, heavy blur, permanent render loops or initializing graph/canvas engines when inactive.
8. **Snapshot mismatch:** this audit inspected GitHub `master`; local uncommitted work or a newer local branch must be reconciled before implementation.

## 7. Recommended redesign architecture

One shared application shell with activity-specific environments:
- **Global shell:** sidebar, workspace header, history, universal search/command palette, tabs/workspaces, inspector and status.
- **Library:** editorial gallery, dense list, detailed and existing shelf modes.
- **Discovery:** personalized editorial research feed with source-aware cards and subject exploration.
- **Reader:** immersive, annotation and research modes layered over the existing engine.
- **Knowledge:** graph and infinite canvas as distinct opt-in workspaces.
- **Journal:** tactile editorial workspace retaining existing tools.
- **Settings:** integrate new appearance, density, navigation and motion options with the existing settings ecosystem.

Potential additive options (not replacements): Gallery/Compact/List/Detailed/Shelf/Spatial library layouts; Comfortable/Compact density; expanded/collapsed/resizable sidebar; always-visible/contextual reader chrome; original/subtle/reduced archival-effect intensity (original default retained); light/dark/system appearance; editorial typography presets; saved workspace layouts; configurable Discovery density and sections. Validate each against current settings and runtime behaviour before implementation.

## 8. Phase 1 status

### Completed
- Repository/runtime and renderer architecture identified.
- Renderer, main-process and test trees inspected.
- Core shell and navigation destinations inspected.
- Leon Vasari, PanelUI and page-turn invariants identified.
- Initial feature inventory and redesign risks documented.
- Dedicated audit branch created; production source files remain untouched.

### Still required before visual implementation
- Run baseline tests on the actual local development environment.
- Capture baseline screenshots/video for every major screen and reader mode.
- Map navigation/actions to renderer modules, preload/IPC methods, services and tests.
- Inspect local working tree/branch for newer or uncommitted changes.
- Compare the page-turn effect with the user's accepted original build.
- Produce a complete feature-preservation matrix and screen/component ownership map.

**Validation limitation:** remote GitHub inspection cannot execute Electron, inspect local uncommitted files or verify runtime appearance. Do not claim tests passed until actually run.

## 9. Implementation gate

Do not begin broad production UI changes until local baseline and feature-mapping checks are complete. All redesign work should remain on the dedicated branch. Protect reader/page-turn files and add regression tests before any intentional integration changes.

**Success means:** every existing capability remains accessible; the original Leon Vasari archival effects and page-turn experience remain intact; new options improve customization without forcing users to abandon existing workflows.
