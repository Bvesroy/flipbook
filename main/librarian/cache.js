/* ============================================================================
   Research Librarian: response cache.

   The expensive thing in this feature is not the database and not the text
   extraction; it is asking a model the same question about the same document
   twice. A cache key is therefore built from every input that can change the
   answer — prompt version, task, provider, model, and the document's content
   hash — and never from a file path or a title alone, both of which can be
   reused for different content.

   Rows expire. Their payload is the validated result, not the raw completion, so
   reading a cache entry cannot resurrect a malformed model output.
   ========================================================================== */

const crypto = require('node:crypto');

const { LIMITS } = require('./contracts');

function hashKey(parts) {
  const hash = crypto.createHash('sha256');
  for (const part of parts) {
    hash.update(String(part == null ? '' : part));
    hash.update('\u0000');
  }
  return hash.digest('hex');
}

function createCache(db, { now = Date.now } = {}) {
  const readStmt = db.prepare('SELECT payload, model, created_at, expires_at FROM librarian_cache WHERE key = ?');
  const writeStmt = db.prepare(`
    INSERT INTO librarian_cache (key, payload, model, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      payload = excluded.payload,
      model = excluded.model,
      created_at = excluded.created_at,
      expires_at = excluded.expires_at
  `);
  const pruneStmt = db.prepare('DELETE FROM librarian_cache WHERE expires_at < ?');

  function get(key) {
    if (!key) return null;
    const row = readStmt.get(String(key));
    if (!row) return null;
    if (Number(row.expires_at) <= now()) {
      db.prepare('DELETE FROM librarian_cache WHERE key = ?').run(String(key));
      return null;
    }
    try {
      return { value: JSON.parse(row.payload), model: row.model, createdAt: row.created_at };
    } catch (err) {
      db.prepare('DELETE FROM librarian_cache WHERE key = ?').run(String(key));
      return null;
    }
  }

  function set(key, value, { model = null, ttlMs = LIMITS.cacheTtlMs } = {}) {
    if (!key) return false;
    const created = new Date(now()).toISOString();
    writeStmt.run(String(key), JSON.stringify(value), model, created, now() + Math.max(1000, Number(ttlMs) || LIMITS.cacheTtlMs));
    return true;
  }

  function prune() {
    return pruneStmt.run(now()).changes;
  }

  function clear() {
    return db.prepare('DELETE FROM librarian_cache').run().changes;
  }

  return { key: hashKey, get, set, prune, clear };
}

/** A cache key for one model call. */
function callKey({ task, tier, provider, model, promptVersion, contentHash, options = null }) {
  return hashKey([
    'librarian',
    promptVersion,
    task,
    tier || '',
    provider || '',
    model || '',
    contentHash || '',
    options ? JSON.stringify(options) : ''
  ]);
}

module.exports = { createCache, callKey, hashKey };
