// test/shelves-ui.test.js
// Behavioural coverage for the reading lists: the icon bar on the home page,
// what each chip actually shows, and the context-menu path that puts a book on
// a list. Source can declare the bar; only the rendered DOM can show that the
// right books appear when a chip is pressed.
//
// Run with: npm run test:electron -- test/shelves-ui.test.js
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
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-shelves-ui-'));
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
    await js(`window.Store.navigate('home'); await window.Library.refresh(); return true;`);
    const present = await js(`return window.Store.state.home && window.Store.state.home.totals ? window.Store.state.home.totals.books : 0;`);
    if (present >= 3) return;
    const fixtures = ['small.pdf', 'landscape.pdf', 'standard.pdf', 'tall.pdf']
      .map((f) => path.join(ROOT, 'benchmarks/thumbnails/.fixtures', f))
      .filter((p) => fs.existsSync(p));
    for (const f of fixtures) {
      await js(`await window.flipbook.importPaths(${JSON.stringify([f])}); return true;`);
    }
    await wait(1200);
    // The imports land in SQLite, but the front page is built from a snapshot:
    // it has to be reloaded before the page reflects them.
    await js(`window.Store.navigate('home'); await window.Library.refresh(); return true;`);
    await wait(600);
  }

  /** Ids of the books the page is showing, in DOM order. */
  const shownIds = () =>
    js(`
      return [...document.querySelectorAll('#content .book[data-id]')].map((el) => Number(el.dataset.id));
    `);

  test('reading lists on the home page', async (t) => {
    js = await bootRenderer();
    await js(`window.FB.applyTheme('light'); return true;`);
    await seedLibrary();

    const ids = await js(`
      const home = window.Store.state.home;
      return (home.added || []).slice(0, 3).map((b) => ({ id: b.id, title: b.title }));
    `);
    assert.ok(ids.length >= 3, 'the library has books to shelve');

    await t.test('the bar is a tablist of five lists, in order', async () => {
      const bar = await js(`
        window.Store.setShelf('all');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 200));
        const nav = document.querySelector('.shelfbar');
        const chips = [...nav.querySelectorAll('.shelfchip')];
        return {
          role: nav.getAttribute('role'),
          label: nav.getAttribute('aria-label'),
          ids: chips.map((c) => c.dataset.shelf),
          labels: chips.map((c) => c.querySelector('.shelfchip__label').textContent),
          counts: chips.map((c) => c.querySelector('.shelfchip__count').textContent),
          icons: chips.map((c) => c.querySelectorAll('svg').length),
          active: chips.filter((c) => c.classList.contains('is-active')).map((c) => c.dataset.shelf),
          selected: chips.filter((c) => c.getAttribute('aria-selected') === 'true').map((c) => c.dataset.shelf),
          tabbable: chips.filter((c) => c.tabIndex === 0).map((c) => c.dataset.shelf),
          firstChild: !!nav && nav.parentElement.firstElementChild === nav,
          after: nav && nav.nextElementSibling ? nav.nextElementSibling.className : ''
        };
      `);
      assert.equal(bar.role, 'tablist');
      assert.equal(bar.label, 'Reading lists');
      assert.deepEqual(bar.ids, ['all', 'favourites', 'toRead', 'reading', 'finished']);
      assert.deepEqual(bar.labels, ['All books', 'Favourites', 'To Read', 'Reading', 'Finished']);
      assert.deepEqual(bar.icons, [1, 1, 1, 1, 1], 'every chip carries an inline icon');
      assert.deepEqual(bar.active, ['all']);
      assert.deepEqual(bar.selected, ['all']);
      assert.deepEqual(bar.tabbable, ['all'], 'only the selected chip is a tab stop');
      assert.equal(bar.firstChild, true, 'the bar leads the page');
      assert.ok(
        /home__greeting|archive/.test(bar.after),
        `the bar sits above the header it filters (${bar.after})`
      );
      assert.equal(bar.counts[0], String(await js(`return window.Store.state.home.totals.books;`)));
    });

    await t.test('putting a book on To Read fills that list only', async () => {
      const target = ids[0].id;
      const put = await js(`
        const book = window.Store.state.home.added.find((b) => b.id === ${target});
        await window.Shelves.set(book, 'to-read', { quiet: true });
        await new Promise((r) => setTimeout(r, 400));
        return {
          column: window.Store.state.home.toRead.map((b) => b.id),
          counts: [...document.querySelectorAll('.shelfchip')].map((c) => c.querySelector('.shelfchip__count').textContent),
          all: [...document.querySelectorAll('#content .book[data-id]')].length
        };
      `);
      assert.ok(put.column.includes(target), 'the book is on the To Read shelf');
      assert.equal(put.counts[2], '1', 'the To Read chip counts it');

      const list = await js(`
        document.querySelector('.shelfchip[data-shelf="toRead"]').click();
        await new Promise((r) => setTimeout(r, 600));
        const home = document.querySelector('#content > .home');
        return {
          shelf: window.Store.state.shelf,
          persisted: localStorage.getItem('flipbook.shelf'),
          titles: [...document.querySelectorAll('.section__head .section__title')].map((el) => el.textContent),
          shown: [...document.querySelectorAll('#content .book[data-id]')].map((el) => Number(el.dataset.id)),
          archive: !!document.querySelector('.archive__hero'),
          sections: [...document.querySelectorAll('.section__title')].map((el) => el.textContent)
        };
      `);
      assert.equal(list.shelf, 'toRead', 'the store remembers the list');
      assert.equal(list.persisted, 'toRead', 'and so does the preference');
      assert.deepEqual(list.shown, [target], 'only that book is on the page');
      assert.equal(list.archive, false, 'a list replaces the archive hero');
      assert.equal(list.sections.includes('Continue Reading'), false, 'and the home stack');
      assert.deepEqual(list.titles, ['To Read'], 'the section is named for the list');
    });

    await t.test('an empty list says so instead of showing nothing', async () => {
      const empty = await js(`
        document.querySelector('.shelfchip[data-shelf="finished"]').click();
        await new Promise((r) => setTimeout(r, 600));
        const state = document.querySelector('#content .empty');
        return {
          empty: !!state,
          title: state ? state.textContent : '',
          books: document.querySelectorAll('#content .book[data-id]').length
        };
      `);
      assert.equal(empty.empty, true, 'the empty state is rendered');
      assert.ok(empty.title.includes('Nothing on Finished yet'), empty.title);
      assert.equal(empty.books, 0);
    });

    await t.test('Favourites shows the starred books and nothing else', async () => {
      const starred = ids[1].id;
      const fav = await js(`
        const book = window.Store.state.home.added.find((b) => b.id === ${starred});
        if (!book.is_favorite) await window.flipbook.toggleFavorite(book.id);
        await window.Store.setShelf('favourites');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 600));
        return {
          shown: [...document.querySelectorAll('#content .book[data-id]')].map((el) => Number(el.dataset.id)),
          chip: document.querySelector('.shelfchip[data-shelf="favourites"]').classList.contains('is-active'),
          favCount: window.Store.state.home.favoriteCount
        };
      `);
      assert.ok(fav.shown.includes(starred), 'the starred book is listed');
      assert.equal(fav.shown.every((id) => id === starred || fav.shown.length === 1), true);
      assert.equal(fav.chip, true, 'the chip is selected');
      assert.ok(fav.favCount >= 1);
    });

    await t.test('arrow keys move between the lists', async () => {
      const moved = await js(`
        window.Store.setShelf('all');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 400));
        const chip = document.querySelector('.shelfchip[data-shelf="all"]');
        chip.focus();
        chip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        await new Promise((r) => setTimeout(r, 500));
        return {
          shelf: window.Store.state.shelf,
          focused: document.activeElement ? document.activeElement.dataset.shelf : null,
          active: [...document.querySelectorAll('.shelfchip.is-active')].map((c) => c.dataset.shelf)
        };
      `);
      assert.equal(moved.shelf, 'favourites');
      assert.deepEqual(moved.active, ['favourites'], 'one chip is selected at a time');
      assert.equal(moved.focused, 'favourites', 'focus follows the selection');
    });

    await t.test('the book menu carries the three manual shelves', async () => {
      const menu = await js(`
        window.Store.setShelf('all');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 400));
        const card = document.querySelector('#content .book[data-id]');
        const rect = card.getBoundingClientRect();
        card.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 20
        }));
        await new Promise((r) => setTimeout(r, 200));
        const items = [...document.querySelectorAll('.popover--context [role="menuitem"], .popover--context button')]
          .map((el) => el.textContent.trim());
        window.Library.closeContextMenu();
        return { items, books: document.querySelectorAll('.popover--context').length };
      `);
      assert.equal(menu.books, 0, 'the menu closed again');
      for (const label of ['To Read', 'Reading', 'Finished']) {
        assert.ok(
          menu.items.some((t) => t === `Put on ${label}` || t === `Take off ${label}`),
          `menu offers ${label} (${menu.items.join(' | ')})`
        );
      }
    });

    await t.test('the selected chip is visually distinct', async () => {
      const paint = await js(`
        window.Store.setShelf('toRead');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 500));
        const on = document.querySelector('.shelfchip.is-active');
        const off = document.querySelector('.shelfchip:not(.is-active)');
        const s = (el) => getComputedStyle(el);
        return {
          onBg: s(on).backgroundColor,
          offBg: s(off).backgroundColor,
          onInk: s(on).color,
          offInk: s(off).color,
          radius: s(on).borderRadius,
          height: Math.round(on.getBoundingClientRect().height)
        };
      `);
      assert.notEqual(paint.onBg, paint.offBg, 'the selected chip has its own fill');
      assert.notEqual(paint.onInk, paint.offInk, 'and its own ink');
      assert.equal(paint.radius, '999px', 'chips are pills');
      assert.ok(paint.height >= 22 && paint.height <= 40, `chip is a control, not a label (${paint.height}px)`);
    });
  });
}
