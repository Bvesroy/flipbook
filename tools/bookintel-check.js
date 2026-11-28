#!/usr/bin/env node
// tools/bookintel-check.js
// Standalone Batch 4 "Book Intelligence" verification CLI. No test harness, no
// Electron GUI, no network, no writes to the repository: it loads the modules,
// builds an in-memory database, inspects the shared contracts and checks the
// renderer panel files, then prints a PASS/FAIL summary and sets the exit code.
//
//   node tools/bookintel-check.js [--json]
//
// The repo's better-sqlite3 native binary is built for Electron's Node ABI, so
// under a different `node` this script transparently re-executes itself with
// ELECTRON_RUN_AS_NODE=1 when the Electron binary is available. If it cannot,
// the schema check reports FAIL with the reason instead of crashing.
//
// Set BOOKINTEL_CHECK_NATIVE=1 to disable the re-exec (useful for debugging).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const JSON_MODE = process.argv.includes('--json');
const EXTRA_ARGS = process.argv.slice(2).filter((a) => a !== '--json');
const UNKNOWN_ARGS = EXTRA_ARGS.filter((a) => !a.startsWith('--'));
let RESPAWN_NOTE = null;

/* ------------------------------------------------------------------ *
 * Expected surface — transcribed from docs/bookintel/API-MAP.md and
 * docs/bookintel/AGENT-CONTRACT.md (Interface Lock v1).
 * ------------------------------------------------------------------ */

// Kernel modules and the exports the contract promises.
const KERNEL_MODULES = [
  {
    file: 'main/bookintel/contracts.js',
    exports: [
      ['CH', 'object'], ['EVENTS', 'object'], ['RELIABILITY', 'object'],
      ['CONFIDENCE', 'object'], ['codes', 'object'], ['KINDS', 'object'],
      ['ok', 'function'], ['fail', 'function'], ['confidence', 'function'],
      ['clamp01', 'function'], ['nowIso', 'function'], ['stableId', 'function']
    ]
  },
  {
    file: 'main/bookintel/schema.js',
    exports: [['ensureBookIntelSchema', 'function'], ['hasFts', 'function'], ['VERSION', 'number']]
  },
  { file: 'main/bookintel/store.js', exports: [['createBookIntelStore', 'function']] },
  { file: 'main/bookintel/jobs.js', exports: [['createJobQueue', 'function']] },
  { file: 'main/bookintel/text.js', exports: [['createTextExtractor', 'function']] },
  {
    file: 'main/bookintel/index.js',
    exports: [['createBookIntel', 'function'], ['ensureBookIntelSchema', 'function']]
  }
];

// Backend feature modules: file -> exact factory name (API-MAP.md §4).
const FEATURE_FACTORIES = [
  ['scanner.js', 'createScannerService'],
  ['metadata.js', 'createMetadataService'],
  ['relations.js', 'createRelationsService'],
  ['dna.js', 'createDnaService'],
  ['structure.js', 'createStructureService'],
  ['passages.js', 'createPassagesService'],
  ['figures.js', 'createFiguresService'],
  ['equations.js', 'createEquationsService'],
  ['citations.js', 'createCitationsService'],
  ['analytics.js', 'createAnalyticsService'],
  ['compare.js', 'createCompareService'],
  ['backup.js', 'createBookIntelBackup'],
  ['telemetry.js', 'createBookIntelTelemetry'],
  ['queries.js', 'createBookIntelQueries']
];

// Modules that export plain functions rather than a service factory (API-MAP.md).
const FEATURE_PLAIN = [
  ['sanitize.js', ['sanitizeText', 'safeJson', 'stripDangerous', 'redactPaths', 'limit']],
  ['validators.js', ['validateScanInput', 'validateCorrection', 'validateSearchQuery', 'validateRelation', 'validateComparison']]
];

// Integration surface (AGENT-CONTRACT.md §6 / API-MAP.md §4).
const IPC_MODULE = {
  file: 'main/bookintel/ipc.js',
  exports: [['registerBookIntelIpc', 'function']]
};

// All bi_* tables and their contract columns (AGENT-CONTRACT.md §3).
// `text_hash` is included in bi_passages because schema.js's UNIQUE constraint
// uses it. Extra columns in the database are tolerated.
const EXPECTED_TABLES = {
  bi_documents: ['id', 'book_id', 'fingerprint', 'doc_type', 'language', 'scan_status',
    'scan_confidence', 'metadata_json', 'original_metadata_json', 'user_overrides_json',
    'version', 'scanned_at', 'updated_at'],
  bi_metadata_sources: ['id', 'document_id', 'field', 'value', 'source', 'reliability',
    'confidence', 'observed_at'],
  bi_relations: ['id', 'document_a', 'document_b', 'relation_type', 'confidence',
    'evidence_json', 'status', 'created_at', 'updated_at'],
  bi_book_dna: ['id', 'document_id', 'extracted_json', 'interpreted_json',
    'corrections_json', 'confidence', 'model_version', 'updated_at'],
  bi_structure_nodes: ['id', 'document_id', 'parent_id', 'kind', 'title', 'page_start',
    'page_end', 'order_index', 'level', 'confidence', 'evidence_json', 'summary', 'concepts_json'],
  bi_passages: ['id', 'document_id', 'node_id', 'page', 'kind', 'text', 'text_hash',
    'concepts_json', 'embedding', 'confidence'],
  bi_figures: ['id', 'document_id', 'page', 'node_id', 'kind', 'image_path', 'caption',
    'nearby_text', 'ocr_text', 'table_json', 'concepts_json', 'confidence'],
  bi_equations: ['id', 'document_id', 'page', 'node_id', 'kind', 'name', 'latex', 'mathml',
    'plain', 'variables_json', 'constants_json', 'units_json', 'assumptions_json',
    'context_text', 'confidence'],
  bi_citations: ['id', 'source_document_id', 'page', 'raw_text', 'target_type',
    'target_title', 'authors_json', 'year', 'doi', 'url', 'venue', 'external_id',
    'verified', 'match_confidence', 'resolved_json'],
  bi_citation_edges: ['id', 'citing_document_id', 'citation_id', 'context_page'],
  bi_reading_events: ['id', 'book_id', 'node_id', 'concept_key', 'event_type', 'page',
    'duration_ms', 'source', 'occurred_at'],
  bi_comparisons: ['id', 'kind', 'document_a', 'document_b', 'node_a', 'node_b',
    'result_json', 'saved_to_notebook', 'created_at', 'updated_at'],
  bi_jobs: ['id', 'type', 'document_id', 'status', 'progress', 'total', 'message',
    'payload_json', 'result_json', 'error', 'retry_count', 'idempotency_key',
    'created_at', 'updated_at'],
  bi_cache: ['key', 'value_json', 'expires_at'],
  bi_settings: ['key', 'value_json'],
  bi_meta: ['key', 'value_json'],
  bi_evidence: ['id', 'entity_type', 'entity_id', 'quote', 'source_location',
    'explanation', 'confidence']
};

// FTS5 is a progressive enhancement with a LIKE fallback, so it is reported
// as INFO rather than treated as a required table.
const OPTIONAL_TABLE = 'bi_passages_fts';

// Panel filenames and ids/orders (API-MAP.md "Renderer panels").
const PANELS = [
  ['scanner.js', 'scanner', 1],
  ['relations.js', 'relations', 2],
  ['dna.js', 'dna', 3],
  ['structure.js', 'structure', 4],
  ['passages.js', 'passages', 5],
  ['figures.js', 'figures', 6],
  ['equations.js', 'equations', 7],
  ['citations.js', 'citations', 8],
  ['analytics.js', 'analytics', 9],
  ['compare.js', 'compare', 10]
];

/* ------------------------------------------------------------------ *
 * Result plumbing
 * ------------------------------------------------------------------ */

function makeCheck(id, title) {
  return { id, title, status: 'PASS', passed: 0, failed: 0, detail: [] };
}

function add(check, ok, message) {
  check.detail.push(`${ok ? 'PASS' : 'FAIL'}  ${message}`);
  if (ok) check.passed += 1;
  else { check.failed += 1; check.status = 'FAIL'; }
  return ok;
}

function note(check, message) {
  check.detail.push(`INFO  ${message}`);
}

function guard(check, label, fn) {
  try { return fn(); }
  catch (err) {
    add(check, false, `${label}: unexpected error — ${errMessage(err)}`);
    return undefined;
  }
}

function errMessage(err) {
  if (err && err.message) return String(err.message);
  return String(err);
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function safeRequire(rel) {
  const abs = path.join(ROOT, rel);
  try { return { ok: true, value: require(abs) }; }
  catch (err) { return { ok: false, error: errMessage(err) }; }
}

function human(line) {
  if (!JSON_MODE) console.log(line);
}

/* ------------------------------------------------------------------ *
 * Bootstrap: use the ABI-matched Node when plain `node` cannot load the
 * native module. The child produces the complete output; the parent only
 * propagates its exit code.
 * ------------------------------------------------------------------ */

function electronExecutable() {
  if (process.env.BOOKINTEL_CHECK_ELECTRON) return process.env.BOOKINTEL_CHECK_ELECTRON;
  const candidates = [
    path.join(ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron'),
    path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron')
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function nativeUsable() {
  try {
    // Requiring the package alone is not enough: better-sqlite3 loads its
    // native binding in the Database constructor, which is where an ABI
    // mismatch actually surfaces.
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.close();
    return true;
  } catch (_) {
    return false;
  }
}

function maybeRespawn() {
  if (process.env.BOOKINTEL_CHECK_NATIVE === '1' ||
      process.env.BOOKINTEL_CHECK_REEXEC === '1' ||
      process.env.ELECTRON_RUN_AS_NODE === '1') return;
  if (nativeUsable()) return;

  const exe = electronExecutable();
  if (!exe) {
    RESPAWN_NOTE = 'better-sqlite3 could not be loaded by this Node and no Electron binary was found; ' +
      'run with ELECTRON_RUN_AS_NODE=1 <electron binary> tools/bookintel-check.js';
    return;
  }
  if (JSON_MODE) human(''); // keep stdout clean; the child owns --json output
  const result = spawnSync(exe, [__filename, ...process.argv.slice(2)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BOOKINTEL_CHECK_REEXEC: '1' },
    stdio: 'inherit'
  });
  if (result.error) {
    RESPAWN_NOTE = `Electron re-exec failed: ${errMessage(result.error)}`;
    return;
  }
  process.exit(result.status == null ? 1 : result.status);
}

/* ------------------------------------------------------------------ *
 * Check 1 — module loading and exact export names
 * ------------------------------------------------------------------ */

function checkModule(check, rel, expected) {
  if (!exists(rel)) {
    add(check, false, `${rel}: module file not found`);
    return;
  }
  const loaded = safeRequire(rel);
  if (!loaded.ok) {
    add(check, false, `${rel}: failed to load — ${loaded.error}`);
    return;
  }
  const mod = loaded.value || {};
  const problems = [];
  for (const [name, type] of expected) {
    const actual = mod[name];
    if (type === 'any') {
      if (actual === undefined) problems.push(`${name} missing`);
    } else if (typeof actual !== type) {
      problems.push(`${name} expected ${type}, got ${actual === undefined ? 'missing' : typeof actual}`);
    }
  }
  add(check, problems.length === 0,
    `${rel}: ${expected.length} expected export(s)${problems.length ? ' — ' + problems.join('; ') : ''}`);
}

function checkModules() {
  const check = makeCheck('modules', 'Kernel and feature module exports (exact API-MAP names)');
  guard(check, 'modules', () => {
    for (const spec of KERNEL_MODULES) checkModule(check, spec.file, spec.exports);
    for (const [file, factory] of FEATURE_FACTORIES) {
      checkModule(check, `main/bookintel/${file}`, [[factory, 'function']]);
    }
    for (const [file, names] of FEATURE_PLAIN) {
      checkModule(check, `main/bookintel/${file}`, names.map((name) => [name, 'function']));
    }
    checkModule(check, IPC_MODULE.file, IPC_MODULE.exports);
  });
  return check;
}

/* ------------------------------------------------------------------ *
 * Check 2 — in-memory schema
 * ------------------------------------------------------------------ */

function checkSchema() {
  const check = makeCheck('schema', 'In-memory bi_* schema and contract columns');
  let Database;
  try { Database = require('better-sqlite3'); }
  catch (err) {
    add(check, false, `cannot load better-sqlite3 — ${errMessage(err)}`);
    if (RESPAWN_NOTE) note(check, RESPAWN_NOTE);
    note(check, 'Preferred runner: ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron tools/bookintel-check.js');
    return check;
  }

  const schemaModule = safeRequire('main/bookintel/schema.js');
  if (!schemaModule.ok) {
    add(check, false, `main/bookintel/schema.js: failed to load — ${schemaModule.error}`);
    return check;
  }
  if (typeof schemaModule.value.ensureBookIntelSchema !== 'function') {
    add(check, false, 'main/bookintel/schema.js: ensureBookIntelSchema is not a function');
    return check;
  }

  let db = null;
  try {
    db = new Database(':memory:');
    guard(check, 'ensureBookIntelSchema', () => {
      const version = schemaModule.value.ensureBookIntelSchema(db);
      add(check, true, `ensureBookIntelSchema completed${version === undefined ? '' : ` (version ${version})`}`);
    });
    if (check.status === 'FAIL') return check;

    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map((row) => row.name);
    for (const [table, columns] of Object.entries(EXPECTED_TABLES)) {
      if (!names.includes(table)) {
        add(check, false, `table ${table}: missing`);
        continue;
      }
      const present = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
      const missing = columns.filter((column) => !present.includes(column));
      add(check, missing.length === 0,
        `table ${table}: ${columns.length} expected column(s)${missing.length ? ' — missing ' + missing.join(', ') : ''}`);
    }
    if (names.includes(OPTIONAL_TABLE)) note(check, `${OPTIONAL_TABLE}: present (FTS5 available)`);
    else note(check, `${OPTIONAL_TABLE}: absent — acceptable LIKE fallback per contract`);
  } catch (err) {
    add(check, false, `in-memory database check failed — ${errMessage(err)}`);
  } finally {
    if (db) { try { db.close(); } catch (_) { /* nothing to do */ } }
  }
  return check;
}

/* ------------------------------------------------------------------ *
 * Check 3 — contracts, envelopes, duplicate channels
 * ------------------------------------------------------------------ */

function duplicateValues(obj) {
  const seen = new Map();
  const duplicates = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (seen.has(value)) duplicates.push(`${seen.get(value)}=${key} ("${value}")`);
    else seen.set(value, key);
  }
  return duplicates;
}

function checkContracts() {
  const check = makeCheck('contracts', 'Contract maps CH / EVENTS / codes and channel uniqueness');
  guard(check, 'contracts', () => {
    const loaded = safeRequire('main/bookintel/contracts.js');
    if (!loaded.ok) {
      add(check, false, `main/bookintel/contracts.js: failed to load — ${loaded.error}`);
      return;
    }
    const C = loaded.value || {};
    const maps = {};
    for (const name of ['CH', 'EVENTS', 'codes']) {
      const value = C[name];
      const ok = !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
      maps[name] = ok ? value : {};
      add(check, ok, `C.${name}: ${ok ? Object.keys(value).length + ' entry map' : 'missing or empty map'}`);
      if (ok) {
        add(check, Object.isFrozen(value), `C.${name} is frozen`);
        const bad = Object.entries(value).filter(([, v]) => typeof v !== 'string' || !v.trim());
        add(check, bad.length === 0, `C.${name} values are non-empty strings${bad.length ? ' — bad: ' + bad.map(([k]) => k).join(', ') : ''}`);
      }
    }

    const chDuplicates = duplicateValues(maps.CH);
    add(check, chDuplicates.length === 0,
      `no duplicated CH channel strings${chDuplicates.length ? ' — ' + chDuplicates.join(', ') : ''}`);
    const chValues = new Set(Object.values(maps.CH));
    const collisions = Object.entries(maps.EVENTS)
      .filter(([, value]) => chValues.has(value)).map(([key, value]) => `${key} ("${value}")`);
    // invoke channels and broadcast events are separate IPC mechanisms, so a
    // shared string is legal; surface it as information, not a failure.
    note(check, collisions.length
      ? `CH/EVENTS names shared across mechanisms (allowed): ${collisions.join(', ')}`
      : 'no CH/EVENTS names shared across mechanisms');
    const codeDuplicates = duplicateValues(maps.codes);
    add(check, codeDuplicates.length === 0,
      `no duplicated error codes${codeDuplicates.length ? ' — ' + codeDuplicates.join(', ') : ''}`);
    const badPrefix = Object.entries(maps.CH)
      .filter(([, value]) => typeof value === 'string' && !value.startsWith('bookintel:'))
      .map(([key]) => key);
    add(check, badPrefix.length === 0,
      `CH values use the bookintel: namespace${badPrefix.length ? ' — bad: ' + badPrefix.join(', ') : ''}`);

    // Cheap behavioural smoke tests of the envelope helpers.
    try {
      const ok = typeof C.ok === 'function' ? C.ok({ probe: 1 }) : null;
      add(check, !!ok && ok.ok === true && !!ok.data && ok.data.probe === 1 &&
        !!ok.meta && typeof ok.meta.at === 'string', 'C.ok returns the expected envelope');
      const fail = typeof C.fail === 'function' ? C.fail('INVALID_INPUT', 'probe') : null;
      add(check, !!fail && fail.ok === false && !!fail.error &&
        typeof fail.error.code === 'string' && typeof fail.error.retryable === 'boolean',
        'C.fail returns the expected envelope');
      add(check, typeof C.clamp01 === 'function' && C.clamp01(-1) === 0 && C.clamp01(2) === 1,
        'C.clamp01 bounds values to 0..1');
      add(check, typeof C.confidence === 'function' && (() => {
        const v = C.confidence([1, 0.5], [1, 1]);
        return typeof v === 'number' && v >= 0 && v <= 1;
      })(), 'C.confidence returns a number in 0..1');
      add(check, typeof C.stableId === 'function' && C.stableId('a', 'b') === C.stableId('a', 'b'),
        'C.stableId is deterministic');
    } catch (err) {
      add(check, false, `contract helper smoke test threw — ${errMessage(err)}`);
    }
  });
  return check;
}

/* ------------------------------------------------------------------ *
 * Check 4 — renderer panels
 * ------------------------------------------------------------------ */

function checkPanels() {
  const check = makeCheck('panels', 'Renderer panel files and registerPanel calls');
  guard(check, 'panels', () => {
    const registerCall = /\b(?:window\s*\.\s*)?BookIntel\s*\.\s*registerPanel\s*\(/;
    for (const [file, id, order] of PANELS) {
      const rel = `renderer/bookintel/${file}`;
      if (!exists(rel)) {
        add(check, false, `${rel}: panel file not found (expected id "${id}", order ${order})`);
        continue;
      }
      let source;
      try { source = fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
      catch (err) { add(check, false, `${rel}: cannot read file — ${errMessage(err)}`); continue; }
      add(check, registerCall.test(source),
        `${rel}: ${registerCall.test(source) ? 'BookIntel.registerPanel call found' : 'no BookIntel.registerPanel call found'}`);
    }
  });
  return check;
}

/* ------------------------------------------------------------------ *
 * Report
 * ------------------------------------------------------------------ */

function report(checks) {
  const passed = checks.reduce((n, c) => n + c.passed, 0);
  const failed = checks.reduce((n, c) => n + c.failed, 0);
  const status = failed === 0 ? 'PASS' : 'FAIL';
  const result = {
    tool: 'bookintel-check',
    version: 1,
    status,
    passed,
    failed,
    checks,
    environment: {
      node: process.version,
      electronAsNode: process.env.ELECTRON_RUN_AS_NODE === '1',
      respawned: process.env.BOOKINTEL_CHECK_REEXEC === '1',
      root: ROOT
    }
  };

  if (JSON_MODE) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  human('Book Intelligence — Batch 4 verification');
  for (const check of checks) {
    human('');
    human(`[${check.status}] ${check.title}  (${check.passed} pass / ${check.failed} fail)`);
    for (const line of check.detail) human('  ' + line);
  }
  human('');
  human(`${status}  ${passed} check(s) passed, ${failed} failed`);
  return result;
}

function main() {
  maybeRespawn();
  if (UNKNOWN_ARGS.length && !JSON_MODE) {
    console.log(`INFO  ignoring unrecognised argument(s): ${UNKNOWN_ARGS.join(' ')}`);
  }
  const checks = [checkModules(), checkSchema(), checkContracts(), checkPanels()];
  const result = report(checks);
  process.exitCode = result.status === 'PASS' ? 0 : 1;
}

try {
  main();
} catch (err) {
  // Absolute last-resort guard: even a catastrophic failure must produce a
  // readable FAIL summary and a non-zero exit code, never an uncaught crash.
  const message = errMessage(err);
  if (JSON_MODE) {
    console.log(JSON.stringify({
      tool: 'bookintel-check', version: 1, status: 'FAIL', passed: 0, failed: 1,
      fatal: message, checks: [], environment: { node: process.version }
    }, null, 2));
  } else {
    console.log(`FAIL  bookintel-check crashed: ${message}`);
  }
  process.exitCode = 1;
}
