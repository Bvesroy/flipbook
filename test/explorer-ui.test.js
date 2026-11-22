// test/explorer-ui.test.js
// The Library Explorer, driven through the live renderer.
//
// This is the layer a unit test cannot see: that the entry point exists in the
// top-right of the library, that the three sections and six views are wired to
// the same shell, that a view actually paints rows from the real database, and
// that switching between them does not leave the previous view behind.
//
// Run with:
//   ELECTRON_RUN_AS_NODE= ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/explorer-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Library Explorer UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');

  /** A throwaway library with a shape worth browsing. */
  function seedLibrary(userData) {
    const { createStore } = require(path.join(ROOT, 'main', 'store.js'));
    const { migrateExplorer } = require(path.join(ROOT, 'main', 'explorer', 'schema.js'));

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-explorer-ui-files-'));
    const papers = path.join(root, 'Papers', 'Learning');
    const books = path.join(root, 'Books');
    fs.mkdirSync(papers, { recursive: true });
    fs.mkdirSync(books, { recursive: true });

    const deepFile = path.join(papers, 'deep-learning.pdf');
    const robotFile = path.join(papers, 'legged-robots.pdf');
    const noteFile = path.join(books, 'reading-notes.md');
    for (const file of [deepFile, robotFile]) fs.writeFileSync(file, Buffer.alloc(4096, 1));
    fs.writeFileSync(noteFile, '# notes');

    const store = createStore(path.join(userData, 'flipbook.db'));
    migrateExplorer(store._db);

    const ai = store.addCategory({ name: 'Artificial Intelligence' });
    const neural = store.addCategory({ name: 'Neural Networks', parentId: ai.id });

    const deep = store.addBook({
      title: 'Deep Learning', author: 'Yoshua Bengio', path: deepFile,
      pageCount: 400, sizeBytes: 4096, publisher: 'Nature', subject: 'AI'
    });
    const robot = store.addBook({
      title: 'Legged Robots', author: 'Marc Raibert', path: robotFile,
      pageCount: 200, sizeBytes: 4096, publisher: 'MIT Press'
    });
    const note = store.addBook({
      title: 'Reading notes', author: 'Me', path: noteFile, sizeBytes: 7, format: 'md'
    });
    const cloud = store.addBook({
      title: 'Cloud Control', author: 'Yoshua Bengio', path: 'gdrive:/Control/cloud.pdf',
      pageCount: 90, sizeBytes: 900_000
    });

    store.updateBook(deep, { publishedAt: '2021-05-01' });
    store.updateBook(robot, { publishedAt: '2019-02-01' });
    store.updateBook(cloud, { origin: 'remote', source: 'remote', remoteProvider: 'google-drive', remoteId: 'abc' });
    store.assignBookCategories(deep, [neural.id]);
    store.setBookTags(deep, ['deep learning', 'control']);
    store.setBookTags(robot, ['control']);
    store.saveProgress(deep, 100);
    store.close();

    return { root, ai: ai.id, deep, robot, note, cloud };
  }

  async function boot() {
    if (!app.isReady()) await app.whenReady();

    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-explorer-ui-'));
    app.setPath('userData', userData);
    const seeded = seedLibrary(userData);

    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

    const errors = [];
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      if (level >= 2) errors.push(`${source}:${line} ${message}`);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1500);

    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };

    return { win, js, errors, seeded, userData };
  }

  test('the Library Explorer is reachable, has three sections and six views', async (t) => {
    const { js, errors } = await boot();

    await t.test('the entry point sits in the top-right toolbar', async () => {
      const found = await js(`
        const button = document.getElementById('libraryExplorerBtn');
        if (!button) return { ok: false };
        const trailing = button.closest('.toolbar__trailing');
        const importBtn = document.getElementById('importBtn');
        return {
          ok: true,
          inTrailing: Boolean(trailing),
          beforeImport: Boolean(importBtn) && Boolean(button.compareDocumentPosition(importBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
          label: button.textContent.trim()
        };
      `);
      assert.equal(found.ok, true, 'the Explorer button exists');
      assert.equal(found.inTrailing, true);
      assert.equal(found.beforeImport, true, 'it sits in the trailing cluster, before Import');
      assert.equal(found.label, 'Explorer');
    });

    await t.test('opening it routes to the explorer view', async () => {
      const state = await js(`
        document.getElementById('libraryExplorerBtn').click();
        await new Promise((r) => setTimeout(r, 700));
        return {
          view: window.Store.state.view,
          hasRoot: Boolean(document.querySelector('.explorer')),
          scope: window.Store.state.explorer && window.Store.state.explorer.scope,
          sections: document.querySelectorAll('[data-explorer-scope]').length,
          modes: document.querySelectorAll('[data-explorer-mode]').length,
          title: document.getElementById('viewTitle').textContent
        };
      `);
      assert.equal(state.view, 'explorer');
      assert.equal(state.hasRoot, true);
      assert.equal(state.scope, 'offline');
      assert.equal(state.sections, 3, 'Offline, Cloud and All Files');
      assert.equal(state.modes, 6, 'grid, list, folders, categories, graph, timeline');
      assert.match(state.title, /Library Explorer/);
    });

    await t.test('the grid paints one card per offline document', async () => {
      const grid = await js(`
        return {
          cards: document.querySelectorAll('.explorer-card').length,
          count: document.getElementById('explorerCount').textContent,
          section: document.querySelector('.explorer').dataset.scope
        };
      `);
      assert.equal(grid.cards, 3, 'two papers and one note; the cloud row belongs to the Cloud section');
      assert.match(grid.count, /3 documents/);
      assert.equal(grid.section, 'offline');
    });

    await t.test('list view paints sortable rows', async () => {
      const list = await js(`
        document.querySelector('[data-explorer-mode="list"]').click();
        await new Promise((r) => setTimeout(r, 500));
        return {
          rows: document.querySelectorAll('.explorer-row').length,
          headers: [...document.querySelectorAll('.explorer-table__th')].map((el) => el.textContent.trim()),
          mode: document.querySelector('.explorer').dataset.mode
        };
      `);
      assert.equal(list.mode, 'list');
      assert.equal(list.rows, 3);
      assert.deepEqual(list.headers, ['Name', 'Author', 'Type', 'Size', 'Pages', 'Year', 'Added', 'Progress']);
    });

    await t.test('sorting from the header re-orders the list', async () => {
      const sorted = await js(`
        const headers = [...document.querySelectorAll('.explorer-table__th')];
        const nameHeader = headers.find((el) => el.textContent.trim().startsWith('Name'));
        nameHeader.click();
        await new Promise((r) => setTimeout(r, 500));
        return {
          first: document.querySelector('.explorer-row__name')?.textContent,
          sort: window.Store.state.explorer.sort
        };
      `);
      assert.equal(sorted.sort, 'title');
      assert.equal(sorted.first, 'Deep Learning');
    });

    await t.test('folder view shows the real directory hierarchy', async () => {
      const folders = await js(`
        document.querySelector('[data-explorer-mode="folders"]').click();
        await new Promise((r) => setTimeout(r, 600));
        return {
          tiles: document.querySelectorAll('.explorer-folder').length,
          names: [...document.querySelectorAll('.explorer-folder__name')].map((el) => el.textContent),
          crumbs: document.querySelectorAll('.explorer-crumbs__item').length
        };
      `);
      assert.ok(folders.tiles >= 1, 'a folder tile is drawn');
      assert.ok(folders.names.includes('Papers') || folders.names.includes('Books'));
      assert.equal(folders.crumbs, 1, 'the root crumb is present');
    });

    await t.test('drilling into a folder shows its documents', async () => {
      const drilled = await js(`
        const tile = [...document.querySelectorAll('.explorer-folder')].find((el) => el.querySelector('.explorer-folder__name').textContent === 'Papers');
        tile.click();
        await new Promise((r) => setTimeout(r, 600));
        return {
          crumbs: [...document.querySelectorAll('.explorer-crumbs__item')].map((el) => el.textContent),
          folderPath: window.Store.state.explorer.folderPath,
          rows: document.querySelectorAll('.explorer-row').length,
          titles: [...document.querySelectorAll('.explorer-row__name')].map((el) => el.textContent)
        };
      `);
      assert.ok(drilled.folderPath && drilled.folderPath.endsWith('Papers'));
      assert.ok(drilled.crumbs.includes('Papers'), 'the breadcrumb names the folder');
      assert.ok(drilled.rows >= 1, 'documents inside the folder are listed');
    });

    await t.test('category view shows the subject tree and a board', async () => {
      const categories = await js(`
        document.querySelector('[data-explorer-mode="categories"]').click();
        await new Promise((r) => setTimeout(r, 600));
        return {
          nodes: document.querySelectorAll('.explorer-cat').length,
          names: [...document.querySelectorAll('.explorer-cat__name')].map((el) => el.textContent),
          cards: document.querySelectorAll('.explorer-cat-card').length,
          pane: Boolean(document.querySelector('.explorer-split__pane'))
        };
      `);
      assert.ok(categories.nodes >= 1);
      assert.ok(categories.names.includes('Artificial Intelligence'));
      assert.equal(categories.pane, true);
      assert.ok(categories.cards >= 1, 'top-level subjects are shown as a board');
    });

    await t.test('clicking a subject filters the pane to its documents', async () => {
      const filtered = await js(`
        const node = [...document.querySelectorAll('.explorer-cat')].find((el) => el.querySelector('.explorer-cat__name').textContent === 'Artificial Intelligence');
        node.click();
        await new Promise((r) => setTimeout(r, 600));
        return {
          rows: document.querySelectorAll('.explorer-split__pane .explorer-row').length,
          titles: [...document.querySelectorAll('.explorer-split__pane .explorer-row__name')].map((el) => el.textContent),
          filter: window.Store.state.explorer.filters.categoryId
        };
      `);
      assert.ok(filtered.filter, 'the filter is recorded in state');
      assert.deepEqual(filtered.titles, ['Deep Learning'], 'a parent category includes documents filed under its child');
    });

    await t.test('timeline view groups by month and can change axis', async () => {
      const timeline = await js(`
        document.querySelector('[data-explorer-mode="timeline"]').click();
        await new Promise((r) => setTimeout(r, 700));
        const before = {
          buckets: document.querySelectorAll('.explorer-timeline__bucket').length,
          labels: [...document.querySelectorAll('.explorer-timeline__label')].map((el) => el.textContent),
          years: [...document.querySelectorAll('.explorer-timeline__year')].map((el) => el.textContent)
        };
        const addedAxis = [...document.querySelectorAll('.explorer-strip__segment')].find((el) => el.textContent === 'Added');
        if (addedAxis) addedAxis.click();
        await new Promise((r) => setTimeout(r, 600));
        return { ...before, by: window.Store.state.explorer.timelineBy };
      `);
      assert.ok(timeline.buckets >= 1);
      assert.ok(timeline.labels.includes('May 2021'));
      assert.ok(timeline.years.includes('2021'));
      assert.equal(timeline.by, 'added');
    });

    await t.test('graph view paints something rather than failing silently', async () => {
      const graph = await js(`
        document.querySelector('[data-explorer-mode="graph"]').click();
        await new Promise((r) => setTimeout(r, 900));
        const body = document.querySelector('.explorer__body');
        return {
          children: body.children.length,
          fallback: Boolean(document.querySelector('[data-explorer-graph]')),
          engine: Boolean(window.KnowledgeGraph),
          empty: Boolean(document.querySelector('.explorer-empty'))
        };
      `);
      assert.ok(graph.children >= 1, 'the graph host is mounted');
      assert.equal(graph.empty, false, 'the graph view did not fall back to an empty state');
    });

    await t.test('the Cloud section shows cloud documents and the All Files section unions both', async () => {
      const sections = await js(`
        document.querySelector('[data-explorer-scope="cloud"]').click();
        await new Promise((r) => setTimeout(r, 700));
        document.querySelector('[data-explorer-mode="grid"]').click();
        await new Promise((r) => setTimeout(r, 700));
        const cloud = {
          count: document.querySelectorAll('.explorer-card').length,
          scope: window.Store.state.explorer.scope,
          badge: Boolean(document.querySelector('.explorer-chip--source'))
        };
        document.querySelector('[data-explorer-scope="all"]').click();
        await new Promise((r) => setTimeout(r, 800));
        const all = {
          count: document.querySelectorAll('.explorer-card').length,
          total: window.Store.state.explorer.total
        };
        return { cloud, all };
      `);
      assert.equal(sections.cloud.scope, 'cloud');
      assert.equal(sections.cloud.count, 1);
      assert.equal(sections.cloud.badge, true, 'a cloud card is marked with its source');
      assert.equal(sections.all.count, 4, 'all four documents are shown');
      assert.equal(sections.all.total, 4);
    });

    await t.test('selecting a card fills the selection bar', async () => {
      const selection = await js(`
        const card = document.querySelector('.explorer-card');
        card.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 300));
        const bar = document.getElementById('explorerSelection');
        return {
          hidden: bar.hidden,
          label: bar.querySelector('.explorer__selectionlabel')?.textContent,
          actions: bar.querySelectorAll('.explorer__selectionbtn').length,
          selected: window.Store.state.explorer.selection.length
        };
      `);
      assert.equal(selection.hidden, false, 'the bar appears');
      assert.equal(selection.label, '1 selected');
      assert.equal(selection.selected, 1);
      assert.ok(selection.actions >= 6, 'favorite, tag, categorize, read, archive, trash, clear');
    });

    await t.test('search narrows the section through the main process', async () => {
      const search = await js(`
        const input = document.querySelector('.explorer__search-input');
        input.value = 'bengio';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 800));
        return {
          cards: document.querySelectorAll('.explorer-card').length,
          titles: [...document.querySelectorAll('.explorer-card__title')].map((el) => el.textContent),
          query: window.Store.state.explorer.query
        };
      `);
      assert.equal(search.query, 'bengio');
      assert.equal(search.cards, 2, 'Deep Learning and Cloud Control share the author');
      assert.ok(search.titles.includes('Deep Learning'));
    });

    await t.test('a filter chip narrows the list and can be removed', async () => {
      const filtering = await js(`
        window.ExplorerShell.api().setFilter({ tag: 'control' });
        await new Promise((r) => setTimeout(r, 800));
        const before = document.querySelectorAll('.explorer-card').length;
        const chips = [...document.querySelectorAll('.explorer-chip--filter')].map((el) => el.textContent);
        const remove = document.querySelector('.explorer-chip__remove');
        if (remove) remove.click();
        await new Promise((r) => setTimeout(r, 800));
        return { before, chips, after: document.querySelectorAll('.explorer-card').length };
      `);
      assert.equal(filtering.before, 3, 'two documents carry the tag, plus the note is untagged and filtered out');
      assert.ok(filtering.chips.some((chip) => chip.includes('Tag')));
      assert.equal(filtering.after, 4, 'removing the chip restores the section');
    });

    await t.test('the footer reports what is indexed', async () => {
      const footer = await js(`
        return {
          count: document.getElementById('explorerCount').textContent,
          index: document.getElementById('explorerIndexState').textContent
        };
      `);
      assert.match(footer.count, /4 documents/);
      assert.match(footer.index, /4 indexed/);
    });

    await t.test('switching views cleans up the previous one', async () => {
      const cleanup = await js(`
        document.querySelector('[data-explorer-mode="list"]').click();
        await new Promise((r) => setTimeout(r, 500));
        const afterList = document.querySelectorAll('.explorer-grid').length;
        document.querySelector('[data-explorer-mode="grid"]').click();
        await new Promise((r) => setTimeout(r, 500));
        return {
          afterList,
          rowsAfterGrid: document.querySelectorAll('.explorer-row').length,
          cards: document.querySelectorAll('.explorer-card').length
        };
      `);
      assert.equal(cleanup.afterList, 0, 'the grid is gone after switching to list');
      assert.equal(cleanup.rowsAfterGrid, 0, 'the list is gone after switching back to grid');
      assert.equal(cleanup.cards, 4);
    });

    await t.test('no Explorer script threw during the session', async () => {
      const ours = errors.filter((message) => /explorer/i.test(message));
      assert.deepEqual(ours, [], `unexpected console errors:\n${ours.join('\n')}`);
    });
  });
}
