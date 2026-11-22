/* ============================================================================
   Deep Research: session persistence.

   A research run costs minutes, several APIs and real tokens. It has to survive
   closing the panel, navigating away, and quitting the app — and it has to do so
   without turning the library database into a log of the UI.

   So it gets its own file, next to the session file, with the same write
   discipline Flipbook already uses for `workspace.json`:

     * a temp file is written, fsynced, then renamed — a crash mid-write leaves
       the previous file readable, never a truncated one;
     * one generation of backup is kept;
     * a corrupt file is reported and replaced, and the app still starts;
     * the newest 30 sessions are kept in full, older ones are dropped, so the
       file cannot grow without bound.

   Nothing here knows what a session contains. The orchestrator hands over a
   plain object; this file decides where it lives and how it is written.
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');

const FILE_NAME = 'deep-research.json';
const SCHEMA_VERSION = 1;
const MAX_SESSIONS = 30;

function emptyState() {
  return { version: SCHEMA_VERSION, updatedAt: null, sessions: [], lastSessionId: null };
}

/**
 * @param {object} options
 * @param {string} options.userData - the app's data directory
 * @param {Function} [options.log]
 * @param {number} [options.maxSessions]
 */
function createSessionStore(options = {}) {
  const userData = options.userData || process.cwd();
  const log = typeof options.log === 'function' ? options.log : () => {};
  const maxSessions = Math.max(1, Number(options.maxSessions) || MAX_SESSIONS);
  const dir = path.join(userData, 'research');
  const file = path.join(dir, FILE_NAME);
  const backup = `${file}.bak`;
  const temp = `${file}.tmp`;

  let state = null;
  let loadError = null;

  function readJson(target) {
    const text = fs.readFileSync(target, 'utf8');
    return JSON.parse(text);
  }

  function normalize(raw) {
    const value = raw && typeof raw === 'object' ? raw : {};
    const sessions = Array.isArray(value.sessions)
      ? value.sessions.filter((session) => session && typeof session === 'object' && session.id)
      : [];
    return {
      version: SCHEMA_VERSION,
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
      lastSessionId: value.lastSessionId ? String(value.lastSessionId) : null,
      sessions
    };
  }

  function load() {
    if (state) return state;
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      log(`could not create the research directory: ${err && err.message}`);
    }
    try {
      state = normalize(readJson(file));
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        loadError = err.message;
        log(`deep-research.json is unreadable (${err.message}); trying the backup`);
        try {
          state = normalize(readJson(backup));
          loadError = null;
        } catch (backupErr) {
          log('the backup is unreadable too; starting with an empty research history');
          state = emptyState();
        }
      } else {
        state = emptyState();
      }
    }
    return state;
  }

  function writeAtomic(payload) {
    const text = JSON.stringify(payload);
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(temp, 'w');
    try {
      fs.writeFileSync(fd, text, 'utf8');
      try {
        fs.fsyncSync(fd);
      } catch (err) {
        /* fsync is unavailable on some filesystems; the rename still applies */
      }
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.copyFileSync(file, backup);
    } catch (err) {
      /* no previous file is a normal first-run state */
    }
    fs.renameSync(temp, file);
  }

  /** Persist one session, replacing its previous copy. */
  function save(session) {
    const current = load();
    if (!session || !session.id) throw new TypeError('A session needs an id');
    const entry = {
      ...session,
      updatedAt: new Date().toISOString()
    };
    const index = current.sessions.findIndex((existing) => existing.id === entry.id);
    if (index >= 0) current.sessions[index] = entry;
    else current.sessions.unshift(entry);
    // Newest first, bounded.
    current.sessions.sort((a, b) => String(b.createdAt || b.updatedAt || '').localeCompare(String(a.createdAt || a.updatedAt || '')));
    if (current.sessions.length > maxSessions) current.sessions.length = maxSessions;
    current.lastSessionId = entry.id;
    current.updatedAt = entry.updatedAt;
    writeAtomic(current);
    return entry;
  }

  function get(id) {
    return load().sessions.find((session) => session.id === String(id)) || null;
  }

  function list(limit = 20) {
    return load().sessions.slice(0, Math.max(1, Math.min(maxSessions, Number(limit) || 20)));
  }

  function remove(id) {
    const current = load();
    const before = current.sessions.length;
    current.sessions = current.sessions.filter((session) => session.id !== String(id));
    if (current.sessions.length === before) return false;
    if (current.lastSessionId === String(id)) current.lastSessionId = current.sessions[0] ? current.sessions[0].id : null;
    current.updatedAt = new Date().toISOString();
    writeAtomic(current);
    return true;
  }

  function clear() {
    state = emptyState();
    writeAtomic(state);
  }

  /** Look for an unfinished session for a document, for resume-on-open. */
  function latestForBook(bookId, { unfinishedOnly = false } = {}) {
    return load().sessions.find((session) => {
      if (String(session.bookId) !== String(bookId)) return false;
      if (!unfinishedOnly) return true;
      return !['done', 'cancelled', 'error'].includes(session.status);
    }) || null;
  }

  return {
    load,
    save,
    get,
    list,
    remove,
    clear,
    latestForBook,
    filePath: () => file,
    error: () => loadError
  };
}

module.exports = { createSessionStore, FILE_NAME, MAX_SESSIONS };
