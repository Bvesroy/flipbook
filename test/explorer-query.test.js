// test/explorer-query.test.js
// The Library Explorer's read surface: one result set behind six views.
//
// The tests below care about the things a view cannot fix on its own — scope,
// derived state, recursive category filters, facet/list agreement, and the fact
// that a search box is not a query language.
const { test } = require('node:test');
const assert = require('node:assert');

const { createStore } = require('../main/store.js');
const { migrateExplorer } = require('../main/explorer/schema.js');
const { createQueryService, compileRule } = require('../main/explorer/query-service.js');

function seed() {
  const store = createStore(':memory:');
  migrateExplorer(store._db);
  const query = createQueryService({ store });

  const ai = store.addCategory({ name: 'Artificial Intelligence' });
  const neural = store.addCategory({ name: 'Neural Networks', parentId: ai.id });
  const robotics = store.addCategory({ name: 'Robotics' });

  const deep = store.addBook({
    title: 'Deep Learning', author: 'Yoshua Bengio', path: '/lib/AI/deep.pdf',
    pageCount: 400, sizeBytes: 4_000_000, publisher: 'Nature', subject: 'AI'
  });
  const robot = store.addBook({
    title: 'Legged Robots', author: 'Marc Raibert', path: '/lib/Robots/legged.pdf',
    pageCount: 200, sizeBytes: 2_000_000, publisher: 'MIT Press', subject: 'Robotics'
  });
  const note = store.addBook({
    title: 'Reading notes', author: null, path: '/lib/notes/reading.md',
    sizeBytes: 12_000, format: 'md'
  });
  const cloud = store.addBook({
    title: 'Cloud Control', author: 'Yoshua Bengio', path: 'gdrive:/Control/cloud.pdf',
    pageCount: 90, sizeBytes: 900_000
  });

  store.updateBook(deep, { publishedAt: '2021-05-01' });
  store.updateBook(robot, { publishedAt: '2019-02-01' });
  store.updateBook(cloud, { origin: 'remote', source: 'remote', remoteProvider: 'google-drive', remoteId: 'abc123' });
  store.assignBookCategories(deep, [neural.id]);
  store.assignBookCategories(robot, [robotics.id]);
  store.setBookTags(deep, ['deep learning', 'control']);
  store.setBookTags(robot, ['control']);
  store.saveProgress(deep, 100);

  return { store, query, ids: { ai: ai.id, neural: neural.id, robotics: robotics.id, deep, robot, note, cloud } };
}

test('the three sections partition the library without overlap', () => {
  const { query, ids } = seed();
  assert.equal(query.snapshot({ scope: 'offline' }).total, 3);
  assert.equal(query.snapshot({ scope: 'cloud' }).total, 1);
  assert.equal(query.snapshot({ scope: 'all' }).total, 4);

  const cloudRow = query.snapshot({ scope: 'cloud' }).rows[0];
  assert.equal(cloudRow.id, ids.cloud);
  assert.equal(cloudRow.scope, 'cloud');
  assert.equal(cloudRow.syncState, 'remote-only');
});

test('rows carry the canonical shape every view renders from', () => {
  const { query, ids } = seed();
  const row = query.snapshot({ scope: 'offline' }).rows.find((entry) => entry.id === ids.deep);
  assert.equal(row.docUid.startsWith('fbk-'), true);
  assert.equal(row.docType, 'document', 'a bare pdf is a document until metadata says otherwise');
  assert.equal(row.readingState, 'in-progress');
  assert.equal(row.progress, 0.25);
  assert.deepEqual(row.tags.sort(), ['control', 'deep learning']);
  assert.equal(row.year, 2021);
  assert.equal(row.syncState, 'local');
});

test('reading state is derived from progress and honours an explicit override', () => {
  const { store, query, ids } = seed();

  const stateOf = (id) => query.snapshot({ scope: 'all' }).rows.find((row) => row.id === id).readingState;
  assert.equal(stateOf(ids.note), 'unread');
  assert.equal(stateOf(ids.deep), 'in-progress');

  store.saveProgress(ids.robot, 200);
  assert.equal(stateOf(ids.robot), 'completed');

  store._db.prepare("UPDATE books SET reading_state = 'paused' WHERE id = ?").run(ids.deep);
  assert.equal(stateOf(ids.deep), 'paused');

  store._db.prepare("UPDATE books SET reading_state = 'archived' WHERE id = ?").run(ids.note);
  assert.equal(stateOf(ids.note), 'archived');

  assert.equal(query.snapshot({ filters: { readingState: 'paused' } }).rows.length, 1);
  assert.equal(query.snapshot({ filters: { readingState: 'archived' } }).rows.length, 1);
});

test('a category filter includes its descendants', () => {
  const { query, ids } = seed();
  const parent = query.snapshot({ scope: 'offline', filters: { categoryId: ids.ai } });
  assert.equal(parent.total, 1, 'Deep Learning is filed under a child category');

  const child = query.snapshot({ scope: 'offline', filters: { categoryId: ids.neural } });
  assert.equal(child.total, 1);

  const unrelated = query.snapshot({ scope: 'offline', filters: { categoryId: ids.robotics } });
  assert.equal(unrelated.total, 1);
  assert.equal(unrelated.rows[0].id, ids.robot);
});

test('search matches title, author, tags, and ranks a title match first', () => {
  const { query, ids } = seed();

  assert.equal(query.snapshot({ query: 'bengio', scope: 'all' }).total, 2);
  assert.equal(query.snapshot({ query: 'deep learning', scope: 'all' }).total, 1);
  assert.equal(query.snapshot({ query: 'control', scope: 'all' }).total, 3, 'two tags and one title');

  const store = createStore(':memory:');
  migrateExplorer(store._db);
  const service = createQueryService({ store });
  store.addBook({ title: 'Machine Learning', author: 'A Author', path: '/a.pdf' });
  store.addBook({ title: 'Learning to Learn', author: 'Learning Press', path: '/b.pdf' });
  const rows = service.snapshot({ query: 'learning' }).rows;
  assert.equal(rows[0].title, 'Machine Learning');
  assert.ok(ids);
});

test('sorting is whitelisted and undated documents sort last in both directions', () => {
  const { store, query } = seed();
  assert.equal(query.snapshot({ sort: 'published' }).rows[0].year, 2021);

  const asc = query.snapshot({ sort: 'published', order: 'asc' }).rows.map((row) => row.year);
  const desc = query.snapshot({ sort: 'published', order: 'desc' }).rows.map((row) => row.year);
  assert.equal(asc[0], 2019, 'the oldest dated document comes first');
  assert.equal(desc[0], 2021);
  assert.equal(asc[asc.length - 1], null, 'an undated document never claims to be oldest');
  assert.equal(desc[desc.length - 1], null);

  // An injected expression is ignored rather than compiled.
  const rows = query.snapshot({ scope: 'all', sort: 'title; DROP TABLE books' }).rows;
  assert.equal(rows.length, store.listAll({}).length);
  assert.equal(store.listAll({}).length, 4);
});

test('a search string is data, never syntax', () => {
  const { query } = seed();
  for (const probe of ["' OR 1=1 --", '%', '_', '"', 'NEAR(', '*']) {
    const result = query.snapshot({ query: probe });
    assert.equal(typeof result.total, 'number');
    assert.ok(result.total <= 4);
  }
  assert.equal(query.snapshot({ query: "' OR 1=1 --" }).total, 0);
});

test('facets count exactly what the list contains', () => {
  const { query } = seed();
  for (const scope of ['offline', 'cloud', 'all']) {
    const facets = query.facets({ scope });
    const listed = query.snapshot({ scope, limit: 1000 }).total;
    const summed = facets.totals.documents;
    assert.equal(summed, listed, `facet totals match the list for ${scope}`);
  }

  const offline = query.facets({ scope: 'offline' });
  const tagCount = offline.tags.find((tag) => tag.value === 'control');
  assert.equal(tagCount.count, 2);
  assert.equal(offline.formats.find((entry) => entry.value === 'pdf').count, 2);

  const filtered = query.facets({ scope: 'offline', filters: { tag: 'control' } });
  assert.equal(filtered.totals.documents, 2);
  const neural = filtered.categories.find((entry) => entry.name === 'Neural Networks');
  assert.ok(neural, 'facet counts follow the documents that matched');
  assert.equal(neural.count, 1);
});

test('timeline buckets by month on each axis and counts undated documents', () => {
  const { query } = seed();

  const published = query.timeline({ scope: 'all' });
  assert.equal(published.by, 'published');
  assert.deepEqual(published.buckets.map((bucket) => bucket.key), ['2021-05', '2019-02']);
  assert.equal(published.buckets[0].label, 'May 2021');
  assert.equal(published.buckets[0].documents.length, 1);
  assert.equal(published.undated, 2);

  const added = query.timeline({ scope: 'all', by: 'added' });
  assert.ok(added.buckets.length >= 1);
  assert.equal(added.undated, 0);

  const opened = query.timeline({ scope: 'all', by: 'opened' });
  assert.equal(opened.buckets.length, 1);
  assert.equal(opened.undated, 3);
});

test('the folder tree mirrors the real directory structure', () => {
  const { query } = seed();
  const { roots } = query.folders({ scope: 'all' });

  const paths = [];
  const walk = (nodes) => {
    for (const node of nodes) {
      paths.push(node.path);
      walk(node.children || []);
    }
  };
  walk(roots);

  assert.ok(paths.includes('/lib'));
  assert.ok(paths.includes('/lib/AI'));
  assert.ok(paths.includes('/lib/notes'));
  assert.ok(paths.includes('/lib/Robots'));

  const lib = roots.find((node) => node.path === '/lib');
  assert.equal(lib.bookCount, 0, 'no document sits directly in /lib');
  assert.equal(lib.totalCount, 3);
  const ai = lib.children.find((node) => node.path === '/lib/AI');
  assert.equal(ai.bookCount, 1);
});

test('the category tree rolls counts up and ignores the whole-library count', () => {
  const { query, ids } = seed();
  const { tree } = query.categories({ scope: 'offline' });
  const ai = tree.find((node) => node.id === ids.ai);
  assert.ok(ai);
  assert.equal(ai.count, 0, 'Deep Learning is filed under the child');
  assert.equal(ai.totalCount, 1);
  assert.equal(ai.children[0].name, 'Neural Networks');

  const cloudOnly = query.categories({ scope: 'cloud' });
  const total = cloudOnly.tree.reduce((sum, node) => sum + node.totalCount, 0);
  assert.equal(total, 0, 'a cloud-only library has no categorised documents here');
});

test('the fallback graph only draws edges the data supports', () => {
  const { query } = seed();
  const graph = query.graphFallback({ scope: 'all' });

  assert.ok(graph.nodes.length >= 3);
  const kinds = new Set(graph.edges.map((edge) => edge.kind));
  assert.ok(kinds.has('tag'), 'two documents share the tag "control"');
  assert.ok(kinds.has('author'), 'two documents share the author Bengio');
  assert.ok(!kinds.has('title'), 'no edge is derived from title words');

  const tagEdge = graph.edges.find((edge) => edge.kind === 'tag');
  assert.ok(tagEdge.weight >= 2);
});

test('a smart collection compiles to bound parameters and resolves descendants', () => {
  const { store, query, ids } = seed();

  const created = store._db.prepare(`
    INSERT INTO explorer_smart_collections (name, rule_json, sort_order)
    VALUES ('AI reading', ?, 99)
  `).run(JSON.stringify({ match: 'all', conditions: [
    { field: 'category', op: 'contains', value: 'Artificial Intelligence' },
    { field: 'readingState', op: 'in', value: ['in-progress', 'started'] }
  ] }));
  const id = Number(created.lastInsertRowid);

  const resolved = query.resolveSmartCollection(id);
  assert.ok(resolved);

  const result = query.snapshot({ scope: 'offline', filters: { smartCollectionId: id } });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].id, ids.deep);

  const compiled = compileRule(resolved.rule);
  assert.match(compiled.where, /\?/);
  assert.ok(!/'Artificial Intelligence'/.test(compiled.where), 'values are bound, not inlined');
  assert.ok(compiled.params.length >= 3);
});

test('an invalid rule is rejected with a reason', () => {
  assert.throws(() => compileRule({ match: 'all', conditions: [] }), /at least one condition/);
  assert.throws(() => compileRule({ match: 'all', conditions: [{ field: 'nonsense', op: 'eq', value: 'x' }] }), /Unknown condition field/);
  assert.throws(() => compileRule({ match: 'all', conditions: [{ field: 'year', op: 'between', value: 2020 }] }), /between/);
  assert.throws(() => compileRule({ match: 'all', conditions: [{ field: 'notesMin', op: 'gte', value: 'many' }] }), /number/);
});

test('the seeded smart collections are real, counted, and not hardcoded views', () => {
  const { query } = seed();
  const collections = query.smartCollections();
  assert.equal(collections.length, 9);
  const names = collections.map((entry) => entry.name);
  assert.ok(names.includes('Unread Papers'));
  assert.ok(names.includes('Currently Reading'));
  assert.ok(names.includes('Most Referenced'));
  for (const collection of collections) {
    assert.equal(typeof collection.count, 'number');
    assert.ok(collection.rule && Array.isArray(collection.rule.conditions));
  }
  const reading = collections.find((entry) => entry.name === 'Currently Reading');
  assert.equal(reading.count, 1, 'Deep Learning is in progress');
});

test('deleted documents leave every view', () => {
  const { store, query, ids } = seed();
  store._db.prepare('UPDATE books SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), ids.deep);

  assert.equal(query.snapshot({ scope: 'offline' }).total, 2);
  assert.equal(query.snapshot({ scope: 'all' }).total, 3);
  assert.equal(query.facets({ scope: 'all' }).totals.documents, 3);
  const graph = query.graphFallback({ scope: 'all' });
  assert.ok(!graph.nodes.some((node) => node.bookId === ids.deep));
});

test('snapshot is windowed and clamps its limits', () => {
  const { query } = seed();
  const page = query.snapshot({ scope: 'all', limit: 2, offset: 0 });
  assert.equal(page.rows.length, 2);
  assert.equal(page.total, 4);

  const second = query.snapshot({ scope: 'all', limit: 2, offset: 2 });
  assert.equal(second.rows.length, 2);
  assert.notEqual(page.rows[0].id, second.rows[0].id);

  assert.equal(query.snapshot({ limit: 0 }).rows.length, 1);
  assert.equal(query.snapshot({ limit: 99999 }).limit, 1000);
});
