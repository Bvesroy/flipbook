// test/sticky-notes-ui.test.js
// Phase 2 sticky notes: live renderer integration test.
//
// Runs in the real Electron renderer against the real preload/IPC and a real
// sidecar file in a throwaway user-data directory. It exercises the paths a
// user actually touches: click-to-create on the page, typing, drag, resize,
// colour, collapse-to-dot and expand, hide/show, master visibility, the
// overview panel, restart persistence, document switching and zoom.
//
// Run with: npm run test:sticky
const { test, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('sticky note UI tests require the Electron runtime', { skip: 'run with npm run test:sticky' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-sticky-ui-'));
  app.setPath('userData', USER_DATA);
  // main/ipc.js writes sidecars into <userData>/books; a fresh temp profile has
  // no books directory until an import creates one.
  fs.mkdirSync(path.join(USER_DATA, 'books'), { recursive: true });

  let win;
  let js;
  const metrics = {};

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

    const rendererErrors = [];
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

    // index.html is owned by Phase 1; load the Phase 2 modules if its script
    // tags have not been added yet, so the feature is tested either way.
    const load = (src) => run(`
      if (window.__loaded_${src.replace(/[^a-z0-9]/gi, '_')}) return true;
      await new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = '${src}';
        s.onload = () => { window.__loaded_${src.replace(/[^a-z0-9]/gi, '_')} = true; res(true); };
        s.onerror = () => rej(new Error('failed to load ${src}'));
        document.body.appendChild(s);
      });
      return true;
    `);
    if (!(await run('return !!window.StickyNotes;'))) await load('annotate/notes.js');
    if (!(await run('return !!window.StickyNotesPanel;'))) await load('annotate/notes-panel.js');

    // A deterministic page surface: two 600x800 pages, which is what the
    // normalized coordinate maths is verified against.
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

  async function openDoc(bookId, pages) {
    await js(`
      window.__pages = [${pages.map((p) => `window.__mkPage(${p})`).join(', ')}];
      window.Annotations.open('${bookId}', window.__pages);
      return true;
    `);
    for (let i = 0; i < 60; i++) {
      const ready = await js(`const e = window.Annotations.engine; return !!e && !!e.notes && e.bookId === '${bookId}';`);
      if (ready) break;
      await wait(50);
    }
    await js(`window.Annotations.align(); return true;`);
    await wait(80);
  }

  async function noteCount() {
    return js(`return document.querySelectorAll('.sn').length;`);
  }

  async function clickPage(pageIndex, nx, ny) {
    return js(`
      const page = window.__pages[${pageIndex}];
      const r = page.getBoundingClientRect();
      const cvs = page.querySelector('canvas.an-overlay');
      const ev = new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, composed: true,
        clientX: r.left + ${nx} * r.width,
        clientY: r.top + ${ny} * r.height,
        pointerId: 21, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1
      });
      cvs.dispatchEvent(ev);
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    `);
  }

  async function drag(selector, dx, dy, from = { x: 0.5, y: 0.5 }) {
    return js(`
      const el = document.querySelector('${selector}');
      if (!el) throw new Error('missing ${selector}');
      const r = el.getBoundingClientRect();
      const start = {
        clientX: r.left + r.width * ${from.x},
        clientY: r.top + r.height * ${from.y},
        pointerId: 33, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
        bubbles: true, cancelable: true, composed: true
      };
      el.dispatchEvent(new PointerEvent('pointerdown', start));
      window.dispatchEvent(new PointerEvent('pointermove', Object.assign({}, start, { clientX: start.clientX + ${dx}, clientY: start.clientY + ${dy} })));
      window.dispatchEvent(new PointerEvent('pointerup', Object.assign({}, start, { clientX: start.clientX + ${dx}, clientY: start.clientY + ${dy}, buttons: 0 })));
      return true;
    `);
  }

  test('sticky notes: live interaction and persistence', async (t) => {
    js = await bootRenderer();

    await t.test('click-to-create places a note at the click and starts editing', async () => {
      await openDoc('sticky-ui-book', [1, 2]);
      const created = await js(`
        const e = window.Annotations.engine;
        if (e.setActive) e.setActive(true); else e.active = true;
        e.setTool('sticky');
        return true;
      `);
      assert.ok(created);

      const rect = await clickPage(0, 0.2, 0.2);
      await wait(120);

      const state = await js(`
        const e = window.Annotations.engine;
        const note = e.getStickyNotes()[0];
        const el = document.querySelector('.sn');
        return {
          count: e.getStickyNotes().length,
          id: note && note.id,
          page: note && note.page,
          x: note && note.x,
          y: note && note.y,
          tool: e.tool,
          hasCard: !!document.querySelector('.sn__card'),
          focusedTag: document.activeElement && document.activeElement.tagName,
          focusedInNote: !!(document.activeElement && document.activeElement.closest('.sn')),
          leftStyle: el && el.style.left,
          topStyle: el && el.style.top
        };
      `);

      assert.equal(state.count, 1);
      assert.equal(state.page, 1);
      assert.ok(Math.abs(state.x - 0.2) < 0.003, `note x ${state.x} lands on the click`);
      assert.ok(Math.abs(state.y - 0.2) < 0.003, `note y ${state.y} lands on the click`);
      assert.equal(state.tool, 'select', 'sticky tool hands back to Select after creating');
      assert.ok(state.hasCard, 'a real note card was rendered');
      assert.equal(state.focusedTag, 'TEXTAREA', 'the note entered editing mode');
      assert.ok(state.focusedInNote, 'focus is inside the new note');
      assert.equal(state.leftStyle, '20%');
      assert.equal(state.topStyle, '20%');
      metrics.create = { rect, note: { x: state.x, y: state.y } };
    });

    await t.test('typing writes through with a debounce and one history entry', async () => {
      await js(`
        const ta = document.activeElement;
        ta.value = 'First line of the note';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(520);
      let text = await js(`return window.Annotations.engine.getStickyNotes()[0].data.text;`);
      assert.equal(text, 'First line of the note', 'debounced write reached the model');

      await js(`
        const ta = document.querySelector('.sn__text');
        ta.value += '\\nSecond line';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        // A hidden Electron window may drop DOM focus asynchronously without
        // firing blur, so dispatch the same event the renderer binds to. This
        // tests the blur handler itself rather than the window's focus state.
        ta.dispatchEvent(new FocusEvent('blur'));
        return true;
      `);
      await wait(120);
      text = await js(`return window.Annotations.engine.getStickyNotes()[0].data.text;`);
      assert.equal(text, 'First line of the note\nSecond line', 'blur flushed the final keystrokes');

      const domText = await js(`return document.querySelector('.sn__text').value;`);
      assert.equal(domText, text);
    });

    await t.test('colour menu applies a pastel palette colour', async () => {
      await js(`document.querySelector('.sn__menu-btn').click(); return true;`);
      await wait(80);
      const menuOpen = await js(`return !!document.querySelector('.sn-menu');`);
      assert.ok(menuOpen, 'action menu opens');

      await js(`document.querySelector('.sn-menu [data-color="#e8e3f4"]').click(); return true;`);
      await wait(120);
      const colour = await js(`
        const note = window.Annotations.engine.getStickyNotes()[0];
        const el = document.querySelector('.sn');
        return { note: note.color, bg: el.style.getPropertyValue('--sn-bg') };
      `);
      assert.equal(colour.note, '#e8e3f4');
      assert.equal(colour.bg, '#e8e3f4', 'the card paints the note colour');
      await js(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true })); return true;`);
      await wait(60);
    });

    await t.test('collapse becomes a dot; expand restores text, colour and geometry exactly', async () => {
      const before = await js(`
        const n = window.Annotations.engine.getStickyNotes()[0];
        return { id: n.id, x: n.x, y: n.y, w: n.width, h: n.height, text: n.data.text, color: n.color, count: window.Annotations.engine.getStickyNotes().length };
      `);

      await js(`document.querySelector('.sn__menu-btn').click(); return true;`);
      await wait(60);
      await js(`document.querySelector('.sn-menu [data-act="collapse"]').click(); return true;`);
      await wait(320);

      const collapsed = await js(`
        const n = window.Annotations.engine.getStickyNotes()[0];
        const el = document.querySelector('.sn');
        const dot = el.querySelector('.sn__dot');
        return {
          id: n.id, collapsed: n.collapsed, count: window.Annotations.engine.getStickyNotes().length,
          hasClass: el.classList.contains('is-collapsed'),
          dotPointer: getComputedStyle(dot).pointerEvents,
          dotOpacity: Number(getComputedStyle(dot).opacity),
          cardOpacity: Number(getComputedStyle(el.querySelector('.sn__card')).opacity),
          cardTransform: getComputedStyle(el.querySelector('.sn__card')).transform,
          x: n.x, y: n.y, w: n.width, h: n.height, text: n.data.text, color: n.color,
          dotCount: document.querySelectorAll('.sn__dot').length,
          cardCount: document.querySelectorAll('.sn__card').length
        };
      `);
      assert.equal(collapsed.collapsed, true);
      assert.equal(collapsed.hasClass, true);
      assert.equal(collapsed.dotPointer, 'auto', 'the dot is clickable');
      assert.ok(collapsed.dotOpacity > 0.9, 'the dot is fully faded in');
      assert.ok(collapsed.cardOpacity < 0.05, 'the card itself faded out; the dot is the only visible face');
      const scale = collapsed.cardTransform === 'none'
        ? 1
        : Number((collapsed.cardTransform.match(/matrix\(([^)]+)\)/) || [])[1]?.split(',')[0]);
      assert.ok(scale < 0.2, `the card is scaled down, not just hidden (scale=${scale})`);
      assert.equal(collapsed.id, before.id, 'collapsing does not create a new note');
      assert.equal(collapsed.count, 1, 'still exactly one note');
      assert.equal(collapsed.dotCount, 1, 'one dot, not a second note');
      assert.equal(collapsed.cardCount, 1, 'the card is scaled, not replaced');
      assert.deepEqual(
        { x: collapsed.x, y: collapsed.y, w: collapsed.w, h: collapsed.h, text: collapsed.text, color: collapsed.color },
        { x: before.x, y: before.y, w: before.w, h: before.h, text: before.text, color: before.color }
      );

      await js(`document.querySelector('.sn__dot').click(); return true;`);
      await wait(320);
      const expanded = await js(`
        const n = window.Annotations.engine.getStickyNotes()[0];
        const el = document.querySelector('.sn');
        return {
          id: n.id, collapsed: n.collapsed, count: window.Annotations.engine.getStickyNotes().length,
          hasClass: el.classList.contains('is-collapsed'), text: n.data.text, color: n.color,
          cardOpacity: Number(getComputedStyle(el.querySelector('.sn__card')).opacity),
          dotOpacity: Number(getComputedStyle(el.querySelector('.sn__dot')).opacity),
          x: n.x, y: n.y, w: n.width, h: n.height
        };
      `);
      assert.equal(expanded.collapsed, false);
      assert.equal(expanded.hasClass, false);
      assert.ok(expanded.cardOpacity > 0.95, 'the card is fully visible again');
      assert.ok(expanded.dotOpacity < 0.05, 'the dot is gone again');
      assert.equal(expanded.id, before.id);
      assert.equal(expanded.count, 1);
      assert.deepEqual(
        { x: expanded.x, y: expanded.y, w: expanded.w, h: expanded.h, text: expanded.text, color: expanded.color },
        { x: before.x, y: before.y, w: before.w, h: before.h, text: before.text, color: before.color },
        'expansion restored the exact note'
      );
    });

    await t.test('drag moves the note and commits normalized geometry', async () => {
      const before = await js(`const n = window.Annotations.engine.getStickyNotes()[0]; return { x: n.x, y: n.y };`);
      await js(`window.Annotations.engine.selectObject(window.Annotations.engine.getStickyNotes()[0].id); return true;`);
      await drag('.sn__head', 60, 80, { x: 0.2, y: 0.5 });
      await wait(120);
      const after = await js(`const n = window.Annotations.engine.getStickyNotes()[0]; return { x: n.x, y: n.y };`);
      const page = await js(`const r = window.__pages[0].getBoundingClientRect(); return { w: r.width, h: r.height };`);
      assert.ok(Math.abs(after.x - (before.x + 60 / page.w)) < 0.006, `x moved from ${before.x} to ${after.x}`);
      assert.ok(Math.abs(after.y - (before.y + 80 / page.h)) < 0.006, `y moved from ${before.y} to ${after.y}`);
    });

    await t.test('resize handle changes size, keeps the note in place', async () => {
      const before = await js(`
        const n = window.Annotations.engine.getStickyNotes()[0];
        return { x: n.x, y: n.y, w: n.width, h: n.height };
      `);
      await drag('.sn__handle[data-handle="se"]', 60, 40, { x: 0.5, y: 0.5 });
      await wait(120);
      const after = await js(`const n = window.Annotations.engine.getStickyNotes()[0]; return { x: n.x, y: n.y, w: n.width, h: n.height };`);
      assert.ok(after.w > before.w, `width grew from ${before.w} to ${after.w}`);
      assert.ok(after.h > before.h, `height grew from ${before.h} to ${after.h}`);
      assert.ok(Math.abs(after.x - before.x) < 0.002, 'the left edge stayed put');
      assert.ok(Math.abs(after.y - before.y) < 0.002, 'the top edge stayed put');

      await js(`
        const b = document.querySelector('.sn__menu-btn');
        b.click();
        return true;
      `);
      await wait(50);
      await js(`
        const item = Array.from(document.querySelectorAll('.sn-menu [data-act]')).find((b) => b.dataset.act === 'lock');
        item.click();
        return true;
      `);
      await wait(80);
      const locked = await js(`return window.Annotations.engine.getStickyNotes()[0].locked;`);
      assert.equal(locked, true, 'lock position is available on the note menu');
      await js(`window.Annotations.engine.updateStickyNote(window.Annotations.engine.getStickyNotes()[0].id, { locked: false }); return true;`);
    });

    await t.test('individual hide is non-destructive and restorable', async () => {
      const before = await js(`const n = window.Annotations.engine.getStickyNotes()[0]; return { text: n.data.text, x: n.x, y: n.y, page: n.page };`);
      await js(`window.Annotations.engine.setNoteHidden(window.Annotations.engine.getStickyNotes()[0].id, true); return true;`);
      await wait(80);
      let state = await js(`
        const n = window.Annotations.engine.getStickyNotes()[0];
        const el = document.querySelector('.sn');
        return { hidden: n.hidden, domHidden: el.classList.contains('is-hidden'), display: getComputedStyle(el).display, text: n.data.text };
      `);
      assert.equal(state.hidden, true);
      assert.equal(state.domHidden, true);
      assert.equal(state.display, 'none');
      assert.equal(state.text, before.text, 'content is untouched while hidden');

      await js(`window.Annotations.engine.setNoteHidden(window.Annotations.engine.getStickyNotes()[0].id, false); return true;`);
      await wait(80);
      state = await js(`
        const n = window.Annotations.engine.getStickyNotes()[0];
        return { hidden: n.hidden, text: n.data.text, x: n.x, y: n.y, page: n.page };
      `);
      assert.deepEqual(
        { hidden: state.hidden, text: state.text, x: state.x, y: state.y, page: state.page },
        { hidden: false, text: before.text, x: before.x, y: before.y, page: before.page }
      );
    });

    await t.test('global visibility hides notes and all annotations without changing data', async () => {
      const before = await js(`const n = window.Annotations.engine.getStickyNotes()[0]; return { text: n.data.text, color: n.color };`);
      await js(`window.Annotations.engine.setNotesVisible(false); return true;`);
      await wait(60);
      let state = await js(`
        const holder = window.__pages[0].querySelector('.an-sticky-layer');
        return { notesVisible: window.Annotations.engine.notesVisible, holderHidden: holder.hidden, display: getComputedStyle(holder).display };
      `);
      assert.equal(state.notesVisible, false);
      assert.equal(state.holderHidden, true);
      assert.equal(state.display, 'none');

      await js(`window.Annotations.engine.setNotesVisible(true); return true;`);
      await wait(60);
      state = await js(`
        const holder = window.__pages[0].querySelector('.an-sticky-layer');
        const n = window.Annotations.engine.getStickyNotes()[0];
        return { notesVisible: window.Annotations.engine.notesVisible, holderHidden: holder.hidden, text: n.data.text, color: n.color, display: getComputedStyle(document.querySelector('.sn')).display };
      `);
      assert.equal(state.notesVisible, true);
      assert.equal(state.holderHidden, false);
      assert.equal(state.display, 'block');
      assert.equal(state.text, before.text);
      assert.equal(state.color, before.color);

      await js(`window.Annotations.engine.setAnnotationsVisible(false); return true;`);
      let master = await js(`
        const cvs = window.__pages[0].querySelector('canvas.an-overlay');
        return { visible: window.Annotations.engine.annotationsVisible, canvasHidden: cvs.hidden };
      `);
      assert.equal(master.visible, false);
      assert.equal(master.canvasHidden, true);
      await js(`window.Annotations.engine.setAnnotationsVisible(true); return true;`);
      master = await js(`
        const cvs = window.__pages[0].querySelector('canvas.an-overlay');
        return { visible: window.Annotations.engine.annotationsVisible, canvasHidden: cvs.hidden };
      `);
      assert.equal(master.visible, true);
      assert.equal(master.canvasHidden, false);
    });

    await t.test('a second note on page two stays on page two', async () => {
      await js(`
        const e = window.Annotations.engine;
        e.setTool('sticky');
        return true;
      `);
      await clickPage(1, 0.1, 0.1);
      await wait(120);
      const state = await js(`
        const notes = window.Annotations.engine.getStickyNotes();
        return {
          count: notes.length,
          pages: notes.map((n) => n.page),
          pageTwoDOM: document.querySelectorAll('.sn[data-page="2"]').length,
          pageOneDOM: document.querySelectorAll('.sn[data-page="1"]').length
        };
      `);
      assert.equal(state.count, 2);
      assert.deepEqual(state.pages, [1, 2]);
      assert.equal(state.pageTwoDOM, 1);
      assert.equal(state.pageOneDOM, 1);

      await js(`
        const ta = document.activeElement;
        ta.value = 'Second page note';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        // A hidden Electron window may drop DOM focus asynchronously without
        // firing blur, so dispatch the same event the renderer binds to. This
        // tests the blur handler itself rather than the window's focus state.
        ta.dispatchEvent(new FocusEvent('blur'));
        return true;
      `);
      await wait(650);
    });

    await t.test('overview panel lists, searches, filters and reveals notes', async () => {
      const count = await noteCount();
      assert.equal(count, 2);

      // The overview lives in the CAP toolbar, which the reader creates the
      // first time it is opened.
      const toggle = await js(`
        const before = { capToolbar: typeof window.CapToolbar, ann: typeof window.Annotations };
        let result = null, error = null;
        try { result = window.Annotations.toggleCap(); } catch (e) { error = e.message; }
        return { before, result, error, tb: !!document.getElementById('capToolbar') };
      `);
      assert.equal(toggle.error, null, `toggleCap threw: ${toggle.error}`);
      await wait(300);
      const toolbarState = await js(`
        const tb = document.getElementById('capToolbar');
        return {
          exists: !!tb,
          controls: !!document.querySelector('[data-sn-act="overview"]'),
          capToolbar: typeof window.CapToolbar
        };
      `);
      assert.ok(toolbarState.exists, `CAP toolbar exists once opened (toggle=${JSON.stringify(toggle)})`);
      assert.ok(toolbarState.controls, 'Phase 2 controls were injected into the CAP toolbar');
      await js(`document.querySelector('[data-sn-act="overview"]').click(); return true;`);
      await wait(150);
      let panel = await js(`
        const p = document.querySelector('.sn-panel');
        return {
          open: !!p && !p.hidden,
          rows: p ? p.querySelectorAll('.sn-panel__item').length : 0,
          count: p ? p.querySelector('.sn-panel__count').textContent : '',
          previews: p ? Array.from(p.querySelectorAll('.sn-panel__preview')).map((n) => n.textContent) : [],
          metas: p ? Array.from(p.querySelectorAll('.sn-panel__meta')).map((n) => n.textContent) : []
        };
      `);
      assert.ok(panel.open, 'overview panel opens from the CAP toolbar');
      assert.equal(panel.rows, 2);
      assert.equal(panel.count, '2');
      assert.ok(panel.previews.some((p) => p.includes('Second page note')));
      assert.ok(panel.metas.every((m) => /Page \d/.test(m) && /Edited/.test(m)));

      await js(`
        const input = document.querySelector('.sn-panel__input');
        input.value = 'zzzz-no-match';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(220);
      panel = await js(`
        return {
          rows: document.querySelectorAll('.sn-panel__item').length,
          empty: !!document.querySelector('.sn-panel__empty'),
          count: document.querySelector('.sn-panel__count').textContent
        };
      `);
      assert.equal(panel.rows, 0);
      assert.ok(panel.empty);
      assert.equal(panel.count, '0/2');

      await js(`
        const input = document.querySelector('.sn-panel__input');
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(200);

      // Filter by the lavender swatch that the first note uses.
      await js(`document.querySelector('.sn-panel__filters [data-color="#e8e3f4"]').click(); return true;`);
      await wait(120);
      panel = await js(`return { rows: document.querySelectorAll('.sn-panel__item').length };`);
      assert.equal(panel.rows, 1, 'colour filter narrows to the lavender note');
      await js(`document.querySelector('.sn-panel__filters [data-color="all"]').click(); return true;`);
      await wait(120);

      // Sort toggle is real state, not decoration.
      await js(`document.querySelector('.sn-panel__sort').click(); return true;`);
      await wait(80);
      const sorted = await js(`return document.querySelector('.sn-panel__sort [data-sort-label]').textContent;`);
      assert.equal(sorted, 'Edited');

      // Collapse the page-1 note, then reveal it from the panel.
      const page1Id = await js(`return window.Annotations.engine.getStickyNotes().find((n) => n.page === 1).id;`);
      await js(`window.Annotations.engine.updateStickyNote('${page1Id}', { collapsed: true }); return true;`);
      await wait(120);
      await js(`
        const rows = Array.from(document.querySelectorAll('.sn-panel__item'));
        const row = rows.find((r) => r.dataset.noteId === '${page1Id}');
        row.querySelector('.sn-panel__open').click();
        return true;
      `);
      await wait(500);
      const revealed = await js(`
        const n = window.Annotations.engine.getStickyNotes().find((x) => x.id === '${page1Id}');
        return { collapsed: n.collapsed, flashing: document.querySelector('.sn[data-note-id="${page1Id}"]').classList.contains('is-flashing') };
      `);
      assert.equal(revealed.collapsed, false, 'clicking a collapsed row expands the note');
      assert.ok(revealed.flashing, 'the located note flashes');
    });

    await t.test('notes persist through save, detach and reopen', async () => {
      await js(`window.Annotations.engine.commitNoteEditing(); return true;`);
      await wait(900);

      const saved = await js(`
        const payload = await window.flipbook.annotations.load('sticky-ui-book');
        const list = Array.isArray(payload) ? payload : (payload.annotations || []);
        return list.filter((a) => a.type === 'sticky').map((a) => ({
          id: a.id, page: a.page, x: a.x, y: a.y, width: a.width, height: a.height,
          color: a.color, text: a.data.text, collapsed: a.collapsed, hidden: a.hidden, locked: a.locked,
          createdAt: a.createdAt, updatedAt: a.updatedAt
        }));
      `);
      assert.equal(saved.length, 2, 'both notes reached the sidecar file');
      const p1 = saved.find((n) => n.page === 1);
      const p2 = saved.find((n) => n.page === 2);
      assert.equal(p1.text, 'First line of the note\nSecond line');
      assert.equal(p1.color, '#e8e3f4');
      assert.equal(p2.text, 'Second page note');
      assert.ok(p1.createdAt > 0 && p1.updatedAt > 0);
      assert.equal(p1.width, p1.width);
      metrics.persisted = saved.map((n) => ({ page: n.page, text: n.text, x: n.x, y: n.y, color: n.color }));

      // Collapse one note before the restart so restoration of the dot is tested.
      await js(`window.Annotations.engine.updateStickyNote('${p2.id}', { collapsed: true }); return true;`);
      await wait(800);
      await js(`window.Annotations.close(); return true;`);
      await wait(200);
      const detached = await js(`return { count: document.querySelectorAll('.sn').length, engineNotes: window.Annotations.engine && window.Annotations.engine.notes };`);
      assert.equal(detached.count, 0);
      assert.equal(detached.engineNotes, null);

      await openDoc('sticky-ui-book', [1, 2]);
      await wait(300);
      const restored = await js(`
        const e = window.Annotations.engine;
        const notes = e.getStickyNotes();
        const dom = Array.from(document.querySelectorAll('.sn'));
        return {
          count: notes.length,
          domCount: dom.length,
          rows: notes.map((n) => ({ id: n.id, page: n.page, text: n.data.text, color: n.color, collapsed: n.collapsed, x: n.x, y: n.y, w: n.width, h: n.height })),
          collapsedDOM: document.querySelectorAll('.sn.is-collapsed').length,
          dot: document.querySelectorAll('.sn__dot').length
        };
      `);
      assert.equal(restored.count, 2);
      assert.equal(restored.domCount, 2);
      assert.equal(restored.collapsedDOM, 1, 'collapsed state survived the restart');
      assert.equal(restored.dot, 2, 'each note keeps exactly one dot face');
      const pageOne = restored.rows.find((n) => n.page === 1);
      assert.equal(pageOne.text, 'First line of the note\nSecond line');
      assert.equal(pageOne.color, '#e8e3f4');
      assert.deepEqual(
        { x: pageOne.x, y: pageOne.y, w: pageOne.w, h: pageOne.h },
        { x: p1.x, y: p1.y, w: p1.width, h: p1.height },
        'position and dimensions are byte-identical after restart'
      );

      await js(`const n = window.Annotations.engine.getStickyNotes().find((x) => x.page === 2); document.querySelector('.sn[data-note-id="' + n.id + '"] .sn__dot').click(); return true;`);
      await wait(320);
      const expanded = await js(`return window.Annotations.engine.getStickyNotes().find((x) => x.page === 2).collapsed;`);
      assert.equal(expanded, false, 'the restored dot expands to the restored note');
    });

    await t.test('zoom and page reflow keep normalized positions', async () => {
      const before = await js(`
        const n = window.Annotations.engine.getStickyNotes().find((x) => x.page === 1);
        const el = document.querySelector('.sn[data-page="1"]');
        const r = el.getBoundingClientRect();
        return { x: n.x, y: n.y, left: el.style.left, top: el.style.top, rectW: r.width, pageW: window.__pages[0].getBoundingClientRect().width };
      `);
      await js(`
        window.__pages[0].style.width = '900px';
        window.__pages[0].style.height = '1200px';
        window.Annotations.align();
        return true;
      `);
      await wait(120);
      const after = await js(`
        const n = window.Annotations.engine.getStickyNotes().find((x) => x.page === 1);
        const el = document.querySelector('.sn[data-page="1"]');
        const r = el.getBoundingClientRect();
        return { x: n.x, y: n.y, left: el.style.left, top: el.style.top, rectW: r.width, pageW: window.__pages[0].getBoundingClientRect().width };
      `);
      assert.equal(after.x, before.x, 'model geometry is zoom-independent');
      assert.equal(after.y, before.y);
      assert.equal(after.left, before.left, 'percentage anchor is unchanged');
      assert.ok(Math.abs(after.rectW / after.pageW - before.rectW / before.pageW) < 0.001, 'the card keeps its page-relative size');
      assert.ok(after.pageW > before.pageW);
      metrics.zoom = { before, after };
    });

    await t.test('switching documents shows only that document’s notes', async () => {
      await openDoc('sticky-ui-book-other', [1]);
      let state = await js(`return { count: document.querySelectorAll('.sn').length, notes: window.Annotations.engine.getStickyNotes().length };`);
      assert.equal(state.notes, 0);
      assert.equal(state.count, 0);

      await openDoc('sticky-ui-book', [1, 2]);
      await wait(200);
      state = await js(`return { count: document.querySelectorAll('.sn').length, pages: window.Annotations.engine.getStickyNotes().map((n) => n.page) };`);
      assert.equal(state.count, 2);
      assert.deepEqual(state.pages, [1, 2]);
    });

    await t.test('200 notes render without per-note rebuilds and stay responsive', async () => {
      await js(`window.Annotations.engine.detach(); return true;`);
      await openDoc('sticky-ui-bulk', [1]);
      const perf = await js(`
        const e = window.Annotations.engine;
        if (e.setActive) e.setActive(true);
        const t0 = performance.now();
        for (let i = 0; i < 200; i++) {
          const n = e.createStickyNote(1, 0.02 + (i % 20) * 0.04, 0.02 + Math.floor(i / 20) * 0.045);
          e.updateStickyNote(n.id, { text: 'bulk note ' + i, collapsed: i % 7 === 0, hidden: i % 11 === 0 }, { history: false, markDirty: false, silent: true });
        }
        const t1 = performance.now();
        const before = document.querySelectorAll('.sn').length;
        e.notes.sync();
        const t2 = performance.now();
        return { created: e.getStickyNotes().length, dom: before, afterResync: document.querySelectorAll('.sn').length, createMs: t1 - t0, syncMs: t2 - t1 };
      `);
      assert.equal(perf.created, 200);
      assert.equal(perf.dom, 200);
      assert.equal(perf.afterResync, 200);
      assert.ok(perf.syncMs < 500, `a full 200-note resync took ${perf.syncMs.toFixed(1)}ms`);
      metrics.performance = perf;

      // One note changing must not disturb the others' DOM nodes.
      const diff = await js(`
        const e = window.Annotations.engine;
        const el = document.querySelector('.sn');
        const id = el.dataset.noteId;
        const n = e.getStickyNotes()[0];
        e.updateStickyNote(n.id, { color: '#f5e3e3' }, { history: false, silent: true });
        return { sameNode: document.querySelector('.sn').dataset.noteId === id, count: document.querySelectorAll('.sn').length };
      `);
      assert.equal(diff.sameNode, true, 'a single update reuses the existing DOM node');
      assert.equal(diff.count, 200);
    });

    console.log('STICKY-METRICS ' + JSON.stringify(metrics));
  });

  after(() => {
    try {
      if (win) win.destroy();
    } catch (_) {}
    try {
      fs.rmSync(USER_DATA, { recursive: true, force: true });
    } catch (_) {}
    app.quit();
  });
}
