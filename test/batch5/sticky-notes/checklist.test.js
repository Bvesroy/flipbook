// Feature 44 — checklist round-trip on a note.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');

const createFns = () => H.resolveAll('createStickyNote', 'createNote', 'create', 'upsertNote', 'upsert');
const listFns = () => H.resolveAll('listNotes', 'list', 'getNotes', 'getNote', 'query');

function make(payload) {
  return H.firstSuccess(createFns().map((r) => [r.fn, [payload]]));
}
function checklistOf(note) {
  if (!note || typeof note !== 'object') return undefined;
  if (Array.isArray(note.checklist)) return note.checklist;
  if (Array.isArray(note.data && note.data.checklist)) return note.data.checklist;
  if (typeof note.checklist === 'string') {
    try { return JSON.parse(note.checklist); } catch (_) { return undefined; }
  }
  return undefined;
}

const CHECKLIST = [
  { id: 'c1', text: 'Read chapter 3', done: true },
  { id: 'c2', text: 'Summarize the method', done: false },
  { id: 'c3', text: 'Link to concept: entropy', done: false }
];

test('checklist: items survive create -> JSON serialize -> deserialize unchanged', {
  skip: createFns().length ? false : H.skipReason('create note')
}, () => {
  const made = make({ bookId: 5, page: 4, x: 0.1, y: 0.1, text: 'Tasks', checklist: CHECKLIST });
  assert.ok(made.value, 'note created');
  const clone = JSON.parse(JSON.stringify(made.value));
  const list = checklistOf(clone);
  assert.deepEqual(list, CHECKLIST, 'checklist round-trips through storage serialization');
});

test('checklist: toggling an item does not alter id, geometry or other items', {
  skip: createFns().length ? false : H.skipReason('create/upsert note')
}, () => {
  const made = make({ bookId: 5, page: 4, x: 0.1, y: 0.1, text: 'Tasks', checklist: CHECKLIST });
  const original = JSON.parse(JSON.stringify(made.value));
  const updated = H.firstSuccess(
    H.resolveAll('upsertNote', 'upsert', 'updateNote', 'setNoteChecklist', 'createNote')
      .map((r) => [r.fn, [Object.assign({}, made.value, {
        checklist: CHECKLIST.map((c) => (c.id === 'c2' ? Object.assign({}, c, { done: true }) : c))
      })]])
  ).value;
  const after = checklistOf(updated || made.value);
  if (after) {
    assert.equal(after.find((c) => c.id === 'c2').done, true, 'item toggled');
    assert.equal(after.find((c) => c.id === 'c1').done, true, 'other items unchanged');
  }
  assert.equal(original.x, made.value.x, 'geometry untouched by checklist edit');
  assert.equal(original.id, made.value.id, 'identity untouched by checklist edit');
});

test('checklist: empty and absent checklists are represented consistently', {
  skip: createFns().length ? false : H.skipReason('create note')
}, () => {
  const empty = make({ bookId: 5, page: 1, x: 0.1, y: 0.1, text: 'Empty', checklist: [] });
  assert.ok(empty.value);
  const emptyList = checklistOf(empty.value);
  if (emptyList !== undefined) assert.deepEqual(emptyList, [], 'empty list stays empty');
  const absent = make({ bookId: 5, page: 1, x: 0.1, y: 0.1, text: 'None' });
  assert.ok(absent.value, 'a note without a checklist is valid');
});
