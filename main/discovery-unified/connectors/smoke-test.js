/* Plain-node smoke test: node main/discovery-unified/connectors/smoke-test.js */
'use strict';

const assert = require('assert');
const { createConnectorRegistry } = require('./registry');

function mock(id, impl) {
  return {
    id,
    name: id,
    category: 'scientific',
    capabilities: ['search'],
    requiresAuth: false,
    authEnv: null,
    rateLimit: { requests: 5, perMs: 1000 },
    timeoutMs: 1000,
    enabledByDefault: true,
    availabilityNote: 'mock',
    search: impl,
    async health() { return { ok: true, detail: 'mock healthy' }; },
    normalize: (x) => x
  };
}

function doc(id) {
  return {
    id,
    fingerprint: `sha256:${id}`,
    title: `Doc ${id}`,
    source: id,
    sourceName: id,
    sourceUrl: `https://example.test/${id}`,
    raw: { title: `Doc ${id}` }
  };
}

async function main() {
  const full = createConnectorRegistry({ config: { includeNew: false } });
  const ids = full.list().map((d) => d.id);
  assert(ids.length >= 27, `expected the full existing set, got ${ids.length}`);
  assert(ids.includes('arxiv') && ids.includes('annas') && ids.includes('zlib'));
  console.log(`registry ids (${ids.length}): ${ids.join(', ')}`);

  const fast = mock('fast', async function* () { yield [doc('a'), doc('b')]; });
  const broken = mock('broken', async function* () {
    await Promise.resolve();
    throw new Error('upstream exploded');
  });
  const registry = createConnectorRegistry({
    connectors: [fast, broken],
    config: { includeExisting: false, includeNew: false, concurrency: 1 }
  });
  assert.deepStrictEqual(registry.list().map((d) => d.id), ['fast', 'broken']);
  assert.strictEqual(registry.enable('broken', false).enabled, false);
  assert.strictEqual(registry.list().find((d) => d.id === 'broken').enabled, false);
  registry.enable('broken', true);

  const events = [];
  for await (const event of registry.search({ text: 'x' }, {})) events.push(event);
  const statuses = events.filter((e) => e.type === 'status').map((e) => `${e.source}:${e.status}`);
  console.log(`statuses: ${statuses.join(' | ')}`);
  assert.strictEqual(statuses[0], 'fast:searching');
  assert(events.findIndex((e) => e.type === 'results') < events.findIndex((e) => e.status === 'failed'));
  assert(statuses.includes('fast:complete'));
  assert(statuses.includes('broken:failed'));
  assert.strictEqual(events.filter((e) => e.type === 'results')[0].documents.length, 2);
  const done = events.find((e) => e.type === 'done');
  assert.strictEqual(done.total, 2);
  assert.strictEqual(done.partial, true);

  const health = await registry.health();
  assert.strictEqual(health.count, 2);
  console.log('smoke test PASS (health.ok=' + health.ok + ')');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
