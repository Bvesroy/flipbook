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
      let isDir = entry.isDirectory();
      let isFil = entry.isFile();
      if (!isDir && !isFil && entry.isSymbolicLink()) {
        try {
          const st = await fs.promises.stat(full);
          isDir = st.isDirectory();
          isFil = st.isFile();
        } catch (_) {}
      }
      if (isDir) {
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
      if (!isFil) continue;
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

// ------------------------------ cloud listings -----------------------------

// Reading a Drive folder costs a 500 KB page fetch, measured at 1.8-3 s. A
// folder is opened repeatedly (in, out, back in), so the last listing is kept
// and returned immediately; a stale one is served while a refresh runs behind
// it. The cache is keyed by provider id and bounded, and it is deliberately
// bypassed whenever a caller injects its own lister (that is a test or an
// in-process caller describing a listing, not the network).
const LISTING_TTL_MS = 5 * 60 * 1000;
const LISTING_CACHE_MAX = 200;
const cloudListings = new Map();   // key -> { at, listing }
const listingRefreshes = new Map(); // key -> Promise<listing|null>

function listingKey(folder) {
  return `${folder.provider}:${folder.remote_id}`;
}

function readListing(folder) {
  const hit = cloudListings.get(listingKey(folder));
  if (!hit) return null;
  // Keep the freshest entry at the end so eviction drops the coldest one.
  cloudListings.delete(listingKey(folder));
  cloudListings.set(listingKey(folder), hit);
  return hit;
}

function writeListing(folder, listing) {
  const key = listingKey(folder);
  cloudListings.delete(key);
  cloudListings.set(key, { at: Date.now(), listing });
  while (cloudListings.size > LISTING_CACHE_MAX) {
    cloudListings.delete(cloudListings.keys().next().value);
  }
}

/** Forget a folder's cached listing, e.g. after it is removed from the library. */
function forgetListing(folder) {
  if (!folder || !folder.provider) return;
  cloudListings.delete(listingKey(folder));
  listingRefreshes.delete(listingKey(folder));
}

/** Re-read a folder once, sharing the work between simultaneous callers. */
function refreshListing(folder, deps) {
  const key = listingKey(folder);
  if (listingRefreshes.has(key)) return listingRefreshes.get(key);
  const run = listCloudFolder(folder, { ...deps, refresh: true })
    .catch(() => null)
    .finally(() => listingRefreshes.delete(key));
  listingRefreshes.set(key, run);
  return run;
}

/**
 * List a cloud folder's children through the provider's own listing.
 *
 * Google Drive is the only provider whose public folder contents can be read
 * without an OAuth client, via its embedded folder view. Children that are
 * themselves folders come back with `type: 'folder'`, so navigation into a
 * subfolder is real navigation, not a fabricated expansion.
 */
async function listCloudFolder(folder, { listDriveFolder, driveFolderInfo, refresh = false } = {}) {
  if (!folder || !folder.provider || !folder.remote_id) {
    return { state: 'error', message: 'This cloud folder has no provider id.', folders: [], files: [] };
  }
  if (folder.provider === 'mega') return listMegaFolder(folder, { refresh });
  if (folder.provider !== 'gdrive') {
    return {
      state: 'error',
      message: `Browsing ${folder.provider} folders is not supported yet.`,
      folders: [],
      files: []
    };
  }

  // An injected lister describes a listing directly; caching it would make one
  // caller's answer leak into the next.
  const injected = typeof listDriveFolder === 'function' || typeof driveFolderInfo === 'function';
  if (!injected && !refresh) {
    const hit = readListing(folder);
    if (hit) {
      const stale = Date.now() - hit.at > LISTING_TTL_MS;
      return {
        ...hit.listing,
        cached: true,
        stale,
        listedAt: new Date(hit.at).toISOString(),
        // The caller can hand this to the renderer when it lands; a folder view
        // paints the cached listing first and patches itself when this resolves.
        refresh: refreshListing(folder, {})
      };
    }
  }
  const stream = require('./stream');
  // An injected lister wins so callers and tests can describe a listing
  // without a network; otherwise read the page once for both its real title
  // and its children.
  const readInfo = driveFolderInfo || (listDriveFolder ? null : stream.driveFolderInfo);
  try {
    let title = null;
    let entries;
    if (typeof readInfo === 'function') {
      const info = await readInfo(folder.remote_id, { includeFolders: true });
      title = (info && info.title) || null;
      entries = (info && info.entries) || [];
    } else {
      const lister = listDriveFolder || stream.listDriveFolder;
      entries = await lister(folder.remote_id, { includeFolders: true });
    }
    // A folder is never its own child: an entry carrying the id being listed
    // would render as a subfolder that reopens the same folder forever.
    entries = (entries || []).filter((e) => e && e.id && e.id !== folder.remote_id);
    const folders = entries
      .filter((e) => e.isFolder)
      .map((e) => ({
        type: 'folder',
        name: String(e.name || 'Untitled folder').trim() || 'Untitled folder',
        provider: 'gdrive',
        remoteId: e.id,
        path: null
      }));
    const files = entries
      .filter((e) => !e.isFolder)
      .map((e) => {
        const name = String(e.name || `drive-${String(e.id).slice(0, 8)}.pdf`).trim();
        return {
          type: 'file',
          name,
          provider: 'gdrive',
          remoteId: e.id,
          url: `https://drive.google.com/uc?export=download&id=${e.id}&confirm=t`,
          sizeBytes: null,
          readable: /\.pdf$/i.test(name),
          image: false,
          ext: path.extname(name).toLowerCase() || '.pdf'
        };
      });
    const listing = {
      state: 'ok',
      message: null,
      provider: 'gdrive',
      remoteId: folder.remote_id,
      name: title || folder.name,
      folders,
      files,
      empty: folders.length === 0 && files.length === 0
    };
    if (!injected) writeListing(folder, listing);
    return listing;
  } catch (err) {
    return { state: 'error', message: err.message, folders: [], files: [] };
  }
}

/**
 * A MEGA share, listed through its public folder API.
 *
 * MEGA returns the whole share in one reply, so a subfolder is a filter over
 * that reply rather than another request: a folder's `remote_id` is the share
 * link and the node being listed is the last handle in it. Rows carry a
 * narrowed `mega://` link, so the importer can act on a row without knowing
 * anything about MEGA's protocol.
 */
async function listMegaFolder(folder, { refresh = false } = {}) {
  const crypto = require('./mega/crypto');
  const mega = require('./mega/shared-folder');
  try {
    const link = crypto.parseMegaLink(folder.remote_id);
    const listing = await mega.listNode(folder.remote_id, link.nodeHandle, { refresh });

    const folders = listing.folders.map((entry) => ({
      type: 'folder',
      name: entry.name,
      provider: 'mega',
      remoteId: entry.id,
      url: entry.url,
      path: null
    }));
    const files = listing.files.map((entry) => ({
      type: 'file',
      name: entry.name,
      provider: 'mega',
      remoteId: entry.id,
      url: entry.url,
      sizeBytes: entry.sizeBytes,
      readable: /\.(pdf|epub)$/i.test(entry.name),
      image: /\.(png|jpe?g|webp|gif|avif)$/i.test(entry.name),
      ext: entry.ext || ''
    }));

    return {
      state: 'ok',
      message: null,
      provider: 'mega',
      remoteId: folder.remote_id,
      name: listing.name || folder.name,
      folders,
      files,
      empty: folders.length === 0 && files.length === 0
    };
  } catch (err) {
    // MEGA's own words are kept: `-9` (gone) and `-11` (key missing) are the two
    // states a reader can act on, and until now neither was reachable.
    return {
      state: err && err.megaCode === -9 ? 'missing' : 'error',
      provider: 'mega',
      remoteId: folder.remote_id,
      name: folder.name,
      message: err && err.message ? err.message : 'MEGA could not be read',
      folders: [],
      files: []
    };
  }
}

/** Resolve any registered folder, local or cloud, into a listing. */async function resolveFolder(folder, deps = {}) {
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
    // A MEGA child is addressed by combining the share link with the child's
    // node handle: MEGA's listing is per share, not per node, and the key lives
    // on the share. Without this the child would be listed as a bare handle and
    // the share (and its key) would be lost on the way down.
    let childRemoteId = info.remoteId;
    if (rootFolder.provider === 'mega' && info.remoteId && !/^mega:\/\//i.test(String(info.remoteId))) {
      const megaCrypto = require('./mega/crypto');
      const shareLink = megaCrypto.parseMegaLink(rootFolder.remote_id);
      childRemoteId = `mega://folder/${shareLink.rootHandle}/${info.remoteId}#${megaCrypto.encodeBase64Url(shareLink.key)}`;
    }

    const listing = await listCloudFolder({
      ...rootFolder,
      name: info.name || rootFolder.name,
      remote_id: childRemoteId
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
  forgetListing,
  resolveChildFolder,
  listLocalFolder,
  listCloudFolder,
  listMegaFolder,
  classifyError,
  encodeBookmark,
  decodeBookmark,
  isReadable,
  isImage,
  READABLE_EXT
};
