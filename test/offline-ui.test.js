// test/offline-ui.test.js
// End-to-end coverage for "Make Available Offline" through the real renderer:
// the context menu, the download, the persisted state, removal, and reading the
// downloaded copy back with no network available.
//
// Run with: npm run test:electron
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('offline UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

  /** Build a small valid PDF so pdf.js can actually open it. */
  function tinyPdf() {
    const objects = [];
    objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    objects.push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
    objects.push(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n'
    );
    const stream = 'BT /F1 18 Tf 20 200 Td (Offline) Tj ET';
    objects.push(`4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
    objects.push('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

    let body = '%PDF-1.4\n';
    const offsets = [];
    for (const o of objects) {
      offsets.push(body.length);
      body += o;
    }
    const xrefAt = body.length;
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
    return Buffer.from(body, 'latin1');
  }

  let win;
  let server;
  let baseUrl;
  const payload = tinyPdf();

  /** A local HTTP server standing in for the cloud share. */
  async function startServer() {
    server = http.createServer((req, res) => {
      if (req.url.startsWith('/book.pdf')) {
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-length': String(payload.length)
        });
        res.end(payload);
        return;
      }
      res.writeHead(404).end('no');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();

    const rendererErrors = [];
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => {
      if (level >= 2) rendererErrors.push(msg);
    });
    await wait(1400);

    const run = async (code) => {
      try {
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        throw err;
      }
    };
    return run;
  }

  let js;
  let bookId;

  test('offline availability through the UI', async (t) => {
    await startServer();
    js = await bootRenderer();

    // Add a cloud book pointing at the local server, as the "From a Link…"
    // flow does, then refresh the library so the row exists in the renderer.
    const added = await js(`
      const res = await window.flipbook.addStreamLinks(['${'${baseUrl}'}/book.pdf']);
      await window.Store.navigate('all');
      await window.Library.refresh();
      return res;
    `.replace('${baseUrl}', baseUrl));
    assert.ok(added && added.added && added.added.length === 1, 'the cloud book was added');
    bookId = added.added[0].id;

    await t.test('a cloud book starts online only and offers Make Available Offline', async () => {
      const state = await js(`
        const book = window.Store.state.books.find((b) => b.id === \${0});
        return {
          state: window.Offline.stateOf(book),
          items: window.Offline.menuItemsFor(book).map((i) => i.label)
        };
      `.replace(/\$\{0\}/g, bookId));
      assert.equal(state.state, 'online');
      assert.deepEqual(state.items, ['Make Available Offline']);
    });

    await t.test('the context menu shows the offline action for a cloud book', async () => {
      // Render the "all books" grid explicitly: the menu is bound to a card, so
      // the card has to exist in the current view before it can be right-clicked.
      const labels = await js(`
        await window.Store.navigate('all');
        await window.Library.refresh();
        const book = window.Store.state.books.find((b) => b.id === \${0});
        if (!book) return null;
        // Open the real menu through the same path a right-click uses.
        const card = document.querySelector('.book[data-id="\${0}"]') || document.querySelector('.bookrow[data-id="\${0}"]');
        if (!card) return null;
        card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 200 }));
        await new Promise((r) => setTimeout(r, 120));
        const menu = document.querySelector('.popover--context');
        return menu ? [...menu.querySelectorAll('.menuitem')].map((b) => b.textContent.trim()) : null;
      `.replace(/\$\{0\}/g, bookId));
      assert.ok(labels, 'the context menu opened');
      assert.ok(
        labels.some((l) => l.includes('Make Available Offline')),
        'the menu offers Make Available Offline'
      );
    });

    await t.test('make available offline downloads the file to the offline directory', async () => {
      const result = await js(`
        const book = window.Store.state.books.find((b) => b.id === \${0});
        await window.Offline.makeAvailable(book);
        const fresh = await window.flipbook.offline.status(\${0});
        const dir = await window.flipbook.offline.dir();
        return { fresh, dir };
      `.replace(/\$\{0\}/g, bookId));

      assert.equal(result.fresh.state, 'complete', 'the row records a complete copy');
      assert.equal(result.fresh.availability, 'offline');
      assert.ok(result.fresh.path, 'the copy has a path');
      assert.ok(
        result.fresh.path.startsWith(result.dir),
        'the copy lives in the dedicated offline directory'
      );
      assert.equal(fs.existsSync(result.fresh.path), true, 'the file exists on disk');
      assert.match(result.dir, /\.flipbook[\\/]offline$/, 'the directory is .flipbook/offline');
    });

    await t.test('the state becomes Available offline with a remove action', async () => {
      const state = await js(`
        await window.Library.refresh();
        const book = window.Store.state.books.find((b) => b.id === \${0});
        return {
          state: window.Offline.stateOf(book),
          label: window.Offline.labelFor(window.Offline.stateOf(book)),
          items: window.Offline.menuItemsFor(book).map((i) => i.label)
        };
      `.replace(/\$\{0\}/g, bookId));
      assert.equal(state.state, 'offline');
      assert.equal(state.label, 'Available offline');
      assert.ok(state.items.includes('Remove Offline Copy'));
    });

    await t.test('the downloaded copy opens without the network', async () => {
      // Stop the server first: any read that streamed would now fail, so
      // opening successfully proves the bytes came from disk.
      await new Promise((r) => server.close(r));

      const opened = await js(`
        const before = await window.flipbook.openBook(\${0});
        const ok = await window.Reader.openBook(\${0});
        return { via: before.readVia, availability: before.availability, ok, pages: window.Reader.pageCount?.() ?? null };
      `.replace(/\$\{0\}/g, bookId));
      assert.equal(opened.via, 'offline-copy', 'the reader is told to read the offline copy');
      assert.equal(opened.availability, 'offline');
      assert.equal(opened.ok, true, 'the book opened with the server down');
    });

    await t.test('removing the copy keeps the cloud entry and reverts to online only', async () => {
      const res = await js(`
        const book = window.Store.state.books.find((b) => b.id === \${0});
        const r = await window.flipbook.offline.remove(\${0});
        await window.Library.refresh();
        const fresh = window.Store.state.books.find((b) => b.id === \${0});
        return {
          freed: r.freed,
          stillThere: !!fresh,
          state: window.Offline.stateOf(fresh),
          remoteUrl: fresh && fresh.remote_url,
          copyExists: \${1}
        };
      `.replace(/\$\{0\}/g, bookId).replace(/\$\{1\}/g, 'false'));
      assert.ok(res.freed > 0, 'bytes were freed');
      assert.equal(res.stillThere, true, 'the library entry survives');
      assert.equal(res.state, 'online', 'the book reverts to online only');
      assert.ok(res.remoteUrl, 'the cloud link is untouched');
    });

    await t.test('offline usage reports nothing held after removal', async () => {
      const usage = await js(`return await window.flipbook.offline.usage();`);
      assert.equal(usage.count, 0);
    });

    // Clean up the row this test created so repeated runs start clean.
    await js(`await window.flipbook.removeBook(\${0}); return true;`.replace(/\$\{0\}/g, bookId));
  });
}
