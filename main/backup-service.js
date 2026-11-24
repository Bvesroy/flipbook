const AdmZip = require('adm-zip');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {
  BACKUP_FORMAT_IDENTIFIER,
  BACKUP_FORMAT_VERSION,
  BACKUP_FILE_EXTENSION,
  computeBufferSha256,
  computeFileSha256,
  generateStableId,
  validateManifest
} = require('./backup-format');

/**
 * Summarize current library state for display in backup UI.
 * @param {object} params
 * @param {object} params.store
 * @param {string} params.booksDir
 * @param {string} params.offlineDir
 * @returns {object}
 */
function getLibrarySummary({ store, booksDir, offlineDir }) {
  const books = store.listAll({ sort: 'created_at' });
  const folders = store.listFolders();
  const rootFolders = store.listRootFolders();
  const totals = store.totals();

  let localBooksCount = 0;
  let cloudBooksCount = 0;
  let offlineCopiesCount = 0;
  let estimatedBytes = 0;

  for (const b of books) {
    const isCloud = b.origin === 'remote' || b.source === 'remote';
    if (isCloud) {
      cloudBooksCount++;
      if (b.offline_state === 'complete' && b.offline_copy_path) {
        offlineCopiesCount++;
        if (b.offline_copy_bytes) estimatedBytes += b.offline_copy_bytes;
      }
    } else {
      localBooksCount++;
      if (b.size_bytes) estimatedBytes += b.size_bytes;
    }
  }

  // Count tags, bookmarks, history
  let totalBookmarks = 0;
  let totalNotes = 0;
  let totalHistory = 0;
  for (const b of books) {
    try {
      totalBookmarks += store.listBookmarks(b.id).length;
      totalNotes += store.listNotes(b.id).length;
      totalHistory += store.listReadingHistory(b.id, 1000).length;
    } catch (_) {}
  }

  return {
    totalBooks: books.length,
    localBooksCount,
    cloudBooksCount,
    offlineCopiesCount,
    categoriesCount: folders.filter((f) => f.kind === 'collection').length,
    folderLinksCount: rootFolders.length,
    bookmarksCount: totalBookmarks,
    notesCount: totalNotes,
    historyCount: totalHistory,
    totalBytes: totals.bytes || 0,
    estimatedBackupBytes: estimatedBytes
  };
}

/**
 * Create a portable .flipbookbackup archive.
 * @param {object} params
 * @param {object} params.store
 * @param {string} params.booksDir
 * @param {string} params.offlineDir
 * @param {string} params.outputPath
 * @param {object} [params.options]
 * @param {function} [params.onProgress]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<object>}
 */
async function createBackup({
  store,
  booksDir,
  offlineDir,
  journalsDir = null,
  paper = null,
  learn = null,
  outputPath,
  options = {},
  onProgress = () => {},
  signal = null
}) {
  const checkAbort = () => {
    if (signal && signal.aborted) {
      const err = new Error('Backup operation cancelled');
      err.name = 'AbortError';
      throw err;
    }
  };

  checkAbort();
  onProgress({ phase: 'scanning', percent: 5, currentItem: 'Scanning library data…' });

  // Default all inclusions to true unless explicitly turned off
  const opts = {
    includeAll: options.includeAll !== false,
    includeLocalFiles: options.includeLocalFiles !== false,
    includeCloudLinks: options.includeCloudLinks !== false,
    includeCloudFolders: options.includeCloudFolders !== false,
    includeOfflineCopies: options.includeOfflineCopies !== false,
    includeCategories: options.includeCategories !== false,
    includeFolderLinks: options.includeFolderLinks !== false,
    includeTags: options.includeTags !== false,
    includeBookmarks: options.includeBookmarks !== false,
    includeReadingProgress: options.includeReadingProgress !== false,
    includeReadingHistory: options.includeReadingHistory !== false,
    includePreferences: options.includePreferences !== false,
    includeCovers: options.includeCovers !== false,
    includeMetadata: options.includeMetadata !== false,
    includeNotes: options.includeNotes !== false,
    includeAnnotations: options.includeAnnotations !== false,
    includePapers: options.includePapers !== false,
    includeLearn: options.includeLearn !== false,
    preferences: options.preferences || {}
  };

  const rawData = store.exportAllData();
  const rawBooks = rawData.books || [];
  const rawFolders = rawData.folders || [];
  const rawTags = rawData.tags || [];
  const rawBookTags = rawData.bookTags || [];
  const rawBookmarks = rawData.bookmarks || [];
  const rawNotes = rawData.notes || [];
  const rawAnnotations = rawData.annotations || [];
  const rawHistory = rawData.readingHistory || [];
  const rawState = rawData.libraryState || [];

  const zip = new AdmZip();
  const checksums = {};
  const manifestFiles = [];
  const warnings = [];

  // Stable ID mapping
  const bookStableIdMap = new Map(); // book.id -> stableId
  const folderStableIdMap = new Map(); // folder.id -> stableId

  for (const f of rawFolders) {
    folderStableIdMap.set(f.id, generateStableId('folder'));
  }
  for (const b of rawBooks) {
    bookStableIdMap.set(b.id, generateStableId('book'));
  }

  // Filter books according to options
  const selectedBooks = rawBooks.filter((b) => {
    const isCloud = b.origin === 'remote' || b.source === 'remote';
    if (isCloud && !opts.includeCloudLinks) return false;
    return true;
  });

  // Track content hashes for file deduplication within the backup archive
  const contentHashToArchivePath = new Map();

  const totalSteps = selectedBooks.length + 3;
  let currentStep = 0;

  // Package files for each selected book
  const exportedBooks = [];
  for (const b of selectedBooks) {
    checkAbort();
    currentStep++;
    const progressPercent = Math.min(85, Math.round((currentStep / totalSteps) * 80) + 5);
    onProgress({
      phase: 'packaging_files',
      percent: progressPercent,
      currentItem: b.title || 'Book',
      totalItems: selectedBooks.length,
      processedItems: currentStep
    });

    const isCloud = b.origin === 'remote' || b.source === 'remote';
    const stableId = bookStableIdMap.get(b.id);
    let archiveFilePath = null;
    let archiveCoverPath = null;
    let archiveOfflinePath = null;
    let fileStatus = 'ok';

    // 1. Local PDF / Book file
    if (!isCloud) {
      if (opts.includeLocalFiles) {
        if (b.path && fs.existsSync(b.path)) {
          try {
            const fileBuf = fs.readFileSync(b.path);
            const sha256 = computeBufferSha256(fileBuf);
            const ext = path.extname(b.path).toLowerCase() || '.pdf';
            const base = path.basename(b.path);

            if (contentHashToArchivePath.has(sha256)) {
              archiveFilePath = contentHashToArchivePath.get(sha256);
            } else {
              archiveFilePath = `files/${stableId}/${base}`;
              zip.addFile(archiveFilePath, fileBuf);
              checksums[archiveFilePath] = sha256;
              contentHashToArchivePath.set(sha256, archiveFilePath);

              manifestFiles.push({
                archivePath: archiveFilePath,
                originalFileName: base,
                sizeBytes: fileBuf.length,
                sha256,
                role: 'book',
                bookStableId: stableId
              });
            }
          } catch (err) {
            fileStatus = 'inaccessible';
            warnings.push(`File inaccessible at ${b.path}: ${err.message}`);
          }
        } else {
          fileStatus = 'missing';
          warnings.push(`File missing on disk at ${b.path}`);
        }
      } else {
        fileStatus = 'omitted_by_user';
      }
    }

    // 2. Cover image
    if (opts.includeCovers && b.cover_path && fs.existsSync(b.cover_path)) {
      try {
        const coverBuf = fs.readFileSync(b.cover_path);
        const coverSha256 = computeBufferSha256(coverBuf);
        archiveCoverPath = `covers/${stableId}.png`;
        zip.addFile(archiveCoverPath, coverBuf);
        checksums[archiveCoverPath] = coverSha256;

        manifestFiles.push({
          archivePath: archiveCoverPath,
          originalFileName: `${stableId}.png`,
          sizeBytes: coverBuf.length,
          sha256: coverSha256,
          role: 'cover',
          bookStableId: stableId
        });
      } catch (err) {
        warnings.push(`Cover inaccessible at ${b.cover_path}: ${err.message}`);
      }
    }

    // 3. Offline copy of cloud book
    if (isCloud && opts.includeOfflineCopies && b.offline_copy_path && fs.existsSync(b.offline_copy_path)) {
      try {
        const offBuf = fs.readFileSync(b.offline_copy_path);
        const offSha256 = computeBufferSha256(offBuf);
        const ext = path.extname(b.offline_copy_path).toLowerCase() || '.pdf';
        archiveOfflinePath = `offline/${stableId}${ext}`;
        zip.addFile(archiveOfflinePath, offBuf);
        checksums[archiveOfflinePath] = offSha256;

        manifestFiles.push({
          archivePath: archiveOfflinePath,
          originalFileName: path.basename(b.offline_copy_path),
          sizeBytes: offBuf.length,
          sha256: offSha256,
          role: 'offline-copy',
          bookStableId: stableId
        });
      } catch (err) {
        warnings.push(`Offline copy inaccessible at ${b.offline_copy_path}: ${err.message}`);
      }
    }

    // Prepare exported book record with relative archive paths and portable identifiers
    exportedBooks.push({
      stableId,
      originalId: b.id,
      title: b.title,
      author: b.author,
      originalPath: b.path,
      archiveFilePath,
      archiveCoverPath,
      archiveOfflinePath,
      fileStatus,
      pageCount: b.page_count,
      sizeBytes: b.size_bytes,
      createdAt: b.created_at,
      lastOpenedAt: opts.includeReadingProgress ? b.last_opened_at : null,
      lastPage: opts.includeReadingProgress ? b.last_page : null,
      folderStableId: b.folder_id ? folderStableIdMap.get(b.folder_id) || null : null,
      format: b.format || 'pdf',
      paginatedPath: b.paginated_path,
      paginatedAt: b.paginated_at,
      seriesIndex: b.series_index,
      publisher: opts.includeMetadata ? b.publisher : null,
      publishedAt: opts.includeMetadata ? b.published_at : null,
      description: opts.includeMetadata ? b.description : null,
      isFavorite: b.is_favorite || 0,
      genre: opts.includeMetadata ? b.genre : null,
      source: b.source,
      origin: b.origin,
      // Cloud parameters: stripped of any authentication/secrets
      remoteUrl: isCloud ? b.remote_url : null,
      remoteId: isCloud ? b.remote_id : null,
      remoteProvider: isCloud ? b.remote_provider : null,
      remoteEtag: isCloud ? b.remote_etag : null,
      storageStatus: isCloud ? (archiveOfflinePath ? 'offline' : 'online-only') : (archiveFilePath ? 'offline' : fileStatus),
      offlineCopyBytes: archiveOfflinePath ? b.offline_copy_bytes : null,
      offlineValidator: archiveOfflinePath ? b.offline_validator : null,
      offlineState: archiveOfflinePath ? 'complete' : 'none',
      offlineError: b.offline_error
    });
  }

  checkAbort();
  onProgress({ phase: 'packaging_database', percent: 85, currentItem: 'Packaging database and preferences…' });

  // Export folders
  const exportedFolders = (opts.includeCategories ? rawFolders : [])
    .filter((f) => {
      if (f.kind === 'cloud' && !opts.includeCloudFolders) return false;
      if (f.kind === 'local' && !opts.includeFolderLinks) return false;
      return true;
    })
    .map((f) => ({
      stableId: folderStableIdMap.get(f.id),
      originalId: f.id,
      name: f.name,
      parentStableId: f.parent_id ? folderStableIdMap.get(f.parent_id) || null : null,
      kind: f.kind || 'collection',
      originalPath: f.path,
      // Security-scoped bookmarks are machine-specific and not portable across different Macs
      bookmark: null,
      provider: f.provider,
      remoteId: f.remote_id,
      addedAt: f.added_at,
      lastOpenedAt: f.last_opened_at
    }));

  // Export tags and tag associations
  const selectedBookIds = new Set(selectedBooks.map((b) => b.id));
  const exportedTags = opts.includeTags ? rawTags : [];
  const exportedBookTags = opts.includeTags
    ? rawBookTags
        .filter((bt) => selectedBookIds.has(bt.book_id))
        .map((bt) => ({
          bookStableId: bookStableIdMap.get(bt.book_id),
          tagName: rawTags.find((t) => t.id === bt.tag_id)?.name || null
        }))
        .filter((bt) => bt.bookStableId && bt.tagName)
    : [];

  // Export bookmarks
  const exportedBookmarks = opts.includeBookmarks
    ? rawBookmarks
        .filter((bm) => selectedBookIds.has(bm.book_id))
        .map((bm) => ({
          bookStableId: bookStableIdMap.get(bm.book_id),
          page: bm.page,
          label: bm.label,
          createdAt: bm.created_at
        }))
        .filter((bm) => bm.bookStableId)
    : [];

  // Export notes
  const exportedNotes = opts.includeNotes
    ? rawNotes
        .filter((n) => selectedBookIds.has(n.book_id))
        .map((n) => ({
          bookStableId: bookStableIdMap.get(n.book_id),
          page: n.page,
          content: n.content,
          createdAt: n.created_at
        }))
        .filter((n) => n.bookStableId)
    : [];

  // Export annotations
  const exportedAnnotations = opts.includeAnnotations
    ? rawAnnotations
        .filter((a) => selectedBookIds.has(a.book_id))
        .map((a) => ({
          bookStableId: bookStableIdMap.get(a.book_id),
          page: a.page,
          type: a.type,
          dataJson: a.data_json,
          createdAt: a.created_at
        }))
        .filter((a) => a.bookStableId)
    : [];

  // Export reading history
  const exportedHistory = opts.includeReadingHistory
    ? rawHistory
        .filter((h) => selectedBookIds.has(h.book_id))
        .map((h) => ({
          bookStableId: bookStableIdMap.get(h.book_id),
          page: h.page,
          sessionStartedAt: h.session_started_at,
          recordedAt: h.recorded_at
        }))
        .filter((h) => h.bookStableId)
    : [];

  // Journals travel as documents, not as rows: each one is a single JSON file
  // owned by the journal store, so a backup copies the file rather than
  // re-serialising pages through a second writer that could disagree with it.
  const journalEntries = [];
  if (journalsDir) {
    try {
      for (const name of fs.readdirSync(journalsDir)) {
        if (!name.endsWith('.json') || name === 'index.json') continue;
        const from = path.join(journalsDir, name);
        const buf = fs.readFileSync(from);
        const entryName = `journals/${name}`;
        zip.addFile(entryName, buf);
        checksums[entryName] = computeBufferSha256(buf);
        manifestFiles.push(entryName);
        journalEntries.push({ entry: entryName, name });
      }
    } catch (err) {
      // A missing journals directory means no journals, not a failed backup.
      if (err.code !== 'ENOENT') warnings.push('Journals could not be packaged: ' + err.message);
    }
  }

  // Paper textures. The rows carry the licence and the credit line; the files
  // are stored beside them, so a restore on a new machine can paint every page
  // exactly as it was printed. A texture whose file has gone missing is skipped
  // with a warning rather than failing the whole archive.
  const paperCounts = { entries: 0, files: 0, bytes: 0 };
  if (paper && opts.includePapers) {
    let exported = null;
    try {
      exported = paper.exportForBackup();
    } catch (err) {
      warnings.push('Paper textures could not be packaged: ' + err.message);
    }
    if (exported) {
      for (const file of exported.files) {
        if (!file.exists) {
          warnings.push(`Paper texture ${file.texture.name} is missing its file; it will not be in this backup.`);
          continue;
        }
        try {
          const buf = fs.readFileSync(file.path);
          zip.addFile(file.archivePath, buf);
          checksums[file.archivePath] = computeBufferSha256(buf);
          manifestFiles.push({ role: file.kind === 'thumb' ? 'paper-thumb' : 'paper-texture', path: file.archivePath, bytes: buf.length });
          paperCounts.files += 1;
          paperCounts.bytes += buf.length;
        } catch (err) {
          warnings.push(`Paper texture ${file.texture.name} could not be read: ${err.message}`);
        }
      }
      paperCounts.entries = exported.count;
      const paperBuf = Buffer.from(JSON.stringify(exported.data, null, 2), 'utf8');
      zip.addFile('data/paper.json', paperBuf);
      checksums['data/paper.json'] = computeBufferSha256(paperBuf);
    }
  }

  // Library JSON payload
  const libraryPayload = {
    books: exportedBooks,
    folders: exportedFolders,
    tags: exportedTags,
    bookTags: exportedBookTags,
    bookmarks: exportedBookmarks,
    notes: exportedNotes,
    annotations: exportedAnnotations,
    readingHistory: exportedHistory,
    libraryState: rawState
  };

  const libraryBuf = Buffer.from(JSON.stringify(libraryPayload, null, 2), 'utf8');
  zip.addFile('data/library.json', libraryBuf);
  checksums['data/library.json'] = computeBufferSha256(libraryBuf);

  // Learn payload. The bundle is the same versioned shape the standalone
  // export writes; only the book keys change, from content keys to this
  // archive's stable ids, so a restore can remap them to the new rows.
  let learnCounts = { categories: 0, folders: 0, courses: 0, courseBooks: 0 };
  if (learn && opts.includeLearn) {
    try {
      const bundle = learn.exportForBackup(bookStableIdMap, 'all');
      const learnBuf = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
      zip.addFile('data/learn.json', learnBuf);
      checksums['data/learn.json'] = computeBufferSha256(learnBuf);
      learnCounts = {
        categories: (bundle.data.categories || []).length,
        folders: (bundle.data.folders || []).length,
        courses: (bundle.data.courses || []).length,
        courseBooks: (bundle.data.courses || []).reduce((n, c) => n + (c.books || []).length, 0)
      };
    } catch (err) {
      warnings.push('Learn data could not be packaged: ' + err.message);
    }
  }

  // Preferences payload
  const preferencesPayload = opts.includePreferences ? (opts.preferences || {}) : {};
  const prefBuf = Buffer.from(JSON.stringify(preferencesPayload, null, 2), 'utf8');
  zip.addFile('data/preferences.json', prefBuf);
  checksums['data/preferences.json'] = computeBufferSha256(prefBuf);

  // Checksums JSON
  const checksumsBuf = Buffer.from(JSON.stringify(checksums, null, 2), 'utf8');
  zip.addFile('checksums.json', checksumsBuf);

  // Build manifest
  const manifest = {
    format: BACKUP_FORMAT_IDENTIFIER,
    version: BACKUP_FORMAT_VERSION,
    appVersion: '0.1.0',
    createdAt: new Date().toISOString(),
    platform: process.platform,
    options: opts,
    counts: {
      books: exportedBooks.length,
      localFiles: manifestFiles.filter((f) => f.role === 'book').length,
      cloudLinks: exportedBooks.filter((b) => b.origin === 'remote').length,
      offlineCopies: manifestFiles.filter((f) => f.role === 'offline-copy').length,
      covers: manifestFiles.filter((f) => f.role === 'cover').length,
      folders: exportedFolders.length,
      categories: exportedFolders.filter((f) => f.kind === 'collection').length,
      folderLinks: exportedFolders.filter((f) => f.kind !== 'collection').length,
      tags: exportedTags.length,
      bookTags: exportedBookTags.length,
      bookmarks: exportedBookmarks.length,
      notes: exportedNotes.length,
      annotations: exportedAnnotations.length,
      readingHistory: exportedHistory.length,
      papers: paperCounts.entries,
      paperFiles: paperCounts.files,
      learnCategories: learnCounts.categories,
      learnFolders: learnCounts.folders,
      learnCourses: learnCounts.courses,
      learnCourseBooks: learnCounts.courseBooks
    },
    files: manifestFiles,
    journals: journalEntries.length,
    paperBytes: paperCounts.bytes,
    warnings
  };

  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  zip.addFile('manifest.json', manifestBuf);

  checkAbort();
  onProgress({ phase: 'writing_archive', percent: 92, currentItem: 'Writing archive to disk…' });

  // Ensure destination directory exists
  const targetDir = path.dirname(outputPath);
  fs.mkdirSync(targetDir, { recursive: true });

  // Write atomically to temporary file first, then rename
  const tmpPath = `${outputPath}.tmp-${crypto.randomUUID()}`;
  try {
    zip.writeZip(tmpPath);
    fs.renameSync(tmpPath, outputPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
    throw err;
  }

  const stat = fs.statSync(outputPath);
  onProgress({ phase: 'complete', percent: 100, currentItem: 'Backup completed successfully.' });

  return {
    ok: true,
    archivePath: outputPath,
    sizeBytes: stat.size,
    manifest,
    summary: {
      books: manifest.counts.books,
      localFiles: manifest.counts.localFiles,
      cloudLinks: manifest.counts.cloudLinks,
      offlineCopies: manifest.counts.offlineCopies,
      folders: manifest.counts.folders,
      bookmarks: manifest.counts.bookmarks,
      tags: manifest.counts.tags,
      history: manifest.counts.readingHistory,
      papers: manifest.counts.papers,
      warnings
    }
  };
}

/**
 * Inspect a backup archive and verify its manifest and integrity.
 * @param {string} archivePath
 * @param {object} [options]
 * @param {boolean} [options.verifyChecksums=true]
 * @returns {object} Inspection summary
 */
function inspectBackup(archivePath, { verifyChecksums = true } = {}) {
  if (!archivePath || !fs.existsSync(archivePath)) {
    throw new Error(`Backup file not found at ${archivePath}`);
  }

  let zip;
  try {
    zip = new AdmZip(archivePath);
    if (!zip.test()) {
      throw new Error('Corrupted or unreadable archive: zip integrity test failed');
    }
  } catch (err) {
    throw new Error(`Corrupted or unreadable archive: ${err.message}`);
  }

  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) {
    throw new Error('Invalid archive: missing manifest.json');
  }

  let manifest;
  try {
    const text = manifestEntry.getData().toString('utf8');
    manifest = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid manifest.json in archive: ${err.message}`);
  }

  const validation = validateManifest(manifest);
  if (!validation.valid) {
    throw new Error(`Manifest validation failed: ${validation.error}`);
  }

  const checksumEntry = zip.getEntry('checksums.json');
  let checksums = null;
  if (checksumEntry) {
    try {
      checksums = JSON.parse(checksumEntry.getData().toString('utf8'));
      if (verifyChecksums && checksums) {
        for (const [entryName, expectedHash] of Object.entries(checksums)) {
          const entry = zip.getEntry(entryName);
          if (!entry) {
            throw new Error(`Corrupted or unreadable archive: entry "${entryName}" missing`);
          }
          const actualHash = computeBufferSha256(entry.getData());
          if (actualHash !== expectedHash) {
            throw new Error(`Corrupted or unreadable archive: checksum mismatch for "${entryName}"`);
          }
        }
      }
    } catch (err) {
      if (err.message.startsWith('Corrupted or unreadable archive:')) throw err;
      throw new Error(`Corrupted or unreadable archive: ${err.message}`);
    }
  }

  let preferences = null;
  const prefEntry = zip.getEntry('data/preferences.json');
  if (prefEntry) {
    try {
      preferences = JSON.parse(prefEntry.getData().toString('utf8'));
    } catch (_) {}
  }

  return {
    valid: true,
    format: manifest.format,
    version: manifest.version,
    appVersion: manifest.appVersion,
    createdAt: manifest.createdAt,
    platform: manifest.platform,
    counts: manifest.counts || {},
    filesCount: manifest.files ? manifest.files.length : 0,
    options: manifest.options || {},
    warnings: manifest.warnings || [],
    hasChecksums: !!checksums,
    preferencesPreview: preferences
  };
}

/**
 * Restore a backup archive into Flipbook.
 * @param {object} params
 * @param {object} params.store
 * @param {string} params.booksDir
 * @param {string} params.offlineDir
 * @param {string} params.archivePath
 * @param {object} [params.options]
 * @param {function} [params.onProgress]
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<object>}
 */
async function restoreBackup({
  store,
  booksDir,
  offlineDir,
  journalsDir = null,
  paper = null,
  learn = null,
  archivePath,
  options = {},
  onProgress = () => {},
  signal = null
}) {
  const checkAbort = () => {
    if (signal && signal.aborted) {
      const err = new Error('Restore operation cancelled');
      err.name = 'AbortError';
      throw err;
    }
  };

  checkAbort();
  onProgress({ phase: 'validating', percent: 5, currentItem: 'Verifying archive integrity…' });

  // 1. Open and validate archive
  const zip = new AdmZip(archivePath);
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) throw new Error('Missing manifest.json in backup archive');

  const manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
  const valid = validateManifest(manifest);
  if (!valid.valid) throw new Error(`Backup validation failed: ${valid.error}`);

  // 2. Verify checksums of files inside archive
  const checksumEntry = zip.getEntry('checksums.json');
  if (checksumEntry) {
    try {
      const recordedChecksums = JSON.parse(checksumEntry.getData().toString('utf8'));
      for (const [entryName, expectedHash] of Object.entries(recordedChecksums)) {
        checkAbort();
        const entry = zip.getEntry(entryName);
        if (!entry) {
          throw new Error(`Archive integrity error: entry "${entryName}" listed in checksums is missing`);
        }
        const data = entry.getData();
        const actualHash = computeBufferSha256(data);
        if (actualHash !== expectedHash) {
          throw new Error(`Archive integrity error: checksum mismatch for "${entryName}" (expected ${expectedHash}, got ${actualHash})`);
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new Error(`Archive integrity verification failed: ${err.message}`);
    }
  }

  // 3. Read library data
  const libEntry = zip.getEntry('data/library.json');
  if (!libEntry) throw new Error('Missing data/library.json in backup archive');
  const libraryData = JSON.parse(libEntry.getData().toString('utf8'));

  const prefEntry = zip.getEntry('data/preferences.json');
  let preferencesData = {};
  if (prefEntry) {
    try {
      preferencesData = JSON.parse(prefEntry.getData().toString('utf8'));
    } catch (_) {}
  }

  const conflictStrategy = options.conflictStrategy || 'replace'; // 'replace' | 'merge' | 'skip_duplicates'
  const restorePreferences = options.restorePreferences !== false;
  const restoreOfflineCopies = options.restoreOfflineCopies !== false;
  const restorePapers = options.restorePapers !== false;

  // 4. Safety Backup before destructive 'replace'
  let safetyBackupPath = null;
  if (conflictStrategy === 'replace') {
    const existingBooks = store.listAll();
    if (existingBooks.length > 0) {
      onProgress({ phase: 'safety_backup', percent: 15, currentItem: 'Creating pre-restore safety snapshot…' });
      const safetyDir = path.join(path.dirname(booksDir), 'backups');
      fs.mkdirSync(safetyDir, { recursive: true });
      safetyBackupPath = path.join(safetyDir, `safety_backup_${Date.now()}${BACKUP_FILE_EXTENSION}`);
      try {
        await createBackup({
          store,
          booksDir,
          offlineDir,
          outputPath: safetyBackupPath,
          options: { includeAll: true }
        });
      } catch (err) {
        // If safety backup fails, we proceed with caution or log warning
        console.warn('Safety backup could not be created:', err.message);
      }
    }
  }

  onProgress({ phase: 'extracting_files', percent: 25, currentItem: 'Extracting files and assets…' });
  fs.mkdirSync(booksDir, { recursive: true });
  fs.mkdirSync(offlineDir, { recursive: true });

  const warnings = [];
  // Journals are documents, so they are restored as files. A journal that is
  // already present is never overwritten silently: the archive's copy is the
  // older one, and the reader's own edits are the newer truth.
  let restoredJournals = 0;
  let skippedJournals = 0;
  if (journalsDir) {
    try {
      fs.mkdirSync(journalsDir, { recursive: true });
      for (const entry of zip.getEntries()) {
        if (!entry.entryName.startsWith('journals/') || entry.isDirectory) continue;
        const name = path.basename(entry.entryName);
        if (!name.endsWith('.json') || name === 'index.json') continue;
        const target = path.join(journalsDir, name);
        if (fs.existsSync(target)) {
          skippedJournals += 1;
          continue;
        }
        fs.writeFileSync(target, entry.getData());
        restoredJournals += 1;
      }
    } catch (err) {
      warnings.push('Journals could not be restored: ' + err.message);
    }
  }

  const restoredCounts = {
    books: 0,
    localFiles: 0,
    cloudLinks: 0,
    offlineCopies: 0,
    folders: 0,
    categories: 0,
    tags: 0,
    bookmarks: 0,
    notes: 0,
    annotations: 0,
    readingHistory: 0,
    papers: 0,
    paperAppearances: 0
  };

  // The books table assigns new ids, so papers a book wore are remapped from the
  // id they had in the archive to the id they have here.
  const originalIdMap = new Map();

  try {
    // 5. If replace strategy, clear existing database records
    if (conflictStrategy === 'replace') {
      store.clearAllData();
    }

    // 6. Restore folders / categories
    const folderIdMap = new Map(); // folderStableId -> newFolderId

    // Reconstruct folder tree: sort by depth so parents are created before children
    const rawFolders = libraryData.folders || [];
    const createdFolders = new Set();

    function insertFolderRecursive(f) {
      if (createdFolders.has(f.stableId)) return;
      if (f.parentStableId && !createdFolders.has(f.parentStableId)) {
        const parent = rawFolders.find((item) => item.stableId === f.parentStableId);
        if (parent) insertFolderRecursive(parent);
      }

      const parentId = f.parentStableId ? folderIdMap.get(f.parentStableId) || null : null;

      // In merge mode, check if folder already exists
      if (conflictStrategy === 'merge') {
        const existing = f.kind === 'collection'
          ? store.listFolders().find((e) => e.name === f.name && (e.parent_id === parentId || (!e.parent_id && !parentId)))
          : null;
        if (existing) {
          folderIdMap.set(f.stableId, existing.id);
          createdFolders.add(f.stableId);
          return;
        }
      }

      const newId = store.insertFolderExplicit({
        name: f.name,
        parent_id: parentId,
        kind: f.kind || 'collection',
        path: f.originalPath || null,
        bookmark: null, // Scoped bookmarks cannot cross machines; reset for clean relocation
        provider: f.provider || null,
        remote_id: f.remoteId || null,
        added_at: f.addedAt || null,
        last_opened_at: f.lastOpenedAt || null
      });

      folderIdMap.set(f.stableId, newId);
      createdFolders.add(f.stableId);
      restoredCounts.folders++;
      if (f.kind === 'collection') restoredCounts.categories++;
    }

    for (const f of rawFolders) {
      insertFolderRecursive(f);
    }

    // 7. Restore tags
    const tagIdMap = new Map(); // tagName -> tagId
    const rawTags = libraryData.tags || [];
    for (const t of rawTags) {
      const tagId = store.ensureTag(t.name);
      tagIdMap.set(t.name, tagId);
      restoredCounts.tags++;
    }

    // 8. Restore books and extract their assets
    const bookIdMap = new Map(); // bookStableId -> newBookId
    const rawBooks = libraryData.books || [];

    const totalBooks = rawBooks.length;
    let processedBooks = 0;

    for (const b of rawBooks) {
      checkAbort();
      processedBooks++;
      const pct = Math.min(80, Math.round((processedBooks / (totalBooks || 1)) * 40) + 30);
      onProgress({
        phase: 'extracting_files',
        percent: pct,
        currentItem: b.title || 'Book',
        totalItems: totalBooks,
        processedItems: processedBooks
      });

      const isCloud = b.origin === 'remote' || b.source === 'remote';

      // Check duplicates in merge mode
      if (conflictStrategy === 'merge' || conflictStrategy === 'skip_duplicates') {
        let isDuplicate = false;
        if (isCloud && b.remoteUrl) {
          const dup = store.listAll().find((item) => (item.origin === 'remote' || item.source === 'remote') && item.remote_url === b.remoteUrl);
          if (dup) isDuplicate = true;
        } else if (!isCloud && b.title && b.sizeBytes) {
          const dup = store.listAll().find((item) => item.title === b.title && item.size_bytes === b.sizeBytes);
          if (dup) isDuplicate = true;
        }

        if (isDuplicate) {
          continue; // Skip already existing item
        }
      }

      let newBookPath = null;
      let newCoverPath = null;
      let newOfflinePath = null;
      let storageStatus = b.storageStatus || 'unknown';

      // Extract local book file
      if (!isCloud) {
        if (b.archiveFilePath) {
          const entry = zip.getEntry(b.archiveFilePath);
          if (entry) {
            const ext = path.extname(b.originalPath || b.archiveFilePath) || '.pdf';
            const base = path.basename(b.originalPath || b.archiveFilePath, ext);
            const safeDestName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}${ext}`;
            const destPath = path.join(booksDir, safeDestName);
            fs.writeFileSync(destPath, entry.getData());
            newBookPath = destPath;
            storageStatus = 'offline';
            restoredCounts.localFiles++;
          } else {
            newBookPath = b.originalPath || 'missing';
            storageStatus = 'missing';
            warnings.push(`Archived file ${b.archiveFilePath} missing for "${b.title}"`);
          }
        } else {
          // File was excluded from backup
          newBookPath = b.originalPath || 'unlinked';
          storageStatus = 'missing';
        }
      } else {
        // Cloud book
        newBookPath = b.remoteUrl || b.originalPath;
        storageStatus = 'online-only';
        restoredCounts.cloudLinks++;

        // Extract offline copy if present
        if (restoreOfflineCopies && b.archiveOfflinePath) {
          const offEntry = zip.getEntry(b.archiveOfflinePath);
          if (offEntry) {
            const ext = path.extname(b.archiveOfflinePath) || '.pdf';
            const offName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}.offline-copy${ext}`;
            const destOffPath = path.join(offlineDir, offName);
            fs.writeFileSync(destOffPath, offEntry.getData());
            newOfflinePath = destOffPath;
            storageStatus = 'offline';
            restoredCounts.offlineCopies++;
          }
        }
      }

      // Extract cover
      if (b.archiveCoverPath) {
        const coverEntry = zip.getEntry(b.archiveCoverPath);
        if (coverEntry) {
          const coverName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-cover.png`;
          const destCoverPath = path.join(booksDir, coverName);
          fs.writeFileSync(destCoverPath, coverEntry.getData());
          newCoverPath = destCoverPath;
        }
      }

      const assignedFolderId = b.folderStableId ? folderIdMap.get(b.folderStableId) || null : null;

      const newId = store.insertFullBook({
        title: b.title || 'Untitled',
        author: b.author || null,
        path: newBookPath,
        cover_path: newCoverPath,
        page_count: b.pageCount,
        size_bytes: b.sizeBytes,
        created_at: b.createdAt,
        last_opened_at: b.lastOpenedAt,
        last_page: b.lastPage,
        folder_id: assignedFolderId,
        format: b.format || 'pdf',
        paginated_path: b.paginatedPath,
        paginated_at: b.paginatedAt,
        series_index: b.seriesIndex,
        publisher: b.publisher,
        published_at: b.publishedAt,
        description: b.description,
        is_favorite: b.isFavorite || 0,
        genre: b.genre,
        source: b.source || (isCloud ? 'remote' : 'local'),
        remote_url: b.remoteUrl,
        remote_id: b.remoteId,
        remote_provider: b.remoteProvider,
        remote_etag: b.remoteEtag,
        origin: b.origin || (isCloud ? 'remote' : 'local'),
        storage_status: storageStatus,
        storage_checked_at: new Date().toISOString(),
        offline_copy_path: newOfflinePath,
        offline_copy_at: newOfflinePath ? new Date().toISOString() : null,
        offline_copy_bytes: newOfflinePath ? b.offlineCopyBytes : null,
        offline_validator: newOfflinePath ? b.offlineValidator : null,
        offline_state: newOfflinePath ? 'complete' : 'none',
        offline_error: b.offlineError
      });

      bookIdMap.set(b.stableId, newId);
      if (b.originalId != null) originalIdMap.set(String(b.originalId), newId);
      restoredCounts.books++;
    }

    // Paper textures. Rows, licences and credit lines go into the library
    // database; the bytes go back under their content-addressed names. Book
    // appearances are remapped to the ids this restore just assigned, and a
    // journal's paper travels as a string id so it needs no remapping at all.
    if (paper && restorePapers) {
      const paperEntry = zip.getEntry('data/paper.json');
      if (paperEntry) {
        try {
          const paperData = JSON.parse(paperEntry.getData().toString('utf8'));
          const result = await paper.restoreForBackup({
            data: paperData,
            readFile: (name) => {
              const entry = zip.getEntry(name);
              return entry ? entry.getData() : null;
            },
            bookIdMap: originalIdMap
          });
          restoredCounts.papers = result.restored || 0;
          restoredCounts.paperAppearances = result.appearances || 0;
          if (Array.isArray(result.missing) && result.missing.length) {
            warnings.push(`${result.missing.length} paper texture(s) were missing from the archive.`);
          }
        } catch (err) {
          warnings.push('Paper textures could not be restored: ' + err.message);
        }
      }
    }

    onProgress({ phase: 'restoring_db', percent: 85, currentItem: 'Restoring bookmarks, history, and relations…' });

    // 9. Restore Book-Tag associations
    const rawBookTags = libraryData.bookTags || [];
    for (const bt of rawBookTags) {
      const bookId = bookIdMap.get(bt.bookStableId);
      const tagId = tagIdMap.get(bt.tagName);
      if (bookId && tagId) {
        store.tagBook(bookId, tagId);
      }
    }

    // 10. Restore Bookmarks
    const rawBookmarks = libraryData.bookmarks || [];
    for (const bm of rawBookmarks) {
      const bookId = bookIdMap.get(bm.bookStableId);
      if (bookId) {
        store.insertBookmarkExplicit(bookId, bm.page, bm.label, bm.createdAt);
        restoredCounts.bookmarks++;
      }
    }

    // 11. Restore Notes
    const rawNotes = libraryData.notes || [];
    for (const n of rawNotes) {
      const bookId = bookIdMap.get(n.bookStableId);
      if (bookId) {
        store.insertNoteExplicit(bookId, n.page, n.content, n.createdAt);
        restoredCounts.notes++;
      }
    }

    // 12. Restore Annotations
    const rawAnnotations = libraryData.annotations || [];
    for (const a of rawAnnotations) {
      const bookId = bookIdMap.get(a.bookStableId);
      if (bookId) {
        store.insertAnnotationExplicit(bookId, a.page, a.type, a.dataJson, a.createdAt);
        restoredCounts.annotations++;
      }
    }

    // 13. Restore Reading History
    const rawHistory = libraryData.readingHistory || [];
    for (const h of rawHistory) {
      const bookId = bookIdMap.get(h.bookStableId);
      if (bookId) {
        store.insertHistoryExplicit(bookId, h.page, h.sessionStartedAt, h.recordedAt);
        restoredCounts.readingHistory++;
      }
    }

    // 14. Restore Library State
    const rawState = libraryData.libraryState || [];
    for (const s of rawState) {
      if (s.key && s.value != null) {
        store.setState(s.key, s.value);
      }
    }

    // 15. Restore Learn data. The bundle references books by this archive's
    // stable ids; every one of them is now mapped to the row it became. A book
    // that could not be restored is reported by the Learn importer, which skips
    // the membership row rather than attaching it to the wrong book.
    let learnReport = null;
    const learnEntry = zip.getEntry('data/learn.json');
    if (learn && learnEntry) {
      try {
        const bundle = JSON.parse(learnEntry.getData().toString('utf8'));
        learnReport = learn.importFromBackup(bundle, {
          resolveBookKey: (stableId) => bookIdMap.get(stableId) || null,
          mode: conflictStrategy === 'replace' ? 'replace' : 'merge'
        });
      } catch (err) {
        warnings.push('Learn data could not be restored: ' + err.message);
      }
    }

    onProgress({ phase: 'complete', percent: 100, currentItem: 'Restore completed successfully.' });

    return {
      ok: true,
      restored: { ...restoredCounts, journals: restoredJournals, journalsSkipped: skippedJournals },
      learn: learnReport,
      preferences: restorePreferences ? preferencesData : null,
      warnings,
      safetyBackupPath
    };
  } catch (err) {
    // If restoration failed and we have a safety backup, offer information
    if (safetyBackupPath && fs.existsSync(safetyBackupPath)) {
      err.safetyBackupPath = safetyBackupPath;
    }
    throw err;
  }
}

module.exports = {
  getLibrarySummary,
  createBackup,
  inspectBackup,
  restoreBackup
};
