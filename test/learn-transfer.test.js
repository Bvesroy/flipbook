// test/learn-transfer.test.js
// Versioned Learn bundles: export → validate → import, ordering and missing books.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const { createLearnStore } = require(path.join(ROOT, 'main', 'learn', 'store.js'));
const { createLearnTransfer } = require(path.join(ROOT, 'main', 'learn', 'transfer.js'));

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL, author TEXT, path TEXT NOT NULL, cover_path TEXT,
      page_count INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_opened_at TEXT, last_page INTEGER, format TEXT NOT NULL DEFAULT 'pdf',
      origin TEXT NOT NULL DEFAULT 'local'
    );
  `);
  const insert = db.prepare('INSERT INTO books (title, author, path, page_count) VALUES (?, ?, ?, ?)');
  insert.run('Orbital Mechanics', 'A', '/books/orbital.pdf', 120);
  insert.run('Rocket Propulsion', 'B', '/books/propulsion.pdf', 240);
  insert.run('Aerodynamics', 'C', '/books/aero.pdf', 180);
  return db;
}

test('a course bundle round-trips with its order and completion state', () => {
  const covers = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-covers-'));
  const sourceDb = makeDb();
  const source = createLearnStore({ db: sourceDb });
  const transfer = createLearnTransfer({ learn: source, coversDir: covers });
  const course = source.createCourse({ title: 'Rocket Science', coverPreset: 'orbit' });
  source.addBooksToCourse(course.id, [1, 2, 3]);
  source.reorderCourseBooks(course.id, [2, 3, 1]);
  source.setBookCompleted('course', course.id, 3, true);

  const bundle = transfer.exportCourse(course.id);
  assert.strictEqual(bundle.format, 'FLIPBOOK_LEARN');
  assert.strictEqual(bundle.scope, 'course');
  assert.deepStrictEqual(
    bundle.data.courses[0].books.map((b) => b.book.title),
    ['Rocket Propulsion', 'Aerodynamics', 'Orbital Mechanics']
  );

  const targetDb = makeDb();
  const target = createLearnStore({ db: targetDb });
  const targetTransfer = createLearnTransfer({ learn: target, coversDir: covers });
  const report = targetTransfer.importBundle(bundle);
  assert.strictEqual(report.booksLinked, 3);
  assert.strictEqual(report.booksMissing.length, 0);
  const imported = target.listCourses()[0];
  const detail = target.getCourse(imported.id);
  assert.deepStrictEqual(
    detail.books.map((b) => b.book.title),
    ['Rocket Propulsion', 'Aerodynamics', 'Orbital Mechanics']
  );
  assert.strictEqual(detail.books[1].completed, true, 'completion survives the round trip');
  sourceDb.close();
  targetDb.close();
});

test('a tampered bundle is rejected before it writes anything', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const transfer = createLearnTransfer({ learn });
  const bundle = transfer.exportAll();
  bundle.data.folders.push({ key: 'folder_x', name: 'Injected' });
  assert.throws(() => transfer.importBundle(bundle), /checksum/);
  assert.strictEqual(learn.listFolders().length, 0);
  db.close();
});

test('missing books are reported and never invented', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const transfer = createLearnTransfer({ learn });
  const bundle = transfer.exportAll();
  bundle.data.folders = [
    {
      key: 'folder_1',
      name: 'Missing',
      parentKey: null,
      books: [{ position: 0, book: { key: 'gone', title: 'Not In This Library', path: '/nope.pdf', pageCount: 10 } }]
    }
  ];
  bundle.data.courses = [];
  bundle.data.categories = [];
  bundle.data.progress = [];
  const { digest } = require(path.join(ROOT, 'main', 'learn', 'transfer.js'));
  bundle.checksum = digest(bundle.data);
  const report = transfer.importBundle(bundle);
  assert.strictEqual(report.booksMissing.length, 1);
  assert.strictEqual(report.booksMissing[0].title, 'Not In This Library');
  assert.strictEqual(learn.listFolders()[0].bookCount, 0);
  db.close();
});

test('importing the same bundle twice reuses folders and courses', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const transfer = createLearnTransfer({ learn });
  const folder = learn.createFolder({ name: 'Particle Physics' });
  learn.addBooksToFolder(folder.id, [1, 2]);
  const course = learn.createCourse({ title: 'Quantum Mechanics' });
  learn.addBooksToCourse(course.id, [1]);
  const bundle = transfer.exportAll();
  const report = transfer.importBundle(bundle);
  assert.strictEqual(report.created.folders, 0);
  assert.strictEqual(report.created.courses, 0);
  assert.strictEqual(report.reused.folders, 1);
  assert.strictEqual(learn.listFolders().length, 1);
  assert.strictEqual(learn.listCourses().length, 1);
  assert.strictEqual(learn.listFolders()[0].bookCount, 2, 'no duplicate membership rows');
  db.close();
});
