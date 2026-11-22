// test/annotate-ui.test.js
// End-to-end coverage for the CAP drawing and diagram engine, driven through the
// real renderer: real DOM, real Canvas2D, real pointer events.
//
// These assertions exist because the failure modes this phase can produce are
// invisible to a static check: a stroke that commits with a zero bounding box,
// ink that is drawn but inverted on dark paper, a connector that stops
// following its shape, annotations that move when the page is resized.
//
// Run with: ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron test/annotate-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BOOK_ID = '__cap_ui_test__';

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('annotate UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

  const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
  const { removeAnnotationFiles } = require(path.join(ROOT, 'main', 'annotations.js'));

  // IPC handlers can only be registered once per process, so both windows share
  // one registration.
  let registered = null;
  const ensureIpc = () => {
    if (!registered) registered = registerIpc({ quiet: true });
    return registered;
  };

  // The renderer-side driver. Everything below runs inside the page, so the
  // pointer events it dispatches take the same path a stylus would.
  const DRIVER = String.raw`
    (async () => {
      const R = {};
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

      document.body.style.margin = '0';
      const host = document.createElement('div');
      host.id = 'capTestHost';
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483000;background:#fff;';
      document.body.appendChild(host);

      const makePage = (num, w, h) => {
        const p = document.createElement('div');
        p.className = 'page';
        p.dataset.page = String(num);
        p.style.cssText = 'position:relative;width:' + w + 'px;height:' + h + 'px;';
        host.appendChild(p);
        return p;
      };

      const pageA = makePage(3, 600, 800);
      const pageB = makePage(4, 600, 800);

      const pointer = (type, x, y, extra) => new PointerEvent(type, Object.assign({
        clientX: x, clientY: y, bubbles: true, cancelable: true,
        pointerId: 7, pointerType: 'pen', pressure: 0.85,
        button: 0, buttons: 1, isPrimary: true
      }, extra || {}));

      if (!window.Annotations || !window.AnnotationEngine || !window.AnnotationModel) {
        R.missing = {
          bridge: !window.Annotations,
          engine: !window.AnnotationEngine,
          model: !window.AnnotationModel
        };
        return R;
      }

      await window.Annotations.openPane(0, '${BOOK_ID}', [pageA, pageB]);
      await sleep(140);

      const engine = window.Annotations.engine;
      const M = window.AnnotationModel;
      R.enginePresent = Boolean(engine);
      R.pageNumByIdx = engine.pageNumByIdx.slice();
      R.initialCount = engine.annotations.length;

      const overlay = pageA.querySelector('canvas.an-overlay');
      R.overlayPresent = Boolean(overlay);
      R.overlaySize = overlay ? { w: overlay.width, h: overlay.height } : null;
      R.dpr = window.devicePixelRatio;

      // ---- 1. a pen stroke commits with a truthful bounding box -----------
      engine.setActive(true);
      engine.setTool('pen');
      R.armedWhenActive = overlay.classList.contains('is-armed');

      overlay.dispatchEvent(pointer('pointerdown', 180, 160, { pressure: 0.35 }));
      for (let i = 1; i <= 20; i++) {
        // Pressure ramps across the stroke, the way a real pen does.
        overlay.dispatchEvent(pointer('pointermove', 180 + i * 8, 160 + i * 12, { pressure: 0.35 + i * 0.03 }));
      }
      overlay.dispatchEvent(pointer('pointerup', 340, 400, { pressure: 0.95 }));

      R.countAfterStroke = engine.annotations.length;
      const stroke = engine.annotations[0];
      R.stroke = stroke ? {
        id: stroke.id,
        type: stroke.type,
        page: stroke.page,
        x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height,
        schemaVersion: stroke.schemaVersion,
        layerId: stroke.layerId,
        points: stroke.data && stroke.data.points ? stroke.data.points.length : 0,
        pressureSpread: stroke.data && stroke.data.points
          ? Math.max.apply(null, stroke.data.points.map((p) => p[2])) - Math.min.apply(null, stroke.data.points.map((p) => p[2]))
          : 0
      } : null;

      if (stroke) {
        const reach = stroke.data.points.reduce((acc, p) => ({
          minX: Math.min(acc.minX, p[0]), maxX: Math.max(acc.maxX, p[0]),
          minY: Math.min(acc.minY, p[1]), maxY: Math.max(acc.maxY, p[1])
        }), { minX: 1, maxX: 0, minY: 1, maxY: 0 });
        R.boundsHold = (
          reach.minX >= stroke.x - 1e-6 && reach.maxX <= stroke.x + stroke.width + 1e-6 &&
          reach.minY >= stroke.y - 1e-6 && reach.maxY <= stroke.y + stroke.height + 1e-6
        );
        R.bbox = { x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height };
      }

      // ---- 2. ink actually reaches the canvas ------------------------------
      const ctx = overlay.getContext('2d');
      const shot = ctx.getImageData(0, 0, Math.min(overlay.width, 600), Math.min(overlay.height, 800)).data;
      let painted = 0;
      for (let i = 3; i < shot.length; i += 4) if (shot[i] > 8) painted++;
      R.paintedPixels = painted;

      // ---- 3. selection by clicking the stroke -----------------------------
      engine.setTool('select');
      overlay.dispatchEvent(pointer('pointerdown', 260, 280));
      overlay.dispatchEvent(pointer('pointerup', 260, 280));
      R.selectedAfterClick = engine.selectedIds.size;

      // ---- 4. the art does not move when the page is resized (zoom) -------
      const before = { x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height };
      pageA.style.width = '900px';
      pageA.style.height = '1200px';
      engine.align();
      await sleep(40);
      const after = { x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height };
      R.zoomInvariance = ['x', 'y', 'w', 'h'].every((k) => Math.abs(before[k] - after[k]) < 1e-9);
      R.overlayResized = { w: overlay.width, h: overlay.height };

      // Ink must follow the page, not the viewport: the same page-space point
      // is now 1.5x further from the origin in device pixels.
      const probeX = Math.round((before.x + before.w * 0.5) * overlay.width);
      const probeY = Math.round((before.y + before.h * 0.5) * overlay.height);
      const probe = ctx.getImageData(
        Math.max(0, probeX - 6), Math.max(0, probeY - 6), 12, 12
      ).data;
      let paintedAtNewScale = 0;
      for (let i = 3; i < probe.length; i += 4) if (probe[i] > 8) paintedAtNewScale++;
      R.paintedAtNewScale = paintedAtNewScale;

      pageA.style.width = '600px';
      pageA.style.height = '800px';
      engine.align();
      await sleep(30);

      // ---- 5. shapes and connectors ---------------------------------------
      engine.setTool('rectangle');
      overlay.dispatchEvent(pointer('pointerdown', 60, 560));
      overlay.dispatchEvent(pointer('pointermove', 220, 660));
      overlay.dispatchEvent(pointer('pointerup', 220, 660));
      const rectA = engine.annotations.find((a) => a.type === 'shape');

      overlay.dispatchEvent(pointer('pointerdown', 360, 560));
      overlay.dispatchEvent(pointer('pointermove', 520, 660));
      overlay.dispatchEvent(pointer('pointerup', 520, 660));
      const shapes = engine.annotations.filter((a) => a.type === 'shape');
      const rectB = shapes[1] || null;

      R.shapeCount = shapes.length;
      R.shapeKind = rectA ? rectA.data.shapeKind : null;
      R.shapeLayer = rectA ? rectA.layerId : null;

      if (rectA && rectB) {
        engine.setTool('connector');
        // Normalized page space back to client pixels for the pointer events.
        const px = (n, size) => n * size;
        const fromX = px(rectA.x + rectA.width, 600);
        const fromY = px(rectA.y + rectA.height / 2, 800);
        const toX = px(rectB.x, 600);
        const toY = px(rectB.y + rectB.height / 2, 800);
        overlay.dispatchEvent(pointer('pointerdown', fromX, fromY));
        overlay.dispatchEvent(pointer('pointermove', toX, toY));
        overlay.dispatchEvent(pointer('pointerup', toX, toY));
        const conn = engine.annotations.find((a) => a.type === 'connector');
        R.connectorCreated = Boolean(conn);
        R.connectorAttached = Boolean(conn && conn.data.fromShapeId && conn.data.toShapeId);

        if (conn && conn.data.fromShapeId) {
          const mapBefore = new Map([[rectA.id, rectA], [rectB.id, rectB]]);
          const startBefore = M.resolveConnectorEndpoints(conn, mapBefore);
          const from = engine.annotations.find((a) => a.id === conn.data.fromShapeId);
          M.translateObjectGeometry(from, 0.2, 0);
          const startAfter = M.resolveConnectorEndpoints(conn, mapBefore);
          R.connectorFollowed = Boolean(
            startBefore && startAfter &&
            Math.abs(startAfter.start.x - startBefore.start.x) > 0.1
          );
          M.translateObjectGeometry(from, -0.2, 0);
        }
      }

      // ---- 5b. resizing rewrites the geometry, not only the box -----------
      engine.setTool('select');
      overlay.dispatchEvent(pointer('pointerdown', 260, 280));
      overlay.dispatchEvent(pointer('pointerup', 260, 280));
      const boxBefore = { x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height };
      const hx = (stroke.x + stroke.width) * 600;
      const hy = (stroke.y + stroke.height) * 800;
      overlay.dispatchEvent(pointer('pointerdown', hx, hy));
      overlay.dispatchEvent(pointer('pointermove', hx + 60, hy + 40));
      overlay.dispatchEvent(pointer('pointerup', hx + 60, hy + 40));

      const boxAfter = { x: stroke.x, y: stroke.y, w: stroke.width, h: stroke.height };
      R.resizeGrew = boxAfter.w > boxBefore.w + 0.02 && boxAfter.h > boxBefore.h + 0.02;
      R.resizeKeptOrigin = Math.abs(boxAfter.x - boxBefore.x) < 1e-6 && Math.abs(boxAfter.y - boxBefore.y) < 1e-6;
      R.resizePointsInside = stroke.data.points.every(
        (p) => p[0] >= boxAfter.x - 1e-6 && p[0] <= boxAfter.x + boxAfter.w + 1e-6 &&
               p[1] >= boxAfter.y - 1e-6 && p[1] <= boxAfter.y + boxAfter.h + 1e-6
      );
      engine.undo();
      // Undo restores by replacing the array element, so the pre-drag object
      // reference is stale by design; look the stroke up again.
      const restored = engine.annotations.find((a) => a.id === stroke.id) || stroke;
      R.resizeUndone = Math.abs(restored.width - boxBefore.w) < 1e-6 && Math.abs(restored.height - boxBefore.h) < 1e-6;

      // ---- 5c. arrow / connector endpoints are directly draggable ---------
      const connForEdit = engine.annotations.find((a) => a.type === 'connector');
      if (connForEdit && connForEdit.data.arrowEnd) {
        engine.setTool('select');
        engine.selectObject(connForEdit.id);
        const endBefore = { x: connForEdit.data.arrowEnd.x, y: connForEdit.data.arrowEnd.y };
        const ex = endBefore.x * 600;
        const ey = endBefore.y * 800;
        overlay.dispatchEvent(pointer('pointerdown', ex, ey));
        overlay.dispatchEvent(pointer('pointermove', ex - 40, ey + 40));
        overlay.dispatchEvent(pointer('pointerup', ex - 40, ey + 40));
        R.endpointMoved = Math.abs(connForEdit.data.arrowEnd.x - endBefore.x) > 0.03;
        R.endpointDetached = connForEdit.data.toShapeId === null;
        engine.undo();
      }

      // ---- 6. undo / redo --------------------------------------------------
      const total = engine.annotations.length;
      engine.undo();
      R.countAfterUndo = engine.annotations.length;
      engine.redo();
      R.countAfterRedo = engine.annotations.length;
      R.totalBeforeHistory = total;

      // ---- 7. Escape returns to selection ---------------------------------
      engine.setTool('pen');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      R.toolAfterEscape = engine.tool;

      // ---- 8. disarmed means inert ----------------------------------------
      engine.setActive(false);
      const beforeInert = engine.annotations.length;
      overlay.dispatchEvent(pointer('pointerdown', 100, 100));
      overlay.dispatchEvent(pointer('pointerup', 140, 140));
      R.inertWhenDisarmed = engine.annotations.length === beforeInert;
      R.armedAfterDisarm = overlay.classList.contains('is-armed');

      // ---- 9. serialisation ------------------------------------------------
      const payload = window.Annotations.serialize();
      R.serialized = {
        schemaVersion: payload.schemaVersion,
        count: payload.annotations.length,
        hasLayers: Boolean(payload.layers)
      };

      // ---- 10. dark paper must not invert the ink -------------------------
      const reader = document.getElementById('reader');
      if (reader) {
        reader.dataset.paper = 'dark';
        const style = window.getComputedStyle(overlay);
        R.darkPaperFilter = style.filter;
        R.darkPaperOpacity = style.opacity;
        reader.dataset.paper = 'light';
      }

      window.Annotations.closePane(0);
      host.remove();
      return R;
    })()
  `;


  const TOOLBAR_DRIVER = String.raw`
    (async () => {
      const R = {};
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      // Deterministic start: the toolbar restores the last tool from storage,
      // so clear it before the first open.
      window.localStorage.removeItem('flipbook.capSettings');
      window.localStorage.removeItem('flipbook.capToolbarPos');

      const capBtn = document.getElementById('readerCapBtn');
      R.capButtonPresent = Boolean(capBtn);
      if (!capBtn) return R;

      capBtn.click();
      await sleep(320);

      const toolbarEl = document.getElementById('capToolbar');
      R.toolbarPresent = Boolean(toolbarEl);
      if (!toolbarEl) return R;

      const engine = window.Annotations.engine;
      R.openHidden = toolbarEl.hidden;
      R.openClass = toolbarEl.classList.contains('is-open');
      R.engineActiveWhenOpen = engine.active;
      R.role = toolbarEl.getAttribute('role');
      R.primaryTools = Array.from(toolbarEl.querySelectorAll('[data-tool]')).map((b) => b.dataset.tool);

      const rectBtn = toolbarEl.querySelector('[data-tool="rectangle"]');
      R.rectButtonPresent = Boolean(rectBtn);
      if (rectBtn) rectBtn.click();
      R.toolAfterRectClick = engine.tool;
      R.rectPressed = rectBtn ? rectBtn.getAttribute('aria-pressed') : null;

      // Re-clicking the active tool returns to selection.
      if (rectBtn) rectBtn.click();
      R.toolAfterSameClick = engine.tool;

      // Keyboard shortcut path.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
      R.toolAfterShortcut = engine.tool;

      // Escape must leave the drawing tool without closing the studio.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(60);
      R.toolAfterEscape = engine.tool;

      // The settings the user last used are remembered.
      R.storedSettings = Boolean(window.localStorage.getItem('flipbook.capSettings'));

      capBtn.click();
      await sleep(360);
      R.closedHidden = toolbarEl.hidden;
      R.closedClass = toolbarEl.classList.contains('is-open');
      R.engineActiveWhenClosed = engine.active;
      return R;
    })()
  `;

  test('CAP engine: stroke geometry, zoom invariance, connectors, history', async () => {
    if (!app.isReady()) await app.whenReady();

    ensureIpc();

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

    const consoleErrors = [];
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) consoleErrors.push(message);
    });

    try {
      await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
      await wait(1000);

      const report = await win.webContents.executeJavaScript(DRIVER, true);
      assert.ok(!report.missing, `core scripts missing: ${JSON.stringify(report.missing)}`);

      assert.equal(report.enginePresent, true, 'the annotation engine must be reachable');
      assert.deepEqual(report.pageNumByIdx, [3, 4], 'page elements must map to their PDF page numbers');
      assert.equal(report.overlayPresent, true, 'every page gets an overlay canvas');
      assert.equal(report.armedWhenActive, true, 'arming the surface must arm the overlay');

      assert.equal(report.countAfterStroke, 1, 'a pen drag must commit exactly one stroke');
      assert.equal(report.stroke.type, 'freehand');
      assert.equal(report.stroke.page, 3, 'the stroke belongs to the page it was drawn on');
      assert.equal(report.stroke.schemaVersion, 2);
      assert.equal(report.stroke.layerId, 'ink');
      assert.ok(report.stroke.points > 15, `expected coalesced points, got ${report.stroke.points}`);
      assert.ok(report.stroke.pressureSpread > 0.3, `pen pressure must be captured, not flattened (spread=${report.stroke.pressureSpread})`);
      assert.equal(report.boundsHold, true, 'the committed bbox must bound every stored point');
      assert.ok(Math.abs(report.bbox.x - 0.3) < 0.01, `x=${report.bbox.x}`);
      assert.ok(Math.abs(report.bbox.y - 0.2) < 0.01, `y=${report.bbox.y}`);
      assert.ok(Math.abs(report.bbox.w - 0.2667) < 0.02, `w=${report.bbox.w}`);
      assert.ok(Math.abs(report.bbox.h - 0.3) < 0.02, `h=${report.bbox.h}`);

      assert.ok(report.paintedPixels > 200, `expected ink on the canvas, got ${report.paintedPixels} px`);
      assert.equal(report.selectedAfterClick, 1, 'clicking the stroke activates the selection');

      assert.equal(report.zoomInvariance, true, 'resizing the page must not move stored art');
      assert.ok(
        Math.abs(report.overlayResized.w - 900 * report.dpr) <= 2,
        `overlay must re-rasterise to the new page size, got ${report.overlayResized.w}`
      );
      assert.ok(report.paintedAtNewScale > 20, `ink must land at the new scale, got ${report.paintedAtNewScale} px`);

      assert.equal(report.shapeCount, 2, 'two rectangle drags create two shapes');
      assert.equal(report.shapeKind, 'rectangle');
      assert.equal(report.shapeLayer, 'shape');
      assert.equal(report.connectorCreated, true, 'a drag between two shapes creates a connector');
      assert.equal(report.connectorAttached, true, 'both ends must attach to a shape anchor');
      assert.equal(report.connectorFollowed, true, 'moving a shape must move the connector end');
      assert.equal(report.endpointMoved, true, 'an arrow or connector end must be draggable');
      assert.equal(report.endpointDetached, true, 'a hand-moved end must detach from its shape anchor');

      assert.equal(report.resizeGrew, true, 'dragging a corner handle must enlarge the selection');
      assert.equal(report.resizeKeptOrigin, true, 'dragging the south-east handle must pin the north-west corner');
      assert.equal(report.resizePointsInside, true, 'resizing must rewrite stroke points, not just the box');
      assert.equal(report.resizeUndone, true, 'one undo restores the pre-drag geometry');

      assert.equal(report.countAfterUndo, report.totalBeforeHistory - 1, 'undo removes the last object');
      assert.equal(report.countAfterRedo, report.totalBeforeHistory, 'redo restores it exactly');
      assert.equal(report.toolAfterEscape, 'select', 'Escape returns to the selection tool');

      assert.equal(report.armedAfterDisarm, false, 'disarming must release the pointer');
      assert.equal(report.inertWhenDisarmed, true, 'a disarmed surface must not create ink');

      assert.equal(report.serialized.schemaVersion, 2);
      assert.equal(report.serialized.count, report.totalBeforeHistory);
      assert.equal(report.serialized.hasLayers, true);

      if (report.darkPaperFilter) {
        assert.ok(
          !/invert/.test(report.darkPaperFilter),
          `dark paper must not invert annotation ink (filter: ${report.darkPaperFilter})`
        );
        assert.equal(report.darkPaperOpacity, '1', 'dark paper must not hide annotation ink');
      }

      const fatal = consoleErrors.filter((m) => !/DevTools|Autofill|GPU stall|favicon|willReadFrequently/i.test(m));
      assert.deepEqual(fatal, [], 'the renderer must not log errors during annotation work');
    } finally {
      if (!win.isDestroyed()) win.destroy();
      try {
        if (registered && registered.booksDir) removeAnnotationFiles(BOOK_ID, registered.booksDir);
      } catch (_) {
        /* scratch sidecar cleanup is best-effort */
      }
    }
  });

  test('CAP toolbar: opens armed, selects tools, closes cleanly', async () => {
    if (!app.isReady()) await app.whenReady();
    ensureIpc();

    const win = new BrowserWindow({
      width: 1280,
      height: 820,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });

    try {
      await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
      await wait(900);
      const report = await win.webContents.executeJavaScript(TOOLBAR_DRIVER, true);

      assert.equal(report.capButtonPresent, true, 'the CAP button must exist in the reader toolbar');
      assert.equal(report.toolbarPresent, true, 'the CAP toolbar must be built on first open');
      assert.equal(report.openHidden, false, 'opening must reveal the toolbar');
      assert.equal(report.openClass, true, 'opening must trigger the entrance animation class');
      assert.equal(report.engineActiveWhenOpen, true, 'opening CAP must arm the page surface');
      assert.equal(report.role, 'toolbar');

      const expected = [
        'pen', 'arrow_straight', 'circle', 'ellipse', 'rectangle', 'square',
        'connector', 'sticky', 'text', 'eraser', 'select'
      ];
      for (const tool of expected) {
        assert.ok(report.primaryTools.includes(tool), `the toolbar must expose the ${tool} tool`);
      }

      assert.equal(report.toolAfterRectClick, 'rectangle', 'clicking a tool activates it');
      assert.equal(report.rectPressed, 'true', 'the active tool must report aria-pressed');
      assert.equal(report.toolAfterSameClick, 'select', 'clicking the active tool again deactivates it');
      assert.equal(report.toolAfterShortcut, 'pen', 'P must select the pen while the toolbar is open');
      assert.equal(report.toolAfterEscape, 'select', 'Escape must leave the drawing tool');
      assert.equal(report.storedSettings, true, 'tool settings must persist');

      assert.equal(report.closedHidden, true, 'closing must hide the toolbar');
      assert.equal(report.closedClass, false, 'closing must remove the open class');
      assert.equal(report.engineActiveWhenClosed, false, 'closing CAP must disarm the page surface');
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  });
}
