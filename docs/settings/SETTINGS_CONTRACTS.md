# Flipbook Settings — Shared Contracts

These are the only interfaces agents may depend on. Agent 2 implements them; all
other agents consume them. There is no compiler in this project, so a contract
violation is a review failure *and* a runtime validation failure — the service
rejects unknown ids and invalid values rather than accepting them quietly.

Signatures are JavaScript. `*` marks a required field.

---

## 1. Setting descriptor (registry entry)

Every setting is one descriptor. Agent 2 owns the shape; feature agents own their
descriptors' values.

```js
/**
 * @typedef {Object} SettingDescriptor
 * @property {string}  id            * 'reader.pageTurn.speed' — permanent, dotted, lowercase
 * @property {string}  category      * 'reader' | 'journal' | 'ai' | 'discovery' | 'library'
 *                                   | 'offline' | 'cloud' | 'backup' | 'general'
 *                                   | 'appearance' | 'shortcuts' | 'gestures'
 *                                   | 'notifications' | 'privacy' | 'diagnostics'
 *                                   | 'accessibility' | 'account' | 'about'
 * @property {string}  group         group heading inside the category, e.g. 'Page turn'
 * @property {string}  name          * 'Page-turn speed'
 * @property {string}  description   one sentence, user-facing, no jargon
 * @property {'boolean'|'string'|'number'|'enum'|'array'|'object'} type *
 * @property {*}       default       * valid for `type`
 * @property {Array<{value:*,label:string}>} [options]   required for 'enum'
 * @property {{min?:number,max?:number,step?:number,unit?:string,integer?:boolean}} [range]
 * @property {(value:*, ctx:{descriptor:SettingDescriptor}) => true | string} [validate]
 *         return `true` when valid, otherwise a user-facing message
 * @property {string[]} [keywords]   synonyms for search ('animation','flip','speed')
 * @property {'none'|'reload-reader'|'reload-view'|'rebuild-flip'} [apply]
 *         how a consumer must react; 'rebuild-flip' is the only value allowed to
 *         ask the page-turn engine to reconstruct (see §8)
 * @property {'agent3'|'agent4'|'agent5'|'agent6'} owner
 * @property {boolean} [requiresRestart]  the sheet shows a restart hint
 * @property {{reason:string}} [unavailable]  *not implemented in this build*;
 *         renders disabled with the reason. Never ship a control without this
 *         field if it cannot change behaviour.
 * @property {boolean} [exportable]  default true; false for machine-local paths
 *         that must not leave the machine (see §7)
 */
```

Rules:

- `id` must match `/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*){1,4}$/` (two to five
  dot-separated segments, lowercase first letter, camelCase allowed inside a
  segment: `reader.pageTurn.speed`).
- `default` must pass the descriptor's own `validate` — the registry refuses to
  register a descriptor whose default is invalid.
- `options[].value` values must be unique and must include `default`.
- Descriptors are immutable after registration; changing one at runtime is a bug.

---

## 2. Registry contract (`main/settings/registry.js`)

```js
registerDescriptors(list)            // batch, throws on duplicate id or bad shape
registerModule({ id, owner, descriptors })
listDescriptors({ category?, owner? })
getDescriptor(id)                    // descriptor | null
getDefaults({ category? })           // { [id]: defaultValue }
search(query, { limit = 30 })        // [{ id, name, description, category, group, score }]
categories()                         // ordered category metadata for the sidebar
coerce(id, rawValue)                 // { ok, value } | { ok:false, message }
```

`search` normalises case and diacritics, matches on `name`, `description`,
`keywords` and `category`, and ranks exact name match > name prefix > keyword >
description. Agent 1 renders the result list; the rank order is Agent 2's.

---

## 3. Persistence and service contract (`main/settings/service.js`)

```js
ready()                              // Promise<{ schemaVersion, degraded }>
get(id)                              // current value (typed), or default
getMany(ids)                         // { [id]: value }
getAll({ category?, owner? })        // { [id]: value }
set(id, value, { origin = 'user' })  // Promise<{ ok, value, message? }>
setMany(patch, { origin })           // Promise<{ ok, changed: string[], errors }>
reset(id,    { origin = 'reset' })   // back to descriptor default
resetCategory(category, { origin })
resetAll({ keepProfiles = true })
on(prefix, fn) -> unsubscribe        // fn({ id, value, previous, origin })
satisfy(id)                          // true when the setting's feature exists in this build
```

Guarantees the other agents may rely on:

1. `set` validates before writing; an invalid value never reaches storage.
2. A successful `set` is persisted **before** the corresponding `on()` callback
   fires, so a consumer that restarts the app immediately still sees the value.
3. `on()` callbacks are invoked in a `try/catch`; one throwing consumer cannot
   prevent the others from running.
4. `setMany` is atomic: either every id is written or none is.
5. Reads never touch the network and never block on the database after `ready()`.

IPC surface (registered in `main/ipc.js`, one namespace):

```
settings:get      settings:getMany    settings:getAll    settings:set
settings:setMany  settings:reset      settings:resetCategory
settings:resetAll settings:search     settings:registry  settings:profiles
settings:profile  settings:history    settings:undo      settings:export
settings:import   settings:changed    (main → renderer broadcast)
```

---

## 4. Theme contract (Agent 6 extends, Agents 1 & 3 read)

**One writer.** `renderer/ui.js` `applyTheme()` remains the only code that assigns
`document.documentElement.dataset.theme`. Agent 6 changes its *input* from
`matchMedia` alone to:

```js
resolveTheme()            // 'light' | 'dark'
// appearance.theme = 'system' → matchMedia result (and subscribe to its change)
// appearance.theme = 'light'  → 'light'
// appearance.theme = 'dark'   → 'dark'
applyTheme(resolved)      // unchanged signature, unchanged single writer
```

Descriptor set Agent 6 must register (ids fixed):

```
appearance.theme            enum  ['system','light','dark']  default 'system'
appearance.accent           enum  from tokens.css accent ramp, default 'ink'
appearance.density          enum  ['comfortable','compact']  default 'comfortable'
appearance.motion           enum  ['full','reduced']         default 'full'
appearance.contrast         enum  ['normal','high']          default 'normal'
appearance.fontScale        number 1.0, range 0.9–1.4, step 0.05
accessibility.reducedMotion boolean (mirrors appearance.motion for a11y users)
```

Token contract: agents write `var(--…)` names from `renderer/tokens.css`
exclusively. New tokens are added **in `tokens.css` only**, prefixed with the
category (`--settings-…`) when they are settings-specific, and defined in both
light and dark blocks. `appearance.density` maps to `data-density`, not to a
second theme attribute.

---

## 5. Navigation contract (Agent 1)

```js
window.Settings.open(tab?, { focus?: string })   // existing public entry, extended
window.Settings.close()
window.Settings.navigate(category, { focus })    // switch category; focus an id
window.Settings.search(query)                    // drive the search field
window.Settings.registerCategory({ id, name, icon, order, hidden })
```

Rules:

- `open()` must keep working for existing callers: `renderer/app.js:756`, `:762`
  (`Settings.open('finder')`), `:1306`, `:1370`.
- Deep links are ids: `Settings.open('reader', { focus: 'reader.pageTurn.speed' })`
  must scroll the row into view and set visible focus, not merely highlight.
- Every category in the registry must be reachable without a pointer: `←/→` moves
  category, `↑/↓` moves rows, `Enter`/`Space` activates, `Esc` closes, `/` focuses
  search. Focus is trapped in the sheet while it is open.
- A search result navigates to the exact setting (§5 `focus`), including settings
  inside collapsed groups.

---

## 6. Preview contract (Agent 1 host; Agents 3 & 6 provide previews)

```js
SettingsPreview.register(categoryId, {
  mount(container, { getSettings }),   // build the preview DOM once
  update(changedIds, { getSettings }), // called after a change, ≤ 1/frame
  destroy()                            // remove listeners, stop animation
})
```

- Previews are read-only. A preview never writes a setting.
- A preview receives values through `getSettings()`, never by reading storage.
- A preview must be cheap: the page-turn preview uses a 3–5 page fixture and the
  engine's real constructor values (§8), never the live document.
- No preview may block the sheet's first paint: `mount` runs after the category
  is visible, and a preview that throws is replaced by `SettingsErrorState`
  without breaking the row.

---

## 7. Profile contract (Agent 2)

```js
/**
 * @typedef {Object} Profile
 * @property {string} id        'study' | 'research' | 'reading' | 'journal' | `custom:<uuid>`
 * @property {string} name
 * @property {string} [description]
 * @property {string} [icon]
 * @property {boolean} builtin
 * @property {Object<string, *>} overrides   only the ids this profile changes
 * @property {string} createdAt
 * @property {string} updatedAt
 */
```

Rules:

- Built-ins: `study`, `research`, `reading`, `journal`. Users may duplicate,
  rename and edit any profile; built-ins may be edited but not deleted.
- **Switching preserves unrelated settings.** Activating a profile writes only the
  ids in `overrides` (plus reverting ids the *previous* profile overrode and the
  new one does not). Everything else is untouched.
- One history entry per changed id, all with `origin: 'profile'`, sharing a
  `batchId` so undo can restore the whole switch.
- Export/import of a profile is a `Profile` JSON document with `schemaVersion`.

---

## 8. Page-turn contract (Agent 3 adapter — the protected core)

The engine is `page-flip 2.0.7`, vendored at
`renderer/vendor/page-flip.browser.js` (md5 `d437997444137c3d1ee879f2bd321b44`).
Constructed in `renderer/tabs/document-pane.js:340` `createFlip()`, whose values
are pinned by `test/pageturn-ui.test.js` and documented in
`docs/pageturn-restoration.md`.

**Frozen — a change here is a regression, not a setting:**

```js
width, height              // one page's box, from pageW/pageH, never the block's
size: 'stretch'
drawShadow: true
startPage
showCover: false           // a spread turns from the first soft leaf
swipeDistance: 20
clickEvent: true
disableFlipByClick: false
mobileScrollSupport: true
maxShadowOpacity: 0.7
minFlipWidth: 40
minWidth / maxWidth / minHeight / maxHeight
usePortrait: !spread       // false for book/double, true only for single
```

**Exposable through settings — the only four:**

| id | type | effect | mechanism |
|---|---|---|---|
| `reader.pageTurn.enabled` | boolean | turn animation on/off | when false, `clickEvent:false` + programmatic `turnToPage` (no leaf animation) |
| `reader.pageTurn.speed` | enum `slow｜normal｜quick｜instant` **or** number (ms) | `flippingTime` | existing `flippingTime` getter at `document-pane.js:328` → rebuild |
| `reader.pageTurn.sound` | boolean | page sound on turn | existing `flipbook.pageSound` behaviour, fires on `flip` events |
| `reader.pageTurn.gestureSensitivity` | number 0–100 | `swipeDistance` (mapped, clamped 5–80) | rebuild |

**Not exposable — register as `unavailable` with a reason, or do not register:**
`curvature`, `shadowIntensity` (beyond the pinned 0.7), `pageThickness`,
`turningDirection`. The engine has no such parameters; inventing them would be a
fake control.

Rebuild rule: page-flip reads `flippingTime`, `showCover`, `usePortrait` and the
widths **at construction**. `apply: 'rebuild-flip'` therefore means "call
`createFlip(keepIndex)`", which is what the app already does at
`document-pane.js:421` and `:440`. Never mutate engine internals in place.

Journal uses the same engine through the same pane; its speed vocabulary is
`renderer/journal/model.js:81` `FLIP_TIME` (`normal: 500`), which must stay 500
for "normal".

---

## 9. Backup contract (Agent 5 implements, Agent 2 defines the settings slice)

```jsonc
{
  "format": "flipbook-backup",
  "version": "1.1.0",              // existing BACKUP_FORMAT_VERSION is '1.0.0' (main/backup-format.js:5)
  "createdAt": "ISO-8601",
  "app": { "name": "Flipbook", "version": "0.1.0", "schemaVersion": 1 },
  "settings": {
    "schemaVersion": 1,
    "values": { "reader.pageTurn.speed": "normal" },     // exportable ids only
    "profiles": [ /* Profile objects (Agent 2 §7) */ ],
    "customisation": { "pinned": [], "sidebarOrder": [], "hiddenCategories": [], "recent": [] }
  },
  "data": { /* Agent 5's existing manifest: books, journal, annotations, cloud refs */ }
}
```

Security rules, non-negotiable:

- **Never** in a backup: Anna's Archive key, cloud OAuth tokens/refresh tokens, AI
  provider keys, cookies, session identifiers. Only booleans/status/enum values.
- `exportable: false` descriptors are omitted from `settings.values` and listed in
  `settings.omitted` so a restore can say "3 machine-local settings were skipped".
- Restore validates `version`, `schemaVersion`, every id, and every value before
  writing anything. Unknown ids are skipped with a report; invalid values reject
  the whole restore.
- Restore writes through `setMany`/profile APIs (§3, §7), never directly to SQLite.

---

## 10. Consumer contract (Agents 3, 4, 5, 6 — how a feature module joins)

```js
// in a feature module, after its own descriptors are registered in main
const Settings = window.SettingsCore;
await Settings.ready();
const speed = Settings.get('reader.pageTurn.speed');
const off = Settings.on('reader.pageTurn.', ({ id, value }) => { /* react */ });
```

Rules:

- No feature module may call `localStorage` for a setting (see
  `SETTINGS_FILE_OWNERSHIP.md` §5 for the short list of exempt view state).
- No feature module may call `store.getState('settings.*')` directly in main; it
  reads through `service.get()` so validation and history stay in one place.
- A feature module whose setting changes behaviour must expose a test that proves
  the behaviour changed (not just that the value round-tripped).
