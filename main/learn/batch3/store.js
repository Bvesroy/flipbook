/* ============================================================================
   Batch 3 persistence helpers.

   Thin, synchronous accessors over the single shared better-sqlite3 handle.
   Every JSON column is parsed on read and stringified on write, so no caller
   ever receives a raw JSON string. Feature engines own their domain rules; this
   module only makes the repetitive SQL safe and consistent.

   All table names are checked against the locked SCHEMA_KEYS allowlist, so a
   feature cannot interpolate an arbitrary identifier into a statement.
   ========================================================================== */
'use strict';

const { SCHEMA_KEYS, makeId, nowIso, stableKey } = require('./contracts');
const { SCHEMA_VERSION, VERSION_KEY, ensureBatch3Schema } = require('./schema');

const JSON_COLUMNS = new Set([
  'settings_json', 'sources_json', 'prerequisites_json', 'related_json', 'config_json',
  'history_json', 'fsrs_state_json', 'variables_json', 'units_json', 'assumptions_json',
  'derivation_json', 'metadata_json', 'evidence_json', 'value_json', 'payload_json'
]);

const ALLOWED_TABLES = new Set([...Object.values(SCHEMA_KEYS), 'learn3_meta']);

function checkTable(table) {
  if (!ALLOWED_TABLES.has(table)) {
    throw new Error(`learn3 store: unknown table ${table}`);
  }
  return table;
}

/** Only these tables declare an updated_at column in the locked schema. */
const TABLES_WITH_UPDATED_AT = new Set([
  'learn3_courses', 'learn3_modules', 'learn3_chapters', 'learn3_concepts',
  'learn3_questions', 'learn3_assessments', 'learn3_mastery', 'learn3_decks',
  'learn3_cards', 'learn3_exams', 'learn3_formulas', 'learn3_visualizations',
  'learn3_roadmap_nodes'
]);

function parseRow(row) {
  if (!row) return null;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = JSON_COLUMNS.has(key) ? parseJson(value) : value;
  }
  return out;
}

function parseJson(value, fallback = []) {
  if (value == null || value === '') return fallback;
  try {
    const parsed = JSON.stringify(value) === value ? JSON.parse(value) : JSON.parse(value);
    return parsed == null ? fallback : parsed;
  } catch (_) {
    return value;
  }
}

function toDb(value) {
  if (value === undefined) return null;
  if (value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (Array.isArray(value) || (typeof value === 'object' && value !== null)) return JSON.stringify(value);
  return value;
}

function spread(params) {
  if (params == null) return [];
  return Array.isArray(params) ? params : [params];
}

function createBatch3Store({ db, now = () => new Date() } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createBatch3Store needs a database');
  const applied = ensureBatch3Schema(db);

  function one(sql, params = []) {
    try {
      return parseRow(db.prepare(sql).get(...spread(params)));
    } catch (err) {
      throw new Error(`learn3 read failed: ${err.message}`);
    }
  }

  function many(sql, params = []) {
    try {
      return db.prepare(sql).all(...spread(params)).map(parseRow);
    } catch (err) {
      throw new Error(`learn3 read failed: ${err.message}`);
    }
  }

  function exec(sql, params = []) {
    try {
      return db.prepare(sql).run(...spread(params));
    } catch (err) {
      throw new Error(`learn3 write failed: ${err.message}`);
    }
  }

  const FK_TARGETS = {
    concept_key: ['learn3_concepts', 'concept_key'],
    module_id: ['learn3_modules', 'id'],
    chapter_id: ['learn3_chapters', 'id'],
    question_id: ['learn3_questions', 'id'],
    assessment_id: ['learn3_assessments', 'id'],
    deck_id: ['learn3_decks', 'id'],
    card_id: ['learn3_cards', 'id'],
    exam_id: ['learn3_exams', 'id'],
    parent_id: ['learn3_roadmap_nodes', 'id'],
    from_id: ['learn3_roadmap_nodes', 'id'],
    to_id: ['learn3_roadmap_nodes', 'id'],
    quiz_question_id: ['intelligence_quiz_questions', 'id'],
    book_id: ['books', 'id']
  };

  function exists(target, key, value) {
    try {
      return !!db.prepare(`SELECT 1 FROM ${target} WHERE ${key} = ? LIMIT 1`).get(value);
    } catch (_) {
      return false;
    }
  }

  function sanitizeFks(table, row) {
    for (const [column, [target, key]] of Object.entries(FK_TARGETS)) {
      if (!(column in row) || row[column] == null || row[column] === '') continue;
      if (target === table) continue; // inserting the referenced row itself
      if (!exists(target, key, row[column])) row[column] = null;
    }
    if (table !== 'learn3_courses' && row.course_id != null && row.course_id !== '') {
      if (!exists('learn3_courses', 'id', row.course_id)) row.course_id = null;
    }
    return row;
  }

  const NO_ID_TABLES = new Set(['learn3_meta', 'learn3_settings', 'learn3_concept_prereqs', 'learn3_concepts']);

  function insert(table, input = {}) {
    checkTable(table);
    const row = sanitizeFks(table, { ...input });
    if (table === 'learn3_concept_prereqs' && (row.concept_key == null || row.prereq_key == null)) {
      return { id: null, changes: 0, skipped: 'unresolved-concept' };
    }
    if (!NO_ID_TABLES.has(table) && row.id == null) row.id = makeId(table.replace(/^learn3_/, ''));
    if (TABLES_WITH_UPDATED_AT.has(table)) row.updated_at = row.updated_at || nowIso(now());
    // A null must not override a column default (e.g. last_reviewed_at). Drop
    // nullish values and let SQLite apply its declared DEFAULT/NULL.
    const cols = Object.keys(row).filter((col) => row[col] !== null && row[col] !== undefined);
    const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`;
    const params = {};
    for (const col of cols) params[col] = toDb(row[col]);
    const result = exec(sql, params);
    const id = row.id !== undefined && row.id !== null ? row.id
      : (result.lastInsertRowid ? Number(result.lastInsertRowid) : null);
    return { id, changes: result.changes };
  }

  function update(table, id, patch = {}, key = 'id') {
    checkTable(table);
    const fields = Object.keys(patch).filter((k) => k !== key);
    if (!fields.length) return { id, changes: 0 };
    if (TABLES_WITH_UPDATED_AT.has(table)) fields.push('updated_at');
    const params = { key: toDb(id) };
    if (TABLES_WITH_UPDATED_AT.has(table)) params.updated_at = nowIso(now());
    for (const field of Object.keys(patch).filter((k) => k !== key)) {
      params[field] = toDb(patch[field]);
    }
    const sql = `UPDATE ${table} SET ${fields.map((f) => `${f} = @${f}`).join(', ')} WHERE ${key} = @key`;
    return exec(sql, params);
  }

  function get(table, id, key = 'id') {
    checkTable(table);
    return one(`SELECT * FROM ${table} WHERE ${key} = ?`, [id]);
  }

  function list(table, { where = '', params = [], order = 'id ASC', limit = 200 } = {}) {
    checkTable(table);
    const clause = where ? `WHERE ${where}` : '';
    return many(`SELECT * FROM ${table} ${clause} ORDER BY ${order} LIMIT ${Math.max(1, Math.min(1000, Number(limit) || 200))}`, params);
  }

  function remove(table, id, key = 'id') {
    checkTable(table);
    return exec(`DELETE FROM ${table} WHERE ${key} = ?`, [id]);
  }

  function count(table, where = '', params = []) {
    checkTable(table);
    const row = one(`SELECT COUNT(*) AS n FROM ${table} ${where ? `WHERE ${where}` : ''}`, params);
    return row ? Number(row.n) : 0;
  }

  function setting(key, fallback = null) {
    const row = get('learn3_settings', key, 'key');
    return row && Object.prototype.hasOwnProperty.call(row, 'value_json') ? parseJson(row.value_json, fallback) : fallback;
  }

  function setSetting(key, value) {
    const payload = JSON.stringify(value == null ? null : value);
    exec(`INSERT INTO learn3_settings (key, value_json) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')`, [key, payload]);
    return value;
  }

  function event(kind, payload = {}, actor = 'user') {
    return insert('learn3_events', { kind, actor, payload_json: JSON.stringify(payload) });
  }

  function transaction(fn) {
    return db.transaction(fn)();
  }

  /** Stable id helper shared by engines that need deterministic row ids. */
  function stableId(prefix, value) {
    return `${prefix}:${stableKey(value)}`;
  }

  return {
    db,
    applied,
    one,
    many,
    exec,
    insert,
    update,
    get,
    list,
    remove,
    count,
    setting,
    setSetting,
    event,
    transaction,
    stableId,
    parseJson,
    toDb,
    VERSION_KEY,
    SCHEMA_VERSION
  };
}

module.exports = { createBatch3Store, parseJson, toDb };
