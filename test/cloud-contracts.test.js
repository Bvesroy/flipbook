// test/cloud-contracts.test.js
// The seams that unit tests cannot see: the preload bridge being present in the
// real preload script, the renderer assets being loaded in the real HTML, the
// cloud service being started from the real main process, and the two exported
// section globals the Explorer shell discovers.
//
// These are static checks on purpose. They fail loudly when a refactor renames a
// channel or moves a script tag, which is exactly the class of breakage that
// leaves a feature "implemented" but invisible in the app.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('preload.js exposes the cloud bridge with every channel method', () => {
  const preload = read('preload.js');
  const { METHODS } = require('../main/cloud/bridge');
  assert.match(preload, /exposeInMainWorld\('flipbookCloud'/);
  for (const method of Object.values(METHODS)) {
    assert.ok(preload.includes(`"${method}"`), `preload bridge is missing ${method}`);
  }
  // No escape hatch: the bridge must not expose a raw invoke.
  assert.doesNotMatch(preload, /flipbookCloud[\s\S]{0,400}invoke:\s*\(/);
});

test('the renderer loads the cloud stylesheet and both section scripts', () => {
  const html = read('renderer/index.html');
  assert.match(html, /href="cloud\/cloud\.css"/);
  assert.match(html, /src="cloud\/cloud-view\.js"/);
  assert.match(html, /src="cloud\/all-files\.js"/);
  // The open hook patches window.Reader, so viewer.js must be parsed first.
  const viewerAt = html.indexOf('src="viewer.js"');
  const cloudAt = html.indexOf('src="cloud/cloud-view.js"');
  assert.ok(viewerAt !== -1 && cloudAt > viewerAt, 'cloud-view.js must load after viewer.js');
});

test('the main process starts the cloud service and registers its IPC', () => {
  const main = read('main.js');
  assert.match(main, /createCloudService/);
  assert.match(main, /registerCloudIpc/);
  assert.match(main, /cloudService\.start\(\)/);
  assert.match(main, /cloudService\.stop\(\)/);
  // A cloud failure must not abort the library window.
  assert.match(main, /cloud: failed to start/);
});

test('the store exposes the cloud repo on the shared connection', () => {
  const storeSource = read('main/store.js');
  assert.match(storeSource, /const \{ createCloudRepo \} = require\('\.\/cloud\/repo'\)/);
  assert.match(storeSource, /cloud: createCloudRepo\(db\)/);
  assert.match(storeSource, /cloudItemId: 'cloud_item_id'/);
  assert.match(storeSource, /cloudAccountId: 'cloud_account_id'/);
});

test('the section modules register with the Explorer shell and export themselves', () => {
  const cloud = read('renderer/cloud/cloud-view.js');
  const all = read('renderer/cloud/all-files.js');
  assert.match(cloud, /window\.CloudExplorer = \{ mount, destroy, refresh/);
  assert.match(all, /window\.AllFilesView = \{ mount, destroy/);
  assert.match(cloud, /registerSection\('cloud'/);
  assert.match(all, /registerSection\('all'/);
  // The graph is not reimplemented: both delegations are to the shared engine.
  assert.match(cloud, /window\.KnowledgeGraph\.mount/);
  assert.match(all, /window\.KnowledgeGraph\.mount/);
  assert.doesNotMatch(cloud, /<canvas/);
  assert.doesNotMatch(all, /<canvas/);
});

test('no cloud module opens a browser or a network socket outside the transport', () => {
  const files = fs.readdirSync(path.join(ROOT, 'main', 'cloud'), { recursive: true })
    .filter((entry) => String(entry).endsWith('.js'));
  for (const relative of files) {
    const file = path.join('main', 'cloud', String(relative));
    const source = read(file);
    // Every HTTP call goes through the injected transport, which is where
    // redaction, retry policy and byte ceilings live. A direct fetch in an
    // adapter would bypass all three.
    if (file.endsWith('transport.js')) continue;
    assert.doesNotMatch(source, /[^.\w]fetch\s*\(/, `${file} calls fetch directly`);
    // `credentials.js` is the single, documented exception: the platform
    // credential store is reached through Electron's safeStorage, and that is
    // the only way to keep a token out of a plaintext file.
    if (!file.endsWith('credentials.js')) {
      assert.doesNotMatch(source, /require\('electron'\)/, `${file} requires Electron directly`);
    }
  }
});

test('the credential vault is the only module that names safeStorage', () => {
  const files = fs.readdirSync(path.join(ROOT, 'main', 'cloud'), { recursive: true })
    .filter((entry) => String(entry).endsWith('.js'));
  const hits = files.filter((relative) => read(path.join('main', 'cloud', String(relative))).includes('safeStorage'));
  assert.deepEqual(hits.map(String), ['credentials.js']);
});

test('the feature documentation exists and states the security model', () => {
  const doc = read('docs/cloud-explorer.md');
  assert.match(doc, /## \d+\. Security/);
  assert.match(doc, /Keychain/);
  assert.match(doc, /never/i);
  assert.match(doc, /iCloud/);
  assert.match(doc, /## \d+\. Testing/);
});
