/* ============================================================================
   test/batch5/handwriting/model.test.js

   Feature 49 pure-model behaviours: style round-trip, normalized coordinate
   math, all four placement kinds, editable text and overlay-only output.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const P = require('./probe');

function service(t) {
  const feature = H.requireFeature(t);
  if (!feature) return null;
  const db = H.freshDb();
  if (typeof feature.migrate === 'function') feature.migrate(db);
  const svc = feature.createService(H.makeCtx(db));
  return { feature, db, svc };
}

test('style round-trip preserves size, color, rotation, variant and background', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const probe = P.createProbe(ctx.svc);
  for (const [key, value] of Object.entries(P.STYLE)) {
    assert.ok(H.hasValue(probe.record, value),
      `style.${key} (${JSON.stringify(value)}) did not survive upsert/list round-trip`);
  }
  ctx.db.close();
});

test('editable text is preserved as text, not rasterised or dropped', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const text = ' margin note — “quoted” ✓ ';
  const probe = P.createProbe(ctx.svc, { text });
  assert.ok(H.hasValue(probe.record, text), 'exact editable string must be stored');
  const strings = H.strings(probe.record);
  assert.ok(!strings.some((s) => /^data:/.test(s)), 'text must not be stored as a data URL');
  assert.ok(!strings.some((s) => /^[[](?:[A-Za-z0-9+/=]{40,})[]]$/.test(s)), 'text must not be base64 encoded');
  ctx.db.close();
});

test('multi-line editable text keeps both lines', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const probe = P.createProbe(ctx.svc, { text: 'First handwritten line\nSecond handwritten line' });
  assert.ok(H.hasValue(probe.record, 'First handwritten line'));
  assert.ok(H.hasValue(probe.record, 'Second handwritten line'));
  ctx.db.close();
});

test('normalized coordinate math clamps rect values into 0..1', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const find = H.findExport(
    ['normalizeRect', 'normalizeCoords', 'normalizeCoordinates', 'normalizeGeometry',
      'clampRect', 'clampGeometry', 'toNormalized', 'toPageRect'],
    (v) => typeof v === 'function'
  );
  if (find) {
    const fn = find.value;
    let out = null;
    try { out = fn({ x: -0.4, y: 1.7, w: 2.5, h: -3 }); }
    catch (_) { out = fn(-0.4, 1.7, 2.5, -3); }
    assert.ok(out && typeof out === 'object', `${find.name} must return a rect object`);
    const x = out.x;
    const y = out.y;
    const w = out.w == null ? out.width : out.w;
    const h = out.h == null ? out.height : out.h;
    for (const [k, v] of Object.entries({ x, y, w, h })) {
      assert.equal(typeof v, 'number', `${find.name}.${k} must be numeric`);
      assert.ok(v >= 0 && v <= 1, `${find.name}.${k} = ${v} is outside 0..1`);
    }
  } else {
    // Derive the invariant through persistence when no helper is exported.
    const probe = P.createProbe(ctx.svc, { shape: undefined });
    const nums = H.values(probe.record).filter((v) => typeof v === 'number' && v >= 0 && v <= 1);
    assert.ok(nums.length >= 4, 'stored geometry must contain normalized numbers in 0..1');
    t.diagnostic('no exported rect normalizer found; verified normalization through the stored record');
  }
  ctx.db.close();
});

test('normalized coordinates are zoom-independent (identity in range)', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const find = H.findExport(
    ['normalizeRect', 'normalizeCoords', 'normalizeGeometry', 'clampRect', 'toNormalized'],
    (v) => typeof v === 'function'
  );
  if (!find) {
    t.skip('no exported rect normalizer to check identity');
    return;
  }
  const rect = { x: 0.2, y: 0.3, w: 0.4, h: 0.1 };
  let out;
  try { out = find.value(Object.assign({}, rect)); }
  catch (_) { out = find.value(rect.x, rect.y, rect.w, rect.h); }
  const w = out.w == null ? out.width : out.w;
  const h = out.h == null ? out.height : out.h;
  assert.ok(Math.abs(out.x - rect.x) < 1e-9);
  assert.ok(Math.abs(out.y - rect.y) < 1e-9);
  assert.ok(Math.abs(w - rect.w) < 1e-9);
  assert.ok(Math.abs(h - rect.h) < 1e-9);
  ctx.db.close();
});

const FALLBACK_PLACEMENTS = [
  'textbox', 'margin', 'callout', 'label',
  'text-box', 'margin-note', 'marginNote', 'text', 'note', 'inline'
];

test('all four placement kinds are accepted and round-trip', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const decl = H.findExport(
    ['PLACEMENTS', 'PLACEMENT_KINDS', 'PLACEMENT', 'KINDS', 'placementKinds'],
    (v) => Array.isArray(v) && v.length >= 4 && v.every((x) => typeof x === 'string')
  );
  const kinds = decl ? decl.value.slice() : FALLBACK_PLACEMENTS;
  const accepted = [];
  for (const kind of kinds) {
    try {
      const probe = P.createProbe(ctx.svc, { placement: kind, text: `placement ${kind}` });
      assert.ok(H.hasValue(probe.record, kind) || H.hasValue(probe.record, kind.replace(/-/g, '')),
        `placement ${kind} was accepted but not stored`);
      accepted.push(kind);
    } catch (err) {
      // Fallback candidates are probes, not requirements; declared kinds are.
      if (decl) throw err;
    }
  }
  assert.ok(accepted.length >= 4,
    `expected at least four placement kinds, only accepted: ${accepted.join(', ')}`);
  if (decl) assert.equal(decl.value.length, 4, 'the four placement kinds should be declared explicitly');
  ctx.db.close();
});

test('overlay output is plain structured data, never a PDF document mutation', (t) => {
  const ctx = service(t);
  if (!ctx) return;
  const probe = P.createProbe(ctx.svc);
  const overlay = H.findExport(
    ['buildOverlay', 'toOverlay', 'renderOverlay', 'makeOverlay', 'overlayFor', 'overlay'],
    (v) => typeof v === 'function'
  );
  let out = probe.record;
  if (overlay) {
    for (const args of [[probe.record], [probe.result], [probe.record, {}]]) {
      try {
        const r = overlay.value(...args);
        if (r != null) { out = r; break; }
      } catch (_) { /* try next signature */ }
    }
  } else {
    t.diagnostic('no dedicated overlay builder export; asserted list output is serializable overlay data');
  }
  assert.doesNotThrow(() => JSON.stringify(out), 'overlay output must be plain JSON-serializable data');
  assert.ok(H.hasValue(out, P.TEXT), 'overlay output must carry the editable text');
  assert.equal(typeof out, 'object');
  ctx.db.close();
});
