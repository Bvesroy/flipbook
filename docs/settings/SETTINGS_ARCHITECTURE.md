# Flipbook Settings — Architecture

Status: **approved for implementation** (Agent 0). Nothing in this document
requires changing the application's existing behaviour except where it is named
as a migration.

---

## 1. What exists today (evidence)

The app already has a settings *surface*, built incrementally, with **five**
independent persistence mechanisms behind it. This is the thing the programme
has to fix without breaking the features that rely on it.

### 1.1 The surface

| Fact | Evidence |
|---|---|
| One modal sheet, ten tabs | `renderer/index.html:523-543` (`#settingsScrim`, `#settingsSheet`, `data-stab` = general, reading, library, shortcuts, storage, backup, finder, ai, discovery, zlib) |
| The sheet's logic, 2,101 lines | `renderer/settings.js`; tab dispatch at `:2065-2079` via `setTab()` at `:2057` |
| Opened from the rail, menus and deep links | `renderer/app.js:756`, `:762` (`Settings.open('finder')`), `:1306`, `:1370` (`case 'settings'`) |
| `window.Settings.open(tab?)` is the public entry | defined in `renderer/settings.js`; `renderer/app.js:756` calls it |

### 1.2 The five persistence mechanisms (the problem)

1. **`localStorage` string keys, read directly by feature code.** 12 live keys:
   `flipbook.layout`, `.sort`, `.sortOrder`, `.filter`, `.sidebar`, `.shelf`,
   `.paper`, `.pageSound`, `.readingZoom`, `.zoomSensitivity`,
   `.scrollSensitivity`, `.expandedCategories`, plus feature-scoped keys
   (`flipbook.analytics.*`, `flipbook.discovery.*`, `flipbook.research.layout`).
   The sheet's own shim: `renderer/settings.js:14-36` (`PREF_KEYS`, `pref.get/set`).
2. **`library_state` key/value rows in SQLite.** `main/store.js:152` (table),
   `:1397` `setState`, `:1408` `getState`, `:1411` `statePrefix`. Used by
   per-feature modules, each with its own key namespace and its own defaults:
   `main/quelle/settings.js` (`'quelle.settings'`), `main/ai/config.js`
   (`'ai_assistant'`), `main/annas/service.js` (`'annas.settings'`),
   `main/finder/settings.js`, `main/ingest/settings.js`,
   `main/librarian/settings.js`.
3. **Per-module JSON blobs** parsed by each module, with no shared validation and
   no shared reset.
4. **Credentials stores**, correctly separate and out of scope for settings:
   `main/annas/keychain.js` (Keychain), `main/cloud/credentials.js`,
   `main/ai/credentials.js`.
5. **Renderer view state** held in module-level variables and re-derived on each
   mount (`renderer/shelf.js`, `renderer/library.js`, `renderer/discovery-hub.js`).

### 1.3 Theme today

`renderer/ui.js:167-176` — `applyTheme(theme)` is the single writer of
`document.documentElement.dataset.theme`, driven by `window.matchMedia(
'(prefers-color-scheme: dark)')`. Tokens react at `renderer/tokens.css:170`
(`:root[data-theme='dark']`). There is deliberately **no appearance switch**: the
comment at `renderer/ui.js:161-165` and `renderer/settings.js:1-5` record that as
a decision, not an omission. Agent 6 replaces the *decision* with an explicit
contract while keeping one writer.

---

## 2. Target architecture

```
                    ┌──────────────────────────────┐
  renderer          │  Settings UI (Agent 1)       │  components only, no logic
                    │  sidebar · search · rows     │
                    └──────────────┬───────────────┘
                                   │  get / set / subscribe
                    ┌──────────────▼───────────────┐
                    │  SettingsClient (Agent 2)    │  in renderer: cache + events
                    │  window.SettingsCore         │
                    └──────────────┬───────────────┘
                                   │  ipcRenderer.invoke('settings:*')
 ──────────────────────────────────┼──────────────────────────────────────────
  main                             │
                    ┌──────────────▼───────────────┐
                    │  Registry (Agent 2)          │  descriptors, validation,
                    │  main/settings/registry.js   │  defaults, search index
                    └──────────────┬───────────────┘
                    ┌──────────────▼───────────────┐
                    │  Service (Agent 2)           │  one writer, debounce,
                    │  main/settings/service.js    │  profiles, history, reset
                    └──────────────┬───────────────┘
                    ┌──────────────▼───────────────┐
                    │  library_state (SQLite)      │  keys: settings.*, profile.*,
                    │  via store.getState/setState │  history.*, prefs.*
                    └──────────────┬───────────────┘
                    ┌──────────────▼───────────────┐
                    │  Consumers (Agents 3,4,5,6)  │  read through the client;
                    │  reader · ai · cloud · theme │  never localStorage directly
                    └──────────────────────────────┘
```

**One writer.** `main/settings/service.js` is the only code in the application
that calls `store.setState('settings.*' | 'profile.*' | 'history.*' | 'prefs.*')`.
Every other module consumes the rendered value through the client.

**One vocabulary.** Setting ids are dotted and permanent:
`reader.pageTurn.speed`, `appearance.theme`, `ai.provider`,
`library.defaultLayout`, `cloud.sync.frequency`, `journal.paper.texture`.
The id is the storage key: `library_state` row `settings.reader.pageTurn.speed`.
Renaming an id is a migration, never an edit.

---

## 3. Component hierarchy (Agent 1)

```
SettingsSheet
├── SettingsHeader            (title, search field, profile selector, close)
├── SettingsSidebar           (categories, pinned, recent, reorder affordances)
│     ├── SettingsSidebarGroup
│     └── SettingsSidebarItem
├── SettingsContent           (scrolling pane, one category at a time)
│     ├── SettingsCategoryHeader
│     ├── SettingsSearchResults     (rendered when the query is non-empty)
│     ├── SettingsGroup  →  SettingsRow  →  SettingsToggle | SettingsDropdown
│     │                                        | SettingsSlider | SettingsColorPicker
│     │                                        | SettingsButton | SettingsStatus
│     ├── SettingsPreview     (contextual live preview container)
│     └── SettingsEmptyState | SettingsErrorState
└── SettingsFooter            (reset category, reset all, import/export)
```

Rules: every row renders from a registry descriptor; a row never hardcodes a
label, a default or a validation rule. Components are functions returning DOM
nodes (the codebase has no framework) and live under `renderer/settings/`.

---

## 4. State management

- **Main is the authority.** The registry and the current values live in the main
  process. The renderer holds a read-through cache (`window.SettingsCore.values`).
- **Change propagation:** `service.set()` → validate → persist → append history →
  broadcast `settings:changed { ids, values, origin }` → every registered consumer
  callback runs (theme applier, reader adapter, library re-render, …).
- **Optimistic UI:** a control updates its own visual state immediately, then
  reconciles with the broadcast. A rejected value reverts the control and surfaces
  the descriptor's `message`.
- **Subscriptions:** `on(prefix, fn)` where `prefix` is an id prefix
  (`reader.` subscribes to everything in the reader category). Unsubscribe
  handles are mandatory and returned by every subscribe call, because the
  renderer is long-lived and sheets are mounted repeatedly.
- **No polling.** There is no timer in the settings path. Diagnostics (Agent 6)
  is the one exception and it samples on demand plus at most one 2 s timer while
  its panel is visible.

---

## 5. Persistence architecture

| Concern | Decision |
|---|---|
| Backing store | `library_state` (`main/store.js:152`), which already survives restarts and is transactional |
| Key grammar | `settings.<id>`, `profile.<profileId>`, `history.<id>.<seq>`, `prefs.<name>` |
| Value encoding | JSON (`"true"`, `"0.35"`, `"\"book\""`, objects), so type is recoverable |
| Auto-save | every `set()` persists synchronously (a `library_state` upsert is sub-millisecond); bursts are coalesced by `setMany`, so there is no timer anywhere in the settings path |
| Schema version | one row `settings.schema.version`, integer, starts at `1` |
| Migrations | `main/settings/migrations.js`, ordered array `{ to, run(store) }`, applied inside a transaction at boot; a failed migration rolls back and leaves the previous version |
| Boot-time import | one-time import of the 12 `localStorage` keys and the seven `*settings`/`ai_assistant` blobs into registry ids, guarded by `settings.migrated.legacy` — this is a migration, not a second store |
| Reset | per setting (default), per category, per profile, all. Reset writes history with `origin: 'reset'` |
| Corruption | a row that fails `JSON.parse` or validation is replaced by the default, logged once, and reported through `diagnostics.errors` (Agent 6) — never silently dropped without a record |

Renderer `localStorage` use after the migration is limited to genuinely ephemeral
view state that no agent needs to see (scroll offsets, expanded tree nodes), and
that list is enumerated in `SETTINGS_FILE_OWNERSHIP.md` §5.

---

## 6. Data flow, by scenario

**User flips a toggle** — control → `SettingsCore.set(id, value)` → IPC
`settings:set` → validate → persist → history → broadcast → consumers (theme,
reader adapter, feature module) → control reconciles.

**Feature module reads a value at start-up** — `await SettingsCore.ready()` (the
client blocks until the main process has published the registry) →
`SettingsCore.get(id)` → cached value, no IPC per read.

**Feature module must react while running** — `SettingsCore.on('reader.', fn)`;
fn is called with `{ id, value, previous }` for every changed id under the prefix.

**Switch profile** — `setProfile(id)` → the service computes the diff between the
active profile's overrides and the target's, writes only those ids, keeps every
setting the target profile does not mention, broadcasts one batched change with
`origin: 'profile'`, and records one history entry per changed id under that
origin (undo restores the whole switch as a unit).

**Restore a backup** — Agent 5's restore calls the same `setMany()`/`setProfile()`
entry points, so profile, history and validation behave identically to a manual
change. Restore never writes rows directly.

---

## 7. Error handling

| Failure | Behaviour |
|---|---|
| Unknown id | `set()` rejects with `unknown_setting`; UI shows the error state; nothing is written |
| Validation failure | rejects with the descriptor's `message`; control reverts; value untouched |
| IPC unavailable (main crashed / test harness) | client falls back to in-memory defaults, marks `degraded: true`, and the sheet shows a banner instead of pretending to save |
| Write failure (disk, locked DB) | service keeps the previous persisted value, reports `persist_failed`, and retries once on the next `set` for that id; the UI reverts |
| Broadcast to a dead consumer | each consumer callback is invoked in a `try/catch`; one throwing consumer cannot stop the others, and the error is recorded once |
| Migration failure | transaction rollback, previous schema version restored, app still boots on the old settings |
| Restore of an invalid backup | rejected before any write (`validateManifest`, `main/backup-format.js:53`); restore is all-or-nothing |

---

## 8. Performance budget

| Operation | Budget | How it is met |
|---|---|---|
| Boot (registry + values) | ≤ 15 ms | one `statePrefix('settings.')` query, in-memory index |
| `get()` | O(1) map lookup, no IPC | renderer cache |
| `set()` | ≤ 4 ms round trip | single row upsert, debounce coalesces bursts |
| Sheet mount | ≤ 60 ms for a category of 40 rows | descriptors are pre-indexed; rows are built lazily per category |
| Search keystroke | ≤ 8 ms | precomputed lowercase haystack per descriptor (name + description + keywords + category) |
| Broadcast | one IPC message per batch | batching in the service, never one event per id |
| Live preview | ≤ 1 repaint per change | previews subscribe with a 16 ms coalescer |

---

## 9. What is explicitly out of scope

- Replacing `page-flip` or re-implementing the page turn.
- A second Journal, a second Discovery client, a second AI engine.
- Migrating the SQLite schema of `books`, `annotations`, `journal` or `cloud`.
- Any networked settings service (settings are local to the machine).
- Multi-user or per-account settings.
