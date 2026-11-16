// tools/folder-check.js
// End-to-end check of the folder system against the real renderer and the real
// IPC layer. Creates a known folder on disk, registers it the way a user does,
// then walks the UI: open, descend, go back, jump with a breadcrumb, hit an
// empty folder and a deleted one.
//
// Run: npx electron tools/folder-check.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.setName('flipbook-foldercheck');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-check-'));
app.setPath('userData', sandbox);

const { registerIpc } = require('../main/ipc');

const OUT = path.join(__dirname, '..', 'shots', 'folder');
fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
}

function makeLibrary() {
  const root = path.join(sandbox, 'Reading Room');
  fs.mkdirSync(path.join(root, 'Chapters', 'Part Two'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Scans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Nothing Here'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Field Notes.pdf'), 'x');
  fs.writeFileSync(path.join(root, 'Cover.txt'), 'x');
  fs.writeFileSync(path.join(root, 'Chapters', 'Chapter One.pdf'), 'x');
  fs.writeFileSync(path.join(root, 'Chapters', 'Part Two', 'Deep Notes.pdf'), 'x');
  return root;
}

async function run() {
  const ctx = registerIpc({ quiet: true });
  const { store } = ctx;
  const root = makeLibrary();

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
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
  await wait(1200);

  const js = (code) => win.webContents.executeJavaScript(code, true);

  // ---- 1. register a folder exactly as the sidebar button does ----
  const added = await js(`(async () => {
    const res = await window.flipbook.folders.addLink(${JSON.stringify(root)});
    await window.Library.refresh();
    return res;
  })()`);
  check('folder link registers a folder entry', !!added && !!added.folder, added && added.folder && added.folder.name);
  check('folder is reported as readable on add', added.state === 'ok', added.state);
  check('folder is not added as a book', store.listBooks({}).length === 0);

  await wait(400);
  await win.webContents.capturePage().then((img) =>
    fs.writeFileSync(path.join(OUT, '01-sidebar-folder.png'), img.toPNG())
  );

  // ---- 2. it appears in the sidebar ----
  const sidebarNames = await js(
    `Array.from(document.querySelectorAll('#folderList .navitem__label')).map(e => e.textContent)`
  );
  check('folder appears in the sidebar', sidebarNames.includes('Reading Room'), JSON.stringify(sidebarNames));

  // ---- 3. clicking it opens real contents ----
  await js(`document.querySelector('#folderList .navitem').click()`);
  await wait(700);

  const view = await js(`(() => {
    const v = document.querySelector('.view--folder');
    return {
      present: !!v,
      title: document.getElementById('viewTitle').textContent,
      subtitle: document.getElementById('viewSubtitle').textContent,
      folders: Array.from(document.querySelectorAll('.foldercard__title')).map(e => e.textContent),
      files: Array.from(document.querySelectorAll('.filecard__title')).map(e => e.textContent),
      crumbs: Array.from(document.querySelectorAll('.crumb')).map(e => e.textContent)
    };
  })()`);

  check('folder renders its own view', view.present === true);
  check('folder title is the folder name', view.title === 'Reading Room', view.title);
  check('subfolders are listed', view.folders.slice().sort().join(',') === 'Chapters,Nothing Here,Scans', view.folders.join(','));
  check('files are listed with their real names', view.files.includes('Field Notes.pdf'), view.files.join(','));
  check('no breadcrumb noise at the root', view.crumbs.length === 0, JSON.stringify(view.crumbs));

  await win.webContents.capturePage().then((img) =>
    fs.writeFileSync(path.join(OUT, '02-folder-open.png'), img.toPNG())
  );

  // ---- 4. nested navigation ----
  await js(`Array.from(document.querySelectorAll('.foldercard')).find(c => c.textContent.includes('Chapters')).click()`);
  await wait(700);
  const nested = await js(`(() => ({
    title: document.getElementById('viewTitle').textContent,
    files: Array.from(document.querySelectorAll('.filecard__title')).map(e => e.textContent),
    folders: Array.from(document.querySelectorAll('.foldercard__title')).map(e => e.textContent),
    crumbs: Array.from(document.querySelectorAll('.crumb')).map(e => e.textContent),
    backDisabled: document.getElementById('navBack').disabled
  }))()`);
  check('entering a subfolder shows its contents', nested.files.includes('Chapter One.pdf'), nested.files.join(','));
  check('subfolder contains deeper folder', nested.folders.includes('Part Two'), nested.folders.join(','));
  check('breadcrumb grows to the nested path', nested.crumbs.join(' / ') === 'Reading Room / Chapters', nested.crumbs.join(' / '));
  check('back button is enabled after descending', nested.backDisabled === false);

  // ---- 4b. deep practical nesting (level 3) ----
  await js(`Array.from(document.querySelectorAll('.foldercard')).find(c => c.textContent.includes('Part Two')).click()`);
  await wait(700);
  const deepNested = await js(`(() => ({
    title: document.getElementById('viewTitle').textContent,
    files: Array.from(document.querySelectorAll('.filecard__title')).map(e => e.textContent),
    crumbs: Array.from(document.querySelectorAll('.crumb')).map(e => e.textContent)
  }))()`);
  check('entering 3-level deep subfolder shows contents', deepNested.files.includes('Deep Notes.pdf'), deepNested.files.join(','));
  check('breadcrumb shows full path through all levels', deepNested.crumbs.join(' / ') === 'Reading Room / Chapters / Part Two', deepNested.crumbs.join(' / '));

  await win.webContents.capturePage().then((img) =>
    fs.writeFileSync(path.join(OUT, '03-nested.png'), img.toPNG())
  );

  // ---- 5. back navigation ----
  // First back returns from 'Part Two' to 'Chapters'
  await js(`document.getElementById('navBack').click()`);
  await wait(600);
  const backOne = await js(`document.getElementById('viewTitle').textContent`);
  check('back returns from deep level to parent folder', backOne === 'Chapters', backOne);

  // Second back returns from 'Chapters' to 'Reading Room'
  await js(`document.getElementById('navBack').click()`);
  await wait(600);
  const back = await js(`(() => ({
    title: document.getElementById('viewTitle').textContent,
    folders: Array.from(document.querySelectorAll('.foldercard__title')).map(e => e.textContent)
  }))()`);
  check('back returns to the root folder', back.title === 'Reading Room', back.title);
  check('back restores the root contents', back.folders.includes('Chapters'));

  // ---- 6. breadcrumb jump ----
  await js(`Array.from(document.querySelectorAll('.foldercard')).find(c => c.textContent.includes('Chapters')).click()`);
  await wait(600);
  await js(`Array.from(document.querySelectorAll('.foldercard')).find(c => c.textContent.includes('Part Two')).click()`);
  await wait(600);
  // Jump via middle breadcrumb to 'Chapters'
  await js(`Array.from(document.querySelectorAll('button.crumb')).find(b => b.textContent === 'Chapters').click()`);
  await wait(600);
  const jumpedMid = await js(`document.getElementById('viewTitle').textContent`);
  check('breadcrumb click jumps to intermediate ancestor folder', jumpedMid === 'Chapters', jumpedMid);

  // Jump to root breadcrumb 'Reading Room'
  await js(`document.querySelectorAll('button.crumb')[0].click()`);
  await wait(500);
  const jumped = await js(`document.getElementById('viewTitle').textContent`);
  check('breadcrumb click jumps to root folder', jumped === 'Reading Room', jumped);

  // ---- 7. empty folder ----
  await js(`Array.from(document.querySelectorAll('.foldercard')).find(c => c.textContent.includes('Nothing Here')).click()`);
  await wait(600);
  const empty = await js(`(() => ({
    title: document.querySelector('.empty__title') ? document.querySelector('.empty__title').textContent : null,
    state: !!document.querySelector('.folderstate')
  }))()`);
  check('empty folder says it is empty', empty.title === 'This folder is empty', String(empty.title));
  check('empty folder is not shown as an error', empty.state === false);
  await win.webContents.capturePage().then((img) =>
    fs.writeFileSync(path.join(OUT, '04-empty.png'), img.toPNG())
  );

  // ---- 8. list layout ----
  await js(`document.getElementById('navBack').click()`);
  await wait(400);
  await js(`window.Store.setLayout('list'); window.Library.render();`);
  await wait(400);
  const listRows = await js(`Array.from(document.querySelectorAll('.filerow__name')).map(e => e.textContent)`);
  check('list layout lists folders and files', listRows.includes('Chapters') && listRows.includes('Field Notes.pdf'), listRows.join(','));
  await win.webContents.capturePage().then((img) =>
    fs.writeFileSync(path.join(OUT, '05-list.png'), img.toPNG())
  );
  await js(`window.Store.setLayout('grid'); window.Library.render();`);

  // ---- 9. deleted folder ----
  const folderRow = store.listRootFolders()[0];
  fs.rmSync(root, { recursive: true, force: true });
  await js(`(async () => {
    const l = await window.flipbook.folders.resolve(${folderRow.id});
    window.Store.enterFolder(l);
    window.Library.render();
  })()`);
  await wait(500);
  const missing = await js(`(() => ({
    title: document.querySelector('.folderstate__title') ? document.querySelector('.folderstate__title').textContent : null,
    body: document.querySelector('.folderstate__body') ? document.querySelector('.folderstate__body').textContent : null,
    actions: Array.from(document.querySelectorAll('.folderstate__actions .btn')).map(b => b.textContent),
    bogusFiles: document.querySelectorAll('.filecard').length
  }))()`);
  check('deleted folder is reported, not emptied', /gone|moved/i.test(String(missing.title)), String(missing.title));
  check('deleted folder invents no contents', missing.bogusFiles === 0);
  check('deleted folder offers a way out', missing.actions.length > 0, missing.actions.join(','));
  await win.webContents.capturePage().then((img) =>
    fs.writeFileSync(path.join(OUT, '06-missing.png'), img.toPNG())
  );

  // ---- 10. renderer stayed clean ----
  check('no renderer errors were logged', errors.length === 0, errors.join(' | '));

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
  console.log('screenshots:', OUT);
  app.exit(failures === 0 ? 0 : 1);
}

app.whenReady().then(() =>
  run().catch((err) => {
    console.error('HARNESS ERROR', err);
    app.exit(2);
  })
);
