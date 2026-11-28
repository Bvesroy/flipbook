/**
 * main/mcp/oplog.js
 *
 * Every MCP tool call is recorded: what it was, what it was given, whether it
 * succeeded, how long it took, and — when the call changed something that can be
 * changed back — the exact inverse instruction.
 *
 * Two stores, deliberately:
 *
 *  • `mcp_operation_log` is a table added to the library database with
 *    `CREATE TABLE IF NOT EXISTS`. It is additive: no existing table, row or
 *    migration is touched, so an upgraded library opens exactly as before.
 *  • `<userData>/mcp/operations.jsonl` is the fallback. A database that refuses
 *    the write (a locked file, a schema from a newer build) must not lose the
 *    audit trail, because the audit trail is what a revocation decision rests on.
 *
 * Rollback is inverse-operation replay, not a database snapshot: the tool that
 * performed a change registers the operation that undoes it, and replay is
 * refused once the inverse has already been applied.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TABLE = 'mcp_operation_log';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ${TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL UNIQUE,
  tool TEXT NOT NULL,
  capability TEXT,
  args_json TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  ok INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  rollback_json TEXT,
  rolled_back_at TEXT,
  rolled_back_by TEXT,
  client_name TEXT,
  client_version TEXT,
  session_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_mcp_operations_tool ON ${TABLE}(tool, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_operations_started ON ${TABLE}(started_at DESC);
`;

function nowIso() {
  return new Date().toISOString();
}

function createOperationLog({ db = null, userData, maxRows = 5000, log = () => {} } = {}) {
  const dir = path.join(userData, 'mcp');
  const file = path.join(dir, 'operations.jsonl');
  let tableReady = false;

  function ensureTable() {
    if (tableReady || !db) return tableReady;
    try {
      db.exec(SCHEMA);
      tableReady = true;
    } catch (err) {
      tableReady = false;
      log(`[mcp] operation log table unavailable, falling back to file: ${err.message}`);
    }
    return tableReady;
  }

  function appendFile(record) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (err) {
      log(`[mcp] operation log file write failed: ${err.message}`);
    }
  }

  /** Trim the table so a long-running agent cannot grow it without bound. */
  function prune() {
    if (!ensureTable()) return;
    try {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get();
      const count = Number(row && row.n) || 0;
      if (count > maxRows) {
        db.prepare(
          `DELETE FROM ${TABLE} WHERE id IN (SELECT id FROM ${TABLE} ORDER BY id ASC LIMIT ?)`
        ).run(count - maxRows);
      }
    } catch (err) {
      log(`[mcp] operation log prune failed: ${err.message}`);
    }
  }

  /** Open a record before the tool body runs; returns the handle used to close it. */
  function begin({ tool, capability = null, args = null, client = null }) {
    const record = {
      operation_id: `op_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`,
      tool,
      capability,
      args_json: safeJson(args),
      status: 'running',
      ok: 0,
      started_at: nowIso(),
      client_name: client && client.name ? String(client.name).slice(0, 120) : null,
      client_version: client && client.version ? String(client.version).slice(0, 60) : null,
      session_id: client && client.sessionId ? String(client.sessionId).slice(0, 120) : null
    };
    if (ensureTable()) {
      try {
        db.prepare(
          `INSERT INTO ${TABLE} (operation_id, tool, capability, args_json, status, ok, started_at, client_name, client_version, session_id)
           VALUES (@operation_id, @tool, @capability, @args_json, @status, @ok, @started_at, @client_name, @client_version, @session_id)`
        ).run(record);
      } catch (err) {
        log(`[mcp] operation log insert failed: ${err.message}`);
      }
    }
    return {
      id: record.operation_id,
      startedAt: Date.now(),
      finish({ ok, error = null, rollback = null }) {
        const finishedAt = nowIso();
        const duration = Date.now() - this.startedAt;
        const status = ok ? 'ok' : 'error';
        const rollbackJson = rollback ? safeJson(rollback) : null;
        if (ensureTable()) {
          try {
            db.prepare(
              `UPDATE ${TABLE}
                  SET status = ?, ok = ?, error_code = ?, error_message = ?, finished_at = ?, duration_ms = ?, rollback_json = ?
                WHERE operation_id = ?`
            ).run(
              status,
              ok ? 1 : 0,
              error && error.code ? error.code : null,
              error && error.message ? String(error.message).slice(0, 2000) : null,
              finishedAt,
              duration,
              rollbackJson,
              record.operation_id
            );
          } catch (err) {
            log(`[mcp] operation log update failed: ${err.message}`);
          }
        }
        appendFile({
          ...record,
          status,
          ok: ok ? 1 : 0,
          error_code: error && error.code ? error.code : null,
          error_message: error && error.message ? String(error.message).slice(0, 2000) : null,
          finished_at: finishedAt,
          duration_ms: duration,
          rollback: rollback || null
        });
        if (!ok) prune();
        return { operationId: record.operation_id, durationMs: duration };
      }
    };
  }

  function list({ limit = 50, offset = 0, tool = null, status = null, ok = null } = {}) {
    const where = [];
    const params = [];
    if (tool) {
      where.push('tool = ?');
      params.push(String(tool));
    }
    if (status) {
      where.push('status = ?');
      params.push(String(status));
    }
    if (ok !== null && ok !== undefined) {
      // An in-flight call is `ok = 0` because the column defaults to it, so the
      // failure filter must also require that the call has finished. Otherwise a
      // query about failures would always find itself.
      where.push('ok = ?');
      params.push(ok ? 1 : 0);
      if (!ok) where.push("status = 'error'");
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    if (ensureTable()) {
      try {
        const rows = db
          .prepare(`SELECT * FROM ${TABLE} ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
          .all(...params, Number(limit), Number(offset));
        const total = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} ${clause}`).get(...params);
        return { rows: rows.map(mapRow), total: Number(total && total.n) || 0 };
      } catch (err) {
        log(`[mcp] operation log read failed: ${err.message}`);
      }
    }
    const rows = readFileLog();
    const filtered = rows
      .filter((row) => (tool ? row.tool === String(tool) : true))
      .filter((row) => (status ? row.status === String(status) : true))
      .filter((row) => (ok === null || ok === undefined ? true : Boolean(row.ok) === Boolean(ok) && (ok || row.status === 'error')));
    filtered.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
    return { rows: filtered.slice(offset, offset + limit).map(mapFileRow), total: filtered.length };
  }

  function get(operationId) {
    if (!operationId) return null;
    if (ensureTable()) {
      try {
        const row = db.prepare(`SELECT * FROM ${TABLE} WHERE operation_id = ?`).get(String(operationId));
        if (row) return mapRow(row);
      } catch (_) {
        /* fall through to the file */
      }
    }
    const row = readFileLog().find((entry) => entry.operation_id === String(operationId));
    return row ? mapFileRow(row) : null;
  }

  function markRolledBack(operationId, { by = 'mcp', note = null } = {}) {
    const at = nowIso();
    if (ensureTable()) {
      try {
        db.prepare(`UPDATE ${TABLE} SET rolled_back_at = ?, rolled_back_by = ? WHERE operation_id = ?`).run(
          at,
          by,
          String(operationId)
        );
      } catch (err) {
        log(`[mcp] could not mark rollback: ${err.message}`);
      }
    }
    appendFile({ operation_id: String(operationId), rollback_marker: { at, by, note }, status: 'rolled-back' });
    return { operationId, rolledBackAt: at };
  }

  function summary() {
    if (!ensureTable()) {
      const rows = readFileLog();
      return { available: false, storage: 'file', total: rows.length, failed: rows.filter((row) => !row.ok).length };
    }
    try {
      const total = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get();
      const failed = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE ok = 0 AND status = 'error'`).get();
      const rolled = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE rolled_back_at IS NOT NULL`).get();
      return {
        available: true,
        storage: 'sqlite',
        total: Number(total && total.n) || 0,
        failed: Number(failed && failed.n) || 0,
        rolledBack: Number(rolled && rolled.n) || 0,
        maxRows
      };
    } catch (err) {
      return { available: false, storage: 'sqlite', error: err.message };
    }
  }

  function readFileLog() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      return raw
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean);
    } catch (_) {
      return [];
    }
  }

  return { begin, list, get, markRolledBack, summary, file, ensureTable };
}

function safeJson(value) {
  if (value === undefined || value === null) return null;
  try {
    return JSON.stringify(value, (_key, entry) => (typeof entry === 'bigint' ? Number(entry) : entry)).slice(0, 200000);
  } catch (_) {
    return null;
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

function mapRow(row) {
  return {
    operationId: row.operation_id,
    tool: row.tool,
    capability: row.capability,
    args: parseJson(row.args_json),
    status: row.status,
    ok: Boolean(row.ok),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    rollback: parseJson(row.rollback_json),
    rolledBackAt: row.rolled_back_at,
    rolledBackBy: row.rolled_back_by,
    client: { name: row.client_name, version: row.client_version, sessionId: row.session_id }
  };
}

function mapFileRow(row) {
  if (row.rollback_marker) {
    return {
      operationId: row.operation_id,
      tool: null,
      status: 'rolled-back',
      ok: true,
      rolledBackAt: row.rollback_marker.at,
      rolledBackBy: row.rollback_marker.by,
      startedAt: row.rollback_marker.at
    };
  }
  return {
    operationId: row.operation_id,
    tool: row.tool,
    capability: row.capability,
    args: parseJson(row.args_json),
    status: row.status,
    ok: Boolean(row.ok),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    rollback: row.rollback,
    rolledBackAt: null,
    client: { name: row.client_name, version: row.client_version, sessionId: row.session_id }
  };
}

module.exports = { createOperationLog, TABLE };
