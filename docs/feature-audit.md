# Flipbook Feature Audit & Roadmap
*Branch: dev/feature-expansion — generated during the pre-implementation audit*

---

## 1. Repository Architecture

```
flipbook/
├── main.js              Electron main process entry point
├── preload.js           Context bridge (exposes window.flipbook API)
├── renderer/            All UI code (pure browser JS, no bundler)
│   ├── index.html       Single-page shell — all CSS loaded here
│   ├── app.js           App controller (sidebar, toolbar, navigation)
│   ├── viewer.js        Reader chrome (toolbar, bookmarks, keyboard)
│   ├── pane.js          PDF rendering engine (virtualised, pdf.js)
│   ├── workspace.js     Split-view workspace (up to 4 panes)
│   ├── tabs/            Tab system + document registry + DocumentPane
│   ├── journal/         Journal section (view, model, page-renderer)
│   ├── annotate/        Annotation engine (ink, sticky notes, layers)
│   ├── highlight/       Text highlighting + text layer
│   ├── knowledge/       Knowledge evolution panels + timeline
│   ├── graph/           Knowledge graph canvas
│   ├── cloud/           Cloud provider UI
│   ├── spaces/          Research workspace (host, notes, search…)
│   ├── intelligence/    Reading analytics dashboard + quiz
│   ├── settings/        Settings window (shell, panels, controls)
│   ├── reading/         Reading tracker
│   ├── explorer/        File explorer (contracts, views)
│   └── vendor/          Bundled: page-flip.browser.js, pdf.js
└── main/                All Node/Electron backend
    ├── ipc.js           IPC router (3543 lines)
    ├── store.js         SQLite library store (4222 lines)
    ├── journal/         Journal service, store, schema, IPC
    ├── cloud/           Cloud sync, OAuth, providers
    ├── research/        Deep research orchestrator + 25 sources
    ├── knowledge/       Knowledge service, clusters, pathways…
    ├── reading/         Reading service + history
    ├── intelligence/    Analytics, recommendations, quiz, insights
    ├── settings/        Settings service + 17 descriptor files
    ├── arxiv/           arXiv client
    ├── annas/           Anna's Archive client + downloader
    ├── zlib/            Z-Library client
    ├── graph/           Knowledge graph builder
    ├── workspace/       Research workspace store + IPC
    ├── explorer/        File explorer service + IPC
    └── thumb/           Thumbnail engine (server-side)
```

**Page-flip engine:** `renderer/vendor/page-flip.browser.js` (the `StPageFlip`
library, v2.0.7) — also mirrored at `app/vendor/page-flip.browser.min.js`. Used
in `renderer/tabs/document-pane.js` (the shared rendering surface for PDFs and
journals), `renderer/viewer.js` (reader chrome) and `renderer/journal/`.

---

## 2. Existing Feature Inventory

### 2a. Working — Core Reading

| Feature | Files | Status |
|---|---|---|
| PDF rendering (pdf.js 3.11.174) | `renderer/pane.js`, `renderer/tabs/document-pane.js` | ✅ Implemented |
| Page-flip book view (StPageFlip 2.0.7) | `renderer/tabs/document-pane.js`, `renderer/vendor/page-flip.browser.js` | ✅ Implemented |
| Single / Double / Scroll / Grid view modes | `renderer/tabs/document-pane.js` | ✅ Implemented |
| Zoom (pinch, ⌘+/-, slider) | `renderer/pane.js`, `renderer/viewer.js` | ✅ Implemented |
| Page-turn sound (Web Audio API) | `renderer/viewer.js` | ✅ Implemented |
| Page-turn speed (slow/normal/quick/instant) | `renderer/tabs/document-pane.js`, `renderer/viewer.js` | ✅ Implemented |
| In-document search (find bar) | `renderer/viewer.js`, `renderer/pane.js` | ✅ Implemented |
| Page overview (thumbnail grid) | `renderer/viewer.js` | ✅ Implemented |
| Bookmarks | `renderer/viewer.js`, `main/store.js` | ✅ Implemented |
| Reading progress tracking | `main/reading/`, `renderer/reading/` | ✅ Implemented |
| Reading history with resume | `main/store.js` (reading_history), `renderer/viewer.js` | ✅ Implemented |
| EPUB support (container/OPF parser) | `main/epub.js` | ✅ Implemented |
| Tabbed documents | `renderer/tabs/` | ✅ Implemented |
| Split view (2 panes) | `renderer/workspace.js`, `renderer/split-model.js` | ✅ Implemented |
| Cloud streaming (open from share link) | `main/stream.js`, `main/drive-pipe.js` | ✅ Implemented |
| Full screen with edge-reveal chrome | `renderer/viewer.js` | ✅ Implemented |
| Paper themes (light/sepia/dark + custom) | `renderer/paper.css`, `renderer/paper-panel.css` | ✅ Implemented |
| Paper texture library | `main/paper/`, `renderer/paper-library.js`, `renderer/paper-customize.js` | ✅ Implemented |

### 2b. Working — Library

| Feature | Files | Status |
|---|---|---|
| Import PDFs / folders | `main/books.js`, `main/ipc.js` | ✅ Implemented |
| Import from Google Drive share link | `main/stream.js` | ✅ Implemented |
| Offline download + storage | `main/offline.js`, `renderer/offline.js` | ✅ Implemented |
| Library views: grid/compact/list/detail/shelf | `renderer/library.js`, `renderer/shelf.js` | ✅ Implemented |
| Cover Shelf (3D curved) | `renderer/shelf.js` | ✅ Implemented |
| Film-archive home page | `renderer/archive.js` | ✅ Implemented |
| Collections | `main/store.js`, `renderer/app.js` | ✅ Implemented |
| Categories + AI organise | `main/store.js`, `renderer/organization.js` | ✅ Implemented |
| Tags | `main/store.js` | ✅ Implemented |
| Author grouping | `renderer/app.js` | ✅ Implemented |
| Search (library) | `renderer/app.js`, `main/library-query.js` | ✅ Implemented |
| Sort / filter | `renderer/app.js`, `renderer/store.js` | ✅ Implemented |
| Favorites, Archives, Currently Reading | `renderer/app.js` | ✅ Implemented |
| Thumbnail generation | `main/thumb/`, `renderer/thumbnails.js` | ✅ Implemented |
| Inspector (book details) | `renderer/inspector.js` | ✅ Implemented |
| AI Organize Library (agent runner) | `main/agent-runner.js`, `renderer/ai-organize.js` | ✅ Implemented |

### 2c. Working — Annotations & Editing

| Feature | Files | Status |
|---|---|---|
| Highlight (text selection) | `renderer/highlight/` | ✅ Implemented |
| Underline | `renderer/annotate/engine.js` | ✅ Implemented |
| Sticky notes | `renderer/annotate/notes.js` | ✅ Implemented |
| Freehand drawing (ink) | `renderer/annotate/engine.js` | ✅ Implemented |
| Handwriting layer + fonts | `renderer/annotate/handwriting-layer.js`, `renderer/annotate/handwriting-fonts.js` | ✅ Implemented |
| Annotation layers | `renderer/annotate/layers.js` | ✅ Implemented |
| Annotation history (undo/redo) | `renderer/annotate/history.js` | ✅ Implemented |
| Annotation persistence | `main/annotations.js` | ✅ Implemented |
| CAP Drawing & Diagram Studio | `renderer/viewer.js` (readerCapBtn) | ✅ Implemented (button wired) |
| Export annotated PDF | `main/export-pdf.js` | ✅ Implemented |
| Page editor (rotate/extract/merge/delete) | `main/editor.js`, `renderer/editor.js` | ✅ Implemented |

### 2d. Working — Journal

| Feature | Files | Status |
|---|---|---|
| Journal list / shelf | `renderer/journal/view.js` | ✅ Implemented |
| Create / rename / delete journal | `renderer/journal/view.js`, `main/journal/service.js` | ✅ Implemented |
| Paper types (ruled/plain/dotted/grid/aged/cream/kraft/black) | `renderer/journal/model.js` | ✅ Implemented |
| Page formats (A4/A5/Letter/Square/Wide) | `renderer/journal/model.js` | ✅ Implemented |
| Text blocks + styles (title/subtitle/heading/body…) | `renderer/journal/model.js`, `renderer/journal/page-renderer.js` | ✅ Implemented |
| Ink strokes on journal pages | `renderer/annotate/handwriting-layer.js` | ✅ Implemented |
| Journal opens in the tab / page-flip engine | `renderer/tabs/document-pane.js` | ✅ Implemented |
| View modes in journal (book/single/double/scroll/grid) | `renderer/journal/view-modes.js` | ✅ Implemented |
| Welcome journal auto-created | `main/journal/service.js` | ✅ Implemented |

### 2e. Working — Discovery & Research

| Feature | Files | Status |
|---|---|---|
| arXiv preprints search | `main/arxiv/service.js` | ✅ Implemented |
| Anna's Archive (books/papers) | `main/annas/service.js` | ✅ Implemented |
| Z-Library | `main/zlib/service.js` | ✅ Implemented |
| Discovery Hub (unified search) | `renderer/discovery-hub.js`, `main/discovery/` | ✅ Implemented |
| Deep research pipeline | `renderer/deep-research.js`, `main/research/` | ✅ Implemented |
| **25 research sources** including arXiv, Semantic Scholar, PubMed, Crossref, OpenAlex, DOAJ, Europe PMC, HAL, IEEE, bioRxiv, medRxiv, NASA ADS, OpenAire, OpenCitations, Open Library, OpenReview, OSF, PMC, Unpaywall, Zenodo, CORE, BASE, Anna's Archive, Z-Lib, Internet Archive | `main/research/sources/` | ✅ Implemented |
| Research workspace (notes, search, collections, snapshots) | `renderer/spaces/` | ✅ Implemented |
| Research pipeline UI | `renderer/research-pipeline.js` | ✅ Implemented |
| Publication lookup (Quelle) | `renderer/quelle.js`, `main/quelle/` | ✅ Implemented |
| Research Librarian | `renderer/librarian.js`, `main/librarian/` | ✅ Implemented |
| AI research assistant (in discovery) | `renderer/spaces/assistant.js` | ✅ Implemented |
| In-document AI assistant | `renderer/ai.js`, `renderer/ai-text.js` | ✅ Implemented |

### 2f. Working — Knowledge & Graph

| Feature | Files | Status |
|---|---|---|
| Knowledge graph (canvas, layout, model) | `renderer/graph/`, `main/graph/` | ✅ Implemented |
| Knowledge Evolution panels | `renderer/knowledge/` | ✅ Implemented |
| Knowledge timeline | `renderer/knowledge/knowledge-timeline.js` | ✅ Implemented |
| Knowledge clusters | `main/knowledge/clusters.js` | ✅ Implemented |
| Knowledge pathway | `main/knowledge/pathway.js` | ✅ Implemented |
| Knowledge gaps | `main/knowledge/gaps.js` | ✅ Implemented |
| Knowledge identity | `main/knowledge/identity.js` | ✅ Implemented |

### 2g. Working — Cloud & Sync

| Feature | Files | Status |
|---|---|---|
| Cloud provider framework | `main/cloud/` | ✅ Implemented |
| Google Drive OAuth + sync | `main/cloud/oauth.js`, `main/cloud/sync.js` | ✅ Implemented |
| Cloud file explorer | `renderer/cloud/cloud-view.js` | ✅ Implemented |
| Cloud indexer | `main/cloud/indexer.js` | ✅ Implemented |
| Download queue | `main/cloud/downloads.js` | ✅ Implemented |

### 2h. Working — Settings, Backup, Export

| Feature | Files | Status |
|---|---|---|
| Settings service (registry, 17 descriptor files) | `main/settings/` | ✅ Implemented |
| Settings window (new) | `renderer/settings/` | ✅ Implemented |
| Backup & Restore | `main/backup-service.js`, `renderer/backup-ui.js` | ✅ Implemented |
| Export annotated PDF | `main/export-pdf.js` | ✅ Implemented |
| Import/Export backup | `main/backup-format.js` | ✅ Implemented |

### 2i. Working — Reading Intelligence

| Feature | Files | Status |
|---|---|---|
| Reading analytics dashboard | `renderer/intelligence/dashboard.js`, `main/intelligence/` | ✅ Implemented |
| Reading recommendations | `main/intelligence/recommendations.js` | ✅ Implemented |
| Reading quiz | `renderer/intelligence/quiz.js` | ✅ Implemented |
| Reading insights | `main/intelligence/insights.js` | ✅ Implemented |

---

## 3. Feature Status vs Directive Requirements

### Group A: General Mode / Journal Mode Workspace Switcher

| Feature | Status | Notes |
|---|---|---|
| General Mode (library + reader) | ✅ Implemented | Current default app mode |
| Journal Mode (journals section) | ✅ Implemented | `renderer/journal/view.js`, sidebar navitem |
| **Dedicated workspace switcher UI** | 🔴 Not started | No top-level mode toggle between General/Journal exists. Journals live as a sidebar section, not a separate workspace. The directive calls for a prominent switcher. |
| General Mode ↔ Journal Mode transition | 🔴 Not started | Needs implementation |

### Group B: Journal Workspace Features

| Feature | Status | Notes |
|---|---|---|
| Journals with page-flip engine | ✅ Implemented | Shared DocumentPane |
| Paper types & templates | ✅ Implemented | 8 paper types |
| Ink strokes on journal pages | ✅ Implemented | |
| Text blocks in journals | ✅ Implemented | |
| **Voice dictation in journals** | 🔴 Not started | Setting descriptor exists (`voice.dictation.enabled`) but marked `unavailable`. No `SpeechRecognition` calls anywhere. |
| **Voice-based journal creation** | 🔴 Not started | No implementation |
| **Multiple writing modes** (freeform, structured, prompted) | 🟡 Partial | Basic text + ink exists; dedicated modes/prompting not implemented |
| **AI-powered journal assistant** | 🟡 Partial | Generic AI panel exists; journal-specific prompts not wired |
| **Journal folders, tags, organisation** | 🟡 Partial | Library's folder/tag system is present; journals-specific organisation not fully separate |

### Group C: PDF Reader

| Feature | Status | Notes |
|---|---|---|
| PDF reader with page-flip | ✅ Implemented | |
| Tabs | ✅ Implemented | |
| Split view | ✅ Implemented | |
| Annotations (highlight, ink, sticky, underline) | ✅ Implemented | |
| Original page-turning effects | ✅ Implemented | StPageFlip 2.0.7 in DocumentPane |
| **Page-turn regression tests** | 🟡 Partial | `test/pageturn-ui.test.js` exists; cannot run (Electron blocked by Gatekeeper) |

### Group D: Handwriting & Creative Editing

| Feature | Status | Notes |
|---|---|---|
| Handwriting fonts | ✅ Implemented | `renderer/annotate/handwriting-fonts.js` |
| Handwriting drawing tools | ✅ Implemented | Pen, pencil, marker, brush |
| **Handwriting recognition** | 🔴 Not started | Setting descriptor exists but marked `unavailable` |
| CAP Drawing & Diagram Studio | 🟡 Partial | Button wired in reader toolbar; underlying CAP implementation needs verification |

### Group E: Paper, Templates & Downloadable Assets

| Feature | Status | Notes |
|---|---|---|
| Paper textures (custom) | ✅ Implemented | `main/paper/`, content-addressed scheme |
| Paper library browser | ✅ Implemented | `renderer/paper-library.js` |
| Paper customise (tint, grain, edge) | ✅ Implemented | `renderer/paper-customize.js` |
| **Downloadable paper template assets** | 🟡 Partial | UI exists; external asset download pipeline needs confirmation |

### Group F: Discovery — Research & Book Sources

| Feature | Status | Notes |
|---|---|---|
| arXiv | ✅ Implemented | |
| Anna's Archive | ✅ Implemented | |
| Z-Library | ✅ Implemented | |
| Semantic Scholar | ✅ Implemented | `main/research/sources/semanticscholar.js` |
| PubMed / PMC | ✅ Implemented | `main/research/sources/pubmed.js`, `pmc.js` |
| Crossref | ✅ Implemented | |
| OpenAlex | ✅ Implemented | |
| DOAJ | ✅ Implemented | |
| Europe PMC | ✅ Implemented | |
| Open Library | ✅ Implemented | |
| HAL | ✅ Implemented | |
| IEEE | ✅ Implemented | |
| bioRxiv / medRxiv | ✅ Implemented | |
| NASA ADS | ✅ Implemented | |
| OpenAire, OpenCitations, OpenReview, OSF | ✅ Implemented | |
| Internet Archive / CORE / BASE / Zenodo / Unpaywall | ✅ Implemented | |
| **Directive requires ≥ 10 sources** | ✅ **25 sources implemented** | Exceeds requirement |
| Web browser (sandboxed) | ✅ Implemented | `renderer/discovery-hub.js` data-discovery="browse" |

### Group G: Offline Library & File Management

| Feature | Status | Notes |
|---|---|---|
| Offline download | ✅ Implemented | `main/offline.js` |
| Folder navigation | ✅ Implemented | `main/folders.js` |
| File explorer | ✅ Implemented | `renderer/explorer/`, `main/explorer/` |
| Cloud streaming | ✅ Implemented | |
| **Advanced file management (batch ops)** | 🟡 Partial | Basic remove/delete/rotate/extract exist; bulk operations UI needs review |

### Group H: AI-Powered PDF Research

| Feature | Status | Notes |
|---|---|---|
| In-document AI assistant | ✅ Implemented | `renderer/ai.js` |
| PDF Q&A (ask about document) | ✅ Implemented | `renderer/ai.js` with page context |
| AI highlight & text extraction | ✅ Implemented | `renderer/ai-highlight.js` |
| Deep research pipeline | ✅ Implemented | `renderer/deep-research.js` |
| Research workspace | ✅ Implemented | `renderer/spaces/` |

### Group I: Interactive Periodic Table & Chemical Explorer

| Feature | Status | Notes |
|---|---|---|
| **Interactive periodic table** | 🔴 Not started | No implementation found anywhere |
| **2D/3D Chemical Explorer** | 🔴 Not started | No implementation found |

### Group J: Google Drive Sync

| Feature | Status | Notes |
|---|---|---|
| Google Drive OAuth | ✅ Implemented | `main/cloud/oauth.js` |
| Cloud sync | ✅ Implemented | `main/cloud/sync.js` |
| Drive streaming (open without download) | ✅ Implemented | `main/stream.js` |
| Drive folder links | ✅ Implemented | `main/drive-pipe.js` |
| **Cloud backup to Drive** | 🟡 Partial | Sync exists; dedicated backup-to-Drive workflow needs verification |

### Group K: Import/Export & Portable Backup

| Feature | Status | Notes |
|---|---|---|
| Backup export | ✅ Implemented | `main/backup-service.js` |
| Backup restore | ✅ Implemented | |
| Export annotated PDF | ✅ Implemented | |
| **Portable backup (.flipbook format)** | 🟡 Partial | `main/backup-format.js` has `BACKUP_FILE_EXTENSION`; end-to-end portable verification needed |

### Group L: UI/UX & Performance

| Feature | Status | Notes |
|---|---|---|
| Animations (tabs, library grid, AI drawer, settings) | ✅ Implemented (home branch) | Commits reference animations 2–5; not yet merged to `dev/feature-expansion` base |
| 3D curved shelf | ✅ Implemented | |
| Opening effect (reader grows from cover) | ✅ Implemented | `renderer/open-effect.js` |
| Film-archive home | ✅ Implemented | |
| Memory budget (thumbnail virtualisation) | ✅ Implemented | `main/memory-budget.js`, `renderer/pane.js` |
| Scheduler (background work) | ✅ Implemented | `main/scheduler.js` |
| Performance metrics | ✅ Implemented | `main/perf.js` |

---

## 4. Test Infrastructure

| Test file | Coverage area |
|---|---|
| `test/pageturn-ui.test.js` | Page-turn regression |
| `test/reader-ui.test.js` | Reader chrome |
| `test/journal-ui.test.js` | Journal section |
| `test/tabs-ui.test.js` | Tab system |
| `test/workspace-ui.test.js` | Split view |
| `test/annotate-*.test.js` (×8) | Annotation engine |
| `test/highlight-*.test.js` (×3) | Text highlight |
| `test/knowledge-*.test.js` (×9) | Knowledge system |
| `test/cloud-*.test.js` (×4) | Cloud sync |
| `test/discovery-*.test.js` (×5) | Discovery hub |
| `test/settings-*.test.js` (×3) | Settings service |
| `test/books.test.js`, `test/storage.test.js`, … | Core data layer |
| **Total test files** | **~120 files** |

**Blocker:** The Electron binary at `node_modules/electron/dist/Electron.app` is
quarantined by macOS Gatekeeper (not code-signed for this machine). Tests cannot
execute until one of:
- The binary is approved in System Settings → Privacy & Security
- The binary is downloaded fresh with `ELECTRON_MIRROR` set to a trusted source
- Tests are run on a machine where the binary is already trusted

---

## 5. Implementation Roadmap

Priority order based on complexity and dependencies:

### Phase 1 — Branch hygiene & page-turn protection (this session)
1. ✅ Create `dev/feature-expansion` branch
2. Write regression test spec for page-turn engine (pure-JS, no Electron needed)
3. Document page-turn contract (file + function signatures)

### Phase 2 — Workspace mode switcher
1. Add General/Journal mode switcher to the sidebar titlebar area
2. Wire mode transitions (save/restore per-mode scroll position and active view)
3. Persist selected mode in localStorage

### Phase 3 — Voice dictation
1. Implement `SpeechRecognition` API in journal page editor
2. Add microphone button to journal page toolbar
3. Wire dictation settings descriptors to live behaviour
4. Add start/stop/partial transcript feedback

### Phase 4 — Chemical Explorer
1. Build interactive periodic table component (HTML/CSS/Canvas)
2. Build 2D structure viewer (SVG-based, using existing canvas infra)
3. Integrate into Discovery section as a new navitem
4. Optional: 3D molecular viewer (Three.js or WebGL)

### Phase 5 — AI journal assistant
1. Add journal-specific system prompt to the AI assistant
2. Wire journal context (current page text, entry date) to the AI panel
3. Add journal-mode AI actions: suggest entry, expand, summarise

### Phase 6 — Settings wiring pass
1. Wire `unavailable` settings that now have matching engine capability
   (handwriting recognition, offline policy, cloud sync interval, backup schedule)

### Phase 7 — End-to-end test of backup portability

---

## 6. Blockers

| Blocker | Impact | Resolution |
|---|---|---|
| Electron binary quarantined by Gatekeeper | Cannot run any automated tests | User must approve in System Settings → Privacy & Security → Open Anyway |
| `voice.dictation.*` descriptors marked `unavailable` | Voice feature not wired | Implement SpeechRecognition (Phase 3) |
| No periodic table / chemical explorer code | Feature entirely missing | Build from scratch (Phase 4) |
| General/Journal mode switcher missing | UX requirement not met | Build in sidebar (Phase 2) |
| `unavailable` settings (40+) | Settings panel shows many greyed items | Wire incrementally (Phase 6) |

---

## 7. Files Changed This Session

| File | Change |
|---|---|
| `docs/feature-audit.md` | Created (this document) |

**Branch:** `dev/feature-expansion` (from `master` at `35ad5bb`)
