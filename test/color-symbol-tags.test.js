const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store');

function makeTempDb(prefix = 'flipbook-tags-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, dbPath: path.join(dir, 'library.db') };
}

test('tag CRUD (createTag, listTags, updateTag, deleteTag) persists color and icon on temp SQLite DB', () => {
  const { dir, dbPath } = makeTempDb();
  const store = createStore(dbPath);
  try {
    const t1 = store.createTag({ name: 'Research', color: 'indigo', icon: 'microscope' });
    assert.ok(t1 && t1.id > 0);
    assert.equal(t1.name, 'Research');
    assert.equal(t1.color, 'indigo');
    assert.equal(t1.icon, 'microscope');

    const t2 = store.createTag({ name: 'Systems', color: 'emerald', icon: 'cpu' });
    assert.ok(t2 && t2.id > 0);
    assert.notEqual(t1.id, t2.id);

    // Creating with existing name updates color & icon
    const t1Updated = store.createTag({ name: 'Research', color: 'violet', icon: 'flask' });
    assert.equal(t1Updated.id, t1.id);
    assert.equal(t1Updated.color, 'violet');
    assert.equal(t1Updated.icon, 'flask');

    const list = store.listTags();
    assert.equal(list.length, 2);
    const research = list.find((t) => t.id === t1.id);
    assert.deepEqual(research, {
      id: t1.id,
      name: 'Research',
      color: 'violet',
      icon: 'flask',
      bookCount: 0
    });

    const renamed = store.updateTag(t2.id, { name: 'Distributed Systems', color: 'amber', icon: 'sparkles' });
    assert.deepEqual(renamed, {
      id: t2.id,
      name: 'Distributed Systems',
      color: 'amber',
      icon: 'sparkles'
    });

    assert.equal(store.updateTag(99999, { name: 'Missing' }), null);

    assert.equal(store.deleteTag(t2.id), true);
    assert.equal(store.deleteTag(t2.id), false);
    assert.equal(store.listTags().length, 1);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('setBookTags, getBookTags, addBookTag, removeBookTag, and deleteTag maintain book_tags links and counts', () => {
  const { dir, dbPath } = makeTempDb();
  const store = createStore(dbPath);
  try {
    const book1 = store.addBook({ title: 'Book One', path: '/b1.pdf', pageCount: 100, sizeBytes: 1024 });
    const book2 = store.addBook({ title: 'Book Two', path: '/b2.epub', pageCount: 50, sizeBytes: 512, format: 'epub' });

    const aiTag = store.createTag({ name: 'AI', color: 'rose', icon: 'brain' });
    const mathTag = store.createTag({ name: 'Math', color: 'sky', icon: 'compass' });
    const favTag = store.createTag({ name: 'Must Read', color: 'amber', icon: 'star' });

    const assignedNames = store.setBookTags(book1, [aiTag.id, mathTag.id]);
    assert.deepEqual(assignedNames.slice().sort(), ['AI', 'Math']);
    const b1Details = store.getBookTags(book1);
    assert.equal(b1Details.length, 2);
    assert.deepEqual(
      b1Details.map((t) => ({ id: t.id, name: t.name, color: t.color, icon: t.icon })),
      [
        { id: aiTag.id, name: 'AI', color: 'rose', icon: 'brain' },
        { id: mathTag.id, name: 'Math', color: 'sky', icon: 'compass' }
      ]
    );

    assert.equal(store.getBookTags(book1).length, 2);
    assert.equal(store.getBookTags(book2).length, 0);

    // Replace book1 tags with favTag + aiTag
    store.setBookTags(book1, [favTag.id, aiTag.id]);
    const b1Tags = store.getBookTags(book1);
    assert.deepEqual(b1Tags.map((t) => t.name).sort(), ['AI', 'Must Read']);

    // Add and remove tag on book2
    store.addBookTag(book2, aiTag.id);
    assert.deepEqual(store.getBookTags(book2).map((t) => t.name), ['AI']);

    let counts = new Map(store.listTags().map((t) => [t.name, t.bookCount]));
    assert.equal(counts.get('AI'), 2);
    assert.equal(counts.get('Math'), 0);
    assert.equal(counts.get('Must Read'), 1);

    store.removeBookTag(book2, aiTag.id);
    assert.equal(store.getBookTags(book2).length, 0);

    // Deleting aiTag removes its book_tags link from book1
    assert.equal(store.deleteTag(aiTag.id), true);
    assert.deepEqual(store.getBookTags(book1).map((t) => t.name), ['Must Read']);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migrates legacy tags table without color and icon columns cleanly', () => {
  const { dir, dbPath } = makeTempDb('flipbook-tag-migrate-');
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      path TEXT NOT NULL,
      page_count INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      format TEXT NOT NULL DEFAULT 'pdf'
    );
    CREATE TABLE tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );
    CREATE TABLE book_tags (
      book_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (book_id, tag_id)
    );
    INSERT INTO books (title, path) VALUES ('Legacy Book', '/legacy.pdf');
    INSERT INTO tags (name) VALUES ('LegacyTag');
    INSERT INTO book_tags (book_id, tag_id) VALUES (1, 1);
  `);
  raw.close();

  const store = createStore(dbPath);
  try {
    const tags = store.listTags();
    assert.equal(tags.length, 1);
    assert.equal(tags[0].name, 'LegacyTag');
    assert.equal(tags[0].color, 'slate');
    assert.equal(tags[0].icon, 'tag');
    assert.equal(tags[0].bookCount, 1);

    const bookTags = store.getBookTags(1);
    assert.equal(bookTags.length, 1);
    assert.equal(bookTags[0].color, 'slate');
    assert.equal(bookTags[0].icon, 'tag');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
