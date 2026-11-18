# PDF Finder

Flipbook's PDF Finder takes books you already have in the library — a citation, a
preprint record, an entry from Quelle, or a bare title — and tries to find the
open-access PDF for each one, verify it really is a PDF, download it, and register
it as the book's file. It is a *finder*, not a scraper: every request goes to a
public API, an open-access repository, or a publisher page that the reader could
open themselves, and when a page demands a login or a CAPTCHA, the finder stops
and says so.

The discovery strategy is adapted from [ZotFetch](https://github.com/fdossi/zotfetch)
by Fabio Dossi (MIT). See [`NOTICE`](../NOTICE) for what was adapted and what differs.

---

## 1. Surfaces

| Surface | Where | What it does |
| --- | --- | --- |
| **Batch Downloads** | Sidebar → *PDF Finder* → Batch Downloads | Select books, choose a mode, run a batch. Live per-item status, byte counts, provider, failure reason, attempt log, and a pause/cancel/retry bar. |
| **Finder Settings** | Sidebar → *PDF Finder* → Finder Settings (also the *Finder* tab in Settings) | Destination folder, speed and politeness numbers, which sources are enabled and at what priority, API credentials, institutional proxy. |
| **Single document** | A book's row in the finder list | Find, Download, Retry, and Open — the same pipeline with one item. |
| **Provenance** | `finder:provenance` | Which URL, which provider, which method and which checksum produced the file a book now holds. |
| **History** | Bottom of the Batch Downloads pane | Finished batches, newest first, limited to 500 records, persisted across restarts. |

Nothing in this feature invents a number. Percentages are only shown when the total
size is actually known (`content-length` or `content-range`); otherwise the row shows
bytes received. "No open PDF found" is never reported for a paywall — see §5.

---

## 2. How a book becomes a PDF

```
book row ──► identifiers ──► source resolvers ──► candidates ──► PDF resolvers ──► download ──► library
             (§3)            (§4)                 (ordered)      (§6)               (§7)        (§8)
```

The separation between *sources* (they answer "here are URLs that might be this
paper") and *resolvers* (they answer "this URL is, or leads to, a real PDF") is the
core of the design. A source never downloads anything and never filters on a URL's
shape; a resolver never knows which provider suggested the URL.

---

## 3. Identifiers

`main/finder/identifiers.js` reads the library row, its Quelle/publication metadata,
and the row's free text (description, path, remote id):

- **DOI** — from `publication_meta`, the row's remote id when the provider is `doi`,
  or any `10.xxxx/…` in the text. Lower-cased, because DOIs are case-insensitive and
  the download cache is keyed by them.
- **arXiv id** — from paper metadata, an arXiv remote id, or an `arxiv.org/abs/…`
  URL. The version suffix is dropped: identity is the paper, not the revision.
- **PMID / PMCID / ISBN** — pattern-matched from the metadata and description.
- **Title, authors, year, publisher** — used for lookup fallbacks and for the saved
  file name.
- **Existing URLs** — the row's own path/remote URL, kept only if it is a real page
  and not an aggregator (ResearchGate, Scholar, Consensus, Elicit, Lens, …).

If a book has no DOI but does have a title, **one** Crossref lookup runs before the
finder gives up (`mode !== 'ultra'`). A recovered DOI must pass a title-similarity
check, so a plausible-but-wrong match is refused rather than downloaded.

---

## 4. Sources and priorities

Higher priority is tried first, and the pipeline works in *bands* so a paper that
arXiv can serve never spends an Unpaywall or OpenAlex request.

| Source | Default priority | Needs | Notes |
| --- | --- | --- | --- |
| Unpaywall | 100 | contact email | Best open-access index; `url_for_pdf` first, then OA landing pages. |
| Semantic Scholar | 95 | — | Also recovers an arXiv id from `externalIds.ArXiv`. |
| OpenAlex | 90 | — | `best_oa_location.pdf_url`, else the OA landing page. |
| Europe PMC | 89 | — | A PMCID becomes the direct `api/getPdf` endpoint, with the article page as fallback for embargoed files. |
| CORE | 88 | optional API key | `downloadUrl` when present. |
| arXiv | 86 | — | Direct `arxiv.org/pdf/<id>`. |
| OA repository | 85 | — | Uses only URLs the library already stored, and only on safe OA hosts. |
| DOI landing page | 80 | — | `https://doi.org/<doi>`, then the HTML resolvers. |
| Institutional proxy | 75 | proxy URL in Keychain | Only when switched on; the target URL is wrapped into the proxy. |

Aggregator hosts are never used as download sources. Every candidate is one object:

```js
{ sourceId, label, url, kind: 'direct-pdf' | 'landing-page', priority, headers, meta }
```

Adding a source is one file in `main/finder/sources/` and one entry in its `FACTORIES`
list; it needs `id`, `label`, `isFast`, and `candidates(ids, ctx)`.

---

## 5. Failure vocabulary

One closed set of reasons (`main/finder/constants.js`), used from the pipeline through
the batch manager to the UI, so "why did this fail" has the same answer everywhere:

| Reason | Meaning | What the reader can do |
| --- | --- | --- |
| `ok` | Resolved, downloaded, registered. | — |
| `nopdf` | Every source answered; none had an open copy. | Nothing automatic; a different work may have one. |
| `auth` | A login or subscription wall. | Sign in, then **Retry after authentication**. |
| `captcha` | A human-verification page. | Solve it in a browser, then retry. |
| `cloudflare` | A Cloudflare interstitial. | As above; the finder never tries to pass it. |
| `blocked` | 429/503 or an explicit block. | Wait; the host is cooling down. |
| `timeout` | The request exceeded the timeout. | Retried once automatically. |
| `network` | DNS, TLS, connection reset, 5xx. | Retried once automatically. |
| `invalid` | Answered, but not a valid PDF (HTML, truncated, over the size limit). | Try another source. |
| `no-identifiers` | Nothing to search with. | Add a DOI, arXiv id or link. |
| `unsupported` | The request cannot be made safely (private host, bad scheme). | — |
| `disk` | Not enough free space. | Free space, retry. |
| `cancelled` | The reader stopped it. | Retry. |
| `duplicate` / `exists` | The file is already here. | — |
| `not-registered` | The book left the library mid-batch. | — |

Severity ordering (`REASON_SEVERITY`) means an auth wall is never hidden behind a
later "no PDF found". An unknown reason renders as *"Something went wrong"* rather
than being folded into a plausible-sounding one.

---

## 6. PDF resolution

A candidate must be *proven*, never assumed:

1. **Direct** — `HEAD` for a PDF content type, then a ranged `GET bytes=0-2047`
   and a `%PDF-` signature check. A `.pdf` in the URL counts for nothing.
2. **Landing page** — fetch the page (≤ 3 MB), refuse it if it is a challenge or a
   login page *before* extracting links, then walk: publisher rules →
   `citation_pdf_url` → OpenGraph → eprints/bepress metadata → `<link
   type=application/pdf>` → embeds/iframes → anchor href/text heuristics. The
   extracted URL is then proven by step 1, with the page as `Referer`.
3. **Rendered page** (optional, Electron main process only) — a throwaway
   `BrowserWindow` in a non-persistent session, JavaScript enabled, images off,
   node integration off, sandbox on, popups denied, navigation off the allow-list
   cancelled. It reads `documentElement.outerHTML` once and is destroyed. It never
   clicks, types, solves a CAPTCHA or authenticates.

The resolver chain stops on the first proof and reports the *worst* reason if all
fail (`worstReason`), so the message matches what actually blocked the item.

---

## 7. Download

`main/finder/download.js` follows the same shape as Flipbook's offline copies:
`.part` → validate → atomic rename.

- **Ceiling during transfer.** `maxDownloadBytes` is enforced while streaming, and
  again on `content-length`/`content-range` up front, so a mislabelled 4 GB file
  costs at most the limit in traffic.
- **Signature on the first chunk.** 8 KB is checked for `%PDF-`; an HTML login page
  that passed a `HEAD` check never reaches the disk.
- **Integrity before publish.** Size, `%PDF-` head and `%%EOF` tail via
  `checkIntegrity` in `main/offline.js`, then `rename`.
- **Resume.** A `.part.json` sidecar records `{url, validator, received}`; the next
  attempt sends `Range` + `If-Range`. A changed validator restarts from zero, a
  `416` discards the partial.
- **Duplicates.** An intact file with the same name is returned as
  `{duplicate: true}` without touching the network; a corrupt one is replaced.
- **Names and paths.** Titles are sanitised (`safeFilename`), and the resolved path
  is *asserted* to be inside the download directory before anything is written.
- **Disk space.** Free space is checked against the projected size plus headroom,
  and a deficit is reported as `disk`, not as a network error.
- **Cancellation** stops the stream and keeps the partial only for transient
  reasons, so a cancelled download never appears as a finished book.

---

## 8. Library integration

`main/finder/library.js` turns a finished download into library state:

- **Identity first.** A download is matched against existing rows in three steps, and
  each answers a different question:
  1. *Same bytes?* SHA-256 against `finder_downloads`. If the reader selected an
     existing book, that book still gets the file — it is their row, with their
     bookmarks — and the message says which other book already holds the identical
     PDF. If there is no row to attach to, the book that holds the bytes is reused
     and nothing new is created.
  2. *Same work?* If no row was selected, `store.findBookByPublication` matches the
     DOI / arXiv id / ISBN, so a remote-only record and its eventual file are one
     book, never two.
  3. *Otherwise* a new book is added, in the source row's folder.
- **What is never overwritten.** `last_page`, `folder_id`, `is_favorite`, `title`
  and `author` are not touched by attaching a file.
- **Provenance.** Every attempt — success or failure — is a row in
  `finder_downloads` (`book_id, doi, arxiv_id, pmcid, provider, source_label,
  method, pdf_url, final_url, file_path, bytes, sha256, state, reason, error,
  batch_id, …`), so a failure survives a restart with its reason intact.
- **Thumbnail.** The first-page thumbnail is requested from the file that is now on
  disk; a thumbnail failure leaves the book usable.
- **Page count.** Probed from the file (`pdf-lib`), skipped for very large files
  when a probe callback is available.

---

## 9. Settings and secrets

Non-secret settings live in `library_state` under `finder.settings`, clamped on every
write (`normalizeSettings`, `LIMITS`):

| Setting | Default | Range |
| --- | --- | --- |
| `concurrency` | 3 | 1–6 |
| `requestDelayMs` | 900 | 0–10000 |
| `domainGapMs` | 1500 | 0–30000 |
| `requestTimeoutMs` | 15000 | 2000–120000 |
| `maxDownloadBytes` | 200 MB | 1 MB–2 GB |
| `retries` | 1 | 0–3 |
| `fastMode` / `ultraFast` | on / off | — |
| `enabledSources`, `priorities` | all nine, table above | — |
| `downloadDir` | `userData/Research/PDF Finder` | absolute path |
| `useJsBrowser` | on | — |
| `institutionalProxyEnabled` | off | — |

Secrets never enter that table. They go to the macOS Keychain under service
`com.flipbook.pdf-finder` through `main/finder/credentials.js` (the same pattern as
`main/annas/keychain.js`): Unpaywall contact address, CORE, OpenAlex, Semantic
Scholar keys, and the institutional proxy URL. The renderer only ever learns whether
a secret is set, never its value.

`mode` resolution: `ultraFast` → `ultra` (no identifier lookup, no proxy),
`fastMode` → `fast`, otherwise `full`.

---

## 10. Safety rules

- Only `http`/`https`, and no downgrade from `https` to `http` on a redirect.
- Every hop — including each redirect — is re-checked for private, loopback,
  link-local and CGNAT addresses, and DNS is resolved and checked before a
  connection. NAT64 and v4-mapped addresses are judged by the IPv4 they carry.
- `Authorization`, `Cookie` and `Referer` are stripped on a cross-host redirect.
- Redirect chains are bounded (5), bodies are capped, timeouts are enforced, and
  cancellation is honoured at every await.
- The institutional proxy is only used when enabled, and only to wrap a URL the
  finder would otherwise have requested itself.
- No CAPTCHA solving, no credential entry, no paywall evasion, no DRM handling.

---

## 11. Tests

`test/finder-core.test.js`

- URL safety: private/CGNAT/link-local/loopback refusal, NAT64 unwrapping
  (`64:ff9b::7f00:1` is private, `64:ff9b::2cda:19ca` is not), downgrade refusal,
  per-host header stripping, filename sanitising and reserved names.
- Rate limiting: per-host gaps, adaptive backoff, three challenges → cooldown, a
  success resets the count.
- HTTP client: redirect following, status → reason mapping (429/401/404/5xx),
  byte ceiling, timeout classification.
- Settings: every value clamped, relative download dirs rejected, unknown source
  ids dropped, priorities bounded.
- Errors: cancellation vs timeout, retryability, the full reason vocabulary.
- Identifiers: DOI/arXiv/PMID/PMCID/ISBN extraction, aggregator rejection,
  normalisers, title similarity, merge precedence, DOI-prefix → publisher host.

`test/finder-sources.test.js`

- Every provider against a mocked API response, including "closed access yields no
  candidate" and "no email means Unpaywall is not asked".
- Registry: priorities, mode filtering, proxy only when enabled.
- Crossref: accepts a matching title, refuses a different paper.
- HTML: `citation_pdf_url` precedence, link/embed/anchor fallbacks, malformed
  markup, entity decoding.
- Challenge detection: wall vs a page that merely loads Cloudflare's script.
- `probePdf`: PDF content type, `%PDF` signature on an octet-stream, HTML
  masquerading as a `.pdf`.
- Landing resolver: meta extraction, `Referer` propagation, paywalled page → `auth`
  with no link followed.
- Pipeline: priority resolution, auth vs nopdf reporting, no identifiers → zero
  requests, ultra-fast skipping Crossref, per-item host abort, session cache.

`test/finder-pipeline.test.js`

- Download: valid file, HTML refusal, mid-stream ceiling, duplicate detection,
  `Range`/`If-Range` resume, traversal refusal, cancellation keeping the partial.
- Batch: concurrency cap, transient retry vs permanent skip, auth handled by
  `retryAfterAuth` only, cancel marks the queue cancelled, pause/resume, history
  persisted and read back by a new manager.
- Library: provenance rows, page count, thumbnail request, preservation of
  `last_page`/folder/title, SHA-256 and DOI dedupe, failure recording, cancellation
  distinguished from failure.

```
npm test    # full suite, Electron-as-node, 507 tests (504 pass, 3 skipped)
```

The suites never touch the real network: providers are mocked, and downloads are
served from in-memory responses into a temporary directory.