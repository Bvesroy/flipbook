// test/shelf-ui.test.js
// Behavioural coverage for two things the source cannot prove on its own:
// the cover shelf renders a bounded set of real covers with a working centre
// selector, and opening a book moves the reader out of its cover and back.
//
// Assertions are made against rendered DOM state. A shelf that renders 0 books
// or a reveal that never runs both look correct in the source.
//
// Run with: npm run test:electron
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('shelf UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-shelf-ui-'));
  app.setPath('userData', sandbox);

  let win;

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

  let js;

  test('cover shelf', async (t) => {
    js = await bootRenderer();

    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(600);

    let count = await js(`return (window.Store.state.books || []).length;`);
    if (!count) {
      const fixturePdf = path.join(ROOT, 'benchmarks/thumbnails/.fixtures/standard.pdf');
      await js(`await window.flipbook.importPaths(${JSON.stringify([fixturePdf])}); await window.Library.refresh(); return true;`);
      await wait(900);
      count = await js(`return (window.Store.state.books || []).length;`);
    }
    if (!count) {
      t.diagnostic('no books in the development library; shelf not exercised');
      return;
    }

    await js(`
      window.Store.setLayout('shelf');
      window.Library.render();
      return true;
    `);
    // The library repaints when its scan finishes, so the shelf can mount with
    // one book and grow a moment later. Measure once the row has filled.
    await wait(500);

    await t.test('the shelf paints covers, not an empty arc', async () => {
      const state = await js(`
        const root = document.querySelector('.shelfview');
        const books = [...document.querySelectorAll('.shelfview__book')];
        const visible = books.filter((b) => !b.hidden);
        // The shelf's centre is the content pane's centre, not the window's:
        // the sidebar offsets it.
        const mid = root.getBoundingClientRect().left + root.getBoundingClientRect().width / 2;
        const activeId = 'shelf-book-' + window.Shelf.position().index;
        const centred = visible.filter((b) => {
          const r = b.querySelector('.shelfview__cover').getBoundingClientRect();
          return Math.abs((r.left + r.right) / 2 - mid) < 40;
        });
        const cap = document.querySelector('.shelfview__title');
        return {
          root: Boolean(root),
          pool: books.length,
          visible: visible.length,
          centred: centred.length,
          title: cap ? cap.textContent : '',
          total: window.Shelf.position().total,
          activeDescendant: root ? root.getAttribute('aria-activedescendant') : null,
          rulerTicks: document.querySelectorAll('.shelfview__tick').length,
          // The centre cover must face the reader: a shelf whose middle card is
          // still edge-on is a broken arc, not a style choice.
          centreRotate: centred.length
            ? centred[0].style.transform.match(/rotateY\\(([-0-9.]+)deg\\)/)[1]
            : null
        };
      `);

      assert.ok(state.root, 'a shelf root is mounted');
      assert.ok(state.pool > 0, 'book elements exist');
      assert.ok(state.pool <= 25, `the DOM pool is bounded (saw ${state.pool})`);
      assert.ok(state.visible > 0, 'books are visible');
      assert.ok(state.centred >= 1, 'one book sits at the centre of the arc');
      assert.equal(Number(state.centreRotate), -90, 'the centre book turns a quarter turn to face the reader');
      assert.equal(state.total, count, 'the shelf holds every book in the view');
      assert.ok(state.title.length > 0, 'the caption names the centred book');
      assert.ok(state.activeDescendant, 'the active book is announced');
      assert.ok(state.rulerTicks >= 2, 'the ruler has a scale');
    });

    await t.test('a real mouse click on the centred cover opens the book', async () => {
      // The faces are turned in three dimensions, so the browser does not hit-
      // test them: a click on the centre cover resolves to the shelf root. The
      // gesture must therefore still work from the surface. This drives real
      // input events, because a programmatic openActive() would not catch it.
      await js(`
        window.Reader && window.Reader.hide ? window.Reader.hide() : 0;
        window.Store.setLayout('shelf');
        window.Library.render();
        return true;
      `);
      await wait(1500);

      const point = await js(`
        const idx = window.Shelf.position().index;
        const book = document.getElementById('shelf-book-' + idx);
        if (!book) return null;
        const r = book.querySelector('.shelfview__cover').getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      `);
      assert.ok(point && point.x > 0, 'the centred cover has a position on screen');

      win.webContents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await wait(80);
      win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await wait(1800);

      const opened = await js(`return !document.getElementById('reader').hidden;`);
      assert.ok(opened, 'clicking the cover opens the reader');

      await js(`window.Reader.hide(); return true;`);
      await wait(1300);
    });

    await t.test('neighbours present their spines while the centre turns its cover', async () => {
      // The development library may hold a single book, so the row this needs is
      // handed to the real shelf module directly: same render path, known size.
      const row = await js(`
        const host = document.createElement('div');
        host.style.cssText = 'position:absolute;inset:0';
        document.getElementById('content').appendChild(host);
        const list = Array.from({ length: 9 }, (_, i) => ({
          id: 'row-' + i, title: 'Row Volume ' + (i + 1), author: 'Unfiled', page_count: 10
        }));
        window.Shelf.render(host, list, 'row-4');
        const active = 'shelf-book-' + window.Shelf.position().index;
        const mid = host.getBoundingClientRect().left + host.getBoundingClientRect().width / 2;
        const rows = [...host.querySelectorAll('.shelfview__book')]
          .filter((b) => !b.hidden && b.style.visibility !== 'hidden')
          .map((b) => {
            const m = (b.style.transform || '').match(/rotateY\\(([-0-9.]+)deg\\)/);
            const sp = b.querySelector('.shelfview__spine').getBoundingClientRect();
            return {
              id: b.id,
              deg: m ? Number(m[1]) : null,
              spineW: Math.round(sp.width),
              offset: Math.round((sp.left + sp.right) / 2 - mid)
            };
          });
        const pos = window.Shelf.position();
        window.Shelf.destroy();
        host.remove();
        window.Library.render();
        return { active, rows, index: pos.index, total: pos.total };
      `);

      assert.equal(row.total, 9, 'the row holds every book it was given');
      assert.equal(row.index, 4, 'the shelf opens on the book it was told to');

      const turned = row.rows.filter((r) => r.id === row.active);
      assert.equal(turned.length, 1, 'exactly one book is at the centre');
      assert.equal(turned[0].deg, -90, 'the centred book is turned a quarter turn');
      assert.ok(turned[0].spineW <= 6, 'edge-on: its spine has no width left');

      const neighbours = row.rows.filter((r) => r.id !== row.active);
      assert.ok(neighbours.length >= 6, `neighbours are on the row (saw ${neighbours.length})`);
      for (const n of neighbours) {
        assert.ok(n.deg !== null, 'a neighbour has a rotation');
        assert.ok(Math.abs(n.deg) <= 27, `a neighbour stays a slab, not a cover (saw ${n.deg}deg)`);
        assert.ok(n.spineW > 0, 'a neighbour shows a spine with width');
      }
      assert.ok(neighbours.some((n) => n.offset < -40), 'the row extends left of centre');
      assert.ok(neighbours.some((n) => n.offset > 40), 'the row extends right of centre');
    });

    await t.test('arrows and keys move the selection one book at a time', async () => {
      const before = await js(`return window.Shelf.position().index;`);
      await js(`document.querySelector('.shelfview__arrow--r').click(); return true;`);
      await wait(700);
      const after = await js(`return window.Shelf.position().index;`);
      assert.equal(after, Math.min(before + 1, count - 1), 'the right arrow advances one book');

      await js(`
        const root = document.querySelector('.shelfview');
        root.focus();
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        return true;
      `);
      await wait(700);
      const back = await js(`return window.Shelf.position().index;`);
      assert.equal(back, before, 'ArrowLeft returns one book');

      const caption = await js(`return {
        title: document.querySelector('.shelfview__title').textContent,
        expected: window.Library.titleOf(window.Store.state.books[window.Shelf.position().index])
      };`);
      assert.equal(caption.title, caption.expected, 'the caption follows the selection');
    });

    await t.test('opening the centred book grows the reader out of its cover', async () => {
      const centre = await js(`
        const root = document.querySelector('.shelfview');
        const idx = window.Shelf.position().index;
        const host = document.querySelector('#shelf-book-' + idx + ' .shelfview__cover');
        const r = host.getBoundingClientRect();
        window.Shelf.openActive();
        return { idx, w: r.width, h: r.height };
      `);

      // The reveal runs for about a second; sample it while it is mid-flight.
      let seen = null;
      for (let i = 0; i < 12 && !seen; i++) {
        await wait(120);
        seen = await js(`
          const reader = document.getElementById('reader');
          const clip = getComputedStyle(reader).clipPath;
          if (reader.hidden || !clip || clip === 'none') return null;
          const m = clip.match(/inset\\(([-0-9.]+)px ([0-9.]+)px ([0-9.]+)px ([-0-9.]+)px/);
          return {
            clip,
            animated: reader.getAnimations().length > 0,
            left: m ? Number(m[3]) : null,
            top: m ? Number(m[1]) : null
          };
        `);
      }

      assert.ok(seen, 'the reader carries a clip while it opens');
      assert.ok(seen.animated, 'the reveal is a running animation, not a cut');
      assert.ok(centre.w > 0 && centre.h > 0, 'the origin cover had a measurable rect');

      await wait(1400);
      const settled = await js(`
        const reader = document.getElementById('reader');
        return { hidden: reader.hidden, clip: reader.style.clipPath, open: window.Reader.isOpen ? window.Reader.isOpen() : !reader.hidden };
      `);
      assert.equal(settled.hidden, false, 'the reader is open');
      assert.equal(settled.clip, '', 'the inline clip is released once the reveal ends');
      assert.equal(settled.open, true, 'the reader reports itself open');
    });

    await t.test('closing returns to the shelf on the same book', async () => {
      const before = await js(`return window.Shelf.position().index;`);
      await js(`window.Reader.close(); return true;`);
      await wait(1600);

      const state = await js(`
        const root = document.querySelector('.shelfview');
        return {
          hidden: document.getElementById('reader').hidden,
          shelf: Boolean(root),
          index: window.Shelf.position().index,
          title: document.querySelector('.shelfview__title') ? document.querySelector('.shelfview__title').textContent : '',
          count: (window.Store.state.books || []).length
        };
      `);

      assert.equal(state.hidden, true, 'the reader is closed again');
      assert.ok(state.shelf, 'the shelf is back');
      assert.equal(state.index, before, 'the shelf stayed on the book that was read');
      assert.ok(state.title.length > 0, 'the caption came back with it');
    });

    await t.test('search still narrows the shelf, and leaving it restores the grid', async () => {
      const filtered = await js(`
        const title = window.Library.titleOf(window.Store.state.books[0]);
        window.Store.set({ query: title.slice(0, 4) });
        await window.Library.refresh();
        return {
          total: window.Shelf.position().total,
          books: (window.Store.state.books || []).length,
          visible: [...document.querySelectorAll('.shelfview__book')].filter((b) => !b.hidden).length
        };
      `);
      assert.ok(filtered.total > 0, 'the shelf still shows matches');
      assert.ok(filtered.total <= filtered.books, 'the shelf respects the query');

      await js(`
        window.Store.set({ query: '' });
        window.Store.setLayout('grid');
        await window.Library.refresh();
        return true;
      `);
      await wait(700);

      const back = await js(`
        return {
          shelf: Boolean(document.querySelector('.shelfview')),
          active: window.Shelf.isActive(),
          cards: document.querySelectorAll('.book').length
        };
      `);
      assert.equal(back.shelf, false, 'the shelf is removed from the DOM');
      assert.equal(back.active, false, 'the shelf frame loop is retired');
      assert.ok(back.cards > 0, 'the grid is back');
    });

    win.destroy();
  });
}
