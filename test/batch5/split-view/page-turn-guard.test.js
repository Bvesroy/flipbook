/* ============================================================================
   Feature 42 preservation guard.

   The binding contract §0.2 makes page-turn sacred and §9 makes split-view
   "must not affect single-pane page-turn". This file reads the REAL source of
   truth (no Electron, no DOM) and fails if any canonical constant drifts, or
   if any Batch 5 module tries to redefine one.

   Run: node --test test/batch5/split-view/*.test.js
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  ROOT,
  PAGE_TURN_SPEEDS,
  VIEW_MODES,
  SHOW_COVER
} = require('./helpers');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

const PANE = 'renderer/tabs/document-pane.js';
const GUARD = 'test/pageturn-contract.test.js';

// Canonical literals, each checked against the file that actually owns it.
const CONSTANT_CASES = [
  {
    name: 'flip speed map slow=900/normal=500/quick=360/instant=160 (document-pane.js:331)',
    file: PANE,
    needle: '{ slow: 900, normal: 500, quick: 360, instant: 160 }'
  },
  {
    name: 'showCover: false (document-pane.js:369)',
    file: PANE,
    needle: 'showCover: false'
  },
  {
    name: "VIEW_MODES ['book','single','double','scroll','grid'] (document-pane.js:318)",
    file: PANE,
    needle: "return ['book', 'single', 'double', 'scroll', 'grid']"
  },
  {
    name: "journal/schema.js:39 VIEW_MODES unchanged",
    file: 'main/journal/schema.js',
    needle: "['book', 'single', 'double', 'scroll', 'grid']"
  },
  {
    name: 'existing pageturn guard speed map unchanged',
    file: GUARD,
    needle: 'const speeds = { slow: 900, normal: 500, quick: 360, instant: 160 }'
  },
  {
    name: 'existing pageturn guard VIEW_MODES unchanged',
    file: GUARD,
    needle: "const VIEW_MODES = ['book', 'single', 'double', 'scroll', 'grid']"
  },
  {
    name: 'existing pageturn guard showCover=false unchanged',
    file: GUARD,
    needle: 'const showCover = false'
  }
];

for (const c of CONSTANT_CASES) {
  test(`preserved literal: ${c.name}`, () => {
    const src = read(c.file);
    assert.ok(src.includes(c.needle), `${c.file} must still contain: ${c.needle}`);
  });
}

test('no forbidden literal appears anywhere in the canonical speed map', () => {
  assert.deepEqual({ ...PAGE_TURN_SPEEDS }, { slow: 900, normal: 500, quick: 360, instant: 160 });
  assert.equal(PAGE_TURN_SPEEDS.slow > PAGE_TURN_SPEEDS.normal, true);
  assert.equal(PAGE_TURN_SPEEDS.normal > PAGE_TURN_SPEEDS.quick, true);
  assert.equal(PAGE_TURN_SPEEDS.quick > PAGE_TURN_SPEEDS.instant, true);
});

test('view-mode vocabulary is exactly the five canonical values', () => {
  assert.deepEqual([...VIEW_MODES], ['book', 'single', 'double', 'scroll', 'grid']);
  assert.equal(VIEW_MODES.length, 5);
  assert.equal(SHOW_COVER, false);
});

for (const dir of ['main/batch5', 'renderer/batch5']) {
  test(`batch5 modules in ${dir} do not redefine page-turn constants`, () => {
    const base = path.join(ROOT, dir);
    const files = [];
    if (fs.existsSync(base)) {
      const walk = (d) => {
        for (const entries of [fs.readdirSync(d, { withFileTypes: true })]) {
          for (const e of entries) {
            const full = path.join(d, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile() && e.name.endsWith('.js')) files.push(full);
          }
        }
      };
      walk(base);
    }
    assert.ok(files.length > 0, `${dir} should contain batch5 modules`);

    const forbidden = [
      { re: /\bflippingTime\s*=/, why: 'assigns flippingTime' },
      { re: /\bshowCover\s*:\s*true\b/, why: 'sets showCover true' },
      { re: /\bVIEW_MODES\s*=/, why: 'declares a competing VIEW_MODES' },
      { re: /\bslow\s*:\s*(?!900\b)\d+\s*,\s*normal\s*:/, why: 'declares a competing speed map' }
    ];
    const violations = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const rule of forbidden) {
        if (rule.re.test(src)) violations.push(`${path.relative(ROOT, file)}: ${rule.why}`);
      }
    }
    assert.deepEqual(violations, [], 'batch5 must not touch single-pane page-turn constants');
  });
}
