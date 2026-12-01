const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  startCorsoeServer,
  stopCorsoeServer,
  getCorsoeUrl
} = require('../main/corsoe/server');

test('Corsoe server serves health, index.html, built assets, and 404s invalid drive stream', async (t) => {
  const url = await startCorsoeServer();
  assert.ok(url.startsWith('http://127.0.0.1:'), `Expected 127.0.0.1 URL, got ${url}`);
  assert.equal(getCorsoeUrl(), url);

  t.after(async () => {
    await stopCorsoeServer();
    assert.equal(getCorsoeUrl(), null);
  });

  // 1. GET /api/health
  const healthRes = await fetch(`${url}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.match(healthRes.headers.get('content-type') || '', /application\/json/);
  const healthJson = await healthRes.json();
  assert.deepEqual(healthJson, { ok: true, driveVideosIndexed: 477 });

  // 2. GET /
  const indexRes = await fetch(`${url}/`);
  assert.equal(indexRes.status, 200);
  assert.match(indexRes.headers.get('content-type') || '', /text\/html/);
  const indexHtml = await indexRes.text();
  const diskHtml = fs.readFileSync(
    path.resolve(__dirname, '..', 'corsoe-app', 'dist', 'index.html'),
    'utf8'
  );
  assert.equal(indexHtml, diskHtml);
  assert.ok(indexHtml.includes('<title>Athenaeum Course Library — Academic Discovery</title>'));
  assert.ok(indexHtml.includes('<div id="root"></div>'));

  // 3. GET /assets/... for built JS and CSS
  const assetsDir = path.resolve(__dirname, '..', 'corsoe-app', 'dist', 'assets');
  const assetFiles = fs.readdirSync(assetsDir);
  const jsFile = assetFiles.find((f) => f.endsWith('.js'));
  const cssFile = assetFiles.find((f) => f.endsWith('.css'));
  assert.ok(jsFile, 'Expected a built .js file in corsoe-app/dist/assets');
  assert.ok(cssFile, 'Expected a built .css file in corsoe-app/dist/assets');

  const jsRes = await fetch(`${url}/assets/${jsFile}`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') || '', /application\/javascript/);
  await jsRes.arrayBuffer();

  const cssRes = await fetch(`${url}/assets/${cssFile}`);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get('content-type') || '', /text\/css/);
  await cssRes.arrayBuffer();

  // 4. GET /api/drive-stream/invalid -> 404
  const invalidRes = await fetch(`${url}/api/drive-stream/invalid`);
  assert.equal(invalidRes.status, 404);
  await invalidRes.arrayBuffer();
});
