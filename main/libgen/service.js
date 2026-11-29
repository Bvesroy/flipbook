const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const {
  DEFAULT_MIRRORS,
  USER_AGENT,
  DOWNLOAD_TIMEOUT_MS,
  MAX_CONCURRENT_DOWNLOADS
} = require('./constants');
const { createLibgenClient, LibgenError, normalizeMirror } = require('./client');

const SETTINGS_FILENAME = 'libgen-settings.json';

function safeStem(title, fallback = 'libgen-book') {
  const raw = String(title || fallback)
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const clipped = raw.slice(0, 120).trim();
  return clipped || String(fallback || 'libgen-book');
}

function safeExt(ext) {
  const clean = String(ext || 'pdf')
    .replace(/^\./, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return clean || 'pdf';
}

function parsePageCount(pages) {
  if (typeof pages === 'number' && Number.isFinite(pages) && pages > 0) return Math.floor(pages);
  const match = String(pages || '').match(/\d+/);
  if (!match) return null;
  const n = Number.parseInt(match[0], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function validateMagicBytes(filePath, ext) {
  const stat = await fsp.stat(filePath);
  if (!stat || stat.size <= 0) {
    return { ok: false, reason: 'Downloaded file is empty.', sizeBytes: 0 };
  }

  const readLen = Math.min(stat.size, 512);
  const fd = await fsp.open(filePath, 'r');
  let header;
  try {
    header = Buffer.alloc(readLen);
    await fd.read(header, 0, readLen, 0);
  } finally {
    await fd.close();
  }

  const textPrefix = header.toString('utf8').trimStart().toLowerCase();
  if (
    textPrefix.startsWith('<!doctype html') ||
    textPrefix.startsWith('<html') ||
    textPrefix.startsWith('<head') ||
    textPrefix.startsWith('<body') ||
    textPrefix.startsWith('<?xml') && textPrefix.includes('<html')
  ) {
    return { ok: false, reason: 'Mirror returned an HTML error page instead of a book file.', sizeBytes: stat.size };
  }

  if (ext === 'pdf') {
    if (header.length < 5 || header.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return { ok: false, reason: 'Downloaded file does not have a valid PDF signature (%PDF-).', sizeBytes: stat.size };
    }
  } else if (ext === 'epub' || ext === 'cbz') {
    if (header.length < 2 || header[0] !== 0x50 || header[1] !== 0x4b) {
      return { ok: false, reason: `Downloaded ${ext.toUpperCase()} file does not have a valid ZIP/PK signature.`, sizeBytes: stat.size };
    }
  }

  return { ok: true, sizeBytes: stat.size };
}

function createLibgenService({
  store = null,
  userData = process.cwd(),
  thumbnails = null,
  onProgress = () => {},
  onChange = () => {},
  log = () => {},
  fetchImpl = globalThis.fetch
} = {}) {
  const client = createLibgenClient({ fetchImpl, log });
  const settingsPath = path.join(userData || process.cwd(), SETTINGS_FILENAME);
  const downloads = new Map();

  let currentSettings = loadSettings();
  if (currentSettings.preferredMirror) {
    client.setActiveMirror(currentSettings.preferredMirror);
  }

  function defaultLibraryDir() {
    return path.join(userData || process.cwd(), 'Acquired', 'LibGen');
  }

  function loadSettings() {
    const defaults = {
      preferredMirror: DEFAULT_MIRRORS[0],
      topic: 'all',
      searchColumn: 'all',
      booksDir: defaultLibraryDir()
    };
    try {
      if (fs.existsSync(settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          return {
            preferredMirror: normalizeMirror(parsed.preferredMirror) || defaults.preferredMirror,
            topic: typeof parsed.topic === 'string' ? parsed.topic : defaults.topic,
            searchColumn: typeof parsed.searchColumn === 'string' ? parsed.searchColumn : defaults.searchColumn,
            booksDir: typeof parsed.booksDir === 'string' && parsed.booksDir.trim() ? parsed.booksDir : defaults.booksDir
          };
        }
      }
    } catch (err) {
      log(`failed to load settings: ${err.message}`);
    }
    return defaults;
  }

  function saveSettings(next) {
    try {
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(next, null, 2), 'utf8');
    } catch (err) {
      log(`failed to save settings: ${err.message}`);
    }
  }

  function settings() {
    return { ...currentSettings };
  }

  function updateSettings(patch = {}) {
    const next = { ...currentSettings };
    if (patch && typeof patch === 'object') {
      if (patch.preferredMirror !== undefined) {
        const norm = normalizeMirror(patch.preferredMirror);
        if (norm) {
          next.preferredMirror = norm;
          client.setActiveMirror(norm);
        }
      }
      if (typeof patch.topic === 'string' && patch.topic.trim()) {
        next.topic = patch.topic.trim();
      }
      if (typeof patch.searchColumn === 'string' && patch.searchColumn.trim()) {
        next.searchColumn = patch.searchColumn.trim();
      }
      if (typeof patch.booksDir === 'string' && patch.booksDir.trim()) {
        next.booksDir = patch.booksDir.trim();
      }
    }
    currentSettings = next;
    saveSettings(currentSettings);
    return settings();
  }

  function libraryDir() {
    return currentSettings.booksDir || defaultLibraryDir();
  }

  function emitProgress(payload) {
    try {
      onProgress(payload);
    } catch (_) {}
  }

  function emitChange(payload) {
    try {
      onChange(payload);
    } catch (_) {}
  }

  async function status() {
    return {
      ok: true,
      available: true,
      activeMirror: client.getActiveMirror(),
      mirrors: client.getMirrors(),
      settings: settings(),
      activeDownloads: Array.from(downloads.values()).map((d) => ({
        md5: d.md5,
        title: d.title,
        stage: d.stage,
        receivedBytes: d.receivedBytes,
        totalBytes: d.totalBytes,
        percent: d.percent
      }))
    };
  }

  async function probeMirrors() {
    const mirrors = await client.probeMirrors();
    return {
      ok: true,
      mirrors,
      activeMirror: client.getActiveMirror()
    };
  }

  async function search(params = {}) {
    const res = await client.search({
      query: params.query,
      page: params.page || 1,
      topic: params.topic || currentSettings.topic || 'all',
      searchColumn: params.searchColumn || currentSettings.searchColumn || 'all',
      mirror: params.mirror || currentSettings.preferredMirror
    });
    return {
      ok: true,
      ...res
    };
  }

  async function detail(params = {}) {
    const res = await client.resolveDirectUrl({
      md5: params.md5,
      mirrors: params.mirrors,
      mirror: params.mirror || currentSettings.preferredMirror
    });
    return {
      ok: true,
      directUrl: res.url,
      adsUrl: res.adsUrl,
      mirror: res.mirror
    };
  }

  async function streamToFile(response, partPath, { md5, job }) {
    const totalHeader = response.headers && response.headers.get ? response.headers.get('content-length') : null;
    const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) || null : null;
    job.totalBytes = totalBytes;

    await fsp.mkdir(path.dirname(partPath), { recursive: true });
    const out = fs.createWriteStream(partPath);
    let receivedBytes = 0;

    const writeChunk = (chunk) =>
      new Promise((resolve, reject) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        receivedBytes += buf.length;
        job.receivedBytes = receivedBytes;
        const percent = totalBytes ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null;
        job.percent = percent;
        emitProgress({
          md5,
          stage: 'downloading',
          receivedBytes,
          totalBytes,
          percent
        });
        if (!out.write(buf)) {
          out.once('drain', resolve);
        } else {
          resolve();
        }
      });

    try {
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length > 0) {
            await writeChunk(value);
          }
        }
      } else if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
        for await (const chunk of response.body) {
          if (chunk && chunk.length > 0) {
            await writeChunk(chunk);
          }
        }
      } else if (typeof response.arrayBuffer === 'function') {
        const arr = await response.arrayBuffer();
        await writeChunk(new Uint8Array(arr));
      } else {
        throw new LibgenError('Response body is not readable.', { code: 'stream_error' });
      }
      await new Promise((resolve, reject) => {
        out.on('error', reject);
        out.end(resolve);
      });
    } catch (err) {
      out.destroy();
      throw err;
    }
  }

  async function downloadBook(book = {}) {
    if (!book || typeof book !== 'object') {
      throw new LibgenError('A book object is required for download.', { code: 'invalid' });
    }
    const md5 = String(book.md5 || '').trim().toLowerCase();
    const key = md5 || String(book.id || '').trim();
    if (!key) {
      throw new LibgenError('Book md5 or id is required.', { code: 'invalid' });
    }

    if (downloads.has(key)) {
      return downloads.get(key).promise;
    }
    if (downloads.size >= MAX_CONCURRENT_DOWNLOADS) {
      throw new LibgenError(`Maximum of ${MAX_CONCURRENT_DOWNLOADS} concurrent downloads reached.`, { code: 'busy' });
    }

    const controller = new AbortController();
    const job = {
      md5: key,
      title: String(book.title || `LibGen ${key}`),
      stage: 'resolving',
      receivedBytes: 0,
      totalBytes: null,
      percent: null,
      controller,
      partPath: null,
      promise: null
    };

    const run = (async () => {
      let timeoutTimer = null;
      try {
        emitProgress({
          md5: key,
          stage: 'resolving',
          receivedBytes: 0,
          totalBytes: null,
          percent: null
        });

        const resolved = await client.resolveDirectUrl({
          md5,
          mirrors: book.mirrors,
          mirror: book.mirror || currentSettings.preferredMirror,
          signal: controller.signal
        });

        const ext = safeExt(book.extension || 'pdf');
        const stem = safeStem(book.title, key);
        const dir = libraryDir();
        const partPath = path.join(dir, `${stem}.${ext}.part`);
        const finalPath = path.join(dir, `${stem}.${ext}`);
        job.partPath = partPath;
        job.stage = 'downloading';

        timeoutTimer = setTimeout(() => {
          controller.abort(new LibgenError('Download timed out.', { code: 'timeout' }));
        }, DOWNLOAD_TIMEOUT_MS);

        const res = await fetchImpl(resolved.url, {
          method: 'GET',
          headers: {
            'User-Agent': USER_AGENT,
            Referer: resolved.adsUrl || resolved.mirror || DEFAULT_MIRRORS[0]
          },
          signal: controller.signal
        });

        if (!res.ok) {
          throw new LibgenError(`Download mirror returned HTTP ${res.status}`, {
            code: res.status >= 500 ? 'http_5xx' : 'http_error',
            status: res.status
          });
        }

        await streamToFile(res, partPath, { md5: key, job });
        clearTimeout(timeoutTimer);
        timeoutTimer = null;

        job.stage = 'validating';
        emitProgress({
          md5: key,
          stage: 'validating',
          receivedBytes: job.receivedBytes,
          totalBytes: job.totalBytes,
          percent: 100
        });

        const check = await validateMagicBytes(partPath, ext);
        if (!check.ok) {
          await fsp.rm(partPath, { force: true }).catch(() => {});
          throw new LibgenError(check.reason, { code: 'invalid_file' });
        }

        await fsp.rm(finalPath, { force: true }).catch(() => {});
        await fsp.rename(partPath, finalPath);
        job.partPath = null;

        let bookId = null;
        if (store && typeof store.addBook === 'function') {
          const title = String(book.title || stem).trim();
          const author = book.author ? String(book.author).trim() : null;
          const pageCount = parsePageCount(book.pages);
          bookId = store.addBook({
            title,
            author,
            path: finalPath,
            sizeBytes: check.sizeBytes,
            format: ext,
            pageCount
          });
          if (typeof store.updateBook === 'function' && bookId != null) {
            store.updateBook(bookId, {
              origin: 'local',
              source: 'local',
              storageStatus: 'available',
              publisher: book.publisher ? String(book.publisher).trim() : null,
              publishedAt: book.year ? String(book.year).trim() : null
            });
          }
          if (thumbnails && typeof thumbnails.request === 'function' && bookId != null) {
            Promise.resolve().then(() => thumbnails.request(bookId)).catch(() => {});
          }
        }

        job.stage = 'done';
        emitProgress({
          md5: key,
          stage: 'done',
          receivedBytes: check.sizeBytes,
          totalBytes: check.sizeBytes,
          percent: 100,
          bookId
        });
        emitChange({ md5: key, bookId, action: 'imported' });

        return {
          ok: true,
          downloaded: true,
          md5: key,
          bookId,
          path: finalPath,
          sizeBytes: check.sizeBytes,
          format: ext,
          title: String(book.title || stem)
        };
      } catch (err) {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (job.partPath) {
          await fsp.rm(job.partPath, { force: true }).catch(() => {});
        }
        const isAbort =
          controller.signal.aborted ||
          (err && (err.name === 'AbortError' || err.code === 'cancelled'));
        const wrapped = isAbort
          ? new LibgenError('Download cancelled.', { code: 'cancelled', cause: err })
          : err instanceof LibgenError
            ? err
            : new LibgenError(err && err.message ? err.message : 'Download failed.', { code: 'error', cause: err });

        job.stage = isAbort ? 'cancelled' : 'failed';
        emitProgress({
          md5: key,
          stage: job.stage,
          receivedBytes: job.receivedBytes,
          totalBytes: job.totalBytes,
          percent: job.percent,
          error: wrapped.message,
          code: wrapped.code
        });
        throw wrapped;
      } finally {
        downloads.delete(key);
      }
    })();

    job.promise = run;
    downloads.set(key, job);
    return run;
  }

  async function cancelDownload(md5) {
    const key = String(md5 || '').trim().toLowerCase();
    const job = downloads.get(key);
    if (!job) {
      return { ok: false, error: 'No active download for that book.', code: 'not_found' };
    }
    job.controller.abort(new LibgenError('Download cancelled.', { code: 'cancelled' }));
    return { ok: true, cancelled: true, md5: key };
  }

  function downloadStatus() {
    return {
      ok: true,
      active: Array.from(downloads.values()).map((d) => ({
        md5: d.md5,
        title: d.title,
        stage: d.stage,
        receivedBytes: d.receivedBytes,
        totalBytes: d.totalBytes,
        percent: d.percent
      }))
    };
  }

  return {
    status,
    settings,
    updateSettings,
    libraryDir,
    probeMirrors,
    search,
    detail,
    downloadBook,
    cancelDownload,
    downloadStatus,
    client
  };
}

module.exports = {
  createLibgenService,
  validateMagicBytes,
  safeStem,
  safeExt
};
