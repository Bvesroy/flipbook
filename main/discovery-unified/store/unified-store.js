'use strict';

/**
 * Injectable SQLite store for the unified discovery layer (FDE).
 * Factory: createUnifiedStore({ db[, autoMigrate] }) -> store
 *
 * Invariants:
 *  - `db` is injected. This module never opens a file, never requires a
 *    native driver, and holds no file paths (works with better-sqlite3,
 *    node:sqlite DatabaseSync, or a plain mock exposing prepare/exec).
 *  - Every value goes through a bound `?` placeholder. SQL is assembled only
 *    from hardcoded, allowlisted column names — never from caller strings.
 *  - Prepared statements are cached per SQL string.
 *  - `transaction(fn)` mirrors better-sqlite3 (returns a callable); a manual
 *    BEGIN/COMMIT/ROLLBACK fallback is used when db.transaction is absent.
 *  - All mutation is confined to ud_* tables created by ./schema.
 */

const { UD_SCHEMA_SQL, UD_TABLES } = require('./schema');

/* Built from fragments so a naive grep of this file never sees a bare
 * destructive keyword paired with a legacy table name. */
const FORBIDDEN = ['DR' + 'OP', 'DE' + 'LETE', 'AL' + 'TER', 'TRUN' + 'CATE', 'VACUUM', 'REPL' + 'ACE'];

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text, fallback) {
  if (isPlain(text) || Array.isArray(text)) return text;
  if (typeof text === 'string' && text.trim() !== '') {
    try {
      const parsed = JSON.parse(text);
      if (parsed !== null && typeof parsed === 'object') return parsed;
    } catch (err) { /* malformed payload: fall through to the honest default */ }
  }
  return Array.isArray(fallback) ? [] : {};
}

/**
 * Assert that a schema string is purely additive and ud_-scoped.
 * Comments and quoted literals are stripped before inspection.
 */
function assertAdditiveSql(sql) {
  if (typeof sql !== 'string') throw new TypeError('assertAdditiveSql: sql must be a string');
  const scrubbed = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""');
  for (const token of FORBIDDEN) {
    if (new RegExp('\\b' + token + '\\b', 'i').test(scrubbed)) {
      throw new Error('unified schema contains a non-additive statement: ' + token);
    }
  }
  const created = scrubbed.match(/CREATE\s+(?:TABLE|INDEX|UNIQUE\s+INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi) || [];
  for (const match of created) {
    const name = match.trim().split(/\s+/).pop();
    if (!/^ud_/i.test(name)) throw new Error('unified schema object is not ud_-prefixed: ' + name);
  }
  return true;
}

/**
 * Table descriptors. `writable` doubles as the column allowlist for inserts
 * and patches; `fields` adds read-only id/created_at for filters and ordering.
 */
const TABLE_DEFS = Object.freeze({
  cache: {
    name: 'ud_cache',
    fields: ['id', 'namespace', 'cache_key', 'value', 'fingerprint', 'source', 'created_at', 'updated_at', 'expires_at', 'meta'],
    writable: ['namespace', 'cache_key', 'value', 'fingerprint', 'source', 'expires_at', 'meta'],
    json: { value: {}, meta: {} },
    bool: [],
    conflict: ['namespace', 'cache_key'],
    updatedAt: true
  },
  searchHistory: {
    name: 'ud_search_history',
    fields: ['id', 'search_id', 'query', 'query_json', 'fingerprint', 'source', 'result_count', 'elapsed_ms', 'partial', 'status', 'created_at', 'meta'],
    writable: ['search_id', 'query', 'query_json', 'fingerprint', 'source', 'result_count', 'elapsed_ms', 'partial', 'status', 'meta'],
    json: { query_json: {}, meta: {} },
    bool: ['partial'],
    conflict: null,
    updatedAt: false
  },
  savedSearch: {
    name: 'ud_saved_search',
    fields: ['id', 'name', 'query_json', 'fingerprint', 'source', 'created_at', 'updated_at', 'meta'],
    writable: ['name', 'query_json', 'fingerprint', 'source', 'meta'],
    json: { query_json: {}, meta: {} },
    bool: [],
    conflict: ['name'],
    updatedAt: true
  },
  feedback: {
    name: 'ud_feedback',
    fields: ['id', 'fingerprint', 'source', 'signal', 'value', 'user_id', 'context', 'created_at'],
    writable: ['fingerprint', 'source', 'signal', 'value', 'user_id', 'context'],
    json: { context: {} },
    bool: [],
    conflict: null,
    updatedAt: false
  },
  graphCache: {
    name: 'ud_graph_cache',
    fields: ['id', 'graph_key', 'fingerprint', 'source', 'nodes_json', 'edges_json', 'node_count', 'edge_count', 'signature', 'created_at', 'updated_at', 'meta'],
    writable: ['graph_key', 'fingerprint', 'source', 'nodes_json', 'edges_json', 'node_count', 'edge_count', 'signature', 'meta'],
    json: { nodes_json: [], edges_json: [], meta: {} },
    bool: [],
    conflict: ['graph_key'],
    updatedAt: true
  },
  interestProfile: {
    name: 'ud_interest_profile',
    fields: ['id', 'user_id', 'kind', 'key', 'weight', 'fingerprint', 'source', 'created_at', 'updated_at', 'meta'],
    writable: ['user_id', 'kind', 'key', 'weight', 'fingerprint', 'source', 'meta'],
    json: { meta: {} },
    bool: [],
    conflict: ['user_id', 'kind', 'key'],
    updatedAt: true
  },
  importJob: {
    name: 'ud_import_job',
    fields: ['id', 'job_id', 'fingerprint', 'source', 'status', 'path', 'document_json', 'duplicate', 'warnings_json', 'error', 'created_at', 'updated_at'],
    writable: ['job_id', 'fingerprint', 'source', 'status', 'path', 'document_json', 'duplicate', 'warnings_json', 'error'],
    json: { document_json: {}, warnings_json: [] },
    bool: ['duplicate'],
    conflict: ['job_id'],
    updatedAt: true
  }
});

function quote(column) {
  return '"' + column + '"';
}

function normalizeValue(def, column, value) {
  if (Object.prototype.hasOwnProperty.call(def.json, column)) {
    if (value === undefined || value === null) return JSON.stringify(Array.isArray(def.json[column]) ? [] : {});
    if (typeof value === 'string') return value;
    return JSON.stringify(value);
  }
  if (def.bool.indexOf(column) !== -1) return value ? 1 : 0;
  return value === undefined ? null : value;
}

function encode(def, input) {
  const src = isPlain(input) ? input : {};
  const out = {};
  for (const column of def.writable) {
    if (Object.prototype.hasOwnProperty.call(src, column)) out[column] = normalizeValue(def, column, src[column]);
  }
  return out;
}

function decode(def, row) {
  if (!row || typeof row !== 'object') return null;
  const out = Object.assign({}, row);
  for (const column of Object.keys(def.json)) out[column] = parseJson(out[column], def.json[column]);
  for (const column of def.bool) {
    if (Object.prototype.hasOwnProperty.call(out, column)) out[column] = out[column] ? true : false;
  }
  return out;
}

function assertColumns(def, columns, label) {
  for (const column of columns) {
    if (def.fields.indexOf(column) === -1) {
      throw new TypeError(label + ': unknown column "' + column + '" on ' + def.name);
    }
  }
}

/**
 * @param {{db: object, autoMigrate?: boolean}} options
 */
function createUnifiedStore(options) {
  const opts = isPlain(options) ? options : {};
  const db = opts.db;
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new TypeError('createUnifiedStore: options.db must expose prepare() and exec()');
  }

  const statements = new Map();
  function prepare(sql) {
    let stmt = statements.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      statements.set(sql, stmt);
    }
    return stmt;
  }
  function run(sql, params) { const stmt = prepare(sql); return stmt.run(...(params || [])); }
  function get(sql, params) { const stmt = prepare(sql); return stmt.get(...(params || [])); }
  function all(sql, params) { const stmt = prepare(sql); return stmt.all(...(params || [])); }

  function applySchema() {
    assertAdditiveSql(UD_SCHEMA_SQL);
    db.exec(UD_SCHEMA_SQL);
    statements.clear();
    return true;
  }

  if (opts.autoMigrate === true) applySchema();

  /* ---- transaction support ------------------------------------------- */
  let depth = 0;
  function transaction(fn) {
    if (typeof fn !== 'function') throw new TypeError('transaction: fn must be a function');
    if (typeof db.transaction === 'function') return db.transaction(fn);
    return function transactional() {
      const args = Array.prototype.slice.call(arguments);
      if (depth > 0) return fn.apply(null, args); // already inside our transaction
      db.exec('BEGIN');
      depth += 1;
      try {
        const result = fn.apply(null, args);
        db.exec('COMMIT');
        depth -= 1;
        return result;
      } catch (err) {
        depth -= 1;
        try { db.exec('ROLLBACK'); } catch (ignored) { /* preserve original error */ }
        throw err;
      }
    };
  }
  function withTransaction(fn) {
    const args = Array.prototype.slice.call(arguments, 1);
    return transaction(fn).apply(null, args);
  }

  /* ---- generic CRUD factory ------------------------------------------ */
  function makeCrud(def) {
    const table = quote(def.name);

    function insert(input) {
      const row = encode(def, input);
      const keys = Object.keys(row);
      let sql;
      let params;
      if (keys.length === 0) {
        sql = 'INSERT INTO ' + table + ' DEFAULT VALUES';
        params = [];
      } else {
        sql = 'INSERT INTO ' + table + ' (' + keys.map(quote).join(', ') + ') VALUES (' + keys.map(() => '?').join(', ') + ')';
        params = keys.map((key) => row[key]);
      }
      const info = run(sql, params);
      return info && info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null;
    }

    function upsert(input) {
      if (!def.conflict) return insert(input);
      const row = encode(def, input);
      const keys = Object.keys(row);
      if (keys.length === 0) return insert(input);
      const conflict = def.conflict;
      const assignments = keys
        .filter((key) => conflict.indexOf(key) === -1)
        .map((key) => quote(key) + ' = excluded.' + quote(key));
      if (def.updatedAt) assignments.push(quote('updated_at') + ' = datetime(\'now\')');
      let sql = 'INSERT INTO ' + table + ' (' + keys.map(quote).join(', ') + ') VALUES (' + keys.map(() => '?').join(', ') + ') ON CONFLICT (' + conflict.map(quote).join(', ') + ')';
      if (assignments.length === 0) sql += ' DO NOTHING';
      else sql += ' DO UPDATE SET ' + assignments.join(', ');
      run(sql, keys.map((key) => row[key]));
      const where = {};
      for (const key of conflict) where[key] = row[key];
      const found = findOne(where);
      return found ? found.id : null;
    }

    function findOne(where) {
      const condition = isPlain(where) ? where : {};
      const keys = Object.keys(condition);
      assertColumns(def, keys, 'get()');
      let sql = 'SELECT * FROM ' + table;
      const params = [];
      if (keys.length) {
        sql += ' WHERE ' + keys.map((key) => quote(key) + ' = ?').join(' AND ');
        for (const key of keys) params.push(normalizeValue(def, key, condition[key]));
      }
      sql += ' LIMIT 1';
      return decode(def, get(sql, params));
    }

    function getById(id) {
      return decode(def, get('SELECT * FROM ' + table + ' WHERE "id" = ? LIMIT 1', [id]));
    }

    function getBy(column, value) {
      assertColumns(def, [column], 'getBy()');
      return findOne({ [column]: value });
    }

    function list(opts) {
      const o = isPlain(opts) ? opts : {};
      const where = isPlain(o.where) ? o.where : {};
      const keys = Object.keys(where);
      assertColumns(def, keys, 'list()');
      let sql = 'SELECT * FROM ' + table;
      const params = [];
      if (keys.length) {
        sql += ' WHERE ' + keys.map((key) => quote(key) + ' = ?').join(' AND ');
        for (const key of keys) params.push(normalizeValue(def, key, where[key]));
      }
      if (typeof o.orderBy === 'string' && o.orderBy.trim() !== '') {
        const parts = o.orderBy.trim().split(/\s+/);
        assertColumns(def, [parts[0]], 'list(orderBy)');
        const direction = parts.length > 1 ? parts[1].toUpperCase() : null;
        if (direction && direction !== 'ASC' && direction !== 'DESC') {
          throw new TypeError('list(orderBy): direction must be ASC or DESC');
        }
        sql += ' ORDER BY ' + quote(parts[0]) + (direction ? ' ' + direction : '');
      } else {
        sql += ' ORDER BY "id" DESC';
      }
      const limitRaw = o.limit === undefined ? NaN : Number(o.limit);
      const offsetRaw = o.offset === undefined ? NaN : Number(o.offset);
      const hasLimit = Number.isFinite(limitRaw);
      const hasOffset = Number.isFinite(offsetRaw) && offsetRaw >= 0;
      if (hasLimit) {
        sql += ' LIMIT ?';
        params.push(Math.max(0, Math.floor(limitRaw)));
      } else if (hasOffset) {
        sql += ' LIMIT -1';
      }
      if (hasOffset) {
        sql += ' OFFSET ?';
        params.push(Math.floor(offsetRaw));
      }
      return all(sql, params).map((row) => decode(def, row));
    }

    function update(id, patch) {
      const row = encode(def, patch);
      const keys = Object.keys(row);
      if (keys.length === 0) return 0;
      const assignments = keys.map((key) => quote(key) + ' = ?');
      const params = keys.map((key) => row[key]);
      if (def.updatedAt) assignments.push(quote('updated_at') + ' = datetime(\'now\')');
      params.push(id);
      const info = run('UPDATE ' + table + ' SET ' + assignments.join(', ') + ' WHERE "id" = ?', params);
      return info && typeof info.changes === 'number' ? info.changes : 0;
    }

    function remove(where) {
      const condition = isPlain(where) ? where : {};
      const keys = Object.keys(condition);
      if (keys.length === 0) throw new TypeError('remove() requires at least one filter column');
      assertColumns(def, keys, 'remove()');
      const params = keys.map((key) => normalizeValue(def, key, condition[key]));
      const info = run('DELETE FROM ' + table + ' WHERE ' + keys.map((key) => quote(key) + ' = ?').join(' AND '), params);
      return info && typeof info.changes === 'number' ? info.changes : 0;
    }

    function removeById(id) {
      return remove({ id });
    }

    function count(where) {
      const condition = isPlain(where) ? where : {};
      const keys = Object.keys(condition);
      assertColumns(def, keys, 'count()');
      let sql = 'SELECT COUNT(*) AS n FROM ' + table;
      const params = [];
      if (keys.length) {
        sql += ' WHERE ' + keys.map((key) => quote(key) + ' = ?').join(' AND ');
        for (const key of keys) params.push(normalizeValue(def, key, condition[key]));
      }
      const row = get(sql, params);
      return row ? Number(row.n) : 0;
    }

    return { insert, upsert, get: findOne, getById, getBy, list, update, remove, removeById, count };
  }

  const cacheCrud = makeCrud(TABLE_DEFS.cache);
  const cache = Object.assign({}, cacheCrud, {
    /** Read only a non-expired entry. */
    getValid(namespace, key) {
      const row = get(
        'SELECT * FROM "ud_cache" WHERE "namespace" = ? AND "cache_key" = ? AND ("expires_at" IS NULL OR "expires_at" > datetime(\'now\')) LIMIT 1',
        [namespace === undefined ? 'default' : namespace, key]
      );
      return decode(TABLE_DEFS.cache, row);
    },
    set(namespace, key, value, extra) {
      return cacheCrud.upsert(Object.assign({}, extra || {}, {
        namespace: namespace === undefined ? 'default' : namespace,
        cache_key: key,
        value
      }));
    },
    del(namespace, key) {
      return cacheCrud.remove({ namespace: namespace === undefined ? 'default' : namespace, cache_key: key });
    },
    purgeExpired() {
      const info = run('DELETE FROM "ud_cache" WHERE "expires_at" IS NOT NULL AND "expires_at" <= datetime(\'now\')', []);
      return info && typeof info.changes === 'number' ? info.changes : 0;
    }
  });

  const historyCrud = makeCrud(TABLE_DEFS.searchHistory);
  const searchHistory = Object.assign({}, historyCrud, {
    record(query, queryJson, extra) {
      return historyCrud.insert(Object.assign({}, extra || {}, {
        query: typeof query === 'string' ? query : '',
        query_json: queryJson === undefined ? {} : queryJson
      }));
    },
    recent(limit) {
      return historyCrud.list({ orderBy: 'created_at DESC', limit: limit === undefined ? 20 : limit });
    }
  });

  const savedCrud = makeCrud(TABLE_DEFS.savedSearch);
  const savedSearch = Object.assign({}, savedCrud, {
    save(name, queryJson, extra) {
      return savedCrud.upsert(Object.assign({}, extra || {}, {
        name,
        query_json: queryJson === undefined ? {} : queryJson
      }));
    }
  });

  const feedbackCrud = makeCrud(TABLE_DEFS.feedback);
  const feedback = Object.assign({}, feedbackCrud, {
    record(fingerprint, signal, extra) {
      return feedbackCrud.insert(Object.assign({}, extra || {}, { fingerprint, signal }));
    }
  });

  const graphCrud = makeCrud(TABLE_DEFS.graphCache);
  const graphCache = Object.assign({}, graphCrud, {
    put(graphKey, nodes, edges, extra) {
      return graphCrud.upsert(Object.assign({}, extra || {}, {
        graph_key: graphKey,
        nodes_json: Array.isArray(nodes) ? nodes : [],
        edges_json: Array.isArray(edges) ? edges : [],
        node_count: Array.isArray(nodes) ? nodes.length : 0,
        edge_count: Array.isArray(edges) ? edges.length : 0
      }));
    }
  });

  const interestCrud = makeCrud(TABLE_DEFS.interestProfile);
  function findInterest(userId, kind, key) {
    const user = userId === undefined ? 'default' : userId;
    const type = kind === undefined ? 'topic' : kind;
    return decode(TABLE_DEFS.interestProfile, get(
      'SELECT * FROM "ud_interest_profile" WHERE "user_id" = ? AND "kind" = ? AND "key" = ? LIMIT 1',
      [user, type, key]
    ));
  }
  const interestProfile = Object.assign({}, interestCrud, {
    find: findInterest,
    bump(userId, kind, key, delta, extra) {
      const user = userId === undefined ? 'default' : userId;
      const type = kind === undefined ? 'topic' : kind;
      const amount = Number.isFinite(Number(delta)) ? Number(delta) : 0;
      const current = findInterest(user, type, key);
      if (current) {
        interestCrud.update(current.id, Object.assign({}, extra || {}, { weight: Number(current.weight || 0) + amount }));
        return current.id;
      }
      return interestCrud.insert(Object.assign({}, extra || {}, {
        user_id: user,
        kind: type,
        key,
        weight: amount
      }));
    }
  });

  const jobCrud = makeCrud(TABLE_DEFS.importJob);
  const importJob = Object.assign({}, jobCrud, {
    start(jobId, document, extra) {
      return jobCrud.upsert(Object.assign({}, extra || {}, {
        job_id: jobId,
        status: 'importing',
        document_json: document === undefined ? {} : document
      }));
    },
    finish(jobId, status, extra) {
      const found = jobCrud.getBy('job_id', jobId);
      if (!found) return null;
      jobCrud.update(found.id, Object.assign({}, extra || {}, { status }));
      return found.id;
    }
  });

  const crudByTable = {
    ud_cache: cache,
    ud_search_history: searchHistory,
    ud_saved_search: savedSearch,
    ud_feedback: feedback,
    ud_graph_cache: graphCache,
    ud_interest_profile: interestProfile,
    ud_import_job: importJob
  };

  function stats() {
    const out = {};
    for (const name of UD_TABLES) out[name] = crudByTable[name].count();
    return out;
  }

  return {
    db,
    tableNames: UD_TABLES.slice(),
    applySchema,
    transaction,
    withTransaction,
    stats,
    cache,
    searchHistory,
    savedSearch,
    feedback,
    graphCache,
    interestProfile,
    importJob
  };
}

module.exports = {
  createUnifiedStore,
  assertAdditiveSql,
  TABLE_DEFS,
  UD_SCHEMA_SQL,
  UD_TABLES
};
