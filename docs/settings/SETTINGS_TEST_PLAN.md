# Flipbook Settings — Test Plan

Every test in this plan runs against the real application: real Electron renderer,
real SQLite store, real PDF engine. No mocked DOM, no snapshots of markup.

Commands:

```
npm run test                        # main-process + contract suites
npm run test:settings:core          # Agent 2
npm run test:settings:ui            # Agent 1
npm run test:settings:system        # Agent 6
npm run test:settings:reader        # Agent 3
npm run test:settings:library       # Agent 4
npm run test:settings:backup        # Agent 5
npm run test:pageturn               # the page-turn contract (must stay 8/8)
npm run test:ui                     # reader controls
```

---

## 1. Functional tests — the 21 categories

Each row is one category, its probe, and the assertion that proves the setting
does something rather than merely persisting. "Probe" = the DOM/state read the
test performs after changing the value.

| # | Category | Probe | Assertion |
|---|---|---|---|
| 1 | General | start app with `general.landing = 'library'` | first visible view is `library`, not `home` |
| 2 | Appearance | set `appearance.theme = 'dark'` | `documentElement.dataset.theme === 'dark'` within 100 ms; `--surface` resolves to the dark token |
| 3 | Shortcuts | rebind `shortcuts.reader.next` to `KeyJ`, press J in the reader | page advances; conflict detection rejects `KeyJ` when already bound |
| 4 | Gestures | `gestures.swipeSensitivity = 100` then swipe 30 px | page turns; at `0` the same swipe does not turn |
| 5 | Notifications | `notifications.downloads = false`, complete a download | no notification node appears; count of toasts = 0 |
| 6 | Privacy | `privacy.searchHistory = false`, run 3 searches | history row count unchanged; existing history cleared only on explicit action |
| 7 | Diagnostics | open the diagnostics panel | CPU/RAM/storage values are non-`NaN` and change between two samples ≥ 2 s apart; no value is a placeholder |
| 8 | Accessibility | `appearance.contrast = 'high'` | `data-contrast="high"` set; focus ring visible on a row (computed outline ≠ `none`) |
| 9 | Account | panel renders | shows only capabilities that exist (Anna's Archive key state, Drive connection); no invented plan/billing |
| 10 | About | panel renders | version equals `package.json` version; changelog link resolves to a file that exists |
| 11 | Reader | `reader.defaultZoom = 150` then open a book | page canvas CSS zoom/scale reads 1.5 (±0.01) |
| 12 | Page-turn | `reader.pageTurn.speed = 'quick'` | `flip.getSettings().flippingTime === 360`; with `'normal'` it is **500** |
| 13 | Journal | `journal.paper.texture = 'grid'` then open a journal | rendered page background is the grid texture; `JournalModel.flipTime('normal') === 500` |
| 14 | Handwriting | `handwriting.defaultFont = <font in library>` then draw | stroke uses that font's metrics; an uninstalled font name is rejected by validation |
| 15 | Voice / dictation | panel renders | every control is disabled with `unavailable: { reason: 'No microphone capture in this build' }`; **no** control silently does nothing |
| 16 | AI | `ai.defaultModel` changed, then run a Q&A | the request uses the new model id; keys never appear in the settings payload |
| 17 | Discovery | disable the Anna's Archive source, search | source is skipped; enabling it restores results; existing filters still apply |
| 18 | Library | `library.defaultLayout = 'list'`, reload | library renders list; sort/grouping honour their settings |
| 19 | Offline | `offline.downloadDir` changed | new downloads land in the new dir; **existing** offline copies stay where they are and remain readable |
| 20 | Cloud | `cloud.sync.enabled = false` | no sync IPC is issued for 5 s; re-enabling issues one; last-sync timestamp is real |
| 21 | Backup & restore | export, wipe settings, restore | every exportable id restored; `exportable:false` ids reported as skipped; secrets absent from the archive (string search for key/token material) |

Plus the core surfaces Agent 2 owns: **profiles** (switch preserves unrelated
settings), **history** (undo restores the previous value and records `origin`),
**customisation** (pin/order/hidden/recent survive restart).

---

## 2. Integration tests

| Test | What it proves |
|---|---|
| `settings-integration.test.js` | one change fans out correctly: set `appearance.theme`, read `data-theme`, read the reader's paper tone, read the token value — three subsystems, one write |
| Consumer isolation | a consumer that throws (injected) does not stop the other consumers and does not corrupt the stored value |
| Ready gate | a feature module that calls `SettingsCore.get()` before `ready()` receives the descriptor default, never `undefined` |
| Legacy migration | a DB seeded with the seven `*settings` blobs + 12 `localStorage` keys boots, imports once, and writes nothing legacy afterwards (second boot leaves rows untouched) |
| IPC single registration | booting twice in one process throws nothing (`ipcMain.handle` duplicate) — proves `main/settings/ipc.js` is mounted once |
| Deferred apply | `reader.pageTurn.speed` change while a book is open rebuilds the engine and keeps the current page index |
| Backup round trip | export → import with `dryRun` → import for real; diff of `getAll()` is empty except `exportable:false` ids |

---

## 3. Regression tests (Agent 7 gate — all must pass)

Existing suites that must stay unchanged and green:

```
npm run test                # ~100 main-process suites
npm run test:pageturn       # 8/8 — page-turn contract, the critical one
npm run test:ui             # 4/4 reader controls
npm run test:shelf          # 7/7 cover shelf
npm run test:tabs           # tab strip
npm run test:workspace      # split view
npm run test:journal        # journal model + view
npm run test:reading        # reading intelligence
npm run test:highlight      # annotations
npm run test:handwriting    # handwriting model + UI
npm run test:cloud:all      # cloud core, providers, contracts, UI
npm run test:discovery      # discovery UI
npm run test:ai             # AI surfaces
npm run test:offline        # offline acceptance
```

**Page-turn regression protocol** (cannot be waved through):

1. `flip.getSettings()` from a default-settings reader equals the pinned object in
   `SETTINGS_CONTRACTS.md` §8 — asserted field by field.
2. `npm run test:pageturn` 8/8, including "a turn bends a soft leaf and draws both
   shadows" (soft density, `stf__outerShadow` + `stf__innerShadow`, no
   `stf__hardShadow`) and "the very first leaf turns as a soft page".
3. A mid-turn screenshot is captured and compared visually against
   `docs/pageturn-restoration.md`'s description; a straight `rotateY` with a hard
   shadow is a failure.
4. Frame timing: the default `normal` turn still completes in ~500 ms (measured
   from the engine's own `flippingTime`, not from a wall clock).

Other regressions the plan must cover explicitly: PDF tabs still open/close, split
view turns two panes independently, annotations still land on the right glyph,
journal pages still draw, offline books still open with the network off, discovery
search still returns results with unchanged URLs, cloud sync still resumes.

---

## 4. Performance tests

Measured with the existing `main/perf.js` instrumentation plus targeted probes;
budgets from `SETTINGS_ARCHITECTURE.md` §8.

| Metric | Budget | Method |
|---|---|---|
| Cold boot settings load | ≤ 15 ms | timestamp around `service.ready()` in a boot instrumented build |
| Registry size | ≥ 150 descriptors, ≤ 400 | count at boot |
| `set()` round trip | ≤ 4 ms p50, ≤ 12 ms p95 | 200 sequential sets, timing in the renderer |
| Sheet mount (40-row category) | ≤ 60 ms | `performance.now()` around mount |
| Search keystroke | ≤ 8 ms | 50 queries against the registry |
| Broadcast fan-out | ≤ 3 ms for 20 consumers | injected consumers, timed |
| Debounced burst | 100 rapid `set()` calls on one id ⇒ 1 write | SQLite write counter |
| Memory | settings structures ≤ 2 MB | `process.memoryUsage()` delta after load |
| Idle CPU | 0 % attributable to settings | no timer in the settings path (inspect: `grep -c setInterval main/settings renderer/settings`) |

Startup and memory regressions are compared against the pre-merge baseline captured
by Agent 7 at step 1 of the integration sequence.

---

## 5. Visual and accessibility QA (Agent 1 + 7)

Screens to capture, in light and dark, at 1280×800 and 1024×700: sheet default,
sidebar collapsed, search with results, an empty category, an error state, a live
preview (page-turn, journal paper), profile selector open, reset confirmation.

Accessibility gate: full keyboard traversal (no pointer), visible focus on every
control, `Esc` closes, focus returns to the opener, `aria-*` correct on toggles
(`aria-checked`), sliders (`aria-valuenow/min/max`), comboboxes, and the sheet
dialog (`aria-modal`, labelled). Contrast ≥ 4.5:1 for text, ≥ 3:1 for UI in both
themes and in high-contrast mode.

---

## 6. Merge gates

A merge into `settings/integration` requires **all** of:

1. The agent's own suite green, with the run pasted into the handoff note.
2. `npm run test`, `npm run test:pageturn`, `npm run test:ui` green.
3. No new `localStorage` key, no new settings store, no direct
   `store.getState('settings.*')` outside `main/settings/`.
4. No protected file touched; shared files approved.
5. Descriptors validated at boot (the registry refuses invalid defaults).
6. No control that does not change behaviour without `unavailable`.

Release (`settings-v1` tag) additionally requires the full regression matrix, the
performance table within budget, the visual QA set, and
`docs/settings/FINAL_REPORT.md`.
