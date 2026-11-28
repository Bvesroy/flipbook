# Tool and resource catalog

Generated from the live registry: **67 tools, 9 resources**. Every one is available on MCP, REST (`POST /v1/ops/<name>`), the CLI (`flipbook op <name>`) and the SDK (`client.call(<name>, args)`), with the same permission check and the same audit record.

`D` destructive — needs a `confirm_token`. `R` read-only. `I` idempotent.

## library

Library documents: paging, metadata search, import, folders, rename, move, delete.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `list_books` | `library:read` | R I | Page through the library or one folder |
| `search_books` | `library:read` | R I | Full-text search over titles, authors, descriptions, tags, categories and indexed page text |
| `get_book_details` | `library:read` | R I | Everything Flipbook knows about one book: metadata, folder and category membership, tags, bookmarks, notes, reading progress and file state. |
| `import_book` | `library:import` | — | Import a PDF from an approved directory into the Flipbook library |
| `create_folder` | `library:write` | — | Create a library collection folder, optionally inside another folder. |
| `move_book` | `library:move` | — | Move a book into a folder, or out of every folder when folder_id is null. |
| `rename_book` | `library:write` | — | Change a book’s title (and optionally author) in the library record |
| `delete_book` | `library:delete` | D | Remove a book from the library |
| `organize_library` | `library:write` | — | Group books into collections by a field (author, year, format, tag, folder) |

## query

The query engine: boolean/field/date/type filters over metadata and indexed page text.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `query_library` | `library:read` | R I | One search over documents, journal pages and the research catalogue |
| `list_query_facets` | `library:read` | R I | Every value an agent can filter on — folders with counts, tags, courses, formats, shelves and publication years — so a follow-up query never has to guess an id. |
| `explain_query` | `library:read` | R I | Parse a query string without running it: shows the boolean tree, the FTS5 expression SQLite will receive, the clauses that will be excluded, and which verifiable field filters were recognised |
| `search_page_text` | `pdf:read` | R I | Search only the indexed page text of every document and return the page and snippet for each match |

## courses

Learn courses and their reading order.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `list_courses` | `course:read` | R I | Every Learn course with its book count and completion |
| `create_course` | `course:write` | — | Create a Learn course, optionally inside a category and seeded with an ordered list of books. |
| `update_course` | `course:write` | — | Change a course’s title, description, category, icon or colour; or mark one book complete/incomplete inside it. |
| `add_course_book` | `course:write` | — | Append library books to a course in order |
| `reorder_course_books` | `course:write` | — | Set the exact reading order of a course |

## pdf

Page-level access to a document: text by page, phrase search, annotations, bookmarks.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `open_pdf` | `pdf:read` | R I | Open a book’s text layer and return a session descriptor: page count, whether native text is available, page classification and a first-page preview |
| `get_pdf_metadata` | `pdf:read` | R I | Page count, page classification (native text vs scanned), file size and location, plus the library record. |
| `extract_pdf_text` | `pdf:read` | R I | Return the text of specific pages (or a page range) |
| `search_pdf` | `pdf:read` | R I | Find a phrase inside one book and return every matching page with surrounding context and rectangles. |
| `get_pdf_pages` | `pdf:read` | R I | Page records for a book: page number, classification, extractable text and word geometry |
| `add_annotation` | `pdf:write` | — | Add a highlight, underline, note, sticky note or shape to a page |
| `create_bookmark` | `pdf:write` | — | Bookmark a page in a book |

## journals

Journal documents on disk: create, write a page, search their text.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `list_journals` | `journal:read` | R I | Every journal on disk with its page count, last edited time and a short preview of page one. |
| `create_journal` | `journal:write` | — | Create a journal document with blank pages, a paper style and an optional title page. |
| `update_journal` | `journal:write` | — | Rename a journal, set its reading position, add bookmarks, or write text onto a page |
| `search_journals` | `journal:read` | R I | Search the text of one journal or of every journal on disk, returning page and excerpt for each hit. |

## discovery

arXiv and Anna's Archive: search, download, import.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `search_papers` | `discovery:search` | R I | Search arXiv (and, when configured, Anna’s Archive) for papers |
| `get_paper_details` | `discovery:search` | R I | Full record for one paper, by arXiv id, DOI or a known library book id |
| `download_paper` | `discovery:download` | R | Queue an open-access PDF for download |
| `import_paper` | `discovery:download` | R | Import a paper as a library book |

## system

Health, storage, sync, export and the audit log.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `get_app_status` | `system:read` | R I | Version, platform, uptime, permissions in force, which optional services started, and library totals |
| `get_database_status` | `system:read` | R I | SQLite health for the library: file size, journal mode, integrity check, row counts per table and search-index coverage |
| `get_sync_status` | `system:read` | R I | Cloud account and sync state, plus offline-copy coverage for books that stream from a link. |
| `get_storage_usage` | `system:read` | R I | Disk used by the library, caches, journals and offline copies, plus free space on the volume. |
| `export_library` | `system:export` | R | Write a complete, machine-readable snapshot of the library (books, folders, tags, categories, bookmarks, notes, reading history) to a JSON file inside the app’s export directory. |
| `get_operation_logs` | `system:read` | R I | The audit trail of every MCP call: what ran, with which arguments, whether it succeeded, and whether it can be rolled back. |

## tasks

Long work as a task: progress, cancellation, index coverage.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `list_tasks` | `system:read` | R I | Every background task this process knows about, newest first, with status, progress percentage, the current step and any error. |
| `get_task` | `system:read` | R I | One task: status, progress, current step, result, error and its step log. |
| `cancel_task` | `library:write` | D | Ask a running or queued task to stop |
| `wait_for_task` | `system:read` | R I | Block until a task reaches a terminal state (or the timeout expires) and return its final record |
| `index_library` | `library:write` | — | Rebuild the search index for books that are pending or were never indexed: metadata rows and extracted page text |
| `get_index_status` | `system:read` | R I | How much of the library is actually searchable: books total, indexed, pending and failed, plus the page-text row count |

## events

The live event stream, replayable by sequence.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `list_events` | `system:read` | R I | Events emitted by the app, oldest first, from a sequence number |
| `wait_for_event` | `system:read` | R I | Block until an event of the given type arrives (or the timeout expires) and return it |
| `get_event_stream_info` | `system:read` | R I | Event catalog, current sequence number, retention depth, live subscriber count and the reconnection rule. |

## sessions

Agent workspaces with their own ceiling and audit trail.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `create_session` | `system:read` | R | Open a named workspace with its own permission ceiling, rate limit and audit trail |
| `get_session` | `system:read` | R I | One session: profile, limits, counters, revision and whether it is revoked. |
| `list_sessions` | `system:read` | R I | Every agent session, with counts and the global permission mode they are measured against. |
| `update_session` | `system:read` | R | Change a session label, profile or limits |
| `revoke_session` | `system:admin` | D R | Disable a session permanently |

## files

The sandboxed filesystem: roots, listing, hashing, import/export. No delete verb.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `list_allowed_roots` | `system:read` | R I | The exact directories an agent may read from and write to, and whether each is writable |
| `list_files` | `library:read` | R I | List one allowed directory, optionally one or two levels deep |
| `stat_file` | `library:read` | R I | Size, timestamps, extension, whether it is a readable text format and whether it can be imported as a book. |
| `hash_file` | `library:read` | R I | SHA-256 of a file with a size/mtime cache |
| `read_text_file` | `library:read` | R I | Read a text file (txt, md, json, csv, yaml, source code…) up to a byte budget |
| `import_file` | `library:import` | — | Copy a PDF (or epub, cbz, djvu) from an allowed directory into the Flipbook library and index its metadata |
| `export_book_file` | `system:export` | R | Copy one book’s file out of the library into an allowed export directory |
| `create_directory` | `library:move` | — | Create a directory inside an allowed root |
| `move_file` | `library:move` | — | Move a file between two allowed locations |
| `find_duplicates` | `library:read` | R I | Group library books by content hash and report every group with more than one member |

## operations

Dry-run, batch, inspect and undo.

| Tool | Capability | Flags | What it does |
|---|---|---|---|
| `preview_operation` | `library:read` | R I | Dry-run any operation by name: returns what it would change and changes nothing |
| `run_batch` | `library:write` | — | Run up to 500 operations in order from one call |
| `get_operation` | `system:read` | R I | One audit record: arguments, status, before/after snapshot, duration, and the inverse that undo_operation would replay. |
| `undo_operation` | `library:delete` | D | Undo a reversible operation by replaying the inverse it recorded when it ran: a rename, a move, an import, an added course book, an annotation write, or a created folder or course. |

## Resources

| URI | What it returns |
|---|---|
| `flipbook://library/inventory` | Counts, shelf sizes and the most recent books. |
| `flipbook://library/folders` | Every collection folder with its parent and book count. |
| `flipbook://learn/courses` | Every course with its ordered books and completion. |
| `flipbook://reading/progress` | Books currently in progress, their resume points and recent reading history. |
| `flipbook://journals/entries` | Every journal with page count and last edit time. |
| `flipbook://discovery/indexes` | Saved searches, search history and cached research catalogue counts. |
| `flipbook://app/configuration` | The MCP configuration in force: transport, permissions, roots and limits |
| `flipbook://system/health` | Process memory, database integrity, service availability and the operation-log summary. |
| `flipbook://pdf/{bookId}/metadata` | Metadata and text availability for one book, by id. |

`flipbook://pdf/{bookId}/metadata` is a template: substitute a book id.

## Events

Filter by exact type or by prefix (`file.import.*`). Every event carries `seq`, `type`, `at`, `payload`, and `taskId`/`sessionId` when it has one. Replay from a cursor with `list_events {since}` or `GET /v1/events?since=`; the SSE stream also honours `Last-Event-ID`.

**file** — `file.import.started`, `file.import.completed`, `file.import.failed`, `file.moved`

**library** — `library.organized`, `library.exported`, `library.import.completed`

**pdf** — `pdf.indexing.started`, `pdf.indexing.completed`, `pdf.indexing.failed`

**course** — `course.created`, `course.updated`, `course.deleted`

**journal** — `journal.created`, `journal.updated`, `journal.deleted`

**discovery** — `discovery.search.completed`, `download.started`, `download.completed`, `download.failed`

**operation** — `operation.completed`, `operation.failed`, `operation.previewed`, `operation.batch.completed`, `operation.batch.failed`

**task** — `task.created`, `task.started`, `task.progress`, `task.succeeded`, `task.failed`, `task.cancelled`

**query** — `query.completed`

**session** — `agent.session.created`, `agent.session.updated`, `agent.session.revoked`

**sync** — `sync.started`, `sync.completed`, `sync.failed`

**filesystem** — `filesystem.mkdir`, `filesystem.moved`

`get_event_stream_info` returns this catalog, the current sequence number, retention depth and the reconnection rule at runtime.
