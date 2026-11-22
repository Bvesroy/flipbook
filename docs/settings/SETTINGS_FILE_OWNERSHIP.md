# Flipbook Settings — File Ownership

Every path in the repository is in exactly one of four states for the duration of
this programme: **owned** (one agent writes it), **shared** (integration approval
required), **protected** (nobody writes it), **untouched** (nobody needs it).
Anything not listed is `untouched`.

Approval = a note in the integration branch PR naming the file, the reason, and
the approving agent. Agent 0 approves shared edits; Agent 7 approves merges.

---

## 1. Owned paths — new files each agent creates

### Agent 1 — Settings UI/UX (`settings/ui`)
```
renderer/settings/                      (new directory: components)
  sheet.js  sidebar.js  search.js  category-header.js  group.js  row.js
  toggle.js  dropdown.js  slider.js  color-picker.js  button.js  status.js
  preview.js  profile-selector.js  empty-state.js  error-state.js  index.js
renderer/settings.css                   (new; tokens only)
test/settings-ui.test.js                (new)
docs/settings/handoffs/agent1.md
```
Agent 1 also **owns the migration of** `renderer/settings.js` once Agent 2's
client exists, and owns the settings markup inside `renderer/index.html:523-543`.

### Agent 2 — Settings core (`settings/core`)
```
main/settings/                          (new directory)
  index.js  registry.js  service.js  migrations.js  profiles.js
  history.js  ipc.js  search.js  validate.js
main/settings/descriptors/              (new directory; per-domain descriptor files)
  core.js  profiles.js  history.js              (Agent 2's own)
renderer/settings-core.js               (new; window.SettingsCore client)
test/settings-core.test.js              (new)
test/settings-persistence.test.js       (new)
docs/settings/handoffs/agent2.md
```

### Agent 3 — Reader, page-turn, Journal, writing (`settings/reader`)
```
main/settings/descriptors/reader.js  journal.js  handwriting.js
renderer/settings/consumers/reader.js      (adapter: reads values, applies them)
renderer/settings/previews/page-turn.js    (preview provider, §6 of contracts)
renderer/settings/previews/journal-paper.js
test/settings-reader.test.js               (new)
docs/settings/handoffs/agent3.md
```

### Agent 4 — AI, Discovery, Library, Offline (`settings/knowledge`)
```
main/settings/descriptors/ai.js  discovery.js  library.js  offline.js
renderer/settings/consumers/ai.js  discovery.js  library.js  offline.js
test/settings-library.test.js               (new)
docs/settings/handoffs/agent4.md
```

### Agent 5 — Cloud, Drive, backup (`settings/cloud`)
```
main/settings/descriptors/cloud.js  backup.js
main/settings/backup-bridge.js       (settings slice of the backup package)
renderer/settings/consumers/cloud.js
test/settings-backup.test.js         (new)
docs/settings/handoffs/agent5.md
```

### Agent 6 — System, appearance, diagnostics (`settings/system`)
```
main/settings/descriptors/general.js  appearance.js  shortcuts.js  gestures.js
                                 notifications.js  privacy.js  diagnostics.js
                                 accessibility.js  account.js  about.js
renderer/settings/consumers/appearance.js  diagnostics.js
test/settings-system.test.js         (new)
docs/settings/handoffs/agent6.md
```

### Agent 7 — Integration & QA
```
test/settings-integration.test.js
test/settings-regression.test.js
docs/settings/handoffs/agent7.md
docs/settings/FINAL_REPORT.md
```

---

## 2. Shared paths — integration approval required

| Path | Why shared | Rule |
|---|---|---|
| `main/ipc.js` | every domain registers IPC there; 43 `ai:` handlers alone | Agents add **only** their `settings:` registrations via `main/settings/ipc.js`, mounted by one line Agent 2 adds in coordination with Agent 7 |
| `preload.js` | the renderer's only bridge | one addition: a `settings` namespace; exact shape agreed with Agent 2, no other keys |
| `renderer/index.html` | sheet markup, script order | Agent 1 owns `:523-543`; script tags appended at the end of the existing list, in dependency order |
| `renderer/app.js` | `Settings.open()` callers (`:756`, `:762`, `:1306`, `:1370`) and `case 'settings'` | those four call sites may be updated; nothing else in the file |
| `renderer/ui.js` | `applyTheme()` is the single theme writer (`:167-176`) | Agent 6 only, one function, documented in the PR |
| `renderer/tokens.css` | design tokens for the whole app | Agent 6 adds `--settings-*` and appearance tokens in both light and dark blocks; Agent 1 consumes |
| `renderer/tabs/document-pane.js` | holds the pinned page-turn construction | Agent 3 may touch **only** `flippingTime` (line 328) and `swipeDistance`/`clickEvent` inside `createFlip()` (line 340), through the settings consumer, with before/after evidence from `npm run test:pageturn` |
| `renderer/settings.js` | the legacy 2,101-line sheet | replaced section by section by Agent 1; a category is deleted only after its replacement is proven |
| `main/backup-format.js` | `BACKUP_FORMAT_VERSION` (`:5`) and manifest validation | Agent 5 bumps the version and extends `validateManifest`; Agent 2 signs off the settings slice |
| `main/backup-service.js` | backup/restore engine | Agent 5 owns functional changes; restore must route through `setMany` |
| `main/store.js` | SQLite schema and `getState/setState` | **no schema changes for settings**; the existing `library_state` table is the store. Read-only for all agents |

---

## 3. Protected paths — no agent edits, ever

```
renderer/vendor/page-flip.browser.js     page-flip 2.0.7, md5 d437997444137c3d1ee879f2bd321b44
renderer/vendor/pdf.min.js               pdf.js engine
renderer/vendor/pdf.worker.min.js
main/annas/keychain.js                   Keychain writes; secrets must not be refactored
main/annas/client.js                     Anna's Archive protocol
main/cloud/credentials.js                OAuth token storage
main/ai/credentials.js                   AI key storage
main/store.js  (schema region)           table definitions and migrations for books/annotations/journal
docs/pageturn-restoration.md             the page-turn archaeology — append-only, Agent 0
test/pageturn-ui.test.js                 the page-turn contract; may be extended, never weakened
```

Protected-file violation = merge blocked by Agent 7, no exceptions. If a change
looks necessary, Agent 0 re-scopes it or records a new exception in this file.

---

## 4. Read-only references (agents read, do not write)

```
main/discovery/**        main/annas/**         main/arxiv/**
main/ai/**               main/cloud/**         main/librarian/**
main/journal/**          main/reading/**       main/offline.js
renderer/viewer.js       renderer/library.js    renderer/discovery*.js
renderer/ai.js           renderer/journal/**    renderer/annotate/**
renderer/paper/**        renderer/shelf.js      renderer/archive.js
renderer/open-effect.js  renderer/tabs/**       renderer/store.js
```

Reading these is expected; the consumers Agent 3–6 write live beside them and are
wired in by a single import/call site, reviewed by Agent 7.

---

## 5. Exempt renderer state (may stay in `localStorage`)

Only genuinely ephemeral view state, none of which any agent needs to read, back
up or migrate:

```
flipbook.expandedCategories     tree expansion in the library rail
flipbook.discovery.recentSearches / recentlyViewed / savedItems  (history-like, user-visible)
flipbook.analytics.*            per-view chart selections
flipbook.research.layout        panel split positions
```

Everything else — all 12 `flipbook.*` preference keys in
`renderer/settings.js:14-23` plus the seven `*settings` SQLite blobs — must be
imported into the registry by Agent 2's legacy migration and then deleted from
the writing path. "Deleted from the writing path" means the feature reads the
registry; the old key may still be read once by the migration.

New `localStorage` keys are forbidden. A PR that adds one fails review even if the
value is trivial; the exempt list above is closed.

---

## 6. Naming and style for new files

- **Main process:** CommonJS, one concern per file, `module.exports = { … }`,
  JSDoc on exported functions, no classes unless state demands it.
- **Renderer:** IIFE `(() => { … })()` publishing exactly one `window.Fb…` or
  `window.Settings…` object; `'use strict'` implied by the module pattern; no
  top-level `await`.
- **CSS:** a new `settings.css` importing nothing; every value a token; selectors
  scoped under `.settings-` or `.settingssheet`.
- **Tests:** `node:test`, `describe`-free (the suites use flat `test()` with
  subtests), real Electron renderer for anything visual, `ELECTRON_RUN_AS_NODE=1`
  for pure logic.
