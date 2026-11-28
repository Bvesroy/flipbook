'use strict';

// Static preservation guards. These are source-text checks only: no Electron,
// no DOM, no module execution of renderer code. They pin the features the
// additive Discovery upgrade must not disturb (AGENTS.md §1-§4, preservation
// audit, INTERFACE.md §7-§8).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}
function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}
function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && full.endsWith('.js')) out.push(full);
  }
  return out;
}

test('Leon Vasari effects remain linked from renderer/index.html', () => {
  const html = read('renderer/index.html');
  assert.match(html, /href="leon-vasari-effects\.css"/, 'the CSS is still linked');
  assert.match(html, /src="leon-vasari-effects\.js"/, 'the JS is still linked');
  assert.ok(exists('renderer/leon-vasari-effects.css'), 'the CSS file still exists');
  assert.ok(exists('renderer/leon-vasari-effects.js'), 'the JS file still exists');
});

test('page-flip engine and pdf.js vendor scripts remain referenced', () => {
  const html = read('renderer/index.html');
  assert.match(html, /src="vendor\/page-flip\.browser\.js"/);
  assert.match(html, /src="vendor\/pdf\.min\.js"/);
  assert.ok(exists('renderer/vendor/page-flip.browser.js'), 'the page-flip vendor file still exists');
  assert.ok(exists('renderer/vendor/pdf.min.js'), 'pdf.js vendor file still exists');
});

test('document-pane still defines createFlip', () => {
  assert.match(read('renderer/tabs/document-pane.js'), /\bcreateFlip\s*\(/, 'the 3D page-flip factory was not removed');
});

test('existing knowledge-graph globals remain exported', () => {
  assert.match(read('renderer/graph/view.js'), /window\.KnowledgeGraph\s*=/);
  assert.match(read('renderer/graph/view.js'), /window\.FlipbookGraph\s*=/);
  assert.match(read('renderer/knowledge/knowledge-graph.js'), /window\.KnowledgeEvolutionGraph\s*=/);
});

test('settings authority still registers at least 17 descriptor modules', () => {
  const dir = path.join(ROOT, 'main', 'settings', 'descriptors');
  assert.ok(fs.existsSync(dir), 'settings descriptors directory exists');
  const modules = fs.readdirSync(dir).filter((name) => name.endsWith('.js'));
  assert.ok(modules.length >= 17, `expected >=17 descriptor modules, found ${modules.length}`);
  const { createSettingsRegistry } = require('../main/settings/index');
  assert.ok(createSettingsRegistry().size() >= modules.length, 'the registry holds the descriptors');
});

test('renderer/discovery-v2 never imports existing renderer modules or Electron', (t) => {
  const v2 = path.join(ROOT, 'renderer', 'discovery-v2');
  if (!fs.existsSync(v2)) {
    t.skip('renderer/discovery-v2 has not landed yet');
    return;
  }
  const files = walk(v2);
  assert.ok(files.length > 0, 'the additive renderer tree has source files');
  const knownModules = /(?:^|[\/'])(?:tabs|shelf|app|viewer|pane|library|graph|explorer|settings|learn|journal|knowledge)[\/.']/;
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const label = path.relative(ROOT, file);
    assert.doesNotMatch(src, /require\(['"]electron['"]\)/, `${label} must not require Electron`);
    assert.doesNotMatch(src, /require\(['"]\.\.\/\.\.\//, `${label} must not reach two levels up`);
    for (const match of src.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
      assert.doesNotMatch(match[1], knownModules, `${label} imports an existing renderer module: ${match[1]}`);
      // fde-bundle.js uses VIRTUAL module ids resolved by its embedded loader,
      // so filesystem resolution applies only to ordinary source files.
      if (path.basename(file) === 'fde-bundle.js') continue;
      const resolved = path.resolve(path.dirname(file), match[1]);
      assert.equal(
        resolved.startsWith(v2 + path.sep), true,
        `${label} resolves ${match[1]} outside renderer/discovery-v2`
      );
    }
  }
});

test('main still registers the discoveryHub IPC channels and preload bridge', () => {
  const ipc = read('main/ipc.js');
  assert.match(ipc, /registerDiscoveryIpc\(\{[\s\S]{0,200}?service: discoveryHub/, 'the hub IPC registration survives');
  const channels = read('main/discovery/ipc.js');
  for (const channel of ['discoveryHub:overview', 'discoveryHub:search', 'discoveryHub:download', 'discoveryHub:assistant:ask']) {
    assert.ok(channels.includes(`'${channel}'`), `${channel} is still declared`);
  }
  const preload = read('preload.js');
  assert.match(preload, /discoveryHub:\s*\{/, 'the renderer bridge object survives');
  assert.match(preload, /discoveryHub:search/);
  assert.match(preload, /discoveryHub:download/);
});
