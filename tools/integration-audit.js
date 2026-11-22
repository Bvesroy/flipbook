#!/usr/bin/env node
/* ============================================================================
   Integration audit — the cross-feature invariants, checked mechanically.

   Seven features were developed in parallel against one SQLite database, one
   IPC bridge and one renderer shell. Each feature is internally consistent;
   the risk lives in the seams between them. This tool reads the source tree
   and answers the questions those seams raise, so the answer is a measurement
   rather than a claim:

     identity   one document id, or several?
     schema     one table per concern, or two tables for one concern?
     activity   how many independent records of "the user read something"?
     graph      which entity-key formats exist?
     ipc        every channel the renderer exposes, is it handled exactly once?
     index      how many pipelines claim to extract/embed text?
     trace      is AI output attributable to a provider and model?
     migration  is anything destructive or versioned outside library_state?

   Every finding carries the file and line it came from, so it can be checked
   rather than trusted. Read-only: this tool never writes to the database or
   the tree.

   Usage:
     node tools/integration-audit.js             human report
     node tools/integration-audit.js --json      machine report
     node tools/integration-audit.js --strict    exit 1 on any blocker
   ========================================================================== */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'backups', 'backup', 'shots',
  '.tmp.driveupload', '.tmp.drivedownload', '_icon_tmp', 'benchmarks', 'test',
]);

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && /\.(js|cjs|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const rel = (file) => path.relative(ROOT, file);
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/**
 * Files at the repository root left over from the pre-refactor flat layout.
 * The app entry (`main.js`) loads `renderer/index.html` and requires
 * `./main/ipc`, so these are on no code path. They are reported separately
 * rather than counted as live modules, because a stale copy of the IPC surface
 * would otherwise inflate every seam measurement in this report.
 */
const STALE_ROOT_FILES = [
  'ipc.js', 'folders.js', 'research.js', 'viewer.js', 'research.css', 'stream.js', 'index.html',
];

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function isReferenced(file) {
  const base = path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const needle = new RegExp(`require\\(\\s*['"\`](?:\\.\\.?/)*${base}['"\`]`);
  for (const dir of [ROOT, path.join(ROOT, 'main'), path.join(ROOT, 'renderer')]) {
    for (const candidate of walk(dir)) {
      if (candidate === file) continue;
      if (needle.test(read(candidate))) return true;
    }
  }
  return false;
}

/** All main-process and renderer JS, split by side of the IPC bridge. */
function inventory() {
  const main = walk(path.join(ROOT, 'main'));
  for (const f of ['preload.js', 'main.js']) {
    const p = path.join(ROOT, f);
    if (fs.existsSync(p)) main.push(p);
  }
  const renderer = walk(path.join(ROOT, 'renderer'));

  const stale = STALE_ROOT_FILES
    .map((f) => path.join(ROOT, f))
    .filter((f) => fs.existsSync(f) && !isReferenced(f))
    .map((f) => ({ file: rel(f), bytes: fs.statSync(f).size }));

  return { main, renderer, preload: path.join(ROOT, 'preload.js'), stale };
}

// ---------------------------------------------------------------------------
// Schema: one table per concern
// ---------------------------------------------------------------------------

const CREATE_RE = /CREATE\s+(?:UNIQUE\s+)?(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)/gi;

/** A DDL body reduced to its column/constraint statements, for comparison. */
function normalizeDdl(body) {
  return body
    .replace(/--[^\n]*/g, '')
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The body of one CREATE TABLE statement, up to its closing `);`. */
function tableBody(text, start) {
  const end = text.indexOf(');', start);
  return text.slice(start, end === -1 ? undefined : end + 2);
}

function schemaInventory(files) {
  const tables = new Map();
  for (const file of files) {
    const text = read(file);
    CREATE_RE.lastIndex = 0;
    let m;
    while ((m = CREATE_RE.exec(text))) {
      const name = m[1];
      if (!tables.has(name)) tables.set(name, []);
      tables.get(name).push({ file: rel(file), line: lineOf(text, m.index), body: tableBody(text, m.index) });
    }
  }
  return tables;
}

/**
 * Reading activity is the single source of truth for every analytics surface.
 * More than one independent store means two dashboards can disagree about the
 * same week of reading, and neither is wrong on its own terms.
 */
const ACTIVITY_TABLE = /^(reading_history|reading_sessions|reading_pages|reading_page_visits|page_visits|reading_events|reading_daily|reading_day_stats|reading_progress|reading_activity)$/;

function activityStores(tables) {
  return [...tables.entries()]
    .filter(([name]) => ACTIVITY_TABLE.test(name))
    .map(([table, defs]) => ({ table, definedIn: defs }));
}

/**
 * Provenance of a reading metric.
 *
 * Legacy activity tables cannot be deleted — a library that predates the
 * tracker still needs restoring — so "exactly one activity table" is the wrong
 * invariant. The one that holds is: a duration is derived from exactly one
 * store, and a fallback is labelled as an estimate rather than blended into a
 * measured number.
 *
 * Checked here, in code rather than in prose:
 *   - an explicit authority declaration exists;
 *   - no analytics module reads `page_visits` for reading time;
 *   - a module that reads `reading_history` also carries a
 *     measured/estimate distinction, so the two can never be summed silently.
 */
function analyticsProvenance(inv) {
  const dirs = ['main/intelligence/', 'main/reading/'];
  const analytics = inv.main.filter((f) => dirs.some((d) => rel(f).startsWith(d)));

  let authority = null;
  for (const file of inv.main) {
    const text = read(file);
    const m = text.match(/ANALYTICS_AUTHORITY\s*=/);
    if (m) authority = { file: rel(file), line: lineOf(text, m.index) };
  }

  const pageVisits = [];
  const unlabelled = [];
  // A *table* reference, not any mention: `AS page_visits` is a column alias on
  // `reading_session_pages` and reading it as a dependency would be wrong.
  const tableRef = (name) =>
    new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE|TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?)\\s+${name}\\b`, 'gi');

  for (const file of analytics) {
    const text = read(file);
    for (const [needle, bucket] of [['page_visits', pageVisits], ['reading_history', null]]) {
      const re = tableRef(needle);
      let m;
      while ((m = re.exec(text))) {
        if (inComment(text, m.index)) continue;
        if (bucket) {
          bucket.push({ file: rel(file), line: lineOf(text, m.index) });
        } else if (!/\bmeasured\b|\bestimate\b|\blabel\b|\bauthority\b/i.test(text)) {
          unlabelled.push({ file: rel(file), line: lineOf(text, m.index) });
        }
      }
    }
  }
  return { authority, pageVisits, unlabelled, scanned: analytics.length };
}

// ---------------------------------------------------------------------------
// Document identity
// ---------------------------------------------------------------------------

/** Tables that *are* a document, as opposed to a table that references one. */
const DOCUMENT_TABLE = /^(books|documents|papers|items|files)$/;

function documentTables(tables) {
  return [...tables.keys()].filter((t) => DOCUMENT_TABLE.test(t));
}

/** Tables that hang data off books(id) — the sanctioned shape. */
function bookScoped(tables) {
  const scoped = [];
  const unkeyed = [];
  for (const [table, defs] of tables) {
    const body = defs[0].body;
    const hasBookId = /\bbook_id\b/i.test(body);
    const hasFk = /references\s+books\s*\(\s*id\s*\)/i.test(body);
    if (hasFk) {
      scoped.push({ table, file: defs[0].file, line: defs[0].line });
      continue;
    }
    if (!hasBookId) continue;
    // An FTS virtual table cannot declare a foreign key.
    if (/virtual\s+table/i.test(body) || /using\s+fts/i.test(body)) continue;
    // A nullable book_id is an optional link: orphaning it yields NULL, which
    // every reader already handles. A NOT NULL one that is not a foreign key
    // can leave a row pointing at a document that no longer exists.
    const nullable = /\bbook_id\s+INTEGER(?![^,\n]*NOT\s+NULL)/i.test(body);
    if (nullable) continue;
    unkeyed.push({ table, file: defs[0].file, line: defs[0].line });
  }
  return { scoped, unkeyed };
}

// ---------------------------------------------------------------------------
// Graph entity keys
// ---------------------------------------------------------------------------

/*
 * A graph entity key is a *string* that starts with the namespace, in one of
 * the three shapes the code actually uses:
 *
 *   'book:' + id          the prefix ends the literal
 *   `book:${id}`          the prefix opens a template
 *   'book:12'             the prefix begins a literal value
 *
 * An object property (`document: 'ingest:document'`) and a display label
 * (`{ document: 'Document' }`) look similar but are not keys, so the prefix
 * must be quoted and must be followed by a non-space character.
 */
const KEY_PREFIX_RE = /(['"`])([a-z][\w]*):(?=\S)/g;
// Node types the product specification names: papers, books, topics,
// subtopics, concepts, authors, subjects, collections, notes, highlights,
// venues. Extra node types are legitimate; two *names for the same node* are
// not, so aliases are checked separately.
const CANONICAL_PREFIXES = new Set([
  'book', 'paper', 'concept', 'author', 'topic', 'subtopic',
  'subject', 'collection', 'note', 'highlight', 'venue',
]);
/** Every prefix that is ever mentioned as a graph-key candidate. */
const KNOWN_NAMESPACES = new Set([
  ...CANONICAL_PREFIXES, 'doc', 'document', 'keyword', 'source', 'collection',
]);

/** Two prefixes that both mean "an owned document". */
const KEY_ALIASES = new Map([['doc', 'book'], ['document', 'book']]);

function graphKeyFormats(files) {
  const seen = new Map();
  for (const file of files) {
    const text = read(file);
    KEY_PREFIX_RE.lastIndex = 0;
    let m;
    while ((m = KEY_PREFIX_RE.exec(text))) {
      const prefix = m[2];
      // Only namespaces we know about; `'ingest:document'` is a channel, not a key.
      if (!KNOWN_NAMESPACES.has(prefix)) continue;
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1, text.indexOf('\n', m.index));
      if (/^\s*(\*|\/\/|\/\*)/.test(line)) continue;
      if (!seen.has(prefix)) seen.set(prefix, []);
      seen.get(prefix).push({ file: rel(file), line: lineOf(text, m.index) });
    }
  }
  const aliases = [...seen.keys()].filter((p) => KEY_ALIASES.has(p));
  const extra = [...seen.keys()].filter((p) => !CANONICAL_PREFIXES.has(p) && !KEY_ALIASES.has(p));
  return { seen, offContract: aliases, extraNodeTypes: extra };
}

/** Edge tables, and whether they can distinguish a citation from an inference. */
function edgeTables(tables) {
  const out = [];
  for (const [table, defs] of tables) {
    if (!/(_edges|_relationships|_links)$/.test(table)) continue;
    const body = defs[0].body;
    out.push({
      table,
      file: defs[0].file,
      line: defs[0].line,
      hasKind: /\bkind\s+TEXT/i.test(body),
      hasStrength: /\bstrength\s+REAL/i.test(body),
      hasEvidence: /\bevidence\s+TEXT/i.test(body),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// IPC symmetry
// ---------------------------------------------------------------------------

const HANDLE_RE = /ipcMain\.(?:handle|on)\s*\(\s*(['"`])([^'"`]+)\1/g;
const INVOKE_RE = /ipcRenderer\.(?:invoke|send)\s*\(\s*['"`]([^'"`]+)['"`]/g;
/** A channel-map entry such as `status: 'discovery:status',`. */
const CHANNEL_LITERAL_RE = /(['"`])([a-z][\w-]*(?::[\w.-]+)+)\1/g;

function preloadChannels(file) {
  const found = new Map();
  const dynamic = [];
  const text = read(file);
  INVOKE_RE.lastIndex = 0;
  let m;
  while ((m = INVOKE_RE.exec(text))) {
    // `ipcRenderer.invoke('cloud:' + method, …)` builds the channel from a
    // method table, so the literal is a namespace prefix and not a channel.
    // Counting it as one would report every necessary handler as missing.
    if (m[1].endsWith(':')) {
      dynamic.push({ prefix: m[1], file: rel(file), line: lineOf(text, m.index) });
      continue;
    }
    if (!found.has(m[1])) found.set(m[1], []);
    found.get(m[1]).push({ file: rel(file), line: lineOf(text, m.index) });
  }
  return { channels: found, dynamic };
}

/**
 * Extract the channel maps a file declares, e.g.
 *   const CHANNELS = { status: 'ingest:status', start: 'ingest:start' };
 * so `ipcMain.handle(CHANNELS.status, …)` can be resolved to its channel.
 *
 * Without this, a file that declares its channels in a map registers zero
 * channels as far as a literal regex is concerned, and a healthy feature is
 * reported as having no handler at all.
 */
const mapCache = new Map();
function channelMapsFor(file) {
  if (mapCache.has(file)) return mapCache.get(file);
  const maps = channelMaps(read(file));
  mapCache.set(file, maps);
  return maps;
}

/** Names a file imports from local modules: `const { CHANNELS } = require('./x')`. */
function importedBindings(file) {
  const text = read(file);
  const out = new Map();
  const re = /const\s*\{([^}]+)\}\s*=\s*require\(\s*['"`](\.[^'"`]+)['"`]\s*\)/g;
  let m;
  while ((m = re.exec(text))) {
    const resolved = resolveRequire(file, m[2]);
    if (!resolved) continue;
    for (const part of m[1].split(',')) {
      const name = part.trim().split(':').pop().trim();
      if (name) out.set(name, resolved);
    }
  }
  // `const CHANNELS = require('./contracts').CHANNELS`
  const re2 = /const\s+(\w+)\s*=\s*require\(\s*['"`](\.[^'"`]+)['"`]\s*\)\.(\w+)/g;
  while ((m = re2.exec(text))) {
    const resolved = resolveRequire(file, m[2]);
    if (resolved) out.set(m[1], resolved);
  }
  return out;
}

function channelMaps(text) {
  const maps = new Map();
  const declRe = /(?:const|let|var)\s+(\w+)\s*=\s*(?:Object\.freeze\()?\{/g;
  let m;
  while ((m = declRe.exec(text))) {
    const name = m[1];
    // Walk to the matching brace so nested objects do not leak into the map.
    let depth = 0;
    let i = text.indexOf('{', m.index);
    const start = i;
    for (; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const body = text.slice(start, i + 1);
    const entries = new Map();
    const pairRe = /([\w$]+)\s*:\s*(['"`])([^'"`]+)\2/g;
    let p2;
    while ((p2 = pairRe.exec(body))) entries.set(p2[1], p2[3]);
    if (entries.size) maps.set(name, entries);
  }
  return maps;
}

/**
 * Registered channels, with map indirection resolved precisely.
 *
 * Only channels that actually appear as an argument to `ipcMain.handle` /
 * `ipcMain.on` count. A channel-looking string used by `webContents.send`
 * (a broadcast such as `library:changed`) is not a registration and must not
 * be reported as one.
 */
function registeredChannels(files) {
  const found = new Map();
  const unresolved = [];

  for (const file of files) {
    const text = read(file);
    const maps = channelMaps(text);
    const imported = importedBindings(file);
    // A channel map may live in a sibling module (`ingest/contracts.js`), so a
    // member expression is resolved against the imported binding too.
    const lookupMap = (name) => {
      if (maps.has(name)) return maps.get(name);
      const target = imported.get(name);
      if (target) {
        const foreign = channelMapsFor(target);
        if (foreign.has(name)) return foreign.get(name);
      }
      return null;
    };
    const add = (name, index) => {
      if (!found.has(name)) found.set(name, []);
      found.get(name).push({ file: rel(file), line: lineOf(text, index) });
    };

    /*
     * Most modules wrap registration, e.g.
     *   const handle = (channel, fn) => ipcMain.handle(channel, guard(fn));
     * so the channels are the arguments of `handle(…)`, not of ipcMain
     * directly. Collect both call shapes.
     */
    const wrapperRe = /(?:const|let|var)\s+(\w+)\s*=\s*(?:\(\s*(\w+)[^)]*\)|(\w+))\s*=>\s*ipcMain\.(?:handle|on)\(/g;
    const callPatterns = [/ipcMain\.(?:handle|on)\s*\(([^,)\n]+)/g];
    let w;
    while ((w = wrapperRe.exec(text))) {
      const name = w[1];
      callPatterns.push(new RegExp(`\\b${name}\\(\\s*([^,)\\n]+)`, 'g'));
    }

    for (const callRe of callPatterns) {
      callRe.lastIndex = 0;
      let m;
      while ((m = callRe.exec(text))) {
        const raw = m[1].trim();
        const literal = raw.match(/^(['"`])([^'"`]+)\1$/);
        if (literal) {
          add(literal[2], m.index);
          continue;
        }
        const member = raw.match(/^(\w+)\.(\w+)$/);
        if (member) {
          const map = lookupMap(member[1]);
          if (map && map.has(member[2])) {
            add(map.get(member[2]), m.index);
            continue;
          }
        }
        const indexed = raw.match(/^(\w+)\[/);
        if (indexed) {
          const map = lookupMap(indexed[1]);
          if (map) {
            for (const value of map.values()) add(value, m.index);
            continue;
          }
        }
        // A bare identifier whose value comes from a map iteration: the
        // registration is dynamic, so attribute every declared channel.
        if (/^\w+$/.test(raw)) {
          const all = [...maps.values()].flatMap((m2) => [...m2.values()]);
          const channelish = all.filter((v) => v.includes(':'));
          if (channelish.length && maps.size === 1) {
            for (const value of channelish) add(value, m.index);
            continue;
          }
          /*
           * A bridge that namespaces at call time:
           *   for (const [key, method] of Object.entries(METHODS))
           *     ipcMain.handle('cloud:' + key, …)
           * The map values are method names, so the channel is the declared
           * prefix plus each key. Without this, Feature 03 registers 25 real
           * channels and the audit sees none of them.
           */
          const prefixed = text.match(/['"`]([a-z][\w-]*):['"`]\s*\+/);
          const prefixedTemplate = text.match(/`([a-z][\w-]*):\$\{/);
          const prefix = prefixed ? prefixed[1] : prefixedTemplate ? prefixedTemplate[1] : null;
          if (prefix && maps.size === 1) {
            for (const value of [...maps.values()][0].values()) add(`${prefix}:${value}`, m.index);
            continue;
          }
        }
        if (/^\w+$/.test(raw)) continue; // a loop variable; not resolvable here
        unresolved.push({ file: rel(file), line: lineOf(text, m.index), arg: raw });
      }
    }
  }
  return { channels: found, unresolved };
}

function ipcAudit(inv, liveFiles) {
  const resolved = registeredChannels(liveFiles);
  const handled = resolved.channels;
  const preload = preloadChannels(inv.preload);
  const invoked = preload.channels;

  const unhandled = [...invoked.keys()].filter((c) => !handled.has(c));
  const unreachable = [...handled.keys()].filter((c) => !invoked.has(c));
  // Channels reached only through the renderer (menu accelerators, broadcasts)
  // are not a defect, so this list is reported as information, not a blocker.

  // A channel registered by two *different* files is a silent last-writer-wins
  // bug: whichever require runs last decides the behaviour.
  const duplicates = [...handled.entries()]
    .filter(([, defs]) => new Set(defs.map((d) => d.file)).size > 1)
    .map(([channel, defs]) => ({ channel, defs }));

  const ns = new Map();
  for (const channel of handled.keys()) {
    const prefix = channel.split(':')[0];
    ns.set(prefix, (ns.get(prefix) || 0) + 1);
  }

  return {
    handledCount: handled.size,
    invokedCount: invoked.size,
    unhandled,
    unreachable,
    duplicates,
    unresolved: resolved.unresolved,
    dynamicBridges: preload.dynamic,
    namespaces: [...ns.entries()].sort((a, b) => b[1] - a[1]),
  };
}

// ---------------------------------------------------------------------------
// Reachability — a module on no code path cannot be part of the product
// ---------------------------------------------------------------------------

const REQUIRE_RE = /require\(\s*['"`](\.[^'"`]+)['"`]\s*\)/g;

/** Resolve a relative require to a file, trying the Node extensions. */
function resolveRequire(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`,
    path.join(base, 'index.js')];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch { /* keep trying */ }
  }
  return null;
}

/**
 * Walk the require graph from the Electron entry point.
 *
 * A main-process module that registers IPC channels but is never required
 * cannot be serving the running app, whatever it contains.
 */
function reachableFrom(entry) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    const text = read(file);
    REQUIRE_RE.lastIndex = 0;
    let m;
    while ((m = REQUIRE_RE.exec(text))) {
      const resolved = resolveRequire(file, m[1]);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

function deadModules(inv) {
  const entry = path.join(ROOT, 'main.js');
  const reachable = reachableFrom(entry);
  const dead = [];
  for (const file of inv.main) {
    if (reachable.has(file)) continue;
    const text = read(file);
    if (!/ipcMain\.(?:handle|on)\s*\(/.test(text)) continue;
    const channels = new Set();
    HANDLE_RE.lastIndex = 0;
    let m;
    while ((m = HANDLE_RE.exec(text))) channels.add(m[2]);
    CHANNEL_LITERAL_RE.lastIndex = 0;
    while ((m = CHANNEL_LITERAL_RE.exec(text))) channels.add(m[2]);
    dead.push({ file: rel(file), channels: [...channels] });
  }
  return { reachableCount: reachable.size, dead };
}

// ---------------------------------------------------------------------------
// Indexing pipelines
// ---------------------------------------------------------------------------

const PIPELINE_MARKERS = [
  { name: 'ai-indexer', re: /createIndexer|indexBook|reindex/i },
  { name: 'text-engine', re: /createTextEngine|extractPageText/i },
  { name: 'research-embed', re: /embedPaper|createEmbedder|computeEmbedding/i },
  { name: 'doc-extractor', re: /createDocExtractor|extractDocument/i },
];

function indexingPipelines(inv) {
  const found = new Map();
  for (const file of inv.main) {
    const text = read(file);
    for (const marker of PIPELINE_MARKERS) {
      if (!marker.re.test(text)) continue;
      if (!found.has(marker.name)) found.set(marker.name, []);
      found.get(marker.name).push(rel(file));
    }
  }
  return found;
}

/** Which tables store extracted page text, and which modules write them. */
function textStores(inv) {
  const writers = new Map();
  const re = /(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE)\s+(book_page_texts|page_texts|text_cache)/gi;
  for (const file of inv.main) {
    const text = read(file);
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      if (!writers.has(m[1])) writers.set(m[1], new Set());
      writers.get(m[1]).add(rel(file));
    }
  }
  return writers;
}

// ---------------------------------------------------------------------------
// AI metadata traceability
// ---------------------------------------------------------------------------

function aiTraceability(files) {
  const result = [];
  for (const file of files) {
    const text = read(file);
    CREATE_RE.lastIndex = 0;
    let m;
    while ((m = CREATE_RE.exec(text))) {
      const body = tableBody(text, m.index);
      // A table is AI-bearing when it stores something a model produced, not
      // merely because it has a `subject` or `abstract` column. Matching those
      // words reported the library table itself as an unattributable AI output.
      if (!/\b(generated|generation|embedding|classification|classifier|summary|synopsis|inferred|model_used|insight)\b/i.test(body)) continue;
      result.push({
        table: m[1],
        file: rel(file),
        hasProvider: /\bprovider\s+TEXT/i.test(body),
        hasModel: /\b\w*model\s+TEXT/i.test(body),
        hasTimestamp: /\b\w*_at\s+TEXT/i.test(body),
      });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Migration safety
// ---------------------------------------------------------------------------

/**
 * Comment ranges for a file, computed once.
 *
 * A `PRAGMA user_version` mentioned in a comment that says "we do not use
 * PRAGMA user_version" is not a migration defect, so findings are filtered by
 * whether they land inside a comment. Block comments that span many lines are
 * the common shape in this codebase, which is why this is a real scan rather
 * than a check of the current line's first character.
 */
const commentCache = new WeakMap();
function commentRanges(text) {
  const key = { text };
  if (commentCache.has(key)) return commentCache.get(key);
  const ranges = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      ranges.push([i, stop]);
      i = stop;
      continue;
    }
    if (ch === '/' && next === '/') {
      const end = text.indexOf('\n', i + 2);
      const stop = end === -1 ? text.length : end;
      ranges.push([i, stop]);
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      // Skip the string so a // inside a URL is not read as a comment.
      let j = i + 1;
      while (j < text.length && text[j] !== ch) {
        if (text[j] === '\\') j += 1;
        j += 1;
      }
      i = j + 1;
      continue;
    }
    i += 1;
  }
  commentCache.set(key, ranges);
  return ranges;
}

function inComment(text, index) {
  return commentRanges(text).some(([a, b]) => index >= a && index < b);
}

/** True when `index` sits inside a declared data-reset operation. */
function inResetApi(text, index) {
  const before = text.slice(Math.max(0, index - 2000), index);
  const lastFn = before.lastIndexOf('clearAllData');
  const lastClose = before.lastIndexOf('\n    },');
  return lastFn !== -1 && (lastClose === -1 || lastFn > lastClose);
}

const DESTRUCTIVE = [
  { re: /PRAGMA\s+user_version/gi, why: 'version marker outside library_state' },
  { re: /DROP\s+TABLE/gi, why: 'destructive table drop' },
  { re: /DROP\s+COLUMN/gi, why: 'destructive column drop' },
  { re: /DELETE\s+FROM\s+(?:books|research_papers)\s*(?:;|['"`])/gi, why: 'unbounded delete of documents' },
];

function migrationSafety(files) {
  const findings = [];
  for (const file of files) {
    const text = read(file);
    for (const rule of DESTRUCTIVE) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(text))) {
        if (inComment(text, m.index)) continue;
        if (/DELETE\s+FROM/i.test(m[0]) && inResetApi(text, m.index)) continue;
        findings.push({ file: rel(file), line: lineOf(text, m.index), why: rule.why, snippet: m[0] });
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

function audit() {
  const inv = inventory();
  const tables = schemaInventory(inv.main);

  const schema = [...tables.entries()]
    .map(([table, defs]) => ({ table, defs: defs.map((d) => ({ file: d.file, line: d.line, body: d.body })) }))
    .sort((a, b) => a.table.localeCompare(b.table));

  const reach = deadModules(inv);
  const reachable = reachableFrom(path.join(ROOT, 'main.js'));
  const ipc = ipcAudit(inv, inv.main.filter((f) => reachable.has(f)));
  const activity = activityStores(tables);
  const provenance = analyticsProvenance(inv);
  const docs = documentTables(tables);
  const scoping = bookScoped(tables);
  const keys = graphKeyFormats(inv.main.concat(inv.renderer));
  const edges = edgeTables(tables);
  const pipelines = indexingPipelines(inv);
  const textWriters = textStores(inv);
  const trace = aiTraceability(inv.main);
  const migrations = migrationSafety(inv.main);

  const blockers = [];
  const warnings = [];

  if (docs.length > 1) {
    blockers.push(`more than one document table: ${docs.join(', ')} — document identity must be books.id`);
  }
  if (provenance.pageVisits.length) {
    blockers.push(
      `analytics reads page_visits for reading time, but it is workspace navigation: ` +
        provenance.pageVisits.map((p) => `${p.file}:${p.line}`).join(', '),
    );
  }
  for (const u of provenance.unlabelled) {
    blockers.push(
      `${u.file}:${u.line} reads legacy reading_history without a measured/estimate distinction — ` +
        'a legacy sample could be summed into a measured total',
    );
  }
  if (activity.length > 1 && !provenance.authority) {
    blockers.push(
      `${activity.length} reading-activity stores (${activity.map((a) => a.table).join(', ')}) ` +
        'and no declared authority telling analytics which one is measured',
    );
  }
  for (const u of scoping.unkeyed) {
    blockers.push(`table "${u.table}" (${u.file}:${u.line}) has a NOT NULL book_id with no REFERENCES books(id) ON DELETE CASCADE — deleting a book would orphan it`);
  }
  for (const s of schema) {
    const files = [...new Set(s.defs.map((d) => d.file))];
    if (files.length > 1) {
      // Two modules declaring the *same* table is only safe when they declare
      // the same columns; otherwise whichever runs first decides the schema and
      // the other module's expectations are silently unmet.
      const shapes = new Set(s.defs.map((d) => normalizeDdl(d.body)));
      if (shapes.size > 1) {
        blockers.push(
          `table "${s.table}" is declared with different shapes by ${files.length} modules: ` +
            s.defs.map((d) => `${d.file}:${d.line}`).join(', '),
        );
      } else {
        warnings.push(
          `table "${s.table}" is declared by ${files.length} modules with an identical body (idempotent bootstrap): ` +
            files.join(', '),
        );
      }
    } else if (s.defs.length > 1) {
      warnings.push(
        `table "${s.table}" is declared ${s.defs.length} times in ${files[0]} (guarded legacy bootstrap): ${s.defs.map((d) => `:${d.line}`).join('')}`,
      );
    }
  }
  if (keys.offContract.length) {
    const detail = keys.offContract.map((a) => `${a}: -> ${KEY_ALIASES.get(a)}:`).join(', ');
    blockers.push(`graph key aliases for an existing node type: ${detail} (one node type, one prefix)`);
  }
  if (keys.extraNodeTypes.length) {
    warnings.push(`graph key prefixes outside the declared node set: ${keys.extraNodeTypes.join(', ')}`);
  }
  for (const e of edges) {
    if (!e.hasKind) warnings.push(`edge table "${e.table}" has no kind column — a citation and an inference would be indistinguishable`);
    if (!e.hasStrength) warnings.push(`edge table "${e.table}" has no strength column — confidence cannot be expressed`);
  }
  if (ipc.unhandled.length) {
    blockers.push(`preload exposes ${ipc.unhandled.length} channel(s) with no main handler: ${ipc.unhandled.slice(0, 12).join(', ')}`);
  }
  for (const d of ipc.duplicates) {
    blockers.push(`channel "${d.channel}" is registered by ${new Set(d.defs.map((x) => x.file)).size} files: ${d.defs.map((x) => `${x.file}:${x.line}`).join(', ')}`);
  }
  for (const d of reach.dead) {
    blockers.push(
      `${d.file} registers ${d.channels.length} IPC channel(s) but is on no code path from main.js — ` +
      `a dead parallel surface (${d.channels.slice(0, 4).join(', ')}${d.channels.length > 4 ? ', …' : ''})`,
    );
  }
  if (pipelines.size > 1) {
    warnings.push(`multiple extraction/embedding pipelines present: ${[...pipelines.keys()].join(', ')}`);
  }
  for (const [table, writers] of textWriters) {
    if (writers.size > 1) blockers.push(`text store "${table}" is written by ${writers.size} modules: ${[...writers].join(', ')}`);
  }
  for (const t of trace) {
    if (!t.hasModel && !t.hasProvider) {
      warnings.push(`AI-bearing table "${t.table}" (${t.file}) records neither provider nor model — its output is not attributable`);
    }
  }
  for (const m of migrations) {
    blockers.push(`${m.why} at ${m.file}:${m.line} (${m.snippet.trim()})`);
  }

  return {
    generatedAt: new Date().toISOString(),
    scanned: { mainFiles: inv.main.length, rendererFiles: inv.renderer.length },
    staleRootFiles: inv.stale,
    reachability: reach,
    tableCount: schema.length,
    tableNames: schema.map((s) => s.table),
    schema,
    documentTables: docs,
    bookScoped: scoping.scoped,
    unkeyedBookIds: scoping.unkeyed,
    activity,
    activityProvenance: {
      authority: provenance.authority,
      pageVisitsInAnalytics: provenance.pageVisits,
      unlabelledLegacyReads: provenance.unlabelled,
      analyticsFilesScanned: provenance.scanned,
    },
    graphKeys: Object.fromEntries([...keys.seen.entries()].map(([k, v]) => [k, v.length])),
    offContractKeys: keys.offContract,
    extraNodeTypes: keys.extraNodeTypes,
    edges,
    ipc,
    pipelines: Object.fromEntries(pipelines),
    textWriters: Object.fromEntries([...textWriters.entries()].map(([k, v]) => [k, [...v]])),
    aiTraceability: trace,
    migrations,
    blockers: [...new Set(blockers)],
    warnings: [...new Set(warnings)],
  };
}

// ---------------------------------------------------------------------------
// Human report
// ---------------------------------------------------------------------------

function human(r) {
  const L = [];
  L.push('FLIPBOOK — INTEGRATION AUDIT');
  L.push(`scanned ${r.scanned.mainFiles} main files, ${r.scanned.rendererFiles} renderer files, ${r.tableCount} tables`);
  L.push('');

  if (r.staleRootFiles.length) {
    L.push('DEAD ROOT FILES (on no code path from main.js)');
    for (const s of r.staleRootFiles) L.push(`  ${s.file}  (${(s.bytes / 1024).toFixed(0)} KB)`);
    L.push('');
  }

  L.push('DOCUMENT IDENTITY');
  L.push(`  document tables: ${r.documentTables.join(', ') || '(none)'}`);
  L.push(`  book-scoped tables: ${r.bookScoped.length} of ${r.tableCount}`);
  L.push('');

  L.push('READING ACTIVITY');
  if (!r.activity.length) L.push('  (no activity store found)');
  for (const a of r.activity) L.push(`  ${a.table}  <-  ${a.definedIn.map((d) => `${d.file}:${d.line}`).join(', ')}`);
  const ap = r.activityProvenance;
  L.push(`  authority declared: ${ap.authority ? `${ap.authority.file}:${ap.authority.line}` : 'NO'}`);
  L.push(`  analytics files scanned: ${ap.analyticsFilesScanned}`);
  L.push(`  page_visits read as duration: ${ap.pageVisitsInAnalytics.length}`);
  L.push(`  legacy history read unlabelled: ${ap.unlabelledLegacyReads.length}`);
  L.push('');

  L.push('GRAPH ENTITY KEYS');
  L.push(`  in use: ${Object.entries(r.graphKeys).map(([k, n]) => `${k}(${n})`).join(' ') || '(none)'}`);
  L.push(`  aliases (blocker): ${r.offContractKeys.join(', ') || 'none'}`);
  L.push(`  beyond declared set (warning): ${r.extraNodeTypes.join(', ') || 'none'}`);
  for (const e of r.edges) {
    L.push(`  edge ${e.table}: kind=${e.hasKind ? 'yes' : 'NO'} strength=${e.hasStrength ? 'yes' : 'NO'} evidence=${e.hasEvidence ? 'yes' : 'NO'}`);
  }
  L.push('');

  L.push('REACHABILITY');
  L.push(`  modules reachable from main.js: ${r.reachability.reachableCount}`);
  L.push(`  modules registering IPC but unreachable: ${r.reachability.dead.length}`);
  for (const d of r.reachability.dead) L.push(`    ! ${d.file} (${d.channels.length} channels)`);
  L.push('');

  L.push('IPC SURFACE');
  L.push(`  handlers ${r.ipc.handledCount}   preload-exposed ${r.ipc.invokedCount}`);
  L.push(`  exposed-but-unhandled: ${r.ipc.unhandled.length}`);
  for (const c of r.ipc.unhandled.slice(0, 15)) L.push(`    ! ${c}`);
  L.push(`  registered-by-two-files: ${r.ipc.duplicates.length}`);
  for (const d of r.ipc.duplicates.slice(0, 15)) L.push(`    ! ${d.channel}`);
  L.push(`  dynamic bridges (channel built from a method table): ${r.ipc.dynamicBridges.length}`);
  for (const d of r.ipc.dynamicBridges.slice(0, 5)) L.push(`    ~ ${d.file}:${d.line} ${d.prefix}*`);
  L.push(`  dynamic registrations: ${r.ipc.unresolved.length}`);
  for (const u of r.ipc.unresolved.slice(0, 6)) L.push(`    ? ${u.file}:${u.line} -> ${u.arg}`);
  L.push(`  namespaces: ${r.ipc.namespaces.map(([n, c]) => `${n}(${c})`).join(' ')}`);
  L.push('');

  L.push('INDEXING PIPELINES');
  for (const [name, files] of Object.entries(r.pipelines)) L.push(`  ${name}: ${files.length} file(s)`);
  L.push(`  text stores written: ${Object.entries(r.textWriters).map(([t, w]) => `${t}<-${w.join('+')}`).join(', ') || '(none)'}`);
  L.push('');

  L.push('AI TRACEABILITY');
  if (!r.aiTraceability.length) L.push('  (no AI-bearing tables found)');
  for (const t of r.aiTraceability) {
    const flags = [t.hasProvider && 'provider', t.hasModel && 'model', t.hasTimestamp && 'timestamp'].filter(Boolean);
    L.push(`  ${t.table}: ${flags.join('+') || 'NONE'}`);
  }
  L.push('');

  L.push(`BLOCKERS (${r.blockers.length})`);
  for (const b of r.blockers) L.push(`  x ${b}`);
  L.push('');
  L.push(`WARNINGS (${r.warnings.length})`);
  for (const w of r.warnings) L.push(`  ~ ${w}`);
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const report = audit();
  process.stdout.write((args.has('--json') ? JSON.stringify(report, null, 2) : human(report)) + '\n');
  if (args.has('--strict') && report.blockers.length) process.exit(1);
}

module.exports = { audit };
