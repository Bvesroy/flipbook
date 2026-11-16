// Removing a book from Flipbook, and deleting its file from this Mac.
//
// These are two different promises, and the whole point of this module is that
// they never blur:
//
//   * Remove  — the entry leaves the library. Flipbook's own artefacts (the
//               cover it rendered, the annotation manifest, the page-order
//               file) are cleaned up. A file the book was opened from, or that
//               Flipbook copied into its own library folder, is left alone.
//   * Delete  — the file goes to the macOS Trash. Nothing is ever unlinked
//               permanently, so a mistake stays recoverable from Finder.
//
// A book whose bytes live in the cloud gets neither. There is no file on this
// Mac to remove and none to delete, so both operations are refused with an
// explanation rather than doing something adjacent to what was asked. The only
// destructive-looking action a cloud book has is discarding its offline copy,
// which belongs to ./offline.js and touches the cache and nothing else.
//
// The guard is enforced here, in the main process, against the row itself. It
// does not depend on the renderer having asked the right question first: a
// caller that sends a cloud book id gets an error, not a deletion.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describeStorage } = require('./storage');

/**
 * A book is cloud-hosted when its row says the canonical bytes are remote.
 * `source` is the pre-contract column and is still honoured for rows written by
 * an older build.
 */
function isCloud(row) {
  if (!row) return false;
  return row.origin === 'remote' || row.source === 'remote';
}

/**
 * A folder is cloud-hosted when its kind is 'cloud' or it has a remote provider/id.
 */
function isCloudFolder(folder) {
  if (!folder) return false;
  return folder.kind === 'cloud' || !!folder.provider || !!folder.remote_id;
}

/** Does this cloud book have a verified copy sitting on this Mac?
 *
 * Delegates to the storage model so there is exactly one answer to "is this
 * available offline" (docs/flipbook-feature-contract.md §3.1). */
function hasOfflineCopy(row) {
  if (!row || !isCloud(row)) return false;
  return describeStorage(row).hasOfflineCopy;
}

function exists(p) {
  if (!p) return false;
  try {
    fs.statSync(p);
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Everything Flipbook writes beside a book: the cover it rendered, the
 * annotation manifest, and the editor's page-order file. These belong to the
 * library entry, so they go whenever the entry goes — on a remove just as much
 * as on a delete.
 */
function ownedFilesFor(row, booksDir) {
  if (!row) return [];
  const out = [];
  if (row.cover_path) out.push(row.cover_path);

  const base = row.path ? path.basename(row.path) : null;
  if (base) {
    out.push(`${row.path}.json`);
    if (booksDir) out.push(path.join(booksDir, `${base}.json`));
  }
  if (booksDir) {
    out.push(path.join(booksDir, `${row.id}.annotations.json`));
    if (base) out.push(path.join(booksDir, `${base}.annotations.json`));
  }
  return [...new Set(out)];
}

/**
 * The copy Flipbook made for itself inside its own library folder.
 *
 * A book imported from anywhere is copied here, and that copy is ours to
 * remove. A book pointed at in place is not: its path resolves outside
 * `booksDir`, so it never appears in this list and is never touched.
 */
function ownedCopiesUnderBooksDir(row, booksDir) {
  if (!row || !booksDir || !row.path || isCloud(row)) return [];
  const dir = path.resolve(booksDir);
  const p = path.resolve(row.path);
  if (p === dir || !p.startsWith(dir + path.sep)) return [];
  const out = [p];
  if (row.cover_path) {
    const cover = path.resolve(row.cover_path);
    if (cover.startsWith(dir + path.sep)) out.push(cover);
  }
  return [...new Set(out)];
}

function unlinkQuietly(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { path: filePath, error: err.message };
  }
  return null;
}

/**
 * Move files to the macOS Trash, and fail loudly if one cannot move.
 *
 * Trash is used rather than unlink because it is the native macOS behaviour and
 * because it keeps a deleted book recoverable from Finder. Nothing is moved
 * until every file is known to exist, and a failure on any of them stops the
 * batch — a delete is all-or-nothing, so a book is never left pointing at a file
 * that is already gone.
 */
async function trashFiles(trash, paths) {
  const present = paths.filter((p) => exists(p));
  const moved = [];
  for (const p of present) {
    try {
      await trash(p);
      moved.push(p);
    } catch (err) {
      const wrapped = new Error(describeTrashFailure(p, err));
      wrapped.code = (err && err.code) || 'ETRASH';
      wrapped.file = p;
      wrapped.moved = moved;
      throw wrapped;
    }
  }
  return moved;
}

/**
 * Turn a raw Trash failure into something a person can act on. macOS reports
 * everything from "permission denied" to "operation not permitted" here, and
 * which one it is decides what the user does next.
 */
function describeTrashFailure(filePath, err) {
  const name = path.basename(filePath || 'the file');
  const code = err && err.code ? String(err.code) : '';
  const raw = (err && err.message) || '';
  if (code === 'EACCES' || code === 'EPERM' || /permission|not permitted/i.test(raw)) {
    return `macOS did not allow “${name}” to be moved to the Trash. Check its permissions, or whether it is open in another app.`;
  }
  if (code === 'EBUSY' || /in use|busy/i.test(raw)) {
    return `“${name}” is in use by another app, so it could not be moved to the Trash.`;
  }
  if (code === 'EROFS') {
    return `“${name}” is on a read-only volume, so it could not be moved to the Trash.`;
  }
  if (code === 'ENOENT') {
    return `“${name}” is no longer there.`;
  }
  return `“${name}” could not be moved to the Trash: ${raw || 'unknown error'}`;
}

/**
 * Remove a library entry, keeping whatever file it came from.
 *
 * Cleanup is limited to Flipbook's own artefacts plus the copy in Flipbook's
 * library folder when the book was imported rather than opened in place. The
 * file the user picked is never moved, renamed or written.
 */
function removeEntry({ store, booksDir, row }) {
  if (!row) throw new Error('Book not found');
  if (isCloud(row)) {
    throw new Error(
      'This book streams from a link. There is no file on this Mac to remove — only the link that opens it.'
    );
  }

  const failed = [];
  const removedFiles = [];
  const copies = ownedCopiesUnderBooksDir(row, booksDir);

  for (const p of [...copies, ...ownedFilesFor(row, booksDir)]) {
    if (!exists(p)) continue;
    const err = unlinkQuietly(p);
    if (err) failed.push(err);
    else removedFiles.push(p);
  }

  store.removeBook(row.id);
  store.forgetBookRelations(row.id);

  // Did a file outside Flipbook's folder survive? That is the whole promise of
  // "remove", so it is reported rather than assumed.
  const outsideCopy = row.path && !path.resolve(row.path).startsWith(path.resolve(booksDir || '/') + path.sep);
  return {
    ok: true,
    action: 'remove',
    id: row.id,
    title: row.title,
    removedFiles,
    sourcePreserved: outsideCopy ? exists(row.path) : false,
    warnings: failed.map((f) => `Could not clean up ${path.basename(f.path)}: ${f.error}`)
  };
}

/**
 * Ensure a local file or directory is safe to delete.
 * Guards against deleting filesystem root, system directories, user home directory,
 * primary system folders, booksDir itself, or its parent directory.
 */
function validateLocalItemForDeletion(targetPath, booksDir) {
  if (!targetPath || typeof targetPath !== 'string') {
    const err = new Error('Invalid path for deletion');
    err.code = 'EINVAL';
    throw err;
  }

  // Prevent URL schemes (http:, https:, ftp:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetPath) && !path.isAbsolute(targetPath)) {
    const err = new Error('Cloud and remote locations cannot be deleted locally');
    err.code = 'EINVAL';
    throw err;
  }

  const resolved = path.resolve(targetPath);

  // Prevent root directory deletion
  const root = path.parse(resolved).root;
  if (resolved === root) {
    const err = new Error('Cannot delete the filesystem root directory');
    err.code = 'EACCES';
    throw err;
  }

  // Prevent critical system and macOS directories
  const protectedDirs = [
    '/System',
    '/Library',
    '/Applications',
    '/Users',
    '/Volumes',
    '/bin',
    '/sbin',
    '/usr',
    '/etc',
    '/var',
    '/private',
    '/dev',
    '/opt',
    '/cores'
  ];
  for (const dir of protectedDirs) {
    if (resolved === dir) {
      const err = new Error(`Cannot delete protected system directory: ${dir}`);
      err.code = 'EACCES';
      throw err;
    }
  }

  // Prevent user home directory
  const home = os.homedir();
  if (resolved === home) {
    const err = new Error('Cannot delete the user home directory');
    err.code = 'EACCES';
    throw err;
  }

  // Prevent primary personal root folders
  const homeRoots = [
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
    path.join(home, 'Movies'),
    path.join(home, 'Music'),
    path.join(home, 'Pictures'),
    path.join(home, 'Library')
  ];
  for (const hr of homeRoots) {
    if (resolved === hr) {
      const err = new Error(`Cannot delete user primary directory: ${path.basename(hr)}`);
      err.code = 'EACCES';
      throw err;
    }
  }

  // Prevent deleting booksDir itself or its parent (userData)
  if (booksDir) {
    const resolvedBooks = path.resolve(booksDir);
    if (resolved === resolvedBooks) {
      const err = new Error('Cannot delete the Flipbook library storage directory');
      err.code = 'EACCES';
      throw err;
    }
    const parentBooks = path.dirname(resolvedBooks);
    if (resolved === parentBooks) {
      const err = new Error('Cannot delete the Flipbook application support directory');
      err.code = 'EACCES';
      throw err;
    }
  }

  // Verify that the file/folder actually exists on disk.
  try {
    fs.lstatSync(resolved);
  } catch (e) {
    const name = path.basename(resolved || targetPath);
    const err = new Error(`“${name}” is no longer at its original location, so there is nothing to move to the Trash.`);
    err.code = 'ENOENT';
    err.file = resolved;
    throw err;
  }

  return resolved;
}

/**
 * Delete a local file for real: move the book's bytes to the macOS Trash, then
 * drop the entry.
 *
 * The move happens first. If it throws, the entry is left exactly as it was,
 * so the library never points at a file that is gone and never loses a book it
 * failed to delete. Once the bytes are safely in the Trash the entry must go,
 * because a row whose file has been moved is a lie.
 */
async function deleteEntry({ store, booksDir, row, trash }) {
  if (!row) throw new Error('Book not found');
  if (isCloud(row)) {
    throw new Error(
      'A cloud original is never deleted from Flipbook. Discard the offline copy instead, or remove the entry.'
    );
  }

  if (!row.path || !exists(row.path)) {
    const err = new Error(
      `“${row.title}” is no longer at its original location, so there is nothing to move to the Trash.`
    );
    err.code = 'ENOENT';
    err.file = row.path || null;
    throw err;
  }

  validateLocalItemForDeletion(row.path, booksDir);

  const moved = await trashFiles(trash, [row.path]);

  // The document is gone from its place, so the entry goes too — whatever
  // happens to the cover afterwards.
  const warnings = [];
  for (const p of ownedFilesFor(row, booksDir)) {
    if (!exists(p)) continue;
    try {
      await trash(p);
      moved.push(p);
    } catch (err) {
      warnings.push(`Could not move ${path.basename(p)} to the Trash: ${err.message}`);
    }
  }

  store.removeBook(row.id);
  store.forgetBookRelations(row.id);

  return {
    ok: true,
    action: 'delete',
    id: row.id,
    title: row.title,
    trashed: moved,
    warnings
  };
}

/**
 * Remove a folder entry from Flipbook.
 * The real folder on disk is completely untouched.
 */
function removeFolderEntry({ store, folder }) {
  if (!folder) throw new Error('Folder not found');
  if (isCloudFolder(folder)) {
    throw new Error(
      'This folder is stored in the cloud. It cannot be removed or deleted from Flipbook.'
    );
  }

  store.deleteFolder(folder.id);

  return {
    ok: true,
    action: 'remove',
    id: folder.id,
    name: folder.name,
    path: folder.path,
    sourcePreserved: folder.path ? exists(folder.path) : false
  };
}

/**
 * Delete a local folder: move the real directory to the macOS Trash, then drop the entry.
 */
async function deleteFolderEntry({ store, booksDir, folder, trash }) {
  if (!folder) throw new Error('Folder not found');
  if (isCloudFolder(folder)) {
    throw new Error(
      'A cloud folder is never deleted from Flipbook.'
    );
  }

  if (!folder.path || !exists(folder.path)) {
    const err = new Error(
      `“${folder.name}” is no longer at its original location, so there is nothing to move to the Trash.`
    );
    err.code = 'ENOENT';
    err.file = folder.path || null;
    throw err;
  }

  validateLocalItemForDeletion(folder.path, booksDir);

  const moved = await trashFiles(trash, [folder.path]);

  store.deleteFolder(folder.id);

  return {
    ok: true,
    action: 'delete',
    id: folder.id,
    name: folder.name,
    trashed: moved
  };
}

/**
 * Capabilities for a folder entry.
 */
function folderCapabilitiesFor(folder) {
  if (!folder) {
    return {
      state: 'unavailable',
      cloud: false,
      canRemove: false,
      canDelete: false
    };
  }
  if (isCloudFolder(folder)) {
    return {
      state: 'cloud',
      cloud: true,
      canRemove: false,
      canDelete: false
    };
  }
  const hasPath = !!folder.path && exists(folder.path);
  return {
    state: hasPath ? 'local' : 'unavailable',
    cloud: false,
    canRemove: true,
    canDelete: hasPath
  };
}

/**
 * What a book's bytes are, from the row and the disk. Cheap enough to call
 * while painting a grid.
 *
 *   local       — the file is on this Mac
 *   remote      — cloud original, nothing stored here
 *   offline     — cloud book with a verified copy cached on this Mac
 *   unavailable — a local file that is no longer where the library expects it
 */
/**
 * The one-word state the library UI renders.
 *
 * The projection itself lives in ./storage.js, which is the single authority on
 * origin and availability. This maps that projection onto the vocabulary the
 * existing renderer already speaks, so there is one state machine rather than
 * two that can disagree.
 */
function fileStateFor(row) {
  if (!row) return 'unavailable';
  const s = describeStorage(row);
  if (s.availability === 'missing') return 'unavailable';
  if (s.origin === 'remote') return s.availability === 'offline' ? 'offline' : 'remote';
  return s.availability === 'offline' ? 'local' : 'unavailable';
}

/**
 * The operations a book supports. The renderer builds its menus from this, so
 * the UI cannot offer an action the main process would refuse.
 */
function capabilitiesFor(row) {
  const state = fileStateFor(row);
  return {
    state,
    cloud: isCloud(row),
    canRead: state === 'local' || state === 'remote' || state === 'offline',
    canEdit: state === 'local',
    // An unavailable local book can still be unlinked; a cloud book cannot be
    // removed, because the entry is the only handle on the file.
    canRemove: state === 'local' || state === 'unavailable',
    canDelete: state === 'local',
    canRemoveOffline: state === 'offline',
    canDownload: state === 'remote' && !hasOfflineCopy(row)
  };
}

/** The state plus its capabilities, in the shape the renderer caches. */
function describeState(row) {
  return capabilitiesFor(row);
}

module.exports = {
  isCloud,
  isCloudFolder,
  hasOfflineCopy,
  exists,
  ownedFilesFor,
  ownedCopiesUnderBooksDir,
  trashFiles,
  describeTrashFailure,
  validateLocalItemForDeletion,
  removeEntry,
  deleteEntry,
  removeFolderEntry,
  deleteFolderEntry,
  fileStateFor,
  capabilitiesFor,
  folderCapabilitiesFor,
  describeState
};
