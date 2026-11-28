# `flipbook` CLI reference

One binary, two runtimes:

- **remote** (default): plain `node`, talks HTTP to a running app. No native
  dependencies, so it works from any shell, script or container that can reach
  `127.0.0.1:7333`.
- **local** (`--local`, or `FLIPBOOK_CLI_LOCAL=1`): re-executes itself as
  `ELECTRON_RUN_AS_NODE=1 …/Electron`, which loads `better-sqlite3` from the app
  and runs the same gateway headlessly against `--user-data`.

```
flipbook [--json] [global flags] <command> [args] [flags]
```

## Global flags

| Flag | Meaning |
|---|---|
| `--json` | machine output: one JSON document, the same envelope as MCP |
| `--url <url>` | REST base; default from `connection.json` |
| `--token <token>` | bearer token, or a session token |
| `--user-data <dir>` | data directory (implies local discovery) |
| `--local` | run headlessly against a local library |
| `--mode <profile>` | permission ceiling for a local run (`read-only`, `read-write`, `full`) |
| `--confirm <token>` | the token a destructive call refused with |
| `--quiet`, `--verbose`, `--no-color`, `-h`, `-V` | presentation |

Unknown flags are rejected with exit code `2`. A flag that is silently ignored is
worse than a refusal, because the caller believes it asked for something.

## Exit codes

| Code | Name | Meaning |
|---|---|---|
| 0 | `OK` | the operation succeeded |
| 1 | `INTERNAL` | unexpected failure (see stderr) |
| 2 | `INVALID_ARGUMENT` | bad usage, unknown command, unknown flag, unparsable `--args` |
| 3 | `NOT_FOUND` | no such book, folder, task, event, operation or tool |
| 4 | `PERMISSION_DENIED` / `PATH_NOT_ALLOWED` / `UNAUTHORIZED` | refused by policy |
| 5 | `CONFLICT` | stale revision, reused idempotency key, resource busy |
| 6 | `CONFIRMATION_REQUIRED` / `_INVALID` | destructive call without a valid token |
| 7 | `UNAVAILABLE` | transport down, or an optional service not started |
| 8 | `TIMEOUT` | the call exceeded its budget |
| 9 | `LIMIT_EXCEEDED` | batch or read budget exceeded |

## Commands

### Inspect

```bash
flipbook status                       # app, permissions, library totals, index
flipbook doctor                       # config, token, transport, roots, index
flipbook tools [pattern] [--capability C] [--limit N] [--offset N]
flipbook resources
flipbook help <tool>                  # schema, capability, annotations for one op
```

### Search

```bash
flipbook search "tension AND surface" --limit 20
flipbook search "author:vasari year:>2019" --sources library,journals
flipbook explain "NOT gargoyle AND (surface OR interface)"
flipbook facets
```

`explain` prints the boolean tree, the FTS5 expression SQLite receives, and the
excluded clauses — the query engine is inspectable, not a black box.

### Library

```bash
flipbook books list [--folder ID] [--limit N] [--offset N] [--sort title]
flipbook books get <id>
flipbook books import <path>          # alias: flipbook import <path>
flipbook books rename <id> --title "New title"
flipbook books move <id> --folder <folderId>   # use 0 for no folder
flipbook books delete <id>            # two-step: refuses, prints a token
flipbook folders                      # folder tree with book counts
flipbook tags                         # tags with counts
```

### Courses and journals

```bash
flipbook courses list
flipbook courses get <id>
flipbook journals list
flipbook journals search "grain boundary"
```

### Documents

```bash
flipbook pdf info <bookId>
flipbook pdf pages <bookId> --from 1 --to 5
flipbook pdf text <bookId> --page 3
flipbook pdf text <bookId> --from 1 --to 5
flipbook pdf search <bookId> "surface tension"
flipbook annotate <bookId> --page 3 --text "surface" --note "thesis" --color yellow
```

### Work

```bash
flipbook index [--limit 100]         # start an index task, print its id
flipbook tasks list [--status running]
flipbook tasks get <taskId>
flipbook tasks wait <taskId> [--timeout 120]
flipbook tasks cancel <taskId>
```

### Events

```bash
flipbook events                      # history from seq 0
flipbook events --since 42 --types 'file.import.*'
flipbook events --follow             # live SSE, one line per event
```

### Operations

```bash
flipbook ops list [--limit 20] [--tool move_book] [--status failed]
flipbook ops get <operationId>
flipbook ops undo <operationId>      # needs --confirm <token> (exit 6 first)
flipbook batch --args-file steps.json
flipbook op <tool> --args '{"book_id":1}'
```

`op` is the escape hatch that proves the CLI has no private powers: any tool in
the catalog is reachable by name, and nothing else is.

### Research papers

```bash
flipbook papers search "photonic band gap" --limit 10
flipbook papers get <paperId>
```

### Sessions

```bash
flipbook sessions list
flipbook sessions create --agent my-agent --profile read-only [--label nightly]
flipbook sessions revoke <sessionId>
```

## Destructive two-step

```bash
$ flipbook books delete 42
CONFIRMATION_REQUIRED  delete_book is destructive and needs explicit confirmation.
$ echo $?           # 6
$ flipbook books delete 42 --confirm <token>
deleted book 42
```

`--json` prints the token in `error.details.confirmationToken`, so a script can
do the whole dance without parsing prose.
