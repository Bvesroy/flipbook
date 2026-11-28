# Wikipedia: search and import

The Wikipedia pane searches the encyclopedia and imports the article you pick as an
ordinary book. Nothing here is a cached catalogue and nothing ships as a fixture: the
text is fetched from the MediaWiki API, and the PDF is rendered on this machine.

---

## 1. The pane

**Discovery → Wikipedia** (sidebar entry `data-discovery="wiki"`, third pane on the
hub rail). Four things, in this order:

| Element | What it is |
| --- | --- |
| Search field | One query, sent to `action=query&generator=search`. One character is refused with a sentence before any request is made. |
| Result rows | Title, the article's own one-sentence extract, its word count, and its language host. Ranked by MediaWiki's own relevance order (`index`). |
| Preview | Clicking a title fetches the article and shows the first 2000 characters plus the canonical address and the full character count — the honest size of what an import would take. |
| Actions per row | **Import** (render to PDF and file it), **Preview**, **Open** (the address in the embedded browser). After an import the row offers **Read** instead. |

The pane's empty state is a sentence, not a spinner, and a failure is main's own
sentence: "Wikipedia could not be reached. Check the connection and try again."

## 2. What an import produces

A real PDF, then the ordinary import path:

```
main/wikipedia/client.js   MediaWiki API  →  { pageid, title, url, lang, text }
main/wikipedia/pdf.js      text           →  PDF bytes (pdf-lib, no browser, no service)
main/wikipedia/index.js    bytes          →  a file in its own temp directory
main/ipc.js                file           →  importPdf(store, file, booksDir)
```

`importPdf` is the same function the Import… button uses, so the result has a real
page count, a real cover thumbnail, a row in the library and the normal reader. The
temp directory is removed once the library has its own copy.

Page one of the PDF carries the article's title, "From Wikipedia, the free
encyclopedia (lang)", the retrieval date and the canonical URL; every page carries
`Flipbook · Wikipedia · CC BY-SA 4.0` and `n / total`. `== Section ==` markers from
the API become bold section headings. Text is restricted to the WinAnsi repertoire,
transliterated where an ASCII form exists and replaced with `?` otherwise, so a
sentence is never silently dropped.

**What it does not do:** images, infoboxes, tables, reference lists as formatted
blocks, or any summarisation. `prop=extracts&explaintext` returns prose only. An
article whose text is longer than 400 000 characters is truncated and the API layer
reports `truncated: true`.

## 3. Identity and deduplication

An article's identity is `${lang}:${pageid}` (`en:6678`), stored in `remote_id` with
the canonical URL in `remote_url` and `remote_provider = 'wikipedia'`. Importing the
same article twice — including through a redirect, which resolves to the same page
id — returns the existing row with `created: false` instead of shelving a duplicate.

## 4. IPC

| Channel | Input | Answer |
| --- | --- | --- |
| `wikipedia:search` | `{ query, limit ≤ 30, lang }` | `{ ok, query, lang, results[] }` |
| `wikipedia:article` | `{ title, lang }` | `{ ok, article: { pageid, title, url, lang, textLength, truncated, preview } }` |
| `wikipedia:import` | `{ title, lang, folderId? }` | `{ ok, book, created, bytes }` |
| `wikipedia:status` | — | `{ ok, available, engine, needsKey: false, pdf }` |

Failures are values, never exceptions across IPC: `{ ok: false, code, error }` where
`code` is one of `invalid`, `network`, `ratelimited`, `refused`, `notfound`, `empty`.
The renderer sends a query or a title and never a path, a filename or a hostname; a
`lang` that is not a language tag falls back to `en` before it can become a hostname.

## 5. Tests

- `npm run test:wikipedia` — 10 cases with an injected `fetch`: the one-character
  refusal (which must not reach the network), ranking and https thumbnail upgrade,
  the not-found sentence, the network sentence, the language guard, a real `%PDF-`
  file with its title and page count, pagination on a long article, the empty-render
  refusal, and the filename sanitiser.
- `npm run test:discovery` — drives the pane in a real Electron window: the rail
  position, the search field, the empty-state sentence, the one-character refusal
  and the bridge's closed surface.
