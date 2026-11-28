/**
 * main/agent/fs-service.js
 *
 * A filesystem view, not filesystem access.
 *
 * An agent needs to see what is in the books directory, hash a file to check
 * whether it is already in the library, and hand a PDF over for import. It does
 * not need `rm -rf ~`. So this service exposes a closed set of verbs over a
 * closed set of directories:
 *
 *   list / stat / readText / hash            read-only
 *   mkdir / move / rename / import / export  inside allowed roots only
 *
 * Deletion is deliberately absent. A file leaves Flipbook through a library
 * operation that records an inverse, never through a filesystem call.
 *
 * Every path goes through `permissions.resolvePath`, which realpaths the target
 * and proves it sits inside an allowed root — so `..`, a symlink out of the
 * books directory, and an absolute path to /etc all fail the same way.
 */

'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { McpError, CODES, invalid, notFound } = require('../mcp/errors');

const HASH_TABLE = 'agent_file_hashes';
const SCHEMA = `
CREATE TABLE IF NOT EXISTS ${HASH_TABLE} (
  path TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_hashes_sha ON ${HASH_TABLE}(sha256);
`;

const TEXT_EXTENSIONS = /\.(txt|md|markdown|json|jsonl|csv|tsv|html?|xml|ya?ml|toml|ini|log|srt|vtt|tex|bib|js|ts|css|py|rb|go|rs|java|c|h|cpp|swift|sh|sql)$/i;
const BOOK_EXTENSIONS = /\.(pdf|epub|djvu|cbz|cbr|mobi|azw3?|fb2|txt)$/i;

/**
 * @param {object} options
 * @param {object} options.services     needs store, booksDir, userData
 * @param {object} options.permissions  path policy
 */
function createFilesystemService({ services, permissions, log = () => {}, events = null, indexer = null, maxTextBytes = 262144 } = {}) {
  const store = services.store;
  const db = (() => {
    try {
      return store.getDb();
    } catch (_) {
      return null;
    }
  })();

  let tableReady = false;
  function ensureTable() {
    if (tableReady || !db) return tableReady;
    try {
      db.exec(SCHEMA);
      tableReady = true;
    } catch (err) {
      tableReady = false;
      log(`[agent] hash cache unavailable: ${err.message}`);
    }
    return tableReady;
  }
  ensureTable();

  function roots() {
    return permissions.roots();
  }

  /** Resolve a caller path against the allowed roots. */
  function resolve(input, { mustExist = true } = {}) {
    return permissions.resolvePath(input, { mustExist });
  }

  function describe(file, stat) {
    const ext = path.extname(file).toLowerCase();
    return {
      path: file,
      name: path.basename(file),
      directory: path.dirname(file),
      type: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other',
      bytes: stat.isFile() ? stat.size : null,
      modifiedAt: new Date(stat.mtimeMs).toISOString(),
      createdAt: new Date(stat.birthtimeMs || stat.ctimeMs).toISOString(),
      extension: ext || null,
      readableText: stat.isFile() && TEXT_EXTENSIONS.test(ext),
      importable: stat.isFile() && BOOK_EXTENSIONS.test(ext)
    };
  }

  function stat(input) {
    const file = resolve(input, { mustExist: true });
    return describe(file, fs.statSync(file));
  }

  /** List one directory. Never recurses deeper than the caller asked for. */
  function list(input, { depth = 1, limit = 500, includeHidden = false } = {}) {
    const dir = resolve(input, { mustExist: true });
    const directoryStat = fs.statSync(dir);
    if (!directoryStat.isDirectory()) throw invalid(`${dir} is a file, not a directory.`, { path: dir });

    const out = [];
    const walk = (current, level) => {
      if (out.length >= limit) return;
      let entries = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch (err) {
        out.push({ path: current, error: err.message });
        return;
      }
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (out.length >= limit) return;
        if (!includeHidden && entry.name.startsWith('.')) continue;
        const full = path.join(current, entry.name);
        let entryStat;
        try {
          entryStat = fs.lstatSync(full);
        } catch (_) {
          continue;
        }
        // A symlink is reported as a link and is *not* followed: following one
        // is how a directory listing becomes an escape.
        if (entryStat.isSymbolicLink()) {
          let targetOk = false;
          try {
            const real = fs.realpathSync(full);
            targetOk = roots().some((root) => real === root || real.startsWith(root + path.sep));
          } catch (_) {}
          out.push({ path: full, name: entry.name, type: 'symlink', resolvesInsideRoots: targetOk });
          continue;
        }
        out.push(describe(full, entryStat));
        if (entryStat.isDirectory() && level < depth) walk(full, level + 1);
      }
    };
    walk(dir, 1);

    return {
      directory: dir,
      depth,
      count: out.length,
      truncated: out.length >= limit,
      entries: out,
      roots: roots()
    };
  }

  /** SHA-256 of a file, cached on (path, size, mtime). */
  async function hash(input) {
    const file = resolve(input, { mustExist: true });
    const stat1 = fs.statSync(file);
    if (!stat1.isFile()) throw invalid('Only a file can be hashed.', { path: file });

    if (ensureTable()) {
      try {
        const row = db.prepare(`SELECT * FROM ${HASH_TABLE} WHERE path = ?`).get(file);
        if (row && Number(row.bytes) === stat1.size && Number(row.mtime_ms) === Math.floor(stat1.mtimeMs)) {
          return { path: file, sha256: row.sha256, bytes: Number(row.bytes), cached: true, computedAt: row.computed_at };
        }
      } catch (_) {}
    }

    const sha256 = await new Promise((resolveHash, reject) => {
      const digest = crypto.createHash('sha256');
      const stream = fs.createReadStream(file);
      stream.on('data', (chunk) => digest.update(chunk));
      stream.on('error', reject);
      stream.on('end', () => resolveHash(digest.digest('hex')));
    });

    if (ensureTable()) {
      try {
        db.prepare(`INSERT OR REPLACE INTO ${HASH_TABLE} (path, bytes, mtime_ms, sha256, computed_at) VALUES (?, ?, ?, ?, ?)`).run(
          file,
          stat1.size,
          Math.floor(stat1.mtimeMs),
          sha256,
          new Date().toISOString()
        );
      } catch (_) {}
    }
    return { path: file, sha256, bytes: stat1.size, cached: false, computedAt: new Date().toISOString() };
  }

  /** Read a text file — and only a text file — inside the roots. */
  function readText(input, { maxBytes = maxTextBytes } = {}) {
    const file = resolve(input, { mustExist: true });
    const stat1 = fs.statSync(file);
    if (!stat1.isFile()) throw invalid(`${file} is not a file.`, { path: file });
    if (!TEXT_EXTENSIONS.test(path.extname(file))) {
      throw invalid('That file is not a text format. Use the PDF tools for documents.', {
        path: file,
        extension: path.extname(file),
        hint: 'extract_pdf_text returns the text of a PDF page.'
      });
    }
    const fd = fs.openSync(file, 'r');
    const length = Math.min(stat1.size, Math.max(1, Number(maxBytes) || maxTextBytes));
    const buffer = Buffer.alloc(length);
    try {
      fs.readSync(fd, buffer, 0, length, 0);
    } finally {
      fs.closeSync(fd);
    }
    return {
      path: file,
      bytes: stat1.size,
      truncated: stat1.size > length,
      text: buffer.toString('utf8')
    };
  }

  /** Create a directory inside an allowed root. */
  function mkdir(input, { recursive = true } = {}) {
    const target = resolve(input, { mustExist: false });
    if (fs.existsSync(target)) {
      const stat1 = fs.statSync(target);
      if (!stat1.isDirectory()) throw new McpError(CODES.CONFLICT, `${target} already exists and is not a directory.`, { details: { path: target } });
      return { path: target, created: false };
    }
    fs.mkdirSync(target, { recursive });
    if (events) events.emit('filesystem.mkdir', { path: target }, { source: 'filesystem' });
    return { path: target, created: true };
  }

  /**
   * Move or rename a file inside the roots.
   *
   * The destination must be inside a root too, so a rename cannot be used to
   * write outside the sandbox, and a file that already exists at the
   * destination is never silently replaced.
   */
  function move(input, destination, { overwrite = false } = {}) {
    const from = resolve(input, { mustExist: true });
    const to = resolve(destination, { mustExist: false });
    if (from === to) return { path: to, moved: false, reason: 'already-there' };
    if (fs.existsSync(to) && !overwrite) {
      throw new McpError(CODES.CONFLICT, `${to} already exists. Pass overwrite: true to replace it.`, { details: { from, to } });
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    if (ensureTable()) {
      try {
        db.prepare(`DELETE FROM ${HASH_TABLE} WHERE path = ?`).run(from);
      } catch (_) {}
    }
    if (events) {
      events.emit('filesystem.moved', { from, to }, { source: 'filesystem' });
      events.emit('file.moved', { from, to }, { source: 'filesystem' });
    }
    return { from, to, moved: true };
  }

  function rename(input, name) {
    if (!name || /[/\\\u0000]/.test(name)) throw invalid('A new name must be a plain file name.', { name });
    const file = resolve(input, { mustExist: true });
    return move(file, path.join(path.dirname(file), name));
  }

  /**
   * Import a file into the library.
   *
   * The file itself is copied by `importPdf` exactly as the Import menu does,
   * so an agent import and a user import produce byte-identical results.
   */
  async function importFile(input, { folderId = null, title = null, author = null } = {}) {
    const source = resolve(input, { mustExist: true });
    const stat1 = fs.statSync(source);
    if (!stat1.isFile()) throw invalid(`${source} is not a file.`);
    if (!BOOK_EXTENSIONS.test(source)) throw invalid('That file type cannot be imported into the library.', { path: source, extension: path.extname(source) });
    if (folderId != null && !store.getFolder(folderId)) throw notFound(`No folder with id ${folderId}.`);

    if (events) events.emit('file.import.started', { path: source, bytes: stat1.size }, { source: 'filesystem' });
    try {
      const { importPdf } = require('../books');
      const book = await importPdf(store, source, services.booksDir);
      if (folderId != null) store.setBookFolders(book.id, folderId);
      if (title || author) {
        store.updateBook(book.id, { ...(title ? { title } : {}), ...(author ? { author } : {}) });
      }
      if (events) events.emit('file.import.completed', { bookId: book.id, path: source, title: book.title }, { source: 'filesystem' });
      // Index immediately, so a search issued right after an import finds the
      // book instead of reporting an empty library.
      let index = null;
      if (indexer) {
        try {
          index = await indexer.indexBook(book.id);
        } catch (err) {
          index = { error: err.message };
          log(`[agent] imported book ${book.id} could not be indexed: ${err.message}`);
        }
      }
      return { imported: true, bookId: book.id, book, source, index };
    } catch (err) {
      if (events) events.emit('file.import.failed', { path: source, error: err.message }, { source: 'filesystem' });
      throw err;
    }
  }

  /**
   * Export one book's file to an allowed export directory.
   *
   * A copy, never a move: the library keeps its file, and the export target must
   * already be inside a root the operator allowed.
   */
  async function exportBook(bookId, destination) {
    const row = store.getBook(Number(bookId));
    if (!row) throw notFound(`No book with id ${bookId}.`, { bookId });
    if (!row.path || !fs.existsSync(row.path)) {
      throw new McpError(CODES.UNREADABLE, 'That book has no local file to export.', {
        details: { bookId: Number(bookId), path: row.path || null },
        hint: 'Download the book for offline reading first.'
      });
    }
    const to = resolve(destination, { mustExist: false });
    if (fs.existsSync(to)) throw new McpError(CODES.CONFLICT, `${to} already exists.`, { details: { destination: to } });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    await fsp.copyFile(row.path, to);
    const info = await hash(to);
    return { bookId: Number(bookId), from: row.path, to, bytes: info.bytes, sha256: info.sha256 };
  }

  /**
   * Group library books (and optionally loose files in the books directory) by
   * content hash. This is how an agent finds the same PDF imported twice.
   */
  async function duplicates({ scope = 'library', limit = 2000 } = {}) {
    const groups = new Map();
    const rows = store.listAll({ limit, offset: 0 }) || [];
    const checked = [];
    for (const row of rows) {
      if (!row.path) continue;
      let real = null;
      try {
        real = fs.realpathSync(row.path);
      } catch (_) {
        checked.push({ bookId: Number(row.id), path: row.path, status: 'missing' });
        continue;
      }
      let digest = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        digest = (await hash(real)).sha256;
      } catch (err) {
        checked.push({ bookId: Number(row.id), path: row.path, status: `unhashable: ${err.message}` });
        continue;
      }
      checked.push({ bookId: Number(row.id), path: real, status: 'hashed' });
      if (!groups.has(digest)) groups.set(digest, []);
      groups.get(digest).push({ bookId: Number(row.id), title: row.title, path: real, bytes: row.size_bytes });
    }

    const duplicatesFound = [...groups.entries()]
      .filter(([, entries]) => entries.length > 1)
      .map(([sha256, entries]) => ({ sha256, count: entries.length, books: entries }));

    const reported = scope === 'library' ? checked.filter((entry) => entry.status !== 'hashed').slice(0, 20) : [];
    return {
      scanned: checked.length,
      groups: duplicatesFound.length,
      duplicateBooks: duplicatesFound.reduce((total, group) => total + group.count - 1, 0),
      duplicates: duplicatesFound.sort((a, b) => b.count - a.count),
      unreachable: reported,
      scope
    };
  }

  /** What the agent is allowed to touch, for discovery. */
  function describeRoots() {
    return roots().map((dir) => ({
      path: dir,
      exists: fs.existsSync(dir),
      writable: (() => {
        try {
          fs.accessSync(dir, fs.constants.W_OK);
          return true;
        } catch (_) {
          return false;
        }
      })()
    }));
  }

  return { roots, resolve, stat, list, hash, readText, mkdir, move, rename, importFile, exportBook, duplicates, describeRoots, HASH_TABLE };
}

module.exports = { createFilesystemService, HASH_TABLE, TEXT_EXTENSIONS, BOOK_EXTENSIONS };
