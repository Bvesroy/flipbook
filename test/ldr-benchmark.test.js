/* ============================================================================
   LDR bridge — benchmarking and export over the real IPC surface.

   The IPC layer registers exactly the channels in contracts.CHANNELS and throws
   when one has no handler, so these tests both exercise the new benchmarking
   channels and pin that invariant: adding a channel without a handler fails
   here rather than at app start. No network: fetchImpl throws.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const contracts = require('../main/ldr/contracts');
const { createLdrService } = require('../main/ldr/service');
const { createLdrStore } = require('../main/ldr/store');
const { registerLdrIpc } = require('../main/ldr/ipc');

function makeService() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-bench-'));
  const store = createLdrStore({ dir });
  const service = createLdrService({
    store,
    dir,
    exportDir: path.join(dir, 'exports'),
    log: () => {},
    fetchImpl: async () => { throw new Error('network is not allowed in this test'); }
  });
  return { service, dir };
}

function fakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    async invoke(channel, payload) {
      const fn = handlers.get(channel);
      assert.ok(fn, `no handler registered for ${channel}`);
      return fn({}, payload);
    }
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function settle(service, id) {
  for (let i = 0; i < 150; i += 1) {
    const run = service.getRun(id);
    if (run && run.state && !['queued', 'running', 'retrying', 'pending'].includes(run.state)) return run;
    await sleep(20);
  }
  throw new Error('run did not settle');
}

/* ------------------------------------------------------------- benchmarking */

test('benchmark: runSuite records a suite with measured, non-scientific metrics', async () => {
  const { service } = makeService();
  const out = await service.evalsRun({
    cases: [{ query: 'what is sparse attention' }],
    strategies: ['quick-summary'],
    engines: ['wikipedia']
  });
  assert.equal(out.ok, true, out.error);
  assert.ok(out.value.suiteId, 'a suite id must come back');
  const summary = out.value.summary;
  assert.equal(summary.scientificBenchmark, false);
  assert.ok(summary.metrics && typeof summary.metrics === 'object');
  assert.ok(Number.isFinite(summary.metrics.latencyMs.mean));
  assert.equal(summary.records, 1);

  const listed = service.evalsList();
  assert.equal(listed.ok, true);
  assert.ok(listed.value.some((entry) => entry.id === out.value.suiteId));
  assert.equal(listed.value[0].scientificBenchmark, false);

  const fetched = service.evalsGet(out.value.suiteId);
  assert.equal(fetched.ok, true);
  assert.equal(fetched.value.id, out.value.suiteId);
});

test('benchmark: comparing two suites reports a real delta', async () => {
  const { service } = makeService();
  const first = await service.evalsRun({ cases: [{ query: 'first question' }], strategies: ['quick-summary'] });
  const second = await service.evalsRun({ cases: [{ query: 'second question' }], strategies: ['quick-summary'] });
  assert.equal(first.ok, true, first.error);
  assert.equal(second.ok, true, second.error);

  const diff = service.evalsCompare({ a: first.value.suiteId, b: second.value.suiteId });
  assert.equal(diff.ok, true, diff.error);
  assert.ok(diff.value.metrics.latencyMs);
  assert.ok(Number.isFinite(diff.value.metrics.latencyMs.delta));
  assert.equal(diff.value.scientificBenchmark, false);

  assert.equal(service.evalsCompare({ a: first.value.suiteId }).ok, false);
  assert.equal(service.evalsGet('does-not-exist').ok, false);
});

/* ------------------------------------------------------------------- IPC -- */

test('ipc: every contract channel has a handler (registration is fail-closed)', () => {
  const { service } = makeService();
  const ipc = fakeIpcMain();
  const out = registerLdrIpc({ ipcMain: ipc, service, log: () => {} });
  const expected = Object.values(contracts.CHANNELS);
  assert.equal(out.channels.length, expected.length);
  for (const channel of expected) assert.ok(ipc.handlers.has(channel), channel);
  assert.ok(expected.includes('ldr:evals:run'));
  assert.ok(expected.includes('ldr:evals:compare'));
  assert.ok(expected.includes('ldr:export:save'));
});

test('ipc: benchmark params are validated before they reach the service', async () => {
  const { service } = makeService();
  const ipc = fakeIpcMain();
  registerLdrIpc({ ipcMain: ipc, service, log: () => {} });

  const missing = await ipc.invoke('ldr:evals:run', { cases: [] });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'invalid');

  const badEngine = await ipc.invoke('ldr:evals:run', { cases: [{ query: 'q' }], engines: ['not-an-engine'] });
  assert.equal(badEngine.ok, false);
  assert.equal(badEngine.code, 'invalid');

  const badStrategy = await ipc.invoke('ldr:evals:run', { cases: [{ query: 'q' }], strategies: ['nope'] });
  assert.equal(badStrategy.ok, false);

  const ok = await ipc.invoke('ldr:evals:run', { cases: [{ query: 'valid question' }], strategies: ['quick-summary'] });
  assert.equal(ok.ok, true, ok.error);
  assert.ok(ok.value.suiteId);

  const list = await ipc.invoke('ldr:evals:list');
  assert.equal(list.ok, true);
  assert.ok(Array.isArray(list.value));
});

test('ipc: export writes a file for a completed run and rejects junk formats', async () => {
  const { service, dir } = makeService();
  const ipc = fakeIpcMain();
  registerLdrIpc({ ipcMain: ipc, service, log: () => {} });

  const started = await service.run({ query: 'export me', strategy: 'quick-summary' });
  const run = await settle(service, started.id);
  assert.equal(run.state, 'completed');

  const markdown = await ipc.invoke('ldr:export:save', { id: run.id, format: 'markdown' });
  assert.equal(markdown.ok, true, markdown.error);
  assert.equal(markdown.value.format, 'markdown');
  assert.ok(fs.existsSync(markdown.value.path));

  const pdf = await ipc.invoke('ldr:export:save', { id: run.id, format: 'pdf' });
  assert.equal(pdf.ok, true, pdf.error);
  assert.equal(pdf.value.format, 'pdf');
  const head = fs.readFileSync(pdf.value.path).subarray(0, 5).toString('latin1');
  assert.equal(head, '%PDF-');
  assert.ok(pdf.value.path.startsWith(path.join(dir, 'exports')), 'exports land in the main-owned directory');

  const bad = await ipc.invoke('ldr:export:save', { id: run.id, format: 'exe' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid');

  const noId = await ipc.invoke('ldr:export:save', { format: 'pdf' });
  assert.equal(noId.ok, false);
});
