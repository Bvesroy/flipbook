/* ============================================================================
   The asset library: bytes, names and identity.

   A paper texture is a file with a licence attached, and both have to survive
   being copied, synced and backed up. So:

     - **Identity is the content hash.** The file name is the first sixteen hex
       characters of the SHA-256, so a row, a file, a sync mirror and a backup
       all name the same asset the same way, and a changed file is a different
       asset rather than a silent edit.
     - **The format is decided by magic bytes, never by the extension.** A
       `.png` that is really an HTML error page is refused before it is written.
     - **Nothing is written before it is bounded.** The byte ceiling is checked
       against both the declared length and the real length.
     - **A download that fails leaves nothing behind.** Bytes land in
       `paper/tmp` and are renamed into place only after the file is complete and
       its hash has been computed.
   ========================================================================== */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  ACCEPTED_TEXTURE_TYPES,
  MAX_TEXTURE_BYTES,
  MAX_TEXTURE_EDGE,
  THUMB_EDGE,
  THUMB_QUALITY
} = require('./constants');

/** Where a texture's files live, relative to userData. */
function pathsFor(userData) {
  const root = path.join(userData || os.tmpdir(), 'paper');
  return {
    root,
    textures: path.join(root, 'textures'),
    thumbs: path.join(root, 'thumbs'),
    tmp: path.join(root, 'tmp')
  };
}

function ensureDirs(userData) {
  const paths = pathsFor(userData);
  for (const dir of [paths.root, paths.textures, paths.thumbs, paths.tmp]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return paths;
}

/** Match a buffer against the accepted signatures. */
function sniff(buffer) {
  if (!buffer || buffer.length < 4) return null;
  for (const type of ACCEPTED_TEXTURE_TYPES) {
    for (const signature of type.signatures) {
      if (signature.length === 0) continue;
      if (signature.length > buffer.length) continue;
      let hit = true;
      for (let index = 0; index < signature.length; index += 1) {
        if (buffer[index] !== signature[index]) {
          hit = false;
          break;
        }
      }
      if (!hit) continue;
      if (type.riff) {
        // RIFF container: WEBP/AVIF are distinguished by the four bytes at 8.
        const brand = buffer.slice(8, 12).toString('latin1');
        if (brand !== type.riff && type.riff === 'WEBP') continue;
        if (!/^(WEBP|AVIF)$/.test(brand)) continue;
      }
      return { mime: type.mime, ext: type.ext };
    }
  }
  // AVIF has no stable leading signature in every encoder; the ftyp box does.
  if (buffer.length > 12 && buffer.slice(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.slice(8, 12).toString('latin1');
    if (/^(avif|avis|mif1|msf1)$/.test(brand)) return { mime: 'image/avif', ext: '.avif' };
  }
  return null;
}

/** Read intrinsic dimensions from the header when the platform decoder is absent. */
function readDimensions(buffer) {
  try {
    // PNG: IHDR at byte 16, big-endian width/height.
    if (buffer.length > 24 && buffer[0] === 0x89 && buffer[1] === 0x50) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    // GIF: little-endian at 6.
    if (buffer.length > 10 && buffer.slice(0, 3).toString('latin1') === 'GIF') {
      return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
    }
    // JPEG: walk the marker chain to a Start-Of-Frame segment.
    if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buffer[offset + 1];
        const length = buffer.readUInt16BE(offset + 2);
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) {
          return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
        }
        offset += 2 + length;
      }
    }
  } catch (_) {
    /* a truncated header is not a crash */
  }
  return null;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** The on-disk name for an asset: content-addressed, so it is immutable. */
function slugFor(hash, ext) {
  return `${String(hash).slice(0, 16)}${ext}`;
}

/**
 * Make a thumbnail. Electron's `nativeImage` decodes PNG/JPEG; WebP and AVIF are
 * left to the renderer, which decodes them natively at display size. A missing
 * thumbnail is therefore a slower tile, not a broken one.
 */
function createThumbnailer({ nativeImage = null } = {}) {
  function load() {
    if (nativeImage) return nativeImage;
    try {
      // Under ELECTRON_RUN_AS_NODE this is a path string; it has no `createFromBuffer`.
      const electron = require('electron');
      return electron && typeof electron.createFromBuffer === 'function' ? electron : null;
    } catch (_) {
      return null;
    }
  }

  return function thumbnail(buffer, { edge = THUMB_EDGE, quality = THUMB_QUALITY } = {}) {
    const api = load();
    if (!api || typeof api.createFromBuffer !== 'function') return null;
    try {
      const image = api.createFromBuffer(buffer);
      if (!image || image.isEmpty()) return null;
      const size = image.getSize();
      if (!size || !size.width) return null;
      const scale = Math.min(1, edge / Math.max(size.width, size.height));
      const resized = scale < 1 ? image.resize({ width: Math.max(1, Math.round(size.width * scale)) }) : image;
      const jpeg = resized.toJPEG(quality);
      if (!jpeg || !jpeg.length) return null;
      return { buffer: jpeg, ext: '.jpg', mime: 'image/jpeg', width: size.width, height: size.height };
    } catch (_) {
      return null;
    }
  };
}

/** Extract the colour map from an ambientCG zip and discard the PBR maps. */
function extractColorMap(zipBuffer) {
  // Required lazily: adm-zip is only needed on the ambientCG path.
  const AdmZip = require('adm-zip');
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries().filter((entry) => !entry.isDirectory);
  const images = entries.filter((entry) => /\.(jpe?g|png)$/i.test(entry.entryName));
  if (!images.length) throw new Error('That archive did not contain an image.');
  const colour = images.find((entry) => /_(color|colour|albedo|diffuse)\b/i.test(entry.entryName))
    || images.find((entry) => /color|colour|albedo|diffuse/i.test(entry.entryName));
  const jpeg = images.filter((entry) => /\.jpe?g$/i.test(entry.entryName));
  const chosen = colour || jpeg[0] || images[0];
  const data = chosen.getData();
  const mime = /\.png$/i.test(chosen.entryName) ? 'image/png' : 'image/jpeg';
  return { buffer: data, mime, entryName: chosen.entryName };
}

/**
 * @param {object} options
 * @param {string} options.userData
 * @param {object} options.repo         createPaperRepo(...)
 * @param {object} [options.http]       shared client (downloads)
 * @param {Function} [options.thumbnail]
 * @param {Function} [options.now]
 */
function createPaperLibrary({ userData, repo, http = null, thumbnail = null, now = () => Date.now() }) {
  if (!userData) throw new Error('The paper library needs a userData directory.');
  if (!repo) throw new Error('The paper library needs its repository.');
  const makeThumb = thumbnail || createThumbnailer();

  function dirs() {
    return ensureDirs(userData);
  }

  /** Resolve a stored texture to absolute paths and displayable URLs. */
  function decorate(texture, paths = pathsFor(userData)) {
    if (!texture) return null;
    const filePath = path.join(paths.textures, texture.fileName);
    const thumbPath = texture.thumbName ? path.join(paths.thumbs, texture.thumbName) : null;
    return {
      ...texture,
      filePath,
      thumbPath,
      url: pathToFileURL(filePath).href,
      thumbUrl: thumbPath && fs.existsSync(thumbPath) ? pathToFileURL(thumbPath).href : pathToFileURL(filePath).href,
      exists: fs.existsSync(filePath),
      missing: !fs.existsSync(filePath)
    };
  }

  function list(options = {}) {
    const paths = pathsFor(userData);
    return repo.listTextures(options).map((texture) => decorate(texture, paths));
  }

  function get(id) {
    return decorate(repo.getTexture(id));
  }

  /**
   * Import bytes into the library.
   *
   * De-duplication happens three ways, in order of strength: the same bytes
   * (hash) is the same asset; the same remote record (source + source id) is the
   * same asset even if the source re-encoded it; nothing else is.
   */
  async function importBuffer(buffer, meta = {}) {
    if (!buffer || !buffer.length) throw new Error('That file is empty.');
    if (buffer.length > MAX_TEXTURE_BYTES) {
      throw new Error(`That texture is larger than ${Math.round(MAX_TEXTURE_BYTES / (1024 * 1024))} MB.`);
    }
    const kind = sniff(buffer);
    if (!kind) throw new Error('That file is not an image Flipbook can read (PNG, JPEG, WebP, GIF, BMP, TIFF or AVIF).');

    const hash = meta.sha256 || sha256(buffer);
    const existingByHash = repo.getBySha(hash);
    if (existingByHash) {
      const decorated = get(existingByHash.id);
      return { texture: decorated, deduped: true, reason: 'identical-bytes' };
    }
    if (meta.source && meta.sourceId) {
      const existingByRecord = repo.getBySourceId(meta.source, meta.sourceId);
      if (existingByRecord) {
        const decorated = get(existingByRecord.id);
        return { texture: decorated, deduped: true, reason: 'same-record' };
      }
    }

    const dimensions = readDimensions(buffer);
    const longest = dimensions ? Math.max(dimensions.width, dimensions.height) : 0;
    if (longest > MAX_TEXTURE_EDGE) {
      throw new Error(`That scan is ${dimensions.width}×${dimensions.height}; the limit is ${MAX_TEXTURE_EDGE}px on the long edge.`);
    }

    const paths = dirs();
    const slug = slugFor(hash, kind.ext);
    const fileName = slug;
    const filePath = path.join(paths.textures, fileName);
    const tmpPath = path.join(paths.tmp, `${slug}.${process.pid}-${Math.round(now() % 1e6)}.part`);

    fs.writeFileSync(tmpPath, buffer);
    // Hash the bytes that actually reached the disk: a short write must not
    // produce a row that claims a file it does not have.
    const written = fs.readFileSync(tmpPath);
    const writtenHash = sha256(written);
    if (writtenHash !== hash) {
      fs.rmSync(tmpPath, { force: true });
      throw new Error('The texture could not be written completely.');
    }
    fs.renameSync(tmpPath, filePath);

    let thumbName = null;
    const thumb = makeThumb ? makeThumb(buffer) : null;
    if (thumb) {
      thumbName = slugFor(hash, thumb.ext);
      fs.writeFileSync(path.join(paths.thumbs, thumbName), thumb.buffer);
    }

    const texture = repo.insertTexture({
      slug,
      name: String(meta.name || 'Imported texture').slice(0, 200),
      kind: meta.kind || 'uploaded',
      source: meta.source || 'upload',
      sourceId: meta.sourceId == null ? null : String(meta.sourceId),
      pageUrl: meta.pageUrl || null,
      author: meta.author || null,
      authorUrl: meta.authorUrl || null,
      license: meta.license && meta.license.label ? meta.license.label : (meta.license || 'Unknown licence'),
      licenseUrl: (meta.license && meta.license.url) || meta.licenseUrl || null,
      attribution: meta.attribution || null,
      licenseOk: meta.license && meta.license.ok === false ? 0 : 1,
      fileName,
      thumbName,
      mime: kind.mime,
      width: (dimensions && dimensions.width) || (thumb && thumb.width) || null,
      height: (dimensions && dimensions.height) || (thumb && thumb.height) || null,
      bytes: buffer.length,
      sha256: hash,
      category: meta.category || null,
      tags: JSON.stringify(Array.isArray(meta.tags) ? meta.tags : []),
      tint: meta.tint || null,
      isFavorite: meta.isFavorite ? 1 : 0
    });

    return { texture: get(texture.id), deduped: false, reason: null };
  }

  /** Import a file the reader chose or dropped. */
  async function importFile(filePath, meta = {}) {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error('That path is not a file.');
    if (stat.size > MAX_TEXTURE_BYTES) {
      throw new Error(`That texture is larger than ${Math.round(MAX_TEXTURE_BYTES / (1024 * 1024))} MB.`);
    }
    const buffer = await fsp.readFile(filePath);
    return importBuffer(buffer, {
      ...meta,
      name: meta.name || path.parse(filePath).name,
      kind: meta.kind || 'uploaded',
      source: meta.source || 'upload'
    });
  }

  /**
   * Download one prepared source result into the library.
   *
   * The download path is the only place a network body becomes a file, so the
   * licence gate is asserted here as well as in the source adapter: a result
   * whose licence cannot be honoured never reaches the disk even if a caller
   * skipped the UI's own check.
   */
  async function download(item, prepared = {}) {
    if (!http) throw new Error('Downloading needs the network client.');
    if (!item || item.licenseOk === false) {
      throw new Error(item && item.refusal ? item.refusal : 'That texture does not carry a licence this library can honour.');
    }
    const target = prepared.url || (item.sourceId && item.imageUrl) || item.imageUrl || item.previewUrl;
    if (!target || !/^https:\/\//i.test(target)) throw new Error('That result has no downloadable file.');

    const existing = repo.getBySourceId(item.sourceId, item.id);
    if (existing) return { texture: get(existing.id), deduped: true, reason: 'same-record' };

    let body;
    try {
      body = await http.getImage(target, { maxBytes: MAX_TEXTURE_BYTES, retries: 1 });
    } catch (err) {
      // A source that hands us a 200 MB original often has a usable preview.
      if (prepared.fallbackUrl && /too-large|timeout|http|network/.test(String(err && (err.code || '')))) {
        body = await http.getImage(prepared.fallbackUrl, { maxBytes: MAX_TEXTURE_BYTES, retries: 1 });
      } else {
        throw err;
      }
    }

    let buffer = body.buffer;
    let mime = body.contentType;
    if (prepared.archive === 'zip' || (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b)) {
      const extracted = extractColorMap(buffer);
      buffer = extracted.buffer;
      mime = extracted.mime;
    }

    const kind = sniff(buffer);
    if (!kind) throw new Error('The source sent a file that is not an image.');

    return importBuffer(buffer, {
      name: item.title || prepared.name || 'Downloaded texture',
      kind: 'downloaded',
      source: item.sourceId,
      sourceId: item.id,
      pageUrl: item.pageUrl,
      author: item.creator,
      authorUrl: item.creatorUrl,
      license: item.license,
      licenseUrl: item.license && item.license.url,
      attribution: item.attribution,
      category: item.category,
      tags: item.tags,
      mimeHint: mime
    });
  }

  /** Delete a texture and its files. The journal references are left to the caller. */
  function remove(id) {
    const texture = repo.deleteTexture(id);
    if (!texture) return null;
    const paths = pathsFor(userData);
    for (const file of [texture.fileName, texture.thumbName]) {
      if (!file) continue;
      const full = path.join(paths.textures, file);
      const thumbFull = path.join(paths.thumbs, file);
      for (const candidate of [full, thumbFull]) {
        try {
          fs.rmSync(candidate, { force: true });
        } catch (_) {
          /* the row is gone; a stranded file is a cleanup problem, not a data one */
        }
      }
    }
    return texture;
  }

  function setFavorite(id, favorite) {
    return decorate(repo.setFavorite(id, favorite));
  }

  /** Total bytes the library holds, for the settings panel. */
  function usage() {
    const textures = repo.listTextures();
    const bytes = textures.reduce((sum, texture) => sum + (texture.bytes || 0), 0);
    return { count: textures.length, bytes };
  }

  /**
   * Absolute path of a texture for callers that need to read the file (the
   * sync mirror and the backup writer). Returns null when the row is stale,
   * which is the honest answer for a file the user deleted outside Flipbook.
   */
  function fileFor(id, variant = 'texture') {
    const texture = repo.getTexture(id);
    if (!texture) return null;
    const paths = pathsFor(userData);
    const name = variant === 'thumb' && texture.thumbName ? texture.thumbName : texture.fileName;
    const full = path.join(variant === 'thumb' && texture.thumbName ? paths.thumbs : paths.textures, name);
    return fs.existsSync(full) ? { texture, filePath: full } : null;
  }

  /** Look a texture up by the hash a `flipbook-paper://` URL carries. */
  function byHashPrefix(hash) {
    const row = repo.getByRef(`tex:${String(hash).slice(0, 16)}`);
    return row ? decorate(row) : null;
  }

  return {
    importBuffer,
    importFile,
    download,
    list,
    get,
    remove,
    setFavorite,
    usage,
    fileFor,
    byHashPrefix,
    decorate,
    paths: () => pathsFor(userData),
    sniff,
    readDimensions
  };
}

module.exports = {
  createPaperLibrary,
  createThumbnailer,
  pathsFor,
  ensureDirs,
  sniff,
  readDimensions,
  extractColorMap,
  slugFor,
  sha256
};
