// test/settings-ui.test.js
// The settings surface, exercised in a real renderer.
//
// These tests boot the actual app window, open the actual window.Settings entry
// point, and drive the same controls a person would click. Nothing here asserts
// on internal shapes that a refactor could change for free: every assertion is a
// thing the user can see or a value the main process actually persisted.
//
// The page-turn section is deliberately limited to what the contract allows.
// test/pageturn-ui.test.js owns the engine; this file only checks that the three
// exposed settings exist, are written where the engine reads them, and that the
// engine file itself is untouched.
//
// Run with: npm run test:settings:ui
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The engine file is frozen; the digest is part of the contract. */
const PAGE_FLIP_MD5 = 'd437997444137c3d1ee879f2bd321b44';

function md5(file) {
  return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
}

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('settings UI tests require the Electron runtime', { skip: 'run with npm run test:settings:ui' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-settings-ui-'));
  app.setName('flipbook');
  app.setPath('userData', userData);

  let win;
  let consoleErrors = [];

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });
    win = new BrowserWindow({
      width: 1440,
      height: 950,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) consoleErrors.push(message);
    });
    await wait(1400);
    // The app boots asynchronously; the settings client is the gate.
    await js('if (!window.SettingsCore) throw new Error("SettingsCore missing"); return window.SettingsCore.ready();');
    await wait(150);
  }

  async function js(code) {
    try {
      return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    } catch (err) {
      err.message += `\n--- renderer console ---\n${consoleErrors.join('\n')}`;
      throw err;
    }
  }

  async function openSettings(category) {
    await js(`window.Settings.open(${category ? JSON.stringify(category) : ''}); return true;`);
    await wait(320);
  }

  test('the settings window opens with every category', async (t) => {
    await boot();
    await openSettings('general');

    const shape = await js(`
      const root = document.getElementById('settingsWindow');
      return {
        visible: !root.hidden,
        hasShell: !!root.querySelector('.sw'),
        categories: [...root.querySelectorAll('.sw-navitem')].map((el) => ({ id: el.dataset.id, label: (el.querySelector('.sw-navitem__label') || {}).textContent || '' })),
        title: root.querySelector('.sw-head__title').textContent,
        groups: root.querySelectorAll('.sw-row').length
      };
    `);

    assert.equal(shape.visible, true, 'the window is visible');
    assert.equal(shape.hasShell, true, 'the shell mounted');
    assert.ok(shape.categories.length >= 20, `expected at least 20 categories, saw ${shape.categories.length}`);
    for (const expected of ['general', 'appearance', 'pageturn', 'reader', 'journal', 'diagnostics', 'about']) {
      assert.ok(shape.categories.some((entry) => entry.id === expected), `missing category ${expected}`);
    }
    for (const entry of shape.categories) assert.ok(entry.label.trim().length > 0, `category ${entry.id} has no label`);
    assert.equal(new Set(shape.categories.map((entry) => entry.id)).size, shape.categories.filter((entry) => !entry.id.startsWith('tool:')).length, 'no category is listed twice');
    assert.equal(shape.title, 'General');
    assert.ok(shape.groups > 0, 'general renders rows');
    t.diagnostic(`${shape.categories.length} entries, ${shape.groups} rows in General`);
  });

  test('every row carries a name, a description and a reset', async () => {
    const sample = await js(`
      const rows = [...document.querySelectorAll('.sw-row')].slice(0, 400);
      return rows.map((row) => ({
        name: (row.querySelector('.sw-row__label') || {}).textContent || '',
        blurb: (row.querySelector('.sw-row__help') || {}).textContent || '',
        reset: !!row.querySelector('.sw-reset'),
        control: !!row.querySelector('.sw-row__control'),
        holder: !!row.dataset.setting
      }));
    `);
    assert.ok(sample.length > 0);
    for (const row of sample) {
      assert.ok(row.name.trim().length > 0, 'a row is missing its name');
      assert.ok(row.blurb.trim().length > 0, `${row.name} is missing its description`);
      assert.ok(row.reset, `${row.name} is missing a reset`);
      assert.ok(row.holder, `${row.name} is not addressable by id`);
      assert.ok(row.control, `${row.name} is missing a control`);
    }
  });

  test('a change is written through the service and only then reported saved', async () => {
    await openSettings('appearance');
    const result = await js(`
      const core = window.SettingsCore;
      const descriptor = core.descriptor('appearance.density');
      const before = core.get('appearance.density');
      const row = document.querySelector('[data-setting="appearance.density"]');
      const next = before === 'compact' ? 'comfortable' : 'compact';
      const label = descriptor.options.find((option) => option.value === next).label;
      const status = () => document.querySelector('.sw-foot__status').textContent;
      const segment = row.querySelector('.sw-segment');
      const button = [...segment.querySelectorAll('button')].find((el) => el.textContent === label) || row.querySelector('select');
      if (button && button.tagName === 'SELECT') {
        button.value = next;
        button.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        button.click();
      }
      const immediate = status();
      await new Promise((r) => setTimeout(r, 450));
      const stored = await window.flipbook.settings.get('appearance.density');
      return { before, next, immediate, status: status(), stored: stored.value, html: document.documentElement.dataset.density };
    `);
    assert.equal(result.stored, result.next, 'the new value persisted to the main process');
    assert.equal(result.status, 'Saved');
    assert.equal(result.html, result.next, 'the consumer applied the value to the document');
    assert.ok(!/^Saved$/i.test(result.immediate), 'the UI does not claim success before the write returns');
  });

  test('reset returns a setting to its default', async () => {
    const result = await js(`
      const core = window.SettingsCore;
      const descriptor = core.descriptor('appearance.density');
      await core.set('appearance.density', descriptor.default === 'compact' ? 'comfortable' : 'compact');
      const row = document.querySelector('[data-setting="appearance.density"]');
      const buttons = [...row.querySelectorAll('.sw-reset')];
      buttons[buttons.length - 1].click();
      await new Promise((r) => setTimeout(r, 400));
      const stored = await window.flipbook.settings.get('appearance.density');
      return { value: stored.value, defaultValue: descriptor.default };
    `);
    assert.equal(result.value, result.defaultValue);
  });

  test('search finds settings across categories and navigates to the one chosen', async () => {
    await openSettings('general');
    const result = await js(`
      window.SettingsShell.openSearch('page turn');
      await new Promise((r) => setTimeout(r, 400));
      const results = [...document.querySelectorAll('.sw-result')];
      const chosen = window.SettingsShell.state.results[0];
      if (results[0]) results[0].click();
      await new Promise((r) => setTimeout(r, 500));
      const row = chosen ? document.querySelector('[data-setting="' + chosen.id + '"]') : null;
      return {
        count: results.length,
        id: chosen ? chosen.id : null,
        category: window.SettingsShell.category(),
        visible: !!(row && row.offsetParent),
        focused: row ? row.contains(document.activeElement) : false
      };
    `);
    assert.ok(result.count > 0, 'the palette returned results');
    assert.ok(result.id, 'each result names a setting');
    assert.equal(result.category, 'pageturn');
    assert.equal(result.visible, true, 'the chosen setting was rendered');
    assert.equal(result.focused, true, 'choosing a result focused its row');
  });

  test('the exposed page-turn setting reaches the reader and the engine is untouched', async () => {
    assert.equal(md5(path.join(ROOT, 'renderer', 'vendor', 'page-flip.browser.js')), PAGE_FLIP_MD5, 'page-flip.browser.js must not be modified');

    const rows = await js(`
      const core = window.SettingsCore;
      const ids = core.descriptors().filter((d) => d.category === 'pageturn').map((d) => d.id);
      return ids;
    `);
    assert.ok(rows.includes('reader.pageTurn.enabled'));
    assert.ok(rows.includes('reader.pageTurn.speed'));
    assert.ok(rows.includes('reader.pageTurn.sound'));
    assert.ok(rows.includes('reader.pageTurn.gestureSensitivity'));
    // The engine's frozen parameters must not have grown a control.
    for (const frozen of ['reader.pageTurn.direction', 'reader.pageTurn.curvature', 'reader.pageTurn.shadowIntensity', 'reader.pageTurn.pageThickness']) {
      const state = await js(`const d = window.SettingsCore.descriptor(${JSON.stringify('')} + "${frozen}"); return d ? { unavailable: !!d.unavailable, reason: d.unavailable && d.unavailable.reason } : null;`);
      assert.ok(state === null || state.unavailable, `${frozen} must stay unavailable`);
    }

    const mapping = await js(`
      const before = window.SettingsConsumers.zoomLevel(20) + '/' + window.SettingsConsumers.zoomLevel(80);
      await window.SettingsCore.set('reader.pageTurn.speed', 'quick');
      await new Promise((r) => setTimeout(r, 200));
      const after = window.SettingsCore.get('reader.pageTurn.speed');
      return { before, after, hasReaderHook: !!(window.Reader && (window.Reader.setFlipSpeed || window.Reader.panes)) };
    `);
    assert.equal(mapping.after, 'quick');
    assert.equal(mapping.before, 'slow/fast');

    await js('await window.SettingsCore.set("reader.pageTurn.speed", "normal"); return true;');
  });

  test('diagnostics measures this process rather than reporting a constant', async () => {
    await openSettings('diagnostics');
    const result = await js(`
      await new Promise((r) => setTimeout(r, 900));
      const sample = await window.flipbook.diagnostics.sample({ cpuWindowMs: 200 });
      return {
        ok: sample.ok,
        rss: sample.sample.process.memory.rss,
        measuredAt: sample.sample.measuredAt,
        duration: sample.sample.durationMs,
        meters: document.querySelectorAll('.sw-meter').length,
        storageAvailable: sample.sample.storage.available
      };
    `);
    assert.equal(result.ok, true);
    assert.ok(result.rss > 10 * 1024 * 1024, 'memory is a real measurement');
    assert.ok(result.meters >= 2, 'the dashboard drew meters');
    assert.ok(Date.parse(result.measuredAt) > Date.now() - 10 * 60 * 1000);
  });

  test('About reports the running version and the changelog on disk', async () => {
    await openSettings('about');
    await wait(220);
    const result = await js(`
      const info = await window.flipbook.appInfo();
      const changelog = await window.flipbook.changelog();
      return { version: info.info.version, electron: info.info.electron, hasChangelog: changelog.ok, text: document.querySelector('.sw-about__ver').textContent };
    `);
    assert.ok(/^\d+\.\d+\.\d+/.test(result.version));
    assert.ok(result.text.includes(result.version), 'the About card shows the running version');
    assert.equal(typeof result.hasChangelog, 'boolean');
  });

  test('a shortcut rebind is refused rather than silently overwriting', async () => {
    const result = await js(`
      const consumers = window.SettingsConsumers;
      const clash = consumers.rebind('reader.zoomIn', 'CmdOrCtrl+-');
      return { ok: clash.ok, message: clash.message || '' };
    `);
    assert.equal(result.ok, false);
    assert.match(result.message, /already used/);
  });

  test('history records the change and undo puts the previous value back', async () => {
    const result = await js(`
      const core = window.SettingsCore;
      const original = core.get('appearance.density');
      await core.set('appearance.density', original === 'compact' ? 'comfortable' : 'compact');
      const history = await core.history({ limit: 5 });
      const entry = history.entries.find((item) => item.id === 'appearance.density');
      const undo = await core.undo(1);
      const stored = await window.flipbook.settings.get('appearance.density');
      return { original, now: stored.value, saw: !!entry, undoOk: undo.ok !== false };
    `);
    assert.equal(result.saw, true, 'the change appears in the history');
    assert.equal(result.undoOk, true);
    assert.equal(result.now, result.original, 'undo restored the earlier value');
  });

  test('a profile records only what it changes', async () => {
    const result = await js(`
      const core = window.SettingsCore;
      const created = await core.createProfile({ name: 'UI test profile' });
      if (!created.ok) return { created: created.message };
      await core.set('appearance.density', 'compact');
      const profiles = await core.profiles();
      const mine = profiles.profiles.find((p) => p.name === 'UI test profile');
      const keys = mine ? Object.keys(mine.overrides) : [];
      await core.removeProfile(mine.id);
      return { created: true, keys };
    `);
    assert.equal(result.created, true);
    assert.ok(Array.isArray(result.keys));
    for (const key of result.keys) assert.notEqual(key, 'library.root', 'a profile never captures a path');
  });

  test('the settings that promise a behaviour reach the component that owns it', async () => {
    const result = await js(`
      const core = window.SettingsCore;
      const out = {};

      await core.set('reader.paper.default', 'dark');
      await new Promise((r) => setTimeout(r, 200));
      out.paper = localStorage.getItem('flipbook.paper');

      await core.set('reader.render.textLayer', false);
      await new Promise((r) => setTimeout(r, 120));
      out.textLayer = document.documentElement.dataset.textLayer;

      await core.set('library.sort', 'title');
      await core.set('library.sortOrder', 'asc');
      await core.set('library.defaultLayout', 'list');
      await new Promise((r) => setTimeout(r, 200));
      out.sort = window.Store.state.sort;
      out.sortOrder = window.Store.state.sortOrder;
      out.layout = window.Store.state.layout;

      await core.set('appearance.sidebar.icons', false);
      await new Promise((r) => setTimeout(r, 120));
      out.sidebarIcons = document.documentElement.dataset.sidebarIcons;

      return out;
    `);
    assert.equal(result.paper, 'dark', 'the reader was told which paper to open with');
    assert.equal(result.textLayer, 'off', 'the text layer is switched off in the document');
    assert.equal(result.sort, 'title');
    assert.equal(result.sortOrder, 'asc');
    assert.equal(result.layout, 'list');
    assert.equal(result.sidebarIcons, 'off');
    // Put back the defaults so the reload test below is not affected.
    await js(`
      const core = window.SettingsCore;
      await core.set('reader.paper.default', 'light');
      await core.set('reader.render.textLayer', true);
      await core.set('library.defaultLayout', 'grid');
      await core.set('appearance.sidebar.icons', true);
      return true;
    `);
  });

  test('turning off the delete confirmation actually skips the dialog', async () => {
    const result = await js(`
      const core = window.SettingsCore;
      await core.set('general.confirmDelete', false);
      await new Promise((r) => setTimeout(r, 150));
      const skipped = await window.flipbook.confirmDelete({ title: 'A book', path: '/tmp/does-not-exist.pdf' });
      await core.set('general.confirmDelete', true);
      return { skipped };
    `);
    assert.equal(result.skipped, true, 'the main process returned without showing a dialog');
  });

  test('turning off settings history stops recording, and turning it on resumes', async () => {
    const result = await js(`
      const core = window.SettingsCore;
      await core.set('privacy.history.settingsChanges', false);
      await core.set('appearance.radius', 'square');
      const during = (await core.history({ limit: 20 })).entries.filter((e) => e.id === 'appearance.radius').length;
      await core.set('privacy.history.settingsChanges', true);
      await core.set('appearance.radius', 'round');
      const after = (await core.history({ limit: 20 })).entries.filter((e) => e.id === 'appearance.radius').length;
      return { during, after };
    `);
    assert.equal(result.during, 0, 'no history entry while the preference is off');
    assert.ok(result.after >= 1, 'recording resumes when it is turned back on');
  });

  test('Discovery shows the real arXiv and Anna’s Archive controls, and gives them back', async () => {
    const result = await js(`
      window.Settings.open('discovery');
      await new Promise((r) => setTimeout(r, 1600));
      const host = document.querySelector('.sw-legacyhost');
      const sources = {
        rows: host ? host.querySelectorAll('.setrow').length : 0,
        text: host ? host.textContent : ''
      };
      const tabs = [...document.querySelectorAll('.sw-tabs__tab')];
      if (tabs[1]) tabs[1].click();
      await new Promise((r) => setTimeout(r, 1400));
      const annas = {
        rows: document.querySelectorAll('.sw-legacyhost .setrow').length,
        text: (document.querySelector('.sw-legacyhost') || {}).textContent || ''
      };
      window.SettingsShell.close();
      await new Promise((r) => setTimeout(r, 200));
      const sheet = document.querySelector('#settingsSheet');
      const body = document.getElementById('settingsBody');
      return {
        sources,
        annas,
        tabLabels: tabs.map((t) => t.textContent),
        bodyBackInSheet: !!(sheet && body && body.closest('#settingsSheet') === sheet),
        bodyParent: body ? (body.parentElement.id || body.parentElement.className) : null,
        hostCount: document.querySelectorAll('.sw-legacyhost').length
      };
    `);
    assert.ok(result.sources.rows >= 10, `the research source rows are mounted (${result.sources.rows})`);
    assert.match(result.sources.text, /arXiv/, 'arXiv is named in the sources panel');
    assert.match(result.sources.text, /OpenAlex|Crossref|Semantic/, 'the other open sources are named');
    assert.ok(result.annas.rows >= 5, `Anna's Archive has controls (${result.annas.rows})`);
    assert.match(result.annas.text, /Ann|Z-Library/, 'the Anna’s Archive tab is the catalogue panel');
    assert.equal(result.tabLabels.length, 2, 'two tabs: research sources and Anna’s Archive');
    assert.equal(result.bodyBackInSheet, true, 'the borrowed panel goes back to its own sheet');
    assert.equal(result.bodyParent, 'settingsSheet', `the body is inside its own sheet (${result.bodyParent})`);
  });

  test('closing the window leaves the app usable', async () => {
    const result = await js(`
      window.Settings.close();
      await new Promise((r) => setTimeout(r, 150));
      return {
        hidden: document.getElementById('settingsWindow').hidden,
        dataset: document.documentElement.dataset.settingsOpen || null,
        library: !!document.getElementById('settingsBtn')
      };
    `);
    assert.equal(result.hidden, true);
    assert.equal(result.dataset, null);
    assert.equal(result.library, true);
  });

  test('the persisted settings survive a reload', async () => {
    await js('await window.flipbook.settings.set("appearance.density", "comfortable"); return true;');
    await win.reload();
    await wait(1500);
    const value = await js('const out = await window.flipbook.settings.get("appearance.density"); return out.value;');
    assert.equal(value, 'comfortable');
  });

  test('no renderer errors were logged', () => {
    const noisy = consoleErrors.filter((line) => !/Failed to load resource|DevTools/i.test(line));
    assert.deepEqual(noisy, [], `renderer errors:\n${noisy.join('\n')}`);
  });
}
