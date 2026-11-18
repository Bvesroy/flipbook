// tools/arxiv-popular-check.js
// Live check of "Popular this quarter": the surface used to come back empty for
// whole subjects because `cat:astro-ph` (an archive) is not a query arXiv
// answers. This walks the real bridge and the real IPC layer, calls the mirror
// once per subject, and prints what came back.
//
// Run: npx electron tools/arxiv-popular-check.js
// It contacts export.arxiv.org, so run it deliberately, not in CI.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.setName('flipbook-arxiv-popular-check');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-arxiv-popular-'));
app.setPath('userData', sandbox);

const { registerIpc } = require('../main/ipc');

const OUT = path.join(__dirname, '..', 'shots', 'arxiv');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
}

// The subjects that used to answer with nothing. astro-ph and econ are archives
// of six and three categories; gr-qc is a single category and always worked.
const SUBJECTS = ['astro-ph', 'econ', 'q-fin', 'stat', 'gr-qc'];

async function run() {
  registerIpc({ quiet: true });

  const win = new BrowserWindow({
    width: 1400,
    height: 920,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) {
      errors.push(msg);
      console.log('[renderer error]', msg);
    }
  });

  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.showInactive();
  await wait(1500);

  const js = (code) => win.webContents.executeJavaScript(code, true);

  check('the bridge exposes the popular call', (await js(`typeof window.flipbook.research.popular`)) === 'function');

  let astroPayload = null;
  for (const subject of SUBJECTS) {
    const result = await js(`window.flipbook.research.popular({ subject: ${JSON.stringify(subject)}, days: 120, maxResults: 5 })`);
    if (subject === SUBJECTS[0]) astroPayload = result;
    const entries = (result && Array.isArray(result.entries)) ? result.entries : [];
    check(
      `${subject} returns entries`,
      !!(result && result.ok && entries.length > 0),
      result && result.ok ? `${entries.length} of ${result.total} results, ${result.categories} categories` : (result && result.error) || 'no answer'
    );
    check(`${subject} covers at least one category`, !!result && result.categories >= 1, String(result && result.categories));
    if (subject !== SUBJECTS[0]) await wait(3200); // arXiv asks for 3s between calls
  }

  // Open the surface the way a reader does (sidebar click → store → app refresh),
  // then paint it with the astro-ph payload captured above so the shot shows the
  // subject that used to be empty.
  await js(`document.querySelector('[data-research="popular"]').click()`);
  await wait(2500);
  const view = await js(`(() => {
    const state = window.Research.state;
    state.filters.category = 'astro-ph';
    state.loading = false;
    state.error = null;
    state.data = ${JSON.stringify(astroPayload)};
    window.Research.paint('popular');
    const count = document.querySelector('.research-count');
    return {
      entries: ${JSON.stringify(astroPayload)}.entries.length,
      count: count ? count.textContent : null,
      empty: !!document.querySelector('.research-empty'),
      cards: document.querySelectorAll('.research-list .rcard').length,
      subject: (document.querySelector('.research-filters select') || {}).value || null
    };
  })()`);
  check('the popular surface paints the records', view.cards > 0, String(view.cards));
  check('the count line states the category coverage', /categor/i.test(view.count || ''), String(view.count));
  check('no empty state is shown', view.empty === false);
  check('the subject picker shows the chosen subject', view.subject === 'astro-ph', String(view.subject));

  // Capture while the Popular surface is the one on screen.
  await wait(400);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, 'popular-astrophysics.png'), img.toPNG());

  // And the search surface answers for an archive subject, which is the path the
  // synthesis filter takes when a reader picks "Physics — Astrophysics".
  const searchView = await js(`(async () => {
    const state = window.Research.state;
    state.query = '';
    state.filters.category = 'astro-ph';
    state.data = null;
    await window.Research.open('search');
    const data = window.Research.state.data || {};
    return { entries: (data.entries || []).length, total: data.total || 0, error: window.Research.state.error || null };
  })()`);
  check('searching an archive subject returns entries', searchView.entries > 0, `${searchView.entries} of ${searchView.total}${searchView.error ? ' — ' + searchView.error : ''}`);



  check('the renderer logged no errors', errors.length === 0, errors.join(' | '));

  console.log(`\n${failures === 0 ? 'OK' : 'FAILED'} — ${failures} failure(s)`);
  console.log(`screenshot: ${path.join(OUT, 'popular-astrophysics.png')}`);
  win.destroy();
  app.exit(failures === 0 ? 0 : 1);
}

app.whenReady().then(run).catch((err) => {
  console.error(err);
  app.exit(1);
});
