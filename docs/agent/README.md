# Agent layer: documentation index

Read in this order.

| Document | What it answers |
|---|---|
| [architecture-audit.md](architecture-audit.md) | what FlipBook is made of, and what the agent layer was allowed to touch |
| [mcp-setup.md](mcp-setup.md) | starting the server, transports, the envelope, error codes, destructive calls |
| [agent-prompt.md](agent-prompt.md) | what to put in the agent's instructions so it uses the tools properly |
| [tool-catalog.md](tool-catalog.md) | all 67 tools, 9 resources and every event type, generated from the live registry |
| [rest-openapi.md](rest-openapi.md) | the REST routes, SSE, batching, generated clients |
| [cli.md](cli.md) | every `flipbook` command, flag and exit code |
| [sdk.md](sdk.md) | the typed client, method by method, and the retry rules |
| [security.md](security.md) | capabilities, profiles, sessions, the filesystem sandbox, the audit trail |
| [integrations.md](integrations.md) | wiring into Claude Code, Codex, OpenCode, Cursor, or plain HTTP |
| [final-report.md](final-report.md) | what was built, what the tests prove, benchmarks, known limitations |

## The one idea

One registry, four doors. MCP, REST, the CLI and the SDK all call
`registry.invoke(name, args, { sessionId })`. Capability checks, session
narrowing, confirmation tokens, idempotency, the operation log, snapshots and
rollback live inside that one call, so no surface can be more powerful than
another and no behaviour can drift between them.

## The two-minute tour

```bash
# what can I do?
flipbook tools --capability library:read --limit 10

# find something by what is inside it, not by its filename
flipbook search 'tension AND NOT gargoyle' --limit 5

# read the page the hit came from
flipbook pdf text 1 --page 4

# change the library, then undo it
flipbook op create_folder --args '{"name":"Physics"}'
flipbook books move 1 --folder 1
flipbook ops list --limit 5
flipbook ops undo op_… --confirm <token>     # refuses first, with exit 6

# watch it happen
flipbook events --follow
```
