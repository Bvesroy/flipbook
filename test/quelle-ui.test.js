// test/quelle-ui.test.js
//
// The publication pane is the part of the Quelle integration that only exists
// in the live renderer: a bridge that is missing one method, a router that never
// paints the view, or a field that renders "not checked" as "not provided" are
// all invisible to a source-level test.
//
// So this boots the real renderer with the real IPC surface and a fake `quelle`
// executable, then drives the pane the way a reader would.
//
// Run with: npm run test:electron
const { test, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'quelle');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

const FAKE_CLI = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const FIX = ${JSON.stringify(FIXTURES)};
const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('quelle 0.10.0\\n'); process.exit(0); }
const cmd = args.find((a) => ['resolve', 'fetch', 'search', 'schema', 'cache'].includes(a));
if (cmd === 'schema') { process.stdout.write(JSON.stringify({ commands: [] })); process.exit(0); }
if (cmd === 'cache') { process.stdout.write(JSON.stringify({ entries: [] })); process.exit(0); }
if (cmd === 'search') { process.stdout.write(fs.readFileSync(path.join(FIX, 'search-title.json'), 'utf8')); process.exit(0); }
process.stdout.write(fs.readFileSync(path.join(FIX, 'resolve-doi.json'), 'utf8'));
`;

if (!inElectron) {
  test('publication UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  let win;
  let fakeBin;
  let userDataDir;
  let services;

  // This file hosts a real app process, so it has to end it: without this the
  // runner reports every test as passed and then sits on an open window forever.
  let failed = false;

  after(async () => {
    // Give the reporter its turn first, then end the app process this file
    // hosts. Electron's own quit skips node's exit path, so the exit code is
    // set here explicitly: a harness that exits 0 after a failed assertion is
    // worse than one that hangs.
    await wait(700);
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(failed ? 1 : 0);
  });

  async function boot() {
    if (!app.isReady()) await app.whenReady();

    // An isolated library: this test writes settings and creates books, and it
    // must not touch the reader's own database.
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quelle-ui-'));
    app.setPath('userData', userDataDir);

    fakeBin = path.join(userDataDir, 'quelle');
    fs.writeFileSync(fakeBin, FAKE_CLI, { mode: 0o755 });

    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    services = registerIpc();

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
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) errors.push(msg);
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
    return { js, errors };
  }

  test('publication pane', async (t) => {
    const { js, errors } = await boot();
    t.after(() => {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch (_) {
        /* best effort */
      }
    });

    // `await t.test()` resolves even when the subtest fails — the failure is
    // recorded on the parent — so the error is captured here to decide the exit
    // code Electron will be closed with.
    const step = async (name, fn) => {
      let error = null;
      await t.test(name, async () => {
        try {
          await fn();
        } catch (err) {
          error = err;
          throw err;
        }
      });
      if (error) failed = true;
    };

    try {
    await step('the bridge and the navigation entry exist', async () => {
      const shape = await js(`
        const api = window.flipbook && window.flipbook.publications;
        return {
          hasApi: Boolean(api),
          methods: api ? ['status','setup','settings','resolve','search','findPdf','save','enrich','download','citation','bookState','attachPdf','openExternal','onProgress','onChanged']
            .filter((m) => typeof api[m] === 'function') : [],
          navItems: [...document.querySelectorAll('[data-view="publication"]')].length,
          rendererModule: typeof window.Publications === 'object',
          inspectorHook: typeof (window.Publications && window.Publications.inspectorSection) === 'function'
        };
      `);
      assert.strictEqual(shape.hasApi, true, 'preload exposes the publication bridge');
      assert.deepStrictEqual(shape.methods, [
        'status', 'setup', 'settings', 'resolve', 'search', 'findPdf', 'save', 'enrich',
        'download', 'citation', 'bookState', 'attachPdf', 'openExternal', 'onProgress', 'onChanged'
      ]);
      assert.ok(shape.navItems >= 1, 'the sidebar has a Publication Lookup entry');
      assert.strictEqual(shape.rendererModule, true);
      assert.strictEqual(shape.inspectorHook, true);
    });

    await step('the pane reports the runtime it actually found', async () => {
      const status = await js(`
        const res = await window.flipbook.publications.settings({ executablePath: ${JSON.stringify(fakeBin)} });
        return { ok: res.ok, available: res.status && res.status.available, version: res.status && res.status.runtime && res.status.runtime.version };
      `);
      assert.strictEqual(status.ok, true);
      assert.strictEqual(status.available, true, 'the configured executable is used');
      assert.strictEqual(status.version, '0.10.0');

      await js(`
        document.querySelector('[data-view="publication"]').click();
        return true;
      `);
      await wait(900);

      const pane = await js(`
        return {
          title: (document.querySelector('#content .pub-head__title') || {}).textContent || null,
          chip: (document.querySelector('#content .pub-status') || {}).textContent || null,
          ready: Boolean(document.querySelector('#pubQuery')),
          settings: Boolean(document.querySelector('#content .pub-settings'))
        };
      `);
      assert.strictEqual(pane.title, 'Publication lookup', 'the router paints the pane');
      assert.match(pane.chip || '', /Quelle 0\.10\.0/, 'the chip names the runtime in use');
      assert.strictEqual(pane.ready, true, 'the lookup input is present');
      assert.strictEqual(pane.settings, true, 'runtime settings are reachable from the pane');
    });

    await step('progress from the main process reaches the pane', async () => {
      await js(`
        document.querySelector('[data-view="publication"]').click();
        return true;
      `);
      await wait(400);
      win.webContents.send('quelle:progress', { phase: 'start', message: 'Asking the open sources' });
      await wait(300);
      const progress = await js(`
        const el = document.getElementById('pubProgress');
        return { hidden: el ? el.hidden : null, text: el ? el.textContent : null };
      `);
      assert.strictEqual(progress.hidden, false, 'the progress line appears');
      assert.match(progress.text || '', /Asking the open sources/);
    });

    await step('a resolved record renders its fields, sources and absences', async () => {
      const started = await js(`
        const form = document.querySelector('#content .pub-form');
        const input = document.getElementById('pubQuery');
        input.value = '10.1109/83.902291';
        const buttons = [...form.querySelectorAll('button')];
        const resolveBtn = buttons.find((b) => /Resolve/.test(b.textContent));
        resolveBtn.click();
        return Boolean(resolveBtn);
      `);
      assert.strictEqual(started, true);

      let card = null;
      for (let i = 0; i < 40 && !card; i += 1) {
        await wait(250);
        card = await js(`
          const el = document.querySelector('#content .pub-record');
          if (!el) return null;
          return {
            title: el.querySelector('.pub-record__title').textContent,
            authors: el.querySelector('.pub-record__authors').textContent,
            facts: [...el.querySelectorAll('.pub-fact')].map((f) => ({
              key: f.querySelector('.pub-fact__key').textContent,
              value: f.querySelector('.pub-fact__val').textContent,
              missing: f.querySelector('.pub-fact__val').classList.contains('pub-fact__val--missing')
            })),
            sources: [...el.querySelectorAll('.pub-sources__list .pub-chain')].map((s) => s.textContent),
            citekey: (el.querySelector('.pub-citekey') || {}).textContent || null,
            addButtons: [...el.querySelectorAll('.pub-actions button')].map((b) => b.textContent)
          };
        `);
      }
      assert.ok(card, 'the record card rendered');
      assert.strictEqual(card.title, 'Active contours without edges');
      assert.match(card.authors, /Tony Fan-Cheong Chan/);
      assert.strictEqual(card.citekey, 'ChanVese2001');
      assert.ok(card.sources.includes('openalex'), 'the source chain is named');

      const byKey = Object.fromEntries(card.facts.map((f) => [f.key, f]));
      assert.strictEqual(byKey.DOI.value, '10.1109/83.902291');
      assert.strictEqual(byKey.Venue.value, 'IEEE Transactions on Image Processing');
      // The rule this pane exists to keep: an ISBN is not something an article
      // was ever asked for, so its absence must not read as a missing value.
      assert.strictEqual(byKey.ISBN.missing, true);
      assert.match(byKey.ISBN.value, /Not checked/, 'an irrelevant field is "not checked", not "not provided"');
      // No open-access copy in this payload: nothing to add, so the primary
      // action is a citation export rather than a disabled "Add" button.
      assert.ok(
        card.addButtons.some((b) => /Copy citation/.test(b)),
        'citation export is offered'
      );
      assert.ok(
        !card.addButtons.some((b) => /^Add to Library/.test(b)),
        'a record with no accessible copy does not offer to add a phantom book'
      );
    });

    await step('citation export renders and copies BibTeX', async () => {
      await js(`
        const el = document.querySelector('#content .pub-record');
        const btn = [...el.querySelectorAll('.pub-actions button')].find((b) => /Copy citation/.test(b.textContent));
        btn.click();
        return true;
      `);
      let out = null;
      for (let i = 0; i < 30 && !out; i += 1) {
        await wait(250);
        out = await js(`
          const area = document.querySelector('#content .pub-citation__out');
          return area ? area.value : null;
        `);
      }
      assert.ok(out, 'the citation output appeared');
      assert.match(out, /@article\{ChanVese2001,/);
      assert.match(out, /doi = \{10\.1109\/83\.902291\}/);
    });

    await step('a failed lookup is reported as a sentence, not silence', async () => {
      const failure = await js(`
        const input = document.getElementById('pubQuery');
        input.value = '--help';
        const form = document.querySelector('#content .pub-form');
        const btn = [...form.querySelectorAll('button')].find((b) => /Resolve/.test(b.textContent));
        btn.click();
        return true;
      `);
      assert.strictEqual(failure, true);
      let box = null;
      for (let i = 0; i < 20 && !box; i += 1) {
        await wait(150);
        box = await js(`
          const el = document.querySelector('#content .pub-error');
          return el ? { text: el.textContent, code: (el.querySelector('.pub-error__code') || {}).textContent || null } : null;
        `);
      }
      assert.ok(box, 'an error is shown');
      assert.match(box.text, /cannot begin/);
      assert.strictEqual(box.code, 'invalid');
    });

    await step('the inspector section shows an unresolved book as unresolved', async () => {
      const bookId = services.store.addBook({
        title: 'Untouched Book',
        path: path.join(userDataDir, 'untouched.pdf'),
        pageCount: 12,
        sizeBytes: 1024
      });

      const mounted = await js(`
        const book = { id: ${bookId}, title: 'Untouched Book' };
        const node = window.Publications.inspectorSection(book);
        if (!node) return false;
        node.id = 'testPubSection';
        document.body.appendChild(node);
        return true;
      `);
      assert.strictEqual(mounted, true, 'the section renders for a book');
      // The section asks the main process what is stored before it says
      // anything, so give that round trip a moment.
      await wait(700);
      const section = await js(`
        const node = document.getElementById('testPubSection');
        return {
          label: (node.querySelector('.inspector__label') || {}).textContent || null,
          note: (node.querySelector('.pub-isec__note') || {}).textContent || null,
          actions: [...node.querySelectorAll('.pub-isec__actions button')].map((b) => b.textContent)
        };
      `);
      assert.strictEqual(section.label, 'Publication');
      // No stored record: the section must not imply a lookup happened.
      assert.match(section.note || '', /Not resolved yet/);
      assert.deepStrictEqual(section.actions, ['Find publication information']);
    });

    await step('the renderer logged no errors while doing all of that', () => {
      const relevant = errors.filter((msg) => !/Failed to load resource|net::ERR_/.test(msg));
      assert.deepStrictEqual(relevant, [], `renderer errors:\n${relevant.join('\n')}`);
    });
    } catch (err) {
      failed = true;
      throw err;
    }
  });
}
