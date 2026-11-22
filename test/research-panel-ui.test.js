// test/research-panel-ui.test.js
// The AI Research panel, driven through the live renderer.
//
// No document is opened and no source is contacted, so nothing here waits on a
// network. What is checked is the wiring a unit test cannot see: that the panel
// registers and mounts, that all six sections exist, that the Discover section
// exposes the stable mount point a future orchestration layer attaches to, that
// a paper-less state is explained rather than blank, and that the queue and
// insights sections render without a renderer error.
//
// Run with:
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/research-panel-ui.test.js
const { test, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('research panel UI tests require the Electron runtime', { skip: 'run under the Electron binary without ELECTRON_RUN_AS_NODE' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  app.setName('flipbook');
  // A private userData directory: the panel is tested in its empty state, and a
  // test run must not close or rewrite the operator's restored workspace.
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-research-ui-'));
  app.setPath('userData', userData);

  let openWindow = null;
  // The tests leave a BrowserWindow alive; in Electron that keeps the process up
  // even after the TAP summary, so close it explicitly.
  after(() => {
    try { if (openWindow && !openWindow.isDestroyed()) openWindow.destroy(); } catch (_) {}
    app.quit();
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  });

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();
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
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) errors.push(msg);
    });
    openWindow = win;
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

  test('the AI Research panel', async (t) => {
    const { js, errors } = await boot();

    await t.test('the panel is registered and reachable from the drawer', async () => {
      const state = await js(`
        return {
          registered: [...window.Spaces._panels.keys()].includes('research'),
          api: ['panel','runPanel','cancelPanel','profileFor','insights','importPaper'].map((name) => [name, typeof window.flipbook.discovery[name]]),
          command: typeof window.Spaces.commands['panel.research']
        };
      `);
      assert.equal(state.registered, true, 'the research panel registered');
      for (const [name, type] of state.api) assert.equal(type, 'function', `discovery.${name}`);
      assert.equal(state.command, 'function', 'the panel has a command');
    });

    await t.test('opening it mounts six sections and the Discover mount point', async () => {
      const painted = await js(`
        window.Spaces.open('research');
        await new Promise((r) => setTimeout(r, 900));
        const drawer = document.getElementById('spaceDrawer');
        const panel = drawer.querySelector('.sp-panel[data-panel="research"]');
        return {
          visible: drawer && !drawer.hidden,
          panel: Boolean(panel),
          title: panel && panel.querySelector('.rspan__title') ? panel.querySelector('.rspan__title').textContent : null,
          tabs: panel ? [...panel.querySelectorAll('.rspan__tab')].map((el) => el.textContent) : [],
          discoverActions: Boolean(panel && panel.querySelector('.rspan__discover-actions')),
          empty: panel && panel.querySelector('.rspan-empty__title') ? panel.querySelector('.rspan-empty__title').textContent : null
        };
      `);
      assert.equal(painted.visible, true);
      assert.equal(painted.panel, true);
      assert.equal(painted.title, 'AI Research');
      assert.deepEqual(painted.tabs, ['Ask AI', 'Chat', 'Insights', 'Discover', 'Sources', 'Queue']);
      assert.equal(painted.discoverActions, true, 'the stable orchestration mount point exists');
      assert.match(painted.empty || '', /No document open/, 'a paper-less panel explains itself');
    });

    await t.test('the queue and insights sections render their own states', async () => {
      const result = await js(`
        const panel = document.querySelector('.sp-panel[data-panel="research"]');
        const click = async (label) => {
          const tab = [...panel.querySelectorAll('.rspan__tab')].find((el) => el.textContent === label);
          tab.click();
          await new Promise((r) => setTimeout(r, 500));
        };
        await click('Queue');
        const queue = {
          title: panel.querySelector('.rspan-queue__title') ? panel.querySelector('.rspan-queue__title').textContent : null,
          empty: panel.querySelector('.rspan-empty__title') ? panel.querySelector('.rspan-empty__title').textContent : null
        };
        await click('Insights');
        const insights = {
          empty: panel.querySelector('.rspan-empty__title') ? panel.querySelector('.rspan-empty__title').textContent : null
        };
        await click('Discover');
        const back = Boolean(panel.querySelector('.rspan__discover-actions'));
        return { queue, insights, back };
      `);
      assert.equal(result.queue.title, 'Reading queue');
      assert.match(result.queue.empty || '', /queue is empty/i);
      assert.match(result.insights.empty || '', /No document open/i);
      assert.equal(result.back, true, 'returning to Discover restores its actions');
    });

    await t.test('no renderer errors were logged while driving the panel', async () => {
      const real = errors.filter((message) => !/Autofill|devtools|Electron Security Warning|GNotificationCenterDelegate|objc\[/i.test(message));
      assert.deepEqual(real, []);
      await js(`window.Spaces.close(); return true;`);
    });
  });
}
