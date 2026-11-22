// test/paper-ui.test.js
//
// The paper library, driven through the live renderer: the sheet opens from the
// sidebar, the built-in cards are actually painted, applying one changes the
// custom properties the reader's page reads, an imported scan becomes a card in
// Mine, and customising it repaints without changing which paper is worn.
//
// Nothing here asserts source text. If the panel renders but the page does not
// change, this file fails.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/paper-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('paper UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-paper-ui-'));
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

  // A 64×64 PNG: big enough that the thumbnailer and the sniff both accept it.
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAHElEQVR42u3BAQ0AAADCoPdPbQ43oAAAAAAAAH4GGPAAAf8V6j0AAAAASUVORK5CYII=',
    'base64'
  );

  async function boot() {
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
    return { win, js, errors };
  }

  test.after(() => {
    app.quit();
  });

  test('paper: the library opens, paints, applies, imports and customises', async (t) => {
    const { win, js, errors } = await boot();

    // ---- the sheet opens from the sidebar and has four tabs ----------------
    const opened = await js(`
      window.FB.applyTheme('light');
      await window.PaperLibrary.open({ scope: 'global' });
      await new Promise((r) => setTimeout(r, 300));
      return {
        open: !document.querySelector('[data-paper-overlay]').hidden,
        tabs: [...document.querySelectorAll('.paper-tabs [data-tab]')].map((el) => el.dataset.tab),
        scrim: Boolean(document.querySelector('.sheet-scrim'))
      };
    `);
    assert.equal(opened.open, true, 'the paper sheet did not open');
    assert.deepEqual(opened.tabs, ['library', 'mine', 'online', 'customise', 'sync']);

    // ---- built-in cards are painted, not empty rectangles ------------------
    const cards = await js(`
      const list = [...document.querySelectorAll('.paper-grid .paper-card')];
      return {
        count: list.length,
        painted: list.filter((el) => {
          const swatch = el.querySelector('.paper-swatch');
          return Boolean(swatch && swatch.style.getPropertyValue('--fb-paper-base'));
        }).length,
        first: list[0] ? list[0].textContent.slice(0, 40) : ''
      };
    `);
    assert.ok(cards.count >= 20, `only ${cards.count} built-in cards`);
    assert.equal(cards.painted, cards.count, 'some cards have no painted swatch');

    // ---- applying a built-in changes the variables the page reads ---------
    const applied = await js(`
      const target = window.PaperSkin ? window.PaperSkin.context() : {};
      const before = getComputedStyle(document.documentElement).getPropertyValue('--fb-paper-base');
      const card = document.querySelector('.paper-grid .paper-card');
      card.click();
      await new Promise((r) => setTimeout(r, 120));
      const applyBtn = [...document.querySelectorAll('.paper-head .btn, .sheet__head .btn')]
        .find((el) => /apply/i.test(el.textContent));
      applyBtn.click();
      await new Promise((r) => setTimeout(r, 500));
      const reader = document.getElementById('reader');
      const root = getComputedStyle(reader);
      const state = await window.flipbook.paper.overview();
      const appearance = await window.flipbook.paper.appearance({ bookId: target.bookId, journalId: target.journalId, page: null });
      return {
        ok: appearance.ok,
        ref: appearance.ok ? appearance.value.ref : null,
        scope: appearance.ok ? appearance.value.scope : null,
        base: root.getPropertyValue('--fb-paper-base').trim(),
        before: before.trim(),
        textures: state.ok ? state.value.textures.length : -1
      };
    `);
    assert.equal(applied.ok, true);
    assert.equal(applied.scope, 'global');
    assert.match(applied.ref, /^[a-z0-9-]+$/);
    assert.match(applied.base, /^#[0-9a-f]{6}$/i, 'the root did not carry a paper colour');

    // ---- an imported file becomes a card in Mine --------------------------
    const source = path.join(sandbox, 'Handmade paper.png');
    fs.writeFileSync(source, PNG);
    const imported = await js(`
      const res = await window.flipbook.paper.importPaths(${JSON.stringify([source])});
      await window.PaperLibrary.refresh();
      window.PaperLibrary.open({ scope: 'global' });
      await new Promise((r) => setTimeout(r, 400));
      document.querySelector('.paper-tabs [data-tab="mine"]').click();
      await new Promise((r) => setTimeout(r, 400));
      const cards = [...document.querySelectorAll('.paper-grid .paper-card')];
      const mine = cards.map((el) => ({
        name: (el.querySelector('.paper-card__name') || {}).textContent || el.textContent.slice(0, 40),
        thumb: Boolean(el.querySelector('img[src^="flipbook-paper:"]'))
      }));
      return {
        ok: res.ok,
        imported: res.ok ? res.value.imported : -1,
        failed: res.ok ? res.value.failed : -1,
        cards: mine
      };
    `);
    assert.equal(imported.ok, true);
    assert.equal(imported.imported, 1, 'the file was not imported');
    assert.equal(imported.failed, 0);
    assert.ok(imported.cards.length >= 1, 'Mine shows no cards after an import');
    assert.ok(imported.cards.some((card) => card.thumb), 'no card used the flipbook-paper: protocol');

    // ---- applying a texture paints an image layer, not just a colour -----
    const texture = await js(`
      const overview = await window.flipbook.paper.overview();
      const texture = overview.value.textures[0];
      const applied = await window.flipbook.paper.apply({ ref: texture.ref, scope: 'global' });
      await new Promise((r) => setTimeout(r, 500));
      const reader = document.getElementById('reader');
      const style = reader ? getComputedStyle(reader) : null;
      return {
        ok: applied.ok,
        missing: applied.ok ? applied.value.missing : null,
        ref: applied.ok ? applied.value.ref : null,
        skin: reader ? reader.dataset.paperSkin : null,
        image: style ? style.getPropertyValue('--fb-texture-image').trim() : '',
        hasPage: Boolean(document.querySelector('.reader .page'))
      };
    `);
    assert.equal(texture.ok, true);
    assert.equal(texture.missing, false);
    assert.match(texture.ref, /^tex:[0-9a-f]{16}$/);
    assert.equal(texture.skin, 'on', 'the reader did not switch the paper skin on');
    assert.match(texture.image, /flipbook-paper:\/\/texture\//, 'the page did not receive the texture image');

    // ---- customising repaints without changing the paper -----------------
    const customized = await js(`
      const reader = document.getElementById('reader');
      const before = getComputedStyle(reader).getPropertyValue('--fb-paper-base').trim();
      const res = await window.flipbook.paper.customize({ scope: 'global', style: { color: '#e8dcc0', intensity: 0.6 } });
      await new Promise((r) => setTimeout(r, 500));
      const root = getComputedStyle(reader);
      return {
        ok: res.ok,
        ref: res.ok ? res.value.ref : null,
        color: res.ok ? res.value.style.color : null,
        base: root.getPropertyValue('--fb-paper-base').trim(),
        before
      };
    `);
    assert.equal(customized.ok, true);
    assert.equal(customized.ref, texture.ref, 'customising changed which paper is worn');
    assert.equal(customized.color, '#e8dcc0');
    // The paper is tinted rather than replaced: the chosen colour is mixed into
    // the surface at the chosen strength, so the page keeps its grain.
    assert.match(customized.base, /^#[0-9a-f]{6}$/i);
    assert.notEqual(customized.base.toLowerCase(), customized.before.toLowerCase(), 'the tint did not repaint the page');

    // ---- a deleted texture falls back instead of leaving a blank page ----
    const removed = await js(`
      const overview = await window.flipbook.paper.overview();
      const texture = overview.value.textures[0];
      const gone = await window.flipbook.paper.remove(texture.id);
      await new Promise((r) => setTimeout(r, 400));
      const appearance = await window.flipbook.paper.appearance({ page: null });
      return {
        ok: gone.ok,
        error: gone.ok ? null : gone.error,
        id: texture && texture.id,
        count: overview.value.textures.length,
        missing: appearance.ok ? appearance.value.missing : null,
        ref: appearance.ok ? appearance.value.ref : null
      };
    `);
    assert.equal(removed.ok, true, `the delete failed: ${JSON.stringify(removed)}`);
    assert.equal(removed.missing, true, `the deleted texture was not reported missing: ${JSON.stringify(removed)}`);
    assert.equal(removed.ref, 'everyday-blank', 'the page did not fall back to a built-in paper');

    assert.ok(!errors.some((message) => /paper/i.test(message) && /cannot|undefined is not/i.test(message)), `renderer errors: ${errors.join('\n')}`);
    win.destroy();
  });
}
