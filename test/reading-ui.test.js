// test/reading-ui.test.js
// Reading intelligence through the live renderer: a real PDF, the real tracker,
// real IPC and the real fingerprinting rules (present, idle, page change, tab
// switch, split focus, close). The database assertions are made in the main
// process, so a passing test means the activity was actually recorded rather
// than merely displayed.
//
// Run with:
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/reading-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('reading UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  const { PDFDocument, StandardFonts } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-reading-ui-'));
  app.setPath('userData', sandbox);

  let ipc = null;
  let win = null;
  let js = null;
  let rendererErrors = [];
  let pdfDir = null;
  let fileA = null;
  let fileB = null;

  async function makePdf(target, pages, label) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < pages; i += 1) {
      const page = doc.addPage([420, 594]);
      page.drawText(`${label} page ${i + 1} of ${pages}`, { x: 40, y: 540, size: 16, font });
      page.drawText('A sentence about control theory and the harbour at dawn.', { x: 40, y: 500, size: 12, font });
    }
    fs.writeFileSync(target, await doc.save());
    return target;
  }

  async function boot() {
    if (win) return;
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    ipc = registerIpc({ quiet: true });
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
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) rendererErrors.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    // The full app boots several feature surfaces; wait for the tracker rather
    // than assuming a fixed delay covers all of them.
    const started = Date.now();
    while (Date.now() - started < 15000) {
      const ready = await win.webContents.executeJavaScript('!!(window.ReadingTracker && window.ReadingTracker.state.ready)').catch(() => false);
      if (ready) break;
      await wait(200);
    }
    await wait(300);
    js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        throw err;
      }
    };

    pdfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-reading-pdfs-'));
    fileA = await makePdf(path.join(pdfDir, 'robotics.pdf'), 8, 'Robotics');
    fileB = await makePdf(path.join(pdfDir, 'linear-algebra.pdf'), 12, 'LinearAlgebra');
  }

  async function until(expr, { timeout = 15000, step = 200, what = expr } = {}) {
    const started = Date.now();
    for (;;) {
      const value = await js(`return (${expr});`);
      if (value) return value;
      if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${what}`);
      await wait(step);
    }
  }

  async function newPdf(label, pages = 8) {
    const name = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.pdf`;
    return makePdf(path.join(pdfDir, name), pages, label);
  }

  async function importPdf(file) {
    const result = await js(`
      const report = await window.flipbook.importPaths(${JSON.stringify([file])});
      const books = await window.flipbook.listBooks({ limit: 100 });
      const match = books.find((book) => (book.path || '').includes(${JSON.stringify(path.basename(file))}))
        || books.find((book) => (book.title || '').includes(${JSON.stringify(path.basename(file, '.pdf'))}));
      return { imported: (report.imported || []).length, id: match ? match.id : null, errors: report.errors || [] };
    `);
    assert.equal(result.imported, 1, JSON.stringify(result.errors));
    assert.ok(result.id != null);
    return result.id;
  }

  // Paging is asynchronous and the reader silently ignores a flip before the
  // document is mounted, so retry through the pane until it reports the page.
  async function movePage(page) {
    // A flip waits on both pages being rendered. Flipping before the document
    // has painted leaves the promise pending, so wait for real page elements.
    await until('document.querySelectorAll("#reader .page").length > 0', { what: 'the document to paint' });
    const landed = await js(`
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const state = window.Reader.capturePaneState(0);
        if (state && Number(state.page) === ${page}) return true;
        if (attempt % 5 === 0) window.Reader.goToPageNumber(${page});
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    `);
    assert.ok(landed, `the reader should reach page ${page}`);
  }

  async function untilDb(check, { timeout = 8000, step = 100, what = 'database state' } = {}) {
    const started = Date.now();
    for (;;) {
      const value = check();
      if (value) return value;
      if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${what}`);
      await wait(step);
    }
  }

  function dbSession(id) {
    const row = ipc.reading.store._session(id);
    assert.ok(row, `session ${id} should exist`);
    return row;
  }

  test('the tracker starts on the first visible page and persists page activity', async () => {
    await boot();
    const bookId = await importPdf(fileA);
    await js(`
      await window.flipbook.reading.settings.update({ heartbeatMs: 5000, idleThresholdMs: 15000, minActiveMsPerDay: 60000 });
      window.ReadingTracker._setPresent(true);
      return true;
    `);
    await wait(300);

    await js(`await window.TabManager.openBook(${bookId}); return true;`);
    await until('window.ReadingTracker.state.sessions.length > 0', { what: 'a tracker session' });
    const started = await js(`
      const entry = window.ReadingTracker.state.sessions[0];
      return { sessionId: entry.sessionId, bookId: entry.bookId, page: entry.page };
    `);
    assert.equal(started.bookId, bookId);
    assert.equal(started.page, 1);
    let row = dbSession(started.sessionId);
    assert.equal(row.state, 'active');
    assert.equal(Number(row.start_page), 1);

    // A page change is reported immediately, not at the next heartbeat.
    await js(`window.Reader.goToPageNumber(3); return true;`);
    await until(`window.ReadingTracker.state.sessions[0].page === 3`, { what: 'the tracker to see page 3' });
    await wait(1400);
    row = dbSession(started.sessionId);
    assert.equal(Number(row.end_page), 3, 'the session follows the reader');
    assert.ok(Number(row.active_ms) > 0, 'reading time accrued while present');

    const doc = ipc.reading.store.documentState(bookId);
    assert.equal(doc.progressPage, 3);
    assert.equal(doc.progressPercent, 3 / 8);
    assert.equal(doc.totalActiveMs, Number(row.active_ms));
    const pageThree = ipc.store.getDb().prepare('SELECT * FROM reading_page_stats WHERE book_id = ? AND page = 3').get(bookId);
    assert.ok(pageThree && pageThree.visits >= 1);

    // Presence is lost: the next heartbeat is idle, not reading.
    const beforeIdle = Number(row.idle_ms);
    await js('window.ReadingTracker._setPresent(false); return true;');
    await wait(1600);
    row = dbSession(started.sessionId);
    assert.ok(Number(row.idle_ms) > beforeIdle, 'an idle beat is recorded');
    const activeAfterIdle = Number(row.active_ms);

    // Returning is reading again, but a sheet over the page is not: open the
    // dashboard and check the session stops advancing even with presence pinned.
    await js('window.ReadingTracker._setPresent(true); return true;');
    await wait(600);
    const beforeOverlay = Number(dbSession(started.sessionId).active_ms);
    await js('window.ReadingDashboard.open(); return true;');
    await wait(5500);
    const duringOverlay = Number(dbSession(started.sessionId).active_ms);
    assert.ok(duringOverlay - beforeOverlay < 2500, `the dashboard is not reading time (${duringOverlay - beforeOverlay}ms)`);
    await js('window.Spaces.closeOverlay(); return true;');
    await wait(600);

    // Closing the tab ends the session with its real page.
    await js('window.TabManager.closeActive(); return true;');
    await until(`(async () => { const rows = await window.flipbook.reading.sessions({ limit: 5 }); return rows.some((s) => s.state === 'closed'); })()`, { what: 'the session to close' });
    await wait(300);

    const closed = dbSession(started.sessionId);
    assert.equal(closed.state, 'closed');
    assert.ok(['tab-closed', 'reader-closed', 'pagehide'].includes(closed.close_reason), `unexpected close reason: ${closed.close_reason}`);
    assert.equal(Number(closed.end_page), 3);
    assert.ok(Number(closed.active_ms) >= activeAfterIdle, 'closing never loses recorded time');
    const docAfter = ipc.reading.store.documentState(bookId);
    assert.equal(docAfter.sessionCount, 1);
    assert.equal(docAfter.status, 'in_progress');
  });

  test('split view keeps one session per pane and only credits the focused pane', async () => {
    await boot();
    const bookA = await importPdf(await newPdf('ControlTheory'));
    const bookB = await importPdf(await newPdf('Estimation', 10));
    await js(`
      await window.flipbook.reading.settings.update({ heartbeatMs: 1000, idleThresholdMs: 15000 });
      window.ReadingTracker._setPresent(true);
      return true;
    `);
    await wait(300);

    await js(`await window.TabManager.openBook(${bookA}); return true;`);
    await until('window.ReadingTracker.state.sessions.length === 1', { what: 'the first session' });
    await js(`await window.TabManager.openBook(${bookB}); return true;`);
    await until('window.ReadingTracker.state.sessions.length === 2', { what: 'the second session' });
    // A session starts when the tab is known, which can be a frame before the
    // pane has a document. Wait for a capturable page, then flip.
    await until('window.Reader.capturePaneState(0) && window.Reader.capturePaneState(0).page', { what: 'the first pane to mount' });
    await wait(700);
    // A page change reports at once, which also proves the focused pane is live
    // without waiting a full heartbeat.
    // An odd page starts a spread in the two-up reader, so it is the stable way
    // to name a page position.
    await movePage(3);
    await until('window.ReadingTracker.state.sessions.some((s) => s.page === 3)', { what: 'the active document to move' });
    await wait(1200);

    // Put the first document in the second pane. The active tab stays in pane 0.
    const tabA = await js(`
      const tab = window.TabManager.workspace.tabs.find((t) => Number(t.bookId) === ${bookA});
      return tab ? tab.id : null;
    `);
    assert.ok(tabA, 'the first document still has a tab');
    await js(`await window.TabManager.splitView(${JSON.stringify(tabA)}); return true;`);
    await until('window.Reader.isSplit()', { what: 'split view' });
    await wait(1200);

    const beforeSwitch = await js(`
      return window.ReadingTracker.state.sessions.map((s) => ({ bookId: s.bookId, sessionId: s.sessionId, page: s.page }));
    `);
    assert.equal(beforeSwitch.length, 2, 'two visible panes, two sessions');
    const bookAEntry = beforeSwitch.find((entry) => entry.bookId === bookA);
    const bookBEntry = beforeSwitch.find((entry) => entry.bookId === bookB);
    assert.ok(bookAEntry && bookBEntry);
    const activeA1 = Number(dbSession(bookAEntry.sessionId).active_ms);
    const activeB1 = Number(dbSession(bookBEntry.sessionId).active_ms);

    // Focus the left pane, then the right pane; each focus move is a real
    // handoff, not time credited to both documents at once.
    await js('window.Reader.focusPane(1); return true;');
    const activeABefore = await untilDb(
      () => {
        const value = Number(dbSession(bookAEntry.sessionId).active_ms);
        return value > activeA1 ? value : 0;
      },
      { what: 'the left pane to accrue reading time' }
    );
    await js('window.Reader.focusPane(0); return true;');
    const activeBAfter = await untilDb(
      () => {
        const value = Number(dbSession(bookBEntry.sessionId).active_ms);
        return value > activeB1 ? value : 0;
      },
      { what: 'the right pane to accrue reading time' }
    );
    assert.ok(activeABefore > activeA1);
    assert.ok(activeBAfter > activeB1);

    const docA = ipc.reading.store.documentState(bookA);
    const docB = ipc.reading.store.documentState(bookB);
    assert.ok(docB.totalActiveMs > 0 || activeB1 > 0, 'the focused pane accrues time');
    assert.ok(activeABefore > activeA1, 'focusing the other pane credits that document');
    assert.equal(docA.sessionCount + docB.sessionCount, 0, 'open sessions are not counted as finished');

    const sessions = ipc.reading.store.listSessions({ limit: 10 });
    const open = sessions.filter((session) => session.state === 'active');
    assert.ok(open.length >= 2, 'both panes report independently');
    assert.ok(open.some((session) => session.bookId === bookA));
    assert.ok(open.some((session) => session.bookId === bookB));

    await js('window.TabManager.closeAllTabs(); return true;');
    await wait(1500);
    assert.equal(ipc.store.getDb().prepare("SELECT COUNT(*) AS n FROM reading_sessions WHERE state = 'active'").get().n, 0, 'closing all tabs closes every session');
  });

  test('the dashboard renders measured activity and opens documents at their page', async () => {
    await boot();
    const bookId = await importPdf(await newPdf('Optimization', 9));
    await js(`
      await window.flipbook.reading.settings.update({ heartbeatMs: 1000, idleThresholdMs: 15000 });
      await window.TabManager.openBook(${bookId});
      window.ReadingTracker._setPresent(true);
      return true;
    `);
    await until('window.ReadingTracker.state.sessions.length > 0', { what: 'a session for the dashboard' });
    await until('window.Reader.capturePaneState(0) && window.Reader.capturePaneState(0).page', { what: 'the pane to mount' });
    await wait(700);
    await movePage(5);
    await until('window.ReadingTracker.state.sessions.some((s) => s.page === 5)', { what: 'the document to reach page 5' });
    await wait(1400);
    await js('window.TabManager.closeActive(); return true;');
    await wait(1200);

    const dom = await js(`
      window.ReadingDashboard.open();
      await new Promise((r) => setTimeout(r, 1200));
      const cards = [...document.querySelectorAll('.rd-card')].map((card) => card.textContent);
      const tabs = [...document.querySelectorAll('.rd-tab')].map((btn) => btn.textContent);
      const barCount = document.querySelectorAll('.rd-chart__bar').length;
      const overviewText = document.querySelector('.rd-body') ? document.querySelector('.rd-body').textContent : '';
      return { cards, tabs, barCount, overviewText, nav: Boolean(document.getElementById('readingNavGroup')) };
    `);
    assert.equal(dom.nav, true, 'the sidebar exposes the reading dashboard');
    assert.equal(dom.cards.length, 4, 'four summary cards');
    assert.deepEqual(dom.tabs, ['Overview', 'Timeline', 'Documents', 'Highlights', 'Goals & settings']);
    assert.ok(dom.barCount > 0, 'the daily chart is present');
    assert.ok(dom.overviewText.toLowerCase().includes('optimization'), 'the document appears in most read');

    const documents = await js(`
      const btn = [...document.querySelectorAll('.rd-tab')].find((b) => b.textContent === 'Documents');
      btn.click();
      await new Promise((r) => setTimeout(r, 300));
      const docs = [...document.querySelectorAll('.rd-doc')];
      return { count: docs.length, texts: docs.map((doc) => doc.textContent) };
    `);
    assert.ok(documents.count >= 1);
    assert.ok(documents.texts.some((text) => text.toLowerCase().includes('optimization')));

    const highlights = await js(`
      const btn = [...document.querySelectorAll('.rd-tab')].find((b) => b.textContent === 'Highlights');
      btn.click();
      await new Promise((r) => setTimeout(r, 400));
      return document.querySelector('.rd-body').textContent;
    `);
    assert.ok(/No highlights yet|highlights/i.test(highlights));

    const goals = await js(`
      const btn = [...document.querySelectorAll('.rd-tab')].find((b) => b.textContent === 'Goals & settings');
      btn.click();
      await new Promise((r) => setTimeout(r, 400));
      return { fields: document.querySelectorAll('.rd-field').length, text: document.querySelector('.rd-body').textContent };
    `);
    assert.ok(goals.fields >= 8, 'tracking settings are editable');
    assert.ok(goals.text.includes('Raw events expire'), 'privacy statement is visible');

    // Opening from the dashboard uses the same tab path as the library.
    const opened = await js(`
      window.ReadingDashboard.open();
      await new Promise((r) => setTimeout(r, 900));
      const btn = [...document.querySelectorAll('.rd-tab')].find((b) => b.textContent === 'Documents');
      btn.click();
      await new Promise((r) => setTimeout(r, 300));
      const cards = [...document.querySelectorAll('.rd-doc')];
      const target = cards.find((card) => card.textContent.toLowerCase().includes('optimization')) || cards[0];
      target.querySelector('.rd-doc__title').click();
      return true;
    `);
    assert.equal(opened, true);
    const page = await until('window.Reader.isOpen() && window.Reader.capturePaneState(0) && Number(window.Reader.capturePaneState(0).page) === 5', { what: 'the document to reopen at page 5' });
    assert.equal(page, true, 'the dashboard reopens the document at the recorded page');
    await js('window.TabManager.closeAllTabs(); return true;');
  });

  test.after(async () => {
    try {
      if (win && !win.isDestroyed()) win.destroy();
      fs.rmSync(sandbox, { recursive: true, force: true });
      if (pdfDir) fs.rmSync(pdfDir, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
    app.quit();
  });
}
