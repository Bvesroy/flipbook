// test/favorites-shelf.test.js
// Behavioural coverage for:
// - Collections section placement at the top of #sidebarNav and functionality.
// - Tagging a book as favourite immediately updates Home page Favourites
//   section and Store.state.home.favorites.
// - 3D bookshelf view places favourite books in the centre slots with
//   .is-favorite and .shelfview__fav badge.
//
// Run with: ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --no-sandbox --disable-gpu test/favorites-shelf.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('favorites & shelf UI tests require the Electron runtime', { skip: 'run with Electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-fav-shelf-'));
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

  async function seedLibrary(js) {
    await js(`window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(500);
    const present = await js(`return (window.Store.state.books || []).length;`);
    if (present >= 4) return;
    const fixtures = ['small.pdf', 'landscape.pdf', 'standard.pdf', 'tall.pdf']
      .map((f) => path.join(ROOT, 'benchmarks/thumbnails/.fixtures', f))
      .filter((p) => fs.existsSync(p));
    for (const f of fixtures) {
      await js(`await window.flipbook.importPaths(${JSON.stringify([f])}); return true;`);
    }
    await wait(1000);
    await js(`window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(600);
  }

  test('favourites, 3D shelf centering, and sidebar collections', async (t) => {
    const js = await bootRenderer();
    await js(`window.FB.applyTheme('light'); return true;`);
    await seedLibrary(js);

    await t.test('Collections section is at the top of #sidebarNav and functional', async () => {
      const navCheck = await js(`
        const nav = document.getElementById('sidebarNav');
        const collections = document.getElementById('collectionsGroup');
        const allGroups = [...nav.querySelectorAll('.navgroup')].map((g) => g.id || g.querySelector('.navitem')?.dataset?.view || 'other');
        const colIdx = allGroups.indexOf('collectionsGroup');
        const homeIdx = allGroups.indexOf('home');
        const hasCollectionsTitle = collections?.querySelector('.navgroup__title')?.textContent?.trim() === 'Collections';
        const hasNewBtn = Boolean(collections?.querySelector('#newCollectionBtn'));
        const hasList = Boolean(collections?.querySelector('#collectionList'));
        return {
          colIdx,
          homeIdx,
          allGroups,
          hasCollectionsTitle,
          hasNewBtn,
          hasList
        };
      `);
      assert.ok(navCheck.colIdx >= 0 && navCheck.colIdx < navCheck.homeIdx, `Collections group (${navCheck.colIdx}) appears before Home (${navCheck.homeIdx}) in #sidebarNav`);
      assert.strictEqual(navCheck.hasCollectionsTitle, true, 'first navgroup title is Collections');
      assert.strictEqual(navCheck.hasNewBtn, true, '#newCollectionBtn is present in top Collections group');
      assert.strictEqual(navCheck.hasList, true, '#collectionList is present in top Collections group');

      // Verify creating and navigating to a collection works
      const created = await js(`
        const res = await window.flipbook.collections.create({ name: 'Test Fav Shelf Col' });
        const col = res?.collection || res;
        await window.Library.refresh();
        const items = [...document.querySelectorAll('#collectionList .navitem')];
        const target = items.find((el) => el.textContent.includes('Test Fav Shelf Col'));
        if (target) target.click();
        return {
          createdId: col?.id,
          foundInDom: Boolean(target),
          navigatedToCollection: window.Store.state.view === 'collection'
        };
      `);
      assert.ok(created.createdId, 'collection created via IPC');
      assert.strictEqual(created.foundInDom, true, 'created collection renders inside #collectionList');
      assert.strictEqual(created.navigatedToCollection, true, 'clicking collection item navigates to collection view');
    });

    await t.test('tagging a book as favourite immediately updates Home page Favourites', async () => {
      const targetBook = await js(`
        window.Store.navigate('home');
        await window.Library.refresh();
        const books = (window.Store.state.home && window.Store.state.home.added) || window.Store.state.books || [];
        return books[0] ? { id: books[0].id, title: books[0].title, isFav: Boolean(books[0].is_favorite || books[0].favorite) } : null;
      `);
      assert.ok(targetBook && targetBook.id, 'at least one book exists');

      // Ensure it starts unfavourited
      if (targetBook.isFav) {
        await js(`
          const books = (window.Store.state.home && window.Store.state.home.added) || window.Store.state.books || [];
          const b = books.find((x) => x.id === ${targetBook.id});
          await window.Library.toggleFavorite(b);
          return true;
        `);
        await wait(300);
      }

      const afterFav = await js(`
        const books = (window.Store.state.home && window.Store.state.home.added) || window.Store.state.books || [];
        const b = books.find((x) => x.id === ${targetBook.id});
        await window.Library.toggleFavorite(b);
        await new Promise((r) => setTimeout(r, 250));
        const homeFavs = (window.Store.state.home?.favorites || []).map((x) => x.id);
        const section = document.querySelector('[data-shelf-section="favourites"]');
        const sectionCards = section ? [...section.querySelectorAll('.book[data-id]')].map((el) => Number(el.dataset.id)) : [];
        const chipCount = document.querySelector('.shelfbar [data-shelf="favourites"] .shelfchip__count')?.textContent?.trim();
        return { homeFavs, hasSection: Boolean(section), sectionCards, chipCount };
      `);

      assert.ok(afterFav.homeFavs.includes(targetBook.id), 'Store.state.home.favorites includes newly favourited book');
      assert.strictEqual(afterFav.hasSection, true, 'Home page renders [data-shelf-section="favourites"]');
      assert.ok(afterFav.sectionCards.includes(targetBook.id), 'Home Favourites section renders the favourited book card');
      assert.strictEqual(Number(afterFav.chipCount) >= 1, true, 'shelfbar Favourites chip count reflects favourite');
    });

    await t.test('3D bookshelf places favourite books in the centre slots', async () => {
      const shelfCheck = await js(`
        window.Store.navigate('all');
        window.Store.setLayout('shelf');
        await window.Library.refresh();
        await new Promise((r) => setTimeout(r, 500));
        const books = [...document.querySelectorAll('.shelfview__book')].filter((b) => !b.hidden);
        const total = books.length;
        const favIndices = books
          .map((b, idx) => ({ idx, id: Number(b.dataset.id), isFav: b.classList.contains('is-favorite'), hasBadge: Boolean(b.querySelector('.shelfview__fav')) }))
          .filter((x) => x.isFav);
        const mid = Math.floor(total / 2);
        return {
          total,
          mid,
          favIndices,
          centerIsFav: Boolean(books[mid] && books[mid].classList.contains('is-favorite'))
        };
      `);

      assert.ok(shelfCheck.total >= 3, `3D shelf rendered ${shelfCheck.total} books`);
      assert.ok(shelfCheck.favIndices.length >= 1, 'at least one favourite book is rendered on 3D shelf');
      const fav = shelfCheck.favIndices[0];
      assert.ok(Math.abs(fav.idx - shelfCheck.mid) <= 1, `favourite book is at centre index (idx=${fav.idx}, mid=${shelfCheck.mid})`);
      assert.strictEqual(fav.hasBadge, true, 'favourite book on 3D shelf has .shelfview__fav heart badge');
      assert.strictEqual(shelfCheck.centerIsFav, true, 'centre slot of 3D shelf holds a favourite book');
    });

    if (win && !win.isDestroyed()) win.destroy();
  });

  test.after(() => {
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(sandbox, { recursive: true, force: true });
    app.quit();
  });
}
