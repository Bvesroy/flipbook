const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const annas = fs.readFileSync(path.join(root, 'renderer', 'annas.js'), 'utf8');
const openlibPane = fs.readFileSync(
  path.join(root, 'renderer', 'discovery-v2', 'components', 'workspaces', 'openlib-pane.js'),
  'utf8'
);
const fdeBundle = fs.readFileSync(path.join(root, 'renderer', 'discovery-v2', 'fde-bundle.js'), 'utf8');

test('OpenlibExtended is consolidated into Unified Discovery rather than a separate sidebar group', () => {
  assert.equal(html.indexOf('id="openlibExtendedGroup"'), -1, '#openlibExtendedGroup should no longer be a separate sidebar group');
  for (const surface of ['annas', 'annas-saved', 'annas-downloads', 'annas-settings']) {
    assert.equal(html.includes(`data-research="${surface}"`), false, `${surface} should not be a separate sidebar button`);
  }

  for (const label of ['Search Books', 'Saved Books', 'Downloads', 'Settings']) {
    assert.ok(openlibPane.includes(label), `openlib-pane.js integrates ${label}`);
    assert.ok(fdeBundle.includes(label), `fde-bundle.js includes ${label}`);
  }
  assert.match(openlibPane, /bridges\.annas|\bannas\b/, 'openlib-pane.js uses the annas bridge');
  assert.match(fdeBundle, /createOpenlibPane/, 'fde-bundle.js includes createOpenlibPane');
});

test('the legacy Anna’s Archive module and app.js research routes remain intact', () => {
  assert.match(annas, /const ANNAs_SURFACES = \[[^\]]*'annas'[^\]]*'annas-saved'[^\]]*'annas-downloads'[^\]]*'annas-settings'/);
  assert.match(app, /Store\.openResearch\(surface\)/);
  assert.match(app, /window\.Research\.activate\(surface\)/);
});