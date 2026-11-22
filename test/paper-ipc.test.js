// test/paper-ipc.test.js
//
// The bridge is the one place a compromised renderer can reach the paper
// feature, so its rules are tested as rules: every channel answers with an
// envelope instead of throwing, a page number is an integer or nothing, a
// journal id is bounded, a style patch is a plain object, an external link is
// https, and the download path does not come from the renderer.
const { test } = require('node:test');
const assert = require('node:assert');

const { registerPaperIpc, CHANNELS } = require('../main/paper/ipc.js');

function harness(serviceOverrides = {}, { dialog = {}, shell = {} } = {}) {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const calls = [];
  const service = {
    overview: () => ({ papers: [] }),
    listTextures: () => [],
    appearanceFor: (request) => {
      calls.push(request);
      return { ref: 'everyday-blank' };
    },
    apply: (request) => {
      calls.push(request);
      return { ref: request.ref };
    },
    customize: (request) => {
      calls.push(request);
      return { ref: 'everyday-blank' };
    },
    clear: (request) => {
      calls.push(request);
      return { ref: 'everyday-blank' };
    },
    journalAppearance: (request) => ({ owner: null, pages: [], request }),
    resolve: () => null,
    sourceAvailability: async () => [],
    searchTextures: async (request) => {
      calls.push(request);
      return { results: [], total: 0, request };
    },
    downloadTexture: async (item) => ({ texture: { id: 1 }, item }),
    importFiles: async () => ({ results: [], imported: 0, duplicates: 0, failed: 0 }),
    setFavorite: () => ({ id: 1 }),
    deleteTexture: async () => ({ removed: true }),
    syncStatus: () => ({ configured: false }),
    setSyncFolder: () => ({ configured: true }),
    runSync: async () => ({ ok: true }),
    keyStatus: () => ({ present: false }),
    setKey: async () => ({ present: true }),
    removeKey: async () => ({ present: false }),
    ...serviceOverrides
  };

  const opened = [];
  const dialogCalls = [];
  registerPaperIpc({
    ipcMain,
    service,
    dialog: {
      showOpenDialog: async (...args) => {
        dialogCalls.push(args);
        return { canceled: false, filePaths: ['/tmp/texture.png'] };
      },
      showMessageBox: async () => ({ response: 1 }),
      ...dialog
    },
    shell: {
      openExternal: async (url) => {
        opened.push(url);
        return true;
      },
      showItemInFolder: (target) => opened.push(target),
      ...shell
    },
    log: () => {}
  });

  const call = (channel, request) => handlers.get(channel)({}, request);
  return { call, calls, opened, dialogCalls, handlers };
}

test('every channel answers with an envelope and never rejects', async () => {
  const { call, handlers } = harness({
    overview: () => {
      throw new Error('boom');
    }
  });
  for (const channel of Object.values(CHANNELS)) {
    assert.ok(handlers.has(channel), `${channel} is not registered`);
  }
  const result = await call(CHANNELS.overview);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'boom');
});

test('a page number is an integer or nothing, and a book id is positive', async () => {
  const { call, calls } = harness();
  await call(CHANNELS.appearanceGet, { bookId: 12, page: 3 });
  await call(CHANNELS.appearanceGet, { bookId: 12, page: '7' });
  await call(CHANNELS.appearanceGet, { bookId: 12, page: 2.5 });
  await call(CHANNELS.appearanceGet, { bookId: 12, page: -1 });
  await call(CHANNELS.appearanceGet, { bookId: 'global', journalId: 'trip' });

  const pages = calls.filter((request) => 'page' in request).map((request) => request.page);
  assert.deepEqual(pages.slice(0, 4), [3, 7, null, null]);
  const last = calls[calls.length - 1];
  assert.equal(last.bookId, null);
  assert.equal(last.journalId, 'trip');
});

test('a journal id is bounded and stripped of control bytes', async () => {
  const { call, calls } = harness();
  await call(CHANNELS.appearanceGet, { journalId: '  trip\n-2025  ' });
  await call(CHANNELS.appearanceGet, { journalId: 'x'.repeat(200) });
  await call(CHANNELS.appearanceGet, { journalId: 42 });
  assert.equal(calls[0].journalId, 'trip-2025');
  assert.equal(calls[1].journalId, null);
  assert.equal(calls[2].journalId, '42');
});

test('a style patch made of anything but a plain object is dropped', async () => {
  const { call, calls } = harness();
  await call(CHANNELS.appearanceApply, { ref: 'everyday-blank', style: { intensity: 0.5 } });
  await call(CHANNELS.appearanceApply, { ref: 'everyday-blank', style: [1, 2, 3] });
  await call(CHANNELS.appearanceApply, { ref: 'everyday-blank', style: 'red' });
  await call(CHANNELS.appearanceApply, { ref: 'everyday-blank', style: null });

  assert.deepEqual(calls[0].style, { intensity: 0.5 });
  assert.equal(calls[1].style, null);
  assert.equal(calls[2].style, null);
  assert.equal(calls[3].style, null);
});

test('a scope that is not one of the three is treated as the journal', async () => {
  const { call, calls } = harness();
  await call(CHANNELS.appearanceApply, { journalId: 'j', ref: 'everyday-blank', scope: 'page' });
  await call(CHANNELS.appearanceApply, { journalId: 'j', ref: 'everyday-blank', scope: 'global' });
  await call(CHANNELS.appearanceApply, { journalId: 'j', ref: 'everyday-blank', scope: 'everything' });
  assert.deepEqual(calls.map((request) => request.scope), ['page', 'global', 'journal']);
});

test('a search query is bounded rather than rejected', async () => {
  const { call, calls } = harness();
  const long = 'a'.repeat(500);
  await call(CHANNELS.search, { query: long, source: 'openverse', page: 2 });
  assert.equal(calls[0].query.length, 120);
  assert.equal(calls[0].source, 'openverse');
  assert.equal(calls[0].page, 2);
});

test('a preview of a paper that does not exist is a refusal, not a crash', async () => {
  const { call } = harness({ resolve: () => null });
  const result = await call(CHANNELS.preview, { ref: 'tex:deadbeefdeadbeef' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

test('an external link is opened only when it is https', async () => {
  const { call, opened } = harness();
  await call(CHANNELS.openLicense, { url: 'https://creativecommons.org/licenses/by/4.0/' });
  await call(CHANNELS.openLicense, { url: 'http://example.test/x' });
  await call(CHANNELS.openLicense, { url: 'file:///etc/passwd' });
  await call(CHANNELS.openLicense, { url: 'javascript:alert(1)' });
  assert.deepEqual(opened, ['https://creativecommons.org/licenses/by/4.0/']);
});

test('the file picker is the only way an import path is chosen', async () => {
  const imported = [];
  const { call, dialogCalls } = harness({
    importFiles: async (paths) => {
      imported.push(paths);
      return { results: [], imported: 0, duplicates: 0, failed: 0 };
    }
  });

  // The picker channel ignores whatever the renderer claims, and the drop
  // channel is the only one that takes renderer paths at all — one bounded
  // string, which the main process still validates before touching.
  await call(CHANNELS.import, { paths: ['/etc/passwd'] });
  assert.equal(dialogCalls.length, 1);
  assert.deepEqual(imported[0], ['/tmp/texture.png']);

  await call(CHANNELS.importPaths, { paths: ['/Users/someone/Downloads/paper.png'] });
  assert.deepEqual(imported[1], ['/Users/someone/Downloads/paper.png']);
});

test('a download carries only the fields a source result has', async () => {
  let received = null;
  const { call } = harness({
    downloadTexture: async ({ item }) => {
      received = item;
      return { texture: { id: 1 } };
    }
  });
  await call(CHANNELS.download, {
    item: {
      sourceId: 'openverse',
      id: 'abc',
      title: 'Linen',
      creator: 'Ada',
      license: 'CC0 1.0',
      imageUrl: 'https://example.test/a.jpg',
      // Not part of a result: these must not travel.
      filePath: '/etc/passwd',
      command: 'rm -rf /'
    }
  });
  assert.equal(received.id, 'abc');
  assert.equal(received.imageUrl, 'https://example.test/a.jpg');
  assert.equal(received.filePath, undefined);
  assert.equal(received.command, undefined);
});

test('the Unsplash key is proved and removed, and cannot be read back', async () => {
  const { call } = harness();
  for (const channel of [CHANNELS.keyStatus, CHANNELS.keySet, CHANNELS.keyRemove]) {
    const result = await call(channel, { key: 'abc123' });
    assert.equal(result.ok, true);
    assert.equal(JSON.stringify(result).includes('abc123') && channel === CHANNELS.keySet, false, `${channel} echoed the key`);
  }
});

test('the sync folder is never a renderer string', async () => {
  const folders = [];
  const { call } = harness(
    {
      setSyncFolder: (folder) => {
        folders.push(folder);
        return { configured: Boolean(folder) };
      }
    },
    { dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['/Users/someone/Dropbox/Flipbook'] }) } }
  );
  await call(CHANNELS.syncChoose, { folder: '/etc' });
  assert.deepEqual(folders, ['/Users/someone/Dropbox/Flipbook']);
});
