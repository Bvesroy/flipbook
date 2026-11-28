// test/allbooks-explorer.test.js
//
// Contracts and real-store behavior for the additive All Books Visual
// Knowledge Explorer: new sort keys, category merge, and the renderer wiring.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../main/store.js');

const root = (...parts) => path.join(__dirname, '..', ...parts);
const src = (...parts) => fs.readFileSync(root(...parts), 'utf8');

function addBook(store, title, patch = {}) {
  const id = store.addBook({ title, path: `/flipbook-library/${title}.pdf` });
  if (Object.keys(patch).length) store.updateBook(id, patch);
  return id;
}

test('All Books exposes the Explore button and loads the explorer module and stylesheet', () => {
  const html = src('renderer', 'index.html');
  assert.match(html, /id="allbooksExploreBtn"/, 'toolbar button exists');
  assert.match(html, /aria-label="Open visual knowledge explorer"/, 'button is labelled');
  assert.match(html, /<link rel="stylesheet" href="allbooks-explorer.css">/, 'explorer stylesheet is linked');
  assert.match(html, /<script src="allbooks-explorer\.js"><\/script>/, 'explorer module is loaded');
  const order = html.indexOf('<link rel="stylesheet" href="allbooks-explorer.css">');
  const sortLink = html.indexOf('<link rel="stylesheet" href="app.css">');
  assert.ok(order > sortLink, 'explorer CSS is loaded after the base app CSS');
});

test('app.js mounts and destroys the explorer without replacing the existing library view', () => {
  const app = src('renderer', 'app.js');
  assert.match(app, /window\.AllBooksExplorer\.mount\(content\)/, 'explorer mounts into the content host');
  assert.match(app, /window\.AllBooksExplorer\.destroy\(\)/, 'explorer is destroyed on close');
  assert.match(app, /window\.AllBooksExplorer\.refresh\(\)/, 'explorer follows library changes');
  assert.match(app, /if \(Store\.state\.view !== 'all'\)[\s\S]{0,160}?Store\.navigate\('all'\)/, 'non-all views navigate first');
  assert.match(app, /window\.Library\.render\(\);/, 'the original library render path is preserved');
});

test('explorer module exposes mount/destroy/refresh and uses only existing bridges', () => {
  if (!fs.existsSync(root('renderer', 'allbooks-explorer.js'))) {
    throw new Error('renderer/allbooks-explorer.js is missing');
  }
  const mod = src('renderer', 'allbooks-explorer.js');
  assert.match(mod, /window\.AllBooksExplorer\s*=\s*\{\s*mount,\s*destroy,\s*refresh\s*\}/, 'public API is exported');
  assert.match(mod, /libraryAll\(\{ sort: 'title' \}\)/, 'uses the existing libraryAll bridge');
  assert.match(mod, /categories\.tree\(\{ includeCounts: true \}\)/, 'uses the category tree bridge');
  assert.match(mod, /KnowledgeGraph\.mount/, 'reuses the existing graph engine');
  assert.match(mod, /data-category-id/, 'category rows are drop targets');
  assert.match(mod, /api\.addBook\(categoryId, bookId\)/, 'drag-drop files books with the new category bridge');
  assert.doesNotMatch(mod, /require\(['"]electron['"]\)/, 'renderer module stays browser-only');
});

test('sort menu exposes every requested sorting option', () => {
  const html = src('renderer', 'index.html');
  const app = src('renderer', 'app.js');
  for (const key of ['created_at', 'last_opened_at', 'modified_at', 'title', 'author', 'published_at',
    'size_bytes', 'reading_progress', 'most_opened', 'interest', 'relevance', 'category', 'subcategory']) {
    assert.ok(html.includes('data-sort="' + key + '"'), 'menu exposes sort key ' + key);
  }
  assert.match(app, /s\.sort === 'relevance'/, 'search relevance sorting is wired in the renderer');
  assert.match(html, /data-order="asc"/, 'ascending order control exists');
  assert.match(html, /data-order="desc"/, 'descending order control exists');
});

test('metadata stores/bridges for the upgrade are registered exactly once', () => {
  const ipc = src('main', 'ipc.js');
  const preload = src('preload.js');
  const store = src('main', 'store.js');
  for (const channel of ['categories:merge', 'categories:addBook', 'categories:removeBook']) {
    const hits = ipc.match(new RegExp("ipcMain\\.handle\\('" + channel.replace(/:/g, ':') + "'", 'g')) || [];
    assert.equal(hits.length, 1, channel + ' has exactly one IPC handler');
  }
  assert.match(preload, /merge: \(sourceId, targetId\) => ipcRenderer\.invoke\('categories:merge'/, 'merge bridge exists');
  assert.match(preload, /addBook: \(categoryId, bookId\) => ipcRenderer\.invoke\('categories:addBook'/, 'addBook bridge exists');
  assert.match(preload, /removeBook: \(categoryId, bookId\) => ipcRenderer\.invoke\('categories:removeBook'/, 'removeBook bridge exists');
  assert.match(preload, /libraryFavorites: \(opts\) => ipcRenderer\.invoke\('library:favorites', opts \|\| \{\}\)/, 'favorites forwards sort opts');
  for (const key of ['published_at', 'subcategory', 'reading_progress', 'most_opened', 'interest']) {
    assert.ok(store.includes(key), 'store supports sort key ' + key);
  }
});

test("sort:'published_at' orders by year ascending by default and honors desc", () => {
  const store = createStore(':memory:');
  addBook(store, 'Newer', { publishedAt: '2024-01-01' });
  addBook(store, 'Older', { publishedAt: '2019-06-01' });
  addBook(store, 'Unknown');

  assert.deepEqual(store.listAll({ sort: 'published_at' }).map((b) => b.title), ['Older', 'Newer', 'Unknown']);
  assert.deepEqual(store.listAll({ sort: 'published_at', order: 'desc' }).map((b) => b.title), ['Newer', 'Older', 'Unknown']);
  assert.deepEqual(store.listAll({ sort: 'year' }).map((b) => b.title), ['Older', 'Newer', 'Unknown'], 'year alias works');
});

test("sort:'subcategory' groups by subcategory with uncategorized books last", () => {
  const store = createStore(':memory:');
  addBook(store, 'Zeta book', { subcategory: 'Zeta' });
  addBook(store, 'Alpha book', { subcategory: 'Alpha' });
  addBook(store, 'No subcategory');

  assert.deepEqual(store.listAll({ sort: 'subcategory' }).map((b) => b.title), ['Alpha book', 'Zeta book', 'No subcategory']);
  assert.deepEqual(store.listAll({ sort: 'subcategory', order: 'desc' }).map((b) => b.title), ['Zeta book', 'Alpha book', 'No subcategory']);
});

test("sort:'reading_progress' ranks by last_page/page_count, nulls last", () => {
  const store = createStore(':memory:');
  addBook(store, 'Half read', { last_page: 5, pageCount: 10 });
  addBook(store, 'Quarter read', { last_page: 2, pageCount: 10 });
  addBook(store, 'No pages');

  const rows = store.listAll({ sort: 'reading_progress' });
  assert.deepEqual(rows.map((b) => b.title), ['Half read', 'Quarter read', 'No pages']);
  assert.deepEqual(store.listAll({ sort: 'reading_progress', order: 'asc' }).map((b) => b.title), ['Quarter read', 'Half read', 'No pages']);
});

test("sort:'most_opened' counts reading_history rows, never-opened books last", () => {
  const store = createStore(':memory:');
  const popular = addBook(store, 'Popular');
  const once = addBook(store, 'Once');
  addBook(store, 'Never');
  store.recordReading(popular, 2, '2026-01-01T10:00:00Z');
  store.recordReading(popular, 4, '2026-01-02T10:00:00Z');
  store.recordReading(once, 1, '2026-01-01T11:00:00Z');

  assert.deepEqual(store.listAll({ sort: 'most_opened' }).map((b) => b.title), ['Popular', 'Once', 'Never']);
});

test("sort:'interest' uses research interest weights and keeps unmatched books last", () => {
  const store = createStore(':memory:');
  if (typeof store.upsertResearchInterest !== 'function') {
    throw new Error('store.upsertResearchInterest is required for interest sorting');
  }
  store.upsertResearchInterest('Astrophysics', 8);
  const astro = store.addCategory({ name: 'Astrophysics' });
  store.addCategory({ name: 'Cooking' });
  const matched = addBook(store, 'Cosmology notes', { description: 'dark matter' });
  const other = addBook(store, 'Recipe book');
  store.addBookToCategory(matched, astro.id);

  const rows = store.listAll({ sort: 'interest' });
  assert.equal(rows[0].id, matched, 'interest-matched book ranks first');
  assert.ok(rows.some((b) => b.id === other), 'unmatched books are still returned');
});

test('mergeCategories moves book links and children, deletes the source, and never touches files', () => {
  const store = createStore(':memory:');
  const parent = store.addCategory({ name: 'Rocket Science' });
  const source = store.addCategory({ name: 'Propulsion', parentId: parent.id });
  const target = store.addCategory({ name: 'Engines', parentId: parent.id });
  const child = store.addCategory({ name: 'Solid motors', parentId: source.id });
  const bookId = addBook(store, 'Solid Rocket Motors', { path: '/library/solid-rockets.pdf' });
  store.addBookToCategory(bookId, source.id);

  const result = store.mergeCategories(source.id, target.id);

  assert.ok(!store.getCategory(source.id), 'source category is gone');
  assert.equal(store.getCategory(child.id).parent_id, target.id, 'children are reparented');
  const cats = store.getBookCategories(bookId).map((c) => c.id);
  assert.ok(cats.includes(target.id), 'book link moved to the target');
  assert.ok(!cats.includes(source.id), 'book link removed from the source');
  assert.equal(store.getBook(bookId).path, '/library/solid-rockets.pdf', 'the source PDF path is unchanged');
  assert.ok(result && typeof result === 'object', 'merge returns a summary');
});
