const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const {
  getLibrarySummary,
  createBackup,
  inspectBackup,
  restoreBackup,
  listBackups,
  verifyBackup,
  deleteBackup
} = require('../main/backup-service.js');
const { ensureWorkspaceSchema } = require('../main/workspace/schema.js');
const {
  BACKUP_FORMAT_IDENTIFIER,
  BACKUP_FORMAT_VERSION,
  computeBufferSha256
} = require('../main/backup-format.js');

function createTempDir(prefix = 'flipbook-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

test('getLibrarySummary calculates correct counts and stats', () => {
  const store = createStore(':memory:');
  const tempDir = createTempDir('fb-summary-');
  try {
    const booksDir = path.join(tempDir, 'books');
    const offlineDir = path.join(tempDir, 'offline');
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(offlineDir, { recursive: true });

    const b1 = store.addBook({ title: 'Local Book', path: '/local.pdf', sizeBytes: 1024, pageCount: 10 });
    const b2 = store.addBook({ title: 'Cloud Book', path: 'https://example.com/doc.pdf', format: 'pdf' });
    store.updateBook(b2, {
      origin: 'remote',
      source: 'remote',
      remoteUrl: 'https://example.com/doc.pdf',
      offlineState: 'complete',
      offlineCopyPath: path.join(offlineDir, '1.offline-copy.pdf'),
      offlineCopyBytes: 2048
    });

    const f1 = store.addFolder('Fiction');
    const f2 = store.addFolder('Sci-Fi', f1);

    store.addBookmark(b1, 5, 'Midway');
    store.addNote(b1, 5, 'Great chapter');
    store.recordReading(b1, 5, '2026-11-17T00:00:00.000Z');

    const summary = getLibrarySummary({ store, booksDir, offlineDir });
    assert.equal(summary.totalBooks, 2);
    assert.equal(summary.localBooksCount, 1);
    assert.equal(summary.cloudBooksCount, 1);
    assert.equal(summary.offlineCopiesCount, 1);
    assert.equal(summary.categoriesCount, 2);
    assert.equal(summary.bookmarksCount, 1);
    assert.equal(summary.notesCount, 1);
    assert.equal(summary.historyCount, 1);
    assert.equal(summary.estimatedBackupBytes, 1024 + 2048);
  } finally {
    cleanDir(tempDir);
  }
});

test('full roundtrip export and restore preserves exact library state', async () => {
  const srcDir = createTempDir('fb-src-');
  const dstDir = createTempDir('fb-dst-');

  try {
    // 1. Setup Source Mac Library
    const srcDbPath = path.join(srcDir, 'flipbook.db');
    const srcBooksDir = path.join(srcDir, 'books');
    const srcOfflineDir = path.join(srcDir, 'offline');
    fs.mkdirSync(srcBooksDir, { recursive: true });
    fs.mkdirSync(srcOfflineDir, { recursive: true });

    const srcStore = createStore(srcDbPath);

    // Create dummy PDF files on source machine
    const pdf1Path = path.join(srcBooksDir, 'physics.pdf');
    const pdf1Content = Buffer.from('%PDF-1.4 physics textbook test content 123456');
    fs.writeFileSync(pdf1Path, pdf1Content);

    const cover1Path = path.join(srcBooksDir, 'physics.png');
    const cover1Content = Buffer.from('PNG_FAKE_IMAGE_DATA_PHYSICS');
    fs.writeFileSync(cover1Path, cover1Content);

    // Add local book
    const book1Id = srcStore.addBook({
      title: 'Quantum Physics',
      author: 'Max Planck',
      path: pdf1Path,
      coverPath: cover1Path,
      pageCount: 350,
      sizeBytes: pdf1Content.length,
      format: 'pdf',
      seriesIndex: 1.5
    });
    srcStore.updateBook(book1Id, {
      publisher: 'Science Press',
      publishedAt: '2020-01-01',
      description: 'Foundations of quantum mechanics',
      genre: 'Physics',
      isFavorite: 1,
      last_opened_at: '2026-11-17T01:00:00.000Z',
      last_page: 42
    });

    // Add nested categories (Fiction -> Sci-Fi)
    const catScience = srcStore.addFolder('Science');
    const catPhysics = srcStore.addFolder('Physics', catScience);
    srcStore.setBookFolders(book1Id, catPhysics);

    // Add tags
    const tagAcademics = srcStore.ensureTag('Academics');
    const tagHardcore = srcStore.ensureTag('Hardcore');
    srcStore.tagBook(book1Id, tagAcademics);
    srcStore.tagBook(book1Id, tagHardcore);

    // Add bookmarks
    srcStore.addBookmark(book1Id, 10, 'Introduction to quanta');
    srcStore.addBookmark(book1Id, 42, 'Wave-particle duality');

    // Add notes & annotations
    srcStore.addNote(book1Id, 42, 'Review Schr\u00f6dinger equation derivation');
    srcStore.insertAnnotationExplicit(book1Id, 42, 'highlight', JSON.stringify({ rect: [10, 20, 100, 30] }));

    // Add reading history
    srcStore.recordReading(book1Id, 1, '2026-11-17T00:30:00.000Z');
    srcStore.recordReading(book1Id, 20, '2026-11-17T00:45:00.000Z');
    srcStore.recordReading(book1Id, 42, '2026-11-17T01:00:00.000Z');

    // Add cloud book with offline copy
    const offlineCopyPath = path.join(srcOfflineDir, '2.offline-copy.pdf');
    const offlineCopyContent = Buffer.from('%PDF-1.4 cloud astronomy paper downloaded');
    fs.writeFileSync(offlineCopyPath, offlineCopyContent);

    const book2Id = srcStore.addBook({
      title: 'Cosmic Horizons',
      author: 'Carl Sagan',
      path: 'https://drive.google.com/file/d/sample123/view',
      format: 'pdf',
      pageCount: 120
    });
    srcStore.updateBook(book2Id, {
      origin: 'remote',
      source: 'remote',
      remoteUrl: 'https://drive.google.com/file/d/sample123/view',
      remoteProvider: 'gdrive',
      remoteId: 'sample123',
      offlineState: 'complete',
      offlineCopyPath,
      offlineCopyBytes: offlineCopyContent.length,
      offlineValidator: 'etag-abc-123'
    });

    // Add cloud folder link
    srcStore.addFolderLink({
      name: 'Google Drive Research',
      provider: 'gdrive',
      remoteId: 'folder_xyz_789',
      kind: 'cloud'
    });

    // Preferences
    const testPreferences = {
      'flipbook.layout': 'compact',
      'flipbook.sort': 'title',
      'flipbook.filter': 'favorites',
      'flipbook.paper': 'sepia',
      'flipbook.readingZoom': '125',
      'flipbook.pageSound': 'false'
    };

    // 2. Create Backup Archive
    const backupFilePath = path.join(srcDir, 'MyLibraryBackup.flipbookbackup');
    let progressUpdates = [];
    const backupResult = await createBackup({
      store: srcStore,
      booksDir: srcBooksDir,
      offlineDir: srcOfflineDir,
      outputPath: backupFilePath,
      options: {
        includeAll: true,
        preferences: testPreferences
      },
      onProgress: (p) => progressUpdates.push(p)
    });

    assert.equal(backupResult.ok, true);
    assert.ok(fs.existsSync(backupFilePath));
    assert.ok(progressUpdates.length > 0);
    assert.equal(progressUpdates[progressUpdates.length - 1].phase, 'complete');

    // 3. Inspect Backup Archive
    const inspection = inspectBackup(backupFilePath);
    assert.equal(inspection.valid, true);
    assert.equal(inspection.format, BACKUP_FORMAT_IDENTIFIER);
    assert.equal(inspection.version, BACKUP_FORMAT_VERSION);
    assert.equal(inspection.counts.books, 2);
    assert.equal(inspection.counts.localFiles, 1);
    assert.equal(inspection.counts.cloudLinks, 1);
    assert.equal(inspection.counts.offlineCopies, 1);
    assert.equal(inspection.counts.bookmarks, 2);
    assert.equal(inspection.counts.readingHistory, 3);
    assert.equal(inspection.preferencesPreview['flipbook.layout'], 'compact');

    // 4. Simulate a completely clean Mac Destination
    const dstDbPath = path.join(dstDir, 'flipbook.db');
    const dstBooksDir = path.join(dstDir, 'books');
    const dstOfflineDir = path.join(dstDir, 'offline');
    fs.mkdirSync(dstBooksDir, { recursive: true });
    fs.mkdirSync(dstOfflineDir, { recursive: true });

    const dstStore = createStore(dstDbPath);
    // Destination starts completely empty
    assert.equal(dstStore.listAll().length, 0);

    // 5. Restore Backup into Destination
    let restoreProgress = [];
    const restoreResult = await restoreBackup({
      store: dstStore,
      booksDir: dstBooksDir,
      offlineDir: dstOfflineDir,
      archivePath: backupFilePath,
      options: {
        conflictStrategy: 'replace',
        restorePreferences: true,
        restoreOfflineCopies: true
      },
      onProgress: (p) => restoreProgress.push(p)
    });

    assert.equal(restoreResult.ok, true);
    assert.equal(restoreResult.restored.books, 2);
    assert.equal(restoreResult.restored.localFiles, 1);
    assert.equal(restoreResult.restored.offlineCopies, 1);
    assert.equal(restoreResult.restored.bookmarks, 2);
    assert.equal(restoreResult.restored.readingHistory, 3);

    // 6. Verify restored books and state on Destination
    const restoredBooks = dstStore.listAll();
    assert.equal(restoredBooks.length, 2);

    const restoredLocal = restoredBooks.find((b) => b.title === 'Quantum Physics');
    assert.ok(restoredLocal, 'Quantum Physics book should exist');
    assert.equal(restoredLocal.author, 'Max Planck');
    assert.equal(restoredLocal.is_favorite, 1);
    assert.equal(restoredLocal.last_page, 42);
    assert.equal(restoredLocal.last_opened_at, '2026-11-17T01:00:00.000Z');
    assert.equal(restoredLocal.genre, 'Physics');
    assert.equal(restoredLocal.publisher, 'Science Press');
    assert.equal(restoredLocal.series_index, 1.5);
    assert.equal(restoredLocal.origin, 'local');

    // File should exist in dstBooksDir (NOT pointing to srcDir!)
    assert.ok(restoredLocal.path.startsWith(dstBooksDir), `Path ${restoredLocal.path} must be inside ${dstBooksDir}`);
    assert.ok(fs.existsSync(restoredLocal.path), 'Restored PDF file must exist on destination disk');
    assert.equal(fs.readFileSync(restoredLocal.path).toString(), pdf1Content.toString());

    // Cover should exist in dstBooksDir
    assert.ok(restoredLocal.cover_path.startsWith(dstBooksDir));
    assert.ok(fs.existsSync(restoredLocal.cover_path));
    assert.equal(fs.readFileSync(restoredLocal.cover_path).toString(), cover1Content.toString());

    // Verify folder hierarchy (Science -> Physics)
    const dstFolders = dstStore.listFolders();
    const dstScience = dstFolders.find((f) => f.name === 'Science');
    assert.ok(dstScience);
    const dstPhysics = dstFolders.find((f) => f.name === 'Physics');
    assert.ok(dstPhysics);
    assert.equal(dstPhysics.parent_id, dstScience.id, 'Physics must have Science as parent');
    assert.equal(restoredLocal.folder_id, dstPhysics.id, 'Book must be assigned to restored Physics category');

    // Verify tags
    const tags = dstStore.listBookTags(restoredLocal.id);
    assert.deepEqual(tags.sort(), ['Academics', 'Hardcore']);

    // Verify bookmarks
    const bookmarks = dstStore.listBookmarks(restoredLocal.id);
    assert.equal(bookmarks.length, 2);
    assert.equal(bookmarks[0].page, 10);
    assert.equal(bookmarks[0].label, 'Introduction to quanta');
    assert.equal(bookmarks[1].page, 42);
    assert.equal(bookmarks[1].label, 'Wave-particle duality');

    // Verify notes & annotations
    const notes = dstStore.listNotes(restoredLocal.id);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].content, 'Review Schr\u00f6dinger equation derivation');

    // Verify reading history
    const history = dstStore.listReadingHistory(restoredLocal.id, 10);
    assert.equal(history.length, 3);
    assert.equal(history[0].page, 42);
    assert.equal(history[1].page, 20);
    assert.equal(history[2].page, 1);

    // Verify cloud book
    const restoredCloud = restoredBooks.find((b) => b.title === 'Cosmic Horizons');
    assert.ok(restoredCloud);
    assert.equal(restoredCloud.origin, 'remote');
    assert.equal(restoredCloud.remote_url, 'https://drive.google.com/file/d/sample123/view');
    assert.equal(restoredCloud.remote_provider, 'gdrive');
    assert.equal(restoredCloud.remote_id, 'sample123');
    assert.equal(restoredCloud.offline_state, 'complete');
    assert.ok(restoredCloud.offline_copy_path.startsWith(dstOfflineDir));
    assert.ok(fs.existsSync(restoredCloud.offline_copy_path));
    assert.equal(fs.readFileSync(restoredCloud.offline_copy_path).toString(), offlineCopyContent.toString());

    // Verify cloud folder link
    const cloudFolder = dstStore.listRootFolders().find((f) => f.name === 'Google Drive Research');
    assert.ok(cloudFolder);
    assert.equal(cloudFolder.provider, 'gdrive');
    assert.equal(cloudFolder.remote_id, 'folder_xyz_789');

    // Verify preferences restored
    assert.deepEqual(restoreResult.preferences, testPreferences);
  } finally {
    cleanDir(srcDir);
    cleanDir(dstDir);
  }
});

test('handles missing or inaccessible files gracefully without crashing', async () => {
  const tempDir = createTempDir('fb-inaccessible-');
  try {
    const dbPath = path.join(tempDir, 'flipbook.db');
    const booksDir = path.join(tempDir, 'books');
    const offlineDir = path.join(tempDir, 'offline');
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(offlineDir, { recursive: true });

    const store = createStore(dbPath);
    // Point to non-existent file
    const ghostPath = path.join(booksDir, 'does-not-exist.pdf');
    const bId = store.addBook({
      title: 'Ghost Book',
      path: ghostPath,
      sizeBytes: 99999
    });

    const backupFile = path.join(tempDir, 'missing.flipbookbackup');
    const res = await createBackup({
      store,
      booksDir,
      offlineDir,
      outputPath: backupFile
    });

    assert.equal(res.ok, true);
    assert.ok(res.summary.warnings.length > 0);
    assert.equal(res.summary.books, 1);
    assert.equal(res.summary.localFiles, 0); // No file written
  } finally {
    cleanDir(tempDir);
  }
});

test('corrupted archive detection rejects tampered backup', async () => {
  const tempDir = createTempDir('fb-corrupt-');
  try {
    const dbPath = path.join(tempDir, 'flipbook.db');
    const booksDir = path.join(tempDir, 'books');
    const offlineDir = path.join(tempDir, 'offline');
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(offlineDir, { recursive: true });

    const store = createStore(dbPath);
    const pdfPath = path.join(booksDir, 'sample.pdf');
    fs.writeFileSync(pdfPath, 'Sample content');
    store.addBook({ title: 'Sample', path: pdfPath });

    const backupFile = path.join(tempDir, 'tampered.flipbookbackup');
    await createBackup({
      store,
      booksDir,
      offlineDir,
      outputPath: backupFile
    });

    // Tamper with archive content: corrupt zip file bytes
    const buf = fs.readFileSync(backupFile);
    buf.fill(0, 0, 50);
    fs.writeFileSync(backupFile, buf);

    // Should fail inspection or restore
    assert.throws(() => {
      inspectBackup(backupFile);
    }, /Corrupted or unreadable archive/);
  } finally {
    cleanDir(tempDir);
  }
});

test('cancellation via AbortSignal cleanly aborts backup', async () => {
  const tempDir = createTempDir('fb-cancel-');
  try {
    const dbPath = path.join(tempDir, 'flipbook.db');
    const booksDir = path.join(tempDir, 'books');
    const offlineDir = path.join(tempDir, 'offline');
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(offlineDir, { recursive: true });

    const store = createStore(dbPath);
    store.addBook({ title: 'A', path: '/a.pdf' });

    const controller = new AbortController();
    controller.abort(); // already aborted

    const backupFile = path.join(tempDir, 'cancelled.flipbookbackup');
    await assert.rejects(
      async () => {
        await createBackup({
          store,
          booksDir,
          offlineDir,
          outputPath: backupFile,
          signal: controller.signal
        });
      },
      { name: 'AbortError' }
    );
  } finally {
    cleanDir(tempDir);
  }
});

test('merge strategy preserves existing books while adding new ones', async () => {
  const tempDir = createTempDir('fb-merge-');
  try {
    const dbPath = path.join(tempDir, 'flipbook.db');
    const booksDir = path.join(tempDir, 'books');
    const offlineDir = path.join(tempDir, 'offline');
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(offlineDir, { recursive: true });

    const store = createStore(dbPath);
    const pdfPath1 = path.join(booksDir, 'book1.pdf');
    fs.writeFileSync(pdfPath1, '%PDF-1.4 Book 1');
    store.addBook({ title: 'Existing Book 1', path: pdfPath1, sizeBytes: 15 });

    // Create a separate library to back up
    const otherDir = createTempDir('fb-other-');
    const otherDbPath = path.join(otherDir, 'flipbook.db');
    const otherBooksDir = path.join(otherDir, 'books');
    const otherOfflineDir = path.join(otherDir, 'offline');
    fs.mkdirSync(otherBooksDir, { recursive: true });
    fs.mkdirSync(otherOfflineDir, { recursive: true });

    const otherStore = createStore(otherDbPath);
    const pdfPath2 = path.join(otherBooksDir, 'book2.pdf');
    fs.writeFileSync(pdfPath2, '%PDF-1.4 Book 2');
    otherStore.addBook({ title: 'New Book 2', path: pdfPath2, sizeBytes: 15 });

    const backupFile = path.join(otherDir, 'other.flipbookbackup');
    await createBackup({
      store: otherStore,
      booksDir: otherBooksDir,
      offlineDir: otherOfflineDir,
      outputPath: backupFile
    });

    // Merge into store
    const res = await restoreBackup({
      store,
      booksDir,
      offlineDir,
      archivePath: backupFile,
      options: { conflictStrategy: 'merge' }
    });

    assert.equal(res.ok, true);
    const all = store.listAll();
    assert.equal(all.length, 2, 'Should have both existing book and merged book');
    assert.ok(all.some((b) => b.title === 'Existing Book 1'));
    assert.ok(all.some((b) => b.title === 'New Book 2'));

    cleanDir(otherDir);
  } finally {
    cleanDir(tempDir);
  }
});

test('cross-device backup & restore preserves shelves, paginated PDFs, workspace tables, and workspace.json session', async () => {
  const srcDir = createTempDir('fb-xdev-src-');
  const dstDir = createTempDir('fb-xdev-dst-');

  try {
    const srcDbPath = path.join(srcDir, 'flipbook.db');
    const srcBooksDir = path.join(srcDir, 'books');
    const srcOfflineDir = path.join(srcDir, 'offline');
    const srcPaginatedDir = path.join(srcDir, 'paginated');
    const srcSessionDir = path.join(srcDir, 'session');
    fs.mkdirSync(srcBooksDir, { recursive: true });
    fs.mkdirSync(srcOfflineDir, { recursive: true });
    fs.mkdirSync(srcPaginatedDir, { recursive: true });
    fs.mkdirSync(srcSessionDir, { recursive: true });

    const srcStore = createStore(srcDbPath);
    ensureWorkspaceSchema(srcStore.getDb());

    // Create 4 books covering all 4 shelf statuses: to-read, reading, finished, read
    const shelves = [
      { title: 'To Read Book', file: 'toread.pdf', shelf: 'to-read' },
      { title: 'Reading Book', file: 'reading.pdf', shelf: 'reading' },
      { title: 'Finished Book', file: 'finished.pdf', shelf: 'finished' },
      { title: 'Read Book', file: 'read.pdf', shelf: 'read' }
    ];
    const srcBookIds = {};
    const srcBookPaths = {};
    for (const item of shelves) {
      const p = path.join(srcBooksDir, item.file);
      fs.writeFileSync(p, `%PDF-1.4 ${item.title}`);
      const id = srcStore.addBook({ title: item.title, path: p, sizeBytes: 24, pageCount: 100 });
      srcStore.setShelf(id, item.shelf);
      srcBookIds[item.shelf] = id;
      srcBookPaths[item.shelf] = p;
    }

    // Add paginated PDF for 'reading' book
    const srcPagPath = path.join(srcPaginatedDir, 'reading-paginated.pdf');
    const pagContent = Buffer.from('%PDF-1.4 paginated reflowed content');
    fs.writeFileSync(srcPagPath, pagContent);
    srcStore.updateBook(srcBookIds.reading, {
      paginatedPath: srcPagPath,
      paginatedFormat: 'a4'
    });

    // Populate workspace tables
    const db = srcStore.getDb();
    const now = Date.now();
    db.prepare(
      `INSERT INTO research_collections (id, name, description, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run('col-1', 'Quantum Notes', 'Core reading list', '#1f3fb0', now, now);

    db.prepare(
      `INSERT INTO collection_items (id, collection_id, kind, book_id, title, position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run('ci-1', 'col-1', 'book', srcBookIds.reading, 'Reading Book', 0, now);

    db.prepare(
      `INSERT INTO document_links (id, from_book_id, to_book_id, kind, source, explanation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run('dl-1', srcBookIds.reading, srcBookIds.read, 'cites', 'manual', 'Cross-reference', now);

    db.prepare(
      `INSERT INTO research_notes (id, workspace_id, book_id, page, title, body, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('rn-1', 'ws-main', srcBookIds.reading, 12, 'Key Lemma', 'Remember this derivation', now, now);

    db.prepare(
      `INSERT INTO workspace_snapshots (id, name, state_json, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(
      'ws-1',
      'Study Session',
      JSON.stringify({ tabs: [{ bookId: srcBookIds.reading, filePath: srcBookPaths.reading, page: 12 }] }),
      now
    );

    // Write live workspace.json session file
    const srcWorkspaceJson = {
      version: 1,
      activeTabId: 'tab-1',
      tabs: [
        {
          id: 'tab-1',
          bookId: srcBookIds.reading,
          filePath: srcBookPaths.reading,
          title: 'Reading Book',
          page: 12
        },
        {
          id: 'tab-2',
          bookId: srcBookIds.read,
          filePath: srcBookPaths.read,
          title: 'Read Book',
          page: 4
        }
      ]
    };
    fs.writeFileSync(path.join(srcSessionDir, 'workspace.json'), JSON.stringify(srcWorkspaceJson, null, 2));

    // Create backup
    const backupFile = path.join(srcDir, 'xdev.flipbookbackup');
    const createRes = await createBackup({
      store: srcStore,
      booksDir: srcBooksDir,
      offlineDir: srcOfflineDir,
      paginatedDir: srcPaginatedDir,
      sessionDir: srcSessionDir,
      outputPath: backupFile,
      options: { includeAll: true, includeWorkspace: true }
    });
    assert.equal(createRes.ok, true);

    // Setup clean destination device with an unrelated pre-existing book so IDs shift!
    const dstDbPath = path.join(dstDir, 'flipbook.db');
    const dstBooksDir = path.join(dstDir, 'books');
    const dstOfflineDir = path.join(dstDir, 'offline');
    const dstPaginatedDir = path.join(dstDir, 'paginated');
    const dstSessionDir = path.join(dstDir, 'session');
    fs.mkdirSync(dstBooksDir, { recursive: true });
    fs.mkdirSync(dstOfflineDir, { recursive: true });
    fs.mkdirSync(dstPaginatedDir, { recursive: true });
    fs.mkdirSync(dstSessionDir, { recursive: true });

    const dstStore = createStore(dstDbPath);
    ensureWorkspaceSchema(dstStore.getDb());
    // Seed 2 dummy books in destination to shift auto-increment IDs under merge
    dstStore.addBook({ title: 'Preexisting 1', path: path.join(dstBooksDir, 'pre1.pdf') });
    dstStore.addBook({ title: 'Preexisting 2', path: path.join(dstBooksDir, 'pre2.pdf') });

    const restoreRes = await restoreBackup({
      store: dstStore,
      booksDir: dstBooksDir,
      offlineDir: dstOfflineDir,
      paginatedDir: dstPaginatedDir,
      sessionDir: dstSessionDir,
      archivePath: backupFile,
      options: {
        conflictStrategy: 'merge',
        restoreWorkspace: true
      }
    });
    assert.equal(restoreRes.ok, true);

    // Verify all 4 shelf statuses restored
    const dstBooks = dstStore.listAll();
    const dstReading = dstBooks.find((b) => b.title === 'Reading Book');
    const dstRead = dstBooks.find((b) => b.title === 'Read Book');
    const dstToRead = dstBooks.find((b) => b.title === 'To Read Book');
    const dstFinished = dstBooks.find((b) => b.title === 'Finished Book');
    assert.equal(dstToRead.shelf, 'to-read');
    assert.equal(dstReading.shelf, 'reading');
    assert.equal(dstFinished.shelf, 'finished');
    assert.equal(dstRead.shelf, 'read');
    assert.notEqual(dstReading.id, srcBookIds.reading, 'IDs should be remapped on merge');

    // Verify paginated PDF archived & remapped to dstPaginatedDir
    assert.ok(dstReading.paginated_path, 'Restored book should have paginated_path');
    assert.ok(
      dstReading.paginated_path.startsWith(dstPaginatedDir),
      `Expected ${dstReading.paginated_path} to be inside ${dstPaginatedDir}`
    );
    assert.ok(fs.existsSync(dstReading.paginated_path), 'Paginated PDF must exist on destination');
    assert.equal(fs.readFileSync(dstReading.paginated_path).toString(), pagContent.toString());

    // Verify workspace tables restored with remapped book IDs
    const dstDb = dstStore.getDb();
    const cols = dstDb.prepare('SELECT * FROM research_collections').all();
    assert.equal(cols.length, 1);
    assert.equal(cols[0].name, 'Quantum Notes');

    const items = dstDb.prepare('SELECT * FROM collection_items').all();
    assert.equal(items.length, 1);
    assert.equal(items[0].book_id, dstReading.id);

    const links = dstDb.prepare('SELECT * FROM document_links').all();
    assert.equal(links.length, 1);
    assert.equal(links[0].from_book_id, dstReading.id);
    assert.equal(links[0].to_book_id, dstRead.id);

    const notes = dstDb.prepare('SELECT * FROM research_notes').all();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].book_id, dstReading.id);

    const snaps = dstDb.prepare('SELECT * FROM workspace_snapshots').all();
    assert.equal(snaps.length, 1);
    const snapState = JSON.parse(snaps[0].state_json);
    assert.equal(snapState.tabs[0].bookId, dstReading.id);

    // Verify workspace.json restored with remapped bookId & filePath
    const dstSessionPath = path.join(dstSessionDir, 'workspace.json');
    assert.ok(fs.existsSync(dstSessionPath), 'workspace.json should be restored');
    const dstSession = JSON.parse(fs.readFileSync(dstSessionPath, 'utf8'));
    assert.equal(dstSession.tabs[0].bookId, dstReading.id);
    assert.equal(dstSession.tabs[0].filePath, dstReading.path);
    assert.equal(dstSession.tabs[1].bookId, dstRead.id);
    assert.equal(dstSession.tabs[1].filePath, dstRead.path);
  } finally {
    cleanDir(srcDir);
    cleanDir(dstDir);
  }
});

test('listBackups, verifyBackup, and deleteBackup manage archives safely', async () => {
  const tempDir = createTempDir('fb-manage-');
  try {
    const dbPath = path.join(tempDir, 'flipbook.db');
    const booksDir = path.join(tempDir, 'books');
    const offlineDir = path.join(tempDir, 'offline');
    const backupsDir = path.join(tempDir, 'backups');
    fs.mkdirSync(booksDir, { recursive: true });
    fs.mkdirSync(offlineDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    const store = createStore(dbPath);
    const pdfPath = path.join(booksDir, 'doc.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.4 Manage test');
    store.addBook({ title: 'Managed Doc', path: pdfPath, sizeBytes: 19 });

    const archive1 = path.join(backupsDir, 'backup-1.flipbookbackup');
    const archive2 = path.join(backupsDir, 'backup-2.flipbookbackup');
    await createBackup({ store, booksDir, offlineDir, outputPath: archive1 });
    await createBackup({ store, booksDir, offlineDir, outputPath: archive2 });

    // listBackups
    const listed = listBackups(backupsDir);
    assert.equal(listed.length, 2);
    assert.ok(listed.every((b) => b.valid === true));
    assert.ok(listed.some((b) => b.name === 'backup-1.flipbookbackup'));
    assert.ok(listed.some((b) => b.name === 'backup-2.flipbookbackup'));

    // verifyBackup valid
    const verified = verifyBackup(archive1);
    assert.equal(verified.ok, true);
    assert.equal(verified.valid, true);
    assert.equal(verified.counts.books, 1);

    // verifyBackup corrupted
    const corrupt = path.join(backupsDir, 'corrupt.flipbookbackup');
    fs.writeFileSync(corrupt, 'not-a-zip-archive');
    const badVerify = verifyBackup(corrupt);
    assert.equal(badVerify.ok, false);
    assert.equal(badVerify.valid, false);

    // deleteBackup refuses paths outside backupsDir
    const outsidePath = path.join(tempDir, 'outside.flipbookbackup');
    fs.writeFileSync(outsidePath, 'outside');
    assert.throws(() => deleteBackup(outsidePath, backupsDir), /outside backups directory/i);
    assert.ok(fs.existsSync(outsidePath), 'Outside file must not be deleted');

    // deleteBackup deletes valid target inside backupsDir
    const delRes = deleteBackup(archive1, backupsDir);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.deleted, true);
    assert.ok(!fs.existsSync(archive1));

    const afterDelete = listBackups(backupsDir).filter((b) => b.valid);
    assert.equal(afterDelete.length, 1);
    assert.equal(afterDelete[0].name, 'backup-2.flipbookbackup');
  } finally {
    cleanDir(tempDir);
  }
});
