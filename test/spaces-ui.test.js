// test/spaces-ui.test.js
// Behavioural coverage for the Phase-3 research workspace surfaces that only
// exist in a live renderer: the workspace switcher, the research drawer, the
// overlays and the keyboard shortcuts that open them.
//
// The assertions are DOM-state assertions because the bugs worth guarding
// against here are invisible to a static check: a switcher that never fills in,
// a panel that throws while mounting, an overlay that opens twice.
//
// Run with: npm run test:electron
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('spaces UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  // Never run these against the operator's own session: the tests open
  // documents, add workspaces and write notes.
  require(path.join(__dirname, 'helpers', 'sandbox.js')).useSandboxUserData(app);

  let win;
  let run;

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();

    const errors = [];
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
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await wait(1800);
    const runFn = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        err.rendererErrors = errors;
        throw err;
      }
    };
    runFn.errors = errors;
    return runFn;
  }

  test('research workspace chrome', async (t) => {
    run = await bootRenderer();

    await t.test('the modules load and register', async () => {
      const state = await run(`
        return {
          model: Boolean(window.SpaceModel),
          host: Boolean(window.Spaces),
          panels: window.Spaces ? [...window.Spaces._panels.keys()] : [],
          overlays: window.Spaces ? [...window.Spaces._overlays.keys()] : [],
          spacesApi: Boolean(window.TabManager && window.TabManager.spaces)
        };
      `);
      assert.equal(state.model, true, 'SpaceModel loaded');
      assert.equal(state.host, true, 'Spaces host loaded');
      for (const name of ['assistant', 'notes', 'related', 'research']) {
        assert.ok(state.panels.includes(name), `${name} panel registered`);
      }
      assert.ok(state.panels.length >= 4, 'at least the four research panels are registered');
      assert.deepEqual(state.overlays.sort(), ['collections', 'history', 'organize', 'overview', 'search', 'snapshots'], 'six overlays registered');
      assert.equal(state.spacesApi, true, 'TabManager exposes the spaces API');
    });

    await t.test('the switcher is built and knows the active workspace', async () => {
      await wait(600);
      const state = await run(`
        const btn = document.getElementById('spaceBtn');
        const list = document.getElementById('spaceNavList');
        return {
          exists: !!btn,
          name: btn ? (btn.querySelector('.space-switch__name') || {}).textContent : null,
          sidebar: list ? list.querySelectorAll('.space-nav__item').length : 0,
          spaces: window.TabManager.spaces().length
        };
      `);
      assert.equal(state.exists, true, 'switcher button exists');
      assert.ok(state.name && state.name.length, 'switcher shows a workspace name');
      assert.ok(state.spaces >= 1, 'at least one workspace exists');
      assert.ok(state.sidebar >= 1, 'the sidebar lists workspaces');
    });

    await t.test('a new workspace can be created, switched to and deleted', async () => {
      const created = await run(`
        const before = window.TabManager.spaces().length;
        const space = window.TabManager.createSpace({ name: 'Test Space' });
        await new Promise((r) => setTimeout(r, 250));
        return { before, after: window.TabManager.spaces().length, id: space && space.id, name: space && space.name };
      `);
      assert.equal(created.after, created.before + 1, 'workspace added');
      assert.equal(created.name, 'Test Space');

      const active = await run(`return (window.TabManager.spaces().find((s) => s.active) || {}).id;`);
      assert.equal(active, created.id, 'the new workspace is active');

      const removed = await run(`
        await window.TabManager.deleteSpace(${JSON.stringify(created.id)});
        await new Promise((r) => setTimeout(r, 250));
        return { count: window.TabManager.spaces().length, active: (window.TabManager.spaces().find((s) => s.active) || {}).id };
      `);
      assert.equal(removed.count, created.before, 'workspace deleted');
      assert.equal(removed.active, created.before > 0 ? removed.active : null);
    });

    await t.test('the research drawer mounts a panel without throwing', async () => {
      await run(`window.Spaces.open('notes'); return true;`);
      await wait(700);
      const state = await run(`
        const drawer = document.getElementById('spaceDrawer');
        return {
          visible: drawer && !drawer.hidden,
          readerPadded: document.getElementById('reader').classList.contains('sp-drawer-open'),
          panel: drawer && drawer.querySelector('.sp-panel') ? drawer.querySelector('.sp-panel').dataset.panel : null,
          tabs: drawer ? drawer.querySelectorAll('.sp-drawer__tab').length : 0,
          width: drawer ? getComputedStyle(document.getElementById('reader')).getPropertyValue('--sp-drawer-w') : ''
        };
      `);
      assert.equal(state.visible, true, 'drawer is visible');
      assert.equal(state.readerPadded, true, 'the reader reserves room for the drawer');
      assert.equal(state.panel, 'notes', 'the notes panel mounted');
      assert.ok(state.tabs >= 4, 'AI research, assistant, notes and related tabs are present');
      assert.ok(state.width && state.width !== '0px', 'a width is published for the stage padding');
      assert.equal(await run(`return window.Spaces.activePanel;`), 'notes');
      await run(`window.Spaces.close(); return true;`);
    });

    await t.test('each overlay opens, renders and closes', async () => {
      for (const name of ['search', 'overview', 'collections', 'history', 'organize', 'snapshots']) {
        await run(`window.Spaces.overlay('${name}'); return true;`);
        await wait(500);
        const open = await run(`
          const root = document.getElementById('spaceOverlay');
          const body = root.querySelector('.sp-overlay__body');
          return { open: !root.hidden, children: body ? body.children.length : 0, title: root.querySelector('.sp-sheet__title').textContent };
        `);
        assert.equal(open.open, true, `${name} opened`);
        assert.ok(open.children > 0, `${name} rendered content`);
        assert.ok(open.title.length > 0, `${name} has a title`);
        await run(`window.Spaces.closeOverlay(); return true;`);
        await wait(200);
        const closed = await run(`return document.getElementById('spaceOverlay').hidden;`);
        assert.equal(closed, true, `${name} closed`);
      }
    });

    await t.test('keyboard shortcuts reach the same commands', async () => {
      const press = (key, options = {}) =>
        run(`
          document.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: ${JSON.stringify(key)}, metaKey: true, bubbles: true }, ${JSON.stringify(options)})));
          return true;
        `);

      await press('f', { shiftKey: true });
      await wait(400);
      assert.equal(await run(`return !document.getElementById('spaceOverlay').hidden;`), true, '⌘⇧F opens search');
      await press('Escape');
      await wait(200);
      assert.equal(await run(`return document.getElementById('spaceOverlay').hidden;`), true, 'Escape closes it');

      await press('n', { shiftKey: true });
      await wait(500);
      assert.equal(await run(`return window.Spaces.activePanel;`), 'notes', '⌘⇧N opens the notes panel');

      await press('Escape');
      await wait(300);
      assert.equal(await run(`return window.Spaces.activePanel;`), null, 'Escape closes the drawer');

      await press('o', { shiftKey: true, altKey: true });
      await wait(400);
      assert.equal(await run(`return !document.getElementById('spaceOverlay').hidden;`), true, '⌘⌥⇧O opens the overview');
      await press('Escape');
      await wait(200);

      // ⌘⌥1 switches to the first workspace without touching the tab strip.
      const switched = await run(`
        const spaces = window.TabManager.spaces();
        const second = spaces[1] || window.TabManager.createSpace({ name: 'Second' });
        await new Promise((r) => setTimeout(r, 300));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', metaKey: true, altKey: true, bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        return { active: (window.TabManager.spaces().find((s) => s.active) || {}).name, wanted: spaces[0].name };
      `);
      assert.equal(switched.active, switched.wanted, '⌘⌥1 activates the first workspace');
    });

    await t.test('no renderer errors were logged while driving the surfaces', async () => {
      // console-message level 2 is a warning, 3 an error; the harness keeps both.
      const noisy = (run.errors || []).filter((m) => !/Autofill|DevTools|source map/i.test(m));
      assert.deepEqual(noisy, [], `renderer logged: ${noisy.join(' | ')}`);
    });
  });

  test.after(() => {
    if (win) win.destroy();
  });
}
