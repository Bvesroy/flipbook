const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');

test('categories: create, hierarchy depth, and retrieval', () => {
  const store = createStore(':memory:');

  // Root category: Science
  const science = store.addCategory({ name: 'Science' });
  assert.ok(science.id > 0);
  assert.equal(science.name, 'Science');
  assert.equal(science.parent_id, null);

  // Subtopic: Physics
  const physics = store.addCategory({ name: 'Physics', parentId: science.id });
  assert.equal(physics.parent_id, science.id);

  // Sub-subtopic: Mechanics
  const mechanics = store.addCategory({ name: 'Mechanics', parentId: physics.id });
  assert.equal(mechanics.parent_id, physics.id);

  // Sub-sub-subtopic: Quantum Mechanics
  const quantum = store.addCategory({ name: 'Quantum Mechanics', parentId: mechanics.id });
  assert.equal(quantum.parent_id, mechanics.id);

  // Verify path resolution
  const pathNodes = store.getCategoryPath(quantum.id);
  assert.equal(pathNodes.length, 4);
  assert.deepEqual(pathNodes.map((c) => c.name), ['Science', 'Physics', 'Mechanics', 'Quantum Mechanics']);
});

test('categories: cycle prevention on update / move', () => {
  const store = createStore(':memory:');
  const catA = store.addCategory({ name: 'Category A' });
  const catB = store.addCategory({ name: 'Category B', parentId: catA.id });
  const catC = store.addCategory({ name: 'Category C', parentId: catB.id });

  // Cannot make a category its own parent
  assert.throws(() => {
    store.moveCategory(catA.id, catA.id);
  }, /cannot be its own parent/);

  // Cannot move A under C (descendant cycle)
  assert.throws(() => {
    store.moveCategory(catA.id, catC.id);
  }, /cycle detected/);

  // Cannot move A under B
  assert.throws(() => {
    store.moveCategory(catA.id, catB.id);
  }, /cycle detected/);

  // Valid move: moving C under A directly
  const movedC = store.moveCategory(catC.id, catA.id);
  assert.equal(movedC.parent_id, catA.id);
});

test('categories: multi-category document assignment and document counts', () => {
  const store = createStore(':memory:');
  const b1 = store.addBook({ title: 'Classical Mechanics & Calculus', path: '/cm.pdf' });
  const b2 = store.addBook({ title: 'Quantum Computing & Algorithms', path: '/qc.pdf' });

  const science = store.addCategory({ name: 'Science' });
  const physics = store.addCategory({ name: 'Physics', parentId: science.id });
  const math = store.addCategory({ name: 'Mathematics' });
  const calculus = store.addCategory({ name: 'Calculus', parentId: math.id });
  const compSci = store.addCategory({ name: 'Computer Science' });

  // Book 1 belongs to both Physics and Calculus (multi-category)
  store.assignBookCategories(b1, [physics.id, calculus.id]);

  // Book 2 belongs to Physics and Computer Science
  store.addBookToCategory(b2, physics.id);
  store.addBookToCategory(b2, compSci.id);

  const b1Categories = store.getBookCategories(b1);
  assert.equal(b1Categories.length, 2);
  const b1Names = b1Categories.map((c) => c.name).sort();
  assert.deepEqual(b1Names, ['Calculus', 'Physics']);

  // Check category tree document counts:
  // Science should have 2 unique documents (b1 and b2 through physics child)
  // Physics direct count: 2, total: 2
  // Mathematics should have 1 document (b1 through calculus)
  const tree = store.listCategoryTree({ includeCounts: true });
  const scienceNode = tree.find((c) => c.id === science.id);
  assert.ok(scienceNode);
  assert.equal(scienceNode.documentCount, 2);
  assert.equal(scienceNode.directCount, 0);

  const mathNode = tree.find((c) => c.id === math.id);
  assert.ok(mathNode);
  assert.equal(mathNode.documentCount, 1);

  // List books under Science recursively
  const scienceBooks = store.listCategoryBooks(science.id, { recursive: true });
  assert.equal(scienceBooks.length, 2);

  // List books under Science non-recursively
  const scienceDirect = store.listCategoryBooks(science.id, { recursive: false });
  assert.equal(scienceDirect.length, 0);
});

test('categories: deletion cascades cleanly', () => {
  const store = createStore(':memory:');
  const b1 = store.addBook({ title: 'Astronomy Guide', path: '/astro.pdf' });
  const science = store.addCategory({ name: 'Science' });
  const astro = store.addCategory({ name: 'Astronomy', parentId: science.id });
  store.addBookToCategory(b1, astro.id);

  assert.equal(store.getBookCategories(b1).length, 1);
  assert.equal(store.listCategories().length, 2);

  // Deleting science should delete astro and clear book_categories
  const ok = store.deleteCategory(science.id);
  assert.equal(ok, true);
  assert.equal(store.listCategories().length, 0);
  assert.equal(store.getBookCategories(b1).length, 0);

  // Book itself still exists!
  assert.ok(store.getBook(b1));
});

test('tagging: full lifecycle, counts, search integration', () => {
  const store = createStore(':memory:');
  const b1 = store.addBook({ title: 'General Relativity', path: '/gr.pdf' });
  const b2 = store.addBook({ title: 'Special Relativity', path: '/sr.pdf' });

  // Add tags
  store.setBookTags(b1, ['physics', 'einstein', 'astronomy']);
  store.setBookTags(b2, ['physics', 'einstein', 'spacetime']);

  const b1Tags = store.listBookTags(b1);
  assert.deepEqual(b1Tags, ['astronomy', 'einstein', 'physics']);

  // All tags count
  const allTags = store.listAllTags();
  assert.equal(allTags.length, 4);
  const einsteinTag = allTags.find((t) => t.name === 'einstein');
  assert.equal(einsteinTag.count, 2);

  // Remove tag
  store.removeBookTag(b1, 'astronomy');
  assert.deepEqual(store.listBookTags(b1), ['einstein', 'physics']);

  // Filter books by tag
  const spacetimeBooks = store.listTagBooks('spacetime');
  assert.equal(spacetimeBooks.length, 1);
  assert.equal(spacetimeBooks[0].id, b2);

  // Search by tag name
  const searchResults = store.search('spacetime');
  assert.equal(searchResults.length, 1);
  assert.equal(searchResults[0].id, b2);
});

test('persistence: categories, hierarchy, tags, and document links survive database restart', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-persist-'));
  const dbFile = path.join(tmpDir, 'library.db');

  // Step 1: Create store, add books, hierarchy, tags
  const store1 = createStore(dbFile);
  const bId = store1.addBook({ title: 'Principles of Neural Science', path: '/neuro.pdf' });
  const bio = store1.addCategory({ name: 'Biology' });
  const neuro = store1.addCategory({ name: 'Neuroscience', parentId: bio.id });
  store1.addBookToCategory(bId, neuro.id);
  store1.setBookTags(bId, ['neuroscience', 'kandel', 'textbook']);

  // Step 2: "Restart" Flipbook by creating a new store instance with the same file
  const store2 = createStore(dbFile);
  const categories = store2.listCategories();
  assert.equal(categories.length, 2);

  const tree = store2.listCategoryTree({ includeCounts: true });
  assert.equal(tree.length, 1);
  assert.equal(tree[0].name, 'Biology');
  assert.equal(tree[0].documentCount, 1);
  assert.equal(tree[0].children.length, 1);
  assert.equal(tree[0].children[0].name, 'Neuroscience');
  assert.equal(tree[0].children[0].documentCount, 1);

  const tags = store2.listBookTags(bId);
  assert.deepEqual(tags, ['kandel', 'neuroscience', 'textbook']);

  // Search by tag works after restart
  const searched = store2.search('kandel');
  assert.equal(searched.length, 1);
  assert.equal(searched[0].id, bId);

  // Search by category name works after restart
  const searchedCat = store2.search('Neuroscience');
  assert.equal(searchedCat.length, 1);
  assert.equal(searchedCat[0].id, bId);
});
