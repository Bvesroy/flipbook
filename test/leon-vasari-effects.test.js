const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('Leon Vasari Archival Effects suite: Invariants & Protection', async (t) => {
  await t.test('CSS definitions exist and contain core Leon Vasari classes', () => {
    const cssPath = path.join(ROOT, 'renderer', 'leon-vasari-effects.css');
    assert.ok(fs.existsSync(cssPath), 'leon-vasari-effects.css must exist');
    const css = fs.readFileSync(cssPath, 'utf8');

    // 1. Archival tokens
    assert.match(css, /--lv-paper:/, 'Must define --lv-paper token');
    assert.match(css, /--lv-cobalt:/, 'Must define --lv-cobalt token');

    // 2. Paper grain overlay
    assert.match(css, /\.paper-grain/, 'Must define .paper-grain overlay');
    assert.match(css, /feTurbulence/, 'Paper grain must use SVG fractal noise');

    // 3. Radial floor shadow
    assert.match(css, /\.floor-shadow/, 'Must define .floor-shadow');

    // 4. Tactile custom cursor
    assert.match(css, /\.v-cursor/, 'Must define .v-cursor');
    assert.match(css, /\.v-cursor \.ring/, 'Must define .v-cursor .ring');
    assert.match(css, /\.v-cursor \.dot/, 'Must define .v-cursor .dot');
    assert.match(css, /\.v-cursor \.lab/, 'Must define .v-cursor .lab');
    assert.match(css, /\.v-cursor\.b-open/, 'Must define .v-cursor.b-open mode');

    // 5. 3D Pointer Parallax Tilt
    assert.match(css, /--tilt-x/, 'Must support dynamic --tilt-x CSS variable');
    assert.match(css, /--tilt-y/, 'Must support dynamic --tilt-y CSS variable');
    assert.match(css, /--sheen-x/, 'Must support dynamic --sheen-x CSS variable');
  });

  await t.test('JS runtime exists and initializes DOM overlays', () => {
    const jsPath = path.join(ROOT, 'renderer', 'leon-vasari-effects.js');
    assert.ok(fs.existsSync(jsPath), 'leon-vasari-effects.js must exist');
    const js = fs.readFileSync(jsPath, 'utf8');

    assert.match(js, /initLeonVasariEffects/, 'Must define initLeonVasariEffects');
    assert.match(js, /\.paper-grain/, 'Must create or verify .paper-grain');
    assert.match(js, /\.v-cursor/, 'Must create or verify .v-cursor');
    assert.match(js, /\.floor-shadow/, 'Must create or verify .floor-shadow');
    assert.match(js, /--tilt-x/, 'Must update --tilt-x on pointermove');
  });

  await t.test('HTML link references exist in index.html', () => {
    const htmlPath = path.join(ROOT, 'renderer', 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');

    assert.match(html, /<link rel="stylesheet" href="leon-vasari-effects\.css">/, 'index.html must link leon-vasari-effects.css');
    assert.match(html, /<script src="leon-vasari-effects\.js"><\/script>/, 'index.html must link leon-vasari-effects.js');
  });

  await t.test('Architectural protection document exists', () => {
    const agentsDoc = path.join(ROOT, 'AGENTS.md');
    assert.ok(fs.existsSync(agentsDoc), 'AGENTS.md must exist in root');
    const content = fs.readFileSync(agentsDoc, 'utf8');
    assert.match(content, /Leon Vasari/, 'AGENTS.md must mandate Leon Vasari effects preservation');
  });
});
