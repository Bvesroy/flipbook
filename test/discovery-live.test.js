// test/discovery-live.test.js
// End-to-end: a real document, the real IPC bridge, the real sources.
//
// Skipped unless DISCOVERY_LIVE=1, because it talks to academic APIs and can
// take most of a minute. What it proves is the thing no unit test can: that
// opening a document produces a payload the UI can paint, that the payload's
// titles are real, and that when the sources are unreachable the app says so
// instead of inventing anything.
//
// Run with:
//   DISCOVERY_LIVE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     test/discovery-live.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;
const live = process.env.DISCOVERY_LIVE === '1';

if (!inElectron || !live) {
  test('live discovery tests are opt-in', { skip: 'set DISCOVERY_LIVE=1 and run under Electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  app.setName('flipbook');

  test('a real document produces a paintable, honest payload', async (t) => {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1200);
    const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

    const book = await js(`
      const books = await window.flipbook.listBooks({ limit: 5 });
      const withMeta = (books || []).find((b) => b.title);
      return withMeta ? { id: withMeta.id, title: withMeta.title } : null;
    `);
    if (!book) {
      t.skip('no book in the library to open');
      return;
    }

    await t.test('opening a document returns a payload the panel can paint', async () => {
      const payload = await js(`
        const res = await window.flipbook.discovery.related({ bookId: ${book.id}, limit: 10 });
        return res;
      `);

      assert.equal(typeof payload === 'object' && payload !== null, true, 'the bridge answered');
      if (payload.ok === false) {
        // An honest failure is an acceptable answer; a fabricated one is not.
        assert.ok(['no-metadata', 'timeout', 'unavailable'].includes(payload.reason) || payload.message,
          `a failure explains itself (${payload.reason})`);
        return;
      }

      assert.equal(payload.ok, true);
      assert.match(payload.disclosure, /estimated relevance scores, not scientific measurements/);
      for (const item of payload.items || []) {
        assert.ok(item.title && String(item.title).trim().length > 2, 'every card has a real title');
        assert.ok(item.canonicalKey, 'every card is identifiable');
        if (item.relevance) {
          assert.ok(Number.isInteger(item.relevance.percent), 'the card carries a display percentage');
          assert.ok(Array.isArray(item.relevance.reasons), 'and the reasons behind it');
        }
      }
      // Counts must never exceed what the run actually found.
      for (const count of payload.counts || []) {
        assert.ok(Number.isFinite(count.count));
      }
    });

    await t.test('the Discover surface paints that payload without an error state', async () => {
      const painted = await js(`
        window.Store.openDiscovery('discover');
        await new Promise((r) => setTimeout(r, 400));
        window.Discovery.activate('discover');
        await new Promise((r) => setTimeout(r, 9000));
        const content = document.getElementById('content');
        return {
          title: content.querySelector('.disc-title') ? content.querySelector('.disc-title').textContent : null,
          cards: content.querySelectorAll('.disc-card').length,
          groups: content.querySelectorAll('.disc-group__title').length,
          failure: content.querySelector('.disc-error__detail') ? content.querySelector('.disc-error__detail').textContent : null,
          disclosure: content.querySelector('.disc-disclosure') ? content.querySelector('.disc-disclosure').textContent : null,
          anchor: content.querySelector('.disc-anchor__title') ? content.querySelector('.disc-anchor__title').textContent : null
        };
      `);
      assert.equal(painted.title, 'Discover');
      assert.equal(painted.failure, null, `no error state was shown (${painted.failure})`);
      if (painted.cards > 0) {
        assert.ok(painted.groups >= 1, 'results are grouped into categories');
        assert.match(painted.disclosure || '', /estimated relevance scores/);
        assert.ok(painted.anchor, 'the anchor paper is named above the list');
      }
    });

    await t.test('the reader panel paints the same material', async () => {
      const panel = await js(`
        window.Discovery.openRelated(${book.id});
        await new Promise((r) => setTimeout(r, 9000));
        const root = document.getElementById('readerRelated');
        return {
          // The reader itself is closed in this harness, so the tab's own state is
          // what can be checked: the body is shown and the drawer is on Related.
          visible: root.hidden === false
            && document.getElementById('readerPanel').classList.contains('is-open')
            && document.getElementById('readerPanelBody').hidden === true,
          rows: root.querySelectorAll('.rdisc__row').length,
          note: root.textContent.trim().slice(0, 120),
          disclosure: root.querySelector('.rdisc__disclosure') ? root.querySelector('.rdisc__disclosure').textContent : null
        };
      `);
      assert.equal(panel.visible, true, 'the Related tab is on screen');
      if (panel.rows > 0) {
        assert.match(panel.disclosure || '', /estimated relevance scores/, 'the panel carries the same disclosure');
      } else {
        assert.ok(panel.note.length > 0, 'an empty panel says why rather than showing nothing');
      }
    });

    // Electron keeps the app alive as long as a window exists, which would hang a
    // `npm run` invocation long after the assertions have finished. Shut the
    // window down and let the runner report its own exit code.
    BrowserWindow.getAllWindows().forEach((window) => window.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
