/* ============================================================================
   LDR bridge — engine registry and module tests.

   Engines are exercised with stubbed HTTP only; no real network.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const registry = require('../main/ldr/engines');

function baseCtx(overrides = {}) {
  return Object.assign({
    log: () => {},
    limit: 5,
    http: {
      getJson: async () => ({ ok: true, json: {} }),
      fetchWithRetry: async () => ({ ok: true, json: {} })
    },
    config: { get: () => undefined }
  }, overrides);
}

test('registry lists all 15 engines with descriptors', () => {
  const engines = registry.listEngines();
  assert.equal(engines.length, 15);
  assert.ok(engines.every((e) => e.id && e.label && typeof e.requiresKey === 'boolean'));
  assert.equal(new Set(engines.map((e) => e.id)).size, 15);
});

test('getEngine returns a searchable module for every listed id', () => {
  for (const descriptor of registry.listEngines()) {
    const engine = registry.getEngine(descriptor.id);
    assert.ok(engine, `missing engine ${descriptor.id}`);
    assert.equal(typeof engine.search, 'function', descriptor.id);
  }
  assert.equal(registry.getEngine('not-an-engine'), null);
});

test('searchMany dedupes, isolates failures and caps results', async () => {
  const result = await registry.searchMany({
    query: 'quantum',
    engines: ['wikipedia', 'wikinews'],
    limit: 4,
    ctx: baseCtx({
      http: {
        getJson: async (url) => ({
          ok: true,
          json: {
            1: ['t', ['https://example.org/a', 'https://example.org/a', 'https://example.org/b'], ['', '', '']],
            2: ['t', ['https://example.org/a'], ['']],
            query: { search: [{ title: 'C', link: 'https://example.org/c', snippet: 'c' }] }
          }
        })
      }
    })
  });
  assert.ok(Array.isArray(result.results));
  assert.ok(result.results.length <= 4);
  const urls = result.results.map((r) => r.url);
  assert.equal(new Set(urls).size, urls.length, 'urls should be unique');
});

test('searchMany never throws on a total engine failure', async () => {
  const result = await registry.searchMany({
    query: 'test',
    engines: ['wikipedia'],
    ctx: baseCtx({ http: { getJson: async () => { throw new Error('offline'); } } })
  });
  assert.ok(result);
  assert.ok(Array.isArray(result.results));
  assert.equal(result.results.length, 0);
});

test('wikipedia maps MediaWiki results and drops invalid urls', async () => {
  const wiki = registry.getEngine('wikipedia');
  const rows = await wiki.search('quantum', baseCtx({
    http: {
      getJson: async () => ({
        ok: true,
        json: [['quantum', ['Quantum mechanics', 'Qubits'], ['', '']], ['', ['https://example.org/q'], ['']]]
      })
    }
  }));
  assert.ok(rows.length >= 1);
  for (const row of rows) {
    assert.equal(row.source, 'wikipedia');
    assert.match(row.url, /^https:\/\//);
    assert.equal(typeof row.title, 'string');
    assert.equal(typeof row.snippet, 'string');
  }
});

test('keyed engines return [] honestly without a key', async () => {
  for (const id of ['brave', 'google', 'tavily']) {
    const engine = registry.getEngine(id);
    const rows = await engine.search('test', baseCtx({
      config: { get: () => undefined },
      log: () => {}
    }));
    assert.deepEqual(rows, [], `${id} should be empty without a key`);
  }
});

test('tavily maps POST results when a key exists', async () => {
  const engine = registry.getEngine('tavily');
  let sawPost = false;
  const rows = await engine.search('test', baseCtx({
    config: { get: (key) => key === 'engines.tavily.apiKey' ? 'test-key-1234' : undefined },
    http: {
      fetchWithRetry: async (url, opts) => {
        sawPost = opts.method === 'POST' && String(opts.body).includes('test-key-1234');
        return { ok: true, json: { results: [{ title: 'A', url: 'https://example.org/a', content: 'snippet' }] } };
      }
    }
  }));
  assert.equal(sawPost, true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'tavily');
});

test('elasticsearch requires explicit opt-in', async () => {
  const engine = registry.getEngine('elasticsearch');
  const logs = [];
  const disabled = await engine.search('x', baseCtx({ log: (m) => logs.push(m) }));
  assert.deepEqual(disabled, []);
  assert.ok(logs.some((l) => String(l).includes('disabled')));
});

test('local-docs uses an injected library accessor and never leaks paths', async () => {
  const engine = registry.getEngine('local-docs');
  const rows = await engine.search('quantum', baseCtx({
    librarySearch: () => [{ id: 7, title: 'Quantum Fields', authors: 'A', path: '/secret/q.pdf' }]
  }));
  assert.ok(rows.length >= 1);
  assert.match(rows[0].url, /^flipbook:\/\/book\//);
  assert.ok(!JSON.stringify(rows).includes('/secret'));
});

test('meta engine reports real agreement, never a fabricated score', async () => {
  const meta = registry.getEngine('meta');
  const rows = await meta.search('test', baseCtx({
    config: { get: (key) => key === 'engines.meta.sources' ? ['fake-a', 'fake-b'] : undefined },
    engines: {
      getEngine: (id) => ({ search: async () => [{
        title: 'Shared', url: 'https://example.org/shared', snippet: 's', source: id
      }] })
    }
  }));
  assert.ok(rows.length >= 1);
  assert.equal(rows[0].agreement, 2);
  assert.ok(Array.isArray(rows[0].origins));
  assert.equal(rows[0].source, 'meta');
});
