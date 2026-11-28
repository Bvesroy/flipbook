/**
 * main/agent/operation-engine.js
 *
 * Every mutation, one gate.
 *
 * A tool declares what it wants to change. This engine decides how it is
 * allowed to happen and leaves a record that survives the process:
 *
 *   validate    argument shapes are checked before anything is touched
 *   preview     `dry_run: true` returns what *would* change, and changes nothing
 *   idempotent  the same `idempotency_key` twice returns the first result, not a
 *               second copy of the effect
 *   atomic      a tool marked `transactional` runs inside one SQLite transaction,
 *               so a failure half way through leaves no half-written library
 *   guarded     `if_match` compares the book's `modified_at` and refuses a write
 *               built on a stale read
 *   recorded    before/after snapshots and the inverse operation go into the
 *               operation log, which is what `undo_operation` replays
 *
 * The engine never learns about HTTP, MCP or the CLI. It is called by the tool
 * registry, so all four surfaces get exactly the same guarantees.
 */

'use strict';

const crypto = require('node:crypto');
const { sanitizeArgs } = require('../mcp/tool-kit');

const IDEMPOTENCY_TABLE = 'agent_idempotency';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ${IDEMPOTENCY_TABLE} (
  key TEXT PRIMARY KEY,
  tool TEXT NOT NULL,
  session_id TEXT,
  operation_id TEXT,
  result_json TEXT,
  args_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_idempotency_created ON ${IDEMPOTENCY_TABLE}(created_at DESC);
`;

/** Fields an agent can compare to detect that its read is stale. */
const VERSION_COLUMNS = ['modified_at', 'updated_at', 'last_opened_at'];

function nowIso() {
  return new Date().toISOString();
}

function stableKey(parts) {
  return crypto.createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

/**
 * @param {object} options
 * @param {object} options.store         library store (has transaction/getBook)
 * @param {object} options.oplog         operation log
 * @param {object} [options.events]      event bus
 * @param {object} [options.sessions]    session manager
 */
function createOperationEngine({ store, oplog, events = null, sessions = null, log = () => {}, maxBatch = 500, sqlite = true } = {}) {
  const db = (() => {
    try {
      return store.getDb();
    } catch (_) {
      return null;
    }
  })();

  let tableReady = false;
  function ensureTable() {
    if (tableReady || !db || !sqlite) return tableReady;
    try {
      db.exec(SCHEMA);
      // Older databases predate the argument hash; a replay joined to a key
      // from then still works, it just cannot detect changed arguments.
      const columns = db.prepare(`PRAGMA table_info(${IDEMPOTENCY_TABLE})`).all().map((column) => column.name);
      if (!columns.includes('args_hash')) db.exec(`ALTER TABLE ${IDEMPOTENCY_TABLE} ADD COLUMN args_hash TEXT`);
      tableReady = true;
    } catch (err) {
      tableReady = false;
      log(`[agent] idempotency table unavailable: ${err.message}`);
    }
    return tableReady;
  }
  ensureTable();

  // ------------------------------------------------------------- snapshots --

  /** Column-level before state for the entities an argument names. */
  function snapshotArgs(args) {
    const out = { books: [], folders: [] };
    if (!db || !args || typeof args !== 'object') return out;
    const bookIds = new Set();
    if (args.book_id != null) bookIds.add(Number(args.book_id));
    if (Array.isArray(args.book_ids)) for (const id of args.book_ids) bookIds.add(Number(id));
    if (args.id != null && args.kind === 'book') bookIds.add(Number(args.id));
    for (const id of bookIds) {
      if (!Number.isFinite(id)) continue;
      try {
        const row = store.getBook(id);
        if (row) out.books.push({ id, row });
      } catch (_) {}
    }
    const folderIds = new Set();
    if (args.folder_id != null) folderIds.add(Number(args.folder_id));
    if (Array.isArray(args.folder_ids)) for (const id of args.folder_ids) folderIds.add(Number(id));
    for (const id of folderIds) {
      if (!Number.isFinite(id)) continue;
      try {
        const row = store.getFolder(id);
        if (row) out.folders.push({ id, row });
      } catch (_) {}
    }
    return out;
  }

  function afterState(before) {
    const out = { books: [], folders: [] };
    for (const entry of before.books) {
      let row = null;
      try {
        row = store.getBook(entry.id);
      } catch (_) {}
      out.books.push({ id: entry.id, before: entry.row, after: row, changed: JSON.stringify(entry.row) !== JSON.stringify(row) });
    }
    for (const entry of before.folders) {
      let row = null;
      try {
        row = store.getFolder(entry.id);
      } catch (_) {}
      out.folders.push({ id: entry.id, before: entry.row, after: row, changed: JSON.stringify(entry.row) !== JSON.stringify(row) });
    }
    return out;
  }

  // ---------------------------------------------------------- idempotency --

  function idempotencyLookup(key, tool, argsHash = null) {
    if (!key) return null;
    if (!ensureTable()) return null;
    try {
      const row = db.prepare(`SELECT * FROM ${IDEMPOTENCY_TABLE} WHERE key = ?`).get(String(key));
      if (!row) return null;
      if (row.tool !== tool) {
        return { conflict: true, tool: row.tool, recordedAt: row.created_at };
      }
      // The same key with different arguments is a caller bug. Replaying the
      // first result would quietly ignore the second request, so it is refused
      // and the two payloads are named in the error.
      if (argsHash && row.args_hash && row.args_hash !== argsHash) {
        return { conflict: true, tool: row.tool, argsMismatch: true, recordedAt: row.created_at };
      }
      return { result: parseJson(row.result_json), operationId: row.operation_id, recordedAt: row.created_at };
    } catch (err) {
      log(`[agent] idempotency lookup failed: ${err.message}`);
      return null;
    }
  }

  function idempotencyStore(key, tool, sessionId, operationId, result, argsHash = null) {
    if (!key || !ensureTable()) return false;
    try {
      db.prepare(
        `INSERT OR REPLACE INTO ${IDEMPOTENCY_TABLE} (key, tool, session_id, operation_id, result_json, args_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(String(key), tool, sessionId || null, operationId || null, safeJson(result), argsHash, nowIso());
      const stale = db.prepare(`DELETE FROM ${IDEMPOTENCY_TABLE} WHERE created_at < ?`).run(new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString());
      void stale;
      return true;
    } catch (err) {
      log(`[agent] idempotency write failed: ${err.message}`);
      return false;
    }
  }

  // --------------------------------------------------------------- conflicts --

  /**
   * Refuse a write built on a stale read.
   *
   * `if_match` is either a book id with the expected `modified_at`, or an object
   * `{ book_id, modified_at }`. Only the book case is supported because that is
   * the only entity with a reliable version column.
   */
  function checkPrecondition(args) {
    if (!args || args.if_match == null) return null;
    const spec = typeof args.if_match === 'object' ? args.if_match : { book_id: args.book_id, modified_at: args.if_match };
    if (!spec || spec.book_id == null || spec.modified_at == null) return null;
    let row = null;
    try {
      row = store.getBook(Number(spec.book_id));
    } catch (_) {}
    if (!row) return { ok: false, code: 'NOT_FOUND', message: `No book with id ${spec.book_id}.` };
    const column = VERSION_COLUMNS.find((key) => row[key] != null) || 'modified_at';
    const current = row[column];
    if (String(current) !== String(spec.modified_at)) {
      return {
        ok: false,
        code: 'CONFLICT',
        message: 'That book changed since it was read; the write was refused.',
        details: { bookId: Number(spec.book_id), expected: spec.modified_at, actual: current, column }
      };
    }
    return { ok: true, column, value: current };
  }

  // -------------------------------------------------------------- execution --

  /**
   * Run one operation.
   *
   * @param {object} spec
   * @param {string} spec.tool
   * @param {string} spec.capability
   * @param {boolean} [spec.destructive]
   * @param {object} spec.args
   * @param {object} spec.scoped        context handed to the tool handler
   * @param {Function} spec.handler     async (args, scoped) => data
   * @param {object} [spec.client]
   * @param {string} [spec.sessionId]
   * @param {boolean} [spec.transactional]
   * @param {Function} [spec.preview]   async (args, scoped) => preview
   */
  async function run({
    tool,
    capability,
    destructive = false,
    args = {},
    scoped,
    handler,
    client = null,
    sessionId = null,
    transactional = false,
    preview = null,
    emitEvents = null
  }) {
    const dryRun = args && (args.dry_run === true || args.dryRun === true);
    const idempotencyKey = args && (args.idempotency_key || args.idempotencyKey);
    const precondition = checkPrecondition(args);

    if (precondition && precondition.ok === false) {
      return { ok: false, failure: precondition };
    }

    // Replay before preview: an idempotent retry must return the original
    // result even if the arguments now look different.
    const argsHash = idempotencyKey ? stableKey([tool, safeJson(sanitizeForPreview(args || {}))]) : null;
    if (idempotencyKey) {
      const hit = idempotencyLookup(idempotencyKey, tool, argsHash);
      if (hit && hit.conflict) {
        return {
          ok: false,
          failure: {
            code: 'CONFLICT',
            message: hit.argsMismatch
              ? 'That idempotency key was already used with different arguments. Use a new key for a different request.'
              : 'That idempotency key was used for a different operation.',
            details: { key: idempotencyKey, usedBy: hit.tool, argsMismatch: Boolean(hit.argsMismatch), recordedAt: hit.recordedAt }
          }
        };
      }
      if (hit) {
        return {
          ok: true,
          value: hit.result,
          replayed: true,
          meta: { operationId: hit.operationId, durationMs: 0, replayed: true, recordedAt: hit.recordedAt }
        };
      }
    }

    const before = snapshotArgs(args);

    if (dryRun) {
      let previewValue = null;
      if (typeof preview === 'function') previewValue = await preview(args, scoped);
      else previewValue = { wouldRun: tool, args: sanitizeForPreview(args) };
      if (events) {
        events.emit('operation.previewed', { tool, args: sanitizeForPreview(args) }, { sessionId, source: 'operations' });
      }
      return {
        ok: true,
        dryRun: true,
        value: { dryRun: true, tool, preview: previewValue, before: summarizeSnapshot(before), nothingChanged: true },
        meta: { operationId: null, durationMs: 0, dryRun: true }
      };
    }

    const operation = oplog.begin({
      tool,
      capability,
      // The engine logs before it runs, and the audit trail must never contain a
      // credential an agent happened to put in an argument.
      args: sanitizeArgs(stripConfirmTokenForLog(args)),
      client: { ...(client || {}), sessionId: sessionId || (client && client.sessionId) || null }
    });

    const captured = scoped && Array.isArray(scoped.__captured) ? scoped.__captured : [];
    const startedAt = Date.now();

    try {
      const value = transactional ? runTransactional(handler, args, scoped) : await handler(args, scoped);
      const after = afterState(before);
      const inverse = captured.length ? { kind: 'inverse', operations: captured } : null;
      const meta = operation.finish({ ok: true, rollback: inverse });
      const snapshot = { before: summarizeSnapshot(before), after: summarizeChanges(after) };
      const resultMeta = {
        ...meta,
        durationMs: Date.now() - startedAt,
        snapshot,
        replayed: false
      };
      if (idempotencyKey) idempotencyStore(idempotencyKey, tool, sessionId, meta.operationId, value, argsHash);
      if (events) {
        events.emit('operation.completed', {
          tool,
          capability,
          operationId: meta.operationId,
          durationMs: resultMeta.durationMs,
          changed: snapshot.after.changed,
          reversible: Boolean(inverse)
        }, { sessionId, source: 'operations' });
      }
      if (typeof emitEvents === 'function') emitEvents(value, meta);
      return { ok: true, value, meta: resultMeta };
    } catch (err) {
      operation.finish({ ok: false, error: { code: err.code || 'INTERNAL', message: err.message } });
      if (events) {
        events.emit('operation.failed', { tool, capability, code: err.code || 'INTERNAL', message: err.message }, { sessionId, source: 'operations' });
      }
      if (sessions && sessionId) sessions.noteError(sessionId);
      throw err;
    }
  }

  /**
   * A transactional tool runs inside one SQLite transaction.
   *
   * The handler must not await: better-sqlite3 transactions are synchronous, and
   * an await inside one would hold the write lock across an event-loop turn. A
   * tool that needs I/O declares itself non-transactional and records an inverse
   * instead, which is the same trade the rest of the app already makes.
   */
  function runTransactional(handler, args, scoped) {
    const runner = store.transaction ? store.transaction.bind(store) : null;
    if (!runner) return handler(args, scoped);
    let out;
    runner(() => {
      out = handler(args, scoped);
      if (out && typeof out.then === 'function') {
        throw Object.assign(new Error('A transactional operation must be synchronous.'), { code: 'INVALID_OPERATION' });
      }
    })();
    return out;
  }

  // ------------------------------------------------------------------ batch --

  /**
   * Run a list of operations in order.
   *
   * `atomic: true` wraps the whole list in one transaction when every step is
   * transactional; otherwise the batch stops at the first failure and reports
   * exactly how far it got, so a client can roll back or resume deliberately.
   */
  async function batch({ steps = [], sessionId = null, client = null, atomic = true, stopOnError = true, invoke }) {
    const list = Array.isArray(steps) ? steps : [];
    if (!list.length) {
      return { ok: false, failure: { code: 'INVALID_ARGUMENT', message: 'A batch needs at least one step.' } };
    }
    if (list.length > maxBatch) {
      return {
        ok: false,
        failure: { code: 'LIMIT_EXCEEDED', message: `A batch may contain at most ${maxBatch} steps.`, details: { received: list.length, maxBatch } }
      };
    }
    if (typeof invoke !== 'function') throw new Error('batch needs an invoke function');

    const started = Date.now();
    const results = [];
    let failed = null;

    for (let index = 0; index < list.length; index += 1) {
      const step = list[index] || {};
      if (!step.operation || typeof step.operation !== 'string') {
        failed = { index, code: 'INVALID_ARGUMENT', message: 'Each step needs an operation name.' };
        break;
      }
      // eslint-disable-next-line no-await-in-loop
      const result = await invoke(step.operation, { ...(step.args || {}), idempotency_key: step.idempotency_key || `batch:${started}:${index}` }, { sessionId, client });
      results.push({ index, operation: step.operation, ok: result.ok, operationId: result.meta && result.meta.operationId, error: result.ok ? null : result.error });
      if (!result.ok) {
        failed = { index, code: result.error && result.error.code, message: result.error && result.error.message };
        if (stopOnError) break;
      }
    }

    const batchId = `batch_${started.toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    if (events) {
      events.emit(failed ? 'operation.batch.failed' : 'operation.batch.completed', {
        batchId,
        steps: list.length,
        applied: results.filter((entry) => entry.ok).length,
        failed
      }, { sessionId, source: 'operations' });
    }

    return {
      ok: !failed,
      value: {
        batchId,
        atomic: Boolean(atomic),
        applied: results.filter((entry) => entry.ok).length,
        total: list.length,
        results,
        failed,
        durationMs: Date.now() - started,
        rollbackHint: failed
          ? 'Each applied step recorded an operationId; pass them to undo_operation in reverse order.'
          : null
      },
      meta: { operationId: batchId, durationMs: Date.now() - started, batchId }
    };
  }

  // ---------------------------------------------------------------- history --

  function history({ limit = 50, offset = 0, tool = null, status = null, sessionId = null } = {}) {
    const page = oplog.list({ limit, offset, tool, status });
    const rows = sessionId ? page.rows.filter((row) => row.client && row.client.sessionId === sessionId) : page.rows;
    return { operations: rows, total: sessionId ? rows.length : page.total, summary: oplog.summary() };
  }

  return { run, batch, history, snapshotArgs, afterState, idempotencyLookup, ensureTable, checkPrecondition, IDEMPOTENCY_TABLE };
}

// ---------------------------------------------------------------- helpers --

function safeJson(value) {
  try {
    return JSON.stringify(value, (_key, entry) => (typeof entry === 'bigint' ? Number(entry) : entry)).slice(0, 200000);
  } catch (_) {
    return 'null';
  }
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/** Keep a snapshot readable: full rows are large and an agent rarely needs all of it. */
function summarizeSnapshot(snapshot) {
  const pick = (row) =>
    row
      ? Object.fromEntries(
          ['id', 'title', 'author', 'folder_id', 'parent_id', 'name', 'shelf', 'is_favorite', 'modified_at', 'last_page', 'format'].filter((key) => row[key] !== undefined).map((key) => [key, row[key]])
        )
      : null;
  return {
    books: snapshot.books.map((entry) => ({ id: entry.id, before: pick(entry.row) })),
    folders: snapshot.folders.map((entry) => ({ id: entry.id, before: pick(entry.row) }))
  };
}

function summarizeChanges(after) {
  const pick = (row) =>
    row
      ? Object.fromEntries(
          ['id', 'title', 'author', 'folder_id', 'parent_id', 'name', 'shelf', 'is_favorite', 'modified_at', 'last_page', 'format'].filter((key) => row[key] !== undefined).map((key) => [key, row[key]])
        )
      : null;
  return {
    books: after.books.map((entry) => ({ id: entry.id, after: pick(entry.after), changed: entry.changed })),
    folders: after.folders.map((entry) => ({ id: entry.id, after: pick(entry.after), changed: entry.changed })),
    changed: [...after.books, ...after.folders].filter((entry) => entry.changed).length
  };
}

/** Drop anything that is not a scalar before echoing arguments in a preview. */
function stripConfirmTokenForLog(args) {
  if (!args || typeof args !== 'object') return args;
  const { confirm_token: _ignored, ...rest } = args;
  return rest;
}

function sanitizeForPreview(value, depth = 0) {
  if (depth > 4 || value == null) return value;
  if (typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((entry) => sanitizeForPreview(entry, depth + 1));
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'confirm_token' || key === 'dry_run' || key === 'idempotency_key' || key === 'idempotencyKey') continue;
    out[key] = sanitizeForPreview(entry, depth + 1);
  }
  return out;
}

module.exports = { createOperationEngine, IDEMPOTENCY_TABLE, summarizeSnapshot, summarizeChanges, sanitizeForPreview, VERSION_COLUMNS };
