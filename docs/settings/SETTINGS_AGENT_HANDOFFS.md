# Flipbook Settings — Agent Handoffs

Read `AGENTS.md` first. This file is the execution order, the exact exports each
agent must publish, and the conditions under which Agent 7 will merge.

---

## 1. Dependency graph

```
            Agent 2 (core: registry, service, profiles, history, contracts)
                 │
                 ├──────────────► Agent 1 (UI shell, components, search, preview host)
                 │                     │
                 │                     ├──► Agent 6 (appearance/theme into the shell)
                 │                     │        │
                 │                     ├──► Agent 3 (reader/journal descriptors + previews)
                 │                     │        │
                 │                     ├──► Agent 4 (ai/discovery/library/offline)
                 │                     │        │
                 │                     └──► Agent 5 (cloud/backup, needs agent 2 schema + agent 1 controls)
                 │                              │
                 └──────────────────────────────┴──► Agent 7 (integration, QA, release)
```

Hard blockers:

- Nothing starts before Agent 2 publishes `window.SettingsCore` and the descriptor
  shape (day 1 of the run, contracts already written: `SETTINGS_CONTRACTS.md`).
- Agent 1 can start its shell against the contracts immediately, using a local
  fake registry until Agent 2's client lands.
- Agent 5 needs Agent 2's `export`/`import` envelope and Agent 4's data
  structures; it can build the settings slice in parallel and wire the data slice
  last.
- Agent 3 needs their own `npm run test:pageturn` baseline **before** touching
  `document-pane.js` (see §4).

---

## 2. Implementation sequence (integration order, Agent 7 merges in this order)

| Step | Merge | Precondition |
|---|---|---|
| 1 | Agent 2 core + client + legacy migration | `test:settings:core` green; `npm test` green; no legacy key still written |
| 2 | Agent 1 shell replacing `renderer/settings.js` category by category | `test:settings:ui` green; every pre-existing tab reachable |
| 3 | Agent 6 appearance/general/shortcuts/gestures/notifications/privacy/diagnostics/a11y/account/about | `test:settings:system` green; theme contract honoured |
| 4 | Agent 3 reader/journal/handwriting | `test:settings:reader` green **and** `npm run test:pageturn` still 8/8 |
| 5 | Agent 4 ai/discovery/library/offline | `test:settings:library` green; discovery/ai/offline acceptance suites unchanged |
| 6 | Agent 5 cloud/backup/restore | `test:settings:backup` green; `npm run test:cloud:all` green |
| 7 | Agent 7 full regression + report | all suites green, quality gate pass |

No agent merges their own branch. No two agents work in the same worktree without
`git worktree add` isolation.

---

## 3. Required exports, per agent

### Agent 2 (blocking for everyone)
```js
// main/settings/index.js
module.exports = { createSettingsService, createRegistry, DESCRIPTORS_OK };
// renderer/settings-core.js
window.SettingsCore = {
  ready(), get(id), getMany(ids), getAll(filter), set(id, v), setMany(patch),
  reset(id), resetCategory(c), resetAll(),
  on(prefix, fn) -> unsubscribe,
  search(q), listCategories(), registry(), profiles(), setProfile(id),
  history(filter), undo(n),
  exportSettings(), importSettings(env, { dryRun }),
  degraded   // boolean
};
```
Day-1 deliverable, before anything else: `window.SettingsCore` with `ready`, `get`,
`set`, `on`, `search`, and **one** working descriptor end-to-end.

### Agent 1
```js
window.SettingsUI = {
  mount(rootEl, { core, host }),   // host provides open/close/navigate
  open(category?, { focus }), close(), navigate(category, { focus }),
  search(query), destroy()
};
window.SettingsComponents = { Row, Group, Toggle, Dropdown, Slider, ColorPicker, Button, Status, Preview, EmptyState, ErrorState };
```

### Agent 3
```js
window.ReaderSettings = {
  apply(values),        // push current values into the reader/journal
  preview: { register() }   // page-turn + journal-paper previews
};
// descriptors exported for the registry:
module.exports = { readerDescriptors, journalDescriptors, handwritingDescriptors };
```

### Agent 4
```js
module.exports = { aiDescriptors, discoveryDescriptors, libraryDescriptors, offlineDescriptors };
window.LibrarySettings = { apply(values) };
```

### Agent 5
```js
module.exports = { cloudDescriptors, backupDescriptors, settingsSlice };   // settingsSlice: export/import for backups
window.CloudSettings = { apply(values), exportSettings(), importSettings(env, opts) };
```

### Agent 6
```js
module.exports = { generalDescriptors, appearanceDescriptors, shortcutDescriptors,
                   gestureDescriptors, notificationDescriptors, privacyDescriptors,
                   diagnosticsDescriptors, accessibilityDescriptors, accountDescriptors,
                   aboutDescriptors };
window.AppearanceSettings = { applyTheme, resolveTheme, current() };   // the only theme writer
window.Diagnostics = { sample() };                                     // real measurements only
```

---

## 4. Page-turn preservation protocol (Agent 3, enforced by Agent 7)

Before touching `renderer/tabs/document-pane.js`:

1. `git worktree add ../flipbook-agent3 settings/agent-3-reader` from current
   `master` (`35ad5bb`), and record `npm run test:pageturn` output in
   `docs/settings/handoffs/agent3.md` as the baseline (expected 8/8).
2. Identify the original values in `docs/pageturn-restoration.md` and diff your
   `createFlip()` against them. Only `flippingTime`, `swipeDistance` and
   `clickEvent` may become dynamic; they must resolve to the pinned values above
   when the user has not changed anything.
3. After the change, `npm run test:pageturn` must still be 8/8 **and** the
   constructor values read back through `flip.getSettings()` must equal §8 of
   `SETTINGS_CONTRACTS.md` for default settings.
4. Capture a mid-turn screenshot to `shots/pageturn-mid.png` for the handoff.

A "visually similar" replacement is a merge rejection. `showCover: true`,
`usePortrait: true` in book mode, or a different `maxShadowOpacity` are the three
regressions the restoration document exists to prevent.

---

## 5. Integration instructions (Agent 7)

1. Create `settings/integration` from `master`; merge in the order of §2.
2. After each merge run: `npm run test`, the agent's own suite, `npm run
   test:pageturn`, `npm run test:ui`. Any failure → return to the agent, do not
   patch forward.
3. Wire-up checklist per merge:
   - `main/settings/ipc.js` mounted once in `main/ipc.js`; no duplicate handler
     registration (`ipcMain.handle` throws on duplicates — that is the check).
   - `preload.js` exposes exactly one `settings` namespace.
   - `renderer/index.html` script order: `settings-core.js` before
     `settings/index.js`; descriptor consumers after both.
   - No new `localStorage` writes: `grep -rn "localStorage.setItem" renderer/`
     must show only the exempt list.
   - No new settings stores: `grep -rn "getState('ai_assistant'\|'quelle.settings'\|'annas.settings'" main/`
     must be empty after Agent 2's migration.
4. Tag the integration branch `settings-v1` when §2 completes and the quality gate
   passes.

---

## 6. Completion requirements (per agent, all mandatory)

- [ ] Descriptors registered with unique ids and valid defaults (registry throws
      otherwise — prove it by booting).
- [ ] Every control changes real behaviour, or carries
      `unavailable: { reason }` and renders disabled.
- [ ] Reads go through `SettingsCore`; no `localStorage` and no direct
      `store.getState('settings.*')`.
- [ ] Tests: the agent's `test:settings:*` suite passes; the pre-existing suites
      that touch the same features still pass.
- [ ] Handoff note at `docs/settings/handoffs/agent<N>.md` with: what was built,
      exports, files, tests + results, screenshots for visual work, known limits,
      and the exact commands to reproduce.
- [ ] No protected file edited; shared files listed with their approval note.
- [ ] No new dependency in `package.json`.

Agent 7 additionally delivers `docs/settings/FINAL_REPORT.md` covering: agents
integrated, categories implemented, features verified against real behaviour,
tests executed and their results, page-turn regression evidence, performance
observations, remaining limitations, changed files, and commit references.
