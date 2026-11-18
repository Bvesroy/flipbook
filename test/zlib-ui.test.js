// test/zlib-ui.test.js
// The Z-Library surface, driven through the live renderer: the preload bridge,
// the settings pane, the enable switch writing through the real IPC layer, and
// the fact that no method on the bridge can return a credential.
//
// No network is used. Nothing here downloads a book: what is being checked is
// the wiring a unit test cannot see — that the pane exists, that its controls
// are the ones the main process answers, and that turning the catalogue on
// actually persists.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/zlib-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Z-Library UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  // A throwaway profile, for two reasons: this test turns a setting on and off,
  // and a test must never write to the library the operator is actually using.
  app.setName('flipbook');
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-zlib-ui-')));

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
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) errors.push(message);
    });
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

  test('the Z-Library bridge and settings pane', async (t) => {
    const { js, errors } = await boot();

    await t.test('the bridge exposes the calls the views make and no way to read a credential', async () => {
      const surface = await js(`
        const z = window.flipbook.zlib;
        return {
          methods: ['status','settings','search','detail','download','cancelDownload','downloadStatus','openExternal','revealLibrary','verify','onProgress','onChanged']
            .map((name) => [name, typeof z[name]]),
          credentials: ['status','set','remove'].map((name) => [name, typeof z.credentials[name]]),
          leaks: Object.keys(z.credentials).filter((name) => /get|read|export|password|key/i.test(name)),
          bridgeLeaks: Object.keys(z).filter((name) => /password|secret/i.test(name))
        };
      `);
      for (const [name, type] of surface.methods) assert.equal(type, 'function', `zlib.${name}`);
      for (const [name, type] of surface.credentials) assert.equal(type, 'function', `zlib.credentials.${name}`);
      assert.deepEqual(surface.leaks, [], 'credentials exposes status/set/remove and nothing that returns it');
      assert.deepEqual(surface.bridgeLeaks, [], 'the bridge has no credential-shaped method');
    });

    await t.test('the settings sheet carries a Z-Library tab beside Research', async () => {
      const tabs = await js(`
        const labels = [...document.querySelectorAll('.sheet__tab')].map((el) => [el.dataset.stab, el.textContent]);
        return { labels, hasZlib: !!document.querySelector('.sheet__tab[data-stab="zlib"]') };
      `);
      assert.equal(tabs.hasZlib, true);
      const order = tabs.labels.map(([id]) => id);
      assert.ok(order.indexOf('zlib') > order.indexOf('research'), 'it sits with the research settings, not in general');
    });

    await t.test('opening the pane paints every control the main process answers', async () => {
      const pane = await js(`
        window.Settings.open('zlib');
        await new Promise((r) => setTimeout(r, 900));
        const sheet = document.querySelector('.sheet');
        const groups = [...sheet.querySelectorAll('.setgroup__title')].map((el) => el.textContent);
        const labels = [...sheet.querySelectorAll('.setrow__label')].map((el) => el.textContent);
        return {
          open: sheet.querySelector('.sheet__tab.is-active') && sheet.querySelector('.sheet__tab.is-active').dataset.stab === 'zlib',
          groups,
          labels,
          hasSwitch: !!sheet.querySelector('.switch'),
          hasMirrorSelect: [...sheet.querySelectorAll('select')].some((el) => [...el.options].some((o) => /z-lib/i.test(o.value))),
          hasDomainInput: [...sheet.querySelectorAll('input')].some((el) => /domain/i.test(el.placeholder || ''))
        };
      `);
      assert.equal(pane.open, true);
      for (const wanted of ['Catalogue', 'Account', 'Credentials', 'Mirror']) {
        assert.ok(pane.groups.includes(wanted), `group: ${wanted}`);
      }
      assert.ok(pane.labels.some((label) => /Z-Library|Mirror|Personal domain/.test(label)), 'rows are labelled in words');
      assert.equal(pane.hasSwitch, true, 'the catalogue can be turned off');
      assert.equal(pane.hasMirrorSelect, true, 'the mirror is a choice, not a constant');
      assert.equal(pane.hasDomainInput, true, 'a personal domain can be entered');
    });

    await t.test('the enable switch writes through the real settings service and persists', async () => {
      const before = await js(`
        const status = await window.flipbook.discovery.status();
        const source = (status.sources || []).find((s) => s.id === 'zlib');
        return { enableZlib: status.settings.enableZlib === true, listed: !!source, enabled: source ? source.enabled : null };
      `);
      assert.equal(before.enableZlib, false, 'the catalogue is off by default');
      assert.equal(before.listed, true, 'the connector is registered so the pane can describe it');
      assert.equal(before.enabled, false, 'but it is not one of the sources a search will ask');

      const after = await js(`
        const res = await window.flipbook.discovery.settings.update({ enableZlib: true });
        await new Promise((r) => setTimeout(r, 300));
        const status = await window.flipbook.discovery.status();
        const source = (status.sources || []).find((s) => s.id === 'zlib');
        return {
          saved: !!(res && res.ok !== false),
          enableZlib: status.settings.enableZlib === true,
          listed: !!source,
          label: source ? source.label : null,
          enabled: source ? source.enabled : null
        };
      `);
      assert.equal(after.saved, true);
      assert.equal(after.enableZlib, true);
      assert.equal(after.enabled, true, 'turning it on makes the connector available to a search');
      assert.equal(after.label, 'Z-Library');

      const restored = await js(`
        await window.flipbook.discovery.settings.update({ enableZlib: false });
        const status = await window.flipbook.discovery.status();
        return status.settings.enableZlib === true;
      `);
      assert.equal(restored, false, 'and turning it off again is honoured');
    });

    await t.test('the pane reports an unconfigured account without pretending to be signed in', async () => {
      const account = await js(`
        const status = await window.flipbook.zlib.credentials.status();
        const payload = JSON.stringify(status);
        return {
          configured: status.configured === true,
          mentionsCredential: /remix|userkey|password|bearer/i.test(payload),
          signedInShown: /Not signed in|no account/i.test(document.querySelector('.sheet').textContent)
        };
      `);
      assert.equal(account.configured, false);
      assert.equal(account.mentionsCredential, false, 'the status payload carries no credential-shaped field');
      assert.equal(account.signedInShown, true, 'the pane says so in words');
    });

    await t.test('a hostile record would not become a button', async () => {
      // The rule is enforced in three places; this checks the last one is wired:
      // openExternal refuses anything that is not https, whatever asked.
      const refusal = await js(`
        const attempts = ['javascript:alert(1)', 'file:///etc/passwd', 'http://z-library.sk/x'];
        const out = [];
        for (const url of attempts) {
          const res = await window.flipbook.zlib.openExternal(url);
          out.push({ url, ok: !res || res.ok === false });
        }
        return out;
      `);
      for (const attempt of refusal) assert.equal(attempt.ok, true, `refused ${attempt.url}`);
    });

    await t.test('the renderer logged no errors while the pane was open', () => {
      const real = errors.filter((line) => !/Autofill|DevTools|Electron Security Warning/i.test(line));
      assert.deepEqual(real, [], real.join('\n'));
    });
  });
}
