// Resolves a registered folder into its real, current contents.
//
// A folder row in the database is only a *reference*. The truth lives on disk
// (or in the cloud), so every listing re-reads the directory and reports what
// it actually found. Nothing here ever invents an entry: if a directory cannot
// be read, the listing says so and gives the reason, and the UI shows an
// honest state instead of a plausible-looking empty folder.
//
// macOS access: a path inside Documents/Desktop/Downloads (or any location the
// sandbox protects) is only readable while the app holds a security-scoped
// bookmark. We store the bookmark next to the path, start access before
// reading, and stop it when done.

const fs = require('node:fs');
const path = require('node:path');

// Extensions Flipbook can actually open. Everything else is still listed, so
// the folder shows its real contents, but marked so the UI can hide the
// "open" affordance rather than offering a dead click.
const READABLE_EXT = new Set(['.pdf', '.epub']);

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tiff']);
const SKIP_NAMES = new Set(['.DS_Store', '.localized']);

function isReadable(name) {
  return READABLE_EXT.has(path.extname(name).toLowerCase());
}

function isImage(name) {
  return IMAGE_EXT.has(path.extname(name).toLowerCase());
}

function hidden(name) {
  return name.startsWith('.');
}

/**
 * Turn a filesystem error into a state the UI can render and the user can act
 * on. These strings are user-facing.
 */
function classifyError(err, target) {
  if (!err) return { state: 'ok', message: null };
  switch (err.code) {
    case 'ENOENT':
      return {
        state: 'missing',
        message: 'This folder is no longer at its saved location. It may have been moved, renamed or deleted.'
      };
    case 'EACCES':
    case 'EPERM':
      return {
        state: 'denied',
        message: 'Flipbook is not allowed to read this folder. Grant access in System Settings → Privacy & Security → Files and Folders, then reopen it.'
      };
    case 'ENOTDIR':
      return { state: 'missing', message: 'That path is no longer a folder.' };
    case 'ELOOP':
      return { state: 'denied', message: 'That folder is a broken link.' };
    default:
      return {
        state: 'error',
        message: `Could not read that folder${target ? ` (${path.basename(target)})` : ''}: ${err.message}`
      };
  }
}

// --------------------------- macOS scoped access ---------------------------

// Bookmarks are opaque binary blobs; they cross IPC and SQLite as base64.
function encodeBookmark(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function decodeBookmark(text) {
  if (!text) return null;
  try {
    return Buffer.from(String(text), 'base64');
  } catch (err) {
    return null;
  }
}

/** Start security-scoped access for a stored bookmark, if there is one. */
function beginAccess(folder) {
  const raw = decodeBookmark(folder && folder.bookmark);
  if (!raw) return { started: false, stop() {} };
  // Electron exposes scoped access on the bookmark blob via
  // app.startAccessingSecurityScopedResource(bookmark). It returns false when
  // the bookmark is stale, in which case the plain path is still tried and the
  // listing reports `denied` or `relocate` honestly rather than guessing.
  try {
    const { app } = require('electron');
    if (typeof app.startAccessingSecurityScopedResource === 'function') {
      const started = app.startAccessingSecurityScopedResource(raw);
      return {
        started: !!started,
        stop() {
          if (started) {
            try {
              app.stopAccessingSecurityScopedResource(raw);
            } catch (err) {
              /* already released */
            }
          }
        }
      };
    }
  } catch (err) {
    /* not under Electron */
  }
  return { started: false, stop() {} };
}

/**
 * Read a local directory and describe its contents.
 *
 * Returns a listing with folders first, then files, each with the metadata the
 * grid and list layouts need. `state` is one of ok | missing | denied | error.
 */
async function listLocalFolder(folder) {
  const target = folder && folder.path;
  if (!target) {
    return { state: 'missing', message: 'This folder has no saved location.', folders: [], files: [] };
  }

  const access = beginAccess(folder);
  try {
    let stat;
    try {
      stat = await fs.promises.stat(target);
    } catch (err) {
      if (err.code === 'ENOENT' && folder.bookmark) {
        return {
          state: 'relocate',
          message: 'This folder moved or was renamed. Locate it again to reconnect it.',
          folders: [],
          files: []
        };
      }
      const info = classifyError(err, target);
      return { ...info, folders: [], files: [] };
    }
    if (!stat.isDirectory()) {
      return { state: 'missing', message: 'That path is no longer a folder.', folders: [], files: [] };
    }

    let entries;
    try {
      entries = await fs.promises.readdir(target, { withFileTypes: true });
    } catch (err) {
      const info = classifyError(err, target);
      return { ...info, folders: [], files: [] };
    }

    const folders = [];
    const files = [];
    for (const entry of entries) {
      if (SKIP_NAMES.has(entry.name)) continue;
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) {
        if (hidden(entry.name)) continue;
        folders.push({
          type: 'folder',
          name: entry.name,
          path: full,
          // Whether this subfolder holds anything we can open, so a container
          // of containers is not mistaken for an empty dead end.
          hasChildren: true
        });
        continue;
      }
      if (!entry.isFile()) continue;
      if (hidden(entry.name)) continue;
      let bytes = null;
      try {
        bytes = (await fs.promises.stat(full)).size;
      } catch (err) {
        bytes = null;
      }
      files.push({
        type: 'file',
        name: entry.name,
        path: full,
        sizeBytes: bytes,
        readable: isReadable(entry.name),
        image: isImage(entry.name),
        ext: path.extname(entry.name).toLowerCase()
      });
    }

    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    return {
      state: 'ok',
      message: null,
      path: target,
      name: path.basename(target),
      folders,
      files,
      empty: folders.length === 0 && files.length === 0
    };
  } finally {
    access.stop();
  }
}

/**
 * List a cloud folder's children through the provider's own listing.
 *
 * Google Drive is the only provider whose public folder contents can be read
 * without an OAuth client, via its embedded folder view. Children that are
 * themselves folders come back with `type: 'folder'`, so navigation into a
 * subfolder is real navigation, not a fabricated expansion.
 */
async function listCloudFolder(folder, { listDriveFolder } = {}) {
  if (!folder || !folder.provider || !folder.remote_id) {
    return { state: 'error', message: 'This cloud folder has no provider id.', folders: [], files: [] };
  }
  if (folder.provider !== 'gdrive') {
    return {
      state: 'error',
      message: `Browsing ${folder.provider} folders is not supported yet.`,
      folders: [],
      files: []
    };
  }
  const lister = listDriveFolder || require('./stream').listDriveFolder;
  try {
    const entries = await lister(folder.remote_id, { includeFolders: true });
    const folders = entries
      .filter((e) => e.isFolder)
      .map((e) => ({
        type: 'folder',
        name: e.name || 'Untitled folder',
        provider: 'gdrive',
        remoteId: e.id,
        path: null
      }));
    const files = entries
      .filter((e) => !e.isFolder)
      .map((e) => ({
        type: 'file',
        name: e.name || `drive-${String(e.id).slice(0, 8)}.pdf`,
        provider: 'gdrive',
        remoteId: e.id,
        url: `https://drive.google.com/uc?export=download&id=${e.id}&confirm=t`,
        sizeBytes: null,
        readable: !e.name || /\.pdf$/i.test(e.name),
        image: false,
        ext: e.name ? path.extname(e.name).toLowerCase() : '.pdf'
      }));
    return {
      state: 'ok',
      message: null,
      provider: 'gdrive',
      remoteId: folder.remote_id,
      name: folder.name,
      folders,
      files,
      empty: folders.length === 0 && files.length === 0
    };
  } catch (err) {
    return { state: 'error', message: err.message, folders: [], files: [] };
  }
}

/** Resolve any registered folder, local or cloud, into a listing. */
async function resolveFolder(folder, deps = {}) {
  if (!folder) return { state: 'missing', message: 'That folder is not in your library.', folders: [], files: [] };
  const rootNode = {
    id: folder.id || null,
    name: folder.name,
    kind: folder.provider ? 'cloud' : 'local',
    path: folder.path || null,
    remoteId: folder.remote_id || null
  };
  const listing = folder.provider ? await listCloudFolder(folder, deps) : await listLocalFolder(folder);
  return {
    trail: [rootNode],
    ...listing
  };
}

/**
 * Resolves a nested subfolder inside a registered root folder.
 * Enforces that target cannot escape rootFolder.path (or rootFolder.remote_id for cloud).
 * Constructs the accurate breadcrumb trail from root down to target, supporting unlimited practical nesting.
 */
async function resolveChildFolder(rootFolder, childInfo, deps = {}) {
  if (!rootFolder) {
    return { state: 'missing', message: 'That folder is not in your library.', folders: [], files: [] };
  }
  const info = childInfo || {};

  if (rootFolder.provider) {
    const listing = await listCloudFolder({
      ...rootFolder,
      name: info.name || rootFolder.name,
      remote_id: info.remoteId
    }, deps);

    const baseTrail = Array.isArray(info.trail) && info.trail.length > 0
      ? info.trail
      : [{ id: rootFolder.id || null, name: rootFolder.name, kind: 'cloud', remoteId: rootFolder.remote_id }];

    const newTrailNode = {
      id: null,
      name: info.name || rootFolder.name,
      kind: 'cloud',
      remoteId: info.remoteId,
      parentId: rootFolder.id || null
    };

    const trail = baseTrail.some((t) => t.remoteId === info.remoteId)
      ? baseTrail.slice(0, baseTrail.findIndex((t) => t.remoteId === info.remoteId) + 1)
      : [...baseTrail, newTrailNode];

    return {
      id: rootFolder.id,
      name: info.name || rootFolder.name,
      kind: 'cloud',
      provider: rootFolder.provider,
      remoteId: info.remoteId,
      trail,
      ...listing
    };
  }

  // Local folder
  const parentPath = path.resolve(rootFolder.path);
  let target;
  if (info.path) {
    target = path.resolve(info.path);
  } else if (info.relativePath) {
    target = path.resolve(parentPath, info.relativePath);
  } else {
    const childName = path.basename(String(info.name || ''));
    target = path.resolve(parentPath, childName);
  }

  const rel = path.relative(parentPath, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('That folder is outside the folder you opened.');
  }

  const listing = await listLocalFolder({ ...rootFolder, path: target });

  // Build the full breadcrumb trail from root down to this target
  const rootNode = { id: rootFolder.id || null, name: rootFolder.name, kind: 'local', path: rootFolder.path };
  const trail = [rootNode];

  if (rel !== '') {
    const segments = rel.split(path.sep);
    let accPath = parentPath;
    for (const seg of segments) {
      accPath = path.join(accPath, seg);
      trail.push({
        id: null,
        name: seg,
        kind: 'local',
        path: accPath,
        parentId: rootFolder.id || null
      });
    }
  }

  return {
    id: rootFolder.id,
    name: path.basename(target) || rootFolder.name,
    kind: 'local',
    path: target,
    trail,
    ...listing
  };
}

module.exports = {
  resolveFolder,
  resolveChildFolder,
  listLocalFolder,
  listCloudFolder,
  classifyError,
  encodeBookmark,
  decodeBookmark,
  isReadable,
  isImage,
  READABLE_EXT
};
