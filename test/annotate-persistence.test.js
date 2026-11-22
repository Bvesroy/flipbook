// test/annotate-persistence.test.js
// Sidecar storage: atomic replace, backup recovery, layer state, and removal.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const A = require('../main/annotations.js');

function sandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-annotations-'));
}

test('persistence: annotations round-trip as an array', () => {
  const dir = sandbox();
  const list = [
    { id: 'a', page: 1, type: 'freehand', layerId: 'ink', data: { points: [[0.1, 0.2, 0.5]] } },
    { id: 'b', page: 2, type: 'sticky', layerId: 'note', data: { text: 'note' }, collapsed: true }
  ];
  A.saveAnnotations('book-1', list, dir);
  assert.deepEqual(A.loadAnnotations('book-1', dir), list);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: the previous file is kept and used when the primary is corrupt', () => {
  const dir = sandbox();
  const first = [{ id: 'v1', page: 1, type: 'freehand' }];
  const second = [{ id: 'v2', page: 1, type: 'freehand' }];

  A.saveAnnotations('book', first, dir);
  A.saveAnnotations('book', second, dir);
  assert.equal(A.loadAnnotations('book', dir)[0].id, 'v2');

  // Simulate a partial flush / crash that left unparseable JSON.
  fs.writeFileSync(A.annotationsFilePath('book', dir), '{"id": "trunc');
  const recovered = A.loadAnnotations('book', dir);
  assert.equal(recovered[0].id, 'v1', 'the backup is the recovery path');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: a non-array payload is ignored rather than crashing the reader', () => {
  const dir = sandbox();
  fs.writeFileSync(A.annotationsFilePath('book', dir), JSON.stringify({ not: 'an array' }));
  assert.deepEqual(A.loadAnnotations('book', dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: layer state is normalised and round-trips', () => {
  const dir = sandbox();
  const state = {
    version: 1,
    order: ['note', 'ink', 'shape', 'connector', 'text', 'ai'],
    layers: {
      ink: { visible: false, locked: false },
      note: { visible: true, locked: true },
      ai: { visible: 'yes', locked: 'no' }
    }
  };
  A.saveLayerState('book', state, dir);
  const loaded = A.loadLayerState('book', dir);

  assert.deepEqual(loaded.order, state.order);
  assert.equal(loaded.layers.ink.visible, false);
  assert.equal(loaded.layers.note.locked, true);
  assert.equal(loaded.layers.ai.visible, true, 'non-boolean visible falls back to visible');
  assert.equal(loaded.layers.ai.locked, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: a broken layer file yields null, and missing ids are restored', () => {
  const dir = sandbox();
  fs.writeFileSync(A.layersFilePath('book', dir), 'not json');
  assert.equal(A.loadLayerState('book', dir), null);

  const partial = A.normaliseLayerState({ order: ['ink'], layers: { ink: { visible: false } } });
  assert.equal(partial.order.length, 6);
  assert.ok(partial.order.includes('ai'));
  assert.equal(partial.layers.ink.visible, false);
  assert.equal(partial.layers.shape.visible, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: removing a book removes both files and both backups', () => {
  const dir = sandbox();
  A.saveAnnotations('book', [{ id: 'a', page: 1 }], dir);
  A.saveAnnotations('book', [{ id: 'b', page: 1 }], dir);
  A.saveLayerState('book', { order: [], layers: {} }, dir);

  assert.ok(fs.existsSync(`${A.annotationsFilePath('book', dir)}.bak`));
  A.removeAnnotationFiles('book', dir);

  for (const suffix of ['', '.bak', '.tmp']) {
    assert.equal(fs.existsSync(`${A.annotationsFilePath('book', dir)}${suffix}`), false, `annotations${suffix}`);
    assert.equal(fs.existsSync(`${A.layersFilePath('book', dir)}${suffix}`), false, `layers${suffix}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('persistence: the IPC surface exposes layer state and removal', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'main', 'ipc.js'), 'utf8');
  for (const method of ['loadLayers', 'saveLayers', 'removeAll']) {
    assert.ok(preload.includes(method), `preload is missing annotations.${method}`);
  }
  for (const channel of ['annotations:loadLayers', 'annotations:saveLayers', 'annotations:removeAll']) {
    assert.ok(ipc.includes(channel), `ipc is missing ${channel}`);
  }
});
