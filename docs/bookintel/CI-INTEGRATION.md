# Batch 4 — CI integration for `tools/bookintel-check.js`

A standalone, read-only verification CLI for the Batch 4 "Book Intelligence"
interface lock. It needs no test runner, no GUI and no network. It is intended
to be a cheap first gate: cheap enough to run on every push, strict enough to
catch a renamed export, a missing `bi_*` table, a duplicated IPC channel or a
renderer panel that forgot to register itself.

File owner: the CI/CD subagent. **No workflow file in the repository was
edited as part of this task.**

## Running it

From the repository root:

```sh
node tools/bookintel-check.js
node tools/bookintel-check.js --json
```

Exit code is `0` when every check passes and `1` when any check fails. In
`--json` mode stdout contains only the result object; human-readable output is
suppressed. There is no `package.json` script for this tool — adding one is out
of scope for the Batch 4 contract, so call the file path directly.

### Node ABI note (important in this repo)

`better-sqlite3` in this checkout is a native binary compiled for Electron's
Node ABI (20.18.0 here), while system `node` is a different ABI. The CLI probes
the module at startup and, if the load fails for an ABI reason, **re-executes
itself** with `ELECTRON_RUN_AS_NODE=1` using the bundled Electron binary. The
child produces the full output (including `--json`); the parent just forwards
the exit code. If no Electron binary can be found, the schema check reports
`FAIL` with the reason instead of throwing an uncaught error — the other three
checks still run.

To disable the re-exec for debugging: `BOOKINTEL_CHECK_NATIVE=1 node tools/bookintel-check.js`.
To point it at a specific Electron binary: `BOOKINTEL_CHECK_ELECTRON=/path/to/electron node tools/bookintel-check.js`.
The equivalent explicit invocation is:

```sh
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron tools/bookintel-check.js
```

## What the check does

| Check id | What it asserts |
|---|---|
| `modules` | Every kernel and feature module from `AGENT-CONTRACT.md` / `API-MAP.md` can be `require`d, and each exports the **exact** name and kind promised: `createScannerService`, `createBookIntelBackup`, `createBookIntelTelemetry`, `createBookIntelQueries`, `createBookIntelStore`, `createJobQueue`, `createTextExtractor`, `createBookIntel`, `ensureBookIntelSchema`, `registerBookIntelIpc`, and the five `sanitize.js` / five `validators.js` plain functions. A missing file or a wrong export is a `FAIL` line naming the file. |
| `schema` | Opens `new Database(':memory:')`, calls `ensureBookIntelSchema(db)`, then checks that all 17 `bi_*` tables exist and that every contract column is present via `PRAGMA table_info`. Extra columns are allowed. `bi_passages_fts` is reported as `INFO` because FTS5 is optional and the contract permits a LIKE fallback. The database is closed and nothing is written to disk. |
| `contracts` | `C.CH`, `C.EVENTS` and `C.codes` are non-empty frozen maps of non-empty strings; no duplicated channel strings inside `CH`, no `CH`/`EVENTS` name collisions, no duplicated error codes, `CH` values use the `bookintel:` namespace. Also smoke-tests `ok`/`fail` envelope shape, `clamp01`, `confidence` and `stableId`. |
| `panels` | Each of the ten expected `renderer/bookintel/<name>.js` files exists and its source contains a `BookIntel.registerPanel(` call (with or without a `window.` prefix). |

Each check has per-item `PASS` / `FAIL` detail lines and a `passed`/`failed`
count. The final line is `PASS  N check(s) passed, 0 failed` or the equivalent
`FAIL` line, and the process exit code matches.

### Example JSON shape

```json
{
  "tool": "bookintel-check",
  "version": 1,
  "status": "FAIL",
  "passed": 96,
  "failed": 4,
  "checks": [
    { "id": "modules", "title": "...", "status": "FAIL",
      "passed": 19, "failed": 4,
      "detail": ["PASS  main/bookintel/contracts.js: 12 expected export(s)",
                 "FAIL  main/bookintel/scanner.js: module file not found"] }
  ],
  "environment": { "node": "v20.18.0", "electronAsNode": true, "respawned": true }
}
```

## Adding it to CI manually

Nothing in this repo's workflows was changed. To adopt the gate in your own
pipeline, add a step to an existing job (after checkout and dependency
installation). Example GitHub Actions snippet to paste into a workflow you own:

```yaml
- name: Book Intelligence interface check
  run: node tools/bookintel-check.js
```

If your runner uses a Node version whose ABI matches the checked-in native
module, or you want to bypass the automatic re-exec, use the explicit Electron
runner instead:

```yaml
- name: Book Intelligence interface check (Electron ABI)
  run: |
    ELECTRON_RUN_AS_NODE=1 \
      ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
      tools/bookintel-check.js
```

On a Linux runner, replace the macOS binary path with
`./node_modules/electron/dist/electron` (the CLI already probes both paths for
the automatic re-exec). For machine-readable artifacts, redirect `--json` to a
file in a separate step; note that this step still fails on a non-zero exit
code unless you explicitly handle it.

While the Batch 4 swarm is still writing feature modules, expect this gate to
report `FAIL` for files that have not landed yet. That is the intended signal,
not a broken tool.

## What it does **not** guarantee

- **No behavioural testing.** The CLI checks that factories and functions
  exist, not that they work. It never instantiates a service, never enqueues a
  job and never calls a feature method. Unit tests (`test/*.test.js`) remain
  the behavioural gate.
- **No IPC registration proof.** It checks that `main/bookintel/ipc.js`
  exports `registerBookIntelIpc` and that channel strings in `contracts.js` are
  unique. It does not verify that every channel is actually handled, that
  preload exposes every method in the API-MAP bridge, or that handlers wrap
  results in `ok`/`fail`.
- **No renderer execution.** Panel files are inspected as text for a
  `registerPanel` call. It does not load Electron, render a panel, check the
  panel `id`/`order` values, verify CSS class prefixes, or run accessibility
  checks.
- **No schema evolution check beyond presence.** It verifies table and column
  names, not column types, constraints, indexes, defaults or data correctness.
  It uses a fresh in-memory database, so migrations applied to a real user
  database are out of scope.
- **No dependency or license audit.** The CLI uses the installed
  `better-sqlite3` only to create the in-memory database.
- **No source-of-truth validation of the contract itself.** Expected names are
  transcribed from `docs/bookintel/API-MAP.md` and `AGENT-CONTRACT.md`. If
  those documents change, the CLI's expectation tables must be updated too.
- **No filesystem writes to the repo.** The tool only reads files and creates
  an in-memory SQLite database; it never edits `package.json`, workflow files
  or application source.
