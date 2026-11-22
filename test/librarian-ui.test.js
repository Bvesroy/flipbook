// test/librarian-ui.test.js
// The Research Librarian workspace, driven through the live renderer.
//
// The unit suite proves the pipeline and the review rules. This one proves the
// wiring a unit test cannot see: that the sidebar route opens the overlay, that
// every surface paints, that a proposal arrives with its confidence and
// evidence, that accepting removes it from the queue, and that a settings edit
// survives the IPC round trip. No provider is configured, so the pass runs on
// deterministic local analysis — the same path a reader without a model gets.
//
// Run with:
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/librarian-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Librarian UI tests require the Electron runtime', { skip: 'run with npm run test:librarian:ui' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook-librarian-ui');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-librarian-home-'));
  app.setPath('userData', dataDir);

  async function makePdf(dir) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([480, 640]);
    page.drawText('Kalman Filtering for Autonomous Drones', { x: 40, y: 580, size: 14 });
    page.drawText('We study Kalman filter and state estimation for autonomous drones.', { x: 40, y: 550, size: 10 });
    page.drawText('Sensor fusion combines GPS and inertial measurement data.', { x: 40, y: 534, size: 10 });
    page.drawText('The filter is evaluated in simulation and on a quadrotor platform.', { x: 40, y: 518, size: 10 });
    const file = path.join(dir, 'kalman.pdf');
    fs.writeFileSync(file, await doc.save());
    return file;
  }

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    const deps = registerIpc();
    // This test drives analysis explicitly. Stop the idle scanner from racing
    // it for the seeded book, so the assertions are about the review surface,
    // not about scheduling.
    deps.store.setState('librarian.settings', JSON.stringify({ enabled: true, autoProcess: false, processOnImport: false }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-librarian-ui-'));
    const file = await makePdf(dir);
    const bookId = deps.store.addBook({
      title: 'Kalman Filtering for Autonomous Drones',
      author: 'Ada Lovelace',
      path: file,
      pageCount: 1,
      format: 'pdf'
    });
    // The unit suite drives the pipeline. This surface test needs proposals that
    // already exist, so it writes them through the same repository the pipeline
    // uses and lets the renderer read them back over real IPC.
    const { createRepository } = require(path.join(ROOT, 'main', 'librarian', 'repository.js'));
    const repo = createRepository(deps.store.getDb());
    repo.ensureDocument(bookId, { status: 'needs_review' });
    const base = { bookId, provider: 'local', model: 'rules', promptVersion: 'librarian@1' };
    repo.createDecision({
      ...base,
      kind: 'category',
      payload: { recommended: 'Control Systems', secondary: ['Robotics'], methodology: 'Simulation' },
      confidence: 0.82,
      explanation: 'The excerpts define a Kalman filter and a drone platform.',
      evidence: [{ quote: 'Kalman filter', page: 1 }]
    });
    repo.createDecision({
      ...base,
      kind: 'tag',
      payload: { tags: [{ name: 'Control Systems', confidence: 0.82 }, { name: 'Robotics', confidence: 0.6 }] },
      confidence: 0.82,
      explanation: 'Two recurring terms name the subject.',
      evidence: [{ quote: 'autonomous drones', page: 1 }]
    });
    repo.createDecision({
      ...base,
      kind: 'metadata',
      payload: { changes: { year: { from: null, to: 2021 }, doi: { from: null, to: '10.1234/abcd.2021.001' } }, changedFields: ['year', 'doi'] },
      confidence: 0.52,
      explanation: 'The year is printed on the first page; the DOI needs review.',
      evidence: [{ quote: 'Kalman Filtering for Autonomous Drones', page: 1 }]
    });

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
      if (level >= 2) errors.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer/index.html'));
    await wait(1200);

    const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    return { deps, dir, file, bookId, errors, win, js };
  }

  test('the librarian reviews, accepts and configures through the live renderer', async (t) => {
    const { dir, bookId, errors, win, js } = await boot();
    t.after(() => {
      win.destroy();
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { /* best effort */ }
    });

    await t.test('the route and the API are present', async () => {
      const found = await js(`
        window.Librarian.open('overview');
        await new Promise((resolve) => setTimeout(resolve, 500));
        return {
          nav: !!document.getElementById('librarianOpen'),
          api: typeof window.flipbook.librarian.analyze,
          overlay: !!document.querySelector('[data-librarian-overlay]')
        };
      `);
      assert.equal(found.nav, true);
      assert.equal(found.api, 'function');
      assert.equal(found.overlay, true);
    });

    await t.test('the proposals read back through IPC', async () => {
      const reply = await js(`
        const list = await window.flipbook.librarian.decisions({ status: 'pending', limit: 20 });
        const book = await window.flipbook.librarian.book(${bookId});
        return {
          ok: list.ok,
          kinds: list.data ? list.data.decisions.map((entry) => entry.kind) : [],
          status: book.data && book.data.document && book.data.document.status
        };
      `);
      assert.equal(reply.ok, true);
      assert.deepEqual(reply.kinds.slice().sort(), ['category', 'metadata', 'tag']);
      assert.equal(reply.status, 'needs_review');
    });

    await t.test('the review card shows a labelled band and verbatim evidence', async () => {
      const review = await js(`
        window.Librarian.open('review');
        await new Promise((resolve) => setTimeout(resolve, 800));
        const overlay = document.querySelector('[data-librarian-overlay]');
        const cards = [...overlay.querySelectorAll('.librarian-card')];
        const card = cards.find((node) => node.textContent.includes('Category')) || cards[0];
        return {
          hidden: overlay.hidden,
          cards: cards.length,
          chip: card ? card.querySelector('.librarian-confidence').textContent : '',
          evidence: card ? card.querySelector('.librarian-evidence') !== null : false,
          page: card ? (card.textContent.match(/p\\.\\s*\\d+/) || [''])[0] : '',
          text: card ? card.textContent : '',
          disclosure: overlay.textContent.includes('not verified scientific facts')
        };
      `);
      assert.equal(review.hidden, false);
      assert.ok(review.cards >= 2);
      assert.match(review.chip, /confidence/i);
      assert.equal(review.evidence, true, 'the proposal carries its evidence block');
      assert.match(review.page, /^p\.\s*\d+$/, 'the evidence names the page it came from');
      assert.equal(review.disclosure, true, 'the surface states that an inference is not a verified fact');
    });

    await t.test('accepting a proposal removes it from the queue', async () => {
      const result = await js(`
        const overlay = document.querySelector('[data-librarian-overlay]');
        const card = [...overlay.querySelectorAll('.librarian-card')]
          .find((node) => node.textContent.includes('Category'));
        if (!card) return { skipped: true };
        const before = overlay.querySelectorAll('.librarian-card').length;
        [...card.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Accept').click();
        await new Promise((resolve) => setTimeout(resolve, 900));
        return { before, after: overlay.querySelectorAll('.librarian-card').length };
      `);
      assert.ok(!result.skipped, 'a category proposal was present');
      assert.equal(result.after, result.before - 1);
    });

    await t.test('a settings change survives the round trip', async () => {
      const saved = await js(`
        window.Librarian.open('settings');
        await new Promise((resolve) => setTimeout(resolve, 700));
        const overlay = document.querySelector('[data-librarian-overlay]');
        const input = overlay.querySelector('input[data-setting="reviewThreshold"]');
        input.value = '0.60';
        [...overlay.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save settings').click();
        await new Promise((resolve) => setTimeout(resolve, 700));
        const reply = await window.flipbook.librarian.getSettings();
        return reply.data && reply.data.settings ? reply.data.settings.reviewThreshold : null;
      `);
      assert.equal(saved, 0.6);
    });

    await t.test('every remaining surface paints without an error', async () => {
      for (const tab of ['overview', 'connections', 'recommendations', 'interests', 'activity', 'settings']) {
        const state = await js(`
          window.Librarian.open('${tab}');
          await new Promise((resolve) => setTimeout(resolve, 500));
          const overlay = document.querySelector('[data-librarian-overlay]');
          return { hidden: overlay.hidden, body: overlay.querySelector('.librarian-body').textContent.length };
        `);
        assert.equal(state.hidden, false, `${tab} opens`);
        assert.ok(state.body > 20, `${tab} paints content`);
      }
    });

    await t.test('the renderer logged no errors while the workspace ran', () => {
      assert.deepEqual(errors, []);
    });
  });
}
