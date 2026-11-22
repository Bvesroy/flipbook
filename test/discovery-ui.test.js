// test/discovery-ui.test.js
//
// The Discovery hub, driven through the live renderer. This asserts the shape a
// reader actually gets: six panes on one rail, a result card that can be
// selected, a selection bar that knows what is selected, a Books pane with the
// mirror's own filters, and an address bar that refuses a local file.
//
// Nothing here touches the network: the result list is injected into the hub's
// own state and repainted, which is exactly how a search response is applied.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/discovery-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('discovery UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-discovery-ui-'));
  app.setPath('userData', sandbox);

  async function waitFor(read, ok, ms = 12000) {
    const until = Date.now() + ms;
    let last;
    while (Date.now() < until) {
      last = await read();
      if (ok(last)) return last;
      await wait(120);
    }
    return last;
  }

  let shared = null;

  async function boot() {
    if (shared) return shared;
    if (!app.isReady()) await app.whenReady();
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
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1600);
    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    shared = { win, js, errors };
    return shared;
  }

  test('the hub is six panes on one rail, and a result can be selected', async () => {
    const { win, js } = await boot();

    const panes = await js('return window.DiscoveryHub ? window.DiscoveryHub.panes() : null');
    assert.deepStrictEqual(panes, ['search', 'browse', 'papers', 'books', 'ai', 'downloads']);

    // The sidebar's Discovery group is the only way in: the old arXiv, Anna's
    // Archive and PDF Finder groups are gone.
    const groups = await js(`return [...document.querySelectorAll('#discoveryGroup .navitem')].map((b) => b.dataset.discovery)`);
    assert.deepStrictEqual(groups, ['search', 'browse', 'papers', 'books', 'ai', 'downloads']);
    assert.strictEqual(await js(`return !!document.getElementById('researchGroup')`), false);

    await js(`document.querySelector('#discoveryGroup .navitem[data-discovery="search"]').click()`);
    const rail = await waitFor(() => js(`return { tabs: document.querySelectorAll('.hub-rail .hub-tab').length, active: document.querySelector('.hub-tab.is-active .hub-tab__label')?.textContent || null }

`), (v) => v && v.tabs === 6);
    assert.strictEqual(rail.tabs, 6);
    assert.strictEqual(rail.active, 'Search');

    // Apply a result list exactly as a search response would, then select a card.
    const selected = await js(`
      const item = {
        kind: 'paper', source: 'arxiv', id: '2401.00001', title: 'Grain boundaries in paper',
        authors: ['Ada Lovelace'], year: 2024, abstract: 'A study of grain.',
        pdfUrl: 'https://arxiv.org/pdf/2401.00001', landingUrl: 'https://arxiv.org/abs/2401.00001',
        raw: { arxivId: '2401.00001', title: 'Grain boundaries in paper', pdfUrl: 'https://arxiv.org/pdf/2401.00001' }
      };
      window.DiscoveryHub.state.results.search = { query: 'grain', items: [item], tookMs: 12 };
      window.DiscoveryHub.paint(document.getElementById('content'), 'search');
      await new Promise((r) => setTimeout(r, 60));
      const card = document.querySelector('.hub-card');
      if (!card) return { cards: 0 };
      card.querySelector('.hub-card__check').click();
      await new Promise((r) => setTimeout(r, 40));
      return {
        cards: document.querySelectorAll('.hub-card').length,
        title: document.querySelector('.hub-card__title').textContent,
        armed: document.querySelector('.hub-selection').classList.contains('is-armed'),
        count: document.querySelector('.hub-selection__count').textContent
      };
    `);
    assert.strictEqual(selected.cards, 1);
    assert.match(selected.title, /Grain boundaries/);
    assert.strictEqual(selected.armed, true);
    assert.match(selected.count, /1 of 1 selected/);

  });

  test('Books carries the mirror filters and Browse refuses a local file', async () => {
    const { win, js } = await boot();

    await js(`document.querySelector('#discoveryGroup .navitem[data-discovery="books"]').click()`);
    const books = await waitFor(() => js(`return {
      filters: document.querySelectorAll('.hub-filters .hub-select').length,
      placeholder: document.querySelector('.hub-input')?.placeholder || ''
    }`), (v) => v && v.filters === 2);
    assert.strictEqual(books.filters, 2);
    assert.match(books.placeholder, /MD5/i);

    await js(`document.querySelector('#discoveryGroup .navitem[data-discovery="downloads"]').click()`);
    const downloads = await waitFor(() => js(`return {
      empty: document.querySelector('.hub-empty__title')?.textContent || null,
      head: document.querySelector('.hub-head__title')?.textContent || null
    }`), (v) => v && v.head === 'Downloads');
    assert.strictEqual(downloads.empty, 'The queue is empty');

    const refused = await js(`return window.flipbook.discoveryHub.browse.navigate('file:///etc/passwd')`);
    assert.strictEqual(refused.ok, false);
    assert.match(refused.error, /address|search/i);

    const status = await js(`return window.flipbook.discoveryHub.assistantStatus()`);
    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.value.configured, false, 'a sandbox with no key must report unconfigured, not throw');
    assert.ok(typeof status.value.hint === 'string' && status.value.hint.length > 0);

  });
}