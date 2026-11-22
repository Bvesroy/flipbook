#!/usr/bin/env node
/* ============================================================================
   CAP annotation benchmark (Phase 3).

   What is measured, and where the numbers come from:

     attach / align      the engine on a synthetic 300-page document. The point
                         of the visible-page window is that only a handful of
                         overlays hold a bitmap; the report prints how many did.
     restore             5 000 committed strokes attached in one go, which is
                         what opening an annotated document costs.
     renderPage          1 000 and 5 000 strokes on one page, timed per frame.
     pick                the pre-Phase-3 scan (filter + hit-test every object)
                         against the spatial index + hit-test on candidates.
     notes               400 sticky notes created through the real engine, plus
                         how many note nodes are actually mounted.
     undo / redo         a 200-deep stack.
     serialise / save    JSON size and time, then a real write+read through
                         main/annotations.js.
     overview index      buildIndex over 5 000 annotations.
     gesture             a real 120-move drag delivered with
                         webContents.sendInputEvent, with rAF deltas sampled
                         during the gesture, so "60 FPS" is measured, not
                         assumed.
     split view          two engines, 2 500 strokes each, rendered in the same
                         process.
     large PDF           a generated 300-page PDF opened through the real
                         reader, timed to annotation readiness.

   Every number in the output was produced by a call this file timed. If a step
   could not run, the report contains the error string instead of a number.

   Run:
     ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       --no-sandbox tools/cap-bench.js
   ========================================================================== */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'benchmarks', 'results');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.setName('flipbook-capbench');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-capbench-'));
app.setPath('userData', path.join(sandbox, 'userData'));

const results = {
  generatedAt: new Date().toISOString(),
  machine: {
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    model: (os.cpus()[0] || {}).model || 'unknown',
    memoryGB: Math.round(os.totalmem() / 1024 ** 3),
    electron: process.versions.electron,
    chrome: process.versions.chrome
  },
  steps: {},
  errors: []
};

function record(name, value) {
  results.steps[name] = value;
  console.log(name, JSON.stringify(value));
}

async function makeLargePdf(filePath, pageCount) {
  const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Benchmark page ${i}`, { x: 48, y: 780, size: 22, font, color: rgb(0.1, 0.1, 0.1) });
    for (let line = 0; line < 18; line += 1) {
      page.drawText(`Line ${line + 1} of page ${i}: annotation stress fixture.`, {
        x: 48,
        y: 730 - line * 22,
        size: 11,
        font,
        color: rgb(0.25, 0.25, 0.25)
      });
    }
  }
  fs.writeFileSync(filePath, await doc.save());
}

// The benchmark body, executed inside the renderer where the engine and the
// real DOM live.
const PAGE_SCRIPT = `
  const M = window.AnnotationModel;
  const L = window.CAPLayers;
  const N = window.CAPNavigator;

  function timed(fn) {
    const t0 = performance.now();
    const value = fn();
    return { ms: performance.now() - t0, value };
  }

  function percentiles(samples) {
    if (!samples.length) return { n: 0 };
    const s = samples.slice().sort((a, b) => a - b);
    const at = (p) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
    return {
      n: s.length,
      min: +s[0].toFixed(3),
      p50: +at(50).toFixed(3),
      p95: +at(95).toFixed(3),
      max: +s[s.length - 1].toFixed(3),
      mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(3)
    };
  }

  function makePages(count, width, height, className) {
    const host = document.createElement('div');
    if (className) host.className = className;
    host.style.cssText = 'position:fixed;left:0;top:0;width:' + width + 'px;height:' + height + 'px;overflow:hidden;background:#eee;z-index:1';
    document.body.appendChild(host);
    const pages = [];
    for (let i = 0; i < count; i++) {
      const div = document.createElement('div');
      div.className = 'page';
      div.dataset.page = String(i + 1);
      div.style.cssText = 'position:relative;width:' + width + 'px;height:' + height + 'px;background:#fff;overflow:hidden';
      host.appendChild(div);
      pages.push(div);
    }
    return { host, pages };
  }

  function stroke(pageNumber, index, pageWidth, pageHeight) {
    const x = ((index * 37) % 90) / 100;
    const y = ((index * 53) % 90) / 100;
    const points = [];
    for (let p = 0; p < 12; p++) points.push([Math.min(1, x + p * 0.004), Math.min(1, y + p * 0.002), 0.5]);
    return M.createAnnotation({
      type: 'freehand',
      page: pageNumber,
      x,
      y,
      width: 0.05,
      height: 0.03,
      color: '#1c1c1e',
      strokeWidth: 2.5,
      data: { points }
    });
  }

  const heap = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);

  // ---- 1. attach + alignment on a 300-page document -----------------------
  const big = makePages(300, 600, 848);
  const engine = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
  const attach = timed(() => engine.attach('bench-large', big.pages, []));
  const align = timed(() => engine.align());
  const sized = engine.overlays.filter((c) => c && c.width > 1).length;
  const attachReport = {
    pages: engine.pageEls.length,
    attachMs: +attach.ms.toFixed(2),
    alignMs: +align.ms.toFixed(2),
    residentPages: engine.visiblePages().length,
    sizedOverlays: sized,
    heapMB: heap()
  };

  // ---- 2. restore 5000 committed strokes --------------------------------
  const restored = [];
  for (let i = 0; i < 5000; i++) restored.push(stroke((i % 20) + 1, i, 600, 848));
  const restore = timed(() => engine.attach('bench-restore', big.pages, restored));
  const restoreReport = {
    annotations: engine.annotations.length,
    restoreMs: +restore.ms.toFixed(2),
    residentPages: engine.visiblePages().length,
    sizedOverlays: engine.overlays.filter((c) => c && c.width > 1).length,
    heapMB: heap()
  };

  // ---- 3. renderPage cost at 1000 and 5000 strokes -----------------------
  const renderBench = (count) => {
    const benchPages = makePages(1, 600, 848);
    const benchEngine = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
    benchEngine.attach('render-' + count, benchPages.pages, []);
    benchEngine.annotations = [];
    for (let i = 0; i < count; i++) benchEngine.annotations.push(stroke(1, i, 600, 848));
    benchEngine.align();
    const samples = [];
    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      benchEngine.renderPage(0);
      samples.push(performance.now() - t0);
    }
    const report = percentiles(samples);
    benchEngine.destroy();
    benchPages.host.remove();
    return report;
  };
  const render1000 = renderBench(1000);
  const render5000 = renderBench(5000);

  // ---- 4. pick: full scan vs spatial index ------------------------------
  const pickObjects = [];
  for (let i = 0; i < 5000; i++) pickObjects.push(stroke((i % 20) + 1, i, 600, 848));
  const index = new L.SpatialIndex();
  index.rebuild(pickObjects);
  const query = { x: 0.42, y: 0.42 };
  const scanSamples = [];
  const vizSamples = [];
  const shapesById = new Map();
  for (let i = 0; i < 200; i++) {
    let t0 = performance.now();
    pickObjects.filter((a) => a.page === 1);
    for (const a of pickObjects) {
      if (a.page !== 1) continue;
      M.hitTestAnnotation(a, query.x, query.y, 0.012, { shapesById });
    }
    scanSamples.push(performance.now() - t0);

    t0 = performance.now();
    const candidates = index.queryPoint(1, query.x, query.y, 0.012);
    for (const id of candidates) {
      const a = index.object(id);
      if (a) M.hitTestAnnotation(a, query.x, query.y, 0.012, { shapesById });
    }
    vizSamples.push(performance.now() - t0);
  }
  const pickReport = {
    objects: pickObjects.length,
    scan: percentiles(scanSamples),
    spatial: percentiles(vizSamples),
    indexBuckets: index.stats().buckets
  };

  // ---- 5. sticky notes ---------------------------------------------------
  const notePages = makePages(4, 600, 848, 'reader annotate');
  const noteEngine = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
  noteEngine.attach('notes-bench', notePages.pages, []);
  const noteTimes = [];
  for (let i = 0; i < 400; i++) {
    const t0 = performance.now();
    const note = noteEngine.createStickyNote((i % 4) + 1, 0.05 + (i % 10) * 0.08, 0.05 + (Math.floor(i / 10) % 10) * 0.08);
    if (note) {
      note.data = note.data || {};
      note.data.text = 'Note ' + i + ' — a line of text for search and layout';
    }
    noteTimes.push(performance.now() - t0);
  }
  noteEngine.renderAll();
  const noteReport = {
    created: noteEngine.annotations.filter((a) => a.type === 'sticky').length,
    create: percentiles(noteTimes),
    mountedNodes: document.querySelectorAll('.sn').length,
    mountedPages: new Set([...document.querySelectorAll('.sn')].map((n) => n.dataset.page)).size,
    heapMB: heap()
  };

  // ---- 6. undo / redo depth ---------------------------------------------
  const undoEngine = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
  const undoPages = makePages(1, 600, 848);
  undoEngine.attach('undo-bench', undoPages.pages, []);
  for (let i = 0; i < 200; i++) undoEngine.addObject(stroke(1, i, 600, 848), { select: false });
  const undoDepth = undoEngine.history.undoStack.length;
  const undoSamples = [];
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    undoEngine.undo();
    undoSamples.push(performance.now() - t0);
  }
  const redoStart = performance.now();
  for (let i = 0; i < 50; i++) undoEngine.redo();
  const redoTotal = performance.now() - redoStart;
  const undoReport = { depth: undoDepth, undo: percentiles(undoSamples), redo50Total: +redoTotal.toFixed(2) };

  // ---- 7. serialisation + overview index --------------------------------
  const all = engine.annotations;
  const serialiseStart = performance.now();
  const json = JSON.stringify(all);
  const serialiseMs = performance.now() - serialiseStart;
  const parseStart = performance.now();
  JSON.parse(json);
  const parseMs = performance.now() - parseStart;

  const navStart = performance.now();
  const navIndex = N.buildIndex(all, engine.layers || null, {});
  const navMs = performance.now() - navStart;

  const serialiseReport = {
    annotations: all.length,
    jsonBytes: json.length,
    stringifyMs: +serialiseMs.toFixed(2),
    parseMs: +parseMs.toFixed(2),
    overviewIndexMs: +navMs.toFixed(2),
    overviewPages: navIndex.pageCount
  };

  // ---- 8. split view: two engines --------------------------------------
  const left = makePages(120, 520, 735);
  const right = makePages(120, 520, 735);
  right.host.style.left = '560px';
  const engineA = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
  const engineB = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
  engineA.attach('split-a', left.pages, []);
  engineB.attach('split-b', right.pages, []);
  for (let i = 0; i < 2500; i++) engineA.annotations.push(stroke((i % 10) + 1, i, 520, 735));
  for (let i = 0; i < 2500; i++) engineB.annotations.push(stroke((i % 10) + 1, i + 7, 520, 735));
  const splitStart = performance.now();
  engineA.align();
  engineB.align();
  const splitAlignMs = performance.now() - splitStart;
  const splitReport = {
    paneAnnotations: [engineA.annotations.length, engineB.annotations.length],
    alignBothMs: +splitAlignMs.toFixed(2),
    resident: [engineA.visiblePages().length, engineB.visiblePages().length],
    sizedOverlays: [
      engineA.overlays.filter((c) => c && c.width > 1).length,
      engineB.overlays.filter((c) => c && c.width > 1).length
    ],
    heapMB: heap()
  };

  // ---- 9. drawing gesture with real rAF frame sampling ------------------
  const gesturePages = makePages(1, 600, 848);
  const gestureEngine = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
  gestureEngine.attach('gesture', gesturePages.pages, []);
  gestureEngine.setTool('pen');
  gestureEngine.setActive(true);
  for (let i = 0; i < 200; i++) gestureEngine.annotations.push(stroke(1, i, 600, 848));
  gestureEngine.renderPage(0);
  // Let the synthetic page sit at a known, stable position for input injection.
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const rect = gesturePages.pages[0].getBoundingClientRect();

  engineA.destroy();
  engineB.destroy();
  noteEngine.destroy();
  undoEngine.destroy();
  engine.destroy();
  left.host.remove();
  right.host.remove();
  notePages.host.remove();
  undoPages.host.remove();
  big.host.remove();
  gesturePages.host.remove();

  return {
    attachReport,
    restoreReport,
    render1000,
    render5000,
    pickReport,
    noteReport,
    undoReport,
    serialiseReport,
    splitReport,
    gestureRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    _gestureEngineReady: true
  };
`;

async function run() {
  await app.whenReady();
  const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
  const { store, booksDir } = registerIpc({ quiet: true });

  const rendererErrors = [];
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
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) rendererErrors.push(message);
  });

  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  await wait(1200);

  const js = async (code) => {
    try {
      return await win.webContents.executeJavaScript(`(async () => { ${code} })()`, true);
    } catch (err) {
      err.message += `\n--- renderer console ---\n${rendererErrors.slice(-8).join('\n')}`;
      throw err;
    }
  };

  const ready = await js(`return {
    engine: !!window.AnnotationEngine,
    model: !!window.AnnotationModel,
    layers: !!window.CAPLayers,
    navigator: !!window.CAPNavigator,
    shortcuts: !!window.CAPShortcuts,
    phase3: !!window.CAPPhase3
  };`);
  record('modules', ready);
  if (!ready.engine || !ready.layers || !ready.navigator) {
    throw new Error('renderer modules missing: ' + JSON.stringify(ready));
  }

  const body = await js(PAGE_SCRIPT);
  const gestureRect = body.gestureRect;
  delete body._gestureEngineReady;
  delete body.gestureRect;
  for (const [name, value] of Object.entries(body)) record(name, value);

  // --- gesture: replay the synthetic page used by PAGE_SCRIPT ------------
  const gesture = await js(`
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;width:600px;height:848px;overflow:hidden;background:#eee;z-index:2';
    document.body.appendChild(host);
    const page = document.createElement('div');
    page.className = 'page';
    page.dataset.page = '1';
    page.style.cssText = 'position:relative;width:600px;height:848px;background:#fff;overflow:hidden';
    host.appendChild(page);
    const engine = new window.AnnotationEngine.AnnotationEngine({ onDirty: () => {} });
    engine.attach('gesture-live', [page], []);
    engine.setTool('pen');
    engine.setActive(true);
    const overlay = page.querySelector('canvas.an-overlay');
    if (overlay) overlay.style.pointerEvents = 'auto';
    for (let i = 0; i < 200; i++) {
      const x = ((i * 37) % 90) / 100;
      const y = ((i * 53) % 90) / 100;
      engine.annotations.push(window.AnnotationModel.createAnnotation({
        type: 'freehand', page: 1, x, y, width: 0.05, height: 0.03,
        data: { points: [[x, y], [x + 0.02, y + 0.01]] }
      }));
    }
    engine.renderPage(0);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    window.__capGesture = { engine, host, frames: [], startedAt: 0 };
    const loop = () => {
      if (!window.__capGesture) return;
      window.__capGesture.frames.push(performance.now());
      window.__capGesture.raf = requestAnimationFrame(loop);
    };
    window.__capGesture.raf = requestAnimationFrame(loop);
    const r = page.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  `);

  await wait(200);
  const startX = Math.round(gesture.left + gesture.width * 0.2);
  const startY = Math.round(gesture.top + gesture.height * 0.2);
  win.webContents.sendInputEvent({ type: 'mouseDown', x: startX, y: startY, button: 'left', clickCount: 1 });
  const moves = 120;
  for (let i = 1; i <= moves; i += 1) {
    win.webContents.sendInputEvent({
      type: 'mouseMove',
      x: Math.round(startX + i * 2),
      y: Math.round(startY + Math.sin(i / 6) * 40),
      button: 'left',
      modifiers: ['leftButtonDown']
    });
    await new Promise((r) => setTimeout(r, 8));
  }
  win.webContents.sendInputEvent({ type: 'mouseUp', x: startX + moves * 2, y: startY, button: 'left', clickCount: 1 });

  const gestureStats = await js(`
    const g = window.__capGesture;
    cancelAnimationFrame(g.raf);
    const frames = g.frames.slice(1);
    const deltas = [];
    for (let i = 1; i < frames.length; i++) deltas.push(frames[i] - frames[i - 1]);
    const sorted = deltas.slice().sort((a, b) => a - b);
    const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
    const strokeCount = g.engine.annotations.length;
    const points = g.engine.annotations.filter((a) => a.type === 'freehand').pop();
    const report = {
      moves: ${moves},
      sampledFrames: deltas.length,
      frameMs: {
        p50: +at(50).toFixed(2),
        p95: +at(95).toFixed(2),
        max: +sorted[sorted.length - 1].toFixed(2)
      },
      fpsMedian: +(1000 / at(50)).toFixed(1),
      fpsP95: +(1000 / at(95)).toFixed(1),
      strokesAfterGesture: strokeCount,
      lastStrokePoints: points && points.data && points.data.points ? points.data.points.length : 0
    };
    g.engine.destroy();
    g.host.remove();
    window.__capGesture = null;
    return report;
  `);
  record('gesture', gestureStats);

  // --- persistence through the real main-process writer ------------------
  const persistDir = path.join(sandbox, 'annotations');
  fs.mkdirSync(persistDir, { recursive: true });
  const A = require(path.join(ROOT, 'main', 'annotations.js'));
  const payload = await js(`
    const list = [];
    for (let i = 0; i < 5000; i++) {
      const x = ((i * 37) % 90) / 100;
      const y = ((i * 53) % 90) / 100;
      const points = [];
      for (let p = 0; p < 12; p++) points.push([x + p * 0.003, y + p * 0.002, 0.5]);
      list.push({ id: 'p' + i, page: (i % 40) + 1, type: 'freehand', layerId: 'ink', x, y, width: 0.05, height: 0.03, color: '#1c1c1e', strokeWidth: 2.5, data: { points } });
    }
    for (let i = 0; i < 400; i++) {
      list.push({ id: 'n' + i, page: (i % 20) + 1, type: 'sticky', layerId: 'note', x: 0.1 + (i % 8) * 0.09, y: 0.1 + (Math.floor(i / 8) % 8) * 0.09, width: 0.2, height: 0.15, color: '#fbf3dd', collapsed: false, locked: false, data: { text: 'Sticky note ' + i } });
    }
    return list;
  `);
  const saveStart = process.hrtime.bigint();
  A.saveAnnotations('bench', payload, persistDir);
  const saveMs = Number(process.hrtime.bigint() - saveStart) / 1e6;
  const loadStart = process.hrtime.bigint();
  const loaded = A.loadAnnotations('bench', persistDir);
  const loadMs = Number(process.hrtime.bigint() - loadStart) / 1e6;
  record('persistence', {
    annotations: payload.length,
    bytes: fs.statSync(A.annotationsFilePath('bench', persistDir)).size,
    saveMs: +saveMs.toFixed(2),
    loadMs: +loadMs.toFixed(2),
    loaded: loaded.length,
    backupKept: fs.existsSync(`${A.annotationsFilePath('bench', persistDir)}.bak`)
  });

  // --- large PDF through the real reader --------------------------------
  try {
    const pdfPath = path.join(sandbox, 'bench-300.pdf');
    await makeLargePdf(pdfPath, 300);
    const book = store.addBook({ title: 'Benchmark 300', path: pdfPath, pageCount: 300, sizeBytes: fs.statSync(pdfPath).size });
    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(400);
    const openStart = Date.now();
    await js(`
      const books = window.Store.state.books || [];
      const target = books.find((b) => String(b.id) === ${JSON.stringify(String(book.id))}) || books[0];
      if (!target) return false;
      await window.Library.openBook(target);
      return true;
    `);
    let readyState = null;
    for (let i = 0; i < 120; i += 1) {
      await wait(250);
      readyState = await js(`
        const engine = window.Annotations && window.Annotations.engine ? window.Annotations.engine : null;
        const pageEls = document.querySelectorAll('#book .page').length;
        return {
          pageEls,
          resident: engine && engine.visiblePages ? engine.visiblePages().length : 0,
          annotations: engine ? engine.annotations.length : 0,
          hasEngine: Boolean(engine)
        };
      `);
      if (readyState.pageEls >= 300 && readyState.hasEngine && readyState.resident > 0) break;
    }
    const openMs = Date.now() - openStart;

    const largePdf = await js(`
      const engine = window.Annotations && window.Annotations.engine ? window.Annotations.engine : null;
      if (!engine || !engine.pageEls || !engine.pageEls.length) return { error: 'no annotation engine bound to a pane' };
      const sampleStart = performance.now();
      const list = [];
      for (let i = 0; i < 2000; i++) {
        const x = ((i * 37) % 90) / 100;
        const y = ((i * 53) % 90) / 100;
        list.push(window.AnnotationModel.createAnnotation({ type: 'freehand', page: (i % 100) + 1, x, y, width: 0.05, height: 0.03, data: { points: [[x, y], [x + 0.02, y + 0.01]] } }));
      }
      for (const a of list) engine.annotations.push(a);
      const beforeAlign = performance.now();
      engine.align();
      const alignMs = performance.now() - beforeAlign;
      return {
        pages: engine.pageEls.length,
        resident: engine.visiblePages().length,
        sizedOverlays: engine.overlays.filter((c) => c && c.width > 1).length,
        totalAnnotations: engine.annotations.length,
        alignMs: +alignMs.toFixed(2),
        buildMs: +(beforeAlign - sampleStart).toFixed(2)
      };
    `);
    record('largePdf', {
      pages: readyState && readyState.pageEls,
      annotationsAtOpen: readyState && readyState.annotations,
      openToAnnotationReadyMs: openMs,
      pane: largePdf,
      fileBytes: fs.statSync(pdfPath).size
    });
  } catch (err) {
    results.errors.push({ step: 'largePdf', error: err.message });
    record('largePdf', { error: err.message });
  }

  results.rendererErrors = rendererErrors.slice(-10);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const outFile = path.join(OUT_DIR, `annotate-${stamp}.json`);
  fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  console.log(`\nWrote ${outFile}`);
  if (results.errors.length) console.log('Errors:', JSON.stringify(results.errors));

  win.destroy();
  app.quit();
}

run().catch((err) => {
  console.error(err);
  results.errors.push({ step: 'run', error: err.message, stack: err.stack });
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, `annotate-failed-${Date.now()}.json`), JSON.stringify(results, null, 2));
  } catch (_) {}
  app.exit(1);
});
