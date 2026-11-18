// tools/annas-check.js
// End-to-end check of the Anna's Archive section against the real renderer, the
// real preload bridge and the real IPC layer. No network: the search payload is
// injected into the section's own state, which is what a search would have
// produced, and everything else (navigation, escaping, covers, progress, saved
// and download lists, settings) runs for real.
//
// Run: npx electron tools/annas-check.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.setName('flipbook-annas-check');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-annas-check-'));
app.setPath('userData', sandbox);

const { registerIpc } = require('../main/ipc');

const OUT = path.join(__dirname, '..', 'shots', 'annas');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const HASH_A = 'a'.repeat(32);
const HASH_B = 'b'.repeat(32);

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
}

/** A 1x1 PNG, base64. What a validated cover looks like by the time it reaches the DOM. */
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const HOSTILE = '<img src=x onerror="window.__xss = 1">We Have Never Been Modern';

const PAYLOAD = {
  kind: 'search',
  query: 'latour',
  page: 1,
  limit: 20,
  count: 2,
  filtered: 2,
  total: 1234,
  hasMore: true,
  cached: false,
  mirror: 'annas-archive.gd',
  results: [
    {
      md5: HASH_A,
      title: HOSTILE,
      author: 'Bruno Latour',
      format: 'pdf',
      sizeBytes: 12_900_000,
      sizeLabel: '12.4 MB',
      year: 1993,
      language: 'en',
      downloads: 1234,
      availability: 'readable',
      saved: false,
      inLibrary: false,
      downloadsEnabled: true,
      coverUrl: 'https://annas-archive.gd/covers/a.jpg'
    },
    {
      md5: HASH_B,
      title: 'Laboratory Life',
      author: 'Bruno Latour & Steve Woolgar',
      format: 'epub',
      sizeBytes: 2_100_000,
      sizeLabel: '2.1 MB',
      year: 1986,
      language: 'en',
      downloads: 88,
      availability: 'download-only',
      saved: true,
      savedKind: 'reference',
      inLibrary: false,
      downloadsEnabled: true,
      coverUrl: null
    }
  ]
};

async function run() {
  const ctx = registerIpc({ quiet: true });
  const { store } = ctx;

  const win = new BrowserWindow({
    width: 1440,
    height: 940,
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
  await wait(1500);

  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, name), img.toPNG());
  };

  // ---- 1. the section exists in the sidebar ----
  const nav = await js(`(() => {
    const group = document.getElementById('annasGroup');
    return {
      present: !!group,
      label: group ? (group.querySelector('.navgroup__label') || {}).textContent : null,
      items: group ? Array.from(group.querySelectorAll('[data-research]')).map((el) => ({
        surface: el.dataset.research,
        label: (el.querySelector('.navitem__label') || {}).textContent
      })) : []
    };
  })()`);
  check('the sidebar carries an Anna’s Archive group', nav.present === true);
  check('it has four surfaces', nav.items.length === 4, JSON.stringify(nav.items.map((i) => i.surface)));
  check(
    'each surface is named for what it holds',
    nav.items.map((i) => i.label).join('|') === 'Search Books|Saved Books|Acquisitions|Archive Settings',
    nav.items.map((i) => i.label).join('|')
  );
  check('the surfaces are the ones the module owns', nav.items.map((i) => i.surface).join(',') === 'annas,annas-saved,annas-downloads,annas-settings');

  // ---- 2. opening the search surface ----
  await js(`document.querySelector('#annasGroup [data-research="annas"]').click()`);
  await wait(900);
  const search = await js(`(() => {
    const head = document.querySelector('#content .research-head__title');
    return {
      title: head ? head.textContent : null,
      hasForm: !!document.querySelector('.an-searchbar input[type="search"]'),
      hasFilters: !!document.querySelector('.an-filters'),
      hasAttribution: !!document.querySelector('.research-attribution'),
      emptyTitle: (document.querySelector('.an-empty__title') || {}).textContent || null
    };
  })()`);
  check('the search surface renders its own view', !!search.title, String(search.title));
  check('it titles itself', /anna/i.test(search.title || ''), String(search.title));
  check('it offers a search field', search.hasForm === true);
  check('it offers filters', search.hasFilters === true);
  check('it states where results come from', search.hasAttribution === true);
  check('an empty search explains itself', /search/i.test(search.emptyTitle || ''), search.emptyTitle);
  await shot('01-search-empty.png');

  // ---- 3. results, with a hostile title and a validated cover ----
  await js(`(() => {
    const state = window.Annas.state;
    state.data = ${JSON.stringify(PAYLOAD)};
    state.covers = new Map([[${JSON.stringify(HASH_A)}, ${JSON.stringify(PNG)}]]);
    state.progress = new Map([[${JSON.stringify(HASH_A)}, { phase: 'download', received: 5242880, total: 12900000, percent: 40, message: null }]]);
    window.Annas.paint();
    return true;
  })()`);
  await wait(400);

  const results = await js(`(() => {
    const cards = Array.from(document.querySelectorAll('.an-card'));
    const imgs = Array.from(document.querySelectorAll('.an-card img'));
    return {
      cards: cards.length,
      titles: cards.map((c) => (c.querySelector('.an-card__title') || {}).textContent),
      authors: cards.map((c) => (c.querySelector('.an-card__author') || {}).textContent),
      meta: (document.querySelector('.an-results__meta') || {}).textContent || '',
      imgSrcs: imgs.map((i) => i.src.slice(0, 22)),
      remoteImgs: imgs.filter((i) => !i.src.startsWith('data:')).length,
      injected: Array.from(document.querySelectorAll('.an-card *')).some((el) => el.tagName === 'IMG' && el.getAttribute('src') === 'x'),
      xss: !!window.__xss,
      progressWidth: (document.querySelector('.an-progress__fill') || {}).style ? document.querySelector('.an-progress__fill').style.width : null,
      progressText: (document.querySelector('.an-progress__label') || {}).textContent || null,
      nextDisabled: (Array.from(document.querySelectorAll('.an-pager button')).pop() || {}).disabled
    };
  })()`);
  check('both records render as cards', results.cards === 2, String(results.cards));
  check('the title is shown as text, markup and all', results.titles[0] === HOSTILE, results.titles[0]);
  check('a hostile title creates no elements', results.injected === false && results.xss === false);
  check('a validated cover renders as a data URL', results.imgSrcs.length === 1 && results.imgSrcs[0].startsWith('data:image/'), results.imgSrcs.join(','));
  check('no cover is fetched from a remote host', results.remoteImgs === 0);
  check('the meta line reports the page, the mirror total and the filters', /2 of 2 results on page 1/.test(results.meta) && /1234 matches/.test(results.meta), results.meta);
  check('progress is drawn from real byte counts', results.progressWidth === '40%', String(results.progressWidth));
  check('progress says which bytes arrived', /5\.0 MB|4\.9 MiB|5 MB/.test(String(results.progressText)), String(results.progressText));
  check('the next page is offered when the mirror has more', results.nextDisabled === false);
  await shot('02-results.png');

  // ---- 3b. the record page offers the fast-download selection ----
  const choice = await js(`(async () => {
    const detail = {
      md5: ${JSON.stringify(HASH_A)},
      title: 'We Have Never Been Modern',
      authors: ['Bruno Latour'],
      parsed: true,
      format: 'pdf',
      sizeBytes: 12900000,
      availability: 'readable',
      fastDownload: {
        available: true,
        servers: [{ domainIndex: 0, label: 'Fast Partner Server #1' }, { domainIndex: 1, label: 'Fast Partner Server #2' }],
        paths: [{ pathIndex: 0, label: 'Libgen.rs Non-Fiction' }, { pathIndex: 1, label: 'Z-Library' }]
      }
    };
    const state = window.Annas.state;
    state.detail = detail;
    state.detailChoice = { pathIndex: null, domainIndex: null };
    window.Store.openResearch('annas-book', { id: detail.md5 });
    window.Annas.paint();
    await new Promise((r) => setTimeout(r, 200));
    const server = document.getElementById('annas-choice-domainIndex');
    const collection = document.getElementById('annas-choice-pathIndex');
    const before = {
      hasServer: !!server,
      hasCollection: !!collection,
      serverOptions: server ? Array.from(server.options).map((o) => o.value) : [],
      collectionOptions: collection ? Array.from(collection.options).map((o) => o.value) : [],
      serverLabels: server ? Array.from(server.options).map((o) => o.textContent) : []
    };
    if (server && collection) {
      server.value = '1';
      server.dispatchEvent(new Event('change'));
      collection.value = '0';
      collection.dispatchEvent(new Event('change'));
    }
    const after = { ...state.detailChoice };
    state.detail = { ...detail, fastDownload: { available: true, servers: [{ domainIndex: 0, label: 'Only' }], paths: [{ pathIndex: 0, label: 'Only' }] } };
    state.detailChoice = { pathIndex: null, domainIndex: null };
    window.Annas.paint();
    const single = document.querySelectorAll('.an-detail__select').length;
    state.detail = detail;
    window.Annas.paint();
    return { before, after, single };
  })()`);
  check('the record page offers a server and a collection', choice.before.hasServer && choice.before.hasCollection);
  check('both servers are offered, with a mirror default', choice.before.serverOptions.join(',') === ',0,1', choice.before.serverOptions.join(','));
  check('the server is named, not numbered', /Fast Partner Server #1/.test(choice.before.serverLabels.join(' ')), choice.before.serverLabels.join(' '));
  check('both collections are offered, with a mirror default', choice.before.collectionOptions.join(',') === ',0,1', choice.before.collectionOptions.join(','));
  check('a choice becomes the contract indexes', choice.after.domainIndex === 1 && choice.after.pathIndex === 0, JSON.stringify(choice.after));
  check('one server and one collection draw no control at all', choice.single === 0, String(choice.single));
  await shot('03-record.png');

  // ---- 4. the other surfaces ----
  for (const [surface, marker, name] of [
    ['annas-saved', /saved|reference/i, 'Saved Books'],
    ['annas-downloads', /download|acquisition/i, 'Acquisitions'],
    ['annas-settings', /account|mirror|key/i, 'Archive Settings']
  ]) {
    await js(`document.querySelector('#annasGroup [data-research="${surface}"]').click()`);
    await wait(800);
    const state = await js(`(() => {
      const c = document.getElementById('content');
      const head = c ? c.querySelector('.research-head__title') : null;
      return { title: head ? head.textContent : null, text: (c ? c.innerText : '').slice(0, 400) };
    })()`);
    check(`${name} renders`, !!state.title, String(state.title));
    check(`${name} has content`, marker.test(state.text), state.text.replace(/\s+/g, ' ').slice(0, 90));
    await shot(`03-${surface}.png`);
  }

  // ---- 5. the settings surface never shows a credential ----
  const settingsView = await js(`(() => ({
    keyInputs: Array.from(document.querySelectorAll('input[type="password"], input[data-secret]')).map((i) => i.value),
    text: document.getElementById('content').innerText,
    libraryPath: (document.querySelector('.an-path') || {}).textContent || '',
    mirrorOptions: Array.from(document.querySelectorAll('.an-settingrow'))
      .filter((row) => /mirror/i.test(row.textContent))
      .flatMap((row) => Array.from(row.querySelectorAll('option')).map((o) => o.value))
  }))()`);
  check('no field is pre-filled with a secret', settingsView.keyInputs.every((v) => !v));
  check('the key is described as absent, not as a value', /not saved|not set|no key|paste your account secret/i.test(settingsView.text));
  check(
    'the library folder is an absolute path outside the app',
    path.isAbsolute(settingsView.libraryPath) && !settingsView.libraryPath.includes('app.asar'),
    settingsView.libraryPath
  );
  check('only vetted mirrors are offered', settingsView.mirrorOptions.join(',') === 'gd,gs,se', settingsView.mirrorOptions.join(','));

  // ---- 6. activating a surface it does not own falls back inside the section ----
  const guarded = await js(`(async () => {
    // Park the section on Saved Books, then ask for a surface that belongs to
    // someone else: it must stay here rather than paint an empty research view.
    await window.Annas.open('annas-saved');
    await window.Annas.activate('library');
    const head = document.querySelector('#content .research-head__title');
    return { title: head ? head.textContent : null, surfaces: window.Annas.surfaces.length };
  })()`);
  check('the module owns exactly five surfaces', guarded.surfaces === 5, String(guarded.surfaces));
  check('an unknown surface falls back inside the section', /saved/i.test(guarded.title || ''), String(guarded.title));

  // ---- 7. nothing was registered in the library by browsing ----
  check('browsing registers nothing in the library', store.listBooks({}).length === 0);
  check('the database holds no credential', !JSON.stringify(store.getState('annas') || {}).includes('secret'));

  await wait(300);
  if (errors.length) {
    console.log(`\n${errors.length} renderer error(s):`);
    for (const e of errors) console.log('  ' + e);
  }
  check('the renderer logged no errors', errors.length === 0);

  console.log(`\n${failures === 0 ? 'OK' : 'FAILED'} — ${failures} failure(s)`);
  console.log(`screenshots: ${OUT}`);
  win.destroy();
  app.exit(failures === 0 ? 0 : 1);
}

app.whenReady().then(run).catch((err) => {
  console.error(err);
  app.exit(1);
});
