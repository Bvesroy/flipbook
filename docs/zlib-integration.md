# Z-Library discovery and acquisition

Flipbook can search Z-Library from the same Discover surface that already asks
arXiv, Crossref and the rest, and a record it returns can be opened in
Flipbook's reader or saved into the library you already have — same grid, same
folders, same reader, same tags, same backup.

This section is the third catalogue integration, after Anna's Archive and
Quelle. It follows their rules rather than inventing new ones.

Three things it deliberately does not do. It does not store the account
credential anywhere a renderer, a log file or the database can see it. It does
not solve a challenge, bypass a bot wall, or negotiate an entitlement the
account does not have. And it does not copy anyone's source: the client was
written from the protocol description and then checked against the live mirror
field by field, which is why the parser and the service agree about what a
record actually contains.

---

## 1. What the section does

| Surface | What it is |
| --- | --- |
| **Discover** | A Z-Library result appears as a card with **Read**, **Download** and — when the mirror supplies it — **Read online**. |
| **Settings → Z-Library** | Whether the catalogue is searched, the account, the mirror, the download rules and the accepted formats. |
| **Reader panel → Related** | The same card, with the same three actions, while a document is open. |
| **Library** | A downloaded file is a normal book: first-page thumbnail, folder, tag, search, backup. |

Three actions, three different promises:

- **Read** downloads the file and opens it in Flipbook's reader.
- **Download** downloads the file and shelves it without opening.
- **Read online** hands the mirror's own reader address to the browser. This is
  the reader's own session in their own browser; Flipbook does not log in as
  them, and it works with no credential configured at all.

---

## 2. Why there is no dependency to install

The obvious move — `npm install` one of the community Z-Library clients — was
rejected on two grounds, and both are worth stating because they will come up
again.

**Licence.** The published clients (`sertraline/zlibrary`,
`bipinkrish/Zlibrary-API`, `heartleo/zlib`) and the documentation repository
(`baroxyton/zlibrary-eapi-documentation`) are community projects with
inconsistent or absent licensing, and they are frequently broken by the mirror's
own changes. Vendoring one would mean carrying someone else's code, and their
bugs, forever.

**Fit.** None of them knows anything about this application. The parts Flipbook
actually needs — a `.part` download that validates before it becomes a book, a
credential in the macOS Keychain, progress over the existing broadcast channel,
deduplication against the existing library — would all have to be written on top
anyway.

So the integration is a protocol client written for this application:

```
main/zlib/sanitize.js   what a mirror, an id, a hash, a link may be
main/zlib/parse.js      the EAPI's answer        → one record
main/zlib/client.js     the network              → typed successes and failures
main/zlib/service.js    a record                 → a validated file, a book row
main/zlib/ipc.js        the renderer boundary
main/research/sources/zlib.js   the connector the discovery engine calls
```

No new entry appears in `package.json`.

---

## 3. The protocol, as it was actually observed

The EAPI is undocumented publicly. The contract below is the one the mirror
answered during verification (`tools/zlib-live.js`, mirror `z-library.biz`), not
a transcription of somebody's blog post.

| Call | Purpose |
| --- | --- |
| `POST /eapi/user/login` | `email` + `password` → `user.remix_userkey`, quota |
| `GET /eapi/user/profile` | proves a stored session still works, refreshes quota |
| `POST /eapi/book/search` | `message`, `page`, `limit`, `yearFrom`, `yearTo`, `languages`, `extensions`, `order`, `e` |
| `GET /eapi/book/{id}/{hash}` | one full record |
| `GET /eapi/book/{id}/{hash}/file` | `302` to the file, or a described refusal |

A session is two headers, `remix-userid` and `remix-userkey`, plus the cookies
the mirror sets alongside. Both are sent as one credential and only to the
configured mirror's own host.

Four things the mirror does that a documentation-only reader gets wrong:

1. **`hash` is a short hash** — six hex characters, not the 32-character MD5.
   It is the download handle, not a checksum.
2. **`filesize` is bytes** (a number), while `filesizeString` is the label. The
   parser prefers the number and falls back to parsing `"23.46 MB"`.
3. **`pagination.current`**, not `current_page`; `total_items` beside it.
4. **`categories` is an object map** (`{"198": "Computers - Programming"}`) from
   search and a list from elsewhere, so both shapes are read.

And one the catalogue itself is honest about: the article pool lives behind
`e=article`, which filters rather than switches mode. An empty answer there is a
result — "the article pool had nothing for that query" — and not an error.

### 3.1 Which mirror

`z-library.sk`, `z-lib.gd` and `1lib.sk` all answered this machine with a `307`
to a challenge host. `z-library.biz` answered the EAPI directly. That is why the
mirror is a setting with a default rather than a constant: mirrors rotate, and a
reader with a personal domain must be able to use it.

A custom mirror is accepted only as a bare **https origin** on a public host. A
loopback address, a private range, a link-local address, a `.local` name, an
embedded `user:pass@`, a non-443 port, or any path or query is refused — not
warned about, refused, because the field is an origin and a pasted record URL
means the reader expects something the setting cannot do.

---

## 4. Security

### 4.1 The credential

One JSON blob in the login Keychain, service `com.flipbook.zlib`, account
`zlib-account`, stored as a single base64 token.

- Two modes are supported: `password` (email + password, exchanged for a session
  at login) and `token` (a session id + key the reader already has).
- The blob is base64 rather than plain JSON because the existing Keychain helper
  refuses any value containing whitespace — for an API key a space is always a
  paste accident, but a password may legitimately contain one.
- `credentials.status()` returns `{configured, mode, hint, quota}` and nothing
  else. There is no IPC channel, no method and no code path that returns the
  password, the key or the blob to the renderer.
- When no Keychain is available the store falls back to memory for the session,
  and `describe().warning` says so.
- Sessions are cached for six hours and re-proved against `/eapi/user/profile`
  after that, or on any `401`.

### 4.2 Network policy

- Only `https`, only the configured host, only the documented paths.
- Redirects are followed by hand, at most four hops, and every hop is checked
  against the blocked-host rules **before** it is fetched.
- Auth headers are attached to the configured mirror host only. A redirect to a
  file host never carries the session.
- Every call is serialised behind a 400 ms minimum gap, because the mirror's
  quota is per account and parallel searches are what spends it.
- `429` is retried twice with full jitter, then reported as `blocked` with the
  `Retry-After` it was given. `401`/`403` is `auth`. `404` is `notfound`.

### 4.3 Untrusted content

- The EAPI's JSON is never rendered as HTML. Every string is clamped and
  flattened; markup in a title is a title with markup in it.
- Cover and reader links must be `https` on a host with a dot. A
  `javascript:`, `data:` or `file:` address never becomes a button or an image.
- `openExternal` is restricted to `https` at the IPC boundary, so even a bug in
  the renderer cannot hand the OS a `file://` or `smb://` target.

### 4.4 Downloads

- The file streams to `<id>-<slug>.ext.part`, is checked against the transport's
  own `Content-Length`, then validated by signature (`%PDF`, or the `PK` header
  for EPUB), and only then renamed into place.
- The catalogue's displayed file size is **not** used as a check. It is a
  rounded label; a short read against `Content-Length` is a truncated file.
- A byte cap of 1 GiB, a free-space check with the existing headroom, and a
  cancellable abort.
- Only `pdf` and `epub` become books, because those are what this reader opens.
  Any other format is downloaded, described, and left alone.
- A file that fails validation leaves no book row and no file. A second request
  for the same id reuses the file and the row that already exist.

### 4.5 What is deliberately not protected against

The mirror can serve a file that is valid PDF structure and the wrong content,
and Flipbook will shelve it. The account's own quota and legal position are the
reader's. Nothing here attempts to detect or evade a challenge page: a challenge
is reported as `blocked` and that is the whole response.

---

## 5. How it was verified

### Unit suite — hermetic

19 tests in `test/zlib.test.js`, no network, no Keychain, no real library.

| Area | What is asserted |
| --- | --- |
| `sanitize` | ids are digits, hashes are hex, a mirror must be a public https origin; seven hostile inputs refused |
| `parse` | a search answer becomes records with a byte size; text is extracted, never sliced; `"Daily limit"` → `quota`, `"Wrong email or password"` → `auth`, a challenge page → `blocked`; the login answer keeps the credential and the quota apart |
| `client` | the documented form body and auth headers; a `429` retried once then reported; a redirect to `192.168.1.5` refused **before** the hop is fetched; a spent quota is a described failure; a download writes exactly the bytes it reported |
| `service` | the credential is stored opaquely and never read back; a download becomes exactly one book row and one file, a second request reuses both; HTML that is not a PDF is rejected and never shelved; downloads stay off when the setting is off; an id containing `../` never reaches the network |
| discovery | the connector runs only when the switch **and** the service exist; a record carries a downloadable handle and is `isOpenAccess: false`; the normaliser keeps a valid handle, drops a malformed one, and refuses a non-https reader link |
| credentials | the stored blob is one printable token; a password containing a space survives the round trip |

### Live check (opt-in)

```
ELECTRON_RUN_AS_NODE=1 npx electron tools/zlib-live.js [mirror]
```

Anonymous — no credential is needed or used. Result on `z-library.biz`:
14 checks pass. It proved the search contract end to end (492 items across 164
pages for "numerical python"), that the first record parsed with a real byte size
(1 995 851), ISBN, category and https record page, that the discovery connector
and the research normaliser carry the handle through, and that an anonymous
`/file` request is refused as `auth` — "Downloads need your Z-Library account.
Add it in Settings → Z-Library." — rather than as an empty file.

It also runs the whole discovery pipeline once — registry → connector → client →
mirror → normaliser → dedupe — with the real research service. On the first run
that returned three real records with a live handle. On a later run the mirror
answered the same request with a browser challenge, and discovery reported
`blocked` with the sentence "Z-Library asked this request to prove it is a
browser…" instead of an empty result set — which is the other half of the same
claim. Both outcomes are what the checker asserts: a described result, never a
silent empty one.

What it cannot prove: a real download. That needs an account, and the live check
never asks for one.

---

## 6. Definition of done

| Requirement | Where it is |
| --- | --- |
| Books, PDFs and articles appear in discovery | `main/research/sources/zlib.js`, gated by `enableZlib` in the registry **and** the connector |
| A result can be read in Flipbook | `Read` → `zlib:download` → validated file → `store.addBook` → the existing reader |
| A result can be downloaded to the library | `Download` → same path, no open; thumbnail, folder, tag, search, backup all apply |
| A result can be read without downloading | `Read online` → the mirror's own reader in the browser, no credential involved |
| Progress is visible | `zlib:progress` events → the button text (`Downloading 41%`) |
| The account is safe | Keychain only, no channel returns it, session proved against `/profile`, six-hour cache |
| Failures are described | `auth|blocked|invalid|notfound|network|timeout|unsupported|quota|cancelled|disabled|disk`, each with a sentence to act on |
| Nothing is duplicated | `existingAcquisition(id)` reuses one file and one book row |
| The feature can be turned off | `enableZlib` in constants, registry and connector; no requests are made when it is off |
