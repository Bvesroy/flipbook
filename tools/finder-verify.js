// End-to-end check for the PDF Finder, driven through the real renderer and the
// real IPC layer.
//
// Run: npx electron tools/finder-verify.js
//
// It is deliberately not part of `npm test`: it talks to live publishers, so it
// is a manual verification of the whole chain (renderer → preload → IPC →
// pipeline → download → library → grid) rather than a repeatable unit test.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.setName('flipbook');
app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

const { registerIpc } = require('../main/ipc');

const OUT = path.join(__dirname, '..', 'shots', 'finder');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Two real, unambiguous open-access works, and one with no identifiers at all.
const FIXTURES = [
  { title: 'Deep Residual Learning for Image Recognition', url: 'https://arxiv.org/abs/1512.03385' },
  { title: 'Attention Is All You Need', url: 'https://arxiv.org/abs/1706.03762' },
  { title: 'A Book With No Identifiers At All Whatsoever' }
];

async function run() {
  const { store } = registerIpc({ quiet: true });

  const ids = FIXTURES.map((fixture) => store.addBook({ title: fixture.title, path: fixture.url || `/tmp/${Math.random().toString(36).slice(2)}.pdf` }));

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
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
  await wait(1400);

  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
  };

  const bridge = await js('return typeof window.flipbook.finder');
  console.log('preload bridge:', bridge);

  const described = await js('return await window.flipbook.finder.describeSettings()');
  console.log('describeSettings ok:', described && described.ok, 'sources:', described && described.providers && described.providers.length, 'downloadDir:', described && described.settings && described.settings.downloadDir);

  // Open the finder through the sidebar, exactly as a reader would.
  await js(`document.querySelector('[data-view="finder"]').click(); return true;`);
  await wait(1600);
  await shot('01-finder-open');

  const listed = await js(`return window.FinderView.state.books.length`);
  console.log('books listed:', listed);

  // Select the two resolvable books and start a real batch.
  await js(`
    const ids = ${JSON.stringify(ids.slice(0, 2))};
    for (const id of ids) window.FinderView.state.selected.add(id);
    window.FinderView.paint();
    return true;
  `);
  await wait(400);
  await shot('02-selection');

  const batch = await js(`return await window.flipbook.finder.startBatch(${JSON.stringify(ids)}, { mode: 'fast' })`);
  console.log('batch:', batch && batch.state, JSON.stringify(batch && batch.totals));

  await js(`window.FinderView.state.batch = ${JSON.stringify(batch)}; window.FinderView.paint(); return true;`);
  await wait(600);
  await shot('03-batch-results');

  for (const item of (batch && batch.items) || []) {
    console.log(`  ${item.state.padEnd(8)} ${String(item.bookId).padEnd(3)} ${(item.provider || '-').padEnd(12)} ${String(item.bytes || 0).padStart(8)} ${item.reason || ''} ${item.title.slice(0, 44)}`);
  }

  // Provenance is recorded against the row that now *owns* the file. That is
  // not always the row the batch started from: an identical PDF already in the
  // library is reused (same bytes, one book), so the item reports its
  // `libraryBookId` for exactly this reason.
  for (const item of (batch && batch.items) || []) {
    if (item.state !== 'ok') continue;
    const owner = item.libraryBookId || item.bookId;
    const provenance = await js(`return await window.flipbook.finder.provenance(${owner})`);
    const rows = (provenance && provenance.rows) || [];
    const latest = rows[0] || {};
    console.log(`  provenance for book ${owner}: ${rows.length} row(s) · ${latest.provider || '-'} · ${latest.bytes || 0} bytes · ${String(latest.sha256 || '').slice(0, 12)}`);
  }

  const history = await js('return await window.flipbook.finder.history()');
  console.log('history batches:', history && history.history ? history.history.length : 0);

  // The new books must now be readable in the library itself.
  await js(`window.Store.navigate('all'); await window.Library.refresh(); return true;`);
  await wait(900);
  await shot('04-library-after');

  console.log('renderer errors:', errors.length);
  for (const id of ids) store.removeBook(id);
  await wait(200);
  app.quit();
}

app.whenReady().then(run).catch((err) => {
  console.error('finder verification failed:', err);
  app.exit(1);
});
