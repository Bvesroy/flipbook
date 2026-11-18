#!/usr/bin/env node
/* Drives bench-ui.js one library size per Electron process and merges the
   results into a single report. Usage:
     node benchmarks/run-ui.js --label=before --sizes=500,2000,5000
*/
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./lib/harness');

const argv = process.argv.slice(2);
const get = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const label = get('label', 'run');
const sizes = get('sizes', '500,2000,5000').split(',').map(Number).filter((n) => n > 0);
const electron = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');

const merged = { label, generatedAt: new Date().toISOString(), sizes: {} };

for (const size of sizes) {
  const out = path.join(__dirname, 'results', `ui-${label}-${size}.json`);
  const res = spawnSync(electron, [path.join(__dirname, 'bench-ui.js'), `--label=${label}`, `--sizes=${size}`, `--out=${out}`], {
    stdio: 'inherit'
  });
  if (res.status !== 0) {
    console.error(`[run-ui] size ${size} failed with status ${res.status}`);
    process.exit(res.status || 1);
  }
  const part = JSON.parse(fs.readFileSync(out, 'utf8'));
  merged.sizes[size] = part.sizes[size];
  merged.electron = part.electron;
  merged.node = part.node;
  merged.platform = part.platform;
  fs.rmSync(out, { force: true });
}

const finalPath = path.join(__dirname, 'results', `ui-${label}.json`);
h.writeJson(finalPath, merged);
console.log(`\nwrote ${finalPath}`);
