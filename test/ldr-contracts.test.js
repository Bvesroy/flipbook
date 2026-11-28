/* ============================================================================
   LDR bridge — contract tests.

   Pure guards, envelopes and egress resolution. No network, no Electron.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../main/ldr/contracts');

test('envelopes: ok and fail shapes', () => {
  assert.deepEqual(c.ok(42), { ok: true, value: 42 });
  const failure = c.fail(new Error('boom'), 'blocked');
  assert.equal(failure.ok, false);
  assert.equal(failure.error, 'boom');
  assert.equal(failure.code, 'blocked');
  assert.equal(c.fail('plain').code, c.CODES.error);
});

test('makeId is unique and prefixed', () => {
  const a = c.makeId('run');
  const b = c.makeId('run');
  assert.match(a, /^run_/);
  assert.notEqual(a, b);
  assert.match(c.makeId(), /^ldr_/);
});

test('normalizeQuery trims, collapses and bounds', () => {
  assert.equal(c.normalizeQuery('  quantum   computing  '), 'quantum computing');
  assert.throws(() => c.normalizeQuery('   '), (e) => e.code === c.CODES.invalid);
  assert.throws(() => c.normalizeQuery('x'.repeat(501)), (e) => e.code === c.CODES.invalid);
});

test('cleanText strips controls and caps', () => {
  assert.equal(c.cleanText('a\u0000b\u001fc', 10), 'abc');
  assert.equal(c.cleanText('abcdef', 3), 'abc');
  assert.equal(c.cleanText(null), '');
});

test('assertPublicUrl allows public http(s) and strips hash', () => {
  assert.equal(c.assertPublicUrl('https://example.org/a#frag'), 'https://example.org/a');
  assert.equal(c.assertPublicUrl('http://example.org:8080/x'), 'http://example.org:8080/x');
});

test('assertPublicUrl blocks schemes, credentials and private hosts', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x',
    'https://user:pass@example.org/', 'http://localhost/x', 'http://127.0.0.1/x',
    'http://10.0.0.1/x', 'http://192.168.1.1/x', 'http://169.254.169.254/x',
    'http://172.16.0.1/x', 'http://intranet/x']) {
    assert.throws(() => c.assertPublicUrl(url), `should block ${url}`);
  }
});

test('assertPublicUrl httpsOnly', () => {
  assert.throws(() => c.assertPublicUrl('http://example.org', { httpsOnly: true }), (e) => e.code === c.CODES.blocked);
  assert.equal(c.assertPublicUrl('https://example.org', { httpsOnly: true }), 'https://example.org/');
});

test('isPrivateHost covers loopback and private ranges', () => {
  for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '::1']) {
    assert.equal(c.isPrivateHost(host), true, host);
  }
  assert.equal(c.isPrivateHost('example.org'), false);
});

test('isPrivateHost rejects IPv4-mapped IPv6 bypass attempts', () => {
  for (const host of ['::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1']) {
    assert.equal(c.isPrivateHost(host), true, host);
  }
  assert.throws(() => c.assertPublicUrl('http://[::ffff:127.0.0.1]/'));
  assert.throws(() => c.assertPublicUrl('http://[::ffff:10.0.0.1]/'));
});

test('resolveEgress: private', () => {
  const d = c.resolveEgress('private', 'local-docs', 'local');
  assert.equal(d.effective, 'private');
  assert.equal(d.allowWeb, false);
  assert.equal(d.allowCloudInference, false);
  assert.equal(d.localOnly, true);
});

test('resolveEgress: adaptive follows engine kind', () => {
  assert.equal(c.resolveEgress('adaptive', 'local-docs', 'local').effective, 'private');
  assert.equal(c.resolveEgress('adaptive', 'wikipedia', 'web').effective, 'public');
});

test('resolveEgress: public and default', () => {
  assert.equal(c.resolveEgress('public', 'wikipedia', 'web').allowWeb, true);
  assert.equal(c.resolveEgress('nonsense', 'wikipedia', 'web').requested, c.DEFAULT_EGRESS);
});

test('vocabularies are closed and ordered', () => {
  assert.deepEqual([...c.EGRESS_SCOPES], ['private', 'strict', 'adaptive', 'public', 'unprotected']);
  assert.equal(c.STRATEGIES.length, 5);
  assert.equal(c.ENGINES.length, 15);
  assert.deepEqual([...c.ACADEMIC_ENGINES], ['arxiv', 'pubmed', 'semantic-scholar']);
  assert.ok(c.ACADEMIC_ENGINES.every((id) => c.ENGINES.includes(id)));
  assert.ok(Object.values(c.CODES).every((v) => typeof v === 'string'));
});

test('mapLimit bounds concurrency and preserves order', async () => {
  let inFlight = 0;
  let peak = 0;
  const result = await c.mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return n * 10;
  });
  assert.deepEqual(result, [10, 20, 30, 40, 50]);
  assert.ok(peak <= 2, `peak was ${peak}`);
});
