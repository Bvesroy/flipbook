// test/text-ui.test.js
//
// The reader's side of Feature 3, driven through the live renderer: the find bar
// bound to the engine, the degradation when no book is open, and the absence of
// a third text layer. These are the parts a Node unit test cannot reach.
//
// Run with: npm run test:text:ui
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('text engine UI tests require the Electron runtime', { skip: 'run with npm run test:text:ui' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');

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

  test('reader text bridge', async (t) => {
    const { js, errors } = await boot();

    await t.test('the bridge, the layer hook and the find bar are present', async () => {
      const state = await js(`
        const bar = document.getElementById('findBar');
        return {
          select: typeof window.TextSelect,
          layer: typeof window.TextLayer,
          find: typeof window.Find,
          findOpen: window.Find ? typeof window.Find.open : null,
          findRun: window.Find ? typeof window.Find.run : null,
          bar: !!bar,
          input: !!document.getElementById('findInput'),
          scanChip: !!document.querySelector('.findbar__scan'),
          hint: !!document.getElementById('findHint'),
          // The engine adds no text layer: the document pane already draws one.
          ownLayer: !!document.querySelector('.tx-textlayer')
        };
      `);
      assert.equal(state.select, 'object', 'window.TextSelect is exposed');
      assert.equal(state.layer, 'object', 'the viewer has a render hook');
      assert.equal(state.bar, true);
      assert.equal(state.input, true);
      assert.equal(state.findRun, 'function', 'the find bar runs through the engine');
      assert.equal(state.scanChip, true, 'the bar can offer OCR for scanned pages');
      assert.equal(state.hint, true);
      assert.equal(state.ownLayer, false, 'no third text layer is created');
    });

    await t.test('searching with no book open degrades honestly', async () => {
      const result = await js(`
        if (window.TabManager) {
          await window.TabManager.init();
          await window.TabManager.closeAllTabs();
        }
        window.Find.hide();
        const input = document.getElementById('findInput');
        input.value = 'retrieval';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        return {
          count: document.getElementById('findCount').textContent,
          hint: document.getElementById('findHint').textContent,
          query: window.TextSelect.query,
          results: window.TextSelect.results.length
        };
      `);
      // With nothing open the bar must not claim matches, and it must say why.
      assert.equal(result.results, 0);
      assert.equal(result.count, '—');
      assert.match(result.hint, /not available/i);
    });

    await t.test('the engine reports OCR availability without a document', async () => {
      const status = await js(`
        const res = await window.flipbook.text.ocrStatus();
        return res.ok ? { ok: true, available: res.data.available, engine: res.data.engine } : { ok: false, code: res.code };
      `);
      assert.equal(status.ok, true);
      assert.equal(typeof status.available, 'boolean');
      if (status.available) assert.ok(['vision', 'tesseract'].includes(status.engine));
    });

    await t.test('every text IPC answers with an envelope, never a throw', async () => {
      const state = await js(`
        const calls = await Promise.all([
          window.flipbook.text.page(999999, 1),
          window.flipbook.text.select(999999, { page: 1, start: 0, end: 4 }),
          window.flipbook.text.search(999999, 'anything'),
          window.flipbook.text.stats()
        ]);
        return calls.map((r) => ({ ok: r.ok, hasCode: typeof r.code === 'string' }));
      `);
      assert.equal(state[0].ok, false);
      assert.equal(state[0].hasCode, true);
      assert.equal(state[1].ok, false);
      assert.equal(state[2].ok, false);
      assert.equal(state[3].ok, true, 'process stats work without a document');
    });

    await t.test('a real library page: extract, select, search, mark', async (t) => {
      await js(`window.Store.navigate('all'); await window.Library.refresh(); return true;`);
      const picked = await js(`
        const books = (window.Store.state.books || [])
          .filter((b) => b.format === 'pdf' && (b.source !== 'remote' || b.offline_copy_path));
        const small = books.find((b) => !b.size_bytes || b.size_bytes < 12 * 1024 * 1024) || books[0];
        if (!small) return null;
        await window.Library.openBook(small);
        return { id: small.id, title: small.title };
      `);
      if (!picked) {
        t.diagnostic('no local PDF in the development library; end-to-end path not exercised');
        return;
      }
      for (let i = 0; i < 60; i += 1) {
        const ready = await js(`return !!document.querySelector('.reader__stage .page[data-page="1"]');`);
        if (ready) break;
        await wait(150);
      }
      const page = await js(`
        const opened = await window.flipbook.text.open(${JSON.stringify(picked.id)});
        if (!opened.ok) return { ok: false, code: opened.code };
        const res = await window.flipbook.text.page(${JSON.stringify(picked.id)}, 1, { ocr: 'never' });
        if (!res.ok) return { ok: false, code: res.code };
        const p = res.data;
        const word = (p.words && p.words[0]) || null;
        let sel = null;
        if (word) sel = await window.flipbook.text.select(${JSON.stringify(picked.id)}, { page: 1, start: word.start, end: word.end });
        return {
          ok: true,
          kind: p.kind,
          src: p.src,
          chars: p.text.length,
          words: (p.words || []).length,
          selectable: !!(p.classify && p.classify.selectable),
          word: word && word.text,
          selectOk: !!(sel && sel.ok),
          rects: sel && sel.ok ? sel.data.rects.length : 0,
          inUnit: sel && sel.ok ? sel.data.rects.every((r) => r.x >= 0 && r.x <= 1 && r.y >= 0 && r.y <= 1) : false,
          query: (word && word.text) || 'the'
        };
      `);
      assert.equal(page.ok, true, `text:page answered ${JSON.stringify(page).slice(0, 300)}`);
      assert.ok(page.chars > 0, 'the first page of a library PDF carries native text');
      assert.equal(page.src, 'native');
      assert.ok(page.words > 0, 'words are derived from the page record');
      assert.equal(page.selectable, true);
      assert.equal(page.selectOk, true, 'a word selection resolves through the engine');
      assert.ok(page.rects > 0, 'the selection carries boxes');
      assert.equal(page.inUnit, true, 'every box is in normalized page space');

      const marked = await js(`
        window.Find.open();
        const input = document.getElementById('findInput');
        input.value = ${JSON.stringify('QUERY')}.replace('QUERY', ${JSON.stringify(page.query)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        for (let i = 0; i < 40; i++) {
          await new Promise((r) => setTimeout(r, 100));
          if (document.querySelectorAll('.tx-hit').length) break;
        }
        return {
          hits: window.TextSelect.results.length,
          marks: document.querySelectorAll('.tx-hit').length,
          count: document.getElementById('findCount').textContent,
          hint: document.getElementById('findHint').textContent
        };
      `);
      assert.ok(marked.hits > 0, `searching for "${page.query}" finds it in ${picked.title}`);
      assert.ok(marked.marks > 0, 'a hit on the visible page is drawn from engine geometry');
      assert.match(marked.count, /\d/);
    });

    await t.test('the renderer logged no errors while exercising the bridge', () => {
      const serious = errors.filter((line) => !/Failed to load resource|favicon/i.test(line));
      assert.deepEqual(serious, []);
    });
  });
}