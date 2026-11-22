# The research workspace

Flipbook reads one PDF well. This layer makes it a place to *work*: several
documents at once, organised into workspaces, searchable across the whole
library, with notes and an assistant that can point at a page and be checked.

This document is the map: what the pieces are, where state lives, how the
schema migrates, what the keyboard does, what was measured, and what is not
there yet.

---

## 1. Three layers of state, and why

| Layer | Lives in | Survives a quit | Answers |
|---|---|---|---|
| Live tabs, panes, workspaces | `main/session.js` → `workspace.json` | yes (atomic write) | "what is open right now" |
| Durable research data | SQLite (`flipbook.db`) | yes | "what do I have, what did I read, what did I write" |
| Renderer memory | the page | no | "which documents are parsed right now" |

The split is deliberate. A tab is a *view*; a collection membership is a *fact*.
Writing every tab drag into SQLite would make the database a log of the UI.
Writing notes into the session file would lose them on a corrupt quit.

```
main/
  session.js            live state, atomic JSON, backward compatible
  workspace/
    schema.js           additive DDL + version marker
    store.js            collections, links, notes, visits, events, search
    relationships.js    similarity / shared authors / citations → suggestions
    ipc.js              workspace:* collections:* links:* researchNotes:* history:* search:*
  ai/
    multi.js            retrieval across a chosen document set
    service.js          single- and multi-document conversations

renderer/
  workspace/space-model.js   the whole workspace model, pure data
  spaces/host.js             chrome, drawer, overlays, shortcuts, reading tracker
  spaces/{assistant,notes,related,search,overview,collections,history,organize,snapshots}.js
  tabs/tab-manager.js        mounts workspaces, keeps documents warm, evicts
```

`space-model.js` is pure data with no DOM access, which is why the tests for the
model are fast and why the same code can be exercised in Node.

---

## 2. Workspaces

A workspace is:

```js
{
  id, name, color, icon,
  tabState,              // TabModel: tabs, groups, active tab
  layout,                // SplitModel: 1–2 panes, orientation, ratio
  paneStates,            // per tab: { page, zoom, scroll, query }
  paneTabs: [a, b],      // which tab is in which pane right now
  focusedPane,
  panels: { right, rightWidth, left },
  createdAt, updatedAt
}
```

Rules the model enforces rather than documents:

* one document is one tab per workspace — opening it again focuses the tab
  (`forceNew: true` is the deliberate exception, for comparing two pages);
* moving a tab to another workspace that already shows that document focuses
  the existing tab instead of creating a duplicate;
* the last workspace cannot be deleted;
* duplicating a workspace copies tabs, groups, layout and reading positions
  with fresh ids, and leaves the original untouched;
* split view never shows the same tab in both panes.

Up to 24 workspaces; two are kept warm (`SPACE_KEEP_ALIVE = 2`). Switching
workspaces is a pointer change and a re-mount, never a reload: the documents of
the outgoing workspace stay parsed until a third one pushes them out, at which
point their pdf.js documents are released.

### Backward compatibility

Phase 1/2 wrote `{ open, tabs, layout, paneStates }`. `SpaceModel.normalize`
detects that shape, lifts it into a single workspace called *Research*
(`migratedFrom: 1`), and keeps every tab, its page and the split. Nothing from
an older session is discarded, and no migration step is required from the user.

---

## 3. Data model and migration

`main/workspace/schema.js` is additive: it only runs `CREATE TABLE IF NOT
EXISTS` / `CREATE INDEX IF NOT EXISTS`, sets `PRAGMA user_version` for the
workspace schema, and records `workspace.schema` in `library_state`.

| Table | Holds |
|---|---|
| `workspace_snapshots` | named copies of a whole workspace set (`state_json`) |
| `research_collections` | a name, a colour, a description |
| `collection_items` | *(collection, book)* membership — many-to-many, no file duplication |
| `document_links` | `from_book_id`, `to_book_id`, `kind`, `source`, `explanation`, `evidence_json`, `confidence` |
| `research_notes` + `research_notes_fts` | notes anchored to a document and page, full-text indexed |
| `research_note_refs` | cross-document citations from a note |
| `page_visits` | which page of which document, when |
| `workspace_events` | a bounded (80-row) timeline for "recently closed" |

Nothing in the existing `books` / `book_page_texts` / `book_page_texts_fts`
schema changed, so an existing database opens without a migration pass. A
database created before this feature simply gets the new tables on first start.

### The auto-link invariant

```js
workspaceStore.addLink({ source: 'auto' })          // throws
  // → "A suggested relationship needs an explanation and evidence"
```

The rule lives in the store, not in the panel. An automatic edge must carry:

* `explanation` — a sentence a reader can read ("BERT pre-training shares 1
  author (ashish vaswani); overlaps on 7 content terms…");
* `evidence` — at least one row with a page (and a quote when available).

A manual edge may be bare, because the reader is the explanation. `Keep` on a
suggestion promotes it from `auto` to `manual` rather than hiding the reason.

---

## 4. Search

Search is grouped per document, not per page hit: a document appears once with
its best few snippets, sorted by bm25. One long document cannot fill the result
list.

* The index is `book_page_texts_fts` (FTS5). A search never parses a PDF; the
  main process only queries what the indexer already wrote.
* Scopes: the open document, all open documents, the active workspace, the
  whole library. The scope travels with the result (`scope: 'document'|'library'`).
* A title/author match is added when the query names a paper whose pages never
  spell the name out (`titleMatch: true`), so a search for a paper finds it even
  if the PDF is a scan.
* Clicking a hit opens the document at that page and flashes the term in the
  page's text layer (a retry walk, because the text layer arrives after the
  page does). Assistant citations are the ones that draw real rectangles, and
  only from rects the extractor produced.

Benchmark (200 documents, 24 000 pages, in-memory): a common term across the
entire library returns a grouped result in **12 ms p50 / 15 ms p95**; a term in
one document in **2 ms**; a scoped search in **4 ms**. See §9.

---

## 5. The multi-document assistant

`main/ai/multi.js` answers from a set of documents, not from the library:

* retrieval runs **per document**, so the longest document cannot win by weight
  of chunks; results are merged round-robin with a per-document quota;
* every source is numbered and carries `bookId`, `docId`, `documentTitle` and
  `page` — a citation is clickable because the identity travels with it;
* pages reach the reader only through citations. A page number the model writes
  in prose is not trusted; bracketed page markers it invents are stripped by
  `finalizeAnswer`, and a marker that names no provided source (`[S99]`) is
  removed;
* the prompt requires `Interpretation:` for inference, requires naming the
  document in prose, and requires saying when a document does not address the
  question. The panel renders `Interpretation:` in its own block so a claim and
  an inference never look alike;
* changing the document set mid-conversation clears the earlier turns: an old
  citation must never point at a document the reader is no longer asking about.

Highlighting: a citation with `rects` is drawn by `renderer/ai-highlight.js` on
the page; without rects the page is still opened and the term is flashed. The
assistant never invents a highlight rectangle, because a rectangle it did not
receive from the extractor would point at the wrong words.

---

## 6. Reading history

* `history.recordVisit` — the reader's page is recorded by the host on a 5 s
  poll (only when the reader is open and the page changed).
* Re-visiting the same page within five minutes is not a new visit.
* A visit also updates the document's own `last_page` / `last_opened_at`, which
  is what "Continue reading" and the library progress bars read.
* The history panel shows: **Reading** (continue reading, then visits grouped by
  day), **Timeline** (workspace events), **Recently closed** (a closed workspace
  can be restored with its tabs, because the event carries the payload).

---

## 7. Tab organisation: suggestions, never action

`spaces/organize.js` produces suggestions from the *current* state:

| Signal | Suggestion |
|---|---|
| the same document open in two workspaces | consolidate |
| ≥2 ungrouped tabs sharing an author | group them under that author |
| ≥6 tabs and no groups | group by author |
| ≥3 documents still on page 1 | review in the overview |
| ≥2 workspaces holding one document each | review workspaces |

Each card states the reason and offers one action (`Group them`, `Open
overview`, …). Nothing moves until the reader clicks, and a dismissed
suggestion stays dismissed for the session. There is no code path that
reorganises tabs on its own, and the panel says so in its own words.

---

## 8. Interface

```
┌──────────────────────────────────────────────────────────────┐
│ workspace switcher · tabs · new tab                          │
├───────────┬──────────────────────────────────┬───────────────┤
│ spaces    │                                  │ AI │ Notes │  │
│ library   │            the page              │ Related       │
│ groups    │                                  │               │
└───────────┴──────────────────────────────────┴───────────────┘
```

* **Switcher** (top left): every workspace with its colour, tab count and slot,
  plus rename / recolour / duplicate / delete, overview and snapshots.
* **Left column**: workspaces, library views, collections, groups.
* **Centre**: the split reader. Unchanged from Phase 2.
* **Right drawer**: AI assistant, notes, related documents. The drawer is a
  real column, not a sheet over the page: opening it narrows `#readerBody`
  (the flex parent of the stages) by `--sp-drawer-w` and re-fits the flipbook,
  so the spread is genuinely smaller rather than padded and slid under the
  panel. The drawer starts below the tab strip plus the toolbar and stops above
  the footer, so the workspace switcher, the document toolbar and the page
  scrubber all stay clickable. The next-page arrow is offset by the same width.
  Width is draggable and remembered per workspace.
* **Overlays**: search, overview, collections, history, organise, snapshots.
  `Esc` closes the topmost one and nothing below it.

### Keyboard

| Shortcut | Action |
|---|---|
| `⌘⌥1` … `⌘⌥9` | switch to workspace 1…9 |
| `⌘⌥⇧O` | workspace overview (⌘⇧O is already *import folder*) |
| `⌘⇧F` | search across documents (⌘F stays in-document find) |
| `⌘⇧K` | collections |
| `⌘⇧E` | organise suggestions |
| `⌘⇧N` | notes panel |
| `⌘⇧A` | AI assistant panel |
| `⌘⇧R` | related documents panel |
| `⌘⇧G` | new workspace |
| `⌘Y` | reading history |
| `Esc` | close overlay → close drawer → leave reader |

Shortcuts are registered in the capture phase so a panel that stops
propagation cannot swallow the app's own keys, and letter shortcuts are ignored
while typing in a note or the question box — except search, which is a jump out
of writing and keeps the draft.

---

## 9. Measurements

`npm run bench:workspace` — 200 documents × 120 pages = 24 000 indexed pages,
in-memory database, Electron's own runtime:

| Measure | p50 | p95 |
|---|---|---|
| switch workspace (model) | 0.001 ms | 0.002 ms |
| serialize 12 workspaces × 10 tabs | 0.012 ms | 0.022 ms |
| normalize (restore) the same | 0.22 ms | 0.28 ms |
| search, common term, library-wide | 12.4 ms | 14.7 ms |
| search, term in one document | 2.1 ms | 2.9 ms |
| search, phrase | 14.0 ms | 16.4 ms |
| search, scoped to one document | 4.0 ms | 4.7 ms |
| search, no hits | 0.05 ms | 0.15 ms |
| snapshot save (32 tabs) | 0.037 ms | 0.069 ms |
| snapshot restore | 0.012 ms | 0.017 ms |
| links:list | 0.007 ms | 0.009 ms |

Results are written to `benchmarks/results/workspace-<label>.json`; the run
quoted here is `npm run bench:workspace -- --label=2026-11-19`.

The numbers that matter: switching a workspace costs a microsecond of model
work, so any latency a reader notices is document mounting and is addressed by
the keep-alive window; a library-wide search is an index query in the low tens
of milliseconds at a size no personal library reaches.

Non-blocking guarantees:

* indexing runs in the main process, off the renderer thread, resumable via a
  `.partial` index file;
* the UI never waits on indexing to render — a panel says `n of m indexed` and
  offers *Index now*;
* a running assistant turn can be cancelled (`Stop`), and a new question
  cancels the previous one.

---

## 10. Tests

```
npm test                       # no Electron window needed
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --no-sandbox --test test/spaces-ui.test.js          # chrome, drawer, overlays, keys
./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --no-sandbox --test test/spaces-doc-ui.test.js      # a real document in a workspace
```

The two UI tests run against a **copied** userData directory
(`test/helpers/sandbox.js`): they open documents, create workspaces and write
notes, and pointed at the real profile they left duplicate workspaces and
synthetic page text behind. The copy still holds a real library, so the test
opens a real book.

| File | Covers |
|---|---|
| `test/workspace-model.test.js` | 17 tests: dedupe, moves, split, duplicate, delete, unload candidates, round trip, legacy migration, corrupt input, overview rows |
| `test/research-workspace.test.js` | 13 tests: grouped search, collections, the auto-link invariant, explained suggestions, note refs and Markdown export, visit throttling, event pruning, snapshots, index status |
| `test/multi-assistant.test.js` | 7 tests: balanced retrieval, prompt rules, classification, citation identity, invented markers, refusal, document-set change, turn history |
| `test/spaces-ui.test.js` | 7 tests: panels and overlays mount and close; shortcuts reach the same commands; no renderer errors |
| `test/spaces-doc-ui.test.js` | 5 tests: opening a book into a workspace, overview membership, workspace switching keeps tabs, cross-document search, note written against the open page, related panel |

The cross-document search leg indexes one page with a known word through the
app's own store, so it asserts index → hit → page rather than "whatever pdf.js
had painted".

The model and store tests found three real defects while being written: groups
called a `TabModel` entry point that did not exist under that name; the
overview's "on screen" flag was always false because the live pane occupancy was
never written back into the saved layout; and `replaceAutoLinks` silently
dropped every suggestion because it read `fromBookId` from the suggestion rather
than from its own argument. Driving the real snapshot overlay found a fourth:
`saveSnapshot` counted tabs only at `workspace.tabs`, so a whole-spaces payload
(`workspace.tabState.tabs`) was saved with a tab count of zero.

---

## 11. Limitations, stated plainly

* **Snapshots are manual.** There is no automatic snapshot before a destructive
  action. The switcher offers one click; it is not taken for you.
* **Relationship suggestions are lexical.** Shared authors, shared content
  terms and citation-like page hits. They say why they exist because they are
  shallow, and a reader can judge them. There is no model-generated edge, and
  therefore no hallucinated one.
* **The assistant needs an index.** A document that has not been indexed cannot
  be asked about; the panel reports it rather than silently dropping it.
* **Highlighting depends on rects.** A citation can open the right page without
  rects, but it cannot draw a box it was not given; in that case the term is
  flashed instead.
* **Collections are flat.** No nesting, no smart collections, no saved
  searches. Membership is a row, which keeps the many-to-many honest.
* **Visits are page-level.** Scroll position inside a page is remembered per
  tab, not in history.
* **Organise suggestions are heuristic thresholds** (see §7), not ranked by a
  model, and dismissed rules reset when the app restarts.
* **One library.** Workspaces organise what is in the library; they do not
  partition it.
* **A document's name comes from the library row.** Tabs opened before that row
  is read (for example from a restored session) may briefly be titled
  “Untitled”; the overview and the assistant fall back to the book record
  instead of showing an id.
* **Paper colour is a reader setting, not the app appearance.** In a dark
  window a light paper stays light, because it is independent of the chrome and
  remembered per reader.
* **Search is lexical.** bm25 over the page index, with a title fallback. The
  assistant's retrieval adds stemming and optional vectors; library search does
  not, on purpose, because it must return in milliseconds and be explainable.
