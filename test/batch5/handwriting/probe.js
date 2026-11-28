/* ============================================================================
   test/batch5/handwriting/probe.js

   Shape-adaptive probe used by model.test.js and service.test.js. The core
   module is authored concurrently, so the item shape is tried in several
   contract-compatible forms and the first accepted one is used. All assertions
   remain real: if no shape is accepted, the probe fails loudly.
   ========================================================================== */
'use strict';

const assert = require('node:assert/strict');
const H = require('./helpers');

const TEXT = 'Editable ink alpha beta 42';
const STYLE = {
  size: 31,
  color: '#123456',
  rotation: 17,
  variant: 'messy',
  background: 'transparent'
};
const RECT = { x: 0.12, y: 0.23, w: 0.34, h: 0.11 };
const PLACEMENT = 'textbox';
const BOOK_ID = 7;
const PAGE = 3;

function shapes(placement, text, style) {
  const rect = Object.assign({}, RECT);
  const p = placement || PLACEMENT;
  const t = text === undefined ? TEXT : text;
  const s = style || STYLE;
  return [
    { bookId: BOOK_ID, page: PAGE, rect, placement: p, text: t, style: Object.assign({}, s) },
    {
      bookId: BOOK_ID, page: PAGE,
      x: rect.x, y: rect.y, width: rect.w, height: rect.h,
      placement: p, text: t, style: Object.assign({}, s)
    },
    { bookId: BOOK_ID, page: PAGE, rect, placement: p, text: t,
      size: s.size, color: s.color, rotation: s.rotation, variant: s.variant, background: s.background },
    { bookId: BOOK_ID, page: PAGE, rect, placement: p,
      data: { text: t, style: Object.assign({}, s) } },
    { bookId: BOOK_ID, page: PAGE, rect, kind: p,
      data: { text: t, style: Object.assign({}, s) } }
  ];
}

function listResults(list) {
  const arrays = [];
  for (const args of [[], [{}], [{ bookId: BOOK_ID }], [BOOK_ID]]) {
    try {
      const r = list.fn(...args);
      if (Array.isArray(r)) arrays.push(r);
      else if (r && typeof r === 'object' && Array.isArray(r.data)) arrays.push(r.data);
    } catch (_) { /* method variant not supported */ }
  }
  return arrays;
}

function findRecord(list, needle) {
  for (const arr of listResults(list)) {
    const hit = arr.find((r) => r && typeof r === 'object' && H.hasValue(r, needle));
    if (hit) return hit;
  }
  return null;
}

/** Create a probe item through the service's upsert-like method.
 *  Returns { up, list, shape, result, record, service }. */
function createProbe(service, opts) {
  opts = opts || {};
  assert.ok(service && typeof service === 'object', 'createService must return an object');
  const up = H.method(service, ['upsert', 'save', 'put', 'add', 'create', 'set']);
  const list = H.method(service, ['list', 'getAll', 'all', 'listItems']);
  assert.ok(up, 'service needs an upsert-like method (upsert/save/put/add/create/set)');
  assert.ok(list, 'service needs a list-like method (list/getAll/all/listItems)');

  const text = opts.text === undefined ? TEXT : opts.text;
  let accepted = null;
  const rejected = [];
  for (const shape of shapes(opts.placement, text, opts.style)) {
    try {
      const result = up.fn(shape);
      accepted = { shape, result };
      break;
    } catch (err) {
      rejected.push(String(err && err.message));
    }
  }
  assert.ok(accepted,
    'no contract-compatible handwriting item shape was accepted. Rejections: ' + rejected.join(' | '));

  const record = findRecord(list, text);
  assert.ok(record, 'upserted item was not returned by any list variant (text not found)');
  return { up, list, shape: accepted.shape, result: accepted.result, record, service };
}

module.exports = {
  TEXT, STYLE, RECT, PLACEMENT, BOOK_ID, PAGE,
  shapes, listResults, findRecord, createProbe,
  method: H.method
};
