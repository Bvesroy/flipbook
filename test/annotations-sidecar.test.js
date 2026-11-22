// test/annotations-sidecar.test.js
//
// Durability and safety properties of the annotation sidecar files:
// sanitised book ids, atomic writes, size guard, corruption tolerance and
// serialised writes for one book.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  annotationsFilePath,
  layersFilePath,
  loadAnnotations,
  saveAnnotations,
  loadLayerState,
  saveLayerState,
  removeAnnotationFiles,
  normaliseLayerState,
  writeJsonAtomic,
  saveAnnotationsAsync,
  enqueueWrite,
  MAX_SIDECAR_BYTES
} = require('../main/annotations.js');

/** Fresh `<tmp>/ann-XXXX/books` library dir, removed whatever the body does. */
async function withDir(body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ann-'));
  const dir = path.join(root, 'books');
  fs.mkdirSync(dir);
  try {
    await body({ root, dir });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function tmpLeftovers(dir) {
  return fs.readdirSync(dir).filter((name) => name.includes('.tmp'));
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

test('legacy bare array round-trips and is written as an array', () =>
  withDir(({ dir }) => {
    const bookId = '42';
    const list = [
      { page: 1, type: 'highlight', data: { rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }] } },
      { page: 2, type: 'note', text: 'hello' }
    ];
    saveAnnotations(bookId, list, dir);

    const onDisk = readJson(annotationsFilePath('42', dir));
    assert.ok(Array.isArray(onDisk), 'sidecar must stay a bare array on disk');
    assert.equal(onDisk.length, 2);
    assert.deepEqual(loadAnnotations(bookId, dir), list);
  }));

test('envelope round-trips: annotations survive and layer state lands in its file', () =>
  withDir(({ dir }) => {
    const bookId = 'envelope-1';
    const annotations = [{ page: 3, type: 'ink', data: { strokes: [] } }];
    const envelope = {
      schemaVersion: 2,
      documentId: bookId,
      annotations,
      // The renderer sends the flat per-layer map `engine.layerState`.
      layers: {
        ink: { visible: false, locked: true, order: 0 },
        note: { visible: true, locked: false, order: 3 }
      }
    };

    saveAnnotations(bookId, envelope, dir);

    assert.deepEqual(loadAnnotations(bookId, dir), annotations);
    // The annotations file itself still holds the plain array.
    assert.ok(Array.isArray(readJson(annotationsFilePath(bookId, dir))));

    const state = loadLayerState(bookId, dir);
    assert.ok(state && typeof state === 'object');
    assert.equal(state.layers.ink.visible, false);
    assert.equal(state.layers.ink.locked, true);
    assert.equal(state.layers.note.visible, true);
    assert.deepEqual(state.order, ['ink', 'shape', 'connector', 'note', 'text', 'ai']);
  }));

test('layer state is written and read through saveLayerState/loadLayerState', () =>
  withDir(({ dir }) => {
    const bookId = 'layers-1';
    const written = {
      version: 1,
      order: ['text', 'ink'],
      layers: {
        text: { visible: false, locked: true },
        ink: { visible: true, locked: true }
      }
    };
    saveLayerState(bookId, written, dir);

    const loaded = loadLayerState(bookId, dir);
    assert.deepEqual(loaded.order.slice(0, 2), ['text', 'ink']);
    assert.deepEqual(loaded.layers.text, { visible: false, locked: true });
    assert.deepEqual(loaded.layers.ink, { visible: true, locked: true });

    // Missing sidecar is not an error.
    assert.equal(loadLayerState('missing-1', dir), null);
    // Junk input normalises to nothing rather than throwing.
    saveLayerState(bookId, null, dir);
    assert.equal(normaliseLayerState(null), null);
  }));

test('path traversal in bookId is rejected without touching the filesystem', () =>
  withDir(({ root, dir }) => {
    const hostile = ['../evil', 'a/b', '..', '', '../../etc/passwd', '.', '../'];

    for (const bookId of hostile) {
      // Loads and saves either throw or are neutralised inside `dir`.
      for (const call of [
        () => saveAnnotations(bookId, [{ page: 1 }], dir),
        () => loadAnnotations(bookId, dir),
        () => saveLayerState(bookId, { layers: {} }, dir),
        () => loadLayerState(bookId, dir),
        () => removeAnnotationFiles(bookId, dir)
      ]) {
        try {
          call();
        } catch (err) {
          assert.ok(err instanceof Error, `expected Error for bookId ${JSON.stringify(bookId)}`);
        }
      }

      // Nothing escaped the books directory.
      assert.deepEqual(
        fs.readdirSync(root),
        ['books'],
        `bookId ${JSON.stringify(bookId)} left files in ${root}`
      );
      for (const name of fs.readdirSync(dir)) {
        const resolved = path.resolve(dir, name);
        assert.ok(
          resolved.startsWith(path.resolve(dir) + path.sep),
          `${name} escaped ${dir} for bookId ${JSON.stringify(bookId)}`
        );
      }
    }

    // No `evil` sidecar anywhere, and no ascended directory.
    assert.equal(fs.existsSync(path.join(root, 'evil.annotations.json')), false);
    assert.equal(fs.existsSync(path.join(dir, 'evil.annotations.json')), false);
    assert.equal(fs.existsSync(path.join(path.dirname(root), 'evil.annotations.json')), false);
  }));

test('a bookId that sanitises to nothing throws before anything is written', () =>
  withDir(({ dir }) => {
    assert.throws(() => saveAnnotations('..', [{ page: 1 }], dir), /invalid bookId/);
    assert.throws(() => loadAnnotations('', dir), /invalid bookId/);
    assert.throws(() => saveLayerState('..', { layers: {} }, dir), /invalid bookId/);
    assert.throws(() => loadLayerState('', dir), /invalid bookId/);
    assert.throws(() => removeAnnotationFiles('..', dir), /invalid bookId/);
    assert.deepEqual(fs.readdirSync(dir), []);
  }));

test('corrupt JSON loads as empty and the broken file is left alone', () =>
  withDir(({ dir }) => {
    const bookId = 'corrupt-1';

    const annotationPath = annotationsFilePath(bookId, dir);
    const brokenAnnotations = '{"annotations": [{"page": 1}';
    fs.writeFileSync(annotationPath, brokenAnnotations);
    assert.deepEqual(loadAnnotations(bookId, dir), []);
    assert.equal(fs.existsSync(annotationPath), true, 'corrupt file must not be deleted');
    assert.equal(fs.readFileSync(annotationPath, 'utf8'), brokenAnnotations, 'corrupt file must not be rewritten');

    const layerPath = layersFilePath(bookId, dir);
    const brokenLayers = 'not json at all';
    fs.writeFileSync(layerPath, brokenLayers);
    assert.equal(loadLayerState(bookId, dir), null);
    assert.equal(fs.existsSync(layerPath), true);
    assert.equal(fs.readFileSync(layerPath, 'utf8'), brokenLayers);

    // A valid backup is still used when the primary is broken, and the primary
    // is still not touched.
    fs.writeFileSync(`${annotationPath}.bak`, JSON.stringify([{ page: 9, type: 'highlight' }]));
    assert.deepEqual(loadAnnotations(bookId, dir), [{ page: 9, type: 'highlight' }]);
    assert.equal(fs.readFileSync(annotationPath, 'utf8'), brokenAnnotations);
  }));

test('a sidecar above the size limit is refused instead of parsed', () =>
  withDir(({ dir }) => {
    const bookId = 'huge-1';
    // Valid JSON, one string element, comfortably over the guard.
    const payload = `["${'a'.repeat(MAX_SIDECAR_BYTES + 1024 * 1024)}"]`;
    assert.equal(payload.length > MAX_SIDECAR_BYTES, true);

    const annotationPath = annotationsFilePath(bookId, dir);
    fs.writeFileSync(annotationPath, payload);
    assert.deepEqual(loadAnnotations(bookId, dir), []);

    const layerPath = layersFilePath(bookId, dir);
    fs.writeFileSync(layerPath, payload);
    assert.equal(loadLayerState(bookId, dir), null);

    // Oversized files are left on disk, not deleted.
    assert.equal(fs.existsSync(annotationPath), true);
    assert.equal(fs.existsSync(layerPath), true);
  }));

test('five concurrent saveAnnotations calls for one book all resolve to one valid file', () =>
  withDir(async ({ dir }) => {
    const bookId = 'concurrent-1';
    const payloads = Array.from({ length: 5 }, (_, i) => [
      { page: i + 1, type: 'highlight', data: { rects: [], writer: i } }
    ]);

    const results = await Promise.all(
      payloads.map((payload) => Promise.resolve().then(() => saveAnnotations(bookId, payload, dir)))
    );
    assert.equal(results.length, 5);

    const onDisk = readJson(annotationsFilePath(bookId, dir));
    assert.ok(Array.isArray(onDisk));
    assert.equal(onDisk.length, 1);
    assert.ok(
      payloads.some((payload) => JSON.stringify(payload) === JSON.stringify(onDisk)),
      'final file must equal exactly one of the payloads'
    );
    assert.deepEqual(tmpLeftovers(dir), []);
  }));

test('serialised writes: overlapping async saves for one book never interleave', () =>
  withDir(async ({ dir }) => {
    const bookId = 'concurrent-2';
    const filePath = annotationsFilePath(bookId, dir);
    const payloads = Array.from({ length: 5 }, (_, i) => [{ page: i + 1, writer: i }]);

    await Promise.all(payloads.map((payload) => saveAnnotationsAsync(bookId, payload, dir)));

    const onDisk = readJson(filePath);
    assert.ok(payloads.some((payload) => JSON.stringify(payload) === JSON.stringify(onDisk)));
    assert.deepEqual(tmpLeftovers(dir), []);

    // The queue itself: same key serialises, different keys run concurrently.
    let active = 0;
    let peakSameKey = 0;
    const task = async () => {
      active += 1;
      peakSameKey = Math.max(peakSameKey, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
    };

    await Promise.all([0, 1, 2].map(() => enqueueWrite(filePath, task)));
    assert.equal(peakSameKey, 1, 'writes to one file must not overlap');

    active = 0;
    let peakAcrossKeys = 0;
    const taskAcross = async () => {
      active += 1;
      peakAcrossKeys = Math.max(peakAcrossKeys, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
    };
    await Promise.all([
      enqueueWrite(annotationsFilePath('parallel-a', dir), taskAcross),
      enqueueWrite(annotationsFilePath('parallel-b', dir), taskAcross)
    ]);
    assert.equal(peakAcrossKeys, 2, 'different files must be able to proceed in parallel');
  }));

test('removeAnnotationFiles removes both sidecars, their backups and stray temps, idempotently', () =>
  withDir(({ dir }) => {
    const bookId = 'remove-1';
    saveAnnotations(bookId, { annotations: [{ page: 1 }], layers: { ink: { visible: false } } }, dir);
    saveAnnotations(bookId, { annotations: [{ page: 2 }], layers: { ink: { visible: true } } }, dir);

    const annotationPath = annotationsFilePath(bookId, dir);
    const layerPath = layersFilePath(bookId, dir);
    assert.equal(fs.existsSync(`${annotationPath}.bak`), true, 'second save should have left a backup');
    // A leftover from a killed writer.
    fs.writeFileSync(`${annotationPath}.tmp.999-1`, '{}');

    removeAnnotationFiles(bookId, dir);

    assert.equal(fs.existsSync(annotationPath), false);
    assert.equal(fs.existsSync(layerPath), false);
    assert.equal(fs.existsSync(`${annotationPath}.bak`), false);
    assert.equal(fs.existsSync(`${layerPath}.bak`), false);
    assert.deepEqual(tmpLeftovers(dir), []);

    // Idempotent.
    assert.doesNotThrow(() => removeAnnotationFiles(bookId, dir));
    assert.deepEqual(loadAnnotations(bookId, dir), []);
    assert.equal(loadLayerState(bookId, dir), null);
  }));

test('a successful save leaves no temp files behind', () =>
  withDir(({ dir }) => {
    const bookId = 'atomic-1';

    saveAnnotations(bookId, [{ page: 1, type: 'highlight' }], dir);
    assert.deepEqual(tmpLeftovers(dir), []);

    saveAnnotations(bookId, [{ page: 2, type: 'highlight' }], dir);
    saveLayerState(bookId, { layers: { note: { visible: false } } }, dir);
    writeJsonAtomic(annotationsFilePath(bookId, dir), [{ page: 3 }]);
    assert.deepEqual(tmpLeftovers(dir), []);

    // A write that throws leaves neither a temp file nor a half-written primary.
    assert.throws(
      () =>
        writeJsonAtomic(annotationsFilePath(bookId, dir), {
          toJSON() {
            throw new Error('boom');
          }
        }),
      /boom/
    );
    assert.deepEqual(tmpLeftovers(dir), []);
    assert.deepEqual(loadAnnotations(bookId, dir), [{ page: 3 }]);
  }));
