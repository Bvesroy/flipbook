// tools/wikipedia-check.js
//
// One live pass over the Wikipedia import, in a throwaway user directory, in a
// real renderer: search, read a preview, import, and read the row back out of
// the library. Nothing is left behind — the sandbox directory is removed on exit
// and your own library is untouched.
//
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox --disable-gpu tools/wikipedia-check.js [query]
//
// Exit code 0 means the article reached the library with a page count, a cover
// and its source address. Any other code prints the sentence that stopped it.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const FLAG = process.argv.find((arg) => arg.startsWith('--query='));
// Electron's argv includes the script itself; that is not a query.
const POSITIONAL = process.argv.slice(2).find((arg) => !arg.startsWith('-') && !arg.endsWith('.js'));
const QUERY = (FLAG ? FLAG.slice('--query='.length) : POSITIONAL) || 'quantum computing';

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-wikipedia-check-'));
app.setName('flipbook');
app.setPath('userData', sandbox);

function finish(code, payload) {
  if (payload) console.log(JSON.stringify(payload, null, 2));
  BrowserWindow.getAllWindows().forEach((win) => win.destroy());
  fs.rmSync(sandbox, { recursive: true, force: true });
  setTimeout(() => app.exit(code), 200);
}

app.whenReady().then(async () => {
  const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
  registerIpc({ quiet: true });

  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 1200));
  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

  try {
    const started = Date.now();
    const found = await js(`return window.flipbook.wikipedia.search({ query: ${JSON.stringify(QUERY)}, limit: 5 })`);
    if (!found || found.ok !== true) {
      console.error('search refused:', found && found.error);
      return finish(1, { query: QUERY, error: found });
    }
    console.log(`search "${QUERY}" → ${found.results.length} results in ${Date.now() - started} ms`);
    for (const row of found.results) console.log(`  · ${row.title}${row.wordcount ? ` (${row.wordcount} words)` : ''}`);

    const target = found.results[0];
    if (!target) return finish(1, { query: QUERY, error: 'no results to import' });

    const preview = await js(`return window.flipbook.wikipedia.article({ title: ${JSON.stringify(target.title)} })`);
    if (!preview || preview.ok !== true) {
      console.error('preview refused:', preview && preview.error);
      return finish(1, { title: target.title, error: preview });
    }
    console.log(`preview "${preview.article.title}" → ${preview.article.textLength} characters, ${preview.article.url}`);

    const importStarted = Date.now();
    const imported = await js(`return window.flipbook.wikipedia.importArticle({ title: ${JSON.stringify(target.title)} })`);
    if (!imported || imported.ok !== true) {
      console.error('import refused:', imported && imported.error);
      return finish(1, { title: target.title, error: imported });
    }
    const book = imported.book;
    console.log(`import → book #${book.id} "${book.title}" in ${Date.now() - importStarted} ms · ${book.pageCount || book.page_count} pages · ${imported.bytes} bytes · created=${imported.created}`);

    const all = await js(`return window.flipbook.libraryAll({})`);
    const rows = Array.isArray(all) ? all : (all && all.books) || [];
    const inLibrary = rows.find((row) => Number(row.id) === Number(book.id));
    const again = await js(`return window.flipbook.wikipedia.importArticle({ title: ${JSON.stringify(target.title)} })`);

    const checks = {
      'the book is in the library list': !!inLibrary,
      'it has a page count': Number(inLibrary && (inLibrary.pageCount || inLibrary.page_count)) > 0,
      'it has a cover': !!(inLibrary && (inLibrary.coverPath || inLibrary.cover_path)),
      'it keeps the source address': /wikipedia\.org/.test(String(inLibrary && (inLibrary.remoteUrl || inLibrary.remote_url))),
      'it is marked as a wikipedia row': String(inLibrary && (inLibrary.remoteProvider || inLibrary.remote_provider)) === 'wikipedia',
      'a second import reuses the row': !!(again && again.ok === true && again.created === false && Number(again.book.id) === Number(book.id))
    };
    for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
    const failed = Object.values(checks).some((ok) => !ok);
    finish(failed ? 1 : 0, { query: QUERY, book: { id: book.id, title: book.title }, checks });
  } catch (err) {
    console.error('check failed:', err && err.message);
    finish(1, { error: err && err.message });
  }
});
