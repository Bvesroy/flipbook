const {test} = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.join(__dirname, '..');
const {CHANNELS} = require(path.join(ROOT, 'main', 'pk', 'contracts.js'));

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile()) out.push(p);
  }
  return out;
}
// Resolve integration files by their canonical location, not by basename: the
// repository contains other preload.js / index.html files under build/ and app/.
const CANONICAL = {
  'preload.js': path.join(ROOT, 'preload.js'),
  'ipc.js': path.join(ROOT, 'main', 'pk', 'ipc.js'),
  'index.html': path.join(ROOT, 'renderer', 'index.html'),
  'document-pane.js': path.join(ROOT, 'renderer', 'tabs', 'document-pane.js')
};
function findFile(basename) {
  const target = CANONICAL[basename];
  assert.ok(target && fs.existsSync(target), `could not locate ${basename}`);
  return target;
}
function read(basename) { return fs.readFileSync(findFile(basename), 'utf8'); }
function countOccurrences(src, needle) {
  let n = 0, i = 0;
  while ((i = src.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

test('engine files avoid fs/network/child_process requires', () => {
  const engineDir = path.join(ROOT, 'main', 'pk', 'engine');
  const files = walk(engineDir).filter(f => f.endsWith('.js'));
  assert.ok(files.length > 0, 'no engine files found');
  const banned = ["require('fs')", 'require("fs")', "require('child_process')", 'require("child_process")',
    "require('net')", 'require("net")', "require('http')", 'require("http")',
    "require('https')", 'require("https")', "require('dgram')", 'require("dgram")'];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const b of banned) {
      assert.ok(!src.includes(b), `${path.relative(ROOT, f)} contains banned require: ${b}`);
    }
  }
});

test('every create*Engine export has a try/catch or guard', () => {
  const engineDir = path.join(ROOT, 'main', 'pk', 'engine');
  const files = walk(engineDir).filter(f => f.endsWith('.js'));
  const creators = files.filter(f => /create\w*Engine/.test(fs.readFileSync(f, 'utf8')));
  assert.ok(creators.length > 0, 'no create*Engine exports found');
  for (const f of creators) {
    const src = fs.readFileSync(f, 'utf8');
    const hasTry = /try\s*\{/.test(src) && /catch\s*\(/.test(src);
    const hasGuard = /\b(if\s*\(|guard|throw\s+new|assert\b|typeof\s+\w+\s*!==)/.test(src);
    assert.ok(hasTry || hasGuard, `${path.relative(ROOT, f)} create*Engine lacks try/catch or guard`);
  }
});

test('preload.js contains all 57 pk channel literals', () => {
  const preload = read('preload.js');
  const keys = Object.keys(CHANNELS);
  assert.equal(keys.length, 57, 'expected 57 channels');
  for (const k of keys) {
    assert.ok(preload.includes(CHANNELS[k]), `preload.js missing channel literal ${CHANNELS[k]} (${k})`);
  }
});

test('main/pk/ipc.js registers each channel exactly once', () => {
  const ipc = read('ipc.js');
  for (const k of Object.keys(CHANNELS)) {
    const ch = CHANNELS[k];
    // Count quoted channel literals only: 'pk:graph:layout' is a substring of
    // 'pk:graph:layout:save', so a naive substring count reports a duplicate.
    assert.equal(countOccurrences(ipc, `'${ch}'`), 1, `ipc.js should register ${ch} exactly once`);
  }
});

test('index.html includes every renderer/pk/*.js file and pk.css', () => {
  const rendererDir = path.join(ROOT, 'renderer', 'pk');
  const files = walk(rendererDir).filter(f => f.endsWith('.js')).map(f => path.basename(f));
  assert.ok(files.length > 0, 'no renderer/pk/*.js files found');
  const htmlFiles = walk(path.join(ROOT, 'renderer')).filter(f => path.basename(f) === 'index.html');
  const html = htmlFiles.map(f => fs.readFileSync(f, 'utf8')).join('\n') + fs.readFileSync(findFile('index.html'), 'utf8');
  for (const f of files) {
    assert.ok(html.includes(f), `index.html does not include renderer/pk/${f}`);
  }
  assert.ok(html.includes('pk.css'), 'index.html does not include pk.css');
});

test('renderer/index.html still links legacy css/js seams', () => {
  const html = read('index.html');
  for (const token of ['leon-vasari-effects.css', 'leon-vasari-effects.js', 'panelui-components.css']) {
    assert.ok(html.includes(token), `renderer/index.html missing ${token}`);
  }
});

test('document-pane.js still contains page-flip', () => {
  assert.ok(read('document-pane.js').includes('page-flip'), 'document-pane.js lost page-flip');
});
