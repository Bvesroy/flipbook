// test/folder-extract.test.js
//
// Engine tests for folder PDF extraction. Real temp directories, injected
// importers/resolver, and a real in-memory store so category assertions
// exercise genuine store methods. No Electron APIs.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const { extractFolderBooks } = require('../main/folder-extract.js');

function tmpDir(prefix = 'flipbook-folder-extract-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePdf(dir, name) {
  const full = path.join(dir, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, '%PDF-1.4\n');
  return full;
}

function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

// Real store, but folder fixtures are supplied by the test. Category/book
// methods stay genuine because the wrapper delegates through the prototype.
function withFolders(folders) {
  const real = createStore(':memory:');
  const store = Object.create(real);
  store.listRootFolders = () => folders;
  return store;
}

function addLibraryBook(store, title, extra = {}) {
  const id = store.addBook({
    title,
    path: extra.path || path.join('/flipbook-library', `${title}.pdf`)
  });
  if (extra.remoteId || extra.remoteProvider || extra.remoteUrl) {
    store.updateBook(id, {
      remoteId: extra.remoteId,
      remoteProvider: extra.remoteProvider,
      remoteUrl: extra.remoteUrl
    });
  }
  return store.getBook(id);
}

test('local PDFs (top-level and nested) become real imported rows; folder link and source files survive; both books are categorized under the folder name', async () => {
  const root = tmpDir();
  const top = writePdf(root, 'Alpha.pdf');
  const nested = writePdf(root, 'Nested/Deep.pdf');
  try {
    const store = withFolders([{ id: 1, name: 'Research', kind: 'local', path: root }]);
    const calls = [];
    const importLocal = async (p) => {
      calls.push(p);
      const title = path.basename(p, path.extname(p));
      return { book: addLibraryBook(store, title), reason: null, reused: false };
    };

    const report = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.ok(report, 'a report is returned');
    assert.deepEqual(
      Object.keys(report.totals).sort(),
      ['categorized', 'discovered', 'failed', 'folders', 'imported', 'limitsHit', 'reused'],
      'all total counters are present'
    );
    assert.equal(report.totals.folders, 1);
    assert.equal(report.totals.discovered, 2);
    assert.equal(report.totals.imported, 2);
    assert.equal(report.totals.reused, 0);
    assert.equal(report.totals.failed, 0);
    assert.equal(report.totals.categorized, 2);
    assert.equal(report.truncated, false);

    assert.deepEqual(
      calls.map((p) => path.resolve(p)).sort(),
      [top, nested].map((p) => path.resolve(p)).sort(),
      'both PDFs reach the injected importer exactly once'
    );
    assert.equal(report.imported.length, 2);
    assert.deepEqual(report.imported.map((b) => b.title).sort(), ['Alpha', 'Deep']);
    assert.equal(report.reused.length, 0);
    assert.equal(report.failed.length, 0);
    assert.equal(report.folders.length, 1);

    assert.equal(store.listRootFolders().length, 1, 'the folder link is not removed');
    assert.equal(store.listRootFolders()[0].name, 'Research');
    assert.ok(fs.existsSync(top) && fs.existsSync(nested), 'source files are not moved or deleted');

    const category = store.getCategoryByNameAndParent('Research', null);
    assert.ok(category, 'a root category named after the folder is created');
    assert.equal(category.name, 'Research');
    assert.equal(category.source, 'user');
    assert.equal(
      String(report.folders[0].categoryId),
      String(category.id),
      'the folder entry carries the category id'
    );
    for (const book of report.imported) {
      const cats = store.getBookCategories(book.id);
      assert.ok(
        cats.some((c) => String(c.id) === String(category.id)),
        `${book.title} is assigned to the folder category`
      );
    }
  } finally {
    cleanup(root);
  }
});

test('a PDF already present by canonical path is not imported; a re-run counts reused results as reused without duplicating rows or category links', async () => {
  const root = tmpDir();
  const already = writePdf(root, 'Already.pdf');
  const fresh = writePdf(root, 'Fresh.pdf');
  try {
    const store = withFolders([{ id: 7, name: 'Library', kind: 'local', path: root }]);

    // Seed an existing row using an alternate spelling of the same path.
    const seededId = store.addBook({
      title: 'Already',
      path: path.join(root, 'Nested', '..', 'Already.pdf')
    });
    assert.equal(typeof seededId, 'number');

    const firstCalls = [];
    const importLocal = async (p) => {
      firstCalls.push(p);
      const title = path.basename(p, path.extname(p));
      return { book: addLibraryBook(store, title), reason: null, reused: false };
    };

    const first = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.equal(first.totals.discovered, 2);
    assert.deepEqual(
      firstCalls.map((p) => path.resolve(p)),
      [path.resolve(fresh)],
      'the already-indexed PDF is skipped by canonical path'
    );
    assert.equal(first.totals.imported, 1);
    assert.equal(store.listAll().length, 2, 'no duplicate row is created');
    assert.equal(
      store.getBookCategories(seededId).filter((c) => c.name === 'Library').length,
      1,
      'the pre-existing row is categorized once'
    );

    // Second run: real importers copy into the library, so source paths are
    // still "new" here and importLocal reports the existing row as reused.
    const reuseLocal = async () => ({ book: store.getBook(seededId), reason: null, reused: true });
    const second = await extractFolderBooks({ store, importLocal: reuseLocal, now: () => 0 });

    assert.equal(second.totals.imported, 0, 'a reused result is never counted as imported');
    assert.ok(second.totals.reused >= 1, 're-running reports already-present rows as reused');
    assert.ok(
      second.reused.some((b) => b.id === seededId),
      'the already-present row is reported as reused'
    );
    assert.equal(second.totals.failed, 0);
    assert.equal(store.listAll().length, 2, 're-running adds no book rows');
    assert.equal(
      store.getBookCategories(seededId).filter((c) => c.name === 'Library').length,
      1,
      'the category link is additive/idempotent'
    );
    assert.equal(store.listRootFolders().length, 1, 'the folder link is still present');
    assert.ok(store.getCategoryByNameAndParent('Library', null), 'one category named after the folder exists');
  } finally {
    cleanup(root);
  }
});

test('non-PDF files and dotfiles are skipped and a symlink cycle neither duplicates a PDF nor hangs', async () => {
  const root = tmpDir();
  writePdf(root, 'Alpha.pdf');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'text');
  fs.writeFileSync(path.join(root, 'picture.png'), 'image');
  fs.writeFileSync(path.join(root, '.secret.pdf'), '%PDF-1.4\n');
  fs.writeFileSync(path.join(root, '.DS_Store'), 'junk');
  fs.symlinkSync(root, path.join(root, 'Loop'), 'dir');
  try {
    const store = withFolders([{ id: 3, name: 'Cycle', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, path.extname(p))),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.equal(report.totals.discovered, 1, 'only the one real PDF is discovered');
    assert.equal(report.totals.imported, 1);
    assert.deepEqual(report.imported.map((b) => b.title), ['Alpha']);
    assert.equal(report.totals.failed, 0);
    assert.equal(report.truncated, false, 'a cycle is not a cap');
    assert.equal(store.listAll().length, 1);
  } finally {
    cleanup(root);
  }
});

test('a throwing importLocal is isolated: that file is reported with a message while other PDFs still import and no error escapes', async () => {
  const root = tmpDir();
  writePdf(root, 'Good One.pdf');
  writePdf(root, 'Bad One.pdf');
  writePdf(root, 'Good Two.pdf');
  try {
    const store = withFolders([{ id: 4, name: 'Mixed', kind: 'local', path: root }]);
    const importLocal = async (p) => {
      const name = path.basename(p);
      if (name === 'Bad One.pdf') throw new Error('encrypted PDF cannot be read');
      return { book: addLibraryBook(store, path.basename(p, '.pdf')), reason: null, reused: false };
    };

    const report = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.equal(report.totals.failed, 1);
    assert.equal(report.failed.length, 1);
    const failure = report.failed[0];
    assert.equal(String(failure.folderId), '4');
    assert.equal(failure.folderName, 'Mixed');
    assert.equal(failure.name, 'Bad One.pdf');
    assert.match(failure.path, /Bad One\.pdf$/);
    assert.match(failure.message, /encrypted PDF cannot be read/);

    assert.equal(report.totals.imported, 2);
    assert.deepEqual(report.imported.map((b) => b.title).sort(), ['Good One', 'Good Two']);
    assert.equal(report.totals.categorized, 2, 'only succeeded books are categorized');
    assert.equal(store.listAll().length, 2);
    assert.ok(store.getCategoryByNameAndParent('Mixed', null), 'the folder category still exists');
  } finally {
    cleanup(root);
  }
});

test('importLocal returning { book: null, reason } lands in report.failed with that reason', async () => {
  const root = tmpDir();
  writePdf(root, 'Rejected.pdf');
  writePdf(root, 'Accepted.pdf');
  try {
    const store = withFolders([{ id: 9, name: 'Reasons', kind: 'local', path: root }]);
    const importLocal = async (p) => {
      if (path.basename(p) === 'Rejected.pdf') {
        return { book: null, reason: 'scanned image, no text layer', reused: false };
      }
      return { book: addLibraryBook(store, 'Accepted'), reason: null, reused: false };
    };

    const report = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.equal(report.totals.failed, 1);
    assert.equal(report.failed[0].name, 'Rejected.pdf');
    assert.match(report.failed[0].message, /no text layer/);
    assert.equal(report.totals.imported, 1);
    assert.deepEqual(report.imported.map((b) => b.title), ['Accepted']);
  } finally {
    cleanup(root);
  }
});

test('a cloud folder walks readable PDFs recursively, imports them remotely, and dedupes by provider:remoteId against existing rows', async () => {
  const rootFolder = {
    id: 5,
    name: 'Drive',
    kind: 'cloud',
    provider: 'gdrive',
    remoteId: 'root-cloud',
    remote_id: 'root-cloud'
  };
  const sub = { remoteId: 'sub-1', remote_id: 'sub-1', id: 'sub-1', name: 'Sub' };
  const files = {
    'root-cloud': [
      { remoteId: 'pdf-1', remote_id: 'pdf-1', id: 'pdf-1', name: 'Paper.pdf', readable: true, url: 'https://drive.google.com/uc?id=pdf-1' },
      { remoteId: 'locked-1', remote_id: 'locked-1', id: 'locked-1', name: 'Locked.pdf', readable: false, url: 'https://drive.google.com/uc?id=locked-1' },
      { remoteId: 'pdf-dup', remote_id: 'pdf-dup', id: 'pdf-dup', name: 'Duplicate.pdf', readable: true, url: 'https://drive.google.com/uc?id=pdf-dup' }
    ],
    'sub-1': [
      { remoteId: 'pdf-2', remote_id: 'pdf-2', id: 'pdf-2', name: 'Nested.pdf', readable: true, url: 'https://drive.google.com/uc?id=pdf-2' }
    ]
  };
  const listings = {
    'root-cloud': { state: 'ok', name: 'Drive', files: files['root-cloud'], folders: [sub] },
    'sub-1': { state: 'ok', name: 'Sub', files: files['sub-1'], folders: [] }
  };
  const resolve = async (f) => {
    const key = f && (f.remote_id || f.remoteId || f.id);
    return listings[key] || { state: 'ok', files: [], folders: [] };
  };

  const store = withFolders([rootFolder]);
  addLibraryBook(store, 'Cloud import', {
    remoteId: 'pdf-dup',
    remoteProvider: 'gdrive',
    remoteUrl: 'https://drive.google.com/uc?id=pdf-dup'
  });

  const calls = [];
  const importRemote = async ({ url, provider, remoteId, titleHint }) => {
    calls.push({ url, provider, remoteId, titleHint });
    const book = addLibraryBook(store, titleHint || String(remoteId));
    store.updateBook(book.id, { remoteProvider: provider, remoteId, remoteUrl: url });
    return store.getBook(book.id);
  };

  const report = await extractFolderBooks({ store, resolve, importRemote, now: () => 0 });

  assert.equal(report.totals.folders, 1);
  assert.equal(report.totals.imported, 2);
  assert.equal(report.totals.failed, 0);
  assert.deepEqual(
    report.imported.map((b) => path.basename(String(b.title), '.pdf')).sort(),
    ['Nested', 'Paper'],
    'titleHint carries the file name the remote importer expects'
  );

  const ids = calls.map((c) => String(c.remoteId)).sort();
  assert.deepEqual(ids, ['pdf-1', 'pdf-2'], 'only readable unique PDFs are imported');
  assert.ok(!ids.includes('locked-1'), 'a non-readable file is skipped');
  assert.ok(!ids.includes('pdf-dup'), 'a PDF already present by provider:remoteId is skipped');
  assert.ok(calls.every((c) => c.provider === 'gdrive'), 'the folder provider reaches importRemote');
  assert.ok(calls.every((c) => typeof c.url === 'string' && c.url.length > 0));

  assert.equal(
    store.listAll().filter((row) => row.remote_id === 'pdf-dup').length,
    1,
    'the pre-existing remote row is not duplicated'
  );
  assert.equal(store.listRootFolders().length, 1, 'the cloud folder link survives');
  const category = store.getCategoryByNameAndParent('Drive', null);
  assert.ok(category, 'a category named after the cloud folder is created');
  for (const book of report.imported) {
    assert.ok(
      store.getBookCategories(book.id).some((c) => String(c.id) === String(category.id)),
      `${book.title} is assigned to the cloud folder category`
    );
  }
});

test('maxBooks caps imported rows and reports truncation; a zero budget short-circuits with nothing imported', async () => {
  const root = tmpDir();
  for (let i = 1; i <= 4; i += 1) writePdf(root, `Book ${i}.pdf`);
  try {
    const store = withFolders([{ id: 6, name: 'Capped', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const capped = await extractFolderBooks({
      store,
      importLocal,
      limits: { maxBooks: 1 },
      now: () => 0
    });
    assert.equal(capped.imported.length, 1, 'maxBooks is enforced');
    assert.equal(capped.totals.imported, 1);
    assert.equal(capped.truncated, true, 'the cap is reported');
    assert.equal(capped.folders[0].truncated, true, 'the folder entry reports truncation');
    assert.equal(store.listAll().length, 1, 'only one row is created');

    const starved = await extractFolderBooks({
      store,
      importLocal,
      limits: { budgetMs: 0 },
      now: () => 0
    });
    assert.equal(starved.imported.length, 0, 'a zero budget stops before importing');
    assert.equal(starved.totals.imported, 0);
    assert.equal(starved.truncated, true, 'an exhausted budget reports truncation');
  } finally {
    cleanup(root);
  }
});

test('maxFilesPerFolder caps a wide directory and reports truncation', async () => {
  const root = tmpDir();
  for (const name of ['A.pdf', 'B.pdf', 'C.pdf', 'D.pdf']) writePdf(root, name);
  try {
    const store = withFolders([{ id: 10, name: 'Wide', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({
      store,
      importLocal,
      limits: { maxFilesPerFolder: 1 },
      now: () => 0
    });

    assert.equal(report.imported.length, 1);
    assert.equal(report.totals.imported, 1);
    assert.equal(report.truncated, true);
    assert.equal(store.listAll().length, 1);
  } finally {
    cleanup(root);
  }
});

test('categorizeByFolder:false assigns no categories and totals.categorized is 0', async () => {
  const root = tmpDir();
  writePdf(root, 'Alpha.pdf');
  writePdf(root, 'Beta.pdf');
  try {
    const store = withFolders([{ id: 8, name: 'NoCats', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({
      store,
      importLocal,
      categorizeByFolder: false,
      now: () => 0
    });

    assert.equal(report.totals.imported, 2);
    assert.equal(report.totals.categorized, 0);
    assert.equal(report.folders[0].categoryId, null, 'the folder entry has no category id');
    assert.ok(!store.getCategoryByNameAndParent('NoCats', null), 'no category row is created');
    for (const book of report.imported) {
      assert.deepEqual(store.getBookCategories(book.id), [], `${book.title} has no category links`);
    }
  } finally {
    cleanup(root);
  }
});

test('no registered folders yields a complete empty report without throwing', async () => {
  const store = createStore(':memory:');
  const report = await extractFolderBooks({
    store,
    importLocal: async () => { throw new Error('importLocal must not be called'); },
    importRemote: async () => { throw new Error('importRemote must not be called'); },
    resolve: async () => { throw new Error('resolve must not be called'); },
    now: () => 0
  });

  assert.ok(report, 'a report is returned');
  assert.deepEqual(report.folders, []);
  assert.deepEqual(report.imported, []);
  assert.deepEqual(report.reused, []);
  assert.deepEqual(report.failed, []);
  assert.deepEqual(report.totals, {
    folders: 0,
    discovered: 0,
    imported: 0,
    reused: 0,
    failed: 0,
    categorized: 0,
    limitsHit: []
  });
  assert.equal(report.truncated, false);
  assert.equal(store.listAll().length, 0);
});

test('a budget exhausted during import does not drop tasks already collected', async () => {
  const root = tmpDir();
  for (const name of ['A.pdf', 'B.pdf', 'C.pdf']) writePdf(root, name);
  try {
    const store = withFolders([{ id: 11, name: 'Late budget', kind: 'local', path: root }]);
    let clockValue = 0;
    const importLocal = async (p) => {
      // Advance the injected clock only once importing starts, so enumeration
      // stays inside the budget and processing begins after it is exhausted.
      clockValue = 100000;
      return { book: addLibraryBook(store, path.basename(p, '.pdf')), reason: null, reused: false };
    };

    const report = await extractFolderBooks({
      store,
      importLocal,
      limits: { budgetMs: 500 },
      now: () => clockValue
    });

    assert.equal(report.totals.discovered, 3);
    assert.equal(report.totals.imported, 3, 'all collected tasks are processed after the budget is exhausted');
    assert.equal(store.listAll().length, 3);
    assert.equal(report.totals.categorized, 3, 'all processed books are filed under the folder category');
  } finally {
    cleanup(root);
  }
});

test('deep nesting beyond the old depth cap imports every PDF without truncation', async () => {
  const root = tmpDir();
  let dir = root;
  for (let i = 1; i <= 10; i += 1) {
    dir = path.join(dir, `Level ${i}`);
    writePdf(dir, `Book ${i}.pdf`);
  }
  try {
    const store = withFolders([{ id: 12, name: 'Deep', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.equal(report.totals.discovered, 10);
    assert.equal(report.totals.imported, 10, 'all ten nested PDFs are imported');
    assert.equal(report.truncated, false);
    assert.deepEqual(report.totals.limitsHit, []);
  } finally {
    cleanup(root);
  }
});

test('a wide tree beyond the old folder-per-level cap imports every PDF without truncation', async () => {
  const root = tmpDir();
  for (let i = 1; i <= 120; i += 1) writePdf(path.join(root, `Sub ${i}`), `Book ${i}.pdf`);
  try {
    const store = withFolders([{ id: 13, name: 'Wide tree', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({ store, importLocal, now: () => 0 });

    assert.equal(report.totals.discovered, 120);
    assert.equal(report.totals.imported, 120, 'all 120 sibling-folder PDFs are imported');
    assert.equal(report.truncated, false);
    assert.deepEqual(report.totals.limitsHit, []);
  } finally {
    cleanup(root);
  }
});

test('maxFilesPerFolder reports the exact limit it hit', async () => {
  const root = tmpDir();
  for (const name of ['A.pdf', 'B.pdf', 'C.pdf']) writePdf(root, name);
  try {
    const store = withFolders([{ id: 14, name: 'File cap', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({
      store,
      importLocal,
      limits: { maxFilesPerFolder: 1 },
      now: () => 0
    });

    assert.equal(report.imported.length, 1);
    assert.equal(report.truncated, true);
    assert.ok(report.totals.limitsHit.includes('maxFilesPerFolder'));
  } finally {
    cleanup(root);
  }
});

test('maxBooks reports the exact limit it hit', async () => {
  const root = tmpDir();
  for (const name of ['A.pdf', 'B.pdf', 'C.pdf']) writePdf(root, name);
  try {
    const store = withFolders([{ id: 15, name: 'Book cap', kind: 'local', path: root }]);
    const importLocal = async (p) => ({
      book: addLibraryBook(store, path.basename(p, '.pdf')),
      reason: null,
      reused: false
    });

    const report = await extractFolderBooks({
      store,
      importLocal,
      limits: { maxBooks: 1 },
      now: () => 0
    });

    assert.equal(report.imported.length, 1);
    assert.equal(report.truncated, true);
    assert.ok(report.totals.limitsHit.includes('maxBooks'));
  } finally {
    cleanup(root);
  }
});
