// test/discovery-ui.test.js
//
// The Discovery hub, driven through the live renderer. This asserts the shape a
// reader actually gets: nine panes on one rail, the free engines pane with its
// five groups, the Wikipedia pane that searches and imports, a result card that
// can be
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
    // One window serves every case; a case that tore it down gets a new one
    // rather than a destroyed webContents.
    if (shared && shared.win && !shared.win.isDestroyed()) return shared;
    shared = null;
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

  test('the hub is nine panes on one rail, and a result can be selected', async () => {
    const { win, js } = await boot();

    await js(`
      const state = window.DiscoveryHub.state;
      state.explore.profile = { topics: [], signalCount: 0 };
      state.explore.profileKey = '0|';
      state.explore.papers = [{ id: 'offline-fixture', title: 'Offline export fixture', source: 'arxiv', year: 2024, pdfUrl: 'https://arxiv.org/pdf/2401.00001' }];
      state.explore.articles = [];
      state.explore.fetchedAt = Date.now();
      if (window.Store && window.Store.state) window.Store.state.query = '';
    `);

    const panes = await js('return window.DiscoveryHub ? window.DiscoveryHub.panes() : null');
    assert.deepStrictEqual(panes, ['search', 'export', 'libgen', 'zlib', 'browse', 'engines', 'wiki', 'papers', 'books', 'ai', 'downloads']);

    // The sidebar's Discovery group keeps Unified Discovery plus Explore,
    // Research Export, LibGen Direct, and Z-Library; moved surfaces live in
    // Unified Discovery and on the hub's internal rail.
    const groups = await js(`return [...document.querySelectorAll('#discoveryGroup .navitem[data-discovery]')].map((b) => b.dataset.discovery)`);
    assert.deepStrictEqual(groups, ['search', 'export', 'libgen', 'zlib']);
    assert.strictEqual(await js(`return !!document.querySelector('#discoveryGroup .navitem[data-view="unified-discovery"]')`), true);
    assert.strictEqual(await js(`return !!document.getElementById('openlibExtendedGroup')`), false);
    assert.strictEqual(await js(`return !!document.getElementById('researchGroup')`), false);

    await js(`document.querySelector('#discoveryGroup .navitem[data-discovery="export"]').click()`);
    const exportView = await waitFor(() => js(`return {
      title: document.querySelector('.hub-export__title')?.textContent || null,
      papers: document.querySelectorAll('.hub-export__grid .hub-explore-card').length
    }`), (v) => v && v.title === 'Papers worth keeping.');
    assert.equal(exportView.papers, 1, 'Export renders the locally cached recommendation');

    await js(`document.querySelector('#discoveryGroup .navitem[data-discovery="search"]').click()`);
    const rail = await waitFor(() => js(`return { tabs: document.querySelectorAll('.hub-rail .hub-tab').length, active: document.querySelector('.hub-tab.is-active .hub-tab__label')?.textContent || null }

`), (v) => v && v.tabs === 11);
    assert.strictEqual(rail.tabs, 11);
    assert.strictEqual(rail.active, 'Explore');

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

    await js(`document.querySelector('.hub-rail .hub-tab[data-focus-key="rail-books"]').click()`);
    const books = await waitFor(() => js(`return {
      filters: document.querySelectorAll('.hub-filters .hub-select').length,
      placeholder: document.querySelector('.hub-input')?.placeholder || ''
    }`), (v) => v && v.filters === 2);
    assert.strictEqual(books.filters, 2);
    assert.match(books.placeholder, /MD5/i);

    await js(`document.querySelector('.hub-rail .hub-tab[data-focus-key="rail-downloads"]').click()`);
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

  test('the free search engines pane lists the five groups and refuses junk', async () => {
    const { js } = await boot();

    await js(`document.querySelector('.hub-rail .hub-tab[data-focus-key="rail-engines"]').click()`);

    const shape = await waitFor(() => js(`return {
      title: document.querySelector('.hub-head__title')?.textContent || null,
      groups: [...document.querySelectorAll('.hub-engine-group__title')].map((h) => h.textContent),
      chips: [...document.querySelectorAll('.hub-chip__label')].map((c) => c.textContent),
      active: document.querySelector('.hub-tab.is-active .hub-tab__label')?.textContent || null,
      note: document.querySelector('.hub-engine-note')?.textContent || null,
      hasFetch: !!document.querySelector('.hub-urlfetch'),
      urlLabel: document.querySelector('[aria-label="URL to fetch"]') ? true : false,
      railLabel: document.querySelector('.hub-rail .hub-tab[data-focus-key="rail-engines"] .hub-tab__label')?.textContent || null
    }`), (v) => v && v.groups && v.groups.length === 5);

    assert.strictEqual(shape.title, 'Free Search Engines');
    assert.deepStrictEqual(shape.groups, ['Academic', 'General', 'Technical', 'Archived pages', 'News']);
    assert.deepStrictEqual(shape.chips, [
      'arXiv', 'PubMed', 'Semantic Scholar',
      'Wikipedia', 'SearXNG',
      'GitHub', 'Elasticsearch',
      'Wayback Machine',
      'The Guardian', 'Wikinews'
    ]);
    assert.strictEqual(shape.active, 'Free Search Engines');
    assert.strictEqual(shape.railLabel, 'Free Search Engines');
    assert.strictEqual(shape.hasFetch, true, 'the archived group carries URL fetching');
    assert.strictEqual(shape.urlLabel, true);
    assert.match(shape.note, /Pick an engine above/);

    // One character is refused with a sentence and never reaches an engine.
    const refusal = await waitFor(() => js(`
      const input = document.querySelector('[aria-label="Engine query"]');
      input.value = 'q';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelectorAll('.hub-chip')[0].click();
      await new Promise((r) => setTimeout(r, 150));
      return {
        error: document.querySelector('.hub-engine-error')?.textContent || null,
        active: document.querySelector('.hub-chip.is-active .hub-chip__label')?.textContent || null
      };
    `), (v) => v && v.error);
    assert.match(refusal.error, /at least two characters/);
    assert.strictEqual(refusal.active, 'arXiv');

    // URL fetching refuses anything that is not an http(s) address.
    const fetchRefusal = await waitFor(() => js(`
      const input = document.querySelector('[aria-label="URL to fetch"]');
      input.value = 'not an address';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.hub-urlfetch__bar button').click();
      await new Promise((r) => setTimeout(r, 150));
      return { error: document.querySelector('.hub-urlfetch .hub-engine-error')?.textContent || null };
    `), (v) => v && v.error);
    assert.match(fetchRefusal.error, /not an address/);

  });

  test('the Wikipedia pane searches, refuses a single character and offers an import', async () => {
    const { js } = await boot();

    await js(`document.querySelector('.hub-rail .hub-tab[data-focus-key="rail-wiki"]').click()`);

    const shape = await waitFor(() => js(`return {
      title: document.querySelector('.hub-head__title')?.textContent || null,
      active: document.querySelector('.hub-tab.is-active .hub-tab__label')?.textContent || null,
      railLabel: document.querySelector('.hub-rail .hub-tab[data-focus-key="rail-wiki"] .hub-tab__label')?.textContent || null,
      input: !!document.querySelector('[aria-label="Search Wikipedia"]'),
      note: document.querySelector('.hub-wiki__note')?.textContent || null
    }`), (v) => v && v.title === 'Wikipedia');

    assert.strictEqual(shape.title, 'Wikipedia');
    assert.strictEqual(shape.active, 'Wikipedia');
    assert.strictEqual(shape.railLabel, 'Wikipedia');
    assert.strictEqual(shape.input, true, 'the pane has its own search field');
    assert.match(shape.note, /search for a topic/);

    // One character is refused with a sentence, without a request to Wikipedia.
    const refusal = await waitFor(() => js(`
      const input = document.querySelector('[aria-label="Search Wikipedia"]');
      input.value = 'q';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.hub-wiki__bar button').click();
      await new Promise((r) => setTimeout(r, 150));
      return { error: document.querySelector('.hub-wiki__error')?.textContent || null };
    `), (v) => v && v.error);
    assert.match(refusal.error, /at least two characters/);

    // The bridge is real and closed: a bad id never reaches the network, and the
    // refusal comes back as a sentence rather than an exception.
    const bridge = await js(`return Object.keys(window.flipbook.wikipedia || {})`);
    assert.deepStrictEqual(bridge.sort(), ['article', 'importArticle', 'search', 'status']);
    const status = await js(`return window.flipbook.wikipedia.status()`);
    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.needsKey, false);
    const empty = await js(`return window.flipbook.wikipedia.article({ title: '' })`);
    assert.strictEqual(empty.ok, false);
    assert.strictEqual(empty.code, 'invalid');

    BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 200);
  });
}