#!/usr/bin/env node
/* ============================================================================
   CAP integration check (Phase 3).

   Drives the real renderer through the annotation surfaces and asserts on the
   DOM and the engine state, not on source text. Everything here is a click or a
   public API call the reader itself makes.

     ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       tools/cap-check.js
   ========================================================================== */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.setName('flipbook-capcheck');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-capcheck-'));
app.setPath('userData', path.join(sandbox, 'userData'));

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures += 1;
}

async function makePdf(filePath, pages) {
  const { PDFDocument } = require('pdf-lib');
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([595, 842]);
  fs.writeFileSync(filePath, await doc.save());
}

async function run() {
  await app.whenReady();
  const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
  const { store } = registerIpc({ quiet: true });

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message);
  });

  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  await wait(1400);
  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);

  const pdfPath = path.join(sandbox, 'check.pdf');
  await makePdf(pdfPath, 12);
  const added = store.addBook({ title: 'CAP Check', path: pdfPath, pageCount: 12, sizeBytes: fs.statSync(pdfPath).size });
  const bookId = added && added.id != null ? added.id : added;

  await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
  await wait(300);
  const openedBook = await js(`
    const id = ${JSON.stringify(bookId)};
    const target = (window.Store.state.books || []).find((b) => String(b.id) === String(id));
    const ok = await window.Reader.openBook(target ? target.id : id);
    return { ok, readerOpen: window.Reader.isOpen ? window.Reader.isOpen() : false };
  `);
  check('a book opens in the reader', Boolean(openedBook.ok) && openedBook.readerOpen);
  await wait(3500);

  const bound = await js(`
    const engine = window.Annotations && window.Annotations.engine;
    return {
      engine: Boolean(engine),
      pages: engine ? engine.pageEls.length : 0,
      resident: engine ? engine.visiblePages().length : 0,
      toolbar: Boolean(document.getElementById('capToolbar')),
      phase3: Boolean(window.CAPPhase3),
      shortcuts: Boolean(window.CAPShortcuts),
      layers: Boolean(window.CAPLayers),
      history: Boolean(window.CAPHistory)
    };
  `);
  check('annotation engine is bound to the opened pane', bound.engine && bound.pages === 12, `${bound.pages} pages`);
  check('virtualisation holds only the visible pages', bound.resident > 0 && bound.resident < 6, `${bound.resident} resident`);
  check('Phase 3 modules are loaded', bound.phase3 && bound.shortcuts && bound.layers && bound.history);

  // --- CAP opens, arms the engine ---------------------------------------
  await js(`window.Annotations.toggleCap(); return true;`);
  await wait(400);
  const opened = await js(`
    const toolbar = document.getElementById('capToolbar');
    const engine = window.Annotations.engine;
    return {
      open: toolbar && !toolbar.hidden && toolbar.classList.contains('is-open'),
      exists: Boolean(toolbar),
      panelButtons: toolbar ? toolbar.querySelectorAll('.cap-toolbar__panel-btn').length : 0,
      active: engine ? engine.active : false,
      armed: document.querySelectorAll('#book canvas.an-overlay.is-armed').length,
      readerAnnotate: document.getElementById('reader').classList.contains('annotate')
    };
  `);
  check('CAP toolbar exists in the DOM', opened.exists);
  check('CAP opens from the public API', opened.open);
  check('the toolbar carries layers, overview, visibility and shortcut controls', opened.panelButtons === 4, `${opened.panelButtons} buttons`);
  check('opening CAP arms the focused pane', opened.active && opened.armed > 0, `${opened.armed} armed overlays`);
  check('reader gets the annotate class', opened.readerAnnotate);

  // --- shortcut editor --------------------------------------------------
  const editor = await js(`
    document.querySelector('[aria-label="Keyboard shortcuts"]').click();
    await new Promise((r) => setTimeout(r, 220));
    const modal = document.getElementById('capShortcutEditor');
    const rows = modal ? modal.querySelectorAll('.cap-shortcut-row').length : 0;
    const conflicts = modal ? modal.textContent.includes('conflict') : false;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    return { open: Boolean(modal), rows, closed: !document.getElementById('capShortcutEditor') };
  `);
  check('the shortcut editor opens with every action listed', editor.open && editor.rows >= 18, `${editor.rows} rows`);
  check('Escape closes the shortcut editor', editor.closed);

  // --- layer panel ------------------------------------------------------
  await js(`window.Annotations.toggleLayers(); return true;`);
  await wait(300);
  const layers = await js(`
    const panel = document.getElementById('capLayerPanel');
    return {
      visible: panel && !panel.hidden,
      rows: panel ? panel.querySelectorAll('.cap-layer').length : 0,
      names: panel ? [...panel.querySelectorAll('.cap-layer__name')].map((n) => n.textContent) : [],
      base: panel ? panel.querySelector('.cap-layers__sub').textContent : ''
    };
  `);
  check('layer panel opens with six layers', layers.visible && layers.rows === 6, layers.names.join(', '));
  check('the PDF page is declared the base layer', /base layer/.test(layers.base), layers.base);

  // Toggle the ink layer through the UI and undo it.
  const layerToggle = await js(`
    const engine = window.Annotations.engine;
    const row = document.querySelector('[data-layer="ink"]');
    row.querySelector('[data-action="visible"]').click();
    const hidden = engine.layerState.ink.visible === false;
    const undone = window.Annotations.undo();
    return { hidden, undone, restored: engine.layerState.ink.visible !== false };
  `);
  check('hiding a layer goes through the engine and is undoable', layerToggle.hidden && layerToggle.undone && layerToggle.restored);
  const locked = await js(`
    const engine = window.Annotations.engine;
    document.querySelector('[data-layer="ink"] [data-action="locked"]').click();
    const on = engine.layerState.ink.locked === true;
    document.querySelector('[data-layer="ink"] [data-action="locked"]').click();
    return on && engine.layerState.ink.locked === false;
  `);
  check('locking a layer round-trips', locked);

  // --- overview ---------------------------------------------------------
  await js(`window.Annotations.toggleNavigator(); return true;`);
  await wait(300);
  const nav = await js(`
    const panel = document.getElementById('capNavigator');
    return {
      visible: panel && !panel.hidden,
      ticks: panel ? panel.querySelectorAll('.cap-nav__tick').length : 0,
      filters: panel ? panel.querySelectorAll('[data-filter]').length : 0,
      search: Boolean(panel && panel.querySelector('.cap-nav__input'))
    };
  `);
  check('annotation overview opens with a page map, filters and search', nav.visible && nav.ticks >= 12 && nav.filters === 6 && nav.search);

  // --- create annotations: shape, note, text ----------------------------
  const created = await js(`
    const engine = window.Annotations.engine;
    const M = window.AnnotationModel;
    const before = engine.annotations.length;
    const shape = M.createAnnotation({ type: 'shape', page: 1, x: 0.2, y: 0.2, width: 0.2, height: 0.15, data: { shapeKind: 'rectangle' } });
    engine.addObject(shape, { select: true });
    const note = engine.createStickyNote(1, 0.6, 0.3);
    if (note) { note.data.text = 'check note'; engine.commitNoteText(note.id); }
    const text = M.createAnnotation({ type: 'text', page: 1, x: 0.2, y: 0.6, width: 0.3, height: 0.06, data: { text: 'typed annotation' } });
    engine.addObject(text, { select: false });
    engine.renderAll();
    return {
      before,
      after: engine.annotations.length,
      noteNodes: document.querySelectorAll('.sn').length,
      types: engine.annotations.map((a) => a.type)
    };
  `);
  check('shape, note and text are added to the engine', created.after >= created.before + 3, created.types.join(','));
  check('the sticky note is projected into the DOM', created.noteNodes > 0, `${created.noteNodes} note nodes`);

  const collapsed = await js(`
    const engine = window.Annotations.engine;
    const note = engine.annotations.find((a) => a.type === 'sticky');
    const id = note.id;
    engine.setNoteCollapsed(id, true);
    const live = () => engine.annotations.find((a) => a.id === id);
    const collapsed = () => {
      const n = live();
      return Boolean(n && (n.collapsed === true || (n.data && n.data.collapsed === true)));
    };
    const snapshot = { collapsed: collapsed() };
    engine.undo();
    snapshot.undoRestored = !collapsed();
    return snapshot;
  `);
  check('collapse to dot is a recorded, undoable action', collapsed.collapsed && collapsed.undoRestored);

  // --- undo / redo does not cross the layer boundary --------------------
  const undo = await js(`
    const engine = window.Annotations.engine;
    const before = engine.annotations.length;
    const ok = window.Annotations.undo();
    const afterUndo = engine.annotations.length;
    window.Annotations.redo();
    return { ok, before, afterUndo, afterRedo: engine.annotations.length };
  `);
  check('undo and redo move the document history', undo.ok && undo.afterUndo < undo.before && undo.afterRedo === undo.before, `${undo.before} → ${undo.afterUndo} → ${undo.afterRedo}`);

  // --- keyboard: Cmd+Z through the shortcut map -------------------------
  const keyboard = await js(`
    const engine = window.Annotations.engine;
    const keymap = window.CAPShortcuts.create(window.localStorage);
    return {
      armed: engine.active,
      undoCombo: keymap.get('undo'),
      penCombo: keymap.get('tool_pen'),
      conflicts: keymap.conflicts().length
    };
  `);
  check('the shortcut map is active with no reserved collisions', keyboard.armed && keyboard.conflicts === 0 && keyboard.undoCombo === 'meta+z' && keyboard.penCombo === 'd');
  const dispatch = await js(`
    const engine = window.Annotations.engine;
    const before = engine.annotations.length;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', metaKey: true, bubbles: true }));
    return { before, after: engine.annotations.length };
  `);
  check('Cmd+Z is consumed by CAP and undo runs', dispatch.after !== dispatch.before, `${dispatch.before} → ${dispatch.after}`);

  // --- per-document persistence ----------------------------------------
  const persisted = await js(`
    await window.Annotations.flush();
    const engine = window.Annotations.engine;
    const saved = await window.flipbook.annotations.load(engine.bookId);
    const layers = await window.flipbook.annotations.loadLayers(engine.bookId);
    return { saved: Array.isArray(saved) ? saved.length : -1, live: engine.annotations.length, layersVersion: layers && layers.version };
  `);
  check('annotations are written to the sidecar', persisted.saved === persisted.live, `${persisted.saved} saved / ${persisted.live} live`);
  check('layer state has its own sidecar', persisted.layersVersion === 1);

  // --- split view: two documents, two engines, two histories -------------
  const secondPath = path.join(sandbox, 'second.pdf');
  await makePdf(secondPath, 6);
  const addedSecond = store.addBook({ title: 'Second Book', path: secondPath, pageCount: 6, sizeBytes: fs.statSync(secondPath).size });
  const secondId = addedSecond && addedSecond.id != null ? addedSecond.id : addedSecond;

  await js(`
    const id = ${JSON.stringify(secondId)};
    await window.Library.openBook({ id });
    return true;
  `);
  await wait(2500);
  const splitTopology = await js(`
    await window.TabManager.splitWithNext();
    return { split: window.Reader.isSplit(), visible: Boolean(window.Reader.isSplit && window.Reader.isSplit()) };
  `);
  await wait(2500);

  const split = await js(`
    const A = ${JSON.stringify(String(bookId))};
    const B = ${JSON.stringify(String(secondId))};
    const engines = {};
    for (const index of [0, 1]) {
      window.Reader.focusPane(index);
      await new Promise((r) => setTimeout(r, 220));
      const engine = window.Annotations.engine;
      engines[index] = engine ? { bookId: String(engine.bookId), pages: engine.pageEls.length, count: engine.annotations.length } : null;
    }
    window.Reader.focusPane(1);
    await new Promise((r) => setTimeout(r, 150));
    const left = window.Annotations.engine;

    window.Reader.focusPane(0);
    await new Promise((r) => setTimeout(r, 150));
    const right = window.Annotations.engine;
    const rightBefore = right.annotations.length;

    window.Reader.focusPane(1);
    await new Promise((r) => setTimeout(r, 150));
    const target = window.Annotations.engine;
    const before = target.annotations.length;
    const shape = window.AnnotationModel.createAnnotation({ type: 'shape', page: 2, x: 0.3, y: 0.3, width: 0.2, height: 0.2, data: { shapeKind: 'ellipse' } });
    target.addObject(shape);
    const afterAdd = target.annotations.length;
    const otherAfterAdd = right.annotations.length;
    target.undo();
    const otherAfterUndo = right.annotations.length;

    return {
      engines,
      distinct: engines[0] && engines[1] && engines[0].bookId !== engines[1].bookId,
      booksMatch: Boolean(engines[0] && engines[1] && [A, B].includes(engines[0].bookId) && [A, B].includes(engines[1].bookId)),
      bothHavePages: Boolean(engines[0] && engines[1] && engines[0].pages > 0 && engines[1].pages > 0),
      isolatedWrite: afterAdd === before + 1,
      rightUnchanged: otherAfterAdd === rightBefore,
      undoLeftRightAlone: otherAfterUndo === rightBefore && target.annotations.length === before
    };
  `);

  check('split view mounts two panes', splitTopology.split);
  check('each pane owns a different document', split.distinct && split.booksMatch && split.bothHavePages,
    `pane 0 ${split.engines[0] && split.engines[0].bookId} (${split.engines[0] && split.engines[0].pages}p), pane 1 ${split.engines[1] && split.engines[1].bookId} (${split.engines[1] && split.engines[1].pages}p)`);
  check('an annotation lands only in the focused pane', split.rightUnchanged && split.isolatedWrite);
  check('undo in one pane leaves the other untouched', split.undoLeftRightAlone);

  const closed = await js(`
    window.TabManager.closeSplit();
    await new Promise((r) => setTimeout(r, 400));
    return { split: window.Reader.isSplit(), engineBook: window.Annotations.engine ? String(window.Annotations.engine.bookId) : null };
  `);
  check('closing split view returns to one engine', !closed.split && closed.engineBook !== null, `book ${closed.engineBook}`);

  check('no renderer errors were logged', errors.length === 0, errors.slice(0, 3).join(' | '));

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
  win.destroy();
  app.quit();
  process.exitCode = failures === 0 ? 0 : 1;
}

run().catch((err) => {
  console.error(err);
  app.exit(1);
});
