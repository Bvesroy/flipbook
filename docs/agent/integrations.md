# Wiring FlipBook into an agent host

Four hosts, four configuration files. In every case the agent gets the same 67
operations, because every host reaches the same gateway.

Read the token and URL from `~/.flipbook/mcp.json` (written by the app) rather
than hard-coding them:

```jsonc
{
  "mcpServers": { "flipbook": { "command": "node", "args": ["/ABS/PATH/flipbook/tools/flipbook-mcp-stdio.js"] } },
  "http": { "url": "http://127.0.0.1:7333/mcp", "token": "…" },
  "rest": { "url": "http://127.0.0.1:7333/v1", "openapi": "http://127.0.0.1:7333/v1/openapi.json" }
}
```

---

## Claude Code

```bash
claude mcp add flipbook -- node /ABS/PATH/flipbook/tools/flipbook-mcp-stdio.js
claude mcp list
```

Or, project-scoped, in `.mcp.json` at the repository root:

```json
{
  "mcpServers": {
    "flipbook": {
      "command": "node",
      "args": ["/ABS/PATH/flipbook/tools/flipbook-mcp-stdio.js"],
      "env": { "FLIPBOOK_MCP_MODE": "read-write" }
    }
  }
}
```

HTTP variant (the app must be running):

```json
{
  "mcpServers": {
    "flipbook": {
      "type": "http",
      "url": "http://127.0.0.1:7333/mcp",
      "headers": { "Authorization": "Bearer ${FLIPBOOK_TOKEN}" }
    }
  }
}
```

A working prompt: *"Use flipbook to find every book that mentions surface
recombination, read the page where it appears, then put the best three into a new
course called Surface Physics."*

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.flipbook]
command = "node"
args = ["/ABS/PATH/flipbook/tools/flipbook-mcp-stdio.js"]
env = { FLIPBOOK_MCP_MODE = "read-write" }
startup_timeout_sec = 30
```

Codex will surface the tool catalog at startup. Ask it to run
`flipbook://system/health` first if you want proof the library loaded.

## OpenCode

`opencode.json` (project) or `~/.config/opencode/opencode.json` (global):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "flipbook": {
      "type": "local",
      "command": ["node", "/ABS/PATH/flipbook/tools/flipbook-mcp-stdio.js"],
      "enabled": true,
      "environment": { "FLIPBOOK_MCP_MODE": "read-write" }
    }
  }
}
```

Remote form:

```json
{
  "mcp": {
    "flipbook": {
      "type": "remote",
      "url": "http://127.0.0.1:7333/mcp",
      "enabled": true,
      "headers": { "Authorization": "Bearer {env:FLIPBOOK_TOKEN}" }
    }
  }
}
```

## Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "flipbook": {
      "command": "node",
      "args": ["/ABS/PATH/flipbook/tools/flipbook-mcp-stdio.js"]
    }
  }
}
```

Cursor's agent mode can read resources directly: point it at
`flipbook://library/inventory` to start with the shape of the library instead of a
list of ids.

---

## Hosts without MCP

Anything that can make an HTTP request can drive FlipBook:

```bash
TOKEN=$(jq -r .http.token ~/.flipbook/mcp.json)

curl -s -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"query":"photonic crystal","limit":5}' \
  http://127.0.0.1:7333/v1/ops/query_library
```

For a typed client, generate one from the contract:

```bash
npx openapi-typescript http://127.0.0.1:7333/v1/openapi.json -o flipbook.d.ts
```

For a shell loop, use the CLI in `--json` mode and check exit codes rather than
parsing prose.

## A first session that proves the wiring

```text
1. resources/read flipbook://system/health        → is the library loaded?
2. resources/read flipbook://library/inventory    → what is in it?
3. tools/call query_library {"query": "…"}        → does search work?
4. tools/call get_pdf_metadata {"book_id": N}     → is there text to read?
5. tools/call extract_pdf_text {"book_id": N, "pages": [1]}
```

If step 3 returns nothing while step 2 shows books, call `get_index_status`:
`unindexed` greater than zero means the books exist but their text has not been
extracted yet. Start `index_library`, `wait_for_task`, and search again. That
distinction is why the index is a first-class object rather than an implicit
background job.
