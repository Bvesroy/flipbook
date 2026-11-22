// test/import-ui.test.js
// Import, driven through the live renderer with a throwaway library.
//
// This exists because "import failed" with no reason is indistinguishable from
// a broken app, and because the drop path has a case the panel path does not:
// a File can arrive with no resolvable location. The previous behaviour of that
// case was to report "0 imported, 0 failed" — a message about nothing.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/import-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Import UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow, dialog } = require('electron');
  const { PDFDocument } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-import-ui-'));
  app.setPath('userData', sandbox);

  async function makePdf(target, pages = 2, label = '') {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i += 1) {
      const page = doc.addPage([200, 300]);
      page.drawText(`Page ${i + 1}`, { x: 20, y: 150 });
      // Two fixtures with the same page count are byte-identical otherwise, and
      // the library dedupes on content — which is correct, and useless for a
      // test that expects a new book.
      if (label) page.drawText(label, { x: 20, y: 120 });
    }
    fs.writeFileSync(target, await doc.save());
    return target;
  }

  async function boot(pickPaths) {
    if (!app.isReady()) await app.whenReady();
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: pickPaths });
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });
    const errors = [];
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1400);
    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    return { win, js, errors };
  }

  /**
   * The toast the person actually reads, as an expression.
   *
   * A comma expression rather than statements, so it can sit inside an object
   * literal in the injected source without becoming a syntax error.
   */
  const toastList = (ms = 1200) =>
    `(await new Promise((r) => setTimeout(r, ${ms})), [...document.querySelectorAll('.toast')].map((el) => el.textContent.trim()))`;

  test('import, through the panel and through a drop', async (t) => {
    const book = path.join(sandbox, 'Selected Book.pdf');
    await makePdf(book);
    const notPdf = path.join(sandbox, 'notes.txt');
    fs.writeFileSync(notPdf, 'not a book');

    const { js, errors } = await boot([book]);

    await t.test('choosing a file in the panel imports it and says so', async () => {
      const state = await js(`
        await window.Library.importBooks();
        return { toasts: ${toastList()}, books: (await window.flipbook.listBooks({})).map((x) => x.title) };
      `);
      assert.ok(state.toasts.some((line) => /Imported 1 book/.test(line)), `toasts: ${JSON.stringify(state.toasts)}`);
      assert.deepEqual(state.books, ['Selected Book']);
    });

    await t.test('importing the same file again reuses the row instead of duplicating it', async () => {
      const result = await js(`
        const res = await window.flipbook.importPaths(${JSON.stringify(book)});
        return { imported: res.imported.length, failed: res.failed, errors: res.errors };
      `);
      assert.equal(result.imported, 1);
      assert.equal(result.failed, 0);
      const titles = await js(`const b = await window.flipbook.listBooks({}); return b.map((x) => x.title);`);
      assert.deepEqual(titles, ['Selected Book'], `still one book, got ${JSON.stringify(titles)}`);
    });

    await t.test('a file with no location is reported, not counted as nothing', async () => {
      const result = await js(`
        const file = new File([new Uint8Array([37, 80, 68, 70])], 'FromAnotherApp.pdf', { type: 'application/pdf' });
        const res = await window.flipbook.importPaths(file);
        const dt = new DataTransfer();
        dt.items.add(file);
        document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        return { res, toasts: ${toastList()} };
      `);
      assert.equal(result.res.failed, 1, 'a failure is counted');
      assert.equal(result.res.imported.length, 0);
      assert.match(String(result.res.errors[0].message), /without a location/i);
      assert.ok(
        result.toasts.some((line) => /Import failed: .*without a location/i.test(line)),
        `the reason reaches the toast: ${JSON.stringify(result.toasts)}`
      );
    });

    await t.test('dropping a file that is not a PDF says why instead of doing nothing', async () => {
      const toasts = await js(`
        const dt = new DataTransfer();
        dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
        document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        return ${toastList()};
      `);
      assert.ok(toasts.some((line) => /Only PDFs/.test(line)), JSON.stringify(toasts));
    });

    await t.test('a name too long for the filesystem is imported instead of refused', async () => {
      // The reported failure, as a name: a catalogue download spells out the
      // title, the authors, the year, the publisher and a content hash.
      const long = path.join(
        sandbox,
        "Laser-induced melting of two-dimensional dusty plasma system -- E_ V_ Vasilieva & O_ F_ Petrov & M_ M_ Vasiliev -- 2020 -- Nature Publishing Group UK -- fe324b3f9b529efcf3e225be88c734c5 -- Anna's Archive.pdf"
      );
      assert.ok(Buffer.byteLength(path.basename(long)) > 200, 'the name really is long');
      await makePdf(long, 1);
      const state = await js(`
        await window.flipbook.importPaths(${JSON.stringify(long)});
        const books = await window.flipbook.listBooks({});
        const last = books.find((b) => /Laser-induced/.test(b.title));
        return { failed: 0, title: last && last.title, path: last && last.path };
      `);
      assert.ok(state.title, 'the book is in the library');
      assert.equal(state.title.slice(0, 14), 'Laser-induced ');
      const name = path.basename(state.path);
      assert.ok(Buffer.byteLength(name) <= 255, `stored name is ${Buffer.byteLength(name)} bytes`);
      assert.ok(fs.existsSync(state.path), 'and the file is on disk');
    });

    await t.test('a drop still imports while a book is open', async () => {
      const opened = await js(`
        const books = await window.flipbook.listBooks({});
        const ok = await window.Library.openBook(books[0]);
        return { ok, isOpen: window.Reader.isOpen() };
      `);
      assert.equal(opened.isOpen, true, 'the reader really is open');

      const second = path.join(sandbox, 'Dropped While Reading.pdf');
      await makePdf(second, 1, 'Dropped while reading');
      const result = await js(`
        const res = await window.flipbook.importPaths(${JSON.stringify(second)});
        return { imported: res.imported.map((b) => b.title), failed: res.failed };
      `);
      assert.deepEqual(result.imported, ['Dropped While Reading']);
      assert.equal(result.failed, 0);
      const stillOpen = await js(`return window.Reader.isOpen();`);
      assert.equal(stillOpen, true, 'and the open book was not disturbed');
    });

    await t.test('importing the same bytes again reuses the book instead of shelving a duplicate', async () => {
      const before = await js(`const books = await window.flipbook.listBooks({}); return books.map((b) => [b.id, b.title]);`);
      const copy = path.join(sandbox, 'Selected Book (download again).pdf');
      fs.copyFileSync(book, copy);
      const res = await js(`
        const out = await window.flipbook.importPaths(${JSON.stringify(copy)});
        const books = await window.flipbook.listBooks({});
        return { imported: out.imported.map((b) => [b.id, b.title]), total: books.length };
      `);
      assert.equal(res.total, before.length, 'the library did not grow');
      const original = before.find(([id]) => id === (res.imported[0] || [])[0]);
      assert.ok(original, 'the import answered with the book that was already there');
      assert.equal(original[1], 'Selected Book');
    });

    await t.test('a file that is not there is described, not swallowed', async () => {
      const result = await js(`
        const res = await window.flipbook.importPaths('/tmp/definitely-not-here-${Date.now()}.pdf');
        return { failed: res.failed, message: res.errors[0] && res.errors[0].message };
      `);
      assert.equal(result.failed, 1);
      assert.match(String(result.message), /no longer at that location/i);
    });

    await t.test('the renderer logged no errors across the whole import run', () => {
      const real = errors.filter((line) => !/Autofill|DevTools|Electron Security Warning|SetApplicationIsDaemon/i.test(line));
      assert.deepEqual(real, [], real.join('\n'));
    });
  });
}
