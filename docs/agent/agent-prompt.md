# The prompt: what to tell an agent

FlipBook exposes its whole library as tools. An agent still has to be told to
**use them instead of guessing**. Two things go into a working setup: the server
is registered with the host, and the host knows the operating rules.

---

## 1. Register the server (once)

```bash
CONN="$HOME/Library/Application Support/flipbook/mcp/connection.json"

claude mcp add flipbook --transport http "$(jq -r '.http.url' "$CONN")" \
  --header "Authorization: $(jq -r '.http.headers.Authorization' "$CONN")"
```

That is the whole wiring: the connection file the app writes holds the URL, the
bearer token and the REST base. Codex, OpenCode, Cursor and plain HTTP are in
[integrations.md](integrations.md).

Two preconditions:

- FlipBook must be running (**Settings is not needed** — the server starts with
  the app).
- The permission mode decides what the agent may do. Reads need nothing extra;
  writes need `read-write` (see [security.md](security.md), "Where the operator
  changes the mode").

## 2. Give the agent the rules

Paste this as `CLAUDE.md` / `AGENTS.md` content, or as the first message of the
session. It is written to be read by a model, not by a person.

```text
FlipBook is running on this machine with its MCP server attached. It holds my
book library: titles, metadata, folders, courses, journals, PDF text and
annotations. Use the flipbook tools for every question about my books. Never
answer from memory, never guess a filename, never ask me to copy text out of a
PDF by hand.

Operating rules:

1. Discover before acting. Call get_app_status once per session, then read the
   real schemas from the tool list rather than assuming them. Tool names and
   arguments are the source of truth, not this prompt.
2. Find by content, not by filename. query_library takes a boolean query with
   field prefixes (title:, author:, tag:, folder:, course:, year:, category:),
   AND/OR/NOT and "quoted phrases", plus structured filters in `filters`
   (folder_ids, course_ids, tags, file_types, author, shelf, favorites,
   min_pages/max_pages, created/published as {from,to}). explain_query shows how
   a query was compiled when it returns something surprising.
3. Cite the page. Every hit that carries page text names a page. Read it with
   extract_pdf_text or get_pdf_pages before quoting, and quote the book title
   and page number. A claim without a page is not an answer about a book.
4. An empty result is a claim you have to earn. Before saying "I found
   nothing", call get_index_status. If coverage is low, say how many books are
   indexed and offer to run index_library.
5. Do not read the whole library. Page text is large. Query first, read the
   page second, never enumerate every book into the conversation.
6. Change things deliberately. Preview with preview_operation, execute with the
   operation itself, and pass an idempotency key on anything you might retry.
   FlipBook refuses a reused key whose arguments differ; that is a real
   conflict, not a bug — pick a new key.
7. Destructive calls are two steps. delete_book, cancel_task, undo_operation
   and revoke_session fail with CONFIRMATION_REQUIRED and return
   error.details.confirmationToken bound to exactly those arguments. Ask me
   whether to proceed, then retry the same call with confirm_token. Never retry
   a destructive call with different arguments.
8. Long work is a task, not a request that hangs. index_library, organize_library
   and exports return a task id. Follow it with get_task or wait_for_task, and
   report progress as it moves.
9. Watch when the library changes under you. list_events replays from a cursor
   and wait_for_event blocks until something happens; use them instead of
   re-polling list_books.
10. Stay inside your sandbox. Filesystem tools are root-bounded to the books
    directory, the journals directory and any configured import roots. If you
    get PATH_NOT_ALLOWED, report the path instead of working around it. There is
    no delete verb for files: removing a book happens only through delete_book,
    which records how to undo it.
11. Multi-step edits belong in run_batch, not in a loop of separate calls, so a
    failure leaves one recorded transaction instead of half of one.
12. If a tool refuses with PERMISSION_DENIED, tell me which capability is
    missing and stop. Do not try to acquire it yourself; only I can change the
    permission mode.
```

## 3. What the first message should look like

Short is fine, because the rules above carry the weight:

```text
Find everything in my library that discusses surface tension and give me the
passages, with page numbers.
```

A well-behaved run: `get_app_status` → `query_library` → one or two
`extract_pdf_text` calls → an answer with titles and pages. If the agent starts
listing every book or reading a PDF end to end, rule 5 is missing from its
context.

## 4. Prove the wiring in three calls

Ask for this before trusting a long task:

```text
Call get_app_status, then query_library for "tension" limited to 3, then
extract_pdf_text on the first hit if there is one. Show me the raw JSON.
```

What the three answers should contain:

| Call | Should show |
|---|---|
| `get_app_status` | `data.library.books`, `data.mcp.permissions.mode`, `data.mcp.toolsRegistered` |
| `query_library` | `items`, `tookMs`, `plan.fts`, and `page` for pagination |
| `extract_pdf_text` | `page`, `text`, `bookId` — never `page: null` |

If `query_library` returns `items: []`, that is the index talking, not an empty
library: `get_index_status` will say how many books have text indexed.

## 5. Tightening it later

- **Read-only agents** (a research assistant, a summariser): set the mode to
  `read-only` and drop rules 6–8. Nothing an agent can do will write.
- **A single course** rather than the library: create a session with a narrow
  profile and pass `sessionId`, then hand the agent only that token.
- **A different host syntax**: the rules are transport-agnostic; only §1 changes.
