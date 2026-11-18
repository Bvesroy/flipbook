#!/usr/bin/env node
// A/B the two transports under identical conditions.
//
// Drive's throughput for one file varies by an order of magnitude over minutes
// (a rate limit, a busy edge). Comparing a benchmark taken this morning against
// one taken this afternoon therefore proves nothing. This runs the old path and
// the new path alternately, in one process, so both see the same network.
//
//   node tools/drive-ab.js --book=514 --runs=2
const path = require('node:path');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const bookId = Number(flag('book', 514));
const runs = Number(flag('runs', 2));

const db = path.join(os.homedir(), 'Library', 'Application Support', 'flipbook', 'flipbook.db');
const url = execFileSync('sqlite3', [db, `select remote_url from books where id=${bookId};`]).toString().trim();
if (!url) throw new Error(`no remote book ${bookId}`);

async function runOnce(mode) {
  const cacheDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flipbook-ab-'));
  const out = execFileSync(process.execPath, [
    path.join(ROOT, 'tools', 'drive-bench.js'),
    `--url=${url}`,
    '--fresh',
    `--label=${mode}`
  ], {
    env: { ...process.env, FLIPBOOK_STREAM_PIPE: mode === 'new' ? '1' : '0' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 1 << 24
  });
  const json = JSON.parse(out.slice(out.indexOf('{')));
  const phase = (name) => (json.phases.find((p) => p.phase === name) || {}).ms || 0;
  await fsp.rm(cacheDir, { recursive: true, force: true });
  return {
    mode,
    open: phase('open'),
    page1: phase('page1'),
    rest: phase('restPages'),
    total: json.total.ms,
    bytes: json.total.bytesFetched,
    docBytes: json.documentBytes,
    share: json.total.shareOfDocument
  };
}

(async () => {
  const results = [];
  for (let i = 0; i < runs; i++) {
    results.push(await runOnce('old'));
    results.push(await runOnce('new'));
  }
  const pad = (s, n) => String(s).padEnd(n);
  const num = (s, n) => String(s).padStart(n);
  console.log(`\nbook ${bookId}  ${(results[0].docBytes / 1048576).toFixed(2)} MiB  (alternating runs)\n`);
  console.log(pad('run', 6) + pad('path', 6) + num('open', 9) + num('page1', 9) + num('rest', 9) + num('total', 9) + num('xfer', 10));
  console.log('-'.repeat(58));
  for (const r of results) {
    console.log(
      pad(r.mode, 6) +
      num(`${r.open}ms`, 9) + num(`${r.page1}ms`, 9) + num(`${r.rest}ms`, 9) +
      num(`${(r.total / 1000).toFixed(1)}s`, 9) + num(`${Math.round(r.share * 100)}%`, 10)
    );
  }
  const avg = (mode, key) => {
    const list = results.filter((r) => r.mode === mode);
    return list.reduce((a, r) => a + r[key], 0) / list.length;
  };
  const oldTotal = avg('old', 'total');
  const newTotal = avg('new', 'total');
  const oldPage1 = avg('old', 'page1');
  const newPage1 = avg('new', 'page1');
  console.log('-'.repeat(58));
  console.log(`total   ${(oldTotal / 1000).toFixed(1)}s -> ${(newTotal / 1000).toFixed(1)}s  (${(oldTotal / newTotal).toFixed(1)}x faster)`);
  console.log(`page 1  ${(oldPage1 / 1000).toFixed(1)}s -> ${(newPage1 / 1000).toFixed(1)}s  (${(oldPage1 / newPage1).toFixed(1)}x faster)`);
})();
