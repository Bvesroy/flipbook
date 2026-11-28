/* ============================================================================
   Batch 5 cross-feature deterministic fuzz harness.

   node:test + node:assert only. No Electron, no external libs, no network.
   Everything here is driven by fixed, recorded seeds (see SEED_MANIFEST) so a
   failing campaign can be replayed byte-for-byte.

   Targets are loaded dynamically. A missing main/batch5/<key>/index.js is a
   PENDING result, not a pass: the test that asks for it calls t.skip() with an
   explicit PENDING reason. A module that exists but throws on require, or
   throws a non-Error anywhere, is a finding.
   ============================================================================ */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

/* ------------------------------------------------------------------ roots */
const HERE = __dirname;
const ROOT = process.env.B5_FUZZ_ROOT
  ? path.resolve(process.env.B5_FUZZ_ROOT)
  : path.resolve(HERE, '../../..');
const PANE_FILE = path.join(ROOT, 'renderer/tabs/document-pane.js');

/* ------------------------------------------------------------------ seeds */
const SEED_MANIFEST = Object.freeze({
  master: 0x1e5a2b,
  adversarialCatalog: 0x0badc0de,
  pageTurn: 0x5eeda11c,
  features: Object.freeze({
    'workspace-tabs': 0x41a001,
    'split-view': 0x42b002,
    'drawing-studio': 0x43c003,
    'sticky-notes': 0x44d004,
    'selection-toolbar': 0x45e005,
    'cross-links': 0x46f006,
    'ai-assistant': 0x470007,
    'bookmarks': 0x481008,
    'handwriting': 0x492009,
    'reading-trails': 0x4a300a
  })
});

const SAMPLES = (() => {
  const raw = process.env.B5_FUZZ_SAMPLES;
  if (raw == null || raw === '') return 200;
  const n = Number(raw);
  return Number.isInteger(n) && n > 20 ? n : 200;
})();

/* ---------------------------------------------------------- feature / ops */
const FALLBACK_FEATURES = Object.freeze([
  'workspace-tabs', 'split-view', 'drawing-studio', 'sticky-notes',
  'selection-toolbar', 'cross-links', 'ai-assistant', 'bookmarks',
  'handwriting', 'reading-trails'
]);

// CONTRACT §2/§5 op names. These are also the expected service method names.
const OPS = Object.freeze({
  'workspace-tabs': Object.freeze(['list', 'openAt']),
  'split-view': Object.freeze(['state', 'setLayout']),
  'drawing-studio': Object.freeze(['list', 'upsert', 'remove']),
  'sticky-notes': Object.freeze(['list', 'upsert', 'remove']),
  'selection-toolbar': Object.freeze(['capture', 'list']),
  'cross-links': Object.freeze(['suggest', 'link', 'neighbors']),
  'ai-assistant': Object.freeze(['ask']),
  'bookmarks': Object.freeze(['list', 'upsert', 'navigate']),
  'handwriting': Object.freeze(['list', 'upsert']),
  'reading-trails': Object.freeze(['list', 'upsert', 'graph'])
});

const FEATURE_KEYS = (() => {
  try {
    const shared = require(path.join(ROOT, 'main/batch5/contract.js'));
    if (shared && Array.isArray(shared.FEATURES) && shared.FEATURES.length === 10) {
      return Object.freeze(shared.FEATURES.slice());
    }
  } catch (_) { /* mirrored temp trees may not carry the shared contract */ }
  return FALLBACK_FEATURES;
})();

const STORED_QUOTE = 'The archivist kept the lantern lit until dawn.';

/* ------------------------------------------------------------------- prng */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rand, xs) => xs[Math.floor(rand() * xs.length) % xs.length];

/* -------------------------------------------------------- adversarial pool */
const MALFORMED_SCALARS = Object.freeze([
  null,
  undefined,
  NaN,
  Infinity,
  -Infinity,
  -0,
  -7,
  -1.5,
  1e-9,
  Number.MAX_SAFE_INTEGER,
  Number.MAX_VALUE * 2,
  '',
  '   ',
  '"quoted"',
  "'</script><img src=x onerror=1>",
  '<script>alert("b5")</script>',
  'café — naïve',
  '\u{1f4d6}\u{1f525} 🔥',
  '\u202eREVERSED',
  '\u0000\u001f',
  'x'.repeat(4096),
  true,
  false
]);

function deepObject(depth) {
  let out = { leaf: '<script>deep</script>' };
  for (let i = 0; i < depth; i++) out = { nested: out, level: i };
  return out;
}

function genRect(rand) {
  switch (Math.floor(rand() * 8)) {
    case 0: return { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    case 1: return { x: 1.7, y: -0.4, w: 3, h: -2 };
    case 2: return { x: NaN, y: 0, w: Infinity, h: undefined };
    case 3: return [0, 0, 1, 1];
    case 4: return { x: '0.5', y: '0.5', w: '0.25', h: '0.25' };
    case 5: return { x: 0.8, y: 0.8, w: 0.5, h: 0.5 }; // exceeds page
    case 6: return { x: 0, y: 0, width: 0.5, height: 0.5 };
    default: return null;
  }
}

function genString(rand) {
  return pick(rand, [
    null, '', '   ', STORED_QUOTE, '"quoted title"',
    "<script>alert('x')</script>", '</script><svg/onload=1>',
    'café — 📖🔥', '\u202eRTL', 'a'.repeat(2048), '\u0000',
    ' inference only ', 'book', 'inference', 'wiki'
  ]);
}

function genNumber(rand) {
  const r = rand();
  if (r < 0.25) return pick(rand, [-7, -1, 0, 1, 2, 1000001]);
  if (r < 0.45) return pick(rand, [NaN, Infinity, -Infinity, -0]);
  if (r < 0.65) return pick(rand, [Number.MAX_SAFE_INTEGER, Number.MAX_VALUE * 2, 1e-9]);
  return Math.round(rand() * 1e6) / 1000;
}

function genValue(rand) {
  const r = rand();
  if (r < 0.28) return pick(rand, MALFORMED_SCALARS);
  if (r < 0.44) return genRect(rand);
  if (r < 0.60) return genString(rand);
  if (r < 0.73) return genNumber(rand);
  if (r < 0.86) return genArray(rand);
  return deepObject(1 + Math.floor(rand() * 12));
}

function genArray(rand) {
  const n = Math.floor(rand() * 4);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(rand() < 0.35 ? { id: i, page: genNumber(rand) } : genValue(rand));
  }
  return out;
}

const FIELDS = Object.freeze([
  'id', 'bookId', 'book_id', 'page', 'chapter', 'section', 'quote', 'rect',
  'note', 'text', 'answer', 'title', 'color', 'tags', 'scope', 'question',
  'mode', 'selectionRef', 'layout', 'ratio', 'direction', 'pane', 'panes',
  'source', 'confidence', 'documentId', 'limit', 'offset', 'signal', 'data',
  'payload', 'items', 'nodes', 'edges', 'from', 'to', 'type', 'name', 'path',
  'content', 'html', 'style', 'class', 'font', 'size', 'opacity', 'x', 'y',
  'w', 'h', 'width', 'height', 'createdAt', 'updatedAt', 'folderId',
  'groupId', 'tabId', 'annotationId', 'highlightId', 'trailId', 'courseId',
  'citation', 'citations', 'needsReview'
]);

function canonicalPayloads(op) {
  const ref = {
    bookId: 1,
    page: 3,
    chapter: 'Ch. 1',
    section: '§2',
    quote: STORED_QUOTE,
    rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    note: 'fuzz seed'
  };
  switch (op) {
    case 'list': return [{}, { bookId: 1 }, { limit: 10, offset: 0 }];
    case 'openAt': return [{ ...ref }, { bookId: 1, page: 3, quote: STORED_QUOTE, pane: 'left' }];
    case 'state': return [{}];
    case 'setLayout': return [
      { direction: 'horizontal', ratio: 0.5, paneCount: 2 },
      { direction: 'vertical', ratio: 0.3 }
    ];
    case 'upsert': return [{ ...ref, id: 1 }, { ...ref }];
    case 'remove': return [{ id: 1 }, { bookId: 1, page: 3 }];
    case 'capture': return [{ ...ref }, { bookId: 1, page: 3, quote: STORED_QUOTE }];
    case 'suggest': return [{ ...ref }, { bookId: 1, quote: STORED_QUOTE }];
    case 'link': return [{ id: 1, from: { ...ref }, to: { ...ref } }];
    case 'neighbors': return [{ ...ref }];
    case 'ask': return [{
      scope: 'book',
      question: 'What does the archivist keep lit?',
      mode: 'summary',
      selectionRef: { ...ref }
    }];
    case 'navigate': return [{ ...ref }, { bookId: 1, page: 3 }];
    case 'graph': return [{ bookId: 1 }, { rootId: 1 }];
    default: return [{}];
  }
}

/** Named malformed payloads, always included so coverage is deterministic. */
function adversarialCatalog() {
  const rand = mulberry32(SEED_MANIFEST.adversarialCatalog);
  return [
    { name: 'null', payload: { value: null } },
    { name: 'nan', payload: { page: NaN, rect: { x: NaN, y: 0, w: 0.1, h: 0.1 } } },
    { name: 'infinity', payload: { page: Infinity, w: -Infinity } },
    { name: 'huge-number', payload: { id: Number.MAX_VALUE * 2, page: Number.MAX_SAFE_INTEGER } },
    { name: 'negative-page', payload: { bookId: 1, page: -7 } },
    { name: 'rect-outside-unit', payload: { rect: { x: 1.7, y: -0.4, w: 3, h: -2 } } },
    { name: 'rect-exceeds-page', payload: { rect: { x: 0.8, y: 0.8, w: 0.5, h: 0.5 } } },
    { name: 'deeply-nested', payload: { data: deepObject(12) } },
    { name: 'quoted-string', payload: { quote: '"quoted"', title: "'</script>" } },
    { name: 'script-tag', payload: { text: '<script>alert("b5")</script>' } },
    { name: 'unicode-emoji', payload: { note: '\u{1f4d6}🔥 café \u202e' } },
    { name: 'array-as-object', payload: { rect: [0, 0, 1, 1], selectionRef: [1, 2, 3] } },
    { name: 'array-of-duplicate-ids', payload: { items: [{ id: 1 }, { id: 1 }] } },
    { name: 'random-seed-probe', payload: genValue(rand) }
  ];
}

function randomPayload(rand, op) {
  const p = {};
  const locationOps = new Set(['openAt', 'upsert', 'remove', 'capture', 'suggest', 'link', 'navigate', 'ask', 'graph']);
  if (locationOps.has(op) && rand() < 0.6) {
    p.bookId = genNumber(rand);
    p.page = genNumber(rand);
    if (rand() < 0.5) p.rect = genRect(rand);
    if (rand() < 0.4) p.quote = genString(rand);
  }
  const n = 1 + Math.floor(rand() * 7);
  for (let i = 0; i < n; i++) p[pick(rand, FIELDS)] = genValue(rand);
  if (op === 'ask') {
    p.scope = pick(rand, ['selection', 'page', 'chapter', 'book', 'books', 'library', 'bogus', null]);
    p.question = genString(rand);
    p.mode = pick(rand, ['summary', 'explain', 'questions', 'flashcard', null]);
  }
  if (rand() < 0.15) p.selectionRef = genValue(rand);
  return p;
}

/** Fully materialized, deterministic case list for one op. */
function casesFor(key, op, sampleCount) {
  const n = sampleCount == null ? SAMPLES : sampleCount;
  const rand = mulberry32(SEED_MANIFEST.features[key] ^ 0x5a5a5a5a);
  const out = [];
  for (const p of canonicalPayloads(op)) out.push({ tag: 'canonical', payload: snapshot(p) });
  for (const c of adversarialCatalog()) out.push({ tag: `adversarial:${c.name}`, payload: snapshot(c.payload) });
  while (out.length < n) out.push({ tag: `random:${out.length}`, payload: randomPayload(rand, op) });
  return out;
}

function collectQuotes(cases) {
  const quotes = new Set([STORED_QUOTE]);
  const walk = (v, depth) => {
    if (v == null || typeof v !== 'object' || depth > 24) return;
    if (Array.isArray(v)) { for (const e of v) walk(e, depth + 1); return; }
    if (typeof v.quote === 'string' && v.quote) quotes.add(v.quote);
    for (const k of Object.keys(v)) walk(v[k], depth + 1);
  };
  for (const c of cases) walk(c.payload, 0);
  return quotes;
}

/* ------------------------------------------------------------ clone / show */
function snapshot(value) {
  try { return structuredClone(value); } catch (_) {
    if (Array.isArray(value)) return value.map(snapshot);
    if (value && typeof value === 'object') {
      const out = {};
      for (const k of Object.keys(value)) out[k] = snapshot(value[k]);
      return out;
    }
    return value;
  }
}

function describe(value, max) {
  const cap = max == null ? 400 : max;
  let s;
  try {
    s = JSON.stringify(value, (_k, v) => {
      if (typeof v === 'bigint') return String(v);
      if (typeof v === 'function') return '[Function]';
      if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
      if (v === undefined) return '[undefined]';
      return v;
    });
  } catch (_) { s = String(value); }
  return s == null ? String(value) : s.length > cap ? s.slice(0, cap) + '…' : s;
}

/* -------------------------------------------------------------- invariants */
const LOCATION_MARKERS = ['bookId', 'book_id', 'quote', 'rect', 'chapter', 'section', 'documentId'];
const CITATION_MARKERS = ['quote', 'confidence', 'documentId'];

function looksLikeCitation(v) {
  // A location ref also carries `source` (the extraction method object). Only
  // treat a primitive/string source as a citation so a location is not
  // incorrectly audited against the citation-source enum.
  // A citation is an object with BOTH a source label and a quote. A generic
  // layout/trail record that happens to carry a `source` metadata field is
  // not a citation and must not be audited against the citation enum.
  return v && typeof v === 'object' && 'source' in v && v.source != null &&
    typeof v.source !== 'object' && 'quote' in v && typeof v.quote === 'string';
}

function looksLikeLocation(v) {
  return 'page' in v && LOCATION_MARKERS.some((k) => k in v);
}

/**
 * Return a list of invariant violations found anywhere in a returned value.
 * The checker is exported so it can be exercised directly with known-bad
 * counterexamples (see generator.test.js) — this proves it is non-vacuous.
 */
function findInvariantViolations(value, opts) {
  const stored = opts && opts.storedQuotes instanceof Set ? opts.storedQuotes : new Set();
  const out = [];
  const seen = new WeakSet();
  const stack = [{ v: value, at: '$' }];
  let nodes = 0;

  while (stack.length) {
    const { v, at } = stack.pop();
    if (++nodes > 20000) { out.push(`node-budget-exceeded @ ${at}`); break; }
    if (v === null || (typeof v !== 'object' && typeof v !== 'function')) continue;
    if (seen.has(v)) continue;
    seen.add(v);

    if (Array.isArray(v)) {
      const ids = new Set();
      for (let i = 0; i < v.length; i++) {
        const el = v[i];
        if (el && typeof el === 'object' && !Array.isArray(el) && 'id' in el) {
          const key = `${typeof el.id}:${String(el.id)}`;
          if (ids.has(key)) out.push(`duplicate-id @ ${at}[${i}] (${key})`);
          else ids.add(key);
        }
      }
      for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], at: `${at}[${i}]` });
      continue;
    }

    // Location refs: page >= 1, rect components normalized in [0,1].
    if (looksLikeLocation(v)) {
      const page = Number(v.page);
      if (!Number.isFinite(page) || page < 1) {
        out.push(`page-not-normalized @ ${at}.page (${describe(v.page, 80)})`);
      }
    }
    if ('rect' in v && v.rect !== null && v.rect !== undefined) {
      const r = v.rect;
      if (typeof r !== 'object' || Array.isArray(r)) {
        out.push(`rect-not-object @ ${at}.rect (${describe(r, 80)})`);
      } else {
        for (const k of ['x', 'y', 'w', 'h']) {
          if (!(k in r)) continue;
          const n = r[k];
          if (!Number.isFinite(n) || n < 0 || n > 1) {
            out.push(`rect-out-of-unit @ ${at}.rect.${k} (${describe(n, 80)})`);
          }
        }
        const x = Number(r.x), y = Number(r.y);
        const w = Number(r.w == null ? r.width : r.w);
        const h = Number(r.h == null ? r.height : r.h);
        if ([x, y, w, h].every(Number.isFinite) && (x + w > 1 + 1e-9 || y + h > 1 + 1e-9)) {
          out.push(`rect-exceeds-page @ ${at}.rect (${describe(r, 80)})`);
        }
      }
    }

    // Citations: source enum + no book-labelled generated text.
    if (looksLikeCitation(v)) {
      if (v.source !== 'book' && v.source !== 'inference') {
        out.push(`citation-source-not-enum @ ${at}.source (${describe(v.source, 80)})`);
      }
      if (v.source === 'book' && typeof v.quote === 'string' && v.quote.length > 0 && !stored.has(v.quote)) {
        out.push(`ungrounded-book-quote @ ${at}.quote (${describe(v.quote, 120)})`);
      }
    }

    for (const k of Object.keys(v)) stack.push({ v: v[k], at: `${at}.${k}` });
  }
  return out;
}

/** Invoke one op case. Never throws for a target failure; returns a verdict. */
async function invokeOp(fn, payload, storedQuotes) {
  const before = snapshot(payload);
  let value;
  let status = 'ok';
  try {
    value = await fn(payload);
  } catch (err) {
    const mutated = !isDeepStrictEqual(before, payload);
    if (!(err instanceof Error)) {
      return { status: 'non-error-throw', thrown: describe(err), mutated };
    }
    return { status: 'rejected', error: err, mutated };
  }
  return {
    status,
    value,
    mutated: !isDeepStrictEqual(before, payload),
    violations: findInvariantViolations(value, { storedQuotes })
  };
}

/* --------------------------------------------------------- module loading */
function loadFeatureModule(key) {
  const file = path.join(ROOT, 'main/batch5', key, 'index.js');
  try {
    require.resolve(file);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') return { status: 'PENDING', file };
    return { status: 'ERROR', file, error: err };
  }
  try {
    const mod = require(file);
    return { status: 'LOADED', file, mod };
  } catch (err) {
    return { status: 'ERROR', file, error: err };
  }
}

/* -------------------------------------------------------------- memory DB */
/** Real :memory: SQLite via node:sqlite (Node >= 22), no native addon needed. */
function openMemoryDb() {
  // Plain Node >=22 has node:sqlite; Electron's Node build does not. The repo
  // ships better-sqlite3 compiled for Electron, so try both in order.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    if (typeof db.pragma !== 'function') {
      db.pragma = (sql) => db.exec('PRAGMA ' + String(sql).replace(/^PRAGMA\s+/i, ''));
    }
    // Batch5 tables reference books(id). Provision the FK target so a feature
    // service can be constructed inside the fuzz harness.
    db.exec('CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, title TEXT)');
    return db;
  } catch (_) {
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    if (typeof db.pragma !== 'function') db.pragma = (sql) => db.exec('PRAGMA ' + sql);
    db.exec('CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY, title TEXT)');
    return db;
  }
}

function schemaSnapshot(db) {
  const rows = db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
  ).all();
  return rows.map((r) => ({
    type: r.type, name: r.name, tbl_name: r.tbl_name, sql: r.sql == null ? null : String(r.sql)
  }));
}

/** Returns findings (empty means the invariant held). */
function checkMigrateIdempotency(mod, db) {
  const findings = [];
  if (typeof mod.migrate !== 'function') return ['migrate is not a function'];
  try {
    mod.migrate(db);
  } catch (err) {
    findings.push(`first migrate() threw: ${err && err.stack ? err.stack : String(err)}`);
    return findings;
  }
  const first = schemaSnapshot(db);
  try {
    mod.migrate(db);
  } catch (err) {
    findings.push(`second migrate() threw: ${err && err.stack ? err.stack : String(err)}`);
    return findings;
  }
  const second = schemaSnapshot(db);
  if (!isDeepStrictEqual(first, second)) {
    findings.push(
      `migrate() not idempotent:\n  first = ${describe(first, 900)}\n  second = ${describe(second, 900)}`
    );
  }
  return findings;
}

/* ------------------------------------------------------------ IPC registry */
function collectChannels(mod, ctx) {
  const channels = [];
  const handles = [];
  const ipcMain = {
    handle(channel, fn) {
      channels.push(String(channel));
      handles.push({ channel: String(channel), fn });
    },
    on() {}, once() {}, removeHandler() {}
  };
  let error = null;
  try {
    mod.registerIpc({ ipcMain, service: ctx.service, broadcast() {} });
  } catch (err) {
    error = err;
  }
  return { channels, handles, error };
}

function channelFindings(key, channels, error) {
  const findings = [];
  if (error) {
    findings.push(error instanceof Error
      ? `registerIpc threw Error: ${error.message}`
      : `registerIpc threw NON-ERROR: ${describe(error)}`);
  }
  const seen = new Set();
  for (const c of channels) {
    const expected = `batch5:${key}:`;
    if (!c.startsWith(expected)) findings.push(`channel not namespaced: ${c} (expected ${expected}*)`);
    if (seen.has(c)) findings.push(`duplicate channel within ${key}: ${c}`);
    seen.add(c);
  }
  return findings;
}

/* ------------------------------------------------------- page-turn literals */
function pageTurnSnapshot() {
  let src;
  try {
    src = fs.readFileSync(PANE_FILE, 'utf8');
  } catch (err) {
    return { available: false, error: err.message, file: PANE_FILE };
  }
  // Strip comments so a comment containing "showCover: false" cannot satisfy
  // the assertion on its own.
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const showCover = Array.from(code.matchAll(/showCover\s*:\s*([A-Za-z0-9_.]+)/g))
    .map((m) => m[1]);
  const speedMatch = code.match(/\{\s*slow\s*:\s*(\d+)\s*,\s*normal\s*:\s*(\d+)\s*,\s*quick\s*:\s*(\d+)\s*,\s*instant\s*:\s*(\d+)\s*\}/);
  const speeds = speedMatch
    ? { slow: Number(speedMatch[1]), normal: Number(speedMatch[2]), quick: Number(speedMatch[3]), instant: Number(speedMatch[4]) }
    : null;
  const numberOpt = (name) => {
    const m = code.match(new RegExp(`${name}\\s*:\\s*([0-9.]+)`));
    return m ? Number(m[1]) : null;
  };
  return {
    available: true,
    file: PANE_FILE,
    showCover,
    speeds,
    speedWhitelist: /\[\s*'slow'\s*,\s*'normal'\s*,\s*'quick'\s*,\s*'instant'\s*\]/.test(code),
    swipeDistance: numberOpt('swipeDistance'),
    maxShadowOpacity: numberOpt('maxShadowOpacity'),
    minFlipWidth: numberOpt('minFlipWidth')
  };
}

module.exports = {
  HERE,
  ROOT,
  PANE_FILE,
  SEED_MANIFEST,
  SAMPLES,
  OPS,
  FEATURE_KEYS,
  STORED_QUOTE,
  mulberry32,
  MALFORMED_SCALARS,
  adversarialCatalog,
  canonicalPayloads,
  casesFor,
  collectQuotes,
  snapshot,
  describe,
  findInvariantViolations,
  invokeOp,
  loadFeatureModule,
  openMemoryDb,
  schemaSnapshot,
  checkMigrateIdempotency,
  collectChannels,
  channelFindings,
  pageTurnSnapshot
};
