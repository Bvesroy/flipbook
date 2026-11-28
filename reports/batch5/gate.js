#!/usr/bin/env node
/*
 * Flipbook Batch 5 — deterministic, fail-closed quality gate.
 *
 * Run during integration (missing feature modules are PENDING, not failures):
 *   node reports/batch5/gate.js
 *
 * Run as the final gate (every PENDING is promoted to FAIL):
 *   node reports/batch5/gate.js --final
 *
 * Machine-only output:
 *   node reports/batch5/gate.js --json
 *
 * Exit code is 1 on any FAIL / BLOCKER, and (in --final mode) on any PENDING.
 * The gate never writes outside reports/batch5/: the JSON summary is emitted on
 * stdout. No shell globstar is used; the test-file glob is expanded in JS.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const FINAL = process.argv.includes('--final');
const JSON_ONLY = process.argv.includes('--json');
const MODE = FINAL ? 'final' : 'integration';

const BASELINE_FILE = path.join(REPO, 'renderer', 'tabs', 'document-pane.js');
const BASELINE_SHA256 = 'f24fb054f0f6c6dcbb691cbc8aea386004dcf6361064857f152e29541daf7c38';

const FEATURES = [
  { key: 'workspace-tabs', n: 41 },
  { key: 'split-view', n: 42 },
  { key: 'drawing-studio', n: 43 },
  { key: 'sticky-notes', n: 44 },
  { key: 'selection-toolbar', n: 45 },
  { key: 'cross-links', n: 46 },
  { key: 'ai-assistant', n: 47 },
  { key: 'bookmarks', n: 48 },
  { key: 'handwriting', n: 49 },
  { key: 'reading-trails', n: 50 }
];

const CHECK_ROOTS = ['main/batch5', 'renderer/batch5', 'test/batch5'];
const TEST_ROOT = path.join(REPO, 'test', 'batch5');

const results = [];
const notes = [];
let testRun = null;

function add(id, status, detail, extra) {
  results.push(Object.assign({ id, status, detail }, extra || {}));
}

/* ---- helpers ------------------------------------------------------------ */

function exists(p) {
  try {
    fs.accessSync(p, fs.constants.F_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (_) {
    return false;
  }
}

// Recursive JS-side expansion of "<dir>/**/*" with suffix filtering.
// Stable sort keeps output deterministic across runs and filesystems.
function walk(dir, suffix) {
  const out = [];
  if (!isDir(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const here = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(here, { withFileTypes: true });
    } catch (e) {
      notes.push(`WARN unreadable directory ${path.relative(REPO, here)}: ${e.message}`);
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(here, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile() && (!suffix || ent.name.endsWith(suffix))) out.push(full);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

const rel = (p) => path.relative(REPO, p).split(path.sep).join('/');

// A check about a not-yet-landed artifact is PENDING during integration and
// FAIL in the final gate. Everything else is always graded as-is.
function availability(statusWhenMissing, id, detail, extra) {
  if (statusWhenMissing === 'PENDING' && !FINAL) {
    add(id, 'PENDING', detail + ' [PENDING during integration; FAIL under --final]', extra);
    return false;
  }
  add(id, 'FAIL', detail + (statusWhenMissing === 'PENDING' ? ' [missing at final gate]' : ''), extra);
  return false;
}

/* ---- (a) per-feature structure ------------------------------------------ */

function checkStructure() {
  for (const f of FEATURES) {
    const mainIndex = path.join(REPO, 'main', 'batch5', f.key, 'index.js');
    const rendererRoot = path.join(REPO, 'renderer', 'batch5', f.key);
    const testRoot = path.join(TEST_ROOT, f.key);

    if (exists(mainIndex)) {
      add(`structure/${f.key}/main-index`, 'PASS', `exists: ${rel(mainIndex)}`);
    } else {
      availability('PENDING', `structure/${f.key}/main-index`,
        `missing: ${rel(mainIndex)}`);
    }

    const rendererJs = isDir(rendererRoot) ? walk(rendererRoot, '.js') : [];
    if (rendererJs.length) {
      add(`structure/${f.key}/renderer-js`, 'PASS',
        `${rendererJs.length} JS file(s): ${rendererJs.map(rel).join(', ')}`,
        { files: rendererJs.map(rel) });
    } else {
      availability('PENDING', `structure/${f.key}/renderer-js`,
        `no .js under ${rel(rendererRoot)}/** (renderer dir ${isDir(rendererRoot) ? 'exists' : 'absent'})`);
    }

    const featureTests = isDir(testRoot) ? walk(testRoot, '.test.js') : [];
    if (featureTests.length) {
      add(`structure/${f.key}/tests`, 'PASS',
        `${featureTests.length} test file(s): ${featureTests.map(rel).join(', ')}`,
        { files: featureTests.map(rel) });
    } else {
      availability('PENDING', `structure/${f.key}/tests`,
        `no *.test.js under ${rel(testRoot)}/** (CONTRACT §7 requires one per feature)`);
    }
  }
}

/* ---- (b) syntax check ---------------------------------------------------- */

function checkSyntax() {
  const files = [];
  for (const root of CHECK_ROOTS) files.push(...walk(path.join(REPO, root), '.js'));
  add('syntax/file-count', 'PASS', `${files.length} .js file(s) discovered under ${CHECK_ROOTS.join(', ')}`,
    { files: files.map(rel) });

  let failures = 0;
  for (const file of files) {
    const r = spawnSync(process.execPath, ['--check', file], {
      cwd: REPO, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024
    });
    if (r.error) {
      add(`syntax/${rel(file)}`, 'FAIL', `spawn error: ${r.error.message}`);
      failures++;
    } else if (r.status !== 0) {
      add(`syntax/${rel(file)}`, 'FAIL', `node --check exit ${r.status}`,
        { stdout: (r.stdout || '').trim(), stderr: (r.stderr || '').trim() });
      failures++;
    }
  }
  if (!failures) add('syntax/all', 'PASS', `node --check clean on all ${files.length} file(s)`);
  else add('syntax/all', 'FAIL', `${failures} file(s) failed node --check`);
}

/* ---- (c) tests ----------------------------------------------------------- */

// Classify a failed TAP test block. Missing modules are expected while the
// swarm is still landing them; a native ABI mismatch is an environment block;
// everything else is a real assertion failure and is graded FAIL in all modes.
function classifyFailure(block) {
  if (/IMPLEMENTATION NOT PRESENT YET|MODULE_NOT_FOUND|module not available yet|not present yet/i.test(block)) {
    return { status: 'PENDING', reason: 'feature module not landed yet' };
  }
  if (/ERR_DLOPEN_FAILED|NODE_MODULE_VERSION|was compiled against a different Node\.js version/i.test(block)) {
    return { status: 'PENDING', reason: 'native module ABI mismatch (environment, not source)' };
  }
  return { status: 'FAIL', reason: 'genuine assertion / runtime failure' };
}

function checkTests() {
  // JS-side equivalent of test/batch5/**/*.test.js (zero or more subdirs).
  const files = walk(TEST_ROOT, '.test.js');
  if (!files.length) {
    availability('PENDING', 'tests/run', `no test files match test/batch5/**/*.test.js`);
    testRun = { command: [process.execPath, '--test', '<no files>'], files: [], exitCode: null,
      tests: 0, pass: 0, fail: 0, skipped: 0, failuresRaw: [] };
    return;
  }
  const args = ['--test', ...files];
  const r = spawnSync(process.execPath, args, {
    cwd: REPO, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
  });
  const stdout = r.stdout || '';
  const stderr = r.stderr || '';

  // Node >=20 prints "ℹ pass N"; older/classic TAP prints "# pass N".
  const num = (a, b) => {
    const m = stdout.match(new RegExp(`^(?:ℹ|#)\\s+${a}\\s+(\\d+)`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const tap = {
    tests: num('tests'), pass: num('pass'), fail: num('fail'),
    skipped: num('skipped'), cancelled: num('cancelled'), duration_ms: num('duration_ms')
  };

  // Split the "✖ failing tests:" detail section into one block per test.
  const failuresRaw = [];
  const marker = stdout.indexOf('✖ failing tests:');
  if (marker !== -1) {
    const detail = stdout.slice(marker + '✖ failing tests:'.length);
    for (const chunk of detail.split(/^test at /m).slice(1)) {
      const lines = chunk.split('\n');
      const at = lines[0].trim();
      const titleLine = (lines.find((l) => /^✖\s/.test(l)) || '✖ <unparsed>').trim();
      const title = titleLine.replace(/^✖\s*/, '').replace(/\s+\([\d.]+ms\)\s*$/, '');
      const firstError = (lines.find((l) => /^\s*(Error|AssertionError|TypeError|RangeError)/.test(l)) || '').trim();
      const verdict = classifyFailure(chunk);
      failuresRaw.push({ at, title, firstError, reason: verdict.reason, verdict: verdict.status });
      add(`tests/failure/${at}`, verdict.status,
        `${title} — ${verdict.reason}${firstError ? ` :: ${firstError}` : ''}`);
    }
  }

  testRun = {
    command: [process.execPath, ...args].join(' '),
    files: files.map(rel),
    exitCode: r.status,
    tap,
    failuresRaw,
    stdoutSha256: crypto.createHash('sha256').update(stdout).digest('hex'),
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: Buffer.byteLength(stderr),
    spawnError: r.error ? r.error.message : null
  };

  const genuine = failuresRaw.filter((f) => f.verdict === 'FAIL').length;
  const blocked = failuresRaw.filter((f) => f.verdict === 'PENDING').length;
  const label = `node --test exit ${r.status} over ${files.length} file(s); ` +
    `tests=${tap.tests} pass=${tap.pass} fail=${tap.fail} skipped=${tap.skipped}; ` +
    `genuine=${genuine} pending/abi-blocked=${blocked}`;

  if (r.error) {
    add('tests/run', 'FAIL', `spawn error: ${r.error.message}`);
  } else if (genuine > 0) {
    add('tests/run', 'FAIL', label);
  } else if (r.status !== 0 && blocked > 0 && !FINAL) {
    add('tests/run', 'PENDING', label + ' [all failures are missing-module or ABI-blocked; FAIL under --final]');
  } else if (r.status !== 0) {
    add('tests/run', 'FAIL', label + ' [unclassified non-zero exit]');
  } else {
    add('tests/run', 'PASS', label);
  }

  if (/ERR_DLOPEN_FAILED|NODE_MODULE_VERSION/.test(stdout)) {
    notes.push('Native ABI mismatch: better-sqlite3 .node was built for a different NODE_MODULE_VERSION than plain `node`. Under plain `node --test`, DB-backed tests cannot load. Fix by operator-side rebuild or running the suite under the matching Electron ABI; the gate does not mutate node_modules.');
  }
}

/* ---- (d)+(e) sacred page-turn file -------------------------------------- */

function checkDocumentPane() {
  let buf;
  try {
    buf = fs.readFileSync(BASELINE_FILE);
  } catch (e) {
    add('pageturn/read', 'BLOCKER', `cannot read ${rel(BASELINE_FILE)}: ${e.message}`);
    return;
  }
  const src = buf.toString('utf8');

  // (e) SHA-256 drift is always a BLOCKER, in every mode.
  const actual = crypto.createHash('sha256').update(buf).digest('hex');
  const hashMatch = actual === BASELINE_SHA256;
  add('pageturn/sha256', hashMatch ? 'PASS' : 'BLOCKER',
    hashMatch
      ? `${rel(BASELINE_FILE)} matches pre-swarm baseline`
      : `HASH DRIFT: expected ${BASELINE_SHA256}, got ${actual}`,
    { expected: BASELINE_SHA256, actual, match: hashMatch });

  // (d) Static invariant checks. Whitespace-tolerant; no file is modified.
  const checks = [
    ['showCover-false', /\bshowCover\s*:\s*false\b/, 'showCover: false'],
    ['flip-slow-900', /\bslow\s*:\s*900\b/, 'slow: 900'],
    ['flip-normal-500', /\bnormal\s*:\s*500\b/, 'normal: 500'],
    ['flip-quick-360', /\bquick\s*:\s*360\b/, 'quick: 360'],
    ['flip-instant-160', /\binstant\s*:\s*160\b/, 'instant: 160'],
    ['view-modes', /\bVIEW_MODES\b[\s\S]{0,160}?\[\s*'book'\s*,\s*'single'\s*,\s*'double'\s*,\s*'scroll'\s*,\s*'grid'\s*\]/,
      "VIEW_MODES = ['book','single','double','scroll','grid']"],
    ['st-pageflip', /\bnew\s+St\.PageFlip\s*\(/, 'new St.PageFlip(...) construction']
  ];
  for (const [id, re, label] of checks) {
    const ok = re.test(src);
    add(`pageturn/invariant/${id}`, ok ? 'PASS' : 'BLOCKER',
      `${label} ${ok ? 'present' : 'MISSING in ' + rel(BASELINE_FILE)}`);
  }
}

/* ---- drive --------------------------------------------------------------- */

function main() {
  checkStructure();
  checkSyntax();
  checkTests();
  checkDocumentPane();

  const counts = { PASS: 0, FAIL: 0, BLOCKER: 0, PENDING: 0 };
  for (const r of results) counts[r.status] = (counts[r.status] || 0) + 1;

  const hardFailure = counts.FAIL > 0 || counts.BLOCKER > 0;
  const finalPendingFailure = FINAL && counts.PENDING > 0;
  const status = (hardFailure || finalPendingFailure) ? 'FAIL' : 'PASS';
  const exitCode = status === 'FAIL' ? 1 : 0;

  const summary = {
    schema: 'flipbook-batch5-quality-gate/1',
    generatedAt: new Date().toISOString(),
    repo: REPO,
    mode: MODE,
    final: FINAL,
    status,
    exitCode,
    counts,
    checks: results,
    testRun,
    notes
  };

  if (JSON_ONLY) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
    return exitCode;
  }

  const lines = [];
  lines.push(`Flipbook Batch 5 quality gate — mode=${MODE}`);
  lines.push(`repo: ${REPO}`);
  lines.push('');
  for (const r of results) {
    lines.push(`[${r.status.padEnd(7)}] ${r.id} — ${r.detail}`);
  }
  if (testRun && testRun.tap) {
    lines.push('');
    lines.push('--- node --test aggregate (verbatim TAP counters) ---');
    for (const k of ['tests', 'pass', 'fail', 'skipped', 'cancelled', 'duration_ms']) {
      if (testRun.tap[k] !== null) lines.push(`ℹ ${k} ${testRun.tap[k]}`);
    }
    lines.push(`stdout sha256=${testRun.stdoutSha256} bytes=${testRun.stdoutBytes} stderrBytes=${testRun.stderrBytes}`);
  }
  if (testRun && testRun.failuresRaw && testRun.failuresRaw.length) {
    lines.push('--- failing tests (verbatim titles, classified) ---');
    for (const f of testRun.failuresRaw) {
      lines.push(`[${f.verdict.padEnd(7)}] ${f.at} :: ${f.title} :: ${f.reason}`);
    }
  }
  for (const n of notes) lines.push(`[NOTE] ${n}`);
  lines.push('');
  lines.push(`counts: PASS=${counts.PASS} FAIL=${counts.FAIL} BLOCKER=${counts.BLOCKER} PENDING=${counts.PENDING}`);
  lines.push(`GATE ${status} (exit ${exitCode})`);
  lines.push('--- JSON SUMMARY ---');
  process.stdout.write(lines.join('\n') + '\n' + JSON.stringify(summary, null, 2) + '\n');
  return exitCode;
}

try {
  process.exitCode = main();
} catch (e) {
  // Fail closed if the gate itself breaks.
  const err = {
    schema: 'flipbook-batch5-quality-gate/1',
    status: 'FAIL', exitCode: 1,
    fatal: (e && e.stack) || String(e)
  };
  process.stdout.write(JSON.stringify(err, null, 2) + '\n');
  process.exitCode = 1;
}
