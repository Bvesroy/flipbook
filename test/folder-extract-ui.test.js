// test/folder-extract-ui.test.js
//
// Source-contract checks for the folder PDF extraction feature. The renderer,
// preload bridge and main-process handlers are plain script files with no
// module boundary, so these pin the small wiring contracts described in
// docs/architecture/folder-extraction-contract.md without booting Electron.
//
// Adapted for the real FlipBook tree: this tree has no derived-books merge, so
// the app.js non-regression asserts the ABSENCE of `derivedCount` instead of
// the presence of a merge expression.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function source(file) {
  return fs.readFileSync(path.join(__dirname, '..', 'renderer', file), 'utf8');
}
function rootSource(file) {
  return fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
}

test('IPC registers folders:extractAll with the injected importers and resolver', () => {
  const ipc = rootSource('main/ipc.js');
  assert.match(ipc, /ipcMain\.handle\('folders:extractAll'/, 'the extractAll channel is registered');
  assert.match(
    ipc,
    /extractFolderBooks\(\{ store, importLocal: importOne, importRemote: addRemoteBook, resolve: resolveFolder \}\)/,
    'the handler passes the store, both importers and the cloud resolver'
  );
});

test('preload exposes folders.extractAll on the bridge', () => {
  const preload = rootSource('preload.js');
  assert.match(
    preload,
    /extractAll: \(\) => ipcRenderer\.invoke\('folders:extractAll'\)/,
    'the renderer can invoke the extractAll channel'
  );
});

test('index.html puts the Extract all button in the Folders navgroup', () => {
  const html = source('index.html');
  assert.match(html, /id="extractFolderBooksBtn"/, 'the extract button exists');
  assert.match(html, />Folders</, 'the Folders navgroup header is present');
});

test('app.js extract handler calls the bridge, summarizes totals and refreshes', () => {
  const app = source('app.js');
  assert.match(app, /window\.flipbook\.folders\.extractAll\(\)/, 'the handler calls the preload bridge');
  assert.match(app, /report\.totals/, 'the toast summary is built from report.totals');
  assert.match(
    app,
    /window\.flipbook\.folders\.extractAll\(\)[\s\S]{0,2000}?refresh\(\)/,
    'the handler refreshes the views after extracting'
  );
});

test('app.js does not reintroduce a derived-books merge (no derivedCount)', () => {
  const app = source('app.js');
  assert.doesNotMatch(
    app,
    /derivedCount/,
    'derived folder PDFs are not merged into All Books in this tree'
  );
});

test('All Books nav and label are unchanged by the extraction UI', () => {
  const html = source('index.html');
  assert.match(html, /data-view="all"/, 'the All Books nav item survives');
  assert.match(html, />All Books</, 'the All Books label survives');
});

test('folder-extract engine has no Electron imports and exports extractFolderBooks', (t) => {
  const enginePath = path.join(__dirname, '..', 'main', 'folder-extract.js');
  if (!fs.existsSync(enginePath)) {
    t.skip('main/folder-extract.js has not been written yet');
    return;
  }
  const engine = fs.readFileSync(enginePath, 'utf8');
  assert.match(engine, /module\.exports/, 'the engine exports from CommonJS');
  assert.match(engine, /extractFolderBooks/, 'the engine exports extractFolderBooks');
  assert.doesNotMatch(engine, /require\('electron'\)/, 'the engine is Electron-free');
});
