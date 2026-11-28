const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const annas = fs.readFileSync(path.join(root, 'renderer', 'annas.js'), 'utf8');

test('OpenlibExtended has a dedicated sidebar section for its native book surfaces', () => {
  const start = html.indexOf('id="openlibExtendedGroup"');
  assert.notEqual(start, -1, 'the OpenlibExtended group should be present');
  const nextGroup = html.indexOf('<div class="navgroup"', start + 1);
  const section = html.slice(start, nextGroup === -1 ? html.length : nextGroup);

  for (const [surface, label] of [
    ['annas', 'Search Books'],
    ['annas-saved', 'Saved Books'],
    ['annas-downloads', 'Downloads'],
    ['annas-settings', 'Settings']
  ]) {
    const button = new RegExp(
      `<button class="navitem" data-view="research" data-research="${surface}"[^>]*>[\\s\\S]*?<span class="navitem__label">${label}</span>[\\s\\S]*?<\\/button>`
    );
    assert.match(section, button, `${label} should open the ${surface} surface`);
  }
});

test('the sidebar routes use supported Anna’s Archive surfaces and the existing renderer bridge', () => {
  assert.match(annas, /const ANNAs_SURFACES = \[[^\]]*'annas'[^\]]*'annas-saved'[^\]]*'annas-downloads'[^\]]*'annas-settings'/);
  assert.match(app, /Store\.openResearch\(surface\)/);
  assert.match(app, /window\.Research\.activate\(surface\)/);
});