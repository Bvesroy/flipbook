/* Plain-node smoke test. Run: node main/discovery-unified/security/smoke.test.js */
'use strict';

const assert = require('node:assert');
const { assertExternalUrl } = require('./url-guard');
const {
  sanitizeQuery,
  sanitizeDocument,
  sanitizeSearchParams
} = require('./sanitize');
const barrel = require('./index');

let passed = 0;
function check(label, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${label}`);
}

const URL_CASES = [
  ['http OK', 'http://example.com/path', true],
  ['https OK', 'https://example.org/a?b=1', true],
  ['file:// blocked', 'file:///etc/passwd', false],
  ['localhost blocked', 'http://localhost:3000/', false],
  ['10.x blocked', 'http://10.1.2.3/', false],
  ['169.254.169.254 metadata blocked', 'http://169.254.169.254/latest/meta-data/', false],
  ['IPv6 ::1 blocked', 'http://[::1]/', false],
  ['userinfo blocked', 'http://user:pass@example.com/', false],
  ['decimal IP blocked', 'http://2130706433/', false],
  ['octal IP blocked', 'http://0177.0.0.1/', false],
  ['hex IP blocked', 'http://0x7f000001/', false],
  ['IPv4-mapped IPv6 blocked', 'http://[::ffff:127.0.0.1]/', false],
  ['private 192.168 blocked', 'http://192.168.1.1/', false],
  ['private 172.16 blocked', 'http://172.16.0.1/', false],
  ['CGNAT blocked', 'http://100.64.0.1/', false],
  ['metadata hostname blocked', 'http://metadata.google.internal/', false],
  ['single-label host blocked', 'http://printer/', false],
  ['javascript: blocked', 'javascript:alert(1)', false]
];

for (const [label, url, expected] of URL_CASES) {
  check(label, () => {
    const r = assertExternalUrl(url);
    assert.strictEqual(r.ok, expected, `${url} -> ${JSON.stringify(r)}`);
    if (r.ok) {
      assert.strictEqual(typeof r.url, 'string');
      assert.ok(r.url.startsWith('http://') || r.url.startsWith('https://'));
      assert.strictEqual(r.reason, null);
    } else {
      assert.strictEqual(typeof r.reason, 'string');
      assert.ok(r.reason.length > 0);
      assert.strictEqual(r.url, null);
    }
  });
}

check('allowlist restricts hosts', () => {
  const opts = { allowlist: ['example.com'] };
  assert.strictEqual(assertExternalUrl('https://example.com/x', opts).ok, true);
  assert.strictEqual(assertExternalUrl('https://sub.example.com/x', opts).ok, true);
  assert.strictEqual(assertExternalUrl('https://evil.com/', opts).ok, false);
  assert.strictEqual(assertExternalUrl('https://evil.com/', opts).reason, 'Host not in allowlist');
});

check('max length cap', () => {
  const long = `https://example.com/${'a'.repeat(3000)}`;
  assert.strictEqual(assertExternalUrl(long).ok, false);
  assert.strictEqual(assertExternalUrl(long, { maxLength: 4096 }).ok, true);
});

check('requireHttps rejects plain http', () => {
  assert.strictEqual(assertExternalUrl('http://example.com/', { requireHttps: true }).ok, false);
});

check('sanitized URL is canonical', () => {
  const r = assertExternalUrl('HTTP://Example.COM.:80/a b');
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.host, 'example.com');
  assert.ok(!r.url.includes('@'));
});

// Prototype-pollution payload built via JSON.parse so __proto__ is an own key.
const POLLUTION = JSON.parse('{' +
  '"text":"hi\\u0000there",' +
  '"__proto__":{"polluted":true},' +
  '"constructor":{"prototype":{"polluted":true}},' +
  '"prototype":{"polluted":true},' +
  '"advanced":{"__proto__":{"polluted":true},"ok":1}' +
  '}');

check('prototype pollution: query', () => {
  const q = sanitizeQuery(POLLUTION);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  assert.strictEqual(has(q, '__proto__'), false);
  assert.strictEqual(has(q, 'constructor'), false);
  assert.strictEqual(has(q, 'prototype'), false);
  assert.strictEqual(has(q.advanced, '__proto__'), false);
  assert.strictEqual(q.advanced.ok, 1);
  assert.ok(!q.text.includes('\u0000'));
  assert.strictEqual({}.polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
});

check('prototype pollution: document raw', () => {
  const doc = {
    id: 'arxiv:1', title: 'T', raw: JSON.parse(JSON.stringify(POLLUTION)),
    authors: [{ name: 'A' }], keywords: ['a']
  };
  const d = sanitizeDocument(doc);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  assert.strictEqual(has(d, '__proto__'), false);
  assert.strictEqual(has(d.raw, '__proto__'), false);
  assert.strictEqual(has(d.raw, 'constructor'), false);
  assert.strictEqual(has(d.raw, 'prototype'), false);
  assert.strictEqual(d.id, 'arxiv:1');
  assert.strictEqual({}.polluted, undefined);
});

check('prototype pollution: search params', () => {
  const p = sanitizeSearchParams(POLLUTION);
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  assert.strictEqual(has(p, '__proto__'), false);
  assert.strictEqual(has(p, 'constructor'), false);
  assert.strictEqual(has(p, 'prototype'), false);
  assert.strictEqual({}.polluted, undefined);
});

check('caps: long strings and arrays', () => {
  const q = sanitizeQuery({ text: 'x'.repeat(9999), expanded: Array.from({ length: 900 }, (_, i) => `e${i}`) });
  assert.strictEqual(q.text.length, 4000);
  assert.ok(q.expanded.length <= 200);
  const p = sanitizeSearchParams({ a: ['1', '2', '3'], a2: 'z'.repeat(9999) });
  assert.deepStrictEqual(p.a, ['1', '2', '3']);
  assert.strictEqual(p.a2.length, 4000);
});

check('barrel exports', () => {
  assert.strictEqual(typeof barrel.assertExternalUrl, 'function');
  assert.strictEqual(typeof barrel.sanitizeQuery, 'function');
  assert.strictEqual(typeof barrel.sanitizeDocument, 'function');
  assert.strictEqual(typeof barrel.sanitizeSearchParams, 'function');
  assert.strictEqual(barrel.urlGuard.assertExternalUrl, assertExternalUrl);
});

console.log(`\nALL ${passed} SMOKE CHECKS PASSED`);
