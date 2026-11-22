// test/knowledge-ui.test.js
// Feature 07, driven through the live renderer: the sidebar route, the layer,
// the seven surfaces and the bridge behind them.
//
// The suite boots the real `registerIpc` against a throwaway `userData` directory
// and seeds the library through the store the IPC layer hands back, so nothing
// here can touch the operator's library. The network is stubbed at the process
// seam (fetch and DNS) before the IPC layer constructs the research service:
// Discover is then exercised against a genuine "sources unavailable" outcome
// instead of a live call.
//
// Nothing here opens a document. The assertions are about wiring a unit test
// cannot see: that the layer opens from one sidebar button, that each surface
// paints the payload it was handed, that caveats come from the engine rather
// than a literal in the view, and that Escape closes the layer again.
//
// Run with:
//   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox --test-concurrency=1 --test-force-exit --test test/knowledge-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Knowledge UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const { GAP_CAVEAT, IDENTITY_CAVEAT, RECOMMENDATION_CAVEAT } = require(path.join(ROOT, 'main', 'knowledge', 'contracts.js'));

  app.setName('flipbook');

  // A throwaway userData directory, chosen before any IPC module is required and
  // before the app is ready, so createStore() and every service built on it see
  // an empty library instead of the operator's.
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-knowledge-ui-'));
  app.setPath('userData', userData);

  /** One ISO instant, N months back, on a day every month has. */
  function monthsAgo(months, day = 10, hour = 9) {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - months);
    date.setDate(Math.min(day, 28));
    date.setHours(hour, 0, 0, 0);
    return date.toISOString();
  }

  function tableExists(db, name) {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  }

  /**
   * Seed a library that produces every surface's minimum evidence: three dated
   * documents sharing curated subjects, one note, reading activity, and one
   * catalogue paper with a citation edge.
   */
  function seed(db) {
    const insertBook = db.prepare(`
      INSERT INTO books (title, author, path, page_count, created_at, subject, category)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    insertBook.run(
      'Autonomous robotics and sensor fusion',
      'Ada Lovelace',
      path.join(userData, 'autonomous-robotics.pdf'),
      240,
      monthsAgo(5),
      'Robotics',
      'Engineering'
    );
    insertBook.run(
      'Robot control theory for manipulation',
      'Grace Hopper',
      path.join(userData, 'robot-control.pdf'),
      180,
      monthsAgo(3),
      'Control Theory',
      'Engineering'
    );
    insertBook.run(
      'Machine learning for robot perception',
      'Alan Turing',
      path.join(userData, 'robot-perception.pdf'),
      320,
      monthsAgo(1),
      'Machine Learning',
      'Computer Science'
    );
    const books = db.prepare('SELECT id FROM books ORDER BY id ASC').all().map((row) => row.id);

    db.prepare('INSERT INTO notes (book_id, page, content, created_at) VALUES (?, ?, ?, ?)')
      .run(books[0], 12, 'Inertial measurement units drift; the filter must estimate the bias.', monthsAgo(1, 12));

    for (const [index, page] of [[books[0], 40], [books[1], 21]].entries()) {
      db.prepare('INSERT INTO reading_history (book_id, page, session_started_at, recorded_at) VALUES (?, ?, ?, ?)')
        .run(page[0], page[1], monthsAgo(index === 0 ? 2 : 0, 15), monthsAgo(index === 0 ? 2 : 0, 15));
    }

    if (tableExists(db, 'page_visits')) {
      const visit = db.prepare('INSERT INTO page_visits (book_id, page, visited_at) VALUES (?, ?, ?)');
      const at = monthsAgo(1, 16);
      for (const page of [10, 11, 12]) visit.run(books[0], page, at);
    }

    let paperKey = null;
    if (tableExists(db, 'research_papers')) {
      paperKey = 'doi:10.1000/flipbook-knowledge-ui';
      db.prepare(`
        INSERT INTO research_papers (canonical_key, doi, title, title_norm, authors, year, venue, first_seen_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        paperKey,
        '10.1000/flipbook-knowledge-ui',
        'Sensor fusion for autonomous robots',
        'sensor fusion for autonomous robots',
        JSON.stringify(['Ada Lovelace', 'Grace Hopper']),
        2024,
        'Journal of Field Robotics',
        monthsAgo(2, 5),
        monthsAgo(2, 5)
      );
      if (tableExists(db, 'research_edges')) {
        db.prepare(`
          INSERT INTO research_edges (from_key, to_key, kind, strength, evidence, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`).run(
          paperKey,
          paperKey,
          'cites',
          0.9,
          JSON.stringify({ source: 'seed' }),
          monthsAgo(2, 6)
        );
      }
    }

    return { books, paperKey };
  }

  /**
   * Stub the only two ways this process can reach the network. The research
   * client reads `globalThis.fetch` at construction and resolves hostnames
   * through `dns.promises` before it fetches, so both seams have to be closed
   * before `registerIpc()` builds the service.
   */
  function offline() {
    const dns = require('node:dns');
    const calls = [];
    const originalLookup = dns.promises.lookup;
    dns.promises.lookup = async (hostname) => {
      calls.push({ kind: 'dns', hostname });
      const err = new Error('network disabled in the knowledge UI test');
      err.code = 'ENOTFOUND';
      throw err;
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      calls.push({ kind: 'fetch', url: String(url) });
      throw new Error('network disabled in the knowledge UI test');
    };
    return {
      calls,
      restore() {
        dns.promises.lookup = originalLookup;
        globalThis.fetch = originalFetch;
      }
    };
  }

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const net = offline();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    const services = registerIpc({ quiet: true });
    const store = services && services.store ? services.store : services;
    const db = store.getDb();
    const seeded = seed(db);

    const errors = [];
    const warnings = [];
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
      if (level >= 3) errors.push(message);
      else if (level === 2) warnings.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1500);

    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };

    async function waitFor(expression, { timeout = 12000, label = expression } = {}) {
      const deadline = Date.now() + timeout;
      let last;
      for (;;) {
        last = await js(`return (${expression});`);
        if (last) return last;
        if (Date.now() > deadline) {
          throw new Error(`timed out waiting for ${label}; last value: ${JSON.stringify(last)}\n--- renderer console ---\n${errors.join('\n')}`);
        }
        await wait(120);
      }
    }

    return { win, js, waitFor, errors, warnings, db, seeded, net, services };
  }

  test('the Knowledge Evolution layer and its seven surfaces', async (t) => {
    const { js, waitFor, errors, warnings, services } = await boot();
    const service = services && services.knowledge ? services.knowledge : null;
    let restoreDiscover = null;

    await t.test('the sidebar entry is inside the knowledge group and opens the layer', async () => {
      const entry = await js(`
        const button = document.querySelector('#knowledgeGroup #knowledgeBtn');
        return {
          exists: !!button,
          label: button ? button.querySelector('.navitem__label').textContent : null,
          group: button ? button.closest('.navgroup').id : null
        };
      `);
      assert.equal(entry.exists, true, '#knowledgeBtn is in the knowledge nav group');
      assert.equal(entry.group, 'knowledgeGroup');
      assert.equal(entry.label, 'Knowledge Evolution');

      const opened = await js(`
        document.querySelector('#knowledgeBtn').click();
        await new Promise((r) => setTimeout(r, 250));
        const layer = document.getElementById('knowledgeLayer');
        return {
          layerExists: !!layer,
          hidden: layer ? layer.hidden : null,
          modal: layer ? layer.getAttribute('aria-modal') : null,
          bodyOpen: document.body.classList.contains('kb-open'),
          openState: window.Knowledge.state.open,
          surfaces: [...document.querySelectorAll('#knowledgeLayer .kb-rail__item')].map((item) => item.dataset.surface),
          labels: [...document.querySelectorAll('#knowledgeLayer .kb-rail__item')].map((item) => item.textContent.trim()),
          railIcons: [...document.querySelectorAll('#knowledgeLayer .kb-rail__item')].filter((item) => !!item.querySelector('.kb-icon svg')).length,
          canvas: !!document.querySelector('#knowledgeLayer .kb-canvas')
        };
      `);
      assert.equal(opened.layerExists, true);
      assert.equal(opened.hidden, false, 'the layer is shown');
      assert.equal(opened.modal, 'true');
      assert.equal(opened.bodyOpen, true, 'the body class is applied while the layer is open');
      assert.equal(opened.openState, true);
      assert.deepEqual(opened.surfaces, ['map', 'timeline', 'clusters', 'gaps', 'pathway', 'identity', 'discover']);
      assert.equal(opened.railIcons, 7, 'every rail item has a rendered icon');

      const canvas = await waitFor("document.querySelectorAll('#knowledgeLayer .kb-canvas').length", { label: 'the map canvas' });
      assert.ok(canvas >= 1, 'the map surface draws its canvas');
    });

    await t.test('the bridge answers with the seeded library', async () => {
      const status = await js(`return await window.flipbook.knowledge.status();`);
      assert.equal(status.ok, true);
      assert.ok(status.counts, 'status carries counts');
      assert.ok(status.counts.documents >= 3, `documents counted (got ${status.counts.documents})`);

      const mapped = await js(`return await window.flipbook.knowledge.map({});`);
      assert.equal(mapped.ok, true, mapped.message || 'map answered');
      const nodes = mapped.graph.nodes;
      const bookIds = nodes.filter((node) => String(node.id).startsWith('book:')).map((node) => node.id);
      assert.ok(bookIds.length >= 3, `every seeded document is a node (got ${bookIds.length})`);
      const subjects = nodes.filter((node) => node.kind === 'subject');
      assert.ok(subjects.some((node) => /robot/i.test(node.label) || node.id === 'subject:robotics'),
        `a subject node is derived from the seeded subject/title (got ${subjects.map((n) => n.id).join(', ')})`);
    });

    await t.test('the timeline paints months, a slider and the hand-off to the map', async () => {
      await js(`document.querySelector('#knowledgeLayer .kb-rail__item[data-surface="timeline"]').click(); return true;`);
      const columns = await waitFor("document.querySelectorAll('#knowledgeMain .kb-chart__col').length", { label: 'timeline chart columns' });
      assert.ok(columns > 1, `the chart has a column per month (got ${columns})`);

      const first = await js(`
        const label = document.querySelector('#knowledgeMain .kb-timeline__month');
        const docs = [...document.querySelectorAll('#knowledgeMain .kb-chart__bar--docs')];
        return {
          label: label ? label.textContent : null,
          titles: [...document.querySelectorAll('#knowledgeMain .kb-chart__col')].map((col) => col.title),
          nonEmptyMonths: docs.filter((bar) => parseFloat(bar.style.height) > 0).length,
          slider: !!document.querySelector('#knowledgeMain input.kb-range[type="range"]'),
          openButton: [...document.querySelectorAll('#knowledgeMain .kb-timeline__actions button')]
            .some((button) => /Open this month in the map/.test(button.textContent)),
          disabled: [...document.querySelectorAll('#knowledgeMain .kb-timeline__actions button')]
            .some((button) => /Open this month in the map/.test(button.textContent) && button.disabled)
        };
      `);
      assert.ok(first.label && first.label !== '—', `the month label names a month (got ${first.label})`);
      assert.ok(first.titles.length >= columns);
      assert.ok(first.nonEmptyMonths >= 1, 'at least one month has dated evidence');
      assert.equal(first.slider, true, 'the month slider exists');
      assert.equal(first.openButton, true, 'the map hand-off button exists');

      const moved = await js(`
        const slider = document.querySelector('#knowledgeMain input.kb-range');
        const label = document.querySelector('#knowledgeMain .kb-timeline__month');
        const before = label.textContent;
        slider.value = '0';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 300));
        return { before, after: label.textContent, value: slider.value };
      `);
      assert.notEqual(moved.after, moved.before, 'moving the slider to the first month changes the label');
      assert.equal(moved.value, '0');
    });

    await t.test('the clusters surface lists a cluster and paints its members', async () => {
      await js(`document.querySelector('#knowledgeLayer .kb-rail__item[data-surface="clusters"]').click(); return true;`);
      const rows = await waitFor("document.querySelectorAll('#knowledgeMain .kb-cluster-row').length", { label: 'cluster rows' });
      assert.ok(rows >= 1, `at least one cluster is listed (got ${rows})`);

      const chose = await js(`
        const buttons = [...document.querySelectorAll('#knowledgeMain .kb-cluster-row__main')];
        const last = buttons[buttons.length - 1];
        if (last) last.click();
        await new Promise((r) => setTimeout(r, 700));
        return {
          clicked: Boolean(last),
          members: document.querySelectorAll('#knowledgeMain .kb-member').length,
          detailTitle: document.querySelector('#knowledgeMain .kb-cluster-detail__title')
            ? document.querySelector('#knowledgeMain .kb-cluster-detail__title').textContent : null,
          renameInput: !!document.querySelector('#knowledgeMain .kb-cluster-detail input.kb-input[aria-label="Cluster name"]'),
          merge: [...document.querySelectorAll('#knowledgeMain button')].some((button) => button.textContent.trim() === 'Merge selected'),
          caveat: document.querySelector('#knowledgeMain .kb-caveat') ? document.querySelector('#knowledgeMain .kb-caveat').textContent : null
        };
      `);
      assert.equal(chose.clicked, true);
      assert.ok(chose.detailTitle, 'the selected cluster has a detail heading');
      assert.ok(chose.members >= 1, `selecting a cluster paints its members (got ${chose.members})`);
      assert.equal(chose.renameInput, true, 'the rename field exists');
      assert.equal(chose.merge, true, 'the Merge selected button exists');
      assert.match(chose.caveat || '', /starting point for looking, not a classification/);
    });

    await t.test('the foundations surface shows the payload caveat and its sections', async () => {
      await js(`document.querySelector('#knowledgeLayer .kb-rail__item[data-surface="gaps"]').click(); return true;`);
      await waitFor("document.querySelectorAll('#knowledgeMain .kb-gap-body .kb-caveat').length", { label: 'the foundations caveat' });
      const gaps = await js(`
        const caveat = document.querySelector('#knowledgeMain .kb-gap-body .kb-caveat');
        return {
          caveat: caveat ? caveat.textContent : null,
          headings: [...document.querySelectorAll('#knowledgeMain .kb-finding-group__title')].map((node) => node.textContent),
          facts: document.querySelectorAll('#knowledgeMain .kb-fact').length
        };
      `);
      assert.ok(gaps.caveat && gaps.caveat.includes('not evidence'),
        `the gap caveat comes from the payload (expected a substring of contracts.GAP_CAVEAT, got ${JSON.stringify(gaps.caveat)})`);
      assert.ok(gaps.caveat.includes(GAP_CAVEAT.slice(0, 40)), 'the caveat is the contract string, not a paraphrase');
      assert.ok(gaps.headings.length >= 1, `at least one section heading is rendered (got ${gaps.headings.length})`);
      assert.ok(gaps.facts >= 3, 'the basis counts are shown');
    });

    await t.test('the profile surface shows its caveat, its reset control and survives a correction', async () => {
      await js(`document.querySelector('#knowledgeLayer .kb-rail__item[data-surface="identity"]').click(); return true;`);
      await waitFor("document.querySelectorAll('#knowledgeMain .kb-identity-body .kb-caveat').length", { label: 'the identity caveat' });
      const profile = await js(`
        return {
          caveat: document.querySelector('#knowledgeMain .kb-identity-body .kb-caveat').textContent,
          reset: [...document.querySelectorAll('#knowledgeMain button')].some((button) => /Reset corrections/.test(button.textContent)),
          subjects: document.querySelectorAll('#knowledgeMain .kb-subject').length
        };
      `);
      assert.match(profile.caveat, /not an assessment of your expertise/);
      assert.equal(profile.caveat, IDENTITY_CAVEAT, 'the profile renders the contract caveat verbatim');
      assert.equal(profile.reset, true, 'the Reset corrections button exists');
      assert.ok(profile.subjects >= 1, `the profile lists the seeded subjects (got ${profile.subjects})`);

      const edited = await js(`
        const result = await window.flipbook.knowledge.identityEdit({ subjectSlug: 'robotics', action: 'pin' });
        return { ok: result.ok, pinned: ((result.identity || {}).overrides || {}).pinned || [], message: result.message || null };
      `);
      assert.equal(edited.ok, true, edited.message || 'identityEdit accepted the correction');
      assert.ok(edited.pinned.some((entry) => entry.subjectSlug === 'robotics'), 'the correction is in the returned profile');

      await js(`window.Knowledge.route('map'); await new Promise((r) => setTimeout(r, 250)); window.Knowledge.route('identity'); return true;`);
      await waitFor("document.querySelectorAll('#knowledgeMain .kb-identity-body .kb-caveat').length", { label: 'the repainted profile' });
      const repainted = await js(`
        return {
          caveat: document.querySelector('#knowledgeMain .kb-identity-body .kb-caveat').textContent,
          subjects: document.querySelectorAll('#knowledgeMain .kb-subject').length,
          corrections: document.querySelector('#knowledgeMain .kb-identity-body').textContent
        };
      `);
      assert.match(repainted.caveat, /not an assessment of your expertise/, 'the repainted profile keeps its caveat');
      assert.ok(repainted.subjects >= 1, 'the repainted profile still has its subjects');
      assert.match(repainted.corrections, /pinned · robotics/, 'the stored correction survives a repaint');
    });

    await t.test('Discover answers without a network and the surface explains a failure', async () => {
      const result = await js(`
        try {
          const answer = await window.flipbook.knowledge.discover({ topic: 'robotics' });
          return { threw: false, answer };
        } catch (err) {
          return { threw: true, message: err && err.message ? err.message : String(err) };
        }
      `);
      assert.equal(result.threw, false, `discover must not throw at the bridge (${result.message || ''})`);
      const answer = result.answer;
      assert.ok(answer && typeof answer === 'object', 'discover returns a payload');
      const shapeOk = answer.ok === true
        ? Array.isArray(answer.sources)
        : (answer.ok === false && Boolean(answer.reason || answer.message) && Boolean(answer.caveat));
      assert.equal(shapeOk, true, `discover returns one of the two documented shapes: ${JSON.stringify({ ok: answer.ok, reason: answer.reason, hasCaveat: Boolean(answer.caveat) })}`);

      // The live handler is replaced for this one assertion so the failure branch
      // the UI is required to explain is exercised with its documented shape.
      // The service itself is untouched and the handler is restored below.
      restoreDiscover = () => {
        ipcMain.removeHandler('knowledge:discover');
        if (!service) return;
        ipcMain.handle('knowledge:discover', async (_event, params) => {
          try {
            const value = await service.discover(params || {});
            return value && typeof value === 'object' ? value : { ok: true, value };
          } catch (err) {
            return { ok: false, error: err && err.message ? err.message : 'The knowledge request failed.' };
          }
        });
      };
      ipcMain.removeHandler('knowledge:discover');
      ipcMain.handle('knowledge:discover', async () => ({
        ok: false,
        reason: 'sources-unavailable',
        message: 'The research sources could not be reached. Nothing is being recommended rather than guessing.',
        items: [],
        sources: [],
        caveat: RECOMMENDATION_CAVEAT
      }));

      await js(`document.querySelector('#knowledgeLayer .kb-rail__item[data-surface="discover"]').click(); return true;`);
      await waitFor("document.querySelectorAll('#knowledgeMain .kb-inline-form input.kb-input').length", { label: 'the discover form' });
      const explained = await js(`
        const input = document.querySelector('#knowledgeMain .kb-inline-form input.kb-input');
        input.value = 'robotics';
        const button = [...document.querySelectorAll('#knowledgeMain .kb-inline-form button')]
          .find((candidate) => /Search/.test(candidate.textContent));
        button.click();
        await new Promise((r) => setTimeout(r, 600));
        const body = document.querySelector('#knowledgeMain .kb-discover-body');
        return {
          title: body.querySelector('.kb-empty__title') ? body.querySelector('.kb-empty__title').textContent : null,
          detail: body.querySelector('.kb-empty__detail') ? body.querySelector('.kb-empty__detail').textContent : null,
          caveat: body.querySelector('.kb-caveat') ? body.querySelector('.kb-caveat').textContent : null,
          recommendations: body.querySelectorAll('.kb-rec').length
        };
      `);
      assert.ok(explained.title || explained.recommendations, 'the surface renders an explanation');
      assert.match(explained.detail || explained.title || '', /could not be reached|nothing is being recommended/i);
      assert.ok(explained.caveat, 'the failure keeps the recommendation caveat');
      assert.match(explained.caveat, /not by a scientific measure of importance/);
      assert.equal(explained.recommendations, 0);
    });

    await t.test('Escape closes the layer and removes the body class', async () => {
      const closed = await js(`
        const layer = document.getElementById('knowledgeLayer');
        layer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise((r) => setTimeout(r, 200));
        return {
          hidden: layer.hidden,
          bodyOpen: document.body.classList.contains('kb-open'),
          openState: window.Knowledge.state.open
        };
      `);
      assert.equal(closed.hidden, true, 'the layer is hidden');
      assert.equal(closed.bodyOpen, false, 'the body class is removed');
      assert.equal(closed.openState, false);
    });

    await t.test('the renderer logged no errors across the session', () => {
      if (restoreDiscover) restoreDiscover();
      // Warnings are collected and shown with any failure, but only error-level
      // messages fail the suite: Electron emits environment-dependent warnings
      // (security policy, GPU) that say nothing about this feature.
      assert.deepEqual(errors, [], `renderer console was not clean:\n${errors.join('\n')}\nwarnings: ${warnings.join(' | ')}`);
    });

    BrowserWindow.getAllWindows().forEach((window) => window.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
