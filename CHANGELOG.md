# Changelog

Notable changes to Flipbook. Entries are grouped by the phase of work that produced them, drawn from the actual commit history. This project is pre-1.0: the format and feature set still move.

## [Unreleased]

### Added

- **A Wikipedia pane that searches any article and imports it as a book.**
  Discovery gained a Wikipedia pane (`renderer/discovery-hub.js`, sidebar entry
  `data-discovery="wiki"`): one search field over the MediaWiki API, a row per
  article with its one-sentence extract and word count, a preview of the real
  article text, and an **Import** action. Import is three steps in `main/`: fetch
  the article's plain text (`main/wikipedia/client.js`), render it to a PDF here
  on this machine with pdf-lib — title, source address, retrieval date, section
  headings, page numbers, CC BY-SA footer (`main/wikipedia/pdf.js`) — then hand
  that file to the ordinary `importPdf` path, so the result is an ordinary book
  with a real page count, a real cover and the normal reader. The article's own
  language and page id are its identity, so importing twice reuses the row
  instead of shelving a duplicate. No API key, no third-party PDF service, and
  no HTML scraping: the text comes from `prop=extracts&explaintext`, which is
  also why sections survive into the PDF. IPC: `wikipedia:search`,
  `wikipedia:article`, `wikipedia:import`, `wikipedia:status`, exposed as
  `window.flipbook.wikipedia`; the renderer names a query or a title and never a
  path. `test/wikipedia.test.js` (10 cases, injected fetch) covers the refusals,
  the ranking, the not-found sentence, the language-as-hostname guard, the
  multi-page PDF and the temp-directory cleanup; `test/discovery-ui.test.js`
  drives the pane in a real Electron window.

### Fixed

- **Anna's Archive search survives a dead mirror, and says why it failed.** The
  default mirror (`.gd`) can lose its DNS zone for weeks while the catalogue is
  fine; every search then failed with one generic sentence, and the Books pane
  reported the result as "No results found". `main/annas/client.js` now walks the
  closed mirror list — the configured host first, then the rest — moving on only
  for failures that mean "this host is unreachable" (`network`, `timeout`, `429`)
  and never for an auth rejection, a refused record or a 5xx. The page names the
  host that actually answered, an all-mirrors failure is one sentence listing
  every host tried and how each failed, and a 429 on the sign-in POST is reported
  as a rate limit instead of a rejected key. A search where every source failed
  is no longer written to the fifteen-minute cache, so a retry really retries.
  The Books pane now shows which sources answered (`.hub-leg`), renders "The
  catalogue did not answer" with each source's own reason when none did, and its
  retry forces a fresh request. `tools/annas-search-probe.js` runs one live
  search against the real keychain and mirror for diagnosis.

### Added

- **Discovery → Free Search Engines.** A seventh pane in the Discovery hub, with
  its own entry in the left sidebar, collects the ten keyless sources in five
  groups exactly as the rail presents them: Academic (arXiv, PubMed, Semantic
  Scholar), General (Wikipedia, SearXNG), Technical (GitHub, Elasticsearch),
  Archived pages (Wayback Machine plus a URL-fetching box that reads one page as
  text), News (The Guardian, Wikinews). One question is typed once and asked of
  whichever engine is selected; results come back through the Local Deep
  Research bridge, so every URL is validated, pacing is the shared limiter and a
  stale reply from an engine the reader has already moved off is dropped. The
  pane asks main which engines this build ships before painting, so a chip can
  never be offered and then refused, and an engine with an unmet prerequisite
  says so ("The Guardian needs an API key") instead of reporting an empty query.

- **Local Deep Research bridge: academic sources, benchmarking and export.**
  Three scholarly engines join the closed bridge vocabulary, so the renderer,
  IPC validator, REST API and strategies all know them at once: arXiv (Atom API,
  entries re-linked from validated ids), PubMed (E-utilities `esearch` /
  `esummary`, optional batched `efetch` abstracts, identity params) and Semantic
  Scholar (Graph API with TLDR-preferred snippets, optional key, year and field
  filters). Detailed Research now leads with the academic set when a question is
  plainly scholarly and no engine was chosen, and the adaptive agent has an
  `academic` engine set. New `ldr:evals:*` channels expose the benchmark suite
  store (run, list, get, compare) with the suite panel in the LDR Analytics tab
  and a `POST /api/v1/benchmark` route; results stay labelled
  `scientificBenchmark: false`. New `ldr:export:pdf` and `ldr:export:save`
  channels write a research run to Markdown or PDF with pdf-lib, into a
  main-owned directory the renderer cannot name — the run detail view offers
  both formats.

- **One settings service.** Every preference now has a registered descriptor and a
  single writer in the main process: id, category, group, name, description, type,
  default, range/options, validator, search keywords, apply hint, owner, and an
  `unavailable` reason for controls the engine cannot honour. Values persist over
  the existing `library_state` table under `settings.<id>` — no new table, no new
  store — with schema versioning and a one-shot import of the ten `localStorage`
  preferences the old sheet kept (unknown ids are parked for their module rather
  than dropped). Also in this pass: profiles as diffs with four built-ins
  (Study, Research, Reading, Journal) where switching touches only the ids the two
  profiles mention, batched undo, customisation state (pinned, sidebar order,
  hidden categories, recently visited), ranked search across names, keywords,
  categories and descriptions, and a versioned `flipbook-settings` export/import
  envelope that never carries a credential. Six page-turn and accessibility
  controls the engine genuinely has no parameter for are registered
  `unavailable` with a stated reason instead of being drawn as working switches.

- **The settings window.** Settings is now one macOS-shaped window over the
  registry: a material sidebar with every category plus Profiles, Change history
  and the older panels; a grouped panel with one row per setting (name,
  description, current value, default, reset, pin); an optional preview column
  that draws the theme, page, flip and ink previews from the live tokens; and a
  footer that reports the write honestly — "Saving…", then "Saved" only after the
  main process has stored the value, or the reason it refused. Auto-save is
  per-change with no Apply button; ⌘F or `/` opens a ranked palette over names,
  keywords, categories and descriptions; ⌘, is the shortcut everywhere.
  `renderer/settings/{controls,shell,panels,consumers}.js` hold the widgets, the
  layout, the five panels that are more than a list (profiles, history, backup,
  diagnostics, About) and the bridge from a stored value to real behaviour.
  `window.Settings` keeps its old signature so every existing caller lands in the
  new window, and the old sheet is still reachable as "Older panels" for the
  Finder and Z-Library screens it alone implements.

- **Diagnostics and About measure, they do not assert.** `main/diagnostics.js`
  samples real CPU deltas from `os.cpus()`, process memory, disk free/total and
  a walked storage breakdown with a cached directory scan, plus one probe per
  subsystem (scheduler, thumbnails, AI index, PDF cache) and the tail of the log,
  and can write a redacted JSON report through a save dialog. About reads the
  running version from `app.getVersion()` and the shipped `CHANGELOG.md` from
  disk, so neither can drift from the build.

- **A wiring gate for settings.** `test/settings-wiring.test.js` fails when a
  descriptor is offered but no consumer reads its id, when a descriptor names an
  `apply` action the consumers do not implement, or when an unavailable setting
  has no stated reason. The number of available settings therefore fell from 195
  to 37: everything the app genuinely honours stayed (appearance, reader,
  page-turn speed/sound/animation, library layout and sort, shortcut bindings,
  gesture sensitivity, settings-history preference, diagnostics sampling,
  changelog depth), and the rest is now folded into a closed "Not available in
  this build" section per group with the reason attached, rather than drawn as
  switches that changed nothing.

- **Archive front page** — Home is now the film-archive design language applied
  to a real library: one full-bleed sheet of warm paper (lampblack ink, one
  cobalt accent, film grain over the whole page), a curved shelf of your own
  books in the middle, an archival caption beneath it, and a twin-reel magnetic
  tape deck along the bottom. The deck is the shelf's instrument, not a second
  control surface: dragging its ribbon, pressing either reel, or scrubbing with
  `←`/`→`/`Home`/`End` moves the same spring the shelf moves, the spools turn
  with the row (`rotate(continuous × 72°)`), the supply pack empties into the
  take-up pack (`r` from 0.88 to 0.44 of the spool), the twenty-three magnetic
  notches swell under the read-head carriage, and the readout names the book
  under it (`INDEX 04 / 06 · TITLE`, author, pages, file state). The cobalt
  play ring rides the active cover and opens it; DETAILS opens the inspector
  for the centred book. The sheet is exactly one content pane tall, the library
  sections continue below a hairline, and dark mode is a second ink-and-paper
  set, not an inversion. The archive shares the shelf's geometry and gestures
  rather than re-implementing them: `archive.js` reads `Shelf.position()`,
  `setIndex()` and `stepBy()` and writes to one rAF, which it retires when the
  page is left. `tools/archive-check.js` boots the renderer, seeds a shelf and
  reports the measured box of every archive surface in both appearances.
  (`renderer/archive.js`, `renderer/archive.css`, `test/archive-ui.test.js`)
- **Cover Shelf** — a fifth layout alongside grid, compact, list and detail. The
  library becomes a row of books in three dimensions, ported from the archive
  page. Every book is a slab with two faces: a spine facing the reader at rest,
  and a cover plane standing perpendicular to it. The pivot turns a quarter
  turn at the centre of the row and up to 26° at the edges, so the book you are
  on swings its cover out while its neighbours present their spines; each face
  is shaded by its own distance and the row sinks into a bowl as it recedes
  (`z = P(1 - 1/scl)`, `y = yo * k`), which is what makes it read as a curved
  shelf rather than a row of cards. Spines carry the title set vertically over
  a cloth colour derived from the book's id. The projection is exact — the
  perspective scale is `scl`, so a book's projected box is analytic and
  hit-testing needs no DOM query. Arrows, `←`/`→`/`Home`/`End`, the scroll wheel,
  drag and the ruler all move the same spring, which settles rather than snaps,
  and the ruler's dot tracks the position through the whole library. The centre
  cover answers the pointer with a few degrees of tilt. At most 25 covers exist
  in the DOM whatever the library's size: slots are rebound by index, never
  re-appended, so a 520-book library and a 12-book library cost the same. The
  centred book is announced through `aria-activedescendant` and a labelled
  caption; Enter or Space opens it. Search, filters, sorting and the sidebar
  keep working — the shelf renders whatever the current query returns — and
  `prefers-reduced-motion` drops the spring, the tilt and the caption slide.
- **Opening effect** — the reader grows out of the cover that was clicked. The
  clicked rect is captured at the moment of the click and the reader's
  `clip-path` opens from that inset to the full window over 1050ms; closing
  reverses it onto the cover the book came from, holding the frame until the
  shrink lands. It applies to the grid, the list and the shelf alike. A capture
  older than three seconds is discarded, so a slow document never tears the
  reader out of a stale card, and the effect is skipped entirely under
  `prefers-reduced-motion`. Nothing animates opacity.

### Fixed

- **Clicking a cover opens the book.** A face turned in three dimensions is not
  hit-tested by the browser — a click on the centred cover resolved to the shelf
  root — so the gesture never reached the element that owned it. The shelf now
  takes the pointer on its own surface and resolves every position analytically;
  a click on a spine brings that book to the centre, a click on the centre book
  opens it, and the arrow buttons are excluded from the gesture. `pick()` scores
  by nearest box centre, not nearest plane, so overlapping spines resolve to the
  spine that was clicked.

### Notes

- `renderer/shelf.js`, `renderer/shelf.css` and `renderer/open-effect.js` are
  new; `library.js` gained `thumbInto`/`originFor` and the shelf branch,
  `viewer.js` reveals on mount and conceals on hide, `app.js` needed no change.
- `test/shelf-ui.test.js` drives the real renderer and asserts rendered state:
  bounded pool, the quarter turn at the centre, spines (not covers) on the
  neighbours, arrow and key movement, the clip present mid-reveal and released
  afterwards, position preserved across a read, and the grid restored when the
  layout is left.
- The front page's shelf is served by `renderer/archive.js`, which hosts the
  shelf inside the tape deck. `Archive.mount` now resolves its reel buttons, so
  the hero mounts; the home shelf is shelved by title (the four home lists are
  gathered, not concatenated) and opens on the book you are reading, or on the
  middle of the collection when that book sits at an end of the row.
- `Shelf.destroy()` forgets the remembered position; a repaint of the same shelf
  keeps it. That is the difference between closing a book and leaving the view.

## [0.1.0] — 2026-11-19

First packaged release: a signed-out, notarised-by-nobody dmg and zip for Apple
Silicon, published with SHA-256 sums, plus the documentation to go with it.

### Added

- **Journals** — a document type, not a second application. A journal opens in a
  tab, turns with the same page-flip engine a PDF uses, shares split view, the
  contents/thumbnail/recents panel, search, highlighting, bookmarks and reading
  position with every other document, and is included in backup and restore.
  Paper types, text blocks, normalized ink strokes, per-page direction and LTR/RTL
  spreads; one JSON file per journal, atomic writes, a repaired index. Five
  viewing modes (book, single, double, continuous scroll, grid) and five
  page-turn speeds, both remembered per tab and per document, a contents/pages/
  recents panel on `⌘⇧O` that a PDF gets too, and search inside the document.
  Docked as a sidebar section (`Journals`, `⌘⇧J` creates one), with a page
  editor, contents derived from headings, rename, duplicate and
  typed-confirmation delete.
  `docs/journal.md` records the reuse map and the limits.
- `test/journal-model.test.js`, `test/journal-store.test.js` and
  `test/journal-ui.test.js` — schema/normalization, the file store and its index
  repair, and nine assertions about the reader integration in a live window: a
  tab that turns, every viewing mode, the speed control, the navigation panel,
  in-document search, split view beside a PDF, restoration of page and mode, the
  shelf, and the editor round trip.
- Split-view workspace: two documents in one window, independent page, zoom,
  scroll, search and annotations, a draggable divider, presets, swap, maximize,
  scroll sync (independent / page / proportional / manual), a comparison drawer
  that reports only what extracted text supports, and notes that keep their
  citation. `⌘⇧\`, documented in `docs/split-view.md`.
- `test/split-model.test.js` — 20 assertions over the layout model.
- MIT licence, release artifacts, refreshed README with new screenshots.

### Changed

- README: download section, release table, test counts (723 tests, 711 pass),
  and a voice with a pulse.
- `tools/shoot.js` now captures the split view (`SHOT_ONLY=workspace`).

### Known

- The app is unsigned; macOS needs a right-click → Open on first launch.
- There is no CI. A workflow was tried and withdrawn: `npm ci` builds native
  modules against the runner's Node while the tests load them from Electron,
  so the suite fails with `ERR_DLOPEN_FAILED`.


## Unreleased

### Research Librarian — proposals, not decisions

- **The library reads itself in the background.** On import and on an idle scan, the librarian samples a bounded excerpt of each local document (never the whole PDF, never provider bytes for a cloud-only book), then proposes a subject, concepts, tags, a category, bibliographic corrections, connections and further reading. Opening a document never waits for it.
- **Every inference is reviewable.** A proposal carries a confidence band, an explanation, verbatim quotes with page numbers, the provider, the model, the prompt version and a timestamp. Accept writes the safe effect (tags, category, title/author/publisher/date/description); edit corrects it; reject keeps the audit row and changes nothing. Nothing is auto-applied by default.
- **One provider-independent gateway.** Fast classification, deep audit and embeddings resolve to whichever provider Flipbook AI is configured with — a Liquid AI or Gemini Flash OpenAI-compatible endpoint, a local Ollama model, or the CLI adapter. Remote providers require both Flipbook AI consent and a second librarian opt-in; local does not. Failures fall through in order and the ledger records every attempt, token and known cost against a daily budget.
- **Local analysis always answers.** Without a model, consent or budget, deterministic text analysis still produces a usable classification at a capped confidence, and says that is what happened. A quote the document does not contain is never evidence; an unverifiable concept is kept and discounted, not silently removed.
- **Relationships update the shared graph.** Proposed edges use the knowledge graph's vocabulary and stay `suggested`; accepting one confirms it in the graph when that engine is present, and the librarian's own ledger stands alone when it is not. Read-only views are exposed as `librarian:graph:pending` and `librarian:graph:around`.
- **Built for a real library.** Idempotent `librarian_*` tables created from the store, incremental content-hash passes, cached answers, bounded concurrency, a persisted queue that survives restart, engagement-weighted interests that prefer Feature 05's reading analytics over navigation logs, and duplicate detection that treats identifiers as decisive and title similarity as a ranking signal.
- **Tests and docs.** 20 core tests and a live-renderer workspace test; documented in [`docs/librarian.md`](docs/librarian.md).

### Deep research — an autonomous research team

- **One click, ten agents, real concurrency.** *Start Deep Research* launches a coordinated team: paper analysis, semantic discovery, citation network, arXiv, academic databases, archive catalogues, web pages, technical deep-dive, research gaps and verification. They run under a scheduler with a real ceiling, priority, per-host pacing, timeouts, cancellation and exponential backoff — the dashboard's active-agent count is the scheduler's in-flight count, not a timer.
- **The orchestrator spawns agents it was not given.** When a subtopic, a named technique or a stated gap has no searched direction, a temporary research agent is created for it, capped by configurable concurrency and agent limits. Spawning is driven by coverage, not by a round number.
- **Research stops on evidence.** A session continues while a round still adds verified papers, and stops on diminishing returns, the round ceiling, the paper ceiling or the time budget. It says which, in `results.stats.stoppedBy`, and a run stopped by time keeps everything it found.
- **Verification gates the collection.** A record is delivered only when an identifier resolves at the source that issues it (`verified`) or two independent sources agree on title and author/year (`corroborated`). Everything else is kept, attributed, and listed under *Not included* with a reason from a closed vocabulary — a network failure during a lookup is recorded as such and never reported as a fake paper.
- **A shared workspace with no overwrites.** Agents submit to an append-only workspace keyed by the discovery engine's canonical key. A second submission fills only empty fields; a conflicting value is recorded with the agent that proposed it. Queries are de-duplicated, but a query another agent already ran is reused from the memo instead of withheld, so no agent is starved by overlap.
- **A live dashboard, not progress theatre.** The right-drawer panel shows the stage, elapsed time, counters (active/completed/queued/failed agents, sources searched, papers found, verified, duplicates removed), a card per agent with its live task, its findings, and Inspect / Stop / Retry; then the collection by category with confidence bands and reasons, the rejected list with reasons, the paper's own stated gaps, and the sources that answered or failed. Sessions reopen with their results.
- **Sessions survive everything.** Written atomically to `userData/research/deep-research.json` with one generation of backup and the newest 30 sessions kept; closing the panel, navigating away or quitting the app does not end a run, and a resume continues from saved state.
- **Bounded by construction.** Per-agent query, model-call, token and time budgets; a session token and time budget; SSRF protection through the finder's HTTP client plus an HTTPS-only allowlist for the web agent; paper text fenced as untrusted data in every prompt; keys read from the same Keychain items the discovery service uses and never exposed to the renderer; no shell and no model-generated URL.
- **Tests.** 28 engine and contract tests (scheduler ceiling/priority/retry/timeout/pause/cancel, memory merge and conflicts, query reuse, web allowlist, metadata extraction, JSON repair, verification bands, scoring, session-store recovery, and the full workflow including concurrent execution, spawned agents, cancel-keeps-partial and resume) plus a live-renderer dashboard test. Documented in [`docs/deep-research.md`](docs/deep-research.md).

### Tabs — many documents in one window

- **The reader became a workspace.** A document no longer has to be closed to open another. Each tab carries its own page, zoom and scroll position, so two tabs on the same PDF can hold two different places, and closing a tab does not disturb any other.
- **A real tab strip.** Tabs flex between 92 px and 210 px and then scroll; middle-click closes, double-click renames in place, drag reorders, and Command- or Shift-click selects several at once for colouring. The strip carries live state: a spinner while a document parses, a dot for a cloud book, an error mark with a reason, and a dirty dot while annotation writes are in flight.
- **Names that are not filenames.** A tab can be renamed to anything, persisted, and reset back to the document's title. The document never moves, and the library never learns the new name.
- **An icon, if you want one.** A tab can take one glyph from a closed vocabulary (`books bookmark heart sparkles tag flask doc folder note clock`) from its own menu, so a shelf of similar PDFs stops being nine identical rectangles. Clearing it returns the tab to plain. Pinned tabs keep the pin in that slot.
- **Menus where the commands belong.** A tab's menu carries rename, colour, icon, pin, duplicate, move to group, split view, the three closes and reopen; right-clicking the empty strip carries the commands with no tab to live on (new tab, reopen, save workspace).
- **Nine colours plus a picker.** `red orange yellow green blue purple pink teal grey`, or any hex. Colour is an accent — a hairline at the tab's leading edge and a tint on the group chip — never a filled surface, which is what keeps nine of them legible in both appearances.
- **Groups.** Create, rename, recolour, reorder, fold, ungroup, or close a group's tabs. Dragging a tab onto a chip files it; group members stay contiguous at the first member's position, so the block moves as a block. Collapsing a group whose tab is active moves the reader to a tab that is actually on screen.
- **The session comes back.** Tabs, order, active tab, custom names, colours, groups, pinning and per-tab reading position are written ~600 ms after any edit, synchronously when the window closes, and restored on launch. The write is atomic (temp file, `fsync`, rename) with a one-generation backup, so a crash mid-write leaves the previous session readable. A crash is detected (`closedCleanly: false`) and reported rather than silently restored, and a tab whose book has vanished restores as an explained error instead of an empty frame.
- **One parse per document.** A refcounted registry shares pdf.js documents between tabs, caps parallel parses at three, and releases the stream and the document only when the last tab lets go. A tab switch moves the existing surface rather than building a second viewer, so page, search and loaded annotations cannot reset.
- **Split View from the tab menu.** Two panes, one focused pane; the toolbar, page counter, bookmarks, notes and find follow the focus.
- **Shortcuts and menus.** `⌘T`, `⌘W` (the window, when no tabs are open), `⌘⇧T` to reopen, `⌘1…9` (9 is the last tab), `⌘⌥←/→` and `⌃⇥` to cycle, `⌘\` to split, `⌥⌘S` to save a snapshot. The Window menu lists the open tabs with the same accelerators and is rebuilt from the live workspace. Library views moved to `⌃1…⌃6`.
- **A New Tab surface.** A tab with no document is a real state: recent books, `Open PDF…`, and `Browse Library`, rather than an empty page.
- **Bugs this uncovered and fixed.** page-flip's `destroy()` detaches its container, which left the pane's element outside the document and made every document switch blank; the pane now re-attaches before it renders.
- **Tests.** 23 model assertions (`test/tabs-model.test.js`), 9 session-store assertions (`test/session.test.js`) and 11 live-renderer subtests (`test/tabs-ui.test.js`) covering two documents in one window, per-tab position, rename, colour, groups, middle-click close with reopen, pinning, split view, and a reload that restores the workspace. Documented in [`docs/tabs.md`](docs/tabs.md).

### Split view — two documents in one window, each with its own state

- **One pane per document, not one per panel.** The workspace mounts a document once and moves that surface between panels, so page, zoom, scroll, search and loaded annotations cannot reset when a tab is moved, a panel is closed, or the split is collapsed. A document therefore also cannot render twice: there is one surface per tab, which is why closing a panel keeps both documents alive (as tabs) and reopening it returns to the exact page.
- **Real split view.** Vertical and horizontal, a draggable divider (also keyboard-resizable), presets 50/50, 60/40, 40/60, 70/30 and 30/70 plus custom ratios, swap, maximize/restore, close pane, replace document. Sizes are fractions that always sum to one, no panel goes below a readable floor, and restore from maximize is lossless. The layout model is pane-count agnostic (`MAX_PANES = 4`) so three- and four-panel layouts need controls, not a second code path.
- **Scroll sync that says what it means.** Independent, synchronized (same *page number*), proportional (same *fraction of the document* — page 1 is the start, the last page is the end) and manual (pin a fraction with `⌘⇧P`). Sync is symmetric: whichever panel is scrolled drives that gesture, and a suppression window stops the panels chasing each other's rounding. Switching modes takes effect immediately.
- **Comparison over extracted text, with the caveats attached.** Metadata rows marked same/differs/missing, page counts and per-document progress, both selected passages side by side with *Copy with citation*, one query searched in both documents with hits attributed to document and page, verbatim shared phrases (5–9 words, longest first), and paragraphs found on one side only. Everything is computed from page text, so a scanned document reports *no extractable text* instead of *identical*, a phrase that wraps a page break is not claimed, and nothing asserts a semantic change. Those caveats live in `report.caveats` and are printed in the drawer.
- **Notes and references.** A passage can be saved to the document's own notes with its citation line (`— Title, p. N`), dragged panel → composer, or kept as a cross-document reference (A page N ↔ B page M) that reopens both pages.
- **Entry points.** Reader toolbar button, `⌘⇧\`, tab context menu, drag a tab onto a panel or a window edge, and the empty panel's picker. `Esc` closes the workspace and returns to the reader where it was.
- **It survives a restart.** Orientation, sizes, assigned documents, active panel, per-document page/zoom/scroll/query and sync mode are written to `flipbook.workspace.v1` and restored only if the last session ended inside the workspace. Stale saved state is rejected whole, and a tab whose book is gone is dropped from its panel rather than rendering an empty frame.
- **Tests.** 34 model assertions in `test/workspace-model.test.js` (no window, no rendering time) and 9 live-renderer subtests in `test/workspace-ui.test.js` over two real PDFs: simultaneous rendering, independent page/zoom, a real divider drag, preset and orientation changes, proportional sync in both directions and back to independent, close-panel → context-menu reopen with state intact, an honest comparison report, restore across a reload, and a teardown that leaves no canvases behind. Documented in [`docs/split-view.md`](docs/split-view.md).

### Flipbook AI — the chat box answers when you type

- **Enter sends.** It used to send only on `Cmd/Ctrl+Enter`, so a reader typed a question, pressed Enter, and watched a newline appear. `Shift+Enter` keeps the newline; an IME candidate selection never sends.
- **The composer is never disabled.** Without a document open the field used to be inert — no typing, no button, no explanation — which is indistinguishable from a broken panel. It now stays live and, on send, answers with what is missing instead of swallowing the keystroke.
- **Answers are formatted.** `**bold**`, `*italic*`, `` `code` `` and bullet lists are rendered as markup rather than shown as asterisks; every node is built with `textContent`, so model output cannot inject HTML.
- **The suite exits.** `test/ai-ui.test.js` tears its window down explicitly instead of leaving the run hanging.

### Flipbook AI — the CLI agent is now a first-class provider
- **One adapter, three command lines.** `main/ai/providers/opencode.js` used to assume OpenCode's flags. It now picks the argument shape from the binary's own name: OpenCode (`run --format default --archived`), Kilo (`run --format default`, no `--archived`), Antigravity (`-p`). `findBin` searches `opencode`, then `kilo`, then `agy`, and `Settings → Flipbook AI → CLI binary` pins one explicitly. Every other part of the adapter — prompt flattening, streaming, cancellation, error classification — is shared.
- **The provider label is honest**: "CLI agent", because which CLI answers is a setting, not a build-time fact.
- **The stemmer learned derivational suffixes.** `approximation`, `approximately` and `approximate` used to be three unrelated terms, so a question worded one way could not reach the passage that used another. `-ation → -ate`, `-ally`/`-ly` stripping. `INDEX_VERSION` is now 4: an index built with the old terms is rebuilt rather than half-matched.
- **Formatting asks are not retrieval terms.** "In one sentence" is a request about the shape of the answer, and it was ranking a page that repeated "one" and "sentence" above the page carrying the argument. `stripFormattingAsk()` removes such phrases from the *retrieval* query only — the model still reads the question as asked.
- **One uncited answer is still withheld**, but the prompt now says a one-line answer must carry its `[S#]` marker, so brevity no longer costs the reader an answer on its own.
- **No local model.** Ollama is disabled in settings and its models directory is gone; the CLI agent is the active provider and needs nothing downloaded.


### Importing
- **A failed import now says why, and a successful one cannot happen twice.** Both reported symptoms — dragging a PDF in, and choosing one with **Import…** — ended in a message that named no cause. `books:import`, `books:importFolder`, `books:importPaths` and `folders:importContents` now answer `{ imported, failed, errors }`, where each entry in `errors` is the reason for that file, and the toast prints the first one instead of "1 failed".
- **A dropped file with no location is a reported failure, not silence.** Dropping from an app that hands over bytes rather than a path yields a `File` whose location cannot be resolved. That used to answer "0 imported, 0 failed" and the toast read *Imported 0*; it now fails with *"That file arrived without a location Flipbook can read — drag it from Finder, or use Import…"*.
- **A drop is honoured while a book is open.** The handler returned early when the reader was open, so a drop did nothing at all and said nothing. A drop is about files, not about the open page, so it now imports and leaves the reader alone. Dropping something that is not a PDF says so.
- **A filename too long for the filesystem no longer blocks the import.** A catalogue download can spend the whole 255-byte limit on title, authors, year, publisher and a content hash; import then adds a timestamp, a random tag and a temporary `.tmp-<uuid>` suffix on top, and the copy dies with `ENAMETOOLONG`. The library copy is now named within a 200-byte budget (`safeFileName`), cut on character boundaries, with the full name kept in the title column where it is actually read. Dots and separators cannot smuggle a path or a hidden file. 2 more cases in `test/books.test.js` and 1 in `test/import-ui.test.js`, run against the real 1.8 MB download that failed.
- **Picking the same PDF twice no longer shelves it twice.** Import copies the file into the library, so the second copy has a different path and looked new. Identity is now content, not path: `findSameFile` narrows to books of exactly the same byte length and compares SHA-256, so a re-import reuses the existing row and its bookmarks.
- 7 live-renderer subtests in `test/import-ui.test.js` (panel import, re-import, path-less drop, non-PDF drop, drop while reading, missing file, and a clean console) plus 2 hermetic cases in `test/books.test.js` for content identity — including the case where two different PDFs happen to be the same length.

### Z-Library
- **The third catalogue, in the surface that already exists.** Z-Library results arrive as ordinary discovery records — same cards, same reasons, same reader panel — and each one carries a real handle, so **Read** downloads the file and opens it in Flipbook's reader, **Download** shelves it, and **Read online** hands the mirror's own reader to the browser without Flipbook holding a credential at all.
- **A protocol client, not a vendored library.** The published clients and the EAPI documentation are community projects with inconsistent licensing and no knowledge of this application. `main/zlib/` is written against the protocol this application needs: sanitise → parse → client → service → IPC, plus one discovery connector. No new `package.json` entry.
- **The documentation and the mirror disagree, so the mirror won.** Verified live: `hash` is a six-character short hash, not an MD5; `filesize` is bytes while `filesizeString` is the label; pagination uses `current`, not `current_page`; `categories` is an object map from search and a list elsewhere; and the article pool sits behind `e=article`, which filters rather than switches mode — so an empty answer there is a result, not an error.
- **A credential that cannot be read back.** One base64 blob in the login Keychain (`com.flipbook.zlib` / `zlib-account`), in either `password` or `token` mode. Base64 rather than JSON because the existing Keychain helper refuses whitespace and a password may contain a space. No channel, method or code path returns it; the session is cached for six hours and re-proved against `/eapi/user/profile`.
- **Bytes are checked before they are books.** The file streams to a `.part`, is checked against the transport's own `Content-Length`, validated by signature (`%PDF` or the EPUB `PK` header), and only then renamed and shelved. The catalogue's displayed size is never a check — it is a rounded label. Only `pdf` and `epub` become books; a second request for the same id reuses the existing file and row.
- **Mirrors are a setting.** `z-library.sk`, `z-lib.gd` and `1lib.sk` answered this machine with a challenge redirect; `z-library.biz` answered the EAPI. A custom mirror is accepted only as a bare https origin on a public host — loopback, private ranges, link-local, `.local`, `user:pass@`, non-443 ports and any path or query are refused, because the field is an origin and a pasted record URL means the reader expects something the setting cannot do.
- **Redirects are walked by hand.** At most four hops, each checked against the blocked-host rules *before* it is fetched, with the session attached to the configured mirror host only. Calls are serialised behind a 400 ms gap because the quota is per account; `429` is retried twice with full jitter and then reported with the `Retry-After` it was given.
- 19 hermetic tests in `test/zlib.test.js` (no network, no Keychain, no real library), 7 live-renderer assertions in `test/zlib-ui.test.js` (a throwaway profile, so a test never writes to the library in use), and an opt-in anonymous live check — `npm run check:zlib` — that proved the search contract, the parsed record, the whole discovery pipeline end to end, and a described `auth` refusal on `/file` in 14 assertions. The catalogue answered with three real records on one run and with a browser challenge on another; both were reported as described outcomes, which is the point. Documented in [`docs/zlib-integration.md`](docs/zlib-integration.md).

### Research Discovery
- **A document opens and the literature around it appears.** `main/research/` asks 21 open sources — arXiv, Crossref, OpenCitations, Europe PMC, PubMed, DOAJ, Unpaywall, Zenodo, HAL, OSF, OpenAIRE, OpenAlex, Semantic Scholar, CORE, NASA ADS, IEEE, plus Google Books / Open Library / Internet Archive / Project Gutenberg — and keeps what is actually about the same thing, grouped into similar, newer, foundational, citing, alternative, emerging and interdisciplinary work.
- **Citations are facts; similarity is an inference, and the two never share wording.** OpenCitations and Crossref supply the citation edges, hydrated against whichever source knows each DOI; a DOI that cannot be hydrated stays a DOI rather than acquiring an invented title. "Cites this paper" and "Shares 3 references" are different sentences because they are different claims.
- **Every card shows why it is there.** An 11-signal weighted mean over the signals that had evidence — semantic overlap, topic, methodology, citation relation, recency, author, impact, domain, novelty, open access — with the strongest three reasons printed under the card. Signals with no evidence are absent, not zero, so an uncited paper is not punished for a citation count nobody reported.
- **A number that is labelled as an estimate.** The percentage is a monotone calibration of the raw score, and every surface and the reader panel render the engine's own line: *Flipbook's estimated relevance scores, not scientific measurements.*
- **Ranking has to earn its recall.** Freshness alone cannot recommend: a topical floor sits inside the measured gap between a real topical match (0.19+) and word-level noise (0.17−, where "speed" matched "speed of light"), and a real citation bypasses the floor because the fact outranks a missing keyword.
- **Local, explainable semantics.** A 384-dimension feature-hashing embedder (`flipbook-hash-v1`) plus rule-based domain and methodology classification. No model is downloaded, nothing leaves the machine to embed a paper, and the words behind a similarity are the words the reason line names.
- **Reading is never blocked on discovery.** Opening a document schedules a background run through `discovery:document-open` without awaiting it; the reader panel paints cached results first and refreshes in place. Cached sets are stale-while-refreshing, and the cache lifetime is a setting rather than a constant.
- **Five surfaces and one drawer tab.** Sidebar → *Discovery* for Discover, Explore, Reading Queue, Research Topics and Recent Discoveries; the reader gains a *Related* tab in the existing panel plus a toolbar button, with Save and Dismiss on every row. A Research settings pane holds the sources, keys (Keychain, never the database), years, open-access preference, cache lifetime, notification consent and analyst switch.
- **Gaps are reported only when the papers state them.** A limitation cue plus a theme in at least two papers, quoted back with its source, and a corpus too small answers `insufficient-corpus` with a caveat instead of "nothing has been written on this".
- **Notifications are in-app and opt-in.** Nothing is announced until consent is recorded; there is no path to the system notification centre.
- **Fixed while proving it:** the discovery service was constructed before `aiService` existed, so a temporal-dead-zone throw left it `null` and silently unregistered every `discovery:*` handler; the queue's status set was built from objects instead of ids, so every status change failed; gap analysis read a field that limitation passages do not have and therefore always found nothing; clearing a numeric setting clamped it to the floor instead of restoring the default; and the cache-lifetime control wrote a key the engine never read.
- Documented in [`docs/research-discovery.md`](docs/research-discovery.md). 27 hermetic engine tests, a live-renderer suite for the five surfaces and the settings pane, and an opt-in live run against the real sources (`DISCOVERY_LIVE=1`).

### Flipbook AI
- **A document assistant that has to show its work.** A side panel asks the open PDF a question, retrieves the few passages that answer it, and returns prose with `[S1]`-style citations that resolve to a real page. The model sees labelled excerpts, never the file; page numbers travel only through evidence, so a model-written `[p. 42]` is stripped and a citation to a source that was never retrieved is dropped and counted.
- **Temporary highlights, not annotations.** The passages behind an answer are painted over the rendered page in a translucent, per-source colour, with a numbered marker and a staggered first-display animation. They are DOM nodes only: cleared when the answer changes, when the panel closes, when the book closes, or by **Clear highlights**. The PDF and the annotation sidecar are never written. Verified byte-identical in `test/ai-pipeline.test.js`.
- **Real geometry.** `main/ai/extract.js` produces page text and normalized item rects in one pass — lines clustered by baseline, columns read column-first, rotation applied through the viewport — so a quote sliced from the text can always be turned back into boxes. A rect is a CSS percentage, which is why zoom, page size and scrolling need no re-measure. Multi-line quotes become one rect per line.
- **Provider flexibility without a fake abstraction.** OpenAI-compatible SSE, Ollama NDJSON and OpenCode's real CLI and HTTP session interfaces sit behind one adapter contract. Provider or model changes take effect on the next question; API keys live in the login Keychain and never reach the renderer, the logs or the settings file. Failures are classified (`no_credential`, `provider_unreachable`, `rate_limited`, …) and say what to do.
- **Retrieval that degrades honestly.** BM25 plus cosine plus a phrase bonus, with page, section and selection scoping and per-page diversity. Embeddings are optional: without a model the index is keyword-only and the panel says so instead of implying semantic search ran. Scanned pages fall back to tesseract with word boxes, or report that OCR is unavailable.
- **An index that survives interruption.** One cache file per content fingerprint under Application Support; each page is appended to a `.partial` file as it is extracted, so closing the window mid-index resumes at the next page. Nothing is ever written next to the reader's PDF.
- **Context modes are visible.** The composer shows whether the question is about the whole document, the page in front of the reader, or a selection, and a selection in the page offers **Ask Flipbook AI** on right-click through a real pdf.js text layer.
- **Fixed while proving it:** following a hyperlink inside a book threw `ReferenceError: scheduleNearbyPages is not defined`, because the page sweep was declared inside the render pass while navigation looked for it outside. The scheduler is now published to the reader's scope, so link navigation pre-renders the pages it lands on.
- 30 assertions in `test/ai.test.js`, turn-lifecycle coverage in `test/ai-conversation.test.js`, a real-PDF-to-real-HTTP pipeline test, and a live-renderer test of the panel and highlight lifecycle. Documented in `docs/flipbook-ai.md`.

### Anna's Archive
- **Fast download is a contract, not a scrape.** `main/annas/fastdownload.js` builds `GET /dyn/api/fast_download.json` from the published parameters — required `md5` and `key`, optional `path_index` (collection) and `domain_index` (download server, e.g. `0` = "Fast Partner Server #1") — the same call `/fast_download/{md5}/{path_index}/{domain_index}` mirrors. Success is 200/204 with `download_url` and `account_fast_download_info`; the info is read into the servers and collections the account may use, in both the object and the positional-list shape.
- **A described failure is reported, not retried forever.** `{download_url: null, error: "Invalid md5"}` is classified as final and asked exactly once; an auth rejection, an unavailable file and a disabled account are final too, while a rate limit or an expired address is retried with the existing backoff. A `null` address is a failure even on HTTP 200.
- **The record page reads the metadata record.** `main/annas/record.js` maps `/db/aarecord_elasticsearch/md5:<hash>` onto the same shape the HTML detail parser returns: the merged `*_best` fields, ISBN lists, edition, `stripped_description_best`, `cover_url_best`, the collection list from `classifications_unified`, page count from the recorded `last_page`, and the per-collection `download_urls`, `ipfs_urls` and `torrent_paths` as display-only material. A record the mirror never cached answers `404` and is normal, so `service.detail` falls back to the page on any failure except an auth rejection.
- **The reader picks the server and the collection, when there is a choice.** The record page draws a server picker and a collection picker only when `account_fast_download_info` names more than one of either, and forwards the choice to the download request as `domain_index` / `path_index`. One option each draws no control at all, and nothing is preselected: the mirror default stays the default.
- 13 new tests in `test/annas-contracts.test.js` drive both payloads against their documented shapes, including the exact `{download_url: null, error: "Invalid md5"}` case and the JSON-record-beats-HTML-page path; the renderer check grew to 40 assertions. Documented in `docs/annas-archive-integration.md`.

### Thumbnails
- Genuine first-page previews everywhere: library grid and list, continue-reading, folder contents, search results, recent documents and the inspector all show the document's real first page instead of a generated plate.
- New engine under `main/thumb/`: one page render produces every size (list 112 px, grid 320 px, large 480 px), aspect preserved, page 1 only, never a full-resolution render. A 400-page book costs one page read, not 400.
- Three cache layers with one entry point: L1 in-memory LRU bounded by bytes (48 MB default) and pressure-aware, L2 persistent disk cache with atomic writes, magic-byte validation, sidecar metadata and per-document LRU pruning (256 MB default), L3 cloud cache validated against ETag, revision or length with a TTL fallback.
- Thumbnails are served over a private `flipbook-thumb://` scheme with immutable cache headers, so a re-mounted card is answered from Chromium's decoded-image cache instead of a file read.
- Priority generation: on-screen, near-viewport, recently-opened, recent-folder, then the rest — submitted through the shared process scheduler, deduplicated by document key, cancellable per view, with a cloud render budget so startup never fetches a library of remote PDFs.
- The renderer asks once per frame, paints any thumbnail it has already seen without a round trip, and patches cards one result at a time, so a slow cloud document cannot hold the rest of the view.
- Fixed: image-heavy documents failed to render at all. pdf.js bundles its own copy of node-canvas, so image XObjects were decoded into a canvas the app did not own and every page containing a raster image threw `Image or Canvas expected`. A canvas factory built from the app's own `canvas` module fixes every scanned book.
- Degradation is explicit: corrupt files, missing files, password protection and unavailable cloud copies each produce a classified placeholder, never an empty card and never an error in the view.
- Changes invalidate correctly: editing a document re-renders it, renaming keeps the preview, and cloud previews are dropped when the remote revision moves.
- Cached covers are now instant: every library read carries the preview URL for rows already on disk (`engine.peek()`, a stat plus a sidecar read, no render and no network), and the renderer paints it as a CSS layer inside `mount()` — no request, no decode promise, no fade. Measured in the running app on a 497-book library: time to first cover **60–101 ms → 0–1 ms**, paint p50 **91–131 ms → 0 ms**. Cold cards are unchanged. A missing size reuses the closest cached one (`fallback`) and upgrades when visible; covers from the pre-engine cache are served through `flipbook-thumb://legacy/<bookId>` so a document whose cloud fetch times out still shows a real page.
- Measured (`npm run bench:thumbs`, 150-book corpus): memory hit p95 0.0 ms, disk hit after restart p95 0.0 ms, uncached local render p95 31 ms, grid-to-list switch p95 0.0 ms with no re-render, first thumbnail of a cold view 92 ms, cloud restart reuse 0 network ranges. Full numbers and methodology in `docs/benchmarks/thumbnails.md`.

### arXiv Research Portal
- A real, working arXiv section in the sidebar: **Discover**, **Search arXiv**, **Categories**, **Latest**, **Popular**, **Saved Papers**, **Reading History** and **Downloads**, with a full paper page and a citation sheet.
- Talks to the live `export.arxiv.org` API — no key, no account (the API is public and unauthenticated), no mock data anywhere in the shipped app.
- Rate limiting is enforced in one module and one place: a serial queue with a hard floor of three seconds between request starts, single connection, no parallelism. 429 `Retry-After` honoured, 503 retried twice with backoff, 404 not retried. Ten-minute search cache, one-hour metadata cache, in-flight dedupe.
- A paper **is** a book. Saving a paper writes an ordinary library row plus one `paper_meta` row, so a saved paper appears in All Books, can be tagged, filed in a folder, favourited, bookmarked, found by the universal search, organised by AI Organize and included in a backup. No second catalogue, no second database.
- Advanced search over the real taxonomy: query, field, category (8 groups, 20 archives, 159 category ids generated from arXiv's own page), author, submitted-date range and sort order. `node tools/arxiv-categories.js --check` fails when the taxonomy goes stale.
- PDFs download into `Application Support/flipbook/Research/arXiv/<Subject>/<id>-<slug>.pdf` through a `.part` file that is validated (magic bytes, `%%EOF`, declared length) and only then renamed, so an interrupted download can never be read as a truncated book. Existing valid copies are reused; HTML error pages are rejected; 20 MB of headroom is required before starting.
- Papers open in the same reader as everything else, online through the streaming path or straight from the verified offline copy.
- Citations in six formats (BibTeX, APA, MLA, plain text, RIS, CSL-JSON) that never invent a DOI or a journal reference: when arXiv has neither, the UI says so.
- Version checks in batches of 50 papers per request, with an explicit "update" that never silently replaces the downloaded file.
- Hand-written, dependency-free XML parser: namespaces resolved from the document, DOCTYPE skipped uninterpreted (no XXE, no entity bombs), and text kept as ordered nodes so markup inside a title or abstract reads back in the order it was written.
- 27 tests over parsing, rate limiting, retries, cache shape, taxonomy integrity, saving, downloading, updates and citations, plus an end-to-end check of the section in a real window (20/20).
- Documented in `docs/arxiv-integration.md`.

### Visual Indicators
- Universal online-only indicator: small green circular indicator positioned directly at the end of filenames for files requiring an internet connection.
- Works consistently across Grid view, List view, Compact view, Detail view, Continue Reading, Folder contents, Search results, and Inspector panel.
- Hover tooltip: "Online only — Internet connection required", with ARIA `role="status"` and accessible labels.
- Native macOS design with light and dark mode tokens (`--indicator-online`), flex/inline layout alignment, and seamless real-time status transitions.

### Offline Availability
- Make Available Offline: download cloud books to `.flipbook/offline/` with background streaming, abort signals, and progress reporting.
- SHA-256 and byte-count integrity validation prior to publication; automatic cleanup of partial `.part` files on failure or quit.
- Reader automatically reads the verified offline copy via buffer path without network dependency, identical to local files.
- Cache management: inspect offline usage, remove individual offline copies, or enforce cache quotas.

### Folder Browsing
- Browse local directories and Google Drive cloud folders in place without copying files into the library.
- Fixed: a Google Drive folder listed a fraction of its contents. Every listing strategy was tried in order and the first one to answer *anything* won, but the anchor scan matches page chrome before it matches entries — so the 500-book library root listed as a single file, and a 65-entry folder listed as 1. Both folder views are now fetched in parallel, all five strategies are scored on each, and the richest answer is unioned by id: **1 → 27 entries** on `1cYioTJnzB_…`, **1 → 65** on `1CgN7DE3pN…`. Listings are cached for 60 s (`clearDriveListingCache()` drops it), so a second visit is 0 ms instead of 1.8 s, and after a listing lands up to 8 subfolders are resolved in the background so entering one is a cache hit rather than a two-second wait (`main/stream.js`).
- History navigation with back/forward controls and deep breadcrumb trails (`/`).
- Distinguishes empty folders, permission denied errors, and missing/moved folders with dedicated recovery options (Locate / Try Again).
- Fixed: a Google Drive folder added from a link showed no contents and would not open. The page's account header link (`Sign in` → `accounts.google.com/…?continue=<folder url>`) was read as a folder entry, so the listing contained exactly one "child" - the folder itself - and the real children were never parsed. Ids are now resolved from the URL path only, an entry carrying the id being listed is discarded, and each listing strategy is tried until one returns a real child (`main/stream.js`).
- Fixed: Drive folders are stored under their real name. The folder page's title is read when the link is added, so the library entry is "The Data Scientist's Toolbox - Moad HANI" instead of "Drive folder" (`main/stream.js`, `main/folders.js`, `main/ipc.js`).
- Fixed: a Drive folder whose own id appeared as its only entry no longer renders as a self-referencing subfolder; it reports as empty instead (`main/folders.js`).
- Faster folder browsing: a cloud folder's listing is remembered, so reopening it paints immediately (100 ms instead of 1.8-3 s) and the background refresh patched in when it arrives changes nothing on screen unless the contents actually changed.
- Cloud preview thumbnails stand down while a book is open, so they no longer queue in front of page reads.

### File Management & Deletion Safety
- Strict separation between removing library references and moving local files to the macOS Trash (`library:remove` vs `library:delete`).
- Cloud originals are protected: destructive operations are refused, offering offline cache removal instead.
- Rollback safety on failure: if any file fails to move to Trash, the operation stops and the library entry is preserved.

### Streaming
- Open a PDF from a share link without importing it: Google Drive, OneDrive, Dropbox and direct https URLs are normalised to their raw bytes.
- **One request per document instead of one per page.** A ranged read against Drive costs 2.6–3.4 s to first byte in this environment, and parallel connections do not raise the host's per-file ceiling (measured at 1, 2, 4, 8, 12 and 16 sockets: 0.18 → 1.67 MB/s, flat past eight). The open is now a single continuous response: its headers are the descriptor, so the probe round trip disappears as well, and the body is read as fast as it arrives into 1 MiB blocks that serve reads and feed the segment cache. Range requests remain for jumps beyond the stream's reach and for the tail of documents too large to reach quickly. A 2.3 MB book: **12.1 s → 4.6 s**, of which page turns were **5.9 s → 0.5 s**; with the tail taken from the stream instead of asked for twice, the same book is 3.8 s in **one HTTP request and 100 % of its bytes**. An 89.9 MB book reaches page 1 in **9.5 s instead of 21.3 s**. Measured through the real renderer in the booted app, a 2 MB Drive book now paints its first page in **4.0 s** with 100 % of its bytes fetched and reopens in **456 ms**; on the same cold cache the old transport had not finished opening inside five minutes. Full measurements in `docs/benchmarks/drive-transport.md`.
- Fixed: a Drive link paid a ~0.9 s redirect. Links are rewritten to the host that serves the bytes (`drive.usercontent.google.com/download?id=…`) instead of being followed through `drive.google.com/uc`.
- Read-ahead is demand-driven rather than greedy: the stream stops 2 MiB past the requested frontier and each read extends that frontier by 4 MiB, so a book being read keeps about six seconds of runway at the host's ceiling while a document opened only for a cover thumbnail stops after a couple of megabytes. Retention behind the cursor is capped at 64 MiB; evicted bytes are still in the segment cache.
- A reopened book resumes the stream at the first missing block (`Range: bytes=<cached>-`) instead of starting the download again.
- Add a public Google Drive folder as a whole: its PDFs are listed from the embedded folder view and added one at a time, so a single bad file does not fail the batch.
- Byte-range reads where the host supports them, held in memory for the session; nothing is written to the library or to disk.
- Hosts that ignore Range fall back to a single full fetch, capped at 512 MB.
- Fixed: opening a cloud book downloaded the same bytes twice. The first window was written to the segment cache but never held in memory, so pdf.js immediately asked the network for bytes the open had just fetched.
- Fixed: a speculative prefetch and the page read that followed it fetched overlapping ranges; a demand read now waits for the window already in flight and reads it from memory instead. A full sequential pass of a 9 MB document transferred 117% of it before this, 103% after.
- Fixed: closing a book was a no-op. The renderer asked for it, but no handler existed for the request, so every opened book kept its resident chunks and its range queue for the life of the process. Handles now go idle instead of away, which also makes a reopen 190 ms.
- Fixed: streaming progress raised `formatBytes is not defined` on every progress event, so the reader's loading bar never advanced.
- Fixed: the window returned to pdf.js could contain zeroes when a prefetch landed mid-read, which surfaced as "Invalid PDF structure" on a cold open of a larger book.
- Faster opens: the first window is one round trip sized by a time budget (a fast host fills 1 MB, a slow one hands over what arrived), the tail read rides alongside the probe instead of following it, the probe window is remembered in memory, and chunk size is set by round trips rather than bandwidth. Four to six range requests per open became two; a 2.4 MB book opened in 2.6-3.4 s where it took 5.8-8.1 s.
- Faster repeat opens: a reopened book reads its first window from the segment cache on disk (190 ms) instead of repeating the connection.

### Reader
- Page overview: a thumbnail of every page, used to jump anywhere in the book.
- One-click paper toggle in the reader toolbar, so light and dark paper no longer require opening settings.
- Two-finger pinch to zoom, driven from trackpad wheel-as-pinch events without feeding back into its own resize.
- Fullscreen edge-reveal chrome, so reading surface is unbroken until you reach for the controls.
- Smoother page turns; paginated path avoids re-rendering on gesture.
- Three paper treatments — light, sepia, dark.

### Library
- Redesigned library and reader around a "paper and ink" design system, with all values in `renderer/tokens.css`.
- Collections, favourites, grid/compact/list views, sort by title, author, page count and recency.
- Search across title, author and path, case-insensitive, ranked with title matches first, `LIKE` metacharacters treated literally.

### AI Organization and Archives
- AI organization now works with nothing installed. A built-in analyzer (rules over title, author and extracted text, with word-boundary matching and ranked subjects) is the first agent in the list, runs in-process with no CLI and no network, and is the default for automatic runs.
- A failing agent no longer ends in an error with no library change. Quota (429), rate-limit, auth, network and missing-executable failures are classified, and an optional fallback finishes the run with the built-in analyzer while the review step states which engine actually produced the taxonomy.
- "Automatic organization" in Settings: off by default, files imported documents after a debounce (250 ms–120 s, default 8 s) when at least *n* documents are unorganized. Disabling it cancels anything pending. Manual runs remain available while automation is off.
- Every run is recorded (`organize_runs`): agent, mode, scope, documents filed, folders created, failures, fallback use, error and duration; each AI-created category stores its `source`, `runId` and `agent`, so provenance is a fact in the database rather than a guess from the folder name.
- New **Archives** view (sidebar, ⌘6): AI-created folders grouped by their top-level category, each row showing its path, how many documents sit under it, the agent that made it and when, plus the run history. User-made folders never appear. Opening a row navigates to that category.
- Fixed: "Thermodynamics" was filed under Classical Mechanics because the classifier matched the word "dynamics" inside it; scoring now requires whole words and a subject needs a real share of the top score to be added.
- Fixed: `renderer/research.js` threw `Cannot access 'surfaces' before initialization` at load, aborting the whole Research module.
- Verified in the running app (`tools/archives-verify.js`): the modal drives the built-in analyzer end to end, applies 10 folders across 3 categories for 5 documents, the archives view renders them grouped, and a following automatic pass reports nothing left to organize.

### EPUB
- `container.xml`/OPF parser: title, spine order and cover extraction.
- Chapters combined into a single HTML document for paginated reading.

### Editing
- Page editor UI: rotate, delete, reorder, extract, merge, insert text, extract text.
- All PDF mutations write atomically via a temp file, verified by tests.

### Annotations and notes
- Annotation overlay layer in the reader, redraw and debounce handling, sidecar persistence.
- Bookmarks and free-text notes attached to page numbers.

### Storage
- SQLite library store via `better-sqlite3`, with schema migrations that keep existing books working when new columns are null.
- Calibre-style metadata columns: series index, publisher, publication date, description, genre.

### Fixes
- Covers now render by passing `Uint8Array` to pdf.js.
- Reorder now persists through the editor IPC path.
- `books:readFile` restricted to known book ids.
- Full-page sticky layer no longer blocks annotation drawing.
- Progress flushes on window close.

## 0.1.0 — initial

- Offline Electron renderer with the PDF viewer ported from the browser build.
- PDF import service with first-page cover rendering and metadata extraction.
- Initial test suite on `node:test`, including the `test:electron` script for native-module ABI compatibility.

## Tags

- `pre-redesign-checkpoint` — snapshot taken before the paper-and-ink redesign, useful for comparing the previous visual system.
