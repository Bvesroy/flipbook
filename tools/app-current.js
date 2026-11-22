#!/usr/bin/env node
/**
 * tools/app-current.js — does this bundle carry the working tree?
 *
 * The packaged app is a frozen copy of the source. This answers the one
 * question the launcher has to ask before opening it: are the files inside the
 * bundle byte-for-byte the files in the checkout?
 *
 *   ELECTRON_RUN_AS_NODE=1 .../Electron tools/app-current.js [--json] [bundle]
 *
 * `bundle` is a FlipBook.app directory or its app.asar; it defaults to
 * /Applications/FlipBook.app. Exit 0 when every packed file matches, 1 when at
 * least one differs, 2 when there is no bundle to inspect. A file that was
 * packed from an older tree and no longer exists on disk is a leftover, not a
 * change, so it does not count as stale.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const wantJson = argv.includes('--json');
const target = argv.find((arg) => !arg.startsWith('--')) || '/Applications/FlipBook.app';
const asarPath = target.endsWith('.asar')
  ? target
  : path.join(target, 'Contents', 'Resources', 'app.asar');

// electron-builder rewrites every package.json into the bundle (prunes dev
// dependencies, drops build config) and rebuilds native addons for the
// Electron ABI, so those bytes never match the checkout. Every other packed
// file is compared.
const generatedByBuilder = (entry) =>
  entry === '/package.json' ||
  entry.endsWith('/package.json') ||
  (entry.startsWith('/node_modules/') && entry.endsWith('.node'));

function report(result) {
  if (wantJson) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  if (result.current) {
    console.log(`current: ${result.checked} packed file(s) match ${ROOT}`);
    return;
  }
  if (result.missingBundle) {
    console.error(`missing: no bundle at ${result.asar}`);
    return;
  }
  console.error(`stale: ${result.stale.length} packed file(s) differ from ${ROOT}`);
  for (const entry of result.stale.slice(0, 12)) console.error(`  ${entry}`);
  if (result.stale.length > 12) console.error(`  …and ${result.stale.length - 12} more`);
}

if (!fs.existsSync(asarPath)) {
  const result = { current: false, missingBundle: true, asar: asarPath, checked: 0, stale: [] };
  report(result);
  process.exit(2);
}

const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar'));
const digest = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const stale = [];
let checked = 0;
for (const entry of asar.listPackage(asarPath)) {
  if (entry.endsWith('/') || generatedByBuilder(entry)) continue;
  const onDisk = path.join(ROOT, entry);
  if (!fs.existsSync(onDisk) || !fs.statSync(onDisk).isFile()) continue;
  checked += 1;
  if (digest(asar.extractFile(asarPath, entry.slice(1))) !== digest(fs.readFileSync(onDisk))) {
    stale.push(entry);
  }
}

const result = { current: stale.length === 0, missingBundle: false, asar: asarPath, checked, stale };
report(result);
process.exit(result.current ? 0 : 1);
