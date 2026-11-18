const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createStore } = require('../main/store');

function makeTmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-search-test-'));
  const dbPath = path.join(dir, 'flipbook.db');
  const store = createStore(dbPath);
  return { store, dir, dbPath };
}

test('FEATURE 2 & 3: Universal Search across title, filename, author, tags, categories, and content ranking', async () => {
  const { store, dir } = makeTmpDb();
  try {
    // 1. Setup nested categories
    const physicsCat = store.addCategory({ name: 'Physics' });
    const qmCat = store.addCategory({ name: 'Quantum Mechanics', parentId: physicsCat.id });
    const bioCat = store.addCategory({ name: 'Biology' });

    // 2. Add books
    const b1 = store.addBook({
      title: 'Quantum Mechanics: Principles and Applications',
      author: 'David Griffiths',
      path: '/library/griffiths_qm.pdf'
    });
    store.addBookToCategory(b1, qmCat.id);
    const tagQ = store.ensureTag('quantum');
    store.tagBook(b1, tagQ);

    const b2 = store.addBook({
      title: 'General Chemistry',
      author: 'Linus Pauling',
      path: '/library/quantum_chemistry_intro.pdf'
    });

    const b3 = store.addBook({
      title: 'Lectures on Physics',
      author: 'Richard Feynman',
      path: '/library/feynman_vol3.pdf',
      description: 'Covers modern physics and wave packet collapse'
    });

    // Content index on b3
    store.indexBookPages(b3, [
      { page: 1, text: 'Fundamental postulates of quantum mechanics and probability amplitudes.' },
      { page: 12, text: 'Spin angular momentum and Stern-Gerlach experiments.' }
    ]);

    const b4 = store.addBook({
      title: 'Cellular Biology',
      author: 'Bruce Alberts',
      path: '/library/cells.pdf'
    });
    store.addBookToCategory(b4, bioCat.id);

    // TEST: Search "quantum mechanics"
    const resQM = store.searchUniversal('quantum mechanics');
    assert.ok(resQM.results.length >= 2, 'Should find Griffiths and Feynman');
    
    // Griffiths should rank highest due to title & category match
    assert.equal(resQM.results[0].id, b1, 'Exact title / category match should rank first');
    assert.ok(resQM.results[0].score > resQM.results[1].score);

    // Content match verification
    const feynmanResult = resQM.results.find((r) => r.id === b3);
    assert.ok(feynmanResult, 'Feynman book should match through extracted content');
    assert.equal(feynmanResult.matchedPage, 1, 'Should identify page 1');
    assert.ok(feynmanResult.snippet.includes('quantum mechanics'), 'Snippet should highlight match');

    // TEST: Search by author
    const resAuthor = store.searchUniversal('Richard Feynman');
    assert.equal(resAuthor.results[0].id, b3);
    assert.ok(resAuthor.results[0].matchedFields.some((f) => f.type === 'author'));

    // TEST: Search by tag
    const resTag = store.searchUniversal('quantum');
    assert.ok(resTag.results.some((r) => r.id === b1));

    // TEST: Search by filename
    const resFilename = store.searchUniversal('quantum_chemistry_intro');
    assert.equal(resFilename.results[0].id, b2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FEATURE 4: Filters working together (Category, Tag, Storage, Status)', async () => {
  const { store, dir } = makeTmpDb();
  try {
    const mathCat = store.addCategory({ name: 'Mathematics' });
    const algebraCat = store.addCategory({ name: 'Algebra', parentId: mathCat.id });

    const b1 = store.addBook({
      title: 'Abstract Algebra Basics',
      author: 'Dummit',
      path: '/docs/algebra.pdf',
      pageCount: 300,
      format: 'pdf'
    });
    store.addBookToCategory(b1, algebraCat.id);
    const tagAdv = store.ensureTag('advanced');
    store.tagBook(b1, tagAdv);

    const b2 = store.addBook({
      title: 'Linear Algebra Done Right',
      author: 'Axler',
      path: '/docs/linear_algebra.pdf',
      pageCount: 250,
      format: 'pdf'
    });
    store.addBookToCategory(b2, algebraCat.id);
    // Simulate opened and finished
    store.saveProgress(b2, 250, new Date().toISOString());

    // Filter by category only
    const fCat = store.searchUniversal('', { category: 'Algebra' });
    assert.equal(fCat.total, 2);

    // Combine category + tag
    const fCatTag = store.searchUniversal('', { category: 'Algebra', tag: 'advanced' });
    assert.equal(fCatTag.total, 1);
    assert.equal(fCatTag.results[0].id, b1);

    // Combine category + readingStatus finished
    const fFinished = store.searchUniversal('', { category: 'Algebra', readingStatus: 'finished' });
    assert.equal(fFinished.total, 1);
    assert.equal(fFinished.results[0].id, b2);

    // Facet discovery
    const facets = store.getSearchFilterFacets();
    assert.ok(facets.categories.some((c) => c.name === 'Mathematics'));
    assert.ok(facets.tags.some((t) => t.name === 'advanced'));
    assert.equal(facets.statusCounts.finished, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FEATURE 5 & 6: Incremental indexing updates and agent category/tag sync', async () => {
  const { store, dir } = makeTmpDb();
  try {
    const b1 = store.addBook({
      title: 'Introductory Computing',
      author: 'Unknown',
      path: '/docs/cs.pdf'
    });

    // Before category assignment
    const res1 = store.searchUniversal('Algorithms');
    assert.equal(res1.total, 0);

    // Agent assigns category & tag dynamically
    const cat = store.addCategory({ name: 'Algorithms' });
    store.addBookToCategory(b1, cat.id);
    const tag = store.ensureTag('complexity');
    store.tagBook(b1, tag);

    // Search must immediately recognize newly assigned categories & tags without app restart
    const res2 = store.searchUniversal('Algorithms');
    assert.equal(res2.total, 1);
    assert.equal(res2.results[0].id, b1);

    const res3 = store.searchUniversal('complexity');
    assert.equal(res3.total, 1);
    assert.equal(res3.results[0].id, b1);

    // Incremental index page texts
    store.indexBookPages(b1, [
      { page: 5, text: 'Big-O notation and polynomial time tractability analysis.' }
    ]);

    const resContent = store.searchUniversal('polynomial time');
    assert.equal(resContent.total, 1);
    assert.equal(resContent.results[0].matchedPage, 5);

    // Status tracking
    const status = store.getSearchIndexStatus(b1);
    assert.equal(status.status, 'indexed');
    assert.equal(status.page_count_indexed, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
