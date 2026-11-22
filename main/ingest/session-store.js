/* ============================================================================
   Research Ingest: run state that survives a quit.

   A retrieval run costs minutes of network time and real disk. The *facts*
   (documents, verdicts, queue, attempts) live in SQLite — that is the record,
   and it is what a restart reads to know what is left. This file holds only the
   run's own volatile state: which stage it reached, the plan it was executing,
   the destination collection, counters and the last error.

   Keeping the two apart is deliberate: SQLite is the authority for "what do I
   have", this file is the authority for "what was it doing". Writing document
   state here as well would create two answers to the same question, and one of
   them would eventually be wrong.

   The write discipline is the one the rest of Flipbook uses for its session
   files: temp file, fsync, rename, one backup generation, newest 30 sessions,
   and a corrupt file is reported and replaced rather than crashing the app.
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE_NAME = 'ingest.json';
const SCHEMA_VERSION = 1;
const MAX_SESSIONS = 30;

function emptyState() {
  return { version: SCHEMA_VERSION, updatedAt: null, sessions: [], lastSessionId: null };
}

/**
 * @param {object} options
 * @param {string} options.userData
 * @param {Function} [options.log]
 * @param {number} [options.maxSessions]
 */
function createIngestSessionStore(options = {}) {
  const userData = options.userData || process.cwd();
  const log = typeof options.log === 'function' ? options.log : () => {};
  const maxSessions = Math.max(1, Number(options.maxSessions) || MAX_SESSIONS);
  const dir = path.join(userData, 'research');
  const file = path.join(dir, FILE_NAME);
  const backup = `${file}.bak`;
  const temp = `${file}.tmp`;

  let cache = null;
  let loadError = null;

  function normalizeSession(raw) {
    if (!raw || typeof raw !== 'object' || !raw.id) return null;
    return {
      id: String(raw.id),
      bookId: raw.bookId == null ? null : Number(raw.bookId),
      anchorKey: raw.anchorKey || null,
      title: raw.title || 'Untitled research',
      status: raw.status || 'queued',
      stage: raw.stage || null,
      stageDetail: raw.stageDetail || null,
      settings: raw.settings && typeof raw.settings === 'object' ? raw.settings : null,
      plan: Array.isArray(raw.plan)
        ? raw.plan.filter((entry) => entry && entry.documentId).map((entry) => ({
            documentId: String(entry.documentId),
            key: entry.key || null,
            title: entry.title || null
          }))
        : [],
      order: raw.order && typeof raw.order === 'object' ? raw.order : null,
      collection: raw.collection && raw.collection.id
        ? { id: raw.collection.id, name: raw.collection.name || null, created: Boolean(raw.collection.created) }
        : null,
      counters: raw.counters && typeof raw.counters === 'object' ? raw.counters : {},
      errors: Array.isArray(raw.errors) ? raw.errors.slice(-40) : [],
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString(),
      completedAt: raw.completedAt || null
    };
  }

  function normalize(raw) {
    const value = raw && typeof raw === 'object' ? raw : {};
    const sessions = Array.isArray(value.sessions)
      ? value.sessions.map(normalizeSession).filter(Boolean)
      : [];
    return {
      version: SCHEMA_VERSION,
      updatedAt: value.updatedAt || null,
      lastSessionId: value.lastSessionId || null,
      sessions
    };
  }

  function read() {
    if (cache) return cache;
    try {
      cache = normalize(JSON.parse(fs.readFileSync(file, 'utf8')));
      loadError = null;
      return cache;
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        cache = emptyState();
        return cache;
      }
    }

    // One recovery attempt from the backup, then start clean. A corrupt run
    // file must never stop the app: SQLite still holds every document.
    try {
      cache = normalize(JSON.parse(fs.readFileSync(backup, 'utf8')));
      loadError = 'The research state file was corrupt; the backup was restored.';
      log(`[ingest] ${loadError}`);
      return cache;
    } catch (_) {
      loadError = 'The research state file was corrupt and has been reset.';
      log(`[ingest] ${loadError}`);
      cache = emptyState();
      return cache;
    }
  }

  function write(state) {
    const text = JSON.stringify(state);
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(temp, 'w');
    try {
      fs.writeFileSync(fd, text, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, backup);
    } catch (err) {
      log(`[ingest] backup could not be written: ${err && err.message}`);
    }
    fs.renameSync(temp, file);
  }

  function save(state) {
    const next = normalize(state);
    next.updatedAt = new Date().toISOString();
    // Bound the file: a session's documents are in SQLite, so dropping an old
    // run from this file loses no facts.
    if (next.sessions.length > maxSessions) {
      next.sessions = next.sessions
        .slice()
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, maxSessions);
    }
    cache = next;
    try {
      write(next);
      return { ok: true };
    } catch (err) {
      log(`[ingest] research state could not be written: ${err && err.message}`);
      return { ok: false, error: 'The research state could not be written.' };
    }
  }

  function list() {
    const state = read();
    return state.sessions.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function get(id) {
    return list().find((session) => session.id === id) || null;
  }

  function put(session) {
    const state = read();
    const normalized = normalizeSession(session);
    if (!normalized) return { ok: false, error: 'A research session needs an id.' };
    const index = state.sessions.findIndex((entry) => entry.id === normalized.id);
    if (index >= 0) state.sessions[index] = { ...state.sessions[index], ...normalized, updatedAt: new Date().toISOString() };
    else state.sessions.push({ ...normalized, updatedAt: new Date().toISOString() });
    state.lastSessionId = normalized.id;
    return save(state);
  }

  function patch(id, changes = {}) {
    const state = read();
    const index = state.sessions.findIndex((entry) => entry.id === id);
    if (index < 0) return { ok: false, error: 'That research session is not saved on this machine.' };
    const merged = { ...state.sessions[index], ...changes, id };
    state.sessions[index] = normalizeSession(merged);
    return save(state);
  }

  function remove(id) {
    const state = read();
    const before = state.sessions.length;
    state.sessions = state.sessions.filter((entry) => entry.id !== id);
    if (state.lastSessionId === id) state.lastSessionId = null;
    save(state);
    return state.sessions.length !== before;
  }

  function newId() {
    return `ing_${crypto.randomBytes(9).toString('hex')}`;
  }

  return {
    list,
    get,
    put,
    patch,
    remove,
    save,
    newId,
    lastSessionId: () => read().lastSessionId,
    loadError: () => loadError,
    file: () => file
  };
}

module.exports = { createIngestSessionStore, SCHEMA_VERSION, FILE_NAME };
