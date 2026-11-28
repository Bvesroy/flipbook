// Real Electron window verification of the additive Unified Discovery surface.
// Unlike the DOM-stub tests, this boots the actual renderer with the real
// preload bridge and real IPC handlers, clicks the real sidebar item, and
// captures what a reader would see.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Unified Discovery live UI requires the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-unified-live-')));
  after(() => {
    BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    app.exit(0);
  });

  let shared = null;
  async function boot() {
    if (shared && shared.win && !shared.win.isDestroyed()) return shared;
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
      if (level >= 2) errors.push(String(message));
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1500);
    const js = async (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    shared = { win, js, errors };
    return shared;
  }

  test('sidebar navigation mounts the Unified Discovery view with real controls', async () => {
    const { js, errors } = await boot();
    const mounted = await js(`
      const nav = document.querySelector('[data-view="unified-discovery"]');
      if (!nav) return { clicked: false };
      nav.click();
      await new Promise((r) => setTimeout(r, 1200));
      const root = document.querySelector('.fde-root');
      return {
        clicked: true,
        mounted: !!(window.UnifiedDiscovery && window.UnifiedDiscovery.isMounted()),
        hasRoot: !!root,
        searchInput: !!document.querySelector('input[aria-label="Discovery search"]'),
        sourceFilter: !!document.querySelector('[aria-label="Filter by source"]'),
        canvas: !!document.querySelector('canvas[aria-label*="knowledge graph"]'),
        canvasTabIndex: (document.querySelector('canvas[aria-label*="knowledge graph"]') || {}).tabIndex,
        textMirror: !!document.querySelector('[aria-label="Graph nodes, text alternative"]')
      };
    `);
    assert.equal(mounted.clicked, true, 'the sidebar item exists');
    assert.equal(mounted.mounted, true, 'window.UnifiedDiscovery mounted through the real adapter');
    assert.equal(mounted.hasRoot, true, '.fde-root is in the live DOM');
    assert.equal(mounted.searchInput, true, 'the search input is live');
    assert.equal(mounted.sourceFilter, true, 'source filters are live');
    assert.equal(mounted.canvas, true, 'the graph canvas is live');
    assert.equal(mounted.canvasTabIndex, 0, 'the canvas is keyboard focusable in a real window');
    assert.equal(mounted.textMirror, true, 'the text alternative is in the live DOM');
    assert.deepEqual(errors, [], `renderer console must stay clean: ${errors.join(' | ')}`);
  });

  test('a real query streams status events without breaking the view', async () => {
    const { js, errors } = await boot();
    const outcome = await js(`
      const bridge = window.flipbook && window.flipbook.unifiedDiscovery;
      if (!bridge || typeof bridge.search !== 'function') return { bridge: false };
      const events = [];
      const off = typeof bridge.subscribe === 'function'
        ? bridge.subscribe((envelope) => {
            // Every progressive event is itself an IPC envelope; the event
            // vocabulary lives under data, not at the top level.
            const e = envelope && envelope.data ? envelope.data : envelope;
            if (events.length < 40) events.push({ type: e && e.type, source: e && e.source, status: e && e.status });
          })
        : () => {};
      const res = await bridge.search({ text: 'rocket propulsion', scope: 'all', limit: 3 });
      await new Promise((r) => setTimeout(r, 2500));
      off && off();
      return {
        bridge: true,
        ok: !!(res && res.ok),
        envelope: res ? Object.keys(res) : [],
        eventTypes: [...new Set(events.map((e) => e.type))],
        statuses: [...new Set(events.map((e) => e.status).filter(Boolean))],
        stillMounted: !!(window.UnifiedDiscovery && window.UnifiedDiscovery.isMounted())
      };
    `);
    assert.equal(outcome.bridge, true, 'preload exposes the unified bridge');
    assert.equal(outcome.ok, true, `search returns a valid envelope: ${JSON.stringify(outcome.envelope)}`);
    assert.ok(outcome.eventTypes.includes('status'), `a real status event was streamed: ${JSON.stringify(outcome.eventTypes)}`);
    assert.equal(outcome.stillMounted, true, 'the view survives a live federated query');
    assert.deepEqual(errors, [], `no renderer errors during search: ${errors.join(' | ')}`);
  });

  test('a real window screenshot is captured', async () => {
    const { win } = await boot();
    const png = await win.webContents.capturePage();
    const bytes = png.toPNG();
    const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-live-shot-')), 'unified-discovery.png');
    fs.writeFileSync(target, bytes);
    assert.ok(bytes.length > 10000, `screenshot has real content (${bytes.length} bytes)`);
    assert.ok(fs.existsSync(target), 'screenshot written for inspection');
    console.log('LIVE_UI_SCREENSHOT=' + target);
  });
}
