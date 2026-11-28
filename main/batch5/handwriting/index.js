/* Batch 5 / Feature 49 — handwriting (contract adapter over the rich model).
   Additive only: b5_handwriting is created by the shared core; no pre-existing
   table or PDF is modified. */
'use strict';

const core = require('../core');
const model = require('./model');
const fonts = require('./fonts');

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** Normalize a rect to 0..1 on the ORIGINAL page. Identity in range. */
function normalizeRect(x, y, w, h) {
  if (x && typeof x === 'object') {
    const r = x;
    return {
      x: clamp(r.x, 0, 1),
      y: clamp(r.y, 0, 1),
      w: clamp(r.w == null ? r.width : r.w, 0, 1),
      h: clamp(r.h == null ? r.height : r.h, 0, 1)
    };
  }
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1), w: clamp(w, 0, 1), h: clamp(h, 0, 1) };
}

function normalizeItem(input) {
  const src = input && typeof input === 'object' ? input : {};
  const rect = normalizeRect(src.rect || {
    x: src.x, y: src.y, w: src.w == null ? src.width : src.w, h: src.h == null ? src.height : src.h
  });
  let placement = src.placement || src.kind || 'textbox';
  placement = String(placement).toLowerCase()
    .replace(/^text-box$/, 'textbox')
    .replace(/^margin-note$/, 'margin')
    .replace(/^diagram-label$/, 'label');
  if (!['textbox', 'margin', 'callout', 'label', 'text', 'note', 'inline'].includes(placement)) placement = 'textbox';
  const style = Object.assign({}, src.style || {});
  for (const key of ['size', 'color', 'rotation', 'variant', 'background']) {
    if (src[key] != null && style[key] == null) style[key] = src[key];
  }
  const data = src.data && typeof src.data === 'object' ? src.data : {};
  const out = Object.assign({}, src, {
    placementRaw: src.placement || src.kind || 'textbox',
    kind: placement,
    placement,
    rect,
    x: rect.x,
    y: rect.y,
    width: rect.w,
    height: rect.h,
    style: model.normalizeStyle(style),
    text: src.text != null ? String(src.text) : (data.text != null ? String(data.text) : ''),
    lines: String(src.text != null ? src.text : (data.text || '')).split('\n'),
    data: Object.assign({}, data, { text: src.text != null ? String(src.text) : (data.text || '') })
  });
  return out;
}

function createService(ctx) {
  const base = core.createService('handwriting', ctx || {});
  const upsert = (payload) => {
    const item = normalizeItem(payload);
    if (!item.text) throw new Error('handwriting text is required');
    return base.upsert(item);
  };
  return Object.assign({}, base, {
    upsert,
    create: upsert,
    save: upsert,
    add: upsert,
    normalizeRect,
    normalizeItem,
    styles: () => fonts.FONT_CATALOG
  });
}

module.exports = {
  name: 'handwriting',
  version: 1,
  migrate(db) { return core.makeAdapter('handwriting').migrate(db); },
  createService,
  registerIpc(options) { return core.makeAdapter('handwriting').registerIpc(options); },
  normalizeRect,
  normalizeItem,
  toOverlay: (record) => model.toOverlayDescriptor(record),
  buildOverlay: (record) => model.toOverlayDescriptor(record),
  NORMALIZE_RECT: normalizeRect,
  FONT_CATALOG: fonts.FONT_CATALOG,
  FONTS: fonts.FONT_CATALOG,
  KINDS: model.KINDS,
  model
};
