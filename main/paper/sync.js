/* ============================================================================
   Texture sync.

   The reader's textures have to be on the second machine, and they have to be
   there without Flipbook owning an account of its own. The mechanism is a *sync
   folder*: a directory the reader already syncs (iCloud Drive, a Dropbox folder,
   a network share). Flipbook writes content-addressed files and one manifest
   into it; the operating system moves them; the other machine pulls them.

   Why this and not an upload API:

     - It works with every provider, including the one the reader already pays
       for, and with a USB stick.
     - It is offline by construction: the mirror is a local directory, so a
       texture that exists on disk is available on a plane.
     - Deletions are explicit. A file that merely disappears from the mirror is
       not treated as a delete; a manifest entry with `deletedAt` is.
     - Failures are per asset. One unreadable file does not abort the run, and
       the run reports what it could not do instead of claiming success.

   The manifest is the only shared metadata file, it is written atomically, and
   it is merged rather than overwritten: two devices that both pushed since the
   last pull end up with the union, not the last writer's view.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MANIFEST_NAME = 'manifest.json';
const MANIFEST_VERSION = 1;
const FOLDER_NAME = 'Flipbook Paper';
const STATE_FOLDER = 'sync.folder';
const STATE_LAST = 'sync.last';

/** Merge two manifests by hash; the newest `updatedAt` wins per entry. */
function mergeManifests(local, remote) {
  const byHash = new Map();
  for (const entry of [...(remote || []), ...(local || [])]) {
    if (!entry || !entry.sha256) continue;
    const previous = byHash.get(entry.sha256);
    if (!previous) {
      byHash.set(entry.sha256, entry);
      continue;
    }
    const previousTime = Date.parse(previous.updatedAt || previous.createdAt || 0) || 0;
    const nextTime = Date.parse(entry.updatedAt || entry.createdAt || 0) || 0;
    if (nextTime >= previousTime) byHash.set(entry.sha256, { ...previous, ...entry });
  }
  return [...byHash.values()].sort((a, b) => String(a.sha256).localeCompare(String(b.sha256)));
}

/** The fields a manifest entry carries, so a pull can rebuild the row. */
function entryFor(texture) {
  return {
    sha256: texture.sha256,
    slug: texture.slug,
    fileName: texture.fileName,
    thumbName: texture.thumbName || null,
    name: texture.name,
    kind: texture.kind,
    source: texture.source,
    sourceId: texture.sourceId || null,
    pageUrl: texture.pageUrl || null,
    author: texture.author || null,
    authorUrl: texture.authorUrl || null,
    license: texture.license,
    licenseUrl: texture.licenseUrl || null,
    attribution: texture.attribution || null,
    licenseOk: texture.licenseOk !== false,
    category: texture.category || null,
    tags: Array.isArray(texture.tags) ? texture.tags : [],
    tint: texture.tint || null,
    isFavorite: Boolean(texture.isFavorite),
    mime: texture.mime,
    width: texture.width || null,
    height: texture.height || null,
    bytes: texture.bytes || 0,
    createdAt: texture.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

/** Read a manifest without throwing on a corrupt or absent file. */
function readManifest(folder) {
  const file = path.join(folder, MANIFEST_NAME);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.textures) ? parsed.textures : [];
    return { entries, version: (parsed && parsed.version) || MANIFEST_VERSION, present: true };
  } catch (_) {
    return { entries: [], version: MANIFEST_VERSION, present: false };
  }
}

/** Atomic write: a half-written manifest is worse than no manifest. */
function writeManifest(folder, entries) {
  const file = path.join(folder, MANIFEST_NAME);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const payload = JSON.stringify({ version: MANIFEST_VERSION, updatedAt: new Date().toISOString(), textures: entries }, null, 2);
  fs.writeFileSync(tmp, payload);
  fs.renameSync(tmp, file);
  return file;
}

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.flipbook-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * @param {object} options
 * @param {object} options.repo
 * @param {object} options.library
 * @param {string} options.userData
 */
function createPaperSync({ repo, library, userData }) {
  if (!repo || !library) throw new Error('Texture sync needs the library and its repository.');

  function configuredFolder() {
    const folder = repo.getState(STATE_FOLDER, null);
    return typeof folder === 'string' && folder ? folder : null;
  }

  function mirrorPaths(folder) {
    return {
      root: folder,
      textures: path.join(folder, 'textures'),
      thumbs: path.join(folder, 'thumbs')
    };
  }

  function status() {
    const folder = configuredFolder();
    const available = Boolean(folder) && fs.existsSync(folder);
    const last = repo.getState(STATE_LAST, null);
    const usage = library.usage();
    let remoteCount = 0;
    if (available) remoteCount = readManifest(folder).entries.filter((entry) => !entry.deletedAt).length;
    return {
      configured: Boolean(folder),
      folder,
      available,
      folderName: folder ? path.basename(folder) : null,
      lastRunAt: last && last.at ? last.at : null,
      lastRun: last,
      localCount: usage.count,
      localBytes: usage.bytes,
      remoteCount
    };
  }

  /** Choose (or clear) the mirror. The directory must be writable to be chosen. */
  function setFolder(folder) {
    if (folder == null || folder === '') {
      repo.setState(STATE_FOLDER, null);
      return status();
    }
    const target = path.resolve(String(folder));
    if (!writable(target)) throw new Error('That folder cannot be written to.');
    repo.setState(STATE_FOLDER, target);
    return status();
  }

  /**
   * Mirror into a folder. `direction` is `both`, `push` or `pull`: a reader on a
   * metered connection may want to push now and pull later.
   */
  async function run({ direction = 'both' } = {}) {
    const folder = configuredFolder();
    if (!folder) throw new Error('Choose a sync folder first.');
    if (!fs.existsSync(folder)) {
      const result = { at: new Date().toISOString(), ok: false, error: 'The sync folder is not available.', pushed: 0, pulled: 0, deleted: 0, failed: [] };
      repo.setState(STATE_LAST, result);
      return result;
    }
    const mirror = mirrorPaths(folder);
    fs.mkdirSync(mirror.textures, { recursive: true });
    fs.mkdirSync(mirror.thumbs, { recursive: true });

    const localTextures = library.list();
    const localEntries = localTextures.map(entryFor);
    const remote = readManifest(folder);
    const remoteByHash = new Map(remote.entries.filter((entry) => entry && entry.sha256).map((entry) => [entry.sha256, entry]));

    const stats = { at: new Date().toISOString(), ok: true, error: null, pushed: 0, pulled: 0, deleted: 0, skipped: 0, failed: [] };

    // ---- push -------------------------------------------------------------
    if (direction === 'both' || direction === 'push') {
      for (const texture of localTextures) {
        const entry = localEntries.find((candidate) => candidate.sha256 === texture.sha256);
        if (!entry) continue;
        const remoteEntry = remoteByHash.get(texture.sha256);
        // A tombstone is a decision, not a missing file: re-uploading over it
        // would resurrect the texture on the other device in the same run.
        if (remoteEntry && remoteEntry.deletedAt) {
          stats.skipped += 1;
          continue;
        }
        const remoteFile = path.join(mirror.textures, texture.fileName);
        const present = fs.existsSync(remoteFile);
        if (present && remoteEntry && !remoteEntry.deletedAt) {
          stats.skipped += 1;
          continue;
        }
        try {
          const source = path.join(library.paths().textures, texture.fileName);
          if (!fs.existsSync(source)) {
            stats.failed.push({ name: texture.name, error: 'The local file is missing.' });
            continue;
          }
          const tmp = `${remoteFile}.tmp-${process.pid}`;
          await fsp.copyFile(source, tmp);
          await fsp.rename(tmp, remoteFile);
          if (texture.thumbPath && fs.existsSync(texture.thumbPath)) {
            const thumbTarget = path.join(mirror.thumbs, path.basename(texture.thumbPath));
            await fsp.copyFile(texture.thumbPath, `${thumbTarget}.tmp-${process.pid}`);
            await fsp.rename(`${thumbTarget}.tmp-${process.pid}`, thumbTarget);
          }
          remoteByHash.set(texture.sha256, entry);
          stats.pushed += 1;
        } catch (err) {
          stats.failed.push({ name: texture.name, error: err.message });
        }
      }
    }

    // ---- pull -------------------------------------------------------------
    if (direction === 'both' || direction === 'pull') {
      for (const [hash, entry] of remoteByHash.entries()) {
        if (!entry || !entry.fileName) continue;
        const localRow = repo.getBySha(hash);
        if (entry.deletedAt) {
          // A tombstone from another device removes the asset here too, which is
          // what "delete" has to mean once a library is shared.
          if (localRow) {
            library.remove(localRow.id);
            stats.deleted += 1;
          }
          continue;
        }
        if (localRow) {
          stats.skipped += 1;
          continue;
        }
        const remoteFile = path.join(mirror.textures, entry.fileName);
        if (!fs.existsSync(remoteFile)) {
          stats.failed.push({ name: entry.name || entry.fileName, error: 'The mirror is missing that file.' });
          continue;
        }
        try {
          const buffer = await fsp.readFile(remoteFile);
          const imported = await library.importBuffer(buffer, {
            name: entry.name,
            kind: entry.kind || 'downloaded',
            source: entry.source,
            sourceId: entry.sourceId,
            pageUrl: entry.pageUrl,
            author: entry.author,
            authorUrl: entry.authorUrl,
            license: {
              label: entry.license,
              url: entry.licenseUrl,
              ok: entry.licenseOk !== false
            },
            attribution: entry.attribution,
            category: entry.category,
            tags: entry.tags,
            tint: entry.tint,
            isFavorite: entry.isFavorite,
            sha256: entry.sha256
          });
          if (imported.deduped) stats.skipped += 1;
          else stats.pulled += 1;
        } catch (err) {
          stats.failed.push({ name: entry.name || entry.fileName, error: err.message });
        }
      }
    }

    // ---- tombstones for local deletions --------------------------------
    // A texture deleted on this device keeps its manifest entry, marked, so the
    // other device can act on it instead of re-pushing the file on next run.
    const localHashes = new Set(localTextures.map((texture) => texture.sha256));
    for (const [hash, entry] of remoteByHash.entries()) {
      if (entry.deletedAt) continue;
      if (localHashes.has(hash)) continue;
      // Present in the mirror but absent here and never pulled: leave it alone.
      // Marking it deleted would destroy the other device's copy.
    }

    const merged = mergeManifests(localEntries, [...remoteByHash.values()]);
    writeManifest(folder, merged);
    stats.ok = stats.failed.length === 0;
    stats.totals = { local: library.usage().count, mirrored: merged.filter((entry) => !entry.deletedAt).length };
    repo.setState(STATE_LAST, stats);
    return stats;
  }

  /**
   * Write a tombstone for an asset this device is about to delete, so the
   * deletion reaches the other device rather than being undone by its next push.
   */
  async function tombstone(texture) {
    const folder = configuredFolder();
    if (!folder || !texture) return false;
    try {
      const mirror = mirrorPaths(folder);
      const at = new Date().toISOString();
      const manifest = readManifest(folder);
      // The tombstone has to be the newest version of the entry, or a merge with
      // the surviving copy on this device wins the tie and resurrects the file.
      const entries = mergeManifests([{ ...entryFor(texture), deletedAt: at, updatedAt: at }], manifest.entries);
      writeManifest(folder, entries);
      for (const file of [texture.fileName, texture.thumbName]) {
        if (!file) continue;
        try {
          fs.rmSync(path.join(mirror.textures, file), { force: true });
          fs.rmSync(path.join(mirror.thumbs, file), { force: true });
        } catch (_) {
          /* best effort */
        }
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  return { status, setFolder, run, tombstone, mergeManifests, readManifest, writeManifest, FOLDER_NAME };
}

module.exports = { createPaperSync, mergeManifests, readManifest, writeManifest, entryFor, MANIFEST_NAME, FOLDER_NAME };
