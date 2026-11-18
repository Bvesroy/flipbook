const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const {
  createBackup,
  inspectBackup,
  restoreBackup
} = require('../main/backup-service.js');

function createTempDir(prefix = 'fb-migration-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {}
}

test('Mandatory Migration Test: Complete 11-step export and cross-Mac restoration', async () => {
  const machineADir = createTempDir('machineA-');
  const machineBDir = createTempDir('machineB-');

  try {
    // =========================================================================
    // STEP 1: Create a library with local PDFs and cloud links
    // =========================================================================
    const dbPathA = path.join(machineADir, 'flipbook.db');
    const booksDirA = path.join(machineADir, 'books');
    const offlineDirA = path.join(machineADir, 'offline');
    fs.mkdirSync(booksDirA, { recursive: true });
    fs.mkdirSync(offlineDirA, { recursive: true });

    const storeA = createStore(dbPathA);

    // Create 2 local PDFs on Machine A
    const pdf1Path = path.join(booksDirA, 'DistributedSystems.pdf');
    const pdf1Bytes = Buffer.from('%PDF-1.7 Distributed Systems Concepts and Design - George Coulouris');
    fs.writeFileSync(pdf1Path, pdf1Bytes);

    const cover1Path = path.join(booksDirA, 'DistributedSystems.png');
    const cover1Bytes = Buffer.from('IMAGE_BYTES_DISTRIBUTED_SYSTEMS_COVER');
    fs.writeFileSync(cover1Path, cover1Bytes);

    const book1Id = storeA.addBook({
      title: 'Distributed Systems: Concepts and Design',
      author: 'George Coulouris',
      path: pdf1Path,
      coverPath: cover1Path,
      pageCount: 950,
      sizeBytes: pdf1Bytes.length,
      format: 'pdf',
      seriesIndex: 5
    });
    storeA.updateBook(book1Id, {
      publisher: 'Addison-Wesley',
      publishedAt: '2011-05-01',
      description: 'Comprehensive textbook on distributed systems architecture',
      genre: 'Computer Science',
      isFavorite: 1
    });

    const pdf2Path = path.join(booksDirA, 'OperatingSystems.pdf');
    const pdf2Bytes = Buffer.from('%PDF-1.7 Modern Operating Systems - Andrew Tanenbaum');
    fs.writeFileSync(pdf2Path, pdf2Bytes);

    const cover2Path = path.join(booksDirA, 'OperatingSystems.png');
    const cover2Bytes = Buffer.from('IMAGE_BYTES_OS_COVER');
    fs.writeFileSync(cover2Path, cover2Bytes);

    const book2Id = storeA.addBook({
      title: 'Modern Operating Systems',
      author: 'Andrew S. Tanenbaum',
      path: pdf2Path,
      coverPath: cover2Path,
      pageCount: 1100,
      sizeBytes: pdf2Bytes.length,
      format: 'pdf'
    });
    storeA.updateBook(book2Id, {
      publisher: 'Pearson',
      publishedAt: '2014-03-20',
      description: 'Core concepts of operating systems design',
      genre: 'Computer Science',
      isFavorite: 0
    });

    // Cloud document link 1 (Google Drive link with offline copy downloaded)
    const offlineCopyPath = path.join(offlineDirA, '3.offline-copy.pdf');
    const offlineCopyBytes = Buffer.from('%PDF-1.7 Cloud Research Papers Batch 1');
    fs.writeFileSync(offlineCopyPath, offlineCopyBytes);

    const book3Id = storeA.addBook({
      title: 'Spanner: Google Globally-Distributed Database',
      author: 'Corbett et al.',
      path: 'https://drive.google.com/file/d/1A2B3C4D5E/view',
      format: 'pdf',
      pageCount: 14
    });
    storeA.updateBook(book3Id, {
      origin: 'remote',
      source: 'remote',
      remoteUrl: 'https://drive.google.com/file/d/1A2B3C4D5E/view',
      remoteProvider: 'gdrive',
      remoteId: '1A2B3C4D5E',
      offlineState: 'complete',
      offlineCopyPath,
      offlineCopyBytes: offlineCopyBytes.length,
      offlineValidator: 'v-etag-google-spanner'
    });

    // Cloud document link 2 (OneDrive online-only link)
    const book4Id = storeA.addBook({
      title: 'Paxos Made Simple',
      author: 'Leslie Lamport',
      path: 'https://1drv.ms/b/s!Am1234567890',
      format: 'pdf',
      pageCount: 8
    });
    storeA.updateBook(book4Id, {
      origin: 'remote',
      source: 'remote',
      remoteUrl: 'https://1drv.ms/b/s!Am1234567890',
      remoteProvider: 'onedrive',
      remoteId: 'onedrive-doc-456',
      offlineState: 'none'
    });

    // =========================================================================
    // STEP 2: Organize them into nested categories
    // =========================================================================
    // Hierarchy:
    // Computer Science (root)
    //   -> Systems Architecture (child)
    //        -> Distributed Systems (grandchild)
    // Philosophy (root)
    //   -> Epistemology (child)
    const catCS = storeA.addFolder('Computer Science');
    const catSystems = storeA.addFolder('Systems Architecture', catCS);
    const catDistributed = storeA.addFolder('Distributed Systems', catSystems);

    const catPhil = storeA.addFolder('Philosophy');
    const catEpistemology = storeA.addFolder('Epistemology', catPhil);

    // Assign documents to nested categories
    storeA.setBookFolders(book1Id, catDistributed); // Distributed Systems book -> Distributed Systems category
    storeA.setBookFolders(book2Id, catSystems);     // OS book -> Systems Architecture category
    storeA.setBookFolders(book3Id, catDistributed); // Spanner paper -> Distributed Systems category
    storeA.setBookFolders(book4Id, catDistributed); // Paxos paper -> Distributed Systems category

    // =========================================================================
    // STEP 3: Add tags and associations
    // =========================================================================
    const tagDistributed = storeA.ensureTag('Distributed');
    const tagArchitecture = storeA.ensureTag('Architecture');
    const tagClassic = storeA.ensureTag('Classic');
    const tagCloud = storeA.ensureTag('Cloud');

    storeA.tagBook(book1Id, tagDistributed);
    storeA.tagBook(book1Id, tagArchitecture);
    storeA.tagBook(book1Id, tagClassic);

    storeA.tagBook(book2Id, tagArchitecture);
    storeA.tagBook(book2Id, tagClassic);

    storeA.tagBook(book3Id, tagDistributed);
    storeA.tagBook(book3Id, tagCloud);

    storeA.tagBook(book4Id, tagDistributed);
    storeA.tagBook(book4Id, tagClassic);

    // =========================================================================
    // STEP 4: Bookmark several PDF pages
    // =========================================================================
    storeA.addBookmark(book1Id, 1, 'Preface');
    storeA.addBookmark(book1Id, 125, 'RPC Communication Protocols');
    storeA.addBookmark(book1Id, 450, 'Consensus and Byzantine Faults');

    storeA.addBookmark(book2Id, 1, 'Introduction to Operating Systems');
    storeA.addBookmark(book2Id, 312, 'Virtual Memory Management');

    storeA.addBookmark(book3Id, 3, 'TrueTime API Specification');

    // =========================================================================
    // STEP 5: Change reading progress
    // =========================================================================
    storeA.saveProgress(book1Id, 450);
    storeA.saveProgress(book2Id, 312);
    storeA.saveProgress(book3Id, 3);
    storeA.saveProgress(book4Id, 8); // Finished

    // =========================================================================
    // STEP 6: Generate reading history
    // =========================================================================
    storeA.recordReading(book1Id, 1, '2026-11-17T02:00:00.000Z');
    storeA.recordReading(book1Id, 50, '2026-11-17T02:15:00.000Z');
    storeA.recordReading(book1Id, 125, '2026-11-17T02:30:00.000Z');
    storeA.recordReading(book1Id, 450, '2026-11-17T02:50:00.000Z');

    storeA.recordReading(book2Id, 1, '2026-11-17T01:00:00.000Z');
    storeA.recordReading(book2Id, 312, '2026-11-17T01:45:00.000Z');

    // =========================================================================
    // STEP 7: Customize grid/list layout, sorting, and user preferences
    // =========================================================================
    const userPreferences = {
      'flipbook.layout': 'list',
      'flipbook.sort': 'last_opened_at',
      'flipbook.filter': 'all',
      'flipbook.paper': 'dark',
      'flipbook.readingZoom': '135',
      'flipbook.zoomSensitivity': 'fast',
      'flipbook.scrollSensitivity': 'normal',
      'flipbook.pageSound': 'true',
      'flipbook.sidebar': 'shown'
    };

    // Store custom library state
    storeA.setState('custom_user_note', 'Migrating to new M3 Max MacBook Pro');

    // =========================================================================
    // STEP 8: Create a complete backup
    // =========================================================================
    const backupFile = path.join(machineADir, 'Flipbook_Complete_Library.flipbookbackup');
    const backupResult = await createBackup({
      store: storeA,
      booksDir: booksDirA,
      offlineDir: offlineDirA,
      outputPath: backupFile,
      options: {
        includeAll: true,
        preferences: userPreferences
      }
    });

    assert.equal(backupResult.ok, true);
    assert.ok(fs.existsSync(backupFile));
    assert.equal(backupResult.summary.books, 4);
    assert.equal(backupResult.summary.localFiles, 2);
    assert.equal(backupResult.summary.cloudLinks, 2);
    assert.equal(backupResult.summary.offlineCopies, 1);
    assert.equal(backupResult.summary.bookmarks, 6);
    assert.equal(backupResult.summary.history, 6);

    // =========================================================================
    // STEP 9: Simulate a fresh Flipbook installation or clean library (Machine B)
    // =========================================================================
    const dbPathB = path.join(machineBDir, 'flipbook.db');
    const booksDirB = path.join(machineBDir, 'books');
    const offlineDirB = path.join(machineBDir, 'offline');
    fs.mkdirSync(booksDirB, { recursive: true });
    fs.mkdirSync(offlineDirB, { recursive: true });

    const storeB = createStore(dbPathB);
    // Machine B is a pristine clean slate
    assert.equal(storeB.listAll().length, 0);
    assert.equal(storeB.listFolders().length, 0);

    // =========================================================================
    // STEP 10: Import that backup into Machine B
    // =========================================================================
    const restoreResult = await restoreBackup({
      store: storeB,
      booksDir: booksDirB,
      offlineDir: offlineDirB,
      archivePath: backupFile,
      options: {
        conflictStrategy: 'replace',
        restorePreferences: true,
        restoreOfflineCopies: true
      }
    });

    assert.equal(restoreResult.ok, true);
    assert.equal(restoreResult.restored.books, 4);
    assert.equal(restoreResult.restored.localFiles, 2);
    assert.equal(restoreResult.restored.offlineCopies, 1);
    assert.equal(restoreResult.restored.bookmarks, 6);
    assert.equal(restoreResult.restored.readingHistory, 6);

    // =========================================================================
    // STEP 11: Verify EVERY restored feature
    // =========================================================================
    const allBooksB = storeB.listAll();
    assert.equal(allBooksB.length, 4, 'All 4 books must be restored');

    // 11.1 Check Local Book 1 (Distributed Systems)
    const b1Restored = allBooksB.find((b) => b.title === 'Distributed Systems: Concepts and Design');
    assert.ok(b1Restored, 'Book 1 must exist');
    assert.equal(b1Restored.author, 'George Coulouris');
    assert.equal(b1Restored.publisher, 'Addison-Wesley');
    assert.equal(b1Restored.genre, 'Computer Science');
    assert.equal(b1Restored.page_count, 950);
    assert.equal(b1Restored.is_favorite, 1);
    assert.equal(b1Restored.last_page, 450);
    assert.equal(b1Restored.origin, 'local');
    assert.equal(b1Restored.storage_status, 'offline');

    // Path must be inside Machine B's books directory, not Machine A!
    assert.ok(b1Restored.path.startsWith(booksDirB), 'Book 1 path must be inside Machine B directory');
    assert.ok(fs.existsSync(b1Restored.path), 'Book 1 PDF file must exist on Machine B disk');
    assert.equal(fs.readFileSync(b1Restored.path).toString(), pdf1Bytes.toString());

    // Cover must exist on Machine B
    assert.ok(b1Restored.cover_path.startsWith(booksDirB));
    assert.ok(fs.existsSync(b1Restored.cover_path));
    assert.equal(fs.readFileSync(b1Restored.cover_path).toString(), cover1Bytes.toString());

    // 11.2 Check Local Book 2 (Modern Operating Systems)
    const b2Restored = allBooksB.find((b) => b.title === 'Modern Operating Systems');
    assert.ok(b2Restored);
    assert.equal(b2Restored.author, 'Andrew S. Tanenbaum');
    assert.equal(b2Restored.last_page, 312);
    assert.ok(b2Restored.path.startsWith(booksDirB));
    assert.ok(fs.existsSync(b2Restored.path));
    assert.equal(fs.readFileSync(b2Restored.path).toString(), pdf2Bytes.toString());

    // 11.3 Check Cloud Book 3 (Spanner - with offline copy)
    const b3Restored = allBooksB.find((b) => b.title === 'Spanner: Google Globally-Distributed Database');
    assert.ok(b3Restored);
    assert.equal(b3Restored.origin, 'remote');
    assert.equal(b3Restored.remote_url, 'https://drive.google.com/file/d/1A2B3C4D5E/view');
    assert.equal(b3Restored.remote_provider, 'gdrive');
    assert.equal(b3Restored.remote_id, '1A2B3C4D5E');
    assert.equal(b3Restored.offline_state, 'complete');
    assert.ok(b3Restored.offline_copy_path.startsWith(offlineDirB));
    assert.ok(fs.existsSync(b3Restored.offline_copy_path));
    assert.equal(fs.readFileSync(b3Restored.offline_copy_path).toString(), offlineCopyBytes.toString());

    // 11.4 Check Cloud Book 4 (Paxos - online only)
    const b4Restored = allBooksB.find((b) => b.title === 'Paxos Made Simple');
    assert.ok(b4Restored);
    assert.equal(b4Restored.origin, 'remote');
    assert.equal(b4Restored.remote_url, 'https://1drv.ms/b/s!Am1234567890');
    assert.equal(b4Restored.remote_provider, 'onedrive');
    assert.equal(b4Restored.remote_id, 'onedrive-doc-456');
    assert.equal(b4Restored.offline_state, 'none');

    // 11.5 Verify nested categories and hierarchy
    const foldersB = storeB.listFolders();
    const csFolder = foldersB.find((f) => f.name === 'Computer Science');
    const systemsFolder = foldersB.find((f) => f.name === 'Systems Architecture');
    const distributedFolder = foldersB.find((f) => f.name === 'Distributed Systems');
    const philFolder = foldersB.find((f) => f.name === 'Philosophy');
    const epistemFolder = foldersB.find((f) => f.name === 'Epistemology');

    assert.ok(csFolder, 'Computer Science folder must exist');
    assert.ok(systemsFolder, 'Systems Architecture folder must exist');
    assert.ok(distributedFolder, 'Distributed Systems folder must exist');
    assert.ok(philFolder, 'Philosophy folder must exist');
    assert.ok(epistemFolder, 'Epistemology folder must exist');

    assert.equal(csFolder.parent_id, null, 'Computer Science is root category');
    assert.equal(systemsFolder.parent_id, csFolder.id, 'Systems Architecture parent must be Computer Science');
    assert.equal(distributedFolder.parent_id, systemsFolder.id, 'Distributed Systems parent must be Systems Architecture');

    assert.equal(philFolder.parent_id, null, 'Philosophy is root category');
    assert.equal(epistemFolder.parent_id, philFolder.id, 'Epistemology parent must be Philosophy');

    // 11.6 Verify document-to-category associations
    assert.equal(b1Restored.folder_id, distributedFolder.id, 'Book 1 must be in Distributed Systems category');
    assert.equal(b2Restored.folder_id, systemsFolder.id, 'Book 2 must be in Systems Architecture category');
    assert.equal(b3Restored.folder_id, distributedFolder.id, 'Book 3 must be in Distributed Systems category');
    assert.equal(b4Restored.folder_id, distributedFolder.id, 'Book 4 must be in Distributed Systems category');

    // 11.7 Verify tags and document associations
    const b1Tags = storeB.listBookTags(b1Restored.id).sort();
    assert.deepEqual(b1Tags, ['Architecture', 'Classic', 'Distributed']);

    const b2Tags = storeB.listBookTags(b2Restored.id).sort();
    assert.deepEqual(b2Tags, ['Architecture', 'Classic']);

    const b3Tags = storeB.listBookTags(b3Restored.id).sort();
    assert.deepEqual(b3Tags, ['Cloud', 'Distributed']);

    const b4Tags = storeB.listBookTags(b4Restored.id).sort();
    assert.deepEqual(b4Tags, ['Classic', 'Distributed']);

    // 11.8 Verify bookmarks
    const b1Bookmarks = storeB.listBookmarks(b1Restored.id);
    assert.equal(b1Bookmarks.length, 3);
    assert.equal(b1Bookmarks[0].page, 1);
    assert.equal(b1Bookmarks[0].label, 'Preface');
    assert.equal(b1Bookmarks[1].page, 125);
    assert.equal(b1Bookmarks[1].label, 'RPC Communication Protocols');
    assert.equal(b1Bookmarks[2].page, 450);
    assert.equal(b1Bookmarks[2].label, 'Consensus and Byzantine Faults');

    const b2Bookmarks = storeB.listBookmarks(b2Restored.id);
    assert.equal(b2Bookmarks.length, 2);
    assert.equal(b2Bookmarks[0].page, 1);
    assert.equal(b2Bookmarks[1].page, 312);

    const b3Bookmarks = storeB.listBookmarks(b3Restored.id);
    assert.equal(b3Bookmarks.length, 1);
    assert.equal(b3Bookmarks[0].page, 3);
    assert.equal(b3Bookmarks[0].label, 'TrueTime API Specification');

    // 11.9 Verify reading progress and resume point
    const b1Resume = storeB.resumePoint(b1Restored.id);
    assert.equal(b1Resume.page, 450);

    const b2Resume = storeB.resumePoint(b2Restored.id);
    assert.equal(b2Resume.page, 312);

    // 11.10 Verify reading history
    const b1History = storeB.listReadingHistory(b1Restored.id, 10);
    assert.equal(b1History.length, 4);
    assert.equal(b1History[0].page, 450);
    assert.equal(b1History[1].page, 125);
    assert.equal(b1History[2].page, 50);
    assert.equal(b1History[3].page, 1);

    // 11.11 Verify preferences and library state
    assert.deepEqual(restoreResult.preferences, userPreferences);
    assert.equal(restoreResult.preferences['flipbook.layout'], 'list');
    assert.equal(restoreResult.preferences['flipbook.sort'], 'last_opened_at');
    assert.equal(restoreResult.preferences['flipbook.paper'], 'dark');
    assert.equal(restoreResult.preferences['flipbook.readingZoom'], '135');

    assert.equal(storeB.getState('custom_user_note'), 'Migrating to new M3 Max MacBook Pro');
  } finally {
    cleanDir(machineADir);
    cleanDir(machineBDir);
  }
});
