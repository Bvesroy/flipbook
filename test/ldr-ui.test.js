// test/ldr-ui.test.js
// The Local Deep Research panel, driven through the live renderer.
//
// A unit test cannot see whether the panel paints: these tests mount the real
// panel in the real window, switch to the Analytics tab through its own tab
// button, and read the DOM back. The benchmark section is the part added last,
// so it is the part worth proving: a heading, a labelled question field, a run
// button, and an honest empty state when main has recorded no suite yet.
//
// Run with: npm run test:ldr:ui
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('LDR panel UI tests require the Electron runtime', { skip: 'run with npm run test:ldr:ui' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  const os = require('node:os');
  const fs = require('node:fs');

  app.setName('flipbook');

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    // Keep the panel's state out of the operator's real profile.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-ui-'));
    app.setPath('userData', home);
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
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1200);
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

  test('the LDR panel paints and its analytics tab carries the benchmark controls', async (t) => {
    const { js, errors } = await boot();

    await t.test('the panel opens through its own entry point', async () => {
      const opened = await js(`
        if (!window.LDR || typeof window.LDR.open !== 'function') return { ok: false, why: 'window.LDR is missing' };
        window.LDR.open();
        await new Promise((r) => setTimeout(r, 400));
        const panel = document.querySelector('[data-ldr-panel], .ldr-panel, #ldrPanel');
        return { ok: !!panel, panels: document.querySelectorAll('.ldr-panel').length };
      `);
      assert.equal(opened.ok, true, JSON.stringify(opened));
    });

    await t.test('the analytics tab shows a benchmarking section with labelled controls', async () => {
      const shape = await js(`
        const tabs = Array.from(document.querySelectorAll('.ldr-tab'));
        const analytics = tabs.find((el) => /analytic/i.test(el.textContent || ''));
        if (!analytics) return { ok: false, why: 'no analytics tab', tabs: tabs.map((t) => t.textContent) };
        analytics.click();
        await new Promise((r) => setTimeout(r, 600));

        const headings = Array.from(document.querySelectorAll('.ldr-section-title'))
          .map((el) => (el.textContent || '').trim());
        const input = document.querySelector('[data-ldr-focus="benchmark-query"]');
        const run = document.querySelector('[data-ldr-focus="benchmark-run"]');
        return {
          ok: true,
          hasBenchmarkHeading: headings.some((h) => /benchmark/i.test(h)),
          headings,
          input: input ? { label: input.getAttribute('aria-label'), placeholder: input.placeholder } : null,
          run: run ? { text: (run.textContent || '').trim(), disabled: !!run.disabled } : null,
          text: (document.querySelector('.ldr-panel, [data-ldr-panel]') || document.body).innerText.slice(0, 1200)
        };
      `);
      assert.equal(shape.ok, true, JSON.stringify(shape));
      assert.equal(shape.hasBenchmarkHeading, true, shape.headings.join(' | '));
      assert.ok(shape.input, 'the benchmark question field must exist');
      assert.equal(shape.input.label, 'Benchmark question');
      assert.ok(shape.run, 'the run button must exist');
      assert.equal(shape.run.text, 'Run benchmark');
      assert.equal(shape.run.disabled, false);
    });

    await t.test('with no suite recorded, main states the empty case instead of a spinner', async () => {
      const text = await js(`
        const host = document.querySelector('.ldr-panel, [data-ldr-panel]') || document.body;
        return (host.innerText || '').replace(/\\s+/g, ' ');
      `);
      assert.match(text, /No benchmark suite has run yet/);
      assert.doesNotMatch(text, /\bLoading\b.*benchmark/i);
    });

    await t.test('the renderer reported no console errors', () => {
      const real = errors.filter((line) => !/Autofill|DevTools/.test(line));
      assert.deepEqual(real, []);
    });

    // A live BrowserWindow keeps the event loop alive after the last assertion,
    // so the run would sit there until the harness killed it. Tear down explicitly.
    BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
