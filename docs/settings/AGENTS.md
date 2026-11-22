# Flipbook Settings — Agent Rules

Binding for every agent in the settings programme (Agents 0–7). Read this file,
`SETTINGS_CONTRACTS.md` and `SETTINGS_FILE_OWNERSHIP.md` before writing code.
Agent 0 owns this file; changes require Agent 0 approval and Agent 7 sign-off.

---

## 1. What this codebase is

Facts, not conventions to be re-litigated:

| | |
|---|---|
| Shell | Electron 31 (`package.json`, `main.js`) |
| Main process | Node CommonJS modules under `main/`, one folder per domain (`main/ai/`, `main/cloud/`, `main/discovery/`, …) |
| Renderer | **No framework, no bundler, no TypeScript.** Plain `<script>` tags in `renderer/index.html`; every module is an IIFE that publishes onto `window.*` |
| Persistence (main) | `better-sqlite3`, single DB opened in `main/store.js` (`require('better-sqlite3')`, line 3) |
| Persistence (renderer) | `localStorage` for view-local preferences only |
| Styling | `renderer/tokens.css` (design tokens), then `styles.css`, `app.css`, feature CSS |
| Icons | `renderer/icons.js`, inline SVG sprite |
| IPC | `ipcMain.handle('<domain>:<verb>')` in `main/ipc.js` and `main/<domain>/ipc.js`; renderer reaches them through `window.flipbook.*` (see `preload.js`) |
| Tests | `node:test` + real Electron renderers, `test/*.test.js` |

Consequence: **there is no compiler.** The contracts in `SETTINGS_CONTRACTS.md`
are enforced by review, by runtime validation in the settings service, and by
tests — not by types. Treat them as strictly as types.

---

## 2. The ten rules

1. **One settings authority.** Every persisted preference goes through Agent 2's
   registry and service. No agent, and no existing module, may add a new
   settings store, a new `library_state` key prefix, or a new `localStorage`
   key. If you need a value today, register a descriptor.
2. **No second theme manager.** `renderer/ui.js` `applyTheme()` (line ~167) is
   the only function that writes `document.documentElement.dataset.theme`.
   Agent 6 extends it; Agents 1 and 3 read it. Nobody else sets the attribute.
3. **Page-turn engine is protected.** `renderer/vendor/page-flip.browser.js`
   (page-flip 2.0.7, md5 `d437997444137c3d1ee879f2bd321b44`) and the
   `createFlip()` contract in `renderer/tabs/document-pane.js` are frozen. See
   `docs/pageturn-restoration.md` for the archaeology and the exact constructor
   values that must not change. Adapters may *read* engine settings; nothing may
   replace the engine, the leaf rendering, the shadows or the gesture wiring.
4. **No fake controls.** A control ships only if flipping it changes real
   behaviour or, for genuinely unimplemented features, is visibly marked
   unavailable and disabled. Examples that are **not** implementable today and
   must be presented as such: voice dictation (no microphone code exists in the
   tree), per-setting "page thickness" (the engine has no such parameter).
5. **No new dependencies** for the settings programme. Everything is achievable
   with the DOM, the existing tokens and the existing IPC. Agent 2 may add a pure
   JS helper inside the repo, never a package.
6. **Secrets never enter the settings registry, the DB, exports or logs.**
   Anna's Archive's key stays in the Keychain (`main/annas/keychain.js`); cloud
   tokens stay where `main/cloud/credentials.js` puts them; AI keys stay in
   `main/ai/credentials.js`. Settings may store only a *reference* and a status.
7. **Respect protected files** (`SETTINGS_FILE_OWNERSHIP.md` §4). Editing one
   requires Agent 0 approval recorded in the integration branch's PR description.
8. **Design tokens only.** No raw hex, no ad-hoc spacing, no bespoke shadows in
   settings components. Use `renderer/tokens.css`; a missing token is a request
   to Agent 1, not an inline value.
9. **No opacity fades.** Reveals are mask slides, clips or scales. This is a
   project-wide rule that predates the settings programme.
10. **Evidence, not assertion.** Every handoff cites `file:line` for the code it
    touched and the command whose output proves it. "Implemented" without a test
    name and a passing run is not implemented.

---

## 3. Responsibilities (summary; details in the handoff file)

| Agent | Owns | Must not touch |
|---|---|---|
| 0 | Architecture, contracts, ownership, this file | Implementation |
| 1 | Settings UI/UX, components, navigation, search UI, previews | Business logic, persistence, engine |
| 2 | Registry, persistence, profiles, history, customisation, backup schema | Visual design, feature behaviour |
| 3 | Reader, page-turn *adapters*, Journal, handwriting, fonts | The engine itself, `document-pane.js` flip contract |
| 4 | AI, Discovery, Library, Offline settings | Credentials, discovery/annas/zlib clients |
| 5 | Google Drive, sync controls, backup/restore, import/export | The settings schema (Agent 2 defines it) |
| 6 | General, Appearance, Shortcuts, Gestures, Notifications, Privacy, Diagnostics, Accessibility, Account, About | A second theme manager |
| 7 | Integration, QA, regression, performance, release | — (may edit anything, with a recorded reason) |

---

## 4. Communication requirements

- **Handoff note per agent**, appended to `docs/settings/handoffs/<agent>.md`:
  what was built, exported interfaces, files touched, tests added, known limits,
  open questions, screenshots for visual work.
- **Contract changes** go through Agent 2 + Agent 0 in the same commit as the
  descriptor they affect, plus a line in `docs/settings/CHANGELOG-settings.md`.
- **Cross-agent blockers** are raised immediately, not worked around. A
  workaround that duplicates persistence or theming is a gate failure.
- **No silent scope expansion.** If you find an unrelated bug, write it in your
  handoff note; do not fix it in a settings commit.

---

## 5. Testing requirements

Every agent ships tests in the style of the existing suites (Electron-driven,
real renderer, real DOM, `node:test`). Pure-logic suites use
`ELECTRON_RUN_AS_NODE=1`.

Commands that exist today (`package.json`) and must stay green:

```
npm run test            # main-process unit/contract suites
npm run test:pageturn   # 8/8 — the page-turn contract (Agent 3/7 gate)
npm run test:ui         # reader controls
npm run test:shelf      # cover shelf
npm run test:journal    # journal model/view
npm run test:reading    # reading intelligence
npm run test:workspace  # split view
npm run test:tabs       # tab strip
npm run test:cloud:all  # cloud core, providers, contracts, UI
npm run test:discovery  # discovery UI
npm run test:ai         # AI UI
npm run test:handwriting
```

New suites to add (names fixed, so Agent 7 can wire them):

```
npm run test:settings:core     # registry, validation, persistence, profiles, history (Agent 2)
npm run test:settings:ui       # sheet, sidebar, search, navigation, a11y (Agent 1)
npm run test:settings:reader   # reader/journal settings against the live engine (Agent 3)
npm run test:settings:library  # AI/discovery/library/offline settings (Agent 4)
npm run test:settings:backup   # backup/restore/sync controls (Agent 5)
npm run test:settings:system   # appearance/shortcuts/privacy/diagnostics (Agent 6)
```

**Definition of done for any agent:** its new suite passes; `npm run test`,
`npm run test:pageturn` and `npm run test:ui` still pass; the handoff note
exists; no protected file was edited; no new `localStorage` key, `library_state`
key or settings store was introduced.

---

## 6. Git discipline

- One **integration branch** (`settings/integration`) owned by Agent 7.
- One branch per agent (`settings/agent-N-<slug>`), or a `git worktree` per agent
  when two agents need the tree at once.
- Agents never merge each other. Agents never rewrite `master`. Agent 7 merges in
  dependency order (`SETTINGS_AGENT_HANDOFFS.md` §2) and only after the owner's
  suite passes on the integration branch.
- Any conflict inside a protected file stops the merge and returns to Agent 0.

## 7. Keep the IPC wrapper auditable

`tools/integration-audit.js` resolves a channel by reading source: it recognises
`const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));` and nothing
more elaborate. A wrapper that spans lines, a class method, or a second
indirection makes every channel in that file look unanswered, and
`test/integration-seams.test.js` fails the product for a dead button that does
not exist. If `settings/ipc.js` grows, the wrapper stays that one line.
