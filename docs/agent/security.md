# Permissions, sessions and the safety model

The agent layer is built on the assumption that an agent is a capable but
untrusted client: it may be wrong, it may be compromised, and it must not be able
to destroy a library or reach outside it. Everything below is enforced in the main
process, before a handler runs.

## Capabilities

Six domains, read and write (plus one admin):

| Capability | What it reaches |
|---|---|
| `library:read` | listing, search, details, facets, file listing |
| `library:write` | folders, rename, organize, tags, batch, index, cancel a task |
| `library:import` | `import_book`, `import_file` |
| `library:move` | `move_book`, `move_file`, `create_directory` |
| `library:delete` | `delete_book`, `undo_operation` |
| `pdf:read` / `pdf:write` | page text, page records, search; annotations, bookmarks |
| `course:read` / `course:write` | Learn courses and their order |
| `journal:read` / `journal:write` | journals on disk |
| `discovery:search` / `discovery:download` | arXiv, Anna's Archive |
| `system:read` | status, storage, sync, database health, tasks, events, sessions |
| `system:export` | library export, exporting a book file |
| `system:admin` | rotating policy, revoking a session — **outside** `read-write` |

`system:admin` deliberately sits outside the `read-write` profile, so an agent
running with write access can never widen its own access or rotate the token.

## Profiles

| Mode | Grants |
|---|---|
| `read-only` (default) | every `*:read`, `discovery:search` |
| `read-write` | the above + write/import/move/delete for library, pdf, course, journal + `system:export` |
| `full` | everything, including `system:admin` |
| `custom` | exactly the listed grants |

A session narrows this; it never widens it. `effectiveProfile(sessionId)` is the
intersection of the global mode and the session's requested profile, so an agent
that asks for `full` while the app is in `read-only` receives `read-only`
(`create_session` reports both `requestedProfile` and `profile`).

### Where the operator changes the mode

There is **no Settings panel** for this, deliberately: the permission mode is a
security decision, and the only two ways to change it are both acts the agent
cannot perform for itself.

1. **From the app's developer console** (applies immediately, no restart):

   ```js
   await window.flipbook.mcp.setPermissions({ mode: 'read-write' })
   // -> { mode: 'read-write', granted: [...13 capabilities] }
   ```

   Open it with **View → Toggle Developer Tools**. The patch is persisted to
   `<userData>/mcp/config.json`.

2. **By writing the file** (applies on the next launch):

   ```bash
   mkdir -p "$HOME/Library/Application Support/flipbook/mcp"
   printf '{"permissions":{"mode":"read-write"}}\n' \
     > "$HOME/Library/Application Support/flipbook/mcp/config.json"
   ```

   Anything in the file is merged over the defaults, so a one-key patch is a
   valid file. A mode the app does not recognise is refused rather than applied:
   a live change to `"god"` answers `INVALID_ARGUMENT — Unknown permission mode
   “god”. Use read-only, read-write or full.`

Other keys in the same file: `transport.http.port`, `transport.http.enabled`,
`transport.stdio.enabled`, `roots.importRoots`, `limits.*`, `log.maxRows`.
Verify either route with `flipbook doctor` — it prints the effective mode.

## Destructive operations

`delete_book`, `revoke_session`, `undo_operation`, `rollback_operation`,
`cancel_task` refuse to run without a confirmation token:

```jsonc
{"ok":false,"error":{"code":"CONFIRMATION_REQUIRED",
  "details":{"confirmationToken":"…","expiresAt":"…",
             "instruction":"Re-run … with the identical arguments plus \"confirm_token\": …"}}}
```

- HMAC-SHA256 over tool + canonical arguments, keyed by a secret at
  `<userData>/mcp/confirm.secret` (mode 0600)
- single-use, TTL'd, persisted in `<userData>/mcp/confirmations.json` so a CLI can
  confirm in a second process and a restart does not orphan a pending token
- a mismatched argument set is refused, not silently accepted

## Filesystem sandbox

`main/agent/fs-service.js` is the only way an agent touches paths.

- every path is resolved with `fs.realpath` and must sit inside an allowed root:
  the books directory, the journals directory, and anything listed in
  `roots.importRoots` / `roots.exportRoots`
- `..` segments and symlinks that point outside a root are refused
  (`PATH_NOT_ALLOWED`), including a symlink *inside* a root that targets a file
  outside it
- reading a binary container (PDF, epub, cbz, djvu) as text is refused; those have
  dedicated tools
- hashing is cached on `(path, size, mtime)` in `agent_file_hashes`
- **there is no delete verb.** Deletion exists only as `delete_book`, which
  records an inverse and shows up in the audit log

## Rate limits and budgets

- per-session `maxOpsPerMinute` (default 600), plus `maxConcurrentTasks` and
  `maxRowsPerQuery`
- `read_text_file` and page extraction take a byte/page budget
- batches are capped (500 steps)
- `wait_for_*` has a timeout and returns `TIMEOUT` rather than hanging

## Audit

Every invocation — successful or not, on every door — writes an operation record:
tool, capability, sanitized arguments, session and client, status, duration,
before/after snapshot, and an inverse description when the operation is
reversible. `get_operation_logs` / `GET /v1/operations` read it; `undo_operation`
replays an inverse. Secrets are stripped from logged arguments
(`stripConfirmToken`, secret-shaped value filter).

## What an agent cannot do

- run a shell, spawn a process, or execute arbitrary code
- read or write outside the declared roots
- delete a file directly, or delete anything without a token
- escalate its own permissions, or mint a token for another session
- open a second database writer: the gateway shares the app's connection
- write to the library outside the operation engine, so no mutation escapes the
  audit log or the transaction boundary
