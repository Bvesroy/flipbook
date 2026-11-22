# Flipbook Settings — implementation report

This is the record of what was built, what is wired to real behaviour, what is
deliberately withheld, and what was verified. It is written to be read by the
next person who touches this surface.

The one invariant everything below is subordinate to: **the page-turn engine is
the one that was restored, and it was not touched.**

---

## 1. What shipped

### The window

`renderer/settings/` holds four modules and a stylesheet:

| File | Responsibility |
| --- | --- |
| `controls.js` | One function per field type — toggle, segmented, select, slider, text, colour, swatches, list — each returning a real element bound to a real value, keyboard-operable, with ARIA state. No control writes by itself; it calls back and the shell decides when to persist. |
| `shell.js` | The macOS-shaped window: material sidebar (reorderable, pinnable, hideable), grouped panel with one row per setting, optional preview column, footer with an honest save indicator, ranked search palette, profile picker with a diff confirmation. |
| `panels.js` | The five categories that are more than a list — Profiles, Change history, Import/Export & Backup, Performance (diagnostics), About — plus the theme / page / flip / ink previews, and the confirmation dialog. |
| `consumers.js` | The bridge from a stored value to behaviour, the keyboard shortcut table and dispatcher, and the `apply` action vocabulary. This is the only place a setting's effect is interpreted. |
| `settings.css` | The surface, built from `renderer/tokens.css`, so a theme, accent, density or scale change reaches the window by changing tokens rather than by a second palette. |
| `entry.js` | Republished `window.Settings` with its old `open(tab)` signature, mapping old tab names onto the categories that replaced them. |

`renderer/appearance.js` is the single writer of `data-theme`, `data-density`,
`data-contrast`, `data-motion`, `data-transparency`, the accent custom properties
and the type scale. `renderer/index.html` loads the modules after the old sheet
(so `window.SettingsLegacy` exists) and hosts the window in `#settingsWindow`.

### The registry

- **21 categories**, 193 descriptors: general, appearance, PDF Reader, Page Turn,
  Journal, Handwriting & Fonts, Voice & Dictation, Flipbook AI, Discovery,
  Library & Files, Offline & Storage, Cloud & Sync, Import/Export & Backup,
  Keyboard Shortcuts, Trackpad & Gestures, Notifications, Privacy & Security,
  Performance, Accessibility, Account, About.
- **36 available**, **157 withheld** with a written reason. See §4.
- Composition root: `main/settings/index.js` lists the modules; `registry.js`
  owns the category list and blurbs; `service.js` is the only writer, persisting
  to `library_state` under `settings.<id>`; `history.js` is a capped ring;
  `migrations.js` imports the ten legacy `localStorage` preferences once and parks
  unknown values instead of dropping them; `profiles.js` stores diffs.

### Diagnostics and About

`main/diagnostics.js` measures: `os.cpus()` deltas for CPU, `process.memoryUsage()`
and heap limits, `statfs` through the store's disk probe, a walked storage
breakdown with a 60-second directory cache, one probe per subsystem (scheduler,
thumbnails, AI index, PDF cache) and the tail of the log. `diagnostics:export`
writes a redacted JSON report through a save dialog. `app:info` and
`app:changelog` read the running version from `app.getVersion()` and the shipped
`CHANGELOG.md` from disk.

---

## 2. The page-turn engine

Untouched, and verified untouched:

- `renderer/vendor/page-flip.browser.js` md5 is still
  `d437997444137c3d1ee879f2bd321b44`; the UI test asserts the digest, so a later
  edit to the vendored engine fails the build rather than silently changing the
  animation.
- `renderer/tabs/document-pane.js` was not modified. The frozen options
  (`showCover:false`, `swipeDistance:20`, `drawShadow:true`, `maxShadowOpacity:0.7`,
  `disableFlipByClick:false`, `mobileScrollSupport:true`, the min/max geometry and
  `usePortrait:!spread`) are the ones that were restored.
- Three settings reach the engine, all through the reader's existing public
  methods: **Animate page turns** (`enabled:false` applies the reader's `instant`
  speed, which is how the engine already jumps a page), **Turn speed**
  (`Reader.setFlipSpeed`), **Turn sound** (`Reader.setSound`). Nothing in the
  settings layer constructs, mutates or rebuilds the engine itself.
- Six parameters the engine does not have — curvature, shadow intensity, page
  thickness, turn direction, swipe distance, and a second speed/geometry knob —
  are registered **unavailable** with a reason naming the engine, instead of being
  drawn as working controls.

`npm run test:pageturn` passes all eight subtests (spread geometry, soft leaves,
drag folding, single mode, two independent panes, teardown).

---

## 3. What is wired, and how it is proven

The 36 available settings, and the code that acts on each:

| Setting | Consumer |
| --- | --- |
| `appearance.theme`, `accent`, `accent.custom`, `preset`, `density`, `scale`, `radius`, `sidebar.width`, `sidebar.icons`, `motion`, `contrast`, `transparency` | `renderer/appearance.js` writes tokens and data attributes; `renderer/app.css` and `settings.css` read them (the two newest rules — sidebar glyphs off, text layer off — are in `app.css`). |
| `reader.paper.default` | `Reader.setPaper` (values are the three papers the reader actually draws). |
| `reader.viewMode` | `Reader.setViewMode`, only when that value changes, so it cannot reset a tab's own view. |
| `reader.defaultZoom`, `zoomSensitivity`, `scrollSensitivity` | `Reader.setZoom`, `setZoomSensitivity`, `setScrollSensitivity`. |
| `reader.render.textLayer` | `data-text-layer` on `<html>`; `app.css` makes the layer non-selectable. |
| `reader.pageTurn.enabled`, `speed`, `sound` | `Reader.setFlipSpeed` / `setSound`. |
| `library.defaultLayout`, `sort`, `sortOrder` | `Store.setLayout`, `setSort`, `setSortOrder` — the same calls the toolbar makes. |
| `general.confirmDelete` | `main/ipc.js`: with it off, `dialog:confirmDelete` returns without opening a dialog. |
| `privacy.history.settingsChanges` | `main/settings/service.js`: no history entry is written while it is off. |
| `privacy.redact.reports` | The diagnostics export path. |
| `diagnostics.sampling.intervalSec`, `diagnostics.sampling.cpuWindowSec`, `diagnostics.storage.deepScan` | The Performance panel's sampler. |
| `about.changelog.window` | The About panel's changelog depth. |
| `shortcuts.custom.enabled`, `custom.bindings`, `conflict.policy` | The dispatcher in `consumers.js`; a rebind that collides is refused with the reason, never silently overwritten. |
| `gestures.zoom.sensitivity`, `scroll.sensitivity` | `Reader.setZoomSensitivity` / `setScrollSensitivity`. |

`test/settings-wiring.test.js` enforces this: a descriptor that is offered but
whose id no consumer reads fails the suite, as does an `apply` action with no
implementation, as does an unavailable setting with no explanation. That test is
the reason the available count fell from the 193 registered to 36 — the first pass
registered more than the app honours.

`test/settings-ui.test.js` proves the effects end to end in a real renderer: the
paper reaches `localStorage.flipbook.paper`, the text layer flips the document
attribute, the library store changes sort/order/layout, the sidebar icons hide,
the delete confirmation is skipped in the main process, history recording stops
and resumes, and the engine digest never changes.

---

## 4. What is withheld, and why

157 descriptors are registered `unavailable` with a specific reason, and the
window folds them into a closed **"Not available in this build"** section at the
end of each group. They are not hidden: a reader who wonders where a switch went
can open the section and read why.

The reasons fall into five honest groups:

1. **The engine has no such parameter** (curvature, shadow intensity, thickness,
   turn direction, swipe distance) — the animation that was restored is the point.
2. **Nothing reads the value** (voice dictation and read-aloud, handwriting pen
   and recognition defaults, AI provider and index policy, discovery sources and
   download rules, offline budget and eviction, cloud sync interval and coverage,
   backup schedule and contents, notification channels, most accessibility
   duplicates of the appearance page, account and update preferences). A switch
   that changed nothing would be a lie told by the interface.
3. **The value is per-document** (journal page size, paper, turn speed): a journal
   stores its own presentation with the document, so a global default would be
   overwritten the moment it opened.
4. **Secrets** (`ai.credentials.key`): Flipbook keeps no credential in settings,
   and a key written here would be carried into every export.
5. **Enforcement that does not exist** (privacy lock, remote-content trust):
   showing a privacy switch that enforces nothing is worse than showing none.

---

## 5. Verification

Run on macOS with Electron (`npm run test:settings` runs the first three):

| Suite | Result |
| --- | --- |
| `npm run test:settings:core` | **44 pass, 0 fail** (registry, validation, service, history/undo, profiles, customisation, migration, export/import) |
| `npm run test:settings:wiring` | **4 pass, 0 fail** (every offered setting read; every action implemented; every withheld setting explained) |
| `npm run test:settings:ui` | **17 pass, 0 fail** (real window: categories, rows, commit ordering, reset, search and focus, page-turn exposure + engine digest, diagnostics, About, rebind refusal, history/undo, profiles, behaviour wiring, delete-confirmation skip, history preference, close, persistence across reload, no renderer errors) |
| `npm run test:journal` | **10 pass** (journal modes, per-document turn speed, navigation, search, split view, restore, shelf, editor, delete) |
| `npm run test:pageturn` | **8 pass** (engine contract, geometry, drag, single mode, two panes, teardown) |
| `npm test` | **1412 pass, 8 fail** — the same 8 that fail on this working tree without these changes (see §7) |

`npm run test:pageturn` and `npm run test:ui` finish their assertions and then
keep the process alive until the runner is killed. This was verified by running
`test:pageturn` with `renderer/index.html` reverted to its pre-change content: the
hang is identical, so it is pre-existing and not caused by the settings surface.

---

## 6. Design decisions worth keeping

1. **One writer, one reader per concern.** The service is the only writer; the
   appearance engine is the only writer of theme attributes; the consumers module
   is the only interpreter of `apply` actions. Each of those can be read in one
   sitting.
2. **Auto-save with an honest indicator.** A control never writes; it asks the
   shell to. The footer says "Saving…" until the main process answers, "Saved"
   only after a successful store, and otherwise prints the refusal and reloads the
   row from the service. There is no path where the window claims a value the
   store does not have.
3. **Search is the primary navigation.** ⌘F or `/` opens a palette ranked over
   names, keywords, categories and descriptions, with the matched substring marked
   and the chosen row focused. This is why 21 categories are navigable without
   hunting.
4. **Profiles are diffs.** Switching applies only the ids the profile mentions, in
   one validated batch, so a profile cannot stamp a library path or a credential
   over unrelated state, and a switch is one undo.
5. **Withheld is a first-class state.** `unavailable: { reason }` is part of the
   descriptor contract, rendered as a disabled row with the reason, and enforced by
   the service (a withheld id cannot be written) and by the wiring test.
6. **The old sheet was kept, not deleted.** The Finder and Z-Library panels are
   real screens implemented only there; the window links to them as "Older panels"
   rather than pretending they were rebuilt.

---

## 7. Remaining issues

- **Eight pre-existing test failures** in this working tree, all outside the
  settings surface and none referencing it: `a provider rename updates an auto
  title but never a user title` (cloud), `seam: a required book reference is a
  foreign key` (workspace schema), `quiz questions are extractive…` (`store.getBookPageTexts`
  is not a function), and five research-feature assertions (recommendation
  sections, recommendation signals, knowledge-graph institutions, assistant
  actions, verification ranking). They fail identically before and after this
  work; fixing them belongs to the cloud/workspace/research backlog.
- **Two UI suites hang after their assertions** (`test:pageturn`, `test:ui`).
  Pre-existing, verified by A/B on the pre-change `index.html`.
- **The Finder and Z-Library screens still use the old sheet.** They are reachable
  and functional; they were not rebuilt, and the window says so.
- **Withheld settings are a backlog, not a decoration.** Each one lists the reason:
  when the feature gains a real consumer, wire it and move its id into the wiring
  test's consumer list; do not simply delete the `unavailable` marker.
- **`appearance.sidebar.icons` hides glyphs via CSS only.** It does not repack the
  sidebar label geometry; that is deliberate (the text must not move under the
  pointer) but it is not the same thing as a compact icon-less layout.
