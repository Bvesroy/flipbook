// Feature 44 — rich-text sanitization: scripts/event handlers removed, plain text kept.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');

const SANITIZERS = [
  'sanitizeRichText', 'sanitizeHtml', 'sanitizeNoteText', 'sanitize',
  'cleanHtml', 'stripDangerousHtml', 'normalizeRichText', 'safeHtml', 'escapeNoteHtml'
];
const sanitizer = () => H.resolve(...SANITIZERS);
const createFns = () => H.resolveAll('createStickyNote', 'createNote', 'create', 'upsertNote', 'upsert');

function sanitize(html) {
  const direct = sanitizer();
  if (direct) return { value: H.unwrap(direct.fn(html)), via: direct.name };
  // Fallback: sanitization may happen on write; read the stored text back.
  const made = H.firstSuccess(createFns().map((r) => [r.fn, [{ bookId: 1, page: 1, x: 0.1, y: 0.1, text: html }]]));
  const note = made.value;
  const text = note && (note.text !== undefined ? note.text : note.data && note.data.text);
  return { value: text, via: 'createNote' };
}

const EVIL = '<p>Hello <b>world</b><script>alert(1)</script><img src=x onerror="alert(2)"></p>';

test('rich text: <script> and inline event handlers are stripped', {
  skip: sanitizer() || createFns().length ? false : H.skipReason('rich-text sanitizer')
}, () => {
  const { value, via } = sanitize(EVIL);
  assert.equal(typeof value, 'string', `sanitizer ${via} returned a string`);
  assert.doesNotMatch(value, /<script/i, 'no script tag survives');
  assert.doesNotMatch(value, /onerror\s*=/i, 'no inline event handler survives');
  assert.doesNotMatch(value, /javascript:/i, 'no javascript: URL survives');
});

test('rich text: plain text and safe markup content are preserved', {
  skip: sanitizer() || createFns().length ? false : H.skipReason('rich-text sanitizer')
}, () => {
  const { value } = sanitize('<p>Quiet <em>study</em> notes, chapter 3.</p>');
  assert.equal(typeof value, 'string');
  assert.match(value, /Quiet/, 'plain text kept');
  assert.match(value, /study/, 'nested text kept');
  assert.match(value, /notes, chapter 3\./, 'punctuation kept');
});

test('rich text: sanitizing is idempotent', {
  skip: sanitizer() ? false : H.skipReason('rich-text sanitizer')
}, () => {
  const fn = sanitizer().fn;
  const once = H.unwrap(fn(EVIL));
  const twice = H.unwrap(fn(once));
  assert.equal(twice, once, 'second sanitization is a no-op');
});

test('rich text: malicious input never injects executable attributes', {
  skip: sanitizer() || createFns().length ? false : H.skipReason('rich-text sanitizer')
}, () => {
  const { value } = sanitize('<a href="javascript:alert(1)" onclick="x()">link</a><svg onload="y()">z</svg>');
  assert.equal(typeof value, 'string');
  for (const pattern of [/javascript:/i, /\bonclick\s*=/i, /\bonload\s*=/i, /<svg/i]) {
    assert.doesNotMatch(value, pattern);
  }
});
