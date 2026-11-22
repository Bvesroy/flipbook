# Reading Intelligence

Reading activity is recorded as it happens, not inferred from page loads. This
document is the contract: what is measured, where it lives, which store is
authoritative, and how the reader, the dashboard and other features consume it.

Implementation:

| Module | Responsibility |
| --- | --- |
| `main/reading/schema.js` | Additive DDL, version marker, analytics authority declaration |
| `main/reading/model.js` | Pure rules: idle split, streak, progress, status, goals, milestones |
| `main/reading/store.js` | Session ingestion, incremental aggregates, queries, highlight join |
| `main/reading/service.js` | Startup recovery, retention, suspend/lock/quit closure |
| `main/reading/ipc.js` | The `reading:*` surface |
| `renderer/reading/tracker.js` | Presence detection, heartbeats, per-tab sessions, annotation engagement |
| `renderer/reading/dashboard.js` | Reading overlay: overview, timeline, documents, highlights, goals/settings |

## 1. Authority

**Every duration, page count, streak, average and timeline entry is derived from
`reading_sessions`, `reading_day_stats` and `reading_page_stats`.** Declared in
`main/reading/schema.js` as `ANALYTICS_AUTHORITY` and returned by
`reading:stats` as `authority`.

`reading_history` (`main/store.js`) and `page_visits` (`main/workspace/schema.js`)
remain navigation/resume logs. They answer "where was I?" and are never read as
reading time by this module. Feature 06 and Feature 07 call `reading:stats`,
`reading:daily` and `reading:sessions`; they do not query tables.

The only fact borrowed from `reading_history` is a resume position, once: when a
pre-tracker library first opens a document, a `reading_document_stats` row is
created from the last recorded page with `total_active_ms = 0` and
`source = 'history'`. No session, day or duration is invented.

## 2. What counts as reading

A session is reported by `renderer/reading/tracker.js` only while all of these
hold:

1. the reader is open;
2. the window is focused and the document is visible;
3. real input (pointer, key, wheel, touch, scroll) happened within the idle
   threshold;
4. a page from that document has painted, so time spent waiting for a cloud
   download is not counted;
5. no sheet, drawer, assistant or dialog is covering the page. Time spent in the
   dashboard, settings or a chat panel is not reading time.

The focused pane is the only pane credited in split view. When focus moves, the
losing pane is closed out as inactive before the new pane starts reporting, so a
switch is never credited to both documents. A page flip is reported immediately
as a beat on the new page, so the seconds before the flip stay with the page that
was on screen.

The main process does not trust the presence flag alone. Each heartbeat gap is
split by `classifyGap`:

- `active`: `min(gap, idleThresholdMs)` is active, the rest is idle;
- `inactive`: the whole gap is idle;
- a single gap is capped at six hours, so a laptop resuming from sleep cannot
  record a multi-day block.

Time between a crash and the next launch is not credited. Startup recovery ends
a stale session at its last heartbeat.

Defaults (all configurable in the dashboard):

| Setting | Default | Bounds |
| --- | --- | --- |
| Idle threshold | 120 s | 15 s – 15 min |
| Heartbeat | 10 s | 5 – 60 s |
| Streak minimum | 1 active min/day | 0 – 120 min |
| Streak definition | any active day | active / daily goal met |
| Daily goal | 30 min | 0 – 600 |
| Abandoned after | 30 days | 7 – 365 |
| Event retention | 180 days | 7 – 3650 |
| Daily soft cap | off (0) | 0 – 1440 |

## 3. Data model

All tables are `reading_*`, created with `CREATE ... IF NOT EXISTS`, versioned in
`library_state` under `reading.schema`, and cascade from `books(id)`. No
`PRAGMA user_version` is touched.

| Table | Grain | Purpose |
| --- | --- | --- |
| `reading_sessions` | one stretch in one tab pane | start/end, active/idle ms, pages, turns, progress, completion, day, close reason |
| `reading_events` | one meaningful event | session/page/annotation/progress log; pruned by retention |
| `reading_session_pages` | session × page | dwell, visits, annotation ms, first sequence (reading order) |
| `reading_page_stats` | document × page | lifetime dwell, visits, annotation ms/views, max dwell |
| `reading_document_stats` | document | status, percent, page, totals, first/last read, completion, manual flag |
| `reading_day_stats` | day × document | active/idle/sessions/pages/turns for every chart, timeline and streak |
| `reading_annotations` | document × kind × source id | observed highlight/note identity, page, revisits; **no text** |
| `reading_goals` | goal | scope (global/subject/book), metric, period, target |
| `reading_milestones` | kind × threshold | achieved once, when a real total crosses it |
| `reading_settings` | key/value | normalized settings JSON |

Writes are incremental: one heartbeat updates the session, the session page, the
lifetime page, the document and the day rollup in one transaction. No dashboard
query walks raw events.

## 4. Progress and status

Persistent state per document: `unread`, `started`, `in_progress`, `completed`,
`paused`, `archived`. Progress is stored as both a percentage and a page.

- Opening starts a session; a page beyond the first (or a minute of active
  reading) moves an unread document to `in_progress`.
- Reaching the last page completes it; a revisit never demotes a completed
  document.
- A manual pause or archive yields to real reading.
- `reading:setProgress` is the manual path: page, percent and/or status. Any
  manual progress produces an active state (last page = completed), and
  `manually_set` prevents activity from silently reversing it.

## 5. Annotations

Highlights and notes stay in their existing sidecars. The reading log keeps only
identity, page and kind, joined with the sidecar at query time by
`reading:highlights`. That means:

- there is exactly one copy of a highlight's text;
- editing or deleting a highlight is immediately reflected;
- the event log contains no page text and no keystrokes.

Hovering a highlight (`[data-highlight]`) or sticky note (`.sn[data-note-id]`)
records an engagement interval. `annotation_ms` on a page and in a session is a
separate measure of time spent examining annotations. It is never added to
`active_ms`, so the two numbers cannot be summed into a larger duration.

## 6. IPC surface

All channels are registered in `main/reading/ipc.js` and exposed by `preload.js`
as `window.flipbook.reading`.

Write path:
`startSession`, `beat`, `page`, `endSession`, `closeAll`, `annotation`,
`syncAnnotations`, `setProgress`, `settings.update`, `goals.save`,
`goals.remove`, `milestones.check`, `prune`.

Read path:
`summary(bookId)`, `documentState(bookId)`, `documents(opts)`,
`sessions(opts)`, `daily(opts)`, `timeline(opts)`, `stats(opts)`,
`pages(bookId)`, `highlights(opts)`, `goals.list()`, `goals.all()`,
`milestones(opts)`, `settings.get()`, `diagnostics(bookId)`.

`reading:stats` returns `range`, `authority`, `totals`, `averages`, `today`,
`daily`, `weekly`, `mostRead`, `mostRevisited`, `bySubject`, `abandoned`,
`completed`, `streak`, `milestones`, `goals`, `lifetime`, `settings`.
`period` is `day | week | month | year | all`. For `all`, totals are lifetime and
the daily series is bounded (`range.chartFromDay`) rather than filling decades.

## 7. Retention

`reading_events` is the detailed log and is deleted after
`eventRetentionDays` (default 180). Pruning runs at startup, immediately when
the setting is lowered, and every six hours while the app stays open. Sessions,
session pages, page stats, day stats, document stats, annotations, goals and
milestones are permanent history. Deleting a book cascades its reading rows,
which is intentional: the rows describe that document.

## 8. Reader and dashboard integration

- The tracker starts from `renderer/index.html`; no other renderer module had to
  change. It polls once a second, reports immediately on a page change, and only
  heartbeats while present.
- Sessions are keyed by tab. Tab switches do not end a session; tab close,
  document change, reader close, suspend, lock and quit do.
- The dashboard registers itself as the `reading` overlay in the Spaces host and
  adds a sidebar entry under **Insight**. `⌘⌥R` opens it.
- Timeline, document and highlight entries open through `ctx.openBook(bookId)`
  and then ask `Reader.goToPageNumber(page)` for the recorded page once the pane
  has painted. The host's `page` option is not wired to a reader method, so the
  dashboard pages explicitly instead of relying on it; the document still opens
  in the current tab or split pane, the same path as the library.

## 9. Acceptance mapping

| Requirement | Where it is proven |
| --- | --- |
| Accurate session durations, idle split | `test/reading-model.test.js`, `test/reading-store.test.js` |
| Session lifecycle across tabs/panes | `test/reading-store.test.js` (independent sessions, resume), `test/reading-ui.test.js` (two panes) |
| Page dwell, visits, revisits, skips, sequence | `test/reading-store.test.js` (`pageReport`) |
| Persistent progress, manual adjustment, statuses | `test/reading-store.test.js`, `test/reading-ipc.test.js` |
| Restart and crash recovery | `test/reading-store.test.js` (store restart, stale recovery), `test/reading-service.test.js` (startup recovery, suspend/lock/quit) |
| Analytics from recorded activity | `test/reading-store.test.js` (daily, timeline, stats), `test/reading-ui.test.js` (dashboard numbers) |
| Highlights across documents, no text duplication | `test/reading-store.test.js` (sidecar join), `test/reading-ipc.test.js` |
| Streaks, goals, milestones, consistency | `test/reading-model.test.js`, `test/reading-store.test.js` |
| IPC contract and validation | `test/reading-ipc.test.js` |
| Cross-tab/split tracking and dashboard opening | `test/reading-ui.test.js` |
| A covering sheet stops the clock | `test/reading-ui.test.js` (dashboard open while present) |

Run the core suite with:

```
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test-concurrency=1 --test test/reading-model.test.js test/reading-store.test.js \
  test/reading-ipc.test.js test/reading-service.test.js
```

and the live-reader suite with:

```
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  --test-concurrency=1 --test-force-exit --test test/reading-ui.test.js
```

`--test-force-exit` is deliberately absent from the core command: on this
Electron build it can terminate a file before every top-level test has run.

The UI test uses a throwaway `userData` directory and temp PDFs; it never touches
the reader's library.

## 10. Wellbeing

The dashboard counts active reading only. It does not multiply, bonus or award
anything for time in the app, it never counts idle time, and it has no
streak-repair mechanic. The optional daily soft cap adds an informational note
after a chosen number of active minutes; it never gates progress, streaks or
milestones.
