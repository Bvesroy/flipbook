# Agent 2 — Settings core, registry, persistence, profiles, history

Status: **core landed, unblocking the other agents.** This is the day-1
deliverable from `SETTINGS_AGENT_HANDOFFS.md` §3.

## What was built

| File | Role |
|---|---|
| `main/settings/validate.js` | descriptor validation + value coercion; the reason a broken default cannot reach storage |
| `main/settings/registry.js` | one registry: registration, ordering, defaults, ranked search index |
| `main/settings/service.js` | **the single writer** — validated `set`/`setMany`, persistence, subscriptions, profiles, history/undo, customisation, export/import |
| `main/settings/history.js` | append-only history (one JSON row, capped ring, batched entries) |
| `main/settings/profiles.js` | profiles as *diffs*; four built-ins; duplicate/edit/export/import |
| `main/settings/migrations.js` | schema versioning + the one-shot legacy import (10 renderer keys mapped, unknown ids parked) |
| `main/settings/ipc.js` | one `settings:` namespace, one `{ ok, … }` envelope, change broadcast |
| `main/settings/index.js` | composition root: registry + modules + service |
| `main/settings/descriptors/{appearance,reader,library}.js` | seed descriptors for Agents 6/3/4 to extend |
| `renderer/settings-core.js` | `window.SettingsCore`: cache, optimistic writes, prefix subscriptions, legacy collection |
| `test/settings-core.test.js` | 37 assertions over registry, coercion, persistence, subscriptions, profiles, history, migration, export/import, customisation |

Wiring (shared files, approved per ownership §2):
`main/ipc.js` (+2 requires, +1 construction block), `preload.js` (`settings`
namespace), `renderer/index.html` (`settings-core.js` before `ui.js`),
`package.json` (`test:settings:core`).

## Contract compliance

- Storage: `library_state` rows only, keys `settings.<id>`; no schema change to
  `main/store.js`, no new table.
- No `localStorage` write added; the 10 legacy keys are *read once* by the client
  and sent to the migration.
- Secrets: the export envelope carries values, profiles and customisation only.
  Nothing in the registry references a credential; `exportable: false` descriptors
  are reported in `omitted` instead of exported.
- Six settings the engine cannot parameterise are registered `unavailable` with a
  reason (`reader.pageTurn.{curvature,shadowIntensity,pageThickness,direction}` and
  the two accessibility seeds are real), so Agent 1 can draw them disabled rather
  than as dead controls.

## Evidence

```
npm run test:settings:core     # 43 pass, 0 fail
npm run test:ui                # 4/4  (the real renderer boots with settings-core.js)
npm test                       # 1373/1411 pass; the 8 failures are pre-existing
                               # baseline (cloud title rename, a book_id foreign key
                               # seam, a quiz extractiveness check, five
                               # research-feature07 checks) and were confirmed
                               # failing with this work stashed
```

One seam failure *was* ours and is fixed: `settings:*` channels registered behind
a multi-line `handle()` wrapper were invisible to `tools/integration-audit.js`,
so the preload/main seam test reported dead channels. The wrapper is now the
one-line form the audit documents. Rule recorded in `AGENTS.md` §7.

Real-app probe (`/tmp/setcheck.js`, throwaway profile, real renderer + preload):

```
BOOT      {"degraded":false,"schemaVersion":1,"categories":19,"speed":"normal","theme":"system"}
WRITE     {"ok":true,"value":"quick"}   invalid → "Turn speed must be one of: Slow, Normal, Quick, Instant."
SEARCH    "turn speed" → reader.pageTurn.speed
HISTORY   ["appearance.theme=dark","reader.pageTurn.speed=quick"]
BROADCAST appearance.motion=reduced reached a prefix subscriber
RESTART   second process boots with speed=quick, theme=dark  (proves the write survived)
```

## Interfaces published for the other agents

```js
window.SettingsCore = {
  ready(), get(id), getMany(ids), getAll(filter), has(id), descriptor(id),
  descriptors(), categories(), set(id, v), setMany(patch), reset(id),
  resetCategory(c), resetAll(o), on(prefix, fn) -> off, search(q, o),
  profiles(), activateProfile(id), createProfile(i), duplicateProfile(id, name),
  updateProfile(id, p), removeProfile(id), exportProfile(id), importProfile(doc),
  history(o), undo(n), undoBatch(batchId), customisation(), patchCustomisation(p),
  visited(id), exportSettings(), importSettings(doc, o), degraded, isReady
};
```

Main-process consumers use `settings.get/set/on` from `createSettings({ store })`
(mounted once in `main/ipc.js` as `settingsService`).

## Known limits / for the next agents

1. **Seed descriptors are not the final set.** Agent 3/4/6 extend their own file;
   ids already registered must not be renamed (storage keys depend on them).
2. **Presets are empty-ish.** The four built-in profiles ship with one or two
   overrides each; Agents 3/4/6 add the ids their categories introduce.
3. **`appearance.theme` is stored, not applied.** `renderer/ui.js` `applyTheme()`
   is still driven by `matchMedia` alone — Agent 6's job, and the only place the
   theme may change.
4. **No UI yet.** `window.Settings.open()` still renders the legacy sheet. Agent 1
   replaces it category by category; nothing in the legacy sheet writes through
   the registry until then, so a user changing a setting there does not create
   history. That is expected at this stage.
5. **Writes are synchronous**, not debounced: a better-sqlite3 upsert is well under
   a millisecond and a burst is coalesced by `setMany`. No timer exists in the
   settings path (the architecture doc's "120 ms debounce" line was corrected).
