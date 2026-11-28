/* ============================================================================
   Batch 1 — Knowledge Intelligence renderer: source-contract tests.

   There is no jsdom dependency in this repository, so these tests read the
   real renderer files from disk and assert the interface contract: bridge
   method names, the ten panel ids, CSS scoping and token discipline, focus and
   keyboard behaviour, and the absence of global interceptors or new storage.
   The module is then required under Electron-as-node with a fake bridge to
   prove it parses and exposes the documented API shape.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const JS_PATH = path.join(ROOT, 'renderer', 'kintel', 'kintel.js');
const CSS_PATH = path.join(ROOT, 'renderer', 'kintel', 'kintel.css');

const source = fs.readFileSync(JS_PATH, 'utf8');
const styles = fs.readFileSync(CSS_PATH, 'utf8');

const REQUIRED_BRIDGE_METHODS = [
  'status', 'search', 'interpret', 'suggest', 'explain',
  'searchHistory', 'clearSearchHistory', 'saveSearch', 'savedSearches', 'removeSavedSearch',
  'conceptsList', 'conceptGet', 'conceptReview',
  'extractionStatus', 'extractionRun',
  'connectionsFor', 'connectionsRelated', 'connectionsList', 'connectionAdd', 'connectionRemove',
  'gapsDetect', 'gapsMastery',
  'serendipityDiscover', 'serendipityFeedback',
  'timelinePersonal', 'timelineSubject',
  'pathwaysAlternatives', 'pathwaysValidate', 'pathwayAdd',
  'recommendationsFor',
  'jobsEnqueue', 'jobsRun', 'jobsStatus', 'jobsCancel',
  'onEvent'
];

const PANEL_IDS = [
  'ki-panel-overview',
  'ki-panel-search',
  'ki-panel-connections',
  'ki-panel-concepts',
  'ki-panel-gaps',
  'ki-panel-discoveries',
  'ki-panel-timelines',
  'ki-panel-dependencies',
  'ki-panel-recommendations',
  'ki-panel-jobs'
];

/** Rule preludes with comments, at-rule headers and keyframe bodies removed. */
function rulePreludes(css) {
  const clean = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@keyframes\s+[\w-]+\s*\{[\s\S]*?\}\s*\}/g, '');
  const preludes = [];
  const re = /([^{}]+)\{/g;
  let match;
  while ((match = re.exec(clean)) !== null) {
    const prelude = match[1].trim();
    if (!prelude || prelude.startsWith('@')) continue;
    preludes.push(prelude);
  }
  return preludes;
}

test('every UI-bridge method from CONTRACT.md is referenced by the renderer', () => {
  for (const method of REQUIRED_BRIDGE_METHODS) {
    assert.ok(source.includes(`'${method}'`), `missing bridge method reference: ${method}`);
  }
  assert.equal(new Set(REQUIRED_BRIDGE_METHODS).size, REQUIRED_BRIDGE_METHODS.length);
});

test('all ten capability panels are declared with stable ids', () => {
  assert.equal(new Set(PANEL_IDS).size, 10);
  for (const id of PANEL_IDS) {
    assert.ok(source.includes(`'${id}'`), `missing panel id: ${id}`);
  }
  const declared = source.match(/\{\s*id:\s*'ki-panel-[^']+'/g) || [];
  assert.equal(declared.length, 10, `expected 10 panel declarations, found ${declared.length}`);
});

test('every CSS class is ki-prefixed and every rule is scoped under .ki-root', () => {
  const preludes = rulePreludes(styles);
  assert.ok(preludes.length >= 40, `expected a substantial stylesheet, found ${preludes.length} rules`);
  for (const prelude of preludes) {
    assert.ok(prelude.includes('.ki-root'), `unscoped selector: ${prelude}`);
    for (const match of prelude.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
      assert.ok(match[1].startsWith('ki-'), `class is not ki-prefixed: .${match[1]}`);
    }
  }
  const withoutComments = styles.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of withoutComments.matchAll(/\.([A-Za-z_][\w-]*)/g)) {
    assert.ok(match[1].startsWith('ki-'), `class is not ki-prefixed: .${match[1]}`);
  }
  assert.ok(styles.includes('.ki-root[hidden]'), 'closed overlay must be fully removed from layout');
});

test('the stylesheet uses tokens only, including the focus ring and reduced motion', () => {
  assert.doesNotMatch(styles, /#[0-9a-fA-F]{3,8}\b/, 'raw hex colour in stylesheet');
  assert.match(styles, /box-shadow:\s*var\(--focus-ring\)/);
  assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(styles, /animation:\s*none/);
  assert.match(styles, /var\(--duration-/);
  assert.match(styles, /var\(--z-modal\)/);
});

test('the overlay never introduces a storage key', () => {
  assert.doesNotMatch(source, /localStorage/);
  assert.doesNotMatch(styles, /localStorage/);
  assert.doesNotMatch(source, /sessionStorage/);
  assert.match(source, /call\('saveSearch'/);
  assert.match(source, /call\('searchHistory'/);
});

test('Escape closes the overlay and restores focus', () => {
  assert.match(source, /layer\.addEventListener\('keydown', onLayerKeydown\)/);
  assert.match(source, /event\.key === 'Escape'/);
  assert.match(source, /if \(state\.open\) close\(\)/);
  assert.match(source, /state\.lastFocus\.focus\(\{ preventScroll: true \}\)/);
});

test('there is no global click or keydown interceptor', () => {
  for (const type of ['click', 'mousedown', 'pointerdown', 'keydown']) {
    assert.doesNotMatch(source, new RegExp(`document\\.addEventListener\\(\\s*['"]${type}`));
    assert.doesNotMatch(source, new RegExp(`window\\.addEventListener\\(\\s*['"]${type}`));
  }
  assert.match(source, /scrim\.addEventListener\('click', close\)/);
});

test('caveats come from payloads and all text is inserted as text, never HTML', () => {
  assert.doesNotMatch(source, /innerHTML/);
  assert.match(source, /node\.textContent = String\(text\)/);
  assert.match(source, /caveatBlock\(data\.caveat\)/);
  assert.match(source, /caveatBlock\(item\.caveat\)/);
  assert.match(source, /'Why this matched'/);
  assert.match(source, /call\('explain', item\)/);
});

test('timelines keep personal and historical dates visibly separate', () => {
  assert.match(source, /call\('timelinePersonal'\)/);
  assert.match(source, /call\('timelineSubject'/);
  assert.match(source, /ki-timeline--personal/);
  assert.match(source, /ki-timeline--subject/);
  assert.match(source, /'Recorded on this machine'/);
  assert.match(source, /'Historical date from a curated subject record'/);
  assert.match(source, /'Date omitted — no source was reported'/);
});

test('review, feedback, dependency and job controls are wired to the bridge', () => {
  assert.match(source, /call\('conceptReview', c\.selected, options\)/);
  assert.match(source, /call\('gapsMastery'/);
  assert.match(source, /call\('serendipityFeedback'/);
  assert.match(source, /'find-related', 'Find related books'/);
  assert.match(source, /call\('pathwaysAlternatives'/);
  assert.match(source, /call\('pathwaysValidate'\)/);
  assert.match(source, /'Cycle warning'/);
  assert.match(source, /call\('jobsCancel', job\.key \|\| job\.id\)/);
  assert.match(source, /role', 'progressbar'/);
});

test('module parses under Electron-as-node and exposes the documented API', () => {
  const mod = require(JS_PATH);
  assert.equal(typeof mod.createKintelUI, 'function');
  assert.equal(typeof mod.installGlobal, 'function');
  assert.deepEqual(mod.BRIDGE_METHODS, REQUIRED_BRIDGE_METHODS);

  const fakeBridge = {};
  for (const method of REQUIRED_BRIDGE_METHODS) {
    fakeBridge[method] = () => ({ ok: true, items: [], caveat: 'test caveat' });
  }
  const ui = mod.createKintelUI({ bridge: fakeBridge });
  for (const method of ['open', 'close', 'toggle', 'mount']) {
    assert.equal(typeof ui[method], 'function', `missing API method: ${method}`);
  }
  assert.equal(ui.isOpen, false);
  assert.equal(ui.close(), false, 'close must be a no-op before mount');
  assert.equal(ui.activeTab, 'ki-panel-overview');

  const fakeGlobal = { flipbook: { kintel: fakeBridge } };
  const handle = mod.installGlobal(fakeGlobal);
  assert.deepEqual(Object.keys(handle).sort(), ['close', 'mount', 'open', 'toggle']);
  assert.equal(typeof fakeGlobal.Kintel.open, 'function');
});
