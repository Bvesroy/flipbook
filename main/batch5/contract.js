/* ============================================================================
   Batch 5 — shared main-process helpers (coordinator-owned, do not edit).

   Pure functions only. No I/O, no globals, no Electron imports. Every feature
   core module may require this file; none may modify it.
   ========================================================================== */
'use strict';

const FEATURES = Object.freeze([
  'workspace-tabs',
  'split-view',
  'drawing-studio',
  'sticky-notes',
  'selection-toolbar',
  'cross-links',
  'ai-assistant',
  'bookmarks',
  'handwriting',
  'reading-trails'
]);

const PREFIX = 'batch5:';

function ok(data, extra) {
  return Object.assign({ ok: true, data: data === undefined ? null : data }, extra || {});
}

function fail(message, code) {
  const err = new Error(String(message || 'Batch 5 operation failed'));
  if (code) err.code = String(code);
  return err;
}

function asId(value, label) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw fail(`${label || 'id'} must be a non-negative integer`, 'EINVAL');
  return Math.trunc(n);
}

function asString(value, label, max) {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return max && s.length > max ? s.slice(0, max) : s;
}

function asJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch (_) {
      return fallback;
    }
  }
  if (typeof value === 'object') return value;
  return fallback;
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

let seq = 0;
function uid(prefix) {
  seq = (seq + 1) % 100000;
  return `${prefix || 'b5'}_${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function now() {
  return new Date().toISOString();
}

/** Normalize a source location. Coordinates are 0..1 on the ORIGINAL page. */
function parsePageRef(input) {
  const src = input && typeof input === 'object' ? input : {};
  const rectIn = src.rect && typeof src.rect === 'object' ? src.rect : {};
  // A location ref is descriptive, not a command: a malformed book id becomes
  // null instead of throwing, so a bad reference can be inspected and fixed.
  let bookId = null;
  try {
    bookId = asId(src.bookId, 'bookId');
  } catch (_) {
    bookId = null;
  }
  if (bookId != null && (!Number.isFinite(bookId) || bookId < 0)) bookId = null;
  const ref = {
    bookId,
    page: Math.max(1, Math.round(clamp(src.page, 1, 1000000, 1))),
    chapter: asString(src.chapter, 'chapter', 500),
    section: asString(src.section, 'section', 500),
    quote: typeof src.quote === 'string' ? src.quote.slice(0, 20000) : null,
    rect: null,
    note: typeof src.note === 'string' ? src.note.slice(0, 20000) : null
  };
  // Coordinates must already be normalized 0..1 on the ORIGINAL page. A value
  // outside that range looks like pixel space; drop the whole rect instead of
  // clamping it into a meaningless corner of the page.
  const raw = [rectIn.x, rectIn.y,
    rectIn.w == null ? rectIn.width : rectIn.w,
    rectIn.h == null ? rectIn.height : rectIn.h];
  if (raw.every(function (v) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1;
  })) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const w = Number(raw[2]);
    const h = Number(raw[3]);
    ref.rect = {
      x,
      y,
      w: Math.min(w, 1 - x),
      h: Math.min(h, 1 - y)
    };
  }
  return ref;
}

function jsonColumn(name) {
  return `${name} TEXT NOT NULL DEFAULT '{}'`;
}

function channel(feature, op) {
  return `${PREFIX}${feature}:${op}`;
}

module.exports = {
  FEATURES,
  PREFIX,
  ok,
  fail,
  asId,
  asString,
  asJson,
  clamp,
  uid,
  now,
  parsePageRef,
  jsonColumn,
  channel
};
