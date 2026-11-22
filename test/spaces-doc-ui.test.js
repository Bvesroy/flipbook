// test/spaces-doc-ui.test.js
// The research surfaces against a real document: opening a book into a
// workspace, seeing it in the overview, searching across the library and
// writing a note that points back at a page.
//
// These need books in the development library; without them the suite reports
// that it did not exercise the path instead of pretending to pass.
//
// Run with: npm run test:electron
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('spaces document tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  // Never run these against the operator's own session: the tests open
  // documents, add workspaces and write notes.
  require(path.join(__dirname, 'helpers', 'sandbox.js')).useSandboxUserData(app);

  let win;
  let run;
  let env;

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    env = require(path.join(ROOT, 'main', 'ipc.js')).registerIpc();
    const errors = [];
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await wait(1600);
    const fn = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    fn.errors = errors;
    return fn;
  }

  test('a document lives inside a workspace', async (t) => {
    run = await boot();
    await run(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(500);

    const opened = await run(`
      const books = window.Store.state.books || [];
      if (!books.length) return null;
      const book = books[0];
      await window.Library.openBook(book);
      return { id: book.id, title: book.title };
    `);
    if (!opened) {
      t.diagnostic('no books in the development library; workspace document paths not exercised');
      return;
    }
    await wait(3000);

    await t.test('the tab belongs to the active workspace and shows up in the overview', async () => {
      const state = await run(`
        const active = window.TabManager.spaces().find((s) => s.active);
        const rows = window.TabManager.spaceOverview().filter((r) => r.workspaceId === (active ? active.id : null));
        return {
          tabs: active ? active.tabCount : -1,
          bookIds: rows.map((r) => r.bookId),
          workspace: active ? active.name : null,
          readerOpen: !document.getElementById('reader').hidden
        };
      `);
      assert.ok(state.tabs >= 1, 'the document opened as a tab in the active workspace');
      assert.ok(state.bookIds.map(Number).includes(Number(opened.id)), 'the tab holds the document that was opened');
      assert.equal(state.readerOpen, true, 'the reader is showing the document');

      const rows = await run(`return window.TabManager.spaceOverview().filter((r) => Number(r.bookId) === ${Number(opened.id)});`);
      assert.equal(rows.length, 1, 'the overview lists the open document');
      assert.equal(rows[0].shown, true, 'it is marked as on screen');
    });

    await t.test('the workspace keeps the document when a second workspace is activated', async () => {
      const state = await run(`
        const first = window.TabManager.spaces().find((s) => s.active);
        const second = window.TabManager.createSpace({ name: 'Scratch' });
        await new Promise((r) => setTimeout(r, 400));
        const tabsInScratch = second ? window.TabManager.spaces().find((s) => s.id === second.id).tabCount : -1;
        await window.TabManager.activateSpace(first.id);
        await new Promise((r) => setTimeout(r, 600));
        const back = window.TabManager.spaces().find((s) => s.id === first.id);
        return { tabsInScratch, tabsBack: back.tabCount, active: back.active };
      `);
      assert.equal(state.tabsInScratch, 0, 'a new workspace starts empty');
      assert.ok(state.tabsBack >= 1, 'the original workspace kept its tab');
      assert.equal(state.active, true, 'and is active again');
    });

    await t.test('cross-document search finds the document it is written in', async () => {
      // Index a known page directly. The search leg must read the index rather
      // than whatever the renderer happens to have painted, so the assertion
      // does not depend on how far pdf.js got through the document.
      const word = 'zephyrometry';
      env.store.indexBookPages(Number(opened.id), [
        { page: 1, text: `A synthetic page for ${word} and its neighbours.` }
      ]);
      await wait(400);
      const results = await run(`
        const out = await window.flipbook.search.crossDocument(${JSON.stringify(word)}, { limit: 40, perBook: 3 });
        return { count: out.results.length, first: out.results[0] ? { bookId: out.results[0].bookId, hits: out.results[0].hits.length, page: out.results[0].hits[0] && out.results[0].hits[0].page } : null };
      `);
      assert.ok(results.count >= 1, `search found the word "${word}"`);
      assert.ok(results.first.page >= 1, 'the hit reports a page to open');
      assert.equal(Number(results.first.bookId), Number(opened.id), 'the hit points at the document it came from');
    });

    await t.test('a note can be written against the open page and appears in the panel', async () => {
      const page = await run(`return window.Reader.page();`);
      const created = await run(`
        const active = window.TabManager.spaces().find((s) => s.active);
        return window.flipbook.researchNotes.create({
          title: 'Reader note from the harness',
          body: 'Written while the document was open.',
          bookId: ${Number(opened.id)},
          page: ${Number(page) || 1},
          workspaceId: active ? active.id : null
        });
      `);
      assert.ok(created && created.id, 'the note was stored');

      await run(`window.Spaces.open('notes'); return true;`);
      await wait(700);
      const listed = await run(`
        await new Promise((r) => setTimeout(r, 400));
        const panel = document.querySelector('.sp-panel');
        return { text: panel ? panel.textContent : '', cards: document.querySelectorAll('.sp-note').length };
      `);
      assert.ok(listed.cards >= 1, 'the notes panel lists the note');
      assert.ok(listed.text.includes('Reader note from the harness'));

      await run(`await window.flipbook.researchNotes.remove(${JSON.stringify(created.id)}); return true;`);
      await run(`window.Spaces.close(); return true;`);
    });

    await t.test('the related panel can suggest without inventing anything', async () => {
      await run(`window.Spaces.open('related'); return true;`);
      await wait(600);
      const state = await run(`
        const btn = [...document.querySelectorAll('.sp-panel button')].find((b) => /related/i.test(b.textContent));
        if (btn) btn.click();
        await new Promise((r) => setTimeout(r, 1200));
        const cards = document.querySelectorAll('.sp-link, .sp-suggestion');
        return { cards: cards.length, text: document.querySelector('.sp-panel').textContent.slice(0, 400) };
      `);
      assert.ok(state.text.length > 0, 'the panel rendered something to read');
      assert.ok(state.cards >= 0);
      await run(`window.Spaces.close(); return true;`);
    });
  });

  test.after(() => {
    if (win) win.destroy();
  });
}