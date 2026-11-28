// Extract REAL library rows from every PDF inside registered folders.
//
// This is the pure composition-free engine behind `folders:extractAll`. It owns
// enumeration, dedupe, budget accounting, categorization calls and the report,
// but it never imports Electron, never reaches into IPC and never touches a
// source file. All side-effecting importers and the cloud resolver are injected
// by the caller, which makes the whole thing unit-testable with temp dirs and
// stubs. Time is measured only through the injected `now`.

const fs = require('node:fs');
const path = require('node:path');

const FOLDER_EXTRACT_LIMITS = Object.freeze({
  maxDepth: 24,
  maxFoldersPerLevel: 1000,
  maxFilesPerFolder: 10000,
  maxBooks: 50000,
  // A Drive folder tree is fetched one listing at a time over the network;
  // the budget bounds discovery only — collected tasks are always processed.
  budgetMs: 3600000
});

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

// Bytewise comparison, not localeCompare: output must not depend on the ICU
// locale of whichever process happens to run this.
function cmpNames(a, b) {
  const x = String(a == null ? '' : a);
  const y = String(b == null ? '' : b);
  const xl = x.toLowerCase();
  const yl = y.toLowerCase();
  if (xl < yl) return -1;
  if (xl > yl) return 1;
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

function stripExt(name) {
  const s = String(name == null ? '' : name);
  const ext = path.extname(s);
  return ext ? s.slice(0, -ext.length) : s;
}

function canonicalPath(target) {
  let resolved = path.resolve(target);
  try {
    resolved = fs.realpathSync(resolved);
  } catch (err) {
    // A row may point at a file that has since moved; the resolved path is
    // still the best dedupe key we have.
  }
  return CASE_INSENSITIVE ? resolved.toLowerCase() : resolved;
}

function normalizeRemoteUrl(value) {
  if (!value) return '';
  const raw = String(value).trim().toLowerCase();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    // Drive downloads share one path and differ only by the `id` query param.
    const id = u.searchParams.get('id');
    return u.origin + u.pathname + (id ? '?id=' + id : '');
  } catch (err) {
    const match = raw.match(/[?&]id=([^&#]+)/);
    return raw.replace(/[?#].*$/, '') + (match ? '?id=' + match[1] : '');
  }
}

function emptyReport() {
  return {
    folders: [],
    imported: [],
    reused: [],
    failed: [],
    totals: { folders: 0, discovered: 0, imported: 0, reused: 0, failed: 0, categorized: 0, limitsHit: [] },
    truncated: false
  };
}

function messageOf(err, fallback) {
  if (err && err.message) return String(err.message);
  if (err != null && String(err)) return String(err);
  return fallback || 'Unknown error';
}

function overBudget(ctx) {
  return ctx.clock() - ctx.started >= ctx.lim.budgetMs;
}

function markTruncated(ctx, entry, reason) {
  ctx.truncated = true;
  ctx.report.truncated = true;
  if (entry) entry.truncated = true;
  if (reason && !ctx.report.totals.limitsHit.includes(reason)) {
    ctx.report.totals.limitsHit.push(reason);
  }
}

// Seed the skip-sets with rows already in the library. Read-only: a missing or
// failing listAll simply means "no prior knowledge" and never aborts extraction.
function seedKnown(ctx) {
  const store = ctx.store;
  if (!store || typeof store.listAll !== 'function') return;
  let rows;
  try {
    rows = store.listAll({}) || [];
  } catch (err) {
    return;
  }
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (!row) continue;
    if (typeof row.path === 'string' && row.path) {
      const key = canonicalPath(row.path);
      ctx.knownPaths.add(key);
      ctx.knownPathRows.set(key, row);
    }
    const provider = row.remote_provider || row.provider;
    if (provider && row.remote_id) {
      const key = String(provider) + ':' + String(row.remote_id);
      ctx.knownCloud.add(key);
      ctx.knownCloudRows.set(key, row);
    }
    if (row.remote_url || row.remoteUrl) {
      const key = normalizeRemoteUrl(row.remote_url || row.remoteUrl);
      if (key) {
        ctx.knownCloud.add(key);
        ctx.knownCloudRows.set(key, row);
      }
    }
  }
}

function newFolderEntry(folder) {
  return {
    id: folder && folder.id != null ? folder.id : null,
    name: folder && folder.name != null ? String(folder.name) : '',
    kind: folder && folder.provider ? 'cloud' : 'local',
    discovered: 0,
    imported: 0,
    reused: 0,
    failed: 0,
    truncated: false,
    categoryId: null
  };
}

function addFailure(ctx, entry, task, message) {
  const row = {
    folderId: entry.id,
    folderName: entry.name,
    name: task && task.name != null ? task.name : null,
    path: task && task.path != null ? task.path : null,
    message: messageOf(message, 'Import failed.')
  };
  ctx.report.failed.push(row);
  entry.failed += 1;
  ctx.report.totals.failed += 1;
}

function recordBook(ctx, entry, task, book, reused, folderRowId = entry.id) {
  if (reused) {
    ctx.report.reused.push(book);
    entry.reused += 1;
    ctx.report.totals.reused += 1;
  } else {
    ctx.report.imported.push(book);
    entry.imported += 1;
    ctx.report.totals.imported += 1;
  }
  const owned = ctx.booksByFolder.get(entry);
  if (owned) owned.push(book);
  if (book && book.id != null && folderRowId != null && ctx.store && typeof ctx.store.setBookFolders === 'function') {
    try {
      ctx.store.setBookFolders(book.id, folderRowId);
    } catch (err) {
      /* A membership write must not undo a successful import. */
    }
  }
}

function takeBookSlot(ctx, entry) {
  // `discovered` counts candidates before dedupe; `maxBooks` caps unique work.
  entry.discovered += 1;
  ctx.report.totals.discovered += 1;
  if (ctx.tasks.length >= ctx.lim.maxBooks) {
    // Stop collecting, but keep processing the tasks already collected. Using
    // `ctx.halt` here would abort processTasks and drop those valid imports.
    markTruncated(ctx, entry, 'maxBooks');
    ctx.collectHalt = true;
    return false;
  }
  return true;
}

// Recursively enumerate local PDFs. Directory realpaths are the visited key,
// so symlink aliases are deduped and symlink loops cannot recurse forever.
function collectLocal(ctx, entry, folder, dir, relBase, depth, visited, folderCounts) {
  if (ctx.halt || ctx.collectHalt || overBudget(ctx)) {
    markTruncated(ctx, entry, overBudget(ctx) ? 'budgetMs' : '');
    return;
  }
  let real;
  try {
    real = fs.realpathSync(dir);
  } catch (err) {
    return; // unreadable root: no invented entries
  }
  if (visited.has(real)) return;
  visited.add(real);

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return; // unreadable directory: skip silently
  }
  entries.sort((a, b) => cmpNames(a.name, b.name));

  let filesHere = 0;
  for (const item of entries) {
    if (ctx.halt || ctx.collectHalt) return;
    if (overBudget(ctx)) {
      markTruncated(ctx, entry, 'budgetMs');
      return;
    }
    const name = item.name;
    if (!name || name.startsWith('.')) continue;
    const full = path.join(dir, name);

    let st = null;
    let isDir = false;
    let isFile = false;
    if (item.isDirectory()) {
      isDir = true;
    } else if (item.isFile()) {
      isFile = true;
    } else if (item.isSymbolicLink()) {
      try {
        st = fs.statSync(full); // follow the link
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch (err) {
        continue;
      }
    }
    if (!isDir && !isFile) continue;

    if (isDir) {
      const used = folderCounts.get(depth) || 0;
      if (used >= ctx.lim.maxFoldersPerLevel) {
        markTruncated(ctx, entry, 'maxFoldersPerLevel');
        continue;
      }
      folderCounts.set(depth, used + 1);
      if (depth >= ctx.lim.maxDepth) {
        markTruncated(ctx, entry, 'maxDepth');
        continue;
      }
      collectLocal(ctx, entry, folder, full, relBase, depth + 1, visited, folderCounts);
      continue;
    }

    if (path.extname(name).toLowerCase() !== '.pdf') continue;
    if (!takeBookSlot(ctx, entry)) return;
    if (filesHere >= ctx.lim.maxFilesPerFolder) {
      markTruncated(ctx, entry, 'maxFilesPerFolder');
      continue;
    }
    filesHere += 1;

    const abs = path.resolve(full);
    const key = canonicalPath(abs);
    if (ctx.knownPaths.has(key)) {
      // Already in the library: report the existing row as reused so it still
      // gets filed under the folder's category on this run.
      const row = ctx.knownPathRows.get(key);
      if (row) recordBook(ctx, entry, null, row, true);
      continue;
    }
    if (!st) {
      try {
        st = fs.statSync(full);
      } catch (err) {
        continue;
      }
    }
    ctx.knownPaths.add(key);
    ctx.tasks.push({
      kind: 'local',
      folderId: entry.id,
      folderRowId: folder.id,
      folderName: entry.name,
      name,
      path: abs,
      abs,
      titleHint: stripExt(name),
      entry
    });
  }
}

function providerOf(folder, sub) {
  return folder.provider || (sub && sub.provider) || 'gdrive';
}

// Recursively enumerate cloud files. Only `resolve(folder)` is injected, so a
// child folder is passed back as a folder-shaped object carrying its remote id.
async function collectCloud(ctx, entry, folder, folderRowId, listing, depth, visited, folderCounts) {
  if (!listing || listing.state !== 'ok') return; // failed listing contributes nothing
  if (ctx.halt || ctx.collectHalt || overBudget(ctx)) {
    markTruncated(ctx, entry, overBudget(ctx) ? 'budgetMs' : '');
    return;
  }

  const files = Array.isArray(listing.files) ? listing.files.slice() : [];
  files.sort((a, b) => cmpNames(a && a.name, b && b.name));
  let filesHere = 0;
  for (const file of files) {
    if (ctx.halt || ctx.collectHalt) return;
    if (overBudget(ctx)) {
      markTruncated(ctx, entry, 'budgetMs');
      return;
    }
    if (!file || file.readable !== true) continue;
    const name = file.name == null ? '' : String(file.name);
    if (!takeBookSlot(ctx, entry)) return;
    if (filesHere >= ctx.lim.maxFilesPerFolder) {
      markTruncated(ctx, entry, 'maxFilesPerFolder');
      continue;
    }
    filesHere += 1;
    if (file.remoteId == null) continue;

    const remoteId = String(file.remoteId);
    const provider = providerOf(folder, file);
    const cloudKey = provider + ':' + remoteId;
    const url = file.url == null ? null : String(file.url);
    const urlKey = normalizeRemoteUrl(url);
    if (ctx.knownCloud.has(cloudKey) || (urlKey && ctx.knownCloud.has(urlKey))) {
      const row = ctx.knownCloudRows.get(cloudKey) || (urlKey && ctx.knownCloudRows.get(urlKey));
      if (row) recordBook(ctx, entry, null, row, true, folderRowId);
      continue;
    }

    ctx.knownCloud.add(cloudKey);
    if (urlKey) ctx.knownCloud.add(urlKey);
    ctx.tasks.push({
      kind: 'cloud',
      folderId: entry.id,
      folderRowId,
      folderName: entry.name,
      name,
      path: url,
      url,
      provider,
      remoteId,
      titleHint: name || stripExt(remoteId),
      entry
    });
  }

  const subs = Array.isArray(listing.folders) ? listing.folders.slice() : [];
  subs.sort((a, b) => cmpNames(a && a.name, b && b.name));
  for (const sub of subs) {
    if (ctx.halt || ctx.collectHalt) return;
    if (overBudget(ctx)) {
      markTruncated(ctx, entry, 'budgetMs');
      return;
    }
    if (!sub || sub.remoteId == null) continue;
    const childId = String(sub.remoteId);
    const used = folderCounts.get(depth) || 0;
    if (used >= ctx.lim.maxFoldersPerLevel) {
      markTruncated(ctx, entry, 'maxFoldersPerLevel');
      continue;
    }
    folderCounts.set(depth, used + 1);
    if (visited.has(childId)) continue; // cycle, not a cap
    if (depth >= ctx.lim.maxDepth) {
      markTruncated(ctx, entry, 'maxDepth');
      continue;
    }
    visited.add(childId);

    const child = {
      ...folder,
      id: folder.id != null ? String(folder.id) + ':' + childId : childId,
      name: sub.name != null ? String(sub.name) : '',
      provider: providerOf(folder, sub),
      remote_id: childId,
      remoteId: childId,
      path: null
    };
    let childFolderRowId = folderRowId;
    if (ctx.store && typeof ctx.store.findOrCreateLinkedFolder === 'function') {
      try {
        const childRow = ctx.store.findOrCreateLinkedFolder({
          name: child.name,
          kind: 'cloud',
          provider: child.provider,
          remote_id: child.remote_id,
          parent_id: folderRowId
        });
        if (childRow && childRow.id != null) childFolderRowId = childRow.id;
      } catch (err) {
        /* A failed tree link must not hide readable books below the child. */
      }
    }
    let childListing;
    try {
      childListing = await ctx.resolve(child);
    } catch (err) {
      continue; // an unreadable subfolder contributes nothing
    }
    if (childListing && childListing.refresh) {
      try {
        const fresh = await childListing.refresh;
        if (fresh && fresh.state === 'ok') childListing = fresh;
      } catch (err) {
        /* a failed refresh leaves the cached listing in place */
      }
    }
    if (overBudget(ctx)) {
      markTruncated(ctx, entry, 'budgetMs');
      return;
    }
    await collectCloud(ctx, entry, child, childFolderRowId, childListing, depth + 1, visited, folderCounts);
  }
}

// Resolve (or create) one root-level category per named folder, once per run.
function resolveCategory(ctx, entry) {
  if (!ctx.categorizeByFolder) return null;
  const name = String(entry.name || '').trim();
  if (!name) return null;
  const store = ctx.store;
  if (!store || typeof store.getCategoryByNameAndParent !== 'function' || typeof store.addCategory !== 'function') return null;

  const key = name.toLowerCase();
  if (ctx.categoryByName.has(key)) return ctx.categoryByName.get(key);

  let cat = null;
  try {
    cat = store.getCategoryByNameAndParent(name, null);
  } catch (err) {
    cat = null;
  }
  if (!cat) {
    try {
      cat = store.addCategory({ name, source: 'user' });
    } catch (err) {
      cat = null;
    }
  }
  const id = cat && cat.id != null ? cat.id : null;
  ctx.categoryByName.set(key, id);
  return id;
}

// Additive only: never replaces or removes an existing category link.
function categorizeAll(ctx) {
  if (!ctx.categorizeByFolder) return;
  const store = ctx.store;
  if (!store || typeof store.addBookToCategory !== 'function') return;
  for (const [entry, books] of ctx.booksByFolder) {
    const categoryId = entry.categoryId;
    if (categoryId == null) continue;
    for (const book of books) {
      if (!book || book.id == null) continue;
      try {
        // `false` from the real store means "already linked", not a failure.
        store.addBookToCategory(book.id, categoryId);
        ctx.report.totals.categorized += 1;
      } catch (err) {
        /* a failed link must not undo a successful import */
      }
    }
  }
}

async function processTasks(ctx) {
  for (const task of ctx.tasks) {
    // Every task collected during enumeration is processed, even when the
    // discovery budget ran out. Aborting here silently drops books the person
    // asked to extract after the expensive network walk has already finished.
    const entry = task.entry;
    if (task.kind === 'local') {
      if (typeof ctx.importLocal !== 'function') {
        addFailure(ctx, entry, task, 'No local import function was provided.');
        continue;
      }
      let result;
      try {
        result = await ctx.importLocal(task.abs);
      } catch (err) {
        addFailure(ctx, entry, task, err);
        continue;
      }
      const book = result && result.book ? result.book : null;
      if (!book) {
        addFailure(ctx, entry, task, (result && result.reason) || 'That PDF could not be imported.');
        continue;
      }
      recordBook(ctx, entry, task, book, !!(result && result.reused), task.folderRowId);
    } else {
      if (typeof ctx.importRemote !== 'function') {
        addFailure(ctx, entry, task, 'No remote import function was provided.');
        continue;
      }
      let book;
      try {
        book = await ctx.importRemote({
          url: task.url,
          provider: task.provider,
          remoteId: task.remoteId,
          titleHint: task.titleHint
        });
      } catch (err) {
        addFailure(ctx, entry, task, err);
        continue;
      }
      if (!book) {
        addFailure(ctx, entry, task, 'That cloud file could not be imported.');
        continue;
      }
      recordBook(ctx, entry, task, book, false, task.folderRowId);
    }
  }
}

/**
 * Extract every PDF in every registered root folder into real library rows.
 *
 * @param {object}  opts
 * @param {object}  [opts.store]                 store exposing listRootFolders/listAll and the additive category methods
 * @param {Function}[opts.importLocal]           (absPath) => Promise<{book, reason, reused}>
 * @param {Function}[opts.importRemote]          ({url, provider, remoteId, titleHint}) => Promise<book>
 * @param {Function}[opts.resolve]               (folder) => Promise<listing> for cloud folders
 * @param {object}  [opts.limits]                per-run overrides of FOLDER_EXTRACT_LIMITS
 * @param {boolean} [opts.categorizeByFolder=true]
 * @param {Function}[opts.now=Date.now]          injected clock, so budgets stay deterministic
 * @returns {Promise<{folders:Array, imported:Array, reused:Array, failed:Array,
 *                   totals:object, truncated:boolean}>} always the full report shape
 */
async function extractFolderBooks({
  store = null,
  importLocal = null,
  importRemote = null,
  resolve = null,
  limits = {},
  categorizeByFolder = true,
  now = Date.now
} = {}) {
  const lim = { ...FOLDER_EXTRACT_LIMITS };
  if (limits && typeof limits === 'object') {
    for (const [key, value] of Object.entries(limits)) {
      if (value !== undefined && value !== null) lim[key] = value;
    }
  }
  const clock = typeof now === 'function' ? now : Date.now;
  const safeClock = () => {
    const value = clock();
    return typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
  };

  const ctx = {
    report: emptyReport(),
    store,
    importLocal,
    importRemote,
    resolve,
    lim,
    categorizeByFolder: categorizeByFolder !== false,
    clock: safeClock,
    started: safeClock(),
    tasks: [],
    booksByFolder: new Map(),
    categoryByName: new Map(),
    knownPaths: new Set(),
    knownPathRows: new Map(),
    knownCloud: new Set(),
    knownCloudRows: new Map(),
    truncated: false,
    halt: false,
    collectHalt: false
  };

  let roots;
  try {
    roots = store && typeof store.listRootFolders === 'function' ? (store.listRootFolders() || []) : [];
  } catch (err) {
    roots = [];
  }
  if (!Array.isArray(roots)) roots = [];
  roots = roots.filter(Boolean).slice().sort((a, b) => cmpNames(a.name, b.name) || cmpNames(a.id, b.id));

  const entries = roots.map(newFolderEntry);
  ctx.report.folders = entries;
  ctx.report.totals.folders = entries.length;
  for (const entry of entries) ctx.booksByFolder.set(entry, []);

  seedKnown(ctx);

  for (let index = 0; index < roots.length; index += 1) {
    if (ctx.halt || ctx.collectHalt) break;
    const folder = roots[index];
    const entry = entries[index];
    if (overBudget(ctx)) {
      markTruncated(ctx, entry, 'budgetMs');
      break;
    }
    entry.categoryId = resolveCategory(ctx, entry);

    const visited = new Set();
    const folderCounts = new Map();

    if (folder.provider) {
      if (!folder.remote_id) {
        addFailure(ctx, entry, null, 'This cloud folder has no provider id.');
        continue;
      }
      if (typeof ctx.resolve !== 'function') {
        addFailure(ctx, entry, null, 'No cloud resolver was provided.');
        continue;
      }
      visited.add(String(folder.remote_id));
      let listing;
      try {
        listing = await ctx.resolve(folder);
      } catch (err) {
        addFailure(ctx, entry, null, err);
        continue;
      }
      if (listing && listing.refresh) {
        try {
          const fresh = await listing.refresh;
          if (fresh && fresh.state === 'ok') listing = fresh;
        } catch (err) {
          /* keep the cached listing */
        }
      }
      if (overBudget(ctx)) {
        markTruncated(ctx, entry, 'budgetMs');
        break;
      }
      await collectCloud(ctx, entry, folder, folder.id, listing, 0, visited, folderCounts);
    } else if (typeof folder.path === 'string' && folder.path) {
      const base = path.resolve(folder.path);
      collectLocal(ctx, entry, folder, base, base, 0, visited, folderCounts);
    } else {
      addFailure(ctx, entry, null, 'This folder has no readable location.');
    }
  }

  await processTasks(ctx);
  categorizeAll(ctx);

  ctx.report.imported.sort((a, b) => cmpNames(a && a.title, b && b.title) || cmpNames(a && a.id, b && b.id));
  ctx.report.reused.sort((a, b) => cmpNames(a && a.title, b && b.title) || cmpNames(a && a.id, b && b.id));
  ctx.report.failed.sort((a, b) =>
    cmpNames(a.folderName, b.folderName) || cmpNames(a.name, b.name) ||
    cmpNames(a.path, b.path) || cmpNames(a.message, b.message));
  ctx.report.folders.sort((a, b) => cmpNames(a.name, b.name) || cmpNames(a.id, b.id));
  ctx.report.truncated = ctx.truncated;
  return ctx.report;
}

module.exports = { extractFolderBooks, FOLDER_EXTRACT_LIMITS };
