/* ============================================================================
   Journal offline-first asset store.

   Stores attachments (images, audio, video, PDFs, documents) under:
     <userData>/journals/assets/<journalId>/<assetId>.<ext>

   Every path component is validated against path traversal, writes are atomic
   (temp file + rename), and payloads are capped at 100 MB.
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const MAX_ASSET_BYTES = 100 * 1024 * 1024; // 100 MB

const MIME_TO_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'weba',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-msvideo': 'avi',
  'video/x-matroska': 'mkv',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'text/html': 'html',
  'application/json': 'json',
  'application/rtf': 'rtf',
  'application/epub+zip': 'epub',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx'
});

const EXT_TO_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  weba: 'audio/webm',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  json: 'application/json',
  rtf: 'application/rtf',
  epub: 'application/epub+zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
});

function sanitizeId(value, label) {
  const raw = String(value || '').trim();
  if (!raw || !/^[a-zA-Z0-9_-]+$/.test(raw)) {
    throw new Error(`invalid ${label}`);
  }
  return raw;
}

function sanitizeExt(rawExt, mimeType) {
  const cleaned = String(rawExt || '')
    .replace(/^\.+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 12);
  if (cleaned) return cleaned;
  const fromMime = MIME_TO_EXT[String(mimeType || '').toLowerCase().split(';')[0].trim()];
  return fromMime || 'bin';
}

function sanitizeName(rawName, fallback) {
  const base = path.basename(String(rawName || '').replace(/\u0000/g, '').trim());
  const cleaned = base.replace(/[\\/]/g, '').slice(0, 200);
  return cleaned || fallback;
}

function isInsideDir(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  return resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function createJournalAssets({ dir, userData, fsModule = fs } = {}) {
  const baseDir = dir || (userData ? path.join(String(userData), 'journals', 'assets') : '');
  if (!baseDir) throw new Error('createJournalAssets needs a directory');
  const root = path.resolve(String(baseDir));

  function ensureRoot() {
    fsModule.mkdirSync(root, { recursive: true });
    return root;
  }

  function safeJournalDir(journalId) {
    const safeId = sanitizeId(journalId, 'journal id');
    const journalDir = path.resolve(root, safeId);
    if (!isInsideDir(root, journalDir)) {
      throw new Error('invalid journal asset directory');
    }
    return { safeId, journalDir };
  }

  function saveAsset(journalId, payload = {}) {
    ensureRoot();
    const { journalDir } = safeJournalDir(journalId);
    fsModule.mkdirSync(journalDir, { recursive: true });

    let mimeType = typeof payload.mimeType === 'string' ? payload.mimeType.split(';')[0].trim().toLowerCase() : '';
    let buffer = null;

    if (typeof payload.dataBase64 === 'string' && payload.dataBase64.length > 0) {
      let raw = payload.dataBase64.trim();
      const dataUrlMatch = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/i.exec(raw);
      if (dataUrlMatch) {
        if (!mimeType && dataUrlMatch[1]) mimeType = dataUrlMatch[1].trim().toLowerCase();
        raw = dataUrlMatch[2];
      }
      buffer = Buffer.from(raw, 'base64');
    } else if (typeof payload.sourcePath === 'string' && payload.sourcePath.trim()) {
      const src = path.resolve(payload.sourcePath.trim());
      const stat = fsModule.statSync(src);
      if (!stat.isFile()) throw new Error('sourcePath is not a file');
      if (stat.size > MAX_ASSET_BYTES) {
        throw new Error(`asset exceeds ${MAX_ASSET_BYTES} byte limit`);
      }
      buffer = fsModule.readFileSync(src);
    } else {
      throw new Error('saveAsset requires dataBase64 or sourcePath');
    }

    if (buffer.length > MAX_ASSET_BYTES) {
      throw new Error(`asset exceeds ${MAX_ASSET_BYTES} byte limit`);
    }

    const nameExt = payload.name ? path.extname(String(payload.name)) : '';
    const sourceExt = payload.sourcePath ? path.extname(String(payload.sourcePath)) : '';
    const ext = sanitizeExt(nameExt || sourceExt, mimeType);
    if (!mimeType) {
      mimeType = EXT_TO_MIME[ext] || 'application/octet-stream';
    }

    const assetId = `ast_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const name = sanitizeName(payload.name || (payload.sourcePath ? path.basename(payload.sourcePath) : ''), `${assetId}.${ext}`);
    const target = path.resolve(journalDir, `${assetId}.${ext}`);
    if (!isInsideDir(journalDir, target)) {
      throw new Error('invalid asset target path');
    }

    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fsModule.writeFileSync(tmp, buffer);
      fsModule.renameSync(tmp, target);
    } catch (err) {
      try {
        fsModule.unlinkSync(tmp);
      } catch (_) {
        /* best effort cleanup */
      }
      throw err;
    }

    return {
      assetId,
      name,
      mimeType,
      ext,
      size: buffer.length,
      fileUrl: pathToFileURL(target).href
    };
  }

  function resolveAssetPath(journalId, assetId) {
    let safeAssetId;
    let journalDir;
    try {
      ({ journalDir } = safeJournalDir(journalId));
      safeAssetId = sanitizeId(assetId, 'asset id');
    } catch (_) {
      return null;
    }

    if (!fsModule.existsSync(journalDir)) return null;
    let entries = [];
    try {
      entries = fsModule.readdirSync(journalDir);
    } catch (_) {
      return null;
    }

    const match = entries.find((entry) => {
      if (entry.endsWith('.tmp')) return false;
      const base = entry.slice(0, entry.length - path.extname(entry).length);
      return base === safeAssetId || entry === safeAssetId;
    });
    if (!match) return null;

    const candidate = path.resolve(journalDir, match);
    if (!isInsideDir(journalDir, candidate)) return null;

    try {
      const stat = fsModule.statSync(candidate);
      return stat.isFile() ? candidate : null;
    } catch (_) {
      return null;
    }
  }

  function listAssets(journalId) {
    let journalDir;
    try {
      ({ journalDir } = safeJournalDir(journalId));
    } catch (_) {
      return [];
    }
    if (!fsModule.existsSync(journalDir)) return [];
    let entries = [];
    try {
      entries = fsModule.readdirSync(journalDir);
    } catch (_) {
      return [];
    }
    const results = [];
    for (const entry of entries) {
      if (entry.endsWith('.tmp')) continue;
      const candidate = path.resolve(journalDir, entry);
      if (!isInsideDir(journalDir, candidate)) continue;
      try {
        const stat = fsModule.statSync(candidate);
        if (!stat.isFile()) continue;
        const ext = path.extname(entry).replace(/^\./, '').toLowerCase();
        const assetId = entry.slice(0, entry.length - path.extname(entry).length) || entry;
        results.push({
          assetId,
          ext,
          mimeType: EXT_TO_MIME[ext] || 'application/octet-stream',
          size: stat.size,
          fileUrl: pathToFileURL(candidate).href
        });
      } catch (_) {
        /* skip unreadable entries */
      }
    }
    return results;
  }

  function deleteAsset(journalId, assetId) {
    const target = resolveAssetPath(journalId, assetId);
    if (!target) return false;
    try {
      fsModule.unlinkSync(target);
      return true;
    } catch (_) {
      return false;
    }
  }

  function deleteJournalAssets(journalId) {
    let journalDir;
    try {
      ({ journalDir } = safeJournalDir(journalId));
    } catch (_) {
      return false;
    }
    if (!fsModule.existsSync(journalDir)) return false;
    fsModule.rmSync(journalDir, { recursive: true, force: true });
    return true;
  }

  return {
    dir: root,
    MAX_ASSET_BYTES,
    saveAsset,
    resolveAssetPath,
    listAssets,
    deleteAsset,
    deleteJournalAssets
  };
}

module.exports = { createJournalAssets, MAX_ASSET_BYTES };
