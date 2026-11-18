# Quelle integration

Publication metadata resolution for Flipbook, powered by [Quelle](https://github.com/vcoeur/quelle)
(MIT). A reader pastes a DOI, an arXiv id, an ISBN, a title, an article link or
points at a local PDF; Flipbook resolves it against open bibliographic sources,
shows what was found and which source found it, stores the record beside the
library row, keeps an open-access PDF when one exists, and exports a citation.

---

## 1. Why a subprocess

Quelle is a Python CLI, Flipbook is an Electron app. Three ways to bridge that,
and only one was acceptable:

| Approach | Why not |
| --- | --- |
| Reimplement the sources in JS | Six providers, each with its own merge rules and rate limits. Two implementations of the same merge drift, and the drift shows up as wrong metadata. |
| A long-lived Python server | A second process to supervise, restart and version; more state to corrupt; a port on the machine. |
| **Spawn the CLI per request** | No daemon, no port, no shared state, and Quelle stays the single implementation of its own merge. Cost: process startup, which is tens of milliseconds. |

One request = one `spawn` = one JSON document on stdout. Cancelling kills the
process group, so an in-flight HTTP request in the CLI dies with it.

Every invocation is `spawn(command, [...args])` — never a shell. The query is
appended after a `--` separator, so it can only ever be a positional argument,
and a query that begins with `-` is rejected before it is sent (it would be
parsed as a flag). `test/quelle.test.js` asserts both by attempting a
`$(command substitution)` title and checking that nothing executed.

---

## 2. Where the CLI comes from

`main/quelle/runtime.js` resolves a runtime in this order, stopping at the first
candidate whose `quelle --version` succeeds and prints a version:

1. `settings.executablePath` — an absolute path the reader set.
2. `settings.pythonPath` — an interpreter, run as `python -m quelle`.
3. `$FLIPBOOK_QUELLE` / `$QUELLE_PYTHON` — environment overrides for development.
4. **App-managed venv**: `<userData>/quelle-runtime/.venv/bin/quelle`, created on
   demand by `service.setup()` with `uv venv` when `uv` exists, otherwise
   `python3 -m venv` + `pip`, installing the pinned `quelle==0.10.0`.
5. **Bundled runtime**: `<resourcesPath>/quelle/bin/quelle` — used when a build
   ships one (see §9).
6. Normal user installs: `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`,
   `~/.local/share/uv/tools/quelle/bin`.
7. Interpreters at `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`
   (`python3.12`, `python3`), accepted only if `-m quelle --version` works.

Nothing is installed into a system interpreter, no `--user` site-packages are
touched, and removing the managed runtime is `rm -rf` of one directory. The
detection result is memoised for 20 s and invalidated when the executable
setting changes.

The subprocess environment is rebuilt rather than inherited: `PATH`, `HOME`,
`TMPDIR`, locale and the `XDG_*` variables, plus `QUELLE_CONTACT_EMAIL`,
`QUELLE_HTTP_TIMEOUT` and the optional directory relocations. An Electron app
launched from Finder gets a minimal environment, and passing the caller's
through would make behaviour depend on how the app was started.

---

## 3. Query classification

`main/quelle/contracts.js#classifyQuery` decides what the reader typed before
any process is spawned. It returns `{ok: true, type, value, canonical}` or
`{ok: false, code, message}`.

| Input shape | Type | Notes |
| --- | --- | --- |
| `10.1109/83.902291` | `doi` | `doi:` prefix and `doi.org`/`dx.doi.org` URLs are unwrapped |
| `1706.03762`, `arXiv:1706.03762v3`, `arxiv.org/abs/...` | `arxiv` | Version suffixes are preserved: verifying a version is a different claim from verifying the latest |
| `978-2-07-040713-2`, `0-306-40615-2` | `isbn13` / `isbn10` | Check digit is validated locally; a wrong one is refused with the reason |
| `…/paper.pdf`, `~/Downloads/scan.pdf` | `pdf` | Quelle extracts from the file directly |
| `https://example.org/article` | `url` | Publisher landing pages |
| anything else | `title` | Freetext, including an optional trailing `, Author` |

Rejected before spawn: empty, longer than 2048 bytes, control characters, a
leading `-`, and 10/13-digit strings whose check digit fails.

---

## 4. Exit codes

Quelle documents its own; Flipbook maps them onto codes the UI turns into a
sentence, and keeps `exitCode` for the log.

| Exit | App code | What the reader sees |
| --- | --- | --- |
| 0 | — | parsed JSON |
| 1 | `not-found` | "No open source has a record for that." |
| 2 | `network` | "The metadata sources could not be reached." |
| 3 | `cache` | "Quelle's local cache could not be read." |
| 4 | `config` | "Quelle's configuration is invalid." |
| 64 | `usage` | "Quelle rejected the request as malformed." |
| — | `timeout` | killed after 20 s (120 s when a PDF is downloading) |
| — | `cancelled` | the reader cancelled |
| — | `parse` | stdout was not JSON |
| — | `missing` | no usable runtime |
| — | `output-too-large` | stdout exceeded the 8 MB cap |

---

## 5. Metadata schema

### 5.1 `publication_meta` (SQLite, one row per book)

Created in `main/store.js`. `book_id` is the primary key and a foreign key to
`books(id)` with `ON DELETE CASCADE`, so removing a book removes its record.

| Column | Type | Meaning |
| --- | --- | --- |
| `book_id` | INTEGER PK | the library row this describes |
| `source` | TEXT | always `quelle` today |
| `kind` | TEXT | `article`, `preprint`, `book`, `book-chapter`, `web`, `media`, or NULL if Quelle named something else |
| `doi`, `arxiv_id`, `isbn_10`, `isbn_13`, `openalex_id`, `semantic_scholar_id` | TEXT | identifiers, normalised; a DOI that is not `10.<registrant>/…` is dropped rather than stored |
| `venue`, `publisher`, `edition` | TEXT | |
| `year` | INTEGER | 1–2200, else NULL |
| `page_count` | INTEGER | metadata's claim — **never** written to `books.page_count` |
| `abstract` | TEXT | bounded to 20 000 characters |
| `subjects`, `topics` | JSON array | the sources' own labels |
| `citation_count` | INTEGER | |
| `is_open_access` | INTEGER (0/1) | tri-state is kept: NULL means the sources did not say |
| `pdf_url`, `source_url`, `local_pdf_path` | TEXT | |
| `journal_volume`, `journal_issue`, `page_range` | TEXT | |
| `chain` | JSON array | Quelle's `resolved_from_chain`, source names only |
| `citekey`, `citation_key` | TEXT | Quelle's CiteKey (e.g. `ChanVese2001`) |
| `csl` | JSON | the stored CSL-JSON item, when one was fetched |
| `field_status` | JSON object | see §5.2 |
| `provenance` | JSON object | see §5.3 |
| `conflicts` | JSON array | see §5.4 |
| `query_type`, `query_value` | TEXT | what was asked |
| `retrieved_at`, `resolved_at` | TEXT (ISO) | |
| `stale` | INTEGER | the record came from the app cache after a network failure |

Indexed on `doi`, `isbn_13`, `arxiv_id`, `citekey` — that index is what makes
"resolve this, and tell me if I already own it" a lookup rather than a scan.

### 5.2 `field_status`: three states, never two

Every record carries a map of field → `present` | `unavailable` | `unchecked`.

- **present** — the sources supplied a value.
- **unavailable** — this kind of record is expected to carry the field and the
  sources answered without it. That is evidence.
- **unchecked** — nothing asked for this field (an ISBN on an article, a
  citation count on a web page). That is a gap, not evidence.

The UI has separate labels for the two absences ("Not provided by the sources"
vs "Not checked for this record type"), and the AI prompt tells the classifier
that a null field means the sources did not publish it — not that it should be
guessed. When a source states `is_open_access: false`, `pdf_url` is recorded as
`unavailable`: a considered "no" is not the same as "nobody looked".

### 5.3 Provenance is source-level, because that is all Quelle exposes

Quelle reports which sources contributed (`resolved_from_chain`) but not which
source supplied which field. `provenance` therefore says exactly that:

```json
{
  "attribution": "source-level",
  "sources": ["openalex"],
  "note": "Resolved from openalex."
}
```

Per-field attribution would have to be invented, so it is not offered.

### 5.4 Conflicts are reported, never silently merged

Before a record is attached to an existing book, `detectConflicts` compares
title, author, year, publisher and venue using folded token overlap (accents,
punctuation and case are not disagreements). Each conflict is stored as
`{field, label, existing, incoming, resolution: "unresolved"}` and shown to the
reader. The app never quietly prefers one side.

### 5.5 Merge policy

`bookPatch(record, {existing, mode})` is the only code that writes metadata into
`books`:

- writes `title`, `author`, `published_at`, `publisher`, `description`;
- `mode: 'fill'` (default) never overwrites a value the library already has — a
  curated title outranks an automated match;
- `mode: 'overwrite'` replaces them, but a field the sources could not supply
  still leaves the stored value alone;
- `page_count` is never taken from metadata: the PDF knows its own length, and a
  stale count is a wrong progress bar.

Everything scholarly (venue, citation count, subjects, identifiers) stays in
`publication_meta` instead of being forced into columns with a different
meaning. `paper_meta` (arXiv) and `publication_meta` (Quelle) are separate tables
that both describe the same `books` row.

### 5.6 Caching

Two caches, deliberately separate:

- **Flipbook's** — the `research_cache` table, key `quelle:v1:<type>:<canonical>`
  (`:csl` suffix for citation items), default TTL 2 days, cleared per query with
  `force`. A cached record answers a `network`/`timeout` failure and is flagged
  `stale`; a cached record never answers a definitive `not-found`, or a withdrawn
  DOI would resolve forever.
- **Quelle's own** — its SQLite cache in its data directory, untouched by
  Flipbook's backup, migration and pruning.

---

## 6. Open-access PDFs

Quelle performs the access checks (arXiv direct, the OA location a source
published, then Unpaywall); Flipbook asks and passes the answer through. For an
in-copyright work the answer is "no copy", which the UI states plainly. There is
no attempt to obtain a copy Quelle did not offer.

`describePdfAvailability` renders four outcomes: `available` (a file or a URL),
`unavailable` (the sources were asked and there is no open copy), `unchecked`
(no record yet), and the negative reason for each. Downloads go to
`<userData>/Research/Quelle` by default (configurable), are validated as complete
PDFs, and are checked against free disk space before being adopted. Adoption
copies the bytes into the library and sets `offline_copy_path`: the book keeps
its id, reading position, bookmarks, tags and categories.

---

## 7. Citations

| Format | Produced by | Notes |
| --- | --- | --- |
| BibTeX | `main/quelle/bibtex.js` | Quelle does not emit BibTeX. Title brace-protected, LaTeX specials escaped, key from Quelle's CiteKey, never empty |
| CSL-JSON | Quelle (`--csl`) | stored when fetched; a locally rendered item is labelled `source: 'local'` and carries the error that forced the fallback |
| CiteKey | Quelle (`x_vcoeur.citekey`) | the taken set is sent with every resolve so a second reference is not minted with the same key |
| DOI / ISBN | stored fields | copied verbatim, never composed |

---

## 8. AI organization

`main/doc-extractor.js#publicationFacts` adds a compact `publication` object to
each document in `documents.json`: kind, year, venue, publisher, identifiers, the
sources' subject labels, citation count, `field_status` and the abstract
truncated to 1200 characters. `main/agent-runner.js` tells the agent that this is
high-quality evidence, that null fields are unanswered rather than guessable,
that identifiers are not tags, and that the sources' subject labels may inform
the hierarchy but the hierarchy still comes from this library's content. The
built-in classifier adds the same facts to the text it matches against, so a book
with no extractable text still classifies on its venue and abstract.

No classification is hardcoded anywhere: the taxonomy is still derived per run.

---

## 9. Packaging and redistribution

**Licences.** Quelle is MIT (see the upstream repository; the licence file is
reproduced by the packaging step when a runtime is bundled). Its install
dependencies are `environs`, `httpx`, `platformdirs`, `rich`, `typer` — all
MIT/BSD/Apache-2.0, all redistributable in a bundle provided their notices travel
with them. No GPL/AGPL dependency is installed by default.

**Three distribution shapes:**

1. **No runtime bundled** (default). The app discovers a user install or creates
   an isolated venv under Application Support with `uv`/`pip` on demand. The app
   itself redistributes nothing but its own code.
2. **Runtime bundled.** Add an `extraResources` entry and the app works with no
   network on first run:

   ```json
   "extraResources": [
     { "from": "vendor/quelle", "to": "quelle", "filter": ["bin/**", "lib/**", "LICENSE*"] }
   ]
   ```

   `vendor/quelle` is a relocatable venv or PyInstaller bundle created at build
   time. Include `LICENSE` from Quelle and the licences of its dependencies, and
   note the pinned version in the release notes — an unpinned bundle means the
   app's normalisation is validated against whatever upstream shipped that day.
3. **Reader-supplied.** `settings.executablePath` points at any `quelle` binary.

**Obligations in every shape:** the MIT notice must accompany any redistribution
of Quelle itself (not of the app that merely calls it), and the polite-pool
contact address should be set by the reader so Crossref/OpenAlex traffic stays
inside their published terms. Flipbook never bundles a contact address.

**What the app does not do:** it does not download in-copyright copies, does not
proxy Quelle's requests through the reader's credentials, and does not ship a
scraper of its own — every source is Quelle's.

---

## 10. Settings

Stored in `library_state['quelle.settings']`, so backups carry them and a second
window sees them without a restart.

| Key | Default | Meaning |
| --- | --- | --- |
| `executablePath` | `null` | absolute path to a `quelle` binary |
| `pythonPath` | `null` | absolute path to a Python with `quelle` importable |
| `contactEmail` | `null` | polite-pool User-Agent address; nothing is sent to it |
| `httpTimeout` | `null` | seconds per HTTP request (5–120), passed as `QUELLE_HTTP_TIMEOUT` |
| `configDir`, `dataDir`, `cacheDir` | `null` | relocate Quelle's own directories |
| `cacheTtlMs` | 2 days | Flipbook's resolution cache |
| `autoDownloadPdf` | `false` | fetch the OA PDF when saving a resolved record |
| `feedAiOrganization` | `true` | expose `publication` facts to the organiser |

---

## 11. IPC surface

`main/quelle/ipc.js` registers every handler through one `guard()` wrapper, which
turns a thrown `QuelleError` into `{ok: false, error, code, exitCode}`. The
renderer's preload exposes them as `window.flipbook.publications`.

| Channel | Purpose |
| --- | --- |
| `quelle:status` | runtime probe, settings, attempts, resolved-book count |
| `quelle:setup` | create/repair the managed venv, reporting each step |
| `quelle:settings` | validate and persist a patch, then re-probe |
| `quelle:chooseDownloadDir` | native directory picker |
| `quelle:schema`, `quelle:cache` | Quelle's own contract and cache listing |
| `quelle:resolve` | classify → resolve → normalise, returns `{record, token, stale, cached}` |
| `quelle:search` | ranked candidates for a title |
| `quelle:findPdf` | resolve *with* the OA copy |
| `quelle:cancelAll`, `quelle:cancelDownload` | abort in-flight work |
| `quelle:bookState` | what is stored for a book, plus availability and conflicts |
| `quelle:enrich` | resolve and attach (fill-only unless `mode: 'overwrite'`) |
| `quelle:save` | add a resolved record to the library, deduplicated by identifiers |
| `quelle:download` | find-and-keep a PDF for a book already in the library |
| `quelle:attachPdf` | adopt a file this session already downloaded |
| `quelle:citation` | BibTeX or CSL-JSON, labelled by origin |
| `quelle:openExternal` | https + public host only |

**Tokens, not metadata round-trips.** Resolving returns a `token` naming a record
the main process holds (30 min TTL, 50 entries). Follow-up actions pass the
token, so the renderer can never edit a metadata field and have it stored as if
Quelle had said it. The renderer never builds a command line.

---

## 12. Tests

### 12.1 Logic and subprocess (`test/quelle.test.js`, 35 tests, part of `npm test`)

The subprocess layer is exercised against a fake `quelle` executable that answers
with payloads captured from Quelle 0.10.0 in `test/fixtures/quelle/`, so nothing
hits the network:

- classification and ISBN check digits, including the leading-dash refusal;
- normalisation of a real DOI and ISBN payload, hostile/bounded input, CSL items;
- conflict detection, fill-vs-overwrite merge, `page_count` never taken;
- BibTeX output and key minting;
- shell-free invocation with an injection attempt, exit-code mapping, timeout,
  abort, and the `--taken` set reaching the CLI;
- service-level caching, stale-vs-not-found, dedupe on save, enrich, citation
  fallback labelling, `cancelAll`;
- external-link restrictions and the pinned version.

### 12.2 Renderer (`test/quelle-ui.test.js`, `npm run test:publication`)

A missing bridge method, a router that never paints the view, or a field that
renders "not checked" as "not provided" are invisible to source-level tests, so
this boots the real renderer with the real IPC surface against a fake CLI and an
isolated library:

- the preload bridge exposes all fifteen methods, and the sidebar entry exists;
- the pane is painted by the router and names the runtime it actually found;
- a `quelle:progress` message from main reaches the progress line;
- a resolved DOI renders title, authors, venue, source chain and CiteKey, and an
  article's absent ISBN reads "Not checked", not "Not provided";
- a record with no accessible copy offers citation export, not a phantom "Add";
- citation export produces BibTeX with the DOI intact;
- an invalid query is reported as a sentence with its error code;
- the inspector section states that a book is unresolved rather than implying a
  lookup happened;
- the renderer logs no console errors while doing all of the above.

It exits non-zero on failure (the Electron host is closed with the result) and
zero on success, so it can gate a release.

### 12.3 Packaged app

`npm run pack` (with `CSC_IDENTITY_AUTO_DISCOVERY=false` if there is no signing
identity) is verified to place `main/quelle/*.js`, `preload.js` and
`renderer/quelle.{js,css}` inside `app.asar`. The packaged app was then driven
through its own `app.asar` copy of the service: it found no system runtime, ran
`setup()`, created the managed venv with `uv`, installed `quelle 0.10.0`, and
resolved a live DOI — so the "works in a packaged macOS app" path is checked
against a real bundle, not just in development.

### 12.4 Known gaps

No test runs the real CLI over the network: the fixtures were captured once and
the contract is asserted against them. If Quelle changes its JSON shape, the
normaliser will report extra/missing fields only when a real call is made, so the
pinned version in `runtime.js` should be bumped deliberately. The `quelle:*` IPC
handlers are covered through the service and through the renderer test rather
than by invoking `ipcMain` directly.
