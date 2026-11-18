# arXiv research portal

Flipbook reads arXiv the way it reads a folder. There is no separate catalogue, no
second database and no login: a paper that you save *is* a book, so it lands in the
same grid, the same folders, the same tags, the same search, the same reader and the
same backup as everything else.

Everything here talks to the real arXiv API. Nothing in this feature is mocked, and
no fixture ships in the packaged app — the fixtures under `test/fixtures/arxiv/` exist
only for the test suite.

---

## 1. What the section does

Eight surfaces behind the **Research** heading in the sidebar:

| Surface | What it is |
| --- | --- |
| **Discover** | The front page: a search box, the eight subject groups, a live "latest across arXiv" strip and a short list of what arXiv has updated recently. |
| **Search arXiv** | Advanced search: query, field (all/title/abstract/author/comment), category from the real taxonomy, author, a submitted-date range and a sort order. |
| **Categories** | The complete arXiv taxonomy — 8 groups, 20 archives, 159 category ids — filterable by name or id, each archive one click from its newest submissions. |
| **Latest** | Newest submissions in one category (`cat:cs.LG`), paged. |
| **Popular** | *Labelled honestly*: arXiv publishes no download or citation counts, so "popular this quarter" is not a number anyone can measure. This surface ranks by relevance over submissions from the last 120 days and says so on the page. |

Both subject pickers — here, in **Search**, and in **Latest** — offer arXiv's *archives* (`cs`, `astro-ph`, `econ`, `stat`) as well as single *categories* (`cs.LG`, `gr-qc`). An archive is not a category: `cat:astro-ph` matches nothing on the API, which is why "Popular → Astrophysics" once came back empty. An archive is therefore expanded to the OR of the categories it holds (`cat:astro-ph.CO OR cat:astro-ph.EP …`), the surface states how many categories a subject covers, and the taxonomy is loaded before the picker paints so a direct visit does not show a one-entry list. `subjectClause()` in `main/arxiv/service.js` does this for Latest and Popular; `Research.subjectQuery()` does the same for the search builder.
| **Saved Papers** | Papers you kept. Rendered with the library's own card component, so a saved paper behaves like a book. |
| **Reading History** | Papers you opened through this section, most recent first, with the version you read. |
| **Downloads** | Files on disk: size, path, state, and the actions that belong to them (open, reveal, remove, delete the file). |

A paper's own page (surface nine, reached from any card) shows the authors, the
abstract, the primary category and cross-lists, the journal reference and DOI *when
arXiv actually has them*, the version history, the submission and revision dates, and
the citation in six formats.

---

## 2. Data source

* **Endpoint** — `https://export.arxiv.org/api/query` (Atom 1.0), plus
  `https://arxiv.org/category_taxonomy` for the taxonomy and `https://arxiv.org/pdf/<id>v<N>`
  for the PDF itself.
* **Authentication** — none. The API is public and unauthenticated; there is no API key,
  no account, no OAuth and therefore nothing in the Keychain. If arXiv ever adds
  authentication this is the only place that would change.
* **Rate limit** — the API asks for one request every three seconds. Enforced in one
  place (`main/arxiv/client.js`) as a serial queue with a monotonic-clock floor of 3 s
  between request starts, single connection, no parallelism. A 429 with `Retry-After`
  is honoured; a 503 is retried twice with backoff; a 404 is not retried at all.
* **Caching** — 10 minutes for a search, 1 hour for a single paper's metadata. Keys are
  the full request URL plus the shape of the answer (`feed` or `single`), because the
  same URL can be read both ways: sharing a cache entry between them once made a paper
  lookup read a feed-shaped payload and conclude the paper did not exist.
* **In-flight dedupe** — two callers asking the same question at the same time share one
  request.
* **Offline** — every surface works from cache and from the library; the section states
  when it is showing a cached answer rather than pretending it is live.

---

## 3. Where the code lives

```
main/arxiv/
  atom.js        XML → paper records. A dependency-free parser: namespaces resolved
                 from the document, DOCTYPE skipped uninterpreted (so no XXE and no
                 entity bombs), text kept as ordered child nodes so a title like
                 "O(n²) flow" reads back in the order it was written.
  client.js      The only module allowed to touch export.arxiv.org. Queue, rate
                 limit, retry, TTL cache, in-flight dedupe, query building.
  service.js     The domain layer: search, latest, categories, save/unsave, download,
                 updates, citations, settings, status. This is what the IPC layer
                 calls and the only module that writes paper records to the store.
  citation.js    BibTeX, APA, MLA, plain text, RIS, CSL-JSON. Never invents a DOI or
                 a journal reference; reports hasDoi/hasJournalRef so the UI can say
                 "No DOI published" instead of showing an empty field.
  categories.json The taxonomy, generated from arXiv's own page.

renderer/
  research.js    The whole section: eight surfaces, paper detail, citation sheet,
                 progress, saved/downloads/history, stale-response guard.
  research.css   Token-only styling; no colour is defined outside the app's palette.

test/arxiv.test.js        27 tests over parsing, rate limiting, retries, caching,
                          taxonomy integrity, saving, downloading, citations.
test/fixtures/arxiv/      Two saved API responses used by those tests.
tools/arxiv-categories.js Regenerates categories.json from the taxonomy page
                          (`node tools/arxiv-categories.js`, `--check`, `--dry-run`).
```

The renderer performs no network calls and builds no arXiv URLs. Every request is an
IPC handler; the only host a saved paper's `openExternal` may reach is arXiv itself.

---

## 4. Database

Two tables, both created by the existing migration path in `main/store.js`.

```sql
CREATE TABLE paper_meta (
  book_id          INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  arxiv_id         TEXT NOT NULL UNIQUE,
  version          INTEGER,
  abs_url          TEXT,
  pdf_url          TEXT,
  primary_category TEXT,
  categories       TEXT,          -- JSON array
  abstract         TEXT,
  journal_ref      TEXT,
  doi              TEXT,
  comment          TEXT,
  license          TEXT,
  published        TEXT,
  updated          TEXT,
  versions         TEXT,          -- JSON array of {version, date, size}
  checked_at       TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_paper_meta_arxiv ON paper_meta(arxiv_id);
CREATE INDEX idx_paper_meta_category ON paper_meta(primary_category);

CREATE TABLE research_cache (
  key        TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_research_cache_expiry ON research_cache(expires_at);
```

A paper is a row in `books` plus one row in `paper_meta`:

| book column | value for a paper |
| --- | --- |
| `origin` | `remote` |
| `source` | `remote` |
| `remote_provider` | `arxiv` |
| `remote_id` | the arXiv id, version-free |
| `path` | the abs URL until the PDF is downloaded |
| `description` | the abstract |
| `published_at` | the submission date |
| `offline_copy_path` | the downloaded PDF, once there is one |

Nothing about the library had to change to accept a paper: the row is a book, so it
appears in **All Books**, can be filed in a folder, tagged, favourited, bookmarked,
searched by the universal search, organised by AI Organize and included in a backup.

`listPaperBooks()` is a join over that table rather than a second catalogue:

```js
store.listPaperBooks({ status: 'saved', query: 'diffusion', sort: 'published', limit: 25 });
// { statuses, sorts } -> rows shaped {...book, paper: {...meta}}
```

`status` filters are `unread`, `reading`, `downloaded`, `online`. `sort` accepts
`recent`, `created`, `title`, `author`, `published`, `updated`, `category`.

---

## 5. Downloads

Chosen directory, default `<userData>/Research/arXiv/`:

```
Research/arXiv/
  Computer-Science/
    1706.03762-attention-is-all-you-need.pdf
  Physics/
    2201.00001-some-title.pdf
```

* Written to `<name>.pdf.part`, then validated (PDF magic bytes, `%%EOF` trailer,
  expected length when the server declared one), then renamed. An interrupted
  download can therefore never be opened as a truncated book.
* An existing valid copy is reused (`reused: true`) rather than fetched again.
* A `text/html` response is rejected: the API occasionally answers a PDF request with
  a "not found" page, and saving that as a PDF would produce an unreadable book.
* 20 MB of free space is required before a download starts.
* Progress is reported in phases (`start`, `download`, `done`, `cancelled`, `error`)
  with bytes and percent, to the downloads surface and the card that started it.
* Cancelling deletes the `.part` file. Removing a download keeps the book and forgets
  the copy; deleting the file removes it from disk.

---

## 6. Versions, updates and citations

`checkUpdates()` asks arXiv for the papers in the library in batched `id_list`
requests (50 per request, so one request per 50 papers) and reports papers whose
`vN` has moved. Applying an update refreshes the metadata and, if asked, replaces the
downloaded file. The old PDF is never overwritten silently.

Citations cover BibTeX, APA, MLA, plain text, RIS and CSL-JSON. The rules:

* The arXiv id and version are always present.
* A DOI is included only when arXiv supplies one. Many papers genuinely have none, and
  the UI says "No DOI published" rather than inventing one.
* A journal reference is included only when arXiv supplies one; otherwise the venue is
  `arXiv preprint`.
* BibTeX uses `@article` when there is a journal reference and `@misc` otherwise, with
  a single `note` field (`arXiv:<id>v<N>; revised <date>`) because BibTeX silently
  drops duplicate field names.

---

## 7. Security

* The XML parser never expands external entities and never fetches a DTD. A fixture
  containing an entity-expansion bomb parses to text, not to a hang.
* PDF hosts are restricted to `arxiv.org`, `www.arxiv.org` and `export.arxiv.org`, all
  over https; anything else is refused before a byte is read.
* `research:openExternal` accepts https URLs on arXiv and doi.org only.
* Identifiers are validated (`^[A-Za-z0-9.\-_/]{3,40}$`) before they reach a query or a
  filename, and filenames are slugified so an id can never escape the download folder.
* The renderer holds no credentials, builds no URLs and does no fetching.

---

## 8. Limits worth knowing

* **Three seconds per request is deliberate.** A cold search takes about 3 s when
  another request just finished; a warm one is instant from cache. Making the section
  feel snappier than the API allows would mean hammering arXiv, so the UI shows the
  wait honestly instead.
* **No popularity metric exists.** The "Popular" surface is relevance over the last 120
  days and is labelled that way.
* **Website-only material** — comments, endorsement, review status — is out of scope:
  it is not in the API.
* **One library.** Papers are not mirrored into a separate research directory, by
  design: a paper is a book.

---

## 9. Working on it

```bash
npm test                                    # includes test/arxiv.test.js
node tools/arxiv-categories.js --check      # taxonomy still matches arXiv's page
node tools/arxiv-categories.js              # regenerate categories.json
```

The taxonomy checker exits non-zero when arXiv adds, renames or removes a category, so
"the list is stale" is a test failure rather than a user report. When it fires, run the
generator and commit the diff.

Adding a surface means: a loader in `renderer/research.js`, an entry in the `surfaces`
map, a `data-research` item in `renderer/index.html`, and — if it needs new data — one
IPC handler in `main/ipc.js` plus one method in `main/arxiv/service.js`.
