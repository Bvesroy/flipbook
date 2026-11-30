const fs = require('fs');
const path = require('path');

const DEBOUNCE_MS = 600;

function decodeBookmark(bookmark) {
  if (!bookmark) return null;
  if (Buffer.isBuffer(bookmark)) return bookmark;
  try {
    return Buffer.from(String(bookmark), 'base64');
  } catch (_) {
    return null;
  }
}

function beginAccess(collection) {
  const raw = decodeBookmark(collection && collection.bookmark);
  if (!raw) return { started: false, stop() {} };
  try {
    const { app } = require('electron');
    if (app && typeof app.startAccessingSecurityScopedResource === 'function') {
      const started = app.startAccessingSecurityScopedResource(raw);
      return {
        started: Boolean(started),
        stop() {
          if (!started) return;
          try {
            app.stopAccessingSecurityScopedResource(raw);
          } catch (_) {
            /* already released */
          }
        }
      };
    }
  } catch (_) {
    /* not running under Electron */
  }
  return { started: false, stop() {} };
}

function defaultWalkBooks(dir, { recursive = true, all = true } = {}) {
  try {
    const { walkBooks } = require('./book-formats');
    if (typeof walkBooks === 'function') {
      return walkBooks(dir, { recursive, all });
    }
  } catch (_) {
    /* fallback below */
  }
  const results = [];
  if (typeof dir !== 'string' || !dir) return results;
  function visit(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) visit(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.pdf' || ext === '.epub') {
          results.push(fullPath);
        }
      }
    }
  }
  visit(dir);
  return results;
}

/**
 * Creates a resilient folder watcher that syncs and watches local collection
 * directories for new book files.
 */
function createFolderWatcher({
  store,
  walkBooks = defaultWalkBooks,
  importOne,
  onBooksAdded,
  onError
} = {}) {
  const watchers = new Map();
  const activeSyncs = new Map();
  const pendingResyncs = new Set();

  function reportError(err, context) {
    if (typeof onError === 'function') {
      try {
        onError(err, context);
      } catch (_) {
        /* ignore errors thrown by error handler */
      }
    }
  }

  async function runSync(collection) {
    if (!collection || !collection.path) return [];
    const access = beginAccess(collection);
    const addedBooks = [];

    try {
      if (!fs.existsSync(collection.path)) {
        return addedBooks;
      }

      const files = walkBooks(collection.path, { recursive: true, all: true }) || [];
      for (const filePath of files) {
        try {
          let book = null;
          let reused = false;

          if (store && typeof store.getBookByPath === 'function') {
            const existing = await store.getBookByPath(filePath);
            if (existing && existing.id != null) {
              book = existing;
              reused = true;
            }
          }

          if (!book && typeof importOne === 'function') {
            const result = await importOne(filePath);
            if (result && result.book && result.book.id != null) {
              book = result.book;
              reused = Boolean(result.reused);
            } else if (result && result.id != null) {
              book = result;
            } else if (result && result.reason) {
              reportError(new Error(result.reason), { collection, filePath });
            }
          }

          if (book && book.id != null) {
            let linkedNew = false;
            if (store && typeof store.addBookToFolder === 'function' && collection.id != null) {
              const linkResult = await store.addBookToFolder(book.id, collection.id);
              if (linkResult && typeof linkResult === 'object' && typeof linkResult.changes === 'number') {
                linkedNew = linkResult.changes > 0;
              } else if (linkResult === true) {
                linkedNew = true;
              }
            }
            if (!reused || linkedNew) {
              addedBooks.push(book);
            }
          }
        } catch (err) {
          reportError(err, { collection, filePath });
        }
      }

      if (addedBooks.length > 0 && typeof onBooksAdded === 'function') {
        try {
          await onBooksAdded({ collection, books: addedBooks });
        } catch (err) {
          reportError(err, { collection });
        }
      }

      return addedBooks;
    } catch (err) {
      reportError(err, { collection });
      return addedBooks;
    } finally {
      access.stop();
    }
  }

  async function syncCollection(collection) {
    if (!collection || !collection.path) return [];
    const key = collection.id != null ? String(collection.id) : collection.path;

    if (activeSyncs.has(key)) {
      pendingResyncs.add(key);
      return activeSyncs.get(key);
    }

    const syncPromise = (async () => {
      let lastAdded = [];
      try {
        lastAdded = await runSync(collection);
        while (pendingResyncs.has(key)) {
          pendingResyncs.delete(key);
          const more = await runSync(collection);
          if (more.length > 0) {
            lastAdded = lastAdded.concat(more);
          }
        }
      } finally {
        activeSyncs.delete(key);
        pendingResyncs.delete(key);
      }
      return lastAdded;
    })();

    activeSyncs.set(key, syncPromise);
    return syncPromise;
  }

  function scheduleSync(collection) {
    const entry = watchers.get(collection.id);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
    }
    entry.timer = setTimeout(() => {
      entry.timer = null;
      syncCollection(collection).catch((err) => {
        reportError(err, { collection });
      });
    }, DEBOUNCE_MS);
  }

  function startFsWatcher(collection) {
    const onFsEvent = () => {
      scheduleSync(collection);
    };
    try {
      return fs.watch(collection.path, { recursive: true }, onFsEvent);
    } catch (err) {
      if (
        err &&
        (err.code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' ||
          err.code === 'ENOSYS' ||
          err.code === 'EINVAL')
      ) {
        return fs.watch(collection.path, onFsEvent);
      }
      throw err;
    }
  }

  function unwatchCollection(collectionId) {
    const entry = watchers.get(collectionId);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.watcher) {
      try {
        entry.watcher.close();
      } catch (_) {
        /* already closed */
      }
      entry.watcher = null;
    }
    if (entry.access) {
      try {
        entry.access.stop();
      } catch (_) {
        /* already stopped */
      }
      entry.access = null;
    }
    watchers.delete(collectionId);
  }

  async function watchCollection(collection) {
    if (!collection || collection.id == null || !collection.path) return;
    unwatchCollection(collection.id);

    const access = beginAccess(collection);
    let watcher = null;
    try {
      if (!fs.existsSync(collection.path)) {
        access.stop();
        return;
      }
      watcher = startFsWatcher(collection);
      watcher.on('error', (err) => {
        reportError(err, { collection });
      });
      watchers.set(collection.id, {
        collection,
        watcher,
        timer: null,
        access
      });
    } catch (err) {
      if (watcher) {
        try {
          watcher.close();
        } catch (_) {
          /* ignore */
        }
      }
      access.stop();
      reportError(err, { collection });
      return;
    }

    await syncCollection(collection);
  }

  async function startAll() {
    if (!store || typeof store.listWatchedCollections !== 'function') return;
    const collections = await store.listWatchedCollections();
    if (!Array.isArray(collections)) return;
    for (const collection of collections) {
      await watchCollection(collection);
    }
  }

  function stopAll() {
    for (const collectionId of Array.from(watchers.keys())) {
      unwatchCollection(collectionId);
    }
  }

  return {
    syncCollection,
    watchCollection,
    unwatchCollection,
    startAll,
    stopAll
  };
}

module.exports = { createFolderWatcher };
