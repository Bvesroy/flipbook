// test/cloud-ui.test.js
// The Cloud and All Files sections driven through the live renderer, the real
// IPC envelope, the real service and the real SQLite library.
//
// Nothing here mocks a cloud file: rows are written through
// `createCloudService`/the indexer exactly as a sync would write them, then the
// section is mounted the way the Explorer shell mounts it. What is being checked
// is the wiring a unit test cannot see — that the preload bridge exists, that
// the empty state names all four providers, that an indexed document paints,
// that one document in two places becomes one All Files row with two source
// badges, and that graph mode delegates to the shared engine.
//
// Run with:
//   npm run test:cloud:ui
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Cloud UI tests require the Electron runtime', { skip: 'run with the Electron app binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');

  async function boot() {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-cloud-ui-'));
    app.setPath('userData', userData);
    if (!app.isReady()) await app.whenReady();

    // Build the library directly instead of through registerIpc: this test
    // exercises Feature 03's own IPC surface, and must not fail because an
    // unrelated feature is mid-edit in the shared IPC composition root.
    const { createStore } = require(path.join(ROOT, 'main', 'store.js'));
    const { createCloudService } = require(path.join(ROOT, 'main', 'cloud', 'index.js'));
    const { registerCloudIpc } = require(path.join(ROOT, 'main', 'cloud', 'ipc.js'));
    const { ipcMain } = require('electron');
    const store = createStore(path.join(userData, 'flipbook.db'));
    const service = createCloudService({
      store,
      userData,
      openExternal: async () => {},
      autoSync: false,
      log: () => {}
    });
    // The renderer's other modules call their own bridges at load. Missing
    // handlers answer with a rejected promise, which is noise, not failure; the
    // Cloud sections are mounted directly and only use cloud:*.
    const originalHandle = ipcMain.handle.bind(ipcMain);
    const known = new Set();
    ipcMain.handle = (channel, handler) => {
      if (!known.has(channel) && !String(channel).startsWith('cloud:')) {
        known.add(channel);
        return originalHandle(channel, async () => null);
      }
      return originalHandle(channel, handler);
    };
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
    registerCloudIpc({
      ipcMain,
      service,
      broadcast: (channel, payload) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send(channel, payload);
        }
      },
      log: () => {}
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1400);

    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    return { win, js, errors, store, service, userData };
  }

  function seedCloudDocument(store, service, { title = 'Robotics', pathName = '/Research/Robotics/paper.pdf', bytes = null } = {}) {
    const account = store.cloud.accounts.upsert({
      provider: 'google-drive',
      externalId: 'google-account-1',
      email: 'researcher@example.com',
      displayName: 'Researcher',
      status: 'connected'
    });
    const { item } = store.cloud.items.upsert({
      accountId: account.id,
      provider: 'google-drive',
      remoteId: 'drive-file-1',
      name: pathName.split('/').pop(),
      path: pathName,
      parentRemoteId: '/Research/Robotics',
      isFolder: false,
      sizeBytes: bytes ? bytes.length : 42,
      revision: 'rev-1',
      modifiedAt: new Date().toISOString()
    });
    const indexer = service._internals.indexer;
    const result = indexer.indexItem(item, account);
    return { account, item: store.cloud.items.get(item.id), book: result.book };
  }

  test('the Cloud section and the unified All Files section', async (t) => {
    const { win, js, store, service, errors } = await boot();
    // Electron on macOS keeps the process alive after the last window closes,
    // so the test must end the app itself. Without this the suite passes and
    // then hangs until the runner is killed.
    t.after(() => {
      try { if (store && typeof store.close === 'function') store.close(); } catch (_) {}
      if (win && !win.isDestroyed()) win.destroy();
      setImmediate(() => app.exit(0));
    });

    await t.test('the preload bridge is present with operations and no token access', async () => {
      const info = await js(`
        const bridge = window.flipbookCloud;
        const status = await bridge.status();
        return {
          hasBridge: Boolean(bridge),
          methods: Object.keys(bridge).sort(),
          accounts: status.accounts.length,
          tokensExposed: status.security.tokensExposedToRenderer,
          providerCount: status.providers.length,
          configured: status.configuration.length
        };
      `);
      assert.equal(info.hasBridge, true);
      for (const method of ['status', 'connect', 'disconnect', 'sync', 'listCloud', 'listAll', 'open', 'graph', 'onEvent']) {
        assert.ok(info.methods.includes(method), `bridge is missing ${method}`);
      }
      assert.equal(info.accounts, 0);
      assert.equal(info.tokensExposed, false);
      assert.equal(info.providerCount, 4);
      assert.equal(info.configured, 4);
      assert.ok(!info.methods.includes('invoke'));
    });

    await t.test('the Cloud empty state names all four providers and their setup', async () => {
      const rendered = await js(`
        const host = document.createElement('div');
        host.style.height = '600px';
        document.body.appendChild(host);
        window.CloudExplorer.mount(host, { mode: 'grid' });
        await new Promise((resolve) => setTimeout(resolve, 600));
        const text = host.textContent;
        const providers = [...host.querySelectorAll('.provider-row__name')].map((node) => node.textContent);
        const result = { text, providers, hasSection: host.dataset.explorerSection };
        window.CloudExplorer.destroy();
        host.remove();
        return result;
      `);
      assert.equal(rendered.hasSection, 'cloud');
      assert.deepEqual(rendered.providers, ['Google Drive', 'Dropbox', 'OneDrive', 'iCloud Drive']);
      assert.match(rendered.text, /shows documents from the accounts you connect/i);
      assert.match(rendered.text, /downloaded when you open it/i);
    });

    // The account and its document are written the way a sync writes them.
    const seeded = seedCloudDocument(store, service, {
      bytes: Buffer.from('%PDF-1.7 cloud document')
    });
    assert.ok(seeded.book && seeded.book.id);

    await t.test('an indexed cloud document paints in the Cloud section', async () => {
      const rendered = await js(`
        const host = document.createElement('div');
        host.style.height = '600px';
        document.body.appendChild(host);
        window.CloudExplorer.mount(host, { mode: 'grid' });
        await new Promise((resolve) => setTimeout(resolve, 800));
        const cards = [...host.querySelectorAll('.card')];
        const result = {
          count: cards.length,
          titles: cards.map((card) => card.querySelector('.card__title')?.textContent),
          hasSourceBadge: Boolean(host.querySelector('.badge[data-source="google-drive"]')),
          path: host.textContent.includes('/Research/Robotics/paper.pdf'),
          hasDelete: /delete.*cloud|remove from drive/i.test(host.textContent)
        };
        window.CloudExplorer.destroy();
        host.remove();
        return result;
      `);
      assert.equal(rendered.count, 1);
      assert.deepEqual(rendered.titles, ['paper']);
      assert.equal(rendered.hasSourceBadge, true);
      assert.equal(rendered.path, true);
      assert.equal(rendered.hasDelete, false);
    });

    await t.test('the same bytes on disk and in the cloud become one All Files row with two sources', async () => {
      const bytes = Buffer.from('%PDF-1.7 the same paper');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-cloud-bytes-'));
      const localPath = path.join(dir, 'same-paper.pdf');
      const copyPath = path.join(dir, 'same-paper-drive.pdf');
      fs.writeFileSync(localPath, bytes);
      fs.writeFileSync(copyPath, bytes);

      const localId = store.addBook({ title: 'Same Paper', author: 'Ada Lovelace', path: localPath, sizeBytes: bytes.length });
      const cloudId = store.addBook({ title: 'Same Paper', author: 'Ada Lovelace', path: 'cloud://google-drive/x', sizeBytes: bytes.length });
      store.updateBook(cloudId, {
        origin: 'remote',
        source: 'remote',
        remoteProvider: 'google-drive',
        cloudAccountId: seeded.account.id,
        offlineCopyPath: copyPath,
        offlineCopyBytes: bytes.length,
        offlineState: 'complete'
      });
      await service._internals.deduper.scan();

      const pairs = store.cloud.duplicates.list();
      assert.ok(pairs.length >= 1, 'the hash pass must record the pair');

      const rendered = await js(`
        const host = document.createElement('div');
        host.style.height = '700px';
        document.body.appendChild(host);
        window.AllFilesView.mount(host, { mode: 'list' });
        await new Promise((resolve) => setTimeout(resolve, 900));
        const result = {
          text: host.textContent,
          rows: host.querySelectorAll('.row').length,
          badges: [...host.querySelectorAll('.badge[data-source]')].map((badge) => badge.dataset.source),
          hasLocal: Boolean(host.querySelector('.badge[data-source="local"]')),
          hasDrive: Boolean(host.querySelector('.badge[data-source="google-drive"]')),
          hasNote: /content hash/i.test(host.textContent)
        };
        window.AllFilesView.destroy();
        host.remove();
        return result;
      `);
      assert.ok(rendered.rows >= 1);
      assert.equal(rendered.hasLocal, true);
      assert.equal(rendered.hasDrive, true);
      assert.ok(rendered.badges.includes('local') && rendered.badges.includes('google-drive'));
      assert.equal(rendered.hasNote, true);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await t.test('graph mode delegates to the shared engine, or says it is missing', async () => {
      const info = await js(`
        const host = document.createElement('div');
        host.style.height = '620px';
        document.body.appendChild(host);
        window.CloudExplorer.mount(host, { mode: 'graph' });
        await new Promise((resolve) => setTimeout(resolve, 700));
        const shared = window.KnowledgeGraph && typeof window.KnowledgeGraph.mount === 'function';
        const fallback = /graph engine is not loaded/i.test(host.textContent);
        const result = {
          shared,
          fallback,
          session: Boolean(window.KnowledgeGraph.session),
          // Either the shared engine mounted, or the section said so. A third
          // possibility — a second, home-made graph — is what must never happen.
          canvases: host.querySelectorAll('canvas').length,
          legacyEngine: Boolean(window.KnowledgeGraph && window.KnowledgeGraph.setGraph)
        };
        window.CloudExplorer.destroy();
        host.remove();
        return result;
      `);
      // The engine's global was briefly reused by another feature; that is
      // fixed, so graph mode must now reach the shared engine. The fallback
      // remains the required behaviour if the engine is ever absent again.
      assert.equal(info.shared, true, 'the shared graph engine must be loaded');
      assert.equal(info.fallback, false, 'graph mode must not fall back when the engine is present');
      assert.equal(info.session, true, 'graph mode must mount a session in the shared engine');
      // The engine paints onto a canvas; that canvas is the engine's, not a
      // second renderer. What must be absent is another graph global.
      assert.equal(info.legacyEngine, false);
    });

    await t.test('the renderer logged no cloud errors while all of this ran', async () => {
      // A section that paints but throws in a listener is still broken. Filter
      // to this feature's own messages so unrelated modules cannot fail it.
      const cloudErrors = errors.filter((message) => /cloud|flipbookCloud/i.test(message));
      assert.deepEqual(cloudErrors, []);
    });
  });
}
