#!/usr/bin/env node
/* ============================================================================
   Research workspace benchmark.

   What this measures, and why these three things:

     space switch      the prompt for the whole feature is "switch instantly".
                       The model half is pure data, so it is timed directly:
                       if switching a workspace costs a millisecond of model
                       work, any delay the reader feels is document mounting.
     cross-doc search  search must read the FTS index, never re-parse a PDF.
                       The library is synthetic and its pages are already in
                       the index, so a hit here is an index hit by construction.
     snapshot          saving and restoring a workspace set is a JSON round
                       trip plus one row; a snapshot that takes a second is a
                       snapshot nobody takes.

   Run with the app's own runtime (better-sqlite3 is built for the Electron ABI):

     ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       benchmarks/workspace/bench-workspace.js [--books=200] [--pages=120] [--label=run]

   Every number below comes from a call this file timed.
   ========================================================================== */
const fs = require('node:fs');
const path = require('node:path');

const { createStore } = require('../../main/store');
const { ensureWorkspaceSchema } = require('../../main/workspace/schema');
const { createWorkspaceStore } = require('../../main/workspace/store');
const h = require('../lib/harness');
const Space = require('../../renderer/workspace/space-model.js');

function parseArgs(argv) {
  const out = { label: 'workspace', books: 200, pages: 120, out: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--books=')) out.books = Math.max(1, Number(arg.slice(8)) || 200);
    else if (arg.startsWith('--pages=')) out.pages = Math.max(1, Number(arg.slice(8)) || 120);
    else if (arg.startsWith('--label=')) out.label = arg.slice(8);
    else if (arg.startsWith('--out=')) out.out = arg.slice(6);
  }
  if (!out.out) out.out = path.join(__dirname, '..', 'results', `workspace-${out.label}.json`);
  return out;
}

const WORDS = ('attention transformer embedding token sequence encoder decoder gradient likelihood '
  + 'retrieval corpus query relevance document passage inference sampling temperature representation '
  + 'alignment objective evaluation benchmark baseline ablation hypothesis evidence method dataset').split(' ');

/** Deterministic pseudo-random so two runs on one machine are comparable. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function sentence(rand, n, salt) {
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(WORDS[Math.floor(rand() * WORDS.length)]);
  if (salt) out.push(salt);
  return `${out.join(' ')}.`;
}

function buildLibrary({ books, pages }) {
  const store = createStore(':memory:');
  ensureWorkspaceSchema(store.getDb());
  const rand = rng(20261118);
  const ids = [];
  for (let b = 0; b < books; b += 1) {
    const id = store.addBook({
      title: `Research Paper ${b + 1}: ${sentence(rand, 3)}`,
      author: `Author ${b % 37}`,
      path: `/library/paper-${b + 1}.pdf`
    });
    ids.push(id);
    const rows = [];
    for (let p = 1; p <= pages; p += 1) {
      // One term per document appears on every page, so a search for it is a
      // worst case: every document matches, and grouping matters.
      rows.push({ page: p, text: `${sentence(rand, 18)} uniqueterm${b} ${sentence(rand, 6)}` });
    }
    store.indexBookPages(id, rows);
  }
  return { store, ids, rand };
}

function main() {
  const args = parseArgs(process.argv);
  const t0 = Date.now();
  const { store, ids, rand } = buildLibrary(args);
  const buildMs = Date.now() - t0;
  const workspace = createWorkspaceStore({ db: store.getDb() });

  const report = {
    label: args.label,
    at: new Date().toISOString(),
    dataset: {
      books: args.books,
      pagesPerBook: args.pages,
      pages: args.books * args.pages,
      buildMs,
      // An in-memory database has no file; report the page count instead.
      dbBytes: Number(store.getDb().prepare('PRAGMA page_count').pluck().get()) * Number(store.getDb().prepare('PRAGMA page_size').pluck().get())
    },
    search: {},
    snapshots: {},
    relationships: {}
  };

  // ----------------------------------------------------- workspace model --
  // Switching workspaces is a pointer change plus a serialize; mounting pages is
  // measured by the reader benchmarks, not here.
  const model = Space.createState({ workspace: { name: 'Bench' } });
  for (let w = 0; w < 12; w += 1) {
    const space = w === 0 ? Space.active(model) : Space.addWorkspace(model, { name: `Space ${w + 1}` });
    for (let t = 0; t < 10; t += 1) {
      Space.openTab(model, space.id, { bookId: w * 10 + t + 1, title: `Paper ${w * 10 + t + 1}` });
    }
  }
  const idsInModel = model.workspaces.map((w) => w.id);
  let flip = 0;
  const switchSamples = h.timeSync(() => {
    flip += 1;
    Space.setActive(model, idsInModel[flip % idsInModel.length]);
  }, { iterations: 200, warmup: 10 });
  const serializeSamples = h.timeSync(() => Space.serialize(model, { closedCleanly: true }), { iterations: 50, warmup: 5 });
  const normalizeSamples = h.timeSync(() => Space.normalize(Space.serialize(model, { closedCleanly: true })), { iterations: 30, warmup: 3 });
  report.workspaces = {
    count: model.workspaces.length,
    tabsPerWorkspace: 10,
    setActive: h.roundStats(h.stats(switchSamples)),
    serialize: h.roundStats(h.stats(serializeSamples)),
    normalize: h.roundStats(h.stats(normalizeSamples)),
    payloadBytes: Buffer.byteLength(JSON.stringify(Space.serialize(model, { closedCleanly: true })))
  };

  // ---------------------------------------------------------------- search --
  const queries = [
    { name: 'common-term', q: 'attention' },
    { name: 'document-specific', q: 'uniqueterm7' },
    { name: 'phrase', q: 'attention transformer' },
    { name: 'no-hits', q: 'zzzznotthere' }
  ];
  for (const { name, q } of queries) {
    const samples = h.timeSync(() => workspace.search(q, { limit: 200, perBook: 3 }), { iterations: 20, warmup: 3 });
    const result = workspace.search(q, { limit: 200, perBook: 3 });
    report.search[name] = {
      ...h.roundStats(h.stats(samples)),
      documents: result.results.length,
      hits: result.results.reduce((n, r) => n + r.hits.length, 0),
      scope: result.scope
    };
  }

  // ------------------------------------------ search on a scoped document --
  const scopeSamples = h.timeSync(
    () => workspace.search('attention', { bookIds: [ids[0]], limit: 200, perBook: 4 }),
    { iterations: 20, warmup: 3 }
  );
  report.search.scoped = {
    ...h.roundStats(h.stats(scopeSamples)),
    scope: workspace.search('attention', { bookIds: [ids[0]] }).scope
  };

  // ------------------------------------------------------------- snapshots --
  const spacesState = {
    version: 2,
    workspaces: [],
    activeId: 'w0'
  };
  for (let w = 0; w < 4; w += 1) {
    spacesState.workspaces.push({
      id: `w${w}`,
      name: `Workspace ${w + 1}`,
      color: 'blue',
      tabs: Array.from({ length: 8 }, (_, i) => ({
        id: `t${w}_${i}`,
        bookId: String(ids[(w * 8 + i) % ids.length]),
        title: `Paper ${ids[(w * 8 + i) % ids.length]}`,
        view: { page: 1 + Math.floor(rand() * 40) }
      })),
      groups: [{ id: `g${w}`, name: 'Background', color: 'teal' }]
    });
  }
  const saveSamples = h.timeSync(
    () => workspace.saveSnapshot({ workspaceName: 'Bench', name: `snap ${Math.random()}`, state: spacesState }),
    { iterations: 10, warmup: 1 }
  );
  const snapshot = workspace.listSnapshots()[0];
  const restoreSamples = h.timeSync(() => workspace.getSnapshot(snapshot.id), { iterations: 20, warmup: 2 });
  report.snapshots = {
    save: h.roundStats(h.stats(saveSamples)),
    restore: h.roundStats(h.stats(restoreSamples)),
    payloadBytes: Buffer.byteLength(JSON.stringify(spacesState)),
    tabs: spacesState.workspaces.reduce((n, w) => n + w.tabs.length, 0)
  };

  // --------------------------------------------------------- relationships --
  const relSamples = h.timeSync(() => workspace.listLinks(ids[0]), { iterations: 20, warmup: 2 });
  report.relationships = { list: h.roundStats(h.stats(relSamples)) };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);

  // A short human summary on stdout; the JSON is the artifact.
  const line = (name, s) => `${name.padEnd(22)} p50 ${String(s.p50).padStart(7)} ms   p95 ${String(s.p95).padStart(7)} ms`;
  console.log(`research workspace benchmark — ${args.books} books × ${args.pages} pages (${report.dataset.pages} pages, built in ${buildMs} ms)`);
  console.log(line('workspace:setActive', report.workspaces.setActive));
  console.log(line('workspace:serialize', report.workspaces.serialize));
  console.log(line('workspace:normalize', report.workspaces.normalize));
  for (const [name, s] of Object.entries(report.search)) console.log(line(`search:${name}`, s));
  console.log(line('snapshot:save', report.snapshots.save));
  console.log(line('snapshot:restore', report.snapshots.restore));
  console.log(line('links:list', report.relationships.list));
  console.log(`written to ${args.out}`);
}

main();