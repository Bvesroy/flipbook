/**
 * Cache-layer tests: keys, L1 eviction, L2 persistence and recovery, L3
 * validator handling.
 *
 * These are the properties that decide whether a thumbnail is *correct*, not
 * merely fast: a renamed file must keep its image, an edited file must lose it,
 * a corrupt cache entry must cost one re-render instead of a broken library, and
 * a cloud preview must never outlive the revision it was made from.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { MemoryThumbnailCache } = require('../main/thumb/memory-cache');
const { DiskThumbnailCache } = require('../main/thumb/disk-cache');
const { CloudThumbnailCache } = require('../main/thumb/cloud-cache');
const keys = require('../main/thumb/keys');

function tmpDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-${label}-`));
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(64, 3)]);

test('cache keys: identity is the source, version is the revision', () => {
  const statA = { size: 100, mtimeMs: 1000, ino: 1 };
  const statB = { size: 100, mtimeMs: 2000, ino: 1 };
  const statC = { size: 100, mtimeMs: 1000, ino: 2 };

  const a = keys.docKey(keys.localIdentity('/books/a.pdf'), keys.fileVersion(statA));
  const sameAgain = keys.docKey(keys.localIdentity('/books/a.pdf'), keys.fileVersion(statA));
  const touched = keys.docKey(keys.localIdentity('/books/a.pdf'), keys.fileVersion(statB));
  const replaced = keys.docKey(keys.localIdentity('/books/a.pdf'), keys.fileVersion(statC));
  const renamed = keys.docKey(keys.localIdentity('/books/renamed.pdf'), keys.fileVersion(statA));

  assert.equal(a, sameAgain, 'the same file and revision produce the same key across runs');
  assert.notEqual(a, touched, 'a modification time change invalidates the key');
  assert.notEqual(a, replaced, 'a replaced inode invalidates the key');
  assert.notEqual(a, renamed, 'a different path is a different document');
  assert.match(a, /^[0-9a-f]{20}$/);
});

test('cache keys: remote revisions prefer explicit revision, then ETag, then length', () => {
  assert.equal(
    keys.remoteVersion({ revision: 'rev-2', etag: 'abc', length: 10 }),
    keys.remoteVersion({ revision: 'rev-2' }),
    'a revision id wins over a weaker signal'
  );
  assert.notEqual(
    keys.remoteVersion({ etag: 'abc' }),
    keys.remoteVersion({ etag: 'def' }),
    'a new ETag is a new revision'
  );
  assert.equal(keys.remoteVersion({}), 'unversioned');
});

test('L1 memory cache: LRU eviction respects the byte budget', () => {
  const cache = new MemoryThumbnailCache({ maxBytes: 300 });
  const chunk = Buffer.alloc(100, 1);
  cache.set('a', chunk, { ext: 'jpg' });
  cache.set('b', chunk, { ext: 'jpg' });
  cache.set('c', chunk, { ext: 'jpg' });
  assert.equal(cache.size, 3);

  cache.get('a'); // a is now the most recently used
  cache.set('d', chunk, { ext: 'jpg' });

  assert.equal(cache.has('a'), true, 'a recently used entry survives');
  assert.equal(cache.has('b'), false, 'the least recently used entry is evicted');
  assert.equal(cache.bytes, 300);
  assert.equal(cache.stats().evictions, 1);
});

test('L1 memory cache: sheds a fraction under memory pressure', () => {
  const cache = new MemoryThumbnailCache({ maxBytes: 1000 });
  for (let i = 0; i < 10; i++) cache.set(`k${i}`, Buffer.alloc(100, i), { ext: 'jpg' });
  assert.equal(cache.size, 10);

  const freed = cache.shed(0.5);
  assert.ok(freed >= 500, 'half the bytes come back');
  assert.ok(cache.bytes <= 500, 'the cache is inside its new footprint');
  assert.ok(cache.size < 10);
});

test('L1 memory cache: an entry larger than the whole budget is refused, not thrashing', () => {
  const cache = new MemoryThumbnailCache({ maxBytes: 100 });
  assert.equal(cache.set('huge', Buffer.alloc(101)), null);
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
});

test('L2 disk cache: writes survive a reopen and are readable without re-rendering', () => {
  const dir = tmpDir('disk-cache');
  try {
    const cache = new DiskThumbnailCache({ dir });
    cache.write('abc123', 'grid', JPEG, { source: '/books/a.pdf', version: 'v1', width: 320, height: 414, pageCount: 12 });
    cache.write('abc123', 'list', JPEG, { source: '/books/a.pdf', version: 'v1', width: 112, height: 145, pageCount: 12 });

    // A new process gets a new cache object over the same directory.
    const reopened = new DiskThumbnailCache({ dir });
    assert.equal(reopened.has('abc123', 'grid'), true);
    const read = reopened.read('abc123', 'grid');
    assert.ok(read, 'the entry is readable after a restart');
    assert.equal(read.ext, 'jpg');
    assert.equal(read.meta.variant.width, 320);
    assert.equal(read.meta.pageCount, 12, 'document metadata travels with the image');
    assert.equal(read.meta.variants.list.ext, 'jpg', 'both variants share one sidecar');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L2 disk cache: a truncated image is detected, deleted, and re-rendered', () => {
  const dir = tmpDir('disk-corrupt');
  try {
    const cache = new DiskThumbnailCache({ dir });
    cache.write('bad', 'grid', JPEG, { width: 320, height: 414 });
    const file = cache.imagePath('bad', 'grid', 'jpg');
    // Lop off the tail: the sidecar still claims more bytes than the file holds.
    fs.writeFileSync(file, JPEG.subarray(0, 8));

    const read = cache.read('bad', 'grid');
    assert.equal(read, null, 'a corrupt entry is not served');
    assert.equal(fs.existsSync(file), false, 'the bad file is removed so the next request re-renders');
    assert.ok(cache.counters.corrupt >= 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L2 disk cache: a garbage image is refused at write time and never cached', () => {
  const dir = tmpDir('disk-garbage');
  try {
    const cache = new DiskThumbnailCache({ dir });
    const written = cache.write('trash', 'grid', Buffer.from('not an image at all'), {});
    assert.equal(written, null);
    assert.equal(cache.has('trash', 'grid'), false);
    assert.equal(cache.counters.writeErrors, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L2 disk cache: prune evicts oldest-used files down to the budget', async () => {
  const dir = tmpDir('disk-prune');
  try {
    const cache = new DiskThumbnailCache({ dir, maxBytes: 512 });
    for (let i = 0; i < 8; i++) {
      cache.write(`key${i}`, 'grid', JPEG, { width: 10, height: 10 });
      // Distinct mtimes so "oldest" is unambiguous.
      const t = new Date(Date.now() - (8 - i) * 1000);
      fs.utimesSync(cache.imagePath(`key${i}`, 'grid', 'jpg'), t, t);
    }
    const before = cache.usage();
    assert.ok(before.bytes > 512);

    const result = cache.prune();
    assert.ok(result.removed > 0);
    const after = cache.usage();
    assert.ok(after.bytes <= 512, `cache is inside its budget (${after.bytes})`);
    // The newest entry is the one that survived.
    assert.equal(cache.has('key7', 'grid'), true);
    assert.equal(cache.has('key0', 'grid'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L2 disk cache: removing a key clears images and sidecar', () => {
  const dir = tmpDir('disk-remove');
  try {
    const cache = new DiskThumbnailCache({ dir });
    cache.write('gone', 'grid', PNG, { width: 10, height: 10 });
    cache.write('gone', 'list', PNG, { width: 4, height: 4 });
    cache.removeKey('gone');
    assert.equal(cache.has('gone', 'grid'), false);
    assert.equal(cache.has('gone', 'list'), false);
    assert.deepEqual(cache.readMeta('gone'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function cloudFixture({ ttlMs = 1000, now = () => Date.now() } = {}) {
  const dir = tmpDir('cloud-cache');
  const disk = new DiskThumbnailCache({ dir });
  const cloud = new CloudThumbnailCache({ dir, disk, ttlMs, now });
  return { dir, disk, cloud };
}

test('L3 cloud cache: an ETag change makes the cached thumbnail stale', () => {
  const { dir, disk, cloud } = cloudFixture();
  try {
    const identity = keys.remoteIdentity({ url: 'https://example.com/a.pdf' });
    disk.write('cloudkey1', 'grid', JPEG, { cloud: { etag: 'etag-1' } });
    cloud.record(identity, { key: 'cloudkey1', etag: 'etag-1', length: 2048 });

    assert.equal(cloud.lookup(identity, { etag: 'etag-1' }).state, 'fresh');
    assert.equal(cloud.lookup(identity, { etag: 'etag-2' }).state, 'stale');
    assert.equal(cloud.lookup(identity, { etag: 'etag-2' }).reason, 'etag-changed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L3 cloud cache: a changed length is a changed document', () => {
  const { dir, disk, cloud } = cloudFixture();
  try {
    const identity = keys.remoteIdentity({ remoteId: 'drive-123', provider: 'drive' });
    disk.write('cloudkey2', 'grid', JPEG, {});
    cloud.record(identity, { key: 'cloudkey2', length: 4096 });
    assert.equal(cloud.lookup(identity, { length: 4096 }).state, 'fresh');
    assert.equal(cloud.lookup(identity, { length: 8192 }).state, 'stale');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L3 cloud cache: without validators the entry expires on its TTL', () => {
  let clock = 1_000_000;
  const { dir, disk, cloud } = cloudFixture({ ttlMs: 5000, now: () => clock });
  try {
    const identity = keys.remoteIdentity({ url: 'https://example.com/static.pdf' });
    disk.write('cloudkey3', 'grid', JPEG, {});
    cloud.record(identity, { key: 'cloudkey3' });

    assert.equal(cloud.lookup(identity, {}).state, 'fresh');
    clock += 5001;
    assert.equal(cloud.lookup(identity, {}).state, 'stale');
    assert.equal(cloud.lookup(identity, {}).reason, 'ttl-expired');

    // Touching with a fresh validator makes it authoritative again.
    cloud.touch(identity, { etag: 'now-versioned' });
    assert.equal(cloud.lookup(identity, { etag: 'now-versioned' }).state, 'fresh');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L3 cloud cache: a vanished image is a miss, not a hit', () => {
  const { dir, disk, cloud } = cloudFixture();
  try {
    const identity = keys.remoteIdentity({ url: 'https://example.com/b.pdf' });
    disk.write('cloudkey4', 'grid', JPEG, {});
    cloud.record(identity, { key: 'cloudkey4', etag: 'e' });
    disk.removeKey('cloudkey4');
    assert.equal(cloud.lookup(identity, { etag: 'e' }).state, 'missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('L3 cloud cache: index survives a restart and forget() clears image and entry', () => {
  const dir = tmpDir('cloud-index');
  try {
    const disk = new DiskThumbnailCache({ dir });
    const cloud = new CloudThumbnailCache({ dir, disk });
    const identity = keys.remoteIdentity({ remoteId: 'x1' });
    disk.write('cloudkey5', 'grid', JPEG, {});
    cloud.record(identity, { key: 'cloudkey5', etag: 'tag' });
    cloud.flush();

    const reopened = new CloudThumbnailCache({ dir, disk });
    assert.ok(reopened.get(identity), 'the index is persisted beside the images');
    assert.equal(reopened.lookup(identity, { etag: 'tag' }).state, 'fresh');

    reopened.forget(identity);
    assert.equal(reopened.get(identity), null);
    assert.equal(disk.has('cloudkey5', 'grid'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('protocol: a legacy cover URL is recognised and a thumbnail URL is not', () => {
  const { parseLegacyUrl, parseThumbnailUrl } = require('../main/thumb/protocol');
  assert.deepEqual(parseLegacyUrl('flipbook-thumb://legacy/42'), { bookId: 42 });
  assert.equal(parseLegacyUrl('flipbook-thumb://thumb/abcdef0123/grid'), null);
  assert.equal(parseLegacyUrl('flipbook-thumb://legacy/not-a-number'), null);
  assert.equal(parseLegacyUrl('file:///tmp/x.png'), null);
  assert.equal(parseThumbnailUrl('flipbook-thumb://legacy/42'), null, 'the two routes do not overlap');
});
