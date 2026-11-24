// test/learn-store.test.js
// Learn persistence: categories, nested folders, courses, ordering, progress.
//
// Run with:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test test/learn-store.test.js
//
// Every assertion is about what the next launch reads back from SQLite, not
// about source text.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const { createLearnStore } = require(path.join(ROOT, 'main', 'learn', 'store.js'));

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      author TEXT,
      path TEXT NOT NULL,
      cover_path TEXT,
      page_count INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_opened_at TEXT,
      last_page INTEGER,
      format TEXT NOT NULL DEFAULT 'pdf',
      origin TEXT NOT NULL DEFAULT 'local'
    );
  `);
  const insert = db.prepare(
    'INSERT INTO books (title, author, path, page_count, last_page, last_opened_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insert.run('Introduction to Particle Physics', 'A. Author', '/books/particle.pdf', 100, 20, '2026-01-01T10:00:00.000Z');
  insert.run('Quantum Field Theory', 'B. Author', '/books/qft.pdf', 200, null, null);
  insert.run('Standard Model', 'C. Author', '/books/sm.pdf', 50, 50, '2026-01-02T10:00:00.000Z');
  insert.run('Rocket Propulsion', 'D. Author', '/books/rocket.pdf', 300, 30, null);
  return db;
}

test('folders nest, roll up counts and never delete a book', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const parent = learn.createFolder({ name: 'Particle Physics', icon: 'atom' });
  const child = learn.createFolder({ name: 'Standard Model Papers', parentId: parent.id });
  assert.strictEqual(child.parentId, parent.id);

  learn.addBooksToFolder(parent.id, [1, 2]);
  learn.addBooksToFolder(child.id, [3]);
  const folders = learn.listFolders();
  const parentRow = folders.find((f) => f.id === parent.id);
  assert.strictEqual(parentRow.directBookCount, 2);
  assert.strictEqual(parentRow.totalBooks, 3, 'a parent folder counts its descendants');
  assert.strictEqual(folders.find((f) => f.id === child.id).depth, 1);

  const before = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
  const result = learn.deleteFolder(parent.id);
  const after = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
  assert.strictEqual(after, before, 'deleting a folder must not delete source books');
  assert.strictEqual(result.deletedFolders, 2, 'sub-folders are deleted with the parent');
  assert.strictEqual(result.unlinkedBooks, 3);
  assert.strictEqual(learn.listFolders().length, 0);
  db.close();
});

test('a folder cannot be moved inside its own descendant', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const root = learn.createFolder({ name: 'Root' });
  const branch = learn.createFolder({ name: 'Branch', parentId: root.id });
  const leaf = learn.createFolder({ name: 'Leaf', parentId: branch.id });
  assert.throws(() => learn.updateFolder(root.id, { parentId: leaf.id }), /own sub-folders/);
  db.close();
});

test('course book order persists exactly as dropped', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const course = learn.createCourse({ title: 'Particle Physics — Beginner to Advanced' });
  learn.addBooksToCourse(course.id, [1, 2, 3]);
  learn.reorderCourseBooks(course.id, [3, 1, 2]);

  const reopened = createLearnStore({ db });
  const list = reopened.getCourse(course.id).books;
  assert.deepStrictEqual(
    list.map((entry) => entry.bookId),
    [3, 1, 2]
  );
  assert.deepStrictEqual(
    list.map((entry) => entry.position),
    [0, 1, 2]
  );

  // Reordering a subset keeps unnamed books after the ordered block without
  // leaving duplicate positions behind.
  reopened.reorderCourseBooks(course.id, [2]);
  const after = reopened.getCourse(course.id).books.map((entry) => entry.bookId);
  assert.strictEqual(after[0], 2);
  assert.strictEqual(new Set(after).size, 3);
  db.close();
});

test('the same book can live in several courses without duplication', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const a = learn.createCourse({ title: 'Course A' });
  const b = learn.createCourse({ title: 'Course B' });
  learn.addBooksToCourse(a.id, [1, 2]);
  learn.addBooksToCourse(b.id, [1]);

  const books = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
  assert.strictEqual(books, 4, 'adding a book to a course never creates a book row');
  assert.strictEqual(learn.getCourse(a.id).books.length, 2);
  assert.strictEqual(learn.getCourse(b.id).books.length, 1);
  db.close();
});

test('completion and reader progress both move the same course percentage', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const course = learn.createCourse({ title: 'Rocket Science — Complete Learning Path' });
  learn.addBooksToCourse(course.id, [1, 2, 4]);
  // Book 1 is at page 20/100, book 2 has never been opened, book 4 at 30/300.
  let progress = learn.progressFor('course', course.id);
  assert.strictEqual(progress.total, 3);
  assert.ok(Math.abs(progress.percent - (0.2 + 0 + 0.1) / 3) < 1e-9);

  learn.setBookCompleted('course', course.id, 2, true);
  progress = learn.progressFor('course', course.id);
  assert.strictEqual(progress.completed, 1);
  assert.strictEqual(progress.remaining, 2);

  // The reader reports a new page for book 4: progress rises without a second
  // row or a duplicated book.
  learn.noteBookProgress(4, 150);
  const after = learn.getCourse(course.id).books.find((entry) => entry.bookId === 4);
  assert.ok(Math.abs(after.percent - 0.5) < 1e-9);
  assert.strictEqual(after.completed, false);

  // A manual completion is never undone by a page save.
  learn.noteBookProgress(2, 10);
  assert.strictEqual(learn.getCourse(course.id).books.find((e) => e.bookId === 2).completed, true);
  db.close();
});

test('categories group folders, courses and books and reorder', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const science = learn.createCategory({ name: 'Science & Physics', icon: 'atom', color: '#4c6ef5' });
  const ai = learn.createCategory({ name: 'Artificial Intelligence', icon: 'cpu' });
  learn.createFolder({ name: 'Particle Physics', categoryId: science.id });
  learn.createCourse({ title: 'Quantum Mechanics 101', categoryId: science.id });
  learn.addBooksToCategory(science.id, [1, 2]);

  const list = learn.listCategories();
  const row = list.find((c) => c.id === science.id);
  assert.strictEqual(row.bookCount, 2);
  assert.strictEqual(row.folderCount, 1);
  assert.strictEqual(row.courses, 1);

  learn.reorderCategories([ai.id, science.id]);
  assert.deepStrictEqual(
    learn.listCategories().map((c) => c.name),
    ['Artificial Intelligence', 'Science & Physics']
  );
  learn.deleteCategory(science.id);
  assert.strictEqual(learn.listFolders().length, 1, 'folders survive their category');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM books').get().n, 4);
  db.close();
});

test('dashboard reports continue-learning and totals from live rows', () => {
  const db = makeDb();
  const learn = createLearnStore({ db });
  const course = learn.createCourse({ title: 'Artificial Intelligence' });
  learn.addBooksToCourse(course.id, [1, 2]);
  learn.touch('course', course.id);
  const snapshot = learn.dashboardSummary();
  assert.strictEqual(snapshot.courses.length, 1);
  assert.strictEqual(snapshot.courses[0].progress.total, 2);
  assert.ok(snapshot.continueLearning.some((item) => item.type === 'course' && item.id === course.id));
  assert.strictEqual(snapshot.stats.books, 4);
  assert.strictEqual(snapshot.recentlyAdded.length, 4);
  db.close();
});
