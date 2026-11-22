/* ============================================================================
   Settings: history and undo.

   Every accepted change is recorded with the value it replaced, so "undo" is
   not a second settings system — it is a re-application of a previous value
   through the same validated write path (origin 'undo'), which is why an undo
   is itself undoable.

   Stored as one JSON row rather than one row per entry: history is read whole,
   capped, and never queried by field, so a single row keeps the write cheap and
   the ordering trivially correct. The cap is a ring: the oldest entry leaves
   when the newest arrives.
   ========================================================================== */

const KEY = 'prefs.history';
const DEFAULT_LIMIT = 200;

function createHistoryStore({ store, now = () => Date.now(), limit = DEFAULT_LIMIT }) {
  let seq = 0;

  function read() {
    const raw = store.getState(KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function write(entries) {
    const capped = entries.slice(-limit);
    store.setState(KEY, JSON.stringify(capped));
    return capped;
  }

  /** Record one accepted change. `previous` is what the value was before. */
  function append({ id, previous, value, origin = 'user', batchId = null, at = null }) {
    const entries = read();
    const entry = {
      seq: ++seq,
      id,
      previous,
      value,
      origin,
      batchId,
      at: new Date(at == null ? now() : at).toISOString()
    };
    entries.push(entry);
    write(entries);
    return entry;
  }

  /** The last entries, newest first — the order a history list is shown in. */
  function list({ id = null, limit: max = 50 } = {}) {
    const entries = read().filter((entry) => (id ? entry.id === id : true));
    return entries.slice(-Math.max(1, max)).reverse();
  }

  /** Entries belonging to one batch (a profile switch, a restore). */
  function batch(batchId) {
    if (!batchId) return [];
    return read().filter((entry) => entry.batchId === batchId);
  }

  function clear({ id = null } = {}) {
    if (!id) return write([]);
    return write(read().filter((entry) => entry.id !== id));
  }

  function size() {
    return read().length;
  }

  return { append, list, batch, clear, size, KEY };
}

module.exports = { createHistoryStore, DEFAULT_LIMIT };
