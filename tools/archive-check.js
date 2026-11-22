// tools/archive-check.js
// Design review harness for the archive front page. Boots the real renderer,
// seeds a shelf, and reports the measured geometry of every archive surface in
// both appearances, optionally capturing a screenshot of each.
//
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox tools/archive-check.js [--shot <dir>] [--js "<expression>"]
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
const shotDir = argv.includes('--shot') ? argv[argv.indexOf('--shot') + 1] : null;
const extraJs = argv.includes('--js') ? argv[argv.indexOf('--js') + 1] : null;
const scrollTo = argv.includes('--scroll') ? Number(argv[argv.indexOf('--scroll') + 1]) : 0;

const GEOMETRY = `
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const cs = (sel, prop) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el)[prop] : null;
  };
  return {
    viewport: { w: innerWidth, h: innerHeight },
    content: box('#content'),
    hero: box('.archive__hero'),
    bar: box('.archive__bar'),
    stage: box('.archive__stage'),
    cover: box('.shelfview__book[aria-selected="true"] .shelfview__cover'),
    caption: box('.shelfview__caption'),
    title: box('.shelfview__title'),
    ring: box('.shelfview__ring'),
    tape: box('.tape'),
    readout: box('.tape__readout'),
    foot: box('.archive__foot'),
    page: box('.site-page'),
    mark: cs('.archive__mark', 'color'),
    titleColor: cs('.shelfview__title', 'color'),
    titleSize: cs('.shelfview__title', 'fontSize'),
    paper: cs('.home--archive', 'backgroundColor'),
    grain: cs('.archive__grain', 'opacity'),
    // Centres of every painted book, so the arc's symmetry is checkable.
    books: Array.from(document.querySelectorAll('.shelfview__book')).map((el) => {
      const spine = el.querySelector('.shelfview__spine');
      const r = spine ? spine.getBoundingClientRect() : el.getBoundingClientRect();
      const cover = el.querySelector('.shelfview__cover');
      const c = cover ? cover.getBoundingClientRect() : null;
      return {
        id: el.id,
        selected: el.getAttribute('aria-selected'),
        spineX: Math.round(r.x + r.width / 2),
        spineW: Math.round(r.width),
        coverX: c ? Math.round(c.x + c.width / 2) : null,
        seat: Math.round(el.getBoundingClientRect().x * 100) / 100,
        transform: el.style.transform
      };
    }).filter((b) => b.spineW > 0),
    shelfTotal: window.Shelf && window.Shelf.position().total,
    index: window.Shelf && window.Shelf.position().index,
    clearsCaption: box('.shelfview__caption') && box('.archive__stage')
      ? box('.archive__stage').y + box('.archive__stage').h <= box('.shelfview__caption').y + box('.shelfview__caption').h
      : null
  };
`;

async function main() {
  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-archive-check-'));
  app.setPath('userData', sandbox);
  await app.whenReady();

  const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
  registerIpc();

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
  await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  await wait(1400);

  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

  const fixtures = ['small.pdf', 'landscape.pdf', 'standard.pdf', 'tall.pdf', 'large.pdf', 'image-heavy.pdf']
    .map((f) => path.join(ROOT, 'benchmarks/thumbnails/.fixtures', f))
    .filter((p) => fs.existsSync(p));
  for (const f of fixtures) {
    await js(`await window.flipbook.importPaths(${JSON.stringify([f])}); return true;`);
  }
  await wait(1200);

  if (extraJs) await js(extraJs);

  const report = {};
  for (const theme of ['light', 'dark']) {
    await js(`window.FB.applyTheme('${theme}'); window.Store.navigate('home'); await window.Library.refresh(); return true;`);
    await wait(1100);
    if (scrollTo) {
      await js(`document.getElementById('content').scrollTop = ${scrollTo}; return true;`);
      await wait(400);
    }
    report[theme] = await js(GEOMETRY);
    if (shotDir) {
      fs.mkdirSync(shotDir, { recursive: true });
      const image = await win.webContents.capturePage();
      fs.writeFileSync(
        path.join(shotDir, scrollTo ? `home-${theme}-scrolled.png` : `home-${theme}.png`),
        image.toPNG()
      );
    }
  }

  console.log(JSON.stringify(report, null, 2));
  if (errors.length) console.log('renderer errors:\n' + errors.join('\n'));
  app.quit();
}

main().catch((err) => {
  console.error(err);
  app.exit(1);
});
