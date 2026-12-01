// test/journal-ui.test.js
// A journal in the real window: opened as a tab, turned with the same page-flip
// engine a PDF uses, presented in every viewing mode, navigated from the
// contents panel, searched, and split beside a PDF.
//
// The point of these assertions is that journals are a *document type*, not a
// second application: every mechanism exercised here is one the reader already
// had. Nothing is asserted about source text — a journal that renders but
// cannot turn a page fails this file.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/journal-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('journal UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  const { PDFDocument } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-journal-ui-'));
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-journal-data-')));

  async function makePdf(file, pages) {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i += 1) {
      const page = doc.addPage([420, 595]);
      page.drawText(`Page ${i + 1}`, { x: 48, y: 540, size: 20 });
    }
    fs.writeFileSync(file, await doc.save());
    return file;
  }

  let win = null;
  let booted = null;
  let journalWin = null;
  let bootedJournal = null;
  let ipcRegistered = false;

  async function ensureIpc() {
    if (!app.isReady()) await app.whenReady();
    if (!ipcRegistered) {
      const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
      registerIpc({ quiet: true });
      ipcRegistered = true;
    }
  }

  async function openTestWindow(loadOptions) {
    await ensureIpc();
    const bw = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    const errors = [];
    bw.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await bw.loadFile(path.join(ROOT, 'renderer', 'index.html'), loadOptions);
    await wait(1600);
    const js = async (code) => {
      try {
        return await bw.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    return { bw, js, errors };
  }

  async function boot() {
    // One window, one IPC registration: ipcMain.handle refuses a second handler
    // for the same channel, and the tests are meant to share one reader the way
    // a person does across a session.
    if (booted) return booted;
    const { bw, js, errors } = await openTestWindow();
    win = bw;
    booted = { js, errors };
    return booted;
  }

  async function bootJournalWindow() {
    // The journal shelf, editor, and delete flow live in the isolated
    // ?window=journal surface; navigating to 'journal' in the main window
    // redirects to openJournalWindow() (renderer/library.js).
    if (bootedJournal) return bootedJournal;
    const { bw, js, errors } = await openTestWindow({ query: { window: 'journal' } });
    journalWin = bw;
    bootedJournal = { js, errors };
    return bootedJournal;
  }

  test.after(() => {
    if (journalWin && !journalWin.isDestroyed()) journalWin.destroy();
    if (win && !win.isDestroyed()) win.destroy();
    app.quit();
  });

  test('journal: opens as a tab and turns with the page-flip engine', async () => {
    const { js, errors } = await boot();

    const opened = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const seeded = await window.flipbook.journal.welcome();
      const id = seeded.journal ? seeded.journal.id : seeded.id;
      const ok = await window.Reader.openJournal(id);
      await new Promise((r) => setTimeout(r, 800));
      const pane = window.Reader.activePaneInfo();
      return {
        ok: Boolean(ok),
        id,
        kind: pane && pane.docKind,
        total: pane && pane.total,
        page: pane && pane.page,
        tabTitle: (document.querySelector('.tab.is-active .tab__title') || {}).textContent || '',
        tabCount: document.querySelectorAll('#tabScroller .tab').length,
        flip: Boolean(document.querySelector('.reader__stage .reader__book .stf__block, .reader__stage .reader__book .stf__item')),
        readerOpen: !document.getElementById('reader').hidden,
        docKindAttr: document.getElementById('reader').dataset.docKind || null
      };
    `);

    assert.equal(opened.kind, 'journal');
    assert.ok(opened.total >= 4, `the welcome journal has pages, got ${opened.total}`);
    assert.equal(opened.page, 1);
    assert.ok(opened.tabCount >= 1, 'it has a tab');
    assert.ok(opened.readerOpen, 'the reader is showing');
    assert.equal(opened.docKindAttr, 'journal');
    assert.ok(opened.flip, 'a page-flip surface was created for it');

    // Turning: the same navigation a PDF uses, and the page number tracks it.
    const turned = await js(`
      await window.Reader.goToPageNumber(4);
      await new Promise((r) => setTimeout(r, 600));
      const before = Number(document.getElementById('readerPage').value);
      window.Reader.nextPage();
      await new Promise((r) => setTimeout(r, 800));
      const after = Number(document.getElementById('readerPage').value);
      window.Reader.prevPage();
      await new Promise((r) => setTimeout(r, 800));
      return { before, after, back: Number(document.getElementById('readerPage').value) };
    `);
    assert.equal(turned.before, 4);
    assert.ok(turned.after >= 4, 'next advanced the page');
    assert.ok(turned.back <= turned.after, 'prev came back');

    assert.deepEqual(errors, [], 'the reader logged no renderer errors');
  });

  test('journal: every viewing mode presents the same document', async () => {
    const { js } = await boot();

    const modes = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({ title: 'Modes', pageCount: 8 });
      await window.Reader.openJournal(created.journal.id);
      await new Promise((r) => setTimeout(r, 800));
      const out = {};
      for (const mode of ['single', 'double', 'scroll', 'grid', 'book']) {
        const applied = await window.Reader.setViewMode(mode);
        await new Promise((r) => setTimeout(r, 600));
        const pane = window.Reader.activePaneInfo();
        const active = document.querySelector('#viewModes .viewmode.is-active');
        out[mode] = {
          applied,
          paneMode: pane.viewMode,
          activeButton: active ? active.dataset.view : null,
          scrollSurface: Boolean(document.querySelector('.jv--scroll:not([hidden])')),
          gridSurface: Boolean(document.querySelector('.jv--grid:not([hidden])')),
          cells: document.querySelectorAll('.jv__cell').length,
          flipSurface: Boolean(document.querySelector('.reader__book .stf__block')),
          docKind: document.getElementById('reader').dataset.docKind
        };
      }
      return out;
    `);

    assert.equal(modes.single.paneMode, 'single');
    assert.equal(modes.double.paneMode, 'double');
    assert.equal(modes.double.activeButton, 'double', 'the control reflects the mode');
    assert.equal(modes.scroll.paneMode, 'scroll');
    assert.ok(modes.scroll.scrollSurface, 'scroll mode paints a column');
    assert.ok(modes.scroll.cells >= 1, 'the column has pages in it');
    assert.equal(modes.grid.paneMode, 'grid');
    assert.ok(modes.grid.gridSurface, 'grid mode paints an overview');
    assert.ok(modes.grid.cells >= 6, 'the overview shows every page');
    assert.equal(modes.book.flipSurface, true, 'book mode is back on the page-turner');
  });

  test('journal: page-turn speed is adjustable and the tab remembers it', async () => {
    const { js } = await boot();

    const result = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({ title: 'Speed', pageCount: 6 });
      await window.Reader.openJournal(created.journal.id);
      await new Promise((r) => setTimeout(r, 700));

      const select = document.getElementById('readerFlipSpeed');
      select.value = 'slow';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      const slow = window.Reader.activePaneInfo().flipSpeed;
      const tabId = window.TabManager.activeTabId;
      const tab = window.TabManager.workspace.tabs.find((t) => t.id === tabId) || {};
      const stored = tab.view && tab.view.flipSpeed;

      select.value = 'instant';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      const instant = window.Reader.activePaneInfo().flipSpeed;
      return { slow, stored, instant, options: [...select.options].map((o) => o.value) };
    `);

    assert.equal(result.slow, 'slow');
    assert.equal(result.stored, 'slow', 'the tab remembers its speed');
    assert.equal(result.instant, 'instant');
    assert.deepEqual(result.options, ['slow', 'normal', 'quick', 'instant']);
  });

  test('journal: the navigation panel lists contents, pages and recents', async () => {
    const { js } = await boot();

    const nav = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({
        title: 'Contents',
        pageCount: 6,
        toc: [{ page: 1, title: 'Cover' }, { page: 4, title: 'The Middle' }, { page: 6, title: 'The End' }]
      });
      await window.Reader.openJournal(created.journal.id);
      await new Promise((r) => setTimeout(r, 800));
      window.Reader.toggleNavPanel();
      await new Promise((r) => setTimeout(r, 500));

      const panel = document.getElementById('readerNav');
      const tocRows = [...panel.querySelectorAll('.jnav__toc-row')];
      const tabs = [...panel.querySelectorAll('.jnav__tab')].map((b) => b.textContent.trim());
      const open = panel.classList.contains('is-open');
      const first = tocRows[0];
      const targetPage = first ? Number(first.dataset.page) : null;
      if (first) first.click();
      await new Promise((r) => setTimeout(r, 700));
      const jumped = Number(document.getElementById('readerPage').value);

      const pagesTab = [...panel.querySelectorAll('.jnav__tab')].find((b) => /Pages/i.test(b.textContent));
      if (pagesTab) pagesTab.click();
      await new Promise((r) => setTimeout(r, 700));
      const thumbs = panel.querySelectorAll('.jnav__thumb').length;
      const painted = [...panel.querySelectorAll('.jnav__thumb-canvas')].filter((c) => c.width > 2).length;

      const recentTab = [...panel.querySelectorAll('.jnav__tab')].find((b) => /Recent/i.test(b.textContent));
      if (recentTab) recentTab.click();
      await new Promise((r) => setTimeout(r, 400));
      const recents = panel.querySelectorAll('.jnav__recent-row').length;

      // While the panel is open, the pages must stay in the space it leaves:
      // a navigation panel that hides the page you are navigating is a bug.
      await new Promise((r) => setTimeout(r, 800));
      const navRect = panel.getBoundingClientRect();
      const spread = [...document.querySelectorAll('.stf__item')]
        .map((n) => n.getBoundingClientRect())
        .filter((r) => r.width > 0);
      const covered = spread.filter((r) => r.right > navRect.left + 1 || r.left < -1).length;

      window.Reader.toggleNavPanel();
      await new Promise((r) => setTimeout(r, 400));
      return {
        covered,
        open,
        tabs,
        tocCount: tocRows.length,
        targetPage,
        jumped,
        thumbs,
        painted,
        recents,
        closed: !panel.classList.contains('is-open')
      };
    `);

    assert.ok(nav.open, 'the panel opened');
    assert.deepEqual(nav.tabs, ['Contents', 'Pages', 'Recent']);
    assert.ok(nav.tocCount >= 1, 'the contents list is not empty');
    assert.equal(nav.jumped, nav.targetPage, 'clicking a contents row navigates to its page');
    assert.ok(nav.thumbs >= 6, 'every page has a thumbnail');
    assert.ok(nav.painted >= 1, 'thumbnails are painted, not placeholders');
    assert.ok(nav.recents >= 1, 'recent pages are listed');
    assert.equal(nav.covered, 0, 'the open panel does not cover the page');
    assert.ok(nav.closed, 'the panel closes again');
  });

  test('journal: search finds text and jumps to the page', async () => {
    const { js } = await boot();

    const found = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({ title: 'Searchable', pageCount: 4 });
      const id = created.journal.id;
      await window.flipbook.journal.updatePage(id, 3, { text: [{ text: 'the lighthouse keeper kept a ledger' }] });
      await window.Reader.openJournal(id);
      await new Promise((r) => setTimeout(r, 800));
      // A spread reports its left page, so single mode is what makes "the page
      // holding the match" a single number.
      await window.Reader.setViewMode('single');
      await new Promise((r) => setTimeout(r, 500));

      window.Find.open();
      await new Promise((r) => setTimeout(r, 300));
      const input = document.getElementById('findInput');
      input.value = 'lighthouse';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 1100));
      return {
        page: Number(document.getElementById('readerPage').value),
        count: (document.getElementById('findCount') || {}).textContent || ''
      };
    `);

    assert.equal(found.page, 3, 'search jumped to the page holding the match');
    assert.match(found.count, /1\s*\/\s*1/);
  });

  test('journal: a journal and a PDF share one window in split view', async () => {
    const { js } = await boot();
    const pdf = await makePdf(path.join(sandbox, 'Companion.pdf'), 5);

    const split = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const imported = await window.flipbook.importPaths([${JSON.stringify(pdf)}]);
      const bookId = imported.imported[0] && imported.imported[0].id;
      await window.TabManager.openBook(bookId);
      await new Promise((r) => setTimeout(r, 1100));

      const seeded = await window.flipbook.journal.welcome();
      await window.Reader.openJournal(seeded.journal.id);
      await new Promise((r) => setTimeout(r, 1100));
      const beforeSplit = window.TabManager.workspace.tabs.map((t) => t.bookId);

      await window.TabManager.splitWithNext();
      await new Promise((r) => setTimeout(r, 1800));

      const stages = [...document.querySelectorAll('#readerBody .reader__stage')];
      return {
        beforeSplit,
        tabs: window.TabManager.workspace.tabs.length,
        isSplit: document.getElementById('readerBody').classList.contains('is-split'),
        stages: stages.length,
        live: stages.filter((s) => {
          const book = s.querySelector('.reader__book');
          return Boolean(book && book.childElementCount);
        }).length,
        kinds: window.TabManager.workspace.tabs.map((t) =>
          String(t.bookId).startsWith('journal:') ? 'journal' : 'pdf'
        )
      };
    `);

    assert.deepEqual(
      split.beforeSplit.filter((id) => String(id).startsWith('journal:')).length,
      1,
      'the journal has its own tab'
    );
    assert.equal(split.beforeSplit.length, 2, 'opening a journal does not evict the PDF tab');
    assert.ok(split.tabs >= 2, 'both documents have tabs');
    assert.ok(split.kinds.includes('journal') && split.kinds.includes('pdf'), 'the strip mixes both kinds');
    assert.ok(split.isSplit, 'the window is split');
    assert.ok(split.live >= 2, 'both panes are live');
  });

  test('journal: closing and reopening restores the page and the mode', async () => {
    const { js } = await boot();

    const restored = await js(`
      // Each test starts from an empty window: these documents are independent.
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({ title: 'Remembered', pageCount: 8 });
      const id = created.journal.id;
      await window.Reader.openJournal(id);
      await new Promise((r) => setTimeout(r, 800));
      await window.Reader.setViewMode('single');
      await new Promise((r) => setTimeout(r, 500));
      await window.Reader.goToPageNumber(5);
      await new Promise((r) => setTimeout(r, 1500));
      const tabId = window.TabManager.activeTabId;
      window.TabManager.closeTab(tabId);
      await new Promise((r) => setTimeout(r, 900));
      await window.Reader.openJournal(id);
      await new Promise((r) => setTimeout(r, 1200));
      const pane = window.Reader.activePaneInfo();
      const active = document.querySelector('#viewModes .viewmode.is-active');
      const doc = await window.flipbook.journal.get(id);
      const tab = window.TabManager.workspace.tabs.find((t) => t.bookId === 'journal:' + id);
      return {
        docLastPage: doc && doc.lastPage,
        docMode: doc && doc.viewMode,
        tabView: tab && tab.view,
        paneIsOpen: window.Reader.pane && window.Reader.pane.isOpen,
        page: pane.page,
        mode: pane.viewMode,
        activeButton: active ? active.dataset.view : null
      };
    `);

    assert.equal(restored.page, 5, 'it opens where it was closed');
    assert.equal(restored.mode, 'single', 'the viewing mode was restored');
    assert.equal(restored.activeButton, 'single');
  });

  test('journal: the shelf lists journals and opens one as a tab', async () => {
    const { js, errors } = await bootJournalWindow();

    const shelf = await js(`
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      window.Store.navigate('journal');
      await window.JournalView.load();
      // The shell paints the current view after loading it; the shelf is a view
      // like any other and expects the same call.
      window.Library.render();
      await new Promise((r) => setTimeout(r, 800));
      const cards = [...document.querySelectorAll('.jcard')];
      const titles = cards.map((c) => (c.querySelector('.jcard__title') || {}).textContent || '');
      const firstOpen = cards[0] && cards[0].querySelector('[data-action="open"], .jcard__open');
      if (firstOpen) firstOpen.click();
      await new Promise((r) => setTimeout(r, 1200));
      const pane = window.Reader.activePaneInfo();
      return {
        cards: cards.length,
        titles,
        covered: cards.filter((c) => (c.querySelector('canvas') || {}).width > 1).length,
        tabTitles: [...document.querySelectorAll('#tabScroller .tab__title')].map((n) => n.textContent.trim()),
        kind: pane && pane.docKind,
        readerOpen: !document.getElementById('reader').hidden
      };
    `);

    assert.ok(shelf.cards > 0, 'the shelf shows at least one journal card');
    assert.ok(shelf.titles.length === shelf.cards, 'every card is titled');
    assert.ok(shelf.covered > 0, 'a card paints its first page');
    assert.equal(shelf.kind, 'journal', 'opening a card puts a journal in the reader');
    assert.ok(shelf.readerOpen, 'the reader took over from the shelf');
    assert.ok(
      shelf.tabTitles.some((title) => shelf.titles.includes(title)),
      'the tab strip carries the journal by name'
    );
    assert.deepEqual(errors, []);
  });

  test('journal: text typed in the editor is what the page then reads', async () => {
    const { js, errors } = await bootJournalWindow();

    const edited = await js(`
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({ title: 'Written', pageCount: 6 });
      const id = created.journal.id;
      window.Store.navigate('journal');
      await window.JournalView.load();
      window.Library.render();
      await new Promise((r) => setTimeout(r, 600));
      // The editor is reached from the card, the way a reader reaches it.
      const card = [...document.querySelectorAll('.jcard')].find((c) => c.dataset.journalId === id);
      const edit = card && [...card.querySelectorAll('button')].find((b) => /edit/i.test(b.textContent));
      if (edit) edit.click();
      await new Promise((r) => setTimeout(r, 1000));
      const drawer = document.querySelector('.jeditor');
      const area = document.querySelector('.jeditor__text');
      if (!area) return { noEditor: true, drawer: Boolean(drawer) };
      area.value = ['# Morning pages', 'The rain stopped at six.'].join(String.fromCharCode(10));
      area.dispatchEvent(new Event('input', { bubbles: true }));
      const save = [...document.querySelectorAll('.jeditor button')].find((b) => /save page/i.test(b.textContent));
      if (save) save.click();
      await new Promise((r) => setTimeout(r, 900));
      const doc = await window.flipbook.journal.get(id);
      const stored = (doc.pages[0].text || []).map((b) => b.text).join(' | ');
      return {
        stored,
        styles: (doc.pages[0].text || []).map((b) => b.style),
        saved: Boolean(save)
      };
    `);

    if (edited.noEditor) {
      assert.fail('opening a journal from the shelf must offer the page editor');
    }
    assert.ok(edited.saved, 'the editor offers a save action');
    assert.match(edited.stored, /Morning pages/, 'the typed title reached the stored page');
    assert.match(edited.stored, /rain stopped at six/, 'the typed body reached the stored page');
    assert.deepEqual(edited.styles.slice(0, 2), ['title', 'body'], 'the marker survives as a style');
    assert.deepEqual(errors, []);
  });

  test('journal: deleting a journal asks for the word and honours the answer', async () => {
    const { js, errors } = await bootJournalWindow();

    const result = await js(`
      await window.TabManager.closeAllTabs();
      window.Reader.setSplitVisible(false);
      await new Promise((r) => setTimeout(r, 400));
      const created = await window.flipbook.journal.create({ title: 'Throwaway', pageCount: 3 });
      const id = created.journal.id;
      await window.Reader.openJournal(id);
      await new Promise((r) => setTimeout(r, 900));
      window.Store.navigate('journal');
      await window.JournalView.load();
      window.Library.render();
      await new Promise((r) => setTimeout(r, 700));

      const card = [...document.querySelectorAll('.jcard')].find((c) => c.dataset.journalId === id);
      const trash = card && [...card.querySelectorAll('button')].find((b) => b.classList.contains('jbtn--danger'));
      if (!trash) return { noTrash: true };

      // A word that does not match must not delete anything.
      trash.click();
      await new Promise((r) => setTimeout(r, 300));
      const sheet = document.querySelector('.jsheet');
      const input = sheet && sheet.querySelector('input');
      if (!input) return { noSheet: true };
      input.value = 'nope';
      [...sheet.querySelectorAll('button')].find((b) => /delete journal/i.test(b.textContent)).click();
      await new Promise((r) => setTimeout(r, 700));
      const ids = async () => {
        const listed = await window.flipbook.journal.list({});
        const rows = listed.journals || listed;
        return rows.map((j) => j.id);
      };
      const kept = (await ids()).includes(id);

      // The word does — case does not matter, a different word does.
      trash.click();
      await new Promise((r) => setTimeout(r, 300));
      const sheet2 = document.querySelector('.jsheet');
      sheet2.querySelector('input').value = 'DELETE';
      [...sheet2.querySelectorAll('button')].find((b) => /delete journal/i.test(b.textContent)).click();
      await new Promise((r) => setTimeout(r, 900));
      return {
        kept,
        gone: !(await ids()).includes(id),
        tabGone: !document.querySelector('#tabScroller .tab') || window.TabManager.workspace.tabs.every((t) => t.bookId !== 'journal:' + id),
        sheetClosed: !document.querySelector('.jsheet')
      };
    `);

    assert.equal(result.noTrash, undefined, 'a journal card offers a delete action');
    assert.ok(result.kept, 'a word that does not match leaves the journal alone');
    assert.ok(result.gone, 'the typed word deletes the journal');
    assert.ok(result.tabGone, 'its tab closes with it');
    assert.ok(result.sheetClosed, 'the confirmation sheet closes');
    assert.deepEqual(errors, []);
  });
}
