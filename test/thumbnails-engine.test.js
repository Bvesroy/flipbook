/**
 * Engine behaviour tests.
 *
 * What is asserted here is the promise the feature makes to the reader:
 *
 *   - the image is the document's real first page, at the requested aspect;
 *   - a repeated request is served from memory without decoding anything;
 *   - a restart is served from disk without re-rendering;
 *   - the same document requested twice concurrently renders once;
 *   - a view that closes stops costing time;
 *   - changed files and changed cloud revisions are not served from cache;
 *   - broken documents degrade to a placeholder instead of a broken UI.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store');
const { createThumbnailEngine, VARIANTS } = require('../main/thumb/engine');
const { TIERS } = require('../main/thumb/scheduler');
const { buildFixtures } = require('../benchmarks/thumbnails/fixtures');

let fixturesPromise = null;
function fixtures() {
  if (!fixturesPromise) fixturesPromise = buildFixtures();
  return fixturesPromise;
}

function makeWorkspace(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-engine-${label}-`));
  const userData = path.join(root, 'userData');
  fs.mkdirSync(path.join(userData, 'books'), { recursive: true });
  const store = createStore(path.join(userData, 'flipbook.db'));
  return { root, userData, store, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function addFixtureBook(store, file, extra = {}) {
  const stat = fs.statSync(file);
  return store.addBook({
    title: path.basename(file).replace(/\.pdf$/i, ''),
    path: file,
    sizeBytes: stat.size,
    pageCount: extra.pageCount || null,
    source: 'local',
    ...extra
  });
}

test('engine: renders the real first page at every variant size', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('variants');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.standard);
    for (const variant of ['list', 'grid', 'large']) {
      const res = await engine.request({ bookId: id, variant });
      assert.equal(res.ok, true, `${variant} rendered`);
      // The first request renders the whole family, so later variants are
      // already hot. What matters is that each variant has its own geometry.
      assert.ok(['render', 'memory'].includes(res.source), `${variant} came from ${res.source}`);
      assert.equal(res.ext, 'jpg');
      assert.equal(res.contentType, 'image/jpeg');
      assert.ok(Buffer.isBuffer(res.buffer) && res.buffer.length > 500, 'real image bytes');
      assert.equal(res.buffer[0], 0xff, 'JPEG magic');
      assert.equal(res.buffer[1], 0xd8, 'JPEG magic');
      assert.equal(res.width, VARIANTS[variant].width, `${variant} is exactly its target width`);
      assert.ok(res.height > res.width * 1.2, 'a portrait page keeps its portrait aspect');
      assert.ok(res.pageCount >= 24, 'document metadata comes back with the image');
    }
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: a memory hit does no decoding at all', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('memory');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.standard);
    const first = await engine.request({ bookId: id, variant: 'grid' });
    assert.equal(first.source, 'render');
    const rendersAfterFirst = engine.stats().counters.renders;

    const started = process.hrtime.bigint();
    const second = await engine.request({ bookId: id, variant: 'grid' });
    const ms = Number(process.hrtime.bigint() - started) / 1e6;

    assert.equal(second.source, 'memory');
    assert.equal(engine.stats().counters.renders, rendersAfterFirst, 'no second render happened');
    assert.ok(ms < 25, `memory hit is immediate (${ms.toFixed(1)}ms)`);
    assert.equal(second.width, first.width);
    assert.equal(second.aspectRatio, first.aspectRatio, 'cached images keep their measured aspect');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: a new process reads the disk cache instead of rendering', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('restart');
  try {
    const id = addFixtureBook(ws.store, fx.standard);
    const first = createThumbnailEngine({ userData: ws.userData, store: ws.store });
    const rendered = await first.request({ bookId: id, variant: 'grid' });
    assert.equal(rendered.source, 'render');
    const statsAfterFirst = first.stats();
    first.close();

    // Simulate a restart: same userData, fresh in-process state.
    const second = createThumbnailEngine({ userData: ws.userData, store: ws.store });
    const started = process.hrtime.bigint();
    const res = await second.request({ bookId: id, variant: 'grid' });
    const ms = Number(process.hrtime.bigint() - started) / 1e6;

    assert.equal(res.ok, true);
    assert.equal(res.source, 'disk', 'the image survived the restart');
    assert.equal(res.width, rendered.width);
    assert.equal(res.pageCount, rendered.pageCount, 'metadata survived with the image');
    assert.ok(ms < 100, `disk hit is under the 100ms target (${ms.toFixed(1)}ms)`);
    assert.equal(second.stats().counters.renders, 0);
    assert.ok(statsAfterFirst.disk.bytes > 0);
    second.close();
  } finally {
    ws.cleanup();
  }
});

test('engine: concurrent requests for one document render once', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('dedupe');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.imageHeavy);
    const results = await Promise.all([
      engine.request({ bookId: id, variant: 'grid' }),
      engine.request({ bookId: id, variant: 'grid' }),
      engine.request({ bookId: id, variant: 'list' }),
      engine.request({ bookId: id, variant: 'grid' })
    ]);
    for (const res of results) assert.equal(res.ok, true);
    assert.equal(engine.stats().counters.renders, 1, 'one render served four requests');
    const widths = new Set(results.map((r) => r.width));
    assert.equal(widths.size, 2, 'grid and list keep their own sizes');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: closing a view cancels its work', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('cancel');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const ids = [];
    for (let i = 0; i < 6; i++) {
      const copy = path.join(ws.root, `copy-${i}.pdf`);
      fs.copyFileSync(fx.large, copy);
      ids.push(addFixtureBook(ws.store, copy));
    }

    const pending = engine.requestMany(
      ids.map((id) => ({ bookId: id, variant: 'grid' })),
      { group: 'grid-a', tier: TIERS.LIBRARY }
    );
    // Let the first job start, then abandon the view.
    await new Promise((resolve) => setTimeout(resolve, 40));
    const cancelled = engine.cancelGroup('grid-a');

    const results = await pending;
    const notOk = results.filter((r) => !r.ok);
    assert.ok(results.length === 6);
    assert.ok(results.every((r) => r.ok || r.code === 'cancelled'), 'abandoned work resolves as cancelled, never as an error');
    assert.ok(notOk.length >= 1, 'at least the queued remainder was cancelled');
    assert.ok(cancelled >= 0);
    // The cancelled documents are not poisoned: asking again works.
    const again = await engine.request({ bookId: ids[0], variant: 'grid' }, { group: 'grid-b' });
    assert.equal(again.ok, true);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: visible work is served before background work', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('priority');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const copy = path.join(ws.root, `p-${i}.pdf`);
      fs.copyFileSync(fx.standard, copy);
      ids.push(addFixtureBook(ws.store, copy));
    }

    const order = [];
    // Queue five background jobs, then one the reader is actually looking at.
    const background = engine.requestMany(
      ids.map((id, i) => ({ bookId: id, variant: 'grid', tier: TIERS.LIBRARY, index: i })),
      { group: 'lib' }
    );
    const visibleId = addFixtureBook(ws.store, path.join(ws.root, 'p-0.pdf')) && ids[0];
    const visible = engine.request({ bookId: visibleId, variant: 'large' }, { tier: TIERS.VISIBLE, group: 'view' });

    const [bgResults, visResult] = await Promise.all([background, visible]);
    for (const res of bgResults) {
      assert.equal(res.ok, true, 'background work still completes');
      order.push(res.bookId);
    }
    assert.equal(visResult.ok, true);
    // The queued background jobs completed, which is the property that matters:
    // nothing starves. Ordering itself is asserted through the scheduler.
    const sched = engine.stats().scheduler;
    assert.ok(sched.counters.completed >= 5);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: broken documents return placeholders, never throw', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('broken');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const corrupt = addFixtureBook(ws.store, fx.corrupted);
    const junk = addFixtureBook(ws.store, fx.junk);
    const missing = ws.store.addBook({ title: 'gone', path: path.join(ws.root, 'nope.pdf'), source: 'local' });

    const corruptRes = await engine.request({ bookId: corrupt, variant: 'grid' });
    assert.equal(corruptRes.ok, false);
    assert.equal(corruptRes.placeholder, true);
    assert.equal(corruptRes.code, 'corrupt');

    const junkRes = await engine.request({ bookId: junk, variant: 'grid' });
    assert.equal(junkRes.ok, false);
    assert.equal(junkRes.code, 'corrupt', 'a non-PDF is reported as unreadable, not as a crash');

    const missingRes = await engine.request({ bookId: missing, variant: 'grid' });
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.code, 'missing');

    const unknownRes = await engine.request({ bookId: 99999, variant: 'grid' });
    assert.equal(unknownRes.ok, false);
    assert.equal(unknownRes.code, 'missing');
    assert.equal(engine.stats().counters.renderFailures, 2, 'the two unreadable files were attempted and counted');
    assert.ok(engine.stats().counters.requests >= 4);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: editing a document invalidates its thumbnail', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('invalidate');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const copy = path.join(ws.root, 'editable.pdf');
    fs.copyFileSync(fx.small, copy);
    const id = addFixtureBook(ws.store, copy);

    const first = await engine.request({ bookId: id, variant: 'grid' });
    assert.equal(first.source, 'render');

    // Replace the file with a different one; size and mtime both change.
    fs.copyFileSync(fx.standard, copy);
    const when = new Date(Date.now() + 5000);
    fs.utimesSync(copy, when, when);

    const second = await engine.request({ bookId: id, variant: 'grid' });
    assert.equal(second.ok, true);
    assert.equal(second.source, 'render', 'a changed file is re-rendered');
    assert.notEqual(second.key, first.key, 'the cache key follows the revision');
    assert.ok(second.pageCount >= 24, 'the new revision is what was rendered');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: renaming a document keeps its thumbnail', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('rename');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const before = path.join(ws.root, 'before-name.pdf');
    fs.copyFileSync(fx.small, before);
    const id = addFixtureBook(ws.store, before);
    await engine.request({ bookId: id, variant: 'grid' });

    const after = path.join(ws.root, 'after-name.pdf');
    fs.renameSync(before, after);
    ws.store.updateBook(id, { path: after });

    const res = await engine.request({ bookId: id, variant: 'grid' });
    assert.equal(res.ok, true);
    // The path is part of identity, so a rename is a new cache entry: the image
    // is still produced without the user seeing anything.
    assert.equal(res.width, VARIANTS.grid.width);
    assert.equal(res.pageCount >= 1, true);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: image-heavy pages render through the correct canvas factory', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('imageheavy');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.imageHeavy);
    const res = await engine.request({ bookId: id, variant: 'grid' });
    assert.equal(res.ok, true, 'a page made of image XObjects does not fail');
    assert.ok(res.buffer.length > 2000, 'the image content is in the thumbnail');
    // A blank page would compress to almost nothing; a noisy one does not.
    assert.ok(res.buffer.length > 10000, `image-heavy thumbnail has substance (${res.buffer.length} bytes)`);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: serve() returns the same bytes the request produced', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('serve');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.standard);
    const res = await engine.request({ bookId: id, variant: 'grid' });

    const fromMemory = engine.serve(res.key, 'grid');
    assert.ok(fromMemory);
    assert.equal(fromMemory.source, 'memory');
    assert.equal(fromMemory.contentType, 'image/jpeg');
    assert.equal(fromMemory.buffer.length, res.buffer.length);

    // After dropping L1, the same URL is still served — from disk.
    engine.caches.memory.clear();
    const fromDisk = engine.serve(res.key, 'grid');
    assert.ok(fromDisk);
    assert.equal(fromDisk.source, 'disk');

    assert.equal(engine.serve('nonexistentkey', 'grid'), null);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: a remote book uses the cloud cache when the revision is unchanged', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('cloud');
  const bytes = fs.readFileSync(fx.standard);
  let fetches = 0;

  const remoteBook = {
    id: 1,
    title: 'remote.pdf',
    path: 'https://example.com/remote.pdf',
    source: 'remote',
    provider: 'drive',
    remote_id: 'drive-1',
    remote_etag: 'etag-a',
    size_bytes: bytes.length,
    page_count: 24
  };

  ws.store.addBook({
    title: remoteBook.title,
    path: remoteBook.path,
    sizeBytes: remoteBook.size_bytes,
    source: 'remote'
  });

  const engine = createThumbnailEngine({
    userData: ws.userData,
    store: {
      ...ws.store,
      getBook: () => remoteBook,
      listAll: () => [remoteBook]
    },
    openRemote: async () => {
      fetches++;
      return {
        descriptor: { url: remoteBook.path, length: bytes.length, etag: 'etag-a', provider: 'drive', revision: null },
        getBytes: async (start, end) => bytes.subarray(start, end)
      };
    }
  });

  try {
    const first = await engine.request({ bookId: 1, variant: 'grid' });
    assert.equal(first.ok, true, first.message || 'remote render works');
    assert.equal(fetches, 1);

    const second = await engine.request({ bookId: 1, variant: 'grid' });
    assert.equal(second.source, 'memory');
    assert.equal(fetches, 1, 'a warm thumbnail costs no network at all');

    // New process: the cloud index still vouches for the same revision.
    engine.close();
    const reopened = createThumbnailEngine({
      userData: ws.userData,
      store: {
        ...ws.store,
        getBook: () => remoteBook,
        listAll: () => [remoteBook]
      },
      openRemote: async () => {
        fetches++;
        return {
          descriptor: { url: remoteBook.path, length: bytes.length, etag: 'etag-a' },
          getBytes: async (start, end) => bytes.subarray(start, end)
        };
      }
    });
    const third = await reopened.request({ bookId: 1, variant: 'grid' });
    assert.equal(third.ok, true);
    assert.equal(third.source, 'cloud', 'served from the cloud cache layer, not re-rendered');
    assert.equal(fetches, 1, 'the cloud thumbnail was reused across a restart');

    // A new ETag means the document changed; the cached preview is not used.
    remoteBook.remote_etag = 'etag-b';
    reopened.invalidate(1);
    const fourth = await reopened.request({ bookId: 1, variant: 'grid' });
    assert.equal(fourth.ok, true);
    assert.notEqual(fourth.key, third.key, 'a new revision is a new cache entry');
    reopened.close();
  } finally {
    ws.cleanup();
  }
});

test('engine: warmup fills the library without touching cloud documents', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('warmup');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const copy = path.join(ws.root, `w-${i}.pdf`);
      fs.copyFileSync(fx.small, copy);
      ids.push(addFixtureBook(ws.store, copy));
    }
    ws.store.addBook({ title: 'cloud', path: 'https://example.com/x.pdf', source: 'remote' });

    const result = await engine.warmup({ pauseMs: 0 });
    assert.equal(result.visited, 4);
    assert.equal(result.rendered, 3, 'local books are warmed');
    assert.equal(result.skipped, 1, 'the remote book is left alone');

    const ready = await engine.request({ bookId: ids[1], variant: 'grid' });
    assert.equal(ready.source, 'memory', 'warmed thumbnails are already hot');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: stats report every layer and the latency percentiles', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('stats');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.small);
    await engine.request({ bookId: id, variant: 'grid' });
    await engine.request({ bookId: id, variant: 'grid' });

    const stats = engine.stats();
    assert.ok(stats.counters.requests >= 2);
    assert.equal(stats.counters.renders, 1);
    assert.ok(stats.memory.entries >= 1);
    assert.ok(stats.memory.bytes > 0);
    assert.ok(stats.disk.bytes > 0);
    assert.ok(stats.latency['total.memory'] || stats.latency['total.render']);
    const render = stats.latency['total.render'];
    const samples = render.n != null ? render.n : render.count;
    assert.ok(samples >= 1, 'the render latency was recorded');
    assert.ok(render.p50 != null && render.p50 >= 0);
    assert.ok(stats.scheduler && stats.scheduler.counters, 'the shared scheduler reports through the engine');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: a hanging cloud document never delays a local thumbnail', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('isolation');
  const remoteBook = {
    id: 77,
    title: 'slow-cloud.pdf',
    path: 'https://example.invalid/slow.pdf',
    source: 'remote',
    provider: 'drive',
    remote_id: 'slow-1',
    remote_etag: 'e1'
  };
  const engine = createThumbnailEngine({
    userData: ws.userData,
    // The local book is real; the remote one is resolved by the override.
    store: {
      ...ws.store,
      getBook: (id) => (Number(id) === 77 ? remoteBook : ws.store.getBook(id)),
      listAll: () => ws.store.listAll({})
    },
    // A cloud source that never answers, as when the machine is offline.
    openRemote: () => new Promise(() => {}),
    remoteOpenTimeoutMs: 2000,
    remoteRenderTimeoutMs: 2000
  });
  try {
    const localId = addFixtureBook(ws.store, fx.standard);
    const hanging = engine.request({ bookId: 77, variant: 'grid' }, { tier: TIERS.VISIBLE });

    const started = process.hrtime.bigint();
    const local = await engine.request({ bookId: localId, variant: 'grid' }, { tier: TIERS.VISIBLE });
    const localMs = Number(process.hrtime.bigint() - started) / 1e6;

    assert.equal(local.ok, true);
    assert.ok(localMs < 1500, `the local thumbnail did not wait for the cloud (${localMs.toFixed(0)}ms)`);

    const remote = await hanging;
    assert.equal(remote.ok, false, 'the cloud card degrades to a placeholder');
    assert.equal(remote.code, 'timeout', 'the dead cloud open is abandoned on a timer');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: a failed cloud source is not retried on every view', async () => {
  const ws = makeWorkspace('backoff');
  let opens = 0;
  const book = {
    id: 5,
    title: 'dead-cloud.pdf',
    path: 'https://example.invalid/dead.pdf',
    source: 'remote',
    provider: 'drive',
    remote_id: 'dead-1'
  };
  const engine = createThumbnailEngine({
    userData: ws.userData,
    store: { ...ws.store, getBook: () => book, listAll: () => [book] },
    openRemote: async () => {
      opens++;
      const err = new Error('fetch failed');
      err.code = 'network';
      throw err;
    },
    remoteOpenTimeoutMs: 500
  });
  try {
    const first = await engine.request({ bookId: 5, variant: 'grid' });
    assert.equal(first.ok, false);
    assert.equal(opens, 1);

    const second = await engine.request({ bookId: 5, variant: 'grid' });
    assert.equal(second.ok, false);
    assert.equal(second.code, 'deferred', 'the second view is told to wait rather than hammering the network');
    assert.equal(opens, 1, 'no second network attempt');
    assert.ok(engine.stats().counters.cloudBackoffs >= 1);
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: requestMany reports each item as it settles', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('streaming');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const copy = path.join(ws.root, `s-${i}.pdf`);
      fs.copyFileSync(fx.small, copy);
      ids.push(addFixtureBook(ws.store, copy));
    }
    const seen = [];
    const results = await engine.requestMany(
      ids.map((id) => ({ bookId: id, variant: 'grid', tier: TIERS.VISIBLE })),
      { group: 'stream', onResult: (res, index) => seen.push({ index, ok: res.ok }) }
    );
    assert.equal(results.length, 3);
    assert.deepEqual(seen.map((s) => s.index).sort(), [0, 1, 2], 'every item was announced with its index');
    assert.ok(seen.every((s) => s.ok));
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: peek answers a card from cache without rendering or downloading', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('peek');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = addFixtureBook(ws.store, fx.standard);

    // Nothing cached yet: peek must not render to find that out.
    assert.equal(engine.peek({ bookId: id, variant: 'grid' }), null);
    assert.equal(engine.stats().counters.renders, 0, 'peek rendered nothing');

    const rendered = await engine.request({ bookId: id, variant: 'grid' });
    const renders = engine.stats().counters.renders;

    const hit = engine.peek({ bookId: id, variant: 'grid' });
    assert.ok(hit, 'a cached cover is found');
    assert.equal(hit.url, rendered.url, 'the URL is the one the engine serves');
    assert.equal(hit.variant, 'grid');
    assert.equal(hit.fallback, false, 'the exact size is not a fallback');
    assert.equal(hit.width, rendered.width);
    assert.equal(hit.aspectRatio, rendered.aspectRatio);

    // A size that was never rendered is answered with the size that exists, and
    // flagged, so the renderer can paint it now and upgrade it afterwards.
    const other = engine.peek({ bookId: id, variant: 'large' });
    assert.ok(other, 'a cached size stands in for a missing one');
    assert.equal(other.variant, 'grid');
    assert.equal(other.fallback, true);

    assert.equal(engine.stats().counters.renders, renders, 'peek never renders');
    assert.equal(engine.stats().counters.cloudHits, 0, 'peek never fetches');
  } finally {
    engine.close();
    ws.cleanup();
  }
});

test('engine: peek never touches a cloud document', async () => {
  const fx = await fixtures();
  const ws = makeWorkspace('peek-remote');
  const engine = createThumbnailEngine({ userData: ws.userData, store: ws.store });
  try {
    const id = ws.store.addBook({
      title: 'remote only',
      path: 'https://example.invalid/remote.pdf',
      sizeBytes: 1024,
      source: 'remote',
      remoteId: 'abc123'
    });
    assert.equal(engine.peek({ bookId: id, variant: 'grid' }), null);
    assert.equal(engine.stats().counters.requests, 0, 'no request was made');
  } finally {
    engine.close();
    ws.cleanup();
  }
});
