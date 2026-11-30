const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store');
const { createFolderWatcher } = require('../main/folder-watcher');

function createTestEnv(prefix = 'flipbook-watcher-') {
  const rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const dbPath = path.join(rootDir, 'flipbook.db');
  const watchDir = path.join(rootDir, 'watched');
  fs.mkdirSync(watchDir, { recursive: true });

  const store = createStore(dbPath);

  function importOne(filePath) {
    const resolved = path.resolve(filePath);
    const existing = store.resolveBookForFile({ path: resolved });
    if (existing) {
      return { book: existing, reused: true, reason: null };
    }
    const stat = fs.statSync(resolved);
    const id = store.addBook({
      title: path.basename(resolved, path.extname(resolved)),
      path: resolved,
      sizeBytes: stat.size,
      pageCount: 1,
      format: path.extname(resolved).slice(1).toLowerCase() || 'pdf'
    });
    return { book: store.getBook(id), reused: false, reason: null };
  }

  return {
    rootDir,
    watchDir,
    store,
    importOne,
    cleanup() {
      try {
        store.getDb().close();
      } catch (_) {}
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  };
}

function writeDummyPdf(filePath, content = '%PDF-1.4\n%dummy\n') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function waitFor(predicate, { timeoutMs = 5000, intervalMs = 50 } = {}) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    function check() {
      const val = predicate();
      if (val) {
        resolve(val);
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(check, intervalMs);
    }
    check();
  });
}

test('ensureWatchedCollection creates and reuses watched collection', () => {
  const env = createTestEnv();
  try {
    const col = env.store.ensureWatchedCollection({
      name: 'Research Papers',
      path: env.watchDir
    });
    assert.ok(col && col.id != null);
    assert.equal(col.name, 'Research Papers');
    assert.equal(col.kind, 'collection');
    assert.equal(col.path, env.watchDir);

    const same = env.store.ensureWatchedCollection({
      name: 'Ignored Name',
      path: env.watchDir
    });
    assert.equal(same.id, col.id);

    const listed = env.store.listWatchedCollections();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, col.id);
  } finally {
    env.cleanup();
  }
});

test('watchCollection imports existing PDFs, auto-imports new and nested PDFs without duplicates, and unwatchCollection/stopAll stop watching', async () => {
  const env = createTestEnv();
  const addedEvents = [];
  const errors = [];

  const watcher = createFolderWatcher({
    store: env.store,
    importOne: env.importOne,
    onBooksAdded(payload) {
      addedEvents.push(payload);
    },
    onError(err) {
      errors.push(err);
    }
  });

  try {
    // 1. Seed existing PDF before watching
    const existingPdf = path.join(env.watchDir, 'existing.pdf');
    writeDummyPdf(existingPdf, '%PDF-1.4\n%existing\n');

    const col = env.store.ensureWatchedCollection({
      name: 'Watched Library',
      path: env.watchDir
    });
    assert.ok(col && col.id != null);

    // 2. watchCollection imports existing PDFs and assigns folder_id = col.id
    await watcher.watchCollection(col);
    assert.equal(errors.length, 0);

    let books = env.store.listBooks({});
    assert.equal(books.length, 1);
    assert.equal(books[0].path, existingPdf);
    assert.equal(books[0].folder_id, col.id);
    assert.equal(addedEvents.length, 1);
    assert.equal(addedEvents[0].collection.id, col.id);
    assert.equal(addedEvents[0].books.length, 1);
    assert.equal(addedEvents[0].books[0].path, existingPdf);

    // 3. Drop a new PDF at root and another inside a nested subfolder while watched
    const newPdf = path.join(env.watchDir, 'dropped.pdf');
    const nestedPdf = path.join(env.watchDir, 'nested', 'deep', 'nested-book.pdf');
    writeDummyPdf(newPdf, '%PDF-1.4\n%dropped\n');
    writeDummyPdf(nestedPdf, '%PDF-1.4\n%nested\n');

    await waitFor(() => {
      const current = env.store.listBooks({});
      const paths = new Set(current.map((b) => b.path));
      return paths.has(newPdf) && paths.has(nestedPdf) && addedEvents.length >= 2;
    });

    books = env.store.listBooks({});
    assert.equal(books.length, 3, 'should have 3 books total without duplicating existing.pdf');
    for (const b of books) {
      assert.equal(b.folder_id, col.id, `expected folder_id ${col.id} for ${b.path}`);
    }

    const totalAddedViaEvents = addedEvents.reduce((sum, ev) => sum + ev.books.length, 0);
    assert.equal(totalAddedViaEvents, 3, 'onBooksAdded should report each newly imported book once');

    // 4. unwatchCollection stops watching so subsequent files are not auto-imported
    const eventsBeforeUnwatch = addedEvents.length;
    watcher.unwatchCollection(col.id);

    const postUnwatchPdf = path.join(env.watchDir, 'after-unwatch.pdf');
    writeDummyPdf(postUnwatchPdf, '%PDF-1.4\n%after-unwatch\n');

    // Wait longer than DEBOUNCE_MS (600ms) to confirm no sync fires
    await new Promise((r) => setTimeout(r, 900));

    books = env.store.listBooks({});
    assert.equal(books.length, 3, 'no new books should be auto-imported after unwatchCollection');
    assert.equal(addedEvents.length, eventsBeforeUnwatch);

    // 5. Re-watch and then stopAll cleans up cleanly
    await watcher.watchCollection(col);
    books = env.store.listBooks({});
    assert.equal(books.length, 4, 're-watching syncs files added while unwatched');
    assert.equal(books.find((b) => b.path === postUnwatchPdf).folder_id, col.id);

    const eventsBeforeStopAll = addedEvents.length;
    watcher.stopAll();

    const postStopAllPdf = path.join(env.watchDir, 'after-stopall.pdf');
    writeDummyPdf(postStopAllPdf, '%PDF-1.4\n%after-stopall\n');

    await new Promise((r) => setTimeout(r, 900));

    books = env.store.listBooks({});
    assert.equal(books.length, 4, 'no new books should be auto-imported after stopAll');
    assert.equal(addedEvents.length, eventsBeforeStopAll);
    assert.equal(errors.length, 0);
  } finally {
    watcher.stopAll();
    env.cleanup();
  }
});
