# Anna's Archive research portal

Flipbook can search Anna's Archive the way it reads a folder: results arrive as
records, a record you keep becomes a book, and a file you download lands in the
library you already have — same grid, same folders, same reader, same tags, same
search, same backup.

Two things this section deliberately does not do. It never stores your account
secret key anywhere a renderer, a log file or the database can see it. And it
never works around an access control: no CAPTCHA solving, no bot-challenge
bypass, no paywall negotiation, no borrowing an entitlement you do not have.
When the mirror wants a sign-in, Flipbook says so and asks you for your own key.

---

## 1. What the section does

Four surfaces behind the **Research** heading in the sidebar, plus a record page
reached from any result.

| Surface | What it is |
| --- | --- |
| **Search Books** | The search field, the filters, the result grid, and the record page behind each card. |
| **Saved Books** | Records you kept. A reference-only save is a want-list entry; a save that fetched a file is a library book. |
| **Acquisitions** | Every file Flipbook asked the mirror for, with its real progress, its state, its size and its path. |
| **Archive Settings** | Account secret key, mirror, library folder, page size, and whether downloads are allowed at all. |

A record page shows what the mirror says about the book — title, authors,
publisher, year, ISBN, language, pages, size, formats, description, cover — and
then offers exactly two things: keep it, or fetch the file your account is
entitled to.

---

## 2. Licence assessment

**The upstream repository `bitesized/annas-archive-api` has no licence file.**
A public repository without a licence is not open source: default copyright
applies, and copying its source into Flipbook would be infringement regardless of
how the code is used. There is no permissive grant to rely on, no LICENSE, and no
COPYING text anywhere in the tree.

Everything in this feature is therefore **clean-room**:

- no file from that repository is vendored, copied, paraphrased or minified into
  this codebase;
- its HTML, CSS, class names, module layout and comments are not reused;
- what *was* read is the wire protocol a browser exposes to anyone who visits the
  site — the request paths (`/account/`, `/search`, `/md5/<hash>`,
  `/dyn/api/fast_download.json`, `/dyn/md5/inline_info/<hash>`), the shape of the
  JSON those endpoints return, and the fact that the site answers anonymous
  requests with a DDoS-Guard challenge. Facts about an HTTP interface are not
  copyrightable expression, and none of the original implementation is derived
  from reading their code line by line;
- the parser, the client, the service, the HTML fixtures and the stylesheet were
  written here, against fixtures captured from the mirror's own pages.

The HTML fixtures under `test/fixtures/annas/` are test scaffolding, not shipped
code, and they are trimmed to the elements the parser reads.

Anna's Archive itself is a third-party service. Flipbook is not affiliated with
it, hosts nothing, indexes nothing, and states as much on the search surface.
Whether a given file may be downloaded is between you, the mirror and the law
where you live; Flipbook asks the mirror for what *your* account is entitled to
fetch and reports whatever the mirror says.

---

## 3. Security assessment

### 3.1 The account key

| Property | How it is held |
| --- | --- |
| Storage | macOS Keychain, generic password, service `com.flipbook.annas-archive`, account `annas-archive-secret-key`. Written through `/usr/bin/security add-generic-password -w` with the secret on **stdin**, never in `argv` where `ps` can read it. |
| Fallback | If the Keychain refuses the write, the key is held **in memory only** for the session and the settings surface says so (`backend: 'memory'`). It is never written to a file, a database, browser storage or a log. |
| Read path | Main process only. `keyStatus()` returns `{configured, hint, storage, warning}` — a masked hint such as `abcd…wxyz`, never the key. |
| Renderer | Has no API that returns the key. `setKey`, `verifyKey`, `removeKey` and `status` are the whole surface. The settings form is a `type="password"` field that is cleared on submit and never re-populated from state. |
| Database | No `annas_*` table has a key column. `keyStatus` output is asserted, in the test suite, not to contain the key string. |
| Logs | Redaction is structural: the key is passed to the client as an argument and only ever appears in the request body of the sign-in POST. URLs, error messages and progress events carry no credential. |
| Removal | `removeKey` deletes the Keychain item and clears memory; the settings surface then reports `configured: false`. |

Sign-in is per request, not a long-lived cookie jar. The cookie the mirror returns
lives inside the client's per-host session map, is reused for later requests to
the same host, and is dropped on a fresh sign-in when the mirror rejects it.

### 3.2 Network policy

- **Fixed mirror list, used as a fallback chain.** `main/annas/client.js` ships
  `MIRRORS` (`.gd`, `.gl`, `.pk`). A saved selection for a retired mirror is
  normalized to the default. An unknown TLD resolves to the default instead
  of accepting attacker-shaped input. A retired Anna's Archive domain can be
  re-registered by someone else, which is why the list is closed rather than
  free-form.
- **A dead mirror is skipped, not reported as an empty search.** A registered
  domain can lose its DNS zone or stop answering for weeks while the catalogue
  itself is fine, so a search or a record page that fails with `network`,
  `timeout` or `429` moves on to the next host in the list, once each, and the
  surface names the host that actually served the page. An auth rejection, a
  record refusal or a 5xx is **not** retried anywhere: that is a statement about
  the request, and repeating it across three hosts is how a client turns a rate
  limit into a ban. When no mirror answers, the error distinguishes a rate limit
  on one or more mirrors from an outage across the entire list. A 429 on the
  sign-in POST is a rate limit, never a rejected key.
- **A failed search is not cached.** The fifteen-minute search cache stores
  answers, not outages, so a minute of downtime cannot become fifteen minutes of
  "no results found" served from a cached failure.
- **Downloads are addressed, not explored.** `assertDownloadUrl` accepts only
  `https:`, refuses userinfo, refuses loopback, RFC1918, link-local and
  unique-local hosts, and only follows a redirect chain inside the same host or a
  host the mirror named.
- **External opens are allowlisted.** `isAllowedExternal` accepts only
  `https://<known mirror>/md5/<32 hex>`. Everything else — `file:`,
  `javascript:`, arbitrary hosts — is refused before `shell.openExternal` sees it.
- **No uncontrolled scraping.** One search page per request, a 250 ms gap between
  upstream requests, a 6 h session cookie, a 30 s search timeout (20 s sign-in,
  25 s download lookup, 12 s download-count lookup), a five-minute search cache, a
  thirty-minute detail cache, at most five download-count lookups in flight, and
  in-flight dedupe so a repeated keystroke cannot turn into a request storm.

### 3.3 Untrusted content

Record text is content, never markup. Every field goes through `sanitize.js`
(control characters removed, whitespace collapsed, length capped, formats and
years allowlisted) and reaches the DOM through `textContent`. The renderer check
injects a title containing `<img src=x onerror=…>` and asserts that no element is
created and no script runs.

Covers take the same route: the main process fetches the image, refuses anything
over 512 KB, sniffs the magic bytes for PNG/JPEG/GIF/WebP, caches the bytes under
`Covers/<md5>.img`, and hands the renderer a `data:` URL. The renderer's CSP
(`img-src 'self' file: data: blob: flipbook-thumb:`) has no remote host in it, so a
cover URL can never become a network request from the page — a hostile URL
degrades to a placeholder.

### 3.4 Downloads

- **Progress is measured.** Bytes are counted as they arrive from a streaming
  reader; the UI shows received-of-total, not a timer pretending to be a bar.
- **Partial writes are not books.** The body goes to `<name>.part` and is renamed
  only after the size and the format check pass; a cancel or a failure removes the
  temporary file.
- **A web page is not a book.** A `text/html` body, an off-format payload or a
  truncated PDF is rejected with a plain sentence, and nothing is registered in
  the library.
- **Integrity.** `checkIntegrity` verifies the PDF header, xref and trailer; a
  page count is read with `pdf-lib` for files up to 200 MB so the reader and the
  thumbnail generator have a real number to work with.
- **Bounds.** 4 GB per file, at most three attempts with growing backoff, each of
  which re-resolves the fast-download address before trying again, and
  cancellation that aborts the request rather than letting it finish invisibly.
- **Dedupe.** A file whose MD5 is already in the library is reused — the same
  bytes, the same book row — instead of being fetched and registered twice.
- **Honest failures.** Rate limits, bot checks, withdrawn records and refused keys
  surface as `code: 'auth' | 'rate' | 'upstream' | 'invalid'` with a message that
  says what to do next; none of them is retried in a loop.

### 3.5 Filesystem

Filenames are derived from the MD5 and the record title with pattern characters
stripped, never from a path supplied by the mirror. The library folder must be
absolute, must not point inside the app bundle, and every write is checked to land
inside it. Deleting a file only happens for a path Flipbook itself recorded under
that folder.

### 3.6 What is deliberately not protected against

The mirror's own content is whatever the mirror serves. Flipbook validates
structure (is this a PDF?) but does not attempt to judge whether a PDF is
malicious; opening untrusted documents is the reader's own decision, and the
existing viewer runs with `contextIsolation` and no remote content. The account
key is a bearer credential: anyone who can read the Keychain item as your user can
use it. That is the same trust boundary as every other app that keeps a token in
the login keychain.

---

## 4. How it was verified

### Unit suite — parse, client, service

```bash
node --test test/annas.test.js
```

43 tests, all passing, against a fake mirror (`fakeFetch` routes), real temp SQLite
databases and real PDF bytes. They cover:

- parsing of a captured search page: two valid cards, a duplicate dropped, a
  malformed `/md5/not-a-hash` skipped, an unrelated link ignored, the result count
  read from the page;
- detail parsing: publisher, year, ISBN, language, pages, size, description,
  cover, offered formats;
- sanitisation: control characters, impossible whitespace, caps, identifier and
  format allowlists, URL schemes;
- filters and sorts: every sort directional with nulls last, unknown sort keys
  leaving mirror order alone, filters reducing the page and reporting how many
  survived;
- keychain: validation before write, secret through stdin, a refused write
  degrading to memory and reported as such, nothing on disk when unavailable;
- client: one sign-in reused across search/detail/download, key never in a URL, a
  bot check reported as `auth` and not looped, a `?check=1` hop refused, a
  rejected key explained, private-network download URLs refused, transient file-
  host failure retried once;
- service: search without a key refused without a request, results sanitised and
  the query recorded, cache answering a repeat without another request, filters
  applied to a cached page without another request, covers as validated `data:`
  URLs with a non-image refused, reference saves creating no book row, a real
  download registering a book with its page count and thumbnail and deduping on a
  second attempt, an HTML body rejected, a truncated PDF rejected, cancel leaving
  no book and no `.part`, downloads switchable off without touching search,
  external links restricted to mirror record pages, save/download/remove keeping
  the library consistent, a key stored, proved and removed without touching the
  database, and a key the mirror rejects not being saved at all.

### The two JSON contracts

The mirror publishes two endpoints that are more precise than the HTML they
replace, and both are used as written rather than guessed at.

**`/dyn/api/fast_download.json`** — `main/annas/fastdownload.js` (pure, no I/O),
called from `main/annas/client.js:fastDownload`.

| Field | Meaning here |
| --- | --- |
| `md5` (required) | the file, validated as a hash before anything is sent |
| `key` (required) | the account key, URL-encoded, never logged |
| `path_index` (optional) | which collection; omitted unless the reader picked one |
| `domain_index` (optional) | which download server (e.g. `0` = "Fast Partner Server #1"); omitted unless picked |

Mirrors `/fast_download/{md5}/{path_index}/{domain_index}`. Success is 200 or 204
with `download_url` and `account_fast_download_info`; the info is read into two
option lists — servers keyed by `domain_index`, collections keyed by
`path_index` — and a positional list of names is understood as well as an object
form. Failure is any other status, `download_url: null`, and an `error`
sentence. `interpretFastDownload` turns that sentence into a code, and `invalid`,
`auth`, `unavailable` and `disabled` are **terminal**: `{download_url: null,
error: "Invalid md5"}` is asked once and reported, never retried. A rate limit or
an expired address is retried with the same backoff as the rest of the client.

**`/db/aarecord_elasticsearch/md5:<hash>`** — `main/annas/record.js` (pure),
called from `main/annas/client.js:recordJson`. The record is the merged view of
every source collection: `file_unified_data` carries the `*_best` fields
(`title_best`, `author_best`, `publisher_best`, `year_best`,
`edition_varia_best`, `extension_best`, `filesize_best`, `isbn10`, `isbn13`,
`language_codes`, `stripped_description_best`, `cover_url_best`,
`identifiers_unified`, `classifications_unified`, `comments_multiple`), while
`additional` carries the derived `path`, the per-collection `download_urls`, the
`ipfs_urls`, the `torrent_paths`, and the `has_aa_downloads` flag. `pages` is
taken from the `last_page` the metadata comments record when they state one.
`recordFromJson` maps it onto exactly the shape `parseDetailPage` returns, so the
record page, the saved list and the download path are unchanged downstream; it
adds only what a JSON record has and a page does not (edition, ISBN lists,
content type, collection list, source-record count, download/IPFS/torrent lists).

`service.detail` asks for the record first and falls back to the HTML page on any
failure other than an auth rejection — a record the mirror never cached answers
`404` and is normal (`code: 'notfound'`). The same call collects the
fast-download options with one tolerant JSON request, so the record page can offer
a server and collection choice **only when the mirror named more than one**;
`service.download` forwards the choice as `path_index` / `domain_index`. The
`/md5/<hash>` source link is built from the record's own `path` when it has one.


### Renderer and IPC check

```bash
npx electron tools/annas-check.js
```

40 checks against the real renderer, the real preload bridge and the real IPC
layer, no network. It walks the sidebar, opens each surface, injects a search
payload, and asserts that a hostile title becomes text and creates no elements,
that a cover is a `data:` URL and no remote image is requested, that progress is
drawn from real byte counts, that the settings surface shows no key value, that
only the three vetted mirrors are offered, that browsing registers nothing in the
library, and that the renderer logs no errors. Screenshots land in
`shots/annas/`.

### Live check (opt-in)

`search` and `download` are the only paths that touch the real mirror. To exercise
them, open the app, add your own key in **Archive Settings**, run one search and
fetch one small file. The unit suite never contacts Anna's Archive.

When a search fails, run the probe before changing any code — it uses the same
keychain, the same client and the same mirrors, and prints which host answered or
what each one said:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  tools/annas-search-probe.js "the name of the rose"
```

The two failures worth knowing by sight: `could not be reached on any mirror` is
DNS or connectivity (check with `dig +short annas-archive.gd`; a silent answer
with `status: NXDOMAIN` means the domain itself is gone), and
`rate limiting this connection` means the mirror is refusing this IP for a few
minutes — no code change helps, wait it out.

---

## 5. Definition of done

| Requirement | Where it is |
| --- | --- |
| Open the app → Research → Anna's Archive | Sidebar group `#annasGroup`, four entries, `renderer/annas.js` surfaces |
| Search, and browse results | `annas:search` → real search page → decorated records; grid, meta line, pager |
| Record details, covers, formats | `annas:detail` + `main/annas/detail.js`; covers as validated `data:` URLs |
| Authorised download | `annas:download` → fast-download address → streams the file the account may fetch |
| Track progress | `annas:progress` events → live row with received/total, percent, cancel |
| Open the file in Flipbook | The book row is registered with its real path; the existing viewer opens it |
| Find it in the main library | `books` row + `annas_saved` provenance row; grid, folders, tags, search, backups |

Supported explicitly: **save-reference-only** (a want-list entry with no book row)
and **download-to-library** (a book plus provenance). Neither path creates a
duplicate record: a second save of the same MD5 replaces, a second download of the
same MD5 reuses the existing file and book.
