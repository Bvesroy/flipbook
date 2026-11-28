# Batch 4 "Book Intelligence" — release verification

This document is the release gate for Batch 4. It is written against the locked
interfaces in `docs/bookintel/AGENT-CONTRACT.md` and `docs/bookintel/API-MAP.md`;
those two files are the authority for every name below. Everything in this
release is **additive**: new `main/bookintel/**`, `renderer/bookintel/**`, and
`test/bookintel-*.test.js` files, plus a fixed set of small registration edits
owned by the integration agent. No existing subsystem may be deleted, renamed,
disabled, or downgraded.

Run all commands from the repository root (`/Users/bves/Developer/Projects/flipbook`).

> **Environment rule (read first).** `better-sqlite3` in this checkout is built
> for Electron's Node ABI. `npm test` against system Node fails with a
> `NODE_MODULE_VERSION` mismatch — that is expected, not a regression
> (`CONTRIBUTING.md:16-24`). Always use the Electron-resident commands shown
> below. The bundled binary is:
>
> ```sh
> ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron
> ```
>
> On Linux use `./node_modules/electron/dist/electron`.

---

## 1. Release gate order

Run the gates in this order; stop on the first failure and fix before continuing.

1. **Interface gate** — `bash scripts/git/bookintel-verify.sh` (this repo's
   read-only wrapper; see §2.1 and §3).
2. **Targeted Book Intelligence behaviour tests** — §2.2.
3. **Preserved-invariant regressions** — pageturn, Leon Vasari, PanelUI,
   settings (§4). Those are the four systems Batch 4 must not disturb.
4. **Existing regression suites** — §5. Full suite plus the focused UI/core
   suites that exist in `package.json`.
5. **Backup/restore and migration rollback checks** — §6.
6. **Manual UI smoke of all ten panels** — §7.
7. **Never-delete audit** — §8. Confirm every protected path in that section is
   still present and byte-identical to its pre-Batch-4 state (the integration
   agent's registration lines in shared files are the only permitted edits).

A release is **PASS** only when every executed gate exits `0` and every manual
check is ticked. A gate that reports `FAIL` because a parallel agent's file has
not landed yet is an honest "not ready", not a waived check.

---

## 2. Test commands (exact, existing commands only)

### 2.1 Interface check — no npm script exists

`tools/bookintel-check.js` has **no `package.json` script** by design
(`docs/bookintel/CI-INTEGRATION.md:21-24`). Call the file path or use the
owned wrapper:

```sh
node tools/bookintel-check.js
node tools/bookintel-check.js --json     # machine-readable; still honours exit code
bash scripts/git/bookintel-verify.sh     # wrapper: interface check + syntax + bookintel tests
```

The tool re-execs itself under Electron when the system Node ABI cannot load
`better-sqlite3`, so plain `node` is a valid invocation. It checks exact export
names, the in-memory `bi_*` schema, frozen `CH`/`EVENTS`/`codes` maps, and that
all ten renderer panels contain a `BookIntel.registerPanel(` call. It does **not**
execute panels or services — it is a cheap first gate, not the behavioural gate
(`docs/bookintel/CI-INTEGRATION.md:110-136`).

### 2.2 Targeted Book Intelligence tests

**There is no `test:bookintel` npm script in `package.json`. Do not invent one.**
Tests are `test/bookintel-*.test.js` files, run with the contract's exact
Electron-as-node command (`AGENT-CONTRACT.md:233-237`):

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/bookintel-<name>.test.js
```

To run every Book Intelligence test file that currently exists:

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/bookintel-*.test.js
```

`bash scripts/git/bookintel-verify.sh` discovers those files itself and runs
them with the same command; use it when the set of files is still changing
during the swarm. Each test creates a temp dir and an in-memory database via
`ensureBookIntelSchema(db)` and uses generated fixtures, never real user files.

### 2.3 Full existing regression suites (verbatim scripts from `package.json`)

| npm script | Exact command in `package.json` | Why it is in the release gate |
|---|---|---|
| `npm run test:electron` | `ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test-concurrency=1 --test test/*.test.js` | Primary full suite (`CONTRIBUTING.md:21`). Includes every `bookintel-*.test.js` once it lands. |
| `npm test` | `ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test-concurrency=1 --test-force-exit --test test/*.test.js` | Same coverage with force-exit; use when a hung handle keeps the runner open. Never run plain `node`. |

### 2.4 All other existing test scripts (grouped, names transcribed from `package.json`)

Run the groups relevant to the change; the full `test:electron` sweep covers the
files, these named scripts give focused evidence and the exact flags the project
uses.

**Preserved invariants — mandatory (see §4):**

| npm script | Target file |
|---|---|
| `npm run test:pageturn` | `test/pageturn-ui.test.js` |
| `npm run test:pageturn:contract` | `test/pageturn-contract.test.js` (plain `node --test`, no Electron) |
| `npm run test:leon-vasari` | `test/leon-vasari-effects.test.js` |
| `npm run test:panelui` | `test/panelui-animations.test.js` |
| `npm run test:settings` | runs `test:settings:core` + `test:settings:wiring` + `test:settings:ui` |
| `npm run test:settings:core` | `test/settings-core.test.js` |
| `npm run test:settings:wiring` | `test/settings-wiring.test.js` |
| `npm run test:settings:ui` | `test/settings-ui.test.js` |

**Reader / library / editor UI suites:**

`npm run test:ui`, `npm run test:shelf`, `npm run test:highlight`,
`npm run test:ai`, `npm run test:text:ui`, `npm run test:import`,
`npm run test:zlib`, `npm run test:reading`, `npm run test:tabs`,
`npm run test:journal`, `npm run test:publication`, `npm run test:folder`,
`npm run test:sticky`, `npm run test:handwriting`, `npm run test:workspace`.

**Research / discovery / cloud / agent suites:**

`npm run test:discovery`, `npm run test:discovery:live`,
`npm run test:deep-research`, `npm run test:librarian`,
`npm run test:librarian:ui`, `npm run test:wikipedia`,
`npm run test:ldr`, `npm run test:ldr:ui`, `npm run test:ldr:contracts`,
`npm run test:mcp`, `npm run test:agent`,
`npm run test:cloud`, `npm run test:cloud:providers`,
`npm run test:cloud:contracts`, `npm run test:cloud:ui`,
`npm run test:cloud:all` (runs the four `cloud` scripts in sequence).

**Optional runtime checks (not test suites, present in `package.json`):**

`npm run check:ai`, `npm run check:zlib`, `npm run check:thumbnails`.

Any script not in the tables/lists above does not exist in this checkout and
must not be cited as a release command.

---

## 3. `scripts/git/bookintel-verify.sh`

An owned, non-destructive wrapper. What it does, in order:

1. `node tools/bookintel-check.js` — the interface gate (§2.1).
2. `node --check` on every `main/bookintel/*.js` and `renderer/bookintel/*.js`
   file present. `node --check` parses without resolving `require`, so it is
   safe while sibling modules are still being written; it cannot catch a
   runtime `require`/reference error.
3. Runs every `test/bookintel-*.test.js` file that exists, using
   `ELECTRON_RUN_AS_NODE=1 <electron binary> --test <files>` (§2.2). If none
   exist it prints `INFO` and skips; that is not a pass of the behavioural gate.
4. Prints a `PASS`/`FAIL` summary and exits `0` only when every executed stage
   succeeded.

Hard constraints of the script: no `npm install`, no npm commands, no git
commands, no file writes, no hooks created or modified, no mutation of
`package.json` or `package-lock.json`. It is safe to run while other agents are
still writing files.

```sh
bash scripts/git/bookintel-verify.sh
```

Override the Electron binary if needed with
`BOOKINTEL_VERIFY_ELECTRON=/path/to/electron bash scripts/git/bookintel-verify.sh`.

During the parallel build this script is expected to report `FAIL` for
not-yet-landed modules or panels. That is the intended signal
(`docs/bookintel/CI-INTEGRATION.md:106-108`), not a broken tool.

---

## 4. Pageturn, Leon Vasari, PanelUI and settings invariants

These four are permanent architectural features (`AGENTS.md`). A green Book
Intelligence gate is not sufficient if any of these fail.

| Invariant | Command | What must hold |
|---|---|---|
| 3D page curl / turn | `npm run test:pageturn` and `npm run test:pageturn:contract` | St.PageFlip physics in `renderer/tabs/document-pane.js` still works; no outer click interceptor blocks flipping; engine values unchanged (400 ms `flippingTime`, 0.7 `maxShadowOpacity`, 20 px `swipeDistance`). Both scripts must exit `0`. |
| Leon Vasari film archive | `npm run test:leon-vasari` | `renderer/leon-vasari-effects.css` still defines `--lv-*`, `.paper-grain`, `.floor-shadow`, `.v-cursor` and `--tilt-x`/`--tilt-y`; `renderer/leon-vasari-effects.js` still drives cursor lerp, hover states and parallax; `renderer/index.html` still links both files. All 10 invariant checks pass. |
| PanelUI | `npm run test:panelui` | `renderer/panelui-components.css` and `renderer/panelui.js` components/animations intact; spring easings and press states unchanged. |
| Settings | `npm run test:settings` | All 10 invariant checks pass across `test:settings:core`, `test:settings:wiring`, `test:settings:ui`. Book Intelligence settings (`bi_settings`) must be additive and must not change the meaning of any pre-existing setting. |

Manual companion checks: open a book and turn pages with click and drag in both
light and dark themes; confirm paper grain, floor shadow, custom cursor and
cover tilt are visible; open Settings and confirm every pre-existing row still
has its previous value. If a Book Intelligence panel overlay covers the page
edge or intercepts clicks, the release is blocked.

---

## 5. Backup / restore checks

`main/bookintel/backup.js` implements `createBookIntelBackup` with
`exportData()` / `importData()` (`API-MAP.md:25`, `backup.js:90-293`). Its shape:

- Export payload is a plain JSON object:
  `{ format: 'FLIPBOOK_BOOKINTEL', version: VERSION /* 1 */, exportedAt, counts, rows }`.
- All 17 `bi_*` data tables are exported. `bi_passages_fts` is deliberately
  excluded: it is a derived FTS5 table, absent on builds without FTS5, and is
  rebuilt from restored `bi_passages` rows by `ensureBookIntelSchema`
  (`backup.js:20-24`).
- Import validates `format` and an exact numeric `version` match before any
  write; a mismatch returns `{ ok:false, error }` with zero writes
  (`backup.js:61-81`, `188-201`).
- Import is additive: id-bearing tables use `INSERT OR IGNORE` (existing rows
  never deleted or overwritten); `bi_settings`, `bi_cache`, `bi_meta` use
  `ON CONFLICT(key) DO UPDATE` (`backup.js:43-45`, `234-247`). All writes run in
  one transaction (`backup.js:264-278`).
- Unknown tables are reported in `unknownTables` and skipped; per-row errors
  are counted in `totals.errors`. No `books` row — no pre-existing Flipbook
  table — is ever read or written (`backup.js:3-8`).

Release checks:

1. Run the interface gate and the full suite (§2). If a `test/bookintel-*.test.js`
   backup test exists, it must pass; if none exists, do the following manually
   against a **copy** of the library database, never the live one.
2. `exportData()` → payload has `format`, `version === 1`, `exportedAt`, `counts`
   for all 17 tables, and a `rows` object. Confirm `books` data is absent.
3. `importData(payload)` into a fresh in-memory database → `{ ok:true }`,
   `totals.errors === 0`, `unknownTables === []`, and row counts equal the
   exported `counts`.
4. Re-import the same payload into the **same** database → `inserted === 0`,
   `ignored > 0`, `errors === 0`. This is the idempotency proof.
5. Import a payload with `version: 99` → `{ ok:false }` and no rows added.
6. Import a payload containing an extra non-`bi_*` table → that name appears in
   `unknownTables`, nothing is written for it.
7. After a successful restore, confirm user edits survive: `user_overrides_json`
   / `original_metadata_json` in `bi_documents` are unchanged, and
   `bi_passages_fts` is recreated (or the LIKE fallback is active).
8. Confirm the live library opens normally after restore and that a pre-existing
   book's title, cover and page-turn behaviour are unchanged.

---

## 6. Additive migration and rollback story

`main/bookintel/schema.js` is additive by construction: **every** statement is
`CREATE TABLE IF NOT EXISTS`, `VERSION = 1`, and the schema version is recorded
in `bi_meta` (`schema.js:3,10-243`). There is no `DROP`, no `ALTER`, no update of
an existing row, and no write to `books` (`AGENT-CONTRACT.md:23-24`).

Why no forward migration is needed:

- An older build opening a library that already has `bi_*` tables simply ignores
  them, exactly as the additive `lab_*` tables are ignored today
  (`docs/manual/RESEARCH_LAB_MANUAL.md:226-231`).
- Running `ensureBookIntelSchema(db)` twice is a no-op; the in-memory schema
  check in `tools/bookintel-check.js` proves all 17 tables and contract columns
  appear from a fresh database.
- FTS5 is progressive enhancement with a LIKE fallback, so a build without FTS5
  still starts and searches (`AGENT-CONTRACT.md:139`,
  `docs/bookintel/CI-INTEGRATION.md:50`).

Rollback procedure (reversible without touching user data):

1. Remove only the Batch 4 registration lines from the integration-owned shared
   files: `main/ipc.js`, `preload.js`, `renderer/index.html`, `renderer/app.js`,
   `renderer/app.css`, and the `main/bookintel/ipc.js` registration call
   (`AGENT-CONTRACT.md:46-49`, §6). Confirm with grep that those are the only
   Batch 4 edits in shared files — the subsystem is inert once they are gone
   (shared-knowledge, 2026-11-24 additive-Electron rollback rule).
2. The `bi_*` tables and their rows remain on disk, untouched and unread by the
   older build. No down-migration script is required and no existing table is
   altered.
3. If the operator explicitly wants the disk space back, take a verified
   `exportData()` backup first, then remove the `bi_*` tables **by explicit
   operator decision outside this verification script**. No Batch 4 agent or
   gate performs that destructive step.
4. Re-run §4 and §5 after rollback: pageturn, Leon Vasari, PanelUI, settings and
   the full suite must still pass, and the library must open with all books
   intact.

---

## 7. Manual UI smoke checklist — all 10 panels

Panel ids and registration order are fixed by `API-MAP.md:35-40`. For **each**
row, verify: the panel appears in the Book Intelligence view at the stated
order; it registers via `window.BookIntel.registerPanel`; it renders into its own
container and never touches another panel's DOM; empty, loading, error and
job-progress states are honest; it is keyboard reachable with ARIA labels; all
its CSS classes are `bi-`-prefixed and scoped under `.bookintel`; both light and
dark themes read correctly; `activate()`/`deactivate()` leave no listeners or
timers behind; and all data comes from `ctx.api` / `window.flipbook.bookIntel`
(never a direct IPC call).

| # | Panel id | Panel-specific smoke actions (API-MAP method names) |
|---|---|---|
| 1 | `scanner` | `scan()` one indexed book: a job id is returned immediately, progress advances, cancel works; `get`, `status`, `correct`, `history`, `reconcile` show real data; user corrections survive a rescan. |
| 2 | `relations` | `infer()` on 2–3 books; list shows only inferred links with confidence; `set`, `confirm`, `reject` update status; `chronology` and `groups` render without inventing a relation. |
| 3 | `dna` | `build()` a book, then `get`, `correct`, `explore`, `graph`; extracted vs interpreted fields are visibly distinct and a correction is preserved on reload. |
| 4 | `structure` | `rebuild()` a book; `tree` expands/collapses; `navigate` jumps to the right page; `search` and `summary` return real nodes; page turn still works from a structure link. |
| 5 | `passages` | `index()` a book; `search` returns highlighted passages with page numbers; `get`/`related` open the source page; FTS and LIKE fallback paths both return results. |
| 6 | `figures` | `extract()` a book; `list`, `search`, `compare`, `get` show real images/captions; missing OCR is reported as unavailable, not guessed. |
| 7 | `equations` | `extract()` a book; `list`, `search`, `get`, `related` render LaTeX/plain text with page context; malformed input degrades without crashing the panel. |
| 8 | `citations` | `extract()` and `list()` a book; `resolve` marks verified vs unresolved honestly; `network`, `shared`, `influential`, `inLibrary` show only real edges. |
| 9 | `analytics` | `record()` a reading event; `overview`, `heatmap`, `journey`, `unfinished`, `subjectDistribution` update; `configure()` changes only analytics settings; no reading history leaves the machine. |
| 10 | `compare` | `run()` a comparison of two books/nodes; `save`, `list`, `get` round-trip the result; saved-to-notebook state persists after restart. |

Cross-panel checks after the table:

- Switch between all ten panels in order, then out of the Book Intelligence
  view and back; no panel throws, duplicates rows, or leaks timers.
- Start a background job, navigate away, return: progress and terminal state are
  shown from real job data, never a fabricated percentage.
- Toggle dark/light once and reopen every panel.
- Restart the app: all ten panels still register in the same order and previously
  saved corrections/comparisons/settings are present.
- With network disabled: every panel still loads and any optional adapter
  (metadata, OCR, embeddings, vision) degrades gracefully instead of blocking
  startup (`AGENT-CONTRACT.md:19-21`).

---

## 8. Files that must NEVER be deleted, renamed, overwritten or disabled

These are protected. Batch 4 may add new files under `main/bookintel/`,
`renderer/bookintel/` and `test/bookintel-*.test.js`, and the integration agent
may add the fixed registration lines listed in §6. Nothing below may be
replaced, stripped, downgraded, or re-generated.

**Permanent aesthetic / UX invariants (`AGENTS.md`):**

- `renderer/leon-vasari-effects.css` — `--lv-*` tokens, `.paper-grain`,
  `.floor-shadow`, `.v-cursor`, `--tilt-x`/`--tilt-y`.
- `renderer/leon-vasari-effects.js` — cursor lerp, hover states, floor-shadow
  mount, parallax tilt.
- `renderer/index.html` — must always link both Leon Vasari files (an
  integration registration line is the only permitted addition).
- `renderer/panelui-components.css`, `renderer/panelui.js` — PanelUI components
  and animations.
- `renderer/tokens.css` — theme tokens; extend, never hardcode raw colours in
  component files (`CONTRIBUTING.md:41`).
- `renderer/tabs/document-pane.js` — the St.PageFlip 3D page-turn engine; must
  not be blocked by an outer click interceptor.
- All settings files and the settings ecosystem covered by
  `test/settings-core.test.js`, `test/settings-wiring.test.js`,
  `test/settings-ui.test.js`.

**Integration-owned shared files — additive registration edits only:**

- `main/ipc.js`, `preload.js`, `renderer/index.html`, `renderer/app.js`,
  `renderer/app.css`, `main/bookintel/ipc.js` (`AGENT-CONTRACT.md:46-49`,
  `API-MAP.md:101-105`).

**Pre-existing subsystems — entirely read-only for Batch 4:**

- `renderer/leon-vasari-effects.*`, `renderer/panelui*`, settings, search,
  knowledge, research, learn, graph and reading subsystems
  (`AGENT-CONTRACT.md:14-17`).
- `main/store.js` and the `books` table: Batch 4 never writes a `books` row
  (`AGENT-CONTRACT.md:24`).
- Every pre-existing `lab_*` table and the Research Lab view
  (`docs/manual/RESEARCH_LAB_MANUAL.md`).
- `package.json` and `package-lock.json`: never edited by a Batch 4 agent; no
  new runtime dependencies (`AGENT-CONTRACT.md:12,18-19`).
- `CONTRIBUTING.md`, `SECURITY.md`, `docs/bookintel/AGENT-CONTRACT.md`,
  `docs/bookintel/API-MAP.md` — read-only reference documents.
- `.git` internals, existing git hooks and any CI workflow file. This release
  explicitly does **not** create or modify a hook that executes automatically.

**Data-protection rules:**

- Never `DROP` or `ALTER` an existing table; never modify an existing row;
  never delete, rename or rewrite an existing file (`AGENT-CONTRACT.md:14-24`).
- Never commit secrets, `.env` files, or library databases (`CONTRIBUTING.md:43`,
  `SECURITY.md:26-31`).
- Uncommitted user work in the working tree is out of scope: no `git reset`,
  `checkout`, `stash`, `clean`, `commit` or `merge` may be run as part of this
  release gate.

---

## 9. Release sign-off record

Record, with command output attached:

- Date, commit/tag under release, and Electron binary version used.
- `bash scripts/git/bookintel-verify.sh` → `PASS` / `FAIL` with counts.
- `npm run test:electron` → total / passed / failed / skipped.
- Each mandatory invariant script (§4) → exit code.
- Backup/restore checks (§6) → `inserted`/`ignored`/`errors` from the idempotency
  re-import.
- Manual panel checklist (§7) → all ten ticked, with any deviation noted.
- Never-delete audit (§8) → confirmed.
