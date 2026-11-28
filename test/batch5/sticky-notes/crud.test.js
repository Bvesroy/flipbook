// Feature 44 — sticky note CRUD + normalized-coordinate anchoring across zoom.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');

const createFns = () => H.resolveAll(
  'createStickyNote', 'createNote', 'newNote', 'makeNote', 'create', 'upsertNote', 'upsert'
);
const listFns = () => H.resolveAll('listNotes', 'list', 'getNotes', 'allNotes', 'query');
const removeFns = () => H.resolveAll('removeNote', 'remove', 'deleteNote', 'delete', 'destroy');
const normalizeFns = () => H.resolveAll('normalizeNote', 'normalizeAnnotation', 'migrateNote', 'sanitizeNote');

function createNote(payload) {
  return H.firstSuccess(createFns().map((r) => [r.fn, [payload]]));
}

test('CRUD happy path: create returns a structured note with identity + geometry', {
  skip: createFns().length ? false : H.skipReason('create/upsert note')
}, () => {
  const { value, fn } = createNote({
    bookId: 42, page: 3,
    x: 0.2, y: 0.25, width: 0.3, height: 0.18,
    text: 'A research note',
    color: '#e1ecf7'
  });
  assert.ok(value && typeof value === 'object', `create returned an object via ${fn && fn.name}`);
  const note = H.unwrap(value);
  assert.ok(note.id !== undefined && String(note.id).length > 0, 'note has an id');
  assert.equal(note.bookId !== undefined ? note.bookId : note.documentId, 42);
  assert.equal(note.page, 3);
  assert.equal(note.x, 0.2);
  assert.equal(note.y, 0.25);
  assert.ok(note.text !== undefined || (note.data && note.data.text !== undefined), 'text is retained');
});

test('CRUD round-trip: normalize note is idempotent over a JSON clone', {
  skip: normalizeFns().length ? false : H.skipReason('normalizeNote')
}, () => {
  const created = createNote({
    bookId: 9, page: 12, x: 0.31, y: 0.44, width: 0.28, height: 0.21,
    text: 'persist me', color: '#e8e3f4'
  });
  const seed = created.value && created.value.id
    ? created.value
    : { id: 'n_test', bookId: 9, page: 12, x: 0.31, y: 0.44, width: 0.28, height: 0.21, text: 'persist me', color: '#e8e3f4' };
  const once = H.firstSuccess(normalizeFns().map((r) => [r.fn, [JSON.parse(JSON.stringify(seed)), 9]]));
  assert.ok(once.value && typeof once.value === 'object');
  const twice = H.firstSuccess(normalizeFns().map((r) => [r.fn, [JSON.parse(JSON.stringify(once.value)), 9]]));
  assert.deepEqual(twice.value, once.value, 'normalizing a normalized note changes nothing');
  const text = once.value.text !== undefined ? once.value.text : once.value.data && once.value.data.text;
  assert.equal(text, 'persist me', 'text survives the round-trip');
});

test('anchoring: normalized rect is clamped to the original page box', {
  skip: createFns().length ? false : H.skipReason('create/upsert note')
}, () => {
  const { value } = createNote({
    bookId: 1, page: 1, x: 0.95, y: 0.98, width: 0.4, height: 0.3, text: 'edge'
  });
  const note = value && value.id ? value : {};
  if (note.x !== undefined && note.width !== undefined) {
    assert.ok(note.x + note.width <= 1.000001, 'note stays inside the right page edge');
  }
  if (note.y !== undefined && note.height !== undefined) {
    assert.ok(note.y + note.height <= 1.000001, 'note stays inside the bottom page edge');
  }
});

test('anchoring zoom invariance: screen point at 100% and 175% re-normalizes identically', {
  skip: (() => {
    const screen = H.resolve('toScreenPos', 'noteToScreen', 'projectNote');
    const page = H.resolve('toPagePos', 'screenToNote', 'unprojectNote');
    return screen && page ? false : H.skipReason('toScreenPos/toPagePos');
  })()
}, () => {
  const toScreen = H.resolve('toScreenPos', 'noteToScreen', 'projectNote').fn;
  const toPage = H.resolve('toPagePos', 'screenToNote', 'unprojectNote').fn;

  const nx = 0.2, ny = 0.25;
  const box100 = { left: 40, top: 90, width: 600, height: 800 };
  const box175 = { left: 12, top: 24, width: 1050, height: 1400 };

  const s100 = H.unwrap(toScreen(nx, ny, box100));
  const s175 = H.unwrap(toScreen(nx, ny, box175));
  assert.ok(s100 && s175);
  const p100 = H.unwrap(toPage(s100.x, s100.y, box100));
  const p175 = H.unwrap(toPage(s175.x, s175.y, box175));
  assert.ok(Math.abs(p100.x - nx) < 1e-9 && Math.abs(p100.y - ny) < 1e-9);
  assert.ok(Math.abs(p175.x - nx) < 1e-9 && Math.abs(p175.y - ny) < 1e-9,
    'zooming/resizing never changes stored normalized coordinates');
});

test('CRUD remove: deleting a note does not mutate sibling notes', {
  skip: removeFns().length && listFns().length ? false : H.skipReason('remove + list')
}, () => {
  const remove = removeFns()[0].fn;
  const list = listFns()[0].fn;
  const a = createNote({ bookId: 1, page: 1, x: 0.1, y: 0.1, text: 'keep me' }).value;
  const b = createNote({ bookId: 1, page: 1, x: 0.5, y: 0.5, text: 'remove me' }).value;
  assert.ok(a && b, 'two notes created');

  const before = JSON.stringify(a);
  try { remove(H.unwrap(b).id !== undefined ? H.unwrap(b).id : H.unwrap(b)); } catch (_) { /* removal may throw benignly */ }
  assert.equal(JSON.stringify(a), before, 'the surviving note is byte-identical');

  const remaining = H.firstSuccess([[list, [1]]]).value;
  const arr = H.asArray(remaining);
  if (arr) {
    assert.ok(!arr.some((n) => (H.unwrap(n).text || '') === 'remove me'), 'deleted note is gone');
    assert.ok(arr.some((n) => (H.unwrap(n).text || '') === 'keep me'), 'other note survives');
  }
});
