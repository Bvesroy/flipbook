/* ============================================================================
   LDR bridge — private-corpus wiring.

   Document Analysis and the local-docs engine only work if the host hands the
   service a library search function. These tests prove that wiring end to end
   (service -> strategy -> engine) with a stub library and no network, and that
   a host without a library degrades to an honest empty result instead of a
   fabricated one or a thrown error.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const { createLdrService } = require('../main/ldr/service');
const { createLdrStore } = require('../main/ldr/store');

const BOOK = {
  id: 7,
  title: 'Quantum Field Theory and the Standard Model',
  authors: 'Matthew Schwartz',
  snippet: 'Sparse attention is unrelated; this book covers renormalisation.'
};

function serviceWith(librarySearch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-library-'));
  const store = createLdrStore({ dir });
  const service = createLdrService({
    store,
    dir,
    log: () => {},
    librarySearch,
    // Any real request must fail loudly in this test: nothing here may leave
    // the process, and a passing test therefore proves no network was used.
    fetchImpl: async () => { throw new Error('network access is not allowed in this test'); }
  });
  return { service, dir };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll getRun until the run leaves running/queued, bounded to ~2s. */
async function settled(service, id) {
  for (let i = 0; i < 100; i += 1) {
    const run = service.getRun(id);
    assert.ok(run && typeof run === 'object', 'getRun must answer with a run');
    if (run.state && !['queued', 'running', 'retrying', 'pending'].includes(run.state)) return run;
    await sleep(20);
  }
  throw new Error('run did not settle');
}

function findingsOf(run) {
  if (Array.isArray(run.findings) && run.findings.length) return run.findings;
  if (run.result && Array.isArray(run.result.findings)) return run.result.findings;
  return [];
}

test('document-analysis: injected library search produces private findings', async () => {
  const calls = [];
  const { service } = serviceWith((query, options) => {
    calls.push({ query, options });
    return [BOOK];
  });

  const started = await service.run({ query: 'summarise quantum field theory', strategy: 'document-analysis', scope: 'private' });
  assert.ok(started && started.id, 'run() must return the submitted run');
  const run = await settled(service, started.id);

  assert.equal(run.state, 'completed');
  const findings = findingsOf(run);
  assert.ok(findings.length >= 1, 'document-analysis must report the library hit');
  assert.ok(findings.every((f) => String(f.url).startsWith('flipbook://book/') || f.scopedToLibrary === true));
  assert.ok(calls.length >= 1, 'the injected library search must actually be called');
  assert.ok(!JSON.stringify(run).includes('/Users/'), 'no filesystem path may leak into a run');
});

test('document-analysis: no injected library degrades honestly instead of inventing', async () => {
  const { service } = serviceWith(null);
  const started = await service.run({ query: 'summarise quantum field theory', strategy: 'document-analysis', scope: 'private' });
  assert.ok(started && started.id, 'run() must return the submitted run');
  const run = await settled(service, started.id);
  assert.deepEqual(findingsOf(run), []);
  assert.equal(run.state, 'completed');
});

test('local-docs engine: the service search reaches the injected library', async () => {
  const { service } = serviceWith(() => [BOOK]);
  const out = await service.search({ engine: 'local-docs', query: 'quantum field theory', scope: 'private', limit: 5 });
  assert.equal(out.ok, true);
  const results = out.value && Array.isArray(out.value.results) ? out.value.results : [];
  assert.equal(results.length, 1);
  assert.equal(results[0].url, 'flipbook://book/7');
  assert.equal(results[0].source, 'local-docs');
  assert.match(results[0].title, /Quantum Field Theory/);
});

test('local-docs engine: a throwing library search never fails the request', async () => {
  const { service } = serviceWith(() => { throw new Error('store exploded'); });
  const out = await service.search({ engine: 'local-docs', query: 'anything', scope: 'private', limit: 5 });
  assert.equal(out.ok, true);
  assert.deepEqual(out.value.results, []);
});
