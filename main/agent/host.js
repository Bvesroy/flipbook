/**
 * main/agent/host.js
 *
 * Where the agent layer gets its services.
 *
 * The Electron app builds its services inside `registerIpc` and hands the
 * result here, so the gateway shares the one SQLite connection the window uses
 * (a second connection would let two writers disagree). Every other entry
 * point — the CLI, a headless MCP server, a test — builds the same services
 * with `createHeadlessHost` and no Electron at all.
 *
 * What is built is deliberately the *core* of Flipbook: the library store,
 * courses, journals and settings. Everything that needs a window, a GPU or an
 * AI provider is optional and resolved lazily, so the gateway still answers
 * with the library alone.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_NAME = 'flipbook';

/**
 * The directory Flipbook keeps its library in.
 *
 * Electron's `app.getPath('userData')` is unavailable when this code runs
 * under `ELECTRON_RUN_AS_NODE` (the CLI), so the platform default is computed
 * here the same way Electron computes it.
 */
function resolveUserData(explicit = null) {
  if (explicit) return path.resolve(explicit);
  if (process.env.FLIPBOOK_USER_DATA) return path.resolve(process.env.FLIPBOOK_USER_DATA);
  if (process.env.FLIPBOOK_AGENT_USER_DATA) return path.resolve(process.env.FLIPBOOK_AGENT_USER_DATA);
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', APP_NAME);
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, APP_NAME);
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, APP_NAME);
}

/** Where the gateway keeps its own state: config, token, jobs, event log. */
function agentDir(userData) {
  return path.join(userData, 'agent');
}

function safeRequire(loader, label, log) {
  try {
    return loader();
  } catch (err) {
    log(`[agent] ${label} unavailable: ${err && err.message}`);
    return null;
  }
}

/**
 * Build the services the agent layer needs without Electron.
 *
 * Only the library store is required. A subsystem that fails to load leaves
 * its tools reporting UNAVAILABLE and every other tool working.
 *
 * @param {object} options
 * @param {string} [options.userData]
 * @param {(msg: string) => void} [options.log]
 * @param {string[]} [options.optional] names of optional services to attempt
 */
function createHeadlessHost({ userData = null, log = () => {}, optional = null } = {}) {
  const dir = resolveUserData(userData);
  fs.mkdirSync(dir, { recursive: true });

  const { createStore } = require('../store');
  const { getBooksDir } = require('../books');

  const booksDir = getBooksDir(dir);
  const store = createStore(path.join(dir, 'flipbook.db'));

  const wanted = optional ? new Set(optional) : null;
  const want = (name) => !wanted || wanted.has(name);

  const services = {
    store,
    booksDir,
    userData: dir,
    mode: 'headless',
    close: () => {
      try {
        store.close();
      } catch (_) {}
    }
  };

  if (want('settings')) {
    services.settings = safeRequire(
      () => require('../settings').createSettings({ store, log }),
      'settings',
      log
    );
  }

  if (want('learn')) {
    services.learn = safeRequire(
      () => require('../learn').createLearnService({ db: store.getDb(), userData: dir, appVersion: '0.1.0' }),
      'courses',
      log
    );
  }

  if (want('journal')) {
    services.journal = safeRequire(
      () => require('../journal').createJournalService({ userData: dir, log }),
      'journals',
      log
    );
  }

  if (want('arxiv')) {
    services.arxiv = safeRequire(
      () => require('../arxiv/service').createArxivService({ store, userData: dir, log }),
      'arxiv',
      log
    );
  }

  if (want('annas')) {
    services.annas = safeRequire(
      () => require('../annas/service').createAnnasService({ store, userData: dir, log }),
      'annas-archive',
      log
    );
  }

  // Text extraction, page classification and the page-text index. This is the
  // same engine the window uses, so a headless run reads a page exactly as the
  // reader does — the difference is that nothing is rendered.
  if (want('text')) {
    services.text = safeRequire(
      () => {
        const { createTextEngine } = require('../text');
        const { resolveReadPath } = require('../storage');
        const engine = createTextEngine({ userDataPath: dir, logger: log });
        services.openTextDocument = async (bookId) => {
          const row = store.getBook(bookId);
          if (!row) {
            const error = new Error(`No book with id ${bookId}.`);
            error.code = 'NOT_FOUND';
            throw error;
          }
          const read = resolveReadPath(row);
          if (!read) {
            const error = new Error('There is no local copy of this book, so its text cannot be read yet.');
            error.code = 'UNREADABLE';
            throw error;
          }
          if (read.via === 'stream') {
            const error = new Error('This book streams from the cloud. Download it before reading its text.');
            error.code = 'UNREADABLE';
            throw error;
          }
          return engine.openBook({ bookId: Number(bookId), filePath: read.path, pageCount: row.page_count, title: row.title });
        };
        return engine;
      },
      'text',
      log
    );
  }

  return services;
}

const ATTACHABLE = ['settings', 'learn', 'journal', 'reading', 'paper', 'arxiv', 'annas', 'finder', 'discovery', 'ai', 'research', 'librarian', 'text', 'graph', 'intelligence', 'knowledge', 'ingest', 'explorer', 'workspace', 'ldr'];

/**
 * Wrap the services `registerIpc` already built so the gateway can attach to a
 * running app without constructing anything twice.
 *
 * @param {object} built  the object registerIpc returns
 * @param {object} options
 */
function attachHost(built, { userData, log = () => {} } = {}) {
  if (!built || !built.store) throw new Error('attachHost needs the services registerIpc returned');
  const dir = userData || built.userData || resolveUserData();
  const services = {
    store: built.store,
    booksDir: built.booksDir,
    userData: dir,
    mode: 'app',
    close: () => {}
  };
  for (const key of ATTACHABLE) {
    if (built[key]) services[key] = built[key];
  }
  // The app has no `arxiv`/`annas` keys under those names; its acquisitions
  // services are the same objects under the names registerIpc uses.
  if (!services.arxiv && built.discovery && built.discovery.arxiv) services.arxiv = built.discovery.arxiv;
  if (!services.arxiv && built.research) services.arxiv = built.research;
  if (!services.annas && built.acquisition) services.annas = built.acquisition;
  log('[agent] attached to running application services');
  return services;
}

module.exports = { createHeadlessHost, attachHost, resolveUserData, agentDir, APP_NAME };
