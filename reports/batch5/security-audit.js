#!/usr/bin/env node
/* ============================================================================
   Batch 5 — static security audit (READ-ONLY, dependency-free, Node built-ins).

   Scans ONLY:
     main/batch5/**      (main-process feature code)
     renderer/batch5/**  (browser IIFE feature code)

   Emits ONE JSON object to stdout (pretty printed). All diagnostics go to
   stderr. Never writes to the repository. Never executes audited code.

   EXIT CODES (fail-closed):
     0  scan completed, zero findings
     1  scan completed, one or more findings
     2  INCOMPLETE / FAIL-CLOSED: a target root was missing, empty, unreadable,
        contained a skipped symlink, or the scanner hit an internal error.
        A code 2 result must NEVER be read as "clean"; re-run after the tree
        is complete. JSON still contains every finding gathered so far.

   Regex-based heuristic, not an AST analysis. See reports/batch5/security.md
   for the documented false-positive / false-negative surface.
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const TOOL = 'batch5-security-audit';
const VERSION = 1;
const SCRIPT_DIR = __dirname;
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..');

const ROOTS = [
  { rel: 'main/batch5', kind: 'main' },
  { rel: 'renderer/batch5', kind: 'renderer' }
];

const RULES = [
  { id: 'R1', name: 'INNERHTML_NON_LITERAL', description: 'innerHTML / el({html}) / document.write with a non-literal RHS (DOM injection sink).' },
  { id: 'R2', name: 'EVAL_CALL', description: 'eval(...) anywhere in a Batch 5 module.' },
  { id: 'R3', name: 'NEW_FUNCTION', description: 'new Function(...) anywhere in a Batch 5 module.' },
  { id: 'R4', name: 'CHILD_PROCESS', description: 'child_process reference (renderer would be a sandbox-escape attempt).' },
  { id: 'R5', name: 'RENDERER_NODE_REQUIRE', description: 'require(...) in renderer code; require(fs) is HIGH (renderer must be a browser IIFE).' },
  { id: 'R6', name: 'SQL_STRING_CONCAT', description: 'SQL keyword text combined with + concatenation or ${} interpolation.' },
  { id: 'R7', name: 'IPC_CHANNEL_OUTSIDE_PREFIX', description: 'ipcMain.handle channel that is not a literal batch5:<feature>:<op> string.' },
  { id: 'R8', name: 'UNESCAPED_QUOTE_NOTE', description: 'quote/note field rendered through an HTML sink without escapeHtml/esc/textContent.' },
  { id: 'R9', name: 'SCAN_PRECONDITION', description: 'Operational precondition not met (missing registry, empty root, skipped symlink).' }
];

const findings = [];
const rootsReport = [];
let incomplete = false;

function relFrom(abs) {
  return path.relative(REPO_ROOT, abs).split(path.sep).join('/');
}

function addFinding(rule, severity, file, line, match, recommendation, extra) {
  const f = {
    rule,
    severity,
    file: String(file).replace(/\\/g, '/'),
    line: line == null ? null : line,
    match: String(match == null ? '' : match).trim().slice(0, 240),
    recommendation: String(recommendation)
  };
  if (extra && typeof extra === 'object') Object.assign(f, extra);
  findings.push(f);
}

function compareNames(a, b) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function collectJsFiles(absRoot, out) {
  const entries = fs.readdirSync(absRoot, { withFileTypes: true }).sort(compareNames);
  for (const entry of entries) {
    const abs = path.join(absRoot, entry.name);
    if (entry.isSymbolicLink()) {
      let target = '<unreadable>';
      try { target = fs.readlinkSync(abs); } catch (_) { /* fail closed below */ }
      addFinding('R9', 'INFO', relFrom(abs), null, 'symlink -> ' + target,
        'Scanner skips symlinks. Audit the target manually or replace with a regular file before trusting a clean result.',
        { variant: 'SYMLINK_SKIPPED', incomplete: true });
      incomplete = true;
      continue;
    }
    if (entry.isDirectory()) collectJsFiles(abs, out);
    else if (entry.isFile() && /\.js$/.test(entry.name)) out.push(abs);
  }
}

/* Extract template literal bodies (including multi-line ones) with a small
   state machine so a template split across lines is still checked. Comments
   and single/double quoted strings are ignored. Nested backticks inside ${}
   are a known limitation (documented in the report). */
function extractTemplates(text) {
  const out = [];
  let state = 'code';
  let line = 1;
  let startLine = 1;
  let buf = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; i++; }
      else if (c === '/' && n === '*') { state = 'block'; i++; }
      else if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') { state = 'template'; buf = ''; startLine = line; }
      else if (c === '\n') line++;
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; line++; }
    } else if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; i++; }
      else if (c === '\n') line++;
    } else if (state === 'sq' || state === 'dq') {
      if (c === '\\') { i++; if (text[i] === '\n') line++; }
      else if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"')) state = 'code';
      else if (c === '\n') line++;
    } else if (state === 'template') {
      if (c === '\\') { buf += c; i++; if (text[i] === '\n') { buf += text[i]; line++; } continue; }
      if (c === '`') { out.push({ startLine: startLine, content: buf }); state = 'code'; }
      else { buf += c; if (c === '\n') line++; }
    }
  }
  return out;
}

/* Statement-shaped SQL only. Bare words such as WHERE / VALUES / "Select step"
   produce too many false positives on renderer UI labels. */
const SQL_RE = /\b(?:SELECT\b[^;]{0,300}?\bFROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+[A-Za-z_][\w.]*\s+SET\b|\bDELETE\s+FROM\b|\bREPLACE\s+INTO\b|\bCREATE\s+TABLE\b|\bDROP\s+TABLE\b|\bALTER\s+TABLE\b)/i;
const CONCAT_RE = /\+\s*(?:['"`]|[A-Za-z_$(])|(?:['"`])\s*\+|\$\{/;
const SINK_RE = /\binnerHTML\s*=|\bhtml\s*:|\bdocument\s*\.\s*write\s*\(/;
const QUOTE_NOTE_RE = /\b(?:quote|note)\b/i;
const ESCAPE_RE = /(?:escapeHtml|\besc\s*\(|textContent|createTextNode)/;

function hasSql(s) { return SQL_RE.test(s); }

function scanFile(abs, kind) {
  const rel = relFrom(abs);
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.split(/\r?\n/);
  const sqlTemplateLines = new Set();

  // Multi-line / single-line template SQL interpolation.
  for (const tpl of extractTemplates(text)) {
    if (hasSql(tpl.content) && tpl.content.indexOf('${') !== -1) {
      sqlTemplateLines.add(tpl.startLine);
      addFinding('R6', 'HIGH', rel, tpl.startLine,
        tpl.content.replace(/\s+/g, ' '),
        'Use better-sqlite3 parameter placeholders (?) and bind values as an array/object; never interpolate into SQL text.',
        { variant: 'template-interpolation' });
    }
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const ln = idx + 1;
    const trimmed = line.trim();
    const isComment = /^(?:\/\/|\/\*|\*|$)/.test(trimmed);

    // R1 — HTML injection sinks.
    let m = /\binnerHTML\s*=(?!=)/.exec(line);
    if (m) {
      const rhs = line.slice(m.index + m[0].length).trim();
      const staticLiteral = (/^['"]/.test(rhs) && !/\+\s*|\$\{/.test(rhs)) ||
        (/^`[^`]*`$/.test(rhs) && rhs.indexOf('${') === -1);
      if (!staticLiteral) {
        addFinding('R1', 'HIGH', rel, ln, trimmed,
          'Use textContent / createTextNode / Batch5Util.escapeHtml for runtime data. Never assign a non-literal value to innerHTML.',
          { variant: 'innerHTML-assignment' });
      }
    }
    m = /\bhtml\s*:\s*([^,}\]]+)/.exec(line);
    if (m && !isComment && kind === 'renderer' && !/^\d+$/.test(m[1].trim())) {
      const rhs = m[1].trim();
      const staticLiteral = /^['"`]/.test(rhs) && !/\+\s*|\$\{/.test(rhs);
      if (!staticLiteral) {
        addFinding('R1', 'MEDIUM', rel, ln, trimmed,
          'Batch5Util.el({html}) writes innerHTML. Use {text: value} for untrusted quote/note values or pre-escape with escapeHtml().',
          { variant: 'el-html-attr' });
      }
    }
    if (/\bdocument\s*\.\s*write\s*\(/.test(line)) {
      addFinding('R1', 'HIGH', rel, ln, trimmed,
        'document.write is forbidden by contract §3; build DOM nodes with Batch5Util.el instead.',
        { variant: 'document-write' });
    }

    // R2 — eval.
    if (/\beval\s*\(/.test(line)) {
      addFinding('R2', 'HIGH', rel, ln, trimmed,
        'Remove eval; parse structured data with JSON.parse or a schema validator (zod).');
    }

    // R3 — new Function.
    if (/\bnew\s+Function\s*\(/.test(line)) {
      addFinding('R3', 'HIGH', rel, ln, trimmed,
        'Remove dynamic code generation; use static handlers or JSON.parse.');
    }

    // R4 — child_process.
    if (/\bchild_process\b/.test(line)) {
      addFinding('R4', kind === 'renderer' ? 'HIGH' : 'MEDIUM', rel, ln, trimmed,
        'Batch 5 modules must not spawn processes. If a pre-existing service is required, call it through the documented ctx/bridge instead.',
        { variant: kind === 'renderer' ? 'renderer-child-process' : 'main-child-process' });
    }

    // R5 — require() in renderer (browser IIFE contract).
    if (kind === 'renderer' && /\brequire\s*\(/.test(line)) {
      const rm = /require\s*\(\s*['"](?:node:)?([a-z_]+)['"]\s*\)/i.exec(line);
      const mod = rm ? rm[1].toLowerCase() : '';
      const isFs = mod === 'fs';
      addFinding('R5', isFs ? 'HIGH' : 'MEDIUM', rel, ln, trimmed,
        isFs
          ? "require('fs') in the renderer is a sandbox escape attempt; move file I/O behind the preload bridge."
          : 'Renderer modules are browser IIFEs with no build step; remove require() and use window.Batch5Util / ctx.bridge.',
        { variant: isFs ? 'renderer-fs-require' : 'renderer-require', module: mod || '<dynamic>' });
    }

    // R6 — string-concatenated SQL (single-line form).
    if (!isComment && hasSql(line) && CONCAT_RE.test(line)) {
      addFinding('R6', 'HIGH', rel, ln, trimmed,
        'Parameterize the query: db.prepare("... WHERE x = ?").run(value); never concatenate caller data into SQL.',
        { variant: 'line-concat' });
    }

    // R7 — IPC channel whitelist boundary.
    if (kind === 'main' && /\bipcMain\s*\.\s*handle\s*\(/.test(line)) {
      const cm = /\bipcMain\s*\.\s*handle\s*\(\s*(['"`])([^'"`]+)\1/.exec(line);
      if (cm) {
        if (cm[2].indexOf('batch5:') !== 0) {
          addFinding('R7', 'HIGH', rel, ln, trimmed,
            'Channel must be a literal batch5:<feature>:<op> string (contract §2). Rename it and grep for duplicate registrations.',
            { variant: 'bad-prefix', channel: cm[2] });
        }
      } else {
        addFinding('R7', 'MEDIUM', rel, ln, trimmed,
          'Dynamic ipcMain.handle channel cannot be prefix-verified statically; register a literal batch5: channel via contracts.channel().',
          { variant: 'dynamic-channel' });
      }
    }

    // R8 — quote/note rendered into an HTML sink on the same line.
    if (SINK_RE.test(line) && QUOTE_NOTE_RE.test(line)) {
      const ctx = lines.slice(Math.max(0, idx - 2), Math.min(lines.length, idx + 3)).join('\n');
      if (!ESCAPE_RE.test(ctx)) {
        addFinding('R8', 'HIGH', rel, ln, trimmed,
          'Escape the quote/note value with Batch5Util.escapeHtml() or render it with textContent before inserting into the DOM.',
          { variant: 'same-line-sink' });
      }
    }
  }

  // R8 — file-level fallback: quote/note fields present, HTML sink present,
  // no escaping helper anywhere in the file.
  if (QUOTE_NOTE_RE.test(text) && SINK_RE.test(text) && !/(?:escapeHtml|\besc\s*\()/.test(text)) {
    let firstSink = 1;
    for (let i = 0; i < lines.length; i++) {
      if (SINK_RE.test(lines[i])) { firstSink = i + 1; break; }
    }
    addFinding('R8', 'MEDIUM', rel, firstSink, 'quote/note field + HTML sink + no escapeHtml in file',
      'Add Batch5Util.escapeHtml() at the quote/note render boundary or switch the sink to textContent.',
      { variant: 'file-level-no-escape' });
  }
}

function safeRun() {
  for (const root of ROOTS) {
    const absRoot = path.join(REPO_ROOT, root.rel);
    const entry = { path: root.rel, exists: false, kind: root.kind, jsFiles: 0, status: 'not-scanned' };
    if (!fs.existsSync(absRoot)) {
      entry.status = 'missing';
      rootsReport.push(entry);
      addFinding('R9', 'HIGH', root.rel, null, 'target root does not exist',
        'Create the directory or re-run the audit when the Batch 5 feature modules have landed; a missing root is not a clean scan.',
        { variant: 'ROOT_MISSING', incomplete: true });
      incomplete = true;
      continue;
    }
    entry.exists = true;
    const files = [];
    try {
      collectJsFiles(absRoot, files);
    } catch (err) {
      entry.status = 'read-error';
      rootsReport.push(entry);
      addFinding('R9', 'HIGH', root.rel, null, String(err && err.message ? err.message : err),
        'Fix filesystem access and re-run; partial scans are never treated as clean.',
        { variant: 'ROOT_READ_ERROR', incomplete: true });
      incomplete = true;
      continue;
    }
    files.sort();
    entry.jsFiles = files.length;
    if (files.length === 0) {
      entry.status = 'empty';
      rootsReport.push(entry);
      addFinding('R9', 'MEDIUM', root.rel, null, 'no .js files under target root',
        'An empty root verifies nothing. Re-run after feature modules land.',
        { variant: 'ROOT_EMPTY', incomplete: true });
      incomplete = true;
      continue;
    }
    for (const abs of files) scanFile(abs, root.kind);
    entry.status = 'scanned';
    rootsReport.push(entry);
  }

  // Op-whitelist precondition: the registry is where the batch5:call op
  // whitelist lives (contract §2/§4). Without it the bridge cannot be audited.
  const registry = 'main/batch5/index.js';
  if (!fs.existsSync(path.join(REPO_ROOT, registry))) {
    addFinding('R9', 'INFO', registry, null, 'op whitelist registry not present on disk',
      'Integration/orchestrator: once main/batch5/index.js lands, verify the op whitelist is built only from registered FEATURES and rejects unknown ops with `Unknown batch5 op`. Re-run this script.',
      { variant: 'REGISTRY_ABSENT' });
  }
}

function emit(status, exitCode, error) {
  const severityOrder = { HIGH: 0, MEDIUM: 1, LOW: 2, INFO: 3 };
  const sorted = findings.slice().sort((a, b) => {
    const s = (severityOrder[a.severity] == null ? 9 : severityOrder[a.severity]) -
      (severityOrder[b.severity] == null ? 9 : severityOrder[b.severity]);
    if (s) return s;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    return (a.line || 0) - (b.line || 0);
  });
  const bySeverity = { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 };
  for (const f of sorted) if (bySeverity[f.severity] != null) bySeverity[f.severity]++;
  const report = {
    tool: TOOL,
    version: VERSION,
    generatedAt: new Date().toISOString(),
    repoRoot: REPO_ROOT,
    roots: rootsReport,
    status: status,
    exitCode: exitCode,
    rules: RULES,
    counts: { total: sorted.length, bySeverity: bySeverity },
    findings: sorted
  };
  if (error) report.error = String(error && error.stack ? error.stack : error);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.exitCode = exitCode;
}

try {
  safeRun();
  const exitCode = incomplete ? 2 : (findings.length ? 1 : 0);
  emit(incomplete ? 'incomplete' : 'completed', exitCode, null);
} catch (err) {
  process.stderr.write(TOOL + ': internal error: ' + (err && err.stack ? err.stack : err) + '\n');
  emit('incomplete', 2, err);
}
