// test/archive-ui.test.js
// Behavioural coverage for the archive front page. Source can claim a homepage
// looks like the design; only the rendered DOM can show that the shelf mounted,
// the tape deck is bound to it, and the labels describe the books that are
// actually there.
//
// Run with: npm run test:electron -- test/archive-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('archive UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-archive-ui-'));
  app.setPath('userData', sandbox);

  let win;
  let js;

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();

    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();

    const rendererErrors = [];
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
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => {
      if (level >= 2) rendererErrors.push(msg);
    });
    await wait(1400);
    return async (code) => {
      try {
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        throw err;
      }
    };
  }

  async function seedLibrary() {
    const present = await js(`return (window.Store.state.home && window.Store.state.home.totals ? window.Store.state.home.totals.books : 0);`);
    if (present >= 2) return;

    const fixtures = ['small.pdf', 'landscape.pdf', 'standard.pdf']
      .map((f) => path.join(ROOT, 'benchmarks/thumbnails/.fixtures', f))
      .filter((p) => fs.existsSync(p));
    for (const f of fixtures) {
      await js(`await window.flipbook.importPaths(${JSON.stringify([f])}); return true;`);
    }
    await wait(900);
  }

  test('archive front page', async (t) => {
    js = await bootRenderer();

    await js(`window.FB.applyTheme('light'); return true;`);
    await seedLibrary();
    await js(`window.Store.navigate('home'); await window.Library.refresh(); return true;`);
    await wait(900);

    await t.test('the home page is the archive sheet', async () => {
      const shape = await js(`
        const page = document.querySelector('#content > .home');
        const hero = document.querySelector('.archive__hero');
        const stage = document.querySelector('.archive__stage');
        const tape = document.querySelector('.tape__track');
        const mark = document.querySelector('.archive__mark');
        return {
          archivePage: !!page && page.classList.contains('home--archive'),
          hero: !!hero,
          heroHeight: hero ? Math.round(hero.getBoundingClientRect().height) : 0,
          stageHeight: stage ? Math.round(stage.getBoundingClientRect().height) : 0,
          tape: !!tape,
          mark: mark ? mark.textContent : '',
          bars: document.querySelectorAll('.tape__bar').length,
          reels: document.querySelectorAll('.tape__reel').length,
          greeting: !!document.querySelector('.home__greeting')
        };
      `);
      assert.equal(shape.archivePage, true, 'home renders the archive page');
      assert.equal(shape.hero, true, 'archive hero mounted');
      assert.ok(shape.heroHeight > 400, `hero fills the pane (${shape.heroHeight}px)`);
      assert.ok(shape.stageHeight > 200, `shelf stage has a box (${shape.stageHeight}px)`);
      assert.equal(shape.tape, true, 'tape deck present');
      assert.equal(shape.mark, 'ARCHIVE', 'archival ident label');
      assert.equal(shape.bars, 23, '23 magnetic notches');
      assert.equal(shape.reels, 2, 'twin reels');
      assert.equal(shape.greeting, false, 'the greeting is replaced by the archive header');
    });

    await t.test('the shelf is mounted with real books and a caption', async () => {
      const shelf = await js(`
        const books = document.querySelectorAll('.shelfview__book:not([hidden])');
        const title = document.querySelector('.shelfview__title');
        const cap = document.querySelector('.shelfview__caption');
        const ring = document.querySelector('.shelfview__ring');
        return {
          active: window.Shelf.isActive(),
          books: books.length,
          total: window.Shelf.position().total,
          title: title ? title.textContent.trim() : '',
          captionInk: cap ? getComputedStyle(document.querySelector('.shelfview__title')).color : '',
          ringColor: ring ? getComputedStyle(ring).borderTopColor : ''
        };
      `);
      assert.equal(shelf.active, true, 'shelf rAF loop is live');
      assert.ok(shelf.books > 0, 'books are painted in the arc');
      assert.ok(shelf.total >= 1, 'the shelf knows its length');
      assert.ok(shelf.title.length > 0, 'the caption names the centred book');
      // Cobalt #1f3fb0 on paper: the archive states position in one accent.
      assert.equal(shelf.captionInk, 'rgb(31, 63, 176)', 'caption is cobalt');
      assert.equal(shelf.ringColor, 'rgb(31, 63, 176)', 'play ring is cobalt');
    });

    await t.test('the tape deck scrubs the shelf', async () => {
      const before = await js(`return window.Shelf.position().index;`);
      const total = await js(`return window.Shelf.position().total;`);
      assert.ok(total > 1, 'a single-book shelf cannot be scrubbed');

      // Drag the read head to the far right of the ribbon, as a pointer would.
      const moved = await js(`
        const track = document.querySelector('.tape__track');
        const rect = track.getBoundingClientRect();
        const opts = { bubbles: true, clientX: rect.left + rect.width - 2, clientY: rect.top + rect.height / 2, button: 0, pointerId: 1 };
        track.dispatchEvent(new PointerEvent('pointerdown', opts));
        track.dispatchEvent(new PointerEvent('pointerup', opts));
        return true;
      `);
      assert.equal(moved, true);
      await wait(700);

      const after = await js(`
        const fill = document.querySelector('.tape__fill');
        return {
          index: window.Shelf.position().index,
          fill: fill ? fill.style.width : '',
          readout: document.querySelector('.tape__index').textContent,
          title: document.querySelector('.tape__title').textContent
        };
      `);
      assert.notEqual(after.index, before, 'scrubbing moved the shelf');
      assert.equal(after.index, total - 1, 'the far right of the ribbon is the last book');
      assert.ok(/^INDEX \d\d \/ \d\d$/.test(after.readout), `readout is a mechanical counter (${after.readout})`);
      assert.ok(after.title.length > 0, 'the deck names the book under the head');
      // The spring is still landing: the fill trails the head by a frame's worth.
      assert.ok(parseFloat(after.fill) > 95, `oxide fill tracks the head (${after.fill})`);
    });

    await t.test('the reels turn with the shelf', async () => {
      const reels = await js(`
        document.querySelector('.tape__reel--prev').click();
        await new Promise((r) => setTimeout(r, 500));
        const spokes = document.querySelector('.tape__reel--prev .tape__spokes');
        const pack = document.querySelector('.tape__reel--prev .tape__pack');
        return {
          transform: spokes ? spokes.getAttribute('transform') : '',
          pack: pack ? pack.getAttribute('r') : '',
          index: window.Shelf.position().index
        };
      `);
      assert.ok(/^rotate\(/.test(reels.transform), `the hub rotates (${reels.transform})`);
      assert.ok(parseFloat(reels.pack) > 6, `the supply pack has a radius (${reels.pack})`);
    });

    await t.test('leaving the page retires the loop', async () => {
      const gone = await js(`
        window.Store.navigate('all');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 200));
        return { archive: window.Archive.isActive(), shelf: window.Shelf.isActive(), hero: !!document.querySelector('.archive__hero') };
      `);
      assert.equal(gone.archive, false, 'tape loop stopped');
      assert.equal(gone.shelf, false, 'shelf loop stopped');
      assert.equal(gone.hero, false, 'archive surface removed');
    });

    // SWARM_SHOT=/tmp/archive.png captures the page for a design review.
    if (process.env.SWARM_SHOT) {
      await js(`window.Store.navigate('home'); await window.Library.refresh(); return true;`);
      await wait(1200);
      const image = await win.webContents.capturePage();
      fs.writeFileSync(process.env.SWARM_SHOT, image.toPNG());
    }
  });
}