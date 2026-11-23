'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar'));
const BUILT = path.join(ROOT, 'dist', 'mac-arm64', 'FlipBook.app');
const ASAR_PATH = path.join(BUILT, 'Contents', 'Resources', 'app.asar');
const TMP_DIR = path.join('/tmp', 'flipbook-repack-' + Date.now());

console.log('1. Extracting existing app.asar to', TMP_DIR);
asar.extractAll(ASAR_PATH, TMP_DIR);

console.log('2. Syncing working tree into extracted directory');
function copyRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'test' || entry.name === 'benchmarks' || entry.name === 'docs' || entry.name === 'tools' || entry.name === '_icon_tmp' || entry.name === '.superpowers' || entry.name === '.gitup' || entry.name === '.gitsy') continue;
      fs.mkdirSync(destPath, { recursive: true });
      copyRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.md') && entry.name !== 'AGENTS.md') continue;
      if (entry.name.endsWith('.tmp.js') || entry.name === 'package-lock.json') continue;
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

copyRecursive(ROOT, TMP_DIR);

const checkFiles = [
  'renderer/leon-vasari-effects.css',
  'renderer/leon-vasari-effects.js',
  'renderer/panelui-components.css',
  'renderer/panelui.js',
  'renderer/shelf.css',
  'renderer/shelf.js',
  'renderer/archive.css',
  'renderer/archive.js',
  'renderer/settings/settings.css',
  'renderer/settings/index.js',
  'renderer/index.html',
  'renderer/viewer.js',
  'renderer/tabs/document-pane.js',
  'AGENTS.md'
];

for (const f of checkFiles) {
  const p = path.join(TMP_DIR, f);
  if (!fs.existsSync(p)) {
    throw new Error('Missing expected file in repack tree: ' + f);
  }
}

console.log('3. Repacking app.asar');
asar.createPackage(TMP_DIR, ASAR_PATH).then(() => {
  console.log('4. Cleaning up temp directory');
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  console.log('Done repacking app.asar!');
}).catch(err => {
  console.error('Repack failed:', err);
  process.exit(1);
});
