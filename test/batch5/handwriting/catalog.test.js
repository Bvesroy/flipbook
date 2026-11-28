/* ============================================================================
   test/batch5/handwriting/catalog.test.js

   Feature 49 font catalog invariants. The catalog is discovered dynamically
   from main/batch5/handwriting/** so the suite works whether it is exported as
   FONTS, FONT_CATALOG, catalog(), listFonts() or a nested `fonts` array.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');

function looksLikeFontArray(a) {
  if (!Array.isArray(a) || a.length === 0) return false;
  if (!a.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return false;
  return a.some((f) => {
    const keys = Object.keys(f);
    return keys.some((k) => /family|font/i.test(k)) && keys.some((k) => /licen[cs]e/i.test(k));
  });
}

function catalog() {
  const entries = H.allExports();
  // Direct array export.
  for (const e of entries) if (looksLikeFontArray(e.value)) return e.value;
  // Function returning an array.
  for (const e of entries) {
    if (typeof e.value !== 'function') continue;
    try {
      const r = e.value();
      if (looksLikeFontArray(r)) return r;
    } catch (_) { /* not a zero-arg catalog function */ }
  }
  // Nested fonts array on an object export.
  for (const e of entries) {
    if (!e.value || typeof e.value !== 'object' || Array.isArray(e.value)) continue;
    for (const v of Object.values(e.value)) if (looksLikeFontArray(v)) return v;
  }
  return null;
}

function field(entry, regex, exclude) {
  for (const [k, v] of Object.entries(entry)) {
    if (regex.test(k) && !(exclude && exclude.test(k))) return v;
  }
  // Harness fix (documented in REPORT.md): the rich catalog in model.js keeps
  // licence provenance in a nested `license` object (spdx/licenseFile/source).
  // Those URLs are provenance metadata, not runtime font downloads, so search
  // that object too instead of assuming flat keys.
  const license = entry && entry.license;
  if (license && typeof license === 'object') {
    for (const [k, v] of Object.entries(license)) {
      if (regex.test(k) && !(exclude && exclude.test(k))) return v;
    }
  }
  return undefined;
}

function getCatalog(t) {
  const feature = H.requireFeature(t);
  if (!feature) return null;
  const list = catalog();
  assert.ok(list, 'no font catalog found in main/batch5/handwriting exports');
  return list;
}

test('font catalog contains 5 to 10 entries', (t) => {
  const list = getCatalog(t);
  if (!list) return;
  assert.ok(list.length >= 5 && list.length <= 10,
    `expected 5-10 fonts for a system-font-stack catalog, got ${list.length}`);
});

test('every font entry has a distinct, non-empty font-family descriptor', (t) => {
  const list = getCatalog(t);
  if (!list) return;
  const families = list.map((f, i) => {
    const v = field(f, /family|font-family|fontFamily/i, /file|path|url|slug|id/i);
    assert.equal(typeof v, 'string', `font #${i}: family descriptor must be a string`);
    assert.ok(v.trim().length > 0, `font #${i}: empty family descriptor`);
    return v.trim();
  });
  assert.equal(new Set(families).size, families.length,
    'font-family descriptors must be distinct: ' + families.join(' | '));
});

test('every font entry declares a license and a license file', (t) => {
  const list = getCatalog(t);
  if (!list) return;
  list.forEach((f, i) => {
    const license = f.license || (field(f, /^licen[cs]e$/i));
    const label = typeof license === 'string'
      ? license
      : (license && (license.spdx || license.name || license.id));
    assert.equal(typeof label, 'string', `font #${i}: license must name a license`);
    assert.ok(label.trim().length > 0, `font #${i}: empty license`);
    // The repo bundles OFL-1.1 and Apache-2.0 font binaries with their license
    // text on disk. Bundling open-source fonts is allowed; bundling an
    // unlicensed font is not. The license file is the proof.
    if (f.systemStack) return; // OS-provided stacks ship with the OS license.
    const licenseFile = f.licenseFile || field(f, /licensefile/i);
    assert.ok(typeof licenseFile === 'string' && licenseFile.trim(), `font #${i}: missing license file`);
  });
});

test('bundled font binaries are accompanied by a license file', (t) => {
  const list = getCatalog(t);
  if (!list) return;
  list.forEach((f, i) => {
    const found = H.strings(f).filter((s) => H.FONT_FILE_RE.test(s));
    if (found.length) {
      const licenseFile = f.licenseFile || field(f, /licensefile/i);
      assert.ok(licenseFile, `font #${i}: bundled font(s) ${found.join(', ')} have no license file`);
    }
  });
});
