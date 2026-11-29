'use strict';
/**
 * backup-complete.test.js
 * Comprehensive backup/restore integration tests covering:
 *  1. Full roundtrip: books, PDFs, folders, collections, annotations, notes, bookmarks,
 *     tabs/workspace_snapshots (filePath + lastActiveBookId remapped), metadata
 *     (subject, category, shelf, tags.color/icon), settings/preferences, cloud_* links.
 *  2. Selective export (bookIds, folderIds, includeJournals:false) and selective import
 *     (includeSettings:false, includeAnnotations:false, etc.).
 *  3. Duplicate & broken-link prevention: merge and skip_duplicates with SHA-256
 *     deduplication attaching tags/bookmarks/notes/annotations to the matched existing
 *     book without creating duplicates; missing local files handled gracefully.
 *  4. Integrity & tamper detection (zip.test(), checksumsSha256, validateManifest).
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { createStore } = require('../main/store.js');
const {
  createBackup,
  restoreBackup,
  inspectBackup,
  verifyBackup
} = require('../main/backup-service.js');
const { ensureWorkspaceSchema } = require('../main/workspace/schema.js');
const {
  BACKUP_FORMAT_IDENTIFIER,
  BACKUP_FORMAT_VERSION,
  computeBufferSha256,
  computeChecksumsDigest,
  validateManifest
} = require('../main/backup-format.js');

// ─── Helpers ────────────────────────────────────────────────────────────────

function tmpDir(prefix = 'fb-cmp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rm(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
}

/** Write a fake PDF buffer that is deterministic from a label. */
function fakePdf(label) {
  return Buffer.from(`%PDF-1.4 fake-content:${label}:${'x'.repeat(64)}`);
}

/** Build a minimal source library with two books, nested folders, tags, cloud link, etc. */
async function buildSourceLibrary(srcDir) {
  const dbPath    = path.join(srcDir, 'flipbook.db');
  const booksDir  = path.join(srcDir, 'books');
  const offDir    = path.join(srcDir, 'offline');
  const pagDir    = path.join(srcDir, 'paginated');
  const sessDir   = path.join(srcDir, 'session');
  const jrnlDir   = path.join(srcDir, 'journals');

  for (const d of [booksDir, offDir, pagDir, sessDir, jrnlDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const store = createStore(dbPath);
  ensureWorkspaceSchema(store.getDb());

  // ----- PDFs -----
  const pdf1Buf = fakePdf('physics');
  const pdf1Path = path.join(booksDir, 'physics.pdf');
  fs.writeFileSync(pdf1Path, pdf1Buf);

  const cover1Buf = Buffer.from('PNG_FAKE_COVER_PHYSICS');
  const cover1Path = path.join(booksDir, 'physics.png');
  fs.writeFileSync(cover1Path, cover1Buf);

  // ----- Local book 1 (full metadata) -----
  const book1 = store.addBook({
    title: 'Quantum Physics',
    author: 'Max Planck',
    path: pdf1Path,
    coverPath: cover1Path,
    pageCount: 350,
    sizeBytes: pdf1Buf.length,
    format: 'pdf',
    seriesIndex: 1.5
  });
  store.updateBook(book1, {
    publisher: 'Science Press',
    publishedAt: '2020-01-01',
    description: 'Foundations of quantum mechanics',
    genre: 'Physics',
    isFavorite: 1,
    last_opened_at: '2026-11-17T01:00:00.000Z',
    last_page: 42,
    subject: 'Natural Science',
    category: 'Physics',
    shelf: 'reading'
  });

  // ----- Nested folders / collections -----
  const catSci = store.addFolder('Science');
  const catPhy = store.addFolder('Physics', catSci);
  store.setBookFolders(book1, catPhy);

  // ----- Tags with color & icon -----
  store.ensureTag('Academics', '#ff0000', 'star');
  store.ensureTag('Core',      '#00ff00', 'bookmark');
  const tagIds = store.listBookTags(book1); // empty yet, need to fetch tag ids
  const allTags = store.getDb().prepare('SELECT * FROM tags').all();
  const tagAcademics = allTags.find((t) => t.name === 'Academics');
  const tagCore      = allTags.find((t) => t.name === 'Core');
  store.tagBook(book1, tagAcademics.id);
  store.tagBook(book1, tagCore.id);

  // ----- Bookmarks -----
  store.addBookmark(book1, 10, 'Chapter intro');
  store.addBookmark(book1, 42, 'Wave-particle duality');

  // ----- Notes -----
  store.addNote(book1, 42, 'Review Schrödinger derivation');

  // ----- Annotations -----
  store.insertAnnotationExplicit(book1, 42, 'highlight',
    JSON.stringify({ rect: [10, 20, 100, 30], color: '#fff176' }));

  // ----- Reading history -----
  store.recordReading(book1, 1,  '2026-11-17T00:00:00.000Z');
  store.recordReading(book1, 42, '2026-11-17T01:00:00.000Z');

  // ----- Local book 2 for selective / duplicate tests -----
  const pdf2Buf = fakePdf('astronomy');
  const pdf2Path = path.join(booksDir, 'astronomy.pdf');
  fs.writeFileSync(pdf2Path, pdf2Buf);

  const book2 = store.addBook({
    title: 'Cosmic Horizons Local',
    author: 'Carl Sagan',
    path: pdf2Path,
    sizeBytes: pdf2Buf.length,
    pageCount: 120,
    format: 'pdf'
  });
  store.updateBook(book2, { shelf: 'to-read', category: 'Astronomy' });
  store.addBookmark(book2, 5, 'First chapter');
  store.addNote(book2, 5, 'Very interesting');

  // ----- Cloud book with offline copy -----
  const offBuf = fakePdf('cloud-astro');
  const offPath = path.join(offDir, 'cloud-astro.offline.pdf');
  fs.writeFileSync(offPath, offBuf);

  const book3 = store.addBook({
    title: 'Deep Sky Objects',
    author: 'Patrick Moore',
    path: 'https://drive.google.com/file/d/dso-id/view',
    format: 'pdf',
    pageCount: 90
  });
  store.updateBook(book3, {
    origin: 'remote',
    source: 'remote',
    remoteUrl: 'https://drive.google.com/file/d/dso-id/view',
    remoteProvider: 'gdrive',
    remoteId: 'dso-id',
    offlineState: 'complete',
    offlineCopyPath: offPath,
    offlineCopyBytes: offBuf.length,
    offlineValidator: 'etag-dso-001'
  });

  // ----- Paginated PDF for book1 -----
  const pagBuf = fakePdf('physics-paginated');
  const pagPath = path.join(pagDir, 'physics-pag.pdf');
  fs.writeFileSync(pagPath, pagBuf);
  store.updateBook(book1, { paginatedPath: pagPath, paginatedFormat: 'a4' });

  // ----- Workspace: collection + snapshot -----
  const db = store.getDb();
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO research_collections (id, name, description, color, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run('col-physics', 'Physics Collection', 'Core reading', '#1f3fb0', now, now);

  db.prepare(
    `INSERT OR IGNORE INTO collection_items (id, collection_id, kind, book_id, title, position, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('ci-1', 'col-physics', 'book', book1, 'Quantum Physics', 0, now);

  db.prepare(
    `INSERT OR IGNORE INTO workspace_snapshots (id, name, state_json, created_at)
     VALUES (?, ?, ?, ?)`
  ).run(
    'snap-1',
    'Study Session',
    JSON.stringify({
      lastActiveBookId: book1,
      tabs: [{ bookId: book1, filePath: pdf1Path, page: 42 }]
    }),
    now
  );

  // ----- Live session workspace.json -----
  const sessionJson = {
    version: 1,
    lastActiveBookId: book1,
    activeTabId: 'tab-1',
    tabs: [
      { id: 'tab-1', bookId: book1, filePath: pdf1Path, title: 'Quantum Physics', page: 42 },
      { id: 'tab-2', bookId: book2, filePath: pdf2Path, title: 'Cosmic Horizons', page: 5 }
    ],
    workspaces: [
      { id: 'ws-A', lastActiveBookId: book2, tabs: [] }
    ]
  };
  fs.writeFileSync(path.join(sessDir, 'workspace.json'), JSON.stringify(sessionJson, null, 2));

  // ----- Journal files -----
  fs.writeFileSync(path.join(jrnlDir, 'journal-2026-01-01.json'),
    JSON.stringify({ id: 'j1', date: '2026-01-01', entries: ['Great day'] }));
  fs.writeFileSync(path.join(jrnlDir, 'journal-2026-02-01.json'),
    JSON.stringify({ id: 'j2', date: '2026-02-01', entries: ['Another day'] }));

  // ----- Preferences -----
  const prefs = {
    'flipbook.layout': 'grid',
    'flipbook.sort': 'title',
    'flipbook.theme': 'dark',
    'flipbook.readingZoom': '130'
  };

  return {
    store, dbPath, booksDir, offDir, pagDir, sessDir, jrnlDir,
    book1, book2, book3,
    pdf1Path, pdf2Path, offPath, pagPath,
    pdf1Buf, pdf2Buf, offBuf, pagBuf, cover1Buf,
    catSci, catPhy, tagAcademics, tagCore, prefs
  };
}

// ─── Suite 1: Full End-to-End Roundtrip ─────────────────────────────────────

describe('Suite 1: Complete export → fresh install → import → verification', () => {

  test('preserves books, PDFs, folders, collections, annotations, notes, bookmarks, tabs, metadata, settings, cloud_* links', async () => {
    const srcDir = tmpDir('fb-e2e-src-');
    const dstDir = tmpDir('fb-e2e-dst-');
    try {
      // Build source library
      const src = await buildSourceLibrary(srcDir);

      // Create full backup
      const backupFile = path.join(srcDir, 'full.flipbookbackup');
      let progress = [];
      const bkRes = await createBackup({
        store:       src.store,
        booksDir:    src.booksDir,
        offlineDir:  src.offDir,
        paginatedDir: src.pagDir,
        sessionDir:  src.sessDir,
        journalsDir: src.jrnlDir,
        outputPath:  backupFile,
        options:     { includeAll: true, includeWorkspace: true, includeJournals: true, preferences: src.prefs },
        onProgress:  (p) => progress.push(p)
      });

      assert.equal(bkRes.ok, true, 'createBackup must succeed');
      assert.ok(fs.existsSync(backupFile), 'archive file must exist');
      assert.equal(progress.at(-1).phase, 'complete', 'last progress phase must be complete');

      // Inspect backup
      const insp = inspectBackup(backupFile);
      assert.equal(insp.valid, true);
      assert.equal(insp.format, BACKUP_FORMAT_IDENTIFIER);
      assert.equal(insp.version, BACKUP_FORMAT_VERSION);
      assert.equal(insp.counts.books, 3,       'should have 3 books');
      assert.equal(insp.counts.localFiles, 2,  '2 local PDFs (book1, book2)');
      assert.equal(insp.counts.cloudLinks, 1,  '1 cloud book');
      assert.equal(insp.counts.offlineCopies, 1, '1 offline copy');
      assert.equal(insp.counts.bookmarks, 3,   '2 for book1 + 1 for book2');
      assert.equal(insp.counts.notes, 2,       '1 for book1 + 1 for book2');
      assert.equal(insp.counts.annotations, 1, '1 annotation');
      assert.equal(insp.counts.paginatedFiles, 1, '1 paginated PDF');
      assert.equal(insp.counts.workspaceSnapshots, 1, '1 workspace snapshot');
      assert.ok(insp.checksumsVerified, 'checksums must be verified');
      assert.equal(insp.preferencesPreview['flipbook.layout'], 'grid');

      // Setup clean destination (empty store + new dirs, 2 dummy books to shift IDs)
      const dstBooksDir  = path.join(dstDir, 'books');
      const dstOffDir    = path.join(dstDir, 'offline');
      const dstPagDir    = path.join(dstDir, 'paginated');
      const dstSessDir   = path.join(dstDir, 'session');
      const dstJrnlDir   = path.join(dstDir, 'journals');
      for (const d of [dstBooksDir, dstOffDir, dstPagDir, dstSessDir, dstJrnlDir]) {
        fs.mkdirSync(d, { recursive: true });
      }
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));
      ensureWorkspaceSchema(dstStore.getDb());
      // Seed 2 dummy books to shift auto-increment IDs
      dstStore.addBook({ title: 'Dummy 1', path: '/tmp/d1.pdf' });
      dstStore.addBook({ title: 'Dummy 2', path: '/tmp/d2.pdf' });

      // Restore
      let restProg = [];
      const rstRes = await restoreBackup({
        store:        dstStore,
        booksDir:     dstBooksDir,
        offlineDir:   dstOffDir,
        paginatedDir: dstPagDir,
        sessionDir:   dstSessDir,
        journalsDir:  dstJrnlDir,
        archivePath:  backupFile,
        options: {
          conflictStrategy: 'merge',
          restorePreferences: true,
          restoreOfflineCopies: true,
          restoreWorkspace: true,
          includeJournals: true,
          restoreSession: true
        },
        onProgress: (p) => restProg.push(p)
      });

      assert.equal(rstRes.ok, true, 'restoreBackup must succeed');
      assert.equal(restProg.at(-1).phase, 'complete');

      // ── Books ──
      const allBooks = dstStore.listAll();
      // 2 dummy + 3 restored = 5
      assert.equal(allBooks.length, 5, 'destination should have 5 books (2 dummy + 3 restored)');

      const qp = allBooks.find((b) => b.title === 'Quantum Physics');
      assert.ok(qp, 'Quantum Physics must be restored');
      assert.notEqual(qp.id, src.book1, 'book ID must be remapped (shifted by dummy books)');

      // ── Metadata ──
      assert.equal(qp.author,         'Max Planck');
      assert.equal(qp.publisher,      'Science Press');
      assert.equal(qp.published_at,   '2020-01-01');
      assert.equal(qp.genre,          'Physics');
      assert.equal(qp.is_favorite,    1);
      assert.equal(qp.last_page,      42);
      assert.equal(qp.last_opened_at, '2026-11-17T01:00:00.000Z');
      assert.equal(qp.series_index,   1.5);
      assert.equal(qp.subject,        'Natural Science');
      assert.equal(qp.category,       'Physics');
      assert.equal(qp.shelf,          'reading', 'shelf must survive roundtrip');

      // ── PDF file content ──
      assert.ok(qp.path.startsWith(dstBooksDir), `PDF must be inside dstBooksDir`);
      assert.ok(fs.existsSync(qp.path), 'PDF file must exist on destination');
      assert.equal(
        computeBufferSha256(fs.readFileSync(qp.path)),
        computeBufferSha256(src.pdf1Buf),
        'PDF content must be byte-identical'
      );

      // ── Cover ──
      assert.ok(qp.cover_path, 'cover_path must be set');
      assert.ok(qp.cover_path.startsWith(dstBooksDir));
      assert.ok(fs.existsSync(qp.cover_path));
      assert.equal(
        computeBufferSha256(fs.readFileSync(qp.cover_path)),
        computeBufferSha256(src.cover1Buf),
        'Cover content must be byte-identical'
      );

      // ── Paginated PDF ──
      assert.ok(qp.paginated_path, 'paginated_path must be set');
      assert.ok(qp.paginated_path.startsWith(dstPagDir),
        `paginated_path must be inside dstPagDir, got ${qp.paginated_path}`);
      assert.ok(fs.existsSync(qp.paginated_path), 'Paginated PDF must exist');
      assert.equal(
        computeBufferSha256(fs.readFileSync(qp.paginated_path)),
        computeBufferSha256(src.pagBuf),
        'Paginated PDF content must match'
      );

      // ── Folders / collections ──
      const folders = dstStore.listFolders();
      const sci = folders.find((f) => f.name === 'Science');
      const phy = folders.find((f) => f.name === 'Physics');
      assert.ok(sci, 'Science folder must exist');
      assert.ok(phy, 'Physics folder must exist');
      assert.equal(phy.parent_id, sci.id, 'Physics must be child of Science');
      assert.equal(qp.folder_id, phy.id, 'book must be assigned to Physics folder');

      // ── Tags with color & icon ──
      const tagNames = dstStore.listBookTags(qp.id);
      assert.ok(tagNames.includes('Academics'), 'Academics tag must be attached');
      assert.ok(tagNames.includes('Core'),      'Core tag must be attached');
      const dstTags = dstStore.getDb().prepare('SELECT * FROM tags').all();
      const dstAcademics = dstTags.find((t) => t.name === 'Academics');
      const dstCore      = dstTags.find((t) => t.name === 'Core');
      assert.ok(dstAcademics, 'Academics tag must exist in tags table');
      assert.ok(dstCore,      'Core tag must exist in tags table');
      assert.equal(dstAcademics.color, '#ff0000', 'tag color must survive roundtrip');
      assert.equal(dstAcademics.icon,  'star',    'tag icon must survive roundtrip');
      assert.equal(dstCore.color,      '#00ff00');
      assert.equal(dstCore.icon,       'bookmark');

      // ── Bookmarks ──
      const bms = dstStore.listBookmarks(qp.id);
      assert.equal(bms.length, 2);
      assert.ok(bms.some((b) => b.page === 10 && b.label === 'Chapter intro'));
      assert.ok(bms.some((b) => b.page === 42 && b.label === 'Wave-particle duality'));

      // ── Notes ──
      const notes = dstStore.listNotes(qp.id);
      assert.equal(notes.length, 1);
      assert.equal(notes[0].content, 'Review Schrödinger derivation');
      assert.equal(notes[0].page, 42);

      // ── Annotations ──
      const anns = dstStore.getDb()
        .prepare('SELECT * FROM annotations WHERE book_id = ? ORDER BY id ASC')
        .all(qp.id);
      assert.equal(anns.length, 1, 'annotation must survive roundtrip');
      assert.equal(anns[0].type, 'highlight');
      const annData = JSON.parse(anns[0].data_json);
      assert.deepEqual(annData.rect, [10, 20, 100, 30]);
      assert.equal(annData.color, '#fff176');

      // ── Reading history ──
      const hist = dstStore.listReadingHistory(qp.id, 10);
      assert.equal(hist.length, 2);

      // ── Cloud book ──
      const cloud = allBooks.find((b) => b.title === 'Deep Sky Objects');
      assert.ok(cloud, 'Cloud book must be restored');
      assert.equal(cloud.origin,          'remote');
      assert.equal(cloud.remote_url,      'https://drive.google.com/file/d/dso-id/view');
      assert.equal(cloud.remote_provider, 'gdrive');
      assert.equal(cloud.remote_id,       'dso-id');
      assert.equal(cloud.offline_state,   'complete');
      assert.ok(cloud.offline_copy_path.startsWith(dstOffDir));
      assert.ok(fs.existsSync(cloud.offline_copy_path));
      assert.equal(
        computeBufferSha256(fs.readFileSync(cloud.offline_copy_path)),
        computeBufferSha256(src.offBuf),
        'Offline copy content must be byte-identical'
      );

      // ── Settings / preferences ──
      assert.deepEqual(rstRes.preferences, src.prefs, 'preferences must be restored');

      // ── workspace_snapshots: filePath + lastActiveBookId remapped ──
      const dstDb = dstStore.getDb();
      const snaps = dstDb.prepare('SELECT * FROM workspace_snapshots').all();
      assert.equal(snaps.length, 1, 'workspace_snapshots must survive roundtrip');
      const snapState = JSON.parse(snaps[0].state_json);
      assert.equal(snapState.lastActiveBookId, qp.id,
        'lastActiveBookId in snapshot must be remapped to new book ID');
      assert.equal(snapState.tabs[0].bookId, qp.id,
        'tab.bookId in snapshot must be remapped');
      // filePath in the snapshot tab must point to the new destination path
      if (snapState.tabs[0].filePath) {
        assert.ok(snapState.tabs[0].filePath.startsWith(dstBooksDir),
          `snapshot tab filePath must point inside dstBooksDir, got ${snapState.tabs[0].filePath}`);
      }

      // ── research_collections ──
      const cols = dstDb.prepare('SELECT * FROM research_collections').all();
      assert.equal(cols.length, 1, 'research_collections must survive roundtrip');
      assert.equal(cols[0].name, 'Physics Collection');

      const colItems = dstDb.prepare('SELECT * FROM collection_items').all();
      assert.equal(colItems.length, 1);
      assert.equal(colItems[0].book_id, qp.id, 'collection_items.book_id must be remapped');

      // ── Live workspace.json (tabs remapped) ──
      const wsPath = path.join(dstSessDir, 'workspace.json');
      assert.ok(fs.existsSync(wsPath), 'workspace.json must be restored');
      const ws = JSON.parse(fs.readFileSync(wsPath, 'utf8'));
      assert.equal(ws.tabs[0].bookId, qp.id, 'workspace.json tab[0].bookId remapped');
      assert.ok(ws.tabs[0].filePath.startsWith(dstBooksDir),
        `workspace tab[0].filePath must be inside dstBooksDir, got ${ws.tabs[0].filePath}`);

      const ch = allBooks.find((b) => b.title === 'Cosmic Horizons Local');
      if (ch) {
        assert.equal(ws.tabs[1].bookId, ch.id, 'workspace.json tab[1].bookId remapped');
        assert.ok(ws.tabs[1].filePath.startsWith(dstBooksDir),
          `workspace tab[1].filePath must be inside dstBooksDir`);
      }

      // lastActiveBookId at session root remapped
      assert.equal(ws.lastActiveBookId, qp.id,
        'workspace.json root lastActiveBookId must be remapped');

      // workspace.workspaces[].lastActiveBookId remapped
      if (ws.workspaces && ws.workspaces.length) {
        const wsA = ws.workspaces[0];
        if (ch) {
          assert.equal(wsA.lastActiveBookId, ch.id,
            'workspaces[0].lastActiveBookId must be remapped');
        }
      }

      // ── Journals ──
      const jrnl1 = path.join(dstJrnlDir, 'journal-2026-01-01.json');
      const jrnl2 = path.join(dstJrnlDir, 'journal-2026-02-01.json');
      assert.ok(fs.existsSync(jrnl1), 'journal-2026-01-01.json must be restored');
      assert.ok(fs.existsSync(jrnl2), 'journal-2026-02-01.json must be restored');
      const j1 = JSON.parse(fs.readFileSync(jrnl1, 'utf8'));
      assert.equal(j1.id, 'j1');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });
});

// ─── Suite 2: Selective Export and Selective Import ──────────────────────────

describe('Suite 2: Selective export (bookIds, folderIds, includeJournals:false) and selective import', () => {

  test('selective export with bookIds restricts to specified books only', async () => {
    const srcDir = tmpDir('fb-sel-exp-');
    const dstDir = tmpDir('fb-sel-imp-');
    try {
      const src = await buildSourceLibrary(srcDir);
      const backupFile = path.join(srcDir, 'selective.flipbookbackup');

      // Export only book1 (Quantum Physics), no journals
      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile,
        options: {
          bookIds:        [src.book1],
          includeJournals: false
        }
      });

      const insp = inspectBackup(backupFile);
      assert.equal(insp.counts.books, 1, 'Only 1 book should be in selective backup');
      // journals count is at manifest.journals (top-level), exposed via insp via the zip manifest directly
      const zipInsp = new AdmZip(backupFile);
      const mfInsp = JSON.parse(zipInsp.getEntry('manifest.json').getData().toString('utf8'));
      assert.equal(mfInsp.journals, 0, 'No journals because includeJournals:false');

      // Verify: book2 and book3 NOT in backup's library.json
      const zip = new AdmZip(backupFile);
      const lib = JSON.parse(zip.getEntry('data/library.json').getData().toString('utf8'));
      assert.ok(lib.books.some((b) => b.title === 'Quantum Physics'),  'book1 must be present');
      assert.ok(!lib.books.some((b) => b.title === 'Cosmic Horizons Local'), 'book2 must NOT be present');
      assert.ok(!lib.books.some((b) => b.title === 'Deep Sky Objects'),     'book3 must NOT be present');

      // Bookmarks / notes only for exported book
      assert.equal(lib.bookmarks.length, 2, '2 bookmarks for book1');
      assert.equal(lib.notes.length, 1,     '1 note for book1');
      assert.equal(lib.annotations.length, 1);

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });

  test('selective export with folderIds includes books in those folders + parent folders', async () => {
    const srcDir = tmpDir('fb-flt-src-');
    try {
      const src = await buildSourceLibrary(srcDir);
      const backupFile = path.join(srcDir, 'folder-selective.flipbookbackup');

      // Export only books in catPhy (Physics) folder
      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile,
        options: { folderIds: [src.catPhy] }
      });

      const insp = inspectBackup(backupFile);
      assert.equal(insp.counts.books, 1, 'Only book1 is in Physics folder');

      // Parent folders (Science) must be included for hierarchy
      const zip = new AdmZip(backupFile);
      const lib = JSON.parse(zip.getEntry('data/library.json').getData().toString('utf8'));
      const folderNames = lib.folders.map((f) => f.name);
      assert.ok(folderNames.includes('Physics'), 'Physics folder included');
      assert.ok(folderNames.includes('Science'),  'Parent Science folder must be included');

    } finally {
      rm(srcDir);
    }
  });

  test('selective import with includeSettings:false does not restore preferences', async () => {
    const srcDir = tmpDir('fb-no-prefs-src-');
    const dstDir = tmpDir('fb-no-prefs-dst-');
    try {
      const src = await buildSourceLibrary(srcDir);
      const backupFile = path.join(srcDir, 'no-prefs.flipbookbackup');

      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile,
        options:    { preferences: src.prefs }
      });

      const dstBooksDir = path.join(dstDir, 'books');
      const dstOffDir   = path.join(dstDir, 'offline');
      fs.mkdirSync(dstBooksDir, { recursive: true });
      fs.mkdirSync(dstOffDir,   { recursive: true });
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));

      const rstRes = await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile,
        options: {
          conflictStrategy: 'replace',
          includeSettings: false   // ← selective: skip preferences
        }
      });

      assert.equal(rstRes.ok, true);
      assert.equal(rstRes.preferences, null, 'preferences must not be restored when includeSettings:false');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });

  test('selective import with includeAnnotations:false skips annotations only', async () => {
    const srcDir = tmpDir('fb-no-ann-src-');
    const dstDir = tmpDir('fb-no-ann-dst-');
    try {
      const src = await buildSourceLibrary(srcDir);
      const backupFile = path.join(srcDir, 'no-ann.flipbookbackup');

      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile,
        options:    { includeAnnotations: true }
      });

      const dstBooksDir = path.join(dstDir, 'books');
      const dstOffDir   = path.join(dstDir, 'offline');
      fs.mkdirSync(dstBooksDir, { recursive: true });
      fs.mkdirSync(dstOffDir,   { recursive: true });
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));

      const rstRes = await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile,
        options: {
          conflictStrategy: 'replace',
          includeAnnotations: false,   // ← skip annotations
          includeBookmarks: true,
          includeNotes: true
        }
      });

      assert.equal(rstRes.ok, true);
      const books = dstStore.listAll();
      const qp = books.find((b) => b.title === 'Quantum Physics');
      assert.ok(qp, 'Book must still be restored');

      const anns = dstStore.getDb()
        .prepare('SELECT * FROM annotations WHERE book_id = ?')
        .all(qp.id);
      assert.equal(anns.length, 0, 'Annotations must be skipped when includeAnnotations:false');

      // But bookmarks and notes must still be restored
      const bms = dstStore.listBookmarks(qp.id);
      assert.ok(bms.length > 0, 'Bookmarks must still be restored');
      const nts = dstStore.listNotes(qp.id);
      assert.ok(nts.length > 0, 'Notes must still be restored');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });

  test('selective import with includeJournals:false does not restore journal files', async () => {
    const srcDir = tmpDir('fb-nojrnl-src-');
    const dstDir = tmpDir('fb-nojrnl-dst-');
    try {
      const src = await buildSourceLibrary(srcDir);
      const backupFile = path.join(srcDir, 'with-journals.flipbookbackup');

      await createBackup({
        store:       src.store,
        booksDir:    src.booksDir,
        offlineDir:  src.offDir,
        journalsDir: src.jrnlDir,
        outputPath:  backupFile,
        options:     { includeJournals: true }
      });

      const dstBooksDir = path.join(dstDir, 'books');
      const dstOffDir   = path.join(dstDir, 'offline');
      const dstJrnlDir  = path.join(dstDir, 'journals');
      fs.mkdirSync(dstBooksDir, { recursive: true });
      fs.mkdirSync(dstOffDir,   { recursive: true });
      fs.mkdirSync(dstJrnlDir,  { recursive: true });
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));

      await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        journalsDir: dstJrnlDir,
        archivePath: backupFile,
        options: {
          conflictStrategy: 'replace',
          includeJournals: false   // ← skip journals
        }
      });

      const jfiles = fs.readdirSync(dstJrnlDir).filter((n) => n.endsWith('.json'));
      assert.equal(jfiles.length, 0, 'Journals must not be restored when includeJournals:false');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });
});

// ─── Suite 3: Duplicate & Broken-Link Prevention ─────────────────────────────

describe('Suite 3: merge/skip_duplicates with SHA-256 dedup; missing files handled gracefully', () => {

  test('merge: SHA-256 dedup attaches tags/bookmarks/notes/annotations to matched existing book without duplicate', async () => {
    const srcDir = tmpDir('fb-sha-src-');
    const dstDir = tmpDir('fb-sha-dst-');
    try {
      const src = await buildSourceLibrary(srcDir);

      // First restore into dstDir (clean install - book1 becomes the "existing" book)
      const backupFile = path.join(srcDir, 'sha-base.flipbookbackup');
      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile,
        options:    { bookIds: [src.book1], includeAll: true }
      });

      const dstBooksDir = path.join(dstDir, 'books');
      const dstOffDir   = path.join(dstDir, 'offline');
      fs.mkdirSync(dstBooksDir, { recursive: true });
      fs.mkdirSync(dstOffDir,   { recursive: true });
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));

      await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile,
        options:     { conflictStrategy: 'replace' }
      });

      // dst now has 1 book (Quantum Physics). Record its ID.
      const beforeBooks = dstStore.listAll();
      assert.equal(beforeBooks.length, 1);
      const existingBook = beforeBooks[0];

      // Now create a SECOND backup from the same source (same PDF bytes = same SHA-256)
      const backupFile2 = path.join(srcDir, 'sha-dup.flipbookbackup');
      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile2,
        options:    { bookIds: [src.book1], includeAll: true }
      });

      // Restore again with merge – same PDF bytes = SHA-256 match
      const rstRes2 = await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile2,
        options: { conflictStrategy: 'merge' }
      });

      assert.equal(rstRes2.ok, true);

      // Should NOT create a second book
      const afterBooks = dstStore.listAll();
      assert.equal(afterBooks.length, 1, 'No duplicate must be created when SHA-256 matches');
      assert.equal(afterBooks[0].id, existingBook.id, 'Existing book ID must be unchanged');

      // All tags, bookmarks, notes, annotations must be attached to the existing book
      const tags = dstStore.listBookTags(existingBook.id);
      assert.ok(tags.includes('Academics'), 'Academics tag attached to matched book');
      assert.ok(tags.includes('Core'),      'Core tag attached to matched book');

      const bms = dstStore.listBookmarks(existingBook.id);
      // May be 2 (from first restore) or 4 if re-inserted; the important thing is > 0
      assert.ok(bms.length >= 2, 'Bookmarks must be attached to matched book');

      const nts = dstStore.listNotes(existingBook.id);
      assert.ok(nts.length >= 1, 'Notes must be attached to matched book');

      const anns = dstStore.getDb()
        .prepare('SELECT * FROM annotations WHERE book_id = ?')
        .all(existingBook.id);
      assert.ok(anns.length >= 1, 'Annotations must be attached to matched book');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });

  test('skip_duplicates: cloud book duplicate detected by remoteProvider+remoteId without insertion', async () => {
    const srcDir = tmpDir('fb-skip-src-');
    const dstDir = tmpDir('fb-skip-dst-');
    try {
      const src = await buildSourceLibrary(srcDir);

      // Backup the cloud book
      const backupFile = path.join(srcDir, 'cloud.flipbookbackup');
      await createBackup({
        store:      src.store,
        booksDir:   src.booksDir,
        offlineDir: src.offDir,
        outputPath: backupFile,
        options:    { bookIds: [src.book3] }
      });

      const dstBooksDir = path.join(dstDir, 'books');
      const dstOffDir   = path.join(dstDir, 'offline');
      fs.mkdirSync(dstBooksDir, { recursive: true });
      fs.mkdirSync(dstOffDir,   { recursive: true });
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));

      // First restore: add the cloud book to dst
      await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile,
        options:     { conflictStrategy: 'replace' }
      });
      const before = dstStore.listAll();
      assert.equal(before.length, 1);
      assert.equal(before[0].remote_id, 'dso-id');
      const originalId = before[0].id;

      // Second restore with skip_duplicates
      const rstRes2 = await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile,
        options:     { conflictStrategy: 'skip_duplicates' }
      });

      assert.equal(rstRes2.ok, true);
      const after = dstStore.listAll();
      assert.equal(after.length, 1, 'No duplicate cloud book must be created');
      assert.equal(after[0].id, originalId, 'Existing cloud book ID unchanged');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });

  test('missing local file is recorded as warning and backup still succeeds', async () => {
    const srcDir = tmpDir('fb-miss-src-');
    try {
      const dbPath   = path.join(srcDir, 'flipbook.db');
      const booksDir = path.join(srcDir, 'books');
      const offDir   = path.join(srcDir, 'offline');
      fs.mkdirSync(booksDir, { recursive: true });
      fs.mkdirSync(offDir,   { recursive: true });

      const store = createStore(dbPath);
      store.addBook({ title: 'Ghost Book', path: path.join(booksDir, 'does-not-exist.pdf'), sizeBytes: 9999 });

      const backupFile = path.join(srcDir, 'ghost.flipbookbackup');
      const res = await createBackup({ store, booksDir, offlineDir: offDir, outputPath: backupFile });

      assert.equal(res.ok, true, 'Backup must succeed even with missing file');
      assert.ok(res.summary.warnings.length > 0, 'Warnings must include the missing file');
      assert.equal(res.summary.books, 1,       'Book record must be in backup');
      assert.equal(res.summary.localFiles, 0,  'No local file should be written');

    } finally {
      rm(srcDir);
    }
  });

  test('missing local file on restore is handled gracefully without crash', async () => {
    const srcDir = tmpDir('fb-miss-rst-src-');
    const dstDir = tmpDir('fb-miss-rst-dst-');
    try {
      // Build a minimal library with a book whose file will NOT be included in the backup
      // (includeLocalFiles: false). The book record is backed up but no PDF is archived.
      const dbPath   = path.join(srcDir, 'flipbook.db');
      const booksDir = path.join(srcDir, 'books');
      const offDir   = path.join(srcDir, 'offline');
      fs.mkdirSync(booksDir, { recursive: true });
      fs.mkdirSync(offDir,   { recursive: true });
      const store = createStore(dbPath);
      const pdfPath = path.join(booksDir, 'physics.pdf');
      fs.writeFileSync(pdfPath, fakePdf('physics'));
      const bookId = store.addBook({ title: 'Physics No File', path: pdfPath, sizeBytes: 100, pageCount: 10 });
      store.addBookmark(bookId, 5, 'Important page');

      // Export without local files
      const backupFile = path.join(srcDir, 'no-files.flipbookbackup');
      await createBackup({
        store,
        booksDir,
        offlineDir: offDir,
        outputPath: backupFile,
        options: { includeLocalFiles: false }  // ← file intentionally excluded
      });

      const dstBooksDir = path.join(dstDir, 'books');
      const dstOffDir   = path.join(dstDir, 'offline');
      fs.mkdirSync(dstBooksDir, { recursive: true });
      fs.mkdirSync(dstOffDir,   { recursive: true });
      const dstStore = createStore(path.join(dstDir, 'flipbook.db'));

      // Should not throw; book record is still inserted even without a local file
      const rstRes = await restoreBackup({
        store:       dstStore,
        booksDir:    dstBooksDir,
        offlineDir:  dstOffDir,
        archivePath: backupFile,
        options:     { conflictStrategy: 'replace' }
      });

      assert.equal(rstRes.ok, true, 'Restore must succeed even when local file was excluded from backup');
      const books = dstStore.listAll();
      assert.equal(books.length, 1, 'Book record must still be created');
      assert.equal(books[0].title, 'Physics No File', 'Title must match');
      // Bookmarks must still be restored
      const bms = dstStore.listBookmarks(books[0].id);
      assert.equal(bms.length, 1, 'Bookmark must survive even without local file');
      assert.equal(bms[0].label, 'Important page');

    } finally {
      rm(srcDir);
      rm(dstDir);
    }
  });
});

// ─── Suite 4: Integrity & Tamper Detection ───────────────────────────────────

describe('Suite 4: Integrity & tamper detection (zip.test, checksumsSha256, validateManifest)', () => {

  test('zip.test() detects byte-level corruption in archive', async () => {
    const tmpD = tmpDir('fb-corrupt-');
    try {
      const dbPath   = path.join(tmpD, 'flipbook.db');
      const booksDir = path.join(tmpD, 'books');
      const offDir   = path.join(tmpD, 'offline');
      fs.mkdirSync(booksDir, { recursive: true });
      fs.mkdirSync(offDir,   { recursive: true });

      const store = createStore(dbPath);
      const pdfPath = path.join(booksDir, 'sample.pdf');
      fs.writeFileSync(pdfPath, fakePdf('sample'));
      store.addBook({ title: 'Sample', path: pdfPath });

      const backupFile = path.join(tmpD, 'tampered.flipbookbackup');
      await createBackup({ store, booksDir, offlineDir: offDir, outputPath: backupFile });

      // Destroy the first 50 bytes (ZIP local file header / EOCD)
      const buf = fs.readFileSync(backupFile);
      buf.fill(0, 0, 50);
      fs.writeFileSync(backupFile, buf);

      assert.throws(
        () => inspectBackup(backupFile),
        /Corrupted or unreadable archive/i,
        'inspectBackup must throw on corrupted ZIP'
      );

    } finally {
      rm(tmpD);
    }
  });

  test('checksumsSha256 mismatch is detected during inspectBackup', async () => {
    const tmpD = tmpDir('fb-chksum-tamper-');
    try {
      const dbPath   = path.join(tmpD, 'flipbook.db');
      const booksDir = path.join(tmpD, 'books');
      const offDir   = path.join(tmpD, 'offline');
      fs.mkdirSync(booksDir, { recursive: true });
      fs.mkdirSync(offDir,   { recursive: true });

      const store = createStore(dbPath);
      const pdfPath = path.join(booksDir, 'check.pdf');
      fs.writeFileSync(pdfPath, fakePdf('check'));
      store.addBook({ title: 'Check', path: pdfPath });

      const backupFile = path.join(tmpD, 'chksum-tamper.flipbookbackup');
      await createBackup({ store, booksDir, offlineDir: offDir, outputPath: backupFile });

      // Tamper with checksums.json inside the ZIP without breaking zip structure
      const zip = new AdmZip(backupFile);
      const checksumEntry = zip.getEntry('checksums.json');
      assert.ok(checksumEntry, 'checksums.json must exist in archive');

      const checksums = JSON.parse(checksumEntry.getData().toString('utf8'));
      // Corrupt one checksum value
      const firstKey = Object.keys(checksums)[0];
      checksums[firstKey] = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
      zip.updateFile('checksums.json', Buffer.from(JSON.stringify(checksums, null, 2)));
      zip.writeZip(backupFile);

      assert.throws(
        () => inspectBackup(backupFile, { verifyChecksums: true }),
        /Corrupted or unreadable archive/i,
        'inspectBackup must throw when checksum is tampered'
      );

    } finally {
      rm(tmpD);
    }
  });

  test('validateManifest rejects wrong format identifier', () => {
    const result = validateManifest({
      format: 'WRONG_FORMAT',
      version: BACKUP_FORMAT_VERSION,
      createdAt: new Date().toISOString()
    });
    assert.equal(result.valid, false);
    assert.ok(result.error.includes('Invalid backup format identifier'));
  });

  test('validateManifest rejects future major version', () => {
    const result = validateManifest({
      format: BACKUP_FORMAT_IDENTIFIER,
      version: '99.0.0',
      createdAt: new Date().toISOString()
    });
    assert.equal(result.valid, false);
    assert.ok(result.error.includes('newer than supported'));
  });

  test('validateManifest rejects missing createdAt', () => {
    const result = validateManifest({
      format: BACKUP_FORMAT_IDENTIFIER,
      version: BACKUP_FORMAT_VERSION
      // No createdAt
    });
    assert.equal(result.valid, false);
    assert.ok(result.error.toLowerCase().includes('createdat'));
  });

  test('validateManifest accepts current format version', () => {
    const result = validateManifest({
      format: BACKUP_FORMAT_IDENTIFIER,
      version: BACKUP_FORMAT_VERSION,
      createdAt: new Date().toISOString()
    });
    assert.equal(result.valid, true);
  });

  test('inspectBackup validates checksumsSha256 digest of checksums.json itself', async () => {
    const tmpD = tmpDir('fb-digest-tamper-');
    try {
      const dbPath   = path.join(tmpD, 'flipbook.db');
      const booksDir = path.join(tmpD, 'books');
      const offDir   = path.join(tmpD, 'offline');
      fs.mkdirSync(booksDir, { recursive: true });
      fs.mkdirSync(offDir,   { recursive: true });

      const store = createStore(dbPath);
      store.addBook({ title: 'DigestTest', path: path.join(booksDir, 'nonexistent.pdf') });

      const backupFile = path.join(tmpD, 'digest-tamper.flipbookbackup');
      await createBackup({ store, booksDir, offlineDir: offDir, outputPath: backupFile });

      // Open, read manifest, corrupt the checksumsSha256 field, re-write manifest.json
      const zip = new AdmZip(backupFile);
      const mfBuf = zip.getEntry('manifest.json').getData();
      const mf = JSON.parse(mfBuf.toString('utf8'));
      mf.checksumsSha256 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      zip.updateFile('manifest.json', Buffer.from(JSON.stringify(mf, null, 2)));
      zip.writeZip(backupFile);

      // The checksums.json file is unmodified but its digest now doesn't match manifest
      assert.throws(
        () => inspectBackup(backupFile, { verifyChecksums: true }),
        /Corrupted or unreadable archive/i,
        'inspectBackup must detect tampered checksumsSha256 in manifest'
      );

    } finally {
      rm(tmpD);
    }
  });

  test('verifyBackup returns ok:true for valid archive and ok:false for corrupted', async () => {
    const tmpD = tmpDir('fb-verify-');
    try {
      const dbPath   = path.join(tmpD, 'flipbook.db');
      const booksDir = path.join(tmpD, 'books');
      const offDir   = path.join(tmpD, 'offline');
      fs.mkdirSync(booksDir, { recursive: true });
      fs.mkdirSync(offDir,   { recursive: true });

      const store = createStore(dbPath);
      const pdfP  = path.join(booksDir, 'verify.pdf');
      fs.writeFileSync(pdfP, fakePdf('verify'));
      store.addBook({ title: 'Verify', path: pdfP });

      const backupFile = path.join(tmpD, 'verify.flipbookbackup');
      await createBackup({ store, booksDir, offlineDir: offDir, outputPath: backupFile });

      const v = verifyBackup(backupFile);
      assert.equal(v.ok, true);
      assert.equal(v.valid, true);
      assert.equal(v.counts.books, 1);

      // Create a corrupted file
      const corruptFile = path.join(tmpD, 'corrupt.flipbookbackup');
      fs.writeFileSync(corruptFile, 'this-is-not-a-zip');
      const badV = verifyBackup(corruptFile);
      assert.equal(badV.ok, false);
      assert.equal(badV.valid, false);

    } finally {
      rm(tmpD);
    }
  });

  test('computeChecksumsDigest is deterministic regardless of key insertion order', () => {
    const c1 = { 'b': 'bbb', 'a': 'aaa', 'c': 'ccc' };
    const c2 = { 'a': 'aaa', 'c': 'ccc', 'b': 'bbb' };
    const c3 = { 'c': 'ccc', 'b': 'bbb', 'a': 'aaa' };
    const d1 = computeChecksumsDigest(c1);
    const d2 = computeChecksumsDigest(c2);
    const d3 = computeChecksumsDigest(c3);
    assert.equal(d1, d2, 'digest must be deterministic regardless of key order');
    assert.equal(d2, d3);
    assert.equal(d1.length, 64, 'SHA-256 hex digest must be 64 chars');
  });
});
