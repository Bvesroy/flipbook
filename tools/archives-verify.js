// Boot the real application against a throwaway library, import a few documents,
// let AI organization file them, then open Archives and capture what it renders.
//
//   FLIPBOOK_USER_DATA=/tmp/fb-archives-e2e \
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox --disable-gpu tools/archives-verify.js build/archives-verify.png
//
// The library is thrown away, so nothing here touches the reader's own books.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Seeding has to happen in a child process before Electron is ready: the app
// registers its URL scheme at require time.
const { spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-archives-userdata-'));
const seeded = spawnSync(process.execPath, [path.join(__dirname, 'seed-archives-library.js'), userDataDir], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8'
});
if (seeded.status !== 0) {
  process.stdout.write(`seeding failed: ${seeded.stderr || seeded.stdout}\n`);
  process.exit(1);
}
process.stdout.write(seeded.stdout);
process.env.FLIPBOOK_USER_DATA = userDataDir;

const { app, BrowserWindow } = require('electron');

app.setName('flipbook');
process.chdir(ROOT);

const argPath = process.argv.slice(1).find((a) => !a.startsWith('-') && /\.png$/i.test(a));
const outFile = path.resolve(argPath || path.join(__dirname, '..', 'build', 'archives-verify.png'));
const errors = [];

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  win.webContents.on('did-fail-load', (_ev, code, desc) => errors.push('load failed: ' + desc));
});

require(path.join(__dirname, '..', 'main.js'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));


// Drive the real AI Organize modal with the built-in analyzer and apply the
// result, so the renderer path (agent card, review provenance, apply with run
// metadata) is proven too, not just the main-process path.
const MODAL_FLOW = `(async () => {
  const log = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const byText = (sel, text) => [...document.querySelectorAll(sel)]
    .find((el) => (el.textContent || '').includes(text));

  window.AIOrganizeModal.open({ scope: 'all' });
  const waitFor = async (fn, budget) => {
    for (let i = 0; i < budget; i++) {
      const v = fn();
      if (v) return v;
      await sleep(250);
    }
    return null;
  };
  await waitFor(() => document.querySelectorAll('.ai-agent-card').length, 60);

  const cards = [...document.querySelectorAll('.ai-agent-card')];
  log.push('cards:' + cards.length);
  const builtinCard = cards.find((c) => (c.textContent || '').includes('Built-in'));
  log.push('builtinCard:' + Boolean(builtinCard));
  if (!builtinCard) return JSON.stringify({ ok: false, log });
  builtinCard.click();
  await waitFor(() => document.querySelector('#aiAllowFallback'), 40);

  const pathRow = document.querySelector('#aiAgentPathInput');
  log.push('pathInputHidden:' + (pathRow ? Boolean(pathRow.closest('.ai-config-row').hidden) : 'missing'));
  const fallback = document.querySelector('#aiAllowFallback');
  log.push('fallbackChecked:' + Boolean(fallback && fallback.checked));

  const start = await waitFor(() => byText('button', 'Start AI Organize'), 40);
  log.push('startBtn:' + Boolean(start));
  if (!start) return JSON.stringify({ ok: false, log });
  start.click();

  let summary = null;
  for (let i = 0; i < 60 && !summary; i++) {
    await sleep(500);
    summary = document.querySelector('.ai-review__summary');
  }
  log.push('reviewSummary:' + (summary ? summary.textContent.trim().slice(0, 80) : 'none'));
  const prov = document.querySelector('.ai-modal__provenance, .ai-review__prov');
  log.push('provenance:' + (prov ? prov.textContent.trim().slice(0, 120) : 'none'));

  const apply = byText('button', 'Apply to Library');
  log.push('applyBtn:' + Boolean(apply));
  if (!apply) return JSON.stringify({ ok: false, log, text: (document.querySelector('.ai-modal') || {}).innerText });
  apply.click();
  await sleep(2500);
  return JSON.stringify({
    ok: true,
    log,
    modalGone: !document.querySelector('.ai-modal__scrim:not([hidden])'),
    archiveCount: window.Store.state.archiveFolderCount
  });
})()`;

// Settings carries the standing policy for automation; prove it renders the
// real state rather than a hardcoded default.
const SETTINGS_FLOW = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.Settings.open('library');
  await sleep(900);
  const groups = [...document.querySelectorAll('.setgroup')];
  const titles = groups.map((g) => (g.querySelector('.setgroup__title') || {}).textContent).filter(Boolean);
  const aiGroup = groups.find((g) => (g.textContent || '').includes('AI Organization'));
  const status = aiGroup ? aiGroup.querySelector('.ai-org-status') : null;
  const sw = aiGroup ? aiGroup.querySelector('.switch') : null;
  const select = aiGroup ? aiGroup.querySelector('select') : null;
  return JSON.stringify({
    titles,
    hasAiGroup: Boolean(aiGroup),
    status: status ? status.textContent.trim().slice(0, 160) : null,
    switchOn: Boolean(sw && sw.classList.contains('is-on')),
    selectedAgent: select ? select.value : null,
    options: select ? [...select.options].map((o) => o.textContent + (o.disabled ? ' (disabled)' : '')) : []
  });
})()`;

const PROBE = `(() => {
  const groups = [...document.querySelectorAll('.archive-group')];
  return JSON.stringify({
    view: window.Store.state.view,
    title: (document.querySelector('.toolbar__title') || {}).textContent || null,
    subtitle: (document.querySelector('.toolbar__subtitle') || {}).textContent || null,
    navActive: Boolean(document.querySelector('[data-view="archives"].is-active')),
    sidebarBadge: (document.querySelector('#countArchives') || {}).textContent || '',
    hero: (document.querySelector('.archive-hero__summary') || {}).textContent || null,
    heroSub: (document.querySelector('.archive-hero__sub') || {}).textContent || null,
    groups: groups.map((g) => ({
      root: (g.querySelector('.archive-group__title') || {}).textContent,
      count: g.querySelectorAll('.archive-folder').length,
      folders: [...g.querySelectorAll('.archive-folder__name')].map((n) => n.textContent)
    })),
    folderRows: document.querySelectorAll('.archive-folder').length,
    badges: [...document.querySelectorAll('.archive-badge')].map((b) => b.textContent).slice(0, 6),
    runs: [...document.querySelectorAll('.archive-run__what')].map((r) => r.textContent),
    errors: 0
  });
})()`;

async function main() {
  await app.whenReady();

  let win = null;
  for (let i = 0; i < 120 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0];
    if (!win) await wait(150);
  }
  if (!win) throw new Error('no window was created');
  if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  await wait(600);

  // The library is already populated by the seeder; let the window read it.
  await win.webContents.executeJavaScript('window.Library.refresh()');
  await wait(1000);

  // First prove the modal path, then the automation path, then the view.
  const modal = JSON.parse(await win.webContents.executeJavaScript(MODAL_FLOW));

  // Organize with the built-in analyzer: no CLI, no network, no quota.
  const organize = await win.webContents.executeJavaScript(`(async () => {
    await window.flipbook.autoOrganize.set({ enabled: true, agentId: 'builtin', debounceMs: 250, minBooks: 1 });
    const res = await window.flipbook.autoOrganize.run({ reason: 'e2e' });
    return JSON.stringify(res);
  })()`);

  // Open Archives the way a reader would.
  await win.webContents.executeJavaScript(`(async () => {
    window.Store.navigate('archives');
    await window.Library.refresh();
    return true;
  })()`);
  await wait(1200);

  const probe = JSON.parse(await win.webContents.executeJavaScript(PROBE));

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const image = await win.webContents.capturePage();
  fs.writeFileSync(outFile, image.toPNG());

  const settings = JSON.parse(await win.webContents.executeJavaScript(SETTINGS_FLOW));
  const settingsShot = outFile.replace(/\.png$/i, '-settings.png');
  fs.writeFileSync(settingsShot, (await win.webContents.capturePage()).toPNG());

  const report = {
    capturedAt: new Date().toISOString(),
    screenshot: outFile,
    userData: process.env.FLIPBOOK_USER_DATA,
    modal,
    settings,
    settingsScreenshot: settingsShot,
    organize: JSON.parse(organize),
    probe,
    errors
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');

  const ok =
    modal.ok === true &&
    probe.view === 'archives' &&
    probe.navActive &&
    probe.folderRows > 0 &&
    probe.groups.length > 0 &&
    errors.length === 0;
  process.stdout.write(ok ? 'RENDERED\n' : 'PROBLEM\n');
  return ok ? 0 : 1;
}

app.on('ready', () => {
  main()
    .then((code) => app.exit(code))
    .catch((err) => {
      process.stderr.write('archives-verify failed: ' + (err && err.stack ? err.stack : err) + '\n');
      app.exit(1);
    });
});