// test/annotations.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadAnnotations, saveAnnotations } = require('../main/annotations.js');

test('annotations roundtrip via sidecar file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-an-'));
  const bookId = '42';
  saveAnnotations(bookId, [{ page: 1, type: 'highlight', data: { rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }] } }], tmp);
  const loaded = loadAnnotations(bookId, tmp);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].type, 'highlight');
});

test('loadAnnotations returns [] when no sidecar file exists', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-an-'));
  const loaded = loadAnnotations('nope', tmp);
  assert.deepEqual(loaded, []);
});
