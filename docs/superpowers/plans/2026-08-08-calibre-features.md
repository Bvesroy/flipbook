# Calibre Features + EPUB Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let FlipBook import books from a calibre library (read-only) and read EPUBs by converting them to derived PDFs via the app's own Chromium, with full feature parity with PDFs.

**Architecture:** Two additive modules. `main/calibre.js` reads calibre's `metadata.db` read-only (better-sqlite3) and copies selected books (with tags + series metadata) into FlipBook. `main/epub.js` imports `.epub` files into the library (format='epub', no page count yet) and, on first open, paginates them: unzip → parse container/OPF/spine → build one combined HTML file → render in a hidden sandboxed BrowserWindow → `webContents.printToPDF` into a cached derived PDF that the existing pdf.js reader consumes unchanged. The renderer changes are small: an EPUB badge, an "Import from Calibre" modal, editor gating, and a preparing toast.

**Tech Stack:** Electron 31 (Chromium `printToPDF`), better-sqlite3 (readonly for calibre), `adm-zip` (new pure-JS dep), pdf-lib (page count), pdfjs-dist legacy (reader, unchanged), vanilla JS renderer, `node --test`.

## Global Constraints

- Repo root: `/Users/bves/flipbook`, branch `master`. Do NOT push, merge, or rebase. Do NOT touch the other agent's in-flight work (see Coordination section).
- **ADDITIVE-ONLY RULE for shared files**: `main/store.js`, `main/books.js`, `main.js`, `preload.js`, `renderer/library.js`, `renderer/index.html`, `renderer/styles.css` — add new functions/handlers/hooks only; never rename, delete, or restructure existing code. The other agent's plan owns `main/editor.js`, search/FTS (their Task 5.3), and the tags UI (their Phase 6).
- Reuse the existing `format TEXT NOT NULL DEFAULT 'pdf'` column on `books` as the type discriminator (`'pdf'` | `'epub'`). Do NOT add a `type` column.
- New dependency: `adm-zip` only (pure JS, no native build). All other deps already present.
- Calibre's `metadata.db` must be opened **readonly** (`new Database(libPath, { readonly: true, fileMustExist: true })`). Never write to a calibre library.
- Derived EPUB PDF page shape: landscape spread, `printToPDF({ pageSize: 'custom', pageWidth: 8.8, pageHeight: 6.25, printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } })` (inches; ≈ 844×600 CSS px @ 96dpi).
- Hidden pagination window: `show: false`, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, loads only local files, no network.
- Renderer is sandboxed; no CDN; vanilla JS; `window.showToast` is the ONLY toast helper (never reintroduce copies).
- All file writes use atomic write (tmp + rename) — reuse `writeAtomic` from `main/books.js`.
- Tests run with `node --test test/*.test.js` and must stay green after every task. Each task ends with a commit.
- EPUB books have NO page editor (rotate/delete/reorder/extract/merge) and are not merge targets.
- No partial state: malformed EPUB → throw + unlink partial files; failed pagination → no cache row, no orphan derived PDF.
- Back up to `backups/<date>-<phase>/` before finishing (final task).

## Coordination with the other agent (IMPORTANT)

Another agent is concurrently implementing `docs/superpowers/plans/2026-08-08-flipbook-electron-app.md` on this same repo (their phases 5.2, 5.3 search, 6.x tags UI/QA are still theirs). Its ledger: `/Users/bves/flipbook/.superpowers/sdd/2026-08-08-flipbook-electron-app/progress.md` (append-only; never edit their entries). Their approved spec `docs/superpowers/specs/2026-08-08-epub-support-design.md` was merged into `docs/superpowers/specs/2026-08-08-calibre-features-design.md`; this plan implements both.

- This plan OWNS: calibre import, EPUB import, EPUB pagination, store columns `paginated_path`/`paginated_at`/`series_index`, EPUB badge + editor gating, calibre modal.
- Their plan OWNS: FTS search + EPUB search indexing of derived PDFs, tags UI, menu, packaging, QA of base features.
- `main/store.js` gets a small migration + additive tag helpers (`ensureTag`, `tagBook`, `listBookTags`) — data-level only; no search/UI. If their agent has meanwhile added code to the files listed in Additive-Only, re-read the file and adapt, keeping behavior identical.

---

### Task 1: Store — new columns, migration, tag helpers

**Files:**
- Modify: `main/store.js`
- Test: `test/store.test.js`

**Interfaces:**
- Consumes: existing `createStore(dbPath)` shape, existing `format` column.
- Produces: `addBook({ title, author=null, path, coverPath=null, pageCount=null, sizeBytes=null, folderId=null, format='pdf', seriesIndex=null, paginatedPath=null, paginatedAt=null })`; `updateBook(id, patch)` additionally accepts `seriesIndex`, `paginatedPath`, `paginatedAt`; all book rows surface `series_index`, `paginated_path`, `paginated_at`; new methods `ensureTag(name) → id`, `tagBook(bookId, tagId) → bool`, `listBookTags(bookId) → string[]`. Old databases get the 3 new columns via migration.

- [ ] **Step 1: Write the failing tests**

Append to `test/store.test.js` (add `const Database = require('better-sqlite3');` and `const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');` at the top):

```js
test('new columns: defaults null and roundtrip', () => {
  const store = createStore(':memory:');
  const id = store.addBook({
    title: 'A', path: '/a.epub', pageCount: null, sizeBytes: 1, format: 'epub',
    seriesIndex: 1.5, paginatedPath: '/derived.pdf', paginatedAt: '2026-08-09T00:00:00.000Z'
  });
  const b = store.getBook(id);
  assert.equal(b.format, 'epub');
  assert.equal(b.series_index, 1.5);
  assert.equal(b.paginated_path, '/derived.pdf');
  assert.equal(b.paginated_at, '2026-08-09T00:00:00.000Z');
  const b2 = store.updateBook(id, { seriesIndex: 2.5, paginatedPath: '/x.pdf' });
  assert.equal(b2.series_index, 2.5);
  assert.equal(b2.paginated_path, '/x.pdf');
  assert.equal(store.listBooks({})[0].paginated_path, '/x.pdf');
  assert.equal(store.getRecent(5)[0].series_index, 2.5);
});

test('migrates a pre-existing books table without new columns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-store-'));
  const dbPath = path.join(dir, 'old.db');
  const raw = new Database(dbPath);
  raw.exec(`CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, path TEXT NOT NULL, page_count INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), format TEXT NOT NULL DEFAULT 'pdf'); INSERT INTO books (title, path) VALUES ('Old', '/old.pdf');`);
  raw.close();
  const store = createStore(dbPath);
  const b = store.getBook(1);
  assert.equal(b.title, 'Old');
  assert.equal(b.paginated_path, null);
  const cols = new Database(dbPath).prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  assert.ok(cols.includes('paginated_path'));
  assert.ok(cols.includes('paginated_at'));
  assert.ok(cols.includes('series_index'));
  assert.equal(store.updateBook(1, { seriesIndex: 3 }).series_index, 3);
});

test('ensureTag/tagBook/listBookTags', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 1, sizeBytes: 1 });
  const t1 = store.ensureTag('Series: X');
  const t2 = store.ensureTag('Series: X');
  assert.equal(t1, t2);
  assert.equal(store.tagBook(id, t1), true);
  assert.equal(store.tagBook(id, t1), false);
  store.tagBook(id, store.ensureTag('Philosophy'));
  assert.deepEqual(store.listBookTags(id).sort(), ['Philosophy', 'Series: X']);
  assert.deepEqual(store.listBookTags(999), []);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/store.test.js`
Expected: the 3 new tests FAIL (unknown columns / unknown methods).

- [ ] **Step 3: Implement store changes**

In `main/store.js`:

1. Add the 3 columns to the `books` table in `SCHEMA` (after the `format` line):

```js
  format TEXT NOT NULL DEFAULT 'pdf',
  paginated_path TEXT,
  paginated_at TEXT,
  series_index REAL
```

2. Add a migration helper and call it in `createStore` right after `db.exec(SCHEMA);`:

```js
function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  const addIfMissing = (name, type) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE books ADD COLUMN ${name} ${type}`);
  };
  addIfMissing('paginated_path', 'TEXT');
  addIfMissing('paginated_at', 'TEXT');
  addIfMissing('series_index', 'REAL');
}
```

3. Extend `COLUMN_MAP` with:

```js
  paginatedPath: 'paginated_path',
  paginatedAt: 'paginated_at',
  seriesIndex: 'series_index',
```

4. Extend the insert statement and `addBook` (columns + params):

```js
  const insertBook = db.prepare(`
    INSERT INTO books (title, author, path, cover_path, page_count, size_bytes, folder_id, format, paginated_path, paginated_at, series_index)
    VALUES (@title, @author, @path, @coverPath, @pageCount, @sizeBytes, @folderId, @format, @paginatedPath, @paginatedAt, @seriesIndex)
  `);
```

```js
    addBook({ title, author = null, path, coverPath = null, pageCount = null, sizeBytes = null, folderId = null, format = 'pdf', seriesIndex = null, paginatedPath = null, paginatedAt = null }) {
      const info = insertBook.run({ title, author, path, coverPath, pageCount, sizeBytes, folderId, format, paginatedPath, paginatedAt, seriesIndex });
      return Number(info.lastInsertRowid);
    },
```

5. Add tag statements near the other prepared statements:

```js
  const selectTagByName = db.prepare('SELECT id FROM tags WHERE name = ?');
  const insertTag = db.prepare('INSERT INTO tags (name) VALUES (?)');
  const insertBookTag = db.prepare('INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)');
  const selectBookTags = db.prepare('SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ? ORDER BY t.name COLLATE NOCASE');
```

6. Add methods to the returned object (before the closing `};`):

```js
    ensureTag(name) {
      const row = selectTagByName.get(name);
      if (row) return row.id;
      return Number(insertTag.run(name).lastInsertRowid);
    },

    tagBook(bookId, tagId) {
      return insertBookTag.run(bookId, tagId).changes > 0;
    },

    listBookTags(bookId) {
      return selectBookTags.all(bookId).map((r) => r.name);
    },
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/store.test.js`
Expected: all tests PASS (existing + 3 new).

- [ ] **Step 5: Commit**

```bash
git add main/store.js test/store.test.js
git commit -m "feat(store): epub/calibre columns, migration, tag helpers"
```

---

### Task 2: EPUB parser + combined-HTML builder (`main/epub.js` core)

**Files:**
- Create: `main/epub.js` (parseEpub + buildPaginationFiles only)
- Create: `test/fixtures/epub.js` (shared fixture builder — also used by Tasks 3 and 7)
- Test: `test/epub.test.js` (parser tests)

**Interfaces:**
- Consumes: `adm-zip` (install in Step 1).
- Produces: `parseEpub(epubPath) → { title, spine: [{ href, html }], coverKey, entries: Map-like object keyed by zip path, resolve(href) }` — throws `Error` if not a valid EPUB. `buildPaginationFiles(epubPath, outDir) → indexHtmlPath` — extracts every zip entry into `outDir` preserving paths, writes a combined `index.html` (spine chapters in reading order, each in a `.chapter` section with `page-break-after: always`, stylesheets inlined), returns `path.join(outDir, 'index.html')`.

- [ ] **Step 1: Install adm-zip and verify**

```bash
npm install adm-zip
node -e "console.log(require('adm-zip') ? 'adm-zip ok' : 'missing')"
```
Expected: `adm-zip ok`. `package.json` gains `adm-zip` in `dependencies`.

- [ ] **Step 2: Write the shared fixture builder**

Create `test/fixtures/epub.js`:

```js
const AdmZip = require('adm-zip');

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function buildEpubFixture(filePath, opts = {}) {
  const zip = new AdmZip();
  zip.addFile('mimetype', Buffer.from('application/epub+zip'));
  zip.addFile('META-INF/container.xml', Buffer.from(`<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`));
  zip.addFile('OEBPS/content.opf', Buffer.from(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${opts.title || 'Test Book'}</dc:title><meta name="cover" content="cover-img"/></metadata><manifest><item id="cover-img" href="cover.png" media-type="image/png"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`));
  zip.addFile('OEBPS/c1.xhtml', Buffer.from('<html><head><link rel="stylesheet" href="style.css"/></head><body><p>Chapter one</p></body></html>'));
  zip.addFile('OEBPS/c2.xhtml', Buffer.from('<html><body><p>Chapter two</p><img src="cover.png"/></body></html>'));
  zip.addFile('OEBPS/style.css', Buffer.from('p { color: red; }'));
  zip.addFile('OEBPS/cover.png', PNG_1PX);
  zip.writeZip(filePath);
}

module.exports = { buildEpubFixture, PNG_1PX };
```

- [ ] **Step 3: Write the failing parser tests**

Create `test/epub.test.js`:

```js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseEpub, buildPaginationFiles } = require('../main/epub.js');
const { buildEpubFixture } = require('./fixtures/epub.js');

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-epub-')), name);
}

test('parseEpub reads title, spine order, cover', () => {
  const f = tmpFile('book.epub');
  buildEpubFixture(f, { title: 'Human Nature' });
  const parsed = parseEpub(f);
  assert.equal(parsed.title, 'Human Nature');
  assert.equal(parsed.spine.length, 2);
  assert.equal(parsed.spine[0].href, 'OEBPS/c1.xhtml');
  assert.equal(parsed.spine[1].href, 'OEBPS/c2.xhtml');
  assert.ok(parsed.spine[0].html.includes('Chapter one'));
  assert.equal(parsed.coverKey, 'OEBPS/cover.png');
  assert.ok(parsed.entries['OEBPS/cover.png'].length > 0);
});

test('parseEpub throws on non-EPUB file', () => {
  const f = tmpFile('garbage.epub');
  fs.writeFileSync(f, 'not a zip');
  assert.throws(() => parseEpub(f), /EPUB|zip|invalid/i);
});

test('buildPaginationFiles extracts resources and combines chapters', () => {
  const f = tmpFile('book.epub');
  buildEpubFixture(f);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-out-')), 'render');
  const indexHtml = buildPaginationFiles(f, out);
  const html = fs.readFileSync(indexHtml, 'utf8');
  assert.ok(html.includes('Chapter one'));
  assert.ok(html.includes('Chapter two'));
  assert.ok(html.includes('color: red'));
  assert.ok(fs.existsSync(path.join(out, 'OEBPS', 'cover.png')));
});
```

- [ ] **Step 4: Run tests to verify they fail**

Run: `node --test test/epub.test.js`
Expected: FAIL — `Cannot find module '../main/epub.js'`.

- [ ] **Step 5: Write minimal implementation**

Create `main/epub.js`:

```js
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

function parseEpub(epubPath) {
  let entries;
  try {
    const zip = new AdmZip(epubPath);
    entries = {};
    for (const entry of zip.getEntries()) {
      if (!entry.isDirectory) entries[entry.entryName] = entry.getData();
    }
  } catch (err) {
    throw new Error('Not an EPUB: cannot read zip: ' + err.message);
  }
  const container = entries['META-INF/container.xml'];
  if (!container) throw new Error('Not an EPUB: missing META-INF/container.xml');
  const rootfile = /<rootfile[^>]*full-path="([^"]+)"/i.exec(container.toString('utf8'));
  if (!rootfile) throw new Error('Not an EPUB: container.xml has no OPF rootfile');
  const opfPath = rootfile[1];
  const opfXml = entries[opfPath].toString('utf8');
  const dir = opfPath.replace(/[^/]*$/, '');
  const resolve = (href) => path.posix.normalize(dir + href).replace(/^\.?\//, '');

  const titleMatch = /<dc:title[^>]*>([^<]*)<\/dc:title>/i.exec(opfXml);
  const title = titleMatch ? titleMatch[1].trim() : null;

  const coverMeta = /<meta\s+name="cover"\s+content="([^"]+)"/i.exec(opfXml)
    || /<meta\s+content="([^"]+)"\s+name="cover"/i.exec(opfXml);

  const manifest = {};
  const manifestRe = /<item\s+([^>]*)\/>/gi;
  let m;
  while ((m = manifestRe.exec(opfXml))) {
    const attrs = m[1];
    const id = /id="([^"]+)"/i.exec(attrs);
    const href = /href="([^"]+)"/i.exec(attrs);
    const mediaType = /media-type="([^"]+)"/i.exec(attrs);
    if (id && href) manifest[id[1]] = { href: href[1], mediaType: mediaType ? mediaType[1] : '' };
  }

  const spine = [];
  const spineRe = /<itemref[^>]*idref="([^"]+)"/gi;
  let s;
  while ((s = spineRe.exec(opfXml))) {
    const item = manifest[s[1]];
    if (!item || item.mediaType !== 'application/xhtml+xml') continue;
    const key = resolve(item.href);
    const html = entries[key];
    if (html) spine.push({ href: key, html: html.toString('utf8') });
  }

  let coverKey = null;
  if (coverMeta && manifest[coverMeta[1]]) coverKey = resolve(manifest[coverMeta[1]].href);

  return { title, spine, coverKey, entries, resolve };
}

function buildPaginationFiles(epubPath, outDir) {
  const parsed = parseEpub(epubPath);
  for (const [key, data] of Object.entries(parsed.entries)) {
    const dest = path.join(outDir, key);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  }
  const styles = new Set();
  const styleRe = /<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi;
  for (const chapter of parsed.spine) {
    let l;
    while ((l = styleRe.exec(chapter.html))) {
      const key = parsed.resolve(l[1]);
      if (parsed.entries[key]) styles.add(parsed.entries[key].toString('utf8'));
    }
  }
  const parts = [];
  for (const chapter of parsed.spine) {
    const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(chapter.html);
    parts.push(`<section class="chapter">${body ? body[1] : chapter.html}</section>`);
  }
  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
html, body { margin: 0; padding: 0; }
.chapter { page-break-after: always; }
.chapter:last-child { page-break-after: auto; }
img { max-width: 100%; }
${[...styles].join('\n')}
</style>
</head>
<body>
${parts.join('\n')}
</body>
</html>`;
  fs.writeFileSync(path.join(outDir, 'index.html'), html);
  return path.join(outDir, 'index.html');
}

module.exports = { parseEpub, buildPaginationFiles };
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test test/epub.test.js`
Expected: all PASS.

- [ ] **Step 7: Run the full suite (regression)**

Run: `node --test test/*.test.js`
Expected: all existing tests still PASS.

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json main/epub.js test/epub.test.js test/fixtures/epub.js
git commit -m "feat(epub): container/OPF parser and combined-HTML builder"
```

---

### Task 3: EPUB import (`importEpub`)

**Files:**
- Modify: `main/epub.js` (add `importEpub`)
- Modify: `main/books.js` (additive: export `unlinkIfExists`)
- Test: `test/epub.test.js` (append import tests)

**Interfaces:**
- Consumes: `parseEpub` (Task 2); `resolveBooksDir`, `placeholderCover`, `writeAtomic` from `main/books.js`; new export `unlinkIfExists`.
- Produces: `importEpub(store, srcPath, booksDir) → book row` — atomic copy into books dir as `<ts>-<uuid8>-<name>.epub`, cover extracted from OPF `cover` meta entry (bytes kept with its own extension) or `placeholderCover()` (`.png`), `store.addBook({ title: parsed.title || basename, path, coverPath, pageCount: null, sizeBytes, format: 'epub' })`; on any failure unlink written files and rethrow.

- [ ] **Step 1: Write the failing tests**

Append to `test/epub.test.js`:

```js
const { importEpub } = require('../main/epub.js');
const { resolveBooksDir, placeholderCover } = require('../main/books.js');
const { createStore } = require('../main/store.js');

test('importEpub copies book and stores epub row with cover', () => {
  const src = tmpFile('src.epub');
  buildEpubFixture(src, { title: 'Imported Title' });
  const store = createStore(':memory:');
  const booksDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-')), 'books');
  const row = importEpub(store, src, booksDir);
  assert.equal(row.format, 'epub');
  assert.equal(row.title, 'Imported Title');
  assert.equal(row.page_count, null);
  assert.ok(fs.existsSync(row.path));
  assert.ok(fs.existsSync(row.cover_path));
  assert.equal(fs.statSync(row.path).size, fs.statSync(src).size);
  assert.equal(store.listBooks({}).length, 1);
});

test('importEpub falls back to placeholder cover when no cover image', () => {
  const src = tmpFile('nofeature.epub');
  const zip = new (require('adm-zip'))();
  zip.addFile('META-INF/container.xml', Buffer.from('<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'));
  zip.addFile('OEBPS/content.opf', Buffer.from('<package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>No Cover</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>'));
  zip.addFile('OEBPS/c1.xhtml', Buffer.from('<html><body><p>hi</p></body></html>'));
  zip.writeZip(src);
  const store = createStore(':memory:');
  const booksDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-')), 'books');
  const row = importEpub(store, src, booksDir);
  assert.equal(row.title, 'No Cover');
  assert.ok(row.cover_path.endsWith('.png'));
});

test('importEpub cleans up and throws on malformed file', () => {
  const src = tmpFile('bad.epub');
  fs.writeFileSync(src, 'definitely not a zip');
  const store = createStore(':memory:');
  const booksDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-')), 'books');
  assert.throws(() => importEpub(store, src, booksDir), /EPUB/);
  assert.equal(fs.readdirSync(booksDir).length, 0);
  assert.equal(store.listBooks({}).length, 0);
});
```

Note: `importEpub` is fully synchronous (every call inside it is sync), so `assert.throws` works and `const row = importEpub(...)` is a real row. `importBook` (Task 4) is async because `importPdf` is async — awaiting a sync return value is fine.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/epub.test.js`
Expected: new tests FAIL — `importEpub is not a function` / module not exporting.

- [ ] **Step 3: Export `unlinkIfExists` from books.js**

In `main/books.js`, change the last line to:

```js
module.exports = { importPdf, removePdf, getBooksDir, placeholderCover, extractMetadata, writeAtomic, unlinkIfExists };
```

- [ ] **Step 4: Implement `importEpub` in `main/epub.js`**

Add to `main/epub.js` (imports at top: `const crypto = require('node:crypto');` and `const { resolveBooksDir, placeholderCover, writeAtomic, unlinkIfExists } = require('./books.js');`):

```js
function importEpub(store, srcPath, booksDir) {
  const dir = resolveBooksDir(booksDir);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(srcPath);
  const fallbackTitle = path.basename(srcPath, path.extname(srcPath));
  const destName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}`;
  const destPath = path.join(dir, destName);
  const written = [];
  try {
    const parsed = parseEpub(srcPath);
    let coverBytes = null;
    let coverExt = '.png';
    if (parsed.coverKey && parsed.entries[parsed.coverKey]) {
      coverBytes = parsed.entries[parsed.coverKey];
      coverExt = path.extname(parsed.coverKey).toLowerCase() || '.png';
    }
    const coverPath = path.join(dir, `${destName.replace(/\.[^.]+$/, '')}${coverExt}`);
    writeAtomic(destPath, (tmp) => fs.copyFileSync(srcPath, tmp));
    written.push(destPath);
    writeAtomic(coverPath, (tmp) => fs.writeFileSync(tmp, coverBytes || placeholderCover()));
    written.push(coverPath);
    const id = store.addBook({
      title: parsed.title || fallbackTitle,
      path: destPath,
      coverPath,
      pageCount: null,
      sizeBytes: fs.statSync(srcPath).size,
      format: 'epub'
    });
    return store.getBook(id);
  } catch (err) {
    for (const f of written) unlinkIfExists(f);
    throw err;
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test test/epub.test.js`
Expected: all PASS.

- [ ] **Step 6: Full suite + commit**

Run: `node --test test/*.test.js` — all green.

```bash
git add main/books.js main/epub.js test/epub.test.js
git commit -m "feat(epub): import EPUB into library with cover extraction"
```

---

### Task 4: Import dispatch + EPUB-aware removal (`main/books.js`)

**Files:**
- Modify: `main/books.js` (add `importBook`, extend `removePdf`)
- Test: `test/books.test.js` (append dispatch tests)

**Interfaces:**
- Consumes: `importPdf` (existing), `importEpub` (Task 3).
- Produces: `importBook(store, srcPath, booksDir) → book row` — `.epub` → `importEpub`, anything else → `importPdf`. `removePdf(store, id)` now also unlinks `book.paginated_path` (derived PDF) when set.

- [ ] **Step 1: Write the failing tests**

Append to `test/books.test.js` (add `const { buildEpubFixture } = require('./fixtures/epub.js');` at the top; the file already requires `importPdf` — switch to importing `importBook` too):

```js
test('importBook dispatches epub to epub path', async () => {
  const src = path.join(os.tmpdir(), `dispatch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.epub`);
  buildEpubFixture(src, { title: 'Dispatch Me' });
  const store = createStore(':memory:');
  const booksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-'));
  const row = await importBook(store, src, booksDir);
  assert.equal(row.format, 'epub');
  assert.equal(row.page_count, null);
  fs.rmSync(src, { force: true });
});

test('importBook dispatches pdf to existing pdf path', async () => {
  const src = path.join(os.tmpdir(), `dispatch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`);
  fs.writeFileSync(src, '%PDF-1.4\n%EOF');
  const store = createStore(':memory:');
  const booksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-'));
  const row = await importBook(store, src, booksDir);
  assert.equal(row.format, 'pdf');
  fs.rmSync(src, { force: true });
});

test('removePdf unlinks derived paginated pdf for epub', async () => {
  const src = path.join(os.tmpdir(), `rm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.epub`);
  buildEpubFixture(src);
  const store = createStore(':memory:');
  const booksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-'));
  const row = await importBook(store, src, booksDir);
  const derived = path.join(booksDir, `${row.id}-paginated.pdf`);
  fs.writeFileSync(derived, '%PDF-fake');
  store.updateBook(row.id, { paginatedPath: derived, paginatedAt: new Date().toISOString() });
  assert.equal(removePdf(store, row.id), true);
  assert.ok(!fs.existsSync(derived));
  assert.equal(store.getBook(row.id), undefined);
});
```

(The file already imports `fs`, `os`, `path`, `createStore`; add `const { importBook, removePdf } = require('../main/books.js');` — replacing the existing `importPdf, removePdf` require if you prefer — and `const { buildEpubFixture } = require('./fixtures/epub.js');`.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/books.test.js`
Expected: new tests FAIL — `importBook is not a function` / derived file still exists.

- [ ] **Step 3: Implement**

In `main/books.js`, add `importBook` above `removePdf`:

```js
async function importBook(store, srcPath, booksDir) {
  if (path.extname(srcPath).toLowerCase() === '.epub') {
    const { importEpub } = require('./epub.js');
    return importEpub(store, srcPath, booksDir);
  }
  return importPdf(store, srcPath, booksDir);
}
```

Extend `removePdf`:

```js
function removePdf(store, id) {
  const book = store.getBook(id);
  if (!book) return false;
  unlinkIfExists(book.path);
  unlinkIfExists(book.cover_path);
  unlinkIfExists(book.paginated_path);
  unlinkIfExists(`${book.path}.json`);
  return store.removeBook(id);
}
```

Update the export line to include `importBook`:

```js
module.exports = { importPdf, importBook, removePdf, getBooksDir, placeholderCover, extractMetadata, writeAtomic, unlinkIfExists };
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/books.test.js`
Expected: all PASS.

- [ ] **Step 5: Full suite + commit**

Run: `node --test test/*.test.js` — all green.

```bash
git add main/books.js test/books.test.js
git commit -m "feat(books): extension-based import dispatch, epub cleanup on remove"
```

---

### Task 5: Calibre library reader (`main/calibre.js`)

**Files:**
- Create: `main/calibre.js`
- Test: `test/calibre.test.js`

**Interfaces:**
- Consumes: better-sqlite3 (existing dep).
- Produces: `openCalibreLibrary(libPath) → db` (readonly, throws if file missing/not a DB); `listCalibreBooks(db) → [{ id, title, author, series, seriesIndex, tags: string[], formats: [{ format, name }] }]` sorted by title; `getCalibreCover(db, bookId, libRoot) → Buffer | null` (reads `<libRoot>/<books.path>/cover.jpg` when `has_cover`); `locateCalibreFiles(db, bookId, libRoot) → [{ format, filePath }]` per `data` row, file at `<libRoot>/<books.path>/<name>.<format-lower>`.

- [ ] **Step 1: Write the failing tests**

Create `test/calibre.test.js`:

```js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openCalibreLibrary, listCalibreBooks, getCalibreCover, locateCalibreFiles } = require('../main/calibre.js');
const { buildEpubFixture, PNG_1PX } = require('./fixtures/epub.js');

function buildFakeCalibre() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-calibre-'));
  const libPath = path.join(root, 'metadata.db');
  const db = new Database(libPath);
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, path TEXT, author_sort TEXT, series_index REAL, has_cover INTEGER);
    CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
    CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER, tag INTEGER);
  `);
  const folder = path.join(root, 'Unknown', 'The-Laws-of-Human-Nature (1)');
  fs.mkdirSync(folder, { recursive: true });
  buildEpubFixture(path.join(folder, 'The-Laws-of-Human-Nature.epub'));
  fs.writeFileSync(path.join(folder, 'cover.jpg'), PNG_1PX);
  db.prepare('INSERT INTO books (id, title, path, author_sort, series_index, has_cover) VALUES (1, ?, ?, ?, ?, 1)')
    .run('The-Laws-of-Human-Nature', 'Unknown/The-Laws-of-Human-Nature (1)', 'Unknown', 1.5);
  db.prepare('INSERT INTO data (id, book, format, name) VALUES (1, 1, ?, ?)').run('EPUB', 'The-Laws-of-Human-Nature');
  db.prepare('INSERT INTO authors (id, name) VALUES (1, ?)').run('Robert Greene');
  db.prepare('INSERT INTO books_authors_link (id, book, author) VALUES (1, 1, 1)').run();
  db.prepare('INSERT INTO series (id, name) VALUES (1, ?)').run('Human Nature');
  db.prepare('INSERT INTO books_series_link (id, book, series) VALUES (1, 1, 1)').run();
  db.prepare('INSERT INTO tags (id, name) VALUES (1, ?), (2, ?)').run('Philosophy', 'Self-Help');
  db.prepare('INSERT INTO books_tags_link (id, book, tag) VALUES (1, 1, 1), (2, 1, 2)').run();
  db.close();
  return { libPath, libRoot: root };
}

test('listCalibreBooks returns full metadata', () => {
  const { libPath } = buildFakeCalibre();
  const db = openCalibreLibrary(libPath);
  try {
    const books = listCalibreBooks(db);
    assert.equal(books.length, 1);
    const b = books[0];
    assert.equal(b.title, 'The-Laws-of-Human-Nature');
    assert.equal(b.author, 'Robert Greene');
    assert.equal(b.series, 'Human Nature');
    assert.equal(b.seriesIndex, 1.5);
    assert.deepEqual(b.tags, ['Philosophy', 'Self-Help']);
    assert.deepEqual(b.formats, [{ format: 'epub', name: 'The-Laws-of-Human-Nature' }]);
  } finally {
    db.close();
  }
});

test('getCalibreCover returns cover bytes', () => {
  const { libPath, libRoot } = buildFakeCalibre();
  const db = openCalibreLibrary(libPath);
  try {
    const cover = getCalibreCover(db, 1, libRoot);
    assert.ok(cover && cover.length > 0);
    assert.deepEqual(cover, PNG_1PX);
    assert.equal(getCalibreCover(db, 999, libRoot), null);
  } finally {
    db.close();
  }
});

test('locateCalibreFiles returns full path to book file', () => {
  const { libPath, libRoot } = buildFakeCalibre();
  const db = openCalibreLibrary(libPath);
  try {
    const files = locateCalibreFiles(db, 1, libRoot);
    assert.equal(files.length, 1);
    assert.equal(files[0].format, 'epub');
    assert.ok(fs.existsSync(files[0].filePath));
    assert.ok(files[0].filePath.endsWith('.epub'));
  } finally {
    db.close();
  }
});

test('openCalibreLibrary is readonly', () => {
  const { libPath } = buildFakeCalibre();
  const db = openCalibreLibrary(libPath);
  try {
    assert.throws(() => db.exec('CREATE TABLE nope (id INTEGER)'), /readonly|READONLY/i);
  } finally {
    db.close();
  }
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/calibre.test.js`
Expected: FAIL — `Cannot find module '../main/calibre.js'`.

- [ ] **Step 3: Write minimal implementation**

Create `main/calibre.js`:

```js
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function openCalibreLibrary(libPath) {
  return new Database(libPath, { readonly: true, fileMustExist: true });
}

function listCalibreBooks(db) {
  const books = db.prepare(`
    SELECT b.id, b.title, b.author_sort, b.series_index,
           s.name AS series,
           (SELECT group_concat(a.name, ', ') FROM books_authors_link bal
             JOIN authors a ON a.id = bal.author WHERE bal.book = b.id) AS author
    FROM books b
    LEFT JOIN books_series_link bsl ON bsl.book = b.id
    LEFT JOIN series s ON s.id = bsl.series
    ORDER BY b.title COLLATE NOCASE ASC
  `).all();
  const tagStmt = db.prepare(
    'SELECT t.name FROM books_tags_link btl JOIN tags t ON t.id = btl.tag WHERE btl.book = ? ORDER BY t.name COLLATE NOCASE'
  );
  const dataStmt = db.prepare('SELECT format, name FROM data WHERE book = ?');
  return books.map((b) => ({
    id: b.id,
    title: b.title,
    author: b.author || b.author_sort || null,
    series: b.series || null,
    seriesIndex: b.series_index == null ? null : Number(b.series_index),
    tags: tagStmt.all(b.id).map((r) => r.name),
    formats: dataStmt.all(b.id).map((r) => ({ format: r.format.toLowerCase(), name: r.name }))
  }));
}

function getCalibreCover(db, bookId, libRoot) {
  const book = db.prepare('SELECT path, has_cover FROM books WHERE id = ?').get(bookId);
  if (!book || !book.has_cover) return null;
  try {
    return fs.readFileSync(path.join(libRoot, book.path, 'cover.jpg'));
  } catch (err) {
    return null;
  }
}

function locateCalibreFiles(db, bookId, libRoot) {
  const book = db.prepare('SELECT path FROM books WHERE id = ?').get(bookId);
  if (!book) return [];
  const rows = db.prepare('SELECT format, name FROM data WHERE book = ?').all(bookId);
  return rows.map((r) => ({
    format: r.format.toLowerCase(),
    filePath: path.join(libRoot, book.path, `${r.name}.${r.format.toLowerCase()}`)
  }));
}

module.exports = { openCalibreLibrary, listCalibreBooks, getCalibreCover, locateCalibreFiles };
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/calibre.test.js`
Expected: all PASS.

- [ ] **Step 5: Full suite + commit**

Run: `node --test test/*.test.js` — all green.

```bash
git add main/calibre.js test/calibre.test.js
git commit -m "feat(calibre): read-only calibre library reader"
```

---

### Task 6: Calibre import orchestration (`importCalibreBooks`)

**Files:**
- Modify: `main/calibre.js` (add `importCalibreBooks`)
- Test: `test/calibre.test.js` (append import tests)

**Interfaces:**
- Consumes: `openCalibreLibrary`, `listCalibreBooks`, `locateCalibreFiles` (Task 5); `importBook` (Task 4); store `ensureTag`/`tagBook`/`updateBook` (Task 1).
- Produces: `importCalibreBooks(store, libPath, bookIds, booksDir) → book row[]` — for each id: prefer PDF file, else EPUB, else first format; `importBook` it; attach series as tag `Series: <name>` + calibre tags verbatim (skip the tag identical to the series tag); set `series_index` when present; skip unknown ids; never writes to the calibre library.

- [ ] **Step 1: Write the failing tests**

Append to `test/calibre.test.js` (add `const { importCalibreBooks } = require('../main/calibre.js');`, `const { createStore } = require('../main/store.js');`, `const { importBook } = ...` not needed — `buildFakeCalibre` from Step 1 stays in the same file):

```js
test('importCalibreBooks imports epub book with series tag and calibre tags', async () => {
  const { libPath, libRoot } = buildFakeCalibre();
  const store = createStore(':memory:');
  const booksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-'));
  const rows = await importCalibreBooks(store, libPath, [1], booksDir);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.format, 'epub');
  assert.equal(row.title, 'The-Laws-of-Human-Nature');
  assert.equal(row.series_index, 1.5);
  const tags = store.listBookTags(row.id);
  assert.deepEqual(tags.sort(), ['Philosophy', 'Self-Help', 'Series: Human Nature']);
  assert.ok(fs.existsSync(row.path));
  assert.ok(!fs.existsSync(path.join(libRoot, 'metadata.db-wal')));
});

test('importCalibreBooks prefers pdf format over epub', async () => {
  const { libPath, libRoot } = buildFakeCalibre();
  fs.writeFileSync(path.join(libRoot, 'Unknown', 'The-Laws-of-Human-Nature (1)', 'The-Laws-of-Human-Nature.pdf'), '%PDF-1.4\n%EOF');
  const db = new Database(libPath);
  db.prepare('INSERT INTO data (id, book, format, name) VALUES (2, 1, ?, ?)').run('PDF', 'The-Laws-of-Human-Nature');
  db.close();
  const store = createStore(':memory:');
  const booksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-'));
  const rows = await importCalibreBooks(store, libPath, [1], booksDir);
  assert.equal(rows[0].format, 'pdf');
});

test('importCalibreBooks skips unknown book ids', async () => {
  const { libPath } = buildFakeCalibre();
  const store = createStore(':memory:');
  const booksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-'));
  const rows = await importCalibreBooks(store, libPath, [999], booksDir);
  assert.deepEqual(rows, []);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/calibre.test.js`
Expected: new tests FAIL — `importCalibreBooks is not a function`.

- [ ] **Step 3: Implement**

Add to `main/calibre.js`:

```js
async function importCalibreBooks(store, libPath, bookIds, booksDir) {
  const db = openCalibreLibrary(libPath);
  try {
    const libRoot = path.dirname(libPath);
    const byId = new Map(listCalibreBooks(db).map((b) => [b.id, b]));
    const imported = [];
    for (const bookId of bookIds || []) {
      const meta = byId.get(Number(bookId));
      if (!meta) continue;
      const files = locateCalibreFiles(db, bookId, libRoot);
      const chosen = files.find((f) => f.format === 'pdf') || files.find((f) => f.format === 'epub') || files[0];
      if (!chosen) continue;
      const { importBook } = require('./books.js');
      const row = await importBook(store, chosen.filePath, booksDir);
      if (meta.series) {
        store.tagBook(row.id, store.ensureTag(`Series: ${meta.series}`));
      }
      for (const t of meta.tags) {
        if (meta.series && t === `Series: ${meta.series}`) continue;
        store.tagBook(row.id, store.ensureTag(t));
      }
      if (meta.seriesIndex != null) {
        store.updateBook(row.id, { seriesIndex: meta.seriesIndex });
      }
      imported.push(store.getBook(row.id));
    }
    return imported;
  } finally {
    db.close();
  }
}
```

Add `importCalibreBooks` to `module.exports`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/calibre.test.js`
Expected: all PASS.

- [ ] **Step 5: Full suite + commit**

Run: `node --test test/*.test.js` — all green.

```bash
git add main/calibre.js test/calibre.test.js
git commit -m "feat(calibre): import selected books with series and tags"
```

---

### Task 7: EPUB pagination engine (`ensurePaginated`)

**Files:**
- Modify: `main/epub.js` (add `ensurePaginated` + `defaultPrintFn`)
- Test: `test/epub.test.js` (append pagination tests with injected fake printer)

**Interfaces:**
- Consumes: `parseEpub`, `buildPaginationFiles` (Task 2); `resolveBooksDir`, `writeAtomic`, `unlinkIfExists` (books.js); pdf-lib; store `updateBook` (Task 1).
- Produces: `ensurePaginated(store, book, booksDir, { printFn } = {}) → Promise<{ path, pageCount, cached }>` — returns cached derived PDF when `book.paginated_path` exists AND `Date.parse(book.paginated_at) >= mtime(book.path)`; otherwise paginates: extract to temp dir → `printFn(epubPath, tmpRoot)` (default: hidden BrowserWindow + `printToPDF` with the 8.8×6.25in landscape shape) → atomic write `<booksDir>/<bookId>-paginated.pdf` → pdf-lib page count → `store.updateBook(book.id, { paginatedPath, paginatedAt, pageCount })`. Single-flight per book id. On failure: no cache row, unlink the just-written PDF, rethrow. `printFn` is injectable for tests; the real BrowserWindow path only runs inside Electron.

- [ ] **Step 1: Write the failing tests**

Append to `test/epub.test.js` (add `const { PDFDocument } = require('pdf-lib');` at the top):

```js
const { ensurePaginated } = require('../main/epub.js');
const { createStore } = require('../main/store.js');
const { resolveBooksDir } = require('../main/books.js');

function makeFakePrinter() {
  let calls = 0;
  const fn = async (epubPath, tmpRoot) => {
    calls++;
    buildPaginationFiles(epubPath, tmpRoot);
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    doc.addPage([612, 792]);
    return Buffer.from(await doc.save());
  };
  fn.calls = () => calls;
  return fn;
}

function epubStoreWithBook() {
  const src = tmpFile('page.epub');
  buildEpubFixture(src);
  const store = createStore(':memory:');
  const booksDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-books-')), 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const row = require('../main/epub.js').importEpub(store, src, booksDir);
  return { src, store, booksDir, row };
}

test('ensurePaginated paginates, caches, and reuses cache', async () => {
  const { src, store, booksDir, row } = epubStoreWithBook();
  const printer = makeFakePrinter();
  const r1 = await ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: printer });
  assert.equal(r1.cached, false);
  assert.equal(r1.pageCount, 2);
  assert.ok(r1.path.endsWith(`${row.id}-paginated.pdf`));
  assert.ok(fs.existsSync(r1.path));
  const after = store.getBook(row.id);
  assert.equal(after.paginated_path, r1.path);
  assert.ok(after.paginated_at);
  assert.equal(after.page_count, 2);
  const r2 = await ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: printer });
  assert.equal(r2.cached, true);
  assert.equal(r2.path, r1.path);
  assert.equal(printer.calls(), 1);
});

test('ensurePaginated re-paginates when epub file is newer than cache', async () => {
  const { src, store, booksDir, row } = epubStoreWithBook();
  const printer = makeFakePrinter();
  await ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: printer });
  const future = new Date(Date.now() + 60 * 1000);
  fs.utimesSync(src, future, future);
  const r2 = await ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: printer });
  assert.equal(r2.cached, false);
  assert.equal(printer.calls(), 2);
});

test('ensurePaginated single-flights concurrent calls', async () => {
  const { store, booksDir, row } = epubStoreWithBook();
  const printer = makeFakePrinter();
  const [a, b] = await Promise.all([
    ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: printer }),
    ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: printer })
  ]);
  assert.equal(a.path, b.path);
  assert.equal(printer.calls(), 1);
});

test('ensurePaginated failure leaves no partial state', async () => {
  const { store, booksDir, row } = epubStoreWithBook();
  const badPrinter = async () => { throw new Error('printToPDF exploded'); };
  await assert.rejects(
    ensurePaginated(store, store.getBook(row.id), booksDir, { printFn: badPrinter }),
    /printToPDF exploded/
  );
  const after = store.getBook(row.id);
  assert.equal(after.paginated_path, null);
  assert.equal(after.page_count, null);
  assert.ok(!fs.existsSync(path.join(resolveBooksDir(booksDir), `${row.id}-paginated.pdf`)));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/epub.test.js`
Expected: new tests FAIL — `ensurePaginated is not a function`.

- [ ] **Step 3: Implement**

Add to `main/epub.js` (imports at top: `const os = require('node:os');`, `const { PDFDocument } = require('pdf-lib');`, `const { resolveBooksDir, writeAtomic, unlinkIfExists } = require('./books.js');`):

```js
const inflight = new Map();

async function defaultPrintFn(epubPath, tmpRoot) {
  const indexHtml = buildPaginationFiles(epubPath, tmpRoot);
  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  try {
    await win.loadFile(indexHtml);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const pdf = await win.webContents.printToPDF({
      pageSize: 'custom',
      pageWidth: 8.8,
      pageHeight: 6.25,
      printBackground: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    });
    return Buffer.from(pdf);
  } finally {
    win.destroy();
  }
}

async function ensurePaginated(store, book, booksDir, { printFn } = {}) {
  const dir = resolveBooksDir(booksDir);
  const epubMtime = fs.statSync(book.path).mtimeMs;
  if (book.paginated_path && book.paginated_at) {
    const cacheTime = Date.parse(book.paginated_at);
    if (!Number.isNaN(cacheTime) && cacheTime >= epubMtime) {
      return { path: book.paginated_path, pageCount: book.page_count, cached: true };
    }
  }
  if (inflight.has(book.id)) return inflight.get(book.id);
  const job = (async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-epub-'));
    const pdfPath = path.join(dir, `${book.id}-paginated.pdf`);
    let pdfWritten = false;
    try {
      const printer = printFn || defaultPrintFn;
      const pdfBuffer = await printer(book.path, tmpRoot);
      writeAtomic(pdfPath, (tmp) => fs.writeFileSync(tmp, pdfBuffer));
      pdfWritten = true;
      const doc = await PDFDocument.load(pdfBuffer);
      const pageCount = doc.getPageCount();
      const now = new Date().toISOString();
      store.updateBook(book.id, { paginatedPath: pdfPath, paginatedAt: now, pageCount });
      return { path: pdfPath, pageCount, cached: false };
    } catch (err) {
      if (pdfWritten) unlinkIfExists(pdfPath);
      throw err;
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      inflight.delete(book.id);
    }
  })();
  inflight.set(book.id, job);
  return job;
}
```

Add `ensurePaginated` to `module.exports`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/epub.test.js`
Expected: all PASS. (`require('electron')` under plain Node returns a string, so the default printer is never invoked in tests.)

- [ ] **Step 5: Full suite + commit**

Run: `node --test test/*.test.js` — all green.

```bash
git add main/epub.js test/epub.test.js
git commit -m "feat(epub): paginate EPUB to derived PDF with cache and single-flight"
```

---

### Task 8: IPC + preload wiring (`main.js`, `preload.js`)

**Files:**
- Modify: `main.js`
- Modify: `preload.js`
- Test: full suite (no new tests — IPC handlers are thin wrappers, consistent with existing codebase)

**Interfaces:**
- Consumes: `importBook` (Task 4), `calibre.*` (Tasks 5–6), `ensurePaginated` (Task 7).
- Produces: IPC `books:import` (filters `pdf,epub`), `books:importFolder` (walks both extensions), `books:importPaths` (accepts both), `books:open` (EPUB → `ensurePaginated` → derived path), `books:readFile` (EPUB → reads `paginated_path`), `calibre:open`, `calibre:list(libPath)`, `calibre:import(libPath, bookIds)`; preload methods `flipbook.calibre.{open,list,import}`.

- [ ] **Step 1: Update imports in `main.js`**

Change line 6 to:

```js
const { importBook, removePdf, getBooksDir, extractMetadata, placeholderCover, writeAtomic } = require('./main/books');
```

Add after line 8:

```js
const calibre = require('./main/calibre');
const { ensurePaginated } = require('./main/epub');
```

- [ ] **Step 2: Extend the folder walker**

Rename `walkPdfs` → `walkBooks` and change its extension filter (line 38) to:

```js
    else if (entry.isFile() && /\.(pdf|epub)$/i.test(entry.name)) out.push(p);
```

Update the one call site (line 68) to `walkBooks(...)`.

- [ ] **Step 3: Update the import handlers**

`books:import` dialog filters (line 52):

```js
      filters: [{ name: 'Books', extensions: ['pdf', 'epub'] }]
```

`books:import` loop body (line 58) and `books:importFolder` (line 73): replace `importPdf(store, f, booksDir)` with `importBook(store, f, booksDir)`.

`books:importPaths` (line 84): replace the filter with:

```js
      if (!p || typeof p !== 'string' || !/\.(pdf|epub)$/i.test(p)) continue;
```

and the import call with `importBook(store, p, booksDir)`.

- [ ] **Step 4: Update `books:open` and `books:readFile`**

Replace the `books:open` handler (lines 96–100) with:

```js
  ipcMain.handle('books:open', async (e, id) => {
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    if (row.format === 'epub') {
      const pg = await ensurePaginated(store, row, booksDir);
      return { id: row.id, path: pg.path, title: row.title, pageCount: pg.pageCount, lastPage: row.last_page || 1, format: 'epub' };
    }
    return { id: row.id, path: row.path, title: row.title, pageCount: row.page_count, lastPage: row.last_page || 1, format: 'pdf' };
  });
```

Replace the `books:readFile` handler (lines 102–106) with:

```js
  ipcMain.handle('books:readFile', async (e, id) => {
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    const filePath = row.format === 'epub' ? row.paginated_path : row.path;
    if (!filePath) throw new Error('EPUB has not been paginated yet');
    return fs.promises.readFile(filePath);
  });
```

- [ ] **Step 5: Add calibre IPC handlers**

Add after the `folders:list` handler (line 95):

```js
  ipcMain.handle('calibre:open', async () => {
    const r = await dialog.showOpenDialog({
      filters: [{ name: 'Calibre Library', extensions: ['db'] }]
    });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('calibre:list', async (e, libPath) => {
    const p = expandHome(libPath);
    const db = calibre.openCalibreLibrary(p);
    try {
      const libRoot = path.dirname(p);
      return calibre.listCalibreBooks(db).map((b) => {
        const cover = calibre.getCalibreCover(db, b.id, libRoot);
        return { ...b, coverDataUrl: cover ? `data:image/jpeg;base64,${cover.toString('base64')}` : null };
      });
    } finally {
      db.close();
    }
  });
  ipcMain.handle('calibre:import', (e, libPath, bookIds) =>
    calibre.importCalibreBooks(store, expandHome(libPath), bookIds, booksDir));
```

Add the `expandHome` helper near the top of `main.js` (after the requires):

```js
function expandHome(p) {
  if (!p || typeof p !== 'string') return p;
  return p.replace(/^~(?=$|\/)/, require('os').homedir());
}
```

- [ ] **Step 6: Extend `preload.js`**

Add after the `listFolders` line:

```js
  calibre: {
    open: () => ipcRenderer.invoke('calibre:open'),
    list: (libPath) => ipcRenderer.invoke('calibre:list', libPath),
    import: (libPath, bookIds) => ipcRenderer.invoke('calibre:import', libPath, bookIds)
  },
```

- [ ] **Step 7: Verify**

Run: `node --test test/*.test.js` — all green. Then `node -c main.js && node -c preload.js` (syntax check) and `npm start` once to confirm the app launches (window opens; skip if no display available).

- [ ] **Step 8: Commit**

```bash
git add main.js preload.js
git commit -m "feat(ipc): epub-aware open/read, calibre import channels"
```

---

### Task 9: Library UI — EPUB badge, calibre modal, gating

**Files:**
- Modify: `renderer/library.js`
- Modify: `renderer/index.html`
- Modify: `renderer/styles.css`
- Test: full suite (renderer is not unit-tested in this codebase; manual QA in Task 10)

**Interfaces:**
- Consumes: `flipbook.calibre.{open,list,import}` (Task 8); `window.showToast`.
- Produces: EPUB badge + `EPUB` label on cards; editor button hidden for EPUB; drag-drop accepts `.epub`; "Preparing EPUB…" toast; "Import from Calibre" button + modal with path input (default `~/Calibre Library/metadata.db`), Load → book list (checkbox, title, author, series, format badges, cover thumbnail), Import Selected → `calibre.import`, toast result, refresh.

- [ ] **Step 1: Update the card renderer in `renderer/library.js`**

In `card(book)`:

1. Wrap the edit button in a format guard (replace lines 34–42):

```js
    if (book.format !== 'epub') {
      const ed = document.createElement('button');
      ed.className = 'del-btn ed-btn';
      ed.textContent = '✏️';
      ed.title = 'Edit pages';
      ed.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof window.openEditor === 'function') window.openEditor(book);
      });
      cov.appendChild(ed);
    }
```

2. Add the EPUB badge after the cover img block (after line 24):

```js
    if (book.format === 'epub') {
      const badge = document.createElement('span');
      badge.className = 'epub-badge';
      badge.textContent = 'EPUB';
      cov.appendChild(badge);
    }
```

3. Replace the meta line (line 48) with:

```js
    meta.textContent = book.page_count ? book.page_count + ' pages' : (book.format === 'epub' ? 'EPUB' : 'PDF');
```

4. Update `openBook` (line 56) to toast the preparing state:

```js
  async function openBook(book) {
    LIB.style.display = 'none';
    if (book.format === 'epub') window.showToast('Preparing EPUB…');
    const ok = await window.openReader(book.id);
    if (!ok) LIB.style.display = 'flex';
  }
```

5. Update the drop handler filter (line 148):

```js
    const files = [...e.dataTransfer.files].filter((f) => /\.(pdf|epub)$/i.test(f.name));
```

- [ ] **Step 2: Add the calibre modal logic to `renderer/library.js`**

Add at the top of the IIFE (after line 6):

```js
  const CALIBRE_BTN = $('calibreBtn');
  const MODAL = $('calibreModal'), CAL_PATH = $('calibrePath'), CAL_LOAD = $('calibreLoad');
  const CAL_LIST = $('calibreBooks'), CAL_IMPORT = $('calibreImport'), CAL_CANCEL = $('calibreCancel');
```

Add at the end of the IIFE (before the final `refresh();` or after it — after the drop handler is fine):

```js
  function openCalibreModal() {
    MODAL.classList.remove('hide');
    CAL_LIST.innerHTML = '';
    CAL_IMPORT.disabled = true;
  }

  async function loadCalibreBooks() {
    const libPath = CAL_PATH.value.trim();
    if (!libPath) { window.showToast('Enter the path to metadata.db'); return; }
    CAL_LIST.innerHTML = '<div class="calibre-hint">Loading…</div>';
    try {
      const books = await window.flipbook.calibre.list(libPath);
      if (books.length === 0) { CAL_LIST.innerHTML = '<div class="calibre-hint">No books found in this library</div>'; return; }
      CAL_LIST.innerHTML = '';
      const selected = new Set();
      for (const b of books) {
        const row = document.createElement('label');
        row.className = 'calibre-row';
        row.dataset.id = b.id;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.addEventListener('change', () => {
          if (cb.checked) selected.add(b.id); else selected.delete(b.id);
          CAL_IMPORT.disabled = selected.size === 0;
        });
        const cov = document.createElement('span');
        cov.className = 'calibre-cover';
        if (b.coverDataUrl) {
          const img = document.createElement('img');
          img.src = b.coverDataUrl;
          cov.appendChild(img);
        }
        const info = document.createElement('span');
        info.className = 'calibre-info';
        const fmt = b.formats.map((f) => f.format.toUpperCase()).join(' · ');
        info.textContent = `${b.title}${b.author ? ' — ' + b.author : ''}${b.series ? ' (Series: ' + b.series + ')' : ''} · ${fmt}`;
        row.appendChild(cb);
        row.appendChild(cov);
        row.appendChild(info);
        CAL_LIST.appendChild(row);
      }
    } catch (err) {
      CAL_LIST.innerHTML = '<div class="calibre-hint">Could not read library: ' + err.message + '</div>';
    }
  }

  CALIBRE_BTN.addEventListener('click', openCalibreModal);
  CAL_LOAD.addEventListener('click', loadCalibreBooks);
  CAL_CANCEL.addEventListener('click', () => MODAL.classList.add('hide'));
  MODAL.addEventListener('click', (e) => { if (e.target === MODAL) MODAL.classList.add('hide'); });
  CAL_IMPORT.addEventListener('click', async () => {
    const libPath = CAL_PATH.value.trim();
    const ids = [...CAL_LIST.querySelectorAll('input[type=checkbox]:checked')]
      .map((cb) => Number(cb.closest('label').dataset.id));
    window.showToast('Importing from Calibre…');
    try {
      const rows = await window.flipbook.calibre.import(libPath, ids);
      window.showToast(`Imported ${rows.length} book${rows.length === 1 ? '' : 's'} from Calibre`);
      MODAL.classList.add('hide');
      refresh();
    } catch (err) {
      window.showToast('Calibre import failed: ' + err.message);
    }
  });
```

Note: the ids are re-read from the checked checkboxes at click time via `cb.closest('label').dataset.id`, so each `calibre-row` label must have `row.dataset.id = b.id;` set when it is built (add it right after `row.className = 'calibre-row';` in `loadCalibreBooks`).

- [ ] **Step 3: Add markup to `renderer/index.html`**

1. Add the button after line 174 (the `importFolderBtn` button):

```html
        <button class="tb-btn" id="calibreBtn">📚 Import from Calibre…</button>
```

2. Add the modal before the closing `</body>` tag:

```html
  <div id="calibreModal" class="modal hide">
    <div class="modal-box">
      <h3>Import from Calibre</h3>
      <div class="calibre-path-row">
        <input id="calibrePath" type="text" value="~/Calibre Library/metadata.db" spellcheck="false">
        <button class="tb-btn" id="calibreLoad">Load</button>
      </div>
      <div id="calibreBooks" class="calibre-books"></div>
      <div class="modal-actions">
        <button class="tb-btn" id="calibreCancel">Close</button>
        <button class="tb-btn" id="calibreImport" disabled>Import Selected</button>
      </div>
    </div>
  </div>
```

- [ ] **Step 4: Add styles to `renderer/styles.css`**

Append:

```css
.epub-badge{position:absolute;top:6px;left:6px;background:#6c63ff;color:#fff;font-size:10px;font-weight:700;padding:2px 6px;border-radius:4px;letter-spacing:.5px;z-index:2}
.modal{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:50}
.modal-box{background:#343450;border:1px solid #4a4a6a;border-radius:10px;padding:18px;width:min(680px,92vw);max-height:80vh;display:flex;flex-direction:column;gap:12px}
.modal-box h3{margin:0;color:#fff}
.calibre-path-row{display:flex;gap:8px}
.calibre-path-row input{flex:1;background:#2b2b3e;border:1px solid #4a4a6a;border-radius:6px;color:#e2e8f0;padding:8px 10px;font-size:13px}
.calibre-books{overflow-y:auto;display:flex;flex-direction:column;gap:6px;min-height:120px}
.calibre-row{display:flex;align-items:center;gap:10px;background:#2b2b3e;border:1px solid #3a3a58;border-radius:8px;padding:8px 10px;cursor:pointer}
.calibre-row:hover{border-color:#6c63ff}
.calibre-cover{width:32px;height:48px;overflow:hidden;border-radius:3px;background:#23233a;flex:none}
.calibre-cover img{width:100%;height:100%;object-fit:cover;display:block}
.calibre-info{font-size:12px;color:#cbd5e1;line-height:1.4;min-width:0}
.calibre-hint{color:#94a3b8;font-size:13px;padding:12px;text-align:center}
.modal-actions{display:flex;justify-content:flex-end;gap:8px}
```

(The badge is positioned absolutely — make sure `.cover` has `position: relative`; if it doesn't, add it to the existing `.cover` rule in styles.css.)

- [ ] **Step 5: Verify**

Run: `node --test test/*.test.js` — all green. Launch `npm start`, open the library, confirm the Calibre button renders and the EPUB card shows the badge (manual spot check).

- [ ] **Step 6: Commit**

```bash
git add renderer/library.js renderer/index.html renderer/styles.css
git commit -m "feat(ui): EPUB badge, calibre import modal, editor gating"
```

---

### Task 10: Backup, coordination note, full QA

**Files:**
- Create: `backups/2026-08-09-calibre-phase/` (copies of changed code)
- Modify: `/Users/bves/flipbook/.superpowers/sdd/2026-08-08-flipbook-electron-app/progress.md` (append COORDINATION BLOCK ONLY)
- Test: full suite

**Interfaces:**
- Consumes: everything from Tasks 1–9.

- [ ] **Step 1: Run the full test suite**

Run: `node --test test/*.test.js`
Expected: all tests PASS (store, books, calibre, epub, editor, annotations).

- [ ] **Step 2: Back up the phase**

```bash
mkdir -p backups/2026-08-09-calibre-phase
cp -R main renderer test main.js preload.js package.json backups/2026-08-09-calibre-phase/
```

- [ ] **Step 3: Append the coordination note to the other agent's ledger**

Append (do not edit any existing lines) to `/Users/bves/flipbook/.superpowers/sdd/2026-08-08-flipbook-electron-app/progress.md`:

```markdown
## COORDINATION BLOCK (opencode agent, 2026-08-09)
Calibre Features + EPUB support (plan: docs/superpowers/plans/2026-08-08-calibre-features.md) is implemented:
- EPUB import + derived-PDF pagination (main/epub.js: importEpub, ensurePaginated, single-flight, cache via paginated_path/paginated_at)
- Calibre import (main/calibre.js: openCalibreLibrary readonly, importCalibreBooks with Series: tag + calibre tags + series_index)
- store: migration adds paginated_path/paginated_at/series_index; additive ensureTag/tagBook/listBookTags; reuse of existing format column
- books:importBook dispatches by extension; removePdf unlinks derived PDF
- IPC: calibre:open/list/import; books:open/readFile return derived PDF for EPUB
- UI: EPUB badge, calibre modal, editor gating, drag-drop .epub, 'Preparing EPUB…' toast
Still YOURS: FTS search incl. derived-PDF indexing (your Task 5.3 extension), tags UI (your Phase 6), menu/packaging/QA.
If you touch main/store.js, main/books.js, main.js, preload.js, renderer/library.js, renderer/index.html, renderer/styles.css — additive-only; re-read the calibre plan's Global Constraints first.
```

- [ ] **Step 4: Commit**

```bash
git add backups/2026-08-09-calibre-phase main main.js preload.js renderer test package.json package-lock.json
git commit -m "chore: calibre + epub feature phase backup"
```

(Note: the progress.md file is git-ignored; the coordination note lives only in that file, which is the agreed channel.)

- [ ] **Step 5: Manual QA checklist (run the app)**

Run `npm start` and verify on the user's machine:
- Import button dialog filters PDF + EPUB; drag-drop a `.epub` imports it; card shows `EPUB` badge + `EPUB` label.
- Click the EPUB card → "Preparing EPUB…" toast → reader shows landscape spreads; page count appears after first open.
- Reopen the same EPUB → instant (cached). Progress resumes; bookmarks/notes work.
- Editor button is absent on EPUB cards; present on PDFs.
- "Import from Calibre…" → default path `~/Calibre Library/metadata.db` → Load lists the library with covers → select a book → Import Selected → toast + row appears with tags/series.
- Import a corrupt `.epub` → error toast, nothing stale in the library.
