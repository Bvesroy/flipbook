'use strict';

// Plain-Node focused test for the telemetry layer (no framework, no deps).
// Run: node main/discovery-unified/telemetry/smoke.test.js

const assert = require('assert');
const { createTelemetry, redactString, createMetrics } = require('./index');

const sink = [];
const tel = createTelemetry({ sink });

const handle = tel.startSearch('s1', {
  text: 'quantum graphs',
  apiKey: 'sk-abcdefgh12345678',
  sourceUrl: 'https://alice:hunter2@example.com/search?token=abc123secret',
});
assert.strictEqual(typeof handle.elapsedMs, 'function');
assert.ok(handle.elapsedMs() >= 0);
tel.legEvent('s1', 'arxiv', 'complete', 12, 3);
tel.startSearch('s2', { text: 'second' });
tel.legEvent('s2', 'openalex', 'failed', 7, null, new Error('request failed: Bearer abcdef1234567890xyz'));
tel.rankEvent('s1', { ms: 4, considered: 10, kept: 3 });
tel.importEvent('s1', 'ok', { duplicate: false });
tel.emit('dedupe', { removed: 3, considered: 12 });
tel.emit('cache', { hit: true });
tel.emit('graph', { nodes: 9, edges: 14 });

const drained = tel.flush();
const starts = drained.filter((e) => e.type === 'search.start');
assert.strictEqual(starts.length, 2, 'expected 2 search.start events');
assert.strictEqual(sink.length, drained.length, 'sink array received every emitted event');
const all = JSON.stringify(drained);
assert.ok(!all.includes('sk-abcdefgh12345678'), 'API key leaked');
assert.ok(!all.includes('hunter2'), 'URL password leaked');
assert.ok(!all.includes('abc123secret'), 'query token leaked');
assert.ok(!all.includes('abcdef1234567890xyz'), 'bearer token in error leaked');
assert.ok(!all.includes('stack'), 'raw Error stack leaked');
assert.ok(all.includes('[redacted]'), 'expected redaction markers');
assert.strictEqual(tel.flush().length, 0, 'flush drains the ring');

const snap = tel.metrics.snapshot();
assert.strictEqual(snap.derived.legTotal, 2);
assert.strictEqual(snap.derived.legSuccessRate, 0.5);
assert.strictEqual(snap.derived.cacheHits, 1);
assert.strictEqual(snap.derived.rankingTime.count, 1);
assert.strictEqual(snap.derived.graphNodes.max, 9);
assert.strictEqual(snap.sources.arxiv.attempts, 1);

const bounded = createTelemetry({ sink: () => { throw new Error('sink down'); }, maxEvents: 2 });
for (let i = 0; i < 5; i++) bounded.emit('x', { i });
assert.strictEqual(bounded.flush().length, 2, 'ring is bounded');
assert.strictEqual(bounded.metrics.counter('telemetry.sink.error'), 5, 'sink failure is counted, not thrown');

const m = createMetrics();
m.observe('x', NaN);
m.observe('x', 2);
assert.strictEqual(m.snapshot().histograms.x.count, 1, 'NaN samples dropped');
assert.strictEqual(redactString('https://u:p@host/a'), 'https://[redacted]@host/a');

console.log('telemetry smoke: PASS', { searchEvents: starts.length, sinkEvents: sink.length, redacted: true });
