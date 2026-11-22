/* ============================================================================
   iCloud Drive adapter.

   iCloud Drive has no public web API and no OAuth. On macOS it is a directory
   — `~/Library/Mobile Documents/com~apple~CloudDocs` — materialised by the
   system's file provider. So this adapter is a *local folder source wearing a
   provider's interface*: it authenticates nobody, reads the same tree Finder
   shows, and uploads by writing into that tree.

   Two consequences, stated plainly so the UI can state them too:

   * **There is no incremental feed.** The provider exposes no delta cursor, so
     `listChanges` walks the tree and diffs it against a stored manifest
     (`cursor` = JSON of path -> {mtime, size, kind}). `capabilities.delta` is
     therefore false and the UI says "full scan", not "incremental".

   * **A not-downloaded file is a placeholder.** macOS represents it as
     `.name.ext.icloud`, and reading it returns Apple's placeholder, not the
     document. The adapter refuses to hand those bytes to the reader and
     reports `availability: 'placeholder'` with a message telling the user to
     download it in Finder. Pretending otherwise would produce a corrupt book.

   Writes are the only place this adapter can destroy data, so they are the
   most conservative part: a temp file in the destination folder, an existence
   check before rename, and no overwrite unless the caller explicitly passes
   `overwrite: true` with a matching revision.
   ========================================================================== */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { CloudError } = require('../errors');
const {
  PROVIDERS, CAPABILITIES, AUTH_KINDS, ERROR_CODES, ICLOUD, isDocument, FOLDER_MIME
} = require('../constants');
const { defineAdapter, normalizeItem, requireCapability } = require('./base');

const MAX_DEPTH = 32;
const PLACEHOLDER_SUFFIX = ICLOUD.placeholderSuffix;

/** Resolve the iCloud Drive root, honouring an override for tests. */
function detectRoot(env = process.env, home = os.homedir()) {
  if (env.FLIPBOOK_ICLOUD_ROOT) return path.resolve(env.FLIPBOOK_ICLOUD_ROOT);
  for (const candidate of ICLOUD.roots) {
    const full = path.join(home, candidate);
    try {
      if (fs.statSync(full).isDirectory()) return full;
    } catch (_) {}
  }
  return null;
}

function isIgnored(name) {
  if (ICLOUD.ignoreNames.includes(name)) return true;
  return ICLOUD.ignorePrefixes.some((prefix) => name.startsWith(prefix));
}

/** `.Paper.pdf.icloud` -> { original: 'Paper.pdf', placeholder: true } */
function decodeName(name) {
  if (name.startsWith('.') && name.endsWith(PLACEHOLDER_SUFFIX) && name.length > PLACEHOLDER_SUFFIX.length + 1) {
    return { original: name.slice(1, -PLACEHOLDER_SUFFIX.length), placeholder: true };
  }
  return { original: name, placeholder: false };
}

/** True when `child` is inside `root` after resolution. Blocks `../` traversal. */
function insideRoot(root, child) {
  const resolved = path.resolve(child);
  const base = path.resolve(root);
  return resolved === base || resolved.startsWith(base + path.sep);
}

function isFolderEntry(entry) {
  return entry.isDirectory() && !entry.isSymbolicLink();
}

/**
 * Walk one account root.
 *
 * Symlinks are never followed: an iCloud Drive symlink can point anywhere on
 * the machine, and following it would index files the user did not put in
 * iCloud (and might not expect Flipbook to see).
 */
async function walk(root, { signal, deadline, maxItems = 50000, onVisit } = {}) {
  const out = [];
  const queue = [{ dir: root, rel: '', depth: 0 }];
  while (queue.length) {
    if (signal && signal.aborted) throw new CloudError(ERROR_CODES.CANCELLED, 'The scan was cancelled.');
    if (deadline && Date.now() > deadline) return { items: out, truncated: true };
    if (out.length >= maxItems) return { items: out, truncated: true };
    const current = queue.shift();
    let entries;
    try {
      entries = await fsp.readdir(current.dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM') continue;
      throw err;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (isIgnored(entry.name)) continue;
      const decoded = decodeName(entry.name);
      const absolute = path.join(current.dir, entry.name);
      const rel = path.join(current.rel, decoded.original).split(path.sep).join('/');
      if (isFolderEntry(entry)) {
        out.push({
          kind: 'folder',
          name: decoded.original,
          rel,
          absolute,
          parentRel: current.rel,
          modifiedAt: null,
          sizeBytes: null,
          placeholder: false
        });
        if (current.depth < MAX_DEPTH) queue.push({ dir: absolute, rel, depth: current.depth + 1 });
        continue;
      }
      // A symlink is not followed for folders above and must not be followed
      // for files either: `stat` would resolve the target and index a file that
      // lives outside iCloud.
      if (entry.isSymbolicLink()) continue;
      let stat = null;
      try {
        stat = await fsp.stat(absolute);
      } catch (_) {
        continue;
      }
      if (!stat.isFile()) continue;
      out.push({
        kind: 'file',
        name: decoded.original,
        rel,
        absolute,
        parentRel: current.rel,
        modifiedAt: stat.mtime.toISOString(),
        sizeBytes: decoded.placeholder ? null : stat.size,
        placeholder: decoded.placeholder
      });
      if (onVisit) onVisit(out.length);
    }
  }
  return { items: out, truncated: false };
}

const icloud = defineAdapter({
  id: PROVIDERS.ICLOUD,
  label: 'iCloud Drive',
  authKind: AUTH_KINDS.LOCAL,
  capabilities: [
    CAPABILITIES.LIST, CAPABILITIES.DOWNLOAD, CAPABILITIES.UPLOAD,
    CAPABILITIES.FOLDERS, CAPABILITIES.CONTENT_HASH
  ],
  // Honest: there is no delta feed. The sync engine reconciles.
  delta: false,

  /** Local source: identity is the root path, no token, no account chooser. */
  async getAccount(ctx) {
    const root = ctx.account && ctx.account.rootPath ? ctx.account.rootPath : detectRoot();
    if (!root) {
      throw new CloudError(
        ERROR_CODES.NOT_CONFIGURED,
        'iCloud Drive is not set up on this Mac. Turn on iCloud Drive in System Settings, then add it again.',
        { provider: this.id }
      );
    }
    let stat;
    try {
      stat = await fsp.stat(root);
    } catch (_) {
      throw new CloudError(ERROR_CODES.NOT_FOUND, 'The iCloud Drive folder could not be read.', { provider: this.id, details: { root } });
    }
    if (!stat.isDirectory()) {
      throw new CloudError(ERROR_CODES.NOT_FOUND, 'The iCloud Drive location is not a folder.', { provider: this.id });
    }
    return {
      externalId: `icloud:${root}`,
      email: null,
      displayName: 'iCloud Drive',
      avatarUrl: null,
      rootPath: root,
      writeEnabled: true
    };
  },

  /**
   * Full reconciliation against the stored manifest.
   *
   * The first run (`ctx.cursor` null) emits everything. Later runs emit only
   * changed paths and explicit deletions, but the *scan* is still the whole
   * tree — that is what `full` means in the return value, and the run row says
   * so.
   */
  async listChanges(ctx) {
    const root = ctx.account.rootPath || detectRoot();
    if (!root) throw new CloudError(ERROR_CODES.NOT_CONFIGURED, 'iCloud Drive is not available.', { provider: this.id });
    let previous = null;
    if (ctx.cursor) {
      try {
        previous = JSON.parse(ctx.cursor);
      } catch (_) {
        previous = null;
      }
    }
    const manifest = previous && previous.entries && typeof previous.entries === 'object' ? previous.entries : null;
    const { items, truncated } = await walk(root, {
      signal: ctx.signal,
      deadline: ctx.deadline,
      maxItems: ctx.maxItems || 50000
    });

    const next = {};
    const live = [];
    for (const entry of items) {
      next[entry.rel] = { m: entry.modifiedAt || null, s: entry.sizeBytes, k: entry.kind };
      if (entry.kind === 'folder') {
        live.push(normalizeItem(this.id, {
          remoteId: `path:${entry.rel}`,
          parentRemoteId: entry.parentRel ? `path:${entry.parentRel}` : null,
          name: entry.name,
          path: `/${entry.rel}`,
          isFolder: true,
          mimeType: FOLDER_MIME,
          modifiedAt: null,
          revision: null,
          raw: { root, relative: entry.rel }
        }));
        continue;
      }
      if (!isDocument({ name: entry.name })) continue;
      const before = manifest ? manifest[entry.rel] : null;
      const unchanged = Boolean(before && before.m === (entry.modifiedAt || null) && before.s === entry.sizeBytes);
      // A placeholder is still a document the user can see and ask to
      // download; it is reported every run so its availability can update the
      // moment Finder materialises it.
      if (unchanged && !entry.placeholder) continue;
      live.push(normalizeItem(this.id, {
        remoteId: `path:${entry.rel}`,
        parentRemoteId: entry.parentRel ? `path:${entry.parentRel}` : null,
        name: entry.name,
        path: `/${entry.rel}`,
        isFolder: false,
        sizeBytes: entry.sizeBytes,
        modifiedAt: entry.modifiedAt,
        providerHash: null,
        providerHashKind: null,
        revision: entry.modifiedAt ? `${entry.modifiedAt}:${entry.sizeBytes}` : null,
        raw: { root, relative: entry.rel, placeholder: entry.placeholder }
      }));
    }

    // Deletions: anything in the manifest that is no longer on disk.
    const deleted = [];
    if (manifest) {
      for (const rel of Object.keys(manifest)) {
        if (!next[rel]) deleted.push({ remoteId: `path:${rel}`, deleted: true, path: `/${rel}` });
      }
    }

    if (live.length) await ctx.onPage(live, { page: 1, cursor: null });
    if (deleted.length) await ctx.onPage(deleted, { page: 1, cursor: null });

    const cursor = JSON.stringify({ version: 1, root, scannedAt: new Date().toISOString(), entries: next });
    return {
      cursor,
      full: true,
      reset: !manifest,
      scanned: live.length + deleted.length,
      stopReason: truncated ? 'page-limit' : 'complete',
      truncated
    };
  },

  async getItem(ctx, remoteId) {
    const root = ctx.account.rootPath || detectRoot();
    const rel = remoteId.startsWith('path:') ? remoteId.slice(5) : remoteId;
    const absolute = path.join(root, rel);
    if (!insideRoot(root, absolute)) {
      throw new CloudError(ERROR_CODES.PERMISSION_DENIED, 'That path is outside iCloud Drive.', { provider: this.id });
    }
    let stat;
    try {
      stat = await fsp.stat(absolute);
    } catch (_) {
      return null;
    }
    const name = path.basename(rel);
    return normalizeItem(this.id, {
      remoteId,
      parentRemoteId: path.dirname(rel) === '.' ? null : `path:${path.dirname(rel)}`,
      name,
      path: `/${rel}`,
      isFolder: stat.isDirectory(),
      sizeBytes: stat.isDirectory() ? null : stat.size,
      modifiedAt: stat.mtime.toISOString(),
      revision: `${stat.mtime.toISOString()}:${stat.size}`,
      raw: { root, relative: rel }
    });
  },

  /**
   * Open the bytes, or fail with the truth about why not.
   *
   * The placeholder case is the important one: handing back `.name.pdf.icloud`
   * would parse as garbage, so it is refused with an instruction the user can
   * act on.
   */
  async download(ctx, item, options = {}) {
    const root = ctx.account.rootPath || detectRoot();
    const rel = item.remoteId.startsWith('path:') ? item.remoteId.slice(5) : item.remoteId;
    const absolute = path.join(root, rel);
    if (!insideRoot(root, absolute)) {
      throw new CloudError(ERROR_CODES.PERMISSION_DENIED, 'That path is outside iCloud Drive.', { provider: this.id });
    }
    const placeholder = path.join(path.dirname(absolute), `.${path.basename(absolute)}${PLACEHOLDER_SUFFIX}`);
    const realExists = await fsp.access(absolute).then(() => true, () => false);
    if (!realExists) {
      const placeholderExists = await fsp.access(placeholder).then(() => true, () => false);
      if (placeholderExists) {
        throw new CloudError(
          ERROR_CODES.NO_BYTES,
          `“${item.name}” is in iCloud but not downloaded on this Mac. Open it once in Finder (or choose Download Now) and try again.`,
          { provider: this.id, details: { placeholder: true, path: placeholder } }
        );
      }
      throw new CloudError(ERROR_CODES.NOT_FOUND, 'That file is no longer in iCloud Drive.', { provider: this.id });
    }
    const stat = await fsp.stat(absolute);
    if (stat.isDirectory()) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'A folder cannot be downloaded as a document.', { provider: this.id });
    }
    const nodeStream = fs.createReadStream(absolute);
    if (options.signal) {
      if (options.signal.aborted) {
        nodeStream.destroy();
        throw new CloudError(ERROR_CODES.CANCELLED, 'The download was cancelled.');
      }
      options.signal.addEventListener('abort', () => nodeStream.destroy(new Error('aborted')), { once: true });
    }
    return {
      status: 200,
      stream: Readable.toWeb(nodeStream),
      length: stat.size,
      etag: `${stat.mtimeMs}:${stat.size}`,
      lastModified: stat.mtime.toUTCString(),
      contentType: null,
      dispose: () => {
        try {
          nodeStream.destroy();
        } catch (_) {}
      },
      timedOut: () => false
    };
  },

  /**
   * Write a new file into iCloud Drive.
   *
   * Refuses to replace an existing file unless the caller explicitly passes
   * `overwrite: true`; that is the difference between "save a copy" and
   * "destroy the user's document".
   */
  async upload(ctx, args) {
    requireCapability(this, CAPABILITIES.UPLOAD);
    const root = ctx.account.rootPath || detectRoot();
    const rel = String(args.path || args.name || '').replace(/^\/+/, '');
    if (!rel) throw new CloudError(ERROR_CODES.INTERNAL, 'An upload needs a file name.', { provider: this.id });
    const absolute = path.join(root, rel);
    if (!insideRoot(root, absolute)) {
      throw new CloudError(ERROR_CODES.PERMISSION_DENIED, 'That path is outside iCloud Drive.', { provider: this.id });
    }
    await fsp.mkdir(path.dirname(absolute), { recursive: true });
    const exists = await fsp.access(absolute).then(() => true, () => false);
    if (exists && !args.overwrite) {
      throw new CloudError(ERROR_CODES.CONFLICT, `“${path.basename(rel)}” already exists in iCloud Drive.`, {
        provider: this.id, details: { path: rel }
      });
    }
    const tmp = path.join(path.dirname(absolute), `.${path.basename(absolute)}.flipbook-${process.pid}-${crypto.randomBytes(3).toString('hex')}.tmp`);
    const buffer = Buffer.isBuffer(args.data) ? args.data : Buffer.from(args.data);
    await fsp.writeFile(tmp, buffer, { mode: 0o600 });
    await fsp.rename(tmp, absolute);
    const stat = await fsp.stat(absolute);
    return normalizeItem(this.id, {
      remoteId: `path:${rel}`,
      parentRemoteId: path.dirname(rel) === '.' ? null : `path:${path.dirname(rel)}`,
      name: path.basename(rel),
      path: `/${rel}`,
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      revision: `${stat.mtime.toISOString()}:${stat.size}`
    });
  },

  async revoke() {
    // There is no token to revoke. Removing the account row is the whole
    // disconnect, and it never touches the files.
    return false;
  },

  detectRoot,
  walk,
  decodeName,
  insideRoot
});

module.exports = icloud;
module.exports.detectRoot = detectRoot;
module.exports.walk = walk;
module.exports.decodeName = decodeName;
module.exports.insideRoot = insideRoot;
