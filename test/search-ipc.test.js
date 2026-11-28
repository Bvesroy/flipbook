/* ============================================================================
   test/search-ipc.test.js — the bridge contract between the renderer and the
   search service.

   The engine has its own behavioural tests; this one covers the seam: every
   channel the preload exposes must exist, every channel must return a shape the
   UI can render, and a query error must come back as an empty result set with
   `pass: 'error'` rather than as a rejected promise the panel cannot draw.
   ========================================================================== */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { createStore } = require('../main/store');
const { createSearchService } = require('../main/search/service');
const { registerSearchIpc } = require('../main/search/ipc');

/** A miniature ipcMain: records handlers so the test can call them directly. */
function fakeIpc() {
  const handlers = new Map();
  return {
    handle: (channel, fn) => handlers.set(channel, fn),
    has: (channel) => handlers.has(channel),
    invoke: (channel, ...args) => {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`no handler for ${channel}`);
      return fn({}, ...args);
    },
    channels: () => [...handlers.keys()]
  };
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-sxipc-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  const service = createSearchService({ store });
  const ipc = fakeIpc();
  registerSearchIpc({ ipcMain: ipc, service });
  return { dir, store, service, ipc };
}

const REQUIRED = [
  'search:query',
  'search:suggest',
  'search:related',
  'search:history',
  'search:history:clear',
  'search:coverage',
  'search:diagnostics',
  'search:integrity',
  'search:indexDoc',
  'search:removeDoc',
  'search:reindexBook',
  'search:indexAll',
  'search:cancel',
  'search:rebuild',
  'search:scanChanges',
  'search:watch',
  'search:unwatch',
  'search:setWeights',
  'search:weights',
  'search:target',
  'search:setOcr'
];

test('every channel the preload calls is registered', () => {
  const { ipc } = fixture();
  const missing = REQUIRED.filter((channel) => !ipc.has(channel));
  assert.deepEqual(missing, [], `missing channels: ${missing.join(', ')}`);
});

test('a query round-trips through the channel with the shape the panel renders', async () => {
  const { store, ipc, dir } = fixture();
  const file = path.join(dir, 'optics.txt');
  fs.writeFileSync(file, 'Telescope optics. Collimation of the primary mirror each season.\n');
  const bookId = store.addBook({ title: 'Optics', path: file, format: 'txt' });

  await ipc.invoke('search:indexAll', { force: true });

  const result = await ipc.invoke('search:query', 'collimation', {}, { limit: 5 });
  assert.equal(result.pass, 'strict');
  assert.ok(result.results.length >= 1);
  const first = result.results[0];
  for (const key of ['docId', 'title', 'snippet', 'snippetHtml', 'score', 'page', 'matchedTerms']) {
    assert.ok(key in first, `result is missing ${key}`);
  }
  assert.equal(Number(first.id), bookId);
  assert.match(first.snippetHtml, /<mark class="sx-mark">/);
  assert.ok(result.tookMs >= 0 && result.total >= 1);
});

test('query failures are shaped, not thrown', async () => {
  const { store, dir } = fixture();
  const service = createSearchService({ store });
  const ipc = fakeIpc();
  registerSearchIpc({
    ipcMain: ipc,
    service: {
      ...service,
      search: () => { throw new Error('index is locked'); }
    }
  });

  const result = await ipc.invoke('search:query', 'anything', {}, {});
  assert.equal(result.pass, 'error');
  assert.equal(result.total, 0);
  assert.deepEqual(result.results, []);
  assert.match(result.error, /locked/);
  assert.ok(dir);
});

test('history records what was searched and can be cleared', async () => {
  const { store, ipc, dir } = fixture();
  const file = path.join(dir, 'notes.txt');
  fs.writeFileSync(file, 'Aperture and focal ratio.\n');
  store.addBook({ title: 'Notes', path: file, format: 'txt' });
  await ipc.invoke('search:indexAll', { force: true });

  await ipc.invoke('search:query', 'aperture', {}, {});
  const history = await ipc.invoke('search:history', 5);
  assert.ok(history.includes('aperture'), 'the query is remembered for the panel');

  await ipc.invoke('search:history:clear');
  assert.deepEqual(await ipc.invoke('search:history', 5), []);
});

test('coverage and weights are readable and writable through the bridge', async () => {
  const { ipc } = fixture();
  const coverage = await ipc.invoke('search:coverage');
  assert.equal(typeof coverage.documents, 'number');

  const weights = await ipc.invoke('search:setWeights', { body: 3 });
  assert.equal(weights.body, 3);
  const read = await ipc.invoke('search:weights');
  assert.equal(read.body, 3);
});
