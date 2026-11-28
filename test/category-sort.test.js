// test/category-sort.test.js
//
// Tests for listAll({ sort: 'category' }) — the "Category" choice in All Books.
// Real in-memory store, real category/book/link rows; no Electron APIs.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../main/store.js');

function addBook(store, title) {
  const id = store.addBook({ title, path: `/flipbook-library/${title}.pdf` });
  assert.equal(typeof id, 'number', `${title} gets a real book id`);
  return id;
}

// Three categories, books deliberately inserted in a non-alphabetical order,
// plus one uncategorized book. Titles inside each group are also out of order.
function seedGroupedBooks() {
  const store = createStore(':memory:');
  const zeta = store.addCategory({ name: 'Zeta' });
  const alpha = store.addCategory({ name: 'Alpha' });
  const middle = store.addCategory({ name: 'Middle' });
  assert.ok(zeta && alpha && middle, 'all three categories are created');

  const books = {
    zebra: addBook(store, 'Zebra'),
    apple: addBook(store, 'Apple'),
    uncategorized: addBook(store, 'Uncat'),
    mango: addBook(store, 'Mango'),
    beta: addBook(store, 'Beta'),
    apricot: addBook(store, 'Apricot')
  };
  store.addBookToCategory(books.zebra, zeta.id);
  store.addBookToCategory(books.beta, zeta.id);
  store.addBookToCategory(books.apple, alpha.id);
  store.addBookToCategory(books.apricot, alpha.id);
  store.addBookToCategory(books.mango, middle.id);
  return { store, books };
}

test("sort:'category' groups books by category name ascending by default, ties by title, uncategorized last", () => {
  const { store } = seedGroupedBooks();

  const rows = store.listAll({ sort: 'category' });

  assert.equal(rows.length, 6, 'every book is returned');
  assert.deepEqual(
    rows.map((r) => r.title),
    ['Apple', 'Apricot', 'Mango', 'Beta', 'Zebra', 'Uncat'],
    'Alpha group, then Middle, then Zeta; titles ascending inside each group; uncategorized last'
  );
  assert.deepEqual(
    rows.map((r) => r.sort_category),
    ['Alpha', 'Alpha', 'Middle', 'Zeta', 'Zeta', null],
    'the sort_category alias exposes the grouping name and null for uncategorized books'
  );
  assert.equal(rows[rows.length - 1].title, 'Uncat', 'uncategorized books trail the categorized groups');
});

test("sort:'category' with order:'desc' reverses category names but keeps uncategorized books last", () => {
  const { store } = seedGroupedBooks();

  const rows = store.listAll({ sort: 'category', order: 'desc' });
  const explicitAsc = store.listAll({ sort: 'category', order: 'asc' });

  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map((r) => r.title),
    ['Beta', 'Zebra', 'Mango', 'Apple', 'Apricot', 'Uncat'],
    'Zeta, then Middle, then Alpha; titles still ascending; uncategorized still last'
  );
  assert.deepEqual(
    rows.map((r) => r.sort_category),
    ['Zeta', 'Zeta', 'Middle', 'Alpha', 'Alpha', null]
  );
  assert.deepEqual(explicitAsc.map((r) => r.title), ['Apple', 'Apricot', 'Mango', 'Beta', 'Zebra', 'Uncat'], 'explicit asc matches the default order');
  assert.equal(rows[rows.length - 1].title, 'Uncat', 'the desc direction does not lift uncategorized books above categorized ones');
});

test("sort:'category' uses the alphabetically first category name for a book in two categories", () => {
  const store = createStore(':memory:');
  const zoo = store.addCategory({ name: 'Zoo' });
  const alpha = store.addCategory({ name: 'Alpha' });
  const beta = store.addCategory({ name: 'Beta' });
  assert.ok(zoo && alpha && beta);

  const dual = addBook(store, 'Dual');
  const solo = addBook(store, 'Solo');
  // Link the later-alphabet category first: sorting must use the NAME, not link order or id.
  store.addBookToCategory(dual, zoo.id);
  store.addBookToCategory(dual, alpha.id);
  store.addBookToCategory(solo, beta.id);

  assert.deepEqual(
    store.getBookCategories(dual).map((c) => c.name),
    ['Alpha', 'Zoo'],
    'fixture really has two categories on the same book'
  );

  const asc = store.listAll({ sort: 'category' });
  const desc = store.listAll({ sort: 'category', order: 'desc' });

  assert.deepEqual(asc.map((r) => r.title), ['Dual', 'Solo'], 'Dual sorts under Alpha, before Beta');
  assert.equal(asc.find((r) => r.title === 'Dual').sort_category, 'Alpha', 'the alphabetically first name is the sort key');
  assert.deepEqual(desc.map((r) => r.title), ['Solo', 'Dual'], 'direction flips groups, not the chosen category name');
  assert.equal(desc.find((r) => r.title === 'Dual').sort_category, 'Alpha');
});

test("sort:'category' honors limit and offset in SQL", () => {
  const { store } = seedGroupedBooks();

  const firstPage = store.listAll({ sort: 'category', limit: 2 });
  const secondPage = store.listAll({ sort: 'category', limit: 2, offset: 2 });
  const all = store.listAll({ sort: 'category' });

  assert.equal(firstPage.length, 2, 'limit caps the result set');
  assert.deepEqual(firstPage.map((r) => r.title), ['Apple', 'Apricot'], 'the first two rows of the category order are returned');
  assert.deepEqual(secondPage.map((r) => r.title), ['Mango', 'Beta'], 'offset skips the first page');
  assert.equal(all.length, 6, 'the unpaged query still returns everything');
});

test("regression: sort:'title' and sort:'created_at' keep their existing getOrderBy behavior", () => {
  const { store } = seedGroupedBooks();

  const titleAsc = store.listAll({ sort: 'title' });
  const titleDesc = store.listAll({ sort: 'title', order: 'desc' });

  assert.deepEqual(
    titleAsc.map((r) => r.title),
    ['Apple', 'Apricot', 'Beta', 'Mango', 'Uncat', 'Zebra'],
    'title sort is still a plain NOCASE title sort, not category grouping'
  );
  assert.deepEqual(
    titleDesc.map((r) => r.title),
    ['Zebra', 'Uncat', 'Mango', 'Beta', 'Apricot', 'Apple'],
    'explicit desc reverses the title order'
  );
  assert.ok(titleAsc.every((r) => !('sort_category' in r)), 'the legacy branch adds no sort_category column');

  // created_at has second resolution, so separate two rows by >1s to make the
  // direction assertion deterministic rather than dependent on tie row order.
  const timeStore = createStore(':memory:');
  const early = addBook(timeStore, 'Earlier');
  const shared = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(shared, 0, 0, 1100);
  const late = addBook(timeStore, 'Later');
  assert.equal(typeof early, 'number');
  assert.equal(typeof late, 'number');

  const createdDesc = timeStore.listAll({ sort: 'created_at' });
  const createdAsc = timeStore.listAll({ sort: 'created_at', order: 'asc' });

  assert.deepEqual(createdDesc.map((r) => r.title), ['Later', 'Earlier'], 'default created_at order remains newest first');
  assert.deepEqual(createdAsc.map((r) => r.title), ['Earlier', 'Later'], 'explicit asc returns oldest first');
  assert.ok(createdDesc.every((r) => !('sort_category' in r)), 'created_at sort is untouched by the category branch');
});

test("source contract: store.js has the category branch and renderer menu has the Category button", () => {
  const storeSource = fs.readFileSync(path.join(__dirname, '..', 'main', 'store.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');

  assert.match(storeSource, /sort\s*===\s*'category'/, 'listAll special-cases sort === category');
  assert.match(storeSource, /AS\s+sort_category/, 'the correlated subquery is aliased as sort_category');
  assert.match(
    html,
    /data-sort="title"[\s\S]{0,200}?data-sort="category"/,
    'the Category menuitem sits immediately after the Title button in #sortMenu'
  );
});
