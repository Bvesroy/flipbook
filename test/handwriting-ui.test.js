// test/handwriting-ui.test.js
// Feature 1 handwriting text: live renderer integration test.
//
// Runs in a real Electron renderer against the real preload, real IPC, real
// font files and a real sidecar in a throwaway user-data directory. It covers
// the paths a user touches and the ones a unit test cannot reach: does the TTF
// actually load under the page's CSP, does typing land in the record, does the
// box drag and resize without changing the type size, does reopening a book
// reproduce the same hand-drawn jitter, and does the exported PDF carry the
// embedded font.
//
// Run with: npm run test:handwriting
const { test, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('handwriting UI tests require the Electron runtime', { skip: 'run with npm run test:handwriting' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-hw-ui-'));
  app.setPath('userData', USER_DATA);
  fs.mkdirSync(path.join(USER_DATA, 'books'), { recursive: true });

  let win;
  let js;
  const rendererErrors = [];

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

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
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => {
      if (level >= 2) rendererErrors.push(msg);
    });
    await wait(900);

    const run = async (code) => {
      try {
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        throw err;
      }
    };

    // A deterministic page surface: two 600x800 pages. 600x800 keeps the
    // page-relative font maths exact (fontSize 20 -> 12px at 800 high).
    await run(`
      const reader = document.getElementById('reader');
      reader.hidden = false;
      reader.dataset.paper = 'light';
      reader.classList.add('annotate');
      const stage = document.getElementById('readerStage') || reader;
      stage.innerHTML = '';
      window.__mkPage = (n, w = 600, h = 800) => {
        const d = document.createElement('div');
        d.className = 'page';
        d.dataset.page = String(n);
        d.style.position = 'relative';
        d.style.width = w + 'px';
        d.style.height = h + 'px';
        d.style.background = '#ffffff';
        stage.appendChild(d);
        return d;
      };
      return true;
    `);
    return run;
  }

  async function openDoc(bookId, pages = [1, 2]) {
    await js(`
      window.__pages = [${pages.map((p) => `window.__mkPage(${p})`).join(', ')}];
      window.Annotations.open('${bookId}', window.__pages);
      return true;
    `);
    for (let i = 0; i < 80; i++) {
      const ready = await js(`const e = window.Annotations.engine; return !!e && !!e.hw && e.bookId === '${bookId}';`);
      if (ready) break;
      await wait(50);
    }
    await js(`window.Annotations.align(); return true;`);
    await wait(100);
  }

  async function clickPage(pageIndex, nx, ny) {
    return js(`
      const page = window.__pages[${pageIndex}];
      const r = page.getBoundingClientRect();
      const cvs = page.querySelector('canvas.an-overlay');
      cvs.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, composed: true,
        clientX: r.left + ${nx} * r.width,
        clientY: r.top + ${ny} * r.height,
        pointerId: 41, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1
      }));
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    `);
  }

  after(async () => {
    if (win && !win.isDestroyed()) win.destroy();
    try {
      fs.rmSync(USER_DATA, { recursive: true, force: true });
    } catch (_) {
      /* a temp profile that will not delete is not a test failure */
    }
  });

  test('handwriting: fonts, editing, geometry, persistence, export', async (t) => {
    js = await bootRenderer();

    // ---------------------------------------------------------------- fonts --
    await t.test('the shipped TTF files load and actually apply under CSP', async () => {
      const catalog = await js(`
        const HF = window.HandwritingFonts;
        return { count: HF.CATALOG.fonts.length, cats: HF.CATEGORIES.length, sample: HF.SAMPLE };
      `);
      assert.ok(catalog.count >= 10, `only ${catalog.count} families in the renderer`);
      assert.equal(catalog.cats, 8, 'all eight categories must be offered');

      const loaded = await js(`
        const HF = window.HandwritingFonts;
        const results = [];
        for (const family of HF.CATALOG.fonts.slice(0, 6)) {
          try {
            await HF.loadFamily(family.slug);
            results.push({ slug: family.slug, ok: document.fonts.check('16px "' + HF.cssFamily(family.slug) + '"') });
          } catch (err) {
            results.push({ slug: family.slug, ok: false, error: String(err && err.message || err) });
          }
        }
        return results;
      `);
      for (const row of loaded) {
        assert.equal(row.ok, true, `${row.slug} did not load: ${row.error || 'font not applied'}`);
      }
    });

    // ---------------------------------------------------------------- create --
    await t.test('the ✍ tool places an editable box and typing lands in the model', async () => {
      await openDoc('hw-ui-book');
      await js(`
        const e = window.Annotations.engine;
        e.setActive(true);
        e.setTool('handwriting');
        return true;
      `);
      await clickPage(0, 0.25, 0.3);
      await wait(160);

      const created = await js(`
        const e = window.Annotations.engine;
        const list = e.getHandwritingObjects();
        const obj = list[0];
        const el = document.querySelector('.hw');
        const editor = document.querySelector('.hw.is-editing .hw__editor');
        return {
          count: list.length,
          id: obj && obj.id,
          page: obj && obj.page,
          x: obj && obj.x,
          y: obj && obj.y,
          seed: obj && obj.data.seed,
          tool: e.tool,
          hasEl: !!el,
          editing: !!editor,
          focused: !!editor && document.activeElement === editor
        };
      `);

      assert.equal(created.count, 1, 'one handwriting object');
      assert.equal(created.page, 1);
      assert.ok(Math.abs(created.x - 0.25) < 0.12, `x landed at ${created.x}`);
      assert.ok(Math.abs(created.y - 0.3) < 0.12, `y landed at ${created.y}`);
      assert.ok(created.seed > 0, 'a creation seed is assigned');
      assert.equal(created.tool, 'select', 'the tool hands back to Select after placing');
      assert.equal(created.hasEl, true, 'the object is projected into the DOM');
      assert.equal(created.editing, true, 'creation opens the editor');
      assert.equal(created.focused, true, 'the caret is in the editor');

      const typed = await js(`
        const editor = document.querySelector('.hw.is-editing .hw__editor');
        editor.value = 'Meeting notes, Tuesday';
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        // The layer debounces writes to the record so a held key does not push
        // one history entry per character; 380ms is its debounce.
        await new Promise((r) => setTimeout(r, 620));
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        return { text: obj.data.text, ink: document.querySelector('.hw__ink').textContent.replace(/\u00a0/g, ' ') };
      `);
      assert.equal(typed.text, 'Meeting notes, Tuesday');
      assert.match(typed.ink, /Meeting notes, Tuesday/);
    });

    await t.test('clicking away commits the edit as one history entry', async () => {
      const committed = await js(`
        const e = window.Annotations.engine;
        const depth = () => e.history.undoStack.length;
        const before = depth();
        const page = window.__pages[0];
        const r = page.getBoundingClientRect();
        page.querySelector('canvas.an-overlay').dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, composed: true,
          clientX: r.left + 0.7 * r.width, clientY: r.top + 0.8 * r.height,
          pointerId: 42, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0
        }));
        await new Promise((res) => setTimeout(res, 200));
        const obj = e.getHandwritingObjects()[0];
        return {
          grew: depth() - before,
          text: obj.data.text,
          editing: !!document.querySelector('.hw.is-editing'),
          timer: e.hw.textTimer
        };
      `);
      assert.equal(committed.text, 'Meeting notes, Tuesday');
      assert.equal(committed.grew, 1, 'one undo entry per editing session, not per keystroke');
      assert.equal(committed.editing, false, 'the editor closes on click-away');
      assert.equal(committed.timer, null, 'no debounce is left pending');
    });

    // -------------------------------------------------------------- geometry --
    await t.test('drag moves the box and never changes the type size', async () => {
      const moved = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        const sizeBefore = obj.data.fontSize;
        const x0 = obj.x, y0 = obj.y;
        e.selectObject(obj.id);
        await new Promise((r) => setTimeout(r, 60));
        const el = document.querySelector('.hw.is-selected');
        const r = el.getBoundingClientRect();
        const start = {
          clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
          pointerId: 51, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
          bubbles: true, cancelable: true, composed: true
        };
        el.dispatchEvent(new PointerEvent('pointerdown', start));
        window.dispatchEvent(new PointerEvent('pointermove', { ...start, clientX: start.clientX + 60, clientY: start.clientY + 40 }));
        window.dispatchEvent(new PointerEvent('pointerup', { ...start, clientX: start.clientX + 60, clientY: start.clientY + 40, buttons: 0 }));
        await new Promise((r) => setTimeout(r, 120));
        const after = e.getHandwritingObjects()[0];
        return { x0, y0, x1: after.x, y1: after.y, sizeBefore, sizeAfter: after.data.fontSize };
      `);
      assert.ok(moved.x1 > moved.x0, `x should grow: ${moved.x0} -> ${moved.x1}`);
      assert.ok(moved.y1 > moved.y0, `y should grow: ${moved.y0} -> ${moved.y1}`);
      assert.equal(moved.sizeAfter, moved.sizeBefore, 'dragging must not scale the type');
    });

    await t.test('resize changes the box and never changes the type size', async () => {
      const resized = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.selectObject(obj.id);
        await new Promise((r) => setTimeout(r, 60));
        const sizeBefore = obj.data.fontSize;
        const w0 = obj.width, h0 = obj.height;
        const handle = document.querySelector('.hw.is-selected .hw__handle[data-handle="se"]');
        const r = handle.getBoundingClientRect();
        const start = {
          clientX: r.left + 2, clientY: r.top + 2,
          pointerId: 61, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
          bubbles: true, cancelable: true, composed: true
        };
        handle.dispatchEvent(new PointerEvent('pointerdown', start));
        window.dispatchEvent(new PointerEvent('pointermove', { ...start, clientX: start.clientX + 80, clientY: start.clientY + 30 }));
        window.dispatchEvent(new PointerEvent('pointerup', { ...start, clientX: start.clientX + 80, clientY: start.clientY + 30, buttons: 0 }));
        await new Promise((r) => setTimeout(r, 120));
        const after = e.getHandwritingObjects()[0];
        return { w0, h0, w1: after.width, h1: after.height, sizeBefore, sizeAfter: after.data.fontSize };
      `);
      assert.ok(resized.w1 > resized.w0, `width should grow: ${resized.w0} -> ${resized.w1}`);
      assert.ok(resized.h1 > resized.h0, `height should grow: ${resized.h0} -> ${resized.h1}`);
      assert.equal(resized.sizeAfter, resized.sizeBefore, 'the box and the font size are independent');
    });

    await t.test('rotate turns the box without touching its geometry', async () => {
      const rotated = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.selectObject(obj.id);
        await new Promise((r) => setTimeout(r, 60));
        const knob = document.querySelector('.hw.is-selected .hw__rotate');
        const r = knob.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const start = { clientX: cx, clientY: cy, pointerId: 71, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true, composed: true };
        knob.dispatchEvent(new PointerEvent('pointerdown', start));
        window.dispatchEvent(new PointerEvent('pointermove', { ...start, clientX: cx + 90, clientY: cy + 90 }));
        window.dispatchEvent(new PointerEvent('pointerup', { ...start, clientX: cx + 90, clientY: cy + 90, buttons: 0 }));
        await new Promise((r) => setTimeout(r, 120));
        const after = e.getHandwritingObjects()[0];
        return { rotation: after.rotation, transform: document.querySelector('.hw').style.transform };
      `);
      assert.ok(rotated.rotation > 0, `rotation should be set: ${rotated.rotation}`);
      assert.match(rotated.transform, /rotate/);
    });

    // ----------------------------------------------------------- font picker --
    await t.test('the font picker lists the library, searches, filters and applies', async () => {
      const opened = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.openFontPicker(obj.id);
        await new Promise((r) => setTimeout(r, 120));
        const root = document.querySelector('.hfp');
        return {
          open: !!root && !root.hidden,
          rows: root.querySelectorAll('.hfp__font').length,
          cats: root.querySelectorAll('.hfp__cat').length,
          hasPreview: !!root.querySelector('.hfp__preview-text')
        };
      `);
      assert.equal(opened.open, true);
      assert.ok(opened.rows >= 10, `picker shows ${opened.rows} fonts`);
      assert.ok(opened.cats >= 8, `picker shows ${opened.cats} categories`);
      assert.equal(opened.hasPreview, true);

      const filtered = await js(`
        const root = document.querySelector('.hfp');
        const input = root.querySelector('.hfp__search input');
        input.value = 'caveat';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 120));
        const hits = [...root.querySelectorAll('.hfp__font-name')].map((el) => el.textContent);
        return hits;
      `);
      assert.ok(filtered.length >= 1 && filtered.length < 10, `search narrowed to ${filtered.join(', ')}`);

      const applied = await js(`
        const root = document.querySelector('.hfp');
        const input = root.querySelector('.hfp__search input');
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 80));
        const e = window.Annotations.engine;
        const before = e.getHandwritingObjects()[0].data.fontSlug;
        const row = [...root.querySelectorAll('.hfp__font')].find((r) => r.textContent.includes('Shadows Into Light'));
        row.click();
        await new Promise((r) => setTimeout(r, 160));
        root.querySelector('[data-act="apply"]').click();
        await new Promise((r) => setTimeout(r, 160));
        const after = e.getHandwritingObjects()[0].data.fontSlug;
        const HF = window.HandwritingFonts;
        return { before, after, saved: HF.settings().fontSlug, stageClosed: !!root.hidden };
      `);
      assert.equal(applied.after, 'shadows-into-light', `applied ${applied.after}`);
      assert.equal(applied.saved, 'shadows-into-light', 'last-used settings are remembered');
    });

    await t.test('the last-used settings feed the next object', async () => {
      const next = await js(`
        const e = window.Annotations.engine;
        e.setTool('handwriting');
        return true;
      `);
      assert.ok(next);
      await clickPage(1, 0.2, 0.5);
      await wait(180);
      const made = await js(`
        const e = window.Annotations.engine;
        const list = e.getHandwritingObjects();
        const obj = list.find((o) => o.page === 2);
        return {
          fontSlug: obj && obj.data.fontSlug,
          total: list.length,
          pageTargeted: e.activePage
        };
      `);
      assert.equal(made.fontSlug, 'shadows-into-light', 'a new object inherits the last hand');
      assert.equal(made.total, 2);
      assert.equal(made.pageTargeted, 1);
    });

    // ---------------------------------------------------------- determinism --
    await t.test('natural-mode glyph transforms are seeded, not random', async () => {
      const twice = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.updateHandwriting(obj.id, { mode: 'natural', variation: 1, text: 'Seeded scribble test' });
        // Wrapping depends on the face's real advances, so the comparison is
        // only meaningful once every requested face has been parsed.
        await document.fonts.ready;
        e.renderHandwriting();
        await new Promise((r) => setTimeout(r, 260));
        const el = document.querySelector('.hw[data-hw-id="' + obj.id + '"]');
        const grab = () => [...el.querySelectorAll('.hw__ch')].map((s) => s.style.transform + '@' + s.textContent);
        const first = grab();
        // Throw away every cached projection and rebuild from the record alone.
        e.hw.map.forEach((rec) => { rec.style = null; rec.geometry = null; });
        e.renderHandwriting();
        await new Promise((r) => setTimeout(r, 160));
        const second = grab();
        let at = -1;
        for (let i = 0; i < Math.max(first.length, second.length); i++) {
          if (first[i] !== second[i]) { at = i; break; }
        }
        return {
          objId: obj.id,
          elId: el.dataset.hwId,
          modelText: obj.data.text,
          same: first.length === second.length && at === -1,
          spans: first.length,
          spansAfter: second.length,
          at,
          first: first.slice(Math.max(0, at - 2), at + 4).join(' | '),
          second: second.slice(Math.max(0, at - 2), at + 4).join(' | ')
        };
      `);
      assert.equal(twice.same, true, `glyph placement drifted:\n  ${twice.first}\n  ${twice.second}`);
    });

    await t.test('exact mode draws one text run with no per-glyph jitter', async () => {
      const exact = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.updateHandwriting(obj.id, { mode: 'exact' });
        await new Promise((r) => setTimeout(r, 120));
        const el = document.querySelector('.hw[data-hw-id="' + obj.id + '"]');
        return {
          mode: el.dataset.mode,
          spans: el.querySelectorAll('.hw__ch').length,
          lines: el.querySelectorAll('.hw__line').length
        };
      `);
      assert.equal(exact.mode, 'exact');
      assert.equal(exact.spans, 0, 'exact mode must not position glyphs one by one');
      assert.ok(exact.lines >= 1);
    });

    // -------------------------------------------------------- persistence ----
    await t.test('reopening the book reproduces text, font, mode and seed', async () => {
      const snapshot = await js(`
        window.Annotations.flush();
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        return { id: obj.id, seed: obj.data.seed, text: obj.data.text, font: obj.data.fontSlug, mode: obj.data.mode, count: e.getHandwritingObjects().length };
      `);
      await wait(250);

      // Tear the panes down and reopen the same book from disk.
      await js(`window.Annotations.closeAll(); return true;`);
      await wait(120);
      await openDoc('hw-ui-book');

      const restored = await js(`
        const e = window.Annotations.engine;
        const list = e.getHandwritingObjects();
        const obj = list.find((o) => o.id === '${snapshot.id}') || list[0];
        return {
          count: list.length,
          seed: obj && obj.data.seed,
          text: obj && obj.data.text,
          font: obj && obj.data.fontSlug,
          mode: obj && obj.data.mode,
          rendered: !!document.querySelector('.hw__ink')
        };
      `);
      assert.equal(restored.count, snapshot.count, 'every object survived the reload');
      assert.equal(restored.seed, snapshot.seed, 'the variation seed must survive a reopen');
      assert.equal(restored.text, snapshot.text);
      assert.equal(restored.font, snapshot.font);
      assert.equal(restored.mode, snapshot.mode);
      assert.equal(restored.rendered, true);
    });

    await t.test('duplicate reseeds, delete is undoable, lock blocks editing', async () => {
      const dup = await js(`
        const e = window.Annotations.engine;
        const src = e.getHandwritingObjects()[0];
        e.selectObject(src.id);
        const copy = e.duplicateHandwriting(src.id);
        await new Promise((r) => setTimeout(r, 80));
        return {
          distinctId: copy.id !== src.id,
          distinctSeed: copy.data.seed !== src.data.seed,
          total: e.getHandwritingObjects().length
        };
      `);
      assert.equal(dup.distinctId, true);
      assert.equal(dup.distinctSeed, true, 'a copy must have its own hand rhythm');

      const del = await js(`
        const e = window.Annotations.engine;
        const list = e.getHandwritingObjects();
        const victim = list[list.length - 1];
        const before = list.length;
        e.deleteHandwriting(victim.id);
        const afterDelete = e.getHandwritingObjects().length;
        e.undo();
        await new Promise((r) => setTimeout(r, 80));
        return { before, afterDelete, afterUndo: e.getHandwritingObjects().length };
      `);
      assert.equal(del.afterDelete, del.before - 1);
      assert.equal(del.afterUndo, del.before, 'delete must be one undo away');

      const lock = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.updateHandwriting(obj.id, { locked: true });
        await new Promise((r) => setTimeout(r, 60));
        const el = document.querySelector('.hw[data-hw-id="' + obj.id + '"]');
        const lockedClass = !!el && el.classList.contains('is-locked');
        e.updateHandwriting(obj.id, { locked: false });
        return { lockedClass, locked: e.getHandwriting(obj.id).locked };
      `);
      assert.equal(lock.lockedClass, true, 'the projection shows the lock');
      assert.equal(lock.locked, false);
    });

    // ---------------------------------------------------------- performance --
    await t.test('hundreds of objects stay interactive and typing adds no latency', async () => {
      const perf = await js(`
        const e = window.Annotations.engine;
        // Start from a clean page: performance numbers must not include the
        // objects the earlier subtests left behind.
        e.annotations = e.annotations.filter((a) => a.type !== 'handwriting');
        e.selectedIds.clear();
        const M = window.AnnotationModel;
        for (let i = 0; i < 300; i++) {
          const obj = M.createHandwriting({
            page: 1,
            x: 0.02 + (i % 10) * 0.095,
            y: 0.02 + Math.floor(i / 10) * 0.03,
            width: 0.09,
            height: 0.028,
            data: { text: 'note ' + i, fontSlug: 'caveat', fontSize: 9, mode: i % 3 ? 'natural' : 'exact' }
          });
          e.annotations.push(obj);
        }
        const t0 = performance.now();
        e.renderHandwriting();
        const firstPaint = performance.now() - t0;

        const target = e.annotations.filter((a) => a.type === 'handwriting')[0];
        const t1 = performance.now();
        e.updateHandwriting(target.id, { text: 'typing latency probe' }, { history: false });
        const oneUpdate = performance.now() - t1;

        const t2 = performance.now();
        for (let i = 0; i < 20; i++) {
          e.updateHandwriting(target.id, { text: 'typing latency probe ' + i }, { history: false });
        }
        const twentyUpdates = performance.now() - t2;

        return {
          objects: e.annotations.filter((a) => a.type === 'handwriting').length,
          domNodes: document.querySelectorAll('.hw').length,
          firstPaint,
          oneUpdate,
          twentyUpdates
        };
      `);
      assert.equal(perf.objects, 300);
      assert.ok(perf.domNodes >= 300, `expected one node per object, got ${perf.domNodes}`);
      assert.ok(perf.firstPaint < 4000, `first paint of 300 objects took ${perf.firstPaint.toFixed(0)}ms`);
      // One keystroke must not re-render the whole page.
      assert.ok(perf.oneUpdate < 60, `a single text update took ${perf.oneUpdate.toFixed(1)}ms`);
      assert.ok(perf.twentyUpdates < 20 * 60, `twenty updates took ${perf.twentyUpdates.toFixed(1)}ms`);

      // Typing while the editor owns the caret must be cheap: the DOM layer
      // hides the ornamented projection instead of rebuilding spans per key.
      const typing = await js(`
        const e = window.Annotations.engine;
        const obj = e.getHandwritingObjects()[0];
        e.hw.beginEdit(obj.id);
        await new Promise((r) => setTimeout(r, 80));
        const editor = document.querySelector('.hw.is-editing .hw__editor');
        const t0 = performance.now();
        for (let i = 0; i < 25; i++) {
          editor.value = 'a'.repeat(i + 1);
          editor.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return { elapsed: performance.now() - t0, typed: editor.value.length };
      `);
      assert.equal(typing.typed, 25);
      assert.ok(typing.elapsed < 400, `25 keystrokes took ${typing.elapsed.toFixed(1)}ms`);
    });

    // --------------------------------------------------------------- export --
    await t.test('export flattens the live records with embedded fonts', async () => {
      const payload = await js(`
        const e = window.Annotations.engine;
        const M = window.AnnotationModel;
        const keep = M.createHandwriting({
          page: 1, x: 0.1, y: 0.1, width: 0.7, height: 0.2,
          data: { text: 'Printed exactly as written', fontSlug: 'caveat', fontSize: 26, mode: 'natural', inkTexture: true }
        });
        return [keep];
      `);

      const { PDFDocument } = require('pdf-lib');
      const EX = require(path.join(ROOT, 'main', 'export-pdf.js'));
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-hw-export-'));
      const src = path.join(dir, 'src.pdf');
      const srcDoc = await PDFDocument.create();
      srcDoc.addPage([600, 800]);
      fs.writeFileSync(src, await srcDoc.save());

      const out = path.join(dir, 'out.pdf');
      const res = await EX.exportAnnotatedPdf({ srcPath: src, destPath: out, annotations: payload, compress: false });
      assert.equal(res.ok, true, res.error);
      assert.equal(res.drawn, 1);
      assert.deepEqual(res.warnings, []);
      const raw = fs.readFileSync(out);
      assert.ok(raw.includes(Buffer.from('FontFile2')), 'the export must embed the handwriting face');
      const loaded = await PDFDocument.load(raw);
      assert.equal(loaded.getPageCount(), 1);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await t.test('no renderer errors were logged', () => {
      const relevant = rendererErrors.filter((m) => !/Download the React|DevTools|pdfjs/i.test(m));
      assert.deepEqual(relevant, []);
    });
  });
}